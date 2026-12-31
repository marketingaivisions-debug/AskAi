import { Check, Search as SearchIcon, X, type LucideIcon } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'

export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 3C8.3 3 2.5 8.2 2.5 15c0 3.700 1.700 6.900 4.500 9.100l-.900 4.300c-.100.700.600 1.200 1.200.900l4.600-2.400c1.300.300 2.700.500 4.100.500 7.700 0 13.500-5.200 13.500-12S23.700 3 16 3Z" fill="var(--signal)" />
      <path d="M16 8.500c.700 3.900 2.100 5.300 6 6-3.900.700-5.300 2.100-6 6-.700-3.900-2.100-5.300-6-6 3.900-.700 5.300-2.100 6-6Z" fill="var(--on-signal)" />
    </svg>
  )
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { look?: 'primary' | 'plain' | 'quiet' | 'danger'; icon?: LucideIcon; ref?: Ref<HTMLButtonElement> }
export function Button({ look = 'plain', icon: Icon, children, className = '', type = 'button', ...rest }: ButtonProps) {
  return <button type={type} className={`btn ${className}`} data-look={look} {...rest}>{Icon && <Icon size={16} aria-hidden="true" />}{children}</button>
}
export function IconButton({ label, icon: Icon, size = 18, className = '', ...rest }: Omit<ButtonProps, 'look'> & { label: string; icon: LucideIcon; size?: number }) {
  return <button type="button" className={`icon ${className}`} aria-label={label} title={label} {...rest}><Icon size={size} aria-hidden="true" /></button>
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}><span /></button>
}
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return <label className="field"><span className="field-label">{label}</span>{children}{error && <span className="field-error" role="alert">{error}</span>}{hint && <span className="hint">{hint}</span>}</label>
}
export function Search({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <div className="search">
      <SearchIcon size={16} aria-hidden="true" />
      <input type="search" value={value} placeholder={label} aria-label={label} onChange={(event) => onChange(event.target.value)} />
      {value && <IconButton label="Clear search" icon={X} size={14} onClick={() => onChange('')} />}
    </div>
  )
}
/** A box to type in with a list of matches below, for the keyboard and the mouse. */
export interface Option { id: string; name: string; note?: string; icon: LucideIcon; pick: () => void }
export function Finder({ title, term, onTerm, options, nothing, close }: { title: string; term: string; onTerm: (term: string) => void; options: Option[]; nothing?: string; close: () => void }) {
  const [at, setAt] = useState(0)
  const active = Math.max(0, Math.min(at, options.length - 1))
  // In braces: scrollIntoView can answer with a promise, which React would take for a clean-up function.
  useEffect(() => { document.getElementById(`find-${active}`)?.scrollIntoView({ block: 'nearest' }) }, [active])
  return (
    <Dialog title={title} onClose={close} bare>
      <div className="finder">
        <div className="finder-input"><SearchIcon size={18} aria-hidden="true" />
          <input autoFocus value={term} placeholder={title} aria-label={title} role="combobox" aria-expanded="true" aria-controls="finder-list" aria-activedescendant={`find-${active}`}
            onChange={(event) => { onTerm(event.target.value); setAt(0) }}
            onKeyDown={(event) => {
              if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && options.length) { event.preventDefault(); setAt((active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length) }
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); if (options[active]) { close(); options[active].pick() } }
            }} />
        </div>
        <div id="finder-list" role="listbox" aria-label="Results">
          {options.map(({ id, name, note, icon: Icon, pick }, index) => (
            <button key={id} id={`find-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === active} className="row" onPointerMove={() => setAt(index)} onClick={() => { close(); pick() }}>
              <Icon size={16} aria-hidden="true" /><span className="row-text">{name}</span>{note && <span className="dim small">{note}</span>}
            </button>
          ))}
          {nothing && <p className="dim pad">{nothing}</p>}
        </div>
      </div>
    </Dialog>
  )
}
export function Chips<T extends string>({ options, value, onChange, label }: { options: readonly { id: T; name: string; count?: number }[]; value: T; onChange: (value: T) => void; label: string }) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" className="chip" aria-pressed={option.id === value} onClick={() => onChange(option.id)}>
          {option.name}{option.count !== undefined && <span className="count">{option.count}</span>}
        </button>
      ))}
    </div>
  )
}
export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return <div className="empty"><Icon size={28} strokeWidth={1.500} aria-hidden="true" /><h2>{title}</h2>{children}</div>
}
export function Badge({ children, kind }: { children: ReactNode; kind?: 'soon' | 'ok' | 'warn' }) {
  return <span className="badge" data-kind={kind}>{children}</span>
}

export function Dialog({ title, onClose, children, wide, bare, full }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; bare?: boolean; full?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const node = ref.current!
    if (!node.open) node.showModal()
    return () => node.close()
  }, [])
  return createPortal(
    <dialog ref={ref} className="dialog" data-wide={wide || undefined} data-bare={bare || undefined} data-full={full || undefined} aria-labelledby={bare ? undefined : id} aria-label={bare ? title : undefined}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      // Only a press that starts on the backdrop closes it, so selecting text and letting go outside does not.
      onPointerDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="dialog-body">
        {!bare && <header><h2 id={id}>{title}</h2><IconButton label="Close" icon={X} onClick={onClose} /></header>}
        {children}
      </div>
    </dialog>, document.body)
}

interface TriggerProps { ref: Ref<HTMLButtonElement>; onClick: () => void; 'aria-expanded': boolean; 'aria-haspopup': 'menu' | 'dialog' }
/** A menu or small card attached to a button. It sits on top of everything and stays inside the window. */
export function Popover({ button, children, label, align = 'start', side = 'bottom', kind = 'menu', width }: {
  button: (props: TriggerProps) => ReactNode
  children: (close: () => void) => ReactNode
  label: string
  align?: 'start' | 'end'
  side?: 'top' | 'bottom'
  kind?: 'menu' | 'dialog'
  width?: number
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const close = () => {
    setOpen(false)
    trigger.current?.focus()
  }
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const from = trigger.current!.getBoundingClientRect()
      const node = panel.current!
      const { offsetWidth: w, offsetHeight: h } = node
      const below = from.bottom + 6
      const above = from.top - 6 - h
      const top = side === 'bottom' ? (below + h > innerHeight - 8 && above > 8 ? above : below) : above < 8 && below + h < innerHeight ? below : above
      const left = align === 'start' ? from.left : from.right - w
      node.style.top = `${Math.max(8, Math.min(top, innerHeight - h - 8))}px`
      node.style.left = `${Math.max(8, Math.min(left, innerWidth - w - 8))}px`
    }
    place()
    ;(panel.current!.querySelector<HTMLElement>('[role^=menuitem]:not(:disabled), input, button') ?? panel.current!).focus({ preventScroll: true })
    const outside = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false)
    }
    const watch = new ResizeObserver(place)
    watch.observe(panel.current!)
    addEventListener('pointerdown', outside, true)
    addEventListener('resize', place)
    return () => {
      watch.disconnect()
      removeEventListener('pointerdown', outside, true)
      removeEventListener('resize', place)
    }
  }, [open, align, side])
  const keys = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      close()
    }
    if (kind !== 'menu' || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    const items = [...panel.current!.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  return (
    <>
      {button({ ref: trigger, onClick: () => setOpen((value) => !value), 'aria-expanded': open, 'aria-haspopup': kind })}
      {open && createPortal(
        <div ref={panel} className="pop" role={kind} aria-label={label} tabIndex={-1} style={{ width }} onKeyDown={keys}>{children(close)}</div>,
        // Inside an open dialog, the page itself is behind it.
        trigger.current?.closest('dialog') ?? document.body)}
    </>
  )
}
export function MenuItem({ icon: Icon, children, note, hint, checked, danger, warn, disabled, onSelect }: {
  icon?: LucideIcon; children: ReactNode; note?: string; hint?: string; checked?: boolean; danger?: boolean; warn?: boolean; disabled?: boolean; onSelect: () => void
}) {
  return (
    <button type="button" className="item" role={checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={checked} data-tone={danger ? 'danger' : warn ? 'warn' : undefined} disabled={disabled} onClick={onSelect}>
      {Icon && <Icon size={16} aria-hidden="true" />}
      <span className="item-text"><span>{children}</span>{note && <small>{note}</small>}</span>
      {hint && <kbd>{hint}</kbd>}
      {checked && <Check size={16} aria-hidden="true" />}
    </button>
  )
}

export function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(new Date(at).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) })
}
export const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`)
