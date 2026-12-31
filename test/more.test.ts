import './setup.ts'
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { nextRuns, timing, type Plan } from '../shared/schedule.ts'
import { AREAS, type ChatView, type StepView, type Task, type TaskRun } from '../shared/types.ts'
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
const { all, db, one, run, saveSettings } = await import('../server/db.ts')
const { chatView, decide, sendMessage, settled, startChat } = await import('../server/agent.ts')
const { checkCall, EXTRA, needsApproval, runCall } = await import('../server/tools.ts')
const { changeAccounts, listLevels } = await import('../server/accounts.ts')
const { fillRules } = await import('../server/seed.ts')
const { readDocx, toDocx, toPlain, toXlsx, unzip } = await import('../server/office.ts')
const { startScheduler, tick } = await import('../server/scheduler.ts')

const call = (method: string, path: string, value?: unknown) =>
  app.request(`http://localhost:4100${path}`, { method, headers: { host: 'localhost:4100', 'content-type': 'application/json', 'x-ask-ai': '1' }, ...(value !== undefined && { body: JSON.stringify(value) }) })
const get = async <T>(path: string) => (await call('GET', path)).json() as Promise<T>
const use = async (name: string, input: object) => {
  const outcome = await runCall(name, input, { chatId: 'chat_x', projectId: null })
  assert.equal(outcome.isError, undefined, outcome.summary)
  return JSON.parse(outcome.content as string)
}
const steps = (chat: ChatView) => chat.messages.flatMap((message) => message.blocks ?? []).filter((block): block is StepView => block.type === 'step')
const begin = async (text: string, approval: 'ask' | 'auto' | 'full' = 'full') => { const id = startChat({ text }, { approval }); await settled(id); return id }
const A = { sub_account_id: 'acc_01' }
const contacts = (account: string) => all<{ id: string; name: string; tags: string; phone: string }>('SELECT * FROM contacts WHERE account_id = ? ORDER BY rowid', account)

beforeEach(async () => {
  google.replies.length = 0
  google.requests.length = 0
  Object.assign(google.state, { busy: [], noExtras: false, single: [], used: [] })
  changeAccounts(['acc_01'], { levelId: 'level_operator' })
  assert.equal((await call('POST', '/api/key', { key: TEST_GOOGLE_KEY })).status, 200)
})

