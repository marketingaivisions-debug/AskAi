// Charts inside a reply. Ask AI writes the numbers as JSON, and this draws them.
import { ChartColumn, Table2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { IconButton } from './ui.tsx'

const KINDS = ['bar', 'line', 'pie', 'funnel', 'radar'] as const
type Value = number | null
export interface ChartData { type: (typeof KINDS)[number]; title: string; labels: string[]; series: { name: string; values: Value[] }[]; unit: string }

const toNumber = (value: unknown): Value => {
  const number = typeof value === 'string' && value.trim() ? Number(value.replace(/[,\s$€£₹¥%]/g, '')) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}
/** Reads what Ask AI wrote. Null when it is not a chart that can be drawn. */
export function readChart(text: string): ChartData | null {
  try {
    const raw = JSON.parse(text) as { type?: string; title?: unknown; labels?: unknown[]; series?: { name?: unknown; values?: unknown[] }[]; unit?: unknown }
    const type = KINDS.find((kind) => kind === raw.type)
    const labels = raw.labels!.slice(0, 200).map(String)
    const series = raw.series!.map((row, index) => ({ name: String(row.name ?? `Series ${index + 1}`), values: labels.map((_, at) => toNumber(row.values![at])) }))
    if (!type || !labels.length || !series.some((row) => row.values.some((value) => value !== null))) return null
    // A radar needs at least three directions.
    return { type: type === 'radar' && labels.length < 3 ? 'bar' : type, title: String(raw.title ?? ''), labels, series, unit: String(raw.unit ?? '').trim() }
  } catch {
    return null
  }
}

const isMoney = (unit: string) => /^[$€£₹¥]$/.test(unit)
function say(value: Value, unit: string, short = false): string {
  if (value === null) return 'No data'
  const size = Math.abs(value)
  const text = size.toLocaleString('en-US', short && size >= 10_000 ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 2, minimumFractionDigits: isMoney(unit) && size % 1 ? 2 : 0 })
  return `${value < 0 ? '-' : ''}${isMoney(unit) ? unit + text : unit === '%' ? `${text}%` : unit && !short ? `${text} ${unit}` : text}`
}
/** Round steps that cover the values and always include zero. */
export function ticksFor(values: number[]): number[] {
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const rough = (high - low || 1) / 4
  const power = 10 ** Math.floor(Math.log10(rough))
  let step = [1, 2, 5, 10].find((size) => size * power >= rough * 0.999)! * power
  if (values.every(Number.isInteger)) step = Math.max(1, step)
  const from = Math.floor(low / step + 1e-9)
  const to = Math.ceil(high / step - 1e-9)
  return Array.from({ length: Math.max(1, to - from) + 1 }, (_, index) => Number(((from + index) * step).toPrecision(12)))
}
const wide = (text: string) => text.length * 6.6
const cut = (text: string, room: number) => (wide(text) <= room ? text : `${text.slice(0, Math.max(1, Math.floor(room / 6.6) - 1)).trimEnd()}…`)
const colour = (index: number) => `var(--c${index + 1})`
/** Square where it starts, rounded where it ends. "Flat" bars lie on their side. */
function barPath(side: number, thick: number, from: number, to: number, flat: boolean): string {
  const round = Math.min(4, thick / 2, Math.abs(to - from))
  const back = to - Math.sign(to - from) * round
  const at = (along: number, across: number) => (flat ? `${along},${across}` : `${across},${along}`)
  return `M${at(from, side)}L${at(back, side)}Q${at(to, side)} ${at(to, side + round)}L${at(to, side + thick - round)}Q${at(to, side + thick)} ${at(back, side + thick)}L${at(from, side + thick)}Z`
}

/** What a kind of chart gives back: what to draw, and where each label sits for the tooltip. */
interface Drawing { height: number; marks: ReactNode; over: (active: number) => ReactNode; spots: { x: number; y: number }[]; find: (x: number, y: number) => number; legend?: boolean }
const nearest = (count: number, position: number) => Math.max(0, Math.min(count - 1, position))

