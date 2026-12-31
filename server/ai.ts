import Anthropic from '@anthropic-ai/sdk'
import { ApiError as GoogleError, GoogleGenAI } from '@google/genai'
import Groq from 'groq-sdk'
import { findKey, KEY_HELP, KEY_NAMES, type Provider } from '../shared/keys.ts'
import type { AiModel, AiStatus, Usage } from '../shared/types.ts'
import { getSettings, one, run } from './db.ts'
import { keepKey, savedKey } from './keys.ts'

const CLAUDE_MODEL = process.env.ASK_AI_MODEL ?? 'claude-opus-5-6'
const GROQ_MODEL = process.env.ASK_AI_GROQ_MODEL ?? 'openai/gpt-oss-120b'
/** DeepSeek's quick model. It also reads pictures and files, which its larger one does not. */
const DEEPSEEK_MODEL = 'deepseek-flash'
export const DEEPSEEK_URL = process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com'
/** The setting that lets the app pick the quickest Google model for each message. */
export const AUTO = 'auto'
/** Google's models that are free to use on the free plan and can work with the app's tools, in the order they are asked. */
export const GOOGLE_MODELS = ['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.1-flash-lite']
/** Shown beside a model in Settings. */
const NOTES: Record<string, string> = {
  'gemini-helium': 'quick', 'gemini-3.5-flash-lite': 'quickest, for simple jobs', 'gemini-3.1-flash-lite': 'for simple jobs',
  'gemini-4-carbon': 'most able, needs billing', 'gemini-4-neon': 'needs billing', 'gemini-3.1-pro-preview': 'needs billing',
}
/** Models for pictures, sound and other jobs, second names of the same model, and old ones that do not know the app's thinking setting. */
const NOT_FOR_CHAT = /image|banana|omni|tts|audio|live|embedding|computer|robotics|customtools|latest|^gemini-[12]\./
/** Groq's main model reads text only. This one takes over while a chat has a recent picture in it. */
export const PICTURE_MODEL = 'qwen/qwen3.8-27b'

/** A problem worth showing to the person as it is. */
export class UserError extends Error {
  status: 400 | 402 | 403 | 404 | 409 | 429 | 503
  constructor(message: string, status: UserError['status'] = 400) {
    super(message)
    this.status = status
  }
}

/** The AI sent something the app cannot use. Worth asking for again. */
export class BadReply extends Error {}

export interface TokenUsage { input: number; output: number; read: number; write: number }
/** A finished reply, whichever service wrote it. */
export interface Answer { model: string; content: Anthropic.Beta.BetaContentBlockParam[]; stop: string | null; usage: TokenUsage }
/** Where a reply goes while it is being written. */
export interface Live { text: (text: string) => void; activity: (label: string) => void }

/** Follows a reply in Claude's format while it is being written. */
export async function follow(stream: ReturnType<Anthropic['beta']['messages']['stream']>, live: Live): Promise<Answer> {
  let started = false
  for await (const event of stream) {
    if (event.type === 'content_block_start') {
      const block = event.content_block
      if (block.type === 'text' && started) live.text('\n\n')
      if (block.type === 'thinking') live.activity('Thinking')
      if (block.type === 'tool_use') live.activity('Preparing the next step')
    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      started = true
      live.text(event.delta.text)
    }
  }
  const { model, content, stop_reason, usage } = await stream.finalMessage()
  return {
    model, content: content as Anthropic.Beta.BetaContentBlockParam[], stop: stop_reason,
    usage: { input: usage.input_tokens, output: usage.output_tokens, read: usage.cache_read_input_tokens ?? 0, write: usage.cache_creation_input_tokens ?? 0 },
  }
}

const modelProvider = (model: string): Provider => (model.startsWith('claude') ? 'Claude' : model === AUTO || model.startsWith('gemini') ? 'Google' : model.startsWith('deepseek') ? 'DeepSeek' : 'Groq')

