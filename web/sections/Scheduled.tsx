import { ArrowLeft, CalendarClock, Ellipsis, MessageCircle, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { DAY_NAMES, nextRuns, REPEATS, timing } from '../../shared/schedule.ts'
import type { Repeat, Task, TaskRun } from '../../shared/types.ts'
import { api } from '../api.ts'
import { Link } from '../Shell.tsx'
import { go, useAccount, useData, useStore } from '../store.tsx'
import { ago, Badge, Button, Empty, Field, IconButton, MenuItem, Popover, Search, Switch } from '../ui.tsx'

const STARTERS = [
  { title: 'Daily brief', description: 'What needs attention today, across clients', repeat: 'weekdays' as Repeat, time: '08:00', prompt: 'Go through the sub-accounts you can open. Tell me about today\'s appointments, conversations waiting for an answer and overdue invoices. Keep it under a page, most urgent first.' },
  { title: 'Weekly pipeline review', description: 'Open deals by stage, and which are stuck', repeat: 'weekly' as Repeat, time: '09:00', prompt: 'Review the open pipeline in each sub-account you can open. Give totals by stage, list deals with no change in 14 days, and suggest one next step for each.' },
  { title: 'Unanswered conversations check', description: 'People still waiting for a reply', repeat: 'daily' as Repeat, time: '16:00', prompt: 'Find conversations waiting for an answer in every sub-account you can open. List the person, how long they have waited and a short draft reply. Do not send anything.' },
]

const whenIs = (at: Date | number) => new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const planOf = (item: { repeat: Repeat; time: string }) => ({ ...item, endDate: '', days: [], date: '' })
const Running = () => <div className="notice-bar" data-kind="info"><span>Tasks start by themselves <strong>{useStore().boot.hosted ? 'even when this page is closed' : 'while Ask AI is running on this computer'}</strong>. One missed by up to 6 hours starts late, and an older one is skipped.</span></div>
const RUN_STATES: Record<TaskRun['state'], { name: string; kind?: 'ok' | 'warn' }> = { running: { name: 'Working' }, waiting: { name: 'Waiting for you', kind: 'warn' }, done: { name: 'Successful', kind: 'ok' }, failed: { name: 'Failed', kind: 'warn' }, skipped: { name: 'Skipped' } }

function useRunNow() {
  const { attempt, canAsk, refresh } = useStore()
  return (id: string) => canAsk() && attempt(async () => {
    const chat = await api<{ id: string }>('POST', `/tasks/${id}/run`)
    await refresh()
    go({ view: 'chat', id: chat.id })
  })
}

export function Scheduled() {
  const { boot, attempt, confirm } = useStore()
  const runNow = useRunNow()
  const { data } = useData<Task[]>('/tasks')
  const [term, setTerm] = useState('')
  const account = useAccount()
  const mine = (data ?? []).filter((task) => !account || task.accountId === account.id)
  const placeOf = (task: Task) => (!account && task.accountId ? `${boot.accounts.find((row) => row.id === task.accountId)?.name ?? 'A sub-account that is not open now'}. ` : '')
  const list = mine.filter((task) => `${task.title} ${task.description}`.toLowerCase().includes(term.toLowerCase()))
  const isNew = (task: Task) => boot.chats.some((chat) => chat.id === task.lastChatId && chat.unread)
  return (
    <div className="page">
      <header className="page-head"><h1>Scheduled</h1><span className="grow" /><Search label="Search tasks" value={term} onChange={setTerm} /><Button look="primary" icon={Plus} onClick={() => go({ view: 'task', id: 'new' })}>New task</Button></header>
      <Running />
      {list.length > 0 && <div className="table-list">
        {list.map((task) => (
          <div key={task.id} className="row-wrap">
            <Link to={{ view: 'task', id: task.id }} className="row tall"><CalendarClock size={18} aria-hidden="true" /><span className="row-text">{task.title}<small>{placeOf(task)}{timing(task)}{!task.paused && task.nextAt ? `. Next: ${whenIs(task.nextAt)}` : ''}{task.lastRunAt ? `. Last run ${ago(task.lastRunAt).toLowerCase()}` : ''}</small></span>{isNew(task) && <Badge kind="ok">New result</Badge>}{task.paused && <Badge>Paused</Badge>}</Link>
            <Button icon={Play} onClick={() => void runNow(task.id)}>Run now</Button>
            <Popover label="Task actions" align="end" button={(props) => <IconButton label={`Actions for ${task.title}`} icon={Ellipsis} size={16} {...props} />}>
              {(close) => <>
                <MenuItem icon={Pencil} onSelect={() => { close(); go({ view: 'task', id: task.id }) }}>Edit</MenuItem>
                {task.lastChatId && <MenuItem icon={MessageCircle} onSelect={() => { close(); go({ view: 'chat', id: task.lastChatId! }) }}>Open last run</MenuItem>}
                <MenuItem icon={task.paused ? Play : Pause} onSelect={() => { close(); void attempt(() => api('PATCH', `/tasks/${task.id}`, { paused: !task.paused })) }}>{task.paused ? 'Resume' : 'Pause'}</MenuItem>
                <MenuItem icon={Trash2} danger onSelect={async () => {
                  close()
                  if (await confirm({ title: 'Delete this task?', body: `"${task.title}" will be deleted. Chats from earlier runs are kept.`, action: 'Delete', danger: true })) await attempt(() => api('DELETE', `/tasks/${task.id}`), 'Task deleted')
                }}>Delete</MenuItem>
              </>}
            </Popover>
          </div>
        ))}
      </div>}
      {data && term && !list.length && <Empty icon={CalendarClock} title={`No tasks match "${term}"`} />}
      {!term && <section><h2>{mine.length ? 'Ideas' : 'Start with one of these'}</h2><div className="cards">
        {STARTERS.map((item, index) => <button key={item.title} type="button" className="card press" onClick={() => go({ view: 'task', id: 'new', section: String(index) })}><h2>{item.title}</h2><p>{item.description}</p><span className="dim small">{timing(planOf(item))}</span></button>)}
      </div></section>}
    </div>
  )
}

export function TaskPage({ id, starter }: { id: string; starter?: string }) {
  const { data } = useData<Task[]>('/tasks')
  if (id === 'new') return <TaskForm key={starter} start={STARTERS[Number(starter ?? -1)]} />
  if (!data) return null
  const task = data.find((item) => item.id === id)
  if (!task) return <Empty icon={CalendarClock} title="This task no longer exists"><Button onClick={() => go({ view: 'scheduled' })}>All tasks</Button></Empty>
  return <TaskForm key={id} task={task} />
}
function TaskForm({ task, start }: { task?: Task; start?: (typeof STARTERS)[number] }) {
  const { boot, attempt } = useStore()
  const account = useAccount()
  const only = task ? task.accountId : account?.id ?? null
  const runNow = useRunNow()
  const [form, setForm] = useState(() => ({
    title: task?.title ?? start?.title ?? '', description: task?.description ?? start?.description ?? '', prompt: task?.prompt ?? start?.prompt ?? '',
    repeat: task?.repeat ?? start?.repeat ?? ('daily' as Repeat), time: task?.time ?? start?.time ?? '09:00', endDate: task?.endDate ?? '', days: task?.days ?? [], date: task?.date ?? '', notify: task?.notify ?? true,
  }))
  const set = (change: Partial<typeof form>) => setForm((now) => ({ ...now, ...change }))
  const planned = form.repeat !== 'manual'
  const missing = !form.time || (form.repeat === 'custom' && !form.days.length) || (form.repeat === 'once' && !form.date)
  const runs = !missing ? nextRuns({ ...form, createdAt: task?.createdAt }, 4) : []
  const save = () => attempt(async () => {
    await (task ? api('PATCH', `/tasks/${task.id}`, form) : api('POST', '/tasks', { ...form, accountId: only }))
    go({ view: 'scheduled' })
  }, task ? 'Task saved' : 'Task created')
  return (
    <form className="page" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <Link to={{ view: 'scheduled' }} className="back"><ArrowLeft size={16} aria-hidden="true" />Scheduled</Link>
      <header className="page-head"><h1>{task ? 'Edit task' : 'New scheduled task'}</h1><span className="grow" />{task && <Button icon={Play} onClick={() => void runNow(task.id)}>Run now</Button>}<Button onClick={() => go({ view: 'scheduled' })}>Cancel</Button><Button type="submit" look="primary" disabled={!form.title.trim() || !form.prompt.trim() || missing}>{task ? 'Save' : 'Create task'}</Button></header>
      {planned && <Running />}
      <div className="split">
        <div className="stack">
          <Field label="Title"><input required maxLength={120} value={form.title} placeholder="Daily brief" onChange={(event) => set({ title: event.target.value })} /></Field>
          <Field label="Description (optional)"><input maxLength={300} value={form.description} onChange={(event) => set({ description: event.target.value })} /></Field>
          <Field label="What should Ask AI do?"><textarea required rows={9} value={form.prompt} placeholder="Describe the task the way you would in a chat" onChange={(event) => set({ prompt: event.target.value })} /></Field>
          {task && <History id={task.id} />}
          {!task && <div><span className="field-label">Start from</span><div className="chips">{STARTERS.map((item) => <button key={item.title} type="button" className="chip" onClick={() => set({ title: item.title, description: item.description, prompt: item.prompt, repeat: item.repeat, time: item.time })}>{item.title}</button>)}</div></div>}
        </div>
        <div className="stack panel">
          <Field label="Repeat"><select value={form.repeat} onChange={(event) => set({ repeat: event.target.value as Repeat })}>{Object.entries(REPEATS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></Field>
          {form.repeat === 'custom' && <div><span className="field-label">Days</span><div className="days" role="group" aria-label="Days">{[1, 2, 3, 4, 5, 6, 0].map((day) => <button key={day} type="button" className="chip" aria-label={DAY_NAMES[day]} aria-pressed={form.days.includes(day)} onClick={() => set({ days: form.days.includes(day) ? form.days.filter((item) => item !== day) : [...form.days, day] })}>{DAY_NAMES[day]!.slice(0, 2)}</button>)}</div></div>}
          {form.repeat === 'once' && <Field label="Date"><input type="date" required value={form.date} onChange={(event) => set({ date: event.target.value })} /></Field>}
          {planned && <Field label="Time" hint={form.repeat === 'hourly' ? 'Only the minutes are used.' : `Time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone.replaceAll('_', ' ')}`}><input type="time" required value={form.time} onChange={(event) => set({ time: event.target.value })} /></Field>}
          {planned && form.repeat !== 'once' && <Field label="End date (optional)"><input type="date" value={form.endDate} onChange={(event) => set({ endDate: event.target.value })} /></Field>}
          {planned && <div><span className="field-label">Next times</span>{runs.length ? <ul className="plain">{runs.map((run) => <li key={run.getTime()}>{whenIs(run)}</li>)}</ul> : <p className="dim">{missing ? form.repeat === 'custom' ? 'Pick at least one day.' : 'Pick a date and time.' : form.repeat === 'once' ? 'That time has already passed.' : 'No times left before the end date.'}</p>}</div>}
          {!planned && <p className="dim">It only runs when you press Run now.</p>}
          <div className="line"><span>Tell me if a run fails</span><Switch label="Tell me if a run fails" checked={form.notify} onChange={(notify) => set({ notify })} /></div>
          <p className="dim small">Works in {only ? `${boot.accounts.find((row) => row.id === only)?.name ?? 'one sub-account'} only` : 'the whole agency'}. Runs as {boot.settings.name.trim() || 'you'}, with the access levels set in Agency admin.</p>
        </div>
      </div>
    </form>
  )
}
function History({ id }: { id: string }) {
  const { data } = useData<TaskRun[]>(`/tasks/${id}/runs`)
  if (!data) return null
  return (
    <section><h2>Past runs</h2>
      {data.length > 0 && <div className="table-list">{data.map((run) => {
        const line = <><span className="row-text">{whenIs(run.at)}{run.note && <small title={run.note}>{run.note}</small>}</span><Badge kind={RUN_STATES[run.state].kind}>{RUN_STATES[run.state].name}</Badge></>
        return run.chatId ? <Link key={run.id} to={{ view: 'chat', id: run.chatId }} className="row tall">{line}</Link> : <div key={run.id} className="row tall still">{line}</div>
      })}</div>}
      {!data.length && <p className="dim">Each run of this task shows here with its result.</p>}
    </section>
  )
}