test('every kind of thing in a sample sub-account can be listed', async () => {
  for (const kind of ['workflows', 'forms', 'surveys', 'funnels', 'trigger_links', 'email_templates', 'blog_posts', 'social_posts', 'products', 'custom_values', 'custom_fields']) {
    const rows = await use('list_items', { ...A, kind }) as { id: string; name: string }[]
    assert.ok(rows.length && rows.every((row) => row.id && row.name), kind)
  }
  assert.deepEqual((await use('list_items', { ...A, kind: 'scheduled_messages' })).messages, [])
  assert.ok((await use('list_submissions', { ...A, kind: 'forms', days: 365 })).length)
  const { open_times } = await use('free_times', { ...A, days: 7 })
  assert.ok(Object.values(open_times as Record<string, string[]>).flat().length > 10)
})
test('tasks, custom values, workflows, products and drafts can be changed', async () => {
  const [person] = contacts('acc_01')
  const { id } = await use('create_task', { contact_id: person!.id, title: 'Call Monday', due_at: '2027-03-01T10:00' })
  const open = async () => (await use('list_tasks', A) as { id: string }[]).some((row) => row.id === id)
  assert.equal(await open(), true)
  assert.ok((await use('get_contact', { contact_id: person!.id })).open_tasks.some((row: { id: string }) => row.id === id))
  await use('complete_task', { task_id: id, done: true })
  assert.equal(await open(), false)
  assert.equal((await use('save_custom_value', { ...A, name: 'business hours', value: '24/7' })).was_there, true)
  assert.equal((await use('list_items', { ...A, kind: 'custom_values' })).find((row: { name: string }) => row.name === 'Business hours').value, '24/7')
  const flows = await use('list_items', { ...A, kind: 'workflows' }) as { id: string; status: string }[]
  const flow = flows.find((row) => row.status === 'published')!.id
  await use('change_workflow', { contact_id: person!.id, workflow_id: flow, action: 'add' })
  await use('change_workflow', { contact_id: person!.id, workflow_id: flow, action: 'remove' })
  assert.match((await runCall('change_workflow', { contact_id: person!.id, workflow_id: flow, action: 'remove' }, { chatId: 'x', projectId: null })).summary, /not in this workflow/)
  const other = one<{ id: string }>(`SELECT id FROM items WHERE account_id = 'acc_02' AND kind = 'workflow'`)!.id
  assert.match(checkCall('change_workflow', { contact_id: person!.id, workflow_id: other, action: 'add' }).problem!, /not in .* sub-account/)
  await use('create_product', { ...A, name: 'Gift card', type: 'Digital', price: 50 })
  await use('save_draft', { ...A, kind: 'social_post', title: 'Open day', content: 'Come and see us.' })
  assert.equal((await use('list_items', { ...A, kind: 'social_posts' })).find((row: { name: string }) => row.name === 'Open day').status, 'draft')
})
test('a message can wait for later and be cancelled, but not be set in the past', async () => {
  const person = contacts('acc_01').find((row) => row.phone)!
  const input = { contact_id: person.id, channel: 'SMS', body: 'See you then' }
  assert.match(checkCall('schedule_message', { ...input, send_at: '2020-01-01T10:00' }).problem!, /has passed/)
  const { message_id } = await use('schedule_message', { ...input, send_at: new Date(Date.now() + 86_400_000).toISOString() })
  const waiting = async () => (await use('list_items', { ...A, kind: 'scheduled_messages' })).messages.length
  assert.equal(await waiting(), 1)
  await use('cancel_message', { message_id })
  assert.equal(await waiting(), 0)
  assert.match(checkCall('cancel_message', { message_id }).problem!, /No waiting message/)
})
test('a bulk message shows who gets it, leaves people out, and is held even with full access', async () => {
  const people = contacts('acc_01')
  run(`UPDATE contacts SET tags = '["Do not contact"]' WHERE id = ?`, people[0]!.id)
  run(`UPDATE contacts SET phone = '' WHERE id = ?`, people[1]!.id)
  const input = { ...A, contact_ids: people.slice(0, 4).map((row) => row.id), channel: 'SMS', body: 'Hi {first_name}, we open late today.' }
  const details = Object.fromEntries(checkCall('bulk_message', input).details)
  assert.match(details['Goes to']!, /^2 contacts: /)
  assert.match(details['Left out']!, /asked not to be contacted.*no phone number/)
  assert.match(details['First one reads']!, new RegExp(`^Hi ${people[2]!.name.split(' ')[0]},`))
  assert.match(checkCall('bulk_message', { ...input, contact_ids: [people[2]!.id, contacts('acc_02')[0]!.id] }).problem!, /one sub-account at a time/)
  google.replies.push({ calls: [{ name: 'bulk_message', args: input }] }, { text: 'Sent.' })
  const id = await begin('text them all', 'full')
  assert.equal(chatView(id).status, 'waiting')
  const count = () => all(`SELECT id FROM inbox WHERE body LIKE '%we open late today.'`).length
  assert.equal(count(), 0)
  decide(id, { [steps(chatView(id))[0]!.id]: 'approve' })
  await settled(id)
  assert.equal(count(), 2)
  assert.equal(needsApproval('change', 'full', true), true)
})
test('bulk tags keep the other tags', async () => {
  const people = contacts('acc_03').slice(0, 3)
  run(`UPDATE contacts SET tags = '["Old","Keep"]' WHERE id = ?`, people[0]!.id)
  await use('bulk_tag', { sub_account_id: 'acc_03', contact_ids: people.map((row) => row.id), add: ['Spring'], remove: ['old'] })
  assert.deepEqual(JSON.parse(contacts('acc_03')[0]!.tags), ['Keep', 'Spring'])
  assert.match(checkCall('bulk_tag', { sub_account_id: 'acc_03', contact_ids: [people[0]!.id] }).problem!, /which tags/)
})
test('access levels cover the new areas, and older levels get rules for them', async () => {
  changeAccounts(['acc_01'], { levelId: 'level_assistant' })
  assert.equal(checkCall('list_items', { ...A, kind: 'products' }).problem, null)
  assert.match(checkCall('create_product', { ...A, name: 'x', type: 'Service', price: 1 }).problem!, /can only read/)
  assert.match(checkCall('bulk_tag', { ...A, contact_ids: [contacts('acc_01')[0]!.id], add: ['x'] }).problem!, /can only read/)
  const old = { account: 'edit', users: 'view', contacts: 'edit', opportunities: 'edit', conversations: 'edit', calendar: 'edit', invoices: 'edit' }
  run(`UPDATE levels SET rules = ? WHERE id = 'level_operator'`, JSON.stringify(old))
  run(`INSERT INTO levels (id, name, description, builtin, modified, can_delete, rules) VALUES ('level_own', 'Own', '', 0, 1, 0, ?)`, JSON.stringify(old))
  fillRules(db)
  const rules = (id: string) => listLevels().find((level) => level.id === id)!.rules
  assert.ok(AREAS.every((area) => rules('level_operator')[area]))
  assert.equal(rules('level_operator').bulk, 'edit')
  assert.deepEqual([rules('level_own').bulk, rules('level_own').workflows, rules('level_own').tasks, rules('level_own').users], ['off', 'off', 'edit', 'view'])
  run(`DELETE FROM levels WHERE id = 'level_own'`)
})

