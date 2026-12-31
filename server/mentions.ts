// People, deals and invoices to bring into a message with @.
import { AREA_NAMES, type Area, type Mention } from '../shared/types.ts'
import { accessProblem, listAccounts } from './accounts.ts'
import { all } from './db.ts'
import { ghlConnected, GhlError } from './ghl.ts'
import { findContacts, fullName } from './live.ts'

const KINDS: { kind: NonNullable<Mention['kind']>; area: Area & keyof typeof AREA_NAMES; sample: string; ref: string }[] = [
  { kind: 'contact', area: 'contacts', sample: 'SELECT id, name, account_id FROM contacts', ref: `SELECT id, json_extract(info, '$.name') AS name, account_id FROM refs WHERE kind = 'contacts'` },
  { kind: 'deal', area: 'opportunities', sample: 'SELECT id, title AS name, account_id FROM opportunities', ref: `SELECT id, json_extract(info, '$.title') AS name, account_id FROM refs WHERE kind = 'opportunities'` },
  { kind: 'invoice', area: 'invoices', sample: `SELECT i.id, i.description || ', ' || c.name AS name, i.account_id FROM invoices i JOIN contacts c ON c.id = i.contact_id`, ref: `SELECT id, json_extract(info, '$.name') AS name, account_id FROM refs WHERE kind = 'invoices'` },
]
export async function findMentions(text: string, only = ''): Promise<Mention[]> {
  const term = text.trim().toLowerCase()
  if (term.length < 2) return []
  const real = ghlConnected()
  const accounts = new Map(listAccounts().filter((row) => row.askAi && (!only || row.id === only)).map((row) => [row.id, row.name]))
  const open = (account: string, area: Area) => accounts.has(account) && !accessProblem(account, area, 'view')
  if (real && accounts.size <= 5) {
    // People the app has not met yet. With many sub-accounts this would take too long, so there only known people show up.
    await Promise.all([...accounts.keys()].filter((id) => open(id, 'contacts')).map((id) => findContacts(id, term).catch((error) => { if (!(error instanceof GhlError)) throw error })))
  }
  return KINDS.flatMap(({ kind, area, sample, ref }) => all<{ id: string; name: string; account_id: string }>(
    `SELECT * FROM (${real ? ref : sample}) WHERE lower(name) LIKE ? ESCAPE '\\' ORDER BY name LIMIT 60`, `%${term.replace(/[\\%_]/g, '\\$&')}%`)
    .filter((row) => open(row.account_id, area)).slice(0, kind === 'contact' ? 6 : 4)
    .map((row) => ({ id: row.id, name: fullName({ name: row.name }), kind, where: accounts.get(row.account_id)! })))
}
