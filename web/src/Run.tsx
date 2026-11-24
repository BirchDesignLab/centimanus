import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { RunSummary, ServedRun } from '../../server/src/types.ts'
import { getRun } from './api.ts'
import { lineMarks, NARROW_PX } from './run/line.ts'
import type { LineMarks, Point } from './run/line.ts'
import type { SectionMarks } from './run/section.ts'
import { at, prepare } from './run/model.ts'
import type { Moment } from './run/model.ts'
import { needs, readout, sayCost, sayDone, sayNow, sayTask, toLookAt } from './run/say.ts'
import { sectionMarks } from './run/section.ts'
import { cx, Figures, MarkKey, MIN_HEAD, ModelKey, modelRank, Said, Section } from './RunSection.tsx'
import { Books } from './Books.tsx'
import { Fold } from './RunFold.tsx'
import { FOLD_MAX_AGENTS } from './run/fold.ts'
import { tables } from './run/tables.ts'
import type { Tone } from './RunSection.tsx'
import { ago, stamp } from './time.ts'
import { duration, runFacts } from './words.ts'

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

// The two faces of one run: the line, as it ran, and the section, what it cost.
type Face = 'line' | 'section'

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
  // A running run opens as it ran; one that ended, or whose end was not reported, on what it cost.
  // A face a person chose is kept, so a run that ends while it is watched moves only if nobody chose.
  const [chosen, setChosen] = useState<Face | null>(null)
  const face: Face = chosen ?? (live ? 'line' : 'section')
  const [tone, setTone] = useState<Tone>('kind')
  const wide = width >= NARROW_PX
  const marks = useMemo(() => (width > 0 && face === 'line' ? lineMarks(m, { width, height: wide ? 260 : 220 }, shown) : null), [m, width, wide, shown, face])
  const ground = useMemo(() => (width > 0 && face === 'section' ? sectionMarks(m, { width, height: wide ? 440 : 560 }, shown) : null), [m, width, wide, shown, face])

  // When the face changes, each agent's ridge becomes its plot, or the reverse. Not for a person who
  // asked for less motion, nor for a run too large to move: then the arriving face fades in.
  const [turn, setTurn] = useState<{ fold: { to: Face; line: LineMarks; section: SectionMarks } | null } | null>(null)
  const faceBefore = useRef(face)
  useLayoutEffect(() => {
    if (faceBefore.current === face) return
    faceBefore.current = face
    if (width <= 0) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches || m.agents.length > FOLD_MAX_AGENTS
    setTurn({ fold: still ? null : { to: face, line: lineMarks(m, { width, height: wide ? 260 : 220 }, shown), section: sectionMarks(m, { width, height: wide ? 440 : 560 }, shown) } })
    // Only a change of face starts it: what the run is at that moment is what is folded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [face])
  const rank = useMemo(() => modelRank(m), [m])
  const plotClass = (agentId: string, kind: string): string => (tone === 'model' ? `run__plot--m${rank.get(m.agents.find((a) => a.id === agentId)?.model ?? '') ?? 3}` : `run__plot--${kind}`)

  // What has keyboard focus stays where it was across a switch: the same agent, or the same task.
  // Read while the old picture is still on the page, since taking it away drops the focus.
  const root = useRef<HTMLDivElement>(null)
  const held = useRef<string | null>(null)
  const focused = typeof document === 'undefined' ? null : document.activeElement
  if (focused && root.current?.contains(focused)) {
    const agent = focused.getAttribute('data-agent')
    const chapter = focused.getAttribute('data-chapter')
    held.current = agent ? `[data-agent="${agent}"]` : chapter ? `[data-chapter="${chapter}"]` : null
  } else if (focused && focused !== document.body) held.current = null
  useLayoutEffect(() => {
    const want = held.current
    if (!want || !root.current || root.current.contains(document.activeElement)) return
    const el = root.current.querySelector<SVGElement>(want)
    el?.focus()
    // Said outright, not left to the focus event: the old picture's blur can land after it.
    const agent = el?.getAttribute('data-agent')
    if (agent) setPointed(agent)
  }, [face])

  // Escape closes an opened task before it closes the sheet.
  useEffect(() => {
    if (shown === null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      setOpen(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown])

  const onKey = (e: ReactKeyboardEvent): void => {
    if (e.key !== ' ' || !canReplay) return
    const el = e.target instanceof Element ? e.target : null
    if (el?.closest('button, summary, [role="button"]')) return
    e.preventDefault()
    toggle()
  }

  const warm = needs(m)
  const look = toLookAt(m)
  const landed = m.run.state === 'ended'
  const lines = shown !== null ? sayTask(m, shown) : landed ? sayDone(m) : sayNow(m)
  const cost = sayCost(m)
  // A landed run's section leads with the figure, and the account follows it.
  const figureLeads = face === 'section' && landed && shown === null
  const kinds = useMemo(() => tables(m, null).kinds, [m])
  const reworked = cost.figure.endsWith('%') && kinds.some((k) => (k.key === 'fix' || k.key === 'recheck') && k.part > 0)
  // A task too narrow for a heading of its own is opened from a line under the picture.
  const reach = marks ? lineHeads(marks).filter((h) => h.x1 - h.x0 >= MIN_HEAD).map((h) => h.chapter) : ground ? ground.columns.filter((c) => c.chapter >= 0 && c.w >= MIN_HEAD).map((c) => c.chapter) : null
  const unreached = reach === null ? [] : m.chapters.filter((c) => !reach.includes(c.k))
  const said = pointed ? readout(m, { id: pointed }) : null

  return (
    <div
      className="run"
      ref={root}
      onKeyDown={onKey}
    >
      {warm.map((w) => (
        <p key={w.text} className="run__warm">
          {w.text} <time>{ago(now + skew - w.since)} ago</time>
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
      {figureLeads ? (
        <>
          <p className="run__figure">
            <b className={cx(reworked && 'is-rework')}>{cost.figure}</b> <span>{cost.line}</span>
          </p>
          <p className="run__then">{lines.join(' ')}</p>
        </>
      ) : (
        <>
          <p className="run__now">{lines[0]}</p>
          {lines.length > 1 && <p className="run__then">{lines.slice(1).join(' ')}</p>}
          {face === 'section' && shown === null && (
            <p className="run__then">
              {cost.figure} {cost.line}
            </p>
          )}
        </>
      )}
      {run.reading && (
        <p className="run__reading">
          Reading {run.reading.done} of {run.reading.of} agents
        </p>
      )}

      <div className="run__faces">
        <span role="group" aria-label="Which picture">
          <button type="button" className={cx('btn btn--bare', face === 'line' && 'is-on')} aria-pressed={face === 'line'} onClick={() => setChosen('line')}>
            As it ran
          </button>
          <button type="button" className={cx('btn btn--bare', face === 'section' && 'is-on')} aria-pressed={face === 'section'} onClick={() => setChosen('section')}>
            What it cost
          </button>
        </span>
        {face === 'section' && (
          <span role="group" aria-label="What the tone shows">
            <button type="button" className={cx('btn btn--bare', tone === 'kind' && 'is-on')} aria-pressed={tone === 'kind'} onClick={() => setTone('kind')}>
              By kind
            </button>
            <button type="button" className={cx('btn btn--bare', tone === 'model' && 'is-on')} aria-pressed={tone === 'model'} onClick={() => setTone('model')}>
              By model
            </button>
          </span>
        )}
      </div>

      {face === 'section' && tone === 'model' && <ModelKey m={m} />}
      {face === 'section' && tone === 'kind' && ground && <MarkKey marks={ground} />}
      <div className="run__frame" ref={frame}>
        <div key={face} className={cx('run__pic', turn?.fold ? 'is-folding' : turn && 'is-fading')}>
          {marks && <Line marks={marks} m={m} open={shown} onOpen={setOpen} pointed={pointed} onPoint={setPointed} />}
          {ground && <Section marks={ground} m={m} open={shown} onOpen={setOpen} pointed={pointed} onPoint={setPointed} tone={tone} />}
        </div>
        {turn?.fold && <Fold key={turn.fold.to} {...turn.fold} plotClass={plotClass} frame={frame} onDone={() => setTurn(null)} />}
      </div>
      {unreached.length > 0 && (
        <p className="run__tasks">
          <span className="caps">Open</span>
          {unreached.map((c) => (
            <button key={c.k} type="button" className={cx('btn btn--bare', shown === c.k && 'is-on')} aria-pressed={shown === c.k} onClick={() => setOpen(shown === c.k ? null : c.k)}>
              {c.title}
            </button>
          ))}
        </p>
      )}
      <p className={cx('run__readout', !wide && !said && shown === null && 'is-none')} aria-live="polite">
        {said ? (
          <>
            <b>{said.title}</b> {said.parts.join(' · ')}
            {said.tokens && <span className="run__four"> ({said.tokens.map((x) => `${x.value.replace(/ tokens?$/, '')} ${x.label}`).join(', ')})</span>}
          </>
        ) : shown !== null ? (
          'Escape closes the task.'
        ) : wide ? (
          ' '
        ) : null}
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

      {face === 'section' && <Figures m={m} open={shown} detail={cost.detail} />}
      {run.books && <Books books={run.books} />}

      <details className="run__how">
        <summary>How to read it</summary>
        {face === 'section' && (
          <p>
            Each column is a task, as wide as its tokens. Inside it, from the bottom: building, checking, then rework, one plot to an agent, its area its tokens: input, output and cache write. Cache reads are left out, since every reply reads the same context again. A clay corner is a check that said no. Under it the clock, each task tied to its hours. A
            task's name opens it, and the figures follow it.
          </p>
        )}
        <p hidden={face === 'section'}>
          {marks?.named ?? m.named ? 'Making rises above the line and checking hangs below it. ' : 'Each agent is a ridge on the line. '}
          Height counts input, output and cache write, so area is tokens. Cache reads are left out, since every reply reads the same context again; the readout gives them apart. Flat means nothing was billed. A reply is drawn at the time it was written and can reach this page some seconds after, so the last stretch may still fill in. A task's heading opens it on its
          own scale; pointing at a ridge says what that agent did.
        </p>
      </details>
    </div>
  )
}

// A heading's button runs from its own start to the next heading's. The first chapter has no rule,
// so the headings' own places are used.
function lineHeads(marks: LineMarks): Array<{ chapter: number; x0: number; x1: number }> {
  const starts = marks.texts.filter((x) => x.kind === 'heading' && x.chapter !== undefined).sort((a, b) => a.x - b.x)
  return starts.map((x, i) => ({ chapter: x.chapter!, x0: x.x - 7, x1: (starts[i + 1]?.x ?? marks.plot.right + 7) - 7 }))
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
  const heads = lineHeads(marks)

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
          data-agent={r.agentId}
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
        if (!c || h.x1 - h.x0 < MIN_HEAD) return null
        const isOpen = open === h.chapter
        const press = (): void => onOpen(isOpen ? null : h.chapter)
        return (
          <g
            key={`head${h.chapter}`}
            className="run__head"
            data-chapter={h.chapter}
            role="button"
            tabIndex={0}
            aria-pressed={isOpen}
            aria-label={`${c.title}: ${isOpen ? 'close' : 'open on its own scale'}`}
            onClick={press}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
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

// The session's other runs, one line each, newest first: three, then the rest behind "N more". A
// line opens its run in place.
export function RunList({ sessionId, runs, revision, now, opened, onOpen }: { sessionId: string; runs: RunSummary[]; revision: number | undefined; now: number; opened: string | null; onOpen: (id: string | null) => void }) {
  const [more, setAll] = useState(false)
  // A run a person opened is shown, even when it sits past the first three.
  const all = more || runs.findIndex((r) => r.id === opened) >= 3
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
