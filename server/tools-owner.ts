// What used to be left to the person: rebilling, SaaS mode, invoices, coupons, pipelines, workflows and publishing.
// Ask AI does these only when told to, so every one is shown to the person first, whatever the approval mode. Real versions: live-owner.ts.
import { z } from 'zod'
import { all, one, run } from './db.ts'
import { ghlConnected, momentOf, recall } from './ghl.ts'
import { capital, cash } from './live.ts'
import { accountId, accountName, contact, contactName, count, data, dateTime, define, NotFound, owned, startOf, update, type Tool } from './tool-kit.ts'
import { saveItem, workflow } from './tools-more.ts'

/** What can be rebilled: GoHighLevel's own word for it, and ours. */
export const SERVICES = {
  phone: ['Phone', 'Phone calls and SMS'], email: ['Email', 'Email'], email_verification: ['EmailVerification', 'Email verification'], whatsapp: ['whatsApp', 'WhatsApp'],
  workflow_premium: ['workflow_premium_actions', 'Premium workflow steps'], workflow_ai: ['workflow_ai', 'Workflow AI'], content_ai: ['contentAI', 'Content AI'], conversation_ai: ['conversation_AI', 'Conversation AI'],
  voice_ai: ['voiceAI', 'Voice AI'], reviews_ai: ['reviewsAI', 'Reviews AI'], agent_studio: ['agentStudio', 'Agent Studio'], ask_ai: ['askai', "GoHighLevel's Ask AI"], ai_studio: ['aiStudio', 'AI Studio'], domains: ['domainPurchase', 'Domains'],
} as const
export type Service = keyof typeof SERVICES
const service = z.enum(Object.keys(SERVICES) as [Service, ...Service[]])

export const saveRebilling = (account: string, name: Service, on: boolean, markup: number) =>
  run(`INSERT INTO rebilling (account_id, service, enabled, markup, set_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (account_id, service) DO UPDATE SET enabled = excluded.enabled, markup = excluded.markup, set_at = excluded.set_at`, account, name, Number(on), markup, Date.now())
/** What was set from this app. GoHighLevel has no way to read it back. */
export const rebillingOf = (account: string) => all<{ service: Service; enabled: number; markup: number }>('SELECT service, enabled, markup FROM rebilling WHERE account_id = ? ORDER BY service', account)
  .map((row) => ({ service: SERVICES[row.service][1], rebilling: row.enabled ? 'on' : 'off', ...(row.enabled && { markup_percent: row.markup }) }))

const SAAS = {
  turn_on: ['Turn on SaaS mode for', 'It becomes a paying client of yours in GoHighLevel. Rebilling can be set after that.'],
  turn_off: ['Turn off SaaS mode for', 'Rebilling only works in SaaS mode, so it stops too. The sub-account itself stays.'],
  pause: ['Pause', 'Its users cannot work in it until you resume it.'],
  resume: ['Resume', 'Its users can work in it again.'],
} as const

/** A plan with its price, as the person knows it. */
function planOf(id: string, every: 'month' | 'year'): string {
  if (!ghlConnected()) {
    const row = one<{ name: string; price: number }>(`SELECT name, price FROM plans WHERE id = ? AND id != 'plan_ghl'`, id)
    if (!row) throw new NotFound(`There is no plan with the id ${id}. Use list_plans.`)
    if (every === 'year') throw new NotFound('The sample plans are only paid by the month.')
    return `${row.name}, ${cash(row.price)} a month`
  }
  const row = recall<{ name: string; month?: string; year?: string }>('plans', id)
  if (!row) throw new NotFound(`There is no plan with the id ${id}. Look the plans up with list_plans first.`)
  if (!row[every]) throw new NotFound(`The plan ${row.name} has no price per ${every}.`)
  return `${row.name}, ${row[every]} a ${every}`
}

