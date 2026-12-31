import './setup.ts'
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import type { StepView } from '../shared/types.ts'
import { fakeAi } from './fake-ai.ts'
import { DEEPSEEK_KEY, fakeDeepSeek } from './fake-deepseek.ts'
import { fakeGoogle, TEST_GOOGLE_KEY } from './fake-google.ts'
import { fakeGroq, TEST_KEY } from './fake-groq.ts'

const deepseek = await fakeDeepSeek(), claude = await fakeAi(), google = await fakeGoogle(), groq = await fakeGroq()
process.env.DEEPSEEK_BASE_URL = deepseek.url
process.env.ANTHROPIC_BASE_URL = claude.url
process.env.GOOGLE_GEMINI_BASE_URL = google.url
process.env.GROQ_BASE_URL = groq.url
after(() => { deepseek.close(); claude.close(); google.close(); groq.close() })

const { app } = await import('../server/app.ts')
const { all, one } = await import('../server/db.ts')
const { chatView, decide, retry, sendMessage, settled, startChat, stop, watchChat } = await import('../server/agent.ts')
const { toDeepSeek } = await import('../server/deepseek.ts')
const { toolDefinitions } = await import('../server/tools.ts')
const { findKey } = await import('../shared/keys.ts')

const call = (method: string, path: string, value?: unknown) =>
  app.request(`http://localhost:4100${path}`, { method, headers: { host: 'localhost:4100', 'content-type': 'application/json', 'x-ask-ai': '1' }, ...(value !== undefined && { body: JSON.stringify(value) }) })
const useKey = (key: string) => call('POST', '/api/key', { key })
const CLAUDE_KEY = 'sk-ant-test-key-long-enough'
const person = (name: string, extra = {}) => ({ name: 'create_contact', input: { sub_account_id: 'acc_01', name, ...extra } })
const people = (name: string) => all('SELECT id FROM contacts WHERE name = ?', name).length
const blocks = (id: string) => chatView(id).messages.flatMap((message) => message.blocks ?? [])
const steps = (id: string) => blocks(id).filter((block): block is StepView => block.type === 'step')
const words = (id: string) => blocks(id).map((block) => (block.type === 'text' ? block.text : '')).join('|')
const begin = async (text: string, approval: 'ask' | 'auto' | 'full' = 'ask', fileIds?: string[]) => {
  const id = startChat({ text, fileIds }, { approval })
  await settled(id)
  return id
}
const say = async (id: string, text: string) => { sendMessage(id, { text }); await settled(id) }
const upload = async (name: string, type: string, body: string | Uint8Array<ArrayBuffer>) => {
  const form = new FormData()
  form.append('file', new File([body], name, { type }))
  const response = await app.request('http://localhost:4100/api/files', { method: 'POST', headers: { host: 'localhost:4100', 'x-ask-ai': '1' }, body: form })
  assert.equal(response.status, 200)
  return ((await response.json()) as { id: string }).id
}
const last = () => deepseek.requests.at(-1)!
beforeEach(async () => {
  deepseek.replies.length = deepseek.requests.length = deepseek.headers.length = deepseek.uploads.length = 0
  Object.assign(deepseek.state, { credit: true, unreadable: 0 })
  assert.equal((await useKey(DEEPSEEK_KEY)).status, 200)
})

