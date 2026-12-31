// The connection to GoHighLevel: its tokens, its web address, and what the app remembers about real records.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { GhlStatus } from '../shared/types.ts'
import { UserError } from './ai.ts'
import { addHistory, all, one, run, saveSettings, transaction } from './db.ts'
import { keysDir, writeSecret } from './keys.ts'

const BASE = () => process.env.GHL_BASE_URL ?? 'https://services.leadconnectorhq.com'
/** Newer addresses ask for a newer version. */
const VERSION = '2021-07-28'
/** GoHighLevel allows 100 requests in 10 seconds. */
export const burst = { ms: 10_000 }
const TIMEOUT = 30_000
const FRESH = 5 * 60_000
/** The list of sub-accounts comes in pages. Reading a few side by side is much quicker for an agency with thousands. */
const PAGE = 100, SIDE_BY_SIDE = 5, MOST = 20_000

export type Json = Record<string, any>
/** A problem with GoHighLevel, worded for the AI and the person. Status 0 means that no answer came. */
export class GhlError extends Error {
  status: number
  reason: Json
  constructor(message: string, status = 0, reason: Json = {}) {
    super(message)
    this.status = status
    this.reason = reason
  }
}

// ---- Tokens. They stay in this file: never in a reply, a log or the page.
interface Tokens { agency?: { token: string; companyId: string }; accounts: Record<string, string> }
const tokenFile = join(keysDir, 'gohighlevel.json')
const tokens = (): Tokens => (existsSync(tokenFile) ? JSON.parse(readFileSync(tokenFile, 'utf8')) as Tokens : { accounts: {} })
const keep = (next: Tokens) => (next.agency || Object.keys(next.accounts).length ? writeSecret(tokenFile, JSON.stringify(next)) : rmSync(tokenFile, { force: true }))
/** While GoHighLevel is connected, the app works in real sub-accounts only and the samples are out of reach. */
export const ghlConnected = () => existsSync(tokenFile)
export const agency = () => tokens().agency

export function ghlStatus(): GhlStatus {
  const { agency: whole, accounts } = tokens()
  const names = tellApart(all<Named>('SELECT id, name, city FROM accounts WHERE live = 1 ORDER BY name COLLATE NOCASE'))
  return { connected: ghlConnected(), agency: !!whole, total: names.length, tokens: names.filter((row) => accounts[row.id]).map(({ id, name }) => ({ id, name })) }
}

// ---- Requests
export interface Call { query?: Record<string, string | number | undefined>; body?: Json; version?: string }
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export async function send<T = Json>(token: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, { query = {}, body, version = VERSION }: Call = {}): Promise<T> {
  const url = new URL(path, BASE())
  for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value))
  /** Only looking something up is safe to repeat when the answer got lost. */
  const reads = method === 'GET' || /\/(search|list|validate)$/.test(path)
  for (let attempt = 0; ; attempt++) {
    let response: Response
    try {
      response = await fetch(url, {
        method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT),
        headers: { authorization: `Bearer ${token}`, version, accept: 'application/json', ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      })
    } catch {
      if (reads && attempt < 2) { await sleep(500 * 2 ** attempt); continue }
      throw new GhlError(reads ? 'Could not reach GoHighLevel. Check the internet connection and try again.' : 'The connection to GoHighLevel was lost, so this may or may not have happened. Look it up before trying again.')
    }
    // A request turned away for being too many was not carried out, so it can be sent again.
    if (response.status === 429 && attempt < 2) { await sleep(burst.ms); continue }
    if (response.status >= 500 && reads && attempt < 2) { await sleep(500 * 2 ** attempt); continue }
    const data = (await response.json().catch(() => null)) as Json | null
    if (response.ok) return (data ?? {}) as T
    const said = [data?.message ?? data?.error ?? ''].flat().join('. ').slice(0, 400)
    // No names, numbers or tokens in the log.
    console.warn(`GoHighLevel: ${method} ${path.split('/')[1]}, status ${response.status}`)
    if (response.status === 429) throw new GhlError('GoHighLevel is getting too many requests. Try again in a minute, or tomorrow if the daily limit is used up.', 429)
    if (response.status >= 500) throw new GhlError(reads ? 'GoHighLevel is having trouble right now. Try again in a few minutes.' : 'GoHighLevel had a problem, so this may or may not have happened. Look it up before trying again.', response.status)
    throw new GhlError(said ? `GoHighLevel said: ${said}` : `GoHighLevel refused this (code ${response.status}).`, response.status, data ?? {})
  }
}

