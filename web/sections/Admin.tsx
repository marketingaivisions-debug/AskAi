import { Building2, History, KeySquare, Plus, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import { AREAS, AREA_NAMES, type AccountRow, type Capabilities as Caps, type HistoryRow, type Level, type Rule } from '../../shared/types.ts'
import { api } from '../api.ts'
import { go, useData, useStore } from '../store.tsx'
import { Badge, Button, Chips, Dialog, Empty, Field, Search, Switch } from '../ui.tsx'

export const ADMIN_SECTIONS = [
  { id: 'accounts', name: 'Sub-accounts', icon: Building2 },
  { id: 'roles', name: 'Roles & permissions', icon: KeySquare },
  { id: 'capabilities', name: 'Capabilities', icon: SlidersHorizontal },
] as const
interface AdminData { accounts: AccountRow[]; levels: Level[]; history: HistoryRow[] }

export function Admin({ section = 'accounts' }: { section?: string }) {
  const { data, reload } = useData<AdminData>('/admin')
  if (!data) return null
  if (section === 'roles') return <Roles data={data} reload={reload} />
  if (section === 'capabilities') return <Capabilities />
  return <Accounts data={data} reload={reload} />
}
const ROWS = 100
const number = (n: number) => n.toLocaleString('en-US')
interface Props { data: AdminData; reload: () => Promise<void> }

/** What a level lets Ask AI do, in a few words. */
const about = (level: Level) => {
  const edit = AREAS.filter((area) => level.rules[area] === 'edit').length
  const view = AREAS.filter((area) => level.rules[area] === 'view').length
  return [edit && `changes ${edit} of ${AREAS.length} areas`, view && `reads ${view}`, level.canDelete ? 'can delete' : 'cannot delete'].filter(Boolean).join(', ').replace(/^./, (letter) => letter.toUpperCase())
}

function Accounts({ data, reload }: Props) {
  const { attempt, boot: { ghl } } = useStore()
  const [term, setTerm] = useState('')
  const [only, setOnly] = useState<'all' | 'on' | 'off'>('all')
  // Drawing thousands of rows at once makes the page very slow.
  const [room, setRoom] = useState(ROWS)
  const [picked, setPicked] = useState<string[]>([])
  const [bulk, setBulk] = useState(false)
  const [history, setHistory] = useState(false)
  const list = data.accounts.filter((row) => (only === 'all' || row.askAi === (only === 'on')) && `${row.name} ${row.city} ${row.industry}`.toLowerCase().includes(term.toLowerCase()))
  const listed = new Set(list.map((row) => row.id))
  const on = data.accounts.filter((row) => row.askAi).length
  const levels = data.levels.filter((level) => !level.archived)
  const change = (ids: string[], value: { levelId?: string; askAi?: boolean }, done?: string) => attempt(async () => { await api('PATCH', '/admin/accounts', { ids, ...value }); await reload() }, done)
  const chosen = picked.filter((id) => listed.has(id))
  const all = list.length > 0 && chosen.length === list.length
  return (
    <div className="page">
      <header className="page-head"><div><h1>Sub-accounts</h1><p className="dim">What Ask AI may do in each one. {ghl.connected ? 'These are your real accounts in GoHighLevel.' : 'These are made-up sample accounts. Connect GoHighLevel under Connectors to see your own.'}</p></div><span className="grow" /><Search label="Search sub-accounts" value={term} onChange={(value) => { setTerm(value); setRoom(ROWS) }} />
        <Button icon={History} onClick={() => setHistory(true)}>History</Button><Button look="primary" disabled={!chosen.length} onClick={() => setBulk(true)}>{chosen.length ? `Edit ${number(chosen.length)}` : 'Bulk edit'}</Button></header>
      {data.accounts.length > ROWS && <>
        <Chips label="Which sub-accounts" value={only} onChange={(value) => { setOnly(value); setRoom(ROWS) }} options={[{ id: 'all', name: `All ${number(data.accounts.length)}` }, { id: 'on', name: `Ask AI on, ${number(on)}` }, { id: 'off', name: `Ask AI off, ${number(data.accounts.length - on)}` }]} />
        <p className="dim small">To let Ask AI into a few clients only: tick the box at the top of the list, press Edit, turn Ask AI off, then search for each client and turn it on.</p></>}
      <div className="table-wrap"><table className="grid">
        <thead><tr><th><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setPicked(all ? [] : list.map((row) => row.id))} /></th><th>Name</th>{!ghl.connected && <><th>Plan</th><th>Users</th></>}<th>Access level</th><th>Ask AI</th><th aria-label="Open"></th></tr></thead>
        <tbody>{list.slice(0, room).map((row) => (
          <tr key={row.id}>
            <td><input type="checkbox" aria-label={`Select ${row.name}`} checked={picked.includes(row.id)} onChange={(event) => setPicked((now) => (event.target.checked ? [...now, row.id] : now.filter((id) => id !== row.id)))} /></td>
            <td><strong>{row.name}</strong><small>{[row.industry, row.city].filter(Boolean).join(', ')}</small></td>{!ghl.connected && <><td>{row.plan}</td><td>{row.users}</td></>}
            <td><select aria-label={`Access level for ${row.name}`} value={row.levelId} onChange={(event) => void change([row.id], { levelId: event.target.value })}>{levels.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}</select></td>
            <td><Switch label={`Ask AI in ${row.name}`} checked={row.askAi} onChange={(askAi) => void change([row.id], { askAi })} /></td>
            <td><Button disabled={!row.askAi} aria-label={`Open Ask AI in ${row.name}`} onClick={() => go({ view: 'home', account: row.id })}>Open</Button></td>
          </tr>
        ))}</tbody>
      </table></div>
      {list.length > room && <p className="line"><span className="dim">Showing {number(room)} of {number(list.length)}. Search to find one quickly.</span><Button onClick={() => setRoom(room + ROWS)}>Show more</Button></p>}
      {!list.length && <Empty icon={Building2} title={term ? `No sub-accounts match "${term}"` : 'No sub-accounts yet'} />}
      {bulk && <BulkDialog count={chosen.length} levels={levels} close={() => setBulk(false)} apply={async (value) => { if (await change(chosen, value, `Updated ${number(chosen.length)} sub-accounts`)) { setBulk(false); setPicked([]) } }} />}
      {history && <Dialog title="History" onClose={() => setHistory(false)} wide>
        <p className="dim">Changes made here, and everything Ask AI changed in sub-accounts, sample or real.</p>
        <ul className="plain history">{data.history.map((row) => <li key={row.id}><span>{row.text}</span><span className="dim small">{row.who}, {new Date(row.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</span></li>)}</ul>
        {!data.history.length && <p>Nothing has changed yet.</p>}
      </Dialog>}
    </div>
  )
}
function BulkDialog({ count, levels, close, apply }: { count: number; levels: Level[]; close: () => void; apply: (value: { levelId?: string; askAi?: boolean }) => Promise<void> }) {
  const [levelId, setLevelId] = useState('')
  const [askAi, setAskAi] = useState('')
  return (
    <Dialog title={`Edit ${number(count)} sub-${count === 1 ? 'account' : 'accounts'}`} onClose={close}>
      <form onSubmit={(event) => { event.preventDefault(); void apply({ ...(levelId && { levelId }), ...(askAi && { askAi: askAi === 'on' }) }) }}>
        <Field label="Access level"><select value={levelId} onChange={(event) => setLevelId(event.target.value)}><option value="">Leave as it is</option>{levels.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}</select></Field>
        <Field label="Ask AI"><select value={askAi} onChange={(event) => setAskAi(event.target.value)}><option value="">Leave as it is</option><option value="on">Turn on</option><option value="off">Turn off</option></select></Field>
        <footer><Button onClick={close}>Cancel</Button><Button type="submit" look="primary" disabled={!levelId && !askAi}>Apply</Button></footer>
      </form>
    </Dialog>
  )
}

function Roles({ data, reload }: Props) {
  const { attempt } = useStore()
  const [filter, setFilter] = useState<'all' | 'builtin' | 'custom' | 'archived'>('all')
  const [editing, setEditing] = useState<Level | 'new' | null>(null)
  const list = data.levels.filter((level) => (filter === 'archived' ? level.archived : !level.archived && (filter === 'all' || level.builtin === (filter === 'builtin'))))
  return (
    <div className="page">
      <header className="page-head"><div><h1>Roles & permissions</h1><p className="dim">An access level says which areas Ask AI can read or change.</p></div><span className="grow" /><Button look="primary" icon={Plus} onClick={() => setEditing('new')}>New level</Button></header>
      <Chips label="Show" value={filter} onChange={setFilter} options={[{ id: 'all', name: 'All' }, { id: 'builtin', name: 'Built-in' }, { id: 'custom', name: 'Custom' }, { id: 'archived', name: 'Archived' }]} />
      <div className="cards">{list.map((level) => (
        <div key={level.id} className="card">
          <div className="card-link"><h2>{level.name} {level.builtin && <Badge>Built-in</Badge>} {level.builtin && level.modified && <Badge>Changed</Badge>}</h2><p>{level.description || about(level)}</p><p className="dim small">{about(level)}. Used by {level.accounts} {level.accounts === 1 ? 'sub-account' : 'sub-accounts'}.</p></div>
          <footer><Button onClick={() => setEditing(level)}>Customize</Button>{!level.builtin && <Button look="quiet" onClick={() => void attempt(async () => { await api('POST', `/admin/levels/${level.id}/archive`, { archived: !level.archived }); await reload() }, level.archived ? 'Level restored' : 'Level archived')}>{level.archived ? 'Restore' : 'Archive'}</Button>}</footer>
        </div>
      ))}</div>
      {!list.length && <Empty icon={KeySquare} title={filter === 'archived' ? 'No archived levels' : 'No custom levels yet'} />}
      {editing && <LevelDialog level={editing === 'new' ? undefined : editing} close={() => setEditing(null)} saved={reload} />}
    </div>
  )
}
const RULES: Record<Rule, string> = { off: 'No access', view: 'Read only', edit: 'Read and change' }
function LevelDialog({ level, close, saved }: { level?: Level; close: () => void; saved: () => Promise<void> }) {
  const { attempt } = useStore()
  const [form, setForm] = useState({ name: level?.name ?? '', description: level?.description ?? '', canDelete: level?.canDelete ?? false, rules: level?.rules ?? (Object.fromEntries(AREAS.map((area) => [area, 'view'])) as Level['rules']) })
  return (
    <Dialog title={level ? `Customize ${level.name}` : 'New access level'} onClose={close}>
      <form onSubmit={async (event) => {
        event.preventDefault()
        if (await attempt(async () => { await (level ? api('PATCH', `/admin/levels/${level.id}`, form) : api('POST', '/admin/levels', form)); await saved() }, 'Access level saved')) close()
      }}>
        <Field label="Name"><input autoFocus required maxLength={40} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label="Description (optional)"><input maxLength={120} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></Field>
        <div className="settings">{AREAS.map((area) => <label key={area} className="setting tight"><span>{AREA_NAMES[area]}</span><select value={form.rules[area]} onChange={(event) => setForm({ ...form, rules: { ...form.rules, [area]: event.target.value as Rule } })}>{Object.entries(RULES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>)}
          <div className="setting tight"><span>Can delete in areas it can change</span><Switch label="Can delete" checked={form.canDelete} onChange={(canDelete) => setForm({ ...form, canDelete })} /></div></div>
        {level && level.accounts > 0 && <p className="dim small">This changes what Ask AI can do in {level.accounts} {level.accounts === 1 ? 'sub-account' : 'sub-accounts'} right away.</p>}
        <footer><Button onClick={close}>Cancel</Button><Button type="submit" look="primary" disabled={!form.name.trim()}>Save</Button></footer>
      </form>
    </Dialog>
  )
}

const WORKING: { id: keyof Caps; name: string; note: string }[] = [
  { id: 'files', name: 'Create files', note: 'Save reports, Word documents and Excel sheets to Assets' },
  { id: 'web', name: 'Search the web', note: 'Look things up online and show the sources' },
  { id: 'pictures', name: 'Make pictures', note: 'Draw a picture from a description. Needs billing switched on in Google AI Studio.' },
  { id: 'schedule', name: 'Schedule tasks from a chat', note: 'Set up a task that repeats. It still asks you first.' },
  { id: 'owner', name: 'Billing, users and going live', note: 'Rebilling, SaaS mode, users, invoices, discount codes, pipelines, workflows and posts. Only when you ask for it, and you see it first every time.' },
  { id: 'memory', name: 'Save memories', note: 'Remember facts and preferences for later chats' },
  { id: 'skills', name: 'Write skills', note: 'Save new skills. It still asks you first.' },
]
const LATER = [['Browser control', 'Open and use websites for you'], ['Dispatch', 'Start chats from WhatsApp, SMS or a call'], ['Computer', 'Run code and work with larger files']] as const
function Capabilities() {
  const { boot: { settings: { capabilities } }, save } = useStore()
  return (
    <div className="page narrow">
      <header className="page-head"><div><h1>Capabilities</h1><p className="dim">Extra things Ask AI can do, for your whole agency.</p></div></header>
      <div className="settings">
        {WORKING.map((item) => <div key={item.id} className="setting"><div><strong>{item.name}</strong><p className="dim">{item.note}</p></div><Switch label={item.name} checked={capabilities[item.id]} onChange={(value) => void save({ capabilities: { ...capabilities, [item.id]: value } })} /></div>)}
        {LATER.map(([name, note]) => <div key={name} className="setting"><div><strong>{name}</strong><p className="dim">{note}</p></div><Badge kind="soon">Coming later</Badge></div>)}
      </div>
    </div>
  )
}
