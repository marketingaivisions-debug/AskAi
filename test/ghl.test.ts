import './setup.ts'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { fakeAi } from './fake-ai.ts'
import { AGENCY_TOKEN, CLINIC, CLINIC_TOKEN, fakeGhl, GARAGE } from './fake-ghl.ts'

let ghl = await fakeGhl()
const claude = await fakeAi()
process.env.ANTHROPIC_BASE_URL = claude.url
process.env.ANTHROPIC_AUTH_TOKEN = 'sk-ant-test-key-long-enough'
after(() => { ghl.close(); claude.close() })

const { app } = await import('../server/app.ts')
const { all, getSettings, one, saveSettings } = await import('../server/db.ts')
const { changeAccounts, listAccounts } = await import('../server/accounts.ts')
const { burst, momentOf, syncLocations, withOffset } = await import('../server/ghl.ts')
const { forgetPipelines, live } = await import('../server/live.ts')
const { liveMore } = await import('../server/live-more.ts')
const { liveOwner } = await import('../server/live-owner.ts')
const { checkCall, runCall, toolDefinitions } = await import('../server/tools.ts')
const { chatView, decide, settled, startChat } = await import('../server/agent.ts')
burst.ms = 20

const call = (method: string, path: string, value?: unknown) =>
  app.request(`http://localhost:4100${path}`, { method, headers: { host: 'localhost:4100', 'content-type': 'application/json', 'x-ask-ai': '1' }, ...(value !== undefined && { body: JSON.stringify(value) }) })
const connect = (token: string, locationId = '') => call('POST', '/api/ghl', { token, locationId })
const refusal = async (token: string, locationId = '') => { const response = await connect(token, locationId); assert.equal(response.status, 400); return ((await response.json()) as { error: string }).error }
const context = { chatId: 'chat_x', projectId: null, real: true }
const use = async (name: string, input: object) => { const outcome = await runCall(name, input, context); assert.equal(outcome.isError, undefined, outcome.summary); return JSON.parse(outcome.content as string) }
const fails = async (name: string, input: object) => { const outcome = await runCall(name, input, context); assert.equal(outcome.isError, true); return outcome.summary }
const clinic = { sub_account_id: CLINIC }
const seen = async () => { const { contacts } = await use('search_contacts', clinic) as { contacts: { id: string; name: string }[] }; return (name: string) => contacts.find((row) => row.name === name)!.id }

beforeEach(async () => {
  ghl.close()
  ghl = await fakeGhl()
  process.env.GHL_BASE_URL = ghl.url
  forgetPipelines()
  await call('DELETE', '/api/ghl')
  assert.equal((await connect(`token: ${AGENCY_TOKEN}`)).status, 200)
  assert.equal((await connect(CLINIC_TOKEN, CLINIC)).status, 200)
  changeAccounts([CLINIC, GARAGE], { levelId: 'level_operator', askAi: true })
  ghl.state.sent.length = 0
})

