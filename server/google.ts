import type Anthropic from '@anthropic-ai/sdk'
import { ApiError, ThinkingLevel, type Content, type FunctionDeclaration, type GenerateContentResponse, type Part } from '@google/genai'
import { AUTO, BAD_GOOGLE_KEY, BadReply, GOOGLE_MODELS, googleClient, logServiceError, UserError, type Answer, type Live } from './ai.ts'
import { newId } from './db.ts'
import { inWords, LONGEST_WAIT, pause } from './wait.ts'

type Param = Anthropic.Beta.BetaMessageParam
type Block = Anthropic.Beta.BetaContentBlockParam
/** Google signs its actions and refuses the chat when a signature does not come back, so it is kept with the action. */
type Marked = Anthropic.Beta.BetaToolUseBlockParam & { google?: { id?: string; signature?: string; model: string } }
/** Google's own value for an action that another model asked for, whose signature would not count. */
const NO_SIGNATURE = 'skip_thought_signature_validator'

/** The oldest messages are left out beyond this, to stay inside the free limit per minute. */
const ROOM = 200_000
const CHARS_PER_TOKEN = 3.5
const partSize = (part: Part) => {
  const file = part.inlineData
  if (file) return file.mimeType === 'application/pdf' ? Math.max(1_000, (file.data?.length ?? 0) / 100) : 1_500
  return JSON.stringify(part).length / CHARS_PER_TOKEN
}

// The parts of a schema that Google reads. It refuses some of the others.
const KEYWORDS = ['type', 'format', 'title', 'description', 'enum', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'anyOf', 'required', 'additionalProperties']
function toSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toSchema)
  if (!schema || typeof schema !== 'object') return schema
  const { properties, ...rest } = schema as { properties?: Record<string, unknown> }
  return {
    ...Object.fromEntries(Object.entries(rest).filter(([key]) => KEYWORDS.includes(key)).map(([key, value]) => [key, ['items', 'anyOf', 'additionalProperties'].includes(key) ? toSchema(value) : value])),
    ...(properties && { properties: Object.fromEntries(Object.entries(properties).map(([key, value]) => [key, toSchema(value)])) }),
  }
}
export function toDeclarations(json: string): FunctionDeclaration[] {
  return (JSON.parse(json) as { name: string; description: string; input_schema: unknown }[]).map(({ name, description, input_schema }) => ({ name, description, parametersJsonSchema: toSchema(input_schema) }))
}

function toPart(block: Block): Part[] {
  if (block.type === 'text') return block.text ? [{ text: block.text }] : []
  if (block.type !== 'image' && block.type !== 'document') return []
  const source = block.source as { type: string; media_type: string; data: string }
  if (source.type === 'text') return [{ text: `<file name="${(block as { title?: string }).title ?? 'file'}">\n${source.data}\n</file>` }]
  if (source.media_type === 'image/gif') return [{ text: '[There is a GIF picture here, which this AI cannot read. Tell the person.]' }]
  return [{ inlineData: { mimeType: source.media_type, data: source.data } }]
}
/** The chat in Google's format. */
export function toContents(messages: Param[], model: string): Content[] {
  const calls = new Map<string, Marked>()
  const contents: Content[] = []
  for (const { role, content } of messages) {
    const answers: Part[] = []
    const parts: Part[] = []
    let signed = false
    for (const block of content as Block[]) {
      if (block.type === 'tool_use') {
        const { id, name, input, google } = block as Marked
        calls.set(id, block as Marked)
        // Only the first action in a message carries a signature.
        const signature = google?.model === model ? google.signature ?? (signed ? undefined : NO_SIGNATURE) : signed ? undefined : NO_SIGNATURE
        signed = true
        parts.push({ functionCall: { ...(google?.id && { id: google.id }), name, args: input as Record<string, unknown> }, ...(signature && { thoughtSignature: signature }) })
      } else if (block.type === 'tool_result') {
        const call = calls.get(block.tool_use_id)
        const inner = (typeof block.content === 'string' ? [{ type: 'text', text: block.content }] : block.content ?? []) as Block[]
        const found = inner.flatMap(toPart)
        const text = found.flatMap((part) => (part.text ? [part.text] : [])).join('\n') || 'Done.'
        answers.push({ functionResponse: { ...(call?.google?.id && { id: call.google.id }), name: call?.name ?? 'unknown', response: block.is_error ? { error: text } : { result: text } } })
        parts.push(...found.filter((part) => part.inlineData))
      } else parts.push(...toPart(block))
    }
    // Answers come first, all together, or Google refuses the chat.
    if (answers.length || parts.length) contents.push({ role: role === 'assistant' ? 'model' : 'user', parts: [...answers, ...parts] })
  }
  return contents
}
/** Leaves out the oldest messages of a very long chat, always whole exchanges, so no action loses its answer. */
export function fitContents(contents: Content[], room = ROOM): Content[] {
  const starts = contents.flatMap((item, index) => (item.role === 'user' && !item.parts?.some((part) => part.functionResponse) ? [index] : []))
  const size = (from: number) => contents.slice(from).reduce((sum, item) => sum + (item.parts ?? []).reduce((all, part) => all + partSize(part), 0), 0)
  const from = starts.find((index) => size(index) <= room) ?? starts.at(-1) ?? 0
  if (!from) return contents
  const [first, ...rest] = contents.slice(from)
  return [{ ...first, parts: [{ text: '[Earlier messages in this chat were left out to save room.]' }, ...(first!.parts ?? [])] }, ...rest]
}

