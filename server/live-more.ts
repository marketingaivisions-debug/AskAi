// What the tools in tools-more.ts do in a real GoHighLevel sub-account.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { run } from './db.ts'
import { call, GhlError, momentOf, recall, remember, when, zoneOf, type Json } from './ghl.ts'
import { calendars, capital, cash, count, data, enc, fullName, keepContacts, known, moment, names, partly, same } from './live.ts'
import type { ToolContext, ToolOutcome as Outcome } from './tool-kit.ts'
import { later, laterMessages, personal, saveLater, type ListKind } from './tools-more.ts'

const DAY = 86_400_000
const PAGE = 50
/** Markdown as a web page part. Raw HTML in it is shown as text, never kept as HTML. */
const toHtml = (markdown: string) => renderToStaticMarkup(createElement(Markdown, { remarkPlugins: [remarkGfm] }, markdown))
const inHtml = (text: string) => `<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')}</p>`
const idOf = (row: Json) => String(row.id ?? row._id ?? '')
/** Works through a list a few at a time, to stay inside GoHighLevel's limits. */
async function eachOf<T, R>(list: T[], work: (item: T) => Promise<R>, atOnce = 5): Promise<R[]> {
  const found: R[] = []
  for (let from = 0; from < list.length; from += atOnce) found.push(...(await Promise.all(list.slice(from, from + atOnce).map(work))))
  return found
}
const listed = (rows: Json[], total: number, thing: string) => data({ total, [thing.replaceAll(' ', '_')]: rows, ...partly(rows.length, rows.length, total, thing) }, `${total} found`)

