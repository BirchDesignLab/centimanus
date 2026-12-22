// The wire in words. Pure: the join of the wire's hands to the page's rows, what each thing says,
// the order, and what counts as waiting on the developer. No DOM, no network, no clock.

import type { Row, WireAnswer, WireAsk, WireClaim, WireHand, WireMessage, WireMore, WireRefusal, WireReply, WireStanding } from '../../server/src/types.ts'
import { stamp } from './time.ts'
import { stateOf } from './words.ts'

type Known = Extract<WireAnswer, { known: true }>

const MIN = 60_000
const DAY_MS = 24 * 60 * MIN
export const STALE_MS = 90_000
// Hands that hold nothing are listed when they are this few, and fold into one line when more.
export const FOLD_OVER = 5

const FINISHED = 'not heard: that session finished its turn, and hears when it next calls the wire'
const STANDING: Record<WireStanding, string> = { open: 'not heard', heard: 'heard', answered: 'answered', done: 'done', refused: 'refused', gone: 'left before hearing it' }

const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`

export function forHowLong(ms: number): string {
  const m = Math.floor(ms / MIN)
  if (m < 1) return 'under a minute'
  if (m < 90) return `${m} min`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h} h` : `${Math.floor(h / 24)} d`
}

// The wire when it is known and something on this machine has joined it.
export const wireIn = (answer: WireAnswer | null): Known | null => (answer && answer.known && answer.used ? answer : null)

// ---------- the address ----------

// A session's sheet, or the wire's, which can name an ask.
export const routeOf = (hash: string): string | null => /^#\/(wire\/\d+|[\w-]+)$/.exec(hash)?.[1] ?? null

export function wireRoute(selected: string | null): { ask: number | null } | null {
  const m = /^wire(?:\/(\d+))?$/.exec(selected ?? '')
  return m ? { ask: m[1] ? Number(m[1]) : null } : null
}

// The shape of the key `npm run wire -- pair` prints: 24 random bytes as base64url. Nothing else is
// kept as a key or sent as one.
export const KEY_SHAPE = /^[\w-]{32}$/

// Why what was pasted cannot be the key, or null when it has a key's shape.
export const notAKey = (pasted: string): string | null => (KEY_SHAPE.test(pasted.trim()) ? null : 'That is not a pairing key: paste the 32 characters that npm run wire -- pair printed.')

export const answerCommand = (ask: number): string => `npm run wire -- answer ${ask} "..."`

// ---------- the join ----------

// The hand's id after its first colon is the row's id, for both vendors.
export const rowIdOf = (hand: string): string | null => /^(?:claude|codex):(.+)$/.exec(hand)?.[1] ?? null

export function rowOfHand(hand: string, rows: readonly Row[]): Row | null {
  const id = rowIdOf(hand)
  return id === null ? null : (rows.find((r) => r.id === id) ?? null)
}

// A snoozed session is in "quiet" whatever it was doing: one stopped on a permission has not finished.
const finished = (row: Row | null): boolean => row !== null && (row.group === 'move' || row.group === 'recent' || row.group === 'quiet') && (row.kind === null || row.kind === 'turn_end')

// ---------- messages ----------

// Somebody still waits on it: a receiver has not heard it, or left before it did, or it is blocking
// and has no done or refused. The wire's own rule, which also orders what it sends.
export const unsettled = (m: WireMessage): boolean => m.to.some((t) => t.state === 'open' || t.state === 'gone' || (m.blocking && (t.state === 'heard' || t.state === 'answered')))

export function orderMessages(messages: readonly WireMessage[]): WireMessage[] {
  const rank = (m: WireMessage): number => (unsettled(m) ? (m.blocking ? 0 : 1) : 2)
  return [...messages].sort((a, b) => rank(a) - rank(b) || b.id - a.id)
}

// What one session still has open: what it sent that somebody waits on, and what was sent to it that
// it has not heard, or has to say done or refused to.
export function messagesOf(answer: Known, rowId: string): WireMessage[] {
  const mine = (hand: string): boolean => rowIdOf(hand) === rowId
  return orderMessages(
    answer.messages.filter((m) => (mine(m.from.hand) && unsettled(m)) || m.to.some((t) => mine(t.hand) && unsettled({ ...m, to: [t] }))),
  )
}

// Who a message is from. A command with no terminal is not shown to be the developer's.
export const sender = (m: Pick<WireMessage, 'from' | 'noTerminal'>): string => (m.noTerminal ? 'a command with no terminal' : m.from.hand === 'human:you' ? 'you' : m.from.handle)

