// One design, in three layers. Pure: every function takes a design and gives the next one, and one that
// changes nothing gives back what it got.
//
//   kept      The pieces at revision n. Only the person's own `keep` makes another.
//   offered   What the answers since then made of them so far. An answer builds on what is in sight as it
//             opens, kept or not, as the person and the model both saw it.
//   by hand   What the person changed: field by field, and what they pinned, removed or made.
//
// What is seen is the offered layer, or under Before the kept one, with the hand layer over it. The two
// sides never write into each other: an event changes only the turns and the offers, and an act of the
// person only `mine`. So nothing that arrives can lose a hand edit, and no undo can lose what arrived.
//
// What the person did to a piece belongs to that piece and not to its name: another answer, or the same one asked for
// again, may use the name for another thing. So the hand layer has the piece itself wherever that is not a kept one,
// and lies on an offered piece only when that is the same thing: of the same kind, and standing for the same.
//
// Each op that is applied has a number, and so has each hand edit. An op that came after the person's
// edit of the same field, and wants something else, is an open choice. It is worked out from the two
// layers each time and never stored, but for the choices that were still open at a `keep`.
//
// Before shows the kept layer, and a discard goes back to it in one step, however many answers there were
// since the last keep. A keep makes one revision of all of them.
//
// Undo goes through the person's acts alone. Undoing a keep shows what was there the moment before it:
// the earlier revision under its own number, and over it what was offered then, to be kept or put away
// again. An answer that has begun on the undone revision is put aside. It goes on arriving out of sight
// and is back with redo; once the person does something else instead, nothing leads to it any more. A
// revision number stands for one state of the pieces and is never given to another. Undoing a discard shows
// what was put away, with what arrived since on top of it: an answer that opens starts once from every place
// that undo and redo can lead to, and one of these is in sight.

import { COLUMNS, KINDS, LONGEST, readBox, readTexts, ROWS } from './events.ts'
import type { Box, CanvasEvent, Kind, Op, Texts } from './events.ts'
import { same } from './same.ts'
import * as order from './turns.ts'
import type { News, Taken, Turn, Turns, TurnState } from './turns.ts'

/** Pieces in one design; an event or an act that would make more is refused. */
export const MOST_PIECES = 40
/** Acts that can be undone. */
export const MOST_STEPS = 100
/** Removed pieces remembered after a keep, so that they do not come back unasked. */
export const MOST_BURIED = 100
/** Refused events kept in words for one offer. */
export const MOST_REFUSED = 20
/** No provider may put a piece of its own under a name that begins like this. */
export const BY_HAND = 'by-hand-'

export type Field = 'box' | keyof Texts
/** What a field holds. A text a piece can be without is null when it is not there. */
export type Value = Box | string | null
export type Piece = { id: string; kind: Kind; ref?: string; box: Box; texts: Texts }
export type Revision = { n: number; pieces: readonly Piece[] }

/** An offered piece, with the number of the last op that set each field, that named it, and that removed it. */
export type Offered = Piece & { at: Partial<Record<Field, number>>; named: number; gone?: number }
/**
 * What one answer makes of the pieces it started from.
 * from      Those pieces, for a retry: it starts where this did and not from what this left half done.
 * root      The number of the first offer since the kept pieces that it builds on, or its own; a retry has that of the
 *           offer it takes the place of. Putting that one away puts this away.
 * before    How many answers it builds on that changed something, and `applied`, whether it did itself.
 */
export type Offer = {
  no: number; root: number; turn: string; attempt: number; base: number
  from: readonly Offered[]; before: number; applied: boolean
  pieces: readonly Offered[]; refused: readonly string[]
}

/** A field the person set. `pin`: only by pinning the piece. `wants`: a choice about it that was open at a keep. */
export type Own = { value: Value; at: number; pin?: true; wants?: { value: Value } }
/**
 * What the person did to one piece.
 * piece     The piece as it was under their hand when they last did, unless it is a kept one.
 * made      It is theirs: by hand, or brought back by them. `piece` then has their own last words.
 * removed   They took it away.           buried   And have kept that since.
 * stays     They said it stays although the turn removed it.
 * wants     A choice about the whole piece that was open at a keep: that it goes, or that this one comes back.
 */
export type Touch = {
  fields: Partial<Record<Field, Own>>
  pinned?: true; removed?: number; buried?: true; stays?: number; piece?: Piece; made?: true; wants?: 'gone' | Piece
}
/** All that undo goes through. `closed`: offers up to this number were put away. */
export type Mine = { kept: Revision; hand: ReadonlyMap<string, Touch>; closed: number }
/** A field in the person's hand: what it held when they took it up, and `mine` as it was before. */
export type Grip = { id: string; field: Field; from: Value; was: Mine }

/** Steps that lead back and on. */
export type Steps = { undo: number; redo: number }

