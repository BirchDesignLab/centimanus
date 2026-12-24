// The order of one conversation's events, for its thread as well as its canvas. Pure: every function
// takes the turns and gives the next ones, and one that changes nothing gives back what it got.
//
// Events of a turn count by their numbers. One that comes after a gap is held until the gap is filled.
// A turn that has ended, or that the person settled, hears nothing more: what still comes is counted
// as late and changes nothing. Only the person's own `retry` opens it again.
//
// The events do not say which of two turns is newer, so the turns stand in the order they were first
// known in: by `ask`, when the person sends the question, or else by the first event heard of them.

import { HIGHEST } from './events.ts'
import type { CanvasEvent } from './events.ts'
import { same } from './same.ts'

/**
 * turns   Turns kept with their events. Past that the oldest that ended goes, one that never opened first.
 * past    Ids of turns that went, so that their late events are known for what they are.
 * held    Events of one turn that wait for a missing one.
 * size    Characters of one attempt's events, written as JSON. A longer answer has failed.
 * all     The same for all turns together. Past that too the oldest that ended goes.
 * said    Faults kept in words for one turn.
 */
export const LIMITS = { turns: 60, past: 500, held: 200, size: 400_000, all: 1_000_000, said: 20 }

/**
 * arriving   Asked, or open and not ended.        waiting    A number is missing, and later ones are here.
 * lost       The transport says the connection is gone, or, with a `why`, that the answer broke off while it is well.
 * failed     The provider gave up, or the answer was too long. A higher attempt may start it over.
 * cancelled  By the person or, as the provider says, for them.      whole   Done, with nothing missing.
 * replaced   A newer turn opened before it ended.
 * stale      It was written against a revision that is not the kept one.
 */
export type TurnState = 'arriving' | 'waiting' | 'lost' | 'failed' | 'cancelled' | 'whole' | 'replaced' | 'stale'
export type End = Exclude<TurnState, 'arriving' | 'waiting' | 'lost'>

export type Turn = {
  readonly turn: string
  readonly attempt: number
  /** In order from number 0, with none missing. */
  readonly events: readonly CanvasEvent[]
  /** After a gap, in order. */
  readonly held: readonly CanvasEvent[]
  readonly end: End | null
  /** Of an answer that failed, or of one that is lost while the connection is well. */
  readonly why: string | null
  readonly lost: boolean
  /**
   * The person kept or discarded what it brought, or a newer turn came, or it was cancelled before it began while one
   * before it was still arriving. No attempt starts it over by itself.
   */
  readonly settled: boolean
  readonly asked: boolean
  readonly late: number
  readonly faults: readonly string[]
  readonly size: number
}
export type Turns = {
  readonly project: string
  readonly conversation: string
  readonly turns: readonly Turn[]
  readonly past: readonly string[]
}

/** What became of one event. `events` are those that count from now on, in order. */
export type Taken = {
  turns: Turns
  how: 'counted' | 'held' | 'copy' | 'late' | 'fault' | 'stale' | 'refused'
  events: readonly CanvasEvent[]
  why?: string
}

/** What the transport knows of a turn and no event says. `why`: the answer broke off, and not the connection. */
export type News = { turn: string; attempt: number; what: 'lost'; why?: string } | { turn: string; attempt: number; what: 'back' | 'cancelled' }

export const start = (project: string, conversation: string): Turns => ({ project, conversation, turns: [], past: [] })
export const find = (t: Turns, id: string): Turn | undefined => t.turns.find((x) => x.turn === id)
export const stateOf = (x: Turn): TurnState => x.end ?? (x.lost ? 'lost' : x.held.length ? 'waiting' : 'arriving')
/** Something may still come of it by itself. */
export const isLive = (x: Turn): boolean => x.end === null && !x.settled
/** The text of the answer, as far as it is whole. */
export const reply = (x: Turn): string => x.events.map((e) => (e.type === 'say' ? e.text : '')).join('')

const fresh = (turn: string, attempt: number, asked: boolean): Turn =>
  ({ turn, attempt, events: [], held: [], end: null, why: null, lost: false, settled: false, asked, late: 0, faults: [], size: 0 })