function bars({ labels, series, unit }: ChartData, width: number): Drawing {
  const ticks = ticksFor(series.flatMap((row) => row.values.filter((value) => value !== null)))
  const [low, high] = [ticks[0]!, ticks.at(-1)!]
  const longest = Math.max(...labels.map(wide))
  const tickRoom = Math.max(...ticks.map((tick) => wide(say(tick, unit, true)))) + 10
  const band = (width - tickRoom - 8) / labels.length
  const flat = labels.length <= 14 && longest > band - 8
  const named = series.length === 1 && labels.length <= 14
  if (flat) {
    const thick = Math.max(8, Math.min(24, 60 / series.length))
    const row = series.length * (thick + 2) + 12
    const left = Math.min(longest + 14, width * 0.38)
    const right = named ? Math.max(...series[0]!.values.map((value) => wide(say(value, unit)))) + 12 : 16
    const height = labels.length * row + 24
    const x = (value: number) => left + ((value - low) / (high - low)) * (width - left - right)
    const keep = Math.ceil(ticks.length / Math.max(2, Math.floor((width - left - right) / (tickRoom + 24))))
    return {
      height, spots: labels.map((_, at) => ({ x: x(Math.max(0, ...series.map((item) => item.values[at] ?? 0))), y: at * row + row / 2 })),
      find: (_, y) => nearest(labels.length, Math.floor(y / row)),
      over: (at) => <rect x={0} y={at * row} width={width} height={row} rx={6} className="chart-band" />,
      marks: <>
        {ticks.map((tick, index) => <g key={tick}><line x1={x(tick)} x2={x(tick)} y1={0} y2={height - 24} className={tick === 0 ? 'chart-base' : 'chart-grid'} />{index % keep === 0 && <text x={x(tick)} y={height - 6} textAnchor="middle">{say(tick, unit, true)}</text>}</g>)}
        {labels.map((label, at) => <g key={at}>
          <text x={left - 10} y={at * row + row / 2} dy=".35em" textAnchor="end" className="chart-name">{cut(label, left - 12)}</text>
          {series.map((item, index) => { const value = item.values[at] ?? null; return value === null ? null : <path key={index} d={barPath(at * row + 7 + index * (thick + 2), thick, x(0), x(value), true)} fill={colour(index)} /> })}
          {named && series[0]!.values[at] !== null && <text x={Math.max(x(0), x(series[0]!.values[at]!)) + 6} y={at * row + row / 2} dy=".35em" className="chart-value">{say(series[0]!.values[at]!, unit)}</text>}
        </g>)}
      </>,
    }
  }
  const height = 260
  const floor = height - 26
  const y = (value: number) => floor - ((value - low) / (high - low)) * (floor - 20)
  const thick = Math.max(2, Math.min(24, (band * 0.76 - (series.length - 1) * 2) / series.length))
  const group = series.length * (thick + 2) - 2
  const every = Math.max(1, Math.ceil((longest + 10) / band))
  const middle = (at: number) => tickRoom + band * (at + 0.5)
  return {
    height, spots: labels.map((_, at) => ({ x: middle(at), y: y(Math.max(0, ...series.map((item) => item.values[at] ?? 0))) })),
    find: (x) => nearest(labels.length, Math.floor((x - tickRoom) / band)),
    over: (at) => <rect x={middle(at) - band / 2} y={8} width={band} height={floor - 8} rx={6} className="chart-band" />,
    marks: <>
      {ticks.map((tick) => <g key={tick}><line x1={tickRoom} x2={width} y1={y(tick)} y2={y(tick)} className={tick === 0 ? 'chart-base' : 'chart-grid'} /><text x={tickRoom - 8} y={y(tick)} dy=".35em" textAnchor="end">{say(tick, unit, true)}</text></g>)}
      {labels.map((label, at) => <g key={at}>
        {at % every === 0 && <text x={middle(at)} y={height - 6} textAnchor="middle">{label}</text>}
        {series.map((item, index) => { const value = item.values[at] ?? null; return value === null ? null : <path key={index} d={barPath(middle(at) - group / 2 + index * (thick + 2), thick, y(0), y(value), false)} fill={colour(index)} /> })}
        {named && series[0]!.values[at] !== null && wide(say(series[0]!.values[at]!, unit, true)) < band && <text x={middle(at)} y={Math.min(y(0), y(series[0]!.values[at]!)) - 6} textAnchor="middle" className="chart-value">{say(series[0]!.values[at]!, unit, true)}</text>}
      </g>)}
    </>,
  }
}