export type Design = {
  readonly turns: Turns
  readonly offers: readonly Offer[]
  /** Counts applied events, offers, pieces made by hand, and revisions. None is ever set back. */
  readonly clock: number
  readonly offered: number
  readonly made: number
  readonly last: number
  readonly mine: Mine
  readonly past: readonly Mine[]
  readonly next: readonly Mine[]
  /** Steps that would still be there, had they not been too much for a saved text. */
  readonly cut: Steps
  /** The field a run of keys is changing. */
  readonly run: string | null
  readonly grip: Grip | null
}

export type Choice = { id: string; field: Field | 'piece'; mine: Value | 'here' | 'gone'; theirs: Value | 'here' | 'gone'; piece: Piece }
export type Seen = Piece & {
  /** Not kept yet, and not made by hand. */
  fresh: boolean
  byHand: boolean
  /** Fields the person set, and fields the offer changed on a kept piece. */
  set: Field[]
  changed: Field[]
  /** What the newest answer did to it, whether or not an answer before it is kept. */
  latest: 'new' | 'changed' | null
  pinned: boolean
  choices: Choice[]
}

export const begin = (project: string, conversation: string): Design => ({
  turns: order.start(project, conversation), offers: [], clock: 0, offered: 0, made: 0, last: 0,
  mine: { kept: { n: 0, pieces: [] }, hand: new Map(), closed: 0 }, past: [], next: [], cut: { undo: 0, redo: 0 }, run: null, grip: null,
})

export const fieldsOf = (kind: Kind): Field[] => ['box', ...KINDS[kind]]
export const valueOf = (p: Piece, field: Field): Value => (field === 'box' ? p.box : p.texts[field] ?? null)
export function withValue(p: Piece, field: Field, value: Value): Piece {
  if (field === 'box') return { ...p, box: value as Box }
  const { [field]: _, ...texts } = p.texts
  return { ...p, texts: value === null ? texts : { ...texts, [field]: value as string } }
}
export const plain = ({ id, kind, ref, box, texts }: Piece): Piece => ({ id, kind, ...(ref === undefined ? {} : { ref }), box, texts })

// Looking.

/** The offer that is in sight: the newest on the kept revision that builds on nothing that was put away. */
export const offerOf = (d: Design, mine = d.mine): Offer | undefined =>
  d.offers.findLast((o) => o.base === mine.kept.n && o.root > mine.closed)
/** Every state of the person's that undo, redo or letting go leads to, the one they are in first. */
const reachable = (d: Design): Mine[] => [d.mine, ...d.past, ...d.next, ...(d.grip ? [d.grip.was] : [])]

const stillOffered = (p: Piece): Offered => ({ ...p, at: {}, named: 0 })
const isSame = (a: Piece, b: Pick<Piece, 'kind' | 'ref'>): boolean => a.kind === b.kind && a.ref === b.ref
/** What the person did to this piece. What they did to another thing that has its name is not that. */
function touchOn(m: Mine, p: Piece): Touch | undefined {
  const t = m.hand.get(p.id)
  return t?.piece && !isSame(t.piece, p) ? undefined : t
}
/**
 * The pieces the hand layer lies over, in their order. Those the person removed are among them. A piece they hold on
 * to stands in the place of another thing that the offer has under its name.
 */
function base(d: Design, before: boolean, offer = before ? undefined : offerOf(d)): Offered[] {
  const under: readonly Offered[] = offer?.pieces ?? d.mine.kept.pieces.map(stillOffered), { hand } = d.mine
  const out = under.map((p) => {
    const t = hand.get(p.id)
    return t?.piece && t.removed === undefined && !isSame(t.piece, p) ? stillOffered(t.piece) : p
  })
  const there = new Set(out.map((p) => p.id))
  for (const [id, t] of hand) if (t.piece && !t.buried && !there.has(id) && (t.made || !before)) out.push(stillOffered(t.piece))
  return out
}
/** What the conversation wants of a field the person set, if that is something else. */
function wish(p: Offered, field: Field, own: Own): { value: Value } | undefined {
  const w = (p.at[field] ?? 0) > own.at ? { value: valueOf(p, field) } : own.wants
  return w && !same(w.value, own.value) ? w : undefined
}
function overlay(p: Offered, t: Touch | undefined): Piece {
  let out = plain(p)
  if (t) for (const field of fieldsOf(p.kind)) {
    const own = t.fields[field]
    if (own) out = withValue(out, field, own.value)
  }
  return out
}
function choicesOf(p: Offered, t: Touch | undefined): Choice[] {
  if (!t) return []
  const piece = overlay(p, t), out: Choice[] = []
  if (t.removed !== undefined) return p.gone === undefined && p.named > t.removed ? [{ id: p.id, field: 'piece', mine: 'gone', theirs: 'here', piece }] : []
  if (p.gone !== undefined ? p.gone > (t.stays ?? -1) : t.wants === 'gone') return [{ id: p.id, field: 'piece', mine: 'here', theirs: 'gone', piece }]
  for (const field of fieldsOf(p.kind)) {
    const own = t.fields[field], w = own && wish(p, field, own)
    if (own && w) out.push({ id: p.id, field, mine: own.value, theirs: w.value, piece })
  }
  return out
}

