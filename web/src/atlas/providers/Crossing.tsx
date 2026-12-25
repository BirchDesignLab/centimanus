// Before a message goes to one that has not seen all of the conversation: what it has not seen, what of that goes
// along, and the exact text. It stands in the thread. The press that opened it was on Send, so neither that press
// nor a second one can say yes here: the focus is on the heading, and the yes has a place of its own.
import { useLayoutEffect, useRef } from 'react'
import { Act } from '../canvas/Act.tsx'
import { alone } from '../canvas/words.ts'
import { Icon } from '../Icons.tsx'
import { yes } from './providers.ts'
import type { Choice, Provider } from './providers.ts'
import { crossingSays, nameIn } from './words.ts'
import './providers.css'

/** A turn of the conversation, as the person knows it. */
export type Turn = { turn: string; text: string; provider: string }

export function Crossing({ all, choice, turns, off = false, onTick, onSend, onLeave, onAgain, onFresh }: {
  all: readonly Provider[]; choice: Choice; turns: readonly Turn[]
  /** Nothing can go now, whatever is in sight. */
  off?: boolean
  onTick: (turn: string, on: boolean) => void
  /** The person said yes to the text in sight. */
  onSend: () => void
  onLeave: () => void
  /** Asks for the text once more. */
  onAgain: () => void
  /** A new thread of that one's own, in the place of the one that cannot be checked. */
  onFresh?: () => void
}) {
  const root = useRef<HTMLElement>(null), head = useRef<HTMLHeadingElement>(null), x = choice.crossing, to = all.find((p) => p.id === choice.to)
  useLayoutEffect(() => { head.current?.focus({ preventScroll: true }) }, [])
  // Its beginning first, on a small screen too, and again when it has come to its height with the first text.
  const there = !!x?.shown
  useLayoutEffect(() => { root.current?.scrollIntoView({ block: 'start' }) }, [there])
  if (!x || !to) return null
  const says = crossingSays(to, x), ok = yes(choice), name = alone(to.name), shown = x.shown
  return <section ref={root} className="pv-cross" aria-label={`Before this goes to ${name}`} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onLeave() } }}>
    <h3 ref={head} tabIndex={-1}>{says.head}</h3>
    {says.thread && <p>{says.thread}{shown?.doubt && onFresh && <> <button type="button" className="at-inline" disabled={x.asked !== null || off} onClick={onFresh}>Start a new thread</button></>}</p>}
    {shown && shown.unseen.length > 0 && <fieldset>
      <legend>{says.along}</legend>
      {shown.unseen.map((id) => {
        const t = turns.find((t) => t.turn === id)
        return <label key={id}>
          <input type="checkbox" checked={x.ticks.includes(id)} onChange={(e) => onTick(id, e.target.checked)}/>
          <span><b>{t ? alone(t.text) : 'A message that is not in sight here'}</b>{t && <small>and what {nameIn(all, t.provider)} answered</small>}</span>
        </label>
      })}
    </fieldset>}
    <p className="pv-goes">{alone(to.goes)}</p>
    {/* As high with any text and with none, so that the yes under it stays where it is. */}
    <pre className={x.asked !== null || x.why ? 'is-old' : ''} tabIndex={0} aria-label="The exact text" aria-busy={x.asked !== null}>{shown?.shared ?? ''}</pre>
    <p className="pv-stand" role="status">{x.why ? <>{x.why} <button type="button" className="at-inline" onClick={onAgain}>Ask again</button></>
      : x.asked !== null ? 'Asking for the exact text.' : ok ? 'This is the whole text. Nothing was sent yet.' : 'There is no message yet. Say what you need below.'}</p>
    <div className="pv-ways">
      <Act className="pv-yes" means={'send ' + ok?.along.digest} disabled={!ok || !to.ready || off} act={onSend}><Icon name="next" size={15}/>Send to {name}</Act>
      <Act className="at-action" means="leave" act={onLeave}>Not now</Act>
    </div>
  </section>
}