/** The service in use. It follows from the kind of key. A key saved in the app wins over one set on the computer. */
function connection(): { provider: Provider; key?: string } | null {
  const saved = savedKey()
  if (saved) return saved
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return { provider: 'Claude' }
  if (process.env.GEMINI_API_KEY) return { provider: 'Google' }
  if (process.env.DEEPSEEK_API_KEY) return { provider: 'DeepSeek' }
  return process.env.GROQ_API_KEY ? { provider: 'Groq' } : null
}
export const currentProvider = () => connection()?.provider ?? null
export const currentModel = () => ({ Google: getSettings().googleModel, DeepSeek: DEEPSEEK_MODEL, Groq: GROQ_MODEL, Claude: CLAUDE_MODEL })[currentProvider() ?? 'Google']
/** A chat keeps its model, unless the key now belongs to another service. With Google, the model in Settings counts for every chat. */
export const modelFor = (chatModel: string) => (currentProvider() !== 'Google' && modelProvider(chatModel) === currentProvider() ? chatModel : currentModel())

export function aiStatus(): AiStatus {
  const now = connection()
  return { connected: now !== null, source: now ? (now.key ? 'saved' : 'environment') : null, provider: now?.provider ?? null, model: currentModel() }
}
export const claudeClient = () => { const key = connection()?.key; return key ? new Anthropic({ apiKey: key }) : new Anthropic() }
export const groqClient = () => { const key = connection()?.key; return key ? new Groq({ apiKey: key }) : new Groq() }

/** DeepSeek is reached through Claude's library, so what is set on the computer for Claude has to be kept out of it. */
function deepseekWith(key: string) {
  const forClaude = (process.env.ANTHROPIC_CUSTOM_HEADERS ?? '').split('\n').filter((line) => line.includes(':')).map((line) => [line.slice(0, line.indexOf(':')).trim(), null])
  return new Anthropic({ baseURL: `${DEEPSEEK_URL}/anthropic`, authToken: key, defaultHeaders: Object.fromEntries(forClaude) })
}
export const deepseekClient = () => deepseekWith(connection()?.key ?? process.env.DEEPSEEK_API_KEY ?? 'none')

// Never Vertex, whatever is set on the computer. Retries are the app's own, so the person sees the wait.
const googleWith = (apiKey?: string) => new GoogleGenAI({ apiKey: apiKey ?? process.env.GEMINI_API_KEY, vertexai: false })
export const googleClient = () => googleWith(connection()?.key)
async function listGoogle(client: GoogleGenAI): Promise<AiModel[]> {
  const found: AiModel[] = []
  for await (const { name, displayName, supportedActions } of await client.models.list({ config: { pageSize: 1000 } })) {
    const id = name?.replace('models/', '') ?? ''
    if (id.startsWith('gemini-') && !NOT_FOR_CHAT.test(id) && supportedActions?.includes('generateContent')) found.push({ id, name: displayName ?? id, note: NOTES[id] ?? '' })
  }
  const place = (id: string) => (GOOGLE_MODELS.indexOf(id) + 1 || 99)
  return found.toSorted((a, b) => place(a.id) - place(b.id))
}
/** The models this key can use, for the list in Settings. Asking is free. */
export async function listModels(): Promise<AiModel[]> {
  if (currentProvider() !== 'Google') return []
  try {
    return await listGoogle(googleClient())
  } catch (error) {
    logServiceError('list of models', error)
    throw new UserError(explainKey(error, 'Google'))
  }
}