export interface MessageWords {
  head: string
  standing: string
  // For a message to several: who has not heard it because their turn is over.
  whys: string[]
  // A blocking message to a session that finished its turn: it shows in warm and is not counted.
  warm: boolean
}

export function messageWords(m: WireMessage, rows: readonly Row[]): MessageWords {
  const only = m.to.length === 1 ? m.to[0] : undefined
  const stuck = m.to.filter((t) => t.state === 'open' && finished(rowOfHand(t.hand, rows)))
  const heard = m.to.filter((t) => t.state !== 'open' && t.state !== 'gone').length
  return {
    head: `${sender(m)} to ${only ? only.handle : m.said}`,
    standing: only ? (stuck.length ? FINISHED : STANDING[only.state]) : `heard by ${heard} of ${m.to.length}`,
    whys: only ? [] : stuck.map((t) => `${t.handle} ${FINISHED}`),
    warm: m.blocking && stuck.length > 0,
  }
}

const notHeardBy = (answer: Known, hand: string): number => answer.messages.filter((m) => m.to.some((t) => t.hand === hand && t.state === 'open')).length

// The blocking messages a hand still waits on: no done and no refused from some receiver.
function waitingOn(answer: Known, hand: string): { receivers: WireMessage['to']; since: number } | null {
  const mine = answer.messages.filter((m) => m.blocking && m.from.hand === hand && unsettled(m))
  if (!mine.length) return null
  const receivers = new Map(mine.flatMap((m) => m.to.filter((t) => t.state !== 'done' && t.state !== 'refused').map((t) => [t.hand, t] as const)))
  return { receivers: [...receivers.values()], since: Math.min(...mine.map((m) => m.at)) }
}

function waitsWords(answer: Known, hand: string, now: number): string | null {
  const on = waitingOn(answer, hand)
  if (!on) return null
  const who = on.receivers.length === 1 ? (on.receivers[0]?.handle ?? 'one session') : many(on.receivers.length, 'session')
  return `Waits for ${who}, ${forHowLong(now - on.since)}`
}

// ---------- the row's line ----------

export function rowNote(answer: WireAnswer | null, rowId: string, now: number): { waits: string | null; rest: string | null } | null {
  const a = wireIn(answer)
  const hand = a?.hands.find((h) => rowIdOf(h.hand) === rowId)
  if (!a || !hand) return null
  const unheard = notHeardBy(a, hand.hand)
  const waits = waitsWords(a, hand.hand, now)
  const rest = [hand.claims.length ? `Holds ${hand.claims.map((c) => c.show).join(', ')}` : '', unheard ? `${unheard} not heard` : ''].filter(Boolean).join(' · ')
  return waits || rest ? { waits, rest: rest || null } : null
}

// ---------- the hands ----------

export interface HandLine {
  hand: WireHand
  row: Row | null
  state: string
  waits: string | null
  // It has an open ask.
  asks: boolean
  // It holds, waits, is waited for or is working.
  first: boolean
}

export function joinHands(answer: Known, rows: readonly Row[], now = answer.at): HandLine[] {
  const wanted = new Set(answer.messages.filter((m) => m.blocking && unsettled(m)).flatMap((m) => m.to.filter((t) => t.state !== 'done' && t.state !== 'refused').map((t) => t.hand)))
  return answer.hands
    .map((hand) => {
      const row = rowOfHand(hand.hand, rows)
      const waits = waitsWords(answer, hand.hand, now)
      const asks = answer.asks.some((a) => a.hand === hand.hand)
      const working = row !== null && (row.group === 'working' || row.group === 'runs')
      const rank = waits || asks ? 0 : wanted.has(hand.hand) ? 1 : hand.claims.length ? 2 : working ? 3 : 4
      const line: HandLine = { hand, row, state: row ? stateOf(row) : 'no session row', waits, asks, first: rank < 4 }
      return { line, rank }
    })
    .sort((a, b) => a.rank - b.rank || a.line.hand.handle.localeCompare(b.line.hand.handle))
    .map((x) => x.line)
}

export function foldHands(lines: readonly HandLine[]): { shown: HandLine[]; rest: HandLine[] } {
  const idle = lines.filter((l) => !l.first)
  if (idle.length <= FOLD_OVER) return { shown: [...lines], rest: [] }
  return { shown: lines.filter((l) => l.first), rest: idle }
}