/** The pieces as they are seen, back to front. `before`: without what is offered. */
export function see(d: Design, before = false): Seen[] {
  const kept = new Map(d.mine.kept.pieces.map((p) => [p.id, p])), out: Seen[] = []
  const offer = before ? undefined : offerOf(d), from = new Map(offer?.from.filter((p) => p.gone === undefined).map((p) => [p.id, p])), its = new Set<Piece>(offer?.pieces)
  for (const p of base(d, before)) {
    const t = touchOn(d.mine, p), was = kept.get(p.id), byHand = p.id.startsWith(BY_HAND)
    if (t?.removed !== undefined || (p.gone !== undefined && !t)) continue
    const mine = fieldsOf(p.kind).filter((f) => t?.fields[f]), start = from.get(p.id)
    const differs = (from: Piece) => fieldsOf(p.kind).filter((f) => !mine.includes(f) && !same(valueOf(p, f), valueOf(from, f)))
    out.push({
      ...overlay(p, t), byHand, fresh: !was && !byHand, pinned: t?.pinned === true, set: mine.filter((f) => !t?.fields[f]?.pin),
      changed: was ? differs(was) : [], latest: !its.has(p) || byHand ? null : !start ? 'new' : differs(start).length ? 'changed' : null,
      choices: before ? [] : choicesOf(p, t),
    })
  }
  return out
}
const seen = (d: Design, id: string): Seen | undefined => see(d).find((p) => p.id === id)

/** Every choice that is open, those about pieces the person removed too. */
export function choices(d: Design): Choice[] {
  const under = base(d, false), there = new Set(under.map((p) => p.id))
  const buried = [...d.mine.hand].flatMap(([id, t]): Choice[] =>
    (there.has(id) || typeof t.wants !== 'object' ? [] : [{ id, field: 'piece', mine: 'gone', theirs: 'here', piece: t.wants }]))
  return [...under.flatMap((p) => choicesOf(p, touchOn(d.mine, p))), ...buried]
}

/** Pieces of the offer that are not in sight, since the person holds on to another thing that has their name. */
export function hidden(d: Design): Piece[] {
  const held = new Map(base(d, false).map((p) => [p.id, p]))
  return (offerOf(d)?.pieces ?? []).filter((p) => p.gone === undefined && !isSame(held.get(p.id) ?? p, p)).map(plain)
}

/** Pieces the design has room for in all: what is offered or kept, made by hand, or held on to by the person. */
const count = (d: Design, offer = offerOf(d)): number => base(d, false, offer).filter((p) => p.gone === undefined || touchOn(d.mine, p)).length

// Hearing. Nothing here touches `mine`.

export type Heard = { design: Design; how: Taken['how']; why?: string }

/** One event, as `readEvent` gave it. `why` says what was left out, and that it was does not stop what follows. */
export function hear(d: Design, e: CanvasEvent): Heard {
  const t = order.hear(d.turns, e, d.mine.kept.n, offerOf(d)?.turn)
  let design = t.turns === d.turns ? d : { ...d, turns: t.turns }, why = t.why
  for (const e of t.events) {
    if (e.type === 'open') design = opened(design, e.turn, e.attempt, e.base)
    if (e.type === 'propose') {
      const p = proposed(design, e.turn, e.attempt, e.seq, e.ops)
      design = p.design
      why ??= p.why
    }
  }
  return { design, how: t.how, ...(why === undefined ? {} : { why }) }
}

/**
 * A new offer, on what is in sight, or on where the turn itself had started if it is started over. It is made once
 * for each different start that the person's undo and redo lead to. What it takes the place of goes. A piece that was
 * taken away goes too, unless the person touched it or it is kept.
 */
function opened(d: Design, turn: string, attempt: number, base: number): Design {
  const all = reachable(d), starts = new Map<number, { from: Offer['from']; before: number }>()
  for (const m of all.filter((m) => m.kept.n === base)) {
    const on = offerOf(d, m), kept = new Set(m.kept.pieces.map((p) => p.id))
    const still = (from: Offer['from']) => from.filter((p) => p.gone === undefined || kept.has(p.id) || all.some((m) => m.hand.has(p.id) && touchOn(m, p)))
    if (!on) starts.set(Infinity, { from: m.kept.pieces.map(stillOffered), before: 0 })
    else starts.set(on.root, on.turn === turn ? on : { from: still(on.pieces), before: on.before + (on.applied ? 1 : 0) })
  }
  // The one that builds on most is last, so it is the one in sight wherever nothing of that was put away.
  const made = [...starts].sort(([a], [b]) => (a < b ? 1 : -1)).map(([root, { from, before }], i): Offer => {
    const no = d.offered + 1 + i
    return { no, root: root === Infinity ? no : root, turn, attempt, base, from, before, applied: false, pieces: from, refused: [] }
  })
  const shown = new Set(all.filter((m) => m.kept.n !== base).map((m) => offerOf(d, m)))
  return { ...d, offered: d.offered + made.length, offers: [...d.offers.filter((o) => shown.has(o)), ...made] }
}
/**
 * The same design with less behind it, for a text that is too long: without the oldest quarter of its undo steps,
 * then of what redo leads to, then without its oldest answer that ended. What is in sight stays, and so do the
 * open choices. The same one is given back when nothing is left to go.
 */