test('connecting swaps the samples for real sub-accounts, and disconnecting brings them back', async () => {
  assert.deepEqual(listAccounts().map((row) => row.name), ['Copper Garage', 'Willow Lane Clinic'])
  const text = await (await call('GET', '/api/boot')).text()
  assert.deepEqual(JSON.parse(text).ghl, { connected: true, agency: true, total: 2, tokens: [{ id: CLINIC, name: 'Willow Lane Clinic' }] })
  assert.doesNotMatch(text, /pit-/)
  assert.match(checkCall('search_contacts', { sub_account_id: 'acc_01' }).problem!, /no sub-account with the id acc_01/)
  assert.match(checkCall('get_contact', { contact_id: 'con_1_1' }).problem!, /no contact with the id/)
  await seen()
  await call('DELETE', '/api/ghl')
  assert.equal(listAccounts().length, 12)
  assert.equal(existsSync(join(process.env.ASK_AI_DATA!, 'keys', 'gohighlevel.json')), false)
  assert.equal(all('SELECT id FROM refs').length, 0)
  assert.match(checkCall('search_contacts', clinic).problem!, /no sub-account/)
})
test('the choice to keep Ask AI out of a client survives a disconnect', async () => {
  changeAccounts([CLINIC], { askAi: false })
  await call('DELETE', '/api/ghl')
  await connect(AGENCY_TOKEN)
  assert.match(checkCall('search_contacts', clinic).problem!, /switched off/)
})
test('connecting sets approvals back to asking, everywhere', async () => {
  await call('DELETE', '/api/ghl')
  saveSettings({ approval: 'full' })
  const id = startChat({ text: 'hello' }, { approval: 'full' })
  await settled(id)
  await connect(AGENCY_TOKEN)
  assert.deepEqual([getSettings().approval, chatView(id).approval], ['ask', 'ask'])
})
test('an agency with thousands of sub-accounts is read completely, a few pages at a time', async () => {
  for (let n = 0; n < 3753; n++) ghl.locations.push({ id: `locManyStandIn${String(n).padStart(6, '0')}`, name: `Client ${n}`, city: '' })
  ghl.state.pastEnd = true
  await Promise.all([syncLocations(true), syncLocations(true)])
  assert.equal(listAccounts().length, 3755)
  const pages = ghl.state.sent.map((item) => Number(item.query.skip))
  assert.equal(new Set(pages).size, pages.length)
  assert.ok(pages.length <= 42 && ghl.state.mostOpen <= 5, `${pages.length} pages, ${ghl.state.mostOpen} at once`)
  const { total, sub_accounts } = await use('list_sub_accounts', {})
  assert.deepEqual([total, sub_accounts.length], [3755, 200])
  assert.equal((await use('list_sub_accounts', { search: 'client 3752' })).length, 1)
  // One edit for all of them is one line in the history. One wrong ID, and nothing changes.
  const ids = listAccounts().map((row) => row.id)
  const lines = one<{ n: number }>('SELECT COUNT(*) AS n FROM history')!.n
  assert.equal((await call('PATCH', '/api/admin/accounts', { ids: [...ids, 'locUnknown'], askAi: false })).status, 400)
  assert.equal(listAccounts().filter((row) => row.askAi).length, 3755)
  assert.equal((await call('PATCH', '/api/admin/accounts', { ids, askAi: false })).status, 200)
  assert.equal(listAccounts().filter((row) => row.askAi).length, 0)
  assert.deepEqual([one<{ n: number }>('SELECT COUNT(*) AS n FROM history')!.n - lines, one<{ text: string }>('SELECT text FROM history ORDER BY id DESC')!.text], [1, 'Turned Ask AI off for 3,755 sub-accounts'])
  // A client that left GoHighLevel leaves the list. When a page shifted while reading, nobody is taken off.
  ghl.locations.splice(1000, 1)
  await syncLocations(true)
  assert.equal(listAccounts().length, 3754)
  ghl.locations.splice(2000, 1, { ...ghl.locations[1999]! })
  await syncLocations(true)
  assert.equal(listAccounts().length, 3754)
})
test('sub-accounts with the same name can be told apart everywhere', async () => {
  const twin = (id: string, name: string, city: string) => ghl.locations.push({ id, name, city, timezone: 'America/Chicago' })
  twin('locTwinStandInAAAA', 'Copper  garage ', 'Elko'); twin('locTwinStandInBBBB', 'Blue Door', ''); twin('locTwinStandInCCCC', 'Blue Door', '')
  twin('locTwinStandInDDDD', 'Oak Hall', 'Reno'); twin('locTwinStandInEEEE', 'Oak Hall', 'reno ')
  await syncLocations(true)
  const names = ['Blue Door (ID ends in BBBB)', 'Blue Door (ID ends in CCCC)', 'Copper garage (Elko)', 'Copper Garage (Reno, NV)', 'Oak Hall (ID ends in DDDD)', 'Oak Hall (ID ends in EEEE)', 'Willow Lane Clinic']
  assert.deepEqual(listAccounts().map((row) => row.name).sort(), [...names].sort())
  assert.deepEqual((await use('list_sub_accounts', { search: 'blue' })).map((row: { name: string }) => row.name), names.slice(0, 2))
  assert.deepEqual(checkCall('create_contact', { sub_account_id: 'locTwinStandInCCCC', name: 'Ada' }).details.find(([key]) => key === 'Sub-account'), ['Sub-account', names[1]])
  assert.ok((JSON.parse(await (await call('GET', '/api/boot')).text()).accounts as { name: string }[]).some((row) => row.name === names[3]))
  changeAccounts(['locTwinStandInBBBB'], { askAi: false })
  assert.match(checkCall('search_contacts', { sub_account_id: 'locTwinStandInBBBB' }).problem!, /switched off for Blue Door \(ID ends in BBBB\)/)
})
test('a wrong token, ID or kind of token is explained, and nothing else is sent anywhere', async () => {
  assert.match(await refusal('gsk_something-that-is-not-for-here'), /starts with pit-/)
  assert.equal(ghl.state.sent.length, 0)
  assert.match(await refusal('pit-wrong-token-000000'), /did not accept this as an agency token.*Location ID/)
  assert.match(await refusal(CLINIC_TOKEN), /fill in its Location ID/)
  assert.match(await refusal(CLINIC_TOKEN, GARAGE), /did not accept this token/)
  assert.match(await refusal(AGENCY_TOKEN, 'locNobodyStandIn0009'), /no sub-account with this Location ID/)
  assert.match(await refusal(AGENCY_TOKEN, '../users/search'), /not a Location ID/)
})
test('every action inside a sub-account has a real version', () => {
  const inside = toolDefinitions().map((tool) => tool.name).filter((name) => !['list_sub_accounts', 'create_file', 'save_memory', 'read_skill', 'save_skill', 'read_project_file', 'ask_questions', 'web_search', 'create_image', 'create_document', 'create_spreadsheet', 'schedule_task'].includes(name))
  assert.deepEqual(inside.filter((name) => !live[name] && !liveMore[name] && !liveOwner[name]), [])
})
test('looking things up reads the real records', async () => {
  assert.deepEqual((await use('list_sub_accounts', {}) as { name: string }[]).map((row) => row.name), ['Copper Garage', 'Willow Lane Clinic'])
  const priya = (await seen())('Priya Stone')
  assert.deepEqual((await use('search_contacts', { ...clinic, tag: 'VIP' })).contacts.map((row: { name: string }) => row.name), ['Priya Stone'])
  const deals = await use('list_opportunities', clinic)
  assert.deepEqual([deals.total_value, deals.totals, deals.stages], [5300.5, { Quoted: { deals: 1, value: 4000 }, 'New Lead': { deals: 1, value: 1200.5 }, Won: { deals: 1, value: 100 } }, ['New Lead', 'Quoted']])
  assert.equal((await use('list_opportunities', { ...clinic, stage: 'quoted' })).deals.length, 1)
  const bills = await use('list_invoices', clinic)
  assert.deepEqual([bills.totals.Overdue, bills.totals.Due, bills.unpaid], [{ invoices: 1, amount: 300 }, { invoices: 1, amount: 80.25 }, { USD: { invoices: 2, still_to_pay: 380.25 } }])
  assert.equal((await use('list_conversations', { ...clinic, unanswered_only: true })).conversations[0].last_message, 'Can we move it?')
  assert.deepEqual((await use('list_appointments', clinic)).appointments.map((row: { title: string; contact: string }) => [row.title, row.contact]), [['First visit', 'Priya Stone']])
  assert.equal((await use('list_appointments', { ...clinic, include_past: true })).appointments.length, 2)
  assert.deepEqual((await use('list_users', clinic)).map((row: { name: string }) => row.name), ['Dana Desk', 'Ana Both', 'Olu Owner'])
  const whole = await use('get_contact', { contact_id: priya })
  assert.deepEqual([whole.notes, whole.messages.map((row: { from: string }) => row.from), whole.opportunities.length, whole.appointments.length, whole.invoices.length], [['Prefers mornings'], ['us', 'Priya Stone'], 1, 1, 1])
  const summary = await use('get_sub_account', clinic)
  assert.deepEqual([summary.contacts, summary.unanswered_conversations, summary.upcoming_appointments, summary.unpaid_invoices], [2, 1, 1, { invoices: 2, total: 380.25 }])
  assert.deepEqual(ghl.writes(), [])
})
test('an area that is off is not read as part of something bigger', async () => {
  const priya = (await seen())('Priya Stone')
  changeAccounts([CLINIC], { levelId: 'level_assistant' })
  assert.match(checkCall('create_contact', { ...clinic, name: 'No One' }).problem!, /can only read/)
  const { rules } = one<{ rules: string }>(`SELECT rules FROM levels WHERE id = 'level_assistant'`)!
  await call('PATCH', '/api/admin/levels/level_assistant', { name: 'Assistant', description: '', canDelete: false, rules: { ...JSON.parse(rules), invoices: 'off' } })
  ghl.state.sent.length = 0
  assert.ok(!('invoices' in await use('get_contact', { contact_id: priya })))
  assert.ok(!ghl.state.sent.some((item) => item.path.startsWith('/invoices')))
})
test('real changes reach GoHighLevel once, in its own format', async () => {
  const id = await seen()
  const { id: ada } = await use('create_contact', { ...clinic, name: 'Ada van Example', email: 'ada@example.com', phone: '+15550120', tags: ['new'], note: 'Asked about braces' })
  assert.deepEqual([ghl.contacts.at(-1)!.firstName, ghl.contacts.at(-1)!.lastName, ghl.notes.at(-1)!.body], ['Ada', 'van Example', 'Asked about braces'])
  await use('update_contact', { contact_id: ada, phone: '+15550121' })
  assert.deepEqual([ghl.contacts.at(-1)!.phone, ghl.contacts.at(-1)!.firstName], ['+15550121', 'Ada'])
  const { id: deal } = await use('create_opportunity', { contact_id: ada, title: 'Braces', value: 2500, stage: 'quoted' })
  assert.equal(ghl.opportunities.at(-1)!.pipelineStageId, 'stageStandIn2')
  await use('update_opportunity', { opportunity_id: deal, stage: 'Won' })
  assert.deepEqual([ghl.opportunities.at(-1)!.status, ghl.opportunities.at(-1)!.pipelineStageId], ['won', 'stageStandIn2'])
  await use('update_opportunity', { opportunity_id: deal, stage: 'New Lead', value: 2600 })
  assert.deepEqual([ghl.opportunities.at(-1)!.status, ghl.opportunities.at(-1)!.pipelineStageId, ghl.opportunities.at(-1)!.monetaryValue], ['open', 'stageStandIn1', 2600])
  assert.match(await fails('create_opportunity', { contact_id: ada, title: 'Again', value: 1, stage: 'New Lead' }), /already has a deal/)
  const { id: invoice } = await use('create_invoice', { contact_id: ada, description: 'Braces, first part', amount: 500 })
  assert.deepEqual([ghl.invoices.at(-1)!._id, ghl.invoices.at(-1)!.status, ghl.invoices.at(-1)!.total], [invoice, 'draft', 500])
  await use('send_message', { contact_id: ada, channel: 'SMS', body: 'Welcome!' })
  await use('send_message', { contact_id: ada, channel: 'Email', subject: 'Hello', body: 'Line one\n<b>two</b>' })
  assert.equal(ghl.messages.at(-1)!.body, '<p>Line one<br>&lt;b&gt;two&lt;/b&gt;</p>')
  await use('update_sub_account', { ...clinic, phone: '+15550199' })
  assert.equal(ghl.locations[0]!.phone, '+15550199')
  assert.equal(ghl.writes().length, 11)
  assert.match(await fails('send_message', { contact_id: id('Omar Field'), channel: 'SMS', body: 'Hi' }), /Missing phone number/)
})
test('an unknown stage is caught before anyone is asked to approve it', async () => {
  const priya = (await seen())('Priya Stone')
  await use('list_opportunities', clinic)
  assert.match(checkCall('create_opportunity', { contact_id: priya, title: 'X', value: 1, stage: 'Negotiation' }).problem!, /stages are: New Lead, Quoted/)
})
test('appointments use the clock of the sub-account', async () => {
  const priya = (await seen())('Priya Stone')
  const at = momentOf(CLINIC, '2027-01-15T14:30')
  assert.equal(new Date(at).toISOString(), '2027-01-15T20:30:00.000Z')
  assert.equal(new Date(momentOf(CLINIC, '2027-07-15T14:30')).toISOString(), '2027-07-15T19:30:00.000Z')
  assert.equal(new Date(momentOf(CLINIC, '2027-01-15T14:30Z')).toISOString(), '2027-01-15T14:30:00.000Z')
  assert.equal(withOffset(CLINIC, at), '2027-01-15T14:30:00-06:00')
  const input = { contact_id: priya, title: 'Checkup', starts_at: '2027-07-15T14:30' }
  assert.ok(checkCall('book_appointment', input).details.some(([name, value]) => name === 'When' && /Jul 15, 2027.*2:30.PM CDT/.test(value)))
  const { id } = await use('book_appointment', input)
  assert.deepEqual([ghl.events.at(-1)!.startTime, ghl.events.at(-1)!.endTime], ['2027-07-15T14:30:00-05:00', '2027-07-15T15:00:00-05:00'])
  assert.match(await fails('book_appointment', input), /no longer available/)
  await use('update_appointment', { appointment_id: id, starts_at: '2027-07-16T09:00' })
  assert.deepEqual([ghl.events.at(-1)!.startTime, ghl.events.at(-1)!.appointmentStatus], ['2027-07-16T09:00:00-05:00', 'confirmed'])
  await use('update_appointment', { appointment_id: id, status: 'Cancelled' })
  assert.equal(ghl.events.at(-1)!.appointmentStatus, 'cancelled')
  assert.match(await fails('book_appointment', { ...input, starts_at: '2020-01-01T10:00' }), /in the past/)
  ghl.calendars.push({ id: 'calStandIn2', name: 'Surgery', locationId: CLINIC, isActive: true })
  assert.match(await fails('book_appointment', { ...input, starts_at: '2027-08-01T10:00' }), /Checkups, Surgery/)
})
test('creating a real sub-account works with the agency token and needs it', async () => {
  const { id } = await use('create_sub_account', { name: 'Fresh Start Yoga', city: 'Austin' })
  assert.equal(ghl.locations.at(-1)!.companyId, 'companyStandIn01')
  assert.ok(listAccounts().some((row) => row.id === id))
  assert.match(await fails('search_contacts', { sub_account_id: id }), /Fresh Start Yoga, so it needs a token of its own/)
  ghl.state.noScope = '/locations/'
  assert.match(await fails('create_sub_account', { name: 'Not Allowed' }), /highest agency plan/)
  ghl.state.noScope = ''
  await call('DELETE', '/api/ghl')
  await connect(CLINIC_TOKEN, CLINIC)
  assert.match(await fails('create_sub_account', { name: 'No Agency' }), /needs your agency token/)
})
test('a missing permission says where to tick it', async () => {
  ghl.state.noScope = '/invoices/'
  assert.match(await fails('list_invoices', clinic), /missing a permission.*Private Integrations/)
  assert.match((await use('get_sub_account', clinic)).unpaid_invoices, /Could not be read.*missing a permission/)
})
test('lookups are repeated after trouble, but a change is never sent twice', async () => {
  const priya = (await seen())('Priya Stone')
  ghl.state.broken = 2
  await use('search_contacts', clinic)
  ghl.state.full = 1
  await use('send_message', { contact_id: priya, channel: 'SMS', body: 'After a wait' })
  ghl.state.sent.length = 0
  ghl.state.broken = 1
  assert.match(await fails('send_message', { contact_id: priya, channel: 'SMS', body: 'Hi' }), /may or may not have happened/)
  ghl.state.drop = true
  assert.match(await fails('send_message', { contact_id: priya, channel: 'SMS', body: 'Hi' }), /may or may not have happened/)
  assert.equal(ghl.writes().length, 2)
})
test('the approval card says it is real, and nothing is sent before the yes', async () => {
  const priya = (await seen())('Priya Stone')
  ghl.state.sent.length = 0
  claude.replies.push({ calls: [{ name: 'send_message', input: { contact_id: priya, channel: 'SMS', body: 'See you Friday' } }] }, { text: 'Sent.' })
  const id = startChat({ text: 'text Priya' }, { approval: 'ask' })
  await settled(id)
  assert.match(JSON.stringify(claude.requests.at(-1)), /REAL client sub-accounts/)
  const step = chatView(id).messages.at(-1)!.blocks!.find((block) => block.type === 'step')!
  assert.equal(step.type === 'step' && step.state, 'waiting')
  assert.deepEqual(step.type === 'step' && [step.real, step.details], [true, [['Runs in', 'GoHighLevel, in your real account'], ['Sub-account', 'Willow Lane Clinic'], ['To', '+15550110'], ['Message', 'See you Friday']]])
  assert.deepEqual(ghl.writes(), [])
  decide(id, { [step.type === 'step' ? step.id : '']: 'approve' })
  await settled(id)
  assert.equal(ghl.writes().length, 1)
  assert.equal(ghl.messages.at(-1)!.body, 'See you Friday')
})
test('something approved for a sample never happens for real', async () => {
  await call('DELETE', '/api/ghl')
  claude.replies.push({ calls: [{ name: 'create_sub_account', input: { name: 'Only Practice', plan_id: 'plan_starter' } }] }, { text: 'Okay.' })
  const id = startChat({ text: 'make one' }, { approval: 'ask' })
  await settled(id)
  const step = chatView(id).messages.at(-1)!.blocks!.find((block) => block.type === 'step')!
  await connect(AGENCY_TOKEN)
  ghl.state.sent.length = 0
  decide(id, { [step.type === 'step' ? step.id : '']: 'approve' })
  await settled(id)
  assert.deepEqual(ghl.writes(), [])
  assert.match(JSON.stringify(chatView(id).messages), /connection changed/)
})
test('a lookup in the same reply cannot turn a refused message into one that is sent without a yes', async () => {
  const priya = ghl.contacts[0]!.id
  claude.replies.push({ calls: [{ name: 'search_contacts', input: clinic }, { name: 'send_message', input: { contact_id: priya, channel: 'SMS', body: 'Hi' } }] }, { text: 'Done.' })
  const id = startChat({ text: 'text Priya' }, { approval: 'ask' })
  await settled(id)
  assert.deepEqual(ghl.writes(), [])
  assert.deepEqual(chatView(id).messages.at(-1)!.blocks!.flatMap((block) => (block.type === 'step' ? [block.state] : [])), ['done', 'failed'])
})

