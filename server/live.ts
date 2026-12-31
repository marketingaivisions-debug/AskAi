// What each tool does in a real GoHighLevel sub-account. Names and inputs are the same as for the samples in tools.ts.
import type { Area } from '../shared/types.ts'
import { accessProblem } from './accounts.ts'
import { agency, call, forget, GhlError, momentOf, recall, remember, saveLocations, send, syncLocations, when, withOffset, type Json } from './ghl.ts'

export interface Outcome { content: string; isError?: boolean; summary: string }
export const data = (value: unknown, summary: string): Outcome => ({ content: JSON.stringify(value), summary })
export const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`
export const cash = (amount: number, currency = 'USD') => new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 }).format(amount)
export const enc = encodeURIComponent
const DAY = 86_400_000
/** How many records the AI is shown. Totals still cover everything that was read. */
const SHOWN = 100
const cents = (value: number) => Math.round(value * 100) / 100

// ---- Contacts
export const fullName = (row: Json) => row.contactName || row.name || row.fullName || [row.firstName, row.lastName].filter(Boolean).join(' ') || row.email || row.phone || 'No name'
const contactView = (row: Json) => ({ id: row.id, name: fullName(row), email: row.email ?? '', phone: row.phone ?? '', tags: row.tags ?? [], ...(row.companyName && { company: row.companyName }), ...(row.dateAdded && { added: String(row.dateAdded).slice(0, 10) }) })
export const keepContacts = (accountId: string, rows: Json[]) => remember('contacts', accountId, rows.map((row) => ({ id: row.id, name: fullName(row), email: row.email || undefined, phone: row.phone || undefined })))
interface Known { id: string; account_id: string; name: string; email?: string; phone?: string }
export const known = (id: string) => recall<Known>('contacts', id)!
/** Names for contacts that a list gave only by id. */
export async function names(accountId: string, ids: string[]) {
  const missing = [...new Set(ids)].filter((id) => id && !recall('contacts', id)).slice(0, 30)
  for (let from = 0; from < missing.length; from += 5) {
    await Promise.all(missing.slice(from, from + 5).map(async (id) => {
      const found = await call(accountId, 'GET', `/contacts/${enc(id)}`).catch(() => null)
      if (found?.contact) keepContacts(accountId, [found.contact])
    }))
  }
  return (id: string) => recall<Known>('contacts', id)?.name ?? 'Unknown contact'
}
export async function findContacts(accountId: string, query: string, tag?: string) {
  const size = tag ? 500 : SHOWN
  const found: Json[] = []
  let total = 0
  for (let page = 1; page <= (tag ? 6 : 1); page++) {
    const { contacts = [], total: all = 0 } = await call(accountId, 'POST', '/contacts/search', { body: { locationId: accountId, page, pageLimit: size, ...(query && { query: query.slice(0, 75) }) } })
    found.push(...contacts)
    total = Math.max(all, found.length)
    if (contacts.length < size) break
  }
  keepContacts(accountId, found)
  return { found, total }
}
const splitName = (name: string) => { const [first = '', ...rest] = name.trim().split(/\s+/); return { firstName: first, lastName: rest.join(' ') } }

// ---- Pipelines and deals
interface Pipeline { id: string; name: string; stages: { id: string; name: string }[] }
const pipelineCache = new Map<string, { at: number; list: Pipeline[] }>()
async function pipelines(accountId: string): Promise<Pipeline[]> {
  const cached = pipelineCache.get(accountId)
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.list
  const { pipelines: list = [] } = await call(accountId, 'GET', '/opportunities/pipelines', { query: { locationId: accountId } })
  pipelineCache.set(accountId, { at: Date.now(), list })
  return list
}
export const forgetPipelines = () => pipelineCache.clear()
const stageNames = (list: Pipeline[]) => list.flatMap((pipeline) => pipeline.stages.map((stage) => (list.length > 1 ? `${pipeline.name} / ${stage.name}` : stage.name)))
export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const ENDINGS = ['won', 'lost', 'abandoned']
export const capital = (text: string) => text.replace(/^./, (letter) => letter.toUpperCase())
/** Turns a stage name into GoHighLevel's ids. Won, Lost and Abandoned are not stages there but a deal's status. */
async function place(accountId: string, wanted: string, current?: string) {
  const list = await pipelines(accountId)
  if (!list.length) throw new GhlError('This sub-account has no pipeline yet. Tell the person, and offer to add one. It can also be made in GoHighLevel, under Opportunities > Pipelines.')
  const options = list.flatMap((pipeline) => pipeline.stages.map((stage) => ({ pipelineId: pipeline.id, pipelineStageId: stage.id, name: stage.name, full: `${pipeline.name} / ${stage.name}` })))
  const exact = options.filter((option) => same(option.full, wanted))
  const matches = exact.length ? exact : options.filter((option) => same(option.name, wanted))
  const match = matches.find((option) => option.pipelineId === current) ?? (matches.length === 1 ? matches[0] : undefined)
  if (match) return { pipelineId: match.pipelineId, pipelineStageId: match.pipelineStageId, status: 'open' }
  const ending = ENDINGS.find((status) => same(status, wanted.split('/').at(-1)!))
  const pipelineId = current ?? (list.length === 1 ? list[0]!.id : list.find((pipeline) => same(pipeline.name, wanted.split('/')[0]!))?.id)
  if (!matches.length && ending && pipelineId) return { pipelineId, status: ending }
  throw new GhlError(`${matches.length ? `More than one pipeline has a stage called ${wanted}` : ending ? 'Say which pipeline' : `There is no stage called ${wanted}`}. Use one of: ${[...stageNames(list), ...(ending && list.length > 1 ? list.map((pipeline) => `${pipeline.name} / ${capital(ending)}`) : ['Won', 'Lost'])].join(', ')}.`)
}
interface Deal { id: string; title: string; value: number; stage: string; contact_id: string; contact: string; days_since_change: number }
interface KnownDeal { account_id: string; title: string; value: number; stage: string; status: string; contact_id: string; pipeline_id: string }
async function deals(accountId: string, contactId?: string) {
  const list = await pipelines(accountId)
  const stageOf = (row: Json) => {
    if (row.status && row.status !== 'open') return capital(String(row.status))
    const pipeline = list.find((item) => item.id === row.pipelineId)
    const stage = pipeline?.stages.find((item) => item.id === row.pipelineStageId)?.name ?? 'Unknown stage'
    return list.length > 1 && pipeline ? `${pipeline.name} / ${stage}` : stage
  }
  const found: Json[] = []
  let total = 0
  for (let page = 1; page <= 10; page++) {
    const { opportunities = [], meta } = await call(accountId, 'GET', '/opportunities/search', { query: { location_id: accountId, limit: 100, page, contact_id: contactId } })
    found.push(...opportunities)
    total = Math.max(meta?.total ?? 0, found.length)
    if (opportunities.length < 100) break
  }
  const mine = found.filter((row) => !contactId || row.contactId === contactId)
  keepContacts(accountId, mine.flatMap((row) => (row.contact?.id ? [row.contact] : [])))
  const rows = mine.map((row): Deal => ({
    id: row.id, title: row.name ?? '', value: Number(row.monetaryValue ?? 0), stage: stageOf(row), contact_id: row.contactId ?? '', contact: row.contact ? fullName(row.contact) : recall<Known>('contacts', row.contactId)?.name ?? 'Unknown contact',
    days_since_change: Math.max(0, Math.floor((Date.now() - Date.parse(row.updatedAt ?? row.createdAt)) / DAY)) || 0,
  })).toSorted((a, b) => b.value - a.value)
  remember('opportunities', accountId, mine.map((row) => ({ id: row.id, title: row.name ?? '', value: Number(row.monetaryValue ?? 0), stage: stageOf(row), status: row.status ?? 'open', contact_id: row.contactId ?? '', pipeline_id: row.pipelineId ?? '' })))
  return { rows, total, stages: stageNames(list) }
}
function perGroup<T>(rows: T[], group: (row: T) => string, thing: string, field: string, amount: (row: T) => number) {
  const found: Record<string, Record<string, number>> = {}
  for (const row of rows) {
    const sum = (found[group(row)] ??= { [thing]: 0, [field]: 0 })
    sum[thing]! += 1
    sum[field] = cents(sum[field]! + amount(row))
  }
  return found
}
const sum = <T>(rows: T[], amount: (row: T) => number) => cents(rows.reduce((all, row) => all + amount(row), 0))
/** Says it when the AI does not see everything, so that it does not report a part as the whole. */
export const partly = (shown: number, read: number, total: number, thing: string) => ({
  ...(shown < total && { note: `${shown} of ${total} ${thing} are listed here.${read < total ? ` Totals cover the ${read} that were read.` : ' Totals cover all of them.'} Tell the person if that matters.` }),
})

// ---- Conversations
const CHANNELS: Record<string, string> = { sms: 'SMS', email: 'Email', whatsapp: 'WhatsApp', facebook: 'Facebook', instagram: 'Instagram', call: 'Call', live_chat: 'Live chat', webchat: 'Web chat', gmb: 'Google', rcs: 'RCS' }
const channel = (type: unknown) => { const key = String(type ?? '').toLowerCase().replace(/^type_/, '').replace(/^(campaign|custom|custom_provider)_/, ''); return CHANNELS[key] ?? capital(key.replaceAll('_', ' ')) }
export const moment = (value: unknown) => (typeof value === 'number' ? value : Date.parse(String(value)))
async function conversations(accountId: string, waiting: boolean) {
  const { conversations: rows = [], total = 0 } = await call(accountId, 'GET', '/conversations/search', { query: { locationId: accountId, limit: SHOWN, sortBy: 'last_message_date', sort: 'desc', ...(waiting && { lastMessageDirection: 'inbound' }) } })
  keepContacts(accountId, (rows as Json[]).filter((row) => row.contactId).map((row) => ({ ...row, id: row.contactId })))
  const list = (rows as Json[]).map((row) => ({
    contact_id: row.contactId, contact: fullName(row), channel: channel(row.lastMessageType), waiting_for_answer: row.lastMessageDirection ? row.lastMessageDirection === 'inbound' : Number(row.unreadCount ?? 0) > 0,
    last_message: String(row.lastMessageBody ?? '').slice(0, 300), ...(row.lastMessageDate && { at: when(accountId, moment(row.lastMessageDate)) }),
  })).filter((row) => !waiting || row.waiting_for_answer)
  return { list, total: Math.max(total, list.length) }
}
async function messages(accountId: string, contactId: string, name: string) {
  const { conversations: rows = [] } = await call(accountId, 'GET', '/conversations/search', { query: { locationId: accountId, contactId } })
  if (!rows[0]) return []
  const answer = await call(accountId, 'GET', `/conversations/${enc(rows[0].id)}/messages`, { query: { limit: 20 } })
  const list = (Array.isArray(answer.messages) ? answer.messages : answer.messages?.messages ?? []) as Json[]
  return list.filter((row) => row.body).toSorted((a, b) => moment(a.dateAdded) - moment(b.dateAdded))
    .map((row) => ({ from: row.direction === 'inbound' ? name : 'us', channel: channel(row.messageType ?? row.type), body: String(row.body).slice(0, 1000), at: when(accountId, moment(row.dateAdded)) }))
}

// ---- Calendar
const STATUS: Record<string, string> = { new: 'New', confirmed: 'Booked', cancelled: 'Cancelled', showed: 'Completed', completed: 'Completed', noshow: 'No show', invalid: 'Invalid', active: 'Booked' }
const TO_GHL: Record<string, string> = { Booked: 'confirmed', Completed: 'showed', 'No show': 'noshow', Cancelled: 'cancelled' }
interface Calendar { id: string; name: string; isActive?: boolean; slotDuration?: number; slotDurationUnit?: string }
export const calendars = async (accountId: string) => ((await call(accountId, 'GET', '/calendars/', { query: { locationId: accountId } })).calendars ?? []).filter((item: Calendar) => item.isActive !== false) as Calendar[]
interface KnownVisit { account_id: string; title: string; contact_id: string; starts_at: number; status: string }
function visits(accountId: string, events: Json[], nameFor: (id: string) => string) {
  const rows = events.filter((row) => !row.deleted).map((row) => ({ row, starts: moment(row.startTime) })).toSorted((a, b) => a.starts - b.starts)
  remember('appointments', accountId, rows.map(({ row, starts }) => ({ id: row.id, title: row.title ?? 'Appointment', contact_id: row.contactId ?? '', starts_at: starts, status: row.appointmentStatus ?? 'confirmed' })))
  return rows.map(({ row, starts }) => ({ id: row.id, title: row.title ?? 'Appointment', starts_at: when(accountId, starts), status: STATUS[row.appointmentStatus] ?? row.appointmentStatus ?? 'Booked', contact_id: row.contactId ?? '', contact: nameFor(row.contactId) }))
}
async function appointments(accountId: string, past: boolean) {
  const list = await calendars(accountId)
  const events: Json[] = []
  for (let from = 0; from < list.length; from += 5) {
    const answers = await Promise.all(list.slice(from, from + 5).map((item) => call(accountId, 'GET', '/calendars/events', { query: { locationId: accountId, calendarId: item.id, startTime: Date.now() - (past ? 90 * DAY : 0), endTime: Date.now() + 90 * DAY } })))
    events.push(...answers.flatMap((answer) => (answer.events ?? []) as Json[]))
  }
  return { rows: visits(accountId, events, await names(accountId, events.map((row) => row.contactId))), calendars: list.map((item) => item.name) }
}

// ---- Invoices
interface Bill { id: string; number: string; description: string; amount: number; still_to_pay: number; currency: string; status: string; contact_id: string; contact: string; created: string }
function billStatus(row: Json) {
  if (row.status === 'draft') return 'Draft'
  if (row.status === 'paid') return 'Paid'
  if (row.status === 'void') return 'Void'
  return row.dueDate && Date.parse(row.dueDate) + DAY < Date.now() ? 'Overdue' : 'Due'
}
async function invoices(accountId: string, contactId?: string) {
  const found: Json[] = []
  let total = 0
  for (let offset = 0; offset < 1000; offset += 100) {
    const answer = await call(accountId, 'GET', '/invoices/', { query: { altId: accountId, altType: 'location', limit: 100, offset, contactId } })
    const page = (answer.invoices ?? []) as Json[]
    found.push(...page)
    total = Math.max(Number(answer.total ?? 0), found.length)
    if (page.length < 100) break
  }
  const mine = found.filter((row) => !contactId || !row.contactDetails?.id || row.contactDetails.id === contactId)
  const rows = mine.map((row): Bill => {
    const amount = Number(row.total ?? 0)
    return {
      id: row._id ?? row.id, number: String(row.invoiceNumber ?? ''), description: row.name || row.title || '', amount, still_to_pay: Number(row.amountDue ?? amount - Number(row.amountPaid ?? 0)), currency: row.currency ?? 'USD',
      status: billStatus(row), contact_id: row.contactDetails?.id ?? '', contact: row.contactDetails ? fullName(row.contactDetails) : 'Unknown contact', created: String(row.createdAt ?? row.issueDate ?? '').slice(0, 10),
    }
  })
  remember('invoices', accountId, rows.map((row) => ({ id: row.id, name: `${row.description || `Invoice ${row.number}`}, ${row.contact}`, contact_id: row.contact_id, description: row.description || `Invoice ${row.number}`, amount: row.amount, still_to_pay: row.still_to_pay, currency: row.currency, status: row.status })))
  return { rows, total }
}
const unpaid = (rows: Bill[]) => rows.filter((row) => row.status === 'Due' || row.status === 'Overdue')

/** The people who can sign in to a sub-account. */
export async function staff(id: string) {
  const companyId = agency()?.companyId || (await call(id, 'GET', `/locations/${enc(id)}`)).location?.companyId
  const { users = [] } = await call(id, 'GET', '/users/search', { query: { companyId, locationId: id, limit: 100 } }, 'agency')
  const rows = (users as Json[]).filter((row) => !row.deleted && (!row.roles?.locationIds || row.roles.locationIds.includes(id)))
    .map((row) => ({ id: String(row.id), name: String(fullName(row)), email: String(row.email ?? ''), role: String(row.roles?.role ?? ''), type: String(row.roles?.type ?? ''), others: Math.max(0, (row.roles?.locationIds?.length ?? 1) - 1) }))
  remember('users', id, rows)
  return rows
}

/** One part of a bigger answer. When it cannot be read, the rest still is. */
const part = async <T>(accountId: string, area: Area, read: () => Promise<T>): Promise<T | string | undefined> => {
  if (accessProblem(accountId, area, 'view')) return undefined
  try { return await read() } catch (error) {
    if (error instanceof GhlError) return `Could not be read. ${error.message}`
    throw error
  }
}
const REACH = 'To work with its contacts, deals and messages, it needs a token of its own: open it in GoHighLevel, then Settings > Private Integrations, and add the token under Connectors.'

export const live: Record<string, (input: any) => Promise<Outcome>> = {
  async get_sub_account({ sub_account_id: id }) {
    const { location } = await call(id, 'GET', `/locations/${enc(id)}`)
    if (location) saveLocations([location])
    const [contacts, pipeline, waiting, upcoming, bills] = await Promise.all([
      part(id, 'contacts', async () => (await findContacts(id, '')).total),
      part(id, 'opportunities', async () => perGroup((await deals(id)).rows, (row) => row.stage, 'deals', 'value', (row) => row.value)),
      part(id, 'conversations', async () => (await conversations(id, true)).total),
      part(id, 'calendar', async () => (await appointments(id, false)).rows.filter((row) => row.status !== 'Cancelled').length),
      part(id, 'invoices', async () => { const open = unpaid((await invoices(id)).rows); return { invoices: open.length, total: sum(open, (row) => row.still_to_pay) } }),
    ])
    const { name, address, city, state, country, email, phone, website, timezone } = location ?? {}
    return data({ id, name, address, city, state, country, email, phone, website, timezone, contacts, pipeline, unanswered_conversations: waiting, upcoming_appointments: upcoming, unpaid_invoices: bills }, name ?? 'Opened')
  },
  async list_users({ sub_account_id: id }) {
    const rows = await staff(id)
    return data(rows.map(({ type, others, ...row }) => ({ ...row, ...(type === 'agency' && { note: 'Belongs to the agency' }), ...(others && { also_in: count(others, 'other sub-account') }) })), count(rows.length, 'user'))
  },
  async search_contacts({ sub_account_id: id, query = '', tag }) {
    const { found, total } = await findContacts(id, query, tag)
    if (!tag) return data({ total, contacts: found.map(contactView), ...partly(found.length, found.length, total, 'contacts') }, `${count(total, 'contact')} found`)
    const tagged = found.filter((row) => (row.tags ?? []).some((item: string) => same(item, tag)))
    return data({ total: tagged.length, contacts: tagged.slice(0, SHOWN).map(contactView), ...partly(Math.min(tagged.length, SHOWN), tagged.length, tagged.length, 'contacts'), ...(found.length < total && { warning: `Only the first ${found.length} of ${total} contacts were checked for this tag.` }) }, `${count(tagged.length, 'contact')} found`)
  },
  async get_contact({ contact_id }) {
    const { account_id: id } = known(contact_id)
    const { contact } = await call(id, 'GET', `/contacts/${enc(contact_id)}`)
    keepContacts(id, [contact])
    const name = fullName(contact)
    const [notes, talk, deal, visit, bill, todo] = await Promise.all([
      part(id, 'contacts', async () => ((await call(id, 'GET', `/contacts/${enc(contact_id)}/notes`)).notes ?? []).map((note: Json) => note.bodyText ?? note.body)),
      part(id, 'conversations', () => messages(id, contact_id, name)),
      part(id, 'opportunities', async () => (await deals(id, contact_id)).rows.map(({ id: deal_id, title, value, stage }) => ({ id: deal_id, title, value, stage }))),
      part(id, 'calendar', async () => visits(id, (await call(id, 'GET', `/contacts/${enc(contact_id)}/appointments`)).events ?? [], () => name)),
      part(id, 'invoices', async () => (await invoices(id, contact_id)).rows.map(({ contact_id: _, contact: __, ...row }) => row)),
      part(id, 'tasks', async () => {
        const open = (((await call(id, 'GET', `/contacts/${enc(contact_id)}/tasks`)).tasks ?? []) as Json[]).filter((row) => !row.completed)
        remember('contact_tasks', id, open.map((row) => ({ id: row.id, title: row.title ?? 'Task', contact_id })))
        return open.map((row) => ({ id: row.id, title: row.title, ...(row.dueDate && { due: when(id, moment(row.dueDate)) }) }))
      }),
    ])
    return data({ ...contactView(contact), sub_account_id: id, notes, messages: talk, opportunities: deal, appointments: visit, invoices: bill, open_tasks: todo }, name)
  },
  async list_opportunities({ sub_account_id: id, stage }) {
    const { rows, total, stages } = await deals(id)
    if (stage && ![...stages, ...ENDINGS].some((name) => same(name, stage) || same(name.split(' / ').at(-1)!, stage))) throw new GhlError(`There is no stage called ${stage}. The stages are: ${[...stages, 'Won', 'Lost'].join(', ')}.`)
    const wanted = rows.filter((row) => !stage || same(row.stage, stage) || same(row.stage.split(' / ').at(-1)!, stage))
    const value = sum(wanted, (row) => row.value)
    return data({ total_value: value, totals: perGroup(wanted, (row) => row.stage, 'deals', 'value', (row) => row.value), stages, deals: wanted.slice(0, SHOWN), ...partly(Math.min(wanted.length, SHOWN), wanted.length, stage ? wanted.length : total, 'deals') }, `${count(wanted.length, 'deal')}, ${cash(value)}`)
  },
  async list_conversations({ sub_account_id: id, unanswered_only }) {
    const { list, total } = await conversations(id, !!unanswered_only)
    return data({ total, conversations: list, ...partly(list.length, list.length, total, 'conversations') }, count(total, 'conversation'))
  },
  async list_appointments({ sub_account_id: id, include_past }) {
    const { rows, calendars: list } = await appointments(id, !!include_past)
    return data({ calendars: list, covers: include_past ? 'The last 90 days and the next 90 days' : 'The next 90 days', appointments: rows }, count(rows.length, 'appointment'))
  },
  async list_invoices({ sub_account_id: id, status }) {
    const { rows, total } = await invoices(id)
    const wanted = rows.filter((row) => !status || row.status === status)
    // Different currencies are never added together.
    const label = (row: Bill) => (row.currency === 'USD' ? row.status : `${row.status} (${row.currency})`)
    const open = unpaid(wanted)
    return data({
      totals: perGroup(wanted, label, 'invoices', 'amount', (row) => row.amount), unpaid: perGroup(open, (row) => row.currency, 'invoices', 'still_to_pay', (row) => row.still_to_pay), invoices: wanted.slice(0, SHOWN),
      ...partly(Math.min(wanted.length, SHOWN), wanted.length, status ? wanted.length : total, 'invoices'),
    }, count(wanted.length, 'invoice'))
  },

  async create_sub_account({ name, city, email, phone }) {
    const whole = agency()
    if (!whole) throw new GhlError('Creating a sub-account needs your agency token. In GoHighLevel, switch to the agency view, open Settings > Private Integrations, create a token and add it under Connectors without a Location ID.')
    if (!whole.companyId) throw new GhlError('The app could not find your agency\'s ID, because the agency has no sub-account yet. Create the first one in GoHighLevel, then connect the agency token again.')
    let made: Json
    try {
      made = await send(whole.token, 'POST', '/locations/', { body: { name, companyId: whole.companyId, ...(city && { city }), ...(email && { email }), ...(phone && { phone }) } })
    } catch (error) {
      if (error instanceof GhlError && [401, 402, 403].includes(error.status)) throw new GhlError(`GoHighLevel did not allow creating a sub-account. It only allows this from an app on its highest agency plan ($497 a month), and the agency token needs the permission "Edit Locations". ${error.message}`)
      throw error
    }
    const location = made.location ?? made
    if (location.id) saveLocations([{ name, city, email, phone, ...location }])
    return data({ id: location.id, name, next: REACH }, `Created ${name} in GoHighLevel`)
  },
  async update_sub_account({ sub_account_id: id, industry, plan_id, ...changes }) {
    if (industry !== undefined || plan_id !== undefined) throw new GhlError('The industry and the plan cannot be changed from here. Do that in GoHighLevel.')
    if (!Object.keys(changes).length) throw new GhlError('Nothing to change: no new values were given.')
    const { location } = await call(id, 'GET', `/locations/${enc(id)}`)
    await call(id, 'PUT', `/locations/${enc(id)}`, { body: { companyId: location.companyId, ...changes } }, 'agency')
    saveLocations([{ ...location, ...changes }])
    return data({ updated: Object.keys(changes) }, `Updated ${changes.name ?? location.name}`)
  },
  async create_contact({ sub_account_id: id, name, email, phone, tags, note }) {
    const { contact } = await call(id, 'POST', '/contacts/', { body: { locationId: id, ...splitName(name), ...(email && { email }), ...(phone && { phone }), ...(tags?.length && { tags }), source: 'Ask AI' } })
    keepContacts(id, [{ name, email, phone, ...contact }])
    if (!note) return data({ id: contact.id }, `Created ${name}`)
    try {
      await call(id, 'POST', `/contacts/${enc(contact.id)}/notes`, { body: { body: note } })
      return data({ id: contact.id, note: 'saved' }, `Created ${name}`)
    } catch (error) {
      if (!(error instanceof GhlError)) throw error
      return data({ id: contact.id, note: `The contact was created, but its note was not saved. ${error.message}` }, `Created ${name}, without the note`)
    }
  },
  async update_contact({ contact_id, name, email, phone, tags, add_note }) {
    const { account_id: id, name: before } = known(contact_id)
    const fields = { ...(name && splitName(name)), ...(email !== undefined && { email }), ...(phone !== undefined && { phone }), ...(tags && { tags }) }
    if (!Object.keys(fields).length && !add_note) throw new GhlError('Nothing to change: no new values were given.')
    if (Object.keys(fields).length) {
      await call(id, 'PUT', `/contacts/${enc(contact_id)}`, { body: fields })
      keepContacts(id, [{ id: contact_id, name: name ?? before, email, phone }])
    }
    if (add_note) {
      try { await call(id, 'POST', `/contacts/${enc(contact_id)}/notes`, { body: { body: add_note } }) } catch (error) {
        if (error instanceof GhlError && Object.keys(fields).length) throw new GhlError(`The other changes were saved, but the note was not. ${error.message}`)
        throw error
      }
    }
    return data({ updated: [...Object.keys(fields), ...(add_note ? ['note'] : [])] }, `Updated ${name ?? before}`)
  },
  async create_opportunity({ contact_id, title, value, stage }) {
    const { account_id: id } = known(contact_id)
    const where = await place(id, stage)
    try {
      const { opportunity } = await call(id, 'POST', '/opportunities/', { body: { locationId: id, contactId: contact_id, name: title.slice(0, 255), monetaryValue: value, ...where } })
      remember('opportunities', id, [{ id: opportunity.id, title, value, stage, status: where.status, contact_id, pipeline_id: where.pipelineId }])
      return data({ id: opportunity.id }, `Added ${title}`)
    } catch (error) {
      if (error instanceof GhlError && error.reason.code === 'OPPORTUNITY_NO_DUPLICATE') throw new GhlError('This contact already has a deal in this pipeline, and this sub-account allows only one. Look at the contact and update that deal instead.')
      throw error
    }
  },
  async update_opportunity({ opportunity_id, title, value, stage }) {
    const deal = recall<KnownDeal>('opportunities', opportunity_id)!
    const { pipelineStageId, pipelineId, status } = stage ? await place(deal.account_id, stage, deal.pipeline_id) : {} as Partial<Awaited<ReturnType<typeof place>>>
    // Won, Lost and Abandoned leave the stage alone. A move to a stage opens a closed deal again.
    const move = pipelineStageId ? { pipelineId, pipelineStageId, ...(deal.status !== 'open' && { status }) } : status ? { status } : {}
    const fields = { ...(title && { name: title }), ...(value !== undefined && { monetaryValue: value }), ...move }
    if (!Object.keys(fields).length) throw new GhlError('Nothing to change: no new values were given.')
    await call(deal.account_id, 'PUT', `/opportunities/${enc(opportunity_id)}`, { body: fields })
    remember('opportunities', deal.account_id, [{ id: opportunity_id, title: title ?? undefined, value, stage, status: status ?? undefined, pipeline_id: pipelineId ?? undefined }])
    return data({ updated: Object.entries({ title, value, stage }).flatMap(([key, given]) => (given === undefined ? [] : [key])) }, 'Deal updated')
  },
  async book_appointment({ contact_id, title, starts_at, calendar }) {
    const { account_id: id } = known(contact_id)
    const list = await calendars(id)
    if (!list.length) throw new GhlError('This sub-account has no active calendar yet. Create one in GoHighLevel first, under Calendars.')
    const chosen = calendar ? list.find((item) => same(item.name, calendar)) : list.length === 1 ? list[0] : undefined
    if (!chosen) throw new GhlError(`${calendar ? `There is no active calendar called ${calendar}` : 'There is more than one calendar, so say which one'}. The calendars are: ${list.map((item) => item.name).join(', ')}.`)
    const starts = momentOf(id, starts_at)
    if (starts < Date.now()) throw new GhlError(`${when(id, starts)} is in the past. Check the date.`)
    const length = Number(chosen.slotDuration) * (chosen.slotDurationUnit?.startsWith('hour') ? 60 : 1) * 60_000
    const made = await call(id, 'POST', '/calendars/events/appointments', { body: { calendarId: chosen.id, locationId: id, contactId: contact_id, title, appointmentStatus: 'confirmed', startTime: withOffset(id, starts), ...(length && { endTime: withOffset(id, starts + length) }) } })
    const event = made.appointment ?? made.event ?? made
    remember('appointments', id, [{ id: event.id, title, contact_id, starts_at: starts, status: 'confirmed' }])
    return data({ id: event.id, calendar: chosen.name, starts_at: when(id, starts) }, `Booked for ${when(id, starts)}`)
  },
  async update_appointment({ appointment_id, starts_at, status }) {
    const visit = recall<KnownVisit>('appointments', appointment_id)!
    if (!starts_at && !status) throw new GhlError('Nothing to change: no new values were given.')
    const starts = starts_at && momentOf(visit.account_id, starts_at)
    // GoHighLevel resets the status when only the time is sent.
    const appointmentStatus = status ? TO_GHL[status] : visit.status
    await call(visit.account_id, 'PUT', `/calendars/events/appointments/${enc(appointment_id)}`, { body: { ...(starts && { startTime: withOffset(visit.account_id, starts) }), appointmentStatus } })
    remember('appointments', visit.account_id, [{ id: appointment_id, status: appointmentStatus, ...(starts && { starts_at: starts }) }])
    return data({ ok: true }, 'Appointment updated')
  },
  async create_invoice({ contact_id, description, amount }) {
    const { account_id: id, name, email, phone } = known(contact_id)
    const { location } = await call(id, 'GET', `/locations/${enc(id)}`)
    const made = await call(id, 'POST', '/invoices/', { body: {
      altId: id, altType: 'location', name: description.slice(0, 40), title: 'INVOICE', currency: 'USD', liveMode: true,
      businessDetails: { name: location?.name ?? 'Business', ...(location?.phone && { phoneNo: location.phone }) },
      items: [{ name: description, currency: 'USD', amount, qty: 1 }], discount: { type: 'percentage', value: 0 },
      contactDetails: { id: contact_id, name, ...(email && { email }), ...(phone && { phoneNo: phone }) },
      issueDate: withOffset(id, Date.now()).slice(0, 10), sentTo: { email: email ? [email] : [], ...(phone && { phoneNo: [phone] }) },
    } })
    remember('invoices', id, [{ id: made._id ?? made.id, name: `${description}, ${name}`, contact_id, description, amount, still_to_pay: amount, currency: 'USD', status: 'Draft' }])
    return data({ id: made._id ?? made.id, status: 'Draft', sent: false, next: 'It waits as a draft in GoHighLevel under Payments > Invoices. It goes out only when the person says so.' }, `Draft for ${cash(amount)}`)
  },
  async send_message({ contact_id, channel: way, subject, body }) {
    const { account_id: id } = known(contact_id)
    const html = `<p>${body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')}</p>`
    const { messageId } = await call(id, 'POST', '/conversations/messages', { body: { type: way, contactId: contact_id, ...(way === 'Email' ? { subject: subject || 'Message for you', html } : { message: body }) } })
    return data({ sent: true, message_id: messageId }, 'Sent through GoHighLevel')
  },
  async delete_contact({ contact_id }) {
    const { account_id: id, name } = known(contact_id)
    await call(id, 'DELETE', `/contacts/${enc(contact_id)}`)
    forget('contacts', contact_id)
    return data({ deleted: true }, `Deleted ${name}`)
  },
  async delete_opportunity({ opportunity_id }) {
    await call(recall<KnownDeal>('opportunities', opportunity_id)!.account_id, 'DELETE', `/opportunities/${enc(opportunity_id)}`)
    forget('opportunities', opportunity_id)
    return data({ deleted: true }, 'Deal deleted')
  },
}
/** Keeps the list of real sub-accounts up to date. A failure only means a slightly older list. */
export async function refreshAccounts() {
  try { await syncLocations() } catch (error) { if (!(error instanceof GhlError)) throw error }
}
/** The stages of a sub-account, when they were read lately. */
export const knownStages = (accountId: string) => { const cached = pipelineCache.get(accountId); return cached && [...stageNames(cached.list), ...cached.list.flatMap((pipeline) => pipeline.stages.map((stage) => stage.name)), ...ENDINGS] }
