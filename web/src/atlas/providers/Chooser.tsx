// Who gets the next message, in a row over the line to type in. It draws the list it is given and knows nobody.
// A choice sends nothing, and what is said of it has a room of its own height, so that no choice moves the row.
import { useId } from 'react'
import { alone } from '../canvas/words.ts'
import type { Provider } from './providers.ts'
import { chosenSays, nameIn } from './words.ts'
import './providers.css'

export function Chooser({ all, to, choose, answering = null, unseen = 0 }: {
  all: readonly Provider[]
  to: string | null; choose: (id: string) => void
  /** Who writes the answer under way, or null. */
  answering?: string | null
  /** Turns of this conversation that the chosen one has not seen. */
  unseen?: number
}) {
  const name = useId(), says = useId()
  // One that is not in the list any more still stands where it was chosen, so that nothing seems to have been chosen instead.
  const gone = to !== null && !all.some((p) => p.id === to)
  return <div className="pv">
    {all.length > 0 && <div className="pv-row" role="radiogroup" aria-label="Who gets the next message" aria-describedby={says}>
      {all.map((p) => <label key={p.id} className={'pv-one' + (p.ready ? '' : ' is-off')}>
        <input type="radio" name={name} checked={p.id === to} onChange={() => choose(p.id)}/>
        <i aria-hidden="true"/>
        <span>{alone(p.name)}{p.at && <small>{alone(p.at)}</small>}</span>
        {!p.ready && <span className="pv-aloud">, not ready</span>}
      </label>)}
      {gone && <label className="pv-one is-off"><input type="radio" name={name} checked disabled readOnly/><i aria-hidden="true"/><span>{nameIn(all, to)}</span><span className="pv-aloud">, not here any more</span></label>}
    </div>}
    <p className="pv-says" id={says} role="status" tabIndex={0}>{chosenSays(all, to, { answering, unseen })}</p>
  </div>
}
