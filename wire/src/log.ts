// The log: one records list (project `machine`, kind `wire`, name `log`), one JSON event per entry,
// append only. The row's id is the order and its `at` the time. `fold` reads the whole log into the
// state of the wire and is pure: the same rows, the same answers from `live` and the same `now` give
// the same state. A row that is not an event this file knows is skipped, never an error.

import type { DatabaseSync } from 'node:sqlite'
import { add, entries } from '../../records/src/records.ts'

export const LOG = { project: 'machine', kind: 'wire', name: 'log' } as const

export type Event =
  | { t: 'claim'; hand: string; thing: string; show: string; why?: string; until?: number }
  // by: `developer` when forced; `lapsed` when another hand took a claim whose holder was gone.
  | { t: 'release'; hand: string; thing: string; by?: 'developer' | 'lapsed' }
  | { t: 'release'; hand: string; all: true; by?: 'developer' | 'lapsed' }
  | { t: 'refused'; hand: string; thing: string; show: string; by: string }
  | { t: 'say'; from: string; to: string[]; said: string; text: string }
  | { t: 'heard'; hand: string; upto: number }
  | { t: 'ask'; hand: string; text: string; options?: string[] }
  | { t: 'answer'; ask: number; text: string; who?: string }

export type LogRow = { id: number; at: number; body: string }

export type Claim = { id: number; at: number; hand: string; thing: string; show: string; why: string | null; until: number | null }
export type Mail =
  | { kind: 'say'; id: number; at: number; from: string; said: string; text: string }
  | { kind: 'answer'; id: number; at: number; ask: number; question: string; text: string; who: string | null }
export type Ask = { id: number; at: number; hand: string; text: string; options: string[] }
export type Answered = Ask & { answer: { id: number; at: number; text: string; who: string | null } }

export type State = {
  // The claims that stand: not released, and the holder live or `until` still ahead.
  claims: Claim[]
  // Not released, and not standing. One comes back if its holder does, unless it is taken first.
  lapsed: Claim[]
  // Per hand, the says to it and the answers to its asks it has not been shown.
  unheard: Record<string, Mail[]>
  asks: Ask[]
  answered: Answered[]
}

const text = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
const maybe = (v: unknown, is: (x: unknown) => boolean): boolean => v === undefined || is(v)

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
        return text(e.from) && texts(e.to) && text(e.said) && text(e.text)
      case 'heard':
        return text(e.hand) && num(e.upto)
      case 'ask':
        return text(e.hand) && text(e.text) && maybe(e.options, texts)
      case 'answer':
        return num(e.ask) && text(e.text) && maybe(e.who, text)
      default:
        return false
    }
  }
  return ok() ? (v as Event) : null
}

const later = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b))

export function fold(rows: readonly LogRow[], live: (hand: string) => boolean, now: number): State {
  let held: Claim[] = []
  const heard = new Map<string, number>()
  const sent: { to: string[]; mail: Mail }[] = []
  const asks = new Map<number, Ask & { answer?: Answered['answer'] }>()

  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    const e = parseEvent(row.body)
    if (!e) continue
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
        held = held.filter((c) => !(c.hand === e.hand && ('all' in e || c.thing === e.thing)))
        break
      case 'say':
        sent.push({ to: e.to, mail: { kind: 'say', id, at, from: e.from, said: e.said, text: e.text } })
        break
      case 'heard':
        heard.set(e.hand, Math.max(e.upto, heard.get(e.hand) ?? 0))
        break
      case 'ask':
        asks.set(id, { id, at, hand: e.hand, text: e.text, options: e.options ?? [] })
        break
      case 'answer': {
        const ask = asks.get(e.ask)
        if (!ask) break
        ask.answer = { id, at, text: e.text, who: e.who ?? null }
        sent.push({ to: [ask.hand], mail: { kind: 'answer', id, at, ask: ask.id, question: ask.text, text: e.text, who: e.who ?? null } })
        break
      }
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

  const unheard: Record<string, Mail[]> = {}
  for (const s of sent) {
    for (const hand of s.to) {
      if (s.mail.id > (heard.get(hand) ?? 0)) (unheard[hand] ??= []).push(s.mail)
    }
  }

  const open: Ask[] = []
  const answered: Answered[] = []
  for (const a of asks.values()) {
    if (a.answer) answered.push(a as Answered)
    else open.push(a)
  }
  return { claims, lapsed, unheard, asks: open, answered }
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
