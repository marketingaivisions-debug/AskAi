import './setup.ts'
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import type { StepView } from '../shared/types.ts'
import { fakeAi } from './fake-ai.ts'
import { fakeGoogle, TEST_GOOGLE_KEY } from './fake-google.ts'
import { fakeGroq, TEST_KEY } from './fake-groq.ts'

const google = await fakeGoogle()
const groq = await fakeGroq()
const claude = await fakeAi()
process.env.GOOGLE_GEMINI_BASE_URL = google.url
process.env.GROQ_BASE_URL = groq.url
process.env.ANTHROPIC_BASE_URL = claude.url
after(() => { google.close(); groq.close(); claude.close() })

const { app } = await import('../server/app.ts')
const { all, one } = await import('../server/db.ts')
const { chatView, decide, sendMessage, settled, startChat, stop, watchChat } = await import('../server/agent.ts')
const { fitContents, forgetBusy, patience } = await import('../server/google.ts')
const { GOOGLE_MODELS } = await import('../server/ai.ts')
const [first, second, third] = GOOGLE_MODELS as [string, string, string]
const thinking = () => (google.requests.at(-1)!.generationConfig.thinkingConfig as { thinkingLevel: string }).thinkingLevel

const call = (method: string, path: string, value?: unknown) =>
  app.request(`http://localhost:4100${path}`, { method, headers: { host: 'localhost:4100', 'content-type': 'application/json', 'x-ask-ai': '1' }, ...(value !== undefined && { body: JSON.stringify(value) }) })
const useKey = (key: string) => call('POST', '/api/key', { key })
const refusal = async (key: string) => { const response = await useKey(key); assert.equal(response.status, 400); return ((await response.json()) as { error: string }).error }
const person = (name: string, extra = {}) => ({ name: 'create_contact', args: { sub_account_id: 'acc_01', name, ...extra } })
const people = (name: string) => all('SELECT id FROM contacts WHERE name = ?', name).length
const blocks = (id: string) => chatView(id).messages.flatMap((message) => message.blocks ?? [])
const steps = (id: string) => blocks(id).filter((block): block is StepView => block.type === 'step')
const words = (id: string) => blocks(id).map((block) => (block.type === 'text' ? block.text : '')).join('|')
const begin = async (text: string, approval: 'ask' | 'auto' | 'full' = 'ask', fileIds?: string[]) => {
  const id = startChat({ text, fileIds }, { approval })
  await settled(id)
  return id
}
const say = async (id: string, text: string) => { sendMessage(id, { text }); await settled(id); assert.equal(chatView(id).error, null) }
const upload = async (name: string, type: string, body: string | Uint8Array<ArrayBuffer>) => {
  const form = new FormData()
  form.append('file', new File([body], name, { type }))
  const response = await app.request('http://localhost:4100/api/files', { method: 'POST', headers: { host: 'localhost:4100', 'x-ask-ai': '1' }, body: form })
  return ((await response.json()) as { id: string }).id
}
beforeEach(async () => {
  google.replies.length = 0
  google.requests.length = 0
  google.state.keyError = null
  Object.assign(google.state, { busy: [], silent: [], missing: [], late: {}, used: [] })
  patience.ms = 2_500
  forgetBusy()
  assert.equal((await useKey(TEST_GOOGLE_KEY)).status, 200)
  await call('PATCH', '/api/settings', { googleModel: 'auto' })
})

