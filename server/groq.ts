import type Anthropic from '@anthropic-ai/sdk'
import Groq from 'groq-sdk'
import type { ChatCompletionContentPart, ChatCompletionMessageParam, ChatCompletionTool } from 'groq-sdk/resources/chat/completions'
import { BadReply, groqClient, PICTURE_MODEL, UserError, type Answer, type Live } from './ai.ts'
import { newId } from './db.ts'
import { inWords, LONGEST_WAIT, pause } from './wait.ts'

type Param = Anthropic.Beta.BetaMessageParam
type Block = Anthropic.Beta.BetaContentBlockParam
type Schema = { type?: string | string[]; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; [key: string]: unknown }

// Groq counts tokens per minute, and a request larger than that is always refused. The free plan is
// the smallest, so it is assumed until a reply says what this account really has.
const FREE_LIMIT = 8_000
const limits = new Map<string, number>()
const TOO_LONG = 'This is too long for your Groq plan. Send a shorter message or a smaller file, or upgrade your plan at console.groq.com.'
const CUT = '\n[Cut here. The rest does not fit in this Groq plan. Tell the person it was cut.]'

/** Rough on purpose, and a little high, because going over is refused. */
const CHARS_PER_TOKEN = 3.5
const PICTURE_CHARS = 2048 * CHARS_PER_TOKEN
const partSize = (part: ChatCompletionContentPart) => (part.type === 'text' ? part.text.length : PICTURE_CHARS)
const size = (message: ChatCompletionMessageParam): number => {
  const { content } = message
  const text = typeof content === 'string' ? content.length : Array.isArray(content) ? (content as ChatCompletionContentPart[]).reduce((sum, part) => sum + partSize(part), 0) : 0
  return 20 + text + (message.role === 'assistant' && message.tool_calls ? JSON.stringify(message.tool_calls).length : 0)
}
const total = (groups: ChatCompletionMessageParam[][]) => groups.flat().reduce((sum, message) => sum + size(message), 0)

/** Models often send null for something they leave out, and Groq refuses that unless the schema allows it. */
export function toTools(json: string): ChatCompletionTool[] {
  return (JSON.parse(json) as { name: string; description: string; input_schema: Schema }[]).map(({ name, description, input_schema }) => {
    const properties = Object.fromEntries(Object.entries(input_schema.properties ?? {}).map(([key, value]) => {
      if (input_schema.required?.includes(key) || typeof value.type !== 'string') return [key, value]
      return [key, { ...value, type: [value.type, 'null'], ...(value.enum && { enum: [...value.enum, null] }) }]
    }))
    return { type: 'function', function: { name, description, parameters: { ...input_schema, properties } } }
  })
}

const picture = (block: { source: unknown }): ChatCompletionContentPart => {
  const source = block.source as { media_type: string; data: string }
  return { type: 'image_url', image_url: { url: `data:${source.media_type};base64,${source.data}` } }
}
export function documentText(block: Extract<Block, { type: 'document' }>): string {
  const name = block.title ?? 'file'
  return block.source.type === 'text' ? `<file name="${name}">\n${block.source.data}\n</file>` : `[The file ${name} is a PDF, which this AI cannot read. Tell the person.]`
}

