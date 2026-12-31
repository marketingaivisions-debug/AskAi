import './setup.ts'
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import type { StepView } from '../shared/types.ts'
import { fakeAi } from './fake-ai.ts'

const ai = await fakeAi()
process.env.ANTHROPIC_BASE_URL = ai.url
after(ai.close)

const { app } = await import('../server/app.ts')
const { all, one, run, saveSettings } = await import('../server/db.ts')
const { chatView, decide, recover, retry, sendMessage, settled, startChat, stop, watchChat } = await import('../server/agent.ts')
const { removeKey } = await import('../server/keys.ts')
const { listAccounts, changeAccounts } = await import('../server/accounts.ts')

const call = (method: string, path: string, value?: unknown, headers: Record<string, string> = {}) =>
  app.request(`http://localhost:4100${path}`, { method, headers: { host: 'localhost:4100', 'content-type': 'application/json', 'x-ask-ai': '1', ...headers }, ...(value !== undefined && { body: JSON.stringify(value) }) })
const connect = () => call('POST', '/api/key', { key: 'sk-ant-test-key-long-enough' })
const brightside = listAccounts().find((row) => row.name === 'Brightside Dental')!.id
const create = (name: string) => ({ name: 'create_contact', input: { sub_account_id: brightside, name } })
const people = (name: string) => all('SELECT id FROM contacts WHERE name = ?', name).length
const steps = (id: string) => chatView(id).messages.flatMap((message) => message.blocks ?? []).filter((block): block is StepView => block.type === 'step')
const words = (id: string) => chatView(id).messages.flatMap((message) => message.blocks ?? []).map((block) => (block.type === 'text' ? block.text : '')).join('|')
const begin = async (text: string, approval: 'ask' | 'auto' | 'full' = 'ask') => {
  const id = startChat({ text }, { approval })
  await settled(id)
  return id
}
beforeEach(async () => {
  ai.replies.length = 0
  ai.requests.length = 0
  await connect()
})

