import { Archive, ArchiveRestore, Download, Ellipsis, FileText, Grid2x2, Hash, Images, List, MessageCircle, MessagesSquare, Music, Pencil, Phone, Plug, Plus, Sparkles, Trash2, Upload, Video, WandSparkles, type LucideIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import type { FileInfo, Skill } from '../../shared/types.ts'
import { api } from '../api.ts'
import { FileDialog } from '../Chat.tsx'
import { Link } from '../Shell.tsx'
import { go, startWith, useData, useStore } from '../store.tsx'
import { ago, Badge, Button, Chips, Dialog, Empty, Field, IconButton, MenuItem, Popover, Search, size, Switch } from '../ui.tsx'

// ---- Assets
type Kind = 'image' | 'video' | 'audio' | 'file'
const KINDS: Record<Kind, { name: string; icon: LucideIcon }> = { image: { name: 'Images', icon: Images }, video: { name: 'Videos', icon: Video }, audio: { name: 'Audio', icon: Music }, file: { name: 'Files', icon: FileText } }
const kindOf = (file: FileInfo): Kind => (/^(image|video|audio)\//.exec(file.mime)?.[1] as Kind | undefined) ?? 'file'

export function Assets() {
  const { attempt, confirm } = useStore()
  const { data } = useData<FileInfo[]>('/assets')
  const [term, setTerm] = useState('')
  const [tab, setTab] = useState<'all' | Kind>('all')
  const [layout, setLayout] = useState<'grid' | 'list'>(() => (localStorage.getItem('assets') === 'list' ? 'list' : 'grid'))
  const [open, setOpen] = useState<FileInfo | null>(null)
  const matches = (data ?? []).filter((file) => file.name.toLowerCase().includes(term.toLowerCase()))
  const list = matches.filter((file) => tab === 'all' || kindOf(file) === tab)
  const pick = (value: 'grid' | 'list') => { setLayout(value); localStorage.setItem('assets', value) }
  const menu = (file: FileInfo) => (
    <Popover label="File actions" align="end" button={(props) => <IconButton label={`Actions for ${file.name}`} icon={Ellipsis} size={16} {...props} />}>
      {(close) => <>
        <MenuItem icon={Download} onSelect={() => { close(); location.assign(`/api/files/${file.id}?download=1`) }}>Download</MenuItem>
        {file.chatId && <MenuItem icon={MessageCircle} onSelect={() => { close(); go({ view: 'chat', id: file.chatId! }) }}>Open chat</MenuItem>}
        <MenuItem icon={Trash2} danger onSelect={async () => {
          close()
          if (await confirm({ title: 'Delete this file?', body: `"${file.name}" will be deleted for good.`, action: 'Delete', danger: true })) await attempt(() => api('DELETE', `/files/${file.id}`), 'File deleted')
        }}>Delete</MenuItem>
      </>}
    </Popover>
  )
  return (
    <div className="page">
      <header className="page-head"><h1>Assets</h1><span className="grow" /><Search label="Search assets" value={term} onChange={setTerm} />
        <div className="pair" role="group" aria-label="Layout"><IconButton label="Grid" icon={Grid2x2} aria-pressed={layout === 'grid'} onClick={() => pick('grid')} /><IconButton label="List" icon={List} aria-pressed={layout === 'list'} onClick={() => pick('list')} /></div>
      </header>
      <Chips label="Type" value={tab} onChange={setTab} options={[{ id: 'all', name: 'All', count: matches.length }, ...(Object.keys(KINDS) as Kind[]).map((id) => ({ id, name: KINDS[id].name, count: matches.filter((file) => kindOf(file) === id).length }))]} />
      {list.length > 0 && (layout === 'grid' ? <div className="cards">
        {list.map((file) => { const Icon = KINDS[kindOf(file)].icon; return (
          <div key={file.id} className="card"><button type="button" className="card-link" onClick={() => setOpen(file)}><Icon size={20} aria-hidden="true" /><h2>{file.name}</h2><p>{file.chatTitle ? `From "${file.chatTitle}"` : 'The chat was deleted'}</p></button><footer><span className="dim small">{size(file.size)}, {ago(file.createdAt)}</span>{menu(file)}</footer></div>
        ) })}
      </div> : <div className="table-list">
        {list.map((file) => <div key={file.id} className="row-wrap"><button type="button" className="row" onClick={() => setOpen(file)}><FileText size={16} aria-hidden="true" /><span className="row-text">{file.name}</span><span className="dim small">{size(file.size)}, {ago(file.createdAt)}</span></button>{menu(file)}</div>)}
      </div>)}
      {data && !list.length && (term ? <Empty icon={Images} title={`Nothing matches "${term}"`} /> : <Empty icon={Images} title={tab === 'all' ? 'No assets yet' : `No ${KINDS[tab].name.toLowerCase()} yet`}><p>{tab === 'all' || tab === 'file' ? 'Ask for a report or a list as a file, and it is saved here.' : 'Ask AI can make text files such as reports and lists. It cannot make this type yet.'}</p></Empty>)}
      {open && <FileDialog file={open} close={() => setOpen(null)} />}
    </div>
  )
}

// ---- Skills
/** Reads a skill file: "name" and "description" between --- lines, then the instructions. */
export function readSkill(name: string, text: string): Pick<Skill, 'name' | 'description' | 'instructions'> {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  const value = (key: string) => new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(match?.[1] ?? '')?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2') ?? ''
  return { name: (value('name') || name.replace(/\.md$/i, '')).slice(0, 60), description: value('description').slice(0, 300), instructions: (match?.[2] ?? text).trim() }
}
type Draft = Pick<Skill, 'name' | 'description' | 'instructions'> & { id?: string }

export function Skills() {
  const { boot, attempt, confirm, toast } = useStore()
  const [term, setTerm] = useState('')
  const [editing, setEditing] = useState<Draft | null>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const list = boot.skills.filter((skill) => `${skill.name} ${skill.description}`.toLowerCase().includes(term.toLowerCase()))
  const create = (align: 'start' | 'end') => (
    <Popover label="Create skill" align={align} width={300} button={(props) => <Button look="primary" icon={Plus} {...props}>Create skill</Button>}>
      {(close) => <>
        <MenuItem icon={Sparkles} note="Describe it in a chat and Ask AI writes it" onSelect={() => { close(); startWith('Help me write a new skill. Ask me what it is for, what the steps are and what a good result looks like, then save it.') }}>Create with Ask AI</MenuItem>
        <MenuItem icon={Upload} note="Use a skill file you already have" onSelect={() => { close(); chooser.current?.click() }}>Upload a skill (.md)</MenuItem>
        <MenuItem icon={Pencil} note="Type the steps yourself" onSelect={() => { close(); setEditing({ name: '', description: '', instructions: '' }) }}>Write skill instructions</MenuItem>
      </>}
    </Popover>
  )
  return (
    <div className="page">
      <header className="page-head"><h1>Skills</h1><span className="grow" /><Search label="Search skills" value={term} onChange={setTerm} />{create('end')}</header>
      <input ref={chooser} type="file" accept=".md,text/markdown" hidden onChange={async (event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        if (file.size > 100_000) return toast('That file is too large for a skill.', 'error')
        // Opens for review first, so nothing is added that the person has not seen.
        setEditing(readSkill(file.name, await file.text()))
      }} />
      {list.length > 0 && <div className="cards">
        {list.map((skill) => (
          <div key={skill.id} className="card"><button type="button" className="card-link" onClick={() => setEditing(skill)}><WandSparkles size={20} aria-hidden="true" /><h2>{skill.name}</h2><p>{skill.description}</p></button>
            <footer><Switch label={`Use ${skill.name}`} checked={skill.active} onChange={(active) => void attempt(() => api('PATCH', `/skills/${skill.id}`, { active }))} /><span className="dim small">{skill.active ? 'On' : 'Off'}</span><span className="grow" />
              <IconButton label={`Delete ${skill.name}`} icon={Trash2} size={16} onClick={async () => {
                if (await confirm({ title: 'Delete this skill?', body: `"${skill.name}" will be deleted for good.`, action: 'Delete', danger: true })) await attempt(() => api('DELETE', `/skills/${skill.id}`), 'Skill deleted')
              }} /></footer></div>
        ))}
      </div>}
      {!list.length && (term ? <Empty icon={WandSparkles} title={`No skills match "${term}"`} /> : <Empty icon={WandSparkles} title="Teach Ask AI how you work"><p>A skill is a set of steps Ask AI follows whenever a request fits it.</p>{create('start')}</Empty>)}
      {editing && <SkillDialog start={editing} close={() => setEditing(null)} />}
    </div>
  )
}
function SkillDialog({ start, close }: { start: Draft; close: () => void }) {
  const { attempt } = useStore()
  const [form, setForm] = useState({ name: start.name, description: start.description, instructions: start.instructions })
  return (
    <Dialog title={start.id ? 'Edit skill' : 'New skill'} onClose={close} wide>
      <form onSubmit={async (event) => { event.preventDefault(); if (await attempt(() => (start.id ? api('PATCH', `/skills/${start.id}`, form) : api('POST', '/skills', form)), 'Skill saved')) close() }}>
        <Field label="Name"><input autoFocus required maxLength={60} value={form.name} placeholder="Weekly client report" onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label="When should Ask AI use it?"><input required maxLength={300} value={form.description} placeholder="Use when I ask for a client's weekly report" onChange={(event) => setForm({ ...form, description: event.target.value })} /></Field>
        <Field label="Steps"><textarea required rows={12} maxLength={20000} value={form.instructions} placeholder={'1. Look up the client\n2. ...'} onChange={(event) => setForm({ ...form, instructions: event.target.value })} /></Field>
        <footer><Button onClick={close}>Cancel</Button><Button type="submit" look="primary">Save</Button></footer>
      </form>
    </Dialog>
  )
}

// ---- GoHighLevel, the connection to real sub-accounts
function GoHighLevel() {
  const { boot: { ghl, hosted }, attempt, confirm } = useStore()
  const [adding, setAdding] = useState(false)
  const plural = (n: number) => `${n} ${n === 1 ? 'sub-account' : 'sub-accounts'}`
  return (
    <section className="settings" aria-label="GoHighLevel">
      <div className="setting">
        <div><strong>GoHighLevel</strong> <Badge kind={ghl.connected ? 'ok' : undefined}>{ghl.connected ? 'Connected' : 'Not connected'}</Badge>
          <p className="dim">{ghl.connected ? `Ask AI works in ${plural(ghl.total)} for real: messages reach people and changes are saved in GoHighLevel.` : 'Connect your account so Ask AI works in your real sub-accounts. Until then it uses made-up samples.'}</p></div>
        <span className="line">{ghl.connected && <Button onClick={async () => { if (await confirm({ title: 'Disconnect GoHighLevel?', body: `The tokens are deleted from ${hosted ? 'your server' : 'this computer'} and Ask AI goes back to the sample accounts. Nothing changes in GoHighLevel.`, action: 'Disconnect', danger: true })) await attempt(() => api('DELETE', '/ghl'), 'GoHighLevel disconnected') }}>Disconnect</Button>}
          <Button look="primary" onClick={() => setAdding(true)}>{ghl.connected ? 'Add a token' : 'Connect'}</Button></span>
      </div>
      {ghl.connected && <div className="setting"><div><strong>Agency token</strong><p className="dim">Lists your sub-accounts, creates new ones, and handles SaaS mode, rebilling and users.</p></div><Badge kind={ghl.agency ? 'ok' : undefined}>{ghl.agency ? 'Added' : 'Not added'}</Badge></div>}
      {ghl.tokens.map((row) => <div key={row.id} className="setting"><div><strong>{row.name}</strong><p className="dim">Contacts, deals, messages, calendar and invoices</p></div>
        <Button onClick={async () => { if (await confirm({ title: 'Remove this token?', body: `Ask AI can no longer work with the contacts, deals and messages of ${row.name}.`, action: 'Remove', danger: true })) await attempt(() => api('DELETE', `/ghl/${row.id}`), 'Token removed') }}>Remove</Button></div>)}
      {ghl.connected && ghl.tokens.length < ghl.total && <p className="dim">{ghl.tokens.length ? 'The other sub-accounts each need' : 'To work with contacts, deals and messages, each sub-account needs'} a token of {ghl.tokens.length ? 'their' : 'its'} own.</p>}
      {adding && <GhlDialog first={!ghl.connected} close={() => setAdding(false)} />}
    </section>
  )
}
function GhlDialog({ first, close }: { first: boolean; close: () => void }) {
  const { boot: { hosted }, toast } = useStore()
  const [kind, setKind] = useState<'one' | 'agency'>('one')
  const [token, setToken] = useState('')
  const [locationId, setLocationId] = useState('')
  const [refused, setRefused] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Dialog title="Connect GoHighLevel" onClose={close} wide>
      <form onSubmit={async (event) => {
        event.preventDefault()
        setBusy(true)
        setRefused('')
        try {
          await api('POST', '/ghl', { token, locationId: kind === 'one' ? locationId : '' })
        } catch (error) {
          return setRefused((error as Error).message)
        } finally {
          setBusy(false)
        }
        toast(first ? 'Connected. Ask AI now asks before every change.' : 'Token added')
        close()
      }}>
        <Chips label="What to connect" value={kind} onChange={(value) => { setKind(value); setRefused('') }} options={[{ id: 'one', name: 'One sub-account' }, { id: 'agency', name: 'The agency' }]} />
        <p className="dim">{kind === 'one' ? 'For contacts, deals, messages, calendar and invoices in one sub-account.' : 'For the list of your sub-accounts, creating new ones, SaaS mode, rebilling and users. GoHighLevel only lets apps create sub-accounts and use SaaS mode on its $497 a month agency plan.'}</p>
        <ol className="how">
          <li>{kind === 'one' ? 'In GoHighLevel, open the sub-account.' : 'In GoHighLevel, switch to the agency view.'}</li>
          <li>Go to Settings, then Private Integrations, and create a new one.</li>
          <li>{kind === 'one' ? 'Tick View Locations, and the View and Edit boxes for Contacts, Opportunities, Conversations, Conversation Messages, Calendars, Calendar Events and Invoices.' : 'Tick View Locations, Edit Locations, View Users and Edit Users. For SaaS mode and rebilling, also tick the View and Edit boxes for SaaS.'}</li>
          {kind === 'one' && <li>For workflows, marketing and products too, tick View for Workflows, Forms, Surveys, Funnels, Trigger Links and Custom Fields, and View and Edit for Location Tasks, Custom Values, Products, Prices, Blogs, Social Planner and Email Templates. To let Ask AI make discount codes, pipelines and workflows when you say so, also tick Edit for Coupons, Pipelines and Workflows, and Publish Workflows. Leave out what you do not need. The names can differ a little.</li>}
          <li>Copy the token and paste it here.</li>
        </ol>
        <Field label="Token" error={refused} hint={refused ? undefined : `It is checked first. Then it stays ${hosted ? 'on your server' : 'on this computer'} and is only sent to GoHighLevel.`}><input required type="password" autoComplete="off" spellCheck={false} maxLength={2000} value={token} placeholder="pit-..." aria-invalid={!!refused} onChange={(event) => { setToken(event.target.value); setRefused('') }} /></Field>
        {kind === 'one' && <Field label="Location ID" hint="In the sub-account, under Settings, then Business Profile."><input required autoComplete="off" spellCheck={false} maxLength={200} value={locationId} onChange={(event) => { setLocationId(event.target.value); setRefused('') }} /></Field>}
        {first && <p>Once connected, messages reach real people and changes are real.</p>}
        <footer><Button onClick={close}>Cancel</Button><Button type="submit" look="primary" disabled={busy || !token.trim() || (kind === 'one' && !locationId.trim())}>{busy ? 'Checking' : 'Connect'}</Button></footer>
      </form>
    </Dialog>
  )
}

// ---- Other connectors and channels: shown, but honest that they do not work yet
const APPS = [
  ['Gmail', 'Read and draft email'], ['Google Calendar', 'Check and plan your day'], ['Google Drive', 'Find and read files'], ['Outlook', 'Email and calendar from Microsoft'],
  ['Notion', 'Search pages and notes'], ['HubSpot', 'Look up deals and companies'], ['Stripe', 'See payments and customers'], ['Zapier', 'Start automations in other apps'], ['Canva', 'Find and use your designs'],
] as const
export function Connectors() {
  const [term, setTerm] = useState('')
  const list = APPS.filter((app) => app.join(' ').toLowerCase().includes(term.toLowerCase()))
  const shown = 'gohighlevel ghl crm'.includes(term.trim().toLowerCase())
  return (
    <div className="page">
      <header className="page-head"><h1>Connectors</h1><span className="grow" /><Search label="Search connectors" value={term} onChange={setTerm} /></header>
      {shown && <GoHighLevel />}
      {list.length > 0 && <div><h2>Other apps</h2><p className="dim">These are planned and cannot be connected yet.</p></div>}
      <div className="cards">{list.map(([name, about]) => <div key={name} className="card"><div className="card-link"><span className="tile" aria-hidden="true">{name[0]}</span><h2>{name}</h2><p>{about}</p></div><footer><Badge kind="soon">Coming later</Badge></footer></div>)}</div>
      {!list.length && !shown && <Empty icon={Plug} title={`No connectors match "${term}"`} />}
    </div>
  )
}
const CHANNELS: [string, string, LucideIcon][] = [
  ['WhatsApp', 'Message Ask AI from WhatsApp and get replies there', MessageCircle],
  ['SMS / Phone', 'Text or call Ask AI from your phone', Phone],
  ['Slack', 'Ask questions from a Slack channel', Hash],
]
export function Channels() {
  return (
    <div className="page">
      <header className="page-head"><h1>Channels</h1></header>
      <div className="notice-bar" data-kind="info"><span><strong>Channels are not available yet.</strong> For now, Ask AI works in this window.</span></div>
      <div className="cards">{CHANNELS.map(([name, about, Icon]) => <div key={name} className="card"><div className="card-link"><Icon size={20} aria-hidden="true" /><h2>{name}</h2><p>{about}</p></div><footer><Badge kind="soon">Coming later</Badge></footer></div>)}</div>
      <section><h2>Dispatch sessions</h2><Empty icon={MessagesSquare} title="No sessions"><p>Chats that start in a channel will be listed here.</p></Empty></section>
    </div>
  )
}

// ---- Archived chats
export function Archived() {
  const { boot, attempt, confirm } = useStore()
  const [term, setTerm] = useState('')
  const all = boot.chats.filter((chat) => chat.archived)
  const list = all.filter((chat) => chat.title.toLowerCase().includes(term.toLowerCase()))
  return (
    <div className="page">
      <header className="page-head"><h1>Archived</h1><span className="grow" /><Search label="Search archived chats" value={term} onChange={setTerm} /></header>
      <div className="table-list">
        {list.map((chat) => (
          <div key={chat.id} className="row-wrap"><Link to={{ view: 'chat', id: chat.id }} className="row"><MessageCircle size={16} aria-hidden="true" /><span className="row-text">{chat.title}</span><span className="dim small">{ago(chat.updatedAt)}</span></Link>
            <Button icon={ArchiveRestore} onClick={() => void attempt(() => api('PATCH', `/chats/${chat.id}`, { archived: false }), 'Chat restored')}>Restore</Button>
            <IconButton label={`Delete ${chat.title}`} icon={Trash2} size={16} onClick={async () => {
              if (await confirm({ title: 'Delete this chat?', body: `"${chat.title}" will be deleted for good.`, action: 'Delete', danger: true })) await attempt(() => api('DELETE', `/chats/${chat.id}`), 'Chat deleted')
            }} /></div>
        ))}
      </div>
      {!list.length && <Empty icon={Archive} title={all.length ? `No archived chats match "${term}"` : 'No archived chats'}>{!all.length && <p>Archive a chat to clear it from your list without deleting it.</p>}</Empty>}
    </div>
  )
}
