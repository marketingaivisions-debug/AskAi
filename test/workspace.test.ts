// Ask AI inside one sub-account: the app keeps the chat there, whatever the AI asks for.
import './setup.ts'
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import type { Boot, Mention, StepView, Task } from '../shared/types.ts'
import { fakeAi } from './fake-ai.ts'
import { AGENCY_TOKEN, CLINIC, CLINIC_TOKEN, fakeGhl, GARAGE } from './fake-ghl.ts'

const ai = await fakeAi()
let ghl = await fakeGhl()
process.env.ANTHROPIC_BASE_URL = ai.url
after(() => { ai.close(); ghl.close() })

const { app } = await import('../server/app.ts')
const { all, one } = await import('../server/db.ts')
const { changeAccounts, listAccounts } = await import('../server/accounts.ts')
const { burst } = await import('../server/ghl.ts')
const { checkCall, runCall, toolDefinitions } = await import('../server/tools.ts')
const { chatView, decide, settled } = await import('../server/agent.ts')
const { startTask } = await import('../server/scheduler.ts')
burst.ms = 20

const call = (method: string, path: string, value?: unknown) =>
  app.request(`http://localhost:4100${path}`, { method, headers: { host: 'localhost:4100', 'content-type': 'application/json', 'x-ask-ai': '1' }, ...(value !== undefined && { body: JSON.stringify(value) }) })
const get = async <T>(path: string) => (await (await call('GET', path)).json()) as T
const steps = (id: string) => chatView(id).messages.flatMap((message) => message.blocks ?? []).filter((block): block is StepView => block.type === 'step')
const start = async (accountId: string | null, text = 'hello', approval = 'ask') => {
  const response = await call('POST', '/api/chats', { text, approval, accountId })
  assert.equal(response.status, 200, await response.clone().text())
  const { id } = (await response.json()) as { id: string }
  await settled(id)
  return id
}
const [dental, auto] = ['Brightside Dental', 'Ironwood Auto Repair'].map((name) => listAccounts().find((row) => row.name === name)!.id) as [string, string]
const personIn = (account: string) => one<{ id: string }>('SELECT id FROM contacts WHERE account_id = ? ORDER BY id', account)!.id
const connect = (token: string, locationId = '') => call('POST', '/api/ghl', { token, locationId })

beforeEach(async () => {
  ai.replies.length = 0
  ai.requests.length = 0
  ghl.close()
  ghl = await fakeGhl()
  process.env.GHL_BASE_URL = ghl.url
  await call('DELETE', '/api/ghl')
  await call('POST', '/api/key', { key: 'sk-ant-test-key-long-enough' })
})

