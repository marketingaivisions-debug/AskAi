import Anthropic from '@anthropic-ai/sdk'
import type { ChatEvent, ChatView, Mention, Risk } from '../shared/types.ts'
import { addMessage, createChat, deleteFile, fileBlock, getChat, getFile, getMessages, messageViews, setChat, setMeta, summary, toRequest, turnContext, type ChatRow, type MessageRow } from './chats.ts'
import { BadReply, claudeClient, currentProvider, explain, isServiceError, modelFor, recordUsage, requireReady, UserError, type Answer, type Live } from './ai.ts'
import { all, getSettings, newId, one, run } from './db.ts'
import { askGoogle, withoutMarks } from './google.ts'
import { askGroq } from './groq.ts'
import { noteRun } from './tasks.ts'
import { checkCall, EXTRA, needsApproval, runCall } from './tools.ts'

type ToolUse = Anthropic.Beta.BetaToolUseBlockParam
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam
/** A list of words answers a question card, one for each question. */
export type Decision = 'approve' | 'decline' | string[]

const MAX_TURNS = 40
const active = new Map<string, { abort: AbortController; live: string }>()
const watchers = new Map<string, Set<(event: ChatEvent) => void>>()
const appWatchers = new Set<() => void>()

export function watchChat(chatId: string, listener: (event: ChatEvent) => void) {
  const set = watchers.get(chatId) ?? new Set()
  watchers.set(chatId, set.add(listener))
  return () => {
    set.delete(listener)
    if (!set.size) watchers.delete(chatId)
  }
}
/** Tells open pages that lists, notices or usage changed. */
export function watchApp(listener: () => void) {
  appWatchers.add(listener)
  return () => void appWatchers.delete(listener)
}
export const appChanged = () => appWatchers.forEach((listener) => listener())
const emit = (chatId: string, event: ChatEvent) => watchers.get(chatId)?.forEach((listener) => listener(event))

export function chatView(chatId: string): ChatView {
  const row = getChat(chatId)
  return { ...summary(row), error: row.error, live: active.get(chatId)?.live ?? '', messages: messageViews(getMessages(chatId)) }
}
function publish(chatId: string) {
  emit(chatId, { type: 'view', chat: chatView(chatId) })
  appChanged()
}

const openCalls = (last: MessageRow | undefined): ToolUse[] =>
  last?.role === 'assistant' ? last.content.filter((block): block is ToolUse => block.type === 'tool_use') : []

/** Answers calls that will never run, because every call needs an answer before the chat can go on. */
function closeCalls(last: MessageRow | undefined): ToolResult[] {
  if (!last) return []
  const waiting = last.meta.stop === 'tool_use' && Object.values(last.meta.steps ?? {}).some((step) => step.state === 'waiting')
  const results = openCalls(last).map((call): ToolResult => {
    const step = last.meta.steps?.[call.id]
    if (step?.state === 'failed') return { type: 'tool_result', tool_use_id: call.id, is_error: true, content: step.result ?? 'This did not run.' }
    if (step) Object.assign(step, waiting ? { state: 'declined', result: 'Declined' } : { state: 'failed', result: 'Did not finish' })
    return {
      type: 'tool_result', tool_use_id: call.id, is_error: true,
      content: waiting && step?.questions ? 'The person sent a message instead of filling in the card. Look for the answers in it.' : waiting ? 'The person sent a new message instead of approving, so this did not run. Do not retry it unless they ask.'
        : 'This was interrupted, so it may or may not have happened. Look the record up before trying again.',
    }
  })
  if (results.length) setMeta(last.id, last.meta)
  return results
}

export interface Outgoing { text: string; fileIds?: string[]; mentions?: Mention[]; skillIds?: string[] }

export function startChat(message: Outgoing, options: { approval: ChatRow['approval']; projectId?: string | null; taskId?: string; title?: string }): string {
  requireReady()
  checkMessage(message)
  const chat = createChat(options)
  if (options.title) setChat(chat.id, { title: options.title })
  sendMessage(chat.id, message)
  return chat.id
}
function checkMessage(message: Outgoing) {
  if (!message.text.trim() && !message.fileIds?.length && !message.skillIds?.length) throw new UserError('Type a message first.')
}

