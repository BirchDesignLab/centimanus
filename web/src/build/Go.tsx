// The controls that start a step, answer a run, stop one, and record a done or a ruling. Each is there only
// in a browser that is paired; else the field to pair it is, once. A start is two clicks: a look, which pays
// for nothing, and the one button under what the look showed. What the engine or anybody else said is set as
// text.

import { useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { goStop, isPaired, onPairing, sayDone, sayRule } from '../api.ts'
import { PairingForm } from '../Wire.tsx'
import { doAct, goOn, lookAt, type, useBox, useRefusedKey } from './goStore.ts'
import type { Box } from './goStore.ts'
import { answerAsked, busyWords, goWords, leftWords, lookRows, stepAsked } from './goWords.ts'
import type { Fill } from './goWords.ts'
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
function Confirm({ id, box, answering, onStarted }: { id: string; box: Box; answering: boolean; onStarted: () => void }) {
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
          {box.busy === 'start' ? 'Starting' : goWords(look, answering)}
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

export function StartStep({ at, step, fill, onChanged }: { at: At; step: string; fill: Fill | null; onChanged: () => void }) {
  const id = stepKey(at, step)
  const box = useBox(id)
  return (
    <section className="go" aria-label="Start it">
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
          <LookFirst id={id} box={box} again={box.seen !== null} step asked={() => stepAsked({ ...at, id: step }, fill, box)} />
        </>
      )}
      {!fill && box.busy && <p className="build__note">{busyWords(box.busy, true)}</p>}
      {fill && <Confirm id={id} box={box} answering={false} onStarted={onChanged} />}
      <Said box={box} />
    </section>
  )
}

/** The answer to a stopped run, as text. `left`: what is left of its cap, or null when it is not known. */
export function AnswerRun({ run, left, onChanged }: { run: string; left: number | null; onChanged: () => void }) {
  const id = JSON.stringify(['run', run])
  const box = useBox(id)
  if (box.run)
    return (
      <section className="go" aria-label="Your answer">
        <Said box={box} />
      </section>
    )
  return (
    <section className="go" aria-label="Your answer">
      <textarea className="wire__input go__text" rows={3} aria-label={`Your answer to run ${run}`} placeholder="your answer" value={box.text} readOnly={box.busy !== null} onChange={(e) => type(id, { text: e.target.value })} />
      <div className="go__fields">
        <CapField id={id} box={box} label="Paid calls, at most" />
      </div>
      <p className="build__note">{leftWords(left)}</p>
      <LookFirst id={id} box={box} again={box.seen !== null} step={false} asked={() => answerAsked(run, box)} />
      <Confirm id={id} box={box} answering onStarted={onChanged} />
      <Said box={box} />
    </section>
  )
}

/** The run that a run answered from here went on as, once it is no longer the one that waits. */
export function WentOn({ run }: { run: string }) {
  const box = useBox(JSON.stringify(['run', run]))
  return box.run ? (
    <p className="go__done">
      Your answer to {run} went on as <a href={`#/${box.run}`}>{box.run}</a>.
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
