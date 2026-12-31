import type { ChatEvent } from '../shared/types.ts'

/** What a copy that is online needs first: the password, or to be given one. */
export type SignInStep = 'password' | 'setup'
class SignInError extends Error {}

export async function api<T = { ok: true }>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const form = body instanceof FormData
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { 'x-ask-ai': '1', ...(body !== undefined && !form && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: form ? body : JSON.stringify(body) }),
    })
  } catch {
    throw new Error('Ask AI cannot be reached. Make sure it is running, then try again.')
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: string; signIn?: SignInStep }) | null
  if (response.status === 401 && data?.signIn) {
    tell({ type: 'sign-in', step: data.signIn })
    throw new SignInError(data.error)
  }
  if (!response.ok || data === null) throw new Error(data?.error ?? 'Something went wrong. Try again.')
  return data
}

// One live connection per window. It carries list changes, plus the open chat.
type Live = { type: 'changed' } | { type: 'sign-in'; step: SignInStep } | { type: 'online'; online: boolean } | { type: 'chat'; event: ChatEvent }
const listeners = new Set<(event: Live) => void>()
const tell = (event: Live) => listeners.forEach((listener) => listener(event))
let source: EventSource | undefined
let openChat: string | undefined

export function onLive(listener: (event: Live) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
function comeBack(lost: EventSource) {
  setTimeout(async () => {
    if (source !== lost) return
    try {
      await api('GET', '/session')
    } catch (error) {
      // After signing in, the page connects again.
      return error instanceof SignInError ? undefined : comeBack(lost)
    }
    if (source === lost) connect(openChat)
  }, 3000)
}
export function connect(chatId?: string) {
  if (source && openChat === chatId && source.readyState !== EventSource.CLOSED) return
  source?.close()
  openChat = chatId
  source = new EventSource(`/api/events${chatId ? `?chat=${encodeURIComponent(chatId)}` : ''}`)
  source.onopen = () => {
    tell({ type: 'online', online: true })
    tell({ type: 'changed' })
  }
  const mine = source
  source.onerror = () => {
    tell({ type: 'online', online: false })
    // The browser retries by itself unless it got an answer that was not a live connection, as while a host restarts the app.
    if (mine.readyState === EventSource.CLOSED) comeBack(mine)
  }
  source.addEventListener('changed', () => tell({ type: 'changed' }))
  source.addEventListener('chat', (message) => tell({ type: 'chat', event: JSON.parse(message.data) as ChatEvent }))
}
