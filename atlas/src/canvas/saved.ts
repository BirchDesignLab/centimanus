// A design as text, and back. The text holds the whole design with its undo steps; revisions and what the
// person did to a piece are in it once each, however many steps have them.
//
// `load` takes a text whole or refuses it with why. It reads only what it knows, and then writes what it
// read again: if that is not the same data, something in the text was not understood, and it is refused.
// One thing is changed, and is not a repair: no answer is on its way to a page that was just opened, so a
// turn that was still arriving is one whose connection is lost, with what had arrived.
//
// A text is never longer than `LONGEST_SAVE`. What does not fit stays behind: the oldest undo steps, and only
// when there are none left, the oldest answers that ended. The text says how many steps that were, and `leftOut`
// says it before the page is left.

import { HIGHEST, isPieceId, KINDS, readBox, readEvent, readTexts } from './events.ts'
import type { CanvasEvent, Kind, Texts } from './events.ts'
import { BY_HAND, fieldsOf, MOST_BURIED, MOST_PIECES, MOST_REFUSED, MOST_STEPS, settledDesign, shorter } from './design.ts'
import type { Design, Field, Mine, Offer, Offered, Own, Piece, Revision, Steps, Touch, Value } from './design.ts'
import { stable } from './same.ts'
import { isLive, LIMITS } from './turns.ts'
import type { End, Turn } from './turns.ts'

const WHAT = 'centimanus canvas'
/** Characters of a saved design. */
export const LONGEST_SAVE = 3_000_000

function written(d: Design): unknown {
  const revisions = new Map<number, Revision>(), touches = new Map<string, number>(), table: Touch[] = []
  const mine = (m: Mine) => {
    revisions.set(m.kept.n, m.kept)
    const hand = [...m.hand].map(([id, t]) => {
      const text = stable(t)
      if (!touches.has(text)) touches.set(text, table.push(t) - 1)
      return [id, touches.get(text)]
    })
    return { kept: m.kept.n, closed: m.closed, hand }
  }
  const all = { mine: mine(d.mine), past: d.past.map(mine), next: d.next.map(mine) }
  return {
    what: WHAT, v: 2, ...all, touches: table, revisions: [...revisions.values()],
    turns: d.turns, offers: d.offers, clock: d.clock, offered: d.offered, made: d.made, last: d.last,
    ...(d.cut.undo || d.cut.redo ? { cut: d.cut } : {}),
  }
}

type Fitted = { of: Design; text: string; left: Steps }
/** The last one, since who saves a design also asks what was left out of it, and a large one takes a while. */
let last: Fitted | null = null
function fitted(d: Design): Fitted {
  if (last?.of === d) return last
  const all = settledDesign(d)
  let on = all, text = stable(written(on))
  while (text.length > LONGEST_SAVE) {
    const less = shorter(on)
    if (less === on) break
    on = less
    text = stable(written(on))
  }
  return last = { of: d, text, left: { undo: on.cut.undo - all.cut.undo, redo: on.cut.redo - all.cut.redo } }
}
/** The design as text. What is in the person's hand is saved as it has come to there. */
export const save = (d: Design): string => fitted(d).text
/** The steps that are here now and are not in the text `save` makes: they go with the page. */
export const leftOut = (d: Design): Steps => fitted(d).left

class Wrong extends Error {}
const wrong = (what: string): never => { throw new Wrong(what) }
type Fields = Record<string, unknown>
const record = (v: unknown, what: string): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Fields : wrong(`${what} is not an object`))
const list = <T>(v: unknown, what: string, read: (v: unknown, i: number) => T, most = Infinity): T[] =>
  (Array.isArray(v) && v.length <= most ? v.map(read) : wrong(`${what} is not a list, or is too long`))
const text = (v: unknown, what: string): string => (typeof v === 'string' ? v : wrong(`${what} is not a text`))
const flag = (v: unknown, what: string): boolean => (typeof v === 'boolean' ? v : wrong(`${what} is not yes or no`))
const upTo = (v: unknown, most: number, what: string): number =>
  (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= most ? v as number : wrong(`${what} is not a number that can be`))
function once<T>(all: T[], key: (v: T) => unknown, what: string): T[] {
  return new Set(all.map(key)).size === all.length ? all : wrong(`${what} is there twice`)
}
const some = <T extends string, V>(key: T, v: V | undefined): { [K in T]?: V } => (v === undefined ? {} : { [key]: v } as { [K in T]?: V })

function readPiece(v: unknown): Piece {
  const p = record(v, 'a piece'), id = p.id
  if (!isPieceId(id) || typeof p.kind !== 'string' || !Object.hasOwn(KINDS, p.kind)) return wrong('a piece has no name or kind')
  const kind = p.kind as Kind
  return { id, kind, ...some('ref', p.ref === undefined ? undefined : text(p.ref, 'a ref')), box: readBox(p.box), texts: readTexts(p.texts, kind) }
}
const FIELDS = new Set<string>(['box', 'text', 'label', 'covers', 'leads'])
const field = (s: string): Field => (FIELDS.has(s) ? s as Field : wrong('a field that is not known'))
function readValue(f: Field, v: unknown): Value {
  if (f === 'box') return readBox(v)
  return v === null ? null : (readTexts({ [f]: v }) as Texts)[f] ?? wrong('a value is not there')
}