export function sendMessage(chatId: string, message: Outgoing) {
  const chat = getChat(chatId)
  if (chat.status === 'running') throw new UserError('Ask AI is still working on the last message. Wait for it to finish, or stop it.', 409)
  requireReady()
  checkMessage(message)
  const files = (message.fileIds ?? []).map(getFile)
  if (currentProvider() === 'Groq' && files.some((file) => file.mime === 'application/pdf')) throw new UserError('PDFs cannot be read with a Groq key. Paste the text into your message, or attach a text file or a picture.')
  if (currentProvider() === 'Google' && files.some((file) => file.mime === 'image/gif')) throw new UserError('GIF pictures cannot be read with a Google key. Attach a PNG or JPG picture instead.')
  const skills = (message.skillIds ?? []).map((id) => {
    const skill = one<{ name: string; instructions: string }>('SELECT name, instructions FROM skills WHERE id = ?', id)
    if (!skill) throw new UserError('That skill no longer exists.')
    return skill
  })
  const mentions = message.mentions ?? []
  const history = getMessages(chatId)
  const results = closeCalls(history.at(-1))
  addMessage(chatId, 'user', [
    ...results,
    ...files.map(fileBlock),
    ...(message.text.trim() ? [{ type: 'text' as const, text: message.text }] : []),
    { type: 'text', text: turnContext(chat, mentions, skills) },
  ], { text: message.text, files: files.map(({ id, name, mime }) => ({ id, name, mime })), mentions, skills: skills.map((skill) => skill.name) })
  for (const file of files) run('UPDATE files SET chat_id = ? WHERE id = ? AND chat_id IS NULL', chatId, file.id)
  if (chat.title === 'New chat') setChat(chatId, { title: titleFrom(message.text || files[0]?.name || skills[0]?.name || '') })
  begin(chatId)
}
function titleFrom(text: string): string {
  const line = text.trim().replace(/\s+/g, ' ')
  if (line.length <= 60) return line || 'New chat'
  return `${line.slice(0, 60).replace(/\s+\S*$/, '')}…`
}

/** Records answers to held actions. Work continues once every held action has one. */
export function decide(chatId: string, answers: Record<string, Decision>) {
  const chat = getChat(chatId)
  if (chat.status !== 'waiting') throw new UserError('There is nothing waiting for approval in this chat.', 409)
  requireReady()
  const last = getMessages(chatId).at(-1)
  const held = openCalls(last).filter((call) => last!.meta.steps?.[call.id]?.state === 'waiting').map((call) => call.id)
  const decisions = { ...(JSON.parse(chat.decisions) as Record<string, Decision>) }
  for (const [id, answer] of Object.entries(answers)) {
    if (!held.includes(id)) continue
    // A question needs words, an action needs a yes or no. Neither passes for the other.
    if (answer !== 'decline' && Array.isArray(answer) !== !!last!.meta.steps?.[id]?.questions) throw new UserError('That answer does not fit what was asked.')
    decisions[id] = answer
  }
  setChat(chatId, { decisions: JSON.stringify(decisions) })
  if (held.every((id) => decisions[id])) begin(chatId)
  else publish(chatId)
}
export function retry(chatId: string) {
  if (getChat(chatId).status !== 'error') throw new UserError('There is nothing to try again.', 409)
  requireReady()
  begin(chatId)
}
export function stop(chatId: string) {
  active.get(chatId)?.abort.abort()
}

const finished = new Map<string, Promise<void>>()
/** Resolves when the chat is no longer working. Used by tests and on shutdown. */
export const settled = (chatId: string) => finished.get(chatId) ?? Promise.resolve()

function begin(chatId: string) {
  // Set before anything asynchronous, so a second click finds the chat already running.
  setChat(chatId, { status: 'running', error: null })
  noteRun(chatId, 'running')
  const work = { abort: new AbortController(), live: '' }
  active.set(chatId, work)
  publish(chatId)
  const done = loop(chatId, work)
    .catch((error: unknown): Outcome => {
      if (work.abort.signal.aborted) return { status: 'idle' }
      if (!isServiceError(error) && !(error instanceof UserError) && !(error instanceof BadReply)) console.error('Chat failed:', error)
      return { status: 'error', error: explain(error) }
    })
    .then((outcome) => {
      active.delete(chatId)
      finished.delete(chatId)
      // The chat may have been deleted while it was working.
      if (!one('SELECT id FROM chats WHERE id = ?', chatId)) return appChanged()
      if (work.live.trim() && work.abort.signal.aborted) addMessage(chatId, 'assistant', [{ type: 'text', text: work.live }], { stop: 'stopped' })
      setChat(chatId, { status: outcome.status, error: outcome.error ?? null })
      if (work.abort.signal.aborted) noteRun(chatId, 'failed', 'Stopped before it was finished.')
      else noteRun(chatId, outcome.status === 'idle' ? 'done' : outcome.status === 'waiting' ? 'waiting' : 'failed', outcome.error ?? '')
      notify(chatId, outcome)
      publish(chatId)
    })
  finished.set(chatId, done)
}