const LISTING: Record<Exclude<ListKind, 'scheduled_messages'>, (id: string) => Promise<Outcome>> = {
  async workflows(id) {
    const { workflows = [] } = await call(id, 'GET', '/workflows/', { query: { locationId: id } })
    remember('workflows', id, (workflows as Json[]).map((row) => ({ id: row.id, name: row.name, status: row.status })))
    return listed((workflows as Json[]).map(({ id: key, name, status }) => ({ id: key, name, status })), workflows.length, 'workflows')
  },
  async forms(id) {
    const { forms = [], total } = await call(id, 'GET', '/forms/', { query: { locationId: id, limit: PAGE, skip: 0 } })
    return listed((forms as Json[]).map((row) => ({ id: idOf(row), name: row.name })), total ?? forms.length, 'forms')
  },
  async surveys(id) {
    const { surveys = [], total } = await call(id, 'GET', '/surveys/', { query: { locationId: id, limit: PAGE, skip: 0 } })
    return listed((surveys as Json[]).map((row) => ({ id: idOf(row), name: row.name })), total ?? surveys.length, 'surveys')
  },
  async funnels(id) {
    // Without the type, GoHighLevel answers with an error.
    const { funnels = [], count: total } = await call(id, 'GET', '/funnels/funnel/list', { query: { locationId: id, type: 'funnel', limit: PAGE, offset: 0 } })
    return listed((funnels as Json[]).map((row) => ({ id: idOf(row), name: row.name, ...(row.url && { address: row.url }), pages: (row.steps ?? []).length })), total ?? funnels.length, 'funnels')
  },
  async trigger_links(id) {
    const { links = [] } = await call(id, 'GET', '/links/', { query: { locationId: id } })
    return listed((links as Json[]).map((row) => ({ id: idOf(row), name: row.name, address: row.redirectTo })), links.length, 'trigger links')
  },
  async email_templates(id) {
    const answer = await call(id, 'GET', `/emails/locations/${enc(id)}/templates`, { query: { limit: 20, offset: 0, include: 'templates', archived: 'false', sortBy: 'updatedAt', sortOrder: 'desc' } })
    const rows = (answer.items ?? []) as Json[]
    return listed(rows.map((row) => ({ id: idOf(row), name: row.name, updated: String(row.updatedAt ?? '').slice(0, 10) })), answer.total ?? rows.length, 'email templates')
  },
  async blog_posts(id) {
    const blogs = await sites(id)
    const pages = await eachOf(blogs, (blog) => call(id, 'GET', '/blogs/posts/all', { query: { locationId: id, blogId: idOf(blog), limit: PAGE, offset: 0 } }))
    const rows = pages.flatMap((page, index) => ((page.blogs ?? []) as Json[]).map((row) => ({ id: idOf(row), name: row.title, blog: blogs[index]!.name, status: String(row.status ?? '').toLowerCase(), updated: String(row.updatedAt ?? '').slice(0, 10) })))
    return listed(rows, pages.reduce((sum, page) => sum + Number(page.count ?? (page.blogs ?? []).length), 0), 'blog posts')
  },
  async social_posts(id) {
    const { results = {} } = await call(id, 'POST', `/social-media-posting/${enc(id)}/posts/list`, { body: { type: 'all', skip: '0', limit: String(PAGE), fromDate: new Date(Date.now() - 90 * DAY).toISOString(), toDate: new Date(Date.now() + 90 * DAY).toISOString() } })
    const rows = (results.posts ?? []) as Json[]
    return listed(rows.map((row) => ({ id: idOf(row), text: String(row.summary ?? '').slice(0, 300), status: row.status, platform: row.platform, ...(row.scheduleDate && { goes_at: when(id, moment(row.scheduleDate)) }) })), Number(results.count ?? rows.length), 'social posts')
  },
  async social_accounts(id) {
    const { results = {} } = await call(id, 'GET', `/social-media-posting/${enc(id)}/accounts`)
    const rows = (results.accounts ?? []) as Json[]
    remember('social_accounts', id, rows.map((row) => ({ id: idOf(row), name: row.name, platform: row.platform })))
    return listed(rows.map((row) => ({ id: idOf(row), name: row.name, platform: row.platform, ...(row.isExpired && { note: 'The connection has expired. Connect it again in GoHighLevel.' }) })), rows.length, 'social accounts')
  },
  async products(id) {
    const { products = [], total } = await call(id, 'GET', '/products/', { query: { locationId: id, limit: PAGE } })
    const rows = await eachOf(products as Json[], async (row) => {
      const { prices = [] } = await call(id, 'GET', `/products/${enc(idOf(row))}/price`, { query: { locationId: id, limit: 20, offset: 0 } }).catch((error) => { if (error instanceof GhlError) return { prices: [] }; throw error })
      return { id: idOf(row), name: row.name, type: capital(String(row.productType ?? '').toLowerCase()), prices: (prices as Json[]).map((price) => `${cash(Number(price.amount ?? 0), price.currency ?? 'USD')}${price.recurring?.interval ? ` every ${price.recurring.interval}` : ''}`) }
    })
    return listed(rows, Array.isArray(total) ? Number(total[0]?.total ?? rows.length) : Number(total ?? rows.length), 'products')
  },
  async coupons(id) {
    const { data: rows = [], totalCount } = await call(id, 'GET', '/payments/coupon/list', { query: { altId: id, altType: 'location', limit: PAGE, offset: 0 } })
    return listed((rows as Json[]).map((row) => ({ id: idOf(row), name: row.name, code: row.code, discount: row.discountType === 'percentage' ? `${row.discountValue}%` : cash(Number(row.discountValue ?? 0)), status: row.status, used: row.usageCount, ...(row.endDate && { until: when(id, moment(row.endDate)) }) })), Number(totalCount ?? rows.length), 'coupons')
  },
  async custom_values(id) {
    const rows = await customValues(id)
    return listed(rows.map((row) => ({ id: idOf(row), name: row.name, value: row.value ?? '' })), rows.length, 'custom values')
  },
  async custom_fields(id) {
    const { customFields = [] } = await call(id, 'GET', `/locations/${enc(id)}/customFields`, { query: { model: 'all' } })
    return listed((customFields as Json[]).map((row) => ({ id: idOf(row), name: row.name, for: row.model, type: row.dataType, ...(row.picklistOptions?.length && { options: row.picklistOptions }) })), customFields.length, 'custom fields')
  },
}
const sites = async (id: string) => ((await call(id, 'GET', '/blogs/site/all', { query: { locationId: id, limit: 10, skip: 0 } })).data ?? []) as Json[]
const customValues = async (id: string) => ((await call(id, 'GET', `/locations/${enc(id)}/customValues`)).customValues ?? []) as Json[]
/** GoHighLevel's own do-not-disturb switches, for everything or for one channel. */
const silent = (row: Json, way: string) => row.dnd === true || ['active', 'permanent'].includes(row.dndSettings?.[way]?.status)
const phoneOrMail = (row: Json, way: string) => (way === 'SMS' ? row.phone : row.email)

