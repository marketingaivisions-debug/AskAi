// The things only the person decides: rebilling, SaaS mode, users, invoices, going live. In the samples and against the stand-in GoHighLevel.
import './setup.ts'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import type { ApprovalMode, ChatView, StepView } from '../shared/types.ts'
import { DEFAULT_SETTINGS } from '../shared/types.ts'
import { fakeAi } from './fake-ai.ts'
import { AGENCY_TOKEN, CLINIC, CLINIC_TOKEN, fakeGhl, GARAGE } from './fake-ghl.ts'

let ghl = await fakeGhl()
const claude = await fakeAi()
process.env.ANTHROPIC_BASE_URL = claude.url
process.env.ANTHROPIC_AUTH_TOKEN = 'sk-ant-test-key-long-enough'
after(() => { ghl.close(); claude.close() })

const { app } = await import('../server/app.ts')
const { all, one, run, saveSettings } = await import('../server/db.ts')
const { changeAccounts } = await import('../server/accounts.ts')
const { burst } = await import('../server/ghl.ts')
const { forgetPipelines } = await import('../server/live.ts')
const { checkCall, needsApproval, runCall, toolDefinitions } = await import('../server/tools.ts')
const { chatView, decide, settled, startChat } = await import('../server/agent.ts')
burst.ms = 20

const call = (method: string, path: string, value?: unknown) =>
  app.request(`http://localhost:4100${path}`, { method, headers: { host: 'localhost:4100', 'content-type': 'application/json', 'x-ask-ai': '1' }, ...(value !== undefined && { body: JSON.stringify(value) }) })
/** What the person does by pressing Approve: the check first, then the action. */
const tell = async (name: string, input: object) => {
  const { problem, real, details } = checkCall(name, input)
  assert.equal(problem, null)
  const outcome = await runCall(name, input, { chatId: 'chat_x', projectId: null, real })
  assert.equal(outcome.isError, undefined, outcome.summary)
  return { ...JSON.parse(outcome.content as string), card: Object.fromEntries(details) }
}
const refused = (name: string, input: object) => { const { problem } = checkCall(name, input); assert.ok(problem, `${name} should be refused`); return problem }
const failed = async (name: string, input: object) => { const outcome = await runCall(name, input, { chatId: 'chat_x', projectId: null }); assert.equal(outcome.isError, true); return outcome.summary }
const steps = (chat: ChatView) => chat.messages.flatMap((message) => message.blocks ?? []).filter((block): block is StepView => block.type === 'step')
const begin = async (text: string, approval: ApprovalMode) => { const id = startChat({ text }, { approval }); await settled(id); return id }
const connect = async () => {
  ghl.close()
  ghl = await fakeGhl()
  process.env.GHL_BASE_URL = ghl.url
  forgetPipelines()
  assert.equal((await call('POST', '/api/ghl', { token: AGENCY_TOKEN, locationId: '' })).status, 200)
  assert.equal((await call('POST', '/api/ghl', { token: CLINIC_TOKEN, locationId: CLINIC })).status, 200)
  changeAccounts([CLINIC, GARAGE], { levelId: 'level_builder', askAi: true })
  ghl.state.sent.length = 0
}
const clinic = { sub_account_id: CLINIC }
const A = { sub_account_id: 'acc_01' }
const REBILL = { sub_account_ids: ['acc_01', 'acc_02'], services: ['phone', 'email'], on: true, markup_percent: 25 }

beforeEach(async () => {
  await call('DELETE', '/api/ghl')
  changeAccounts(['acc_01', 'acc_02'], { levelId: 'level_operator', askAi: true })
  claude.replies.length = 0
})

