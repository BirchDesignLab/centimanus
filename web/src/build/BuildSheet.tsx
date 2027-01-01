// One build: its head, what is not known, the sentence, what waits on you, the drawing and the chosen
// step. In a narrow window the drawing is a list, and the chosen step opens under its row.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { WorkProgramRow, WorkView } from '../../../server/src/types.ts'
import { clock } from '../time.ts'
import { Ahead, goToAhead } from './Ahead.tsx'
import { useAhead } from './aheadStore.ts'
import { BuildDetail } from './BuildDetail.tsx'
import type { Rows } from './BuildDetail.tsx'
import { lay } from './plan.ts'
import { aheadOf, doneWords, freeWords, itemKey, itemTitle, looksOf, notes, pickOf, sentence, sinceWords, staleOf, stepName, stopWaits, unsureWords } from './words.ts'
import type { BuildName, Held, Is, Look, Stale } from './words.ts'
import './build.css'

const NARROW = '(max-width: 699px)'
const useNarrow = (): boolean =>
  useSyncExternalStore(
    (changed) => {
      const q = window.matchMedia(NARROW)
      q.addEventListener('change', changed)
      return () => q.removeEventListener('change', changed)
    },
    () => window.matchMedia(NARROW).matches,
    // Drawn with no window, as a test does.
    () => false,
  )

// A shape for each state, so that none is told by color alone.
const SHAPES: Record<Is, React.ReactNode> = {
  done: <rect className="f" x="4" y="4" width="10" height="10" />,
  running: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path className="arc" d="M9 2.5A6.5 6.5 0 0 1 15.5 9" />
    </>
  ),
  review: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <circle className="f" cx="9" cy="9" r="2.8" />
    </>
  ),
  stopped: <path className="f" d="M9 1.5 16.5 9 9 16.5 1.5 9Z" />,
  ready: <circle cx="9" cy="9" r="6" />,
  held: (
    <>
      <circle cx="9" cy="9" r="6.5" />
      <path d="M6.8 6v6M11.2 6v6" />
    </>
  ),
  waits: <circle cx="9" cy="9" r="5.5" />,
  yours: <circle className="f" cx="9" cy="9" r="5" />,
  unknown: <path d="M4 4l10 10M14 4 4 14" />,
}

function StepButton({ look, chosen, onPick, style }: { look: Look; chosen: boolean; onPick: () => void; style?: React.CSSProperties }) {
  return (
    <button type="button" className={`step step--${look.is}${chosen ? ' is-chosen' : ''}`} style={style} aria-pressed={chosen} onClick={onPick} title={`${look.name}: ${look.says}`}>
      <svg className="step__mark" viewBox="0 0 18 18" aria-hidden="true">
        {SHAPES[look.is]}
      </svg>
      <span className="step__words">
        <span className="step__name">{look.name}</span>
        <span className="step__is">{look.says}</span>
      </span>
    </button>
  )
}

type Props = {
  build: BuildName
  row: WorkProgramRow | null
  held: Held | undefined
  reading: boolean
  now: number
  // The inbox's rows, to link a run that is one of them and to say what is left of its cap.
  rows: Rows
  onRead: () => void
  onBack: () => void
}

export function BuildSheet({ build, row, held, reading, now, rows, onRead, onBack }: Props) {
  const answer = held?.answer ?? null
  return (
    <article className="sheet build">
      <button type="button" className="sheet__back" onClick={onBack}>
        ← All
      </button>
      <header className="build__head">
        <div className="sheet__head">
          <h1>{build.name}</h1>
          <p className="caps">
            {build.project}
            {answer?.known && ` · ${doneWords(answer.view)} · ${answer.view.atOnce} at once · read ${sinceWords(now - answer.at)}`}
          </p>
        </div>
        <button type="button" className="btn btn--bare" onClick={onRead} disabled={reading}>
          {reading ? 'Reading' : 'Read again'}
        </button>
      </header>
      {answer?.known ? (
        <Read view={answer.view} build={build} stale={staleOf(held as Held)} now={now} rows={rows} onChanged={onRead} />
      ) : (
        <>
          {row?.trouble && !answer && <p className="build__away">{row.trouble.why}</p>}
          {held?.away != null && <p className="build__away">The inbox has not answered since {clock(held.away)}.</p>}
          {answer ? (
            <p className="build__unread">
              Nothing of this build is known, as of {clock(answer.at)}: {answer.reason}
            </p>
          ) : (
            <p className="build__unread">{held?.away != null ? 'Nothing of this build is known.' : 'Reading. This asks GitHub and can take a few seconds.'}</p>
          )}
          <Ahead view={null} build={build} stale={null} now={now} onChanged={onRead} />
        </>
      )}
    </article>
  )
}

