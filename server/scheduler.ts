// Starts scheduled tasks on time, while the app is running.
import { appChanged, startChat } from './agent.ts'
import { explain, UserError } from './ai.ts'
import { all, getSettings, newId, one, run } from './db.ts'
import { addRun, getTask, nextTime } from './tasks.ts'

const MINUTE = 60_000
/** A task missed while the app was closed still runs, unless its time is this long ago. */
const LATE = 6 * 60 * MINUTE

/** Starts a task in a new chat. */
export function startTask(id: string, note = ''): string {
  const task = getTask(id)
  try {
    const chatId = startChat({ text: task.prompt }, { approval: getSettings().approval, accountId: task.accountId, taskId: id, title: task.title })
    run('UPDATE tasks SET last_run_at = ?, last_chat_id = ? WHERE id = ?', Date.now(), chatId, id)
    addRun(id, 'running', note, chatId)
    return chatId
  } catch (error) {
    addRun(id, 'failed', explain(error))
    throw error
  }
}

/** Looks for tasks whose time has come. */
export function tick(now = Date.now()) {
  for (const { id, next_at: due } of all<{ id: string; next_at: number }>('SELECT id, next_at FROM tasks WHERE paused = 0 AND next_at <= ? ORDER BY next_at', now)) {
    const task = getTask(id)
    // Moved on first, so a problem below cannot start the same task again and again.
    run('UPDATE tasks SET next_at = ? WHERE id = ?', nextTime(task, new Date(now)), id)
    const late = now - due
    if (one(`SELECT id FROM chats WHERE id = ? AND status = 'running'`, task.lastChatId)) addRun(id, 'skipped', 'The run before it was still going.')
    else if (late > LATE || (task.repeat === 'hourly' && late > 10 * MINUTE)) addRun(id, 'skipped', 'The app was closed at this time.')
    else {
      try { startTask(id, late > 10 * MINUTE ? 'Started late, because the app was closed.' : '') } catch (error) {
        if (!(error instanceof UserError)) console.error('A scheduled task could not start:', error)
        if (task.notify) run('INSERT INTO notices (id, kind, title, body, chat_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', newId('ntc'), 'scheduled', 'A scheduled task could not start', `${task.title}: ${explain(error)}`, null, now)
      }
    }
    appChanged()
  }
}
export function startScheduler() {
  // Tasks from before the app could start them by itself.
  for (const { id } of all<{ id: string }>('SELECT id FROM tasks WHERE paused = 0 AND next_at IS NULL')) run('UPDATE tasks SET next_at = ? WHERE id = ?', nextTime(getTask(id)), id)
  tick()
  return setInterval(tick, 20_000, undefined).unref()
}