interface Bill { id: string; account_id: string; contact_id: string; status?: string; amount: number; still_to_pay?: number; currency?: string; description?: string; name?: string }
/** An invoice that can still be worked with. */
function bill(id: string): Bill {
  const row = owned<Bill>('invoices', id)
  if (row.status === 'Paid' || row.status === 'Void') throw new NotFound(`This invoice is already ${row.status === 'Paid' ? 'paid' : 'void'}.`)
  return row
}
const toPay = (row: Bill) => row.still_to_pay ?? row.amount
const billRows = (row: Bill): [string, string | undefined][] => [['Sub-account', accountName(row.account_id)], ['Contact', contactName(row.contact_id)], ['For', row.description ?? row.name], ['Amount', cash(toPay(row), row.currency)]]

/** The settings of a workflow step, which the AI writes as JSON because every kind of step has its own. */
export function fields(text: string | undefined, name: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text || '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  } catch { /* said below */ }
  throw new NotFound(`The fields of "${name}" are not a JSON object.`)
}
const shown = (value: Record<string, unknown>) => Object.entries(value).map(([key, item]) => `${key}: ${typeof item === 'string' ? item : Array.isArray(item) && item.every((part) => typeof part !== 'object') ? item.join(', ') : JSON.stringify(item)}`).join('; ')
const step = z.object({ type: z.string().min(1).max(100).describe('Its type, exactly as workflow_steps gives it'), name: z.string().min(1).max(200).describe('A short name in plain words'), fields: z.string().max(20_000).optional().describe('Its fields as a JSON object, such as {"body":"Hi {{contact.first_name}}"}') })
const PRACTICE = [
  { kind: 'trigger', type: 'contact_created', name: 'Contact created' },
  { kind: 'action', type: 'sms', name: 'Send SMS', fields: { body: 'text' } },
  { kind: 'action', type: 'add_contact_tag', name: 'Add tag', fields: { tags: ['text'] } },
]
/** These networks take no post without a picture or video, which this app does not send. */
const NEEDS_PICTURE = ['instagram', 'tiktok', 'tiktok-business', 'pinterest', 'youtube']
export const postTime = (account: string, text?: string) => {
  // GoHighLevel wants at least one minute, so "now" is a moment later.
  if (!text) return Date.now() + 2 * 60_000
  const at = momentOf(account, text)
  if (at < Date.now() + 2 * 60_000) throw new NotFound(`${startOf(account, text)} has passed or is too close. Pick a later time, or leave it out to post right away.`)
  return at
}

