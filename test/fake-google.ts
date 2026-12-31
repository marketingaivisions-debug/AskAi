// A stand-in for Google AI Studio: the same streaming format, scripted replies, and the refusals that matter.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/** The shape of the keys AI Studio makes now. Made up. */
export const TEST_GOOGLE_KEY = 'AQ.test-key_for.the-stand-in_only'
export type GoogleReply =
  | { text?: string; calls?: { name: string; args: Record<string, unknown> }[]; finish?: string; blocked?: boolean; hang?: boolean; thought?: string; slow?: number; cut?: boolean }
  | { status: number; message: string; reason?: string; retryDelay?: string; quotaId?: string }
interface Part { text?: string; thought?: boolean; thoughtSignature?: string; functionCall?: { id?: string; name: string; args: unknown }; functionResponse?: { id?: string; name: string; response: Record<string, unknown> }; inlineData?: { mimeType: string; data: string } }
/** A one-pixel picture. */
export const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
export interface GoogleSent { contents: { role: string; parts: Part[] }[]; systemInstruction: unknown; tools: { functionDeclarations: { name: string; parametersJsonSchema: unknown }[] }[]; generationConfig: Record<string, unknown> }

const MODELS: [string, string, string?][] = [
  ['gemini-3.8-flash', 'Gemini 3.8 Flash'], ['gemini-helium', 'Gemini Helium'], ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite'], ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'], ['gemini-3.6-flash', 'Gemini 3.6 Flash'],
  ['gemini-3.1-flash-lite', 'Gemini 3.1 Flash-Lite'], ['gemini-4-carbon', 'Gemini 4 Carbon'], ['gemini-3.8-flash-image', 'Gemini 3.8 Flash Image'], ['gemini-2.5-flash', 'Gemini 2.5 Flash'], ['gemini-nano-banana-3', 'Nano Banana 3'], ['gemini-embedding-2', 'Gemini Embedding 2', 'embedContent'],
]
const KEYWORDS = ['type', 'format', 'title', 'description', 'enum', 'items', 'minItems', 'maxItems', 'minimum', 'maximum', 'anyOf', 'required', 'additionalProperties', 'properties']
function badKeyword(schema: unknown): string | undefined {
  if (!schema || typeof schema !== 'object') return
  for (const [key, value] of Object.entries(schema)) {
    if (!KEYWORDS.includes(key)) return key
    const inner = key === 'properties' ? Object.values(value as object) : key === 'items' ? [value] : []
    for (const item of inner) { const bad = badKeyword(item); if (bad) return bad }
  }
}

