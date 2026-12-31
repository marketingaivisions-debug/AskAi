import { ArrowUp, AudioLines, FileText, Hand, LoaderCircle, Mic, Paperclip, Plug, Plus, ShieldCheck, Square, WandSparkles, X, Zap, type LucideIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ApprovalMode, ChatStatus, FileInfo, Mention, Skill } from '../shared/types.ts'
import { api } from './api.ts'
import { MENTION_ICONS } from './Chat.tsx'
import { draft, go, useAccount, useStore } from './store.tsx'
import { Button, IconButton, MenuItem, Popover, Switch } from './ui.tsx'

export const MODES: Record<ApprovalMode, { name: string; note: string; icon: LucideIcon }> = {
  ask: { name: 'Ask before changes', note: 'Asks before it changes a record or sends a message', icon: Hand },
  auto: { name: 'Approve for me', note: 'Asks only before messages, payments and deletes', icon: ShieldCheck },
  full: { name: 'Full access', note: 'Never asks, but still follows each access level', icon: Zap },
}

/** The part before the cursor that opens a picker: "@bri" or "/fol". */
export function pickerQuery(before: string): { sign: '@' | '/'; query: string; start: number } | null {
  const match = /(?:^|\s)([@/])([^\n@/]{0,40})$/.exec(before)
  return match ? { sign: match[1] as '@' | '/', query: match[2]!.toLowerCase(), start: before.length - match[2]!.length - 1 } : null
}
/** What is named with @ in the text. Longer names win, so "@Maple" never steals "@Maple & Main". */
export function mentionsIn(text: string, known: Mention[]): Mention[] {
  let rest = text
  return [...known].sort((a, b) => b.name.length - a.name.length).filter((account) => {
    if (!rest.includes(`@${account.name}`)) return false
    rest = rest.replaceAll(`@${account.name}`, '')
    return true
  })
}

interface Speech extends EventTarget {
  lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
}
const SpeechKind = (window as unknown as Record<string, (new () => Speech) | undefined>).SpeechRecognition ?? (window as unknown as Record<string, (new () => Speech) | undefined>).webkitSpeechRecognition