export function shorter(d: Design): Design {
  const turn = offerOf(d)?.turn, quarter = (n: number) => Math.ceil(n / 4)
  if (d.past.length || d.next.length) {
    const past = d.past.slice(quarter(d.past.length)), next = d.past.length ? d.next : d.next.slice(0, d.next.length - quarter(d.next.length))
    const cut = { undo: d.cut.undo + d.past.length - past.length, redo: d.cut.redo + d.next.length - next.length }
    const on = { ...d, past, next, cut }, shown = new Set(reachable(on).map((m) => offerOf(d, m))), last = d.offers.at(-1)
    return { ...on, offers: d.offers.filter((o) => shown.has(o) || o === last) }
  }
  const goes = d.turns.turns.find((t, i, { length }) => i < length - 1 && t.turn !== turn && !order.isLive(t))
  if (!goes) return d
  return { ...d, turns: { ...d.turns, turns: d.turns.turns.filter((t) => t !== goes), past: [...d.turns.past, goes.turn].slice(-order.LIMITS.past) } }
}

const isOf = (o: Offer, turn: string, attempt: number): boolean => o.turn === turn && o.attempt === attempt

/** The ops of one event on its turn's offers. `why` is why the one in sight could not take them. */
function proposed(d: Design, turn: string, attempt: number, seq: number, ops: readonly Op[]): { design: Design; why?: string } {
  const now = d.clock + 1, all = reachable(d)
  let why: string | undefined
  const offers = d.offers.map((offer) => {
    if (!isOf(offer, turn, attempt)) return offer
    const mine = all.find((m) => offerOf(d, m) === offer) ?? d.mine, r = applied({ ...d, mine }, offer, now, ops)
    if (typeof r !== 'string') return { ...offer, pieces: r, applied: true }
    if (mine === d.mine) why = r
    return { ...offer, refused: [...offer.refused, `Part ${seq} was left out: ${r}.`].slice(-MOST_REFUSED) }
  })
  return { design: { ...d, clock: now, offers }, ...(why === undefined ? {} : { why }) }
}

/** The pieces of an offer after some ops: all of these, or why not. */
function applied(d: Design, offer: Offer, now: number, ops: readonly Op[]): Offered[] | string {
  const pieces = [...offer.pieces]
  for (const op of ops) {
    const at = pieces.findIndex((p) => p.id === op.id), t = at < 0 ? d.mine.hand.get(op.id) : undefined, own = t?.piece
    // Where the offer has none of that name, it is the one the person did something to. One they took away does not
    // stand in the way of another thing, and one that is no more is there only to be put again.
    const theirs = own && (t.removed === undefined || (op.op === 'put' ? op.kind === own.kind && (op.ref ?? own.ref) === own.ref : !t.buried)) ? own : undefined
    const there = pieces[at] ?? (theirs && stillOffered(theirs))
    const put = (p: Offered) => { if (at < 0) pieces.push(p); else pieces[at] = p }
    if (op.op === 'put') {
      if (there && (there.kind !== op.kind || (op.ref !== undefined && op.ref !== there.ref))) return `“${op.id}” is there already and is another thing`
      if ((!there || t?.buried) && op.id.startsWith(BY_HAND)) return `“${op.id}” is a name for what the person makes`
      // On a piece that is there it sets what it names. One that was gone, or came with an answer that is over, starts anew.
      const on = there && there.gone === undefined && (at >= 0 || (t?.made && !t.buried)) ? there : undefined
      const ref = op.ref ?? there?.ref
      put({
        id: op.id, kind: op.kind, ...(ref === undefined ? {} : { ref }), box: op.box, texts: { ...on?.texts, ...op.texts },
        at: { ...on?.at, ...stamps(['box', ...Object.keys(op.texts)], now) }, named: now,
      })
      continue
    }
    if (!there || there.gone !== undefined) return `there is no piece “${op.id}”`
    if (op.op === 'remove') { put({ ...there, gone: now }); continue }
    const texts = Object.keys(op.texts ?? {}), odd = texts.find((f) => !(KINDS[there.kind] as readonly string[]).includes(f))
    if (odd) return `a ${there.kind} has no ${odd}`
    put({
      ...there, box: op.box ?? there.box, texts: { ...there.texts, ...op.texts }, named: now,
      at: { ...there.at, ...stamps([...(op.box ? ['box'] : []), ...texts], now) },
    })
  }
  const after = count(d, { ...offer, pieces })
  return after > MOST_PIECES && after > count(d, offer) ? `a design has at most ${MOST_PIECES} pieces` : pieces
}
const stamps = (fields: string[], at: number): Partial<Record<Field, number>> => Object.fromEntries(fields.map((f) => [f, at]))

