import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { RunSummary, ServedRun } from '../../server/src/types.ts'
import { getRun } from './api.ts'
import { lineMarks, NARROW_PX } from './run/line.ts'
import type { LineMarks, Point, Text } from './run/line.ts'
import { at, prepare } from './run/model.ts'
import type { Moment } from './run/model.ts'
import { needs, readout, sayDone, sayNow, sayTask, toLookAt } from './run/say.ts'
import { ago, stamp } from './time.ts'
import { duration, runFacts } from './words.ts'

const cx = (...names: Array<string | false | null | undefined>): string => names.filter(Boolean).join(' ')

// A run as the server last answered it, and how far the server's clock is from this page's.
export interface Fetched {
  run: ServedRun
  skew: number
}

// The run, fetched when it is first shown and again each time the server says something changed.
// It does not poll: the server keeps an open run's files read and says when they change.
export function useRun(sessionId: string, runId: string | null, revision: number | undefined): Fetched | null {
  const [got, setGot] = useState<{ key: string; fetched: Fetched } | null>(null)
  const key = runId === null ? null : `${sessionId}/${runId}`
  useEffect(() => {
    if (runId === null) return
    const abort = new AbortController()
    getRun(sessionId, runId, abort.signal)
      .then((run) => {
        if (run) setGot({ key: `${sessionId}/${runId}`, fetched: { run, skew: run.asOf - Date.now() } })
      })
      .catch(() => {})
    return () => abort.abort()
  }, [sessionId, runId, revision])
  return got && got.key === key ? got.fetched : null
}

// What is known of a run now, for the sheet's plate.
export function momentNow(f: Fetched): Moment {
  return at(prepare(f.run), f.run.state === 'running' ? Date.now() + f.skew : f.run.asOf)
}

// A replay crosses the whole run in this long.
const SPEEDS: Array<{ label: string; ms: number }> = [
  { label: 'Slow', ms: 150_000 },
  { label: 'Steady', ms: 60_000 },
  { label: 'Fast', ms: 20_000 },
]

