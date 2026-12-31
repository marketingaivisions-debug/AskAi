import { Bell, Brain, Database, Import, KeyRound, Keyboard, Plus, SlidersHorizontal, Trash2, UserRound } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { AiModel, Memory, Settings as Values } from '../../shared/types.ts'
import { api } from '../api.ts'
import { SIGNALS } from '../look.ts'
import { Link } from '../Shell.tsx'
import { findKey, KEY_HELP, KEY_NAMES } from '../../shared/keys.ts'
import { draft, go, homeDraft, useAccount, useData, useStore } from '../store.tsx'
import { Badge, Button, Dialog, Field, IconButton, Search, Switch } from '../ui.tsx'

export const SETTINGS_SECTIONS = [
  { id: 'general', name: 'General', icon: SlidersHorizontal },
  { id: 'personalization', name: 'Personalization', icon: UserRound },
  { id: 'memory', name: 'Memory', icon: Brain },
  { id: 'notifications', name: 'Notifications', icon: Bell },
  { id: 'connection', name: 'AI connection', icon: KeyRound },
  { id: 'data', name: 'Data controls', icon: Database },
  { id: 'shortcuts', name: 'Keyboard shortcuts', icon: Keyboard },
] as const

export function Settings({ section = 'general' }: { section?: string }) {
  const current = SETTINGS_SECTIONS.find((item) => item.id === section) ?? SETTINGS_SECTIONS[0]
  const Body = { general: General, personalization: Personalization, memory: MemoryPage, notifications: Notifications, connection: Connection, data: DataControls, shortcuts: Shortcuts }[current.id]
  return <div className="page narrow"><header className="page-head"><h1>{current.name}</h1></header><Body key={current.id} /></div>
}

function Row({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <div className="setting"><div><strong>{title}</strong>{note && <p className="dim">{note}</p>}</div>{children}</div>
}
function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Record<T, string>; onChange: (value: T) => void }) {
  return <div className="segmented" role="radiogroup" aria-label={label}>{(Object.entries(options) as [T, string][]).map(([id, name]) => <button key={id} type="button" role="radio" aria-checked={id === value} onClick={() => onChange(id)}>{name}</button>)}</div>
}

const PALETTES: Record<Values['palette'], string> = { porcelain: 'Porcelain', stone: 'Stone', linen: 'Linen', slate: 'Slate', obsidian: 'Obsidian' }
function General() {
  const { boot: { settings, hosted }, save, attempt } = useStore()
  const custom = !(settings.signal in SIGNALS)
  return (
    <div className="settings">
      <Row title="Theme"><Choice label="Theme" value={settings.theme} options={{ system: 'System', light: 'Light', dark: 'Dark' }} onChange={(theme) => void save({ theme })} /></Row>
      <Row title="Motion" note="Reduced turns off movement and fades"><Choice label="Motion" value={settings.motion} options={{ system: 'System', full: 'Full', reduced: 'Reduced' }} onChange={(motion) => void save({ motion })} /></Row>
      <Row title="Palette" note="The tone of the background">
        <div className="swatches" role="radiogroup" aria-label="Palette">{(Object.keys(PALETTES) as Values['palette'][]).map((id) => <button key={id} type="button" role="radio" aria-checked={settings.palette === id} className="palette" data-palette={id} onClick={() => void save({ palette: id })}><span aria-hidden="true" />{PALETTES[id]}</button>)}</div>
      </Row>
      <Row title="Signal colour" note="Used for switches, links and highlights">
        <div className="swatches" role="radiogroup" aria-label="Signal colour">
          {Object.entries(SIGNALS).map(([id, colour]) => <button key={id} type="button" role="radio" aria-checked={settings.signal === id} aria-label={id} title={id[0]!.toUpperCase() + id.slice(1)} className="swatch" style={{ background: colour }} onClick={() => void save({ signal: id })} />)}
          <label className="swatch custom" data-on={custom || undefined} title="Custom" style={custom ? { background: settings.signal } : undefined}><input type="color" aria-label="Custom colour" defaultValue={custom ? settings.signal : SIGNALS.blue} onBlur={(event) => { if (event.target.value !== (SIGNALS[settings.signal] ?? settings.signal)) void save({ signal: event.target.value }) }} /></label>
        </div>
      </Row>
      <Row title="Voice and send button"><Choice label="Voice and send button" value={settings.voiceButton} options={{ signal: 'Signal colour', blue: 'Blue' }} onChange={(voiceButton) => void save({ voiceButton })} /></Row>
      <Row title="Text size"><Choice label="Text size" value={settings.textSize} options={{ default: 'Default', large: 'Large' }} onChange={(textSize) => void save({ textSize })} /></Row>
      <Row title="Density"><Choice label="Density" value={settings.density} options={{ comfortable: 'Comfortable', compact: 'Compact' }} onChange={(density) => void save({ density })} /></Row>
      <Row title="Show steps while working" note="See each thing Ask AI looks up or changes. Problems and approvals always show."><Switch label="Show steps while working" checked={settings.showSteps} onChange={(showSteps) => void save({ showSteps })} /></Row>
      {hosted && <Row title="Signed in" note="For 30 days on this device. Changing ASK_AI_PASSWORD on your server signs every device out."><Button onClick={async () => { if (await attempt(() => api('DELETE', '/session'))) location.assign('/') }}>Sign out</Button></Row>}
    </div>
  )
}