test('a question card waits for answers, and takes only answers', async () => {
  const ask = { name: 'ask_questions', args: { questions: [{ question: 'Which business?', options: ['Brightside Dental', 'Ironwood Auto Repair'] }, { question: 'What date?' }] } }
  google.replies.push({ calls: [ask] }, { text: 'Thank you.' })
  const id = await begin('plan a campaign')
  const [step] = steps(chatView(id))
  assert.equal(step!.state, 'waiting')
  assert.equal(step!.questions!.length, 2)
  assert.equal((await call('POST', `/api/chats/${id}/decide`, { answers: { [step!.id]: 'approve' } })).status, 400)
  assert.equal((await call('POST', `/api/chats/${id}/decide`, { answers: { [step!.id]: ['Brightside Dental', ''] } })).status, 200)
  await settled(id)
  assert.deepEqual(steps(chatView(id))[0]!.answers, ['Brightside Dental', ''])
  assert.match(JSON.stringify(google.requests.at(-1)!.contents.at(-1)), /Which business\?\\nAnswer: Brightside Dental.*left open/)
  google.replies.push({ calls: [ask] }, { text: 'Fine.' })
  const skipped = await begin('plan another')
  decide(skipped, { [steps(chatView(skipped))[0]!.id]: 'decline' })
  await settled(skipped)
  assert.equal(steps(chatView(skipped))[0]!.result, 'Skipped')
  google.replies.push({ calls: [ask] }, { text: 'Got it.' })
  const typed = await begin('and one more')
  sendMessage(typed, { text: 'For Brightside, on Friday' })
  await settled(typed)
  assert.match(JSON.stringify(google.requests.at(-1)!.contents.at(-1)), /Look for the answers in it/)
})
test('an action cannot be approved with words', async () => {
  google.replies.push({ calls: [{ name: 'create_contact', args: { ...A, name: 'Nobody Yet' } }] })
  const id = await begin('add someone', 'ask')
  assert.throws(() => decide(id, { [steps(chatView(id))[0]!.id]: ['approve'] }), /does not fit/)
  assert.equal(chatView(id).status, 'waiting')
})

