import type { DatabaseSync } from 'node:sqlite'
import { AREAS, type Area, type Rule } from '../shared/types.ts'

// Every business and person below is invented. Emails use example.com and phone
// numbers use the 555-01xx range, neither of which can reach anyone.

const HOUR = 3_600_000
const DAY = 24 * HOUR

const ACCOUNTS: [name: string, city: string, industry: string, plan: string, level: string, askAi: number, services: string[]][] = [
  ['Brightside Dental', 'Austin, Texas', 'Dental clinic', 'plan_growth', 'level_operator', 1, ['Whitening', 'Implant consult', 'New patient exam']],
  ['Harbor Roofing Co', 'Portland, Maine', 'Roofing', 'plan_growth', 'level_operator', 1, ['Roof replacement', 'Leak repair', 'Gutter install']],
  ['Maple & Main Realty', 'Madison, Wisconsin', 'Real estate', 'plan_scale', 'level_operator', 1, ['Listing', 'Buyer search', 'Home valuation']],
  ['Northstar Fitness', 'Denver, Colorado', 'Gym', 'plan_starter', 'level_operator', 1, ['Annual membership', 'Personal training', 'Team plan']],
  ['Lumen Skin Clinic', 'San Diego, California', 'Skin care', 'plan_growth', 'level_builder', 1, ['Laser package', 'Facial series', 'Consultation']],
  ['Cedar Grove Landscaping', 'Raleigh, North Carolina', 'Landscaping', 'plan_starter', 'level_assistant', 1, ['Patio build', 'Garden design', 'Monthly care']],
  ['Bluebird Pediatrics', 'Columbus, Ohio', 'Medical clinic', 'plan_scale', 'level_assistant', 1, ['New family intake', 'Checkup', 'Sports physical']],
  ['Ironwood Auto Repair', 'Tulsa, Oklahoma', 'Auto repair', 'plan_starter', 'level_operator', 1, ['Brake service', 'Fleet contract', 'Engine rebuild']],
  ['Saffron Table', 'Chicago, Illinois', 'Restaurant', 'plan_starter', 'level_assistant', 0, ['Private dinner', 'Catering', 'Wedding tasting']],
  ['Pinecrest Law', 'Atlanta, Georgia', 'Law firm', 'plan_scale', 'level_assistant', 0, ['Estate plan', 'Business setup', 'Contract review']],
  ['Tidewater Pools', 'Tampa, Florida', 'Pool service', 'plan_growth', 'level_operator', 1, ['Pool build', 'Weekly cleaning', 'Heater install']],
  ['Juniper Pet Care', 'Boise, Idaho', 'Pet care', 'plan_starter', 'level_assistant', 0, ['Boarding', 'Grooming plan', 'Puppy class']],
]
const FIRST = ['Amara', 'Ben', 'Carla', 'Diego', 'Elise', 'Farid', 'Grace', 'Hugo', 'Imani', 'Jonas', 'Keiko', 'Liam', 'Mina', 'Noor', 'Oscar', 'Paula', 'Quinn', 'Rosa', 'Samir', 'Tess', 'Uma', 'Victor', 'Wendy', 'Yusuf']
const LAST = ['Abbott', 'Bauer', 'Castillo', 'Dunn', 'Ekberg', 'Foster', 'Grant', 'Hale', 'Iqbal', 'Jensen', 'Kaur', 'Lowe', 'Moreno', 'Novak', 'Okafor', 'Pratt', 'Reyes', 'Sato', 'Thorne', 'Vance', 'Walsh', 'Young']
const TAGS = ['new lead', 'customer', 'vip', 'website', 'referral', 'follow up']
const STAGES = ['New', 'Contacted', 'Proposal sent', 'Negotiation', 'Won', 'Lost']
const QUESTIONS = [
  'Hi, do you have anything open later this week?',
  'Could you send me the price for that again?',
  'Is it possible to move my booking to the afternoon?',
  'Thanks for the quote. Can we pay in two parts?',
  'I filled in the form on your site but nobody called me back.',
  'Do you work weekends?',
]
const ANSWERS = [
  'Thanks for getting in touch. I will check and get right back to you.',
  'Yes, we can do that. I have sent you the details by email.',
  'You are all set. See you then!',
]

/** Repeatable numbers, so every fresh install gets the same sample data. */
function numbers(state: number) {
  const random = () => {
    state = (state * 1103515245 + 12345) % 2147483648
    return state / 2147483648
  }
  return {
    random,
    pick: <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!,
    between: (low: number, high: number) => low + Math.floor(random() * (high - low + 1)),
  }
}
const adder = (db: DatabaseSync) => (table: string, row: Record<string, string | number>) => {
  const keys = Object.keys(row)
  db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row))
}

