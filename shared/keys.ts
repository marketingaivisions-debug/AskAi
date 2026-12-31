export type Provider = 'Google' | 'Groq' | 'Claude'

const SHAPES: [Provider, RegExp][] = [
  // AI Studio makes AQ. keys now. Older ones start with AIza.
  ['Google', /AQ\.[\w.-]{20,}|AIza[\w-]{30,}/],
  ['Groq', /gsk_[\w-]{16,}/],
  ['Claude', /sk-ant-[\w-]{16,}/],
]
export const KEY_HELP = 'Google AI Studio keys start with AQ. or AIza, Groq keys start with gsk_, and Claude keys start with sk-ant-.'
export const KEY_NAMES: Record<Provider, string> = { Google: 'Google AI Studio', Groq: 'Groq', Claude: 'Claude' }

/** Finds the key in whatever was pasted, such as "GEMINI_API_KEY=...". Anything else is not a key and must not be sent anywhere. */
export function findKey(pasted: string): { key: string; provider: Provider } | null {
  for (const [provider, shape] of SHAPES) {
    const key = shape.exec(pasted)?.[0]
    if (key) return { key, provider }
  }
  return null
}