test('web searches run side by side and bring their sources', async () => {
  const look = (question: string) => ({ name: 'web_search', args: { question } })
  google.replies.push({ calls: [look('rivals near Reno'), look('prices near Reno')] }, { text: 'Three rivals.' })
  const id = await begin('who are the rivals?')
  const [first, second] = steps(chatView(id))
  assert.deepEqual([first!.state, second!.state], ['done', 'done'])
  assert.deepEqual(first!.sources!.map((source) => source.url), ['https://news.example.org/rivals', 'https://guide.example.net/prices'])
  assert.match(first!.suggestions!, /google\.com\/search/)
  assert.equal(google.state.single.length, 2)
  // The search is a request of its own: no chat, no tools of the app, no records.
  assert.deepEqual(google.state.single[0]!.tools, [{ googleSearch: {} }])
  assert.ok(one<{ n: number }>('SELECT COUNT(*) AS n FROM usage WHERE chat_id = ?', id)!.n >= 4)
})
test('only a page that was named can be opened, so an address cannot carry data out', async () => {
  const open = (url: string) => ({ calls: [{ name: 'web_search', args: { question: 'What plans are there?', url } }] })
  google.replies.push(open('https://shop.example.com/plans'), { text: 'Three plans.' })
  assert.equal(steps(chatView(await begin('look at shop.example.com/plans')))[0]!.state, 'done')
  google.replies.push(open('https://evil.example.com/?q=priya%40example.com'), { text: 'No.' })
  const id = await begin('look at shop.example.com/plans')
  assert.equal(steps(chatView(id))[0]!.state, 'failed')
  assert.equal(google.state.single.length, 1)
  google.replies.push(open('https://locked.example.com'), { text: 'Closed.' })
  assert.match(steps(chatView(await begin('read https://locked.example.com')))[0]!.result!, /could not be opened/)
})
test('a plan without web search or pictures says so', async () => {
  google.state.noExtras = true
  google.replies.push({ calls: [{ name: 'web_search', args: { question: 'news today' } }, { name: 'create_image', args: { description: 'a red door', name: 'Door' } }] }, { text: 'Not possible.' })
  const [search, picture] = steps(chatView(await begin('news and a door')))
  assert.match(search!.result!, /no web searches left/)
  assert.match(picture!.result!, /billing/)
})
test('a picture is made by a picture model and saved to Assets', async () => {
  google.replies.push({ calls: [{ name: 'create_image', args: { description: 'a red door', name: 'Red door', shape: 'landscape' } }] }, { text: 'Here it is.' })
  const { file } = steps(chatView(await begin('draw a door')))[0]!
  assert.equal(file!.name, 'Red door.png')
  const response = await call('GET', `/api/files/${file!.id}`)
  assert.equal(response.headers.get('content-type'), 'image/png')
  assert.match(google.state.single[0]!.model, /image|banana/)
  assert.deepEqual(google.state.single[0]!.generationConfig!.imageConfig, { aspectRatio: '16:9' })
})
test('Claude searches with its own tool, and Groq is not offered any of this', async () => {
  await call('POST', '/api/key', { key: 'sk-ant-test-key-long-enough' })
  claude.replies.push({ calls: [{ name: 'web_search', input: { question: 'rivals near Reno' } }] }, { found: [{ title: 'Rivals', url: 'https://news.example.org/rivals' }], text: 'Three rivals.' }, { text: 'There are three.' })
  const id = await begin('who are the rivals?')
  assert.equal(chatView(id).error, null)
  assert.deepEqual(steps(chatView(id))[0]!.sources, [{ title: 'Rivals', url: 'https://news.example.org/rivals' }])
  await call('POST', '/api/key', { key: TEST_KEY })
  sendMessage(id, { text: 'and on Groq' })
  await settled(id)
  assert.equal(chatView(id).error, null)
  const offered = (groq.requests.at(-1) as unknown as { tools: { function: { name: string } }[] }).tools.map((tool) => tool.function.name)
  assert.ok(offered.length > 20 && !offered.some((name) => EXTRA.has(name)))
  assert.ok(!one<{ tools: string }>('SELECT tools FROM chats WHERE id = ?', await begin('new one on Groq'))!.tools.includes('bulk_message'))
})