/** What each built-in access level allows in the areas that came later. */
const LATER: Record<string, Partial<Record<Area, Rule>>> = {
  level_assistant: { tasks: 'view', workflows: 'view', marketing: 'view', products: 'view', bulk: 'view', billing: 'view' },
  level_operator: { tasks: 'edit', workflows: 'edit', marketing: 'edit', products: 'edit', bulk: 'edit', billing: 'edit' },
  level_builder: { tasks: 'edit', workflows: 'edit', marketing: 'edit', products: 'edit', bulk: 'edit', billing: 'edit' },
}
/** Gives older access levels a rule for each newer area. In levels a person made or changed, anything new stays off until they allow it. */
export function fillRules(db: DatabaseSync) {
  for (const row of db.prepare('SELECT id, modified, rules FROM levels').all() as { id: string; modified: number; rules: string }[]) {
    const rules = JSON.parse(row.rules) as Partial<Record<Area, Rule>>
    if (AREAS.every((area) => rules[area])) continue
    // Since users are only changed when the person says so and sees it first, the built-in Operator may do it as well.
    if (row.id === 'level_operator' && !row.modified && !rules.billing) rules.users = 'edit'
    const known = row.modified ? { tasks: rules.contacts } : LATER[row.id] ?? { tasks: rules.contacts }
    const full = Object.fromEntries(AREAS.map((area) => [area, rules[area] ?? known[area as 'tasks'] ?? 'off']))
    db.prepare('UPDATE levels SET rules = ? WHERE id = ?').run(JSON.stringify(full), row.id)
  }
}

/** Sample tasks, workflows, forms, products and content for the invented businesses. */
export function seedMore(db: DatabaseSync, now: number) {
  const { random, pick, between } = numbers(20261231)
  const add = adder(db)
  ACCOUNTS.forEach(([name, city, , , , , services], a) => {
    const n = a + 1
    const account = `acc_${String(n).padStart(2, '0')}`
    // Someone may have deleted samples before this was added.
    if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(account)) return
    const site = `https://${name.toLowerCase().replace(/[^a-z]+/g, '')}.example.com`
    const first = services[0]!
    let made = 0
    const item = (kind: string, title: string, info: object, age = between(5, 300)) => {
      const id = `${kind.slice(0, 3)}_${n}_${++made}`
      add('items', { id, account_id: account, kind, name: title, info: JSON.stringify(info), created_at: now - age * DAY })
      return id
    }
    item('workflow', 'New lead welcome', { status: 'published', does: 'Sends a welcome SMS and email, then makes a task to call' })
    item('workflow', 'Appointment reminders', { status: 'published', does: 'Reminds by SMS a day and an hour before' })
    item('workflow', 'Ask for a review', { status: random() < 0.6 ? 'published' : 'draft', does: 'Asks for a review two days after the job' })
    item('custom_value', 'Business hours', { key: 'business_hours', value: 'Mon to Fri, 9 AM to 5 PM' })
    item('custom_value', 'Review link', { key: 'review_link', value: `${site}/review` })
    item('custom_value', 'Current offer', { key: 'current_offer', value: `10% off your first ${first.toLowerCase()}` })
    item('custom_field', 'Preferred contact time', { for: 'contact', type: 'Choice', options: ['Morning', 'Afternoon', 'Evening'] })
    item('custom_field', 'Budget', { for: 'opportunity', type: 'Money' })
    const form = item('form', 'Website enquiry', { fields: ['Name', 'Email', 'Phone', 'Service', 'Message'] })
    const survey = item('survey', 'How did we do?', { fields: ['Score from 1 to 10', 'What could be better?'] })
    for (const service of services) item('product', service, { type: 'Service', price: between(3, 60) * 25, per: random() < 0.25 ? 'month' : null })
    item('funnel', `${first} landing page`, { address: `${site}/${first.toLowerCase().replace(/[^a-z]+/g, '-')}`, pages: between(2, 4) })
    item('trigger_link', 'Book online', { address: `${site}/book` })
    item('email_template', 'Monthly news', { subject: `News from ${name}`, status: 'saved' })
    item('blog_post', `What to know before your first ${first.toLowerCase()}`, { status: 'published' })
    item('social_post', `Happy customers this week in ${city.split(',')[0]}`, { status: 'published' }, between(2, 20))
    const people = db.prepare('SELECT id, name FROM contacts WHERE account_id = ? ORDER BY rowid').all(account) as { id: string; name: string }[]
    people.forEach((person, c) => {
      if (random() < 0.35) add('contact_tasks', {
        id: `todo_${n}_${c + 1}`, account_id: account, contact_id: person.id, title: pick(['Call back', 'Send the quote', 'Check the paperwork', 'Ask for a review']),
        details: '', due_at: now + between(-4, 6) * DAY, done: random() < 0.3 ? 1 : 0,
      })
      if (random() < 0.4) add('submissions', { id: `sub_${n}_${c + 1}_f`, account_id: account, item_id: form, contact_id: person.id, answers: JSON.stringify({ Service: pick(services), Message: pick(QUESTIONS) }), created_at: now - between(0, 40) * DAY })
      if (random() < 0.35) {
        const score = pick([10, 9, 9, 8, 7, 5])
        add('submissions', { id: `sub_${n}_${c + 1}_s`, account_id: account, item_id: survey, contact_id: person.id, answers: JSON.stringify({ 'Score from 1 to 10': score, 'What could be better?': score > 7 ? 'Nothing, thank you.' : pick(['The wait was long.', 'I would like more reminders.']) }), created_at: now - between(0, 60) * DAY })
      }
    })
  })
}

