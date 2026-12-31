import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Boot, Settings } from '../shared/types.ts'
import { api, onLive, type SignInStep } from './api.ts'
import { applyLook } from './look.ts'
import { SignIn } from './SignIn.tsx'
import { Button, Dialog, Field } from './ui.tsx'

// ---- Address: /?view=projects, /?view=chat&id=..., /?view=settings&section=memory
// With account=... the page works in that one sub-account. It is part of the address, so each tab keeps its own and a link can open it.
export interface Route { view: string; id?: string; section?: string; account?: string }
const accountNow = () => new URLSearchParams(location.search).get('account') ?? ''
const subscribe = (listener: () => void) => {
  window.addEventListener('popstate', listener)
  return () => window.removeEventListener('popstate', listener)
}
/** Stays in the same sub-account, unless the route names another one, or '' for the whole agency. */
export function href({ view, id, section, account = accountNow() }: Route) {
  const params = new URLSearchParams(Object.entries({ view: view === 'home' ? '' : view, id, section, account }).filter((entry): entry is [string, string] => !!entry[1]))
  return params.size ? `/?${params}` : '/'
}
export function go(route: Route, instead = false) {
  if (href(route) !== location.pathname + location.search) history[instead ? 'replaceState' : 'pushState'](null, '', href(route))
  window.dispatchEvent(new PopStateEvent('popstate'))
}
export function useRoute(): Route {
  const search = useSyncExternalStore(subscribe, () => location.search)
  return useMemo(() => {
    const params = new URLSearchParams(search)
    return { view: params.get('view') ?? 'home', id: params.get('id') ?? undefined, section: params.get('section') ?? undefined, account: params.get('account') || undefined }
  }, [search])
}

// ---- Shared state
interface Question { title: string; body?: string; action: string; danger?: boolean; input?: { label: string; value: string }; answer: (value: string | null) => void }
interface Store {
  boot: Boot
  online: boolean
  /** Goes up whenever something on the server changed. */
  version: number
  refresh: () => Promise<void>
  save: (change: Partial<Settings>) => Promise<void>
  toast: (text: string, kind?: 'info' | 'error') => void
  /** Runs work and shows any problem to the person. Resolves to whether it succeeded. */
  attempt: (work: () => Promise<unknown>, done?: string) => Promise<boolean>
  /** Whether the AI can be asked now. If not, says why and opens the page that fixes it, unless `stay` is set. */
  canAsk: (stay?: boolean) => boolean
  confirm: (question: { title: string; body: string; action: string; danger?: boolean }) => Promise<boolean>
  askText: (question: { title: string; label: string; value: string; action: string }) => Promise<string | null>
}
const Context = createContext<Store | null>(null)
export function useStore(): Store {
  const store = useContext(Context)
  if (!store) throw new Error('useStore needs the StoreProvider')
  return store
}

