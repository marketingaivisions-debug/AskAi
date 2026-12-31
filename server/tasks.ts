// Saved tasks and their runs. scheduler.ts starts them on time.
import { nextRuns, type Plan } from '../shared/schedule.ts'
import type { Repeat, Task, TaskRun } from '../shared/types.ts'
import { all, newId, one, run } from './db.ts'
import { UserError } from './ai.ts'

interface Row { id: string; title: string; description: string; prompt: string; repeat: Repeat; time: string; days: string; date: string; end_date: string; account_id: string | null; paused: number; notify: number; last_run_at: number | null; last_chat_id: string | null; next_at: number | null; created_at: number }
const view = (row: Row): Task => ({
  id: row.id, accountId: row.account_id, title: row.title, description: row.description, prompt: row.prompt, repeat: row.repeat, time: row.time, days: JSON.parse(row.days) as number[], date: row.date, endDate: row.end_date,
  paused: !!row.paused, notify: !!row.notify, lastRunAt: row.last_run_at, lastChatId: row.last_chat_id, nextAt: row.next_at, createdAt: row.created_at,
})
export const listTasks = () => all<Row>('SELECT * FROM tasks ORDER BY created_at DESC').map(view)
export function getTask(id: string): Task {
  const row = one<Row>('SELECT * FROM tasks WHERE id = ?', id)
  if (!row) throw new UserError('That task no longer exists.', 404)
  return view(row)
}
export const nextTime = (plan: Plan, from = new Date()) => nextRuns(plan, 1, from)[0]?.getTime() ?? null

export type TaskFields = Pick<Task, 'title' | 'description' | 'prompt' | 'repeat' | 'time' | 'days' | 'date' | 'endDate' | 'notify'>
export function createTask(fields: TaskFields & { accountId?: string | null }): Task {
  const id = newId('tsk')
  const now = Date.now()
  run('INSERT INTO tasks (id, title, description, prompt, repeat, time, days, date, end_date, notify, next_at, created_at, account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, fields.title, fields.description, fields.prompt, fields.repeat, fields.time, JSON.stringify(fields.days), fields.date, fields.endDate, Number(fields.notify), nextTime({ ...fields, createdAt: now }), now, fields.accountId || null)
  return getTask(id)
}
export function updateTask(id: string, changes: Partial<TaskFields & { paused: boolean }>): Task {
  const task = { ...getTask(id), ...changes }
  run('UPDATE tasks SET title = ?, description = ?, prompt = ?, repeat = ?, time = ?, days = ?, date = ?, end_date = ?, notify = ?, paused = ?, next_at = ? WHERE id = ?',
    task.title, task.description, task.prompt, task.repeat, task.time, JSON.stringify(task.days), task.date, task.endDate, Number(task.notify), Number(task.paused), task.paused ? null : nextTime(task), id)
  return getTask(id)
}

const KEPT = 50
export const listRuns = (taskId: string) => all<TaskRun>('SELECT id, at, state, note, chat_id AS chatId FROM task_runs WHERE task_id = ? ORDER BY at DESC, rowid DESC LIMIT ?', taskId, KEPT)
export function addRun(taskId: string, state: TaskRun['state'], note = '', chatId: string | null = null) {
  run('INSERT INTO task_runs (id, task_id, at, state, note, chat_id) VALUES (?, ?, ?, ?, ?, ?)', newId('run'), taskId, Date.now(), state, note, chatId)
  run('DELETE FROM task_runs WHERE task_id = ? AND id NOT IN (SELECT id FROM task_runs WHERE task_id = ? ORDER BY at DESC, rowid DESC LIMIT ?)', taskId, taskId, KEPT)
}
/** Follows the chat a run opened, until that run is done. */
export const noteRun = (chatId: string, state: TaskRun['state'], note = '') => run(`UPDATE task_runs SET state = ?, note = CASE WHEN ? = '' AND ? = 'running' THEN note ELSE ? END WHERE chat_id = ? AND state != 'done'`, state, note, state, note, chatId)
