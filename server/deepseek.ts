// DeepSeek takes chats in Claude's format, so there is little to translate. What differs: its own thinking has to
// go back to it with every message, thinking by another service must not, and a PDF is handed in separately first.
import { createHash } from 'node:crypto'
import Anthropic from '@anthropic-ai/sdk'
import { BadReply, DEEPSEEK_URL, deepseekClient, follow, logServiceError, type Answer, type Live } from './ai.ts'
import { documentText } from './groq.ts'

type Param = Anthropic.Beta.BetaMessageParam
type Block = Anthropic.Beta.BetaContentBlockParam
type Pdf = Extract<Block, { type: 'document' }>
/** Marks the thinking that DeepSeek wrote. The mark is taken off before anything is sent. */
type Marked = Block & { deepseek?: true }

const DAY = 86_400
/** PDFs handed in, by key and content. DeepSeek deletes them after a day, so an old one is handed in again. */
const pdfs = new Map<string, { id: string | null; until: number }>()

/** Hands a PDF to DeepSeek, which reads the words in it. Null when it cannot read this one. */
async function handIn(pdf: Pdf, live: Live, signal: AbortSignal): Promise<string | null> {
  const { data } = pdf.source as { data: string }
  const client = deepseekClient()
  const mark = createHash('sha256').update(client.authToken ?? '').update(data).digest('hex')
  const known = pdfs.get(mark)
  if (known && known.until > Date.now()) return known.id
  live.activity(`Reading ${pdf.title ?? 'the PDF'}`)
  const form = new FormData()
  // DeepSeek refuses the file when its purpose comes later.
  form.append('purpose', 'text_recognition')
  form.append('expires_after[anchor]', 'created_at')
  form.append('expires_after[seconds]', String(DAY))
  form.append('file', new File([Buffer.from(data, 'base64')], pdf.title ?? 'file.pdf', { type: 'application/pdf' }))
  try {
    const { id } = await client.post<{ id: string }>(`${DEEPSEEK_URL}/files`, { body: form, signal, maxRetries: 0, timeout: 260_000 })
    pdfs.set(mark, { id, until: Date.now() + (DAY - 3600) * 1000 })
    return id
  } catch (error) {
    // Locked, damaged, too large or too slow to read. The chat goes on without it instead of getting stuck.
    if (signal.aborted || !(error instanceof Anthropic.APIError) || ![400, 408, 413, 422, 500, 504].includes(error.status ?? 0)) throw error
    logServiceError('reading a PDF', error)
    pdfs.set(mark, { id: null, until: Date.now() + 600_000 })
    return null
  }
}

/** The chat as DeepSeek accepts it. thinking: whether it may think, which needs its own thinking in every earlier reply. */
export async function toDeepSeek(messages: Param[], pdfId: (pdf: Pdf) => Promise<string | null>) {
  const out: { role: Param['role']; content: Block[] }[] = []
  let thinking = true
  let files = false
  const add = (role: Param['role'], content: Block[]) => {
    if (!content.length) return
    if (out.at(-1)?.role === role) out.at(-1)!.content.push(...content)
    else out.push({ role, content })
  }
  const file = async (block: Pdf): Promise<Block[]> => {
    if (block.source.type !== 'base64') return [{ type: 'text', text: documentText(block) }]
    const name = block.title ?? 'file.pdf'
    const id = await pdfId(block)
    if (!id) return [{ type: 'text', text: `[The PDF ${name} could not be read. It may be locked, damaged or too long. Tell the person.]` }]
    files = true
    return [{ type: 'text', text: `The words in the PDF ${name}. Pictures and charts in it are left out, so say so if they matter:` }, { type: 'document', source: { type: 'file', file_id: id } }]
  }
  for (const { role, content } of messages) {
    const blocks = content as Marked[]
    if (role === 'assistant') {
      thinking &&= blocks.some((block) => block.type === 'thinking' && block.deepseek)
      add(role, blocks.flatMap((block): Block[] => {
        if (block.type === 'text') return block.text ? [{ type: 'text', text: block.text }] : []
        if (block.type === 'tool_use') return [{ type: 'tool_use', id: block.id, name: block.name, input: block.input }]
        return block.type === 'thinking' && block.deepseek ? [{ type: 'thinking', thinking: block.thinking, signature: block.signature }] : []
      }))
      continue
    }
    // Results of actions come first in a message, and files they found come after all of them.
    const results: Block[] = []
    const rest: Block[] = []
    for (const block of blocks) {
      if (block.type === 'tool_result') {
        const inner = typeof block.content === 'string' ? [{ type: 'text' as const, text: block.content }] : (block.content ?? []) as Block[]
        const found: Extract<Block, { type: 'text' | 'image' }>[] = []
        for (const item of inner) {
          if (item.type === 'text' && item.text) found.push({ type: 'text', text: item.text })
          else if (item.type === 'image') found.push(item)
          else if (item.type === 'document') {
            found.push({ type: 'text', text: `${item.title ?? 'The file'} follows below.` })
            rest.push(...await file(item))
          }
        }
        // DeepSeek does not look at is_error.
        if (block.is_error) found.unshift({ type: 'text', text: 'Error:' })
        results.push({ type: 'tool_result', tool_use_id: block.tool_use_id, content: found.length ? found : 'Done.' })
      } else if (block.type === 'text' && block.text) rest.push({ type: 'text', text: block.text })
      else if (block.type === 'image') rest.push({ type: 'image', source: block.source })
      else if (block.type === 'document') rest.push(...await file(block))
    }
    add(role, [...results, ...rest])
  }
  return { messages: out as Param[], thinking, files }
}

export async function askDeepSeek(request: { model: string; system: string; tools: string; messages: Param[] }, live: Live, signal: AbortSignal): Promise<Answer> {
  // Only these three fields. DeepSeek takes any other for a tool of its own.
  const tools = (JSON.parse(request.tools) as Anthropic.Beta.BetaTool[]).map(({ name, description, input_schema }) => ({ name, description, input_schema }))
  for (let careful = false; ; careful = true) {
    const { messages, thinking, files } = await toDeepSeek(request.messages, (pdf) => handIn(pdf, live, signal))
    try {
      const { model, content, stop, usage } = await follow(deepseekClient().beta.messages.stream({
        model: request.model, max_tokens: 64_000, system: request.system, tools, messages,
        ...(thinking && !careful ? { thinking: { type: 'adaptive' }, output_config: { effort: 'low' } } : { thinking: { type: 'disabled' } }),
        ...(files && { betas: ['files-api-2025-04-14'] }),
      }, { signal }), live)
      if (stop === 'end_turn' && !content.some((block) => block.type === 'text' && block.text.trim())) throw new BadReply()
      return {
        model, stop, usage, content: content.map((block): Marked => block.type === 'thinking' ? { ...block, deepseek: true }
          // Models often send null for something they leave out.
          : block.type === 'tool_use' ? { ...block, input: Object.fromEntries(Object.entries(block.input as object).filter(([, value]) => value !== null)) } : block),
      }
    } catch (error) {
      // One more try without thinking and with the files handed in again, the two things in an old chat that it may refuse.
      if (careful || signal.aborted || !(error instanceof Anthropic.BadRequestError)) throw error
      logServiceError(request.model, error)
      pdfs.clear()
    }
  }
}