interface Named { id: string; name: string; city: string }
/** Adds the city, or the end of the ID, to sub-accounts with the same name, so that nobody approves something for the wrong client. */
export function tellApart<T extends Named>(rows: T[]): T[] {
  const plain = (text: string) => text.toLowerCase().replace(/\s+/g, '')
  const same = Map.groupBy(rows, (row) => plain(row.name))
  return rows.map((row) => {
    const twins = same.get(plain(row.name))!
    if (twins.length === 1) return row
    const cityIsEnough = row.city && twins.filter((twin) => plain(twin.city) === plain(row.city)).length === 1
    return { ...row, name: `${row.name} (${cityIsEnough ? row.city : `ID ends in ${row.id.slice(-4)}`})` }
  })
}
const known = (id: string) => tellApart(all<Named>(
  'SELECT b.id, b.name, b.city FROM accounts a JOIN accounts b ON b.live = a.live AND b.name = a.name COLLATE NOCASE WHERE a.id = ?', id)).find((row) => row.id === id)?.name
export const accountName = (id: string) => known(id) ?? 'an unknown sub-account'
const nameOf = (id: string) => known(id) ?? 'This sub-account'
const HOW = 'open that sub-account in GoHighLevel, then Settings > Private Integrations, create a token, and add it here under Connectors'
/** A request inside one sub-account, with its own token, or else the agency's. */
export async function call<T = Json>(accountId: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, options: Call = {}, prefer: 'own' | 'agency' = 'own'): Promise<T> {
  const saved = tokens()
  const own = saved.accounts[accountId]
  const token = prefer === 'agency' ? saved.agency?.token ?? own : own ?? saved.agency?.token
  if (!token) throw new GhlError(`${nameOf(accountId)} has no GoHighLevel token. To fix that, ${HOW}.`, 401)
  try {
    return await send<T>(token, method, path, options)
  } catch (error) {
    if (!(error instanceof GhlError) || (error.status !== 401 && error.status !== 403)) throw error
    if (error.reason.code === 'WORKFLOW_API_NOT_ENABLED_FOR_LOCATION') throw new GhlError(`GoHighLevel has not switched on building workflows from other apps for ${nameOf(accountId)} yet. It does that for chosen sub-accounts only. Until then it is done in GoHighLevel, under Automation > Workflows.`, error.status)
    if (token !== own && prefer === 'own') throw new GhlError(`The agency token does not reach this part of ${nameOf(accountId)}, so it needs a token of its own. To fix that, ${HOW}.`, error.status)
    if (/scope|permission/i.test(error.message)) throw new GhlError(`The GoHighLevel token used for ${nameOf(accountId)} is missing a permission for this. Open that token in GoHighLevel under Settings > Private Integrations, tick the missing permission and save.`, error.status)
    throw new GhlError(`GoHighLevel did not accept the token for ${nameOf(accountId)}. It may have been deleted or have expired. Create a new one and add it under Connectors.`, error.status)
  }
}

/** A request about the agency's own business, such as plans and rebilling. Only the agency's token reaches that. */
export async function forAgency<T = Json>(method: 'GET' | 'POST' | 'PUT', path: (companyId: string) => string, options: Call = {}): Promise<T> {
  const whole = agency()
  if (!whole?.companyId) throw new GhlError('This belongs to the agency, so it needs the agency\'s own GoHighLevel token. To add it, open the agency view in GoHighLevel, then Settings > Private Integrations, create a token with the SaaS permissions, and add it here under Connectors.', 401)
  try {
    return await send<T>(whole.token, method, path(encodeURIComponent(whole.companyId)), { version: 'v3', ...options })
  } catch (error) {
    if (!(error instanceof GhlError) || (error.status !== 401 && error.status !== 403)) throw error
    throw new GhlError(`GoHighLevel did not let the agency token do this. Open that token in the agency view under Settings > Private Integrations, tick the SaaS permissions and save. SaaS mode and rebilling also need the GoHighLevel plan that includes them. ${error.message}`, error.status)
  }
}