/** The chat in Groq's format, one group for each message the person sent and everything that followed it. */
export function toGroups(messages: Param[]): ChatCompletionMessageParam[][] {
  const groups: ChatCompletionMessageParam[][] = []
  const add = (message: ChatCompletionMessageParam) => (groups.at(-1) ?? groups[groups.push([]) - 1]!).push(message)
  for (const { role, content } of messages) {
    const blocks = content as Block[]
    if (role === 'assistant') {
      const text = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n\n')
      const calls = blocks.flatMap((block) => (block.type === 'tool_use' ? [{ id: block.id, type: 'function' as const, function: { name: block.name, arguments: JSON.stringify(block.input) } }] : []))
      if (text || calls.length) add({ role: 'assistant', content: text || null, ...(calls.length && { tool_calls: calls }) })
      continue
    }
    const said: ChatCompletionContentPart[] = []
    const found: ChatCompletionContentPart[] = []
    for (const block of blocks) {
      if (block.type === 'tool_result') {
        const inner = typeof block.content === 'string' ? [{ type: 'text' as const, text: block.content }] : (block.content ?? []) as Block[]
        const text = inner.flatMap((item) => (item.type === 'text' ? [item.text] : item.type === 'document' ? [documentText(item)] : [])).join('\n')
        found.push(...inner.flatMap((item) => (item.type === 'image' ? [picture(item)] : [])))
        add({ role: 'tool', tool_call_id: block.tool_use_id, content: `${block.is_error ? 'Error: ' : ''}${text || 'Done.'}` })
      } else if (block.type === 'text') said.push({ type: 'text', text: block.text })
      else if (block.type === 'document') said.push({ type: 'text', text: documentText(block) })
      else if (block.type === 'image') said.push(picture(block))
    }
    if (found.length) add({ role: 'user', content: [{ type: 'text', text: 'The pictures from the files above:' }, ...found] })
    if (said.length) groups.push([{ role: 'user', content: said.some((part) => part.type === 'image_url') ? said : said.map((part) => (part as { text: string }).text).join('\n\n') }])
  }
  return groups
}

const hasPictures = (groups: ChatCompletionMessageParam[][]) => groups.flat().some((message) => Array.isArray(message.content) && (message.content as ChatCompletionContentPart[]).some((part) => part.type === 'image_url'))
/** Pictures are large, and Groq takes three at most, so only the newest stay. */
function dropOldPictures(groups: ChatCompletionMessageParam[][]) {
  let left = 3
  for (let index = groups.length - 1; index >= 0; index--) for (const message of groups[index]!.toReversed()) {
    if (!Array.isArray(message.content)) continue
    message.content = (message.content as ChatCompletionContentPart[]).map((part) => (part.type === 'text' || (index >= groups.length - 2 && left-- > 0) ? part : { type: 'text', text: '[There was a picture here earlier.]' })) as never
  }
}
/** Makes the chat fit: the oldest messages go first, then old lookups, then the end of a long lookup. */
export function fit(groups: ChatCompletionMessageParam[][], room: number): ChatCompletionMessageParam[] {
  const kept = [...groups]
  while (kept.length > 1 && total(kept) > room) kept.shift()
  const last = kept.at(-1)!
  const newest = last.findLastIndex((message) => message.role === 'assistant')
  for (const [index, message] of last.entries()) {
    if (total(kept) <= room) break
    if (message.role === 'tool' && index < newest) message.content = '[Left out to save room. Look it up again if you need it.]'
  }
  for (const message of last.filter((item) => item.role === 'tool').sort((a, b) => size(b) - size(a))) {
    const over = total(kept) - room
    if (over <= 0) break
    const text = message.content as string
    if (text.length > 400) message.content = text.slice(0, Math.max(200, text.length - over - CUT.length)) + CUT
  }
  if (total(kept) > room) throw new UserError(TOO_LONG)
  const first = kept[0]?.[0]
  if (kept.length < groups.length && first && typeof first.content === 'string') first.content = `[Earlier messages in this chat were left out to save room.]\n\n${first.content}`
  return kept.flat()
}

const mentions = (error: InstanceType<typeof Groq.APIError>, pattern: RegExp) => pattern.test(`${error.message} ${JSON.stringify(error.error ?? '')}`)

