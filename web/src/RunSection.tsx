import { useId, useMemo, useRef, useState } from 'react'
import type { Ink } from './run/line.ts'
import type { Moment } from './run/model.ts'
import type { SectionMarks } from './run/section.ts'
import { tables } from './run/tables.ts'
import type { TableRow } from './run/tables.ts'

export const cx = (...names: Array<string | false | null | undefined>): string => names.filter(Boolean).join(' ')

// A task's heading narrower than this has no button of its own.
export const MIN_HEAD = 8

// What the section's tone shows.
export type Tone = 'kind' | 'model'

// Words that can sit on a ridge: set on a knockout of the field's colour, so a line under them does
// not strike them through.
const ON_RIDGE = new Set<string>(['pen-seat', 'pen-time', 'label', 'label-figure', 'usual'])

interface Words {
  kind: string
  text: string
  x: number
  y: number
  size: number
  anchor: 'start' | 'middle' | 'end'
  caps: boolean
  italic: boolean
  ink: Ink
}

// One piece of a picture's text, where its geometry put it.
export function Said({ text: x }: { text: Words }) {
  return (
    <text className={cx('run__t', `run__t--${x.ink}`, x.caps && 'run__t--caps', x.italic && 'run__t--italic', ON_RIDGE.has(x.kind) && 'run__t--over')} x={x.x} y={x.y} fontSize={x.size} textAnchor={x.anchor}>
      {x.caps ? x.text.toUpperCase() : x.text}
    </text>
  )
}

// By model: the model that billed the most is the darkest, and a fourth and later share the lightest.
export function modelRank(m: Moment): Map<string, number> {
  const totals = new Map<string, number>()
  for (const a of m.agents) totals.set(a.model ?? '', (totals.get(a.model ?? '') ?? 0) + a.tokens.input + a.tokens.output + a.tokens.cacheRead + a.tokens.cacheWrite)
  return new Map([...totals].sort((a, b) => b[1] - a[1]).map(([model], i) => [model, Math.min(i, 3)]))
}

// Which tone is which model, in the order of what each billed.
export function ModelKey({ m }: { m: Moment }) {
  const rank = [...modelRank(m)]
  return (
    <p className="run__key">
      {rank.map(([model, n]) => (
        <span key={model}>
          <svg width={11} height={11} aria-hidden="true">
            <rect className={`run__plot run__plot--m${n}`} width={11} height={11} />
          </svg>
          {model || 'model not recorded'}
        </span>
      ))}
    </p>
  )
}

// What the small marks mean, only those the picture has, so nothing waits behind "How to read it".
export function MarkKey({ marks }: { marks: SectionMarks }) {
  const pips = marks.columns.flatMap((c) => c.pips)
  const has = {
    corner: marks.plots.some((q) => q.corner !== null),
    hatched: marks.plots.some((q) => q.hatched),
    square: pips.some((p) => p.kind === 'square'),
    ring: pips.some((p) => p.kind === 'ring'),
  }
  if (!has.corner && !has.hatched && !has.square && !has.ring) return null
  return (
    <p className="run__key">
      {has.ring && (
        <span>
          <svg width={11} height={11} aria-hidden="true">
            <circle className="run__ring" cx={5.5} cy={5.5} r={3.5} />
          </svg>
          no fix needed
        </span>
      )}
      {has.square && (
        <span>
          <svg width={11} height={11} aria-hidden="true">
            <rect className="run__square" x={2} y={2} width={7} height={7} />
          </svg>
          a fix round
        </span>
      )}
      {has.corner && (
        <span>
          <svg width={11} height={11} aria-hidden="true">
            <rect className="run__plot run__plot--check" width={11} height={11} />
            <path className="run__corner" d="M11 0h-7l7 7z" />
          </svg>
          a check that said no
        </span>
      )}
      {has.hatched && (
        <span>
          <svg width={11} height={11} aria-hidden="true">
            <rect className="run__plot run__plot--recheck" width={11} height={11} />
            <path className="run__hatch" d="M-1 5l6 -6M2 12l10 -10" fill="none" />
          </svg>
          checking a fix
        </span>
      )}
    </p>
  )
}

interface SectionProps {
  marks: SectionMarks
  m: Moment
  open: number | null
  onOpen: (k: number | null) => void
  pointed: string | null
  onPoint: (id: string | null) => void
  tone: Tone
}