test('an AI Studio key connects, only Google sees it, and it is never sent back', async () => {
  await call('DELETE', '/api/key')
  const before = [groq.state.calls, claude.state.calls]
  assert.equal((await useKey(`GEMINI_API_KEY="${TEST_GOOGLE_KEY}"\n`)).status, 200)
  assert.deepEqual([groq.state.calls, claude.state.calls], before)
  const text = await (await call('GET', '/api/boot')).text()
  assert.deepEqual(JSON.parse(text).ai, { connected: true, source: 'saved', provider: 'Google', model: 'auto' })
  assert.doesNotMatch(text, /AQ\./)
})
test('a refused Google key says what to do', async () => {
  await call('DELETE', '/api/key')
  assert.match(await refusal('AQ.some-other-made-up-key-here'), /not accepted by Google.*aistudio\.google\.com/)
  assert.match(await refusal(`AIza${'x'.repeat(35)}`), /not accepted by Google/)
  google.state.keyError = { status: 401, message: 'Request had invalid authentication credentials.' }
  assert.match(await refusal(TEST_GOOGLE_KEY), /wait a minute/)
  google.state.keyError = { status: 403, message: 'Your API key was reported as leaked. Please use another API key.' }
  assert.match(await refusal(TEST_GOOGLE_KEY), /blocked this key/)
  google.state.keyError = { status: 400, message: 'User location is not supported for the API use.' }
  assert.match(await refusal(TEST_GOOGLE_KEY), /VPN/)
  assert.equal((await (await call('GET', '/api/boot')).json()).ai.connected, false)
})
test('a lookup runs, its signature goes back, and the cost is counted', async () => {
  google.replies.push({ calls: [{ name: 'list_opportunities', args: { sub_account_id: 'acc_01' } }] }, { text: 'There are six deals.' })
  const id = await begin('show the pipeline')
  assert.equal(chatView(id).error, null)
  assert.equal(words(id), '|There are six deals.')
  assert.match(Buffer.from(google.requests[1]!.contents[1]!.parts[0]!.thoughtSignature!, 'base64').toString(), new RegExp(`^${first}`))
  const used = one<{ input: number; cache_read: number; output: number }>('SELECT input, cache_read, output FROM usage WHERE chat_id = ?', id)!
  assert.deepEqual([used.input, used.cache_read, used.output], [2000, 1000, 200])
})
test('changes wait for approval, and a declined one never runs', async () => {
  google.replies.push({ text: 'I will add both.', calls: [person('Google Yes', { email: null }), person('Google No')] }, { text: 'Added one.' })
  const id = await begin('add two people')
  assert.equal(chatView(id).status, 'waiting')
  assert.equal(people('Google Yes'), 0)
  const [yes, no] = steps(id)
  decide(id, { [yes!.id]: 'approve', [no!.id]: 'decline' })
  await settled(id)
  assert.equal(chatView(id).error, null)
  assert.deepEqual([people('Google Yes'), people('Google No')], [1, 0])
  assert.match(String(google.requests[1]!.contents.at(-1)!.parts[1]!.functionResponse!.response.error), /declined/)
})
test('a new message instead of an approval keeps the chat valid', async () => {
  google.replies.push({ calls: [person('Google Skipped')] })
  const id = await begin('add someone')
  await say(id, 'never mind')
  assert.equal(people('Google Skipped'), 0)
})
test('a full minute on one model moves on to the next at once', async () => {
  google.replies.push({ status: 429, message: 'You exceeded your current quota', quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', retryDelay: '50s' }, { text: 'No waiting.' })
  assert.equal(words(await begin('hello')), 'No waiting.')
  assert.deepEqual(google.state.used, [first, second])
})
test('a full minute on every model is waited out, a used-up day is explained', async () => {
  const everyModel = <T>(reply: T) => GOOGLE_MODELS.map(() => reply)
  google.replies.push(...everyModel({ status: 429, message: 'You exceeded your current quota', quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', retryDelay: '1s' }), { text: 'Thanks for waiting.' })
  const id = startChat({ text: 'hello' }, { approval: 'ask' })
  const labels: string[] = []
  const done = watchChat(id, (event) => { if (event.type === 'activity') labels.push(event.label) })
  await settled(id)
  done()
  assert.equal(words(id), 'Thanks for waiting.')
  assert.ok(labels.includes('Waiting about 1 seconds for your Google limit'))
  const dayUsed = { status: 429, message: 'You exceeded your current quota', quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier', retryDelay: '20s' }
  forgetBusy()
  google.replies.push(...everyModel(dayUsed))
  assert.match(chatView(await begin('hello')).error!, /today's Google limit/)
  forgetBusy()
  const notFree = { status: 429, message: 'Quota exceeded for metric, limit: 0, model: gemini-3.8-flash' }
  google.replies.push(...everyModel(notFree))
  assert.match(chatView(await begin('hello')).error!, /no free use/)
})
test('when a model is overloaded, another one answers, and the busy one is left alone for a while', async () => {
  google.replies.push({ calls: [person('Google Busy')] })
  const id = await begin('add someone')
  google.state.busy = [first]
  google.state.missing = [second]
  google.replies.push({ text: 'Added by another model.' })
  decide(id, { [steps(id)[0]!.id]: 'approve' })
  await settled(id)
  assert.equal(chatView(id).error, null)
  assert.match(words(id), /Added by another model/)
  assert.equal(google.state.used.at(-1), third)
  google.state.used = []
  await say(id, 'thanks')
  assert.deepEqual(google.state.used, [third])
  assert.equal(one<{ model: string }>('SELECT model FROM usage WHERE chat_id = ? ORDER BY id DESC', id)!.model, third)
})
test('a slow model is overtaken by the next one, which then goes first for a while', async () => {
  patience.ms = 300
  google.state.silent = [first]
  google.replies.push({ text: 'Quick answer.' })
  const id = await begin('hello')
  assert.equal(words(id), 'Quick answer.')
  assert.deepEqual(google.state.used, [first, second])
  google.state.used = []
  await say(id, 'thanks')
  assert.deepEqual(google.state.used, [second])
})
test('a model that starts a little late still wins, and only one answer is shown', async () => {
  patience.ms = 300
  Object.assign(google.state, { silent: [second], late: { [first]: 500 } })
  google.replies.push({ text: 'Late but first.' })
  const id = await begin('hello')
  assert.equal(words(id), 'Late but first.')
  assert.deepEqual(google.state.used, [first, second])
  Object.assign(google.state, { late: {}, used: [] })
  await say(id, 'thanks')
  assert.deepEqual(google.state.used, [first])
})
test('a model that is thinking is not overtaken', async () => {
  patience.ms = 300
  google.replies.push({ thought: 'Let me see.', slow: 700, text: 'Worked it out.' })
  assert.equal(words(await begin('hello')), 'Worked it out.')
  assert.deepEqual(google.state.used, [first])
})
test('the person can choose a model, and the others still stand by', async () => {
  const { models } = (await (await call('GET', '/api/models')).json()) as { models: { id: string }[] }
  assert.deepEqual(models.map((model) => model.id).toSorted(), [...GOOGLE_MODELS, 'gemini-4-carbon'].toSorted())
  await begin('hello')
  assert.equal(thinking(), 'LOW')
  assert.equal((await call('PATCH', '/api/settings', { googleModel: 'gemini-3.8-flash' })).status, 200)
  google.state.used = []
  await begin('hello')
  assert.deepEqual([google.state.used, thinking()], [['gemini-3.8-flash'], 'MEDIUM'])
  google.state.busy = ['gemini-3.8-flash']
  google.replies.push({ text: 'From a stand-by.' })
  assert.equal(words(await begin('hello')), 'From a stand-by.')
  assert.equal(google.state.used.at(-1), first)
  assert.equal((await call('PATCH', '/api/settings', { googleModel: '../other' })).status, 400)
})
test('a key that stops working is reported at once, without asking every model', async () => {
  const before = google.state.calls
  google.state.keyError = { status: 400, message: 'API key not valid. Please pass a valid API key.' }
  assert.match(chatView(await begin('hello')).error!, /key was not accepted/)
  assert.equal(google.state.calls - before, 1)
})
test('when every model is overloaded, it says so plainly', async () => {
  google.state.busy = [...GOOGLE_MODELS]
  assert.match(chatView(await begin('hello')).error!, /Google is overloaded.*Your key and your app are fine/)
})
test('a used-up day on one model moves on to the next', async () => {
  google.replies.push({ status: 429, message: 'You exceeded your current quota', quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }, { text: 'Still here.' })
  assert.equal(words(await begin('hello')), 'Still here.')
})
test('stopping works during a wait and in the middle of a reply', async () => {
  google.replies.push(...GOOGLE_MODELS.map(() => ({ status: 429, message: 'Rate limit', retryDelay: '60s' })))
  const waiting = startChat({ text: 'hello' }, { approval: 'ask' })
  setTimeout(() => stop(waiting), 300)
  await settled(waiting)
  assert.equal(chatView(waiting).status, 'idle')
  forgetBusy()
  google.replies.push({ text: 'Part of a rep', hang: true })
  const writing = startChat({ text: 'hello' }, { approval: 'ask' })
  setTimeout(() => stop(writing), 300)
  await settled(writing)
  assert.match(words(writing), /Part of a rep\|_You stopped this reply/)
})
test('a cut-off or broken reply is asked for again, and a blocked one is explained', async () => {
  google.replies.push({ text: 'Half a rep', cut: true }, { calls: [person('Google Broken')], finish: 'MALFORMED_FUNCTION_CALL' }, { text: 'Whole reply.' })
  assert.equal(words(await begin('hello')), 'Whole reply.')
  google.replies.push({ blocked: true })
  assert.match(chatView(await begin('hello')).error!, /declined to answer/)
  google.replies.push({ status: 503, message: 'The model is overloaded.' }, { text: 'Back again.' })
  assert.equal(words(await begin('hello')), 'Back again.')
})
test('pictures and PDFs are sent, and GIFs are refused', async () => {
  const photo = await upload('photo.png', 'image/png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]))
  const pdf = await upload('deal.pdf', 'application/pdf', '%PDF-1.4 test')
  const id = await begin('what are these?', 'ask', [photo, pdf])
  assert.equal(chatView(id).error, null)
  assert.deepEqual(google.requests[0]!.contents[0]!.parts.flatMap((part) => part.inlineData?.mimeType ?? []), ['image/png', 'application/pdf'])
  const gif = await upload('move.gif', 'image/gif', new TextEncoder().encode('GIF89a test'))
  assert.throws(() => startChat({ text: 'look', fileIds: [gif] }, { approval: 'ask' }), /GIF pictures cannot be read/)
})
test('a chat can move between Google, Claude and Groq, even while a change waits', async () => {
  google.replies.push({ calls: [person('Google Moved')] })
  const id = await begin('add someone')
  await useKey('sk-ant-test-key-long-enough')
  decide(id, { [steps(id)[0]!.id]: 'approve' })
  await settled(id)
  assert.equal(chatView(id).error, null)
  assert.doesNotMatch(JSON.stringify(claude.requests.at(-1)), /"google"|thoughtSignature|"signature"/)
  await useKey(TEST_KEY)
  groq.replies.push({ calls: [{ name: 'create_contact', input: { sub_account_id: 'acc_01', name: 'Groq Moved' } }] })
  await say(id, 'add one more')
  await useKey(TEST_GOOGLE_KEY)
  decide(id, { [steps(id).at(-1)!.id]: 'approve' })
  await settled(id)
  assert.equal(chatView(id).error, null)
  assert.deepEqual([people('Google Moved'), people('Groq Moved')], [1, 1])
})
test('a very long chat leaves out whole old exchanges', () => {
  const contents = [
    { role: 'user', parts: [{ text: `FIRST ${'a'.repeat(5000)}` }] }, { role: 'model', parts: [{ functionCall: { name: 'x', args: {} } }] }, { role: 'user', parts: [{ functionResponse: { name: 'x', response: {} } }] },
    { role: 'user', parts: [{ text: 'SECOND' }] }, { role: 'model', parts: [{ text: 'ok' }] },
  ]
  const kept = fitContents(contents, 500)
  assert.equal(kept.length, 2)
  assert.match(kept[0]!.parts![0]!.text!, /left out/)
  assert.equal(fitContents(contents).length, 5)
})
