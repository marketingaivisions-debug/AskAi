// The connection to real sub-accounts, and the way from GoHighLevel to Ask AI.
import { useState } from 'react'
import type { Mention } from '../../shared/types.ts'
import { api } from '../api.ts'
import { CopyButton } from '../Reply.tsx'
import { useAccount, useStore } from '../store.tsx'
import { Badge, Button, Chips, Dialog, Field } from '../ui.tsx'

export function GoHighLevel() {
  const { boot: { ghl, hosted }, attempt, confirm } = useStore()
  const [adding, setAdding] = useState(false)
  const plural = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'sub-account' : 'sub-accounts'}`
  return (
    <section className="settings" aria-label="GoHighLevel">
      <div className="setting">
        <div><strong>GoHighLevel</strong> <Badge kind={ghl.connected ? 'ok' : undefined}>{ghl.connected ? 'Connected' : 'Not connected'}</Badge>
          <p className="dim">{ghl.connected ? `Ask AI works in ${plural(ghl.total)} for real: messages reach people and changes are saved in GoHighLevel.` : 'Connect your account so Ask AI works in your real sub-accounts. Until then it uses made-up samples.'}</p></div>
        <span className="line">{ghl.connected && <Button onClick={async () => { if (await confirm({ title: 'Disconnect GoHighLevel?', body: `The tokens are deleted from ${hosted ? 'your server' : 'this computer'} and Ask AI goes back to the sample accounts. Nothing changes in GoHighLevel.`, action: 'Disconnect', danger: true })) await attempt(() => api('DELETE', '/ghl'), 'GoHighLevel disconnected') }}>Disconnect</Button>}
          <Button look="primary" onClick={() => setAdding(true)}>{ghl.connected ? 'Add a token' : 'Connect'}</Button></span>
      </div>
      {ghl.connected && <div className="setting"><div><strong>Agency token</strong><p className="dim">Lists your sub-accounts, creates new ones, and handles SaaS mode, rebilling and users.</p></div><Badge kind={ghl.agency ? 'ok' : undefined}>{ghl.agency ? 'Added' : 'Not added'}</Badge></div>}
      {ghl.tokens.map((row) => <div key={row.id} className="setting"><div><strong>{row.name}</strong><p className="dim">Contacts, deals, messages, calendar and invoices</p></div>
        <Button onClick={async () => { if (await confirm({ title: 'Remove this token?', body: `Ask AI can no longer work with the contacts, deals and messages of ${row.name}.`, action: 'Remove', danger: true })) await attempt(() => api('DELETE', `/ghl/${row.id}`), 'Token removed') }}>Remove</Button></div>)}
      {ghl.connected && ghl.tokens.length < ghl.total && <p className="dim">{ghl.tokens.length ? 'The other sub-accounts each need' : 'To work with contacts, deals and messages, each sub-account needs'} a token of {ghl.tokens.length ? 'their' : 'its'} own.</p>}
      {adding && <GhlDialog first={!ghl.connected} close={() => setAdding(false)} />}
    </section>
  )
}
/** In a sub-account without a token of its own: what is missing, and the one step that fixes it. */
export function ConnectAccount({ id, name }: { id: string; name: string }) {
  const { boot: { ghl } } = useStore()
  const [adding, setAdding] = useState(false)
  if (!ghl.connected || ghl.tokens.some((row) => row.id === id)) return null
  return (
    <div className="notice-bar"><span>To work with contacts, deals, messages and calendars here, Ask AI needs a token from this sub-account.</span><Button look="primary" onClick={() => setAdding(true)}>Connect it</Button>
      {adding && <GhlDialog first={false} account={{ id, name }} close={() => setAdding(false)} />}</div>
  )
}
/** How to open Ask AI from the menu of the sub-accounts in GoHighLevel. GoHighLevel fills in which one it is. */
export function MenuLink() {
  const { boot: { ghl, hosted } } = useStore()
  const account = useAccount()
  if (!ghl.connected || account) return null
  const link = `${location.origin}/?account={{location.id}}`
  return (
    <section className="settings" aria-label="Ask AI in the GoHighLevel menu">
      <h2>Ask AI in the menu of your sub-accounts</h2>
      <p className="dim">One link in GoHighLevel opens Ask AI in the sub-account you are looking at. Ask AI then works only there.</p>
      <ol className="how">
        <li>In GoHighLevel, switch to the agency view and go to Settings, then Custom Menu Links. Press Create New.</li>
        <li>As the title, type Ask AI. As the URL, paste this:<div className="quote"><code>{link}</code><CopyButton text={link} label="Copy link" /></div></li>
        <li>Choose Open in a New Browser Tab.</li>
        <li>Choose the sub-account sidebar, pick the sub-accounts that should show it, and save.</li>
      </ol>
      <p className="dim">{hosted ? 'Whoever opens it still needs your Ask AI password, and that password opens the whole agency. Give it only to your own team, not to clients.' : 'This link only works on this computer. For your team, copy it from this page in your online copy.'}</p>
    </section>
  )
}
function GhlDialog({ first, account, close }: { first: boolean; account?: Mention; close: () => void }) {
  const { boot: { hosted }, toast } = useStore()
  const [kind, setKind] = useState<'one' | 'agency'>('one')
  const [token, setToken] = useState('')
  const [locationId, setLocationId] = useState(account?.id ?? '')
  const [refused, setRefused] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <Dialog title={account ? `Connect ${account.name}` : 'Connect GoHighLevel'} onClose={close} wide>
      <form onSubmit={async (event) => {
        event.preventDefault()
        setBusy(true)
        setRefused('')
        try {
          await api('POST', '/ghl', { token, locationId: kind === 'one' ? locationId : '' })
        } catch (error) {
          return setRefused((error as Error).message)
        } finally {
          setBusy(false)
        }
        toast(first ? 'Connected. Ask AI now asks before every change.' : 'Token added')
        close()
      }}>
        {!account && <Chips label="What to connect" value={kind} onChange={(value) => { setKind(value); setRefused('') }} options={[{ id: 'one', name: 'One sub-account' }, { id: 'agency', name: 'The agency' }]} />}
        <p className="dim">{kind === 'one' ? 'For contacts, deals, messages, calendar and invoices in one sub-account.' : 'For the list of your sub-accounts, creating new ones, SaaS mode, rebilling and users. GoHighLevel only lets apps create sub-accounts and use SaaS mode on its $497 a month agency plan.'}</p>
        <ol className="how">
          <li>{kind === 'one' ? `In GoHighLevel, open ${account ? account.name : 'the sub-account'}.` : 'In GoHighLevel, switch to the agency view.'}</li>
          <li>Go to Settings, then Private Integrations, and create a new one.</li>
          <li>{kind === 'one' ? 'Tick View Locations, and the View and Edit boxes for Contacts, Opportunities, Conversations, Conversation Messages, Calendars, Calendar Events and Invoices.' : 'Tick View Locations, Edit Locations, View Users and Edit Users. For SaaS mode and rebilling, also tick the View and Edit boxes for SaaS.'}</li>
          {kind === 'one' && <li>For workflows, marketing and products too, tick View for Workflows, Forms, Surveys, Funnels, Trigger Links and Custom Fields, and View and Edit for Location Tasks, Custom Values, Products, Prices, Blogs, Social Planner and Email Templates. To let Ask AI make discount codes, pipelines and workflows when you say so, also tick Edit for Coupons, Pipelines and Workflows, and Publish Workflows. Leave out what you do not need. The names can differ a little.</li>}
          <li>Copy the token and paste it here.</li>
        </ol>
        <Field label="Token" error={refused} hint={refused ? undefined : `It is checked first. Then it stays ${hosted ? 'on your server' : 'on this computer'} and is only sent to GoHighLevel.`}><input required type="password" autoComplete="off" spellCheck={false} maxLength={2000} value={token} placeholder="pit-..." aria-invalid={!!refused} onChange={(event) => { setToken(event.target.value); setRefused('') }} /></Field>
        {kind === 'one' && !account && <Field label="Location ID" hint="In the sub-account, under Settings, then Business Profile."><input required autoComplete="off" spellCheck={false} maxLength={200} value={locationId} onChange={(event) => { setLocationId(event.target.value); setRefused('') }} /></Field>}
        {first && <p>Once connected, messages reach real people and changes are real.</p>}
        <footer><Button onClick={close}>Cancel</Button><Button type="submit" look="primary" disabled={busy || !token.trim() || (kind === 'one' && !locationId.trim())}>{busy ? 'Checking' : 'Connect'}</Button></footer>
      </form>
    </Dialog>
  )
}
