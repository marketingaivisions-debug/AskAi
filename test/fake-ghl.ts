// A stand-in for GoHighLevel: two made-up sub-accounts, the same addresses and fields, and the refusals that matter.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

/** Made up. The agency token reaches the list of sub-accounts, the other one everything inside the clinic. */
export const AGENCY_TOKEN = 'pit-agency-stand-in-0001'
export const CLINIC_TOKEN = 'pit-clinic-stand-in-0002'
export const CLINIC = 'locClinicStandIn0001'
export const GARAGE = 'locGarageStandIn0002'
const COMPANY = 'companyStandIn01'
type Row = Record<string, any>
export interface GhlSent { method: string; path: string; query: Record<string, string>; body: Row }

// The fields each request may carry. GoHighLevel refuses any other.
const ALLOWED: Record<string, string[]> = {
  'POST /locations/': ['name', 'companyId', 'phone', 'address', 'city', 'state', 'country', 'postalCode', 'website', 'timezone', 'prospectInfo', 'settings', 'snapshotId'],
  'PUT /locations/:id': ['companyId', 'name', 'phone', 'address', 'city', 'state', 'country', 'postalCode', 'website', 'timezone', 'prospectInfo', 'settings', 'snapshotId', 'email'],
  'POST /contacts/search': ['locationId', 'page', 'pageLimit', 'query', 'filters', 'sort', 'searchAfter'],
  'POST /contacts/': ['locationId', 'firstName', 'lastName', 'name', 'email', 'phone', 'tags', 'source', 'companyName', 'address1', 'city', 'state', 'country', 'postalCode', 'website', 'timezone', 'dnd', 'customFields', 'assignedTo'],
  'PUT /contacts/:id': ['firstName', 'lastName', 'name', 'email', 'phone', 'tags', 'source', 'companyName', 'address1', 'city', 'state', 'country', 'postalCode', 'website', 'timezone', 'dnd', 'customFields', 'assignedTo'],
  'POST /contacts/:id/notes': ['body', 'userId', 'title'],
  'POST /opportunities/': ['pipelineId', 'locationId', 'name', 'pipelineStageId', 'status', 'contactId', 'monetaryValue', 'assignedTo', 'customFields'],
  'PUT /opportunities/:id': ['pipelineId', 'name', 'pipelineStageId', 'status', 'monetaryValue', 'assignedTo', 'customFields'],
  'POST /conversations/messages': ['type', 'contactId', 'message', 'html', 'subject', 'attachments', 'emailFrom', 'emailCc', 'scheduledTimestamp'],
  'POST /contacts/:id/tasks': ['title', 'body', 'dueDate', 'completed', 'assignedTo'],
  'PUT /contacts/:id/tasks/completed': ['completed'],
  'POST /locations/:id/tasks/search': ['contactId', 'completed', 'assignedTo', 'query', 'limit', 'skip', 'businessId'],
  'POST /contacts/:id/workflow': ['eventStartTime'],
  'DELETE /contacts/:id/workflow': ['eventStartTime'],
  'POST /contacts/bulk/tags/update/add': ['contacts', 'tags', 'locationId'],
  'POST /contacts/bulk/tags/update/remove': ['contacts', 'tags', 'locationId'],
  'POST /locations/:id/customValues': ['name', 'value'],
  'PUT /locations/:id/customValues': ['name', 'value'],
  'POST /social-media-posting/posts': ['accountIds', 'summary', 'media', 'status', 'scheduleDate', 'createdBy', 'followUpComment', 'ogTagsDetails', 'type', 'postApprovalDetails', 'scheduleTimeUpdated', 'tags', 'categoryId', 'tiktokPostDetails', 'gmbPostDetails', 'userId'],
  'POST /emails/templates': ['name', 'editorType', 'editorContent', 'subjectLine', 'previewText', 'fromName'],
  'POST /blogs/posts': ['title', 'locationId', 'blogId', 'imageUrl', 'description', 'rawHTML', 'status', 'imageAltText', 'categories', 'tags', 'author', 'urlSlug', 'canonicalLink', 'publishedAt'],
  'POST /products/': ['name', 'locationId', 'description', 'productType', 'image', 'availableInStore', 'medias', 'variants'],
  'POST /products/price': ['name', 'type', 'currency', 'amount', 'recurring', 'description', 'locationId'],
  'POST /calendars/events/appointments': ['calendarId', 'locationId', 'contactId', 'startTime', 'endTime', 'title', 'appointmentStatus', 'assignedUserId', 'address', 'ignoreDateRange', 'ignoreFreeSlotValidation', 'toNotify'],
  'PUT /calendars/events/appointments/:id': ['calendarId', 'startTime', 'endTime', 'title', 'appointmentStatus', 'assignedUserId', 'address', 'ignoreDateRange', 'ignoreFreeSlotValidation', 'toNotify'],
  'POST /users/': ['companyId', 'firstName', 'lastName', 'email', 'password', 'phone', 'type', 'role', 'locationIds', 'permissions', 'scopes'],
  'PUT /users/:id': ['companyId', 'firstName', 'lastName', 'phone', 'type', 'role', 'locationIds', 'permissions', 'scopes'],
  'POST /saas/update-rebilling': ['product', 'locationIds', 'config'],
  'POST /saas/enable-saas': ['companyId', 'isSaaSV2', 'contactId', 'providerLocationId', 'description', 'saasPlanId', 'priceId', 'name', 'email', 'stripeAccountId', 'stripeCustomerId'],
  'POST /saas/bulk-disable-saas': ['locationIds'],
  'POST /saas/pause': ['paused', 'companyId'],
  'POST /invoices/send': ['altId', 'altType', 'userId', 'action', 'liveMode', 'sentFrom', 'autoPayment'],
  'POST /invoices/record-payment': ['altId', 'altType', 'mode', 'card', 'cheque', 'notes', 'amount', 'meta', 'paymentScheduleIds', 'fulfilledAt'],
  'POST /invoices/void': ['altId', 'altType'],
  'POST /payments/coupon': ['altId', 'altType', 'name', 'code', 'discountType', 'discountValue', 'startDate', 'endDate', 'usageLimit', 'productIds', 'applyToFuturePayments', 'applyToFuturePaymentsConfig', 'limitPerCustomer'],
  'POST /opportunities/pipelines': ['name', 'locationId', 'stages', 'showInFunnel', 'showInPieChart'],
  'POST /workflows/': ['name', 'source', 'triggers', 'actions', 'edges', 'settings', 'folderName', 'folderPath', 'createFolderIfMissing'],
  'PUT /workflows/status': ['status'],
  'POST /invoices/': ['altId', 'altType', 'name', 'title', 'businessDetails', 'currency', 'items', 'discount', 'contactDetails', 'issueDate', 'dueDate', 'sentTo', 'liveMode', 'termsNotes', 'invoiceNumber'],
}
const DAY = 86_400_000

