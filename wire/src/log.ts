// The log: one records list (project `machine`, kind `wire`, name `log`), one JSON event per entry,
// append only. The row's id is the order and its `at` the time. `fold` reads the whole log into the
// state of the wire and is pure: the same rows, the same answers from `live` and the same `now` give
// the same state. A row that is not an event this file knows is skipped, never an error.

import type { DatabaseSync } from 'node:sqlite'
import { add, entries } from '../../records/src/records.ts'

export const LOG = { project: 'machine', kind: 'wire', name: 'log' } as const

// A file a message points at, as it was when the message was written: its size and the start of its
// SHA-256, or why it has neither.
export type FileRef = { path: string; bytes: number; hash: string } | { path: string; why: string }
export type Reply = 'done' | 'refused'
// Who a notice is from: what the wire itself has to tell a hand. It is no hand's id, so a notice is
// nobody's sent message, and a server that does not know it never heads it as the developer's.
export const WIRE = 'wire:wire'

export type Event =
  | { t: 'claim'; hand: string; thing: string; show: string; why?: string; until?: number }
  // by: `developer` when forced; `lapsed` when another hand took a claim whose holder was gone.
  | { t: 'release'; hand: string; thing: string; by?: 'developer' | 'lapsed' }
  | { t: 'release'; hand: string; all: true; by?: 'developer' | 'lapsed' }
  | { t: 'refused'; hand: string; thing: string; show: string; by: string }
  // re: the message this one answers. state goes with it: what became of what was asked.
  // noTerminal: from a `human:` hand whose command had no terminal on both ends.
  | { t: 'say'; from: string; to: string[]; said: string; text: string; re?: number; state?: Reply; blocking?: true; files?: FileRef[]; noTerminal?: true }
  // Every say and answer to this hand at or below `upto` is heard, and those in `ids` above it: a
  // blocking message goes first, so an older one can still wait.
  | { t: 'heard'; hand: string; upto: number; ids?: number[] }
  | { t: 'ask'; hand: string; text: string; options?: string[] }
  | { t: 'answer'; ask: number; text: string; who?: string; noTerminal?: true }

export type LogRow = { id: number; at: number; body: string }

export type Claim = { id: number; at: number; hand: string; thing: string; show: string; why: string | null; until: number | null }
export type Mail =
  | { kind: 'say'; id: number; at: number; from: string; said: string; text: string; re?: number; state?: Reply; blocking?: true; files?: FileRef[]; noTerminal?: true }
  | { kind: 'answer'; id: number; at: number; ask: number; question: string; text: string; who: string | null; noTerminal?: true }
// A message a hand has been shown, and when it was first.
export type Heard = Mail & { heardAt: number }
export type Ask = { id: number; at: number; hand: string; text: string; options: string[] }
export type Answered = Ask & { answer: { id: number; at: number; text: string; who: string | null; noTerminal?: true } }
// A claim that was refused: `hand` asked for `thing` and `by` held what it clashes with.
export type Refused = { id: number; at: number; hand: string; thing: string; show: string; by: string }
// Where a sent message stands with one receiver. `gone`: it left before hearing it.
export type Standing = 'open' | 'heard' | 'answered' | Reply | 'gone'
// A say, and per receiver where it stands. `reply` is the id of that receiver's last reply.
export type Sent = { id: number; at: number; from: string; said: string; text: string; blocking: boolean; re: number | null; files: number; noTerminal?: true; to: { hand: string; state: Standing; reply: number | null }[] }

export type State = {
  // The claims that stand: not released, and the holder live or `until` still ahead.
  claims: Claim[]
  // Not released, and not standing. One comes back if its holder does, unless it is taken first.
  lapsed: Claim[]
  // Per hand, the says to it and the answers to its asks it has not been shown, and those it has.
  // Read with `inbox`: a hand id is what a row says it is.
  unheard: Record<string, Mail[]>
  heard: Record<string, Heard[]>
  sent: Sent[]
  asks: Ask[]
  answered: Answered[]
  // Oldest first. They change no claim.
  refusals: Refused[]
}

const text = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
const maybe = (v: unknown, is: (x: unknown) => boolean): boolean => v === undefined || is(v)
const nums = (v: unknown): boolean => Array.isArray(v) && v.every(num)
const reply = (v: unknown): boolean => v === 'done' || v === 'refused'
const fileRef = (v: unknown): boolean => {
  const f = v as { path?: unknown; bytes?: unknown; hash?: unknown; why?: unknown } | null
  return !!f && typeof f === 'object' && text(f.path) && (text(f.why) || (num(f.bytes) && text(f.hash)))
}
const fileRefs = (v: unknown): boolean => Array.isArray(v) && v.every(fileRef)