function Personalization() {
  const { boot: { settings }, save, toast } = useStore()
  const [form, setForm] = useState({ name: settings.name, role: settings.role, business: settings.business, instructions: settings.instructions })
  const changed = (Object.keys(form) as (keyof typeof form)[]).some((key) => form[key] !== settings[key])
  return (
    <form className="stack" onSubmit={async (event) => { event.preventDefault(); await save(form); toast('Saved. New chats will use this.') }}>
      <Field label="What should Ask AI call you?"><input maxLength={80} value={form.name} autoComplete="name" onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
      <Field label="Your role"><input maxLength={120} value={form.role} placeholder="Agency owner" onChange={(event) => setForm({ ...form, role: event.target.value })} /></Field>
      <Field label="About your business"><textarea rows={4} maxLength={2000} value={form.business} placeholder="Who you serve and what you offer" onChange={(event) => setForm({ ...form, business: event.target.value })} /></Field>
      <Field label="Custom instructions" hint={`${form.instructions.length} of 1,500 characters`}><textarea rows={6} maxLength={1500} value={form.instructions} placeholder="Keep answers short. Always show amounts in dollars." onChange={(event) => setForm({ ...form, instructions: event.target.value })} /></Field>
      <div className="end"><span className="dim small">Changes apply to new chats.</span><Button type="submit" look="primary" disabled={!changed}>Save</Button></div>
    </form>
  )
}

const IMPORT_PROMPT = 'List everything you remember about me and how I like you to respond. Put each fact or preference on its own line, starting with a dash, with no headings or other text.'
function MemoryPage() {
  const { boot: { settings }, save, attempt, askText, toast } = useStore()
  const { data, reload } = useData<Memory[]>('/memories')
  const [term, setTerm] = useState('')
  const [importing, setImporting] = useState(false)
  const list = (data ?? []).filter((item) => item.text.toLowerCase().includes(term.toLowerCase()))
  const add = (texts: string[]) => attempt(async () => {
    const { added } = await api<{ added: number }>('POST', '/memories', { texts })
    await reload()
    toast(added ? `Added ${added} ${added === 1 ? 'memory' : 'memories'}` : 'You already had those')
  })
  return (
    <div className="stack">
      <Row title="Use memory" note="Ask AI uses these in new chats, and can save new ones when you ask it to remember something."><Switch label="Use memory" checked={settings.useMemory} onChange={(useMemory) => void save({ useMemory })} /></Row>
      <div className="line wrap"><Search label="Search memories" value={term} onChange={setTerm} /><span className="grow" />
        <Button icon={Import} onClick={() => setImporting(true)}>Import from another AI</Button>
        <Button icon={Plus} onClick={async () => { const text = await askText({ title: 'Add a memory', label: 'What should Ask AI remember?', value: '', action: 'Add' }); if (text) await add([text]) }}>Add</Button>
      </div>
      <div className="table-list">{list.map((item) => <div key={item.id} className="row-wrap"><div className="row still"><span className="row-text wrap">{item.text}</span></div><IconButton label="Delete this memory" icon={Trash2} size={16} onClick={() => void attempt(async () => { await api('DELETE', `/memories/${item.id}`); await reload() })} /></div>)}</div>
      {data && !list.length && <p className="dim">{term ? `No memories match "${term}".` : 'Nothing saved yet. Try "Remember that I prefer short answers" in a chat.'}</p>}
      {importing && <ImportDialog close={() => setImporting(false)} add={add} />}
    </div>
  )
}
function ImportDialog({ close, add }: { close: () => void; add: (texts: string[]) => Promise<boolean> }) {
  const { attempt } = useStore()
  const [text, setText] = useState('')
  const lines = text.split('\n').map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean)
  return (
    <Dialog title="Import from another AI" onClose={close} wide>
      <form onSubmit={async (event) => { event.preventDefault(); if (await add(lines)) close() }}>
        <p>1. Send this to your other AI assistant:</p>
        <div className="quote"><span>{IMPORT_PROMPT}</span><Button onClick={() => void attempt(() => navigator.clipboard.writeText(IMPORT_PROMPT), 'Copied')}>Copy</Button></div>
        <Field label="2. Paste its answer here" hint={lines.length ? `${lines.length} ${lines.length === 1 ? 'memory' : 'memories'} found, one per line` : 'Each line becomes one memory.'}><textarea rows={8} value={text} onChange={(event) => setText(event.target.value)} /></Field>
        <footer><Button onClick={close}>Cancel</Button><Button type="submit" look="primary" disabled={!lines.length}>Import</Button></footer>
      </form>
    </Dialog>
  )
}

