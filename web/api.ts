import type { ChatEvent } from '../shared/types.ts'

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
    throw new Error('Ask AI is not running. Start it again, then retry.')
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null
  if (!response.ok || data === null) throw new Error(data?.error ?? 'Something went wrong. Try again.')
  return data
}

// One live connection per window. It carries list changes, plus the open chat.
type Live = { type: 'changed' } | { type: 'online'; online: boolean } | { type: 'chat'; event: ChatEvent }
const listeners = new Set<(event: Live) => void>()
const tell = (event: Live) => listeners.forEach((listener) => listener(event))
let source: EventSource | undefined
let openChat: string | undefined

export function onLive(listener: (event: Live) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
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
  source.onerror = () => tell({ type: 'online', online: false })
  source.addEventListener('changed', () => tell({ type: 'changed' }))
  source.addEventListener('chat', (message) => tell({ type: 'chat', event: JSON.parse(message.data) as ChatEvent }))
}