// ---- Sub-accounts. Real ones are kept beside the samples, so access levels and switches work the same way.
// live: 0 is a sample, 1 is a real one in use, 2 is a real one no longer connected, kept for its access level.
export function saveLocations(list: Json[]) {
  run(`INSERT OR IGNORE INTO plans (id, name, price, includes) VALUES ('plan_ghl', 'GoHighLevel', 0, '[]')`)
  for (const row of list) {
    run(`INSERT INTO accounts (id, name, city, industry, email, phone, timezone, plan_id, level_id, ask_ai, created_at, live) VALUES (?, ?, ?, '', ?, ?, ?, 'plan_ghl', 'level_operator', 1, ?, 1)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, city = excluded.city, email = excluded.email, phone = excluded.phone, timezone = excluded.timezone, live = 1`,
      String(row.id), String(row.name ?? '').trim().replace(/\s+/g, ' ') || 'No name', [row.city, row.state].filter(Boolean).join(', '), row.email ?? '', row.phone ?? '', row.timezone ?? '', Date.now())
  }
}
async function listLocations(token: string) {
  const found: Json[] = []
  // The first page alone: most agencies have no more.
  for (let skip = 0, pages = 1; skip < MOST; skip += pages * PAGE, pages = SIDE_BY_SIDE) {
    const answers = await Promise.allSettled(Array.from({ length: pages }, (_, index) => send(token, 'GET', '/locations/search', { query: { limit: PAGE, skip: skip + index * PAGE } })))
    for (const answer of answers) {
      if (answer.status === 'rejected') throw answer.reason
      const { locations = [] } = answer.value
      found.push(...locations)
      // What comes after the last page does not matter, not even an error. One that came twice means that another was missed.
      if (locations.length < PAGE) return { found, complete: new Set(found.map((row) => row.id)).size === found.length }
    }
  }
  return { found, complete: false }
}
let synced = 0
let syncing: Promise<void> | null = null
/** Reads the agency's list of sub-accounts again, at most every few minutes. */
export function syncLocations(force = false): Promise<void> {
  if (!agency() || (!force && Date.now() - synced < FRESH)) return Promise.resolve()
  // Two chats at once share one reading.
  return syncing ??= readLocations().finally(() => { syncing = null })
}
async function readLocations() {
  const { agency: whole, accounts } = tokens()
  if (!whole) return
  const { found, complete } = await listLocations(whole.token)
  // Disconnected, or connected with another token, in the meantime.
  if (agency()?.token !== whole.token) return
  synced = Date.now()
  transaction(() => {
    saveLocations(found)
    if (!complete || !found.length) return
    const there = new Set([...found.map((row) => String(row.id)), ...Object.keys(accounts)])
    for (const { id } of all<{ id: string }>('SELECT id FROM accounts WHERE live = 1')) if (!there.has(id)) run('UPDATE accounts SET live = 2 WHERE id = ?', id)
  })
}

// ---- Connecting
export async function connectGhl(pasted: string, locationId: string) {
  const token = /pit-[\w-]{10,}/.exec(pasted)?.[0]
  if (!token) throw new UserError('What you pasted is not a whole GoHighLevel token. It starts with pit-. Copy it again with the copy button in GoHighLevel, under Settings > Private Integrations. It is not the same as an API key or a password.')
  const first = !ghlConnected()
  const saved = tokens()
  try {
    if (locationId) {
      if (!/^[\w-]{8,60}$/.test(locationId)) throw new UserError('That is not a Location ID. You find it in GoHighLevel, inside the sub-account, under Settings > Business Profile.')
      const { location } = await send(token, 'GET', `/locations/${encodeURIComponent(locationId)}`)
      if (location?.id !== locationId) throw new GhlError('', 404)
      saveLocations([location])
      saved.accounts[locationId] = token
    } else {
      const { found } = await listLocations(token)
      const companyId = found[0]?.companyId ?? (found[0] ? (await send(token, 'GET', `/locations/${encodeURIComponent(found[0].id)}`)).location?.companyId : undefined) ?? ''
      saved.agency = { token, companyId }
      transaction(() => saveLocations(found))
      synced = Date.now()
    }
  } catch (error) {
    if (!(error instanceof GhlError)) throw error
    throw new UserError(explainConnect(error, !!locationId))
  }
  keep(saved)
  if (first) {
    // What was fine with samples may not be with real clients.
    saveSettings({ approval: 'ask' })
    run(`UPDATE chats SET approval = 'ask'`)
  }
  addHistory('You', locationId ? `Connected ${nameOf(locationId)} to GoHighLevel` : 'Connected the agency to GoHighLevel')
}
function explainConnect(error: GhlError, one: boolean): string {
  if (error.status === 404 || (one && (error.status === 400 || error.status === 422))) return 'GoHighLevel has no sub-account with this Location ID for this token. Check that the token and the Location ID come from the same sub-account.'
  if (error.status !== 401 && error.status !== 403) return error.message
  return one
    ? 'GoHighLevel did not accept this token. Check that it was made inside this sub-account, that you copied all of it, and that "View Locations" is ticked among its permissions.'
    : 'GoHighLevel did not accept this as an agency token. If you made it inside one sub-account, fill in its Location ID too. If you made it in the agency view, check that "View Locations" is ticked among its permissions.'
}
export function removeGhl(locationId?: string) {
  const saved = tokens()
  if (locationId) {
    addHistory('You', `Removed the GoHighLevel token of ${nameOf(locationId)}`)
    delete saved.accounts[locationId]
    if (!saved.agency) run('UPDATE accounts SET live = 2 WHERE id = ?', locationId)
  } else {
    addHistory('You', 'Disconnected GoHighLevel')
    saved.accounts = {}
    delete saved.agency
    run('UPDATE accounts SET live = 2 WHERE live = 1')
  }
  keep(saved)
  if (!ghlConnected()) { synced = 0; run('DELETE FROM refs') }
}

