import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { AREAS, type Boot, type Memory, type Notice, type Project, type Skill } from '../shared/types.ts'
import { archiveLevel, changeAccounts, closedReason, listAccounts, listHistory, listLevels, saveLevel } from './accounts.ts'
import { appChanged, chatView, decide, retry, sendMessage, settled, startChat, stop, watchApp, watchChat } from './agent.ts'
import { deleteChats, deleteFile, getChat, getFile, listAssets, listChats, listProjectFiles, setChat } from './chats.ts'
import { aiStatus, explain, getUsage, listModels, saveKey, UserError } from './ai.ts'
import { all, filesDir, getSettings, newId, one, run, saveSettings } from './db.ts'
import { removeKey } from './keys.ts'
import { connectGhl, ghlStatus, removeGhl } from './ghl.ts'
import { refreshAccounts } from './live.ts'
import { findMentions } from './mentions.ts'
import { readDocx } from './office.ts'
import { startTask } from './scheduler.ts'
import { hasPassword, hosted, signedIn, signIn, signOut } from './signin.ts'
import { createTask, getTask, listRuns, listTasks, nextTime, updateTask, type TaskFields } from './tasks.ts'

const MB = 1024 * 1024
export const app = new Hono()

// The app only answers pages it served itself: checking Host and Origin stops other websites from reaching it through the browser.
// On your own computer that is enough. A copy that is online also asks who is there, for everything except these two.
const OPEN = new Set(['GET /api/health', 'POST /api/session'])
const LOCAL = new Set(['localhost', '127.0.0.1'])
const hostname = (value: string) => {
  try { return new URL(value.includes('://') ? value : `http://${value}`).hostname } catch { return '' }
}
app.use('/api/*', async (c, next) => {
  const host = c.req.header('host') ?? '', origin = c.req.header('origin')
  const own = hosted ? !origin || origin === `https://${host}` || (LOCAL.has(hostname(host)) && origin === `http://${host}`) : LOCAL.has(hostname(host)) && (!origin || LOCAL.has(hostname(origin)))
  if (!own || c.req.header('sec-fetch-site') === 'cross-site') return c.json({ error: 'Not allowed.' }, 403)
  if (c.req.method !== 'GET' && c.req.header('x-ask-ai') !== '1') return c.json({ error: 'Not allowed.' }, 403)
  // Nothing between the app and the browser may keep a copy of private answers.
  c.header('cache-control', 'private, no-cache')
  if (hosted && !OPEN.has(`${c.req.method} ${c.req.path}`) && !signedIn(c)) return c.json({ error: 'Sign in to continue.', signIn: hasPassword() ? 'password' : 'setup' }, 401)
  await next()
})
app.use('/api/session', bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: 'That is too large.' }, 413) }))
app.use('/api/*', bodyLimit({ maxSize: 21 * MB, onError: (c) => c.json({ error: 'That is too large. Files can be up to 20 MB.' }, 413) }))
app.onError((error, c) => {
  if (error instanceof UserError) return c.json({ error: error.message }, error.status)
  if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message ?? 'That was not valid.' }, 400)
  console.error(error)
  return c.json({ error: explain(error) }, 500)
})
const body = async <S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> => schema.parse(await c.req.json().catch(() => ({})))
const ok = (c: Context) => {
  appChanged()
  return c.json({ ok: true })
}

// ---- Sign-in, for a copy that is online
app.get('/api/health', (c) => c.json({ ok: true }))
app.get('/api/session', (c) => c.json({ ok: true }))
app.post('/api/session', async (c) => {
  if (hosted) signIn(c, (await body(c, z.object({ password: z.string().max(200) }))).password)
  return c.json({ ok: true })
})
app.delete('/api/session', (c) => {
  signOut(c)
  return c.json({ ok: true })
})

// ---- Start-up data and live updates
const flag = (value: unknown) => !!value
const projects = (): Project[] => all<Omit<Project, 'archived' | 'pinned'> & { archived: number; pinned: number }>(
  `SELECT p.id, p.name, p.goal, p.instructions, p.pinned, p.archived, p.created_at AS createdAt, p.updated_at AS updatedAt,
     (SELECT COUNT(*) FROM chats c WHERE c.project_id = p.id AND c.archived = 0) AS chats FROM projects p ORDER BY p.pinned DESC, p.updated_at DESC`).map((row) => ({ ...row, archived: flag(row.archived), pinned: flag(row.pinned) }))
