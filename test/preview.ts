// Runs the real app against the stand-in AI, with throwaway data, to click through it without a key.
// Start it with: npm run preview   Then open http://localhost:4101
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeAi, type Reply, type Sent } from './fake-ai.ts'
import { fakeDeepSeek } from './fake-deepseek.ts'
import { CLINIC, fakeGhl } from './fake-ghl.ts'
import { fakeGoogle, type GoogleSent } from './fake-google.ts'
import { fakeGroq, type GroqSent } from './fake-groq.ts'

const REPORT = '# Brightside Dental\n\nA short sample report.\n\n| Stage | Deals |\n|---|---|\n| New | 2 |\n| Won | 1 |\n'
const block = (kind: string, value: string | object) => `\`\`\`${kind}\n${typeof value === 'string' ? value : JSON.stringify(value)}\n\`\`\``
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const CHARTS = ['Open deals at Brightside Dental are worth **$24,550**, and most of it sits in Proposal sent.',
  block('chart', { type: 'bar', title: 'Open deals by stage', labels: ['New', 'Contacted', 'Proposal sent', 'Negotiation'], series: [{ name: 'Value', values: [4200, 3150, 12700, 4500] }], unit: '$' }),
  block('chart', { type: 'line', title: 'Money received each month', labels: MONTHS, series: [{ name: 'Brightside Dental', values: [8200, 9100, 7600, 10400, 11800, 12100, 9800, 10900, 13200, 14100, 13900, 15400] }, { name: 'Ironwood Auto Repair', values: [4100, 4600, 5200, 4900, 5300, 6100, 6800, 6500, 6900, 7200, null, 7900] }], unit: '$' }),
  block('chart', { type: 'pie', title: 'Where new contacts came from', labels: ['Website form', 'Phone call', 'Facebook', 'Google', 'Friend'], series: [{ name: 'Contacts', values: [42, 18, 27, 33, 9] }] }),
  block('chart', { type: 'funnel', title: 'From visit to customer', labels: ['Visited', 'Filled in the form', 'Booked', 'Showed up', 'Bought'], series: [{ name: 'People', values: [1840, 412, 168, 131, 58] }] }),
  block('chart', { type: 'radar', title: 'How two clients compare', labels: ['Speed of reply', 'Reviews', 'Show-up rate', 'Repeat visits', 'Deals won'], series: [{ name: 'Brightside Dental', values: [82, 91, 76, 64, 58] }, { name: 'Ironwood Auto Repair', values: [61, 78, 88, 72, 49] }], unit: '%' }),
  block('chart', { type: 'bar', title: 'Messages by client and channel', labels: ['Brightside Dental', 'Ironwood Auto Repair', 'Northstar Fitness', 'Tidewater Pools'], series: [{ name: 'SMS', values: [120, 88, 143, 51] }, { name: 'Email', values: [64, 92, 71, 38] }, { name: 'Phone', values: [22, 41, 9, 17] }] }),
  block('chart', '{"type":"bar","labels":["A"]'),
].join('\n\n')
const PLAN = ['Here is the plan for the spring campaign.', block('mermaid', 'flowchart TD\n  A[New lead fills in the form] --> B{Phone number?}\n  B -->|Yes| C[Text within 5 minutes]\n  B -->|No| D[Email with a booking link]\n  C --> E{Answered?}\n  D --> E\n  E -->|Yes| F[Book a visit]\n  E -->|No| G[Call the next day]\n  G --> F'),
  '**Checklist**\n\n- [x] Pick the offer\n- [ ] Write the text message\n- [ ] Check the booking calendar\n- [ ] Turn on the reminder', 'Text you can send:', block('text', 'Hi {first_name}, spring check-ups are open at Brightside Dental.\nReply YES and we will find you a time this week.'), block('mermaid', 'flowchart TD\n  A --')].join('\n\n')