function lines({ labels, series, unit }: ChartData, width: number): Drawing {
  const ticks = ticksFor(series.flatMap((row) => row.values.filter((value) => value !== null)))
  const [low, high] = [ticks[0]!, ticks.at(-1)!]
  const height = 260
  const floor = height - 26
  const y = (value: number) => floor - ((value - low) / (high - low)) * (floor - 20)
  const left = Math.max(...ticks.map((tick) => wide(say(tick, unit, true)))) + 10
  const ends = series.map((row) => { const at = row.values.findLastIndex((value) => value !== null); return { at, value: row.values[at] ?? 0 } })
  const apart = ends.map((end) => y(end.value)).toSorted((a, b) => a - b).every((spot, index, all) => !index || spot - all[index - 1]! >= 15)
  // One line gets its last value, a few lines get their names, and more than that rely on the legend.
  const tags = series.length === 1 ? [say(ends[0]!.value, unit, true)] : series.length <= 4 && apart && width > 460 ? series.map((row) => cut(row.name, 120)) : []
  const right = tags.length ? Math.max(...tags.map(wide)) + 16 : 14
  const pad = 10
  const step = labels.length > 1 ? (width - left - right - pad * 2) / (labels.length - 1) : 0
  const x = (at: number) => left + pad + (labels.length > 1 ? at * step : (width - left - right) / 2)
  const every = Math.max(1, Math.ceil((Math.max(...labels.map(wide)) + 14) / (step || width)))
  const runs = (values: Value[]) => values.reduce<[number, number][][]>((all, value, at) => { if (value === null) all.push([]); else all.at(-1)!.push([x(at), y(value)]); return all }, [[]]).filter((run) => run.length)
  return {
    height, spots: labels.map((_, at) => ({ x: x(at), y: y(Math.max(...series.map((row) => row.values[at] ?? low))) })),
    find: (position) => nearest(labels.length, Math.round((position - left - pad) / (step || 1))),
    over: (at) => <><line x1={x(at)} x2={x(at)} y1={12} y2={floor} className="chart-cross" />{series.map((row, index) => row.values[at] !== null && <circle key={index} cx={x(at)} cy={y(row.values[at]!)} r={5} fill={colour(index)} className="chart-dot" />)}</>,
    marks: <>
      {ticks.map((tick) => <g key={tick}><line x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} className={tick === 0 ? 'chart-base' : 'chart-grid'} /><text x={left - 8} y={y(tick)} dy=".35em" textAnchor="end">{say(tick, unit, true)}</text></g>)}
      {labels.map((label, at) => at % every === 0 && <text key={at} x={x(at)} y={height - 6} textAnchor="middle">{label}</text>)}
      {series.length === 1 && runs(series[0]!.values).map((run, index) => <path key={index} d={`M${run[0]![0]},${y(0)}L${run.map((spot) => spot.join()).join('L')}L${run.at(-1)![0]},${y(0)}Z`} fill={colour(0)} opacity={0.1} />)}
      {series.map((row, index) => runs(row.values).map((run, part) => <path key={`${index}-${part}`} d={`M${run.map((spot) => spot.join()).join('L')}${run.length === 1 ? 'h.01' : ''}`} stroke={colour(index)} className="chart-line" />))}
      {ends.map((end, index) => end.at >= 0 && <circle key={index} cx={x(end.at)} cy={y(end.value)} r={4} fill={colour(index)} className="chart-dot" />)}
      {tags.map((tag, index) => <text key={index} x={x(ends[index]!.at) + 10} y={y(ends[index]!.value)} dy=".35em" className="chart-value">{tag}</text>)}
    </>,
  }
}

