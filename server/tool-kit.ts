// What every tool is made of. The tools themselves are in tools.ts, tools-more.ts and tools-owner.ts.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import type { Area, Capabilities, Question, Risk, Source } from '../shared/types.ts'
import { all, filesDir, newId, one, run } from './db.ts'
import { accountName, ghlConnected, momentOf, recall, when as whenIn } from './ghl.ts'
import { knownStages } from './live.ts'

export { accountName }

export interface ToolContext {
  chatId: string
  projectId: string | null
  /** Set when the chat may work in this sub-account only. */
  accountId?: string | null
  /** Whether the person was shown this as an action in a real account. */
  real?: boolean
  /** Set when the person presses Stop. */
  signal?: AbortSignal
}
export interface ToolOutcome {
  /** What the model reads. */
  content: string | Anthropic.Beta.BetaToolResultBlockParam['content']
  isError?: boolean
  /** One line for the person. */
  summary: string
  file?: { id: string; name: string }
  sources?: Source[]
  suggestions?: string
}
export interface Tool<S extends z.ZodObject = z.ZodObject> {
  name: string
  description: string
  schema: S
  risk: Risk
  /** Where the access level is checked. Leave out for things that belong to the agency or this app. */
  area?: Area | ((input: z.infer<S>) => Area)
  needs?: 'view' | 'edit' | 'delete'
  account?: (input: z.infer<S>) => string | string[]
  capability?: keyof Capabilities
  /** Left out for Groq, whose free plan has no room for a longer list. */
  extra?: boolean
  /** Asked even with full access: true because it reaches many people at once, 'told' because only the person decides about it. */
  always?: true | 'told'
  questions?: (input: z.infer<S>) => Question[]
  label: (input: z.infer<S>) => string
  details?: (input: z.infer<S>) => [string, string | number | undefined][]
  run: (input: z.infer<S>, context: ToolContext) => ToolOutcome | Promise<ToolOutcome>
}
export const define = <S extends z.ZodObject>(tool: Tool<S>) => tool as unknown as Tool

/** A problem worded for the model and the person. */
export class NotFound extends Error {}
export const money = (amount: number) => `$${amount.toLocaleString('en-US')}`
export const when = (at: number) => new Date(at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
export const day = (at: number) => new Date(at).toLocaleDateString('en-US', { dateStyle: 'medium' })
export const data = (value: unknown, summary: string): ToolOutcome => ({ content: JSON.stringify(value), summary })
/** Adds up money per group. AI models make mistakes with sums, so the app does them. */
export function totals<T>(rows: T[], group: (row: T) => string, thing: string, field: string, amount: (row: T) => number) {
  const found: Record<string, Record<string, number>> = {}
  for (const row of rows) {
    const total = (found[group(row)] ??= { [thing]: 0, [field]: 0 })
    total[thing]! += 1
    total[field]! += amount(row)
  }
  return found
}
export const sumOf = <T>(rows: T[], amount: (row: T) => number) => rows.reduce((sum, row) => sum + amount(row), 0)
export const count = (n: number, thing: string) => `${n.toLocaleString('en-US')} ${thing}${n === 1 ? '' : 's'}`

export interface Contact { id: string; account_id: string; name: string; email: string; phone: string; tags: string; notes: string; created_at: number }
export function contact(id: string): Contact {
  const row = ghlConnected() ? recall<Contact>('contacts', id) : one<Contact>('SELECT * FROM contacts WHERE id = ?', id)
  if (!row) throw new NotFound(`There is no contact with the id ${id}. Use search_contacts to find the right one.`)
  return row
}
export function owned<T extends { account_id: string }>(table: 'opportunities' | 'appointments' | 'invoices' | 'users' | 'contact_tasks', id: string): T {
  const row = ghlConnected() ? recall<T>(table, id) : one<T>(`SELECT * FROM ${table} WHERE id = ?`, id)
  if (!row) throw new NotFound(`Nothing in ${table} has the id ${id}. List them first to find the right one.`)
  return row
}
export const contactName = (id: string) => (ghlConnected() ? recall<Contact>('contacts', id)?.name : contact(id).name)
/** A stage as it is really written. Problems show up here, before the person is asked to approve anything. */
export function stageOf(account: string, wanted: string): string {
  const names = ghlConnected() ? knownStages(account) : [...STAGES]
  const found = names?.find((name) => name.toLowerCase() === wanted.trim().toLowerCase())
  if (names && !found) throw new NotFound(`There is no stage called ${wanted}. The stages are: ${names.join(', ')}.`)
  return found ?? wanted
}
export const startOf = (account: string, text: string) => (ghlConnected() ? whenIn(account, momentOf(account, text)) : when(Date.parse(text)))
export const contactView = (row: Contact) => ({ id: row.id, name: row.name, email: row.email, phone: row.phone, tags: JSON.parse(row.tags), added: day(row.created_at) })

export const accountId = z.string().describe('Sub-account id, such as acc_01')
export const contactId = z.string().describe('Contact id, such as con_1_2')
export const STAGES = ['New', 'Contacted', 'Proposal sent', 'Negotiation', 'Won', 'Lost']
export const stage = z.string().describe('Stage name, or Won or Lost')
export const dateTime = z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Use a date and time such as 2027-01-15T14:30')

/** Column names come from the tools' own schemas, never from the model. */
export function update(table: string, id: string, changes: Record<string, string | number | undefined>) {
  const entries = Object.entries(changes).filter((entry): entry is [string, string | number] => entry[1] !== undefined)
  if (!entries.length) throw new NotFound('Nothing to change: no new values were given.')
  run(`UPDATE ${table} SET ${entries.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ?`, ...entries.map(([, value]) => value), id)
}
export interface Latest { contact_id: string; name: string; direction: string; channel: string; body: string; created_at: number }
export function latest(account: string) {
  return all<Latest>(
    `SELECT m.contact_id, c.name, m.direction, m.channel, m.body, m.created_at FROM inbox m JOIN contacts c ON c.id = m.contact_id
     WHERE m.account_id = ? AND NOT EXISTS (SELECT 1 FROM inbox n WHERE n.contact_id = m.contact_id AND (n.created_at > m.created_at OR (n.created_at = m.created_at AND n.rowid > m.rowid)))
     ORDER BY m.created_at DESC`, account)
}
export const unanswered = (account: string) => latest(account).filter((row) => row.direction === 'in')

/** Keeps something Ask AI made, so the person can open and download it. */
export function saveAsset(name: string, mime: string, content: string | Uint8Array, chatId: string, preview: string | null = null) {
  const id = newId('file')
  writeFileSync(join(filesDir, id), content)
  run('INSERT INTO files (id, name, mime, size, kind, chat_id, preview, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, name, mime, Buffer.byteLength(content), 'asset', chatId, preview, Date.now())
  return { id, name }
}