// The section: a column to a task, a plot to an agent, its area its tokens.
export function Section({ marks, m, open, onOpen, pointed, onPoint, tone }: SectionProps) {
  const hatch = useId()
  const plots = useRef<Array<SVGGElement | null>>([])
  const [at0, setAt0] = useState(0)
  const tabStop = Math.min(at0, Math.max(0, marks.plots.length - 1))
  const move = (i: number, by: number): void => {
    const next = Math.max(0, Math.min(marks.plots.length - 1, i + by))
    setAt0(next)
    plots.current[next]?.focus()
  }
  const byId = useMemo(() => new Map(m.agents.map((a) => [a.id, a])), [m])
  const rank = useMemo(() => modelRank(m), [m])
  const toneOf = (agentId: string, kind: string): string => (tone === 'model' ? `run__plot--m${rank.get(byId.get(agentId)?.model ?? '') ?? 3}` : `run__plot--${kind}`)
  const strip = marks.strip
  const foot = strip.y0 + strip.lanes * strip.lane

  return (
    <svg className="run__line run__section" width={marks.width} height={marks.height} viewBox={`0 0 ${marks.width} ${marks.height}`} role="group" aria-label="The run as ground: a column to a task, a plot to an agent, area for tokens">
      <defs>
        <pattern id={hatch} width={5} height={5} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line className="run__hatch" x1={0} y1={0} x2={0} y2={5} />
        </pattern>
      </defs>
      {marks.columns.map((c, i) => c.tie && <path key={`tie${i}`} className="run__tie" d={`M${c.tie.x0} ${c.tie.y0}L${c.tie.x1} ${c.tie.y0}L${c.tie.b} ${c.tie.y1}L${c.tie.a} ${c.tie.y1}Z`} />)}
      {marks.plots.map((q, i) => {
        const column = marks.columns[q.column]
        const w = Math.max(0.4, q.w - 1)
        const h = Math.max(0.4, q.h - 1)
        return (
          <g
            key={q.agentId}
            ref={(el) => {
              plots.current[i] = el
            }}
            data-agent={q.agentId}
            className={cx('run__plotg', pointed === q.agentId && 'is-pointed', q.pre && 'is-pre', q.live && 'is-live')}
            tabIndex={i === tabStop ? 0 : -1}
            role="img"
            aria-label={byId.get(q.agentId)?.label || 'unnamed agent'}
            onPointerEnter={() => onPoint(q.agentId)}
            onPointerLeave={() => onPoint(null)}
            onFocus={() => {
              setAt0(i)
              onPoint(q.agentId)
            }}
            onBlur={() => onPoint(null)}
            onClick={() => {
              if (column && column.chapter >= 0) onOpen(open === column.chapter ? null : column.chapter)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') move(i, 1)
              else if (e.key === 'ArrowLeft') move(i, -1)
              else return
              e.preventDefault()
              e.stopPropagation()
            }}
          >
            <rect className={cx('run__plot', toneOf(q.agentId, q.kind))} x={q.x + 0.5} y={q.y + 0.5} width={w} height={h} />
            {q.hatched && tone === 'kind' && <rect x={q.x + 0.5} y={q.y + 0.5} width={w} height={h} fill={`url(#${hatch})`} />}
            {q.corner !== null && <path className="run__corner" d={`M${q.x + q.w} ${q.y}h${-q.corner}l${q.corner} ${q.corner}z`} />}
          </g>
        )
      })}
      {marks.columns.flatMap((c, i) =>
        c.pips.map((p, k) =>
          p.kind === 'ring' ? <circle key={`pip${i}-${k}`} className="run__ring" cx={p.x + p.size / 2} cy={p.y + p.size / 2} r={p.size / 2 - 0.5} /> : <rect key={`pip${i}-${k}`} className="run__square" x={p.x} y={p.y} width={p.size} height={p.size} />,
        ),
      )}
      {strip.ticks.map((k) => (
        <line key={`tick${k.at}`} className="run__horizon" x1={k.x} x2={k.x} y1={foot} y2={foot + 3} />
      ))}
      {strip.marks.map((k, i) => (
        <rect key={`mark${i}`} className={cx('run__plot', toneOf(k.agentId, k.kind), pointed === k.agentId && 'is-pointed')} x={k.x0} y={k.y} width={Math.max(1, k.x1 - k.x0)} height={k.h} />
      ))}
      {marks.own?.parts.map((q, i) => (
        <rect key={`own${i}`} className={cx('run__plot', tone === 'kind' && `run__plot--${q.kind}`)} x={q.x} y={q.y} width={q.w} height={q.h} />
      ))}
      {marks.measure && <rect className="run__measure" x={marks.measure.x + 0.5} y={marks.measure.y + 0.5} width={marks.measure.side} height={marks.measure.side} />}
      {marks.texts.map((x, i) => (
        <Said key={i} text={x} />
      ))}
      {marks.columns.map((c, i) => {
        if (c.chapter < 0 || c.w < MIN_HEAD) return null
        const press = (): void => onOpen(c.open ? null : c.chapter)
        return (
          <g
            key={`col${i}`}
            className="run__head"
            data-chapter={c.chapter}
            role="button"
            tabIndex={0}
            aria-pressed={c.open}
            aria-label={`${c.name}: ${c.open ? 'close' : 'open, and scope the figures to it'}`}
            onClick={press}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              press()
            }}
          >
            <rect x={c.x} y={1} width={Math.max(1, c.w)} height={Math.max(1, marks.section.top - 2)} />
          </g>
        )
      })}
    </svg>
  )
}

// The figures behind the section, there to be opened: by kind, by seat, by model, and every agent
// in order. An opened task scopes them.
export function Figures({ m, open, detail }: { m: Moment; open: number | null; detail: string }) {
  const t = useMemo(() => tables(m, open), [m, open])
  const table = (title: string, rows: TableRow[]) => (
    <table className="run__table">
      <caption>{title}</caption>
      <thead>
        <tr>
          <th scope="col">{title === 'By model' ? 'Model' : title === 'By seat' ? 'Seat' : 'Kind'}</th>
          <th scope="col">Agents</th>
          <th scope="col">Tokens</th>
          <th scope="col">Share</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row">{r.label}</th>
            <td>{r.agents}</td>
            <td>{r.tokens}</td>
            <td>{r.share}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
  return (
    <details className="run__look run__figures">
      <summary>
        The figures <span className="run__count">{t.scope}</span>
      </summary>
      {open === null && <p className="run__detail">{detail}</p>}
      <div className="run__tables">
        {table('By kind of work', t.kinds)}
        {table('By seat', t.seats)}
        {table('By model', t.models)}
      </div>
      <details className="run__look">
        <summary>
          Every agent <span className="run__count">{t.agents}</span>
        </summary>
        <ul className="plain run__every">
          {t.every.map((e) => (
            <li key={e.agentId}>
              <b>{e.title}</b> {e.line}
            </li>
          ))}
        </ul>
      </details>
    </details>
  )
}
