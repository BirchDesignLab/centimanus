// The exact text a provider is given for a message, and the design that may go with it. Pure.
//
// The design comes from a page, so it is read here field by field: each piece through the contract's own
// reader, the rest by its form, and what is not known is refused. What is read is written into the text in
// one order, so one design is always one text, and that text is what makes a message sent again the same.
//
// WHOSE WORDS. A provider has to see what the person typed apart from what is only on their screen. So all
// that is data stands on one line each, as JSON with no line end of any sort in it, before the one line
// that says "The person typed:". Whatever comes after that line is theirs.

import crypto from 'node:crypto'
import { COLUMNS, isPieceId, KINDS, readBox, readEvent, readTexts, ROWS } from '../../atlas/src/canvas/events.ts'
import type { Box, Kind, Texts } from '../../atlas/src/canvas/events.ts'
import type { State } from './lines.ts'

/** More than the canvas has of each: it has room for 40 pieces, and remembers 100 that were taken away. */
export const MOST_SHARED = { pieces: 80, removed: 200, choices: 400 }
/** The longest design that goes with a message, in characters as JSON. */
export const LONGEST_DESIGN = 240_000
/**
 * The longest text for one message, in characters, with the design and all earlier turns in it. More than the
 * longest design and the longest message come to, so it is earlier turns that can be too much, and hardly ever a
 * design (one full of line ends that JSON leaves alone). And little enough that a conversation just short of
 * taking no more still has room for one such text, at three bytes a character, and for an answer to it
 * (`MOST_BYTES` in `talk.ts`).
 */
export const LONGEST_SHARED = 300_000

const FIELDS = ['box', 'text', 'label', 'covers', 'leads']
type Value = Box | string | null
export type Shared = {
  pieces: { id: string; kind: Kind; ref?: string; box: Box; texts: Texts; set: string[]; pinned: boolean; offered: boolean }[]
  removed: string[]
  choices: { id: string; field: string; mine: Value; theirs: Value }[]
  picked: string | null
}

class Unfit extends Error {}
const unfit = (why: string): never => { throw new Unfit(why) }
type Fields = Record<string, unknown>
function record(v: unknown, what: string, known: readonly string[]): Fields {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return unfit(`${what} is not an object`)
  for (const k of Object.keys(v)) if (!known.includes(k)) unfit(`${what} has a field that is not known`)
  return v as Fields
}
function list(v: unknown, what: string, most: number): unknown[] {
  if (!Array.isArray(v)) return unfit(`${what} is not a list`)
  return v.length > most ? unfit(`${what} is longer than ${most}`) : v
}
const name = (v: unknown): string => (isPieceId(v) ? v : unfit('a piece has no usable id'))
const flag = (v: unknown, what: string): boolean => (typeof v === 'boolean' ? v : unfit(`"${what}" is not yes or no`))
/** In the order the fields stand in above, and not as they came. */
const inOrder = (t: Texts): Texts => Object.fromEntries(Object.entries(t).sort(([a], [b]) => FIELDS.indexOf(a) - FIELDS.indexOf(b)))

function piece(v: unknown): Shared['pieces'][number] {
  const { set, pinned, offered, ...own } = record(v, 'a piece', ['id', 'kind', 'ref', 'box', 'texts', 'set', 'pinned', 'offered'])
  const heard = readEvent({ v: 1, project: 'p', conversation: 'c', turn: 't', attempt: 0, seq: 1, type: 'propose', ops: [{ op: 'put', ...own }] })
  if (!heard.ok) return unfit(heard.why)
  const put = heard.event.type === 'propose' ? heard.event.ops[0] : undefined
  if (put?.op !== 'put') return unfit('a piece cannot be read')
  const hand = list(set, 'what was set by hand', FIELDS.length), can: readonly unknown[] = ['box', ...KINDS[put.kind]]
  if (!hand.every((f) => can.includes(f))) unfit(`a ${put.kind} has no field that was set by hand under that name`)
  return {
    id: put.id, kind: put.kind, ...(put.ref === undefined ? {} : { ref: put.ref }), box: put.box, texts: inOrder(put.texts),
    set: FIELDS.filter((f) => hand.includes(f)), pinned: flag(pinned, 'pinned'), offered: flag(offered, 'offered'),
  }
}

function choice(v: unknown): Shared['choices'][number] {
  const c = record(v, 'a choice', ['id', 'field', 'mine', 'theirs']), field = c.field
  if (typeof field !== 'string' || (field !== 'piece' && !FIELDS.includes(field))) return unfit('a choice is about a field that is not known')
  const value = (v: unknown): Value => {
    if (field === 'piece') return v === 'here' || v === 'gone' ? v : unfit('a choice about a piece is not that it is here or gone')
    if (field === 'box') return readBox(v)
    return v === null ? null : readTexts({ [field]: v })[field as keyof Texts] ?? null
  }
  return { id: name(c.id), field, mine: value(c.mine), theirs: value(c.theirs) }
}

