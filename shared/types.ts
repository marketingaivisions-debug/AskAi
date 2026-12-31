// Shapes shared by the server and the interface.
import type { Provider } from './keys.ts'

export type ApprovalMode = 'ask' | 'auto' | 'full'
export type ChatStatus = 'idle' | 'running' | 'waiting' | 'error'
export type Risk = 'free' | 'change' | 'sensitive'

export interface FileInfo {
  id: string
  name: string
  mime: string
  size: number
  kind: 'upload' | 'asset' | 'project'
  chatId: string | null
  chatTitle?: string | null
  projectId: string | null
  createdAt: number
}

/** Something brought in with @. Without a kind it is a sub-account. */
export interface Mention { id: string; name: string; kind?: 'contact' | 'deal' | 'invoice'; where?: string }

/** A question Ask AI asks before it goes on. */
export interface Question { question: string; options?: string[]; multiple?: boolean }
export interface Source { title: string; url: string }

export interface StepView {
  type: 'step'
  id: string
  tool: string
  label: string
  risk: Risk
  state: 'running' | 'waiting' | 'done' | 'failed' | 'declined'
  details: [string, string][]
  result?: string
  file?: { id: string; name: string }
  /** It acts on a real GoHighLevel account, not on a sample. */
  real?: boolean
  /** Asked even with full access: it reaches many people at once, or ("told") it is only done when the person said so. */
  always?: boolean | 'told'
  questions?: Question[]
  answers?: string[]
  sources?: Source[]
  /** Google's own search suggestions, which it wants shown beside an answer from its search. */
  suggestions?: string
}
export interface TextView { type: 'text'; text: string }
export type BlockView = TextView | StepView

export interface MessageView {
  id: number
  role: 'user' | 'assistant'
  createdAt: number
  text?: string
  files?: { id: string; name: string; mime: string }[]
  mentions?: Mention[]
  skills?: string[]
  blocks?: BlockView[]
}

export interface ChatSummary {
  id: string
  title: string
  projectId: string | null
  /** The one sub-account this chat works in, or null for the whole agency. */
  accountId: string | null
  status: ChatStatus
  approval: ApprovalMode
  pinned: boolean
  archived: boolean
  unread: boolean
  createdAt: number
  updatedAt: number
}
export interface ChatView extends ChatSummary {
  messages: MessageView[]
  error: string | null
  /** Text of the reply being written right now. */
  live: string
}

export type ChatEvent =
  | { type: 'view'; chat: ChatView }
  | { type: 'delta'; text: string }
  | { type: 'activity'; label: string }

export interface Project {
  id: string
  name: string
  goal: string
  /** How Ask AI should work in this project. */
  instructions: string
  pinned: boolean
  archived: boolean
  createdAt: number
  updatedAt: number
  chats: number
}
export interface Skill {
  id: string
  name: string
  description: string
  instructions: string
  active: boolean
  updatedAt: number
}
export interface Memory { id: string; text: string; createdAt: number }

export type Repeat = 'manual' | 'once' | 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'custom'
export interface Task {
  id: string
  /** The one sub-account it works in, or null for the whole agency. */
  accountId: string | null
  title: string
  description: string
  prompt: string
  repeat: Repeat
  /** Local time as HH:MM. */
  time: string
  /** For "custom": the days of the week, 0 for Sunday. */
  days: number[]
  /** For "once": YYYY-MM-DD. */
  date: string
  /** YYYY-MM-DD, or an empty string for no end. */
  endDate: string
  notify: boolean
  paused: boolean
  lastRunAt: number | null
  lastChatId: string | null
  /** When it runs next, or null when it does not run by itself. */
  nextAt: number | null
  createdAt: number
}
export interface TaskRun { id: string; at: number; state: 'running' | 'waiting' | 'done' | 'failed' | 'skipped'; note: string; chatId: string | null }
export interface Notice {
  id: string
  kind: 'chat' | 'scheduled'
  title: string
  body: string
  chatId: string | null
  read: boolean
  createdAt: number
}