// ---- Only when told
const TOLD: Record<string, object> = {
  set_rebilling: REBILL, change_saas: { ...A, action: 'pause' }, create_user: { ...A, name: 'New Person', email: 'new@example.com', role: 'User' },
  create_coupon: { ...A, name: 'Spring', code: 'SPRING', type: 'percent', value: 10 }, create_workflow: { ...A, name: 'Hello', triggers: [], steps: [{ type: 'sms', name: 'Say hi', fields: '{"body":"Hi"}' }] },
}
test('everything the person decides is marked so, and always asks', () => {
  const marked = ['create_user', 'update_user', 'delete_user', 'set_rebilling', 'change_saas', 'send_invoice', 'record_payment', 'void_invoice', 'create_coupon', 'create_pipeline', 'create_workflow', 'publish_workflow', 'publish_post']
  const names = toolDefinitions().map((tool) => tool.name)
  assert.deepEqual(marked.filter((name) => !names.includes(name)), [])
  for (const [name, input] of Object.entries(TOLD)) {
    const check = checkCall(name, input)
    assert.equal(check.problem, null, name)
    assert.equal(check.always, 'told', name)
    for (const mode of ['ask', 'auto', 'full'] as const) assert.equal(needsApproval(check.risk, mode, check.always), true, `${name} in ${mode}`)
  }
})
test('even with full access, each one waits for a yes, and a no changes nothing', async () => {
  const saas = () => one<{ saas: string }>('SELECT saas FROM accounts WHERE id = ?', 'acc_01')!.saas
  const work = Object.entries(TOLD)
  claude.replies.push({ calls: work.map(([name, input]) => ({ name, input })) }, { text: 'Okay, nothing changed.' })
  const id = await begin('do it all', 'full')
  assert.equal(chatView(id).status, 'waiting')
  assert.deepEqual(steps(chatView(id)).map((step) => step.state), work.map(() => 'waiting'))
  const before = [all('SELECT * FROM rebilling').length, all('SELECT * FROM users').length, all('SELECT * FROM items').length, saas()]
  decide(id, Object.fromEntries(steps(chatView(id)).map((step) => [step.id, 'decline' as const])))
  await settled(id)
  assert.deepEqual([all('SELECT * FROM rebilling').length, all('SELECT * FROM users').length, all('SELECT * FROM items').length, saas()], before)
})
test('a scheduled task with full access waits as well, and says so', async () => {
  saveSettings({ approval: 'full' })
  await call('POST', '/api/tasks', { title: 'Rebill', description: '', prompt: 'Turn on rebilling', repeat: 'manual', time: '08:00', days: [], date: '', endDate: '', notify: true })
  const task = (await (await call('GET', '/api/tasks')).json() as { id: string; title: string }[]).find((row) => row.title === 'Rebill')!.id
  claude.replies.push({ calls: [{ name: 'set_rebilling', input: REBILL }] }, { text: 'Done.' })
  const { id } = await (await call('POST', `/api/tasks/${task}/run`)).json() as { id: string }
  await settled(id)
  assert.equal(chatView(id).status, 'waiting')
  assert.equal(all('SELECT * FROM rebilling').length, 0)
  assert.ok(all<{ title: string }>('SELECT title FROM notices WHERE chat_id = ?', id).some((row) => /waiting/.test(row.title)))
  await call('DELETE', `/api/tasks/${task}`)
  saveSettings({ approval: 'ask' })
})
test('the AI is told the rule, and the switch in Agency admin turns all of it off', async () => {
  claude.replies.push({ text: 'Hi.' })
  await begin('hello', 'ask')
  assert.match(JSON.stringify(claude.requests.at(-1)), /Only when you are told to.*never being told/)
  saveSettings({ capabilities: { ...DEFAULT_SETTINGS.capabilities, owner: false } })
  for (const [name, input] of Object.entries(TOLD)) assert.match(refused(name, input), /switched off in Agency admin/)
  assert.equal(checkCall('get_billing', A).problem, null)
  saveSettings({ capabilities: DEFAULT_SETTINGS.capabilities })
})