export function Composer({ chatId, status = 'idle', approval, projectId, draftKey }: { chatId?: string; status?: ChatStatus; approval?: ApprovalMode; projectId?: string; draftKey: string }) {
  const { boot, refresh, attempt, canAsk, toast } = useStore()
  const account = useAccount()
  // A chat stays in the sub-account it was started in, wherever it is read.
  const only = chatId ? boot.chats.find((chat) => chat.id === chatId)?.accountId ?? null : account?.id ?? null
  const accounts = only ? [] : boot.accounts
  const [text, setTextState] = useState(() => draft.get(draftKey))
  const [caret, setCaret] = useState(0)
  const [files, setFiles] = useState<FileInfo[]>([])
  const [uploading, setUploading] = useState(0)
  const [skills, setSkills] = useState<Skill[]>([])
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState(0)
  const [closedAt, setClosedAt] = useState(-1)
  const [listening, setListening] = useState(false)
  const [over, setOver] = useState(false)
  // People, deals and invoices: what the server found for the words after @, and what was picked so far.
  const [records, setRecords] = useState<{ term: string; list: Mention[] }>({ term: '', list: [] })
  const [picked, setPicked] = useState<Mention[]>([])
  const [localMode, setLocalMode] = useState<ApprovalMode>(boot.settings.approval)
  const box = useRef<HTMLTextAreaElement>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const moveTo = useRef<number | null>(null)
  const speech = useRef<Speech | null>(null)
  const mode = approval ?? localMode
  const running = status === 'running'
  const ready = !!text.trim() || files.length > 0 || skills.length > 0

  const setText = (value: string, cursor?: number) => {
    setTextState(value)
    draft.set(draftKey, value)
    if (cursor !== undefined) moveTo.current = cursor
  }
  useLayoutEffect(() => {
    const node = box.current!
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 280)}px`
    if (moveTo.current !== null) {
      node.setSelectionRange(moveTo.current, moveTo.current)
      setCaret(moveTo.current)
      moveTo.current = null
    }
  }, [text])
  useEffect(() => {
    if (matchMedia('(pointer: fine)').matches) box.current?.focus()
    return () => speech.current?.stop()
  }, [])

  // ---- @ and / pickers
  const found = pickerQuery(text.slice(0, caret))
  const term = found?.sign === '@' && found.start !== closedAt && found.query.trim().length > 1 ? found.query.trim() : ''
  useEffect(() => {
    if (!term) return
    let late = false
    const wait = setTimeout(() => void api<Mention[]>('GET', `/mentions?${new URLSearchParams({ q: term, ...(only && { account: only }) })}`).then((list) => { if (!late) setRecords({ term, list }) }, () => {}), 180)
    return () => { late = true; clearTimeout(wait) }
  }, [term, only])
  // Until the next answer arrives, the last one is narrowed down, so the list does not flicker.
  const people = term && term.startsWith(records.term) ? records.list.filter((item) => item.name.toLowerCase().includes(term)) : []
  const options = !found || found.start === closedAt ? []
    : found.sign === '@' ? [...accounts.filter((row) => row.name.toLowerCase().includes(found.query)).slice(0, people.length ? 4 : 8), ...people]
      : boot.skills.filter((skill) => skill.active && !skills.some((item) => item.id === skill.id) && skill.name.toLowerCase().includes(found.query)).slice(0, 8)
  const at = Math.min(active, Math.max(0, options.length - 1))
  const pick = (option: Mention | Skill) => {
    if (!found) return
    const insert = found.sign === '@' ? `@${option.name} ` : ''
    if (found.sign === '/') setSkills((list) => [...list, option as Skill])
    // Two people can share a name. The one picked last is meant.
    else if ('kind' in option) setPicked((list) => [...list.filter((item) => item.name !== option.name), option])
    setText(text.slice(0, found.start) + insert + text.slice(caret), found.start + insert.length)
    setActive(0)
    box.current?.focus()
  }

  // ---- Files
  const addFiles = async (list: Iterable<File>) => {
    for (const file of list) {
      if (files.length + uploading >= 10) return toast('Add up to 10 files at a time.', 'error')
      const form = new FormData()
      form.append('file', file)
      setUploading((count) => count + 1)
      await attempt(async () => {
        const saved = await api<FileInfo>('POST', '/files', form)
        setFiles((now) => [...now, saved])
      })
      setUploading((count) => count - 1)
    }
  }
  const removeFile = (file: FileInfo) => {
    setFiles((list) => list.filter((item) => item.id !== file.id))
    void api('DELETE', `/files/${file.id}`).catch(() => {})
  }

  const send = async () => {
    if (!ready || busy || uploading) return
    if (running) return toast('Ask AI is still working. Your message stays here until it finishes.')
    speech.current?.stop()
    // Leaving the page keeps the text but not attachments, so with those it stays here.
    if (!canAsk(files.length > 0 || skills.length > 0)) return
    setBusy(true)
    const message = { text: text.trim(), fileIds: files.map((file) => file.id), skillIds: skills.map((skill) => skill.id), mentions: mentionsIn(text, [...picked, ...accounts.filter((row) => !picked.some((item) => item.name === row.name))]) }
    // The text is only cleared once it has been accepted, so a failure never loses it.
    const sent = await attempt(async () => {
      if (chatId) return void (await api('POST', `/chats/${chatId}/messages`, message))
      const { id } = await api<{ id: string }>('POST', '/chats', { ...message, approval: mode, projectId, accountId: only })
      draft.set(draftKey, '')
      await refresh()
      go({ view: 'chat', id })
    })
    setBusy(false)
    if (!sent) return
    setText('')
    setFiles([])
    setSkills([])
    setPicked([])
  }
  const changeMode = (next: ApprovalMode) => {
    if (chatId) void attempt(() => api('PATCH', `/chats/${chatId}`, { approval: next }))
    else setLocalMode(next)
  }
  const dictate = () => {
    if (listening) return speech.current?.stop()
    if (!SpeechKind) return toast('Dictation does not work in this browser. Try Chrome or Edge.', 'error')
    const tool = new SpeechKind()
    speech.current = tool
    tool.lang = navigator.language
    tool.continuous = true
    tool.interimResults = false
    tool.onresult = (event) => {
      let heard = ''
      for (let i = event.resultIndex; i < event.results.length; i++) if (event.results[i]!.isFinal) heard += event.results[i]![0]!.transcript
      setTextState((now) => {
        const next = `${now}${now && !/\s$/.test(now) ? ' ' : ''}${heard.trim()}`
        draft.set(draftKey, next)
        return next
      })
    }
    tool.onerror = ({ error }) => { if (error !== 'aborted' && error !== 'no-speech') toast(error === 'not-allowed' ? 'Allow the microphone for this page to dictate.' : 'Dictation stopped working. Try again.', 'error') }
    tool.onend = () => setListening(false)
    tool.start()
    setListening(true)
  }

  const Mode = MODES[mode]
  return (
    <div className="composer-wrap">
      {options.length > 0 && (
        <div className="picker" id="picker" role="listbox" aria-label={found!.sign === '@' ? 'Bring in' : 'Skills'}>
          <div className="picker-label">{found!.sign === '/' ? 'Skills' : term ? 'Bring in' : 'Sub-accounts. Keep typing for contacts, deals and invoices.'}</div>
          {options.map((option, index) => (
            <button key={option.id} id={`pick-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === at} className="row" onPointerMove={() => setActive(index)} onPointerDown={(event) => event.preventDefault()} onClick={() => pick(option)}>
              {(() => { const Icon = found!.sign === '/' ? WandSparkles : MENTION_ICONS[(option as Mention).kind ?? 'account']; return <Icon size={16} aria-hidden="true" /> })()}
              <span className="row-text">{option.name}{'description' in option ? <small>{option.description}</small> : 'where' in option && <small>{({ contact: 'Contact', deal: 'Deal', invoice: 'Invoice' } as Record<string, string>)[(option as Mention).kind ?? '']}, {(option as Mention).where}</small>}</span>
            </button>
          ))}
        </div>
      )}
      <div className="composer" data-over={over || undefined}
        onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true) } }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => { event.preventDefault(); setOver(false); void addFiles(event.dataTransfer.files) }}
        onClick={(event) => { if (event.target === event.currentTarget) box.current?.focus() }}>
        {(files.length > 0 || skills.length > 0 || uploading > 0) && (
          <div className="attached">
            {skills.map((skill) => <span key={skill.id} className="tag"><WandSparkles size={14} aria-hidden="true" />{skill.name}<IconButton label={`Remove ${skill.name}`} icon={X} size={12} onClick={() => setSkills((list) => list.filter((item) => item.id !== skill.id))} /></span>)}
            {files.map((file) => (
              <span key={file.id} className="tag">{file.mime.startsWith('image/') ? <img src={`/api/files/${file.id}`} alt="" /> : <FileText size={14} aria-hidden="true" />}<span className="tag-name">{file.name}</span><IconButton label={`Remove ${file.name}`} icon={X} size={12} onClick={() => removeFile(file)} /></span>
            ))}
            {uploading > 0 && <span className="tag"><LoaderCircle size={14} className="spin" aria-hidden="true" />Adding file</span>}
          </div>
        )}
        <textarea ref={box} rows={2} value={text} readOnly={busy} aria-label="Message Ask AI" placeholder={status === 'waiting' ? 'Say what to change, or ask for something else instead' : only ? 'Ask anything about this sub-account, or type @ to bring in a contact, deal or invoice' : 'Ask anything, or type @ to bring in a client, contact, deal or invoice'}
          role="combobox" aria-expanded={options.length > 0} aria-controls="picker" aria-activedescendant={options.length ? `pick-${at}` : undefined}
          onChange={(event) => { setText(event.target.value); setCaret(event.target.selectionStart); setActive(0); if (closedAt >= event.target.value.length) setClosedAt(-1) }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onPaste={(event) => { if (event.clipboardData.files.length) { event.preventDefault(); void addFiles(event.clipboardData.files) } }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (options.length) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); return setActive((at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length) }
              if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); return pick(options[at]!) }
              if (event.key === 'Escape') { event.preventDefault(); return setClosedAt(found!.start) }
            }
            if ((event.ctrlKey || event.metaKey) && event.code === 'KeyU') { event.preventDefault(); chooser.current?.click() }
            if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send() }
          }} />
        <input ref={chooser} type="file" hidden multiple accept="image/png,image/jpeg,image/gif,image/webp,.pdf,.docx,.txt,.md,.csv,.json,.html,.xml,.log" onChange={(event) => { void addFiles([...event.target.files!]); event.target.value = '' }} />
        <div className="composer-bar">
          <AddMenu openFiles={() => chooser.current?.click()} chosen={skills} add={(skill) => setSkills((list) => [...list, skill])} />
          <Popover label="How should Ask AI actions be approved?" side="top" width={320} button={(props) => (
            <button type="button" className="mode" data-mode={mode} aria-label={`Approvals: ${Mode.name}`} title="How actions are approved" {...props}><Mode.icon size={16} aria-hidden="true" /><span>{Mode.name}</span></button>
          )}>
            {(close) => <>
              <p className="pop-title">How should Ask AI actions be approved?</p>
              {(Object.keys(MODES) as ApprovalMode[]).map((id) => <MenuItem key={id} icon={MODES[id].icon} note={MODES[id].note} checked={id === mode} warn={id === 'full'} onSelect={() => { changeMode(id); close() }}>{MODES[id].name}</MenuItem>)}
            </>}
          </Popover>
          <span className="grow" />
          <UsageMeter />
          <IconButton label={listening ? 'Stop dictating' : 'Dictate (uses your browser\'s speech service)'} icon={Mic} className={listening ? 'live' : ''} aria-pressed={listening} onClick={dictate} />
          {running
            ? <button type="button" className="round" aria-label="Stop" title="Stop" onClick={() => void attempt(() => api('POST', `/chats/${chatId}/stop`))}><Square size={14} fill="currentColor" aria-hidden="true" /></button>
            : ready || busy
              ? <button type="button" className="round" aria-label="Send" title="Send" disabled={busy || uploading > 0} onClick={() => void send()}>{busy ? <LoaderCircle size={18} className="spin" aria-hidden="true" /> : <ArrowUp size={18} aria-hidden="true" />}</button>
              : (
                <Popover label="Voice mode" kind="dialog" side="top" align="end" width={280} button={(props) => <button type="button" className="round" aria-label="Voice mode" title="Voice mode" {...props}><AudioLines size={18} aria-hidden="true" /></button>}>
                  {(close) => <div className="card-pop"><strong>Voice mode is not available yet</strong><p className="dim">You can speak your message with Dictate instead.</p><Button onClick={() => { close(); dictate() }} icon={Mic}>Dictate</Button></div>}
                </Popover>
              )}
        </div>
      </div>
    </div>
  )
}

