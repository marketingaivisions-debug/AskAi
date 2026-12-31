// A stand-in for DeepSeek: Claude's streaming format, with the refusals its own documentation describes.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Reply, Sent } from './fake-ai.ts'

export const DEEPSEEK_KEY = 'sk-MadeUpKeyForTheStandInOnly0000'
interface Part { type: string; id?: string; tool_use_id?: string; text?: string; signature?: string; content?: string | Part[]; source?: { type: string; file_id?: string; media_type?: string } }
export interface DeepSeekSent { model: string; system: string; thinking?: { type: string }; tools: { type?: string; name: string }[]; messages: { role: string; content: string | Part[] }[] }
type DeepSeekReply = Reply | { cut: true }

export async function fakeDeepSeek(options: { answer?: (sent: Sent) => Reply; pause?: number } = {}) {
  const replies: DeepSeekReply[] = []
  const requests: DeepSeekSent[] = []
  const headers: Record<string, unknown>[] = []
  const uploads: { id: string; name: string; fields: string[] }[] = []
  const state = { calls: 0, credit: true, unreadable: 0 }
  const signatures = new Set<string>()
  let ids = 0

  function problem(sent: DeepSeekSent, beta: string): [number, string] | null {
    for (const tool of sent.tools ?? []) {
      if (tool.type && !['deepseek_web_search', 'deepseek_read_url'].includes(tool.type)) return [422, `unknown tool type ${tool.type}`]
      if (!tool.type && Object.keys(tool).some((key) => !['name', 'description', 'input_schema'].includes(key))) return [422, 'unknown tool field']
    }
    if (sent.messages.at(-1)?.role !== 'user') return [400, 'the last message must be from the user']
    for (const [index, { role, content }] of sent.messages.entries()) {
      if (typeof content === 'string') continue
      if (!content.length) return [400, 'empty content']
      if (role === sent.messages[index - 1]?.role) return [400, 'two messages in a row from one side']
      const allowed = role === 'assistant' ? ['text', 'thinking', 'tool_use'] : ['text', 'image', 'document', 'tool_result']
      const strange = content.find((part) => !allowed.includes(part.type) || 'google' in part || 'deepseek' in part)
      if (strange) return [400, `unsupported content: ${JSON.stringify(strange).slice(0, 80)}`]
      if (content.some((part) => part.type === 'thinking' && !signatures.has(part.signature!))) return [400, 'thinking with an unknown signature']
      if (role === 'assistant' && sent.tools?.length && sent.thinking?.type !== 'disabled' && !content.some((part) => part.type === 'thinking')) return [400, 'the thinking content must be passed back in thinking mode']
      const calls = role === 'assistant' ? content.filter((part) => part.type === 'tool_use').map((part) => part.id) : []
      const next = sent.messages[index + 1]?.content
      const answers = (Array.isArray(next) ? next : []).filter((part) => part.type === 'tool_result').map((part) => part.tool_use_id)
      if (calls.some((id) => !answers.includes(id))) return [400, 'tool_use without a tool_result']
      if (content.findLastIndex((part) => part.type === 'tool_result') > content.findIndex((part) => part.type !== 'tool_result') && content.some((part) => part.type !== 'tool_result')) return [400, 'tool_result blocks must come first']
      const inner = content.flatMap((part) => (Array.isArray(part.content) ? part.content : []))
      if (inner.some((part) => !['text', 'image'].includes(part.type))) return [400, 'unsupported content in a tool_result']
      if ([...content, ...inner].some((part) => part.type === 'image' && part.source?.type !== 'base64')) return [400, 'unsupported image source']
      for (const part of content.filter((item) => item.type === 'document')) {
        if (part.source?.type !== 'file') return [400, 'unsupported document source']
        if (!beta.includes('files-api-2025-04-14')) return [400, 'missing beta header']
        if (!uploads.some((file) => file.id === part.source!.file_id)) return [400, 'file not found']
      }
    }
    return null
  }

  const server = createServer(async (req, res) => {
    state.calls++
    headers.push(req.headers)
    const json = (value: object, status = 200) => res.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' }).end(JSON.stringify(value))
    const fail = (status: number, message: string) => json({ error: { message, type: 'invalid_request_error' } }, status)
    if (req.headers.authorization !== `Bearer ${DEEPSEEK_KEY}`) return fail(401, 'Authentication Fails, Your api key: ****0000 is invalid')
    const path = req.url!.split('?')[0]
    if (req.method === 'GET' && path === '/user/balance') return json({ is_available: state.credit, balance_infos: [] })
    const pieces: Buffer[] = []
    for await (const piece of req) pieces.push(piece as Buffer)
    const raw = Buffer.concat(pieces)
    if (path === '/files') {
      const fields = [...raw.toString('latin1').matchAll(/ name="([^"]+)"/g)].map((match) => match[1]!)
      if (fields.at(-1) !== 'file' || fields[0] !== 'purpose') return fail(400, 'purpose must be sent before file')
      if (state.unreadable) return fail(state.unreadable, 'the file cannot be parsed')
      uploads.push({ id: `file-api-${++ids}`, name: /filename="([^"]+)"/.exec(raw.toString('utf8'))![1]!, fields })
      return json({ id: uploads.at(-1)!.id, object: 'file' })
    }
    if (path !== '/anthropic/v1/messages') return fail(404, 'Not Found')
    const sent = JSON.parse(raw.toString('utf8')) as DeepSeekSent
    requests.push(sent)
    if (!state.credit) return fail(402, 'Insufficient Balance')
    const wrong = problem(sent, String(req.headers['anthropic-beta'] ?? ''))
    if (wrong) return fail(...wrong)
    const plain = { ...sent, messages: sent.messages.map(({ role, content }) => ({ role, content: typeof content === 'string' ? [{ type: 'text', text: content }] : content.map((part) => (Array.isArray(part.content) ? { ...part, is_error: part.content[0]?.text === 'Error:' } : part)) })) }
    const reply = replies.shift() ?? options.answer?.(plain as Sent) ?? { text: 'Done.' }
    if ('status' in reply) return fail(reply.status, reply.message)

    const send = (type: string, value: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(': keep-alive\n\n')
    send('message_start', { message: { id: `msg_${++ids}`, type: 'message', role: 'assistant', model: sent.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, service_tier: 'standard' } } })
    // Its server gives up while the reply waits to begin: an error without a name, then nothing.
    if ('cut' in reply) return void res.end(`data: ${JSON.stringify({ error: { message: 'timed out' } })}\n\n`)
    let index = 0
    const block = async (content_block: object, deltas: object[] = []) => {
      send('content_block_start', { index, content_block })
      for (const delta of deltas) {
        if (options.pause) await new Promise((resolve) => setTimeout(resolve, options.pause))
        send('content_block_delta', { index, delta })
      }
      send('content_block_stop', { index: index++ })
    }
    if (sent.thinking?.type !== 'disabled') {
      const signature = `sig-${++ids}`
      signatures.add(signature)
      await block({ type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: 'PRIVATE THOUGHTS' }, { type: 'signature_delta', signature }])
    }
    if (reply.hang) {
      send('content_block_start', { index, content_block: { type: 'text', text: '' } })
      return void send('content_block_delta', { index, delta: { type: 'text_delta', text: reply.text } })
    }
    const web = sent.tools?.[0]?.type
    if (reply.found && web) {
      const id = `srvtoolu_${++ids}`
      const reading = web === 'deepseek_read_url'
      await block({ type: 'server_tool_use', id, name: web, input: { action: reading ? 'read_link' : 'search' }, caller: { type: 'direct' }, kind: 'search' })
      if (!reading) await block({ type: 'web_search_tool_result', tool_use_id: id, content: reply.found.map((page) => ({ type: 'web_search_result', encrypted_content: 'x', page_age: null, snippet: 's', site_name: null, ...page })), kind: 'search' })
      else for (const page of reply.found) await block({ type: 'web_fetch_tool_result', tool_use_id: id, content: { type: 'web_fetch_result', url: page.url, content: { type: 'document', source: { type: 'text', media_type: 'text/plain', data: '' }, title: page.title || null }, published_at: null }, kind: 'read_link', signature: 'x' })
    }
    if (reply.text) await block({ type: 'text', text: '' }, reply.text.match(/.{1,12}/gs)!.map((text) => ({ type: 'text_delta', text })))
    for (const call of reply.calls ?? []) await block({ type: 'tool_use', id: `call_00_${++ids}`, name: call.name, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(call.input) }])
    send('message_delta', { delta: { stop_reason: reply.stop ?? (reply.calls?.length ? 'tool_use' : 'end_turn'), stop_sequence: null }, usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 } })
    send('message_stop', {})
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, replies, requests, headers, uploads, state,
    close: () => { server.closeAllConnections(); server.close() },
  }
}
