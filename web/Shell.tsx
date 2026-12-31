import {
  Archive, ArrowUpDown, Bell, Building2, CalendarClock, Check, Ellipsis, Folder, FolderInput, House, Images, LayoutTemplate, MessageCircle, MessagesSquare,
  PanelLeftClose, PanelLeftOpen, Pencil, Pin, PinOff, Plug, Search as SearchIcon, SquarePen, Trash2, UserRound, WandSparkles, X, type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatSummary, Task } from '../shared/types.ts'
import { api, connect } from './api.ts'
import { go, href, useData, useRoute, useStore, type Route } from './store.tsx'
import { ago, Button, Chips, Dialog, IconButton, Logo, MenuItem, Popover } from './ui.tsx'
import { ADMIN_SECTIONS } from './sections/Admin.tsx'
import { SETTINGS_SECTIONS } from './sections/Settings.tsx'

export function Link({ to, children, className, label, current }: { to: Route; children: ReactNode; className?: string; label?: string; current?: boolean }) {
  return (
    <a href={href(to)} className={className} aria-label={label} title={label} aria-current={current ? 'page' : undefined}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.button) return
        event.preventDefault()
        go(to)
      }}>{children}</a>
  )
}

const RAIL: { view: string; name: string; icon: LucideIcon; also?: string[] }[] = [
  { view: 'home', name: 'Home', icon: House, also: ['chat'] },
  { view: 'projects', name: 'Projects', icon: Folder, also: ['project'] },
  { view: 'templates', name: 'Templates', icon: LayoutTemplate },
  { view: 'scheduled', name: 'Scheduled', icon: CalendarClock, also: ['task'] },
  { view: 'assets', name: 'Assets', icon: Images },
  { view: 'skills', name: 'Skills', icon: WandSparkles },
  { view: 'connectors', name: 'Connectors', icon: Plug },
  { view: 'channels', name: 'Channels', icon: MessagesSquare },
  { view: 'archived', name: 'Archived', icon: Archive },
]
const HAS_SIDEBAR = new Set(['home', 'chat', 'projects', 'project', 'scheduled', 'task', 'skills', 'connectors', 'channels', 'settings', 'admin'])
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]!.toUpperCase()).join('')

