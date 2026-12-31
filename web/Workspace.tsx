// Working in one sub-account: choosing it, showing it, and leaving it again.
import { ArrowLeftRight, Building2, ChevronDown, Layers } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from './api.ts'
import { go, useAccount, useStore } from './store.tsx'
import { Button, Empty, Finder } from './ui.tsx'

const SHOWN = 40
function AccountFinder({ close }: { close: () => void }) {
  const { boot } = useStore()
  const account = useAccount()
  const [term, setTerm] = useState('')
  const wanted = term.trim().toLowerCase()
  const connected = new Set(boot.ghl.tokens.map((row) => row.id))
  const found = boot.accounts.filter((row) => row.name.toLowerCase().includes(wanted))
  // Those with a token of their own can do the most, so they come first.
  const list = [...found.filter((row) => connected.has(row.id)), ...found.filter((row) => !connected.has(row.id))]
  const open = (id: string) => () => go({ view: 'home', account: id })
  const options = [
    ...(wanted ? [] : [{ id: 'agency', name: 'The whole agency', note: account ? undefined : 'Here now', icon: Layers, pick: open('') }]),
    ...list.slice(0, SHOWN).map((row) => ({ id: row.id, name: row.name, note: row.id === account?.id ? 'Here now' : connected.has(row.id) ? 'Connected' : undefined, icon: Building2, pick: open(row.id) })),
  ]
  const more = found.length - SHOWN
  return <Finder title="Find a sub-account" term={term} onTerm={setTerm} options={options} close={close}
    nothing={!found.length ? `No sub-accounts match "${term.trim()}". Those with Ask AI switched off are not listed.` : more > 0 ? `${more.toLocaleString('en-US')} more. Type a name to find one.` : undefined} />
}

/** On the start page of the agency: the way into one sub-account. */
export function PickAccount() {
  const { boot } = useStore()
  const [open, setOpen] = useState(false)
  if (!boot.accounts.length) return null
  return <><button type="button" className="tag place" aria-haspopup="dialog" onClick={() => setOpen(true)}><Layers size={14} aria-hidden="true" />Working in the whole agency<ChevronDown size={14} aria-hidden="true" /></button>{open && <AccountFinder close={() => setOpen(false)} />}</>
}
/** At the top of every page while working in one sub-account, so nobody takes it for another. */
export function WorkBar() {
  const account = useAccount()
  const [open, setOpen] = useState(false)
  if (!account) return null
  return (
    <div className="work-bar" role="region" aria-label="Sub-account">
      <Building2 size={16} aria-hidden="true" /><span className="row-text">{account.name ? <><span className="wide-only">Working only in </span><strong>{account.name}</strong></> : 'This sub-account cannot be opened'}</span>
      <Button icon={ArrowLeftRight} onClick={() => setOpen(true)}>Switch</Button><Button className="wide-only" onClick={() => go({ view: 'home', account: '' })}>Agency view</Button>
      {open && <AccountFinder close={() => setOpen(false)} />}
    </div>
  )
}
/** Instead of the page, for a sub-account that is not in the list. It may be new, so the server looks once more. */
export function ClosedAccount({ id }: { id: string }) {
  const [problem, setProblem] = useState('')
  const unfilled = id.includes('{{')
  useEffect(() => {
    if (unfilled) return
    let old = false
    setProblem('')
    api<{ problem: string | null }>('GET', `/workspace?id=${encodeURIComponent(id)}`).then((answer) => { if (!old) setProblem(answer.problem ?? '') }, (error: Error) => { if (!old) setProblem(error.message) })
    return () => { old = true }
  }, [id, unfilled])
  if (!unfilled && !problem) return <div className="blank" aria-busy="true"><p className="dim">Looking for this sub-account</p></div>
  return (
    <Empty icon={Building2} title="This sub-account cannot be opened">
      <p>{unfilled ? 'This link only works from the menu inside a sub-account, not from the agency menu.' : problem}</p>
      <Button onClick={() => go({ view: 'home', account: '' })}>Go to the agency view</Button>
    </Empty>
  )
}