function AddMenu({ openFiles, chosen, add }: { openFiles: () => void; chosen: Skill[]; add: (skill: Skill) => void }) {
  const { boot } = useStore()
  const [page, setPage] = useState<'main' | 'skills'>('main')
  const skills = boot.skills.filter((skill) => skill.active && !chosen.some((item) => item.id === skill.id))
  return (
    <Popover label="Add to message" side="top" width={264} button={(props) => <IconButton label="Add files, skills or connectors" icon={Plus} {...props} onClick={() => { setPage('main'); props.onClick() }} />}>
      {(close) => page === 'main' ? <>
        <MenuItem icon={Paperclip} hint="Ctrl U" onSelect={() => { close(); openFiles() }}>Add files or photos</MenuItem>
        <MenuItem icon={WandSparkles} hint="/" onSelect={() => setPage('skills')}>Use a skill</MenuItem>
        <MenuItem icon={Plug} onSelect={() => { close(); go({ view: 'connectors' }) }}>Connectors</MenuItem>
      </> : <>
        <p className="pop-title">Use a skill</p>
        {skills.map((skill) => <MenuItem key={skill.id} icon={WandSparkles} note={skill.description} onSelect={() => { add(skill); close() }}>{skill.name}</MenuItem>)}
        <MenuItem icon={Plus} onSelect={() => { close(); go({ view: 'skills' }) }}>{skills.length ? 'Manage skills' : 'Create a skill'}</MenuItem>
      </>}
    </Popover>
  )
}