// ---- The samples
test('rebilling shows what it costs the client, and refuses to guess', async () => {
  const { card } = await tell('set_rebilling', REBILL)
  assert.equal(card.Services, 'Phone calls and SMS, Email')
  assert.match(card.Markup, /25%, so \$10\.00 of use costs the client \$12\.50/)
  assert.match(card['Good to know'], /replaces any markup/)
  assert.deepEqual((await tell('get_billing', A)).rebilling, [{ service: 'Email', rebilling: 'on', markup_percent: 25 }, { service: 'Phone calls and SMS', rebilling: 'on', markup_percent: 25 }])
  assert.match(refused('set_rebilling', { ...REBILL, markup_percent: undefined }), /Ask the person which markup/)
  assert.match(refused('set_rebilling', { ...REBILL, markup_percent: -5 }), /not valid/)
  // One closed sub-account among several stops the whole thing before anyone is asked.
  changeAccounts(['acc_02'], { levelId: 'level_assistant' })
  assert.match(refused('set_rebilling', REBILL), /can only read SaaS and rebilling/)
  changeAccounts(['acc_02'], { levelId: 'level_operator' })
  await tell('change_saas', { sub_account_id: 'acc_02', action: 'turn_off' })
  assert.deepEqual((await tell('set_rebilling', { ...REBILL, markup_percent: 0 })).not_changed.length, 1)
  await tell('change_saas', { sub_account_id: 'acc_02', action: 'turn_on', plan_id: 'plan_scale' })
  assert.equal((await tell('get_billing', { sub_account_id: 'acc_02' })).plan, 'Scale')
  await tell('set_rebilling', { ...REBILL, on: false, markup_percent: undefined })
  assert.equal((await tell('get_billing', A)).rebilling[0].rebilling, 'off')
})
test('sample invoices can be sent, paid and cancelled, each only once', async () => {
  const contact = one<{ id: string }>(`SELECT id FROM contacts WHERE account_id = 'acc_01' AND email != '' AND phone != '' LIMIT 1`)!.id
  const make = async () => (await tell('create_invoice', { contact_id: contact, description: 'Visit', amount: 120 })).id as string
  const first = await make()
  assert.match(refused('record_payment', { invoice_id: first, method: 'cash' }), /still a draft/)
  assert.equal((await tell('send_invoice', { invoice_id: first, by: 'Email' })).status, 'Due')
  assert.match(refused('record_payment', { invoice_id: first, method: 'cash', amount: 500 }), /Only \$120/)
  assert.match((await tell('record_payment', { invoice_id: first, method: 'bank_transfer' })).card['Good to know'], /Nobody is charged/)
  assert.match(refused('record_payment', { invoice_id: first, method: 'cash' }), /already paid/)
  const second = await make()
  await tell('void_invoice', { invoice_id: second })
  assert.match(refused('send_invoice', { invoice_id: second, by: 'SMS' }), /already void/)
})
test('a sample workflow is a draft until it is switched on, and what samples cannot do is said before asking', async () => {
  const { id, card } = await tell('create_workflow', { ...A, name: 'Welcome new people', triggers: [{ type: 'contact_created', name: 'New contact' }], steps: [{ type: 'sms', name: 'Say hello', fields: '{"body":"Hi there"}' }, { type: 'add_contact_tag', name: 'Tag', fields: '{"tags":["new"]}' }] })
  assert.match(card.Steps, /1\. Say hello \(body: Hi there\)\n2\. Tag/)
  assert.match(refused('publish_workflow', { workflow_id: id, on: false }), /already off/)
  assert.equal((await tell('publish_workflow', { workflow_id: id, on: true })).status, 'published')
  assert.match(refused('create_workflow', { ...A, name: 'x', triggers: [], steps: [{ type: 'sms', name: 'Bad', fields: 'not json' }] }), /fields of "Bad" are not a JSON object/)
  assert.match(await failed('create_workflow', { ...A, name: 'x', triggers: [], steps: [{ type: 'rocket', name: 'Fly' }] }), /no action of the type rocket/)
  assert.match(refused('create_pipeline', { ...A, name: 'Sales', stages: ['New'] }), /share one pipeline/)
  assert.match(refused('publish_post', { ...A, social_account_ids: ['x'], text: 'Hi' }), /no social accounts/)
  assert.match(refused('create_coupon', { ...A, name: 'x', code: 'HALF', type: 'percent', value: 150 }), /more than 100%/)
})