const path = (pts: Point[]): string => pts.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(1)},${q.y.toFixed(1)}`).join('')

// One run: what it needs, what to look at, what is happening, and the line. Between fetches only
// the clock moves.
export function RunView({ fetched, now }: { fetched: Fetched; now: number }) {
  const { run, skew } = fetched
  const live = run.state === 'running'
  const prepared = useMemo(() => prepare(run), [run])

  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    setTick(Date.now())
    const timer = setInterval(() => setTick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])

  // Replay: a run that is not running, shown again from zero through the same at() as live.
  const from = run.startedAt
  const to = run.endedAt ?? run.lastWordAt ?? run.asOf
  const canReplay = !live && from !== null && to > from
  const [replay, setReplay] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  useEffect(() => {
    if (!playing || from === null) return
    let frame = 0
    let last = performance.now()
    const step = (t: number): void => {
      const dt = t - last
      last = t
      setReplay((r) => Math.min(to, (r ?? from) + (dt * (to - from)) / SPEEDS[speed]!.ms))
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [playing, speed, from, to])
  useEffect(() => {
    if (playing && replay !== null && replay >= to) setPlaying(false)
  }, [playing, replay, to])
  useEffect(() => {
    if (!canReplay) {
      setReplay(null)
      setPlaying(false)
    }
  }, [canReplay])
  const toggle = useCallback((): void => {
    if (!canReplay || from === null) return
    setPlaying((p) => {
      if (!p) setReplay((r) => (r === null || r >= to ? from : r))
      return !p
    })
  }, [canReplay, from, to])

  const t = replay ?? (live ? tick + skew : run.asOf)
  const m = useMemo(() => at(prepared, t), [prepared, t])

  const [open, setOpen] = useState<number | null>(null)
  const shown = open !== null && open < m.chapters.length ? open : null
  const [pointed, setPointed] = useState<string | null>(null)

  // The picture is drawn at the width it is shown.
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = frame.current
    if (!el) return
    const measure = (): void => setWidth(Math.floor(el.clientWidth))
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  const marks = useMemo(() => (width > 0 ? lineMarks(m, { width, height: width >= NARROW_PX ? 260 : 220 }, shown) : null), [m, width, shown])

  // Escape closes an opened task before it closes the sheet.
  useEffect(() => {
    if (shown === null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown])

  const onKey = (e: ReactKeyboardEvent): void => {
    if (e.key !== ' ' || !canReplay) return
    if (e.target instanceof HTMLElement && /^(BUTTON|SUMMARY|INPUT)$/.test(e.target.tagName) && e.target.getAttribute('type') !== 'range') return
    e.preventDefault()
    toggle()
  }

  const warm = needs(m)
  const look = toLookAt(m)
  const lines = shown !== null ? sayTask(m, shown) : m.run.state === 'ended' ? sayDone(m) : sayNow(m)
  const said = pointed ? readout(m, { id: pointed }) : null

  return (
    <div className="run" onKeyDown={onKey}>
      {warm.map((w) => (
        <p key={w.text} className="run__warm">
          {w.text} <time>{ago(now - w.since)} ago</time>
        </p>
      ))}
      {look.count > 0 && (
        <details className="run__look">
          <summary>
            To look at <span className="run__count">{look.count}</span>
          </summary>
          <ul className="plain">
            {look.items.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </details>
      )}
      <p className="run__now" aria-live={live ? 'off' : undefined}>
        {lines[0]}
      </p>
      {lines.length > 1 && <p className="run__then">{lines.slice(1).join(' ')}</p>}
      {run.reading && (
        <p className="run__reading">
          Reading {run.reading.done} of {run.reading.of} agents
        </p>
      )}

      <div className="run__frame" ref={frame}>
        {marks && <Line marks={marks} m={m} open={shown} onOpen={setOpen} pointed={pointed} onPoint={setPointed} />}
      </div>
      <p className="run__readout" aria-live="polite">
        {said ? (
          <>
            <b>{said.title}</b> {said.parts.join(' · ')}
            {said.tokens && <span className="run__four"> ({said.tokens.map((x) => `${x.value.replace(/ tokens?$/, '')} ${x.label}`).join(', ')})</span>}
          </>
        ) : shown !== null ? (
          'Escape closes the task.'
        ) : (
          ' '
        )}
      </p>

      {canReplay && from !== null && (
        <div className="run__replay">
          <button type="button" className="btn" onClick={toggle} aria-pressed={playing} title="Space plays and pauses">
            {playing ? 'Pause' : replay === null ? 'Replay' : 'Play'}
          </button>
          <input
            type="range"
            aria-label="Where in the run"
            min={0}
            max={1000}
            value={Math.round((((replay ?? to) - from) / (to - from)) * 1000)}
            onChange={(e) => {
              const v = Number(e.target.value)
              setReplay(v >= 1000 ? null : from + ((to - from) * v) / 1000)
              if (v >= 1000) setPlaying(false)
            }}
          />
          <time className="run__at">{duration((replay ?? to) - from)}</time>
          <span className="run__speeds" role="group" aria-label="Replay speed">
            {SPEEDS.map((s, i) => (
              <button key={s.label} type="button" className={cx('btn btn--bare', i === speed && 'is-on')} aria-pressed={i === speed} onClick={() => setSpeed(i)}>
                {s.label}
              </button>
            ))}
          </span>
        </div>
      )}

      <details className="run__how">
        <summary>How to read it</summary>
        <p>
          {marks?.named ?? m.named ? 'Making rises above the line and checking hangs below it. ' : 'Each agent is a ridge on the line. '}
          Height counts every token billed, cache reads included, so area is tokens. Flat means nothing was billed. A reply is drawn at the time it was written and can reach this page some seconds after, so the last stretch may still fill in. A task's heading opens it on its
          own scale; pointing at a ridge says what that agent did.
        </p>
      </details>
    </div>
  )
}

interface LineProps {
  marks: LineMarks
  m: Moment
  open: number | null
  onOpen: (k: number | null) => void
  pointed: string | null
  onPoint: (id: string | null) => void
}

function Line({ marks, m, open, onOpen, pointed, onPoint }: LineProps) {
  const ridges = useRef<Array<SVGGElement | null>>([])
  const [at0, setAt0] = useState(0)
  const drawn = marks.ridges.filter((r) => r.top.length || r.tail.length)
  const tabStop = Math.min(at0, Math.max(0, drawn.length - 1))
  const move = (i: number, by: number): void => {
    const next = Math.max(0, Math.min(drawn.length - 1, i + by))
    setAt0(next)
    ridges.current[next]?.focus()
  }
  // A heading's button runs from its own start to the next heading's. The first chapter has no rule,
  // so the headings' own places are used.
  const starts = marks.texts.filter((x) => x.kind === 'heading' && x.chapter !== undefined).sort((a, b) => a.x - b.x)
  const heads = starts.map((x, i) => ({ chapter: x.chapter!, x0: x.x - 7, x1: (starts[i + 1]?.x ?? marks.plot.right + 7) - 7 }))

  return (
    <svg className="run__line" width={marks.width} height={marks.height} viewBox={`0 0 ${marks.width} ${marks.height}`} role="group" aria-label="The run as a line: tokens a minute over time">
      {marks.refs.map((r, i) => (
        <line key={`ref${i}`} className="run__hair" x1={r.x0} x2={r.x1} y1={r.y} y2={r.y} />
      ))}
      {marks.rules.map((r) => (
        <line key={`rule${r.chapter}`} className="run__hair" x1={r.x} x2={r.x} y1={r.y0} y2={r.y1} />
      ))}
      {drawn.map((r, i) => (
        <g
          key={r.agentId}
          ref={(el) => {
            ridges.current[i] = el
          }}
          className={cx('run__ridge', `run__ridge--${r.tone}`, pointed === r.agentId && 'is-pointed')}
          tabIndex={i === tabStop ? 0 : -1}
          role="img"
          aria-label={m.agents.find((a) => a.id === r.agentId)?.label || 'unnamed agent'}
          onPointerEnter={() => onPoint(r.agentId)}
          onPointerLeave={() => onPoint(null)}
          onFocus={() => {
            setAt0(i)
            onPoint(r.agentId)
          }}
          onBlur={() => onPoint(null)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') move(i, 1)
            else if (e.key === 'ArrowLeft') move(i, -1)
            else return
            e.preventDefault()
            e.stopPropagation()
          }}
        >
          {r.top.length > 0 && <path className="run__fill" d={`${path([...r.top, ...[...r.base].reverse()])}Z`} />}
          {r.top.length > 0 && <path className="run__edge" d={path(r.top)} />}
          {r.tail.length > 0 && <path className="run__tail" d={path(r.tail)} />}
        </g>
      ))}
      <line className="run__horizon" x1={marks.horizon.x0} x2={marks.horizon.x1} y1={marks.horizon.y} y2={marks.horizon.y} />
      {marks.ticks.map((k) => (
        <line key={`tick${k.at}`} className="run__horizon" x1={k.x} x2={k.x} y1={k.y0} y2={k.y1} />
      ))}
      {marks.gap && <line className="run__gap" x1={marks.gap.x0} x2={marks.gap.x1} y1={marks.gap.y} y2={marks.gap.y} />}
      {marks.usualEnds.map((u) => (
        <line key={`usual${u.agentId}`} className="run__usual" x1={u.x} x2={u.x} y1={u.y} y2={u.y + (u.down ? 13 : -13)} />
      ))}
      {marks.pen && (
        <>
          <line className="run__penline" x1={marks.pen.x} x2={marks.pen.x} y1={marks.pen.y0} y2={marks.pen.y1} />
          <circle className="run__pen" cx={marks.pen.x} cy={marks.pen.y} r={3} />
        </>
      )}
      {marks.texts.map((x, i) => (
        <Said key={i} text={x} />
      ))}
      {heads.map((h) => {
        const c = m.chapters[h.chapter]
        if (!c || h.x1 - h.x0 < 8) return null
        const isOpen = open === h.chapter
        const press = (): void => onOpen(isOpen ? null : h.chapter)
        return (
          <g
            key={`head${h.chapter}`}
            className="run__head"
            role="button"
            tabIndex={0}
            aria-pressed={isOpen}
            aria-label={`${c.title}: ${isOpen ? 'close' : 'open on its own scale'}`}
            onClick={press}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              press()
            }}
          >
            <rect x={h.x0 + 1} y={1} width={Math.max(1, h.x1 - h.x0 - 2)} height={Math.max(1, marks.plot.top - 2)} />
          </g>
        )
      })}
    </svg>
  )
}

// Words that can sit on a ridge: set on a knockout of the field's colour, so a line under them does
// not strike them through.
const ON_RIDGE = new Set<Text['kind']>(['pen-seat', 'pen-time', 'label', 'label-figure', 'usual'])

function Said({ text: x }: { text: Text }) {
  return (
    <text className={cx('run__t', `run__t--${x.ink}`, x.caps && 'run__t--caps', x.italic && 'run__t--italic', ON_RIDGE.has(x.kind) && 'run__t--over')} x={x.x} y={x.y} fontSize={x.size} textAnchor={x.anchor}>
      {x.caps ? x.text.toUpperCase() : x.text}
    </text>
  )
}

// The session's other runs, one line each, newest first: three, then the rest behind "N more". A
// line opens its run in place.
export function RunList({ sessionId, runs, revision, now, opened, onOpen }: { sessionId: string; runs: RunSummary[]; revision: number | undefined; now: number; opened: string | null; onOpen: (id: string | null) => void }) {
  const [all, setAll] = useState(false)
  const shown = all ? runs : runs.slice(0, 3)
  return (
    <ul className="plain runs">
      {shown.map((r) => (
        <li key={r.id}>
          <button type="button" className="runs__line" aria-expanded={opened === r.id} onClick={() => onOpen(opened === r.id ? null : r.id)}>
            <span className="runs__name">{r.name ?? 'A workflow run'}</span>
            <span className="caps">{runFacts(r, r.startedAt === null ? '' : stamp(r.startedAt, now))}</span>
          </button>
          {opened === r.id && <Loaded sessionId={sessionId} runId={r.id} revision={revision} now={now} />}
        </li>
      ))}
      {runs.length > 3 && !all && (
        <li>
          <button type="button" className="btn btn--bare" onClick={() => setAll(true)}>
            {runs.length - 3} more
          </button>
        </li>
      )}
    </ul>
  )
}

function Loaded({ sessionId, runId, revision, now }: { sessionId: string; runId: string; revision: number | undefined; now: number }) {
  const fetched = useRun(sessionId, runId, revision)
  return fetched ? <RunView fetched={fetched} now={now} /> : <p className="run__reading">Opening the run.</p>
}