const sizeOf = (t: Turns): number => t.turns.reduce((n, x) => n + x.size, 0)
/** Makes room, but not at the cost of a live turn, of `next`, or of the turn `spare`, whose offer is in sight. */
function fitted(t: Turns, next: Turn, spare?: string): Turns {
  for (;;) {
    const many = t.turns.length > LIMITS.turns
    if (!many && sizeOf(t) <= LIMITS.all) return t
    const first = (is: (x: Turn) => boolean) => t.turns.findIndex((x) => x !== next && x.turn !== spare && is(x))
    const never = many ? first((x) => !x.asked && !x.events.length) : -1
    let out = never < 0 ? first((x) => !isLive(x)) : never
    // So many questions at once, and none of them over: the count holds all the same.
    if (out < 0 && many) out = first(() => true)
    if (out < 0) return t
    const past = never < 0 ? [...t.past, (t.turns[out] as Turn).turn].slice(-LIMITS.past) : t.past
    t = { ...t, past, turns: t.turns.toSpliced(out, 1) }
  }
}
function put(t: Turns, next: Turn, spare?: string): Turns {
  const at = t.turns.findIndex((x) => x.turn === next.turn)
  return fitted({ ...t, turns: at < 0 ? [...t.turns, next] : t.turns.with(at, next) }, next, spare)
}
const fault = (x: Turn, why: string): Turn => ({ ...x, faults: [...x.faults, why].slice(-LIMITS.said) })
/** Ends a turn, or shuts it as it is. What it held never counts now. */
function shut(x: Turn, to: Partial<Turn>): Turn {
  const on = { ...x, ...to }
  return {
    ...on, why: on.lost || on.end === 'failed' ? on.why : null, held: [], late: x.late + x.held.length,
    size: x.held.reduce((n, e) => n - JSON.stringify(e).length, x.size),
  }
}
/** The turn at a higher attempt, from nothing, or undefined when only the person may start it over. */
const over = (x: Turn, attempt: number): Turn | undefined =>
  (x.settled || (x.end !== null && x.end !== 'failed') ? undefined : { ...fresh(x.turn, attempt, x.asked), late: x.late + x.held.length, faults: x.faults })

/** The person sent a question, and this is the id its answer will have. `spare` is the turn that no limit takes away. */
export const ask = (t: Turns, id: string, spare?: string): Turns => (find(t, id) || t.past.includes(id) ? t : put(t, fresh(id, 0, true), spare))

/** One event, as `readEvent` gave it. `revision` is the kept one: a turn that opens against another is stale. */
export function hear(t: Turns, e: CanvasEvent, revision?: number, spare?: string): Taken {
  const none: readonly CanvasEvent[] = []
  if (e.project !== t.project || e.conversation !== t.conversation) {
    return { turns: t, how: 'refused', events: none, why: `an event of another ${e.project === t.project ? 'conversation' : 'project'}` }
  }
  if (t.past.includes(e.turn)) return { turns: t, how: 'late', events: none }
  let x = find(t, e.turn) ?? fresh(e.turn, e.attempt, false)
  const late = (): Taken => ({ turns: put(t, { ...x, late: x.late + 1 }, spare), how: 'late', events: none })
  const wrong = (why: string): Taken => ({ turns: put(t, fault(x, why), spare), how: 'fault', events: none, why })

  if (e.attempt < x.attempt) return late()
  if (e.attempt > x.attempt) {
    const again = over(x, e.attempt)
    if (!again) return late()
    x = again
  }
  const known = x.events[e.seq] ?? x.held.find((h) => h.seq === e.seq)
  if (known) return same(known, e) ? { turns: t, how: 'copy', events: none } : wrong(`two different events have the number ${e.seq}; the first stands`)
  if (!isLive(x)) return late()

  const size = x.size + JSON.stringify(e).length, was = x
  const tooLong = (): Taken =>
    ({ turns: put(t, shut(was, { end: 'failed', why: 'The answer is longer than this page takes.', lost: false }), spare), how: 'fault', events: none, why: 'the answer is too long' })
  if (size > LIMITS.size) return tooLong()
  if (e.seq > x.events.length) {
    if (x.held.length >= LIMITS.held) return wrong(`too many events wait for number ${x.events.length}; number ${e.seq} was left out`)
    const turns = put(t, { ...x, lost: false, why: null, size, held: [...x.held, e].sort((a, b) => a.seq - b.seq) }, spare)
    return sizeOf(turns) > LIMITS.all ? wrong(`there is no room to hold number ${e.seq}; it was left out`) : { turns, how: 'held', events: none }
  }
  if (e.type === 'open' && revision !== undefined && e.base !== revision) {
    return { turns: put(t, shut({ ...x, events: [e], size }, { end: 'stale', lost: false }), spare), how: 'stale', events: none, why: `written against revision ${e.base}, and revision ${revision} is kept` }
  }

  const now: CanvasEvent[] = [e], held = [...x.held]
  const last = () => now.at(-1) as CanvasEvent
  while (!['done', 'failed', 'cancelled'].includes(last().type) && held[0]?.seq === e.seq + now.length) now.push(held.shift() as CanvasEvent)
  const end = last()
  x = { ...x, size, lost: false, why: null, events: [...x.events, ...now], held }
  if (end.type === 'done') x = shut(x, { end: 'whole' })
  if (end.type === 'cancelled') x = shut(x, { end: 'cancelled' })
  if (end.type === 'failed') x = shut(x, { end: 'failed', why: end.why })
  // Those before it are over once it opens, so they are shut before room is made.
  const at = t.turns.findIndex((o) => o.turn === x.turn), older = (i: number) => e.type === 'open' && (at < 0 || i < at)
  const on = t.turns.map((o, i) => (!older(i) || o.settled ? o : shut(o, { settled: true, lost: false, end: o.end ?? 'replaced' })))
  const turns = put({ ...t, turns: on }, x, spare)
  if (sizeOf(turns) > LIMITS.all) return tooLong()
  return { turns, how: 'counted', events: now }
}