test('without a key, sending explains what to do and saves nothing', async () => {
  removeKey()
  const response = await call('POST', '/api/chats', { text: 'hello', approval: 'ask' })
  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /Add your API key/)
  assert.equal(all('SELECT id FROM chats').length, 0)
})
test('a wrong key is refused, not kept, and never repeated back', async () => {
  removeKey()
  const response = await call('POST', '/api/key', { key: 'sk-ant-wrong-key-wrong-key' })
  const text = await response.text()
  assert.equal(response.status, 400)
  assert.match(text, /not accepted/)
  assert.doesNotMatch(text, /wrong-key/)
  assert.equal((await (await call('GET', '/api/boot')).json()).ai.connected, false)
})
test('the key saved in the app wins over one set on the computer', async () => {
  process.env.ANTHROPIC_AUTH_TOKEN = 'some-other-token-set-elsewhere'
  try {
    const id = await begin('hello')
    assert.equal(chatView(id).error, null)
  } finally {
    delete process.env.ANTHROPIC_AUTH_TOKEN
  }
})
test('a reply streams, is saved, and counts towards usage', async () => {
  ai.replies.push({ text: 'You have 12 sub-accounts today.' })
  const id = startChat({ text: 'How many sub-accounts do I have?' }, { approval: 'ask' })
  let streamed = ''
  const end = watchChat(id, (event) => { if (event.type === 'delta') streamed += event.text })
  await settled(id)
  end()
  assert.equal(streamed, 'You have 12 sub-accounts today.')
  const chat = chatView(id)
  assert.equal(chat.status, 'idle')
  assert.equal(chat.title, 'How many sub-accounts do I have?')
  assert.equal(chat.messages[0]!.text, 'How many sub-accounts do I have?')
  assert.equal(words(id), streamed)
  assert.ok(one<{ cost: number }>('SELECT cost FROM usage WHERE chat_id = ?', id)!.cost > 0)
})
test('reading runs on its own and the result goes back to the AI', async () => {
  ai.replies.push({ note: 'Looking that up.', calls: [{ name: 'list_sub_accounts', input: { search: 'dental' } }] }, { text: 'One match.' })
  const id = await begin('find the dentist')
  assert.equal(steps(id)[0]!.state, 'done')
  assert.match(words(id), /Looking that up/)
  assert.match(JSON.stringify(ai.requests[1]!.messages.at(-1)), /Brightside Dental/)
})
test('a change waits, runs once when approved twice, and only then', async () => {
  ai.replies.push({ calls: [create('Ada Waits')] }, { text: 'Added.' })
  const id = await begin('add Ada')
  assert.equal(chatView(id).status, 'waiting')
  assert.equal(people('Ada Waits'), 0)
  const answers = { [steps(id)[0]!.id]: 'approve' as const }
  decide(id, answers)
  assert.throws(() => decide(id, answers), /nothing waiting/)
  await settled(id)
  assert.equal(people('Ada Waits'), 1)
  assert.equal(chatView(id).status, 'idle')
})
test('a declined change never runs and the AI is told', async () => {
  ai.replies.push({ calls: [create('Dee Clined')] }, { text: 'Okay, I left it.' })
  const id = await begin('add Dee')
  decide(id, { [steps(id)[0]!.id]: 'decline' })
  await settled(id)
  assert.equal(people('Dee Clined'), 0)
  assert.equal(steps(id)[0]!.state, 'declined')
  assert.match(JSON.stringify(ai.requests[1]!.messages.at(-1)), /declined this/)
})
test('with several held changes, nothing runs until each has an answer', async () => {
  ai.replies.push({ calls: [create('First Held'), create('Second Held')] })
  const id = await begin('add two')
  const [first, second] = steps(id)
  decide(id, { [first!.id]: 'approve' })
  assert.equal(chatView(id).status, 'waiting')
  assert.equal(people('First Held'), 0)
  decide(id, { [second!.id]: 'decline' })
  await settled(id)
  assert.deepEqual([people('First Held'), people('Second Held')], [1, 0])
})
test('typing a new message instead of answering declines the held change', async () => {
  ai.replies.push({ calls: [create('Ig Nored')] }, { text: 'Sure.' })
  const id = await begin('add Ig')
  sendMessage(id, { text: 'actually, never mind' })
  await settled(id)
  assert.equal(chatView(id).status, 'idle')
  assert.equal(people('Ig Nored'), 0)
  assert.equal(steps(id)[0]!.state, 'declined')
})
test('approve for me runs changes but still holds messages', async () => {
  const contact = one<{ id: string }>('SELECT id FROM contacts WHERE account_id = ?', brightside)!.id
  ai.replies.push({ calls: [create('Auto Added')] }, { calls: [{ name: 'send_message', input: { contact_id: contact, channel: 'SMS', body: 'Hi' } }] })
  const id = await begin('add and text', 'auto')
  assert.equal(people('Auto Added'), 1)
  assert.equal(chatView(id).status, 'waiting')
})
test('switching a sub-account off while a change waits stops it, even after approval', async () => {
  ai.replies.push({ calls: [create('Too Late')] })
  const id = await begin('add Too Late')
  changeAccounts([brightside], { askAi: false })
  decide(id, { [steps(id)[0]!.id]: 'approve' })
  await settled(id)
  changeAccounts([brightside], { askAi: true })
  assert.equal(people('Too Late'), 0)
  assert.equal(steps(id)[0]!.state, 'failed')
})
test('a chat waiting for approval survives a restart', async () => {
  ai.replies.push({ calls: [create('Still Here')] })
  const id = await begin('add Still Here')
  recover()
  assert.equal(chatView(id).status, 'waiting')
  decide(id, { [steps(id)[0]!.id]: 'approve' })
  await settled(id)
  assert.equal(people('Still Here'), 1)
})
test('a chat cut off in the middle of an action can go on without repeating it', async () => {
  ai.replies.push({ calls: [create('Half Done')] })
  const id = await begin('add Half Done')
  // As if the app closed right after approval, before the result was saved.
  run(`UPDATE messages SET meta = replace(meta, '"waiting"', '"running"') WHERE chat_id = ?`, id)
  run(`UPDATE chats SET status = 'running' WHERE id = ?`, id)
  recover()
  assert.equal(chatView(id).status, 'error')
  retry(id)
  await settled(id)
  assert.equal(chatView(id).status, 'idle')
  assert.equal(people('Half Done'), 0)
  assert.match(JSON.stringify(ai.requests.at(-1)!.messages), /may or may not have happened/)
})
test('settings changed mid-chat do not edit what was already sent', async () => {
  ai.replies.push({ text: 'Hi.' }, { text: 'Hi again.' })
  const id = await begin('hello there')
  saveSettings({ name: 'Someone Else', instructions: 'Be brief' })
  await call('PATCH', `/api/chats/${id}`, { approval: 'full' })
  sendMessage(id, { text: 'and again' })
  await settled(id)
  assert.equal(chatView(id).error, null)
  assert.match(JSON.stringify(ai.requests[1]!.messages.at(-1)), /Full access/)
})
test('a failed request shows why and can be tried again', async () => {
  ai.replies.push({ status: 429, type: 'rate_limit_error', message: 'slow down' }, { text: 'Now it works.' })
  const id = await begin('try me')
  assert.match(chatView(id).error!, /too many requests/)
  retry(id)
  await settled(id)
  assert.match(words(id), /Now it works/)
})
test('stop keeps what was written and the chat goes on', async () => {
  ai.replies.push({ text: 'Once upon a time', hang: true }, { text: 'Fine.' })
  const id = startChat({ text: 'tell a story' }, { approval: 'ask' })
  await new Promise<void>((resolve) => { const end = watchChat(id, (event) => { if (event.type === 'delta') { end(); resolve() } }) })
  stop(id)
  await settled(id)
  assert.equal(chatView(id).status, 'idle')
  assert.match(words(id), /Once upon a time.*You stopped/)
  sendMessage(id, { text: 'shorter please' })
  await settled(id)
  assert.match(words(id), /Fine\./)
})
test('an action cut off by the length limit does not run', async () => {
  ai.replies.push({ calls: [create('Cut Off')], stop: 'max_tokens' }, { text: 'Continuing.' })
  const id = await begin('add Cut Off', 'full')
  assert.equal(people('Cut Off'), 0)
  sendMessage(id, { text: 'go on' })
  await settled(id)
  assert.equal(chatView(id).error, null)
})
test('the monthly limit pauses new messages until extra usage is on', async () => {
  saveSettings({ monthlyLimit: 1 })
  run('INSERT INTO usage (model, input, output, cache_read, cache_write, cost, created_at) VALUES (?, 0, 0, 0, 0, 2, ?)', 'claude-opus-5-6', Date.now())
  assert.equal((await call('POST', '/api/chats', { text: 'hi', approval: 'ask' })).status, 402)
  await call('PATCH', '/api/settings', { extraUsage: true })
  const allowed = await call('POST', '/api/chats', { text: 'hi', approval: 'ask' })
  assert.equal(allowed.status, 200)
  await settled((await allowed.json()).id)
  saveSettings({ monthlyLimit: 20, extraUsage: false })
})
test('attached files reach the AI, and mislabelled ones are refused', async () => {
  const upload = (name: string, content: Uint8Array<ArrayBuffer>) => {
    const form = new FormData()
    form.append('file', new File([content], name))
    return app.request('http://localhost:4100/api/files', { method: 'POST', body: form, headers: { host: 'localhost:4100', 'x-ask-ai': '1' } })
  }
  const note = await (await upload('note.txt', new TextEncoder().encode('the code word is heron'))).json()
  assert.equal((await upload('fake.png', new TextEncoder().encode('not a picture'))).status, 400)
  const id = startChat({ text: 'what is in this?', fileIds: [note.id] }, { approval: 'ask' })
  await settled(id)
  assert.match(JSON.stringify(ai.requests[0]!.messages), /code word is heron/)
  assert.deepEqual(chatView(id).messages[0]!.files!.map((file) => file.name), ['note.txt'])
})
test('deleting a chat while it is working is safe', async () => {
  ai.replies.push({ text: 'Working on it', hang: true })
  const id = startChat({ text: 'long job' }, { approval: 'ask' })
  assert.equal((await call('DELETE', `/api/chats/${id}`)).status, 200)
  assert.equal(all('SELECT id FROM messages WHERE chat_id = ?', id).length, 0)
})
test('other websites cannot use the app', async () => {
  assert.equal((await call('GET', '/api/boot', undefined, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await call('GET', '/api/boot', undefined, { host: 'evil.example' })).status, 403)
  assert.equal((await call('DELETE', '/api/chats', undefined, { 'x-ask-ai': '' })).status, 403)
})
test('files made by the AI download instead of running in the app', async () => {
  ai.replies.push({ calls: [{ name: 'create_file', input: { name: 'page.html', content: '<script>alert(1)</script>' } }] })
  await begin('make a page')
  const [asset] = await (await call('GET', '/api/assets')).json()
  const response = await call('GET', `/api/files/${asset.id}`)
  assert.match(response.headers.get('content-type')!, /text\/plain/)
  assert.match(response.headers.get('content-disposition')!, /^attachment/)
  assert.match(response.headers.get('content-security-policy')!, /sandbox/)
})
