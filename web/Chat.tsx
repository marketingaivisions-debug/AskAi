import { ArrowDown, Ban, Building2, Check, ChevronRight, CircleAlert, Clock, Download, ExternalLink, FileSpreadsheet, FileText, Folder, Handshake, LoaderCircle, PanelRight, Receipt, User, WandSparkles, X, type LucideIcon } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { BlockView, ChatView, Mention, MessageView, Question, Source, StepView } from '../shared/types.ts'
import { api, onLive } from './api.ts'
import { Composer } from './Composer.tsx'
import { CopyButton, Text } from './Reply.tsx'
import { ConnectAccount } from './sections/GoHighLevel.tsx'
import { ChatMenu, Link } from './Shell.tsx'
import { go, homeDraft, useAccount, useStore } from './store.tsx'
import { Button, Chips, Dialog, IconButton } from './ui.tsx'
import { PickAccount } from './Workspace.tsx'

export const MENTION_ICONS: Record<NonNullable<Mention['kind']> | 'account', LucideIcon> = { account: Building2, contact: User, deal: Handshake, invoice: Receipt }

export function Notices() {
  const { boot } = useStore()
  if (!boot.ai.connected) return <div className="notice-bar"><span>Add your AI API key to start chatting.</span><Button look="primary" onClick={() => go({ view: 'settings', section: 'connection' })}>Add key</Button></div>
  if (boot.usage.paused) return <div className="notice-bar" data-kind="warn"><span>Ask AI is paused until {new Date(boot.usage.resetsAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })} because this month's limit is used up.</span><Button onClick={() => go({ view: 'settings', section: 'connection' })}>Change limit</Button></div>
  return null
}

export function Home() {
  const { boot } = useStore()
  const account = useAccount()
  const first = boot.settings.name.trim().split(/\s+/)[0]
  return (
    <div className="home">
      <h1>{first ? `What's on your mind, ${first}?` : "What's on your mind?"}</h1>
      {!account && <PickAccount />}
      <Notices />
      {account?.name && <ConnectAccount id={account.id} name={account.name} />}
      <Composer key={account?.id} draftKey={homeDraft()} />
      <p className="fine">Ask AI can make mistakes. Check important info.</p>
    </div>
  )
}