const turned = (d: Design, turns: Turns): Design => (turns === d.turns ? d : { ...d, turns })
/** The person sent a question; its answer will come under this id. */
export const ask = (d: Design, turn: string): Design => turned(d, order.ask(d.turns, turn, offerOf(d)?.turn))
/** What the transport says of a turn, and the person's own cancel: see `told` in turns.ts. A `why` is held to what a failed event may say. */
export function told(d: Design, news: News): Design {
  const said = news.what === 'lost' && news.why !== undefined ? { ...news, why: reason(news.why) } : news
  return turned(d, order.told(d.turns, said, offerOf(d)?.turn))
}
const reason = (why: string): string => clean(clean(why).slice(0, LONGEST.text)).trim() || 'No reason was given.'
/** The person asks again. What had arrived stays in sight until the new answer opens. */
export const retry = (d: Design, turn: string): Design => turned(d, order.retry(d.turns, turn))

// The person's acts. Each is one step to undo.

/** Without what is in the hand. */
const free = (d: Design): Design => (d.grip ? { ...d, mine: d.grip.was, grip: null } : d)

function step(d: Design, from: Mine, mine: Mine, run: string | null = null, again = false): Design {
  const goesOn = again && run !== null && run === d.run, past = goesOn ? d.past : [...d.past, from].slice(-MOST_STEPS)
  // One that would by now be older than any that is kept is not missed.
  return { ...d, mine, past, next: [], cut: { undo: Math.min(d.cut.undo, MOST_STEPS - past.length), redo: 0 }, run, grip: null }
}
/** The hand layer with one piece's part changed. A part with nothing in it is none, and else it has the piece it lies on. */
function touch(d: Design, id: string, to: Touch | undefined, m = d.mine): Mine {
  const hand = new Map(m.hand), under = to?.made ? undefined : base({ ...d, mine: m }, false).find((p) => p.id === id)
  const { piece, ...rest } = to ?? { fields: {} }, is = under ? plain(under) : piece
  if (!Object.keys(rest.fields).length && Object.keys(rest).length < 2) hand.delete(id)
  else hand.set(id, { ...rest, ...(is && !m.kept.pieces.some((p) => p.id === id) ? { piece: is } : {}) })
  return { ...m, hand }
}
/** What there is of the person's on a piece in sight, to go on from. */
const partOf = (d: Design, p: Piece): Touch => touchOn(d.mine, p) ?? { fields: {} }
const without = <T extends object, K extends keyof T>(o: T, ...keys: K[]): Omit<T, K> => {
  const out = { ...o }
  for (const k of keys) delete out[k]
  return out
}
/** What was wanted before stays an open choice when the person changes the field again. */
function own(d: Design, p: Piece, field: Field, value: Value, m = d.mine): Mine {
  const t = touchOn(m, p) ?? { fields: {} }, was = t.fields[field], under = base(d, false).find((q) => q.id === p.id)
  const open = was && under && wish(under, field, was) !== undefined
  const now: Own = { value, at: open ? was.at : d.clock, ...(open && was.wants ? { wants: was.wants } : {}) }
  return touch(d, p.id, { ...t, fields: { ...t.fields, [field]: now } }, m)
}
/**
 * The same change going on: a drag, a typing or a run of keys that has come to another value. It is judged by where
 * it began and by what it ends as. Words that are for a moment the same as the answer's settle nothing.
 */
function further(d: Design, p: Piece, field: Field, value: Value): Mine {
  const t = touchOn(d.mine, p), has = t?.fields[field]
  return t && has ? touch(d, p.id, { ...t, fields: { ...t.fields, [field]: { ...without(has, 'pin'), value } } }) : own(d, p, field, value)
}

/** A value as the field may hold it, or why it may not. An empty text is none, where a piece can be without. */
export function fit(kind: Kind, field: Field, value: unknown): { ok: true; value: Value } | { ok: false; why: string } {
  try {
    if (field === 'box') return { ok: true, value: readBox(value) }
    if (!fieldsOf(kind).includes(field)) return { ok: false, why: `a ${kind} has no ${field}` }
    if ((value === null || (typeof value === 'string' && value.trim() === '')) && field !== KINDS[kind][0]) return { ok: true, value: null }
    return { ok: true, value: readTexts({ [field]: value })[field] ?? null }
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : 'not possible' }
  }
}

const fine = new Map<string, boolean>()
/** A text without what the contract takes for no text: control characters, and halves of a character. It is asked for each. */
export function clean(text: string): string {
  const is = (c: string): boolean => {
    let known = fine.get(c)
    if (known === undefined) fine.set(c, known = fit('text', 'text', 'a' + c).ok)
    return known
  }
  return [...text].filter(is).join('')
}