/** Checks the key with a free request before keeping it. The key is never sent back to the browser. */
export async function saveKey(pasted: string) {
  const found = findKey(pasted)
  if (!found) {
    console.warn(`API key refused: not a known kind of key, ${pasted.length} characters. It was not sent anywhere.`)
    throw new UserError(`What you pasted is not a whole API key. ${KEY_HELP} Copy the key again, then paste it here.`)
  }
  const { key: apiKey, provider } = found
  try {
    if (provider === 'Claude') await new Anthropic({ apiKey, maxRetries: 1 }).models.retrieve(CLAUDE_MODEL)
    else if (provider === 'Google') {
      if (!(await listGoogle(googleWith(apiKey))).length) throw new UserError('Google accepted this key, but it cannot use any of the models this app needs. Create a key in another project at aistudio.google.com/api-keys.')
    }
    else if (provider === 'DeepSeek') {
      const { is_available } = await deepseekWith(apiKey).get<{ is_available?: boolean }>(`${DEEPSEEK_URL}/user/balance`, { maxRetries: 1 })
      if (is_available === false) throw new UserError(`This DeepSeek key works, but ${NO_CREDIT} Then press Connect again.`)
    }
    else {
      const { data } = await new Groq({ apiKey, maxRetries: 1 }).models.list()
      if (!data.some((model) => model.id === GROQ_MODEL)) throw new UserError(`Groq accepted this key, but it cannot use the model ${GROQ_MODEL}. Allow that model in your Groq project's settings, or create the key in another project.`)
    }
  } catch (error) {
    // Only the service, the length and the kind of refusal. The key itself is never logged.
    console.warn(`API key refused: ${provider}, ${apiKey.length} characters, ${isServiceError(error) ? `status ${(error as { status?: number }).status ?? 'none, could not connect'}` : error instanceof UserError ? 'accepted, but not ready to use' : 'could not connect'}`)
    throw new UserError(explainKey(error, provider))
  }
  keepKey(provider, apiKey)
}
const NO_CREDIT = 'its account has no credit left. Add some at platform.deepseek.com/top_up.'
const KEY_PAGES: Record<Provider, string> = { Google: 'aistudio.google.com/api-keys', DeepSeek: 'platform.deepseek.com/api_keys', Groq: 'console.groq.com/keys', Claude: 'platform.claude.com/settings/keys' }
/** Google answers 400, not 401, for most wrong keys. */
export const BAD_GOOGLE_KEY = /API_KEY_INVALID|api key (not valid|invalid|expired)/i
function explainKey(error: unknown, provider: Provider): string {
  if (error instanceof UserError) return error.message
  const status = isServiceError(error) ? (error as { status?: number }).status : undefined
  const name = KEY_NAMES[provider]
  if (provider === 'Google') {
    if (!isServiceError(error)) return 'Could not reach Google. Check your internet connection and try again.'
    const reason = (error as Error).message
    if (/location is not supported/i.test(reason)) return 'Google does not offer this AI from your location or internet connection. If you use a VPN, turn it off and try again.'
    if (status === 401 || BAD_GOOGLE_KEY.test(reason)) return 'This key was not accepted by Google. It may be incomplete, deleted or expired. If you made it in the last minute, wait a minute and press Connect again. Otherwise create a new key at aistudio.google.com/api-keys and use the copy button there.'
    if (status === 403) return 'Google has blocked this key. That happens to keys that were shared or leaked, and to old keys without restrictions. Create a new key at aistudio.google.com/api-keys.'
  }
  if (status === 401) return `This key was not accepted by ${name}. It may be incomplete, deleted or turned off. Create a new key at ${KEY_PAGES[provider]} and use the copy button there.`
  if (status === 403) return `${name} refused this key or this internet connection. If you use a VPN, turn it off and try again. Otherwise create a new key.`
  return explain(error)
}

export const isServiceError = (error: unknown) => error instanceof Anthropic.APIError || error instanceof Groq.APIError || error instanceof GoogleError
/** What the service really answered, for the log. Anything shaped like a key is taken out. */
export function logServiceError(model: string, error: unknown) {
  if (!isServiceError(error)) return
  const { status, message } = error as { status?: number; message: string }
  console.warn(`AI service error: ${model}, status ${status ?? 'none'}, ${message.replace(/\s+/g, ' ').replace(/AQ\.[\w.-]+|AIza[\w-]+|gsk_[\w-]+|sk-[\w-]+|\*{2,}\w+/g, '[key]').slice(0, 600)}`)
}
export function explain(error: unknown): string {
  if (error instanceof UserError) return error.message
  if (error instanceof BadReply) return 'The AI sent a reply the app could not use. Try again, or say it in another way.'
  if (error instanceof Anthropic.APIConnectionError || error instanceof Groq.APIConnectionError) return 'Could not reach the AI service. Check your internet connection and try again.'
  if (!(error instanceof Anthropic.APIError) && !(error instanceof Groq.APIError) && !(error instanceof GoogleError)) return 'Something went wrong in the app. Try again.'
  const status = error.status ?? 0
  if (status === 401 || (error instanceof GoogleError && BAD_GOOGLE_KEY.test(error.message))) return 'The API key was not accepted. Check it in Settings, under AI connection.'
  if (status === 402) return `DeepSeek did not reply, because ${NO_CREDIT} Then try again.`
  if (status === 403) return 'This API key is not allowed to use the AI model.'
  if (status === 404) return 'This API key has no access to the AI model.'
  if (status === 429) return 'The AI service is getting too many requests from this key. Wait a minute and try again.'
  if (status >= 498) return 'The AI service is having trouble right now. Try again in a moment.'
  return `The AI service ${status === 400 ? 'rejected the request' : 'returned an error'}: ${apiMessage(error)}`
}
/** Google puts its whole answer in the message, sometimes as text inside text. */
function unwrap(message: string): string {
  try { return unwrap((JSON.parse(message.slice(Math.max(0, message.indexOf('{')))) as { error: { message: string } }).error.message) } catch { return message }
}
function apiMessage(error: { message: string; error?: unknown }): string {
  if (error instanceof GoogleError) return unwrap(error.message)
  const body = error.error as { message?: string; error?: { message?: string } } | undefined
  return body?.error?.message ?? body?.message ?? error.message
}

