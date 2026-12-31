// Sign-in for a copy of the app that is online. On your own computer there is none, because only that computer can connect.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { UserError } from './ai.ts'
import { one, run } from './db.ts'

/** Answering other computers and asking for the password are one switch, so the app can never be online without a sign-in. */
export const hosted = process.env.ASK_AI_HOSTED === '1'

const DAY = 86_400_000
const KEEP_DAYS = 30, SHORTEST = 12, TRIES = 10, WAIT = 15 * 60_000
const password = () => (process.env.ASK_AI_PASSWORD ?? '').trim()
/** Without a good password the app stays locked for everyone. */
export const hasPassword = () => password().length >= SHORTEST

// Only a mark made with the password is stored. A copy of the database lets nobody in, and changing the password signs everyone out.
const mark = (token: string) => createHmac('sha256', password()).update(token).digest('hex')
const digest = (text: string) => createHash('sha256').update(text).digest()

export function signedIn(c: Context): boolean {
  const token = getCookie(c, 'ask-ai', 'host')
  return !!token && hasPassword() && !!one('SELECT id FROM sessions WHERE id = ? AND expires_at > ?', mark(token), Date.now())
}

const wrong = new Map<string, { count: number; until: number }>()
export function signIn(c: Context, given: string) {
  if (!hasPassword()) throw new UserError('This copy has no password yet.', 503)
  const now = Date.now()
  for (const [who, { until }] of wrong) if (until < now) wrong.delete(who)
  // Railway sets this header itself, so a visitor cannot fake it.
  const who = c.req.header('x-real-ip') ?? ''
  const tries = wrong.get(who) ?? { count: 0, until: now + WAIT }
  if (tries.count >= TRIES) throw new UserError('Too many wrong passwords. Wait 15 minutes, then try again.', 429)
  if (!timingSafeEqual(digest(given.trim()), digest(password()))) {
    wrong.set(who, { ...tries, count: tries.count + 1 })
    throw new UserError('That password is not right.', 403)
  }
  wrong.delete(who)
  const token = randomBytes(32).toString('base64url')
  run('DELETE FROM sessions WHERE expires_at < ?', now)
  run('INSERT INTO sessions (id, expires_at) VALUES (?, ?)', mark(token), now + KEEP_DAYS * DAY)
  setCookie(c, 'ask-ai', token, { prefix: 'host', path: '/', secure: true, httpOnly: true, sameSite: 'Strict', maxAge: KEEP_DAYS * 86_400 })
}
export function signOut(c: Context) {
  const token = getCookie(c, 'ask-ai', 'host')
  if (token) run('DELETE FROM sessions WHERE id = ?', mark(token))
  deleteCookie(c, 'ask-ai', { prefix: 'host', path: '/', secure: true })
}