export const AREAS = ['account', 'users', 'contacts', 'opportunities', 'conversations', 'calendar', 'invoices', 'tasks', 'workflows', 'marketing', 'products', 'bulk', 'billing'] as const
export type Area = (typeof AREAS)[number]
export const AREA_NAMES: Record<Area, string> = {
  account: 'Sub-account details',
  users: 'Users',
  contacts: 'Contacts',
  opportunities: 'Opportunities',
  conversations: 'Conversations',
  calendar: 'Calendar',
  invoices: 'Invoices and payments',
  tasks: 'Tasks',
  workflows: 'Workflows',
  marketing: 'Marketing and content',
  products: 'Products',
  bulk: 'Bulk messages and tags',
  billing: 'SaaS and rebilling',
}
export type Rule = 'off' | 'view' | 'edit'
export interface Level {
  id: string
  name: string
  description: string
  builtin: boolean
  modified: boolean
  archived: boolean
  rules: Record<Area, Rule>
  canDelete: boolean
  accounts: number
}
export interface AccountRow {
  id: string
  name: string
  city: string
  industry: string
  /** Not known for real sub-accounts. */
  users: number | null
  levelId: string
  askAi: boolean
  plan: string
}
export interface HistoryRow { id: number; at: number; who: 'You' | 'Ask AI'; text: string }

export interface Capabilities { files: boolean; memory: boolean; skills: boolean; web: boolean; pictures: boolean; schedule: boolean; owner: boolean }

export interface Settings {
  theme: 'system' | 'light' | 'dark'
  motion: 'system' | 'full' | 'reduced'
  palette: 'porcelain' | 'stone' | 'linen' | 'slate' | 'obsidian'
  signal: string
  voiceButton: 'signal' | 'blue'
  textSize: 'default' | 'large'
  density: 'comfortable' | 'compact'
  showSteps: boolean
  name: string
  role: string
  business: string
  instructions: string
  useMemory: boolean
  notifyFinished: boolean
  notifyInput: boolean
  notifyScheduled: boolean
  approval: ApprovalMode
  monthlyLimit: number
  extraUsage: boolean
  capabilities: Capabilities
  /** Which of Google's models answers. "auto" lets the app use the quickest one. */
  googleModel: string
}
export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  motion: 'system',
  palette: 'porcelain',
  signal: 'blue',
  voiceButton: 'blue',
  textSize: 'default',
  density: 'comfortable',
  showSteps: true,
  name: '',
  role: '',
  business: '',
  instructions: '',
  useMemory: true,
  notifyFinished: true,
  notifyInput: true,
  notifyScheduled: true,
  approval: 'ask',
  monthlyLimit: 20,
  extraUsage: false,
  capabilities: { files: true, memory: true, skills: true, web: true, pictures: true, schedule: true, owner: true },
  googleModel: 'auto',
}

export interface Usage {
  spent: number
  limit: number
  percent: number
  paused: boolean
  resetsAt: number
  extraUsage: boolean
}
export interface AiModel { id: string; name: string; note: string }
export interface AiStatus { connected: boolean; source: 'saved' | 'environment' | null; provider: Provider | null; model: string }

/** The connection to real GoHighLevel sub-accounts. Tokens never leave the server. */
export interface GhlStatus {
  connected: boolean
  /** Whether the agency's own token is there. */
  agency: boolean
  total: number
  /** The sub-accounts with a token of their own. */
  tokens: Mention[]
}

export interface Boot {
  settings: Settings
  chats: ChatSummary[]
  projects: Project[]
  skills: Skill[]
  notices: Notice[]
  accounts: Mention[]
  usage: Usage
  ai: AiStatus
  ghl: GhlStatus
  /** Whether this copy is online, with a sign-in, instead of on the person's own computer. */
  hosted: boolean
}