// US dollars per million tokens. Used only for the usage meter; the real bill is with the AI service.
const PRICES: Record<string, TokenUsage> = {
  'claude-opus-5-6': { input: 4, output: 20, read: 0.2, write: 5 },
  'claude-sonnet-5-6': { input: 2, output: 10, read: 0.1, write: 2.5 },
  'openai/gpt-oss-120b': { input: 0.33, output: 0.71, read: 0.165, write: 0 },
  'openai/gpt-oss-20b': { input: 0.17, output: 0.36, read: 0.085, write: 0 },
  'qwen/qwen3.8-27b': { input: 0.8, output: 4, read: 0.8, write: 0 },
  // At its busy hours, on weekdays. Half of this at other times.
  'deepseek-flash': { input: 0.3, output: 1.2, read: 0.006, write: 0 },
  'gemini-helium': { input: 1.5, output: 7.5, read: 0.075, write: 0 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5, read: 0.075, write: 0 },
  'gemini-4-carbon': { input: 4, output: 20, read: 0.2, write: 0 },
  'gemini-4-neon': { input: 3, output: 15, read: 0.15, write: 0 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, read: 0.03, write: 0 },
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.5, read: 0.025, write: 0 },
  'gemini-3-flash-preview': { input: 0.5, output: 3, read: 0.05, write: 0 },
  // From 1 January 2027. Half of this before.
  'gemini-3.8-flash': { input: 1.5, output: 7.5, read: 0.15, write: 0 },
}
export function recordUsage(chatId: string, model: string, used: TokenUsage) {
  const price = PRICES[model] ?? (/image|banana/.test(model) ? { input: 0.5, output: 60, read: 0.05, write: 0 } : undefined) ?? PRICES[{ Claude: 'claude-opus-5-6', Google: 'gemini-3.8-flash', DeepSeek: 'deepseek-flash', Groq: 'qwen/qwen3.8-27b' }[modelProvider(model)]]!
  const cost = (used.input * price.input + used.output * price.output + used.read * price.read + used.write * price.write) / 1_000_000
  run('INSERT INTO usage (chat_id, model, input, output, cache_read, cache_write, cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    chatId, model, used.input, used.output, used.read, used.write, cost, Date.now())
}
export function getUsage(): Usage {
  const { monthlyLimit, extraUsage } = getSettings()
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
  const spent = one<{ total: number }>('SELECT COALESCE(SUM(cost), 0) AS total FROM usage WHERE created_at >= ?', start)!.total
  const percent = monthlyLimit > 0 ? Math.min(100, Math.floor((spent / monthlyLimit) * 100)) : 100
  return {
    spent, limit: monthlyLimit, percent, extraUsage, paused: spent >= monthlyLimit && !extraUsage,
    resetsAt: new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime(),
  }
}
export function requireReady() {
  if (!connection()) throw new UserError('Ask AI is not connected yet. Add your API key in Settings, under AI connection.', 503)
  if (getUsage().paused) throw new UserError('Ask AI is paused because this month\'s limit is used up. Raise the limit or turn on extra usage from the usage meter.', 402)
}