/** When a model that could not answer is worth asking again. */
const restUntil = new Map<string, number>()
export const forgetBusy = () => restUntil.clear()
export const isResting = (model: string) => (restUntil.get(model) ?? 0) > Date.now()
const MINUTE = 60_000
/** How long a model may stay silent before the next one is asked as well. An overloaded one can stay silent for a minute. */
export const patience = { ms: 2_500 }
const OVERLOADED = 'Google is overloaded right now, on all of the models this app can use. Your key and your app are fine. Try again in a few minutes.'

type Chunks = AsyncGenerator<GenerateContentResponse>
type News = { model: string; chunks: Chunks } | { model: string; error: unknown }

/**
 * Asks the quickest model. When it is slow, the next one is asked as well, and the first to show a sign of an answer writes the reply.
 * Each model has limits of its own, so one that is full or overloaded rests while the others work.
 */
export async function askGoogle(request: { model: string; system: string; tools: string; messages: Param[] }, live: Live, signal: AbortSignal): Promise<Answer> {
  const google = googleClient()
  const auto = request.model === AUTO
  const all = auto ? GOOGLE_MODELS : [request.model, ...GOOGLE_MODELS.filter((name) => name !== request.model)]
  const ready = all.filter((name) => (restUntil.get(name) ?? 0) < Date.now())
  const queue = [...(ready.length ? ready : all)]
  const asked = new Map<string, { abort: AbortController; news: Promise<News> }>()
  /** Models whose limit frees up soon, and when. */
  const soon = new Map<string, number>()
  let waits = 0
  let lost = 0
  let last: unknown

  async function open(model: string, abort: AbortSignal): Promise<Chunks> {
    const stream = await google.models.generateContentStream({
      model, contents: fitContents(toContents(request.messages, model)),
      config: {
        systemInstruction: request.system, tools: [{ functionDeclarations: toDeclarations(request.tools) }], maxOutputTokens: 32_000,
        // Less thinking answers sooner. A model the person chose may take its time.
        thinkingConfig: { thinkingLevel: auto ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM, includeThoughts: true }, abortSignal: AbortSignal.any([signal, abort]),
      },
    })
    const first = await stream.next()
    return (async function* () {
      if (!first.done) yield first.value
      yield* stream
    })()
  }
  const start = (model: string) => {
    const abort = new AbortController()
    asked.set(model, { abort, news: open(model, abort.signal).then((chunks) => ({ model, chunks }), (error: unknown) => ({ model, error })) })
  }
  /** The next news from any model that was asked, or nothing when they all stay silent and another one could help. */
  async function next(): Promise<News | undefined> {
    let timer: ReturnType<typeof setTimeout> | number | undefined
    const silence = queue.length ? [new Promise<undefined>((resolve) => { timer = setTimeout(resolve, patience.ms) })] : []
    try { return await Promise.race([...[...asked.values()].map(({ news }) => news), ...silence]) } finally { clearTimeout(timer) }
  }
  const rest = (model: string, ms: number) => restUntil.set(model, Date.now() + ms)

  live.activity('Thinking')
  try {
    for (;;) {
      if (!asked.size) {
        if (!queue.length) {
          const [model, until] = [...soon].toSorted((a, b) => a[1] - b[1])[0] ?? []
          if (!model || ++waits > 6) throw last
          soon.delete(model)
          const ms = Math.max(0, until! - Date.now())
          live.activity(`Waiting about ${Math.ceil(ms / 1000)} seconds for your Google limit`)
          await pause(ms, signal)
          queue.push(model)
        }
        start(queue.shift()!)
      }
      let news = await next()
      if (!news) {
        live.activity('Google is slow, asking another of its models too')
        start(queue.shift()!)
        continue
      }
      const { model } = news
      if ('chunks' in news) {
        for (const other of asked.keys()) {
          if (other === model) break
          // Asked earlier and still silent, so it would hold up the next message too.
          console.warn(`AI service: ${model} answered before ${other}, which rests for 15 minutes`)
          rest(other, 15 * MINUTE)
        }
        for (const [other, { abort }] of asked) if (other !== model) abort.abort()
        asked.clear()
        try {
          return await read(news.chunks, model, live, signal)
        } catch (error) {
          if (!(error instanceof ApiError)) throw error
          news = { model, error }
        }
      }
      asked.delete(model)
      const { error } = news
      if (signal.aborted) throw error
      logServiceError(model, error)
      if (!(error instanceof ApiError)) {
        // The library has no error of its own for a lost connection.
        if (++lost > 2) throw new UserError('Could not reach Google. Check your internet connection and try again.')
        await pause(1000 * lost, signal)
        queue.unshift(model)
      } else if (error.status === 429) {
        const seconds = Number(/retryDelay\W+([\d.]+)s|retry in ([\d.]+)s/i.exec(error.message)?.slice(1).find(Boolean)) || 5 * 2 ** waits
        if (/limit: 0\b/.test(error.message)) {
          rest(model, 60 * MINUTE)
          last ??= new UserError(`Your Google project has no free use of ${model}. Check your limits at aistudio.google.com/rate-limit, or turn on billing there.`)
        } else if (/per ?day/i.test(error.message)) {
          rest(model, 60 * MINUTE)
          last = new UserError('You have used up today\'s Google limit. It starts again at midnight Pacific time. You can see your limits at aistudio.google.com/rate-limit.')
        } else {
          rest(model, seconds * 1000)
          if (seconds <= LONGEST_WAIT) soon.set(model, Date.now() + seconds * 1000)
          last = new UserError(`You have used up your Google limit for now. It frees up in about ${inWords(seconds)}.`)
        }
      } else if (error.status >= 500) {
        rest(model, 15 * MINUTE)
        last = new UserError(OVERLOADED)
      } else {
        if (error.status === 401 || BAD_GOOGLE_KEY.test(error.message)) throw error
        // A model that is gone, or that this key may not use. The others may still work.
        if (error.status !== 400) rest(model, 60 * MINUTE)
        last ??= error
      }
    }
  } finally {
    for (const { abort } of asked.values()) abort.abort()
  }
}

