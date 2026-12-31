import { LayoutTemplate } from 'lucide-react'
import { useState } from 'react'
import { startWith, useAccount } from '../store.tsx'
import { Chips, Empty, Search } from '../ui.tsx'

type Group = 'contacts' | 'talk' | 'sales' | 'calendar' | 'money' | 'marketing' | 'workflows' | 'saas' | 'users' | 'settings'
const GROUPS: Record<Group, string> = { contacts: 'Contacts', talk: 'Conversations', sales: 'Sales', calendar: 'Calendar', money: 'Money and products', marketing: 'Marketing', workflows: 'Automation', saas: 'SaaS', users: 'Users', settings: 'Settings' }

/** Square brackets mark what the person should fill in before sending. */
const TEMPLATES: { group: Group; title: string; about: string; prompt: string }[] = [
  { group: 'contacts', title: 'Prepare me for a meeting', about: 'Everything about one person on one page', prompt: 'Prepare me for my next meeting with [contact]. Tell me who they are, where things stand, what was last said, open tasks, deals and invoices, and suggest one next step.' },
  { group: 'contacts', title: 'Add or update a contact', about: 'Checks for a double before adding', prompt: 'Help me add a contact. Look for a double first, and update that one if it is the same person. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'contacts', title: 'Clean up contact records', about: 'Find missing phone numbers, emails and tags', prompt: 'Look through the contacts in [sub-account]. List the ones with no phone number, no email or no tags, and suggest what to fix first.' },
  { group: 'contacts', title: 'Tag a group of people', about: 'One tag for everyone who fits', prompt: 'Help me add a tag to a group of contacts in one sub-account. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'contacts', title: 'Plan my follow-ups', about: 'Tasks for people who went quiet', prompt: 'Find people with an open deal and no contact in the last 14 days, and set up a follow-up task for each of them. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'contacts', title: 'What is on my list?', about: 'Open and late tasks, most urgent first', prompt: 'Show the open tasks in every sub-account you can open. Put late ones first and suggest an order to work through them.' },
  { group: 'talk', title: 'Answer waiting conversations', about: 'Draft replies to people who wrote last', prompt: 'Find conversations waiting for an answer in [sub-account]. Write a short, friendly reply for each one and ask me before you send it.' },
  { group: 'talk', title: 'Send one message to many', about: 'A text or email to a chosen group', prompt: 'Help me send one message to a group of contacts in one sub-account. Use their first names, and leave out anyone who asked not to be contacted. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'talk', title: 'Send a message later', about: 'Write it now, send it at the right time', prompt: 'Help me schedule a text or an email to one contact. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'talk', title: 'Ask for a review', about: 'A kind request after a finished job', prompt: 'Help me ask recent customers for a review. Find people whose deal was won in the last 30 days and write a short, personal request. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'talk', title: 'Win back quiet customers', about: 'Write to people you have not heard from', prompt: 'Help me win back customers in one sub-account who have been quiet for 90 days. Suggest the group, an offer and the message. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'talk', title: 'Reminder before a visit', about: 'Fewer missed appointments', prompt: 'Find the appointments of the next 2 days in one sub-account and schedule a friendly reminder for each person. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'sales', title: 'Pipeline chart', about: 'Open deals by stage as a chart', prompt: 'Show the open deals in [sub-account] by stage as a chart, then tell me in two sentences what stands out.' },
  { group: 'sales', title: 'Deals that are stuck', about: 'Find what has not moved, and why', prompt: 'Which open deals in [sub-account] have not changed in 14 days? For each one, check the last conversation and suggest a next step.' },
  { group: 'sales', title: 'Add a deal', about: 'For a new or existing contact', prompt: 'Help me add a deal to a pipeline. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'sales', title: 'Move a deal forward', about: 'Change its stage, value or status', prompt: 'Help me update a deal. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'sales', title: 'Write a proposal', about: 'A Word document you can send', prompt: 'Help me write a one-page proposal for a contact as a Word document. Use what we know about them. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'sales', title: 'Compare my clients', about: 'Pipeline side by side across sub-accounts', prompt: 'Compare the open pipeline of the sub-accounts you can open in a chart, and list the three biggest open deals of each.' },
  { group: 'sales', title: 'Set up a pipeline', about: 'With its stages, in the right order', prompt: 'Add a pipeline called [name] to [sub-account] with these stages: [stage 1], [stage 2], [stage 3].' },
  { group: 'calendar', title: 'Book an appointment', about: 'Finds free times first', prompt: 'Help me book an appointment for a contact. Look up the free times and offer me three of them. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'calendar', title: 'My week ahead', about: 'Appointments by day, with a heads-up', prompt: 'Show the appointments of the next 7 days in every sub-account you can open, by day. Point out days that are full or empty.' },
  { group: 'calendar', title: 'Missed appointments', about: 'Who did not show up, and what to do', prompt: 'Who missed an appointment in [sub-account] in the last 14 days? Write a short message for each one to pick a new time, and ask me before you send it.' },
  { group: 'money', title: 'Who owes money?', about: 'Unpaid invoices, oldest first', prompt: 'List the unpaid invoices in [sub-account] with how late each one is and the total. Then write a polite reminder for the three oldest.' },
  { group: 'money', title: 'Create an invoice', about: 'A draft for one contact', prompt: 'Help me create an invoice for a contact. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'money', title: 'Send an invoice', about: 'With a link to pay it', prompt: 'Send the invoice of [contact] in [sub-account] by [email or SMS].' },
  { group: 'money', title: 'Record a payment', about: 'For money you already got another way', prompt: '[Contact] in [sub-account] paid their invoice by [cash, bank transfer or check]. Record it.' },
  { group: 'money', title: 'Make a discount code', about: 'Percent or amount, with an end date', prompt: 'Add the discount code [code] to [sub-account]: [percent]% off until [date].' },
  { group: 'money', title: 'Money in, by month', about: 'Paid invoices as a chart', prompt: 'Add up the paid invoices in [sub-account] by month, show them as a line chart and explain any big change.' },
  { group: 'money', title: 'Add a product', about: 'With a one-time or repeating price', prompt: 'Help me add a product with a price. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'money', title: 'Price list as a sheet', about: 'All products in an Excel file', prompt: 'Make an Excel file of all products in [sub-account] with type and price, sorted by name.' },
  { group: 'marketing', title: 'Month of social posts', about: 'Ideas and drafts, ready to check', prompt: 'Help me plan a month of social posts for one sub-account. Suggest 8 posts and save the ones I like as drafts. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'marketing', title: 'Publish a post', about: 'Now or at a set time, on chosen accounts', prompt: 'Publish this post on the [Facebook, LinkedIn or Google] account of [sub-account] on [date and time]: [text]' },
  { group: 'marketing', title: 'Write a blog post', about: 'Saved as a draft', prompt: 'Help me write a blog post for one sub-account and save it as a draft. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'marketing', title: 'Email newsletter', about: 'A template you can use again', prompt: 'Help me write an email newsletter for one sub-account and save it as an email template. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'marketing', title: 'Look at the competition', about: 'What others nearby offer, with sources', prompt: 'Search the web for three competitors of [business] in [city]. Compare what they offer, their prices and their reviews in a table, and suggest one thing we could do better.' },
  { group: 'marketing', title: 'Learn a brand from its website', about: 'Tone, services and offers in one note', prompt: 'Read [website address]. Write a short brand guide with tone of voice, services, offers and words to use or avoid. Ask me if you should remember it.' },
  { group: 'marketing', title: 'Who filled in my forms?', about: 'New answers, sorted by how promising they are', prompt: 'Show the form answers of the last 7 days in [sub-account]. Sort them by how promising they look and suggest who to call first.' },
  { group: 'marketing', title: 'Make a picture', about: 'For a post, an offer or a page', prompt: 'Make a picture for a social post. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'marketing', title: 'Campaign plan', about: 'Goal, steps and dates in one picture', prompt: 'Plan a simple campaign for one sub-account. Show the steps as a diagram and give me a checklist. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'workflows', title: 'What is running?', about: 'Workflows and whether they are on', prompt: 'List the workflows in [sub-account] with their status, and say in plain words what each one is probably for, judging by its name.' },
  { group: 'workflows', title: 'Build a workflow', about: 'Saved as a draft for you to check', prompt: 'Build a workflow in [sub-account] as a draft. When [what happens], do this: [step 1], then [step 2].' },
  { group: 'workflows', title: 'Switch a workflow on or off', about: 'Publish it, or make it a draft again', prompt: 'Switch [on or off] the workflow [name] in [sub-account].' },
  { group: 'workflows', title: 'Add someone to a workflow', about: 'Start an automation for one contact', prompt: 'Help me add a contact to a workflow. Ask me for whatever you need first, then show me a short summary before you change or send anything.' },
  { group: 'workflows', title: 'Morning brief every weekday', about: 'A task that runs by itself', prompt: 'Set up a task for every weekday at 8:00: tell me about the appointments of the day, conversations waiting for an answer and late invoices, most urgent first.' },
  { group: 'workflows', title: 'Friday report', about: 'The week in numbers, every Friday', prompt: 'Set up a task for every Friday at 16:00: sum up the week for each sub-account you can open, with new contacts, deals won and money received.' },
  { group: 'saas', title: 'Turn on rebilling', about: 'Clients pay for what they use, plus your markup', prompt: 'Turn on rebilling for [phone, email or AI] in [sub-accounts] with a markup of [percent]%.' },
  { group: 'saas', title: 'Turn on SaaS mode', about: 'Make a sub-account a paying client', prompt: 'Turn on SaaS mode for [sub-account] on the [plan] plan, paid by the [month or year].' },
  { group: 'saas', title: 'Pause a client', about: 'And resume them later', prompt: 'Pause [sub-account].' },
  { group: 'saas', title: 'Compare plans', about: 'See every plan side by side, with who is on it', prompt: 'Show my plans in a table with price, what each includes, and how many sub-accounts are on it.' },
  { group: 'saas', title: 'Monthly plan income', about: 'Add up what sub-accounts pay each month', prompt: 'Work out my monthly income from sub-account plans. Break it down by plan and give the total.' },
  { group: 'saas', title: 'Set up a new sub-account', about: 'Create a client from a few details', prompt: 'Create a new sub-account called [business name] in [city], industry [industry], on the [plan] plan.' },
  { group: 'saas', title: 'Find upgrade candidates', about: 'Spot busy clients on a small plan', prompt: 'Which sub-accounts on the Starter plan are busiest? Compare contacts, pipeline value and appointments, then suggest who to talk to about upgrading.' },
  { group: 'saas', title: 'Move a client to another plan', about: 'Change the plan for one sub-account', prompt: 'Move [sub-account] to the [plan] plan.' },
  { group: 'saas', title: 'Unpaid invoice check', about: 'List who owes money and how much', prompt: 'Go through every sub-account you can open and list unpaid invoices. Group them by sub-account, overdue first.' },
  { group: 'users', title: 'Add a team member', about: 'Give someone a sign-in for one client', prompt: 'Add [name], [email], as a [User or Admin] in [sub-account].' },
  { group: 'users', title: 'Who has admin access?', about: 'Review admins across your clients', prompt: 'List every admin user in each sub-account you can open. Point out any sub-account with more than one.' },
  { group: 'users', title: 'Change a role', about: 'Switch a person between User and Admin', prompt: 'Change [name] in [sub-account] to [User or Admin].' },
  { group: 'users', title: 'User list as a file', about: 'Save all users to a spreadsheet file', prompt: 'Make a CSV file of all users in the sub-accounts you can open, with name, email, role and sub-account.' },
  { group: 'users', title: 'Remove a leaver', about: 'Find and remove someone who left', prompt: '[Name] has left. Find every sub-account where they are a user and remove them.' },
  { group: 'settings', title: 'Update business details', about: 'Fix an address, phone number or email', prompt: 'Update [sub-account]: set the phone to [phone] and the email to [email].' },
  { group: 'settings', title: 'Find missing details', about: 'Check client records for gaps', prompt: 'Check all sub-accounts for missing details such as city, phone, email or industry, and list what needs filling in.' },
  { group: 'settings', title: 'What can Ask AI open?', about: 'See access for each sub-account', prompt: 'List my sub-accounts with their access level, and say in plain words what you can and cannot do in each one.' },
  { group: 'settings', title: 'Client summary', about: 'A one-page overview of one client', prompt: 'Give me a one-page summary of [sub-account]: details, pipeline, unanswered conversations, upcoming appointments and unpaid invoices. Save it as a file.' },
]

export function Templates() {
  const account = useAccount()
  const [term, setTerm] = useState('')
  const [group, setGroup] = useState<'all' | Group>('all')
  const matches = TEMPLATES.filter((item) => `${item.title} ${item.about}`.toLowerCase().includes(term.toLowerCase()))
  const list = matches.filter((item) => group === 'all' || item.group === group)
  return (
    <div className="page">
      <header className="page-head"><h1>Templates</h1><span className="grow" /><Search label="Search templates" value={term} onChange={setTerm} /></header>
      <Chips label="Category" value={group} onChange={setGroup} options={[{ id: 'all', name: 'All', count: matches.length }, ...(Object.keys(GROUPS) as Group[]).map((id) => ({ id, name: GROUPS[id], count: matches.filter((item) => item.group === id).length }))]} />
      <div className="cards">
        {list.map((item) => <button key={item.title} type="button" className="card press" onClick={() => startWith(account?.name ? item.prompt.replaceAll('[sub-account]', account.name) : item.prompt)}><h2>{item.title}</h2><p>{item.about}</p><span className="dim small">{GROUPS[item.group]}</span></button>)}
      </div>
      {!list.length && <Empty icon={LayoutTemplate} title="No templates match"><p>Try another word or category.</p></Empty>}
    </div>
  )
}