/** Picks a scripted reply from words in the last message. */
function answer(sent: Sent): Reply {
  const last = sent.messages.at(-1)!
  const results = last.content.filter((block) => block.type === 'tool_result')
  const said = sent.messages.flatMap((message) => (message.role === 'user' ? message.content.filter((block) => block.type === 'text' && !block.text!.startsWith('<context>')) : [])).at(-1)?.text?.toLowerCase() ?? ''
  const dental = { sub_account_id: 'acc_01' }
  if ((sent.tools as { type?: string }[] | undefined)?.some((tool) => tool.type?.includes('web_search'))) return { found: [{ title: 'Dentists in Springfield compared', url: 'https://www.example.org/dentists' }, { title: 'What a check-up costs', url: 'https://example.net/prices' }], text: 'Three rivals offer a free first visit.' }
  if (results.length) {
    if (JSON.stringify(results).includes('declined this')) return { text: 'Okay, I left everything as it was. What would you like instead?' }
    if (said.includes('question')) return { text: 'Thank you. I will use that for the campaign.' }
    if (said.includes('search')) return { text: 'Two rivals nearby offer a **free first visit**, and a check-up costs about $90 on average.' }
    if (results.some((block) => block.is_error)) return { text: 'I could not do that. The step above says why.' }
    if (said.includes('pipeline')) return { text: 'Here is the **open pipeline** at Brightside Dental:\n\n| Contact | Deal | Stage | Value |\n|---|---|---|---:|\n| Amara Abbott | Whitening | New | $2,400 |\n| Ben Hale | Implant consult | Proposal sent | $6,100 |\n\nThe largest deal is **Ben Hale**. Next steps:\n\n1. Call Ben about the proposal.\n2. Book Amara for a visit.\n\n![logo](https://example.com/track.png) [Example link](https://example.com)' }
    return { text: 'All done. The steps above show what happened.' }
  }
  // The things that are only done when told.
  if (said.includes('rebilling')) return { calls: [{ name: 'set_rebilling', input: { sub_account_ids: ['acc_01', 'acc_02'], services: ['phone', 'email', 'conversation_ai'], on: true, markup_percent: 25 } }] }
  if (said.includes('pause')) return { calls: [{ name: 'change_saas', input: { ...dental, action: 'pause' } }] }
  if (said.includes('workflow')) return { calls: [{ name: 'create_workflow', input: { ...dental, name: 'Welcome new people', triggers: [{ type: 'contact_created', name: 'New contact' }], steps: [{ type: 'sms', name: 'Say hello', fields: '{"body":"Hi, thanks for getting in touch!"}' }, { type: 'add_contact_tag', name: 'Tag them', fields: '{"tags":["welcomed"]}' }] } }] }
  if (said.includes('staff')) return { calls: [{ name: 'create_user', input: { ...dental, name: 'Mina Example', email: 'mina@example.com', role: 'User' } }] }
  // For after connecting the stand-in GoHighLevel, with the made-up tokens in fake-ghl.ts.
  if (said.includes('real')) return { note: 'Looking up your real sub-accounts.', calls: [{ name: 'list_sub_accounts', input: {} }, { name: 'search_contacts', input: { sub_account_id: CLINIC } }, { name: 'list_opportunities', input: { sub_account_id: CLINIC } }] }
  if (said.includes('priya')) return { calls: [{ name: 'send_message', input: { contact_id: ghl.contacts[0]!.id, channel: 'SMS', body: 'Hi Priya, see you Friday at 2 PM.' } }] }
  if (said.includes('chart')) return { text: CHARTS }
  if (said.includes('plan')) return { text: PLAN }
  if (said.includes('question')) return { note: 'I need a few details first.', calls: [{ name: 'ask_questions', input: { questions: [{ question: 'Which business is this for?', options: ['Brightside Dental', 'Ironwood Auto Repair', 'Northstar Fitness'] }, { question: 'How should people hear from us?', options: ['SMS', 'Email', 'Phone call'], multiple: true }, { question: 'What is the offer?' }] } }, ...(said.includes('and') ? [{ name: 'create_contact', input: { ...dental, name: 'Ada Example' } }] : [])] }
  if (said.includes('everyone')) return { calls: [{ name: 'bulk_message', input: { ...dental, contact_ids: ['con_1_1', 'con_1_2', 'con_1_3', 'con_1_4'], channel: 'SMS', body: 'Hi {first_name}, we are open late this Thursday. Reply YES to book.' } }] }
  if (said.includes('search')) return { calls: [{ name: 'web_search', input: { question: 'Dentists near Springfield and their offers' } }] }
  if (said.includes('picture')) return { calls: [{ name: 'create_image', input: { description: 'A red door', name: 'Red door' } }] }
  if (said.includes('files')) return { calls: [{ name: 'create_document', input: { name: 'Offer for Ben', content: '# Offer for Ben Hale\n\nThank you for your visit. Here is what we suggest:\n\n1. A first consult\n2. The implant itself\n\n| Part | Price |\n|---|--:|\n| Consult | $100 |\n| Implant | $6,000 |\n\n**Valid for 30 days.**' } }, { name: 'create_spreadsheet', input: { name: 'Clients', sheets: [{ name: 'Clients', columns: ['Name', 'City', 'Open deals', 'Value'], rows: [['Brightside Dental', 'Springfield', 4, 24550], ['Ironwood Auto Repair', 'Reno', 6, 18200.5]] }, { name: 'Notes', columns: ['Note'], rows: [['Checked today']] }] } }] }
  if (said.includes('every morning')) return { calls: [{ name: 'schedule_task', input: { title: 'Morning brief', prompt: 'Tell me what needs attention today.', repeat: 'weekdays', time: '08:00' } }] }
  if (said.includes('new account')) return { calls: [{ name: 'create_sub_account', input: { name: 'Fresh Start Yoga', city: 'Austin' } }] }
  if (said.includes('pipeline')) return { note: 'Looking up the account and its deals.', calls: [{ name: 'list_sub_accounts', input: { search: 'dental' } }, { name: 'list_opportunities', input: dental }] }
  if (said.includes('two')) return { calls: [{ name: 'create_contact', input: { ...dental, name: 'First Person', email: 'first@example.com' } }, { name: 'send_message', input: { contact_id: 'con_1_1', channel: 'SMS', body: 'Hi! Your visit is confirmed for Friday at 2 PM.' } }] }
  if (said.includes('add')) return { note: 'I have what I need to add this contact.', calls: [{ name: 'create_contact', input: { ...dental, name: 'Ada Example', email: 'ada@example.com', tags: ['new lead'], note: 'Asked about whitening.' } }] }
  if (said.includes('report')) return { calls: [{ name: 'create_file', input: { name: 'Brightside report.md', content: REPORT } }] }
  if (said.includes('law')) return { calls: [{ name: 'list_opportunities', input: { sub_account_id: 'acc_10' } }] }
  if (said.includes('error')) return { status: 429, type: 'rate_limit_error', message: 'slow down' }
  if (said.includes('long')) return { text: Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long reply, to test scrolling and the stop button.`).join('\n\n') }
  return { text: 'Hello! This is a scripted practice reply, not the real AI. Try "add a contact", "show the pipeline", "do two things", "make a report" or "write a long reply".' }
}
const ghl = await fakeGhl()
process.env.GHL_BASE_URL = ghl.url
const ai = await fakeAi({ answer, pause: 25 })
/** The same scripted replies for a Groq test key, so the Groq side can be clicked through too. */
const groq = await fakeGroq({ pause: 25, answer: ({ messages }: GroqSent) => answer({
  system: '', tools: [], messages: messages.filter((message) => message.role !== 'system').map((message) => message.role === 'tool'
    ? { role: 'user', content: [{ type: 'tool_result', content: message.content, is_error: String(message.content).startsWith('Error: ') }] }
    : { role: message.role, content: typeof message.content === 'string' ? message.content.split('\n\n').map((text) => ({ type: 'text', text })) : (message.content ?? []) }),
}) })
process.env.GROQ_BASE_URL = groq.url
const deepseek = await fakeDeepSeek({ answer, pause: 25 })
process.env.DEEPSEEK_BASE_URL = deepseek.url
const google = await fakeGoogle({ pause: 25, answer: ({ contents }: GoogleSent) => {
  const reply = answer({ system: '', tools: [], messages: contents.map(({ role, parts }) => ({ role: role === 'model' ? 'assistant' : 'user', content: parts.map((part) => (part.functionResponse
    ? { type: 'tool_result', content: String(part.functionResponse.response.result ?? part.functionResponse.response.error), is_error: 'error' in part.functionResponse.response }
    : part.functionCall ? { type: 'tool_use', name: part.functionCall.name } : { type: 'text', text: part.text ?? '' })) })) } as never)
  if ('status' in reply) return { status: reply.status, message: 'Practice error' }
  return { text: reply.text, calls: reply.calls?.map((call) => ({ name: call.name, args: call.input as Record<string, unknown> })) }
} })
process.env.GOOGLE_GEMINI_BASE_URL = google.url
process.env.ASK_AI_DATA = mkdtempSync(join(tmpdir(), 'ask-ai-preview-'))
process.env.ANTHROPIC_BASE_URL = ai.url
process.env.ANTHROPIC_AUTH_TOKEN = 'sk-ant-test-key-long-enough'
delete process.env.ANTHROPIC_API_KEY
process.env.PORT = '4101'
await import('../server/index.ts')
