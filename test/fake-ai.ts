// A stand-in for Claude. It speaks the same streaming format, plays back
// scripted replies, and rejects the mistakes the real service rejects.
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type Reply =
  | { text?: string; note?: string; calls?: { name: string; input: unknown }[]; stop?: string; hang?: boolean; found?: { title: string; url: string }[] }
  | { status: number; type: string; message: string }
export interface Sent { system: string; tools: unknown[]; messages: { role: string; content: { type: string; id?: string; tool_use_id?: string; is_error?: boolean; text?: string; content?: unknown; source?: { type: string } }[] }[] }

export async function fakeAi(options: { answer?: (sent: Sent) => Reply; pause?: number } = {}) {
  const replies: Reply[] = []
  const requests: Sent[] = []
  let ids = 0

  /** The rules that matter for a chat to keep working. */
  function problem(sent: Sent, previous: Sent | undefined): string | null {
    if (sent.messages.at(-1)?.role !== 'user') return 'conversation must end with a user message'
    for (const [index, message] of sent.messages.entries()) {
      const calls = message.role === 'assistant' ? message.content.filter((block) => block.type === 'tool_use').map((block) => block.id) : []
      const answers = (sent.messages[index + 1]?.content ?? []).filter((block) => block.type === 'tool_result').map((block) => block.tool_use_id)
      if (calls.some((id) => !answers.includes(id))) return 'tool_use ids were found without tool_result blocks immediately after'
      if (message.content.some((block) => block.source?.type === 'local')) return 'unknown source type'
    }
    // A chat without a reply in it is new, even when it starts with the same words as another.
    if (previous && sent.messages.length > 1 && previous.messages[0] && JSON.stringify(previous.messages[0]) === JSON.stringify(sent.messages[0])) {
      const start = JSON.stringify([previous.system, previous.tools, previous.messages])
      if (JSON.stringify([sent.system, sent.tools, sent.messages.slice(0, previous.messages.length)]) !== start) return 'thinking blocks: an earlier part of the conversation was edited'
    }
    return null
  }
  const wait = () => options.pause && new Promise((resolve) => setTimeout(resolve, options.pause))
  async function play(res: ServerResponse, reply: Exclude<Reply, { status: number }>) {
    const send = (type: string, value: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const usage = { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    send('message_start', { message: { id: `msg_${++ids}`, type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage } })
    let index = 0
    const block = async (content_block: object, deltas: object[]) => {
      send('content_block_start', { index, content_block })
      for (const delta of deltas) {
        await wait()
        send('content_block_delta', { index, delta })
      }
      send('content_block_stop', { index: index++ })
    }
    await block({ type: 'thinking', thinking: '', signature: '' }, [...(reply.note ? [{ type: 'thinking_delta', thinking: reply.note }] : []), { type: 'signature_delta', signature: `sig${ids}` }])
    if (reply.text && reply.hang) {
      send('content_block_start', { index, content_block: { type: 'text', text: '' } })
      send('content_block_delta', { index, delta: { type: 'text_delta', text: reply.text } })
      return
    }
    if (reply.found) {
      await block({ type: 'server_tool_use', id: `srvtoolu_${++ids}`, name: 'web_search', input: {} }, [{ type: 'input_json_delta', partial_json: '{"query":"x"}' }])
      await block({ type: 'web_search_tool_result', tool_use_id: `srvtoolu_${ids}`, content: reply.found.map((item) => ({ type: 'web_search_result', encrypted_content: 'x', page_age: null, ...item })) }, [])
    }
    if (reply.text) await block({ type: 'text', text: '' }, reply.text.match(/.{1,12}/gs)!.map((text) => ({ type: 'text_delta', text })))
    for (const call of reply.calls ?? []) await block({ type: 'tool_use', id: `toolu_${++ids}`, name: call.name, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(call.input) }])
    send('message_delta', { delta: { stop_reason: reply.stop ?? (reply.calls?.length ? 'tool_use' : 'end_turn'), stop_sequence: null }, usage: { output_tokens: 500 } })
    send('message_stop', {})
    res.end()
  }

  const state = { calls: 0 }
  const server = createServer(async (req, res) => {
    state.calls++
    const fail = (status: number, type: string, message: string) => res.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' }).end(JSON.stringify({ type: 'error', error: { type, message } }))
    if (req.headers.authorization !== 'Bearer sk-ant-test-key-long-enough') return fail(401, 'authentication_error', 'invalid key')
    if (req.method === 'GET') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ type: 'model', id: 'claude-opus-5-6' }))
    let raw = ''
    for await (const chunk of req) raw += chunk
    const sent = JSON.parse(raw) as Sent
    // Plain text is a short way to write one text block.
    for (const message of sent.messages) if (typeof message.content === 'string') message.content = [{ type: 'text', text: message.content }]
    const wrong = problem(sent, requests.at(-1))
    requests.push(sent)
    if (wrong) return fail(400, 'invalid_request_error', wrong)
    const reply = replies.shift() ?? options.answer?.(sent) ?? { text: 'Done.' }
    if ('status' in reply) return fail(reply.status, reply.type, reply.message)
    await play(res, reply)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, replies, requests, state,
    close: () => { server.closeAllConnections(); server.close() },
  }
}
