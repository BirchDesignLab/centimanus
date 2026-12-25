// A button that does one thing for one press, and only what stood under the press when it began.
//
// While an answer arrives, buttons come and go, and a second press may land where another button has just come up. So
// one that came up, or that means something else than it did, does not answer for a moment, and neither does one that
// has just done its work: two quick presses are one act. Nothing shows that, since nobody waits for it. One that was
// there all along answers its first press at once. Undo and Redo answer each press: a run of them is what they are for.
import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps } from 'react'

/** Longer than the time between the two presses of a double click, in milliseconds. */
export const QUIET = 400

type Props = Omit<ComponentProps<'button'>, 'onClick' | 'type'> & {
  /** What a press would do now, in any words that change when that does. */
  means: string
  /** `at`: when it was pressed, by the page's clock. */
  act: (at: number) => void
  /** Quick presses count one by one. */
  each?: boolean
  /** It does nothing now, and can still be come to and asked why. `disabled` takes the focus from who is on it. */
  off?: boolean
}
export function Act({ means, act, each = false, off = false, ...rest }: Props) {
  const came = useRef(0), did = useRef(-QUIET)
  /** What the press under way began on, or null when it does not count. */
  const press = useRef<{ key: boolean; on: string | null } | null>(null)
  useLayoutEffect(() => { came.current = performance.now() }, [means])
  // By when the press was made, and not by when a busy page comes to hear of it.
  const since = (e: { timeStamp: number }, at: number) => each || e.timeStamp - at >= QUIET
  return <button type="button" {...rest} {...(off ? { 'aria-disabled': true } : {})}
    onPointerDown={(e) => { press.current = { key: false, on: !rest.disabled && !off && since(e, came.current) && since(e, did.current) ? means : null } }}
    // A press that does not count takes no focus either, away from what the first one opened.
    onMouseDown={(e) => { if (press.current?.on === null) e.preventDefault() }}
    onKeyDown={(e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      // Who presses a key has chosen what has the focus. Only one that is held down goes on by itself.
      if (e.repeat) e.preventDefault()
      else press.current = { key: true, on: off ? null : means }
    }}
    onBlur={() => { press.current = null }}
    onClick={(e) => {
      // A screen reader's click comes without a press, and one that was drawn off the button is not its press.
      const { key, on } = press.current ?? { key: true, on: undefined }, its = on !== undefined && key === (e.detail === 0)
      press.current = null
      if (off || (its ? on !== means : !since(e, came.current))) return
      did.current = e.timeStamp
      act(e.timeStamp)
    }}/>
}