export function newChat() {
  go({ view: 'home' })
  setTimeout(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
}

export function Shell({ children }: { children: ReactNode }) {
  const { boot, online, confirm, attempt } = useStore()
  const route = useRoute()
  const [open, setOpen] = useState(() => localStorage.getItem('sidebar') !== 'closed' && innerWidth > 760)
  const [inbox, setInbox] = useState(false)
  const [searching, setSearching] = useState(false)
  const unread = boot.notices.filter((notice) => !notice.read).length
  const chatId = route.view === 'chat' ? route.id : undefined
  const canOpen = HAS_SIDEBAR.has(route.view)
  const toggle = (value: boolean) => {
    setOpen(value)
    if (innerWidth > 760) localStorage.setItem('sidebar', value ? 'open' : 'closed')
  }

  useEffect(() => connect(chatId), [chatId])
  useEffect(() => {
    // On a phone the sidebar covers the page, so it closes once something is picked.
    if (innerWidth <= 760) setOpen(false)
    setInbox(false)
  }, [route])
  const live = useRef({ chatId, boot, open })
  live.current = { chatId, boot, open }
  useEffect(() => {
    const keys = async (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey
      if (event.repeat || document.querySelector('dialog[open]')) return
      const act = (work: () => void) => { event.preventDefault(); work() }
      if (event.shiftKey && event.key === 'Escape') act(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus())
      if (!mod) return
      if (event.code === 'Slash') act(() => go({ view: 'settings', section: 'shortcuts' }))
      else if (event.code === 'KeyK' && !event.shiftKey) act(() => setSearching(true))
      else if (event.code === 'KeyO' && event.shiftKey) act(newChat)
      else if (event.code === 'KeyS' && event.shiftKey) act(() => toggle(!live.current.open))
      else if (event.code === 'Comma' && event.shiftKey) act(() => go({ view: 'settings', section: 'general' }))
      else if (event.code === 'Backspace' && event.shiftKey) act(() => {
        const chat = live.current.boot.chats.find((item) => item.id === live.current.chatId)
        if (chat) void removeChat(chat, confirm, attempt)
      })
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [confirm, attempt])

  const side = inbox ? <Inbox close={() => setInbox(false)} /> : open && canOpen ? <Sidebar route={route} collapse={() => toggle(false)} search={() => setSearching(true)} /> : null
  const railLink = (view: string, name: string, Icon: LucideIcon, active: boolean, content?: ReactNode) => (
    <Link key={view} to={{ view, ...(view === 'settings' && { section: 'general' }), ...(view === 'admin' && { section: 'accounts' }) }} className="rail-button" label={name} current={active}>
      {content ?? <Icon size={18} aria-hidden="true" />}
    </Link>
  )
  return (
    <div className="app">
      <nav className="rail" aria-label="Ask AI">
        {canOpen && !open
          ? <button type="button" className="rail-button logo" aria-label="Open sidebar" title="Open sidebar" onClick={() => toggle(true)}><Logo /><PanelLeftOpen size={18} aria-hidden="true" /></button>
          : <Link to={{ view: 'home' }} className="rail-button" label="Ask AI"><Logo /></Link>}
        {RAIL.map((item) => railLink(item.view, item.name, item.icon, !inbox && (route.view === item.view || !!item.also?.includes(route.view))))}
        <span className="grow" />
        <button type="button" className="rail-button" aria-label={unread ? `Notifications, ${unread} new` : 'Notifications'} title="Notifications" aria-pressed={inbox} onClick={() => setInbox((value) => !value)}>
          <Bell size={18} aria-hidden="true" />{unread > 0 && <span className="dot" />}
        </button>
        {railLink('admin', 'Agency admin', Building2, !inbox && route.view === 'admin')}
        {railLink('settings', 'Settings', UserRound, !inbox && route.view === 'settings', boot.settings.name.trim() ? <span className="avatar">{initials(boot.settings.name)}</span> : undefined)}
      </nav>
      {side && <><aside className="side">{side}</aside><div className="scrim" onClick={() => (inbox ? setInbox(false) : setOpen(false))} /></>}
      <main className="main">
        {!online && <div className="banner" role="alert">Ask AI cannot be reached, so nothing can be saved or sent. This page reconnects by itself once it is running.</div>}
        {children}
      </main>
      {searching && <SearchDialog close={() => setSearching(false)} />}
    </div>
  )
}

// ---- Sidebar
function Sidebar({ route, collapse, search }: { route: Route; collapse: () => void; search: () => void }) {
  const { boot } = useStore()
  const head = (title: string, extra?: ReactNode) => (
    <header className="side-head"><h2>{title}</h2>{extra}<IconButton label="Close sidebar" icon={PanelLeftClose} onClick={collapse} /></header>
  )
  const sections = (list: readonly { id: string; name: string; icon: LucideIcon }[], view: string) => (
    <nav className="side-list" aria-label="Sections">
      {list.map(({ id, name, icon: Icon }) => <Link key={id} to={{ view, section: id }} className="row" current={route.section === id}><Icon size={16} aria-hidden="true" /><span className="row-text">{name}</span></Link>)}
    </nav>
  )
  switch (route.view) {
    case 'projects': case 'project': {
      const projects = boot.projects.filter((project) => !project.archived)
      return <>{head('Projects')}<nav className="side-list" aria-label="Projects">
        {projects.map((project) => <Link key={project.id} to={{ view: 'project', id: project.id }} className="row" current={route.id === project.id}><Folder size={16} aria-hidden="true" /><span className="row-text">{project.name}</span></Link>)}
        {!projects.length && <SideEmpty title="No projects yet">Projects keep related chats and files together.</SideEmpty>}
      </nav></>
    }
    case 'scheduled': case 'task': return <Upcoming head={head('Scheduled')} />
    case 'skills': {
      const active = boot.skills.filter((skill) => skill.active)
      return <>{head('Active skills')}<div className="side-list">
        {active.map((skill) => <div key={skill.id} className="row" title={skill.description}><WandSparkles size={16} aria-hidden="true" /><span className="row-text">{skill.name}</span></div>)}
        {!active.length && <SideEmpty title="No active skills">Switch a skill on and Ask AI can use it in any chat.</SideEmpty>}
      </div></>
    }
    case 'connectors': return <>{head('Connected apps')}{boot.ghl.connected ? <SideEmpty title="GoHighLevel">{boot.ghl.total} real {boot.ghl.total === 1 ? 'sub-account' : 'sub-accounts'}</SideEmpty> : <SideEmpty title="Nothing connected">Connect GoHighLevel to work in your real sub-accounts.</SideEmpty>}</>
    case 'channels': return <>{head('Dispatch conversations')}<SideEmpty title="No conversations">Chats from WhatsApp and SMS will show here once channels are available.</SideEmpty></>
    case 'settings': return <>{head('Settings')}{sections(SETTINGS_SECTIONS, 'settings')}</>
    case 'admin': return <>{head('Agency admin')}{sections(ADMIN_SECTIONS, 'admin')}</>
    default: return <Recents head={head('Ask AI', <IconButton label="Search chats (Ctrl+K)" icon={SearchIcon} onClick={search} />)} current={route.id} />
  }
}
const SideEmpty = ({ title, children }: { title: string; children: ReactNode }) => <div className="side-empty"><h3>{title}</h3><p>{children}</p></div>

const SORTS = { updated: 'Last activity', created: 'Date started', title: 'Name' } as const
function Recents({ head, current }: { head: ReactNode; current?: string }) {
  const { boot } = useStore()
  const [sort, setSort] = useState<keyof typeof SORTS>(() => (localStorage.getItem('sort') as keyof typeof SORTS | null) ?? 'updated')
  const chats = boot.chats.filter((chat) => !chat.archived).sort((a, b) =>
    Number(b.pinned) - Number(a.pinned) || (sort === 'title' ? a.title.localeCompare(b.title) : sort === 'created' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt))
  return (
    <>
      {head}
      <div className="side-top"><Button icon={SquarePen} className="full" onClick={newChat}>New chat</Button></div>
      <div className="side-label"><span>Recents</span>
        <Popover label="Sort chats" align="end" button={(props) => <IconButton label="Sort chats" icon={ArrowUpDown} size={14} {...props} />}>
          {(close) => Object.entries(SORTS).map(([id, name]) => (
            <MenuItem key={id} checked={sort === id} onSelect={() => { setSort(id as keyof typeof SORTS); localStorage.setItem('sort', id); close() }}>{name}</MenuItem>
          ))}
        </Popover>
      </div>
      <nav className="side-list" aria-label="Recent chats">
        {chats.map((chat) => <ChatRow key={chat.id} chat={chat} current={current === chat.id} />)}
        {!chats.length && <SideEmpty title="Start your first AI chat">Your chats will be listed here.</SideEmpty>}
      </nav>
    </>
  )
}
export function ChatRow({ chat, current, when }: { chat: ChatSummary; current?: boolean; when?: boolean }) {
  const state = chat.status === 'running' ? 'Working' : chat.status === 'waiting' ? 'Needs your approval' : chat.unread ? 'New reply' : ''
  return (
    <div className="row-wrap" data-current={current || undefined}>
      <Link to={{ view: 'chat', id: chat.id }} className="row" current={current}>
        {chat.pinned && <Pin size={14} aria-label="Pinned" />}
        <span className="row-text">{chat.title}</span>
        {when && <span className="dim small">{ago(chat.updatedAt)}</span>}
        {state && <span className="state" data-state={chat.status === 'running' ? 'running' : chat.status === 'waiting' ? 'waiting' : 'new'} role="img" aria-label={state} title={state} />}
      </Link>
      <ChatMenu chat={chat} />
    </div>
  )
}
async function removeChat(chat: ChatSummary, confirm: ReturnType<typeof useStore>['confirm'], attempt: ReturnType<typeof useStore>['attempt']) {
  if (!(await confirm({ title: 'Delete this chat?', body: `"${chat.title}" and the files you attached to it will be deleted for good. Files Ask AI made stay in Assets.`, action: 'Delete', danger: true }))) return
  if (location.search.includes(chat.id)) go({ view: 'home' })
  await attempt(() => api('DELETE', `/chats/${chat.id}`), 'Chat deleted')
}
export function ChatMenu({ chat }: { chat: ChatSummary }) {
  const { boot, attempt, askText, confirm } = useStore()
  const [moving, setMoving] = useState(false)
  const change = (value: object, done?: string) => attempt(() => api('PATCH', `/chats/${chat.id}`, value), done)
  const projects = boot.projects.filter((project) => !project.archived)
  return (
    <>
      <Popover label="Chat actions" align="end" button={(props) => <IconButton label={`Actions for ${chat.title}`} icon={Ellipsis} size={16} className="row-menu" {...props} />}>
        {(close) => {
          const pick = (work: () => unknown) => () => { close(); void work() }
          return <>
            <MenuItem icon={Pencil} onSelect={pick(async () => {
              const title = await askText({ title: 'Rename chat', label: 'Name', value: chat.title, action: 'Rename' })
              if (title) await change({ title })
            })}>Rename</MenuItem>
            <MenuItem icon={chat.pinned ? PinOff : Pin} onSelect={pick(() => change({ pinned: !chat.pinned }))}>{chat.pinned ? 'Unpin' : 'Pin'}</MenuItem>
            <MenuItem icon={FolderInput} onSelect={pick(() => setMoving(true))}>Move to project</MenuItem>
            <MenuItem icon={Archive} onSelect={pick(() => change({ archived: !chat.archived }, chat.archived ? 'Chat restored' : 'Chat archived'))}>{chat.archived ? 'Restore' : 'Archive'}</MenuItem>
            <MenuItem icon={Trash2} danger onSelect={pick(() => removeChat(chat, confirm, attempt))}>Delete</MenuItem>
          </>
        }}
      </Popover>
      {moving && (
        <Dialog title="Move to project" onClose={() => setMoving(false)}>
          <div className="pick-list">
            {[{ id: null, name: 'No project' }, ...projects].map((project) => (
              <button key={project.id ?? 'none'} type="button" className="row" onClick={() => { setMoving(false); void change({ projectId: project.id }) }}>
                <Folder size={16} aria-hidden="true" /><span className="row-text">{project.name}</span>{chat.projectId === project.id && <Check size={16} aria-label="Current" />}
              </button>
            ))}
          </div>
          {!projects.length && <p className="dim">You have no projects yet. Create one on the Projects page first.</p>}
        </Dialog>
      )}
    </>
  )
}
function Upcoming({ head }: { head: ReactNode }) {
  const { data } = useData<Task[]>('/tasks')
  const next = (data ?? []).filter((task) => !task.paused && task.nextAt).map((task) => ({ task, at: new Date(task.nextAt!) })).sort((a, b) => a.at.getTime() - b.at.getTime())
  return (
    <>
      {head}
      <div className="side-top"><Button icon={SquarePen} className="full" onClick={() => go({ view: 'task', id: 'new' })}>New task</Button></div>
      <div className="side-label"><span>Upcoming</span></div>
      <nav className="side-list" aria-label="Upcoming tasks">
        {next.map(({ task, at }) => (
          <Link key={task.id} to={{ view: 'task', id: task.id }} className="row tall"><span className="row-text">{task.title}<small>{at.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</small></span></Link>
        ))}
        {data && !next.length && <SideEmpty title="Nothing planned">Tasks you create show here in time order.</SideEmpty>}
      </nav>
    </>
  )
}

// ---- Notifications
function Inbox({ close }: { close: () => void }) {
  const { boot, attempt } = useStore()
  const [kind, setKind] = useState<'all' | 'scheduled' | 'chat'>('all')
  const list = boot.notices.filter((notice) => kind === 'all' || notice.kind === kind)
  const read = (id?: string) => attempt(() => api('POST', '/notices/read', { id }))
  return (
    <>
      <header className="side-head"><h2>Notifications</h2>
        {boot.notices.some((notice) => !notice.read) && <IconButton label="Mark all as read" icon={Check} onClick={() => void read()} />}
        <IconButton label="Close notifications" icon={X} onClick={close} />
      </header>
      <div className="side-top"><Chips label="Show" value={kind} onChange={setKind} options={[{ id: 'all', name: 'All' }, { id: 'scheduled', name: 'Scheduled' }, { id: 'chat', name: 'Chats' }]} /></div>
      <div className="side-list">
        {list.map((notice) => (
          <button key={notice.id} type="button" className="notice" data-unread={!notice.read || undefined} onClick={() => {
            void read(notice.id)
            if (notice.chatId) { close(); go({ view: 'chat', id: notice.chatId }) }
          }}><strong>{notice.title}</strong><span>{notice.body}</span><small>{ago(notice.createdAt)}</small></button>
        ))}
        {!list.length && <SideEmpty title="You're all caught up">You'll see a note here when a reply is ready, or when Ask AI needs you.</SideEmpty>}
      </div>
    </>
  )
}

// ---- Search
function SearchDialog({ close }: { close: () => void }) {
  const { boot } = useStore()
  const [term, setTerm] = useState('')
  const [found, setFound] = useState<{ term: string; chats: ChatSummary[] }>({ term: '', chats: [] })
  const [at, setAt] = useState(0)
  useEffect(() => {
    const wanted = term.trim()
    if (!wanted) return
    let old = false
    const wait = setTimeout(async () => {
      const chats = await api<ChatSummary[]>('GET', `/search?q=${encodeURIComponent(wanted)}`).catch(() => [])
      if (!old) setFound({ term: wanted, chats })
    }, 150)
    return () => { old = true; clearTimeout(wait) }
  }, [term])
  const chats = term.trim() ? found.chats : boot.chats.filter((chat) => !chat.archived).slice(0, 8)
  const options: { id: string; name: string; note?: string; icon: LucideIcon; pick: () => void }[] = [
    { id: 'new', name: 'New chat', icon: SquarePen, pick: newChat },
    ...chats.map((chat) => ({ id: chat.id, name: chat.title, note: chat.archived ? 'Archived' : ago(chat.updatedAt), icon: MessageCircle, pick: () => go({ view: 'chat', id: chat.id }) })),
  ]
  const active = Math.min(at, options.length - 1)
  return (
    <Dialog title="Search chats" onClose={close} bare>
      <div className="finder">
        <div className="finder-input"><SearchIcon size={18} aria-hidden="true" />
          <input autoFocus value={term} placeholder="Search chats" aria-label="Search chats" role="combobox" aria-expanded="true" aria-controls="finder-list" aria-activedescendant={`find-${active}`}
            onChange={(event) => { setTerm(event.target.value); setAt(0) }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setAt((active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length) }
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); close(); options[active]!.pick() }
            }} />
        </div>
        <div id="finder-list" role="listbox" aria-label="Results">
          {options.map(({ id, name, note, icon: Icon, pick }, index) => (
            <button key={id} id={`find-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === active} className="row" onPointerMove={() => setAt(index)} onClick={() => { close(); pick() }}>
              <Icon size={16} aria-hidden="true" /><span className="row-text">{name}</span>{note && <span className="dim small">{note}</span>}
            </button>
          ))}
          {term.trim() && found.term === term.trim() && !chats.length && <p className="dim pad">No chats match "{term.trim()}".</p>}
        </div>
      </div>
    </Dialog>
  )
}
