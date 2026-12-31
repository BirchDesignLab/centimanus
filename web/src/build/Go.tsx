// The controls that start a step, go on from a run, see to one that died, stop one, and record a done or a
// ruling. Each is there only
// in a browser that is paired; else the field to pair it is, once. A start is two clicks: a look, which pays
// for nothing, and the one button under what the look showed. What the engine or anybody else said is set as
// text.

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import type { LeftItem, RowEngine, WorkView } from '../../../server/src/types.ts'
import { goClear, goStop, isPaired, onPairing, sayDone, sayRule } from '../api.ts'
import { PairingForm } from '../Wire.tsx'
import { doAct, goOn, lookAt, readLeft, type, useBox, useLefts, useRefusedKey } from './goStore.ts'
import type { Box } from './goStore.ts'
import { answerAsked, busyWords, decisionsAsked, goWords, leftWords, lookRows, offers, onAsked, stepAsked } from './goWords.ts'
import type { Fill, Stop } from './goWords.ts'
import './build.css'

/** The controls where this browser is paired, else how to pair it. */
export function Own({ to, children }: { to: string; children: ReactNode }) {
  const paired = useSyncExternalStore(onPairing, isPaired, isPaired)
  const refused = useRefusedKey()
  if (paired) return <>{children}</>
  return (
    <section className="go" aria-label="Pair this browser">
      {refused && <p className="go__error">{refused}</p>}
      <p className="build__note">
        {to}, run <code>npm run wire -- pair</code> in a terminal and paste the key.
      </p>
      <PairingForm />
    </section>
  )
}

const Said = ({ box }: { box: Box }) => (
  <>
    {box.error && (
      <div className="go__error" role="alert">
        {box.error.lead}
        {box.error.words && <pre>{box.error.words}</pre>}
      </div>
    )}
    {box.run && (
      <p className="go__done">
        Started as <a href={`#/${box.run}`}>{box.run}</a>.
      </p>
    )}
    {box.done && <p className="go__done">{box.done}</p>}
  </>
)