export async function fakeGhl() {
  const state = { sent: [] as GhlSent[], drop: false, full: 0, broken: 0, noScope: '', noWorkflows: false, strictPayments: false, pastEnd: false, open: 0, mostOpen: 0 }
  let ids = 0
  const id = (kind: string) => `${kind}StandIn${String(++ids).padStart(4, '0')}`
  const day = (days: number) => new Date(Date.now() + days * DAY).toISOString()
  const locations: Row[] = [
    { id: CLINIC, companyId: COMPANY, name: 'Willow Lane Clinic', email: 'desk@willowlane.example.com', phone: '+15550100', city: 'Springfield', state: 'IL', country: 'US', timezone: 'America/Chicago' },
    { id: GARAGE, companyId: COMPANY, name: 'Copper Garage', email: 'desk@coppergarage.example.com', phone: '+15550101', city: 'Reno', state: 'NV', country: 'US', timezone: 'America/Los_Angeles' },
  ]
  const contacts: Row[] = [
    { id: id('con'), locationId: CLINIC, firstName: 'Priya', lastName: 'Stone', email: 'priya@example.com', phone: '+15550110', tags: ['vip'], dateAdded: day(-9) },
    { id: id('con'), locationId: CLINIC, firstName: 'Omar', lastName: 'Field', email: 'omar@example.com', phone: '', tags: [], dateAdded: day(-3) },
  ]
  const [priya, omar] = contacts as [Row, Row]
  const pipelines = [{ id: 'pipeStandIn1', name: 'Patients', locationId: CLINIC, stages: [{ id: 'stageStandIn1', name: 'New Lead', position: 0 }, { id: 'stageStandIn2', name: 'Quoted', position: 1 }] }]
  const deal = (contact: Row, name: string, monetaryValue: number, pipelineStageId: string, status = 'open') => ({ id: id('opp'), locationId: CLINIC, name, monetaryValue, pipelineId: 'pipeStandIn1', pipelineStageId, status, contactId: contact.id, contact: { id: contact.id, name: `${contact.firstName} ${contact.lastName}`, email: contact.email, phone: contact.phone }, createdAt: day(-9), updatedAt: day(-2) })
  const opportunities: Row[] = [deal(priya, 'Whitening', 1200.5, 'stageStandIn1'), deal(omar, 'Braces', 4000, 'stageStandIn2'), deal(omar, 'Cleaning', 100, 'stageStandIn1', 'won')]
  const notes: Row[] = [{ id: id('note'), contactId: priya.id, body: '<p>Prefers mornings</p>', bodyText: 'Prefers mornings' }]
  const messages: Row[] = [{ id: id('msg'), contactId: priya.id, direction: 'outbound', messageType: 'TYPE_SMS', body: 'See you soon', dateAdded: day(-2) }, { id: id('msg'), contactId: priya.id, direction: 'inbound', messageType: 'TYPE_SMS', body: 'Can we move it?', dateAdded: day(-1) }]
  const calendars: Row[] = [{ id: 'calStandIn1', name: 'Checkups', locationId: CLINIC, isActive: true, slotDuration: 30, slotDurationUnit: 'mins' }]
  const events: Row[] = [{ id: id('evt'), title: 'First visit', calendarId: 'calStandIn1', locationId: CLINIC, contactId: priya.id, appointmentStatus: 'confirmed', startTime: day(2), endTime: day(2) }, { id: id('evt'), title: 'Old visit', calendarId: 'calStandIn1', locationId: CLINIC, contactId: omar.id, appointmentStatus: 'showed', startTime: day(-5), endTime: day(-5) }]
  const bill = (contact: Row, name: string, total: number, status: string, due: number) => ({ _id: id('inv'), name, title: 'INVOICE', invoiceNumber: String(ids), status, total, amountDue: status === 'paid' ? 0 : total, amountPaid: status === 'paid' ? total : 0, currency: 'USD', contactDetails: { id: contact.id, name: `${contact.firstName} ${contact.lastName}` }, dueDate: day(due).slice(0, 10), createdAt: day(-20) })
  const invoices: Row[] = [bill(priya, 'Whitening', 300, 'sent', -5), bill(omar, 'X-ray', 80.25, 'sent', 9), bill(omar, 'Checkup', 60, 'paid', -30)]
  const tasks: Row[] = [{ id: id('tsk'), contactId: priya.id, title: 'Send the plan', body: '', dueDate: day(-1), completed: false }, { id: id('tsk'), contactId: omar.id, title: 'Old call', body: '', dueDate: day(-9), completed: true }]
  const workflows: Row[] = [{ id: 'flowStandIn1', name: 'Welcome', status: 'published', locationId: CLINIC }, { id: 'flowStandIn2', name: 'Winter offer', status: 'draft', locationId: CLINIC }]
  const customValues: Row[] = [{ id: 'valStandIn1', name: 'Opening hours', fieldKey: '{{ custom_values.opening_hours }}', value: '9 to 5' }]
  const later: Row[] = []
  /** Drafts and products that were made. */
  const made: Row[] = []
  const users: Row[] = [{ id: 'userStandIn1', name: 'Dana Desk', email: 'dana@example.com', roles: { type: 'account', role: 'admin', locationIds: [CLINIC] } }, { id: 'userStandIn2', name: 'Gus Garage', email: 'gus@example.com', roles: { type: 'account', role: 'user', locationIds: [GARAGE] } }, { id: 'userStandIn3', name: 'Ana Both', email: 'ana@example.com', roles: { type: 'account', role: 'user', locationIds: [CLINIC, GARAGE] } }, { id: 'userStandIn4', name: 'Olu Owner', email: 'olu@example.com', roles: { type: 'agency', role: 'admin', locationIds: [CLINIC, GARAGE] } }]
  /** The agency's own business: which services are rebilled at which markup, and which sub-accounts are in SaaS mode. */
  const billing = { saas: new Set([CLINIC]), paused: new Set<string>(), rebilling: {} as Record<string, Row>, coupons: [{ _id: 'cpnStandIn1', name: 'Opening', code: 'OPEN10', discountType: 'percentage', discountValue: 10, status: 'active', usageCount: 3 }] as Row[] }
  const agencyPlans = [{ planId: 'planStandIn1', title: 'Clinic plan', saasProducts: ['calendars'], isSaaSV2: true, prices: [{ id: 'priceStandIn1', billingInterval: 'month', active: true, amount: 297, currency: 'USD' }, { id: 'priceStandIn2', billingInterval: 'year', active: false, amount: 2970, currency: 'USD' }] }]
  const stepTypes = [{ kind: 'trigger', type: 'contact_created' }, { kind: 'action', type: 'sms' }, { kind: 'action', type: 'add_contact_tag' }]

  const server = createServer(async (req, res) => {
    const reply = (code: number, value: object) => void res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(value))
    const url = new URL(req.url!, 'http://ghl')
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = (raw ? JSON.parse(raw) : {}) as Row
    const { pathname: path } = url
    const query = Object.fromEntries(url.searchParams)
    const method = req.method!
    state.sent.push({ method, path, query, body })
    if (state.drop) return void req.socket.destroy()
    if (state.full > 0) { state.full--; return reply(429, { message: 'Too Many Requests' }) }
    if (state.broken > 0) { state.broken--; return reply(503, { message: 'upstream' }) }
    const wanted = path.startsWith('/saas/') || (method === 'POST' && path === '/opportunities/pipelines') || /^\/workflows\/(?!$)/.test(path) || (method === 'POST' && path === '/workflows/') ? 'v3' : /^\/users\/(?!search)/.test(path) ? 'v4' : '2021-07-28'
    if (req.headers.version !== wanted) return reply(400, { message: 'version header was not found.' })
    const token = req.headers.authorization?.replace('Bearer ', '')
    if (token !== AGENCY_TOKEN && token !== CLINIC_TOKEN) return reply(401, { statusCode: 401, message: 'Invalid Private Integration token' })
    // One answer without a scope, so a list of things can be tried with some of them refused.
    if (state.noScope && path.startsWith(state.noScope)) return reply(401, { statusCode: 401, message: 'The token is not authorized for this scope.' })
    const forAgency = path.startsWith('/saas/') || path.startsWith('/users/') || path === '/locations/' || path === '/locations/search' || path === '/users/search' || (method === 'PUT' && /^\/locations\/\w+$/.test(path))
    if (token === CLINIC_TOKEN ? forAgency : !forAgency && !path.startsWith('/locations/')) return reply(403, { statusCode: 403, message: 'The token does not have access to this location.' })
    if (token === CLINIC_TOKEN && JSON.stringify([path, query, body]).includes(GARAGE)) return reply(403, { statusCode: 403, message: 'The token does not have access to this location.' })
    const parts = path.split('/').filter(Boolean)
    const shape = `${method} ${path}`.replace(/(contacts|opportunities|locations|appointments)\/(?!search|pipelines|events|bulk)[\w-]+/, '$1/:id')
    // The address without the ids that follow, for the longer ones.
    const wide = shape.replace(/\/(tasks|workflow|customValues)\/(?!search)\w+/, '/$1').replace(/^(\w+ \/social-media-posting)\/\w+/, '$1').replace(/^(\w+ \/emails)\/locations\/[\w:]+/, '$1').replace(/^(\w+ \/products)\/\w+\//, '$1/')
      .replace(/^(\w+ \/users)\/(?!search)\w+/, '$1/:id').replace(/^(\w+ \/saas\/[a-z-]+)\/\w+$/, '$1').replace(/^(\w+ \/(?:invoices|workflows))\/\w+\/(?!validate)/, '$1/')
    const extra = Object.keys(body).find((key) => ALLOWED[wide] && !ALLOWED[wide].includes(key))
    if (extra) return reply(422, { statusCode: 422, message: [`property ${extra} should not exist`] })
    const need = (...names: string[]) => { const missing = names.find((name) => body[name] === undefined || body[name] === ''); if (missing) reply(422, { statusCode: 422, message: [`${missing} should not be empty`] }); return !missing }
    const contact = contacts.find((row) => row.id === (parts[0] === 'contacts' ? parts[1] : body.contactId ?? query.contactId))

    if (shape === 'GET /locations/search') {
      const from = Number(query.skip ?? 0)
      state.mostOpen = Math.max(state.mostOpen, ++state.open)
      await new Promise((resolve) => setTimeout(resolve, 4))
      state.open--
      if (state.pastEnd && from > locations.length) return reply(422, { statusCode: 422, message: 'skip is too large' })
      return reply(200, { locations: locations.slice(from, from + Number(query.limit ?? 10)).map(({ companyId: _, ...row }) => row) })
    }
    if (shape === 'POST /locations/') { if (!need('name', 'companyId')) return; const row = { id: id('loc'), ...body }; locations.push(row); return reply(201, row) }
    if (wide === 'POST /contacts/bulk/tags/update/add' || wide === 'POST /contacts/bulk/tags/update/remove') {
      if (!need('contacts', 'tags', 'locationId')) return
      for (const row of contacts.filter((item) => body.contacts.includes(item.id))) row.tags = path.endsWith('add') ? [...new Set([...row.tags, ...body.tags])] : row.tags.filter((tag: string) => !body.tags.includes(tag))
      return reply(201, { succeeded: true, errorCount: 0, responses: [] })
    }
    if (parts[0] === 'locations') {
      const location = locations.find((row) => row.id === parts[1])
      if (!location) return reply(400, { statusCode: 400, message: 'Location not found' })
      if (parts[2] === 'tasks') return reply(200, { tasks: tasks.filter((row) => body.completed === undefined || row.completed === body.completed).map(({ id: _id, ...row }) => ({ _id, ...row })) })
      if (parts[2] === 'customFields') return reply(200, { customFields: [{ id: 'fldStandIn1', name: 'Allergies', model: 'contact', dataType: 'TEXT', picklistOptions: [] }] })
      if (parts[2] === 'customValues') {
        if (method === 'GET') return reply(200, { customValues })
        const old = customValues.find((row) => row.id === parts[3])
        if (method === 'PUT') return old ? reply(200, { customValue: Object.assign(old, { value: '' }, body) }) : reply(400, { message: 'Custom value not found' })
        if (customValues.some((row) => row.name === body.name)) return reply(400, { message: 'Duplicate field key' })
        customValues.push({ id: id('val'), ...body })
        return reply(201, { customValue: customValues.at(-1) })
      }
      if (method === 'PUT') { if (!need('companyId')) return; Object.assign(location, body) }
      return reply(200, { location })
    }
    if (wide === 'GET /saas/agency-plans') return reply(200, agencyPlans)
    if (wide === 'GET /saas/get-saas-subscription') return billing.saas.has(parts[2]!) ? reply(200, { locationId: parts[2], saasMode: 'activated', saasPlanId: 'planStandIn1', subscriptionStatus: 'active' }) : reply(400, { message: 'No subscription found for this location' })
    if (wide === 'POST /saas/update-rebilling') {
      if (!need('product', 'locationIds', 'config')) return
      const ready = (body.locationIds as string[]).filter((item) => billing.saas.has(item))
      for (const item of ready) (billing.rebilling[item] ??= {})[body.product] = body.config
      return reply(201, { success: ready.length > 0, location_updated: ready, message: '', error: ready.length < body.locationIds.length ? 'Saas Mode not activated' : null })
    }
    if (wide === 'POST /saas/enable-saas') { if (!need('companyId', 'isSaaSV2')) return; billing.saas.add(parts[2]!); return reply(201, { ok: true, paymentMethodAdded: false }) }
    if (wide === 'POST /saas/bulk-disable-saas') { for (const item of body.locationIds) billing.saas.delete(item); return reply(201, { message: 'ok' }) }
    if (wide === 'POST /saas/pause') { billing.paused[body.paused ? 'add' : 'delete'](parts[2]!); return reply(201, true as never) }
    if (parts[0] === 'users' && parts[1] !== 'search') {
      if (method === 'POST') {
        if (!need('companyId', 'email', 'password', 'type', 'role', 'locationIds', 'firstName', 'lastName')) return
        if (!/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\w]).{12,}$/.test(body.password)) return reply(422, { message: ['password is too weak'] })
        if (users.some((row) => row.email === body.email)) return reply(400, { message: 'A user with this email already exists' })
        users.push({ id: id('user'), name: `${body.firstName} ${body.lastName}`, email: body.email, roles: { type: body.type, role: body.role, locationIds: body.locationIds } })
        return reply(201, users.at(-1)!)
      }
      const row = users.find((item) => item.id === parts[1])
      if (!row) return reply(400, { message: 'User not found' })
      if (method === 'DELETE') { users.splice(users.indexOf(row), 1); return reply(200, { succeeded: true, message: 'Queued deleting user' }) }
      if (method === 'PUT') { row.roles = { type: body.type ?? row.roles.type, role: body.role ?? row.roles.role, locationIds: body.locationIds ?? [] }; if (body.firstName) row.name = `${body.firstName} ${body.lastName}` }
      return reply(200, row)
    }
    if (shape === 'GET /users/search') return query.companyId === COMPANY ? reply(200, { users, count: users.length }) : reply(422, { message: ['companyId should not be empty'] })
    if (shape === 'POST /contacts/search') {
      const found = contacts.filter((row) => row.locationId === body.locationId && `${row.firstName} ${row.lastName} ${row.email} ${row.phone}`.toLowerCase().includes((body.query ?? '').toLowerCase()))
      return reply(200, { contacts: found.slice((body.page - 1) * body.pageLimit, body.page * body.pageLimit).map((row) => ({ ...row, contactName: `${row.firstName} ${row.lastName}` })), total: found.length })
    }
    if (shape === 'POST /contacts/') {
      if (!body.email && !body.phone && !body.firstName) return reply(422, { message: ['Pass at least one of these'] })
      const twin = contacts.find((row) => body.email && row.email === body.email)
      if (twin) return reply(400, { statusCode: 400, message: 'This location does not allow duplicated contacts.', meta: { contactId: twin.id } })
      const row = { id: id('con'), tags: [], dateAdded: day(0), ...body }
      contacts.push(row)
      return reply(201, { contact: row })
    }
    if (parts[0] === 'contacts') {
      if (!contact) return reply(400, { statusCode: 400, message: 'Contact not found' })
      if (parts[2] === 'notes') {
        if (method === 'GET') return reply(200, { notes: notes.filter((row) => row.contactId === contact.id) })
        const note = { id: id('note'), contactId: contact.id, body: body.body, bodyText: body.body }
        notes.push(note)
        return reply(201, { note })
      }
      if (parts[2] === 'tasks') {
        if (method === 'GET') return reply(200, { tasks: tasks.filter((row) => row.contactId === contact.id) })
        if (method === 'POST') { if (!need('title', 'dueDate', 'completed')) return; tasks.push({ id: id('tsk'), contactId: contact.id, ...body }); return reply(201, { task: tasks.at(-1) }) }
        const task = tasks.find((row) => row.id === parts[3] && row.contactId === contact.id)
        return task ? reply(200, { task: Object.assign(task, body) }) : reply(400, { message: 'Task not found' })
      }
      if (parts[2] === 'workflow') {
        const flow = workflows.find((row) => row.id === parts[3])
        if (!flow) return reply(400, { message: 'Workflow not found' })
        flow.people = method === 'POST' ? [...(flow.people ?? []), contact.id] : (flow.people ?? []).filter((item: string) => item !== contact.id)
        return reply(200, { succeded: true })
      }
      if (parts[2] === 'appointments') return reply(200, { events: events.filter((row) => row.contactId === contact.id) })
      if (method === 'PUT') Object.assign(contact, body)
      if (method === 'DELETE') { contacts.splice(contacts.indexOf(contact), 1); return reply(200, { succeded: true }) }
      return reply(200, { contact })
    }
    if (shape === 'POST /opportunities/pipelines') { if (!need('name', 'locationId', 'stages')) return; const row = { id: id('pipe'), name: body.name, locationId: body.locationId, stages: body.stages.map((item: Row) => ({ id: id('stage'), ...item })) }; pipelines.push(row); return reply(201, { pipeline: row }) }
    if (shape === 'GET /opportunities/pipelines') return reply(200, { pipelines: pipelines.filter((row) => row.locationId === query.locationId) })
    if (shape === 'GET /opportunities/search') {
      if (!query.location_id) return reply(422, { message: ['location_id should not be empty'] })
      const found = opportunities.filter((row) => row.locationId === query.location_id && (!query.contact_id || row.contactId === query.contact_id))
      const from = (Number(query.page ?? 1) - 1) * Number(query.limit ?? 20)
      return reply(200, { opportunities: found.slice(from, from + Number(query.limit ?? 20)), meta: { total: found.length } })
    }
    if (shape === 'POST /opportunities/') {
      if (!need('pipelineId', 'locationId', 'name', 'status')) return
      const twin = opportunities.find((row) => row.contactId === body.contactId && row.pipelineId === body.pipelineId)
      if (twin) return reply(400, { statusCode: 400, code: 'OPPORTUNITY_NO_DUPLICATE', message: 'Can not create duplicate opportunity for the contact.', meta: { existingId: twin.id } })
      const row = { id: id('opp'), createdAt: day(0), updatedAt: day(0), ...body }
      opportunities.push(row)
      return reply(201, { opportunity: row })
    }
    if (parts[0] === 'opportunities') {
      const row = opportunities.find((item) => item.id === parts[1])
      if (!row) return reply(400, { message: 'Opportunity not found' })
      if (method === 'DELETE') { opportunities.splice(opportunities.indexOf(row), 1); return reply(200, { succeded: true }) }
      return reply(200, { opportunity: Object.assign(row, body) })
    }
    if (shape === 'GET /conversations/search') {
      const last = messages.findLast((row) => row.contactId === priya.id)!
      const row = { id: 'convStandIn1', contactId: priya.id, fullName: 'Priya Stone', email: priya.email, phone: priya.phone, lastMessageBody: last.body, lastMessageType: last.messageType, lastMessageDirection: last.direction, lastMessageDate: Date.parse(last.dateAdded), unreadCount: 1 }
      const found = [row].filter((item) => (!query.contactId || item.contactId === query.contactId) && (!query.lastMessageDirection || item.lastMessageDirection === query.lastMessageDirection))
      return reply(200, { conversations: found, total: found.length })
    }
    if (/^GET \/conversations\/\w+\/messages$/.test(shape)) return reply(200, { messages: { lastMessageId: 'x', nextPage: false, messages: messages.toReversed() } })
    if (shape === 'POST /conversations/messages') {
      if (!contact) return reply(400, { message: 'Contact not found' })
      if (body.type === 'SMS' ? !body.message : !body.html || !body.subject) return reply(422, { message: ['There is no message or attachments for this message.'] })
      if (body.type === 'SMS' && !contact.phone) return reply(400, { message: 'Missing phone number' })
      if (body.scheduledTimestamp) {
        // Unix seconds. A number in milliseconds would mean the year 58000.
        if (body.scheduledTimestamp > Date.now() / 1000 + 730 * 86_400 || body.scheduledTimestamp < Date.now() / 1000) return reply(400, { message: 'scheduledTimestamp is out of range' })
        later.push({ id: id('later'), ...body })
        return reply(201, { conversationId: 'convStandIn1', messageId: body.type === 'SMS' ? later.at(-1)!.id : 'wrong-for-email', ...(body.type === 'Email' && { emailMessageId: later.at(-1)!.id }) })
      }
      messages.push({ id: id('msg'), contactId: contact.id, direction: 'outbound', messageType: `TYPE_${body.type.toUpperCase()}`, body: body.message ?? body.html, dateAdded: day(0) })
      return reply(201, { conversationId: 'convStandIn1', messageId: messages.at(-1)!.id, msg: 'Message queued successfully.' })
    }
    if (/^DELETE \/conversations\/messages\/(email\/)?\w+\/schedule$/.test(shape)) {
      const row = later.find((item) => item.id === parts.at(-2) && (item.type === 'Email') === (parts[2] === 'email'))
      if (!row) return reply(400, { message: 'Message not found' })
      later.splice(later.indexOf(row), 1)
      return reply(200, { status: 200, message: 'Scheduled message cancelled' })
    }
    if (parts[0] === 'workflows' && state.noWorkflows && (parts.length > 1 || method === 'POST')) return reply(403, { statusCode: 403, error: 'Forbidden', code: 'WORKFLOW_API_NOT_ENABLED_FOR_LOCATION', message: 'The workflow API is not enabled for this location' })
    if (shape === 'GET /workflows/step-types') return reply(200, { stepTypes: stepTypes.filter((row) => row.kind === query.kind && row.type.includes(query.query ?? '')), total: 3 })
    if (shape === 'POST /workflows/definition/validate' || shape === 'POST /workflows/') {
      if (!need('name', 'source', 'triggers', 'actions', 'edges')) return
      const wrong = [...body.triggers, ...body.actions].find((item: Row) => !stepTypes.some((row) => row.type === item.type))
      if (shape.endsWith('validate')) return reply(200, { valid: !wrong, errors: wrong ? [{ path: 'actions', message: `Unknown step type ${wrong.type}` }] : [], warnings: [] })
      workflows.push({ id: id('flow'), name: body.name, status: 'draft', locationId: query.locationId, definition: body })
      return reply(201, { workflowId: workflows.at(-1)!.id, status: 'draft', definition: body, warnings: [] })
    }
    if (wide === 'PUT /workflows/status') { const row = workflows.find((item) => item.id === parts[1])!; row.status = body.status; return reply(200, { workflowId: row.id, status: row.status }) }
    if (shape === 'GET /payments/coupon/list') return reply(200, { data: billing.coupons, totalCount: billing.coupons.length })
    if (shape === 'POST /payments/coupon') { if (!need('altId', 'altType', 'name', 'code', 'discountType', 'discountValue', 'startDate')) return; billing.coupons.push({ _id: id('cpn'), ...body }); return reply(201, billing.coupons.at(-1)!) }
    if (shape === 'GET /workflows/') return reply(200, { workflows: workflows.filter((row) => row.locationId === query.locationId) })
    if (shape === 'GET /forms/') return Number(query.limit) > 50 ? reply(422, { message: ['limit must not be greater than 50'] }) : reply(200, { forms: [{ id: 'formStandIn1', name: 'New patient', locationId: CLINIC }], total: 1 })
    if (shape === 'GET /forms/submissions') return reply(200, { submissions: [{ id: id('sub'), contactId: priya.id, formId: 'formStandIn1', name: 'Priya Stone', email: 'priya@example.com', createdAt: day(-1), others: { reason: 'Whitening', location_id: CLINIC, eventData: { ip: '203.0.113.9' } } }], meta: { total: 1 } })
    if (shape === 'GET /surveys/') return reply(200, { surveys: [], total: 0 })
    if (shape === 'GET /funnels/funnel/list') return query.type === 'funnel' ? reply(200, { funnels: [{ _id: 'funStandIn1', name: 'Smile offer', url: '/smile', steps: [{}, {}] }], count: 1 }) : reply(500, { message: 'Internal server error' })
    if (shape === 'GET /links/') return reply(200, { links: [{ id: 'linkStandIn1', name: 'Book', redirectTo: 'https://willowlane.example.com/book' }] })
    if (wide === 'GET /emails/templates') return reply(200, { items: [{ id: 'tplStandIn1', name: 'News', updatedAt: day(-3) }], total: 1 })
    if (wide === 'POST /emails/templates') return need('name', 'editorType') ? (made.push({ kind: 'template', ...body }), reply(201, { id: id('tpl'), name: body.name })) : undefined
    if (shape === 'GET /blogs/site/all') return reply(200, { data: [{ _id: 'blogStandIn1', name: 'Clinic blog' }] })
    if (shape === 'GET /blogs/posts/all') return reply(200, { blogs: [{ _id: 'postStandIn1', title: 'Healthy gums', status: 'PUBLISHED', updatedAt: day(-3) }], count: 1 })
    if (shape === 'POST /blogs/posts') return need('title', 'locationId', 'blogId', 'rawHTML', 'status') ? (made.push({ kind: 'blog', ...body }), reply(201, { data: { _id: id('post') } })) : undefined
    if (wide === 'GET /social-media-posting/accounts') return reply(200, { results: { accounts: [{ id: 'socStandIn1', name: 'Willow Lane', platform: 'facebook', isExpired: false }] } })
    if (/^POST \/social-media-posting\/\w+\/posts\/list$/.test(shape)) return typeof body.limit === 'string' ? reply(200, { results: { posts: [{ _id: 'spStandIn1', summary: 'Open day', status: 'draft', platform: 'facebook' }], count: 1 } }) : reply(422, { message: ['limit must be a string'] })
    if (wide === 'POST /social-media-posting/posts') return need('type') ? (made.push({ kind: 'social', ...body }), reply(201, { success: true, results: {} })) : undefined
    if (shape === 'GET /products/') return reply(200, { products: [{ _id: 'prdStandIn1', name: 'Whitening kit', productType: 'PHYSICAL' }], total: [{ total: 1 }] })
    if (shape === 'POST /products/') return need('name', 'locationId', 'productType') ? (made.push({ kind: 'product', ...body }), reply(201, { _id: id('prd'), ...body })) : undefined
    if (wide === 'GET /products/price') return reply(200, { prices: [{ _id: 'prcStandIn1', name: 'Kit', type: 'one_time', amount: 49.5, currency: 'USD' }], total: 1 })
    if (wide === 'POST /products/price') return need('name', 'type', 'currency', 'amount', 'locationId') ? (made.push({ kind: 'price', ...body }), reply(201, { _id: id('prc') })) : undefined
    if (/^GET \/calendars\/\w+\/free-slots$/.test(shape)) {
      if (Number(query.endDate) - Number(query.startDate) > 31 * DAY) return reply(400, { message: 'The date range is too long' })
      const date = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10)
      return reply(200, { [date]: { slots: [`${date}T09:00:00-06:00`, `${date}T09:30:00-06:00`] }, traceId: 'x' })
    }
    if (shape === 'GET /calendars/') return reply(200, { calendars: calendars.filter((row) => row.locationId === query.locationId) })
    if (shape === 'GET /calendars/events') {
      if (!query.calendarId && !query.userId && !query.groupId) return reply(400, { message: 'Either of userId, groupId or calendarId is required' })
      return reply(200, { events: events.filter((row) => row.calendarId === query.calendarId && Date.parse(row.startTime) >= Number(query.startTime) && Date.parse(row.startTime) <= Number(query.endTime)) })
    }
    if (shape === 'POST /calendars/events/appointments') {
      if (!need('calendarId', 'locationId', 'contactId', 'startTime')) return
      if (!/T\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.test(body.startTime)) return reply(400, { message: 'startTime must be a valid ISO 8601 date string' })
      if (events.some((row) => Date.parse(row.startTime) === Date.parse(body.startTime))) return reply(400, { message: 'The slot you have selected is no longer available.' })
      const row = { id: id('evt'), ...body }
      events.push(row)
      return reply(201, row)
    }
    if (shape === 'PUT /calendars/events/appointments/:id') {
      const row = events.find((item) => item.id === parts.at(-1))
      if (!row) return reply(400, { message: 'Appointment not found' })
      return reply(200, Object.assign(row, body.startTime && !body.appointmentStatus ? { appointmentStatus: 'new' } : {}, body))
    }
    if (parts[0] === 'invoices' && parts[1]) {
      const row = invoices.find((item) => item._id === parts[1])
      if (!row) return reply(400, { message: 'Invoice not found' })
      if (method === 'GET') return query.altId ? reply(200, row) : reply(422, { message: ['altId should not be empty'] })
      if (!need('altId', 'altType')) return
      if (parts[2] === 'send') { if (!need('userId', 'action', 'liveMode')) return; row.status = 'sent'; row.sentBy = body }
      if (parts[2] === 'record-payment') {
        if (!need('mode', 'amount', 'notes')) return
        if (state.strictPayments && !body.card) return reply(422, { message: ['card should not be empty', 'cheque should not be empty'] })
        Object.assign(row, { amountPaid: row.amountPaid + body.amount, amountDue: row.amountDue - body.amount, status: row.amountDue - body.amount > 0 ? 'partially_paid' : 'paid', paidBy: body })
      }
      if (parts[2] === 'void') row.status = 'void'
      return reply(200, { success: true, invoice: row })
    }
    if (shape === 'GET /invoices/') {
      if (!query.altId || query.altType !== 'location' || !query.limit || query.offset === undefined) return reply(422, { message: ['altId, altType, limit and offset are required'] })
      const found = invoices.filter((row) => !query.contactId || row.contactDetails.id === query.contactId)
      return reply(200, { invoices: found.slice(Number(query.offset), Number(query.offset) + Number(query.limit)), total: found.length })
    }
    if (shape === 'POST /invoices/') {
      if (!need('altId', 'altType', 'name', 'businessDetails', 'currency', 'items', 'discount', 'contactDetails', 'issueDate', 'sentTo', 'liveMode')) return
      const row = { _id: id('inv'), status: 'draft', total: body.items[0].amount, amountDue: body.items[0].amount, amountPaid: 0, ...body }
      invoices.push(row)
      return reply(201, row)
    }
    reply(404, { statusCode: 404, message: `Cannot ${method} ${path}` })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state, locations, contacts, opportunities, notes, messages, events, invoices, calendars, pipelines, tasks, workflows, customValues, later, made, users, billing,
    /** What was sent since the last look, without the plain lookups. */
    writes: () => state.sent.filter((item) => item.method !== 'GET' && !/\/(search|list|validate)$/.test(item.path)),
    close: () => { server.closeAllConnections(); server.close() },
  }
}
