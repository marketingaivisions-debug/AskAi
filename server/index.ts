import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { recover } from './agent.ts'
import { app } from './app.ts'
import { prepareKeys } from './keys.ts'
import { startScheduler } from './scheduler.ts'

prepareKeys()
recover()
startScheduler()
app.use('/*', async (c, next) => {
  await next()
  // The page may only talk to this app, so nothing in a reply can load from or send to another site.
  if (!c.req.path.startsWith('/api/')) c.header('content-security-policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
})
app.use('/*', serveStatic({ root: './dist' }))
app.get('/*', serveStatic({ path: './dist/index.html' }))

const port = Number(process.env.PORT ?? 4100)
// Only this computer can connect. The app has no sign-in, so do not change this to a public address.
serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`Ask AI is running at http://localhost:${port}`))