// What a look came to, and the button that starts it. Problems take the button's place.
function Confirm({ id, box, act, onStarted }: { id: string; box: Box; act: string; onStarted: () => void }) {
  if (!box.seen) return null
  const { look, ticket } = box.seen
  return (
    <div className="go__confirm">
      <h3>{look.title}</h3>
      <dl className="build__facts">
        {lookRows(look).map(([name, lines]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              {lines.map((line, i) => (
                <p key={i} className="build__text">
                  {line}
                </p>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      {look.problems.length > 0 ? (
        <div className="go__error" role="alert">
          It cannot start:
          <ul>
            {look.problems.map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </div>
      ) : (
        <button type="button" className="btn btn--plate" disabled={box.busy !== null || ticket === null} onClick={() => void goOn(id, onStarted)}>
          {box.busy === 'start' ? 'Starting' : goWords(look, act)}
        </button>
      )}
    </div>
  )
}

const CapField = ({ id, box, label }: { id: string; box: Box; label: string }) => (
  <label className="go__field">
    {label}
    <input className="wire__input go__cap" inputMode="numeric" autoComplete="off" value={box.cap} readOnly={box.busy !== null} onChange={(e) => type(id, { cap: e.target.value })} />
  </label>
)
const LookFirst = ({ id, box, again, asked, step }: { id: string; box: Box; again: boolean; asked: () => Parameters<typeof lookAt>[1]; step: boolean }) => (
  <>
    <button type="button" className="btn" disabled={box.busy !== null} onClick={() => void lookAt(id, asked())}>
      {box.busy === 'look' ? 'Looking' : again ? 'Look again' : 'Look first'}
    </button>
    {(box.busy === 'look' || box.busy === 'start') && (
      <p className="build__note" role="status">
        {busyWords(box.busy, step)}
      </p>
    )}
  </>
)

type At = { project: string; program: string }
const stepKey = (at: At, step: string): string => JSON.stringify(['step', at.project, at.program, step])

/** Whether a start of this step was sent off from here and there is something to say of it. */
export function useSentOff(at: At, step: string): boolean {
  const { busy, error, run } = useBox(stepKey(at, step))
  return busy !== null || error !== null || run !== null
}

/** `after`: the step's newest run, which died, when this starts it again. */
export function StartStep({ at, step, fill, after = null, onChanged }: { at: At; step: string; fill: Fill | null; after?: string | null; onChanged: () => void }) {
  const id = stepKey(at, step)
  const box = useBox(id)
  return (
    <section className="go" aria-label={after ? 'Start it again' : 'Start it'}>
      {after && fill && !fill.not && <p className="build__text">Start the step again, from the beginning. What {after} left is not gone on from.</p>}
      {fill?.not && <p className="build__note">{fill.not}</p>}
      {fill && !fill.not && (
        <>
          <div className="go__fields">
            {fill.on && (
              <label className="go__field">
                Who works on it
                <select className="wire__input" value={box.on} disabled={box.busy !== null} onChange={(e) => type(id, { on: e.target.value as Box['on'] })}>
                  <option value="">say who</option>
                  <option value="claude">Claude</option>
                  <option value="codex">Codex</option>
                </select>
              </label>
            )}
            {fill.cap && <CapField id={id} box={box} label="Paid calls, at most" />}
          </div>
          {fill.push && (
            <label className="go__check">
              <input type="checkbox" checked={box.push} disabled={box.busy !== null} onChange={(e) => type(id, { push: e.target.checked })} />
              When it is complete, push it and open a pull request
            </label>
          )}
          <LookFirst id={id} box={box} again={box.seen !== null} step asked={() => stepAsked({ ...at, id: step }, fill, box, after)} />
        </>
      )}
      {!fill && box.busy && <p className="build__note">{busyWords(box.busy, true)}</p>}
      {fill && <Confirm id={id} box={box} act={after ? 'Start again' : 'Start'} onStarted={onChanged} />}
      <Said box={box} />
    </section>
  )
}

const runKey = (run: string): string => JSON.stringify(['run', run])

/**
 * Which stop a run came to, and what it left, for everybody. `terminal`: the command too, where there is no act.
 * `row` and `view` are what it is drawn from: with a new one of either, what could not be read is asked for again.
 */
export function StopSaid({ run, stop, terminal, row, view = null }: { run: string; stop: Stop; terminal: boolean; row: RowEngine | null | undefined; view?: WorkView | null }) {
  const { show } = stop
  const left = useLefts().get(run) ?? null
  // Where there is a control for each, its words are there.
  const paired = useSyncExternalStore(onPairing, isPaired, isPaired)
  useEffect(() => {
    if (show) void readLeft(run)
  }, [run, show])
  useEffect(() => {
    if (show) void readLeft(run, true)
  }, [run, show, row, view])
  return (
    <div className="go">
      <p className="build__text">{stop.says}</p>
      {show && !left && <p className="build__note">Reading what it left.</p>}
      {left && !left.known && <p className="build__note">What it left cannot be read: {left.why}.</p>}
      {left?.known && (
        <>
          {left.problem && <pre>{left.problem}</pre>}
          {!paired && <Findings of={left.decide} />}
          {left.others.length > 0 && (
            <details open={stop.kind !== 'decide'}>
              <summary>{stop.kind === 'decide' ? 'Parked before, and not part of this' : 'What it left'}</summary>
              <Findings of={left.others} />
              {left.more > 0 && <p className="build__note">And {left.more} more, in its result.json.</p>}
            </details>
          )}
          {stop.kind === 'review' && left.asIs === false && <p className="build__note">The args it has are not good for that: new ones name the branch's head, in a terminal.</p>}
          {stop.kind === 'decide' && left.decide.length === 0 && <p className="build__note">It names none of them, so they are settled in a terminal.</p>}
        </>
      )}
      {terminal && !offers(stop, left) && (stop.kind !== 'none' || stop.command) && (left || !show) && <code className="go__command">{stop.kind === 'none' ? stop.command : `npm run engine -- continue ${run} --args <file>`}</code>}
    </div>
  )
}

const Finding = ({ f }: { f: LeftItem }) => (
  <>
    <p className="caps">
      {f.id || 'no name'}
      {f.severity && ` · ${f.severity}`}
    </p>
    <p className="build__text">{f.text}</p>
  </>
)

const Findings = ({ of }: { of: LeftItem[] }) => (
  <ul className="go__left">
    {of.map((f, i) => (
      <li key={i}>
        <Finding f={f} />
      </li>
    ))}
  </ul>
)

const ACTS = { answer: 'Answer and go on', decide: 'Decide and go on', review: 'Review again', cap: 'Go on', on: 'Go on' }

/** What a paired browser does about a run that is over: goes on from it in the way it ended for, or sees to one that died. `left`: what is left of its cap, or null when it is not known. */
export function GoOnRun({ run, stop, left, onChanged }: { run: string; stop: Stop; left: number | null; onChanged: () => void }) {
  const id = runKey(run)
  const box = useBox(id)
  const found = useLefts().get(run) ?? null
  if (stop.kind === 'gone') return <ClearRun run={run} onChanged={onChanged} />
  if (stop.kind === 'none') return null
  const items = stop.kind === 'decide' && found?.known ? found.decide : []
  const asked = () => (stop.kind === 'answer' ? answerAsked(run, box) : stop.kind === 'decide' ? decisionsAsked(run, items.map((f) => f.id), box) : onAsked(run, box, stop.kind === 'cap'))
  const busy = box.busy !== null
  if (box.run)
    return (
      <section className="go" aria-label="Go on from it">
        <Said box={box} />
      </section>
    )
  return (
    <section className="go" aria-label="Go on from it">
      {stop.kind === 'answer' && <textarea className="wire__input go__text" rows={3} aria-label={`Your answer to run ${run}`} placeholder="your answer" value={box.text} readOnly={busy} onChange={(e) => type(id, { text: e.target.value })} />}
      {items.map((f) => {
        const d = box.decisions[f.id] ?? { decision: '', reason: '' }
        const change = (more: Partial<typeof d>): void => type(id, { decisions: { ...box.decisions, [f.id]: { ...d, ...more } } })
        return (
          <fieldset key={f.id} className="go__finding" disabled={busy}>
            <Finding f={f} />
            <select className="wire__input" aria-label={`Your decision on ${f.id}`} value={d.decision} onChange={(e) => change({ decision: e.target.value as typeof d.decision })}>
              <option value="">decide</option>
              <option value="fix">fix it</option>
              <option value="stands">stands as it is</option>
              <option value="verified">verified, no defect</option>
            </select>
            <textarea className="wire__input go__text" rows={2} aria-label={`Your reason on ${f.id}`} placeholder="your reason" value={d.reason} onChange={(e) => change({ reason: e.target.value })} />
          </fieldset>
        )
      })}
      <div className="go__fields">
        <CapField id={id} box={box} label="Paid calls, at most" />
      </div>
      <p className="build__note">{leftWords(stop.kind === 'cap' ? 0 : left)}</p>
      <LookFirst id={id} box={box} again={box.seen !== null} step={false} asked={asked} />
      <Confirm id={id} box={box} act={ACTS[stop.kind]} onStarted={onChanged} />
      <Said box={box} />
    </section>
  )
}

// What a run that died left, in the engine's words, and under it, by a click of its own, its folder given back.
function ClearRun({ run, onChanged }: { run: string; onChanged: () => void }) {
  const [see, give] = [JSON.stringify(['clear', run]), JSON.stringify(['release', run])]
  const [seen, given] = [useBox(see), useBox(give)]
  const busy = seen.busy !== null || given.busy !== null
  return (
    <section className="go" aria-label="What it left">
      <button type="button" className="btn" disabled={busy} onClick={() => void doAct(see, () => goClear(run, false), () => {})}>
        {seen.busy ? 'Looking' : seen.done === null ? 'See what it left' : 'Look again'}
      </button>
      {seen.done !== null && <pre>{seen.done}</pre>}
      <Said box={{ ...seen, done: null }} />
      {seen.done !== null && given.done === null && (
        <button type="button" className="btn btn--plate" disabled={busy} onClick={() => void doAct(give, () => goClear(run, true), onChanged)}>
          {given.busy ? 'Giving it back' : 'Give its folder back'}
        </button>
      )}
      <Said box={given} />
    </section>
  )
}

/** The run that a run went on as from here, once it is no longer the one that waits. */
export function WentOn({ run }: { run: string }) {
  const box = useBox(runKey(run))
  return box.run ? (
    <p className="go__done">
      {run} went on as <a href={`#/${box.run}`}>{box.run}</a>.
    </p>
  ) : null
}

export function StopRun({ run, onChanged }: { run: string; onChanged: () => void }) {
  const id = JSON.stringify(['stop', run])
  const box = useBox(id)
  const [sure, setSure] = useState(false)
  return (
    <section className="go" aria-label="Stop it">
      {sure ? (
        <>
          <p className="build__text">Stop {run}? Its calls that are out are ended first. What they used is used, and you can go on from the run later.</p>
          <div className="go__fields">
            <button
              type="button"
              className="btn btn--plate"
              disabled={box.busy !== null}
              onClick={() => {
                void doAct(id, () => goStop(run), onChanged).then(() => setSure(false))
              }}
            >
              {box.busy ? 'Stopping' : 'Stop the run'}
            </button>
            <button type="button" className="btn btn--bare" disabled={box.busy !== null} onClick={() => setSure(false)}>
              Let it run
            </button>
          </div>
        </>
      ) : (
        <button type="button" className="btn" onClick={() => setSure(true)}>
          Stop
        </button>
      )}
      <Said box={box} />
    </section>
  )
}

export function DoneStep({ at, step, onChanged }: { at: At; step: string; onChanged: () => void }) {
  const id = JSON.stringify(['done', at.project, at.program, step])
  const box = useBox(id)
  return (
    <section className="go" aria-label="Say it is done">
      <button type="button" className="btn btn--plate" disabled={box.busy !== null} onClick={() => void doAct(id, () => sayDone(at, step), onChanged)}>
        {box.busy ? 'Recording' : 'Done'}
      </button>
      <Said box={box} />
    </section>
  )
}

export function RuleOn({ at, ruling, onChanged }: { at: At; ruling: string; onChanged: () => void }) {
  const id = JSON.stringify(['rule', at.project, at.program, ruling])
  const box = useBox(id)
  return (
    <section className="go" aria-label="Your ruling">
      <textarea className="wire__input go__text" rows={3} aria-label={`Your ruling on ${ruling}`} placeholder="your ruling" value={box.text} readOnly={box.busy !== null} onChange={(e) => type(id, { text: e.target.value })} />
      <button type="button" className="btn btn--plate" disabled={box.busy !== null || box.text.trim() === ''} onClick={() => void doAct(id, () => sayRule(at, ruling, box.text), onChanged)}>
        {box.busy ? 'Recording' : 'Rule'}
      </button>
      <Said box={box} />
    </section>
  )
}
