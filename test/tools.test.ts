import './setup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AREAS, DEFAULT_SETTINGS } from '../shared/types.ts'

const { all, one, saveSettings } = await import('../server/db.ts')
const { changeAccounts, listAccounts, listLevels, saveLevel, archiveLevel } = await import('../server/accounts.ts')
const { checkCall, needsApproval, runCall, toolDefinitions } = await import('../server/tools.ts')
const context = { chatId: 'chat_x', projectId: null }
const account = (name: string) => listAccounts().find((row) => row.name === name)!.id
const someone = (accountId: string) => one<{ id: string }>('SELECT id FROM contacts WHERE account_id = ?', accountId)!.id

test('sample data is invented and cannot reach anyone', () => {
  assert.equal(listAccounts().length, 12)
  for (const row of all<{ email: string; phone: string }>('SELECT email, phone FROM contacts UNION ALL SELECT email, phone FROM accounts')) {
    assert.match(row.email, /@([a-z]+\.)?example\.com$/)
    assert.match(row.phone, /^\+1 555 01\d\d$/)
  }
})
test('approval follows the mode and the risk', () => {
  const table = (['free', 'change', 'sensitive'] as const).map((risk) => (['ask', 'auto', 'full'] as const).map((mode) => needsApproval(risk, mode)))
  assert.deepEqual(table, [[false, false, false], [true, false, false], [true, true, false]])
})
test('every tool has a plain object schema and a unique name', () => {
  const tools = toolDefinitions()
  assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length)
  for (const tool of tools) assert.equal(tool.input_schema.type, 'object')
})
test('a read-only level can read but not change', async () => {
  const id = account('Cedar Grove Landscaping')
  assert.equal(checkCall('search_contacts', { sub_account_id: id }).problem, null)
  const result = await runCall('create_contact', { sub_account_id: id, name: 'Test Person' }, context)
  assert.equal(result.isError, true)
  assert.match(String(result.content), /can only read/)
  assert.equal(one('SELECT id FROM contacts WHERE name = ?', 'Test Person'), undefined)
})
test('deleting needs a level that allows deleting', () => {
  assert.match(checkCall('delete_contact', { contact_id: someone(account('Brightside Dental')) }).problem!, /not allowed to delete/)
  assert.equal(checkCall('delete_contact', { contact_id: someone(account('Lumen Skin Clinic')) }).problem, null)
})
test('a switched-off sub-account is closed even for full access, and by contact id too', () => {
  const id = account('Pinecrest Law')
  assert.match(checkCall('list_opportunities', { sub_account_id: id }).problem!, /switched off/)
  assert.match(checkCall('get_contact', { contact_id: someone(id) }).problem!, /switched off/)
})
test('access is checked again when an approved action finally runs', async () => {
  const id = account('Tidewater Pools')
  const input = { sub_account_id: id, name: 'Late Person' }
  assert.equal(checkCall('create_contact', input).problem, null)
  changeAccounts([id], { askAi: false })
  assert.equal((await runCall('create_contact', input, context)).isError, true)
  changeAccounts([id], { askAi: true })
  assert.equal((await runCall('create_contact', input, context)).isError, undefined)
})
test('one contact view hides areas the level cannot see', async () => {
  const id = account('Northstar Fitness')
  const level = saveLevel({ name: 'No money', description: '', canDelete: false, rules: { ...Object.fromEntries(AREAS.map((area) => [area, 'off'])) as Record<(typeof AREAS)[number], 'off'>, account: 'view', contacts: 'view', conversations: 'view', calendar: 'view' } })
  changeAccounts([id], { levelId: level.id })
  const seen = JSON.parse(String((await runCall('get_contact', { contact_id: someone(id) }, context)).content))
  assert.ok('messages' in seen)
  assert.ok(!('invoices' in seen) && !('opportunities' in seen) && !('open_tasks' in seen))
  assert.throws(() => archiveLevel(level.id, true), /still used by 1/)
  assert.equal(listLevels().length, 4)
})
test('bad input and unknown ids come back as clear problems', async () => {
  assert.match(checkCall('create_invoice', { contact_id: 'con_1_1', description: 'x', amount: -5 }).problem!, /not valid/)
  assert.match(checkCall('get_contact', { contact_id: 'nope' }).problem!, /no contact with the id nope/)
  assert.match(checkCall('make_coffee', {}).problem!, /no tool called/)
  assert.match(checkCall('create_file', { name: '../../evil.md', content: 'x' }).problem!, /not valid/)
})
test('switched-off capabilities do not run', async () => {
  saveSettings({ capabilities: { ...DEFAULT_SETTINGS.capabilities, files: false } })
  assert.equal((await runCall('create_file', { name: 'a.md', content: 'x' }, context)).isError, true)
  saveSettings({ capabilities: DEFAULT_SETTINGS.capabilities })
  assert.ok((await runCall('create_file', { name: 'a.md', content: 'x' }, context)).file)
})
test('the app adds up money, so the AI does not have to', async () => {
  const id = account('Ironwood Auto Repair')
  const read = async (name: string, input = {}) => JSON.parse((await runCall(name, { sub_account_id: id, ...input }, context)).content as string)
  const owed = all<{ amount: number }>(`SELECT amount FROM invoices WHERE account_id = ? AND status = 'Overdue'`, id)
  const invoices = await read('list_invoices')
  assert.deepEqual(invoices.totals.Overdue, { invoices: owed.length, amount: owed.reduce((sum, row) => sum + row.amount, 0) })
  assert.equal(invoices.unpaid_total, invoices.invoices.filter((row: { status: string }) => ['Due', 'Overdue'].includes(row.status)).reduce((sum: number, row: { amount: number }) => sum + row.amount, 0))
  assert.deepEqual(Object.keys((await read('list_invoices', { status: 'Paid' })).totals), ['Paid'])
  const deals = await read('list_opportunities')
  assert.equal(deals.total_value, deals.deals.reduce((sum: number, row: { value: number }) => sum + row.value, 0))
})
