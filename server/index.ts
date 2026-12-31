import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { recover } from './agent.ts'
import { app } from './app.ts'
import { prepareKeys } from './keys.ts'
import { startScheduler } from './scheduler.ts'
import { hasPassword, hosted } from './signin.ts'

prepareKeys()
recover()
startScheduler()
app.use('/*', async (c, next) => {
  await next()
  // The page may only talk to this app, so nothing in a reply can load from or send to another site.
  if (!c.req.path.startsWith('/api/')) c.header('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
  if (hosted) {
    c.header('strict-transport-security', 'max-age=31536000')
    c.header('x-robots-tag', 'noindex')
  }
})
app.use('/*', serveStatic({ root: './dist' }))
app.get('/*', serveStatic({ path: './dist/index.html' }))

const port = Number(process.env.PORT ?? 4100)
// Without a sign-in, only this computer can connect. ASK_AI_HOSTED=1 opens the app to others and turns the sign-in on.
serve({ fetch: app.fetch, port, hostname: hosted ? '0.0.0.0' : '127.0.0.1' }, () => console.log(`Ask AI is running at ${hosted ? 'port ' : 'http://localhost:'}${port}`))
if (hosted && !hasPassword()) console.log('Locked: set ASK_AI_PASSWORD to a password of at least 12 characters.')
// Hosts stop the app this way before starting a new version.
process.once('SIGTERM', () => process.exit(0))
