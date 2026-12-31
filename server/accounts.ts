import { AREAS, AREA_NAMES, type AccountRow, type Area, type HistoryRow, type Level, type Rule } from '../shared/types.ts'
import { addHistory, all, newId, one, run, transaction } from './db.ts'
import { accountName, ghlConnected, tellApart } from './ghl.ts'

/** Real sub-accounts while GoHighLevel is connected, the samples otherwise. Never both, so one cannot be taken for the other. */
const shown = () => Number(ghlConnected())

interface LevelRow {
  id: string; name: string; description: string; builtin: number; modified: number; archived: number
  rules: string; can_delete: number; accounts: number
}
export function listLevels(): Level[] {
  return all<LevelRow>(
    `SELECT l.*, (SELECT COUNT(*) FROM accounts a WHERE a.level_id = l.id AND a.live = ?) AS accounts FROM levels l ORDER BY builtin DESC, name`, shown(),
  ).map((row) => ({
    id: row.id, name: row.name, description: row.description, builtin: !!row.builtin, modified: !!row.modified,
    archived: !!row.archived, rules: JSON.parse(row.rules) as Record<Area, Rule>, canDelete: !!row.can_delete, accounts: row.accounts,
  }))
}
export function saveLevel(input: Pick<Level, 'name' | 'description' | 'rules' | 'canDelete'>, id?: string): Level {
  const rules = JSON.stringify(Object.fromEntries(AREAS.map((area) => [area, input.rules[area] ?? 'off'])))
  if (id) {
    const changed = run('UPDATE levels SET name = ?, description = ?, rules = ?, can_delete = ?, modified = 1 WHERE id = ?',
      input.name, input.description, rules, input.canDelete ? 1 : 0, id)
    if (!changed.changes) throw new Error('That access level no longer exists.')
    addHistory('You', `Changed the ${input.name} access level`)
  } else {
    id = newId('level')
    run('INSERT INTO levels (id, name, description, rules, can_delete) VALUES (?, ?, ?, ?, ?)', id, input.name, input.description, rules, input.canDelete ? 1 : 0)
    addHistory('You', `Created the ${input.name} access level`)
  }
  return listLevels().find((level) => level.id === id)!
}
export function archiveLevel(id: string, archived: boolean) {
  const level = listLevels().find((item) => item.id === id)
  if (!level) throw new Error('That access level no longer exists.')
  if (level.builtin) throw new Error('Built-in access levels cannot be archived.')
  if (archived && level.accounts) throw new Error(`${level.name} is still used by ${level.accounts} sub-accounts. Move them to another level first.`)
  run('UPDATE levels SET archived = ? WHERE id = ?', archived ? 1 : 0, id)
  addHistory('You', `${archived ? 'Archived' : 'Restored'} the ${level.name} access level`)
}

export function listAccounts(): AccountRow[] {
  const real = ghlConnected()
  return tellApart(all<Omit<AccountRow, 'askAi' | 'users'> & { askAi: number; users: number }>(
    `SELECT a.id, a.name, a.city, a.industry, a.level_id AS levelId, a.ask_ai AS askAi, p.name AS plan,
       (SELECT COUNT(*) FROM users u WHERE u.account_id = a.id) AS users
     FROM accounts a JOIN plans p ON p.id = a.plan_id WHERE a.live = ? ORDER BY a.name COLLATE NOCASE`, shown(),
  )).map((row) => ({ ...row, askAi: !!row.askAi, users: real ? null : row.users }))
}
/** Why nobody can work in this sub-account now, worded for the person. */
export function closedReason(id: string): string | null {
  const row = one<{ ask_ai: number }>('SELECT ask_ai FROM accounts WHERE id = ? AND live = ?', id, shown())
  if (!row) return ghlConnected() ? 'This sub-account is not in the list from GoHighLevel. A new one shows up within a few minutes.' : 'GoHighLevel is not connected here, so its sub-accounts cannot be opened. Connect it on the Connectors page first.'
  return row.ask_ai ? null : `Ask AI is switched off for ${accountName(id)}. Agency admin has the switch.`
}
export function changeAccounts(ids: string[], change: { levelId?: string; askAi?: boolean }) {
  const level = change.levelId ? listLevels().find((item) => item.id === change.levelId) : undefined
  if (change.levelId && (!level || level.archived)) throw new Error('Pick an access level that exists.')
  const live = shown()
  // All or nothing. The history gets a line for each one, or a single line when there are many.
  transaction(() => {
    for (const id of ids) {
      if (!one('SELECT id FROM accounts WHERE id = ? AND live = ?', id, live)) throw new Error('That sub-account no longer exists.')
      if (level) run('UPDATE accounts SET level_id = ? WHERE id = ?', level.id, id)
      if (change.askAi !== undefined) run('UPDATE accounts SET ask_ai = ? WHERE id = ?', change.askAi ? 1 : 0, id)
    }
    for (const name of ids.length > 20 ? [`${ids.length.toLocaleString('en-US')} sub-accounts`] : ids.map((id) => accountName(id))) {
      if (level) addHistory('You', `Set ${name} to ${level.name}`)
      if (change.askAi !== undefined) addHistory('You', `Turned Ask AI ${change.askAi ? 'on' : 'off'} for ${name}`)
    }
  })
}
export function listHistory(): HistoryRow[] {
  return all<HistoryRow>('SELECT id, at, who, text FROM history ORDER BY id DESC LIMIT 200')
}

/** Why this action is not allowed in this sub-account, or null when it is. */
export function accessProblem(accountId: string, area: Area, need: 'view' | 'edit' | 'delete'): string | null {
  const row = one<{ name: string; ask_ai: number; level: string; rules: string; can_delete: number }>(
    `SELECT a.name, a.ask_ai, l.name AS level, l.rules, l.can_delete FROM accounts a JOIN levels l ON l.id = a.level_id WHERE a.id = ? AND a.live = ?`, accountId, shown())
  if (!row) return `There is no sub-account with the id ${accountId}. Use list_sub_accounts to find the right one.`
  if (!row.ask_ai) return `Ask AI is switched off for ${accountName(accountId)}. It can be switched on in Agency admin.`
  const rule = (JSON.parse(row.rules) as Record<Area, Rule>)[area] ?? 'off'
  const where = `${AREA_NAMES[area]} in ${accountName(accountId)} (access level: ${row.level})`
  if (rule === 'off') return `Ask AI has no access to ${where}.`
  if (need !== 'view' && rule !== 'edit') return `Ask AI can only read ${where}.`
  if (need === 'delete' && !row.can_delete) return `Ask AI is not allowed to delete ${where}.`
  return null
}