test('every list of things works on the real records', async () => {
  const list = async (kind: string) => use('list_items', { ...clinic, kind })
  assert.deepEqual((await list('workflows')).workflows.map((row: { name: string }) => row.name), ['Welcome', 'Winter offer'])
  assert.equal((await list('forms')).forms[0].name, 'New patient')
  assert.equal((await list('surveys')).total, 0)
  assert.equal((await list('funnels')).funnels[0].pages, 2)
  assert.match((await list('trigger_links')).trigger_links[0].address, /willowlane/)
  assert.equal((await list('email_templates')).email_templates[0].name, 'News')
  assert.equal((await list('blog_posts')).blog_posts[0].status, 'published')
  assert.equal((await list('social_posts')).social_posts[0].platform, 'facebook')
  assert.equal((await list('social_accounts')).social_accounts[0].name, 'Willow Lane')
  assert.deepEqual((await list('products')).products[0].prices, ['$49.50'])
  assert.equal((await list('custom_values')).custom_values[0].value, '9 to 5')
  assert.equal((await list('custom_fields')).custom_fields[0].name, 'Allergies')
  const { answers } = await use('list_submissions', { ...clinic, kind: 'forms' })
  assert.deepEqual(answers[0].answers, { reason: 'Whitening' })
  assert.deepEqual(Object.values((await use('free_times', { ...clinic, days: 7 })).open_times), [['9:00 AM', '9:30 AM']])
})
test('tasks, workflows, custom values, products and drafts reach the right place', async () => {
  const priya = (await seen())('Priya Stone')
  const { tasks } = await use('list_tasks', clinic)
  assert.deepEqual(tasks.map((row: { title: string; contact: string; overdue: boolean }) => [row.title, row.contact, row.overdue]), [['Send the plan', 'Priya Stone', true]])
  await use('complete_task', { task_id: tasks[0].id, done: true })
  assert.equal(ghl.tasks[0]!.completed, true)
  await use('create_task', { contact_id: priya, title: 'Call back', due_at: '2027-06-01T09:00' })
  assert.equal(ghl.tasks.at(-1)!.dueDate, '2027-06-01T14:00:00.000Z')
  await use('list_items', { ...clinic, kind: 'workflows' })
  await use('change_workflow', { contact_id: priya, workflow_id: 'flowStandIn1', action: 'add' })
  assert.deepEqual(ghl.workflows[0]!.people, [priya])
  assert.equal((await use('save_custom_value', { ...clinic, name: 'opening hours', value: '8 to 4' })).before, '9 to 5')
  assert.equal(ghl.customValues.length, 1)
  await use('create_product', { ...clinic, name: 'Care plan', type: 'Service', price: 30, every: 'month' })
  await use('save_draft', { ...clinic, kind: 'social_post', title: 'Open day', content: 'Come by.' })
  await use('save_draft', { ...clinic, kind: 'blog_post', title: 'Healthy gums', content: '## Why\n\n<script>alert(1)</script>' })
  await use('save_draft', { ...clinic, kind: 'email_template', title: 'June', content: '**Hello**', subject: 'June news' })
  const [product, price, social, blog, template] = ghl.made as Record<string, any>[]
  assert.equal(product!.productType, 'SERVICE')
  assert.deepEqual([price!.amount, price!.type, price!.recurring.interval], [30, 'recurring', 'month'])
  assert.deepEqual([social!.status, social!.accountIds, blog!.status], ['draft', [], 'DRAFT'])
  assert.doesNotMatch(blog!.rawHTML, /<script/)
  assert.match(template!.editorContent, /<strong>Hello<\/strong>/)
})
test('messages for later are held by GoHighLevel and can be cancelled there', async () => {
  const priya = (await seen())('Priya Stone')
  const sms = await use('schedule_message', { contact_id: priya, channel: 'SMS', body: 'See you', send_at: '2027-06-01T09:00' })
  const mail = await use('schedule_message', { contact_id: priya, channel: 'Email', subject: 'Hi', body: 'See you', send_at: '2027-06-01T09:00' })
  assert.deepEqual(ghl.later.map((row) => row.scheduledTimestamp), [Date.parse('2027-06-01T14:00:00Z') / 1000, Date.parse('2027-06-01T14:00:00Z') / 1000])
  assert.equal((await use('list_items', { ...clinic, kind: 'scheduled_messages' })).messages.length, 2)
  await use('cancel_message', { message_id: sms.message_id })
  await use('cancel_message', { message_id: mail.message_id })
  assert.equal(ghl.later.length, 0)
})
test('a bulk message goes once to each person who may be written to', async () => {
  const find = await seen()
  const [priya, omar] = [find('Priya Stone'), find('Omar Field')]
  const input = { ...clinic, contact_ids: [priya, omar], channel: 'SMS', body: 'Hi {first_name}, we are open.' }
  assert.equal(checkCall('bulk_message', input).always, true)
  const first = await use('bulk_message', input)
  assert.equal(first.sent, 1)
  assert.match(first.left_out[0], /Omar Field: no phone number/)
  assert.equal(ghl.messages.at(-1)!.body, 'Hi Priya, we are open.')
  ghl.contacts[0]!.dndSettings = { SMS: { status: 'active' } }
  assert.match((await use('bulk_message', input)).left_out[0], /Priya Stone: asked not to be contacted/)
  ghl.contacts[0]!.dndSettings = undefined
  const before = ghl.messages.length
  const stopped = new AbortController()
  stopped.abort()
  const outcome = JSON.parse((await runCall('bulk_message', input, { ...context, signal: stopped.signal })).content as string)
  assert.deepEqual([outcome.sent, outcome.not_tried, ghl.messages.length], [0, 2, before])
  await use('bulk_tag', { ...clinic, contact_ids: [priya, omar], add: ['spring'], remove: ['vip'] })
  assert.deepEqual(ghl.contacts.map((row) => row.tags), [['spring'], ['spring']])
})