export const liveMore: Record<string, (input: any, context: ToolContext) => Promise<Outcome>> = {
  async list_tasks({ sub_account_id: id, contact_id, include_done }) {
    const answer = contact_id
      ? await call(id, 'GET', `/contacts/${enc(contact_id)}/tasks`)
      : await call(id, 'POST', `/locations/${enc(id)}/tasks/search`, { body: { limit: 100, skip: 0, ...(!include_done && { completed: false }) } })
    const found = ((answer.tasks ?? []) as Json[]).filter((row) => include_done || !row.completed)
    const nameFor = await names(id, found.map((row) => row.contactId))
    remember('contact_tasks', id, found.map((row) => ({ id: idOf(row), title: row.title ?? 'Task', contact_id: row.contactId ?? contact_id ?? '' })))
    const rows = found.map((row) => ({ row, due: moment(row.dueDate) })).toSorted((a, b) => a.due - b.due)
      .map(({ row, due }) => ({ id: idOf(row), title: row.title, details: row.body || undefined, due: due ? when(id, due) : undefined, overdue: !row.completed && due < Date.now(), done: !!row.completed, contact_id: row.contactId, contact: nameFor(row.contactId ?? contact_id) }))
    return data({ tasks: rows, ...(found.length === 100 && { note: 'Only the first 100 tasks were read. Tell the person if that matters.' }) }, count(rows.length, 'task'))
  },
  async create_task({ contact_id, title, due_at, details }) {
    const { account_id: id } = known(contact_id)
    const due = momentOf(id, due_at)
    const { task } = await call(id, 'POST', `/contacts/${enc(contact_id)}/tasks`, { body: { title, dueDate: new Date(due).toISOString(), completed: false, ...(details && { body: details }) } })
    if (task) remember('contact_tasks', id, [{ id: idOf(task), title, contact_id }])
    return data({ id: task && idOf(task), due: when(id, due) }, `Due ${when(id, due)}`)
  },
  async complete_task({ task_id, done }) {
    const { account_id: id, contact_id } = recall<{ account_id: string; contact_id: string }>('contact_tasks', task_id)!
    await call(id, 'PUT', `/contacts/${enc(contact_id)}/tasks/${enc(task_id)}/completed`, { body: { completed: done } })
    return data({ done }, done ? 'Marked as done' : 'Opened again')
  },
  list_items: ({ sub_account_id: id, kind }) => (kind === 'scheduled_messages' ? Promise.resolve(laterMessages(id)) : LISTING[kind as Exclude<ListKind, 'scheduled_messages'>](id)),
  async list_submissions({ sub_account_id: id, kind, item_id, days = 30 }) {
    const { submissions = [], meta } = await call(id, 'GET', `/${kind}/submissions`, { query: { locationId: id, limit: 100, page: 1, [kind === 'forms' ? 'formId' : 'surveyId']: item_id, startAt: new Date(Date.now() - days * DAY).toISOString().slice(0, 10), endAt: new Date(Date.now() + DAY).toISOString().slice(0, 10) } })
    const rows = (submissions as Json[]).map((row) => {
      // What the browser added by itself (address, page, tracking) is of no use here.
      const answers = Object.fromEntries(Object.entries((row.others ?? {}) as Json).filter(([key, value]) => ['string', 'number', 'boolean'].includes(typeof value) && !/^(eventData|fieldsOriSequance|formId|surveyId|location_?id|sessionId|submissionId|signatureHash|ip|__)/i.test(key)).map(([key, value]) => [key, String(value).slice(0, 500)]))
      return { contact_id: row.contactId, contact: row.name || row.email || 'Unknown', email: row.email, answers, at: when(id, moment(row.createdAt)) }
    })
    const total = Number(meta?.total ?? rows.length)
    return data({ answers: rows, ...partly(rows.length, rows.length, total, 'answers') }, count(total, 'answer'))
  },
  async free_times({ sub_account_id: id, calendar, days = 7 }) {
    const list = await calendars(id)
    if (!list.length) throw new GhlError('This sub-account has no active calendar yet. Create one in GoHighLevel first, under Calendars.')
    const chosen = calendar ? list.find((item) => same(item.name, calendar)) : list.length === 1 ? list[0] : undefined
    if (!chosen) throw new GhlError(`${calendar ? `There is no active calendar called ${calendar}` : 'There is more than one calendar, so say which one'}. The calendars are: ${list.map((item) => item.name).join(', ')}.`)
    const timeZone = zoneOf(id)
    const answer = await call(id, 'GET', `/calendars/${enc(chosen.id)}/free-slots`, { query: { startDate: Date.now(), endDate: Date.now() + days * DAY, timezone: timeZone } })
    const open = Object.entries(answer).flatMap(([day, value]) => {
      const slots = (value as Json)?.slots
      return /^\d{4}-\d\d-\d\d$/.test(day) && slots?.length ? [[day, (slots as string[]).map((slot) => new Date(slot).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(timeZone && { timeZone }) }))] as const] : []
    })
    return data({ calendar: chosen.name, open_times: Object.fromEntries(open), ...(timeZone && { clock: timeZone }) }, `${count(open.length, 'day')} with open times`)
  },
  async save_custom_value({ sub_account_id: id, name, value }) {
    const old = (await customValues(id)).find((row) => same(row.name ?? '', name))
    await (old ? call(id, 'PUT', `/locations/${enc(id)}/customValues/${enc(idOf(old))}`, { body: { name: old.name, value } }) : call(id, 'POST', `/locations/${enc(id)}/customValues`, { body: { name, value } }))
    return data({ saved: true, was_there: !!old, ...(old && { before: old.value ?? '' }) }, old ? `Changed ${old.name}` : `Added ${name}`)
  },
  async change_workflow({ contact_id, workflow_id, action }) {
    const { account_id: id } = known(contact_id)
    await call(id, action === 'add' ? 'POST' : 'DELETE', `/contacts/${enc(contact_id)}/workflow/${enc(workflow_id)}`, { body: {} })
    return data({ done: true }, action === 'add' ? 'Added to the workflow' : 'Taken out of the workflow')
  },
  async create_product({ sub_account_id: id, name, type, price, every, description }) {
    const made = await call(id, 'POST', '/products/', { body: { name, productType: type.toUpperCase(), locationId: id, ...(description && { description }) } })
    const product = idOf(made.product ?? made)
    try {
      await call(id, 'POST', `/products/${enc(product)}/price`, { body: { name, type: every ? 'recurring' : 'one_time', currency: 'USD', amount: price, locationId: id, ...(every && { recurring: { interval: every, intervalCount: 1 } }) } })
    } catch (error) {
      if (!(error instanceof GhlError)) throw error
      return data({ id: product, price: `The product was added, but its price was not. ${error.message}` }, `Added ${name}, without its price`)
    }
    return data({ id: product }, `Added ${name}`)
  },
  async save_draft({ sub_account_id: id, kind, title, content, subject }) {
    if (kind === 'social_post') {
      await call(id, 'POST', `/social-media-posting/${enc(id)}/posts`, { body: { type: 'post', status: 'draft', summary: content, accountIds: [], media: [] } })
      return data({ saved: true, status: 'draft', where: 'Marketing > Social Planner' }, 'Saved as a draft')
    }
    if (kind === 'email_template') {
      const made = await call(id, 'POST', `/emails/locations/${enc(id)}/templates`, { body: { name: title, editorType: 'html', editorContent: toHtml(content), ...(subject && { subjectLine: subject }) } })
      return data({ id: idOf(made), saved: true, where: 'Marketing > Emails > Templates' }, 'Saved as a template')
    }
    const [blog] = await sites(id)
    if (!blog) throw new GhlError('This sub-account has no blog yet. Create one in GoHighLevel first, under Sites > Blogs.')
    const slug = `${title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70)}-${Date.now().toString(36)}`
    const { data: post = {} } = await call(id, 'POST', '/blogs/posts', { body: { blogId: idOf(blog), locationId: id, title, rawHTML: toHtml(content), status: 'DRAFT', urlSlug: slug } })
    return data({ id: idOf(post), saved: true, status: 'draft', blog: blog.name, where: 'Sites > Blogs' }, 'Saved as a draft')
  },
  async schedule_message({ contact_id, channel, send_at, subject, body }) {
    const { account_id: id, name } = known(contact_id)
    const at = momentOf(id, send_at)
    if (at < Date.now() + 60_000) throw new GhlError('That time has passed or is too close. Pick a later time.')
    const made = await call(id, 'POST', '/conversations/messages', { body: { type: channel, contactId: contact_id, scheduledTimestamp: Math.floor(at / 1000), ...(channel === 'Email' ? { subject: subject || 'Message for you', html: inHtml(body) } : { message: body }) } })
    const messageId = String((channel === 'Email' ? made.emailMessageId : undefined) ?? made.messageId ?? '')
    if (messageId) saveLater({ id: messageId, account_id: id, contact_id, contact: name, channel, subject: subject ?? '', body, send_at: at })
    return data({ message_id: messageId, goes_at: when(id, at) }, `Goes out ${when(id, at)}`)
  },
  async cancel_message({ message_id }) {
    const row = later(message_id)
    await call(row.account_id, 'DELETE', `/conversations/messages/${row.channel === 'Email' ? 'email/' : ''}${enc(message_id)}/schedule`)
    run('DELETE FROM later_messages WHERE id = ?', message_id)
    return data({ cancelled: true }, 'Cancelled')
  },
  async bulk_message({ sub_account_id: id, contact_ids, channel, subject, body }, { signal }) {
    const ids = [...new Set(contact_ids as string[])]
    const left: string[] = []
    const failed: string[] = []
    let sent = 0
    let ended = ''
    // One after the other, so that stopping really stops and nobody gets a message twice.
    for (const contactId of ids) {
      if (signal?.aborted) { ended = 'The person pressed Stop.'; break }
      const name = known(contactId).name
      try {
        const { contact } = await call(id, 'GET', `/contacts/${enc(contactId)}`)
        keepContacts(id, [contact])
        if (silent(contact, channel)) { left.push(`${name}: asked not to be contacted`); continue }
        if (!phoneOrMail(contact, channel)) { left.push(`${name}: no ${channel === 'SMS' ? 'phone number' : 'email address'}`); continue }
        const text = personal(body, fullName(contact))
        await call(id, 'POST', '/conversations/messages', { body: { type: channel, contactId, ...(channel === 'Email' ? { subject: personal(subject || 'Message for you', fullName(contact)), html: inHtml(text) } : { message: text }) } })
        sent++
      } catch (error) {
        if (!(error instanceof GhlError)) throw error
        failed.push(`${name}: ${error.message}`)
        // A token or a limit that stops one stops them all.
        if ([401, 403, 429].includes(error.status) || failed.length >= 5) { ended = 'Stopped early, because GoHighLevel kept refusing.'; break }
      }
    }
    const missed = ids.length - sent - left.length - failed.length
    const answer = data({ sent, left_out: left, failed, ...(ended && { ended, not_tried: missed }), advice: 'Do not send this again to people it already went to.' }, `Sent to ${sent} of ${ids.length}`)
    return sent || !failed.length ? answer : { ...answer, isError: true }
  },
  async bulk_tag({ sub_account_id: id, contact_ids, add, remove }) {
    const contacts = [...new Set(contact_ids as string[])]
    const done: Json = {}
    for (const [way, tags] of [['add', add], ['remove', remove]] as const) {
      if (!tags?.length) continue
      try {
        const answer = await call(id, 'POST', `/contacts/bulk/tags/update/${way}`, { body: { contacts, tags, locationId: id } })
        done[way] = { tags, problems: Number(answer.errorCount ?? 0) }
      } catch (error) {
        if (error instanceof GhlError && done.add) throw new GhlError(`The new tags were added, but the old ones were not removed. ${error.message}`)
        throw error
      }
    }
    return data({ contacts: contacts.length, ...done }, `Changed ${count(contacts.length, 'contact')}`)
  },
}