/** The event a row's body holds, or null. */
export function parseEvent(body: string): Event | null {
  let v: unknown
  try {
    v = JSON.parse(body)
  } catch {
    return null
  }
  if (!v || typeof v !== 'object') return null
  const e = v as Record<string, unknown>
  const ok = (): boolean => {
    switch (e.t) {
      case 'claim':
        return text(e.hand) && text(e.thing) && text(e.show) && maybe(e.why, text) && maybe(e.until, num)
      case 'release':
        return text(e.hand) && (e.all === true || text(e.thing))
      case 'refused':
        return text(e.hand) && text(e.thing) && text(e.show) && text(e.by)
      case 'say':
        return text(e.from) && texts(e.to) && text(e.said) && text(e.text) && maybe(e.re, num) && maybe(e.state, reply) && maybe(e.blocking, (b) => b === true) && maybe(e.files, fileRefs) && maybe(e.noTerminal, (n) => n === true)
      case 'heard':
        return text(e.hand) && num(e.upto) && maybe(e.ids, nums)
      case 'ask':
        return text(e.hand) && text(e.text) && maybe(e.options, texts)
      case 'answer':
        return num(e.ask) && text(e.text) && maybe(e.who, text) && maybe(e.noTerminal, (n) => n === true)
      default:
        return false
    }
  }
  return ok() ? (v as Event) : null
}

const later = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b))

/** What `box` holds for a hand: its own entry, never what every object has under a name. */
export const inbox = <T>(box: Record<string, T[]>, hand: string): T[] => (Object.hasOwn(box, hand) ? (box[hand] as T[]) : [])