function radar({ labels, series, unit }: ChartData, width: number): Drawing {
  const ticks = ticksFor(series.flatMap((row) => row.values.map((value) => Math.max(0, value ?? 0))))
  const top = ticks.at(-1)!
  const size = Math.max(60, Math.min(120, width / 2 - 70))
  const height = size * 2 + 60
  const spot = (at: number, far: number): [number, number] => { const turn = (at / labels.length) * 2 * Math.PI - Math.PI / 2; return [width / 2 + Math.cos(turn) * far, height / 2 + Math.sin(turn) * far] }
  const shape = (far: (at: number) => number) => labels.map((_, at) => spot(at, far(at)).join()).join(' ')
  const place = (value: Value) => (Math.max(0, value ?? 0) / top) * size
  return {
    height, spots: labels.map((_, at) => { const [x, y] = spot(at, size); return { x, y } }),
    find: (x, y) => { const turn = Math.atan2(y - height / 2, x - width / 2) + Math.PI / 2; return Math.round(((turn + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI) * labels.length) % labels.length },
    over: (at) => <>{series.map((row, index) => { const [cx, cy] = spot(at, place(row.values[at] ?? null)); return <circle key={index} cx={cx} cy={cy} r={5} fill={colour(index)} className="chart-dot" /> })}</>,
    marks: <>
      {ticks.slice(1).map((tick) => <polygon key={tick} points={shape(() => place(tick))} className="chart-grid" fill="none" />)}
      {labels.map((label, at) => {
        const [x, y] = spot(at, size)
        const [tx, ty] = spot(at, size + 12)
        const side = Math.abs(tx - width / 2) < 8 ? 'middle' : tx > width / 2 ? 'start' : 'end'
        return <g key={at}><line x1={width / 2} y1={height / 2} x2={x} y2={y} className="chart-grid" /><text x={tx} y={ty} dy=".35em" textAnchor={side} className="chart-name">{cut(label, side === 'middle' ? 160 : width / 2 - size - 14)}</text></g>
      })}
      {series.map((row, index) => <polygon key={index} points={shape((at) => place(row.values[at] ?? null))} fill={colour(index)} fillOpacity={0.1} stroke={colour(index)} className="chart-line" />)}
      <text x={width / 2 + 5} y={height / 2 - size + 12}>{say(top, unit, true)}</text>
    </>,
  }
}
const DRAW = { bar: bars, line: lines, radar }

function Plot({ chart, width }: { chart: ChartData & { type: keyof typeof DRAW }; width: number }) {
  const [active, setActive] = useState<number | null>(null)
  const { height, marks, over, spots, find } = DRAW[chart.type](chart, width)
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    setActive(find(event.clientX - box.left, event.clientY - box.top))
  }
  const keys = (event: KeyboardEvent) => {
    const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!move) return
    event.preventDefault()
    setActive(((active ?? (move > 0 ? -1 : 0)) + move + chart.labels.length) % chart.labels.length)
  }
  const spot = active === null ? null : spots[active]!
  return (
    <div className="chart-plot">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" tabIndex={0} aria-label={`${chart.title || 'Chart'}. Use the arrow keys to read the values.`}
        onPointerMove={point} onPointerDown={point} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)} onKeyDown={keys}>
        {active !== null && chart.type === 'bar' && over(active)}
        {marks}
        {active !== null && chart.type !== 'bar' && over(active)}
      </svg>
      {spot && (
        <div className="chart-tip" role="status" style={{ top: Math.max(0, Math.min(spot.y - 24, height - 40 - chart.series.length * 20)), ...(spot.x > width / 2 ? { right: width - spot.x + 14 } : { left: spot.x + 14 }) }}>
          <span className="dim">{chart.labels[active!]}</span>
          {chart.series.map((row, index) => <span key={index} className="chart-row"><i style={{ background: colour(index) }} /><strong>{say(row.values[active!] ?? null, chart.unit)}</strong><span className="dim">{row.name}</span></span>)}
        </div>
      )}
    </div>
  )
}