export const ownerTools: Tool[] = ([
  // Rebilling and SaaS
  define({
    name: 'get_billing', risk: 'free', area: 'billing', needs: 'view', account: (i) => i.sub_account_id,
    description: 'See whether a sub-account is in SaaS mode, on which plan, and the rebilling that was set from this app.',
    schema: z.object({ sub_account_id: accountId }),
    label: (i) => `Checked billing for ${accountName(i.sub_account_id)}`,
    run: (i) => {
      const row = one<{ saas: string; plan: string; price: number }>('SELECT a.saas, p.name AS plan, p.price FROM accounts a JOIN plans p ON p.id = a.plan_id WHERE a.id = ?', i.sub_account_id)!
      return data({ saas_mode: row.saas, plan: row.plan, plan_price_per_month: row.price, rebilling: rebillingOf(i.sub_account_id) }, `SaaS mode ${row.saas}`)
    },
  }),
  define({
    name: 'set_rebilling', risk: 'sensitive', always: 'told', capability: 'owner', area: 'billing', needs: 'edit', account: (i) => i.sub_account_ids,
    description: 'Turn rebilling on or off for services in one or more sub-accounts, with a markup. With rebilling on, the client pays for what they use instead of the agency. Only when the person asked for it, with the services, the sub-accounts and the markup they named.',
    schema: z.object({
      sub_account_ids: z.array(accountId).min(1).max(100), services: z.array(service).min(1), on: z.boolean(),
      markup_percent: z.number().min(0).max(900).optional().describe("Added on top of GoHighLevel's price: 20 makes $10.00 into $12.00. Never choose it yourself; ask when it was not said"),
    }),
    label: (i) => `Turn ${i.on ? 'on' : 'off'} rebilling for ${new Set(i.sub_account_ids).size === 1 ? accountName(i.sub_account_ids[0]!) : count(new Set(i.sub_account_ids).size, 'sub-account')}`,
    details: (i) => {
      if (i.on && i.markup_percent === undefined) throw new NotFound('Ask the person which markup to use, in percent. With 0 the client pays exactly what GoHighLevel charges.')
      if (i.on && i.services.includes('domains') && i.markup_percent! > 200) throw new NotFound('For domains the highest markup is 200%.')
      return [
        ['Sub-accounts', [...new Set(i.sub_account_ids)].map(accountName).join(', ')], ['Services', [...new Set(i.services)].map((name) => SERVICES[name][1]).join(', ')],
        ['Markup', i.on ? `${i.markup_percent}%, so $10.00 of use costs the client $${(10 * (1 + i.markup_percent! / 100)).toFixed(2)}` : undefined],
        ['Good to know', i.on ? 'The client pays for this use from now on. It switches these services on for them and replaces any markup they had.' : 'Your agency pays for this use itself from now on.'],
      ]
    },
    run: (i) => {
      const ids = [...new Set(i.sub_account_ids)]
      const closed = ids.filter((id) => one<{ saas: string }>('SELECT saas FROM accounts WHERE id = ?', id)!.saas === 'off')
      const open = ids.filter((id) => !closed.includes(id))
      if (!open.length) throw new NotFound('SaaS mode is off here, and rebilling only works with it on.')
      for (const id of open) for (const name of new Set(i.services)) saveRebilling(id, name, i.on, i.markup_percent ?? 0)
      return data({ changed: open.map(accountName), not_changed: closed.map((id) => `${accountName(id)}: SaaS mode is off`), money_moved: false, reason: 'sample sub-account' }, `Rebilling ${i.on ? 'on' : 'off'} for ${count(open.length, 'sub-account')}`)
    },
  }),
  define({
    name: 'change_saas', risk: 'sensitive', always: 'told', capability: 'owner', area: 'billing', needs: 'edit', account: (i) => i.sub_account_id,
    description: 'Turn SaaS mode on or off for a sub-account, or pause and resume it. A plan can be given when turning it on; find it with list_plans.',
    schema: z.object({ sub_account_id: accountId, action: z.enum(Object.keys(SAAS) as [keyof typeof SAAS, ...(keyof typeof SAAS)[]]), plan_id: z.string().optional().describe('Only for turn_on'), every: z.enum(['month', 'year']).optional().describe('How the plan is paid. month if left out') }),
    label: (i) => `${SAAS[i.action][0]} ${accountName(i.sub_account_id)}`,
    details: (i) => {
      const plan = i.action === 'turn_on' && i.plan_id ? planOf(i.plan_id, i.every ?? 'month') : undefined
      return [['Plan', plan], ['What happens', SAAS[i.action][1]]]
    },
    run: (i) => {
      const saas = i.action === 'turn_off' ? 'off' : i.action === 'pause' ? 'paused' : 'on'
      update('accounts', i.sub_account_id, { saas, ...(i.action === 'turn_on' && i.plan_id && { plan_id: i.plan_id }) })
      if (saas === 'off') run('UPDATE rebilling SET enabled = 0 WHERE account_id = ?', i.sub_account_id)
      return data({ saas_mode: saas, reason: 'sample sub-account' }, `SaaS mode ${saas}`)
    },
  }),

  // Money
  define({
    name: 'send_invoice', risk: 'sensitive', always: 'told', capability: 'owner', area: 'invoices', needs: 'edit', account: (i) => owned<Bill>('invoices', i.invoice_id).account_id,
    description: 'Send an invoice to its contact with a link to pay it. Also works to send one again.',
    schema: z.object({ invoice_id: z.string(), by: z.enum(['Email', 'SMS', 'Both']) }),
    label: (i) => `Send the invoice to ${contactName(bill(i.invoice_id).contact_id) ?? 'the contact'}`,
    details: (i) => {
      const row = bill(i.invoice_id)
      const { email, phone } = contact(row.contact_id)
      const missing = [i.by !== 'SMS' && !email && 'email address', i.by !== 'Email' && !phone && 'phone number'].filter(Boolean)
      if (missing.length && !ghlConnected()) throw new NotFound(`${contactName(row.contact_id)} has no ${missing.join(' and no ')}.`)
      return [...billRows(row), ['Goes by', i.by === 'Both' ? 'Email and SMS' : i.by], ['Goes to', [i.by !== 'SMS' && email, i.by !== 'Email' && phone].filter(Boolean).join(' and ') || 'The address on the invoice']]
    },
    run: (i) => {
      const row = bill(i.invoice_id)
      if (row.status === 'Draft') update('invoices', row.id, { status: 'Due' })
      return data({ status: row.status === 'Draft' ? 'Due' : row.status, delivered: false, reason: 'sample sub-account' }, 'Marked as sent in the sample data')
    },
  }),
  define({
    name: 'record_payment', risk: 'sensitive', always: 'told', capability: 'owner', area: 'invoices', needs: 'edit', account: (i) => owned<Bill>('invoices', i.invoice_id).account_id,
    description: 'Write down on an invoice that the money already came in some other way, such as cash or a bank transfer. Charges nobody.',
    schema: z.object({ invoice_id: z.string(), method: z.enum(['cash', 'card', 'bank_transfer', 'check', 'other']), amount: z.number().positive().optional().describe('Everything still to pay if left out'), note: z.string().max(500).optional() }),
    label: (i) => `Record a payment of ${cash(i.amount ?? toPay(bill(i.invoice_id)), bill(i.invoice_id).currency)}`,
    details: (i) => {
      const row = bill(i.invoice_id)
      if (row.status === 'Draft') throw new NotFound('This invoice is still a draft. Send it first.')
      if (i.amount && i.amount > toPay(row)) throw new NotFound(`Only ${cash(toPay(row), row.currency)} is still to be paid.`)
      if (i.amount && i.amount !== toPay(row) && !ghlConnected()) throw new NotFound('A sample invoice can only be paid in full.')
      return [...billRows(row).slice(0, 3), ['Still to pay', cash(toPay(row), row.currency)], ['Paid by', capital(i.method.replace('_', ' '))], ['Note', i.note], ['Good to know', 'This only notes money you already have. Nobody is charged.']]
    },
    run: (i) => {
      update('invoices', bill(i.invoice_id).id, { status: 'Paid' })
      return data({ status: 'Paid', money_moved: false }, 'Payment recorded')
    },
  }),
  define({
    name: 'void_invoice', risk: 'sensitive', always: 'told', capability: 'owner', area: 'invoices', needs: 'edit', account: (i) => owned<Bill>('invoices', i.invoice_id).account_id,
    description: 'Cancel an invoice so that it cannot be paid any more.',
    schema: z.object({ invoice_id: z.string() }),
    label: (i) => `Cancel the invoice of ${contactName(bill(i.invoice_id).contact_id) ?? 'the contact'}`,
    details: (i) => [...billRows(bill(i.invoice_id)), ['Good to know', 'It cannot be paid after this, and this cannot be undone.']],
    run: (i) => {
      update('invoices', bill(i.invoice_id).id, { status: 'Void' })
      return data({ status: 'Void' }, 'Invoice cancelled')
    },
  }),
  define({
    name: 'create_coupon', risk: 'sensitive', always: 'told', capability: 'owner', area: 'products', needs: 'edit', account: (i) => i.sub_account_id,
    description: 'Add a discount code to a sub-account. It works right away, or from the start date.',
    schema: z.object({ sub_account_id: accountId, name: z.string().min(1).max(100), code: z.string().regex(/^[A-Za-z0-9_-]{3,40}$/, 'Use 3 to 40 letters and digits'), type: z.enum(['percent', 'amount']), value: z.number().positive().max(1_000_000), starts_at: dateTime.optional(), ends_at: dateTime.optional(), uses: z.number().int().min(1).optional().describe('How often it can be used in all') }),
    label: (i) => `Add the discount code ${i.code.toUpperCase()}`,
    details: (i) => {
      if (i.type === 'percent' && i.value > 100) throw new NotFound('A discount cannot be more than 100%.')
      const [from, to] = [i.starts_at, i.ends_at].map((text) => (text ? momentOf(i.sub_account_id, text) : undefined))
      if (to && to <= Math.max(from ?? 0, Date.now())) throw new NotFound('The end has to come after the start, and lie ahead.')
      return [['Sub-account', accountName(i.sub_account_id)], ['Name', i.name], ['Discount', i.type === 'percent' ? `${i.value}%` : cash(i.value)], ['From', i.starts_at ? startOf(i.sub_account_id, i.starts_at) : 'Right away'], ['Until', i.ends_at ? startOf(i.sub_account_id, i.ends_at) : 'No end'], ['Uses', i.uses ?? 'No limit']]
    },
    run: (i) => data({ id: saveItem(i.sub_account_id, 'coupon', i.name, { code: i.code.toUpperCase(), discount: i.type === 'percent' ? `${i.value}%` : cash(i.value), until: i.ends_at }) }, `Added ${i.code.toUpperCase()}`),
  }),

  // Set-up
  define({
    name: 'create_pipeline', risk: 'change', always: 'told', capability: 'owner', area: 'opportunities', needs: 'edit', account: (i) => i.sub_account_id,
    description: 'Add a sales pipeline with its stages, in order. Won and Lost are not stages, because every deal has them already.',
    schema: z.object({ sub_account_id: accountId, name: z.string().min(1).max(100), stages: z.array(z.string().min(1).max(100)).min(1).max(30) }),
    label: (i) => `Add the pipeline ${i.name}`,
    details: (i) => {
      if (!ghlConnected()) throw new NotFound('The sample sub-accounts all share one pipeline. A new one can be made once GoHighLevel is connected.')
      if (new Set(i.stages.map((name) => name.trim().toLowerCase())).size < i.stages.length) throw new NotFound('Two stages have the same name.')
      return [['Sub-account', accountName(i.sub_account_id)], ['Stages', i.stages.map((name, index) => `${index + 1}. ${name}`).join('\n')]]
    },
    run: () => { throw new NotFound('This needs GoHighLevel to be connected.') },
  }),
  define({
    name: 'workflow_steps', risk: 'free', area: 'workflows', needs: 'view', account: (i) => i.sub_account_id,
    description: 'Look up which triggers and steps a workflow can have, with their exact types and fields. Always use it before create_workflow.',
    schema: z.object({ sub_account_id: accountId, kind: z.enum(['trigger', 'action']), search: z.string().max(100).optional().describe('One word, such as sms, tag, wait or form') }),
    label: (i) => `Looked up workflow ${i.kind === 'trigger' ? 'triggers' : 'steps'}${i.search ? ` for "${i.search}"` : ''}`,
    run: (i) => {
      const rows = PRACTICE.filter((row) => row.kind === i.kind)
      return data({ found: rows, note: 'The samples know only these.' }, `${rows.length} found`)
    },
  }),
  define({
    name: 'create_workflow', risk: 'change', always: 'told', capability: 'owner', area: 'workflows', needs: 'edit', account: (i) => i.sub_account_id,
    description: 'Build a new workflow as a draft: what starts it, then its steps one after the other. No branches. A draft does nothing until it is published. Look the types and fields up with workflow_steps first.',
    schema: z.object({ sub_account_id: accountId, name: z.string().min(1).max(200), triggers: z.array(step).max(10), steps: z.array(step).min(1).max(50) }),
    label: (i) => `Build the workflow ${i.name}`,
    details: (i) => {
      const line = (item: { name: string; fields?: string }) => { const text = shown(fields(item.fields, item.name)); return text ? `${item.name} (${text.length > 600 ? `${text.slice(0, 600)}…` : text})` : item.name }
      return [['Sub-account', accountName(i.sub_account_id)], ['Starts with', i.triggers.map(line).join('\n') || 'Nothing. People are added by hand'], ['Steps', i.steps.map((item, index) => `${index + 1}. ${line(item)}`).join('\n')], ['Good to know', 'It is saved as a draft and does nothing until you publish it.']]
    },
    run: (i) => {
      const wrong = [...i.triggers.map((item) => ['trigger', item.type]), ...i.steps.map((item) => ['action', item.type])].find(([kind, type]) => !PRACTICE.some((row) => row.kind === kind && row.type === type))
      if (wrong) throw new NotFound(`There is no ${wrong[0]} of the type ${wrong[1]}. Look them up with workflow_steps.`)
      return data({ id: saveItem(i.sub_account_id, 'workflow', i.name, { status: 'draft', steps: i.steps.map((item) => item.name) }), status: 'draft' }, 'Saved as a draft')
    },
  }),
  define({
    name: 'publish_workflow', risk: 'sensitive', always: 'told', capability: 'owner', area: 'workflows', needs: 'edit', account: (i) => workflow(i.workflow_id).account_id,
    description: 'Switch a workflow on (published) or off (draft).',
    schema: z.object({ workflow_id: z.string(), on: z.boolean() }),
    label: (i) => `Switch ${i.on ? 'on' : 'off'} the workflow ${workflow(i.workflow_id).name}`,
    details: (i) => {
      const row = workflow(i.workflow_id)
      if (row.status === (i.on ? 'published' : 'draft')) throw new NotFound(`This workflow is already ${i.on ? 'on' : 'off'}.`)
      return [['Sub-account', accountName(row.account_id)], ['What happens', i.on ? 'It runs by itself from now on, and may message people.' : 'Nobody new can enter it.']]
    },
    run: (i) => {
      const { info } = one<{ info: string }>('SELECT info FROM items WHERE id = ?', i.workflow_id)!
      update('items', i.workflow_id, { info: JSON.stringify({ ...JSON.parse(info), status: i.on ? 'published' : 'draft' }) })
      return data({ status: i.on ? 'published' : 'draft' }, i.on ? 'Switched on' : 'Switched off')
    },
  }),
  define({
    name: 'publish_post', risk: 'sensitive', always: 'told', capability: 'owner', area: 'marketing', needs: 'edit', account: (i) => i.sub_account_id,
    description: 'Publish a social post for everyone to see, right away or at a set time. Text only. Find the connected social accounts with list_items first.',
    schema: z.object({ sub_account_id: accountId, social_account_ids: z.array(z.string()).min(1).max(20), text: z.string().min(1).max(5000), publish_at: dateTime.optional().describe('Local date and time. Leave out for right away') }),
    label: (i) => `Publish a post on ${count(new Set(i.social_account_ids).size, 'social account')}`,
    details: (i) => {
      if (!ghlConnected()) throw new NotFound('The samples have no social accounts, so nothing can be published. It can be saved as a draft with save_draft.')
      const going = [...new Set(i.social_account_ids)].map((id) => {
        const row = recall<{ account_id: string; name: string; platform: string }>('social_accounts', id)
        if (row?.account_id !== i.sub_account_id) throw new NotFound(`There is no social account with the id ${id} here. Use list_items with kind social_accounts.`)
        if (NEEDS_PICTURE.includes(row.platform)) throw new NotFound(`${row.name} on ${row.platform} needs a picture or video, which cannot be sent from here. Save a draft instead, and add the picture in GoHighLevel.`)
        return `${row.name} (${row.platform})`
      })
      return [['Sub-account', accountName(i.sub_account_id)], ['Goes on', going.join(', ')], ['When', i.publish_at ? (postTime(i.sub_account_id, i.publish_at), startOf(i.sub_account_id, i.publish_at)) : 'In about 2 minutes'], ['Text', i.text]]
    },
    run: () => { throw new NotFound('This needs GoHighLevel to be connected.') },
  }),
] satisfies Tool[]).map((tool): Tool => ({ ...tool, extra: true }))