function Read({ view, build, stale, now, rows, onChanged }: { view: WorkView; build: BuildName; stale: Stale | null; now: number; rows: Rows; onChanged: () => void }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const pick = pickOf(view, chosen)
  // What is shown as chosen stays chosen over the next reading.
  useEffect(() => {
    if (pick !== chosen) setChosen(pick)
  }, [pick, chosen])
  const narrow = useNarrow()
  const looks = looksOf(view, stale)
  // A go-ahead that stopped waits on you like the rest here.
  const last = aheadOf(useAhead().ahead, build)
  const stopped = last !== null && stopWaits(last, view)
  const said = sentence(view, new Set(), stale, stopped ? 1 : 0)
  const detail = useRef<HTMLDivElement>(null)
  const goTo = useRef(false)
  useEffect(() => {
    if (!goTo.current) return
    goTo.current = false
    const part = detail.current
    if (!part) return
    part.scrollIntoView({ block: 'nearest' })
    // One longer than the pane that lies over both its edges is near enough for that: show its beginning.
    const pane = part.closest('.reading')
    if (part.getBoundingClientRect().top < (pane?.getBoundingClientRect().top ?? 0)) part.scrollIntoView({ block: 'start' })
  })
  const choose = (next: string): void => {
    goTo.current = true
    setChosen(next)
  }
  const one = pick === null ? null : (
    <div ref={detail}>
      <BuildDetail view={view} pick={pick} stale={stale} now={now} rows={rows} onChanged={onChanged} />
    </div>
  )

  return (
    <>
      {notes(view, stale, now).map((note, i) => (
        <p key={i} className="build__away">
          {note}
        </p>
      ))}
      <p className="build__lead">
        {said.lead}
        {said.warm && <em>{said.warm}</em>} {said.rest}
      </p>
      {said.under && <p className="build__under">{said.under}</p>}

      {(stopped || view.waiting.items.length > 0 || view.waiting.unsure.length > 0) && (
        <section className="build__waiting">
          <h2 className="caps">Waiting on you</h2>
          <ul>
            {stopped && (
              <li>
                <button type="button" onClick={() => goToAhead(build)}>
                  <span className="build__entry">The go-ahead stopped</span>
                  <span className="build__sub">{last.ended?.step ? `${last.ended.step} · ` : ''}Give a new one for the rest, or start them by hand</span>
                </button>
              </li>
            )}
            {view.waiting.items.map((w) => {
              const step = w.step === null ? undefined : view.steps.find((s) => s.step === w.step)
              const to = step ? `step:${step.step}` : `item:${itemKey(w)}`
              return (
                <li key={itemKey(w)}>
                  <button type="button" onClick={() => choose(to)} aria-pressed={pick === to}>
                    <span className="build__entry">{itemTitle(view, w)}</span>
                    <span className="build__sub">
                      {step ? `${step.step} · ` : ''}
                      {freeWords(view, w, stale)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {view.waiting.unsure.length > 0 && (
            <details className="build__unsure">
              <summary>{unsureWords(view)}</summary>
              <ul>
                {view.waiting.unsure.map((r, i) => (
                  <li key={i}>{r.text}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      <Ahead view={view} build={build} stale={stale} now={now} onChanged={onChanged} />

      {narrow ? (
        <>
          {pick?.startsWith('item:') && one}
          <ol className="build__list">
            {view.steps.map((s) => (
              <li key={s.step}>
                <StepButton look={looks.get(s.step) as Look} chosen={pick === `step:${s.step}`} onPick={() => choose(`step:${s.step}`)} />
                {pick === `step:${s.step}` && one}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <Drawing view={view} looks={looks} pick={pick} onPick={choose} />
          {one}
        </>
      )}
    </>
  )
}

function Drawing({ view, looks, pick, onPick }: { view: WorkView; looks: Map<string, Look>; pick: string | null; onPick: (next: string) => void }) {
  const plan = lay(view.steps.map((s) => ({ id: s.step, needs: s.needs, done: s.eligibility.kind === 'done' })))
  // Tabbed through column by column, as it is read.
  const nodes = [...plan.nodes].sort((a, b) => a.col - b.col || a.row - b.row)
  const name = new Map(view.steps.map((s) => [s.step, stepName(s)]))
  return (
    <div className="build__scroll">
      <div className="build__plan" style={{ width: plan.width, height: plan.height }}>
        <svg width={plan.width} height={plan.height} aria-hidden="true">
          {plan.threads.map((t) => (
            <path key={`${t.need}>${t.to}`} className={`tie${t.solid ? '' : ' tie--open'}${pick === `step:${t.to}` || pick === `step:${t.from}` ? ' is-on' : ''}`} d={t.d} />
          ))}
        </svg>
        {nodes.map((n) => (
          <StepButton key={n.id} look={looks.get(n.id) ?? { is: 'unknown', says: 'not known', name: name.get(n.id) ?? n.id }} chosen={pick === `step:${n.id}`} onPick={() => onPick(`step:${n.id}`)} style={{ left: n.box.x, top: n.box.y, width: n.box.w, height: n.box.h }} />
        ))}
      </div>
    </div>
  )
}
