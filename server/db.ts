import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { DEFAULT_SETTINGS, type Settings } from '../shared/types.ts'
import { fillRules, seed, seedMore } from './seed.ts'

export const dataDir = resolve(process.env.ASK_AI_DATA ?? 'data')
export const filesDir = join(dataDir, 'files')
mkdirSync(filesDir, { recursive: true })

export const db = new DatabaseSync(join(dataDir, 'ask-ai.db'))
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
db.exec(`
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, goal TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  task_id TEXT, approval TEXT NOT NULL, model TEXT NOT NULL, system TEXT NOT NULL, tools TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'idle', error TEXT, decisions TEXT NOT NULL DEFAULT '{}',
  pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, kind TEXT NOT NULL,
  chat_id TEXT, project_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL, instructions TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, prompt TEXT NOT NULL, repeat TEXT NOT NULL,
  time TEXT NOT NULL, end_date TEXT NOT NULL, notify INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER, last_chat_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, chat_id TEXT,
  read INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT, model TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL,
  cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, cost REAL NOT NULL, created_at INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS levels (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, builtin INTEGER NOT NULL DEFAULT 0,
  modified INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, rules TEXT NOT NULL, can_delete INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS plans (id TEXT PRIMARY KEY, name TEXT NOT NULL, price INTEGER NOT NULL, includes TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, industry TEXT NOT NULL, email TEXT NOT NULL,
  phone TEXT NOT NULL, plan_id TEXT NOT NULL REFERENCES plans(id), level_id TEXT NOT NULL REFERENCES levels(id),
  ask_ai INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, tags TEXT NOT NULL, notes TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS opportunities (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  title TEXT NOT NULL, value INTEGER NOT NULL, stage TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS inbox (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  direction TEXT NOT NULL, channel TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  title TEXT NOT NULL, starts_at INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  description TEXT NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS refs (
  kind TEXT NOT NULL, id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, info TEXT NOT NULL, PRIMARY KEY (kind, id));
CREATE TABLE IF NOT EXISTS contact_tasks (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  title TEXT NOT NULL, details TEXT NOT NULL, due_at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, name TEXT NOT NULL, info TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS items_kind ON items(account_id, kind);
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE, contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  answers TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS enrolments (
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, workflow_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, PRIMARY KEY (contact_id, workflow_id));
CREATE TABLE IF NOT EXISTS later_messages (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL, contact TEXT NOT NULL, channel TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  send_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rebilling (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, service TEXT NOT NULL, enabled INTEGER NOT NULL, markup REAL NOT NULL,
  set_at INTEGER NOT NULL, PRIMARY KEY (account_id, service));
CREATE TABLE IF NOT EXISTS task_runs (
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL,
  state TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', chat_id TEXT);
CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, who TEXT NOT NULL, text TEXT NOT NULL);
`)
// Added later, for real sub-accounts beside the samples. See ghl.ts.
const addColumn = (table: string, name: string, type: string) => {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
  if (!columns.some((column) => column.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
}
addColumn('accounts', 'live', 'INTEGER NOT NULL DEFAULT 0')
addColumn('accounts', 'timezone', `TEXT NOT NULL DEFAULT ''`)
/** SaaS mode of a sample: on, off or paused. For real sub-accounts GoHighLevel is asked. */
addColumn('accounts', 'saas', `TEXT NOT NULL DEFAULT 'on'`)
// Added with the features taken over from GoHighLevel's own Ask AI.
addColumn('projects', 'instructions', `TEXT NOT NULL DEFAULT ''`)
addColumn('projects', 'pinned', 'INTEGER NOT NULL DEFAULT 0')
addColumn('tasks', 'days', `TEXT NOT NULL DEFAULT '[]'`)
addColumn('tasks', 'date', `TEXT NOT NULL DEFAULT ''`)
addColumn('tasks', 'next_at', 'INTEGER')
// Chats and tasks that work in one sub-account only.
addColumn('chats', 'account_id', 'TEXT')
addColumn('tasks', 'account_id', 'TEXT')
/** What a Word or Excel file shows in the app: Markdown, or the sheets as JSON. */
addColumn('files', 'preview', 'TEXT')

export function all<T>(sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[]
}
export function one<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined
}
export function run(sql: string, ...params: SQLInputValue[]) {
  return db.prepare(sql).run(...params)
}
export function transaction<T>(work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
export const newId = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 10)}`

if (!one('SELECT id FROM accounts LIMIT 1')) transaction(() => seed(db, Date.now()))
// Apps from before these areas existed get their samples and access rules too. Both do nothing the second time.
if (!one('SELECT id FROM items LIMIT 1')) transaction(() => seedMore(db, Date.now()))
transaction(() => fillRules(db))

export function getSettings(): Settings {
  const row = one<{ value: string }>('SELECT value FROM settings WHERE id = 1')
  const saved = row ? (JSON.parse(row.value) as Partial<Settings>) : {}
  return { ...DEFAULT_SETTINGS, ...saved, capabilities: { ...DEFAULT_SETTINGS.capabilities, ...saved.capabilities } }
}
export function saveSettings(change: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...change }
  run('INSERT INTO settings (id, value) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET value = excluded.value', JSON.stringify(next))
  return next
}
export function addHistory(who: 'You' | 'Ask AI', text: string) {
  run('INSERT INTO history (at, who, text) VALUES (?, ?, ?)', Date.now(), who, text)
}