function Notifications() {
  const { boot: { settings }, save } = useStore()
  return (
    <div className="settings">
      <Row title="A reply finishes while you are elsewhere" note="Only when you are not looking at that chat"><Switch label="A reply finishes while you are elsewhere" checked={settings.notifyFinished} onChange={(notifyFinished) => void save({ notifyFinished })} /></Row>
      <Row title="Ask AI needs your input" note="Something is waiting for your approval"><Switch label="Ask AI needs your input" checked={settings.notifyInput} onChange={(notifyInput) => void save({ notifyInput })} /></Row>
      <Row title="Scheduled task results" note="A task you ran has finished"><Switch label="Scheduled task results" checked={settings.notifyScheduled} onChange={(notifyScheduled) => void save({ notifyScheduled })} /></Row>
      <p className="dim small">Notifications show inside this app, under the bell.</p>
    </div>
  )
}

function Connection() {
  const { boot: { settings, ai, usage, hosted }, save, attempt, confirm, toast } = useStore()
  const place = hosted ? 'on your server' : 'on this computer'
  const [key, setKey] = useState('')
  // Stays on the page until the key is changed, because the fix may take a while.
  const [refused, setRefused] = useState('')
  // The box hides what was pasted, so say what it is.
  const found = findKey(key)
  const [busy, setBusy] = useState(false)
  const [limit, setLimit] = useState(String(settings.monthlyLimit))
  return (
    <div className="stack">
      <Row title="Status" note={ai.connected ? <>{ai.provider && KEY_NAMES[ai.provider]}{ai.provider !== 'Google' && `, model ${ai.model}`}. {ai.source === 'saved' ? `Your key is saved in the keys folder ${place}.` : `Using the key already set ${place}.`}</> : 'Ask AI needs an API key from Google AI Studio, DeepSeek, Groq or Claude to reply.'}>{ai.connected ? <Badge kind="ok">Connected</Badge> : <Badge kind="warn">Not connected</Badge>}</Row>
      {ai.provider === 'Google' && <GoogleModel />}
      <form className="stack" onSubmit={async (event) => {
        event.preventDefault()
        setBusy(true)
        setRefused('')
        try {
          await api('POST', '/key', { key })
        } catch (error) {
          return setRefused((error as Error).message)
        } finally {
          setBusy(false)
        }
        const waiting = draft.get(homeDraft())
        toast(waiting ? 'Connected. Your message is ready to send.' : 'Connected')
        setKey('')
        if (waiting) go({ view: 'home' })
      }}>
        <Field label={ai.source === 'saved' ? 'Replace your API key' : 'Your API key'} error={refused} hint={refused ? undefined : !key.trim() ? `The key is checked first, which is free. After that it stays ${place} and is only sent to the AI service.` : found ? `This is a ${KEY_NAMES[found.provider]} key. Press Connect to check it.` : `This is not a whole API key. ${KEY_HELP}`}><input type="password" autoComplete="off" spellCheck={false} value={key} placeholder="Paste your key here" aria-invalid={!!refused} onChange={(event) => { setKey(event.target.value); setRefused('') }} /></Field>
        <div className="end">
          {ai.source === 'saved' && <Button onClick={async () => { if (await confirm({ title: 'Remove your API key?', body: 'Ask AI stops replying until you add a key again.', action: 'Remove', danger: true })) await attempt(() => api('DELETE', '/key'), 'Key removed') }}>Remove key</Button>}
          <Button type="submit" look="primary" disabled={!key.trim() || busy}>{busy ? 'Checking' : 'Connect'}</Button>
        </div>
      </form>
      <hr />
      <Row title="Used this month" note={ai.provider === 'Groq' || ai.provider === 'Google' ? `An estimate at ${ai.provider}'s paid prices. On the free plan you pay nothing.` : ai.provider === 'Claude' ? 'An estimate. Your real bill is in the Claude Console.' : ai.provider === 'DeepSeek' ? 'An estimate at DeepSeek\'s busy-hour prices. Your real credit is at platform.deepseek.com.' : 'An estimate.'}><strong>${usage.spent.toFixed(2)}</strong></Row>
      <form className="setting" onSubmit={(event) => { event.preventDefault(); void save({ monthlyLimit: Number(limit) }) }}>
        <div><strong>Monthly limit</strong><p className="dim">Ask AI pauses when it reaches this amount.</p></div>
        <span className="line"><span aria-hidden="true">$</span><input type="number" min={1} max={10000} step={1} required aria-label="Monthly limit in dollars" value={limit} onChange={(event) => setLimit(event.target.value)} style={{ width: 96 }} /><Button type="submit" disabled={!limit || Number(limit) === settings.monthlyLimit}>Save</Button></span>
      </form>
      <Row title="Extra usage" note="Keep going after the monthly limit. You pay for everything used."><Switch label="Extra usage" checked={settings.extraUsage} onChange={(extraUsage) => void save({ extraUsage })} /></Row>
    </div>
  )
}