export function ChatPage({ id }: { id: string }) {
  const { boot, attempt } = useStore()
  const account = useAccount()
  const [chat, setChat] = useState<ChatView | null>(null)
  const [activity, setActivity] = useState('')
  const [work, setWork] = useState(false)
  const [away, setAway] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const summary = boot.chats.find((item) => item.id === id)

  useEffect(() => onLive((event) => {
    if (event.type !== 'chat') return
    if (event.event.type === 'view' && event.event.chat.id === id) {
      setChat(event.event.chat)
      setActivity('')
    }
    if (event.event.type === 'delta') { const { text } = event.event; setChat((now) => now && { ...now, live: now.live + text }) }
    if (event.event.type === 'activity') setActivity(event.event.label)
  }), [id])
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.code === 'Period') { event.preventDefault(); setWork((value) => !value) }
    }
    addEventListener('keydown', keys)
    return () => removeEventListener('keydown', keys)
  }, [])
  const toEnd = () => scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  // Stays at the newest message while text arrives, and when a panel or the message box changes size.
  const thread = useRef<HTMLDivElement>(null)
  const exists = !!summary
  useLayoutEffect(() => {
    if (!exists) return
    const watch = new ResizeObserver(() => { if (stick.current) toEnd() })
    watch.observe(thread.current!)
    watch.observe(scroller.current!)
    return () => watch.disconnect()
  }, [exists])

  if (!summary) return <div className="blank"><h1>This chat no longer exists</h1><Button onClick={() => go({ view: 'home' })}>Start a new chat</Button></div>
  const project = boot.projects.find((item) => item.id === summary.projectId)
  const place = !account && boot.accounts.find((row) => row.id === summary.accountId)
  const waiting = chat?.status === 'waiting' ? chat.messages.at(-1)?.blocks?.filter((block): block is StepView => block.type === 'step' && block.state === 'waiting') ?? [] : []
  const steps = chat?.messages.flatMap((message) => message.blocks ?? []).filter((block): block is StepView => block.type === 'step') ?? []
  const keyProblem = !!chat?.error?.includes('AI connection')
  return (
    <div className="chat-page">
      <div className="chat">
        <header className="chat-head">
          <h1>{summary.title}</h1>
          {place && <Link to={{ view: 'home', account: place.id }} className="tag" label={`Works only in ${place.name}`}><Building2 size={14} aria-hidden="true" /><span className="tag-name">{place.name}</span></Link>}
          {project && <Link to={{ view: 'project', id: project.id }} className="tag"><Folder size={14} aria-hidden="true" />{project.name}</Link>}
          <span className="grow" />
          <IconButton label="Work panel (Ctrl+.)" icon={PanelRight} aria-pressed={work} onClick={() => setWork((value) => !value)} />
          <ChatMenu chat={summary} />
        </header>
        <div className="scroller" ref={scroller} onScroll={(event) => {
          const node = event.currentTarget
          stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60
          setAway(!stick.current)
        }}>
          <div className="thread" ref={thread} aria-busy={chat?.status === 'running'}>
            {chat?.messages.map((message, index) => <Message key={message.id} message={message} held={chat.status === 'waiting'} finished={index < chat.messages.length - 1 || chat.status === 'idle'} showSteps={boot.settings.showSteps} />)}
            {chat?.live && <div className="reply"><Text live>{chat.live}</Text></div>}
            {chat?.status === 'running' && <p className="activity" role="status"><LoaderCircle size={16} className="spin" aria-hidden="true" />{activity || 'Working'}</p>}
            {waiting.length > 0 && <Waiting key={waiting.map((step) => step.id).join()} chatId={id} steps={waiting} />}
            {chat?.error && (
              <div className="problem" role="alert"><CircleAlert size={18} aria-hidden="true" /><span>{chat.error}</span>
                {keyProblem && <Button onClick={() => go({ view: 'settings', section: 'connection' })}>AI connection</Button>}
                <Button onClick={() => void attempt(() => api('POST', `/chats/${id}/retry`))}>Try again</Button>
              </div>
            )}
          </div>
        </div>
        <div className="dock">
          {away && <button type="button" className="to-end" onClick={() => { stick.current = true; toEnd() }}><ArrowDown size={16} aria-hidden="true" />Latest</button>}
          <Notices />
          <Composer key={id} chatId={id} draftKey={id} status={chat?.status ?? summary.status} approval={summary.approval} />
          <p className="fine">Ask AI can make mistakes. Check important info.</p>
        </div>
      </div>
      {work && (
        <aside className="work" aria-label="Work panel">
          <header className="side-head"><h2>Work</h2><IconButton label="Close Work panel" icon={X} onClick={() => setWork(false)} /></header>
          <h3>Files</h3>
          {steps.filter((step) => step.file).map((step) => <FileCard key={step.id} file={step.file!} />)}
          {!steps.some((step) => step.file) && <p className="dim">Files Ask AI makes in this chat show here.</p>}
          {steps.some((step) => step.sources?.length) && <><h3>Sources</h3><Sources list={steps.flatMap((step) => step.sources ?? [])} full /></>}
          <h3>Steps</h3>
          {steps.map((step) => <Step key={step.id} step={step} held={chat?.status === 'waiting'} />)}
          {!steps.length && <p className="dim">Each thing Ask AI looks up or changes in this chat shows here.</p>}
        </aside>
      )}
    </div>
  )
}