function readTurn(v: unknown, project: string, conversation: string): Turn {
  const t = record(v, 'a turn'), turn = text(t.turn, 'a turn\'s id'), attempt = upTo(t.attempt, HIGHEST, 'an attempt')
  const read = (v: unknown): CanvasEvent => {
    const h = readEvent(v)
    if (!h.ok) return wrong(h.why)
    const e = h.event
    return e.project === project && e.conversation === conversation && e.turn === turn && e.attempt === attempt ? e : wrong('an event is of another turn')
  }
  const events = list(t.events, 'events', read), held = list(t.held, 'held events', read, LIMITS.held)
  if (events.some((e, i) => e.seq !== i) || held.some((e, i) => e.seq <= (held[i - 1]?.seq ?? events.length))) wrong('events are not in their order')
  const ENDS = ['failed', 'cancelled', 'whole', 'replaced', 'stale']
  const end = t.end === null ? null : ENDS.includes(t.end as string) ? t.end as End : wrong('a turn ended in a way that is not known')
  const last = events.at(-1)?.type, says = last === 'done' ? 'whole' : last === 'failed' || last === 'cancelled' ? last : null
  const out: Turn = {
    turn, attempt, events, held, end, why: t.why === null ? null : readTexts({ text: t.why }).text ?? null, lost: flag(t.lost, 'lost'), settled: flag(t.settled, 'settled'),
    asked: flag(t.asked, 'asked'), late: upTo(t.late, Number.MAX_SAFE_INTEGER, 'late'), faults: list(t.faults, 'faults', (v) => text(v, 'a fault'), LIMITS.said),
    size: upTo(t.size, LIMITS.size, 'a size'),
  }
  if ((says !== null && says !== end) || (end === 'whole' && says !== 'whole') || (end === 'failed' ? out.why === null : out.why !== null && !out.lost) ||
    (out.lost && end !== null) || (!isLive(out) && held.length > 0) || out.size < [...events, ...held].reduce((n, e) => n + JSON.stringify(e).length, 0)) wrong('a turn does not fit its events')
  return out
}

export type Loaded = { ok: true; design: Design } | { ok: false; why: string }

/** The design of a text that `save` wrote for this project. */
export function load(saved: string, project: string): Loaded {
  let data: unknown
  try { data = JSON.parse(saved) } catch { return { ok: false, why: 'This is not a saved design.' } }
  try {
    const s = record(data, 'the text')
    if (s.what !== WHAT) return { ok: false, why: 'This is not a saved design.' }
    if (s.v !== 2) return { ok: false, why: 'This design was saved by another version.' }
    const t = record(s.turns, 'turns'), conversation = text(t.conversation, 'the conversation')
    if (text(t.project, 'the project') !== project) return { ok: false, why: 'This design is of another project.' }
    const design = read(s, t, project, conversation)
    if (stable(written(design)) !== stable(data)) wrong('something in it is not known')
    const turns = design.turns.turns.map((x) => (isLive(x) ? { ...x, lost: true } : x))
    return { ok: true, design: { ...design, turns: { ...design.turns, turns } } }
  } catch (e) {
    return { ok: false, why: `This saved design is damaged: ${e instanceof Error ? e.message : 'it cannot be read'}.` }
  }
}

