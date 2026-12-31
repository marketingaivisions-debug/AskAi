// A stand-in for Groq: the same streaming format, scripted replies, and the refusals that matter.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export const TEST_KEY = 'gsk_test_key_for_the_stand_in_only'
export type GroqReply =
  | { text?: string; reasoning?: string; calls?: { name: string; input: unknown; raw?: string }[]; finish?: string; hang?: boolean; streamError?: string }
  | { status: number; message: string; code?: string; retryAfter?: number }
interface Message { role: string; content: string | { type: string; text?: string }[] | null; tool_call_id?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] }
export interface GroqSent { model: string; messages: Message[]; tools: { function: { name: string; parameters: { properties: Record<string, { type?: unknown }>; required?: string[] } } }[]; max_completion_tokens: number; reasoning_effort?: string }

export async function fakeGroq(options: { answer?: (sent: GroqSent) => GroqReply; pause?: number; tokensPerMinute?: number } = {}) {
  const replies: GroqReply[] = []
  const requests: GroqSent[] = []
  const state = { tokensPerMinute: options.tokensPerMinute ?? 8000, models: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'], blocked: false, calls: 0 }
  let ids = 0

  /** Every action needs its answer straight after it, and an answer needs its action. */
  function problem({ messages }: GroqSent): string | null {
    let open: string[] = []
    for (const message of messages) {
      if (message.role === 'tool') {
        if (!open.includes(message.tool_call_id!)) return 'tool message without a matching tool call'
        if (typeof message.content !== 'string') return 'tool content must be a string'
        open = open.filter((id) => id !== message.tool_call_id)
        continue
      }
      if (open.length) return 'tool call without an answer'
      if (message.role === 'user' && !message.content?.length) return 'user content is empty'
      open = message.tool_calls?.map((call) => call.id) ?? []
    }
    return open.length ? 'tool call without an answer' : null
  }

  const server = createServer(async (req, res) => {
    state.calls++
    const fail = (status: number, message: string, code = 'error', retryAfter?: number) => res.writeHead(status, { 'content-type': 'application/json', ...(retryAfter && { 'retry-after': String(retryAfter) }) }).end(JSON.stringify({ error: { message, type: 'invalid_request_error', code } }))
    if (state.blocked) return fail(403, 'Access denied')
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) return fail(401, 'Invalid API Key')
    if (req.method === 'GET' && req.url === '/openai/v1/models') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: state.models.map((id) => ({ id, object: 'model' })) }))
    if (req.url !== '/openai/v1/chat/completions') return fail(404, 'Unknown path')
    let raw = ''
    for await (const chunk of req) raw += chunk
    const sent = JSON.parse(raw) as GroqSent
    requests.push(sent)
    const pictures = sent.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((part) => part.type === 'image_url').length
    if (pictures && !sent.model.startsWith('qwen/')) return fail(400, 'this model does not support image input')
    if (pictures > 3) return fail(400, 'too many images')
    const tokens = Math.ceil(raw.replace(/data:image[^"]+/g, '').length / 4) + pictures * 2048 + sent.max_completion_tokens
    if (tokens > state.tokensPerMinute) return fail(413, `Request too large for model \`${sent.model}\` in organization \`org_x\` on tokens per minute (TPM): Limit ${state.tokensPerMinute}, Requested ${tokens}`, 'rate_limit_exceeded')
    const wrong = problem(sent)
    if (wrong) return fail(400, wrong)
    const reply = replies.shift() ?? options.answer?.(sent) ?? { text: 'Done.' }
    if ('status' in reply) return fail(reply.status, reply.message, reply.code, reply.retryAfter)
    // The real service checks an action against its description before passing it on.
    for (const call of reply.calls ?? []) {
      const tool = sent.tools.find((item) => item.function.name === call.name)
      if (!tool) return fail(400, `tool call validation failed: attempted to call tool '${call.name}' which was not in request.tools`, 'tool_use_failed')
      for (const [key, value] of Object.entries(call.input as object)) {
        if (value === null && !JSON.stringify(tool.function.parameters.properties[key]?.type ?? '').includes('null')) return fail(400, `tool call validation failed: ${key} must not be null`, 'tool_use_failed')
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'x-ratelimit-limit-tokens': String(state.tokensPerMinute) })
    const id = `chatcmpl-${++ids}`
    const send = async (delta: object, finish_reason: string | null = null, extra = {}) => {
      if (options.pause) await new Promise((resolve) => setTimeout(resolve, options.pause))
      res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: sent.model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`)
    }
    await send({ role: 'assistant', content: '' }, null, { x_groq: { id } })
    if (reply.reasoning) await send({ reasoning: reply.reasoning })
    for (const piece of reply.text?.match(/.{1,12}/gs) ?? []) await send({ content: piece })
    if (reply.hang) return
    if (reply.streamError) return void res.end(`data: ${JSON.stringify({ error: { message: reply.streamError, type: 'invalid_request_error', code: 'tool_use_failed' } })}\n\n`)
    for (const [index, call] of (reply.calls ?? []).entries()) {
      const json = call.raw ?? JSON.stringify(call.input)
      // In two pieces, because the format allows it.
      await send({ tool_calls: [{ index, id: `fc_${++ids}`, type: 'function', function: { name: call.name, arguments: json.slice(0, 10) } }] })
      if (json.length > 10) await send({ tool_calls: [{ index, function: { arguments: json.slice(10) } }] })
    }
    await send({}, reply.finish ?? (reply.calls?.length ? 'tool_calls' : 'stop'), { x_groq: { id, usage: { prompt_tokens: 3000, completion_tokens: 200, total_tokens: 3200, prompt_tokens_details: { cached_tokens: 1000 } } } })
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, replies, requests, state,
    close: () => { server.closeAllConnections(); server.close() },
  }
}