const Message = memo(function Message({ message, held, finished, showSteps }: { message: MessageView; held: boolean; finished: boolean; showSteps: boolean }) {
  if (message.role === 'user') {
    return (
      <div className="mine">
        {(message.files?.length || message.skills?.length || message.mentions?.length) ? (
          <div className="attached">
            {message.mentions?.map((item) => { const Icon = MENTION_ICONS[item.kind ?? 'account']; return <span key={item.id} className="tag" title={item.where}><Icon size={14} aria-hidden="true" /><span className="tag-name">{item.name}</span></span> })}
            {message.skills?.map((name) => <span key={name} className="tag"><WandSparkles size={14} aria-hidden="true" />{name}</span>)}
            {message.files?.map((file) => <a key={file.id} className="tag" href={`/api/files/${file.id}`} target="_blank" rel="noreferrer">{file.mime.startsWith('image/') ? <img src={`/api/files/${file.id}`} alt="" /> : <FileText size={14} aria-hidden="true" />}<span className="tag-name">{file.name}</span></a>)}
          </div>
        ) : null}
        {message.text && <div className="bubble">{message.text}</div>}
      </div>
    )
  }
  const blocks = (message.blocks ?? []).filter((block) => block.type === 'text' || (block.state !== 'waiting' && (showSteps || block.state === 'failed' || block.state === 'declined' || block.file || block.sources?.length)))
  const groups: BlockView[][] = []
  for (const block of blocks) {
    const last = groups.at(-1)
    if (last && last[0]!.type === 'step' && block.type === 'step') last.push(block)
    else groups.push([block])
  }
  const words = blocks.filter((block) => block.type === 'text').map((block) => block.text).join('\n\n')
  if (!groups.length) return null
  return (
    <div className="reply">
      {groups.map((group, index) => group[0]!.type === 'text' ? <Text key={index} scope={`${message.id}.${index}`}>{group[0]!.text}</Text> : (
        <div key={index} className="steps">
          {group.map((block) => block.type === 'step' && (
            <div key={block.id}>
              {(showSteps || !(block.file || block.sources?.length)) && <Step step={block} held={held} />}
              {block.sources && block.sources.length > 0 && <Sources list={block.sources} />}
              {block.suggestions && <iframe className="suggestions" title="Google search suggestions" sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={`<base target="_blank"><style>body{margin:0}</style>${block.suggestions}`} />}
              {block.file && <FileCard file={block.file} />}
            </div>
          ))}
        </div>
      ))}
      {words && finished && <CopyButton text={words} label="Copy reply" className="copy" />}
    </div>
  )
})
const siteOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' } }
/** The pages an answer came from. Only web addresses become links. */
function Sources({ list, full }: { list: Source[]; full?: boolean }) {
  const pages = [...new Map(list.filter((item) => /^https?:\/\//i.test(item.url)).map((item) => [item.url, item])).values()]
  return <ul className="sources" data-full={full || undefined}>{(full ? pages : pages.slice(0, 5)).map((item) => {
    const site = item.title && item.url.includes('grounding-api-redirect') ? item.title : siteOf(item.url)
    return <li key={item.url}><a href={item.url} target="_blank" rel="noopener noreferrer" title={item.title}><ExternalLink size={12} aria-hidden="true" /><span>{full ? item.title || site : site}</span></a></li>
  })}</ul>
}

function Details({ rows, long }: { rows: [string, string][]; long?: boolean }) {
  return <dl className="details" data-long={long || undefined}>{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
}
const STATES: Record<StepView['state'], { icon: ReactNode; name: string }> = {
  running: { icon: <LoaderCircle size={16} className="spin" />, name: 'Working' },
  waiting: { icon: <Clock size={16} />, name: 'Waiting for you' },
  done: { icon: <Check size={16} />, name: 'Done' },
  failed: { icon: <CircleAlert size={16} />, name: 'Did not work' },
  declined: { icon: <Ban size={16} />, name: 'Declined' },
}
function Step({ step, held }: { step: StepView; held: boolean }) {
  // While something in the same reply waits for an answer, the rest waits with it.
  const state = step.state === 'running' && held ? STATES.waiting : STATES[step.state]
  const line = <><span className="step-icon" role="img" aria-label={state.name} title={state.name}>{state.icon}</span><span className="step-label">{step.label}</span>{step.result && <span className="dim step-result">{step.result}</span>}</>
  const given = step.answers && step.questions?.map(({ question }, index): [string, string] => [question, step.answers![index] || 'Left open'])
  const rows = given ?? step.details
  if (!rows.length) return <div className="step" data-state={step.state}>{line}</div>
  return <details className="step-more" open={!!given || undefined}><summary className="step" data-state={step.state}>{line}<ChevronRight size={14} aria-hidden="true" className="chevron" /></summary><Details rows={rows} long={!!given} /></details>
}

type Answers = Record<string, 'approve' | 'decline' | string[]>
/** Everything a reply waits for: questions first, then actions. It goes on once all of it has an answer. */
function Waiting({ chatId, steps }: { chatId: string; steps: StepView[] }) {
  const { attempt } = useStore()
  const [answers, setAnswers] = useState<Answers>({})
  const [busy, setBusy] = useState(false)
  const answer = async (change: Answers) => {
    const next = { ...answers, ...change }
    setAnswers(next)
    if (!steps.every((step) => next[step.id])) return
    setBusy(true)
    if (!(await attempt(() => api('POST', `/chats/${chatId}/decide`, { answers: next })))) setAnswers({})
    setBusy(false)
  }
  const actions = steps.filter((step) => !step.questions)
  return <>
    {steps.filter((step) => step.questions).map((step) => <Questions key={step.id} list={step.questions!} given={!!answers[step.id]} busy={busy} send={(value) => void answer({ [step.id]: value })} />)}
    {actions.length > 0 && <Approval steps={actions} answers={answers} busy={busy} answer={(change) => void answer(change)} />}
  </>
}

function Questions({ list, given, busy, send }: { list: Question[]; given: boolean; busy: boolean; send: (answers: string[] | 'decline') => void }) {
  const [chosen, setChosen] = useState<string[][]>(() => list.map(() => []))
  const [own, setOwn] = useState<string[]>(() => list.map(() => ''))
  const answers = list.map((_, index) => [...chosen[index]!, own[index]!.trim()].filter(Boolean).join(', '))
  const pick = (index: number, option: string) => {
    const now = chosen[index]!
    const next = now.includes(option) ? now.filter((item) => item !== option) : list[index]!.multiple ? [...now, option] : [option]
    setChosen(chosen.map((item, at) => (at === index ? next : item)))
  }
  if (given) return <p className="activity" role="status"><Check size={16} aria-hidden="true" />Your answers are ready. Approve or decline the rest to go on.</p>
  return (
    <form className="approval questions" aria-label="Questions from Ask AI" onSubmit={(event) => { event.preventDefault(); if (answers.some(Boolean)) send(answers) }}>
      <h2>{list.length > 1 ? `Ask AI has ${list.length} questions` : 'Ask AI has a question'}</h2>
      {list.map((item, index) => (
        <fieldset key={index} className="ask">
          <legend>{item.question}{item.multiple && <span className="dim small"> Pick any that fit</span>}</legend>
          {item.options && item.options.length > 0 && <div className="chips">{item.options.map((option) => <button key={option} type="button" className="chip" aria-pressed={chosen[index]!.includes(option)} onClick={() => pick(index, option)}>{option}</button>)}</div>}
          <input value={own[index]} maxLength={2000} aria-label={item.options?.length ? `Another answer to: ${item.question}` : item.question} placeholder={item.options?.length ? 'Or write your own answer' : 'Your answer'} onChange={(event) => setOwn(own.map((text, at) => (at === index ? event.target.value : text)))} />
        </fieldset>
      ))}
      <footer>
        <span className="dim small">Leave one empty and Ask AI picks something sensible.</span>
        <Button disabled={busy} onClick={() => send('decline')}>Skip</Button>
        <Button type="submit" look="primary" disabled={busy || !answers.some(Boolean)}>Send answers</Button>
      </footer>
    </form>
  )
}

function Approval({ steps, answers, busy, answer }: { steps: StepView[]; answers: Answers; busy: boolean; answer: (change: Answers) => void }) {
  const several = steps.length > 1
  const all = (value: 'approve' | 'decline') => answer(Object.fromEntries(steps.map((step) => [step.id, value])))
  return (
    <section className="approval" aria-label="Approval needed" data-risk={steps.some((step) => step.risk === 'sensitive') ? 'sensitive' : undefined}>
      <h2>{several ? `Ask AI wants to do ${steps.length} things` : 'Ask AI needs your approval'}</h2>
      {steps.map((step) => (
        <div key={step.id} className="ask">
          <div className="ask-head"><strong>{step.label}</strong>
            {several && <span className="pair" role="group" aria-label={step.label}>
              <Button aria-pressed={answers[step.id] === 'decline'} disabled={busy} onClick={() => answer({ [step.id]: 'decline' })}>Decline</Button>
              <Button aria-pressed={answers[step.id] === 'approve'} disabled={busy} onClick={() => answer({ [step.id]: 'approve' })}>Approve</Button>
            </span>}
          </div>
          {step.details.length > 0 && <Details rows={step.details} />}
        </div>
      ))}
      <footer>
        <span className="dim small">{steps.some((step) => step.always === 'told') ? 'Ask AI always asks before it does this.' : steps.some((step) => step.always) ? 'This reaches several people, so it always asks first.' : several ? 'Nothing runs until each one has an answer.' : 'Nothing has changed yet.'}</span>
        <Button look="quiet" disabled={busy} onClick={() => document.querySelector<HTMLTextAreaElement>('.dock textarea')?.focus()}>Change it</Button>
        <Button disabled={busy} onClick={() => all('decline')}>{several ? 'Decline all' : 'Decline'}</Button>
        <Button look="primary" disabled={busy} onClick={() => all('approve')}>{several ? 'Approve all' : 'Approve'}</Button>
      </footer>
    </section>
  )
}

const isPicture = (file: { name: string; mime?: string }) => file.mime?.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(file.name)
export function FileCard({ file }: { file: { id: string; name: string } }) {
  const [open, setOpen] = useState(false)
  const Icon = /\.(xlsx|csv)$/i.test(file.name) ? FileSpreadsheet : FileText
  return <>
    {isPicture(file)
      ? <button type="button" className="made-picture" aria-label={`Open ${file.name}`} onClick={() => setOpen(true)}><img src={`/api/files/${file.id}`} alt={file.name} loading="lazy" /></button>
      : <button type="button" className="file-card" onClick={() => setOpen(true)}><Icon size={18} aria-hidden="true" /><span className="row-text">{file.name}</span><span className="dim small">Open</span></button>}
    {open && <FileDialog file={file} close={() => setOpen(false)} />}
  </>
}
interface SheetView { name: string; columns: string[]; rows: (string | number | null)[][] }
function Sheets({ sheets }: { sheets: SheetView[] }) {
  const [at, setAt] = useState('0')
  const sheet = sheets[Number(at)]!
  const shown = sheet.rows.slice(0, 200)
  return <>
    {sheets.length > 1 && <Chips label="Sheet" value={at} onChange={setAt} options={sheets.map((item, index) => ({ id: String(index), name: item.name }))} />}
    <div className="table-wrap sheet"><table><thead><tr>{sheet.columns.map((name, index) => <th key={index} scope="col" className={typeof sheet.rows[0]?.[index] === 'number' ? 'number' : undefined}>{name}</th>)}</tr></thead>
      <tbody>{shown.map((row, index) => <tr key={index}>{sheet.columns.map((_, cell) => <td key={cell} className={typeof row[cell] === 'number' ? 'number' : undefined}>{typeof row[cell] === 'number' ? row[cell].toLocaleString('en-US') : row[cell]}</td>)}</tr>)}</tbody></table></div>
    {sheet.rows.length > shown.length && <p className="dim small">Showing the first {shown.length} of {sheet.rows.length} rows. Download the file for all of them.</p>}
  </>
}
export function FileDialog({ file, close }: { file: { id: string; name: string; mime?: string }; close: () => void }) {
  const [text, setText] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  const picture = isPicture(file)
  const office = /\.(docx|xlsx)$/i.exec(file.name)?.[1]?.toLowerCase()
  useEffect(() => {
    if (picture) return
    fetch(`/api/files/${file.id}${office ? '?preview=1' : ''}`).then(async (response) => (response.ok ? setText(await response.text()) : setProblem('This file was deleted.'))).catch(() => setProblem('Could not open this file.'))
  }, [file.id, picture, office])
  const inside = () => {
    if (picture) return <img src={`/api/files/${file.id}`} alt={file.name} />
    if (problem) return <p className="dim">{problem}</p>
    if (text === null) return null
    if (office && !text) return <p className="dim">There is no preview for this file. Download it to open it.</p>
    if (office === 'xlsx') return <Sheets sheets={JSON.parse(text) as SheetView[]} />
    return office === 'docx' || /\.md$/i.test(file.name) ? <Text>{text}</Text> : <pre>{text}</pre>
  }
  return (
    <Dialog title={file.name} onClose={close} wide>
      <div className="file-view">{inside()}</div>
      {!problem && <footer><a className="btn" data-look="primary" href={`/api/files/${file.id}?download=1`} download={file.name}><Download size={16} aria-hidden="true" />Download</a></footer>}
    </Dialog>
  )
}