const skills = (): Skill[] => all<Omit<Skill, 'active'> & { active: number }>(
  'SELECT id, name, description, instructions, active, updated_at AS updatedAt FROM skills ORDER BY name').map((row) => ({ ...row, active: flag(row.active) }))
const notices = (): Notice[] => all<Omit<Notice, 'read'> & { read: number }>(
  'SELECT id, kind, title, body, chat_id AS chatId, read, created_at AS createdAt FROM notices ORDER BY created_at DESC LIMIT 100').map((row) => ({ ...row, read: flag(row.read) }))

app.get('/api/boot', (c) => c.json<Boot>({
  settings: getSettings(), chats: listChats(), projects: projects(), skills: skills(), notices: notices(),
  accounts: listAccounts().filter((row) => row.askAi).map(({ id, name }) => ({ id, name })), usage: getUsage(), ai: aiStatus(), ghl: ghlStatus(), hosted,
}))
app.get('/api/events', (c) => streamSSE(c, async (stream) => {
  const chatId = c.req.query('chat')
  const send = (event: string, value: unknown) => void stream.writeSSE({ event, data: JSON.stringify(value) }).catch(() => {})
  let queued: ReturnType<typeof setTimeout> | undefined
  const stops: (() => void)[] = [watchApp(() => {
    // Several changes often arrive together; one refresh covers them.
    queued ??= setTimeout(() => { queued = undefined; send('changed', {}) }, 60)
  })]
  if (chatId && one('SELECT id FROM chats WHERE id = ?', chatId)) {
    stops.push(watchChat(chatId, (event) => send('chat', event)))
    if (getChat(chatId).unread) {
      setChat(chatId, { unread: 0 })
      run('UPDATE notices SET read = 1 WHERE chat_id = ?', chatId)
      appChanged()
    }
    send('chat', { type: 'view', chat: chatView(chatId) })
  }
  const closed = new Promise<void>((resolve) => stream.onAbort(resolve))
  const beat = setInterval(() => send('beat', {}), 20_000)
  await closed
  clearInterval(beat)
  clearTimeout(queued)
  stops.forEach((end) => end())
}))

