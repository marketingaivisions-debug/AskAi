// Where the keys are kept: in a folder of their own, several side by side, and never in what gets uploaded.
import './setup.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { beforeEach, test } from 'node:test'

const { dataDir } = await import('../server/db.ts')
const { keepKey, keysDir, prepareKeys, removeKey, savedKey } = await import('../server/keys.ts')
const file = join(keysDir, 'api-keys.env')
const GOOGLE = 'AQ.test-key_for.the-stand-in_only', GROQ = 'gsk_test_key_for_the_stand_in_only', CLAUDE = 'sk-ant-test-key-long-enough', DEEPSEEK = 'sk-MadeUpKeyForTheStandInOnly0000'
beforeEach(() => rmSync(keysDir, { recursive: true, force: true }))

test('tests never touch the real keys folder', () => {
  assert.equal(keysDir, join(dataDir, 'keys'))
  assert.notEqual(keysDir, resolve('keys'))
})
test('several keys are kept, and the last one added is used', () => {
  keepKey('Google', GOOGLE)
  keepKey('Groq', GROQ)
  assert.deepEqual(savedKey(), { provider: 'Groq', key: GROQ })
  keepKey('Google', GOOGLE)
  assert.deepEqual(savedKey(), { provider: 'Google', key: GOOGLE })
  assert.match(readFileSync(file, 'utf8'), new RegExp(`GROQ_API_KEY=${GROQ}`))
  assert.equal(existsSync(`${file}.new`), false)
})
test('removing the key in use keeps the others, but does not switch to them', () => {
  keepKey('Claude', CLAUDE)
  keepKey('Google', GOOGLE)
  removeKey()
  assert.equal(savedKey(), null)
  const text = readFileSync(file, 'utf8')
  assert.ok(text.includes(CLAUDE) && !text.includes(GOOGLE))
  writeFileSync(file, text.replace('USE=off', 'USE=claude'))
  assert.equal(savedKey()?.provider, 'Claude')
})
test('the file can be filled in by hand', () => {
  prepareKeys()
  assert.equal(savedKey(), null)
  const empty = readFileSync(file, 'utf8')
  writeFileSync(file, `\uFEFF${empty.replace('GEMINI_API_KEY=', `GEMINI_API_KEY = "${GOOGLE}"  `).replaceAll('\n', '\r\n')}`)
  assert.deepEqual(savedKey(), { provider: 'Google', key: GOOGLE })
  // What is not a key is left alone and never used.
  writeFileSync(file, empty.replace('GROQ_API_KEY=', 'GROQ_API_KEY=paste here').replace('USE=', 'USE=groq'))
  assert.equal(savedKey(), null)
  // The example that is uploaded has the same lines, and no keys.
  const lines = (text: string) => text.split(/\r?\n/).filter((line) => /^\w+=/.test(line))
  assert.deepEqual(lines(readFileSync('keys/api-keys.example.env', 'utf8')), lines(empty))
})
test('a file from before DeepSeek gets a line for it, and nothing else in it changes', () => {
  prepareKeys()
  const before = `# my own note\r\nUSE=google\r\nGEMINI_API_KEY=${GOOGLE}\r\nGROQ_API_KEY=paste here\r\nANTHROPIC_API_KEY=\r\n`
  writeFileSync(file, before)
  prepareKeys()
  assert.equal(readFileSync(file, 'utf8'), `${before.trimEnd()}\nDEEPSEEK_API_KEY=\n`)
  prepareKeys()
  assert.equal(readFileSync(file, 'utf8').match(/DEEPSEEK/g)!.length, 1)
  assert.equal(savedKey()?.provider, 'Google')
  writeFileSync(file, readFileSync(file, 'utf8').replace('DEEPSEEK_API_KEY=', `DEEPSEEK_API_KEY=${DEEPSEEK}`).replace('USE=google', 'USE=deepseek'))
  assert.deepEqual(savedKey(), { provider: 'DeepSeek', key: DEEPSEEK })
})
test('keys from earlier versions move over once, and a newer key wins', () => {
  writeFileSync(join(dataDir, 'ai-key'), `${GOOGLE}\n`)
  writeFileSync(join(dataDir, 'ghl.json'), '{"accounts":{}}')
  prepareKeys()
  assert.deepEqual(savedKey(), { provider: 'Google', key: GOOGLE })
  assert.deepEqual([existsSync(join(dataDir, 'ai-key')), existsSync(join(dataDir, 'ghl.json')), existsSync(join(keysDir, 'gohighlevel.json'))], [false, false, true])
  keepKey('Groq', GROQ)
  prepareKeys()
  assert.equal(savedKey()?.provider, 'Groq')
  // Something unreadable is not thrown away.
  writeFileSync(join(dataDir, 'ai-key'), 'unknown')
  prepareKeys()
  assert.equal(existsSync(join(dataDir, 'ai-key')), true)
  rmSync(join(dataDir, 'ai-key'))
})
test('git leaves out keys, tokens and data, and takes the guide and the example', (t) => {
  if (!existsSync('.git')) return t.skip('not a git copy')
  const ignored = (path: string) => { try { execFileSync('git', ['check-ignore', '-q', path]); return true } catch { return false } }
  for (const path of ['keys/api-keys.env', 'keys/api-keys.env.new', 'keys/gohighlevel.json', 'keys/anything.txt', 'data/ask-ai.db', '.env']) assert.equal(ignored(path), true, path)
  for (const path of ['keys/README.md', 'keys/api-keys.example.env', 'server/keys.ts', 'shared/keys.ts']) assert.equal(ignored(path), false, path)
})