interface Outcome { status: 'idle' | 'waiting' | 'error'; error?: string }

async function loop(chatId: string, work: { abort: AbortController; live: string }): Promise<Outcome> {
  const chat = getChat(chatId)
  const { signal } = work.abort
  let failures = 0
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const history = getMessages(chatId)
    const last = history.at(-1)
    if (last?.role === 'assistant' && last.meta.stop === 'tool_use') {
      if (!(await runCalls(chatId, last, signal))) return { status: 'waiting' }
      if (signal.aborted) return { status: 'idle' }
      publish(chatId)
      continue
    }
    if (last?.role === 'assistant' && last.meta.stop !== 'pause_turn') return { status: 'idle' }

    work.live = ''
    let message: Answer
    try {
      message = await ask(chat, history, work, signal)
      failures = 0
    } catch (error) {
      // A tool input that cannot be read, or a connection lost part-way, is worth asking for again.
      if (signal.aborted || isServiceError(error) || error instanceof UserError || failures++ >= 2) throw error
      work.live = ''
      emit(chatId, { type: 'view', chat: chatView(chatId) })
      continue
    }
    if (!one('SELECT id FROM chats WHERE id = ?', chatId)) return { status: 'idle' }
    recordUsage(chatId, message.model, message.usage)
    if (message.stop === 'refusal') return { status: 'error', error: 'The AI declined to answer this. Try asking in a different way.' }
    if (message.stop === 'schema_enforcement_failed') throw new Error('The reply did not match its format')

    const approval = getChat(chatId).approval
    const steps: NonNullable<MessageRow['meta']['steps']> = {}
    for (const block of message.content) {
      if (block.type !== 'tool_use') continue
      const { problem, ...check } = checkCall(block.name, block.input)
      // Only a complete reply that asks for actions may run them. Anything else can hold half an action.
      steps[block.id] = message.stop !== 'tool_use' ? { ...check, state: 'failed', result: 'Did not finish' }
        // What could not run when it was shown stays that way. A lookup in the same reply must not make it possible without a yes.
        : problem ? { ...check, state: 'failed', result: problem }
          : { ...check, state: needsApproval(check.risk, approval, check.always) ? 'waiting' : 'running' }
    }
    work.live = ''
    addMessage(chatId, 'assistant', message.content, { stop: message.stop, steps })
    setChat(chatId, { decisions: '{}' })
    emit(chatId, { type: 'view', chat: chatView(chatId) })
  }
  return { status: 'error', error: 'This took too many steps, so Ask AI stopped. Send another message to continue.' }
}