/** The person takes a field up, to drag it or to write in it. It is theirs from here, and is no step yet. */
export function grab(d: Design, id: string, field: Field): Design {
  const on = free(d), p = seen(on, id)
  if (!p || !fieldsOf(p.kind).includes(field)) return on
  const from = valueOf(p, field)
  return { ...on, run: null, grip: { id, field, from, was: on.mine }, mine: own(on, p, field, from) }
}
/** What is in the hand has come to this, as with each key: no step yet, but a save has it as one. */
export function hold(d: Design, value: Value): Design {
  const { grip } = d, p = grip && seen(d, grip.id), to = p && fit(p.kind, grip.field, value)
  return grip && p && to?.ok ? { ...d, mine: further(d, p, grip.field, to.value) } : d
}
/** They let it go: with a value, or as it was. A value that is no other gives the field back; one that is refused stays in the hand. */
export function letGo(d: Design, value?: Value): Design {
  const { grip } = d
  if (!grip) return d
  const p = seen(d, grip.id), to = p && value !== undefined ? fit(p.kind, grip.field, value) : undefined
  if (to?.ok === false) return d
  if (!p || !to || same(to.value, grip.from)) return free(d)
  // A text may be gone on with, and is one step with this.
  return step(d, grip.was, further(d, p, grip.field, to.value), grip.field === 'box' ? null : grip.id + ' ' + grip.field)
}
/** One field, at once. `again`: a key that goes on with the run before it, which stays one step. */
export function set(d: Design, id: string, field: Field, value: Value, again = false): Design {
  const on = free(d), p = seen(on, id), to = p && fit(p.kind, field, value)
  if (!p || !to?.ok || same(to.value, valueOf(p, field))) return on
  const run = id + ' ' + field
  return step(on, on.mine, again && run === on.run ? further(on, p, field, to.value) : own(on, p, field, to.value), run, again)
}

/** A pinned piece keeps all it has against the conversation. The person may still change it. */
export function pin(d: Design, id: string, to: boolean): Design {
  const on = free(d), p = seen(on, id)
  if (!p || p.pinned === to) return on
  const t = partOf(on, p)
  const fields: Touch['fields'] = {}
  for (const f of fieldsOf(p.kind)) {
    const has = t.fields[f]
    if (to) fields[f] = has ?? { value: valueOf(p, f), at: on.clock, pin: true }
    // A field that was only pinned goes back, unless a choice about it is open: then it is theirs until they choose.
    else if (has && (!has.pin || p.choices.some((c) => c.field === f))) fields[f] = without(has, 'pin')
  }
  return step(on, on.mine, touch(on, id, to ? { ...t, pinned: true, fields } : { ...without(t, 'pinned'), fields }))
}

/**
 * Takes a piece out of sight. If the answer has another thing under its name, that does not come up in its place by
 * itself: it is an open choice from here on, as if the answer had brought it just now.
 */
export function remove(d: Design, id: string): Design {
  const on = free(d), p = seen(on, id)
  if (!p) return on
  const other = offerOf(on)?.pieces.find((o) => o.id === id && hidden(on).some((h) => h.id === id))
  if (other) return step(on, on.mine, touch(on, id, { fields: {}, removed: other.named - 1 }, touch(on, id, undefined)))
  return step(on, on.mine, touch(on, id, { ...without(partOf(on, p), 'wants'), removed: on.clock }))
}

/** A piece of the person's own. Its name is `BY_HAND` and the design's `made`, which no other piece ever has. */
export function add(d: Design, kind: Kind, at: Box, texts: Texts): Design {
  const on = free(d), id = BY_HAND + (on.made + 1)
  let piece: Piece
  try { piece = { id, kind, box: readBox(at), texts: readTexts(texts, kind) } } catch { return on }
  if (count(on) >= MOST_PIECES) return on
  const fields = Object.fromEntries(fieldsOf(kind).map((f): [Field, Own] => [f, { value: valueOf(piece, f), at: on.clock }]))
  return step({ ...on, made: on.made + 1 }, on.mine, touch(on, id, { fields, piece, made: true }))
}

/** Settles one open choice. */
export function choose(d: Design, id: string, field: Field | 'piece', which: 'mine' | 'theirs'): Design {
  const on = free(d), c = choices(on).find((c) => c.id === id && c.field === field), t = on.mine.hand.get(id)
  if (!c || !t) return on
  const under = base(on, false).find((p) => p.id === id), now = on.clock, to = (t: Touch | undefined) => step(on, on.mine, touch(on, id, t))
  if (field === 'piece') {
    const rest = without(t, 'wants')
    if (c.mine === 'here') {
      if (which === 'mine') return to({ ...rest, stays: now })
      return to(under?.gone === undefined ? { ...rest, removed: now } : undefined)
    }
    if (which === 'mine') return to({ ...rest, removed: now })
    if (under) return to(t.buried ? undefined : without(rest, 'removed'))
    return to({ fields: {}, piece: c.piece, made: true })
  }
  const own = t.fields[field] as Own, { [field]: _, ...others } = t.fields, settled = without(own, 'wants')
  if (which === 'mine') return to({ ...t, fields: { ...t.fields, [field]: { ...settled, at: now } } })
  // Theirs is what the offer has, so the field goes back to it. Pinned, or left over from a keep, it is the person's to hold.
  // A piece of their own has their last words under it, for when the offer is put away.
  if (!t.pinned && under && (under.at[field] ?? 0) > own.at) return to({ ...t, fields: others, ...(t.made && t.piece ? { piece: withValue(t.piece, field, own.value) } : {}) })
  return to({ ...t, fields: { ...t.fields, [field]: { ...settled, value: c.theirs as Value, at: now } } })
}