// ---- Settings and AI connection
const settingsSchema = z.object({
  theme: z.enum(['system', 'light', 'dark']), motion: z.enum(['system', 'full', 'reduced']),
  palette: z.enum(['porcelain', 'stone', 'linen', 'slate', 'obsidian']), signal: z.string().regex(/^([a-z]+|#[0-9a-f]{6})$/i),
  voiceButton: z.enum(['signal', 'blue']), textSize: z.enum(['default', 'large']), density: z.enum(['comfortable', 'compact']),
  showSteps: z.boolean(), name: z.string().max(80), role: z.string().max(120), business: z.string().max(2000), instructions: z.string().max(1500),
  useMemory: z.boolean(), notifyFinished: z.boolean(), notifyInput: z.boolean(), notifyScheduled: z.boolean(), approval: z.enum(['ask', 'auto', 'full']),
  monthlyLimit: z.number('Type an amount in dollars.').min(1, 'The limit must be at least $1.').max(10_000, 'The limit can be up to $10,000.'), extraUsage: z.boolean(),
  capabilities: z.object({ files: z.boolean(), memory: z.boolean(), skills: z.boolean(), web: z.boolean(), pictures: z.boolean(), schedule: z.boolean(), owner: z.boolean() }), googleModel: z.string().regex(/^(auto|gemini-[\w.-]+)$/),
}).partial()
app.patch('/api/settings', async (c) => {
  saveSettings(await body(c, settingsSchema))
  return ok(c)
})
app.get('/api/models', async (c) => c.json({ models: await listModels() }))
app.post('/api/key', async (c) => {
  await saveKey((await body(c, z.object({ key: z.string().trim() }))).key)
  return ok(c)
})
app.delete('/api/key', (c) => {
  removeKey()
  return ok(c)
})

// ---- GoHighLevel. Tokens go in and never come out.
app.post('/api/ghl', async (c) => {
  const { token, locationId } = await body(c, z.object({ token: z.string().max(2_000), locationId: z.string().trim().max(200) }))
  await connectGhl(token, locationId)
  return ok(c)
})
app.delete('/api/ghl', (c) => {
  removeGhl()
  return ok(c)
})
app.delete('/api/ghl/:id', (c) => {
  removeGhl(c.req.param('id'))
  return ok(c)
})

// ---- Chats
const approval = z.enum(['ask', 'auto', 'full'])
const outgoing = z.object({
  text: z.string().max(200_000, 'That message is too long.'), fileIds: z.array(z.string()).max(10, 'Add up to 10 files at a time.').optional(),
  mentions: z.array(z.object({ id: z.string().max(100), name: z.string().max(300), kind: z.enum(['contact', 'deal', 'invoice']).optional(), where: z.string().max(300).optional() })).max(20).optional(), skillIds: z.array(z.string()).optional(),
})
app.post('/api/chats', async (c) => {
  const input = await body(c, outgoing.extend({ approval, projectId: z.string().nullish(), accountId: z.string().max(100).nullish() }))
  return c.json({ id: startChat(input, { approval: input.approval, projectId: input.projectId, accountId: input.accountId }) })
})
app.get('/api/chats/:id', (c) => c.json(chatView(c.req.param('id'))))
app.patch('/api/chats/:id', async (c) => {
  const id = getChat(c.req.param('id')).id
  const input = await body(c, z.object({
    title: z.string().trim().min(1, 'Give the chat a name.').max(120), pinned: z.boolean(), archived: z.boolean(), approval, projectId: z.string().nullable(),
  }).partial())
  setChat(id, {
    ...(input.title !== undefined && { title: input.title }), ...(input.approval && { approval: input.approval }),
    ...(input.pinned !== undefined && { pinned: Number(input.pinned) }), ...(input.archived !== undefined && { archived: Number(input.archived) }),
    ...(input.projectId !== undefined && { project_id: input.projectId }), unread: 0,
  })
  return ok(c)
})
async function removeChats(ids: string[]) {
  ids.forEach(stop)
  await Promise.all(ids.map(settled))
  deleteChats(ids)
}
app.delete('/api/chats/:id', async (c) => {
  await removeChats([getChat(c.req.param('id')).id])
  return ok(c)
})
app.delete('/api/chats', async (c) => {
  await removeChats(listChats().map((chat) => chat.id))
  return ok(c)
})
app.post('/api/chats/:id/messages', async (c) => {
  sendMessage(c.req.param('id'), await body(c, outgoing))
  return c.json({ ok: true })
})
app.post('/api/chats/:id/decide', async (c) => {
  decide(c.req.param('id'), (await body(c, z.object({ answers: z.record(z.string(), z.union([z.enum(['approve', 'decline']), z.array(z.string().max(4000)).max(4)])) }))).answers)
  return c.json({ ok: true })
})
app.post('/api/chats/:id/retry', (c) => {
  retry(c.req.param('id'))
  return c.json({ ok: true })
})
app.post('/api/chats/:id/stop', (c) => {
  stop(c.req.param('id'))
  return c.json({ ok: true })
})
app.get('/api/mentions', async (c) => c.json(await findMentions((c.req.query('q') ?? '').slice(0, 60), c.req.query('account'))))
// A link in GoHighLevel can open a sub-account that was made a moment ago, so the list is read again before saying no.
app.get('/api/workspace', async (c) => {
  const id = (c.req.query('id') ?? '').slice(0, 100)
  if (closedReason(id)) {
    await refreshAccounts()
    appChanged()
  }
  return c.json({ problem: closedReason(id) })
})
app.get('/api/search', (c) => {
  const term = (c.req.query('q') ?? '').trim().toLowerCase()
  if (!term) return c.json([])
  const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`
  const ids = new Set(all<{ id: string }>(
    `SELECT DISTINCT c.id FROM chats c LEFT JOIN messages m ON m.chat_id = c.id
     WHERE lower(c.title) LIKE ? ESCAPE '\\' OR lower(json_extract(m.meta, '$.text')) LIKE ? ESCAPE '\\'
       OR EXISTS (SELECT 1 FROM json_each(m.content) b WHERE m.role = 'assistant' AND lower(json_extract(b.value, '$.text')) LIKE ? ESCAPE '\\')`, like, like, like).map((row) => row.id))
  return c.json(listChats().filter((chat) => ids.has(chat.id)).slice(0, 30))
})

// ---- Files
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const TEXT_TYPES: Record<string, string> = { txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html', xml: 'text/xml', log: 'text/plain' }
/** Judged by content, not by name: the AI service rejects a chat for good if a file is not what it claims to be. */
function detectType(name: string, bytes: Buffer): string {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (bytes.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif'
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (/\.docx$/i.test(name) && starts(0x50, 0x4b)) return WORD
  const type = TEXT_TYPES[name.split('.').at(-1)?.toLowerCase() ?? '']
  if (type && !bytes.includes(0)) return type
  throw new UserError(`${name} cannot be read. Use a picture (PNG, JPG, GIF, WebP), a PDF, a Word file (.docx) or a text file.`)
}
app.post('/api/files', async (c) => {
  const form = await c.req.parseBody()
  const file = form.file
  if (!(file instanceof File)) throw new UserError('Choose a file first.')
  const projectId = typeof form.projectId === 'string' ? form.projectId : null
  if (projectId && !one('SELECT id FROM projects WHERE id = ?', projectId)) throw new UserError('That project no longer exists.', 404)
  const bytes = Buffer.from(await file.arrayBuffer())
  if (!bytes.length) throw new UserError(`${file.name} is empty.`)
  const mime = detectType(file.name, bytes)
  const limit = mime.startsWith('image/') ? 5 : mime === 'application/pdf' ? 20 : mime === WORD ? 10 : 1
  if (bytes.length > limit * MB) throw new UserError(`${file.name} is too large. The limit for this kind of file is ${limit} MB.`)
  const words = mime === WORD ? readDocx(bytes) : null
  if (mime === WORD && !words) throw new UserError(`No text was found in ${file.name}. Save it again in Word, or as a PDF.`)
  if (projectId && listProjectFiles(projectId).length >= 50) throw new UserError('A project can hold up to 50 files. Remove one first.')
  const id = newId('file')
  writeFileSync(join(filesDir, id), bytes)
  run('INSERT INTO files (id, name, mime, size, kind, project_id, preview, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, file.name.slice(0, 200), mime, bytes.length, projectId ? 'project' : 'upload', projectId, words?.slice(0, 1_000_000) ?? null, Date.now())
  if (projectId) appChanged()
  return c.json(getFile(id))
})
app.get('/api/files/:id', (c) => {
  const file = getFile(c.req.param('id'))
  const show = !c.req.query('download') && (file.mime.startsWith('image/') || file.mime === 'application/pdf')
  // Word and Excel files are shown from the text kept beside them.
  const preview = c.req.query('preview') ? one<{ preview: string | null }>('SELECT preview FROM files WHERE id = ?', file.id)?.preview : null
  if (c.req.query('preview')) return c.text(preview ?? '')
  // Files can hold anything, so they are never allowed to run as a page of this app.
  return c.body(new Uint8Array(readFileSync(join(filesDir, file.id))), 200, {
    'content-type': show || file.mime.includes('openxmlformats') ? file.mime : 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    'content-disposition': `${show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
  })
})
app.delete('/api/files/:id', (c) => {
  const file = getFile(c.req.param('id'))
  if (file.kind === 'upload' && file.chatId) throw new UserError('This file is part of a chat. Delete the chat to remove it.')
  deleteFile(file.id)
  return ok(c)
})
app.get('/api/assets', (c) => c.json(listAssets()))

// ---- Projects
const projectSchema = z.object({ name: z.string().trim().min(1, 'Name your project.').max(120), goal: z.string().trim().max(4000), instructions: z.string().trim().max(8000).default('') })
app.post('/api/projects', async (c) => {
  const input = await body(c, projectSchema)
  const id = newId('prj')
  run('INSERT INTO projects (id, name, goal, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, input.name, input.goal, input.instructions, Date.now(), Date.now())
  appChanged()
  return c.json({ id })
})
app.patch('/api/projects/:id', async (c) => {
  const input = await body(c, projectSchema.extend({ instructions: z.string().trim().max(8000), archived: z.boolean(), pinned: z.boolean() }).partial())
  const project = projects().find((item) => item.id === c.req.param('id'))
  if (!project) throw new UserError('That project no longer exists.', 404)
  const next = { ...project, ...input }
  run('UPDATE projects SET name = ?, goal = ?, instructions = ?, archived = ?, pinned = ?, updated_at = ? WHERE id = ?', next.name, next.goal, next.instructions, Number(next.archived), Number(next.pinned), Date.now(), project.id)
  return ok(c)
})
app.delete('/api/projects/:id', (c) => {
  const id = c.req.param('id')
  // Chats that opened a project file still need it, so only the listing goes when a chat uses the project.
  const used = one('SELECT id FROM chats WHERE project_id = ?', id)
  if (used) run('UPDATE files SET project_id = NULL WHERE project_id = ?', id)
  else listProjectFiles(id).forEach((file) => deleteFile(file.id))
  run('DELETE FROM projects WHERE id = ?', id)
  return ok(c)
})
app.get('/api/projects/:id/files', (c) => c.json(listProjectFiles(c.req.param('id'))))

// ---- Skills and memories
const skillSchema = z.object({
  name: z.string().trim().min(1, 'Name the skill.').max(60), description: z.string().trim().min(1, 'Say when to use it.').max(300), instructions: z.string().trim().min(1, 'Write the steps.').max(20_000),
})
const nameTaken = (name: string, except = '') => {
  if (one('SELECT id FROM skills WHERE name = ? AND id != ?', name, except)) throw new UserError(`You already have a skill called ${name}.`, 409)
}
app.post('/api/skills', async (c) => {
  const input = await body(c, skillSchema)
  nameTaken(input.name)
  run('INSERT INTO skills (id, name, description, instructions, updated_at) VALUES (?, ?, ?, ?, ?)', newId('skl'), input.name, input.description, input.instructions, Date.now())
  return ok(c)
})
app.patch('/api/skills/:id', async (c) => {
  const input = await body(c, skillSchema.extend({ active: z.boolean() }).partial())
  const skill = skills().find((item) => item.id === c.req.param('id'))
  if (!skill) throw new UserError('That skill no longer exists.', 404)
  const next = { ...skill, ...input }
  nameTaken(next.name, skill.id)
  run('UPDATE skills SET name = ?, description = ?, instructions = ?, active = ?, updated_at = ? WHERE id = ?', next.name, next.description, next.instructions, Number(next.active), Date.now(), skill.id)
  return ok(c)
})
app.delete('/api/skills/:id', (c) => {
  run('DELETE FROM skills WHERE id = ?', c.req.param('id'))
  return ok(c)
})
app.get('/api/memories', (c) => c.json(all<Memory>('SELECT id, text, created_at AS createdAt FROM memories ORDER BY created_at DESC')))
app.post('/api/memories', async (c) => {
  const { texts } = await body(c, z.object({ texts: z.array(z.string().trim().min(1, 'Type something to remember.').max(500, 'Each memory can be up to 500 characters.')).min(1, 'Type something to remember.').max(200, 'Import up to 200 memories at a time.') }))
  const known = new Set(all<{ text: string }>('SELECT text FROM memories').map((row) => row.text))
  const fresh = [...new Set(texts)].filter((text) => !known.has(text))
  fresh.forEach((text) => run('INSERT INTO memories (id, text, created_at) VALUES (?, ?, ?)', newId('mem'), text, Date.now()))
  return c.json({ added: fresh.length })
})
app.delete('/api/memories/:id', (c) => {
  run('DELETE FROM memories WHERE id = ?', c.req.param('id'))
  return c.json({ ok: true })
})

// ---- Scheduled tasks. scheduler.ts starts them on time.
const taskSchema = z.object({
  title: z.string().trim().min(1, 'Name the task.').max(120), description: z.string().trim().max(300), prompt: z.string().trim().min(1, 'Write what Ask AI should do.').max(20_000),
  repeat: z.enum(['manual', 'once', 'hourly', 'daily', 'weekdays', 'weekly', 'custom']), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Pick a time.'),
  days: z.array(z.number().int().min(0).max(6)).max(7), date: z.string().regex(/^(\d{4}-\d\d-\d\d)?$/), endDate: z.string().regex(/^(\d{4}-\d\d-\d\d)?$/), notify: z.boolean(),
})
function checkPlan(task: TaskFields & { createdAt?: number }) {
  if (task.repeat === 'custom' && !task.days.length) throw new UserError('Pick at least one day.')
  if (task.repeat === 'once' && !task.date) throw new UserError('Pick a date.')
  if (task.repeat !== 'manual' && nextTime(task) === null) throw new UserError(task.repeat === 'once' ? 'That time has already passed. Pick a later one.' : 'No time is left before the end date.')
}
app.get('/api/tasks', (c) => c.json(listTasks()))
app.get('/api/tasks/:id/runs', (c) => c.json(listRuns(c.req.param('id'))))
app.post('/api/tasks', async (c) => {
  const input = await body(c, taskSchema.extend({ days: taskSchema.shape.days.default([]), date: taskSchema.shape.date.default(''), accountId: z.string().max(100).nullish() }))
  checkPlan(input)
  const closed = input.accountId && closedReason(input.accountId)
  if (closed) throw new UserError(closed)
  createTask(input)
  return ok(c)
})
app.patch('/api/tasks/:id', async (c) => {
  const input = await body(c, taskSchema.extend({ paused: z.boolean() }).partial())
  const task = getTask(c.req.param('id'))
  // Only pausing or resuming must also work for a task whose time is over.
  if (Object.keys(input).some((key) => key !== 'paused')) checkPlan({ ...task, ...input })
  updateTask(task.id, input)
  return ok(c)
})
app.delete('/api/tasks/:id', (c) => {
  run('DELETE FROM tasks WHERE id = ?', c.req.param('id'))
  return ok(c)
})
app.post('/api/tasks/:id/run', (c) => c.json({ id: startTask(c.req.param('id')) }))

// ---- Notifications
app.post('/api/notices/read', async (c) => {
  const { id } = await body(c, z.object({ id: z.string().optional() }))
  if (id) run('UPDATE notices SET read = 1 WHERE id = ?', id)
  else run('UPDATE notices SET read = 1')
  return ok(c)
})

// ---- Agency admin
app.get('/api/admin', (c) => c.json({ accounts: listAccounts(), levels: listLevels(), history: listHistory() }))
app.patch('/api/admin/accounts', async (c) => {
  const { ids, ...change } = await body(c, z.object({ ids: z.array(z.string()).min(1, 'Pick at least one sub-account.'), levelId: z.string().optional(), askAi: z.boolean().optional() }))
  asUserError(() => changeAccounts(ids, change))
  return ok(c)
})
const rule = z.enum(['off', 'view', 'edit'])
const levelSchema = z.object({
  name: z.string().trim().min(1, 'Name the access level.').max(40), description: z.string().trim().max(120), canDelete: z.boolean(),
  rules: z.object(Object.fromEntries(AREAS.map((area) => [area, rule])) as Record<(typeof AREAS)[number], typeof rule>),
})
app.post('/api/admin/levels', async (c) => {
  const input = await body(c, levelSchema)
  return c.json(asUserError(() => saveLevel(input)))
})
app.patch('/api/admin/levels/:id', async (c) => {
  const input = await body(c, levelSchema)
  return c.json(asUserError(() => saveLevel(input, c.req.param('id'))))
})
app.post('/api/admin/levels/:id/archive', async (c) => {
  const { archived } = await body(c, z.object({ archived: z.boolean() }))
  asUserError(() => archiveLevel(c.req.param('id'), archived))
  return ok(c)
})
function asUserError<T>(work: () => T): T {
  try { return work() } catch (error) { throw new UserError((error as Error).message) }
}
app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404))
