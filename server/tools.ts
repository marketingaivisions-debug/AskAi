import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import type { ApprovalMode, Area, Question, Risk } from '../shared/types.ts'
import { accessProblem, listAccounts } from './accounts.ts'
import { addHistory, all, filesDir, getSettings, newId, one, run } from './db.ts'
import { ghlConnected, GhlError } from './ghl.ts'
import { liveMore } from './live-more.ts'
import { liveOwner } from './live-owner.ts'
import { live, refreshAccounts } from './live.ts'
import {
  accountId, accountName, contact, contactId, contactName, contactView, count, data, dateTime, day, define, latest, money, NotFound, owned, saveAsset, stage, stageOf, startOf, sumOf, totals, unanswered, update, when,
  type Contact, type Tool, type ToolContext, type ToolOutcome,
} from './tool-kit.ts'
import { moreTools } from './tools-more.ts'
import { ownerTools } from './tools-owner.ts'

/** A person who can sign in. How many other sub-accounts they work in is only known for real ones. */
interface User { account_id: string; name: string; type?: string; others?: number }
function user(id: string): User {
  const row = owned<User>('users', id)
  if (row.type === 'agency') throw new NotFound(`${row.name} belongs to the agency itself. That is changed in GoHighLevel, in the agency view under Settings > Team.`)
  return row
}

