// The text of a reply: Markdown, plus charts, diagrams, checklists and text to copy.
import { Check, CircleAlert, Copy, Maximize2, ZoomIn, ZoomOut } from 'lucide-react'
import { createContext, memo, useContext, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Chart, readChart } from './Chart.tsx'
import { useStore } from './store.tsx'
import { Dialog, IconButton } from './ui.tsx'

/** "Live" text is still being written. The scope names the reply, so that ticks are kept for it. */
const Place = createContext<{ live: boolean; scope: string }>({ live: false, scope: '' })

export function CopyButton({ text, label = 'Copy', className }: { text: string; label?: string; className?: string }) {
  const { attempt } = useStore()
  const [done, setDone] = useState(false)
  return <IconButton label={done ? 'Copied' : label} icon={done ? Check : Copy} size={16} className={className} onClick={async () => {
    if (await attempt(() => navigator.clipboard.writeText(text))) { setDone(true); setTimeout(() => setDone(false), 1500) }
  }} />
}

function useDark(): boolean {
  const root = document.documentElement
  const [dark, setDark] = useState(root.dataset.theme !== 'light')
  useEffect(() => {
    const watch = new MutationObserver(() => setDark(root.dataset.theme !== 'light'))
    watch.observe(root, { attributeFilter: ['data-theme'] })
    return () => watch.disconnect()
  }, [root])
  return dark
}
interface Picture { src: string; width: number; height: number }
/** Turns the text of a diagram into a picture. As a picture it cannot run code, follow links or load anything. */
async function drawDiagram(text: string, dark: boolean): Promise<Picture> {
  const { default: mermaid } = await import('mermaid')
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral', fontFamily: 'Arial, sans-serif' })
  const { svg, width, height } = await mermaid.render('diagram', text)
  // A picture needs a size of its own.
  return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace('width="100%"', `width="${width}" height="${height}"`))}`, width: Math.round(width), height: Math.round(height) }
}

function Broken({ what, text }: { what: string; text: string }) {
  return <div className="broken"><p><CircleAlert size={16} aria-hidden="true" />This {what} could not be drawn. Ask for it again, or read the text behind it.</p><details><summary>Show the text</summary><pre>{text}</pre></details></div>
}
function Diagram({ text }: { text: string }) {
  const dark = useDark()
  const [picture, setPicture] = useState<Picture | 'broken' | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let gone = false
    drawDiagram(text, dark).then((next) => { if (!gone) setPicture(next) }, () => { if (!gone) setPicture('broken') })
    return () => { gone = true }
  }, [text, dark])
  if (picture === 'broken') return <Broken what="diagram" text={text} />
  if (!picture) return <p className="drawing dim" role="status">Drawing the diagram</p>
  return (
    <figure className="diagram">
      <img src={picture.src} width={picture.width} height={picture.height} alt={`Diagram: ${text}`} />
      <IconButton label="Open full screen" icon={Maximize2} size={16} onClick={() => setOpen(true)} />
      {open && <FullDiagram picture={picture} text={text} close={() => setOpen(false)} />}
    </figure>
  )
}
function FullDiagram({ picture, text, close }: { picture: Picture; text: string; close: () => void }) {
  const [zoom, setZoom] = useState(() => Math.max(0.25, Math.min(2, (innerWidth - 120) / picture.width, (innerHeight - 180) / picture.height)))
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const change = (by: number) => setZoom((now) => Math.max(0.25, Math.min(4, now * by)))
  return (
    <Dialog title="Diagram" onClose={close} full>
      <div className="pan"
        onPointerDown={(event) => { const node = event.currentTarget; node.setPointerCapture(event.pointerId); drag.current = { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop } }}
        onPointerMove={(event) => { if (drag.current) event.currentTarget.scrollTo(drag.current.left + drag.current.x - event.clientX, drag.current.top + drag.current.y - event.clientY) }}
        onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
        <img src={picture.src} draggable={false} alt={`Diagram: ${text}`} style={{ width: picture.width * zoom, height: picture.height * zoom }} />
      </div>
      <footer><IconButton label="Zoom out" icon={ZoomOut} onClick={() => change(0.8)} /><span className="dim small zoom" role="status">{Math.round(zoom * 100)}%</span><IconButton label="Zoom in" icon={ZoomIn} onClick={() => change(1.25)} /></footer>
    </Dialog>
  )
}

function Block({ children }: { children?: ReactNode }) {
  const { live } = useContext(Place)
  const code = children as ReactElement<{ className?: string; children?: ReactNode }>
  const kind = /language-([\w-]+)/.exec(code?.props?.className ?? '')?.[1]?.toLowerCase()
  const text = String(code?.props?.children ?? '').replace(/\n$/, '')
  if (kind === 'chart') {
    const chart = readChart(text)
    return chart ? <Chart chart={chart} /> : live ? <p className="drawing dim">Drawing the chart</p> : <Broken what="chart" text={text} />
  }
  if (kind === 'mermaid') return live ? <p className="drawing dim">Drawing the diagram</p> : <Diagram text={text} />
  return <div className="code" data-words={!kind || ['text', 'markdown', 'md'].includes(kind) || undefined}><pre tabIndex={0}>{children}</pre><CopyButton text={text} /></div>
}

const TICKS = 'ticks'
const savedTicks = (): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem(TICKS) ?? '{}') as Record<string, boolean> } catch { return {} } }
/** One line of a checklist. What was ticked is remembered in this browser. */
function Tick({ at, start, children }: { at: number; start: boolean; children: ReactNode }) {
  const { live, scope } = useContext(Place)
  const id = useId()
  const key = `${scope}:${at}`
  const [done, setDone] = useState(() => (scope ? savedTicks()[key] : undefined) ?? start)
  const change = (value: boolean) => {
    setDone(value)
    // Only the newest thousand are kept, so this never grows without end.
    if (scope) localStorage.setItem(TICKS, JSON.stringify(Object.fromEntries([...Object.entries(savedTicks()).filter(([name]) => name !== key), [key, value]].slice(-1000))))
  }
  return <li className="tick" data-done={done || undefined}><input type="checkbox" checked={done} disabled={live} aria-labelledby={id} onChange={(event) => change(event.target.checked)} /><div id={id}>{children}</div></li>
}

interface Node { tagName?: string; properties?: Record<string, unknown>; children?: Node[] }
const boxIn = (node: Node | undefined): Node | undefined => (node?.tagName === 'input' ? node : node?.children?.filter((child) => child.tagName === 'p' || child.tagName === 'input').map(boxIn).find(Boolean))
const PARTS: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
  // Pictures are never loaded from replies: a picture address can carry private data to another site.
  img: ({ alt, src }) => <span className="dim">[{alt || 'Picture'}{typeof src === 'string' ? `: ${src}` : ''}]</span>,
  table: ({ children }) => <div className="table-wrap"><table>{children}</table></div>,
  pre: ({ children }) => <Block>{children}</Block>,
  input: () => null,
  li: ({ node, children, className }) => {
    if (!className?.includes('task-list-item')) return <li>{children}</li>
    return <Tick at={node?.position?.start.offset ?? 0} start={!!boxIn(node as Node | undefined)?.properties?.checked}>{children}</Tick>
  },
}
export const Text = memo(function Text({ children, live = false, scope = '' }: { children: string; live?: boolean; scope?: string }) {
  return <Place value={{ live, scope }}><div className="prose"><Markdown remarkPlugins={[remarkGfm]} components={PARTS}>{children}</Markdown></div></Place>
})
