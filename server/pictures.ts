// Making pictures with Google's picture models.
import { ApiError } from '@google/genai'
import { currentProvider, googleClient, isServiceError, logServiceError, recordUsage } from './ai.ts'
import { NotFound } from './tool-kit.ts'

export const SHAPES = { square: '1:1', portrait: '4:5', landscape: '16:9', story: '9:16' }
const BILLING = 'Google does not let this key make pictures. Its picture models usually need billing turned on at aistudio.google.com.'

export async function makePicture(chatId: string, description: string, shape: keyof typeof SHAPES, signal?: AbortSignal): Promise<{ bytes: Buffer; mime: string }> {
  if (currentProvider() !== 'Google') throw new NotFound('Making pictures needs a Google AI Studio key. Offer to write a description the person can use elsewhere.')
  const google = googleClient()
  try {
    const models: string[] = []
    for await (const { name, supportedActions } of await google.models.list({ config: { pageSize: 1000, abortSignal: signal } })) {
      const id = name?.replace('models/', '') ?? ''
      if (/^gemini-.*(image|banana)/.test(id) && supportedActions?.includes('generateContent')) models.push(id)
    }
    if (!models.length) throw new NotFound(BILLING)
    let last: unknown
    // The quick ones first. They also cost least.
    for (const model of models.toSorted((a, b) => Number(/pro/.test(a)) - Number(/pro/.test(b)) || b.localeCompare(a)).slice(0, 4)) {
      try {
        const answer = await google.models.generateContent({ model, contents: description, config: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: SHAPES[shape] }, abortSignal: signal } })
        const used = answer.usageMetadata
        recordUsage(chatId, model, { input: used?.promptTokenCount ?? 0, output: used?.candidatesTokenCount ?? 0, read: 0, write: 0 })
        const picture = answer.candidates?.[0]?.content?.parts?.find((part) => /^image\/(png|jpeg|webp)$/.test(part.inlineData?.mimeType ?? '') && !part.thought)?.inlineData
        if (picture?.data) return { bytes: Buffer.from(picture.data, 'base64'), mime: picture.mimeType! }
        last = new NotFound('Google made no picture from this description. It may not allow the subject. Try other words.')
      } catch (error) {
        if (signal?.aborted || !(error instanceof ApiError)) throw error
        logServiceError(model, error)
        last = error
      }
    }
    throw last
  } catch (error) {
    if (signal?.aborted || !isServiceError(error)) throw error
    throw new NotFound([403, 429].includes((error as ApiError).status) ? BILLING : 'Google could not make the picture this time. Try again in a few minutes.')
  }
}