/** Something is still on its way that a keep would leave behind. */
export function onItsWay(d: Design): boolean {
  const offer = offerOf(d)
  return d.turns.turns.some((t) => order.isLive(t) && !t.lost && (t.asked || t.events.length > 0) &&
    (!d.offers.some((o) => isOf(o, t.turn, t.attempt)) || offer?.turn === t.turn))
}
/**
 * What a keep would be now: of a `whole` answer, of what `arrived` before it broke off, of `mine` alone,
 * or null when there is nothing to keep or the answer is still arriving.
 */
export function canKeep(d: Design): 'whole' | 'arrived' | 'mine' | null {
  if (onItsWay(d) || see(d).length > MOST_PIECES || same(see(d).map(plain), d.mine.kept.pieces)) return null
  const offer = offerOf(d), t = offer && order.find(d.turns, offer.turn)
  return !offer ? 'mine' : t?.end === 'whole' ? 'whole' : 'arrived'
}
/** What is seen becomes the next revision. */
export function keep(d: Design): Design {
  const on = free(d)
  if (!canKeep(on)) return on
  const now = on.clock, open = choices(on), hand = new Map<string, Touch>(), pieces = see(on).map(plain), buried: [string, Touch][] = []
  const under = new Map(base(on, false).map((p) => [p.id, plain(p)])), stands = new Set(pieces.map((p) => p.id))
  for (const [id, t] of on.mine.hand) {
    const mine = open.filter((c) => c.id === id), whole = mine.find((c) => c.field === 'piece')
    if (t.removed !== undefined) {
      // Another thing is kept under its name. Or it was made by hand, and no answer may bring it back unasked, so it is
      // remembered only for a choice about it.
      const piece = t.piece ?? under.get(id)
      if (stands.has(id) || !piece || (!whole && id.startsWith(BY_HAND))) continue
      buried.push([id, t.buried && same(t.wants, whole?.piece) ? t : { fields: {}, removed: now, buried: true, piece, ...(whole ? { wants: whole.piece } : {}) }])
      continue
    }
    const fields = Object.fromEntries(Object.entries(t.fields).map(([f, own]) => {
      const c = mine.find((c) => c.field === f)
      return [f, { ...without(own, 'wants'), at: now, ...(c ? { wants: { value: c.theirs as Value } } : {}) }]
    }))
    if (Object.keys(fields).length || whole) hand.set(id, { fields, ...(t.pinned ? { pinned: true } : {}), ...(whole ? { wants: 'gone' as const } : {}) })
  }
  for (const [id, t] of buried.slice(-MOST_BURIED)) hand.set(id, t)
  const offer = offerOf(on), n = on.last + 1
  return step({ ...on, last: n, turns: offer ? order.settle(on.turns, offer.turn) : on.turns }, on.mine, { ...on.mine, kept: { n, pieces }, hand })
}

/** Whether there is anything of the conversation's to put away. */
export const canDiscard = (d: Design): boolean =>
  offerOf(d) !== undefined && (choices(d).length > 0 || !same(see(d).map(plain), see(d, true).map(plain)))
/** How many offered pieces the person has changed: a discard takes them, and those changes with them. */
export const yoursIn = (d: Design): number =>
  (offerOf(d) ? see(d).filter((p) => p.fresh && p.set.length > 0 && !partOf(d, p).made).length : 0)
/** Puts away what is offered, of every answer since the last keep, and what the person did to pieces that only the offer has. */
export function discard(d: Design): Design {
  const on = free(d), offer = offerOf(on)
  if (!offer || !canDiscard(on)) return on
  const kept = new Set(on.mine.kept.pieces.map((p) => p.id))
  const hand = new Map([...on.mine.hand].filter(([id, t]) => kept.has(id) || t.made || t.buried))
  return step({ ...on, turns: order.settle(on.turns, offer.turn) }, on.mine, { ...on.mine, hand, closed: on.offered })
}

export const canUndo = (d: Design): boolean => d.past.length > 0
export function undo(d: Design): Design {
  const on = free(d), mine = on.past.at(-1)
  return mine ? { ...on, mine, past: on.past.slice(0, -1), next: [on.mine, ...on.next], run: null } : on
}
function forward(d: Design): Design | undefined {
  const [mine, ...next] = d.next, to = mine && { ...d, mine, next, past: [...d.past, d.mine], run: null }
  // What arrived since may have taken the room that a piece made by hand had.
  return to && count(to) <= MOST_PIECES ? to : undefined
}
export const canRedo = (d: Design): boolean => forward(free(d)) !== undefined
export const redo = (d: Design): Design => forward(free(d)) ?? free(d)