export function seed(db: DatabaseSync, now: number) {
  const { random, pick, between } = numbers(20261230)
  const add = adder(db)
  const rules = (rule: Rule) => JSON.stringify(Object.fromEntries(AREAS.map((area) => [area, rule])))

  add('levels', { id: 'level_assistant', name: 'Assistant', description: 'Read-only access', builtin: 1, rules: rules('view'), can_delete: 0 })
  add('levels', { id: 'level_builder', name: 'Builder', description: 'Read, write and delete', builtin: 1, rules: rules('edit'), can_delete: 1 })
  add('levels', { id: 'level_operator', name: 'Operator', description: 'Read and write access', builtin: 1, rules: rules('edit'), can_delete: 0 })

  add('plans', { id: 'plan_starter', name: 'Starter', price: 97, includes: JSON.stringify(['1 calendar', '500 contacts', 'Email']) })
  add('plans', { id: 'plan_growth', name: 'Growth', price: 297, includes: JSON.stringify(['5 calendars', '10,000 contacts', 'Email and SMS', 'Automations']) })
  add('plans', { id: 'plan_scale', name: 'Scale', price: 497, includes: JSON.stringify(['Unlimited calendars', 'Unlimited contacts', 'Email and SMS', 'Automations', 'Priority support']) })

  let person = 0
  const nextName = () => {
    const name = `${FIRST[person % FIRST.length]} ${LAST[(person * 7) % LAST.length]}`
    person += 1
    return name
  }
  const email = (name: string) => `${name.toLowerCase().replace(' ', '.')}@example.com`
  const phone = () => `+1 555 01${String(between(0, 99)).padStart(2, '0')}`

  ACCOUNTS.forEach(([name, city, industry, plan, level, askAi, services], a) => {
    const account = `acc_${String(a + 1).padStart(2, '0')}`
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '')
    add('accounts', {
      id: account, name, city, industry, email: `hello@${slug}.example.com`, phone: phone(),
      plan_id: plan, level_id: level, ask_ai: askAi, created_at: now - between(60, 700) * DAY,
    })
    const userCount = between(1, 4)
    for (let u = 0; u < userCount; u++) {
      const user = nextName()
      add('users', { id: `usr_${a + 1}_${u + 1}`, account_id: account, name: user, email: email(user), role: u === 0 ? 'Admin' : 'User' })
    }
    const contactCount = between(8, 12)
    for (let c = 0; c < contactCount; c++) {
      const contact = `con_${a + 1}_${c + 1}`
      const who = nextName()
      const tags = [...new Set([pick(TAGS), pick(TAGS)])]
      const service = pick(services)
      add('contacts', {
        id: contact, account_id: account, name: who, email: email(who), phone: phone(), tags: JSON.stringify(tags),
        notes: JSON.stringify(random() < 0.35 ? [`Asked about ${service.toLowerCase()}.`] : []), created_at: now - between(1, 120) * DAY,
      })
      if (random() < 0.65) {
        add('opportunities', {
          id: `opp_${a + 1}_${c + 1}`, account_id: account, contact_id: contact, title: service,
          value: between(2, 90) * 100, stage: pick(STAGES), updated_at: now - between(0, 45) * DAY,
        })
      }
      if (random() < 0.6) {
        const asked = now - between(2, 200) * HOUR
        const channel = pick(['SMS', 'Email'])
        add('inbox', { id: `msg_${a + 1}_${c + 1}_1`, account_id: account, contact_id: contact, direction: 'in', channel, body: pick(QUESTIONS), created_at: asked })
        if (random() < 0.55) {
          add('inbox', { id: `msg_${a + 1}_${c + 1}_2`, account_id: account, contact_id: contact, direction: 'out', channel, body: pick(ANSWERS), created_at: asked + between(10, 90) * 60_000 })
        }
      }
      if (random() < 0.4) {
        const day = new Date(now + between(-6, 12) * DAY)
        day.setHours(between(9, 16), pick([0, 30]), 0, 0)
        add('appointments', {
          id: `apt_${a + 1}_${c + 1}`, account_id: account, contact_id: contact, title: service, starts_at: day.getTime(),
          status: day.getTime() < now ? pick(['Completed', 'Completed', 'No show']) : 'Booked',
        })
      }
      if (random() < 0.35) {
        add('invoices', {
          id: `inv_${a + 1}_${c + 1}`, account_id: account, contact_id: contact, description: service,
          amount: between(1, 40) * 50, status: pick(['Draft', 'Due', 'Overdue', 'Paid', 'Paid']), created_at: now - between(1, 60) * DAY,
        })
      }
    }
  })

  add('skills', {
    id: 'skl_followup', name: 'Friendly follow-up', description: 'Use when drafting a follow-up message to a lead or customer.', active: 1, updated_at: now,
    instructions: '1. Look up the contact and read the last conversation first.\n2. Keep it under 60 words.\n3. Mention the exact service they asked about.\n4. End with one easy question.\n5. Show the draft in the chat before sending anything.',
  })
}