function Pie({ chart }: { chart: ChartData }) {
  const [active, setActive] = useState<number | null>(null)
  const all = chart.labels.map((name, at) => ({ name, value: Math.max(0, chart.series[0]!.values[at] ?? 0) })).filter((part) => part.value > 0)
  const total = all.reduce((sum, part) => sum + part.value, 0)
  // More than eight colours cannot be told apart, so the smallest parts are added together.
  const small = all.length > 8 ? all.toSorted((a, b) => a.value - b.value).slice(0, all.length - 7) : []
  const parts = [...all.filter((part) => !small.includes(part)).map((part, index) => ({ ...part, fill: colour(index) })), ...(small.length ? [{ name: `Other (${small.length})`, value: small.reduce((sum, part) => sum + part.value, 0), fill: 'var(--c-other)' }] : [])]
  const share = (value: number) => (value / total) * 100
  const gap = parts.length > 1 ? 0.45 : 0
  let start = 0
  const shown = active === null ? { name: 'Total', value: total } : parts[active]!
  return (
    <div className="chart-pie">
      <svg width="190" height="190" viewBox="0 0 190 190" role="img" aria-label={`${chart.title || 'Chart'}. ${parts.map((part) => `${part.name}: ${share(part.value).toFixed(0)}%`).join(', ')}`}>
        <g transform="rotate(-90 95 95)">{parts.map((part, index) => {
          const from = start
          start += share(part.value)
          return <circle key={index} cx="95" cy="95" r="74" pathLength="100" stroke={part.fill} strokeWidth={active === index ? 34 : 30} strokeDasharray={`${Math.max(0.3, share(part.value) - gap)} 100`} strokeDashoffset={-from} onPointerEnter={() => setActive(index)} onPointerLeave={() => setActive(null)} />
        })}</g>
        <text x="95" y="90" textAnchor="middle" className="chart-hero">{say(shown.value, chart.unit, true)}</text><text x="95" y="110" textAnchor="middle">{cut(shown.name, 104)}</text>
      </svg>
      <ul>{parts.map((part, index) => <li key={index} data-active={active === index || undefined} onPointerEnter={() => setActive(index)} onPointerLeave={() => setActive(null)}><i style={{ background: part.fill }} /><span className="chart-part">{part.name}</span><strong>{say(part.value, chart.unit)}</strong><span className="dim">{share(part.value) < 1 ? '<1' : share(part.value).toFixed(0)}%</span></li>)}</ul>
    </div>
  )
}
function Funnel({ chart }: { chart: ChartData }) {
  const values = chart.series[0]!.values.map((value) => Math.max(0, value ?? 0))
  const most = Math.max(...values, 1e-9)
  return (
    <ol className="chart-funnel">{chart.labels.map((label, at) => {
      const before = values[at - 1]
      return <li key={at}><span className="chart-part">{label}</span><span className="chart-stage"><i style={{ width: `${Math.max(0.6, (values[at]! / most) * 100)}%`, background: `var(--r${Math.min(8, at + 1)})` }} /></span><strong>{say(values[at]!, chart.unit)}</strong><span className="dim small">{before ? `${Math.round((values[at]! / before) * 100)}% of the step before` : ''}</span></li>
    })}</ol>
  )
}

export function Chart({ chart }: { chart: ChartData }) {
  const [table, setTable] = useState(false)
  const [width, setWidth] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const watch = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)))
    watch.observe(box.current!)
    return () => watch.disconnect()
  }, [])
  const single = chart.type === 'pie' || chart.type === 'funnel'
  const most = single ? 1 : chart.type === 'radar' ? 4 : 8
  const shown = { ...chart, series: chart.series.slice(0, most) }
  const left = chart.series.length - shown.series.length
  const wordy = chart.unit && !isMoney(chart.unit) && chart.unit !== '%'
  return (
    <figure className="chart">
      <figcaption><span><strong>{chart.title}</strong>{wordy && <span className="dim small">In {chart.unit}</span>}</span><IconButton label={table ? 'Show the chart' : 'Show as a table'} icon={table ? ChartColumn : Table2} size={16} onClick={() => setTable((value) => !value)} /></figcaption>
      {!table && shown.series.length > 1 && <ul className="chart-legend">{shown.series.map((row, index) => <li key={index}><i style={{ background: colour(index) }} />{row.name}</li>)}</ul>}
      <div ref={box}>
        {table ? (
          <div className="table-wrap"><table><thead><tr><th scope="col">{chart.type === 'line' ? 'When' : 'Name'}</th>{chart.series.map((row, index) => <th key={index} scope="col" className="number">{row.name}</th>)}</tr></thead>
            <tbody>{chart.labels.map((label, at) => <tr key={at}><th scope="row">{label}</th>{chart.series.map((row, index) => <td key={index} className="number">{say(row.values[at] ?? null, chart.unit)}</td>)}</tr>)}</tbody></table></div>
        ) : chart.type === 'pie' ? <Pie chart={shown} /> : chart.type === 'funnel' ? <Funnel chart={shown} /> : width > 0 && <Plot chart={shown as ChartData & { type: keyof typeof DRAW }} width={width} />}
      </div>
      {!table && left > 0 && <p className="dim small">{left} more {left === 1 ? 'series is' : 'series are'} in the table.</p>}
    </figure>
  )
}
