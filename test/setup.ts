// Gives each test file its own empty data folder. Import this before any server file.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

const folder = mkdtempSync(join(tmpdir(), 'ask-ai-test-'))
process.env.ASK_AI_DATA = folder
delete process.env.ASK_AI_HOSTED
delete process.env.ASK_AI_PASSWORD
delete process.env.ANTHROPIC_API_KEY
delete process.env.ANTHROPIC_AUTH_TOKEN
delete process.env.GROQ_API_KEY
delete process.env.DEEPSEEK_API_KEY
delete process.env.GEMINI_API_KEY
delete process.env.GOOGLE_API_KEY

after(async () => {
  const { db } = await import('../server/db.ts')
  db.close()
  rmSync(folder, { recursive: true, force: true })
})