export function fold(rows: readonly LogRow[], live: (hand: string) => boolean, now: number): State {
  let held: Claim[] = []
  // Per hand: the heard rows that raised its mark, and the ids named above it, each with its time.
  const marks = new Map<string, { upto: number; at: number }[]>()
  const beyond = new Map<string, Map<number, number>>()
  const mail: { to: string[]; mail: Mail }[] = []
  const says = new Map<number, { row: LogRow; e: Extract<Event, { t: 'say' }>; replies: Map<string, { id: number; state?: Reply }> }>()
  const asks = new Map<number, Ask & { answer?: Answered['answer'] }>()
  const refusals: Refused[] = []

  const apply = (row: LogRow): void => {
    const e = parseEvent(row.body)
    if (!e) return
    const { id, at } = row
    switch (e.t) {
      case 'claim': {
        const claim: Claim = { id, at, hand: e.hand, thing: e.thing, show: e.show, why: e.why ?? null, until: e.until ?? null }
        const i = held.findIndex((c) => c.hand === e.hand && c.thing === e.thing)
        const old = held[i]
        // A hand claiming what it has keeps its first id, so it keeps its place against a later
        // claim. One that had run out by then is a new claim.
        if (old && (old.until === null || old.until > at)) held[i] = { ...old, show: claim.show, why: claim.why ?? old.why, until: later(old.until, claim.until) }
        else {
          if (old) held.splice(i, 1)
          held.push(claim)
        }
        break
      }
      case 'release':
        held = held.filter((c) => !(c.hand === e.hand && (('all' in e && e.all === true) || ('thing' in e && c.thing === e.thing))))
        break
      case 'refused':
        refusals.push({ id, at, hand: e.hand, thing: e.thing, show: e.show, by: e.by })
        break
      case 'say': {
        const { re, state, blocking, files, noTerminal } = e
        // Only the new fields a row has: an old row folds as it did.
        const more = { ...(re === undefined ? {} : { re }), ...(state === undefined ? {} : { state }), ...(blocking ? { blocking } : {}), ...(files ? { files } : {}), ...(noTerminal ? { noTerminal } : {}) }
        mail.push({ to: e.to, mail: { kind: 'say', id, at, from: e.from, said: e.said, text: e.text, ...more } })
        says.set(id, { row, e, replies: new Map() })
        // A reply counts when it is from a hand the message was sent to. The last one is the reply,
        // and the last one with a state says the state: a plain one after it takes nothing back.
        const answers = re === undefined ? undefined : says.get(re)
        if (answers && answers.e.to.includes(e.from)) {
          const said = state ?? answers.replies.get(e.from)?.state
          answers.replies.set(e.from, { id, ...(said === undefined ? {} : { state: said }) })
        }
        break
      }
      case 'heard': {
        const raised = marks.get(e.hand) ?? []
        if (e.upto > (raised.at(-1)?.upto ?? 0)) raised.push({ upto: e.upto, at })
        marks.set(e.hand, raised)
        if (!e.ids) break
        const ids = beyond.get(e.hand) ?? new Map<number, number>()
        for (const n of e.ids) if (!ids.has(n)) ids.set(n, at)
        beyond.set(e.hand, ids)
        break
      }
      case 'ask':
        asks.set(id, { id, at, hand: e.hand, text: e.text, options: e.options ?? [] })
        break
      case 'answer': {
        const ask = asks.get(e.ask)
        if (!ask) break
        ask.answer = { id, at, text: e.text, who: e.who ?? null, ...(e.noTerminal ? { noTerminal: e.noTerminal } : {}) }
        mail.push({ to: [ask.hand], mail: { kind: 'answer', id, at, ask: ask.id, question: ask.text, text: e.text, who: e.who ?? null, ...(e.noTerminal ? { noTerminal: e.noTerminal } : {}) } })
        break
      }
    }
  }
  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    try {
      apply(row)
    } catch {
      // one row that cannot be folded must not stop every hand's wire: the log is never rewritten
    }
  }

  const asked = new Map<string, boolean>()
  const alive = (hand: string): boolean => {
    let is = asked.get(hand)
    if (is === undefined) asked.set(hand, (is = live(hand)))
    return is
  }
  const claims: Claim[] = []
  const lapsed: Claim[] = []
  for (const c of held) (alive(c.hand) || (c.until !== null && c.until > now) ? claims : lapsed).push(c)

  // When `hand` was first shown `id`, or null when it has not been.
  const heardAt = (hand: string, id: number): number | null => {
    const raised = marks.get(hand) ?? []
    let low = 0
    let high = raised.length
    while (low < high) {
      const middle = (low + high) >> 1
      if ((raised[middle]?.upto ?? 0) < id) low = middle + 1
      else high = middle
    }
    const byMark = raised[low]?.at
    const byName = beyond.get(hand)?.get(id)
    if (byMark === undefined) return byName ?? null
    return byName === undefined ? byMark : Math.min(byMark, byName)
  }

  const unheard = new Map<string, Mail[]>()
  const heard = new Map<string, Heard[]>()
  const into = <T>(box: Map<string, T[]>, hand: string, m: T): void => {
    const list = box.get(hand)
    if (list) list.push(m)
    else box.set(hand, [m])
  }
  for (const m of mail) {
    for (const hand of m.to) {
      const at = heardAt(hand, m.mail.id)
      if (at === null) into(unheard, hand, m.mail)
      else into(heard, hand, { ...m.mail, heardAt: at })
    }
  }

  // The developer is not a process that leaves: a message to a `human:` hand waits for the next command.
  const standing = (hand: string, id: number): Standing => (heardAt(hand, id) !== null ? 'heard' : hand.startsWith('human:') || alive(hand) ? 'open' : 'gone')
  const sent: Sent[] = [...says.values()].map(({ row, e, replies }) => ({
    id: row.id,
    at: row.at,
    from: e.from,
    said: e.said,
    text: e.text,
    ...(e.noTerminal ? { noTerminal: e.noTerminal } : {}),
    blocking: e.blocking === true,
    re: e.re ?? null,
    files: e.files?.length ?? 0,
    to: e.to.map((hand) => {
      const last = replies.get(hand)
      // Asked only when read: every operation folds the whole log, and to tell open from gone is to
      // read a hand's file.
      return {
        hand,
        get state(): Standing {
          return last ? (last.state ?? 'answered') : standing(hand, row.id)
        },
        reply: last?.id ?? null,
      }
    }),
  }))

  const open: Ask[] = []
  const answered: Answered[] = []
  for (const a of asks.values()) {
    if (a.answer) answered.push(a as Answered)
    else open.push(a)
  }
  // fromEntries makes an own entry of any name, `__proto__` too.
  return { claims, lapsed, unheard: Object.fromEntries(unheard), heard: Object.fromEntries(heard), sent, asks: open, answered, refusals }
}

/** Every row of the log, oldest first. Throws when the records file cannot be read. */
export function readRows(db: DatabaseSync): LogRow[] {
  return entries(db, LOG)
}

export type Appended = { ok: true; id: number } | { ok: false; refused: string }

/** Writes one event. A file that is busy or cannot be written is a refusal, never a throw. */
export function append(db: DatabaseSync, event: Event, now: number, wait?: number): Appended {
  try {
    const w = add(db, { ...LOG, body: JSON.stringify(event), now, ...(wait === undefined ? {} : { wait }) })
    return w.ok ? { ok: true, id: w.id } : { ok: false, refused: `the wire log could not be written: ${w.refused}` }
  } catch (e) {
    return { ok: false, refused: `the wire log could not be written: ${e instanceof Error ? e.message : String(e)}` }
  }
}