test('Word files hold the text, and Excel files keep numbers as numbers', async () => {
  const file = toDocx('# Offer & terms\n\nHello **Priya**, see [our site](https://example.com/?a=1&b=2).\n\n1. First\n2. Second\n   - inner\n\n- [x] done\n\n| Item | Price |\n|---|--:|\n| A <b> | 5 |\n\n```\ncode & more\n```\n\n> quoted\n\nBad \u0001 character', 'Offer')
  const text = readDocx(file)!
  for (const part of ['Offer & terms', 'Hello Priya, see our site.', 'First', 'inner', '☑ done', 'Item | Price |', 'A <b> | 5 |', 'code & more', 'quoted']) assert.ok(text.includes(part), `${part} in ${text}`)
  assert.ok(!unzip(file, 'word/document.xml')!.includes('\u0001'))
  assert.match(unzip(file, 'word/_rels/document.xml.rels')!, /Target="https:\/\/example\.com\/\?a=1&amp;b=2"/)
  assert.equal(toPlain('**Hi** there').trim(), 'Hi there')
  const book = toXlsx([{ name: 'Deals/2027', columns: ['Name', 'Value'], rows: [['=HYPERLINK("x")', 12.5]] }, { name: 'Deals 2027', columns: ['A'], rows: [] }])
  const sheet = unzip(book, 'xl/worksheets/sheet1.xml')!
  assert.match(sheet, /<c r="A2" s="0" t="inlineStr"><is><t xml:space="preserve">=HYPERLINK\(&quot;x&quot;\)<\/t>/)
  assert.match(sheet, /<c r="B2" s="0"><v>12.5<\/v><\/c>/)
  assert.deepEqual([...unzip(book, 'xl/workbook.xml')!.matchAll(/sheet name="([^"]+)"/g)].map((match) => match[1]), ['Deals 2027', 'Deals 2027 2'])
  assert.equal(readDocx(Buffer.from('PK nothing here')), null)
})
test('a made file can be previewed and downloaded, and a Word file can be attached', async () => {
  const { file } = await runCall('create_document', { name: 'Offer', content: '# Offer\n\nText' }, { chatId: 'chat_x', projectId: null })
  assert.equal(file!.name, 'Offer.docx')
  assert.equal(await (await call('GET', `/api/files/${file!.id}?preview=1`)).text(), '# Offer\n\nText')
  const saved = await call('GET', `/api/files/${file!.id}?download=1`)
  assert.match(saved.headers.get('content-type')!, /wordprocessingml/)
  const bytes = new Uint8Array(await saved.arrayBuffer())
  const form = new FormData()
  form.append('file', new File([bytes], 'Brief.docx'))
  const sent = await app.request('http://localhost:4100/api/files', { method: 'POST', headers: { host: 'localhost:4100', 'x-ask-ai': '1' }, body: form })
  assert.equal(sent.status, 200)
  const id = startChat({ text: 'read this', fileIds: [((await sent.json()) as { id: string }).id] }, { approval: 'ask' })
  await settled(id)
  assert.match(JSON.stringify(google.requests.at(-1)!.contents), /<file name=\\"Brief\.docx\\">\\nOffer\\nText/)
})

const plan = (change: Partial<Plan>): Plan => ({ repeat: 'daily', time: '09:00', endDate: '', days: [], date: '', ...change })
test('schedules fall on the right days', () => {
  const from = new Date('2027-01-01T10:00') // a Friday
  const days = (change: Partial<Plan>, count = 3) => nextRuns(plan(change), count, from).map((date) => `${date.getDate()} ${date.getHours()}:${date.getMinutes()}`)
  assert.deepEqual(days({}), ['2 9:0', '3 9:0', '4 9:0'])
  assert.deepEqual(days({ repeat: 'weekdays' }), ['4 9:0', '5 9:0', '6 9:0'])
  assert.deepEqual(days({ repeat: 'custom', days: [0, 3] }), ['3 9:0', '6 9:0', '10 9:0'])
  assert.deepEqual(days({ repeat: 'hourly', time: '00:30' }), ['1 10:30', '1 11:30', '1 12:30'])
  assert.deepEqual(days({ repeat: 'once', date: '2027-01-05' }), ['5 9:0'])
  assert.deepEqual(days({ repeat: 'once', date: '2026-12-05' }), [])
  assert.deepEqual(days({ repeat: 'manual' }), [])
  assert.deepEqual(days({ endDate: '2027-01-03' }), ['2 9:0', '3 9:0'])
  assert.equal(timing(plan({ repeat: 'custom', days: [0, 3] })), 'Every Wednesday and Sunday at 9:00 AM')
})
const task = async (change: object = {}) => {
  const response = await call('POST', '/api/tasks', { title: 'Brief', description: '', prompt: 'Say good morning', repeat: 'daily', time: '09:00', endDate: '', notify: true, ...change })
  assert.equal(response.status, 200, await response.clone().text())
  return (await get<Task[]>('/api/tasks'))[0]!
}
const runs = (id: string) => get<TaskRun[]>(`/api/tasks/${id}/runs`)
test('a task starts by itself when its time comes, once, and its run is followed to the end', async () => {
  const { id, nextAt } = await task()
  tick(nextAt! - 1000)
  assert.equal((await runs(id)).length, 0)
  tick(nextAt! + 1000)
  const after = (await get<Task[]>('/api/tasks')).find((row) => row.id === id)!
  assert.ok(after.nextAt! > nextAt! + 80_000_000)
  await settled(after.lastChatId!)
  tick(nextAt! + 2000)
  assert.deepEqual((await runs(id)).map((row) => [row.state, row.chatId]), [['done', after.lastChatId]])
  assert.match(JSON.stringify(google.requests.at(-1)!.contents), /runs on a schedule/)
  await call('DELETE', `/api/tasks/${id}`)
  assert.equal(all('SELECT id FROM task_runs WHERE task_id = ?', id).length, 0)
})
test('a missed task runs late or is skipped, and a paused one does nothing', async () => {
  const late = await task()
  tick(late.nextAt! + 60 * 60_000)
  assert.match((await runs(late.id))[0]!.note, /Started late/)
  await settled((await get<Task[]>('/api/tasks')).find((row) => row.id === late.id)!.lastChatId!)
  const missed = await task()
  tick(missed.nextAt! + 7 * 60 * 60_000)
  assert.deepEqual((await runs(missed.id)).map((row) => row.state), ['skipped'])
  const paused = await task()
  await call('PATCH', `/api/tasks/${paused.id}`, { paused: true })
  tick(paused.nextAt! + 1000)
  assert.equal((await runs(paused.id)).length, 0)
  await call('PATCH', `/api/tasks/${paused.id}`, { paused: false })
  assert.equal((await get<Task[]>('/api/tasks')).find((row) => row.id === paused.id)!.nextAt, paused.nextAt)
  for (const { id } of [late, missed, paused]) await call('DELETE', `/api/tasks/${id}`)
})
test('a task that cannot start or that fails is marked and told', async () => {
  const { id, nextAt } = await task()
  await call('DELETE', '/api/key')
  tick(nextAt! + 1000)
  const [failed] = await runs(id)
  assert.equal(failed!.state, 'failed')
  assert.match(failed!.note, /not connected yet/)
  assert.ok(one(`SELECT id FROM notices WHERE title = 'A scheduled task could not start'`))
  await call('POST', '/api/key', { key: TEST_GOOGLE_KEY })
  google.replies.push({ blocked: true })
  const chat = (await (await call('POST', `/api/tasks/${id}/run`)).json() as { id: string }).id
  await settled(chat)
  assert.deepEqual((await runs(id)).map((row) => row.state), ['failed', 'failed'])
  assert.match((await runs(id))[0]!.note, /declined/)
  await call('DELETE', `/api/tasks/${id}`)
})
test('plans that can never run are refused', async () => {
  const refused = async (change: object) => { const response = await call('POST', '/api/tasks', { title: 'x', description: '', prompt: 'x', repeat: 'daily', time: '09:00', endDate: '', notify: true, ...change }); assert.equal(response.status, 400); return ((await response.json()) as { error: string }).error }
  assert.match(await refused({ repeat: 'custom', days: [] }), /at least one day/)
  assert.match(await refused({ repeat: 'once', date: '' }), /Pick a date/)
  assert.match(await refused({ repeat: 'once', date: '2020-01-01' }), /already passed/)
  assert.match(await refused({ time: '99:99' }), /Pick a time/)
})
test('a chat can schedule a task after a yes, but a scheduled task cannot', async () => {
  const input = { title: 'Morning brief', prompt: 'Tell me about today', repeat: 'weekly', days: [1], time: '08:00' }
  google.replies.push({ calls: [{ name: 'schedule_task', args: input }] }, { text: 'Saved.' })
  const id = await begin('every Monday at 8', 'auto')
  const [step] = steps(chatView(id))
  assert.equal(step!.state, 'waiting')
  assert.equal(Object.fromEntries(step!.details).When, 'Every Monday at 8:00 AM')
  decide(id, { [step!.id]: 'approve' })
  await settled(id)
  const saved = (await get<Task[]>('/api/tasks')).find((row) => row.title === 'Morning brief')!
  assert.equal(new Date(saved.nextAt!).getDay(), 1)
  saveSettings({ approval: 'full' })
  google.replies.push({ calls: [{ name: 'schedule_task', args: input }] }, { text: 'No.' })
  const chat = (await (await call('POST', `/api/tasks/${saved.id}/run`)).json() as { id: string }).id
  await settled(chat)
  assert.match(steps(chatView(chat))[0]!.result!, /cannot schedule other tasks/)
  saveSettings({ approval: 'ask' })
  await call('DELETE', `/api/tasks/${saved.id}`)
})
test('tasks saved before the app could start them get a time', async () => {
  const { id } = await task()
  run('UPDATE tasks SET next_at = NULL WHERE id = ?', id)
  clearInterval(startScheduler())
  assert.ok((await get<Task[]>('/api/tasks')).find((row) => row.id === id)!.nextAt)
  await call('DELETE', `/api/tasks/${id}`)
})

test('people, deals and invoices can be brought in with @, within the access rules', async () => {
  const [person] = contacts('acc_02')
  const find = (text: string) => get<{ id: string; name: string; kind: string; where: string }[]>(`/api/mentions?q=${encodeURIComponent(text)}`)
  const found = (await find(person!.name)).find((row) => row.id === person!.id)!
  assert.equal(found.kind, 'contact')
  assert.deepEqual(await find('%'), [])
  sendMessage(await begin('hi'), { text: `call @${person!.name}`, mentions: [found as never] })
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.match(JSON.stringify(google.requests.at(-1)!.contents), new RegExp(`the contact ${person!.name} \\(${person!.id}\\) in ${found.where}`))
  changeAccounts(['acc_02'], { askAi: false })
  assert.ok(!(await find(person!.name)).some((row) => row.id === person!.id))
  changeAccounts(['acc_02'], { askAi: true })
})
test('a project keeps its own instructions, and pinned projects come first', async () => {
  const { id } = await (await call('POST', '/api/projects', { name: 'Zeta', goal: 'Grow', instructions: 'Always answer in French.' })).json() as { id: string }
  await call('POST', '/api/projects', { name: 'Alpha', goal: '' })
  await call('PATCH', `/api/projects/${id}`, { pinned: true })
  const { projects } = await get<{ projects: { id: string; pinned: boolean; instructions: string }[] }>('/api/boot')
  assert.deepEqual([projects[0]!.id, projects[0]!.pinned, projects[0]!.instructions], [id, true, 'Always answer in French.'])
  await settled(startChat({ text: 'bonjour' }, { approval: 'ask', projectId: id }))
  assert.match(JSON.stringify(google.requests.at(-1)!.systemInstruction), /Always answer in French/)
})
