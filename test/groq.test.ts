import './setup.ts'
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import type { StepView } from '../shared/types.ts'
import { fakeAi } from './fake-ai.ts'
import { fakeGroq, TEST_KEY } from './fake-groq.ts'

const groq = await fakeGroq()
const claude = await fakeAi()
process.env.GROQ_BASE_URL = groq.url
process.env.ANTHROPIC_BASE_URL = claude.url
after(() => { groq.close(); claude.close() })

const { app } = await import('../server/app.ts')
const { all, one } = await import('../server/db.ts')
const { chatView, decide, sendMessage, settled, startChat, stop, watchChat } = await import('../server/agent.ts')
const { toTools } = await import('../server/groq.ts')
const { EXTRA, toolDefinitions } = await import('../server/tools.ts')

const call = (method: string, path: string, value?: unknown) =>
  app.request(`http://localhost:4100${path}`, { method, headers: { host: 'localhost:4100', 'content-type': 'application/json', 'x-ask-ai': '1' }, ...(value !== undefined && { body: JSON.stringify(value) }) })
const useKey = (key: string) => call('POST', '/api/key', { key })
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
beforeEach(async () => {
  groq.replies.length = 0
  groq.requests.length = 0
  groq.state.tokensPerMinute = 8000
  assert.equal((await useKey(TEST_KEY)).status, 200)
})