export async function fakeGoogle(options: { answer?: (sent: GoogleSent) => GoogleReply; pause?: number } = {}) {
  const replies: GoogleReply[] = []
  const requests: GoogleSent[] = []
  /** Busy models answer 503, as Google does when one is overloaded. Late ones take that many milliseconds to start. */
  const state = { busy: [] as string[], silent: [] as string[], missing: [] as string[], late: {} as Record<string, number>, used: [] as string[], calls: 0, noExtras: false, single: [] as { model: string; contents: unknown; tools?: Record<string, object>[]; generationConfig?: Record<string, unknown> }[], keyError: null as null | { status: number; message: string; reason?: string } }
  let ids = 0

  function problem({ contents, tools }: GoogleSent, model: string): string | null {
    for (const tool of tools[0]!.functionDeclarations) { const bad = badKeyword(tool.parametersJsonSchema); if (bad) return `Unknown name "${bad}" at tools` }
    if (contents[0]?.role !== 'user') return 'The first message must come from the user'
    const turn = contents.findLastIndex((item) => item.role === 'user' && !item.parts.some((part) => part.functionResponse))
    for (const [index, { role, parts }] of contents.entries()) {
      if (!parts.length) return 'contents.parts must not be empty'
      const calls = parts.flatMap((part) => (part.functionCall ? [part] : []))
      const answers = parts.flatMap((part) => (part.functionResponse ? [part.functionResponse] : []))
      if (role === 'model' && calls.length) {
        const signature = calls[0]!.thoughtSignature
        if (signature && signature !== 'skip_thought_signature_validator' && !Buffer.from(signature, 'base64').toString().startsWith(model)) return 'Thought signature is not valid.'
        if (index > turn && !signature) return `Function call ${calls[0]!.functionCall!.name} in the ${index}. content block is missing a thought_signature.`
        const next = contents[index + 1]?.parts.flatMap((part) => (part.functionResponse ? [part.functionResponse] : [])) ?? []
        if (next.length !== calls.length) return 'Please ensure that the number of function response parts is equal to the number of function call parts of the function call turn.'
        if (next.some((answer, place) => answer.name !== calls[place]!.functionCall!.name || answer.id !== calls[place]!.functionCall!.id)) return 'function response does not match its function call'
      }
      if (answers.length && !contents[index - 1]?.parts.some((part) => part.functionCall)) return 'function response turn must come immediately after a function call turn'
    }
    return null
  }

  const server = createServer(async (req, res) => {
    state.calls++
    const fail = (code: number, message: string, details: object[] = [], status = 'INVALID_ARGUMENT') => res.writeHead(code, { 'content-type': req.method === 'POST' ? 'text/event-stream' : 'application/json' }).end(JSON.stringify({ error: { code, message, status, details } }, null, 1))
    if (state.keyError) return fail(state.keyError.status, state.keyError.message, state.keyError.reason ? [{ reason: state.keyError.reason }] : [])
    if (req.headers['x-goog-api-key'] !== TEST_GOOGLE_KEY) return fail(400, 'API key not valid. Please pass a valid API key.', [{ reason: 'API_KEY_INVALID' }])
    if (req.method === 'GET') {
      if (!req.url!.startsWith('/v1/models?')) return fail(404, `Unknown path ${req.url}`)
      const models = MODELS.filter(([name]) => !state.missing.includes(name)).map(([name, displayName, method = 'generateContent']) => ({ name: `models/${name}`, displayName, supportedGenerationMethods: [method, 'countTokens'] }))
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models }))
    }
    const once = /^\/v1\/models\/(gemini-[\w.-]+):generateContent$/.exec(req.url!)?.[1]
    if (once) {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const sent = JSON.parse(raw) as { contents: { parts: { text: string }[] }[]; tools?: Record<string, object>[]; generationConfig?: Record<string, unknown> }
      state.single.push({ model: once, ...sent })
      if (state.noExtras) return fail(429, 'You exceeded your current quota. Quota exceeded for metric, limit: 0', [], 'RESOURCE_EXHAUSTED')
      if (state.busy.includes(once)) return fail(503, 'This model is currently experiencing high demand.', [], 'UNAVAILABLE')
      const words = sent.contents[0]!.parts[0]!.text
      const picture = /image|banana/.test(once)
      if (picture !== (JSON.stringify(sent.generationConfig?.responseModalities) === '["IMAGE"]')) return fail(400, 'The requested combination of response modalities is not supported by this model')
      if (options.pause) await new Promise((resolve) => setTimeout(resolve, options.pause! * 20))
      const candidate = picture ? { content: { role: 'model', parts: [{ inlineData: { mimeType: 'image/png', data: PIXEL } }] } }
        : sent.tools?.[0]?.googleSearch ? {
            content: { role: 'model', parts: [{ text: 'Found on the web: three local rivals offer a free first visit.' }] },
            groundingMetadata: { webSearchQueries: ['local rivals'], searchEntryPoint: { renderedContent: '<style>a{color:#1a0dab;font:14px sans-serif}</style><a href="https://www.google.com/search?q=local+rivals">local rivals</a>' }, groundingChunks: [{ web: { uri: 'https://news.example.org/rivals', title: 'news.example.org' } }, { web: { uri: 'https://guide.example.net/prices', title: 'guide.example.net' } }] },
          }
          : { content: { role: 'model', parts: [{ text: 'The page lists three plans.' }] }, urlContextMetadata: { urlMetadata: [{ retrievedUrl: /https?:\/\/[^\s,]+/.exec(words)?.[0], urlRetrievalStatus: /locked/.test(words) ? 'URL_RETRIEVAL_STATUS_ERROR' : 'URL_RETRIEVAL_STATUS_SUCCESS' }] } }
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ candidates: [{ index: 0, finishReason: 'STOP', ...candidate }], usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 100 } }))
    }
    const model = /^\/v1\/models\/(gemini-[\w.-]+):streamGenerateContent\?alt=sse$/.exec(req.url!)?.[1]
    if (!model || state.missing.includes(model)) return fail(404, `Unknown path ${req.url}`)
    state.used.push(model)
    if (state.silent.includes(model)) return
    if (state.busy.includes(model)) return fail(503, 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.', [], 'UNAVAILABLE')
    let raw = ''
    for await (const chunk of req) raw += chunk
    if (state.late[model]) await new Promise((resolve) => setTimeout(resolve, state.late[model]))
    if (res.destroyed) return
    const sent = JSON.parse(raw) as GoogleSent
    requests.push(sent)
    const wrong = problem(sent, model)
    if (wrong) return fail(400, wrong)
    const reply = replies.shift() ?? options.answer?.(sent) ?? { text: 'Done.' }
    if ('status' in reply) return fail(reply.status, reply.message, [...(reply.quotaId ? [{ violations: [{ quotaId: reply.quotaId }] }] : []), ...(reply.retryDelay ? [{ retryDelay: reply.retryDelay }] : [])], 'RESOURCE_EXHAUSTED')
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = async (value: object) => {
      if (options.pause) await new Promise((resolve) => setTimeout(resolve, options.pause))
      res.write(`data: ${JSON.stringify(value)}\n\n`)
    }
    if (reply.blocked) { await send({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }); return void res.end() }
    const parts = (value: Part[], extra = {}) => ({ candidates: [{ index: 0, content: { role: 'model', parts: value }, ...extra }] })
    if (reply.thought) await send(parts([{ text: reply.thought, thought: true }]))
    if (reply.slow) await new Promise((resolve) => setTimeout(resolve, reply.slow))
    for (const piece of reply.text?.match(/.{1,12}/gs) ?? []) await send(parts([{ text: piece }]))
    if (reply.hang) return
    if (reply.cut) return void res.end()
    if (reply.calls) await send(parts(reply.calls.map((call, index) => ({ functionCall: { id: `g${++ids}`, ...call }, ...(index === 0 && { thoughtSignature: Buffer.from(`${model} ${ids}`).toString('base64') }) }))))
    await send({ ...parts([{ text: '' }], { finishReason: reply.finish ?? 'STOP' }), usageMetadata: { promptTokenCount: 3000, cachedContentTokenCount: 1000, candidatesTokenCount: 150, thoughtsTokenCount: 50 } })
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, replies, requests, state, close: () => { server.closeAllConnections(); server.close() } }
}