/** The sub-account this page works in, or null for the whole agency. It has no name when it cannot be opened. */
export function useAccount(): { id: string; name?: string } | null {
  const { boot } = useStore()
  const { account } = useRoute()
  return account ? { id: account, name: boot.accounts.find((row) => row.id === account)?.name } : null
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [boot, setBoot] = useState<Boot | null>(null)
  const [problem, setProblem] = useState('')
  const [signIn, setSignIn] = useState<SignInStep | null>(null)
  const [online, setOnline] = useState(true)
  const [version, setVersion] = useState(0)
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'info' | 'error' }[]>([])
  const [question, setQuestion] = useState<Question | null>(null)
  const latest = useRef(0)

  const refresh = useCallback(async () => {
    const turn = ++latest.current
    try {
      const next = await api<Boot>('GET', '/boot')
      // A slow answer must not replace a newer one.
      if (turn === latest.current) setBoot(next)
      setProblem('')
      setSignIn(null)
    } catch (error) {
      setProblem((error as Error).message)
    }
  }, [])
  const toast = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    const id = Date.now() + Math.random()
    setToasts((list) => [...list.slice(-2), { id, text, kind }])
    setTimeout(() => setToasts((list) => list.filter((item) => item.id !== id)), kind === 'error' ? 8000 : 3500)
  }, [])
  const attempt = useCallback(async (work: () => Promise<unknown>, done?: string) => {
    try {
      await work()
      if (done) toast(done)
      return true
    } catch (error) {
      toast((error as Error).message, 'error')
      return false
    }
  }, [toast])
  const save = useCallback(async (change: Partial<Settings>) => {
    setBoot((now) => now && { ...now, settings: { ...now.settings, ...change } })
    if (!(await attempt(() => api('PATCH', '/settings', change)))) await refresh()
  }, [attempt, refresh])
  const canAsk = useCallback((stay = false) => {
    if (!boot || (boot.ai.connected && !boot.usage.paused)) return true
    toast(boot.ai.connected ? 'Ask AI is paused because this month\'s limit is used up. You can raise it in Settings, under AI connection.' : 'Connect your API key first, in Settings under AI connection. Nothing you wrote is lost.')
    if (!stay) go({ view: 'settings', section: 'connection' })
    return false
  }, [boot, toast])
  const confirm = useCallback((input: { title: string; body: string; action: string; danger?: boolean }) =>
    new Promise<boolean>((resolve) => setQuestion({ ...input, answer: (value) => resolve(value !== null) })), [])
  const askText = useCallback(({ label, value, ...rest }: { title: string; label: string; value: string; action: string }) =>
    new Promise<string | null>((resolve) => setQuestion({ ...rest, input: { label, value }, answer: resolve })), [])

  useEffect(() => {
    void refresh()
    return onLive((event) => {
      if (event.type === 'online') setOnline(event.online)
      if (event.type === 'sign-in') setSignIn(event.step)
      if (event.type === 'changed') {
        setVersion((value) => value + 1)
        void refresh()
      }
    })
  }, [refresh])
  useEffect(() => (boot ? applyLook(boot.settings) : undefined), [boot?.settings])

  const store = useMemo(() => boot && { boot, online, version, refresh, save, toast, attempt, canAsk, confirm, askText }, [boot, online, version, refresh, save, toast, attempt, canAsk, confirm, askText])
  if (signIn) return <SignIn step={signIn} done={refresh} />
  if (!store) {
    return problem ? <div className="blank"><p>{problem}</p><Button onClick={() => void refresh()}>Try again</Button></div> : <div className="blank" aria-busy="true" />
  }
  const settle = (value: string | null) => {
    question?.answer(value)
    setQuestion(null)
  }
  return (
    <Context value={store}>
      {children}
      {question && <QuestionDialog question={question} settle={settle} />}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((item) => <div key={item.id} className="toast" data-kind={item.kind}>{item.text}</div>)}
      </div>
    </Context>
  )
}
function QuestionDialog({ question, settle }: { question: Question; settle: (value: string | null) => void }) {
  const [text, setText] = useState(question.input?.value ?? '')
  const ready = !question.input || !!text.trim()
  return (
    <Dialog title={question.title} onClose={() => settle(null)}>
      <form onSubmit={(event) => { event.preventDefault(); if (ready) settle(text.trim()) }}>
        {question.body && <p className="dim">{question.body}</p>}
        {question.input && <Field label={question.input.label}><input autoFocus maxLength={120} value={text} onChange={(event) => setText(event.target.value)} /></Field>}
        <footer>
          <Button type="button" onClick={() => settle(null)}>Cancel</Button>
          <Button type="submit" look={question.danger ? 'danger' : 'primary'} disabled={!ready} autoFocus={!question.input}>{question.action}</Button>
        </footer>
      </form>
    </Dialog>
  )
}

/** Loads something and keeps it fresh while the page is open. */
export function useData<T>(path: string): { data: T | null; error: string; reload: () => Promise<void> } {
  const { version } = useStore()
  const [state, setState] = useState<{ path: string; data: T | null; error: string }>({ path, data: null, error: '' })
  const wanted = useRef(path)
  wanted.current = path
  const reload = useCallback(async () => {
    try {
      const data = await api<T>('GET', path)
      if (wanted.current === path) setState({ path, data, error: '' })
    } catch (error) {
      if (wanted.current === path) setState((now) => ({ path, data: now.path === path ? now.data : null, error: (error as Error).message }))
    }
  }, [path])
  useEffect(() => void reload(), [reload, version])
  return { data: state.path === path ? state.data : null, error: state.error, reload }
}

// ---- Unsent text survives moving around and reloading.
export const draft = {
  get: (key: string) => sessionStorage.getItem(`draft:${key}`) ?? '',
  set: (key: string, text: string) => (text ? sessionStorage.setItem(`draft:${key}`, text) : sessionStorage.removeItem(`draft:${key}`)),
}
/** Each sub-account has a message box of its own, so words for one client never end up with another. */
export const homeDraft = () => (accountNow() ? `home:${accountNow()}` : 'home')
/** Opens a new chat with the message box already filled in. */
export function startWith(prompt: string) {
  draft.set(homeDraft(), prompt)
  go({ view: 'home' })
}