function ask(chat: ChatRow, history: MessageRow[], work: { live: string }, signal: AbortSignal): Promise<Answer> {
  const live: Live = {
    text(text) {
      work.live += text
      emit(chat.id, { type: 'delta', text })
    },
    activity: (label) => emit(chat.id, { type: 'activity', label }),
  }
  const model = modelFor(chat.model)
  const provider = currentProvider()
  if (provider === 'Google') return askGoogle({ model, system: chat.system, tools: chat.tools, messages: toRequest(history) }, live, signal)
  // A chat that began with another service has more tools than Groq's free plan has room for.
  if (provider === 'Groq') return askGroq({ model, system: chat.system, tools: JSON.stringify((JSON.parse(chat.tools) as { name: string }[]).filter((tool) => !EXTRA.has(tool.name))), messages: toRequest(history) }, live, signal)
  return askClaude({ ...chat, model }, history, live, signal)
}
async function askClaude(chat: ChatRow, history: MessageRow[], live: Live, signal: AbortSignal): Promise<Answer> {
  let started = false
  const stream = claudeClient().beta.messages.stream({
    model: chat.model,
    max_tokens: 64_000,
    system: chat.system,
    tools: JSON.parse(chat.tools) as Anthropic.Beta.BetaTool[],
    messages: withoutMarks(toRequest(history)),
    cache_control: { type: 'ephemeral' },
    thinking: { type: 'adaptive', display: 'updates' },
    output_config: { effort: 'medium' },
    // If a safety check stops the main model, the service answers with another one in the same request.
    fallbacks: 'default',
    betas: ['server-side-fallback-2026-07-01', 'thinking-display-updates-2026-08-18'],
  }, { signal })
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

/** Runs the calls in the last message. Returns false when some are still waiting for an answer. */
async function runCalls(chatId: string, last: MessageRow, signal: AbortSignal): Promise<boolean> {
  const chat = getChat(chatId)
  const decisions = JSON.parse(chat.decisions) as Record<string, Decision>
  const calls = openCalls(last)
  const steps = last.meta.steps ?? {}
  if (calls.some((call) => steps[call.id]?.state === 'waiting' && !decisions[call.id])) return false

  const start = (call: ToolUse) => runCall(call.name, call.input, { chatId, projectId: chat.project_id, real: steps[call.id]?.real ?? false, signal })
  // Web searches take a while and change nothing, so up to four run side by side.
  const early = new Map(calls.filter((call) => call.name === 'web_search' && steps[call.id]?.state === 'running').slice(0, 4).map((call) => [call.id, start(call)]))
  const results: ToolResult[] = []
  for (const call of calls) {
    const step = steps[call.id] ?? { tool: call.name, label: call.name, risk: 'free' as Risk, state: 'running' as const, details: [] }
    steps[call.id] = step
    if (step.state === 'failed') {
      results.push({ type: 'tool_result', tool_use_id: call.id, is_error: true, content: step.result ?? 'This did not run.' })
      continue
    }
    const answer = decisions[call.id]
    if (step.questions && Array.isArray(answer)) {
      Object.assign(step, { state: 'done', result: 'Answered', answers: step.questions.map((_, index) => answer[index]?.trim() ?? '') })
      results.push({ type: 'tool_result', tool_use_id: call.id, content: step.questions.map(({ question }, index) => `${question}\nAnswer: ${step.answers![index] || 'left open, so choose something sensible'}`).join('\n\n') })
      continue
    }
    if (step.state === 'waiting' && answer === 'decline') {
      Object.assign(step, { state: 'declined', result: step.questions ? 'Skipped' : 'Declined' })
      results.push(step.questions
        ? { type: 'tool_result', tool_use_id: call.id, content: 'The person skipped the questions. Go on with sensible choices and say which you made. If that is not possible, say what you need.' }
        : { type: 'tool_result', tool_use_id: call.id, is_error: true, content: 'The person declined this, so it did not run.' })
      continue
    }
    const outcome = await (early.get(call.id) ?? start(call))
    Object.assign(step, { state: outcome.isError ? 'failed' : 'done', result: outcome.summary, ...(outcome.file && { file: outcome.file }), ...(outcome.sources && { sources: outcome.sources }), ...(outcome.suggestions && { suggestions: outcome.suggestions }) })
    results.push({ type: 'tool_result', tool_use_id: call.id, content: outcome.content, ...(outcome.isError && { is_error: true }) })
  }
  setMeta(last.id, { ...last.meta, steps })
  addMessage(chatId, 'user', results, { internal: true })
  return true
}

function notify(chatId: string, outcome: Outcome) {
  if (watchers.has(chatId)) return
  setChat(chatId, { unread: 1 })
  const chat = getChat(chatId)
  const settings = getSettings()
  const scheduled = chat.task_id !== null
  const task = scheduled ? one<{ notify: number }>('SELECT notify FROM tasks WHERE id = ?', chat.task_id) : undefined
  const add = (title: string, body: string) => run(
    'INSERT INTO notices (id, kind, title, body, chat_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    newId('ntc'), scheduled ? 'scheduled' : 'chat', title, body, chatId, Date.now())
  if (outcome.status === 'waiting' && settings.notifyInput) add('Ask AI is waiting for your answer', chat.title)
  if (outcome.status === 'error' && (task ? task.notify : settings.notifyFinished)) add('Ask AI ran into a problem', chat.title)
  if (outcome.status === 'idle' && (scheduled ? settings.notifyScheduled : settings.notifyFinished)) add(scheduled ? 'A scheduled task finished' : 'A reply is ready', chat.title)
}

/** After a restart, nothing is running any more. Chats waiting for approval keep waiting. */
export function recover() {
  // Files that were attached but never sent.
  for (const { id } of all<{ id: string }>(`SELECT id FROM files WHERE kind = 'upload' AND chat_id IS NULL AND created_at < ?`, Date.now() - 86_400_000)) deleteFile(id)
  for (const { id } of all<{ id: string }>(`SELECT id FROM chats WHERE status = 'running'`)) {
    const results = closeCalls(getMessages(id).at(-1))
    if (results.length) addMessage(id, 'user', results, { internal: true })
    noteRun(id, 'failed', 'The app closed while this was running.')
    setChat(id, { status: 'error', error: 'The app closed while Ask AI was working. Try again to continue.' })
  }
}