test('a Groq key switches the app to Groq and is never sent back', async () => {
  const text = await (await call('GET', '/api/boot')).text()
  assert.deepEqual(JSON.parse(text).ai, { connected: true, source: 'saved', provider: 'Groq', model: 'openai/gpt-oss-120b' })
  assert.doesNotMatch(text, /gsk_/)
})
test('a wrong Groq key is refused in plain words', async () => {
  const wrong = await useKey('gsk_not_the_right_key_at_all')
  assert.equal(wrong.status, 400)
  assert.match((await wrong.json()).error, /not accepted by Groq.*console\.groq\.com\/keys/)
})
test('text that is not a key is caught here and never sent to any service', async () => {
  await call('DELETE', '/api/key')
  const before = [groq.state.calls, claude.state.calls]
  for (const text of ['https://console.groq.com/keys-page', 'my-private-password-1234567', 'gsk_short', 'sk-proj-something-for-another-service', '']) {
    const response = await useKey(text)
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /start with gsk_/)
  }
  assert.deepEqual([groq.state.calls, claude.state.calls], before)
})
test('a key pasted with other text around it still connects', async () => {
  for (const text of [`  ${TEST_KEY}\n`, `"${TEST_KEY}"`, `export GROQ_API_KEY=${TEST_KEY}`, `\u200b${TEST_KEY}\u200b`]) {
    await call('DELETE', '/api/key')
    assert.equal((await useKey(text)).status, 200, JSON.stringify(text.replace(TEST_KEY, 'KEY')))
  }
})
test('a key that Groq blocks, or that cannot use the model, says what to do', async () => {
  await call('DELETE', '/api/key')
  groq.state.models = ['some/other-model']
  assert.match((await (await useKey(TEST_KEY)).json()).error, /accepted this key, but it cannot use the model openai\/gpt-oss-120b/)
  groq.state.models = ['openai/gpt-oss-120b']
  groq.state.blocked = true
  assert.match((await (await useKey(TEST_KEY)).json()).error, /VPN/)
  groq.state.blocked = false
  assert.equal((await (await call('GET', '/api/boot')).json()).ai.connected, false)
})
test('a lookup runs, and the answer arrives with its cost', async () => {
  groq.replies.push({ reasoning: 'I need the deals.', calls: [{ name: 'list_opportunities', input: { sub_account_id: 'acc_01' } }] }, { text: 'There are six deals.' })
  const id = await begin('show the pipeline')
  assert.equal(words(id), '|There are six deals.')
  assert.equal(steps(id)[0]!.state, 'done')
  assert.deepEqual(groq.requests[1]!.messages.map((message) => message.role), ['system', 'user', 'assistant', 'tool'])
  const used = one<{ input: number; cache_read: number; cost: number }>('SELECT input, cache_read, cost FROM usage WHERE chat_id = ?', id)!
  assert.deepEqual([used.input, used.cache_read], [2000, 1000])
  assert.ok(Math.abs(used.cost - (2000 * 0.33 + 1000 * 0.165 + 200 * 0.71) / 1e6) < 1e-9)
})
test('changes wait for approval, and a declined one never runs', async () => {
  groq.replies.push({ calls: [person('Groq Yes'), person('Groq No')] }, { text: 'Added one.' })
  const id = await begin('add two people')
  assert.equal(chatView(id).status, 'waiting')
  assert.equal(people('Groq Yes'), 0)
  const [yes, no] = steps(id)
  decide(id, { [yes!.id]: 'approve', [no!.id]: 'decline' })
  await settled(id)
  assert.deepEqual([people('Groq Yes'), people('Groq No')], [1, 0])
  assert.match(String(groq.requests[1]!.messages.at(-1)!.content), /^Error: The person declined/)
})
test('a new message instead of an approval keeps the chat valid', async () => {
  groq.replies.push({ calls: [person('Groq Skipped')] })
  const id = await begin('add someone')
  await say(id, 'never mind')
  assert.equal(chatView(id).error, null)
  assert.equal(people('Groq Skipped'), 0)
})
test('empty optional details are allowed and left out', async () => {
  groq.replies.push({ calls: [person('Groq Nulls', { email: null, tags: null })] })
  const id = await begin('add someone', 'full')
  assert.equal(steps(id)[0]!.state, 'done')
  assert.equal(people('Groq Nulls'), 1)
})
test('an action in a form the app cannot use is asked for again', async () => {
  groq.replies.push({ calls: [{ name: 'make_coffee', input: {} }] }, { calls: [{ name: 'list_plans', input: {}, raw: '{"broken' }] }, { text: 'Hm', streamError: 'Failed to call a function' }, { text: 'never reached' })
  const id = await begin('hello')
  assert.equal(chatView(id).status, 'error')
  assert.match(chatView(id).error!, /could not use/)
  assert.equal(groq.requests.length, 3)
  groq.replies.length = 0
  groq.replies.push({ calls: [{ name: 'make_coffee', input: {} }] }, { text: 'Better now.' })
  assert.equal(words(await begin('hello again')), 'Better now.')
})
test('a full minute is waited out, and the person is told', async () => {
  groq.replies.push({ status: 429, message: 'Rate limit reached', retryAfter: 1 }, { text: 'Thanks for waiting.' })
  const id = startChat({ text: 'hello' }, { approval: 'ask' })
  const labels: string[] = []
  const done = watchChat(id, (event) => { if (event.type === 'activity') labels.push(event.label) })
  await settled(id)
  done()
  assert.equal(words(id), 'Thanks for waiting.')
  assert.deepEqual(labels, ['Waiting about 1 seconds for your Groq limit'])
})
test('stopping works during a wait and in the middle of a reply', async () => {
  groq.replies.push({ status: 429, message: 'Rate limit reached', retryAfter: 60 })
  const waiting = startChat({ text: 'hello' }, { approval: 'ask' })
  setTimeout(() => stop(waiting), 300)
  await settled(waiting)
  assert.equal(chatView(waiting).status, 'idle')
  groq.replies.push({ text: 'Part of a rep', hang: true })
  const writing = startChat({ text: 'hello' }, { approval: 'ask' })
  setTimeout(() => stop(writing), 300)
  await settled(writing)
  assert.match(words(writing), /Part of a rep\|_You stopped this reply/)
})
test('when the day is used up, it says when it frees up', async () => {
  groq.replies.push({ status: 429, message: 'Rate limit reached for requests per day', retryAfter: 10_800 })
  assert.match(chatView(await begin('hello')).error!, /about 3 hours/)
})
test('a long chat drops its oldest messages and still fits the free plan', async () => {
  const id = await begin(`FIRST ${'a'.repeat(3000)}`)
  for (const name of ['SECOND', 'THIRD', 'FOURTH']) await say(id, `${name} ${'b'.repeat(3000)}`)
  assert.equal(chatView(id).error, null)
  const sent = JSON.stringify(groq.requests.at(-1)!.messages)
  assert.doesNotMatch(sent, /FIRST/)
  assert.match(sent, /FOURTH/)
  assert.match(sent, /Earlier messages in this chat were left out/)
  assert.equal(chatView(id).messages.length, 8)
})
test('a message that can never fit gets a plain answer, and the chat goes on', async () => {
  const id = await begin('x'.repeat(60_000))
  assert.match(chatView(id).error!, /too long for your Groq plan/)
  await say(id, 'short this time')
  assert.equal(chatView(id).error, null)
})
test('a long file read from a project is cut to fit, with a note', async () => {
  groq.replies.push({ calls: [{ name: 'create_file', input: { name: 'big.txt', content: 'x' } }] })
  const id = await begin('make a file', 'full')
  assert.equal(chatView(id).error, null)
  const { fit } = await import('../server/groq.ts')
  const messages = fit([[{ role: 'user', content: 'read it' }, { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'read_project_file', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'a', content: 'y'.repeat(50_000) }]], 6000)
  assert.ok(JSON.stringify(messages).length < 6400)
  assert.match(String(messages[2]!.content), /Cut here/)
})
test('a bigger plan is noticed and used', async () => {
  groq.state.tokensPerMinute = 250_000
  const id = await begin('hello')
  await say(id, 'z'.repeat(60_000))
  assert.equal(chatView(id).error, null)
  assert.equal(groq.requests.at(-1)!.max_completion_tokens, 16_000)
  assert.equal(groq.requests.at(-1)!.reasoning_effort, 'medium')
  // Back on a small plan, the refusal teaches the app the new limit.
  groq.state.tokensPerMinute = 8000
  assert.equal(chatView(await begin('hello')).error, null)
})
test('pictures go to the model that can see them, and PDFs are refused', async () => {
  const photo = await upload('photo.png', 'image/png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]))
  const id = await begin('what is this?', 'ask', [photo])
  assert.equal(chatView(id).error, null)
  assert.equal(groq.requests.at(-1)!.model, 'qwen/qwen3.8-27b')
  await say(id, 'thanks')
  await say(id, 'and now something else')
  assert.equal(groq.requests.at(-1)!.model, 'openai/gpt-oss-120b')
  const pdf = await upload('deal.pdf', 'application/pdf', '%PDF-1.4 test')
  assert.throws(() => startChat({ text: 'read this', fileIds: [pdf] }, { approval: 'ask' }), /PDFs cannot be read with a Groq key/)
})
test('a chat can move from Groq to Claude and back', async () => {
  groq.replies.push({ calls: [{ name: 'list_plans', input: {} }] }, { text: 'Three plans.' })
  const id = await begin('what plans are there?')
  assert.equal((await useKey('sk-ant-test-key-long-enough')).status, 200)
  await say(id, 'and now on Claude')
  assert.equal(chatView(id).error, null)
  assert.equal(claude.requests.length, 1)
  await useKey(TEST_KEY)
  await say(id, 'back on Groq')
  assert.equal(chatView(id).error, null)
  assert.equal(groq.requests.at(-1)!.model, 'openai/gpt-oss-120b')
})
test('the tools and instructions leave room on the free plan', () => {
  assert.ok(JSON.stringify(toTools(JSON.stringify(toolDefinitions().filter((tool) => !EXTRA.has(tool.name))))).length / 3.5 < 3700)
})