async function read(stream: Chunks, model: string, live: Live, signal: AbortSignal): Promise<Answer> {
  let text = ''
  let finish: string | undefined
  let blocked = false
  let usage: GenerateContentResponse['usageMetadata']
  const calls: Marked[] = []
  try {
    for await (const chunk of stream) {
      usage = chunk.usageMetadata ?? usage
      blocked ||= !!chunk.promptFeedback?.blockReason
      const candidate = chunk.candidates?.[0]
      finish = candidate?.finishReason ?? finish
      for (const part of candidate?.content?.parts ?? []) {
        if (part.functionCall) {
          if (!calls.length) live.activity('Preparing the next step')
          const { id, name = '', args = {} } = part.functionCall
          // Models often send null for something they leave out.
          const input = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null))
          calls.push({ type: 'tool_use', id: newId('call'), name, input, google: { model, ...(id && { id }), ...(part.thoughtSignature && { signature: part.thoughtSignature }) } })
        } else if (part.text && !part.thought) {
          text += part.text
          live.text(part.text)
        }
      }
    }
  } catch (error) {
    // Text may already be on the screen, so the whole reply is asked for again.
    if (signal.aborted || (error instanceof ApiError && !text)) throw error
    throw new BadReply()
  }
  if (signal.aborted) throw new Error('Stopped')
  const cached = usage?.cachedContentTokenCount ?? 0
  const answer = (stop: string, content: Block[]): Answer => ({
    model, content, stop,
    usage: { input: (usage?.promptTokenCount ?? 0) - cached, output: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0), read: cached, write: 0 },
  })
  if (blocked || ['SAFETY', 'RECITATION', 'LANGUAGE', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'MODEL_ARMOR'].includes(finish ?? '')) return answer('refusal', [])
  const content: Block[] = [...(text.trim() ? [{ type: 'text' as const, text }] : []), ...calls]
  if (finish === 'MAX_TOKENS') return answer('max_tokens', content)
  if (finish !== 'STOP' || !content.length) throw new BadReply()
  return answer(calls.length ? 'tool_use' : 'end_turn', content)
}
/** Google's signatures and DeepSeek's thinking mean nothing to Claude, which refuses what it does not know. */
export const withoutMarks = (messages: Param[]) => messages.map((message) => ({
  ...message, content: (message.content as (Block & { google?: unknown; deepseek?: true })[]).filter((block) => !block.deepseek).map(({ google, ...block }) => block),
})).filter((message) => message.content.length) as Param[]
