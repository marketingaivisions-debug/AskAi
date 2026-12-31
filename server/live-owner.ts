// What the tools in tools-owner.ts do in real GoHighLevel sub-accounts, and the real versions of the ones about users and plans.
import { randomBytes } from 'node:crypto'
import { one } from './db.ts'
import { agency, call, forAgency, forget, GhlError, momentOf, recall, remember, when, type Json } from './ghl.ts'
import { cash, count, data, enc, forgetPipelines, staff } from './live.ts'
import { accountName, type ToolOutcome as Outcome } from './tool-kit.ts'
import { fields, postTime, rebillingOf, saveRebilling, SERVICES, type Service } from './tools-owner.ts'

const V3 = { version: 'v3' }
const V4 = { version: 'v4' }
const failed = (outcome: Outcome): Outcome => ({ ...outcome, isError: true })
interface KnownUser { id: string; account_id: string; name: string }
interface KnownBill { id: string; account_id: string; contact_id: string; name: string }
const billOf = (id: string) => recall<KnownBill>('invoices', id)!
/** GoHighLevel wants to know on whose behalf something goes out: an admin of the sub-account, or else anyone who works there. */
async function sender(id: string): Promise<string> {
  const people = await staff(id)
  const person = people.find((row) => row.role === 'admin') ?? people[0]
  if (!person) throw new GhlError(`${accountName(id)} has no users, and GoHighLevel needs one to send this for. Add a user first.`)
  return person.id
}
const two = (name: string) => { const [firstName = '', ...rest] = name.trim().split(/\s+/); return { firstName, lastName: rest.join(' ') || '-' } }
const companyOf = async (id: string) => agency()?.companyId || (await call(id, 'GET', `/locations/${enc(id)}`)).location?.companyId as string
/** Someone who may be changed from a sub-account. The agency's own people are left alone. */
async function person(user: KnownUser): Promise<Json> {
  const answer = await call(user.account_id, 'GET', `/users/${enc(user.id)}`, V4, 'agency')
  const found = (answer.user ?? answer) as Json
  if (found.roles?.type === 'agency') throw new GhlError(`${user.name} belongs to your agency itself, so this has to be done in GoHighLevel, in the agency view under Settings > Team.`)
  return found
}