export async function askGroq(request: { model: string; system: string; tools: string; messages: Param[] }, live: Live, signal: AbortSignal): Promise<Answer> {
  const groq = groqClient()
  const tools = toTools(request.tools)
  const fixed = request.system.length + JSON.stringify(tools).length
  let squeeze = 0.95
  let waits = 0
  let troubles = 0
  for (;;) {
    const groups = toGroups(request.messages)
    dropOldPictures(groups)
    const pictures = hasPictures(groups)
    const model = pictures ? PICTURE_MODEL : request.model
    const limit = limits.get(model) ?? FREE_LIMIT
    // The allowance for the reply counts towards the limit. A picture needs some of it on the free plan.
    const output = Math.min(16_000, Math.max(1_000, Math.floor(limit / (pictures && limit < 20_000 ? 8 : 4))))
    const messages = fit(groups, Math.floor((Math.min(limit, 110_000) * squeeze - output) * CHARS_PER_TOKEN) - fixed)
    try {
      const { data, response } = await groq.chat.completions.create({
        model, messages: [{ role: 'system', content: request.system }, ...messages], tools, stream: true, max_completion_tokens: output,
        ...(model.startsWith('openai/gpt-oss') && { reasoning_effort: limit < 20_000 ? 'low' as const : 'medium' as const }),
        ...(model.startsWith('qwen/') && { reasoning_effort: 'none' as const, reasoning_format: 'hidden' as const }),
      }, { signal, maxRetries: 0 }).withResponse()
      const allowed = Number(response.headers.get('x-ratelimit-limit-tokens'))
      if (allowed > 0) limits.set(model, allowed)
      return await read(data, model, live, signal)
    } catch (error) {
      if (signal.aborted || !(error instanceof Groq.APIError)) throw error
      if (mentions(error, /tool_use_failed|failed_generation|tool call validation/i)) throw new BadReply()
      if (error.status === 413 || mentions(error, /request too large/i)) {
        if (squeeze < 0.9) throw new UserError(TOO_LONG)
        const allowed = Number(/Limit (\d+)/i.exec(error.message)?.[1])
        if (allowed > 0) limits.set(model, allowed)
        squeeze = 0.75
      } else if (error.status === 429) {
        const seconds = Number(error.headers?.get('retry-after')) || 10
        if (seconds > LONGEST_WAIT) throw new UserError(`You have used up your Groq limit for now. It frees up in about ${inWords(seconds)}.`)
        if (++waits > 6) throw error
        live.activity(`Waiting about ${Math.ceil(seconds)} seconds for your Groq limit`)
        await pause(seconds * 1000, signal)
      } else if ((error.status ?? 0) >= 498 && ++troubles <= 2) await pause(1000 * troubles, signal)
      else throw error
    }
  }
}

async function read(stream: AsyncIterable<Groq.Chat.ChatCompletionChunk>, model: string, live: Live, signal: AbortSignal): Promise<Answer> {
  let text = ''
  let finish: string | null = null
  let thinking = false
  let usage: Groq.CompletionUsage | null | undefined
  const calls: { name: string; json: string }[] = []
  for await (const chunk of stream) {
    if (chunk.x_groq?.error) throw new BadReply()
    usage = chunk.x_groq?.usage ?? usage
    const choice = chunk.choices?.[0]
    if (!choice) continue
    finish = choice.finish_reason ?? finish
    const { reasoning, content, tool_calls } = choice.delta
    if (reasoning && !thinking) live.activity('Thinking')
    thinking ||= !!reasoning
    if (content) {
      text += content
      live.text(content)
    }
    for (const part of tool_calls ?? []) {
      if (!calls[part.index]) live.activity('Preparing the next step')
      const call = (calls[part.index] ??= { name: '', json: '' })
      call.name ||= part.function?.name ?? ''
      call.json += part.function?.arguments ?? ''
    }
  }
  // The library ends quietly when it is stopped or cut off, so check that the reply really finished.
  if (signal.aborted) throw new Error('Stopped')
  if (!finish) throw new BadReply()
  const content: Block[] = text.trim() ? [{ type: 'text', text }] : []
  for (const call of calls.filter(Boolean)) content.push({ type: 'tool_use', id: newId('call'), name: call.name, input: finish === 'length' ? {} : input(call.json) })
  if (!content.length && finish !== 'length') throw new BadReply()
  const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0
  return {
    model, content, stop: finish === 'length' ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn',
    usage: { input: (usage?.prompt_tokens ?? 0) - cached, output: usage?.completion_tokens ?? 0, read: cached, write: 0 },
  }
}
function input(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json || '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null))
  } catch { /* Asked for again below. */ }
  throw new BadReply()
}