// ---- Real sub-accounts, with the stand-in
test('rebilling reaches GoHighLevel per service, and says where it did not work', async () => {
  await connect()
  const one = await tell('set_rebilling', { sub_account_ids: [CLINIC], services: ['phone', 'conversation_ai'], on: true, markup_percent: 40 })
  assert.equal(one.card['Runs in'], 'GoHighLevel, in your real account')
  assert.deepEqual(ghl.billing.rebilling[CLINIC], { Phone: { optIn: true, enabled: true, markup: 40 }, conversation_AI: { optIn: true, enabled: true, markup: 40 } })
  assert.deepEqual(one.problems, [])
  const both = await tell('set_rebilling', { sub_account_ids: [CLINIC, GARAGE], services: ['email'], on: true, markup_percent: 10 })
  assert.match(both.changed[0], /Email: Willow Lane Clinic$/)
  assert.match(both.problems[0], /not changed for Copper Garage: Saas Mode not activated/)
  assert.match(both.advice, /change_saas/)
  assert.match(await failed('set_rebilling', { sub_account_ids: [GARAGE], services: ['email'], on: true, markup_percent: 10 }), /Saas Mode not activated/)
  const { rebilling, note } = await tell('get_billing', clinic)
  assert.equal(rebilling.length, 3)
  assert.match(note, /only what was set from here/)
  await tell('set_rebilling', { sub_account_ids: [CLINIC], services: ['phone'], on: false })
  assert.deepEqual(ghl.billing.rebilling[CLINIC]!.Phone, { enabled: false })
})
test('SaaS mode goes on with a known plan at a known price, and off, paused and resumed', async () => {
  await connect()
  const garage = { sub_account_id: GARAGE }
  assert.match(refused('change_saas', { ...garage, action: 'turn_on', plan_id: 'planStandIn1' }), /list_plans first/)
  assert.deepEqual((await runCall('list_plans', {}, { chatId: 'c', projectId: null })).content, JSON.stringify([{ id: 'planStandIn1', name: 'Clinic plan', includes: ['calendars'], prices: [{ price: '$297', every: 'month' }] }]))
  assert.match(refused('change_saas', { ...garage, action: 'turn_on', plan_id: 'planStandIn1', every: 'year' }), /no price per year/)
  const on = await tell('change_saas', { ...garage, action: 'turn_on', plan_id: 'planStandIn1' })
  assert.equal(on.card.Plan, 'Clinic plan, $297 a month')
  assert.match(on.next, /add a card/)
  assert.deepEqual(ghl.writes().at(-1)!.body, { companyId: 'companyStandIn01', isSaaSV2: true, saasPlanId: 'planStandIn1', priceId: 'priceStandIn1' })
  assert.equal((await tell('get_billing', garage)).plan, 'Clinic plan')
  assert.match(refused('update_sub_account', { ...garage, plan_id: 'planStandIn1' }), /cannot be changed from here/)
  await tell('change_saas', { ...garage, action: 'pause' })
  assert.ok(ghl.billing.paused.has(GARAGE))
  await tell('change_saas', { ...garage, action: 'resume' })
  await tell('change_saas', { ...garage, action: 'turn_off' })
  assert.deepEqual([ghl.billing.paused.size, ghl.billing.saas.has(GARAGE)], [0, false])
  assert.match((await tell('get_billing', garage)).saas_mode, /no SaaS subscription/)
  // A missing permission or a missing agency token says what to do.
  ghl.state.noScope = '/saas/'
  assert.match(await failed('set_rebilling', { sub_account_ids: [CLINIC], services: ['email'], on: true, markup_percent: 1 }), /tick the SaaS permissions/)
  await call('DELETE', '/api/ghl')
  await call('POST', '/api/ghl', { token: CLINIC_TOKEN, locationId: CLINIC })
  assert.match(await failed('set_rebilling', { sub_account_ids: [CLINIC], services: ['email'], on: true, markup_percent: 1 }), /agency's own GoHighLevel token/)
})
test('a new user gets a password nobody sees, and chooses their own', async () => {
  await connect()
  const said: string[] = []
  const { warn, error, log } = console
  console.warn = console.error = console.log = (...parts: unknown[]) => void said.push(parts.join(' '))
  const input = { ...clinic, name: 'Mina van Dale', email: 'mina@example.com', role: 'User' }
  claude.replies.push({ calls: [{ name: 'create_user', input }] }, { text: 'Added.' })
  const id = await begin('add Mina', 'full')
  assert.equal(ghl.writes().length, 0)
  decide(id, { [steps(chatView(id))[0]!.id]: 'approve' })
  await settled(id)
  Object.assign(console, { warn, error, log })
  const { password, ...body } = ghl.writes().at(-1)!.body
  assert.deepEqual(body, { companyId: 'companyStandIn01', firstName: 'Mina', lastName: 'van Dale', email: 'mina@example.com', type: 'account', role: 'user', locationIds: [CLINIC] })
  assert.ok(password.length > 30)
  const folder = process.env.ASK_AI_DATA!
  const kept = (readdirSync(folder, { recursive: true }) as string[]).map((name) => join(folder, name)).filter((path) => statSync(path).isFile()).map((path) => readFileSync(path, 'latin1')).join()
  for (const place of [JSON.stringify(claude.requests), JSON.stringify(chatView(id)), said.join(), kept]) assert.ok(!place.includes(password))
  assert.match(JSON.stringify(claude.requests.at(-1)), /Forgot password/)
  assert.match(refused('create_user', { ...input, email: 'mina' }), /whole email address/)
  assert.match(await failed('create_user', input), /already exists/)
})
test('changing and removing a user leaves their other sub-accounts alone', async () => {
  await connect()
  const users = await (await runCall('list_users', clinic, { chatId: 'c', projectId: null })).content as string
  assert.match(users, /"name":"Ana Both".*"also_in":"1 other sub-account"/)
  const [dana, , ana] = ghl.users as { id: string; name: string; roles: { role: string; locationIds: string[] } }[]
  assert.match((await tell('update_user', { user_id: ana!.id, role: 'Admin' })).card['Good to know'], /1 other sub-account too/)
  assert.deepEqual([ana!.name, ana!.roles.role, ana!.roles.locationIds], ['Ana Both', 'admin', [CLINIC, GARAGE]])
  assert.match(refused('update_user', { user_id: ana!.id, email: 'x@example.com' }), /does not let other apps change the email/)
  await tell('delete_user', { user_id: ana!.id })
  assert.deepEqual(ana!.roles.locationIds, [GARAGE])
  assert.match(refused('delete_user', { user_id: ana!.id }), /has the id/)
  await tell('delete_user', { user_id: dana!.id })
  assert.ok(!ghl.users.includes(dana as never))
  assert.match(refused('delete_user', { user_id: 'userStandIn4' }), /belongs to the agency itself/)
  changeAccounts([CLINIC], { levelId: 'level_operator' })
  assert.match(refused('delete_user', { user_id: dana!.id }), /has the id/)
})
test('real invoices are sent for someone, and payments are noted once and never too much', async () => {
  await connect()
  await runCall('search_contacts', clinic, { chatId: 'c', projectId: null })
  await runCall('list_invoices', clinic, { chatId: 'c', projectId: null })
  const [bill] = ghl.invoices as Record<string, any>[]
  const sent = await tell('send_invoice', { invoice_id: bill!._id, by: 'Both' })
  assert.deepEqual([sent.card.Amount, sent.card['Goes to']], ['$300', 'priya@example.com and +15550110'])
  assert.deepEqual(bill!.sentBy, { altId: CLINIC, altType: 'location', userId: 'userStandIn1', action: 'sms_and_email', liveMode: true })
  assert.equal((await tell('record_payment', { invoice_id: bill!._id, method: 'cash', amount: 100, note: 'At the desk' })).still_to_pay, 200)
  assert.deepEqual([bill!.paidBy.mode, bill!.paidBy.notes, bill!.paidBy.card], ['cash', 'Paid by cash. At the desk', undefined])
  // Someone else notes money in GoHighLevel in the meantime.
  bill!.amountDue = 50
  assert.match(await failed('record_payment', { invoice_id: bill!._id, method: 'cash', amount: 200 }), /Only \$50/)
  ghl.state.strictPayments = true
  assert.equal((await tell('record_payment', { invoice_id: bill!._id, method: 'check' })).still_to_pay, 0)
  assert.match(refused('record_payment', { invoice_id: bill!._id, method: 'cash' }), /already paid/)
  // A draft made here can be sent straight away.
  const { id } = await tell('create_invoice', { contact_id: ghl.contacts[0]!.id, description: 'Check-up', amount: 90 })
  await tell('send_invoice', { invoice_id: id, by: 'SMS' })
  await tell('void_invoice', { invoice_id: id })
  assert.equal(ghl.invoices.at(-1)!.status, 'void')
})
test('discount codes, pipelines, workflows and posts reach the right place', async () => {
  await connect()
  const free = (name: string, input: object) => runCall(name, input, { chatId: 'c', projectId: null })
  await tell('create_coupon', { ...clinic, name: 'June', code: 'june20', type: 'percent', value: 20, starts_at: '2027-06-01T09:00', ends_at: '2027-06-30T18:00', uses: 50 })
  assert.deepEqual(ghl.billing.coupons.at(-1), { _id: ghl.billing.coupons.at(-1)!._id, altId: CLINIC, altType: 'location', name: 'June', code: 'JUNE20', discountType: 'percentage', discountValue: 20, startDate: '2027-06-01T14:00:00Z', endDate: '2027-06-30T23:00:00Z', usageLimit: 50 })
  assert.match((await free('list_items', { ...clinic, kind: 'coupons' })).content as string, /"code":"JUNE20","discount":"20%"/)

  await tell('create_pipeline', { ...clinic, name: 'Implants', stages: ['Asked', 'Booked', 'Done'] })
  assert.deepEqual(ghl.pipelines.at(-1)!.stages.map((row) => [row.name, row.position]), [['Asked', 1], ['Booked', 2], ['Done', 3]])
  assert.match(refused('create_pipeline', { ...clinic, name: 'x', stages: ['New', 'new'] }), /same name/)

  assert.match((await free('workflow_steps', { ...clinic, kind: 'action', search: 'sms' })).content as string, /"type":"sms"/)
  const flow = { ...clinic, name: 'Hello', triggers: [{ type: 'contact_created', name: 'New contact' }], steps: [{ type: 'sms', name: 'Hi', fields: '{"body":"Hi"}' }, { type: 'add_contact_tag', name: 'Tag', fields: '{"tags":["new"]}' }] }
  const count = ghl.workflows.length
  assert.match(await failed('create_workflow', { ...flow, steps: [{ type: 'rocket', name: 'Fly' }] }), /nothing was saved: actions: Unknown step type rocket/)
  assert.equal(ghl.workflows.length, count)
  const { id, status } = await tell('create_workflow', flow)
  assert.equal(status, 'draft')
  assert.deepEqual((ghl.workflows.at(-1) as Record<string, any>).definition.edges, [{ from: 'step-1', to: 'step-2' }])
  await tell('publish_workflow', { workflow_id: id, on: true })
  assert.equal(ghl.workflows.at(-1)!.status, 'published')
  ghl.state.noWorkflows = true
  assert.match(await failed('create_workflow', flow), /has not switched on building workflows from other apps for Willow Lane Clinic/)

  assert.match(refused('publish_post', { ...clinic, social_account_ids: ['socStandIn1'], text: 'Open day' }), /list_items with kind social_accounts/)
  await free('list_items', { ...clinic, kind: 'social_accounts' })
  const post = await tell('publish_post', { ...clinic, social_account_ids: ['socStandIn1'], text: 'Open day', publish_at: '2027-06-01T09:00' })
  assert.equal(post.card['Goes on'], 'Willow Lane (facebook)')
  const { scheduleDate, status: state, accountIds, userId } = ghl.made.at(-1) as Record<string, any>
  assert.deepEqual([scheduleDate, state, accountIds, userId], ['2027-06-01T14:00:00.000Z', 'scheduled', ['socStandIn1'], 'userStandIn1'])
  assert.match(refused('publish_post', { ...clinic, social_account_ids: ['socStandIn1'], text: 'x', publish_at: '2020-01-01T09:00' }), /has passed/)
})
test('without a yes nothing about money reaches GoHighLevel', async () => {
  await connect()
  claude.replies.push({ calls: [{ name: 'set_rebilling', input: { sub_account_ids: [CLINIC], services: ['phone'], on: true, markup_percent: 900 } }] }, { text: 'Okay, I left it.' })
  const id = await begin('what does rebilling do?', 'full')
  assert.deepEqual(ghl.writes(), [])
  decide(id, { [steps(chatView(id))[0]!.id]: 'decline' })
  await settled(id)
  assert.deepEqual(ghl.writes(), [])
  run('DELETE FROM rebilling')
})