test('a DeepSeek key switches the app to DeepSeek and is never sent back', async () => {
  const text = await (await call('GET', '/api/boot')).text()
  assert.deepEqual(JSON.parse(text).ai, { connected: true, source: 'saved', provider: 'DeepSeek', model: 'deepseek-flash' })
  assert.ok(!text.includes(DEEPSEEK_KEY))
})
test('a wrong key, or an account without credit, is refused in plain words', async () => {
  const wrong = await useKey('sk-0000000000000000000000000000000000')
  assert.equal(wrong.status, 400)
  assert.match((await wrong.json()).error, /not accepted by DeepSeek.*platform\.deepseek\.com\/api_keys/)
  await call('DELETE', '/api/key')
  deepseek.state.credit = false
  assert.match((await (await useKey(DEEPSEEK_KEY)).json()).error, /key works, but its account has no credit.*top_up/)
  assert.equal(JSON.parse(await (await call('GET', '/api/boot')).text()).ai.connected, false)
})
test('keys of other services that start the same are not taken for DeepSeek', () => {
  for (const key of [`sk-proj-${'a1'.repeat(24)}`, `sk-or-v1-${'a1'.repeat(24)}`, `sk-${'a1'.repeat(10)}T3BlbkFJ${'a1'.repeat(10)}`, 'sk-short', `risk-${'a1'.repeat(16)}`, `task_sk-${'a1'.repeat(16)}`]) assert.equal(findKey(key), null, key)
  assert.equal(findKey(CLAUDE_KEY)?.provider, 'Claude')
  assert.deepEqual(findKey(`export DEEPSEEK_API_KEY="${DEEPSEEK_KEY}"`), { provider: 'DeepSeek', key: DEEPSEEK_KEY })
})
test('nothing set on the computer for Claude reaches DeepSeek', async (t) => {
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'sk-ant-secret-one-secret-one', ANTHROPIC_AUTH_TOKEN: 'sk-ant-secret-two-secret-two', ANTHROPIC_CUSTOM_HEADERS: 'x-private: secret-three\nX-Other: secret-four' })
  t.after(() => { for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']) delete process.env[name] })
  await useKey(DEEPSEEK_KEY)
  deepseek.replies.push({ calls: [{ name: 'web_search', input: { question: 'news' } }] }, { found: [{ title: 'A', url: 'https://a.example.org/' }], text: 'News.' }, { text: 'Hi.' })
  const id = await begin('hello', 'ask', [await upload('a.pdf', 'application/pdf', '%PDF-1.4 headers')])
  assert.equal(chatView(id).error, null)
  assert.ok(deepseek.headers.length >= 5)
  assert.doesNotMatch(JSON.stringify(deepseek.headers), /secret|x-private|x-other|x-api-key/i)
})
test('a reply streams with all tools, its thinking stays private, and the cost is counted', async () => {
  deepseek.replies.push({ text: 'Hello from DeepSeek, nice to meet you.' })
  const id = startChat({ text: 'hello' }, { approval: 'ask' })
  const pieces: string[] = [], activity: string[] = []
  const off = watchChat(id, (event) => { if (event.type === 'delta') pieces.push(event.text); if (event.type === 'activity') activity.push(event.label) })
  await settled(id)
  off()
  assert.ok(pieces.length > 1)
  assert.deepEqual(activity, ['Thinking'])
  assert.equal(words(id), 'Hello from DeepSeek, nice to meet you.')
  assert.doesNotMatch(await (await call('GET', `/api/chats/${id}`)).text(), /PRIVATE THOUGHTS/)
  assert.deepEqual([last().model, last().thinking?.type, last().tools.length], ['deepseek-flash', 'adaptive', toolDefinitions().length])
  const { input, output, cache_read, cost } = one<{ input: number; output: number; cache_read: number; cost: number }>('SELECT * FROM usage WHERE chat_id = ?', id)!
  assert.deepEqual([input, output, cache_read], [1000, 500, 2000])
  assert.ok(Math.abs(cost - (1000 * 0.3 + 500 * 1.2 + 2000 * 0.006) / 1e6) < 1e-12)
})
test('an action waits for a yes, runs once, and the thinking goes back with it', async () => {
  deepseek.replies.push({ text: 'I will add them.', calls: [person('Deep One', { email: null })] }, { text: 'Added.' }, { text: 'Yes, still here.' })
  const id = await begin('add Deep One')
  assert.equal(chatView(id).status, 'waiting')
  assert.equal(people('Deep One'), 0)
  decide(id, { [steps(id)[0]!.id]: 'approve' })
  await settled(id)
  assert.deepEqual([chatView(id).error, people('Deep One'), steps(id)[0]!.state], [null, 1, 'done'])
  await say(id, 'are you there?')
  assert.equal(chatView(id).error, null)
  assert.equal(last().thinking?.type, 'adaptive')
  assert.equal(JSON.stringify(last().messages).match(/PRIVATE THOUGHTS/g)!.length, 2)
  assert.equal(deepseek.requests.length, 3)
})
test('a failed action is told to DeepSeek in words, because it does not look at the mark', async () => {
  deepseek.replies.push({ calls: [{ name: 'create_contact', input: { sub_account_id: 'acc_nowhere', name: 'Nobody' } }] }, { text: 'That did not work.' })
  const id = await begin('add Nobody', 'full')
  assert.equal(chatView(id).error, null)
  assert.match(JSON.stringify(last().messages.at(-1)), /"text":"Error:"/)
})
test('a chat moves between DeepSeek and the other services, even while a change waits', async () => {
  google.replies.push({ calls: [{ name: 'create_contact', args: { sub_account_id: 'acc_01', name: 'From Google' } }] })
  await useKey(TEST_GOOGLE_KEY)
  const id = await begin('add someone')
  const approve = async () => { decide(id, { [steps(id).at(-1)!.id]: 'approve' }); await settled(id); assert.equal(chatView(id).error, null) }
  // Another service wrote part of this chat, so DeepSeek answers without thinking.
  await useKey(DEEPSEEK_KEY)
  await approve()
  assert.equal(last().thinking?.type, 'disabled')
  deepseek.replies.push({ calls: [person('From DeepSeek')] })
  await say(id, 'and another')
  await useKey(CLAUDE_KEY)
  claude.replies.push({ text: 'ok', note: 'a note of Claude' })
  await approve()
  await useKey(TEST_KEY)
  await say(id, 'on Groq')
  await useKey(DEEPSEEK_KEY)
  await say(id, 'back again')
  assert.equal(chatView(id).error, null)
  assert.doesNotMatch(JSON.stringify(last()), /a note of Claude|"google"/)
  assert.deepEqual([people('From Google'), people('From DeepSeek')], [1, 1])
  assert.equal(deepseek.requests.length, 3)
})
test('the thinking of DeepSeek is not sent to Claude, Groq or Google', async () => {
  const id = await begin('hello')
  for (const [key, sent] of [[CLAUDE_KEY, claude], [TEST_KEY, groq], [TEST_GOOGLE_KEY, google]] as const) {
    await useKey(key)
    await say(id, 'go on')
    assert.equal(chatView(id).error, null)
    assert.doesNotMatch(JSON.stringify(sent.requests.at(-1)), /PRIVATE THOUGHTS|"deepseek"/)
  }
})
test('a stopped reply is kept, and the chat goes on', async () => {
  deepseek.replies.push({ text: 'Half a sent', hang: true })
  const id = startChat({ text: 'write' }, { approval: 'ask' })
  await new Promise<void>((resolve) => { const off = watchChat(id, (event) => { if (event.type === 'delta') { off(); resolve() } }) })
  stop(id)
  await settled(id)
  assert.match(words(id), /Half a sent.*You stopped/)
  await say(id, 'go on')
  assert.equal(chatView(id).error, null)
  assert.equal(last().thinking?.type, 'disabled')
})
test('a PDF is handed in once, read by its number, and pictures go along', async () => {
  const pdf = await upload('deal.pdf', 'application/pdf', '%PDF-1.4 once')
  const photo = await upload('photo.png', 'image/png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]))
  const note = await upload('note.txt', 'text/plain', 'plain words')
  const id = await begin('what are these?', 'ask', [pdf, photo, note])
  await say(id, 'and the price?')
  assert.equal(chatView(id).error, null)
  assert.deepEqual(deepseek.uploads.map((file) => file.name), ['deal.pdf'])
  assert.deepEqual(deepseek.uploads[0]!.fields, ['purpose', 'expires_after[anchor]', 'expires_after[seconds]', 'file'])
  const first = JSON.stringify(last().messages[0])
  assert.match(first, new RegExp(`"file_id":"${deepseek.uploads[0]!.id}"`))
  assert.match(first, /"media_type":"image\/png"/)
  assert.match(first, /plain words/)
  // DeepSeek has lost the file. It is handed in again instead of the chat getting stuck.
  deepseek.uploads.length = 0
  await say(id, 'once more')
  assert.equal(chatView(id).error, null)
  assert.equal(deepseek.uploads.length, 1)
})
test('a PDF that cannot be read is said so, and the chat goes on', async () => {
  deepseek.state.unreadable = 400
  const id = await begin('read this', 'ask', [await upload('locked.pdf', 'application/pdf', '%PDF-1.4 locked')])
  assert.equal(chatView(id).error, null)
  assert.match(JSON.stringify(last().messages), /PDF locked\.pdf could not be read/)
})
test('a file found by an action comes after the results', async () => {
  const { messages, files } = await toDeepSeek([
    { role: 'user', content: [{ type: 'text', text: 'read both' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'read_project_file', input: {} }, { type: 'tool_use', id: 'b', name: 'read_project_file', input: {} }] },
    { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'a', content: [{ type: 'document', title: 'plan.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERg==' } }] },
      { type: 'tool_result', tool_use_id: 'b', content: [{ type: 'document', title: 'plan.txt', source: { type: 'text', media_type: 'text/plain', data: 'the plan' } }] },
    ] },
    { role: 'user', content: [{ type: 'text', text: 'and?' }] },
  ], async () => 'file-1')
  assert.equal(files, true)
  assert.deepEqual(messages.map((message) => message.role), ['user', 'assistant', 'user'])
  assert.deepEqual((messages[2]!.content as { type: string }[]).map((block) => block.type), ['tool_result', 'tool_result', 'text', 'document', 'text', 'text'])
})
test('web search and opening a named page work with a DeepSeek key', async () => {
  const look = (input: object) => ({ calls: [{ name: 'web_search', input }] })
  deepseek.replies.push(look({ question: 'rivals near Reno' }), { found: [{ title: 'Rivals', url: 'https://news.example.org/rivals' }], text: 'Three rivals.' }, { text: 'There are three.' })
  const id = await begin('who are the rivals?')
  assert.deepEqual([steps(id)[0]!.state, steps(id)[0]!.sources], ['done', [{ title: 'Rivals', url: 'https://news.example.org/rivals' }]])
  // A request of its own: no chat, no tools of the app, no records.
  assert.deepEqual(deepseek.requests[1]!.tools, [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }])
  assert.equal(deepseek.requests[1]!.messages.length, 1)
  deepseek.replies.push(look({ question: 'plans?', url: 'https://shop.example.com/plans' }), { found: [{ title: '', url: 'https://shop.example.com/plans' }], text: 'Three plans.' }, { text: 'Three.' },
    look({ question: 'more?', url: 'https://shop.example.com/plans' }), { text: 'I cannot open it.' }, { text: 'Closed.' })
  const page = await begin('look at https://shop.example.com/plans')
  assert.deepEqual(steps(page)[0]!.sources, [{ title: 'shop.example.com', url: 'https://shop.example.com/plans' }])
  await say(page, 'look again')
  assert.match(steps(page)[1]!.result!, /could not be opened/)
})
test('no credit, a busy service and a refusal are explained, and trying again works', async () => {
  const id = await begin('hello')
  deepseek.state.credit = false
  await say(id, 'more')
  assert.match(chatView(id).error!, /DeepSeek did not reply.*no credit.*top_up/)
  deepseek.state.credit = true
  retry(id)
  await settled(id)
  assert.equal(chatView(id).error, null)
  deepseek.replies.push({ text: 'x', stop: 'refusal' })
  await say(id, 'again')
  assert.match(chatView(id).error!, /declined to answer/)
  deepseek.replies.push({ status: 400, type: '', message: 'Content Exists Risk' }, { status: 400, type: '', message: 'Content Exists Risk' })
  retry(id)
  await settled(id)
  assert.match(chatView(id).error!, /rejected the request: Content Exists Risk/)
})
test('a reply that breaks off is asked for again', async () => {
  deepseek.replies.push({ cut: true }, { text: 'Here now.' })
  const id = await begin('hello')
  assert.deepEqual([chatView(id).error, words(id)], [null, 'Here now.'])
})
test('the key never reaches the log', async (t) => {
  const lines: string[] = []
  const warn = t.mock.method(console, 'warn', (...parts: unknown[]) => void lines.push(parts.join(' ')))
  await useKey('sk-0000000000000000000000000000000000')
  deepseek.replies.push({ status: 400, type: '', message: `bad key ${DEEPSEEK_KEY} or ****0000` }, { text: 'ok' })
  await begin('hello')
  warn.mock.restore()
  assert.ok(lines.length >= 2)
  assert.doesNotMatch(lines.join('\n'), /sk-|0000/)
})