// Saying.

/**
 * Where the conversation stands: about the turn something may still come of, or else its newest, but for a stale one
 * behind a turn that still stands. `settled`: what it brought was kept or put away. `aside`: it was written for
 * another revision than the one that is kept now.
 */
export type Standing = {
  turn?: Turn; state: TurnState | 'none' | 'settled' | 'aside'
  /** A turn came that was written against another revision, and nothing of it was used. */
  stale: boolean
  /** A newer question was cancelled before its answer began, while this one was still arriving. */
  unbegun: boolean
  /** What it brought was put away, and not kept. */
  away: boolean
  /** What leads back to an answer that is aside or away, and in how many steps, or null when nothing does any more. */
  back: { by: 'undo' | 'redo'; steps: number } | null
  /** Answers since the last keep that changed something and are in sight. A discard puts away all of them. */
  answers: number
  late: number
  /** Events of the offer in sight that could not be applied, and numbers that came twice with different events. */
  refused: readonly string[]; faults: readonly string[]
  canCancel: boolean; canRetry: boolean
}
export function standing(d: Design): Standing {
  const { turns } = d.turns, offer = offerOf(d), newest = turns.findLast((t) => !order.isNote(t)) ?? turns.at(-1)
  const turn = turns.findLast(order.isLive) ?? (newest?.end === 'stale' ? turns.findLast((t) => t.end !== 'stale' && (order.isLive(t) || t.turn === offer?.turn)) ?? newest : newest)
  if (!turn) return { state: 'none', stale: false, unbegun: false, away: false, back: null, answers: 0, late: 0, refused: [], faults: [], canCancel: false, canRetry: false }
  const its = d.offers.filter((o) => isOf(o, turn.turn, turn.attempt)), inSight = offer !== undefined && its.includes(offer)
  const aside = its.length > 0 && !turn.settled && its.every((o) => o.base !== d.mine.kept.n)
  const away = turn.settled && !inSight && its.some((o) => o.base === d.mine.kept.n)
  const back = aside || away ? wayBack(d, its) : null, after = turns.slice(turns.indexOf(turn) + 1)
  const state = aside ? 'aside' : turn.settled && !inSight ? 'settled' : order.stateOf(turn)
  return {
    turn, state, away, back, stale: after.some((t) => t.end === 'stale'), unbegun: after.some(order.isNote), answers: offer ? offer.before + (offer.applied ? 1 : 0) : 0,
    late: turn.late, refused: inSight ? offer.refused : [], faults: turn.faults,
    canCancel: order.isLive(turn) && !aside, canRetry: state !== 'settled' && back === null && order.mayRetry(turn),
  }
}
/** The nearer of undo and redo that brings one of these offers in sight. */
function wayBack(d: Design, its: readonly Offer[]): Standing['back'] {
  const steps = (go: (d: Design) => Design | undefined): number => {
    for (let at = go(free(d)), n = 1; at; at = go(at), n++) if (its.some((o) => o === offerOf(at as Design))) return n
    return Infinity
  }
  const redo = steps(forward), back = steps((d) => (canUndo(d) ? undo(d) : undefined))
  return Math.min(redo, back) === Infinity ? null : redo <= back ? { by: 'redo', steps: redo } : { by: 'undo', steps: back }
}

/** What an adapter may tell a model of the design: data only, and the same text for the same design. */
export type Brief = {
  v: 1; project: string; revision: number; columns: number; rows: number
  /** As they are seen, back to front, which is what the next answer builds on. `offered`: not kept yet. */
  pieces: (Piece & { set: Field[]; pinned: boolean; offered: boolean })[]
  /** Pieces the person took away and has not asked back. */
  removed: string[]
  choices: Omit<Choice, 'piece'>[]
}
export function brief(d: Design): Brief {
  const on = free(d), there = new Set(see(on).map((p) => p.id))
  return {
    v: 1, project: on.turns.project, revision: on.mine.kept.n, columns: COLUMNS, rows: ROWS,
    pieces: see(on).map((p) => ({ ...plain(p), set: p.set, pinned: p.pinned, offered: p.fresh })),
    removed: [...on.mine.hand].filter(([id, t]) => t.removed !== undefined && !there.has(id)).map(([id]) => id).sort(),
    choices: choices(on).map(({ id, field, mine, theirs }) => ({ id, field, mine, theirs })),
  }
}

/** The design as `save` writes it: with nothing in the hand. What it had come to there is let go. */
export function settledDesign(d: Design): Design {
  const p = d.grip && seen(d, d.grip.id)
  return { ...(d.grip && p ? letGo(d, valueOf(p, d.grip.field)) : free(d)), run: null }
}