/**
 * What the transport says of an attempt. `cancelled` is the person's own cancel too, and holds at once,
 * whatever the provider sends after it and also if it never answers. `lost` settles nothing: what had
 * arrived stays, the next event counts and takes the loss back, and so does `back` where none is due.
 * News of an attempt that is over, or of a turn that has ended, changes nothing.
 */
export function told(t: Turns, news: News, spare?: string): Turns {
  const { turn, attempt, what } = news
  if (t.past.includes(turn)) return t
  let x = find(t, turn) ?? fresh(turn, attempt, false)
  if (attempt < x.attempt) return t
  if (attempt > x.attempt) {
    const again = over(x, attempt)
    if (!again) return t
    x = again
  }
  if (!isLive(x)) return t
  if (what === 'cancelled') {
    // Cancelled before it began, it does not take the place of one before it that is still arriving, then or later.
    const at = t.turns.findIndex((o) => o.turn === turn), settled = !x.events.length && t.turns.slice(0, at < 0 ? undefined : at).some(isLive)
    return put(t, shut(x, { end: 'cancelled', lost: false, settled }), spare)
  }
  const lost = what === 'lost', why = (news.what === 'lost' && news.why) || null
  return x.lost === lost && x.why === why ? t : put(t, { ...x, lost, why }, spare)
}

/** The person kept or discarded what it brought. One that was still arriving is cancelled by that. */
export function settle(t: Turns, id: string): Turns {
  const x = find(t, id)
  if (!x || x.settled) return t
  return put(t, shut(x, { settled: true, ...(x.end === null && !x.lost ? { end: 'cancelled' as const } : {}) }))
}

/** It was cancelled before it began, and one before it was still arriving then: a word is enough for it. */
export const isNote = (x: Turn): boolean => x.settled && x.end === 'cancelled' && !x.events.length
export const mayRetry = (x: Turn): boolean => x.attempt < HIGHEST && x.end !== 'whole' && stateOf(x) !== 'arriving'
/**
 * The person asks for an answer again. The transport asks for it with the turn's new `attempt`; events
 * of the one before are late from here on. The turn is the newest again.
 */
export function retry(t: Turns, id: string): Turns {
  const x = find(t, id)
  if (!x || !mayRetry(x)) return t
  const again: Turn = { ...fresh(id, x.attempt + 1, true), late: x.late + x.held.length, faults: x.faults }
  return { ...t, turns: [...t.turns.filter((o) => o !== x), again] }
}