function GoogleModel() {
  const { boot: { settings: { googleModel } }, save } = useStore()
  const { data, error } = useData<{ models: AiModel[] }>('/models')
  const models = data?.models ?? []
  return (
    <Row title="AI model" note={error || (googleModel === 'auto' ? 'Uses the quickest model. When it is busy, slow or out of its free limit, another one answers.' : 'This model answers first and thinks for longer. The others stand by for when it is busy.')}>
      <select aria-label="AI model" value={googleModel} onChange={(event) => void save({ googleModel: event.target.value })}>
        <option value="auto">Automatic (quickest)</option>
        {googleModel !== 'auto' && !models.some((model) => model.id === googleModel) && <option value={googleModel}>{googleModel}</option>}
        {models.map((model) => <option key={model.id} value={model.id}>{model.name}{model.note && ` (${model.note})`}</option>)}
      </select>
    </Row>
  )
}

function DataControls() {
  const { boot, attempt, confirm } = useStore()
  const account = useAccount()
  const archived = boot.chats.filter((chat) => chat.archived && (!account || chat.accountId === account.id)).length
  return (
    <div className="settings">
      <Row title="Archived chats" note={`${archived} archived`}><Link to={{ view: 'archived' }} className="btn">Manage</Link></Row>
      <Row title="Share the page you are on" note="For when Ask AI runs inside your platform. This version runs on its own, so there is no page to share."><Badge kind="soon">Coming later</Badge></Row>
      <Row title="Delete all chats" note={`${boot.chats.length} ${boot.chats.length === 1 ? 'chat' : 'chats'}${account ? ' in the whole agency, not only this sub-account' : ''}, including archived ones. Files in Assets are kept.`}><Button look="danger" disabled={!boot.chats.length} onClick={async () => {
        if (await confirm({ title: 'Delete all chats?', body: 'Every chat in every sub-account and the files attached to them will be deleted for good. This cannot be undone.', action: 'Delete all', danger: true })) await attempt(() => api('DELETE', '/chats'), 'All chats deleted')
      }}>Delete all</Button></Row>
    </div>
  )
}

const KEYS: [string, [string, string][]][] = [
  ['Anywhere', [['Show shortcuts', 'Ctrl /'], ['New chat', 'Ctrl Shift O'], ['Search chats', 'Ctrl K'], ['Show or hide the sidebar', 'Ctrl Shift S'], ['Settings', 'Ctrl Shift ,'], ['Go to the message box', 'Shift Esc']]],
  ['In a chat', [['Delete chat', 'Ctrl Shift Backspace'], ['Work panel', 'Ctrl .']]],
  ['Message box', [['Send', 'Enter'], ['New line', 'Shift Enter'], ['Add files or photos', 'Ctrl U'], ['Bring in a sub-account', '@'], ['Use a skill', '/']]],
]
function Shortcuts() {
  return <div className="stack">{KEYS.map(([group, list]) => <section key={group}><h2>{group}</h2><div className="settings">{list.map(([name, keys]) => <div key={name} className="setting tight"><span>{name}</span><span className="keys">{keys.split(' ').map((key) => <kbd key={key}>{key}</kbd>)}</span></div>)}</div></section>)}</div>
}