// ---- What the app has seen in GoHighLevel. An action names a record by its id, and this says whose it is and what it is called.
export type Kind = 'contacts' | 'opportunities' | 'appointments' | 'invoices' | 'users' | 'contact_tasks' | 'workflows' | 'social_accounts' | 'plans'
export function remember(kind: Kind, accountId: string, rows: Json[]) {
  for (const { id, ...info } of rows) {
    if (!id) continue
    run(`INSERT INTO refs (kind, id, account_id, info) VALUES (?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET account_id = excluded.account_id, info = json_patch(refs.info, excluded.info)`, kind, String(id), accountId, JSON.stringify(info))
  }
}
export function recall<T>(kind: Kind, id: string): T | undefined {
  const row = one<{ account_id: string; info: string }>('SELECT account_id, info FROM refs WHERE kind = ? AND id = ?', kind, id)
  return row && ({ id, account_id: row.account_id, ...JSON.parse(row.info) } as T)
}
export const forget = (kind: Kind, id: string) => run('DELETE FROM refs WHERE kind = ? AND id = ?', kind, id)

// ---- Times. A sub-account's clock is its own, not this computer's.
export const zoneOf = (accountId: string) => {
  const timeZone = one<{ timezone: string }>('SELECT timezone FROM accounts WHERE id = ?', accountId)?.timezone
  try { return timeZone && new Intl.DateTimeFormat('en-US', { timeZone }) ? timeZone : undefined } catch { return undefined }
}
export const when = (accountId: string, at: number) => {
  const timeZone = zoneOf(accountId)
  return new Date(at).toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(timeZone && { timeZone, timeZoneName: 'short' }) })
}
/** The clock of that zone at that moment, written as if it were UTC, so that times can be compared. */
const clock = (at: number, timeZone: string) => Date.parse(`${new Date(at).toLocaleString('sv-SE', { timeZone }).replace(' ', 'T')}Z`)
/** The moment a date and time without a zone stands for, on the sub-account's clock. */
export function momentOf(accountId: string, text: string): number {
  const at = new Date(Date.parse(/^\d{4}-\d\d-\d\d$/.test(text) ? `${text}T00:00` : text))
  const timeZone = zoneOf(accountId)
  if (!timeZone || /(z|[+-]\d\d:?\d\d)$/i.test(text)) return at.getTime()
  const wanted = Date.UTC(at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes())
  const guess = wanted - (clock(wanted, timeZone) - wanted)
  // Once more, in case the clocks change between the two.
  return guess - (clock(guess, timeZone) - wanted)
}
export function withOffset(accountId: string, at: number): string {
  const shown = clock(at, zoneOf(accountId) ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  const minutes = Math.round((shown - Math.floor(at / 1000) * 1000) / 60_000)
  const two = (value: number) => String(Math.trunc(Math.abs(value))).padStart(2, '0')
  return `${new Date(shown).toISOString().slice(0, 19)}${minutes < 0 ? '-' : '+'}${two(minutes / 60)}:${two(minutes % 60)}`
}