/** The tools every service gets. The rest are in tools-more.ts and tools-owner.ts. */
const tools: Tool[] = [
  // Reading
  define({
    name: 'list_sub_accounts', risk: 'free',
    description: 'List the agency\'s sub-accounts with their id, city, industry, and whether Ask AI may work in them. Start here when you only know a name.',
    schema: z.object({ search: z.string().optional().describe('Part of a name, city or industry') }),
    label: ({ search }) => (search ? `Looked for sub-accounts matching "${search}"` : 'Listed sub-accounts'),
    run: async ({ search }) => {
      const real = ghlConnected()
      if (real) await refreshAccounts()
      const term = search?.toLowerCase() ?? ''
      const rows = listAccounts().filter((row) => `${row.name} ${row.city} ${row.industry}`.toLowerCase().includes(term))
      const list = rows.slice(0, 200).map(({ levelId, askAi, plan, users, industry, ...row }) => ({ ...row, ...(!real && { industry, plan, users }), ask_ai_enabled: askAi, access_level: levelId.replace('level_', '') }))
      return data(rows.length > list.length ? { total: rows.length, note: 'Only the first 200 are listed. Search by name for others.', sub_accounts: list } : list, `${count(rows.length, 'sub-account')} found`)
    },
  }),
  define({
    name: 'get_sub_account', risk: 'free', area: 'account', needs: 'view', account: (i) => i.sub_account_id,
    description: 'Get one sub-account\'s contact details, plan, pipeline totals by stage, unanswered conversations, upcoming appointments and unpaid invoices.',
    schema: z.object({ sub_account_id: accountId }),
    label: (i) => `Opened ${accountName(i.sub_account_id)}`,
    run: ({ sub_account_id: id }) => {
      const row = one<Record<string, string | number>>(
        'SELECT a.id, a.name, a.city, a.industry, a.email, a.phone, p.name AS plan, p.price AS plan_price_per_month FROM accounts a JOIN plans p ON p.id = a.plan_id WHERE a.id = ?', id)!
      const totals = {
        contacts: one<{ n: number }>('SELECT COUNT(*) AS n FROM contacts WHERE account_id = ?', id)!.n,
        pipeline: all('SELECT stage, COUNT(*) AS deals, SUM(value) AS value FROM opportunities WHERE account_id = ? GROUP BY stage', id),
        unanswered_conversations: unanswered(id).length,
        upcoming_appointments: one<{ n: number }>(`SELECT COUNT(*) AS n FROM appointments WHERE account_id = ? AND status = 'Booked' AND starts_at > ?`, id, Date.now())!.n,
        unpaid_invoices: one(`SELECT COUNT(*) AS invoices, COALESCE(SUM(amount), 0) AS total FROM invoices WHERE account_id = ? AND status IN ('Due', 'Overdue')`, id),
      }
      return data({ ...row, ...totals }, `${row.name}: ${count(totals.contacts, 'contact')}`)
    },
  }),
  define({
    name: 'list_plans', risk: 'free',
    description: 'List the plans the agency sells, with monthly price in US dollars and what each includes.',
    schema: z.object({}),
    label: () => 'Listed plans',
    run: () => {
      const rows = all<{ id: string; name: string; price: number; includes: string }>(`SELECT * FROM plans WHERE id != 'plan_ghl' ORDER BY price`)
      return data(rows.map((row) => ({ ...row, includes: JSON.parse(row.includes) })), count(rows.length, 'plan'))
    },
  }),
  define({
    name: 'list_users', risk: 'free', area: 'users', needs: 'view', account: (i) => i.sub_account_id,
    description: 'List the people who can sign in to a sub-account, with email and role.',
    schema: z.object({ sub_account_id: accountId }),
    label: (i) => `Listed users in ${accountName(i.sub_account_id)}`,
    run: (i) => {
      const rows = all('SELECT id, name, email, role FROM users WHERE account_id = ? ORDER BY name', i.sub_account_id)
      return data(rows, count(rows.length, 'user'))
    },
  }),
  define({
    name: 'search_contacts', risk: 'free', area: 'contacts', needs: 'view', account: (i) => i.sub_account_id,
    description: 'Search one sub-account\'s contacts by part of a name, email or phone number, or by tag. With neither, returns every contact.',
    schema: z.object({ sub_account_id: accountId, query: z.string().optional(), tag: z.string().optional() }),
    label: (i) => `Searched contacts in ${accountName(i.sub_account_id)}`,
    run: ({ sub_account_id, query = '', tag }) => {
      const rows = all<Contact>('SELECT * FROM contacts WHERE account_id = ? ORDER BY name', sub_account_id)
        .filter((row) => `${row.name} ${row.email} ${row.phone}`.toLowerCase().includes(query.toLowerCase()))
        .filter((row) => !tag || (JSON.parse(row.tags) as string[]).some((item) => item.toLowerCase() === tag.toLowerCase()))
      return data(rows.map(contactView), `${count(rows.length, 'contact')} found`)
    },
  }),
  define({
    name: 'get_contact', risk: 'free', area: 'contacts', needs: 'view', account: (i) => contact(i.contact_id).account_id,
    description: 'Get one contact with notes, recent messages, opportunities, appointments and invoices.',
    schema: z.object({ contact_id: contactId }),
    label: (i) => `Opened ${contact(i.contact_id).name}`,
    run: (i) => {
      const row = contact(i.contact_id)
      const visible = (area: Area) => !accessProblem(row.account_id, area, 'view')
      return data({
        ...contactView(row), sub_account_id: row.account_id, notes: JSON.parse(row.notes),
        ...(visible('conversations') && { messages: all<{ direction: string; channel: string; body: string; created_at: number }>('SELECT direction, channel, body, created_at FROM inbox WHERE contact_id = ? ORDER BY created_at', row.id).map((m) => ({ from: m.direction === 'in' ? row.name : 'us', channel: m.channel, body: m.body, at: when(m.created_at) })) }),
        ...(visible('opportunities') && { opportunities: all('SELECT id, title, value, stage FROM opportunities WHERE contact_id = ?', row.id) }),
        ...(visible('calendar') && { appointments: all<{ id: string; title: string; starts_at: number; status: string }>('SELECT id, title, starts_at, status FROM appointments WHERE contact_id = ?', row.id).map((a) => ({ ...a, starts_at: when(a.starts_at) })) }),
        ...(visible('tasks') && { open_tasks: all<{ id: string; title: string; due_at: number }>('SELECT id, title, due_at FROM contact_tasks WHERE contact_id = ? AND done = 0 ORDER BY due_at', row.id).map(({ due_at, ...task }) => ({ ...task, due: when(due_at) })) }),
        ...(visible('invoices') && { invoices: all('SELECT id, description, amount, status FROM invoices WHERE contact_id = ?', row.id) }),
      }, row.name)
    },
  }),
  define({
    name: 'list_opportunities', risk: 'free', area: 'opportunities', needs: 'view', account: (i) => i.sub_account_id,
    description: 'List deals in a sub-account\'s pipeline with contact, value in US dollars, stage and days since the last change. Totals included.',
    schema: z.object({ sub_account_id: accountId, stage: stage.optional() }),
    label: (i) => `Read the pipeline in ${accountName(i.sub_account_id)}`,
    run: (i) => {
      const wanted = i.stage && stageOf(i.sub_account_id, i.stage)
      const rows = all<{ stage: string; value: number; updated_at: number }>(
        `SELECT o.id, o.title, o.value, o.stage, o.contact_id, c.name AS contact, o.updated_at FROM opportunities o JOIN contacts c ON c.id = o.contact_id WHERE o.account_id = ? ORDER BY o.value DESC`, i.sub_account_id)
        .filter((row) => !wanted || row.stage === wanted)
        .map(({ updated_at, ...row }) => ({ ...row, days_since_change: Math.floor((Date.now() - updated_at) / 86_400_000) }))
      const value = sumOf(rows, (row) => row.value)
      return data({ total_value: value, totals: totals(rows, (row) => row.stage, 'deals', 'value', (row) => row.value), deals: rows }, `${count(rows.length, 'deal')}, ${money(value)}`)
    },
  }),
  define({
    name: 'list_conversations', risk: 'free', area: 'conversations', needs: 'view', account: (i) => i.sub_account_id,
    description: 'List conversations in a sub-account with the latest message, newest first. Can return only the ones waiting for an answer.',
    schema: z.object({ sub_account_id: accountId, unanswered_only: z.boolean().optional() }),
    label: (i) => `Read conversations in ${accountName(i.sub_account_id)}`,
    run: (i) => {
      const rows = i.unanswered_only ? unanswered(i.sub_account_id) : latest(i.sub_account_id)
      return data(rows.map((row) => ({ contact_id: row.contact_id, contact: row.name, channel: row.channel, waiting_for_answer: row.direction === 'in', last_message: row.body, at: when(row.created_at) })), count(rows.length, 'conversation'))
    },
  }),
  define({
    name: 'list_appointments', risk: 'free', area: 'calendar', needs: 'view', account: (i) => i.sub_account_id,
    description: 'List a sub-account\'s appointments in time order. Defaults to upcoming ones.',
    schema: z.object({ sub_account_id: accountId, include_past: z.boolean().optional() }),
    label: (i) => `Checked the calendar in ${accountName(i.sub_account_id)}`,
    run: (i) => {
      const rows = all<{ starts_at: number }>(
        `SELECT p.id, p.title, p.starts_at, p.status, p.contact_id, c.name AS contact FROM appointments p JOIN contacts c ON c.id = p.contact_id WHERE p.account_id = ? AND p.starts_at > ? ORDER BY p.starts_at`,
        i.sub_account_id, i.include_past ? 0 : Date.now()).map((row) => ({ ...row, starts_at: when(row.starts_at) }))
      return data(rows, count(rows.length, 'appointment'))
    },
  }),
  define({
    name: 'list_invoices', risk: 'free', area: 'invoices', needs: 'view', account: (i) => i.sub_account_id,
    description: 'List a sub-account\'s invoices with contact, amount in US dollars and status. Totals included.',
    schema: z.object({ sub_account_id: accountId, status: z.enum(['Draft', 'Due', 'Overdue', 'Paid']).optional() }),
    label: (i) => `Read invoices in ${accountName(i.sub_account_id)}`,
    run: (i) => {
      const rows = all<{ status: string; amount: number; created_at: number }>(
        `SELECT v.id, v.description, v.amount, v.status, v.contact_id, c.name AS contact, v.created_at FROM invoices v JOIN contacts c ON c.id = v.contact_id WHERE v.account_id = ? ORDER BY v.created_at DESC`, i.sub_account_id)
        .filter((row) => !i.status || row.status === i.status).map(({ created_at, ...row }) => ({ ...row, created: day(created_at) }))
      const unpaid = rows.filter((row) => row.status === 'Due' || row.status === 'Overdue')
      return data({ totals: totals(rows, (row) => row.status, 'invoices', 'amount', (row) => row.amount), unpaid_total: sumOf(unpaid, (row) => row.amount), invoices: rows }, `${count(rows.length, 'invoice')}, ${money(sumOf(rows, (row) => row.amount))}`)
    },
  }),

  // Changing
  define({
    name: 'create_sub_account', risk: 'change',
    description: 'Create a new sub-account under the agency. Samples need a plan id from list_plans; real ones do not.',
    schema: z.object({ name: z.string().min(1), city: z.string().optional(), industry: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), plan_id: z.string().optional() }),
    label: (i) => `Create the sub-account ${i.name}`,
    details: (i) => {
      const plan = one<{ name: string }>('SELECT name FROM plans WHERE id = ?', i.plan_id ?? '')?.name
      if (!ghlConnected() && !plan) throw new NotFound(i.plan_id ? `There is no plan with the id ${i.plan_id}.` : 'A sample sub-account needs a plan. Look one up with list_plans.')
      return [['Plan', ghlConnected() ? undefined : plan], ['City', i.city], ['Industry', i.industry], ['Email', i.email], ['Phone', i.phone]]
    },
    run: (i) => {
      const id = newId('acc')
      run('INSERT INTO accounts (id, name, city, industry, email, phone, plan_id, level_id, ask_ai, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
        id, i.name, i.city ?? '', i.industry ?? '', i.email ?? '', i.phone ?? '', i.plan_id!, 'level_assistant', Date.now())
      return data({ id, name: i.name, ask_ai_access: 'read only until the person changes it in Agency admin' }, `Created ${i.name}`)
    },
  }),
  define({
    name: 'update_sub_account', risk: 'change', area: 'account', needs: 'edit', account: (i) => i.sub_account_id,
    description: 'Change a sub-account\'s name, city, industry, email, phone or plan. Send only the fields that change.',
    schema: z.object({ sub_account_id: accountId, name: z.string().min(1).optional(), city: z.string().optional(), industry: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), plan_id: z.string().optional() }),
    label: (i) => `Update ${accountName(i.sub_account_id)}`,
    details: ({ sub_account_id: _, ...changes }) => {
      if (ghlConnected() && (changes.plan_id !== undefined || changes.industry !== undefined)) throw new NotFound('The plan and the industry of a real sub-account cannot be changed from here. That is done in GoHighLevel, in the agency view under Sub-Accounts.')
      return Object.entries(changes).map(([key, value]) => [key.replace('_id', '').replace(/^./, (c) => c.toUpperCase()), value])
    },
    run: ({ sub_account_id, ...changes }) => {
      if (changes.plan_id && !one('SELECT id FROM plans WHERE id = ?', changes.plan_id)) throw new NotFound(`There is no plan with the id ${changes.plan_id}.`)
      update('accounts', sub_account_id, changes)
      return data({ updated: Object.keys(changes) }, `Updated ${accountName(sub_account_id)}`)
    },
  }),
  define({
    name: 'create_user', risk: 'change', always: 'told', capability: 'owner', area: 'users', needs: 'edit', account: (i) => i.sub_account_id,
    description: 'Add a person who can sign in to a sub-account. Only when told to. Never ask for a password.',
    schema: z.object({ sub_account_id: accountId, name: z.string().min(1), email: z.string().refine((text) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text), 'Give a whole email address.'), role: z.enum(['Admin', 'User']) }),
    label: (i) => `Add the user ${i.name}`,
    details: (i) => [['Sub-account', accountName(i.sub_account_id)], ['Email', i.email], ['Role', i.role], ['Good to know', ghlConnected() ? 'They choose their own password with "Forgot password" on the sign-in page.' : undefined]],
    run: (i) => {
      const id = newId('usr')
      run('INSERT INTO users (id, account_id, name, email, role) VALUES (?, ?, ?, ?, ?)', id, i.sub_account_id, i.name, i.email, i.role)
      return data({ id }, `Added ${i.name}`)
    },
  }),
  define({
    name: 'update_user', risk: 'change', always: 'told', capability: 'owner', area: 'users', needs: 'edit', account: (i) => user(i.user_id).account_id,
    description: 'Change a user\'s name, email or role, only when told to. Send only the fields that change.',
    schema: z.object({ user_id: z.string(), name: z.string().min(1).optional(), email: z.string().optional(), role: z.enum(['Admin', 'User']).optional() }),
    label: (i) => `Update the user ${user(i.user_id).name}`,
    details: (i) => {
      const { account_id, others = 0 } = user(i.user_id)
      if (i.email && ghlConnected()) throw new NotFound('GoHighLevel does not let other apps change the email address someone signs in with. That is done in GoHighLevel, under Settings > My Staff.')
      return [['Sub-account', accountName(account_id)], ['Name', i.name], ['Email', i.email], ['Role', i.role], ['Good to know', others ? `This person works in ${count(others, 'other sub-account')} too, and this counts there as well.` : undefined]]
    },
    run: ({ user_id, ...changes }) => {
      update('users', user_id, changes)
      return data({ updated: Object.keys(changes) }, 'User updated')
    },
  }),
  define({
    name: 'create_contact', risk: 'change', area: 'contacts', needs: 'edit', account: (i) => i.sub_account_id,
    description: 'Add a contact to a sub-account.',
    schema: z.object({ sub_account_id: accountId, name: z.string().min(1), email: z.string().optional(), phone: z.string().optional(), tags: z.array(z.string()).optional(), note: z.string().optional() }),
    label: (i) => `Create the contact ${i.name}`,
    details: (i) => [['Sub-account', accountName(i.sub_account_id)], ['Email', i.email], ['Phone', i.phone], ['Tags', i.tags?.join(', ')], ['Note', i.note]],
    run: (i) => {
      const id = newId('con')
      run('INSERT INTO contacts (id, account_id, name, email, phone, tags, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, i.sub_account_id, i.name, i.email ?? '', i.phone ?? '', JSON.stringify(i.tags ?? []), JSON.stringify(i.note ? [i.note] : []), Date.now())
      return data({ id }, `Created ${i.name}`)
    },
  }),
  define({
    name: 'update_contact', risk: 'change', area: 'contacts', needs: 'edit', account: (i) => contact(i.contact_id).account_id,
    description: 'Change a contact\'s name, email, phone or tags, or add a note. Tags replace the current list. Send only what changes.',
    schema: z.object({ contact_id: contactId, name: z.string().min(1).optional(), email: z.string().optional(), phone: z.string().optional(), tags: z.array(z.string()).optional(), add_note: z.string().optional() }),
    label: (i) => `Update ${contact(i.contact_id).name}`,
    details: (i) => [['Sub-account', accountName(contact(i.contact_id).account_id)], ['Name', i.name], ['Email', i.email], ['Phone', i.phone], ['Tags', i.tags?.join(', ')], ['New note', i.add_note]],
    run: ({ contact_id, add_note, tags, ...changes }) => {
      const row = contact(contact_id)
      update('contacts', contact_id, {
        ...changes,
        ...(tags && { tags: JSON.stringify(tags) }),
        ...(add_note && { notes: JSON.stringify([...JSON.parse(row.notes), add_note]) }),
      })
      return data(contactView(contact(contact_id)), `Updated ${contact(contact_id).name}`)
    },
  }),
  define({
    name: 'create_opportunity', risk: 'change', area: 'opportunities', needs: 'edit', account: (i) => contact(i.contact_id).account_id,
    description: 'Add a deal to the pipeline for an existing contact. Value is in whole US dollars.',
    schema: z.object({ contact_id: contactId, title: z.string().min(1), value: z.number().int().min(0), stage }),
    label: (i) => `Add the deal ${i.title}`,
    details: (i) => [['Contact', contact(i.contact_id).name], ['Value', money(i.value)], ['Stage', stageOf(contact(i.contact_id).account_id, i.stage)]],
    run: (i) => {
      const id = newId('opp')
      run('INSERT INTO opportunities (id, account_id, contact_id, title, value, stage, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, contact(i.contact_id).account_id, i.contact_id, i.title, i.value, stageOf(contact(i.contact_id).account_id, i.stage), Date.now())
      return data({ id }, `Added ${i.title}`)
    },
  }),
  define({
    name: 'update_opportunity', risk: 'change', area: 'opportunities', needs: 'edit', account: (i) => owned<{ account_id: string }>('opportunities', i.opportunity_id).account_id,
    description: 'Move a deal to another stage, or change its title or value. Send only what changes.',
    schema: z.object({ opportunity_id: z.string(), title: z.string().min(1).optional(), value: z.number().int().min(0).optional(), stage: stage.optional() }),
    label: (i) => `Update the deal ${owned<{ account_id: string; title: string }>('opportunities', i.opportunity_id).title}`,
    details: (i) => {
      const deal = owned<{ account_id: string; contact_id: string; stage: string; value: number }>('opportunities', i.opportunity_id)
      return [['Contact', contactName(deal.contact_id)], ['Stage', i.stage && `${deal.stage} → ${stageOf(deal.account_id, i.stage)}`], ['Value', i.value === undefined ? undefined : `${money(deal.value)} → ${money(i.value)}`], ['Title', i.title]]
    },
    run: ({ opportunity_id, stage: wanted, ...changes }) => {
      const { account_id } = owned<{ account_id: string }>('opportunities', opportunity_id)
      update('opportunities', opportunity_id, { ...changes, ...(wanted && { stage: stageOf(account_id, wanted) }), updated_at: Date.now() })
      return data({ updated: [...Object.keys(changes), ...(wanted ? ['stage'] : [])] }, 'Deal updated')
    },
  }),
  define({
    name: 'book_appointment', risk: 'change', area: 'calendar', needs: 'edit', account: (i) => contact(i.contact_id).account_id,
    description: 'Book an appointment for an existing contact. Check list_appointments first so times do not clash.',
    schema: z.object({ contact_id: contactId, title: z.string().min(1), starts_at: dateTime.describe('Local date and time, such as 2027-01-15T14:30'), calendar: z.string().optional().describe('Calendar name, if there are several') }),
    label: (i) => `Book ${i.title}`,
    details: (i) => [['Contact', contact(i.contact_id).name], ['When', startOf(contact(i.contact_id).account_id, i.starts_at)], ['Calendar', i.calendar]],
    run: (i) => {
      const id = newId('apt')
      run('INSERT INTO appointments (id, account_id, contact_id, title, starts_at, status) VALUES (?, ?, ?, ?, ?, ?)', id, contact(i.contact_id).account_id, i.contact_id, i.title, Date.parse(i.starts_at), 'Booked')
      return data({ id }, `Booked for ${when(Date.parse(i.starts_at))}`)
    },
  }),
  define({
    name: 'update_appointment', risk: 'change', area: 'calendar', needs: 'edit', account: (i) => owned<{ account_id: string }>('appointments', i.appointment_id).account_id,
    description: 'Move or cancel an appointment, or mark how it went.',
    schema: z.object({ appointment_id: z.string(), starts_at: dateTime.optional(), status: z.enum(['Booked', 'Completed', 'No show', 'Cancelled']).optional() }),
    label: (i) => `Update the appointment ${owned<{ account_id: string; title: string }>('appointments', i.appointment_id).title}`,
    details: (i) => {
      const visit = owned<{ account_id: string; contact_id: string }>('appointments', i.appointment_id)
      return [['Contact', contactName(visit.contact_id)], ['New time', i.starts_at && startOf(visit.account_id, i.starts_at)], ['Status', i.status]]
    },
    run: (i) => {
      update('appointments', i.appointment_id, { ...(i.starts_at && { starts_at: Date.parse(i.starts_at) }), ...(i.status && { status: i.status }) })
      return data({ ok: true }, 'Appointment updated')
    },
  }),
  define({
    name: 'create_invoice', risk: 'change', area: 'invoices', needs: 'edit', account: (i) => contact(i.contact_id).account_id,
    description: 'Create a draft invoice for a contact. Amount is in whole US dollars. This does not send it or take payment.',
    schema: z.object({ contact_id: contactId, description: z.string().min(1), amount: z.number().int().positive() }),
    label: (i) => `Create a draft invoice for ${contact(i.contact_id).name}`,
    details: (i) => [['For', i.description], ['Amount', money(i.amount)]],
    run: (i) => {
      const id = newId('inv')
      run('INSERT INTO invoices (id, account_id, contact_id, description, amount, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, contact(i.contact_id).account_id, i.contact_id, i.description, i.amount, 'Draft', Date.now())
      return data({ id }, `Draft for ${money(i.amount)}`)
    },
  }),

  // Messages and deletes
  define({
    name: 'send_message', risk: 'sensitive', area: 'conversations', needs: 'edit', account: (i) => contact(i.contact_id).account_id,
    description: 'Send an SMS or email to a contact. In a real sub-account it is really sent. In a sample it is only recorded.',
    schema: z.object({ contact_id: contactId, channel: z.enum(['SMS', 'Email']), subject: z.string().optional().describe('For email'), body: z.string().min(1) }),
    label: (i) => `Send ${i.channel === 'SMS' ? 'an SMS' : 'an email'} to ${contact(i.contact_id).name}`,
    details: (i) => {
      const { name, account_id, phone, email } = contact(i.contact_id)
      const to = i.channel === 'SMS' ? phone : email
      // GoHighLevel does not always give both, so this is only said about the samples and shown for real ones.
      if (!to && !ghlConnected()) throw new NotFound(`${name} has no ${i.channel === 'SMS' ? 'phone number' : 'email address'}.`)
      return [['Sub-account', accountName(account_id)], ['To', to || `${name} (${i.channel === 'SMS' ? 'phone number' : 'email address'} not known here)`], ['Subject', i.channel === 'Email' ? i.subject : undefined], ['Message', i.body]]
    },
    run: (i) => {
      run('INSERT INTO inbox (id, account_id, contact_id, direction, channel, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', newId('msg'), contact(i.contact_id).account_id, i.contact_id, 'out', i.channel, i.body, Date.now())
      return data({ recorded: true, delivered: false, reason: 'sample sub-account' }, 'Recorded in the sample conversation')
    },
  }),
  define({
    name: 'delete_contact', risk: 'sensitive', area: 'contacts', needs: 'delete', account: (i) => contact(i.contact_id).account_id,
    description: 'Permanently delete a contact with its messages, deals, appointments and invoices.',
    schema: z.object({ contact_id: contactId }),
    label: (i) => `Delete the contact ${contact(i.contact_id).name}`,
    details: (i) => [['Sub-account', accountName(contact(i.contact_id).account_id)], ['Also removes', 'Messages, deals, appointments and invoices']],
    run: (i) => {
      const { name } = contact(i.contact_id)
      run('DELETE FROM contacts WHERE id = ?', i.contact_id)
      return data({ deleted: true }, `Deleted ${name}`)
    },
  }),
  define({
    name: 'delete_opportunity', risk: 'sensitive', area: 'opportunities', needs: 'delete', account: (i) => owned<{ account_id: string }>('opportunities', i.opportunity_id).account_id,
    description: 'Permanently delete a deal. To record a deal that did not happen, move it to Lost instead.',
    schema: z.object({ opportunity_id: z.string() }),
    label: (i) => `Delete the deal ${owned<{ account_id: string; title: string }>('opportunities', i.opportunity_id).title}`,
    details: (i) => [['Contact', contactName(owned<{ account_id: string; contact_id: string }>('opportunities', i.opportunity_id).contact_id)]],
    run: (i) => {
      run('DELETE FROM opportunities WHERE id = ?', i.opportunity_id)
      return data({ deleted: true }, 'Deal deleted')
    },
  }),
  define({
    name: 'delete_user', risk: 'sensitive', always: 'told', capability: 'owner', area: 'users', needs: 'delete', account: (i) => user(i.user_id).account_id,
    description: 'Remove a person\'s sign-in from a sub-account, only when told to.',
    schema: z.object({ user_id: z.string() }),
    label: (i) => `Remove the user ${user(i.user_id).name}`,
    details: (i) => {
      const { account_id, others = 0 } = user(i.user_id)
      return [['Sub-account', accountName(account_id)], ['Good to know', others ? `They can still sign in to ${count(others, 'other sub-account')}.` : 'They cannot sign in any more after this.']]
    },
    run: (i) => {
      run('DELETE FROM users WHERE id = ?', i.user_id)
      return data({ deleted: true }, 'User removed')
    },
  }),

  // This app
  define({
    name: 'create_file', risk: 'free', capability: 'files',
    description: 'Save a text file the person can open and download from Assets, for example a report (.md), a table (.csv) or plain text (.txt). Use it when they ask for a file or the result is long enough to keep.',
    schema: z.object({ name: z.string().min(1).max(120).regex(/^[^\\/:*?"<>|]+\.(md|csv|txt|html|json)$/i, 'Use a simple name ending in .md, .csv, .txt, .html or .json'), content: z.string().min(1) }),
    label: (i) => `Create the file ${i.name}`,
    run: (i, { chatId }) => {
      const mime = { md: 'text/markdown', csv: 'text/csv', txt: 'text/plain', html: 'text/html', json: 'application/json' }[i.name.split('.').at(-1)!.toLowerCase()]!
      return { ...data({ saved: true, name: i.name }, `Saved ${i.name} to Assets`), file: saveAsset(i.name, mime, i.content, chatId) }
    },
  }),
  define({
    name: 'save_memory', risk: 'free', capability: 'memory',
    description: 'Remember one lasting fact or preference about the person for future chats. Use it when they ask you to remember something or state a clear lasting preference.',
    schema: z.object({ text: z.string().min(1).max(500) }),
    label: () => 'Saved a memory',
    run: (i) => {
      run('INSERT INTO memories (id, text, created_at) VALUES (?, ?, ?)', newId('mem'), i.text, Date.now())
      return data({ saved: true }, i.text)
    },
  }),
  define({
    name: 'read_skill', risk: 'free',
    description: 'Read the full instructions of one of the person\'s active skills. Do this before a task the skill describes.',
    schema: z.object({ name: z.string() }),
    label: (i) => `Read the skill ${i.name}`,
    run: (i) => {
      const skill = one<{ instructions: string }>('SELECT instructions FROM skills WHERE name = ? AND active = 1', i.name)
      if (!skill) throw new NotFound(`There is no active skill called ${i.name}.`)
      return { content: skill.instructions, summary: 'Instructions loaded' }
    },
  }),
  define({
    name: 'save_skill', risk: 'change', capability: 'skills',
    description: 'Save a reusable skill: a short name, one sentence on when to use it, and numbered instructions. Agree on the content with the person first.',
    schema: z.object({ name: z.string().min(1).max(60), description: z.string().min(1).max(300), instructions: z.string().min(1) }),
    label: (i) => `Save the skill ${i.name}`,
    details: (i) => [['When to use', i.description], ['Instructions', i.instructions]],
    run: (i) => {
      run(`INSERT INTO skills (id, name, description, instructions, active, updated_at) VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT (name) DO UPDATE SET description = excluded.description, instructions = excluded.instructions, updated_at = excluded.updated_at`,
        newId('skl'), i.name, i.description, i.instructions, Date.now())
      return data({ saved: true }, `Saved ${i.name}`)
    },
  }),
  define({
    name: 'read_project_file', risk: 'free',
    description: 'Read a file kept in this chat\'s project. Without a name, lists the files.',
    schema: z.object({ name: z.string().optional() }),
    label: (i) => (i.name ? `Read ${i.name}` : 'Listed project files'),
    run: (i, { projectId }) => {
      if (!projectId) throw new NotFound('This chat is not in a project.')
      const files = all<{ id: string; name: string; mime: string; size: number }>(`SELECT id, name, mime, size FROM files WHERE project_id = ? AND kind = 'project' ORDER BY name`, projectId)
      if (!i.name) return data(files.map(({ name, mime, size }) => ({ name, mime, size })), count(files.length, 'file'))
      const file = files.find((item) => item.name.toLowerCase() === i.name!.toLowerCase())
      if (!file) throw new NotFound(`There is no file called ${i.name} in this project.`)
      // Pictures and PDFs are stored in the chat by reference and filled in when sent (see chats.ts).
      if (file.mime.startsWith('image/')) return { content: [{ type: 'image', source: { type: 'local', id: file.id, media_type: file.mime } }] as never, summary: 'Picture opened' }
      if (file.mime === 'application/pdf') return { content: [{ type: 'document', source: { type: 'local', id: file.id, media_type: file.mime } }] as never, summary: 'PDF opened' }
      return { content: one<{ preview: string | null }>('SELECT preview FROM files WHERE id = ?', file.id)?.preview ?? readFileSync(join(filesDir, file.id), 'utf8'), summary: 'File read' }
    },
  }),
]

const everything = [...tools, ...moreTools, ...ownerTools]
const byName = new Map(everything.map((tool) => [tool.name, tool]))
const inReal = { ...live, ...liveMore, ...liveOwner }

/** These look at or change the agency as a whole, so a chat in one sub-account does not have them. */
const AGENCY = new Set(['list_sub_accounts', 'list_plans', 'create_sub_account'])
/** The tool list sent to the model. It is stored with each chat and never changes for that chat. */
export function toolDefinitions(inOneAccount = false): Anthropic.Beta.BetaTool[] {
  return everything.filter((tool) => !inOneAccount || !AGENCY.has(tool.name)).map((tool) => {
    const { $schema: _, ...schema } = z.toJSONSchema(tool.schema, { io: 'input' })
    return { name: tool.name, description: tool.description, input_schema: schema as Anthropic.Beta.BetaTool.InputSchema, eager_input_streaming: true }
  })
}

export interface ToolCheck {
  tool: string
  label: string
  risk: Risk
  details: [string, string][]
  /** Whether it acts on a real GoHighLevel account. */
  real: boolean
  always?: boolean | 'told'
  questions?: Question[]
  /** Why it cannot run, worded for the model. */
  problem: string | null
}
/** Why a chat in one sub-account may not do this. The app decides it, whatever the model was told or believes. */
function outside(only: string, tool: Tool, input: any): string | null {
  const place = accountName(only)
  if (AGENCY.has(tool.name) || (tool.area && !tool.account)) return `This chat works in ${place} only, and this is about the whole agency. The person can do it from the agency view.`
  if (tool.account && [tool.account(input)].flat().some((id) => id !== only)) return `This chat works in ${place} only, so it cannot reach other sub-accounts. For another one, the person can switch at the top of the page.`
  const others = tool.name === 'update_user' ? user(input.user_id).others ?? 0 : 0
  return others ? `This person works in ${count(others, 'other sub-account')} too, where the change would count as well. The person can do it from the agency view.` : null
}
/** Describes a call and says whether it is allowed at all. Approval is a separate question. */
export function checkCall(name: string, input: unknown, only?: string | null): ToolCheck {
  const tool = byName.get(name)
  const failed = (problem: string): ToolCheck => ({ tool: name, label: name.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase()), risk: tool?.risk ?? 'free', details: [], real: false, problem })
  if (!tool) return failed(`There is no tool called ${name}.`)
  const parsed = tool.schema.safeParse(input)
  if (!parsed.success) return failed(`The input was not valid. ${z.prettifyError(parsed.error)}`)
  const real = ghlConnected() && (!!tool.area || ['list_sub_accounts', 'list_plans', 'create_sub_account'].includes(name))
  try {
    const barred = only && outside(only, tool, parsed.data)
    if (barred) return failed(barred)
    const details = (tool.details?.(parsed.data) ?? [])
      .filter((row): row is [string, string | number] => row[1] !== undefined && row[1] !== '')
      .map(([key, value]): [string, string] => [key, String(value)])
    if (real && tool.risk !== 'free') details.unshift(['Runs in', 'GoHighLevel, in your real account'])
    const check = { tool: name, label: tool.label(parsed.data), risk: tool.risk, details, real, ...(tool.always && { always: tool.always }), ...(tool.questions && { questions: tool.questions(parsed.data) }) }
    const area = typeof tool.area === 'function' ? tool.area(parsed.data) : tool.area
    if (tool.capability && !getSettings().capabilities[tool.capability]) return { ...check, problem: 'This is switched off in Agency admin, under Capabilities.' }
    const accounts = area && tool.account ? [tool.account(parsed.data)].flat() : []
    return { ...check, problem: [...new Set(accounts)].map((id) => accessProblem(id, area!, tool.needs ?? 'view')).find(Boolean) ?? null }
  } catch (error) {
    if (error instanceof NotFound) return failed(error.message)
    throw error
  }
}
/** The tools that came later. Groq's free plan has no room for them. */
export const EXTRA = new Set([...moreTools, ...ownerTools].map((tool) => tool.name))
export function needsApproval(risk: Risk, mode: ApprovalMode, always: ToolCheck['always'] = false): boolean {
  if (always) return true
  if (risk === 'free' || mode === 'full') return false
  return mode === 'ask' || risk === 'sensitive'
}
/** Runs a call. Access is checked again here, because it can change while a chat waits for approval. */
export async function runCall(name: string, input: unknown, context: ToolContext): Promise<ToolOutcome> {
  const check = checkCall(name, input, context.accountId)
  if (check.problem) return { content: check.problem, isError: true, summary: check.problem }
  // What was approved for a sample must never happen for real.
  if (context.real !== undefined && context.real !== check.real) return { content: 'GoHighLevel was connected or disconnected since this was shown, so it did not run. Look the sub-account up again first.', isError: true, summary: 'Not run, because the GoHighLevel connection changed' }
  const tool = byName.get(name)!
  try {
    const work = ghlConnected() ? inReal[name] ?? tool.run : tool.run
    const outcome = await work(tool.schema.parse(input), context)
    if (tool.risk !== 'free' && !outcome.isError) addHistory('Ask AI', check.label)
    return outcome
  } catch (error) {
    if (error instanceof NotFound || error instanceof GhlError) return { content: error.message, isError: true, summary: error.message }
    if (context.signal?.aborted) return { content: 'The person pressed Stop, so this did not finish.', isError: true, summary: 'Stopped' }
    console.error(`Tool ${name} failed:`, error)
    return { content: 'The app hit an unexpected problem running this, so it did not complete.', isError: true, summary: 'Something went wrong in the app' }
  }
}
