// An offline example: two questions and the events a provider could answer them with. Made up, and no model is
// called. The first answer moves and rewrites things of its own late, on purpose: a person who took hold of them
// in the meantime keeps what they did, and is asked. The second is told of the design as they see it, as a real one
// would be, and has the control where they put it.
import { keyOf } from '../../../../atlas/src/ids.ts'
import { readEvent } from '../../../../atlas/src/canvas/index.ts'
import type { Brief, CanvasEvent, Op } from '../../../../atlas/src/canvas/index.ts'

export const LABEL = 'Offline example · no model is called'
export const PROJECT = 'offline-example'
export const SUBJECT = keyOf({ kind: 'project', project: PROJECT })
export const questions = [
  'When I come back, show me the last result I inspected and give me a way back to the whole project.',
  'Keep that where I put it. Put the newer result beside the original and show me which revision each covers.',
] as const

const at = (revision: string) => keyOf({ kind: 'result', project: PROJECT, change: '12', revision: revision.repeat(40).slice(0, 40), run: 'six-writers', result: 'writer-2' })
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h })
type Part = { type: 'say'; text: string } | { type: 'propose'; ops: Op[] }
const say = (text: string): Part => ({ type: 'say', text })
const propose = (...ops: Op[]): Part => ({ type: 'propose', ops })

const answers: readonly (readonly Part[])[] = [[
  say('You left while reading one result. I will open on that'),
  propose({ op: 'put', id: 'title', kind: 'heading', box: box(1, 1, 14, 3), texts: { text: 'Welcome back' } }),
  propose({ op: 'put', id: 'way-back', kind: 'action', box: box(16, 1, 7, 2), texts: { text: 'Whole project', leads: 'whole project' } }),
  say(', with the revision it covers on its face.'),
  propose({ op: 'put', id: 'last', kind: 'result', box: box(1, 6, 14, 5), ref: at('4f1c9a7'), texts: { label: 'The last result you read', text: 'Writer 2 finished all 50 writes', covers: '4f1c9a7' } }),
  propose({ op: 'put', id: 'last-evidence', kind: 'evidence', box: box(16, 6, 7, 5), ref: at('4f1c9a7'), texts: { label: 'Its evidence', text: '300 of 300 writes landed, 45 ms each.', covers: '4f1c9a7' } }),
  say(' The way back reads better below what you were reading, so I am moving it there'),
  propose(
    { op: 'put', id: 'way-back', kind: 'action', box: box(1, 13, 9, 2), texts: { text: 'Back to the whole project', leads: 'whole project' } },
    { op: 'set', id: 'title', texts: { text: 'You left off here' } },
  ),
  propose({ op: 'put', id: 'lead', kind: 'text', box: box(1, 4, 14, 2), texts: { text: 'This is the result as you left it, on the revision you read.' } }),
  propose({ op: 'put', id: 'go-on', kind: 'action', box: box(16, 13, 7, 2), texts: { text: 'Go on from here', leads: 'saved place' } }),
  say(', and naming the page for the place, not the greeting.'),
], [
  say('The way back stays where you put it. A newer run covers a later revision'),
  propose({ op: 'set', id: 'last', box: box(1, 6, 11, 4), texts: { label: 'The result you read' } }),
  propose({ op: 'set', id: 'last-evidence', box: box(1, 10, 11, 3) }),
  propose({ op: 'put', id: 'newer', kind: 'result', box: box(12, 6, 11, 4), ref: at('b82e03d'), texts: { label: 'The newer result', text: 'Writer 2 finished 47 of 50 writes', covers: 'b82e03d' } }),
  say(', so I am putting it beside yours and not over it.'),
  propose({ op: 'put', id: 'newer-evidence', kind: 'evidence', box: box(12, 10, 11, 3), ref: at('b82e03d'), texts: { label: 'Its evidence', text: '297 of 300 writes landed, 45 ms each.', covers: 'b82e03d' } }),
  propose({ op: 'set', id: 'lead', texts: { text: 'A newer run is beside the result you read. Each names the revision it covers.' } }),
  say(' Each one names the revision it covers, and its evidence is under it.'),
]]

/** `design`: what the provider is told of it, for an answer that hangs on it. */
export type Where = { project: string; conversation: string; turn: string; attempt: number; subject: string; base: number; design?: Brief }
/** The events of one answer, in order, read through the contract like any that come from outside. */
export function answer(which: number, { subject, base, design, ...to }: Where): CanvasEvent[] {
  const parts = answers[which % answers.length] as readonly Part[]
  const control = which % answers.length === 1 ? design?.pieces.find((p) => p.id === 'way-back') : undefined
  const there = control ? [propose({ op: 'set', id: control.id, box: control.box })] : []
  return [{ type: 'open', subject, base }, ...there, ...parts, { type: 'done' }].map((part, seq) => {
    const read = readEvent({ v: 1, ...to, seq, ...part })
    if (!read.ok) throw Error(read.why)
    return read.event
  })
}
