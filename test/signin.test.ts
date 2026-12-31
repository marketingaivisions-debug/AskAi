// A copy that is online: nothing private without the password, and locked for everyone until there is one.
import './setup.ts'
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

process.env.ASK_AI_HOSTED = '1'
const PASSWORD = 'made up for these tests', HOST = 'ask-ai.example.com'
const { app } = await import('../server/app.ts')
const { all, run } = await import('../server/db.ts')

let visitor = 0
const call = (method: string, path: string, { cookie = '', value, headers = {} }: { cookie?: string; value?: unknown; headers?: Record<string, string> } = {}) =>
  app.request(`https://${HOST}${path}`, { method, headers: { host: HOST, origin: `https://${HOST}`, 'content-type': 'application/json', 'x-ask-ai': '1', 'x-real-ip': `198.51.100.${visitor}`, ...(cookie && { cookie }), ...headers }, ...(value !== undefined && { body: JSON.stringify(value) }) })
const signIn = async (password = PASSWORD) => {
  const response = await call('POST', '/api/session', { value: { password } })
  return { response, set: response.headers.get('set-cookie') ?? '', cookie: (response.headers.get('set-cookie') ?? '').split(';')[0]! }
}
beforeEach(() => {
  visitor++
  process.env.ASK_AI_PASSWORD = PASSWORD
})

test('every address of the app needs a sign-in, except signing in and the health check', async () => {
  const routes = app.routes.filter((route) => route.method !== 'ALL' && route.path.startsWith('/api/'))
  assert.ok(routes.length > 40)
  for (const { method, path } of routes) {
    const open = ['GET /api/health', 'POST /api/session'].includes(`${method} ${path}`)
    const response = await call(method, path.replace(/:\w+/g, 'x'), method === 'GET' ? {} : { value: {} })
    assert.equal(response.status === 401, !open, `${method} ${path} answered ${response.status}`)
  }
  for (const path of ['/api//boot', '/%61pi/boot', '/api/boot/', '/API/boot', '/api/%62oot', '/api/health/../boot']) {
    const response = await call('GET', path)
    assert.ok([401, 404].includes(response.status), `${path} answered ${response.status}`)
  }
})
test('the right password opens the app, and signing out closes it', async () => {
  const { response, set, cookie } = await signIn(`  ${PASSWORD} `)
  assert.equal(response.status, 200)
  for (const part of ['__Host-ask-ai=', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(set.includes(part), part)
  const boot = await call('GET', '/api/boot', { cookie })
  assert.equal(boot.status, 200)
  assert.equal(boot.headers.get('cache-control'), 'private, no-cache')
  assert.equal((await boot.json()).hosted, true)
  assert.equal((await call('DELETE', '/api/session', { cookie })).status, 200)
  assert.equal((await call('GET', '/api/boot', { cookie })).status, 401)
})
test('a wrong password is refused, and ten of them lock that visitor out for a while', async () => {
  for (let i = 0; i < 10; i++) assert.equal((await signIn('not the password')).response.status, 403)
  assert.equal((await signIn()).response.status, 429)
  visitor++
  assert.equal((await signIn()).response.status, 200)
})
test('without a good password it stays locked, whatever is typed', async () => {
  const { cookie } = await signIn()
  for (const value of [undefined, '', '   ', 'short']) {
    if (value === undefined) delete process.env.ASK_AI_PASSWORD
    else process.env.ASK_AI_PASSWORD = value
    assert.equal((await signIn(value ?? '')).response.status, 503)
    const boot = await call('GET', '/api/boot', { cookie })
    assert.equal(boot.status, 401)
    assert.equal((await boot.json()).signIn, 'setup')
  }
})
test('changing the password signs everyone out', async () => {
  const { cookie } = await signIn()
  process.env.ASK_AI_PASSWORD = 'another made up password'
  assert.equal((await call('GET', '/api/boot', { cookie })).status, 401)
})
test('a sign-in ends after 30 days, and only a mark of it is stored', async () => {
  const { cookie } = await signIn()
  assert.ok(!all<{ id: string }>('SELECT id FROM sessions').some(({ id }) => cookie.includes(id)))
  run('UPDATE sessions SET expires_at = ?', Date.now() - 1)
  assert.equal((await call('GET', '/api/boot', { cookie })).status, 401)
})
test('other websites cannot use the sign-in', async () => {
  const { cookie } = await signIn()
  assert.equal((await call('GET', '/api/boot', { cookie, headers: { origin: 'https://evil.example' } })).status, 403)
  assert.equal((await call('GET', '/api/boot', { cookie, headers: { origin: `http://${HOST}` } })).status, 403)
  assert.equal((await call('GET', '/api/boot', { cookie, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await call('DELETE', '/api/chats', { cookie, headers: { 'x-ask-ai': '' } })).status, 403)
})