export const restWords = (n: number, shown: number): string => `${n}${shown ? ' more' : ''} here, holding nothing`

// Sessions mid-turn that have never called the wire: what they use, it does not know.
export function quietWords(answer: WireAnswer | null, rows: readonly Row[]): string | null {
  const a = wireIn(answer)
  if (!a) return null
  const joined = new Set(a.hands.map((h) => rowIdOf(h.hand)))
  const n = rows.filter((r) => (r.group === 'working' || r.group === 'runs') && !r.engine && !joined.has(r.id)).length
  return n ? `${many(n, 'working session has', 'working sessions have')} not used the wire` : null
}

// ---------- the sheet and the strip ----------

export function stripWords(answer: WireAnswer | null): string | null {
  if (!answer) return null
  if (!answer.known) return `Not known: ${answer.reason}`
  if (!answer.used) return null
  const unheard = answer.messages.filter((m) => m.to.some((t) => t.state === 'open' || t.state === 'gone')).length
  return [answer.hands.length ? `${answer.hands.length} here` : 'nobody here', answer.claims.length ? many(answer.claims.length, 'claim') : '', unheard ? `${unheard} not heard` : ''].filter(Boolean).join(' · ')
}

// The server keeps the last good answer while reads fail, so an old one says when it is from.
export function asOf(answer: WireAnswer | null, now: number): string | null {
  const a = wireIn(answer)
  return a && now - a.at > STALE_MS ? `as of ${stamp(a.at, now)}` : null
}

export interface ClaimGroups {
  claims: { claim: WireClaim; turned: WireRefusal[] }[]
  // Refusals whose claim no longer stands.
  earlier: WireRefusal[]
}

export function claimGroups(answer: Known): ClaimGroups {
  const claims = [...answer.claims]
    .sort((a, b) => a.show.localeCompare(b.show) || a.since - b.since)
    .map((claim) => ({ claim, turned: answer.refusals.filter((r) => r.claim === claim.id) }))
  const standing = new Set(answer.claims.map((c) => c.id))
  return { claims, earlier: answer.refusals.filter((r) => r.claim === null || !standing.has(r.claim)) }
}

export function turnedWords(r: WireRefusal, now: number): string {
  const times = r.times < 2 ? '' : r.times === 2 ? ', twice' : `, ${r.times} times`
  return `${r.handle}, ${forHowLong(now - r.at)} ago${times}`
}

export function replyWords(r: WireReply, now: number): string {
  const from = r.noTerminal ? ' from a command with no terminal at' : ''
  return `Answered${from} ${stamp(r.at, now)}, ${r.heard ? 'heard' : 'not heard yet'}`
}

export function leftOut(more: WireMore): string[] {
  return [
    more.messages ? many(more.messages, 'more message') : '',
    more.refusals ? many(more.refusals, 'more refusal') : '',
    more.asks ? many(more.asks, 'more ask') : '',
    more.answered ? many(more.answered, 'more answer') : '',
  ].filter(Boolean)
}

// ---------- what waits on the developer ----------

// An ask over a day old whose asker is gone is listed and not counted.
export function countingAsks(answer: WireAnswer | null, now: number): WireAsk[] {
  const a = wireIn(answer)
  if (!a) return []
  const once = new Map(a.asks.filter((x) => x.here || now - x.at <= DAY_MS).map((x) => [x.id, x]))
  return [...once.values()]
}

// What the tally says when nothing is counted. A wire that is not known may hold a question, so it is
// not said that all is calm.
export const calmWords = (answer: WireAnswer | null): string => (answer && !answer.known ? 'The wire could not be read.' : 'Nothing needs you.')

// The tally and the tab: rows stopped and unseen, and the asks, which only the developer can answer.
export function waiting(rows: readonly Row[], unseen: number, answer: WireAnswer | null, now: number): { stops: number; unseen: number } {
  const asks = countingAsks(answer, now).length
  return { stops: rows.filter((r) => r.group === 'needs' && !r.seen).length + asks, unseen: unseen + asks }
}

// The asks to raise an alert for: made since the page opened, and not told yet. `openedAt` is the
// server's time of the page's first fetch, so an answer that arrives late does not make an old ask new.
export const freshAsks = (asks: readonly WireAsk[], openedAt: number, told: ReadonlySet<number>): WireAsk[] => asks.filter((a) => a.at >= openedAt && !told.has(a.id))