function UsageMeter() {
  const { boot: { usage }, save } = useStore()
  const level = usage.percent >= 100 ? 'full' : usage.percent >= 80 ? 'high' : undefined
  return (
    <Popover label="Usage" kind="dialog" side="top" align="end" width={300} button={(props) => (
      <button type="button" className="meter" data-level={level} aria-label={`Usage: ${usage.percent}% of this month's limit`} title="Usage this month" {...props}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" pathLength="100" /><circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray={`${usage.percent} 100`} /></svg>{usage.percent}%
      </button>
    )}>
      {(close) => (
        <div className="card-pop">
          <strong>{usage.paused ? 'Paused: monthly limit reached' : usage.spent >= usage.limit ? 'Using extra usage' : 'Usage this month'}</strong>
          <div className="bar" data-level={level}><span style={{ width: `${usage.percent}%` }} /></div>
          <p className="dim small">About ${usage.spent.toFixed(2)} of ${usage.limit} used. Resets {new Date(usage.resetsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.</p>
          <div className="line"><span>Keep going past the limit</span><Switch label="Keep going past the limit" checked={usage.extraUsage} onChange={(extraUsage) => void save({ extraUsage })} /></div>
          <Button onClick={() => { close(); go({ view: 'settings', section: 'connection' }) }}>Change limit</Button>
        </div>
      )}
    </Popover>
  )
}