function read(s: Fields, t: Fields, project: string, conversation: string): Design {
  const most = Number.MAX_SAFE_INTEGER
  const clock = upTo(s.clock, most, 'the clock'), offered = upTo(s.offered, most, 'offers made'), made = upTo(s.made, most, 'pieces made'), last = upTo(s.last, most, 'the last revision')
  // A name by hand that is not used up yet would be given to a second piece.
  const own = <T extends { id: string }>(p: T): T => {
    const n = p.id.startsWith(BY_HAND) ? Number(p.id.slice(BY_HAND.length)) : 1
    return Number.isSafeInteger(n) && n >= 1 && (n <= made || !p.id.startsWith(BY_HAND)) ? p : wrong('a piece has a name that was never given')
  }
  const at = (v: unknown) => upTo(v, clock, 'a time')

  const past = once(list(t.past, 'turns that went', (v) => text(v, 'a turn\'s id'), LIMITS.past), (v) => v, 'a turn')
  const turns = once(list(t.turns, 'turns', (v) => readTurn(v, project, conversation), LIMITS.turns), (x) => x.turn, 'a turn')
  if (turns.reduce((n, x) => n + x.size, 0) > LIMITS.all) wrong('its answers are too long')
  if (turns.some((x) => past.includes(x.turn))) wrong('a turn is there twice')

  const revisions = once(list(s.revisions, 'revisions', (v): Revision => {
    const r = record(v, 'a revision')
    return { n: upTo(r.n, last, 'a revision\'s number'), pieces: once(list(r.pieces, 'pieces', (v) => own(readPiece(v)), MOST_PIECES), (p) => p.id, 'a piece') }
  }), (r) => r.n, 'a revision')

  const offers = once(list(s.offers, 'offers', (v): Offer => {
    const o = record(v, 'an offer')
    const pieces = (v: unknown) => once(list(v, 'pieces', (v): Offered => {
      const p = record(v, 'a piece'), stamps = Object.entries(record(p.at, 'times')).map(([f, n]) => [field(f), at(n)])
      return { ...own(readPiece(v)), at: Object.fromEntries(stamps), named: at(p.named), ...some('gone', p.gone === undefined ? undefined : at(p.gone)) }
    }), (p) => p.id, 'a piece')
    const no = upTo(o.no, offered, 'an offer\'s number'), root = upTo(o.root, no, 'an offer\'s number')
    return {
      no, root: root || wrong('an offer has no number'), turn: text(o.turn, 'a turn\'s id'), attempt: upTo(o.attempt, HIGHEST, 'an attempt'), base: upTo(o.base, last, 'a revision'),
      from: pieces(o.from), before: upTo(o.before, most, 'answers'), applied: flag(o.applied, 'applied'), pieces: pieces(o.pieces),
      refused: list(o.refused, 'refused events', (v) => text(v, 'why'), MOST_REFUSED),
    }
  }), (o) => o.no, 'an offer')
  if (offers.some((o, i) => o.no <= (offers[i - 1]?.no ?? 0))) wrong('offers are not in their order')

  const touches = list(s.touches, 'touches', (v): Touch => {
    const t = record(v, 'a touch'), yes = (v: unknown): true | undefined => (v === undefined ? undefined : v === true || wrong('a mark is not a mark'))
    const fields = Object.entries(record(t.fields, 'fields')).map(([f, v]): [Field, Own] => {
      const o = record(v, 'a field'), name = field(f), wants = o.wants === undefined ? undefined : { value: readValue(name, record(o.wants, 'a wish').value) }
      return [name, { value: readValue(name, o.value), at: at(o.at), ...some('pin', yes(o.pin)), ...some('wants', wants) }]
    })
    return {
      fields: Object.fromEntries(fields), ...some('pinned', yes(t.pinned)), ...some('removed', t.removed === undefined ? undefined : at(t.removed)),
      ...some('buried', yes(t.buried)), ...some('stays', t.stays === undefined ? undefined : at(t.stays)),
      ...some('piece', t.piece === undefined ? undefined : own(readPiece(t.piece))), ...some('made', yes(t.made)),
      ...some('wants', t.wants === undefined ? undefined : t.wants === 'gone' ? 'gone' as const : own(readPiece(t.wants))),
    }
  })
  const cut = (v: unknown): Steps => {
    const c = record(v, 'what was left out'), of = (n: unknown) => upTo(n, MOST_STEPS, 'a count of steps')
    return { undo: of(c.undo), redo: of(c.redo) }
  }
  const mine = (v: unknown): Mine => {
    const m = record(v, 'a step'), hand = new Map<string, Touch>(), kept = revisions.find((r) => r.n === m.kept) ?? wrong('a revision is missing')
    for (const pair of list(m.hand, 'the hand layer', (v) => list(v, 'a touch', (x) => x, 2))) {
      const [id, i] = pair, t = touches[i as number]
      if (!isPieceId(id) || !t || hand.has(id)) return wrong('a touch is of no piece')
      // What the person did to a piece has the piece, unless that is a kept one, and leaves it the text it cannot be without.
      const has = kept.pieces.find((p) => p.id === id), on = has ?? t.piece ?? wrong('a touch is of no piece')
      if (on.id !== id || (has && t.piece) || (t.made && has) || (typeof t.wants === 'object' && t.wants.id !== id) || (t.buried && t.removed === undefined)) wrong('a touch does not fit its piece')
      const [, first] = fieldsOf(on.kind)
      for (const [f, o] of Object.entries(t.fields)) if (!fieldsOf(on.kind).includes(f as Field) || (o.value === null && f === first)) wrong('a field does not fit its piece')
      hand.set(own({ id }).id, t)
    }
    if ([...hand.values()].filter((t) => t.buried).length > MOST_BURIED) wrong('too many removed pieces')
    return { kept, closed: upTo(m.closed, offered, 'an offer\'s number'), hand }
  }
  return {
    turns: { project, conversation, turns, past }, offers, clock, offered, made, last,
    mine: mine(s.mine), past: list(s.past, 'steps', mine, MOST_STEPS), next: list(s.next, 'steps', mine, MOST_STEPS),
    cut: s.cut === undefined ? { undo: 0, redo: 0 } : cut(s.cut), run: null, grip: null,
  }
}