test('a chat in a sub-account knows its place and has no tools for the whole agency', async () => {
  const id = await start(dental)
  const sent = ai.requests.at(-1)!
  const system = JSON.stringify(sent.system), names = (sent.tools as { name: string }[]).map((tool) => tool.name)
  assert.match(system, new RegExp(`Brightside Dental \\(sub_account_id ${dental}\\)`))
  assert.deepEqual(['list_sub_accounts', 'create_sub_account', 'list_plans'].filter((name) => names.includes(name)), [])
  assert.equal(names.length, toolDefinitions().length - 3)
  assert.equal((await get<Boot>('/api/boot')).chats.find((chat) => chat.id === id)!.accountId, dental)
  // One for the whole agency stays as it was.
  const wide = await start(null)
  assert.equal(chatView(wide).accountId, null)
  assert.match(JSON.stringify(ai.requests.at(-1)!.system), /inside an agency's workspace/)
})
test('the AI cannot leave the sub-account, not even with full access', async () => {
  const people = () => all('SELECT id FROM contacts').length
  const before = people()
  ai.replies.push({ calls: [
    { name: 'search_contacts', input: { sub_account_id: auto } }, { name: 'get_contact', input: { contact_id: personIn(auto) } },
    { name: 'create_contact', input: { sub_account_id: auto, name: 'Wrong Place' } }, { name: 'list_sub_accounts', input: {} }, { name: 'create_sub_account', input: { name: 'New one' } },
    { name: 'set_rebilling', input: { sub_account_ids: [dental, auto], services: ['phone'], on: true, markup_percent: 20 } },
    { name: 'search_contacts', input: { sub_account_id: dental } },
  ] }, { text: 'Done.' })
  const id = await start(dental, 'do it', 'full')
  assert.deepEqual(steps(id).map((step) => step.state), ['failed', 'failed', 'failed', 'failed', 'failed', 'failed', 'done'])
  assert.match(steps(id)[0]!.result!, /works in Brightside Dental only/)
  // The other client's name and people do not show up in the refusals either.
  assert.doesNotMatch(JSON.stringify(steps(id).slice(0, 6)), /Ironwood/)
  assert.equal(people(), before)
})
test('the lock is checked again when an approved action runs', async () => {
  const outcome = await runCall('create_contact', { sub_account_id: auto, name: 'Wrong Place' }, { chatId: 'chat_x', projectId: null, accountId: dental })
  assert.equal(outcome.isError, true)
  assert.equal(all(`SELECT id FROM contacts WHERE name = 'Wrong Place'`).length, 0)
  ai.replies.push({ calls: [{ name: 'create_contact', input: { sub_account_id: dental, name: 'Right Place' } }] }, { text: 'Added.' })
  const id = await start(dental, 'add')
  const [step] = steps(id)
  assert.equal(step!.state, 'waiting')
  decide(id, { [step!.id]: 'approve' })
  await settled(id)
  assert.equal(one<{ account_id: string }>(`SELECT account_id FROM contacts WHERE name = 'Right Place'`)!.account_id, dental)
})
test('a sub-account that is switched off or unknown cannot be opened', async () => {
  changeAccounts([dental], { askAi: false })
  try {
    const response = await call('POST', '/api/chats', { text: 'hello', approval: 'ask', accountId: dental })
    assert.equal(response.status, 400)
    assert.match(((await response.json()) as { error: string }).error, /switched off for Brightside Dental/)
  } finally { changeAccounts([dental], { askAi: true }) }
  assert.equal((await call('POST', '/api/chats', { text: 'hello', approval: 'ask', accountId: 'nowhere' })).status, 400)
  assert.match((await get<{ problem: string }>('/api/workspace?id=nowhere')).problem, /not connected here/)
  assert.equal((await get<{ problem: string | null }>(`/api/workspace?id=${dental}`)).problem, null)
})
test('the @ picker only finds people of the sub-account', async () => {
  const wide = await get<Mention[]>('/api/mentions?q=a')
  assert.equal(wide.length, 0)
  const names = async (account = '') => (await get<Mention[]>(`/api/mentions?q=an${account && `&account=${account}`}`)).map((item) => item.where)
  assert.ok(new Set(await names()).size > 1)
  assert.deepEqual([...new Set(await names(dental))].filter((where) => where !== 'Brightside Dental'), [])
})
test('a scheduled task made in a sub-account stays there each time it runs', async () => {
  ai.replies.push({ calls: [{ name: 'schedule_task', input: { title: 'Morning brief', prompt: 'What needs attention?', repeat: 'daily', time: '08:00' } }] }, { text: 'Planned.' })
  const id = await start(dental, 'every morning')
  decide(id, { [steps(id)[0]!.id]: 'approve' })
  await settled(id)
  const task = (await get<Task[]>('/api/tasks')).find((row) => row.title === 'Morning brief')!
  assert.equal(task.accountId, dental)
  const run = startTask(task.id)
  await settled(run)
  assert.equal(chatView(run).accountId, dental)
  const form = { title: 'By hand', description: '', prompt: 'Say hello', repeat: 'daily', time: '09:00', endDate: '', notify: true }
  assert.equal((await call('POST', '/api/tasks', { ...form, accountId: auto })).status, 200)
  assert.equal((await call('POST', '/api/tasks', { ...form, accountId: 'nowhere' })).status, 400)
  assert.equal((await get<Task[]>('/api/tasks')).find((row) => row.title === 'By hand')!.accountId, auto)
  // Editing one does not move it.
  await call('PATCH', `/api/tasks/${task.id}`, { ...form, title: 'Morning brief', accountId: auto })
  assert.equal((await get<Task[]>('/api/tasks')).find((row) => row.id === task.id)!.accountId, dental)
  for (const row of await get<Task[]>('/api/tasks')) await call('DELETE', `/api/tasks/${row.id}`)
})
test('it works the same in a real sub-account, and a new one opens straight from its link', async () => {
  await connect(AGENCY_TOKEN)
  await connect(CLINIC_TOKEN, CLINIC)
  ai.replies.push({ calls: [{ name: 'search_contacts', input: { sub_account_id: CLINIC } }, { name: 'get_sub_account', input: { sub_account_id: GARAGE } }] }, { text: 'Two people.' })
  ghl.state.sent.length = 0
  const id = await start(CLINIC, 'who is here?')
  assert.deepEqual(steps(id).map((step) => step.state), ['done', 'failed'])
  assert.equal(ghl.state.sent.some((item) => JSON.stringify(item).includes(GARAGE)), false)
  // A sample has the same lock, but nothing of it carries over to the real accounts.
  assert.equal((await call('POST', '/api/chats', { text: 'hello', approval: 'ask', accountId: dental })).status, 400)
  assert.match((await get<{ problem: string }>('/api/workspace?id=locBrandNew0001')).problem, /not in the list from GoHighLevel/)
})
test('a person who works in several sub-accounts cannot be changed from one of them', async () => {
  await connect(AGENCY_TOKEN)
  await connect(CLINIC_TOKEN, CLINIC)
  const listed = await runCall('list_users', { sub_account_id: CLINIC }, { chatId: 'chat_x', projectId: null, accountId: CLINIC })
  const rows = JSON.parse(listed.content as string) as { id: string; also_in?: string; note?: string }[]
  const shared = rows.find((row) => row.also_in)!, own = rows.find((row) => !row.also_in && !row.note)!
  assert.match(checkCall('update_user', { user_id: shared.id, role: 'Admin' }, CLINIC).problem!, /where the change would count as well/)
  assert.equal(checkCall('update_user', { user_id: shared.id, role: 'Admin' }).problem, null)
  assert.equal(checkCall('update_user', { user_id: own.id, role: 'Admin' }, CLINIC).problem, null)
})