export const liveOwner: Record<string, (input: any, context?: { accountId?: string | null }) => Promise<Outcome>> = {
  async list_plans() {
    const plans = await forAgency<Json[]>('GET', (company) => `/saas/agency-plans/${company}`)
    const rows = (Array.isArray(plans) ? plans : []).map((row) => ({
      id: String(row.planId), name: String(row.title ?? 'Plan'), about: row.description || undefined, includes: row.saasProducts ?? [], trial_days: row.trialPeriod || undefined,
      prices: ((row.prices ?? []) as Json[]).filter((price) => price.active !== false).map((price) => ({ price: cash(Number(price.amount ?? 0), price.currency || 'USD'), every: String(price.billingInterval) })),
    }))
    // What the app remembers belongs to a sub-account. A plan belongs to the agency, so any one will do.
    const any = one<{ id: string }>('SELECT id FROM accounts WHERE live = 1 LIMIT 1')?.id
    if (any) remember('plans', any, rows.map(({ id, name, prices }) => ({ id, name, month: prices.find((price) => price.every === 'month')?.price ?? null, year: prices.find((price) => price.every === 'year')?.price ?? null })))
    return data(rows, count(rows.length, 'plan'))
  },
  async get_billing({ sub_account_id: id }) {
    const note = 'GoHighLevel does not let an app read rebilling. This is only what was set from here.'
    try {
      const row = await forAgency('GET', () => `/saas/get-saas-subscription/${enc(id)}`, { query: { companyId: agency()?.companyId } })
      const mode = row.saasMode === true || row.saasMode === 'activated' ? 'on' : String(row.saasMode || 'off').replaceAll('_', ' ')
      return data({ saas_mode: mode, status: row.subscriptionStatus, plan: recall<{ name: string }>('plans', row.saasPlanId)?.name ?? row.saasPlanId, rebilling: rebillingOf(id), note }, `SaaS mode ${mode}`)
    } catch (error) {
      if (!(error instanceof GhlError) || ![400, 404].includes(error.status)) throw error
      return data({ saas_mode: 'GoHighLevel has no SaaS subscription for this sub-account', rebilling: rebillingOf(id), note }, 'No SaaS subscription')
    }
  },
  async set_rebilling({ sub_account_ids, services, on, markup_percent = 0 }) {
    const ids = [...new Set(sub_account_ids as string[])]
    const changed: string[] = []
    const problems: string[] = []
    for (const name of new Set(services as Service[])) {
      const [product, title] = SERVICES[name]
      try {
        const answer = await forAgency('POST', (company) => `/saas/update-rebilling/${company}`, { body: { product, locationIds: ids, config: on ? { optIn: true, enabled: true, markup: markup_percent } : { enabled: false } } })
        const done = Array.isArray(answer.location_updated) ? ids.filter((id) => answer.location_updated.includes(id)) : answer.success ? ids : []
        for (const id of done) saveRebilling(id, name, on, markup_percent)
        if (done.length) changed.push(`${title}: ${done.map(accountName).join(', ')}`)
        if (done.length < ids.length) problems.push(`${title}, not changed for ${ids.filter((id) => !done.includes(id)).map(accountName).join(', ')}: ${answer.error || answer.message || 'GoHighLevel gave no reason'}`)
      } catch (error) {
        if (!(error instanceof GhlError)) throw error
        problems.push(`${title}: ${error.message}`)
        // What stops one service here stops them all.
        if ([401, 402, 403, 429].includes(error.status)) break
      }
    }
    const answer = data({
      changed, problems, markup_percent: on ? markup_percent : undefined,
      ...(problems.some((text) => /saas mode/i.test(text)) && { advice: 'SaaS mode has to be on first. Offer to turn it on with change_saas; do not do it unasked.' }),
      ...(on && changed.length && { also: 'A client without a card in GoHighLevel is only charged once they add one.' }),
    }, changed.length ? `Rebilling ${on ? 'on' : 'off'}${problems.length ? ', with problems' : ''}` : problems[0] ?? 'Nothing changed')
    return changed.length ? answer : failed(answer)
  },
  async change_saas({ sub_account_id: id, action, plan_id, every = 'month' }) {
    const companyId = agency()?.companyId
    if (action === 'pause' || action === 'resume') {
      await forAgency('POST', () => `/saas/pause/${enc(id)}`, { body: { paused: action === 'pause', companyId } })
      return data({ accepted: true }, action === 'pause' ? 'Paused' : 'Resumed')
    }
    if (action === 'turn_off') {
      await forAgency('POST', (company) => `/saas/bulk-disable-saas/${company}`, { body: { locationIds: [id] } })
      return data({ saas_mode: 'off' }, 'SaaS mode off')
    }
    let plan: Json | undefined
    if (plan_id) {
      const plans = await forAgency<Json[]>('GET', (company) => `/saas/agency-plans/${company}`)
      plan = Array.isArray(plans) ? plans.find((row) => row.planId === plan_id) : undefined
      if (!plan) throw new GhlError('There is no plan with this id. Look them up with list_plans.')
    }
    const price = (plan?.prices as Json[] | undefined)?.find((row) => row.active !== false && row.billingInterval === every)
    if (plan && !price) throw new GhlError(`The plan ${plan.title} has no price per ${every}.`)
    const answer = await forAgency('POST', () => `/saas/enable-saas/${enc(id)}`, { body: { companyId, isSaaSV2: plan?.isSaaSV2 ?? true, ...(plan && { saasPlanId: plan_id, priceId: price!.id, ...(plan.providerLocationId && { providerLocationId: plan.providerLocationId }) }) } })
    return data({ saas_mode: 'on', card_on_file: answer.paymentMethodAdded ?? 'unknown', ...(answer.paymentMethodAdded === false && { next: 'The client still has to add a card in GoHighLevel before anything can be charged.' }) }, 'SaaS mode on')
  },

  // Users. Nobody here ever sees a password: the app makes a long random one, forgets it, and the person sets their own.
  async create_user({ sub_account_id: id, name, email, role }) {
    const made = await call(id, 'POST', '/users/', { ...V4, body: { companyId: await companyOf(id), ...two(name), email, password: `${randomBytes(24).toString('base64url')}aA1!`, type: 'account', role: role.toLowerCase(), locationIds: [id] } }, 'agency')
    const user = made.user ?? made
    if (user.id) remember('users', id, [{ id: user.id, name, email, role: role.toLowerCase() }])
    return data({ id: user.id, next: 'Tell the person: the new user opens the GoHighLevel sign-in page, presses "Forgot password" and enters this email address to choose a password. GoHighLevel may not send an invitation by itself.' }, `Added ${name}`)
  },
  async update_user({ user_id, name, email, role }, context) {
    if (email !== undefined) throw new GhlError('GoHighLevel does not let an app change the email address someone signs in with. That is done in GoHighLevel, under Settings > My Staff.')
    if (name === undefined && role === undefined) throw new GhlError('Nothing to change: no new values were given.')
    const user = recall<KnownUser>('users', user_id)!
    const now = await person(user)
    const also = (now.roles?.locationIds ?? []).length - 1
    if (context?.accountId && also > 0) throw new GhlError(`${user.name} works in ${count(also, 'other sub-account')} too, where the change would count as well. The person can do it from the agency view.`)
    // Everything that says where someone works goes along unchanged, so nothing is lost by leaving it out.
    await call(user.account_id, 'PUT', `/users/${enc(user_id)}`, { ...V4, body: { companyId: await companyOf(user.account_id), type: 'account', role: role?.toLowerCase() ?? now.roles?.role ?? 'user', locationIds: now.roles?.locationIds ?? [user.account_id], ...(name && two(name)) } }, 'agency')
    remember('users', user.account_id, [{ id: user_id, ...(name && { name }), ...(role && { role: role.toLowerCase() }) }])
    return data({ updated: true, ...(also > 0 && role && { also: `This person works in ${count(also, 'other sub-account')} too, and the role counts there as well.` }) }, 'User updated')
  },
  async delete_user({ user_id }) {
    const user = recall<KnownUser>('users', user_id)!
    const { account_id: id } = user
    const now = await person(user)
    const others = ((now.roles?.locationIds ?? []) as string[]).filter((item) => item !== id)
    if (others.length) {
      // Deleting would take the person out of every other sub-account as well.
      const where = `/users/${enc(user_id)}`
      await call(id, 'PUT', where, { ...V4, body: { companyId: await companyOf(id), type: 'account', role: now.roles?.role ?? 'user', locationIds: others } }, 'agency')
      const after = await call(id, 'GET', where, V4, 'agency')
      if (((after.user ?? after).roles?.locationIds ?? []).includes(id)) throw new GhlError(`GoHighLevel still lists ${user.name} in ${accountName(id)}. Remove them there under Settings > My Staff.`)
      forget('users', user_id)
      return data({ removed_here: true, still_in: `${count(others.length, 'other sub-account')}` }, `Removed ${user.name} from ${accountName(id)}`)
    }
    await call(id, 'DELETE', `/users/${enc(user_id)}`, V4, 'agency')
    forget('users', user_id)
    return data({ deleted: true, note: 'It can take a few minutes in GoHighLevel.' }, `Removed ${user.name}`)
  },

  async send_invoice({ invoice_id, by }) {
    const { account_id: id } = billOf(invoice_id)
    await call(id, 'POST', `/invoices/${enc(invoice_id)}/send`, { body: { altId: id, altType: 'location', userId: await sender(id), action: by === 'Both' ? 'sms_and_email' : by.toLowerCase(), liveMode: true } })
    remember('invoices', id, [{ id: invoice_id, status: 'Due' }])
    return data({ sent: true }, 'Sent through GoHighLevel')
  },
  async record_payment({ invoice_id, method, amount, note }) {
    const { account_id: id } = billOf(invoice_id)
    // Read again first, so money that was noted in the meantime is not noted twice.
    const now = await call(id, 'GET', `/invoices/${enc(invoice_id)}`, { query: { altId: id, altType: 'location' } })
    const open = Number(now.amountDue ?? Number(now.total ?? 0) - Number(now.amountPaid ?? 0))
    if (now.status === 'paid' || open <= 0) throw new GhlError('This invoice is already paid.')
    const paid = amount ?? open
    if (paid > open) throw new GhlError(`Only ${cash(open, now.currency)} is still to be paid.`)
    const body = { altId: id, altType: 'location', mode: ['card', 'check'].includes(method) ? 'other' : method, amount: paid, notes: [`Paid by ${method.replace('_', ' ')}`, note].filter(Boolean).join('. ') }
    const path = `/invoices/${enc(invoice_id)}/record-payment`
    try {
      await call(id, 'POST', path, { body })
    } catch (error) {
      // Its documents ask for card and check details every time. A request refused for its form was not carried out, so it can be sent again with them.
      if (!(error instanceof GhlError) || error.status !== 422 || !/card|cheque/i.test(error.message)) throw error
      await call(id, 'POST', path, { body: { ...body, card: { brand: 'none', last4: '0000' }, cheque: { number: 'none' } } })
    }
    remember('invoices', id, [{ id: invoice_id, status: paid < open ? 'Due' : 'Paid', still_to_pay: Math.round((open - paid) * 100) / 100 }])
    return data({ recorded: paid, still_to_pay: Math.round((open - paid) * 100) / 100 }, `Recorded ${cash(paid, now.currency)}`)
  },
  async void_invoice({ invoice_id }) {
    const { account_id: id } = billOf(invoice_id)
    await call(id, 'POST', `/invoices/${enc(invoice_id)}/void`, { body: { altId: id, altType: 'location' } })
    remember('invoices', id, [{ id: invoice_id, status: 'Void' }])
    return data({ status: 'Void' }, 'Invoice cancelled')
  },
  async create_coupon({ sub_account_id: id, name, code, type, value, starts_at, ends_at, uses }) {
    const at = (text?: string) => (text ? new Date(momentOf(id, text)) : new Date()).toISOString().replace(/\.\d+Z$/, 'Z')
    const made = await call(id, 'POST', '/payments/coupon', { body: { altId: id, altType: 'location', name, code: code.toUpperCase(), discountType: type === 'percent' ? 'percentage' : 'amount', discountValue: value, startDate: at(starts_at), ...(ends_at && { endDate: at(ends_at) }), ...(uses && { usageLimit: uses }) } })
    return data({ id: made._id ?? made.id, code: code.toUpperCase() }, `Added ${code.toUpperCase()}`)
  },

  async create_pipeline({ sub_account_id: id, name, stages }) {
    const made = await call(id, 'POST', '/opportunities/pipelines', { ...V3, body: { name, locationId: id, stages: (stages as string[]).map((stage, index) => ({ name: stage.trim(), position: index + 1 })) } })
    forgetPipelines()
    return data({ id: (made.pipeline ?? made).id, stages }, `Added ${name}`)
  },
  async workflow_steps({ sub_account_id: id, kind, search }) {
    const answer = await call(id, 'GET', '/workflows/step-types', { ...V3, query: { locationId: id, kind, query: search, limit: 10 } })
    const found = (answer.stepTypes ?? []) as Json[]
    const text = JSON.stringify({ found, total: answer.total ?? found.length })
    return { content: text.length > 40_000 ? `${text.slice(0, 40_000)}… (cut short; search for one word to see less)` : text, summary: `${found.length} found` }
  },
  async create_workflow({ sub_account_id: id, name, triggers, steps }) {
    type Part = { type: string; name: string; fields?: string }
    const definition = {
      name, source: { system: 'ask-ai' }, triggers: (triggers as Part[]).map((item) => ({ ...fields(item.fields, item.name), type: item.type, name: item.name })),
      actions: (steps as Part[]).map((item, index) => ({ id: `step-${index + 1}`, type: item.type, name: item.name, attributes: fields(item.fields, item.name) })),
      edges: (steps as Part[]).slice(1).map((_, index) => ({ from: `step-${index + 1}`, to: `step-${index + 2}` })),
    }
    const check = await call(id, 'POST', '/workflows/definition/validate', { ...V3, query: { locationId: id }, body: definition })
    if (check.valid === false) throw new GhlError(`GoHighLevel did not accept this workflow, so nothing was saved: ${((check.errors ?? []) as Json[]).slice(0, 8).map((row) => [row.path, row.message].filter(Boolean).join(': ')).join('; ')}`)
    const made = await call(id, 'POST', '/workflows/', { ...V3, query: { locationId: id }, body: definition })
    remember('workflows', id, [{ id: made.workflowId, name, status: made.status ?? 'draft' }])
    return data({ id: made.workflowId, status: made.status ?? 'draft', warnings: ((made.warnings ?? []) as Json[]).map((row) => row.message), where: 'Automation > Workflows' }, 'Saved as a draft')
  },
  async publish_workflow({ workflow_id, on }) {
    const { account_id: id } = recall<{ account_id: string }>('workflows', workflow_id)!
    const status = on ? 'published' : 'draft'
    await call(id, 'PUT', `/workflows/${enc(workflow_id)}/status`, { ...V3, query: { locationId: id }, body: { status } })
    remember('workflows', id, [{ id: workflow_id, status }])
    return data({ status }, on ? 'Switched on' : 'Switched off')
  },
  async publish_post({ sub_account_id: id, social_account_ids, text, publish_at }) {
    const at = postTime(id, publish_at)
    await call(id, 'POST', `/social-media-posting/${enc(id)}/posts`, { body: { type: 'post', status: 'scheduled', scheduleDate: new Date(at).toISOString(), summary: text, accountIds: [...new Set(social_account_ids as string[])], media: [], userId: await sender(id) } })
    return data({ goes_out: when(id, at), where: 'Marketing > Social Planner, where it can still be stopped until then' }, `Goes out ${when(id, at)}`)
  },
}
