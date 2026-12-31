// The API keys, in a folder of their own that git ignores, so they are never uploaded with the code.
// keys/api-keys.env has one line per service, so several keys can be kept. It can also be filled in by hand.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { findKey, type Provider } from '../shared/keys.ts'
import { dataDir } from './db.ts'

/** Tests and practice mode have a data folder of their own. Their keys belong there, never beside the real ones. */
export const keysDir = resolve(process.env.ASK_AI_KEYS ?? (process.env.ASK_AI_DATA ? join(dataDir, 'keys') : 'keys'))
const keyFile = join(keysDir, 'api-keys.env')
const LINES: [Provider, string][] = [['Google', 'GEMINI_API_KEY'], ['DeepSeek', 'DEEPSEEK_API_KEY'], ['Groq', 'GROQ_API_KEY'], ['Claude', 'ANTHROPIC_API_KEY']]

/** use: the service that replies. off: none, although keys may be saved. Without it, the first key in the file is used. */
interface Keys { use: Provider | 'off' | null; keys: Map<Provider, string> }

function read(): Keys {
  const found: Keys = { use: null, keys: new Map() }
  if (!existsSync(keyFile)) return found
  for (const line of readFileSync(keyFile, 'utf8').split(/\r?\n/)) {
    const [, name, value = ''] = /^\s*(\w+)\s*=\s*(.*)$/.exec(line) ?? []
    if (name === 'USE') found.use = /^off/i.test(value) ? 'off' : /^(google|gemini)/i.test(value) ? 'Google' : /^deepseek/i.test(value) ? 'DeepSeek' : /^groq/i.test(value) ? 'Groq' : /^(claude|anthropic)/i.test(value) ? 'Claude' : null
    else if (LINES.some(([, known]) => known === name)) {
      const key = findKey(value)
      if (key) found.keys.set(key.provider, key.key)
    }
  }
  return found
}
/** Into a second file first, so that a crash halfway cannot lose the keys. */
export function writeSecret(path: string, text: string) {
  mkdirSync(keysDir, { recursive: true })
  writeFileSync(`${path}.new`, text, { mode: 0o600 })
  renameSync(`${path}.new`, path)
}
const write = ({ use, keys }: Keys) => writeSecret(keyFile, `# Your API keys for Ask AI. This file stays on this computer: do not upload, send or share it.
# Paste a key after its = sign and save, or use Settings > AI connection in the app, which also checks it.

# The service that replies: Google, DeepSeek, Groq, Claude or off. Leave empty to use the first key below.
USE=${use ?? ''}

${LINES.map(([provider, name]) => `${name}=${keys.get(provider) ?? ''}`).join('\n')}
`)

/** The key in use, if there is one. */
export function savedKey(): { provider: Provider; key: string } | null {
  const { use, keys } = read()
  if (use === 'off') return null
  const provider = use && keys.has(use) ? use : LINES.map(([name]) => name).find((name) => keys.has(name))
  return provider ? { provider, key: keys.get(provider)! } : null
}
/** Keeps a key and uses it from now on. Keys for other services stay in the file. */
export function keepKey(provider: Provider, key: string) {
  write({ use: provider, keys: read().keys.set(provider, key) })
}
/** Deletes the key in use. Another saved key does not take over by itself, because it may cost money. */
export function removeKey() {
  const { keys } = read()
  const now = savedKey()
  if (now) keys.delete(now.provider)
  write({ use: 'off', keys })
}

/** Makes the file on the first start, and moves in what earlier versions kept in the data folder. */
export function prepareKeys() {
  const oldKey = join(dataDir, 'ai-key'), oldTokens = join(dataDir, 'ghl.json'), tokens = join(keysDir, 'gohighlevel.json')
  const old = existsSync(oldKey) ? findKey(readFileSync(oldKey, 'utf8')) : null
  if (old && !read().keys.has(old.provider)) keepKey(old.provider, old.key)
  // Only gone from the old place once it can be read back from the new one.
  if (old && read().keys.get(old.provider) === old.key) rmSync(oldKey)
  if (existsSync(oldTokens) && !existsSync(tokens)) {
    mkdirSync(keysDir, { recursive: true })
    renameSync(oldTokens, tokens)
  }
  if (!existsSync(keyFile)) return write({ use: null, keys: new Map() })
  // A line for each service that came later. The rest of the file stays as the person left it.
  const text = readFileSync(keyFile, 'utf8')
  const missing = LINES.map(([, name]) => name).filter((name) => !new RegExp(`^\\s*${name}\\s*=`, 'm').test(text))
  if (missing.length) writeSecret(keyFile, `${text.trimEnd()}\n${missing.map((name) => `${name}=\n`).join('')}`)
}