/** The design a page sent with a message on revision `base` of `project`, or why it is refused. Never throws. */
export function readDesign(v: unknown, project: string, base: number): { ok: true; design: Shared } | { ok: false; why: string } {
  try {
    const d = record(v, 'it', ['brief', 'picked'])
    const b = record(d.brief, 'its brief', ['v', 'project', 'revision', 'columns', 'rows', 'pieces', 'removed', 'choices'])
    if (b.v !== 1 || b.columns !== COLUMNS || b.rows !== ROWS) unfit('it is of another version')
    if (b.project !== project) unfit('it is of another project')
    if (b.revision !== base) unfit('it is of another revision than the message')
    const pieces = list(b.pieces, 'the list of pieces', MOST_SHARED.pieces).map(piece)
    if (new Set(pieces.map((p) => p.id)).size !== pieces.length) unfit('a piece is there twice')
    const design: Shared = {
      pieces, removed: list(b.removed, 'the list of what was removed', MOST_SHARED.removed).map(name),
      choices: list(b.choices, 'the list of choices', MOST_SHARED.choices).map(choice), picked: d.picked === null ? null : name(d.picked),
    }
    return JSON.stringify(design).length > LONGEST_DESIGN ? { ok: false, why: `it is longer than ${LONGEST_DESIGN} characters` } : { ok: true, design }
  } catch (e) {
    return { ok: false, why: e instanceof Error && e.message ? e.message : 'it cannot be read' }
  }
}

// JSON leaves these three as they are, and a reader may take them for the end of a line.
const data = (v: unknown): string => JSON.stringify(v).replace(/[\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
// Nor does it write out what nobody sees or what turns a text around: other controls, what only formats, what is made to be ignored.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu
/** The same as `data`, with nothing in it that a person who reads it could miss. It is for words that came from elsewhere. */
const open = (v: unknown): string => data(v).replace(HIDDEN, (c) => c.split('').map((half) => `\\u${half.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''))
const DESIGN = 'The design as the person sees it, as data', TYPED = 'The person typed:'
const ABOUT = '"set" is what they changed by hand, "pinned" is what no answer may change, "offered" is not kept yet, "removed" is what they took away, "choices" is what they have not settled'

/** Turns before a message that its thread is not known to have: those that go along with it, as they are kept, and the names of those that do not. */
export type Earlier = { along: { turn: string; typed: string; by: string; answer: string; ended: string | null }[]; left: string[] }
const EARLIER = 'Earlier turns of this conversation that you may not have seen'
const TURN = '"typed" is what the person typed then, "answer" is what "by" said to it as far as it came, "ended" is how that ended, and what was proposed for the design is not repeated'
const ALONG = 'Earlier turn, as data: '
const earlierRows = ({ along, left }: Earlier): string[] => [
  ...(along.length ? [`${EARLIER}, a line each as data, oldest first (${TURN}): ${along.length}`, ...along.map((t) => ALONG + open(t))] : []),
  ...(left.length ? [`${EARLIER} and that are not included here: ${left.length}, as data: ${data(left)}`] : []),
]
/** Those turns out of a conversation. Of one that was tried again it is the last answer, which is the one that counts. */
export function earlierOf(s: State | null, unseen: readonly string[], included: readonly string[]): Earlier {
  const along = (s?.turns ?? []).filter((t) => included.includes(t.turn)).map(({ turn, text, provider, attempts }) => {
    const last = attempts.at(-1)!
    return { turn, typed: text, by: provider, answer: last.said, ended: last.end?.how ?? null }
  })
  return { along, left: unseen.filter((t) => !included.includes(t)) }
}

/** The exact text for a message. It is kept in the line of the message, so what was shared can be read back. */
export function sharedOf(m: { subject: string; label: string; base: number; text: string }, design?: Shared, earlier: Earlier = { along: [], left: [] }): string {
  const { picked, ...rest } = design ?? { picked: null }
  return [
    `Selected, as data: ${data({ label: m.label, key: m.subject })}`,
    `The revision of the design that is kept: ${m.base}`,
    ...(design ? [`${DESIGN} (${ABOUT}): ${data({ columns: COLUMNS, rows: ROWS, ...rest })}`, `Picked, as data: ${data(picked)}`] : []),
    ...earlierRows(earlier),
    '', TYPED, m.text,
  ].join('\n')
}

/**
 * A text that `sharedOf` made, with other earlier turns in it: what it would have made of these. All that is
 * ours stands before the first line that says the rest is typed, and each thing of it on a line of its own.
 */
export function retold(shared: string, earlier: Earlier): string {
  const at = Math.max(shared.indexOf(`\n\n${TYPED}\n`), 0)
  const rows = shared.slice(0, at).split('\n').filter((l) => !l.startsWith(EARLIER) && !l.startsWith(ALONG))
  return [...rows, ...earlierRows(earlier)].join('\n') + shared.slice(at)
}

/** What a text is known by: the sha-256 of its bytes. One byte more is another text. Nothing in one is half a character, so no two have the same bytes. */
export const digestOf = (shared: string): string => crypto.createHash('sha256').update(shared, 'utf8').digest('hex')

/** The design in a text that `sharedOf` made, as a provider can read it there, or null when none went along. */
export function designIn(shared: string): Omit<Shared, 'picked'> | null {
  // Our lines end where the first one stands that says the rest is typed. Before it nothing is anybody else's.
  const ours = shared.split(`\n${TYPED}\n`, 1)[0]!, line = ours.split('\n').find((l) => l.startsWith(DESIGN))
  return line === undefined ? null : JSON.parse(line.slice(line.indexOf('{'))) as Omit<Shared, 'picked'>
}
