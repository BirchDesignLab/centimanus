// What a conversation may say to a canvas, version 1. Pure, and it imports nothing, so a page, a
// server and an offline provider read the same rules.
//
// A turn is one question and its answer. Its events are numbered from 0 with no gap, and they count in
// the order of their numbers, whatever order they came in. A retry is the same turn with a higher
// `attempt`, from 0 again. What an answer proposes is data: pieces of known kinds with plain text in
// them. Nothing here names a file, an address or a command, and no piece makes anything happen.

export const VERSION = 1

/** A design is laid out on a frame of whole cells, so that a place means the same at every size. */
export const COLUMNS = 24
export const ROWS = 16

export type Box = { x: number; y: number; w: number; h: number }

/** The kinds of piece, and the texts each one has. The first is the one a piece cannot be without. */
export const KINDS = {
  heading: ['text'],
  text: ['text'],
  result: ['label', 'text', 'covers'],
  evidence: ['label', 'text', 'covers'],
  action: ['text', 'leads'],
} as const
export type Kind = keyof typeof KINDS

/** Where an action would lead in the finished screen. On the canvas it is a picture of one. */
export const LEADS = ['saved place', 'whole project', 'evidence'] as const

/** `covers` is the revision a result or its evidence is about, as a person reads it. */
export type Texts = { text?: string; label?: string; covers?: string; leads?: string }

/**
 * `id` is the piece's name for as long as the design lives: a later turn that means the same piece uses it.
 * `ref` is the key (`keyOf`) of the thing a result or its evidence stands for. It never changes: another thing is
 * another piece.
 */
export type Op =
  | { op: 'put'; id: string; kind: Kind; box: Box; ref?: string; texts: Texts }
  | { op: 'set'; id: string; box?: Box; texts?: Texts }
  | { op: 'remove'; id: string }

type Head = { v: 1; project: string; conversation: string; turn: string; attempt: number; seq: number }

/**
 * open     Always number 0. `subject` is what was selected, `base` the kept revision of the design the answer is written against.
 * say      More of the reply's text.
 * propose  Changes to the design, in order, all of them or none.
 * done     The answer is whole. Its number says how many events there were.
 * failed   The provider gave up. A retry may follow.
 * cancelled  The person stopped it, and the provider says so.
 */
export type CanvasEvent = Head & (
  | { type: 'open'; subject: string; base: number }
  | { type: 'say'; text: string }
  | { type: 'propose'; ops: Op[] }
  | { type: 'done' }
  | { type: 'failed'; why: string }
  | { type: 'cancelled' })

export type Heard = { ok: true; event: CanvasEvent } | { ok: false; why: string }

export const MOST_OPS = 40
export const LONGEST = { text: 600, say: 20_000, name: 200 }
/** The last `attempt` and the last `seq` there can be, so that counting on from one always gives a number. */
export const HIGHEST = 1_000_000

const PIECE = /^[a-z][a-z0-9-]{0,39}$/
export const isPieceId = (s: unknown): s is string => typeof s === 'string' && PIECE.test(s)

class Refused extends Error {}
const refuse = (why: string): never => { throw new Refused(why) }

type Fields = Record<string, unknown>
function record(v: unknown, what: string, allowed: readonly string[]): Fields {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return refuse(`${what} is not an object`)
  for (const key of Object.keys(v)) if (!allowed.includes(key)) refuse(`${what} has a field this version does not know`)
  return v as Fields
}
function whole(v: unknown, what: string): number {
  return Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : refuse(`${what} is not a whole number from 0`)
}
const counted = (v: unknown, what: string): number => (whole(v, what) > HIGHEST ? refuse(`${what} is higher than ${HIGHEST}`) : v as number)
// Not by a call that may throw: the page's bundler takes one whose value is not used away, and the check with it.
const isWhole = (s: string): boolean => !/\p{Surrogate}/u.test(s)
// Line ends and tabs are text. Other control characters, and halves of a character, are not.
function plain(v: unknown, what: string, most: number, empty = false): string {
  if (typeof v !== 'string' || !empty && v.trim() === '') return refuse(`${what} is not a text`)
  if (v.length > most) refuse(`${what} is longer than ${most} characters`)
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v) || !isWhole(v)) refuse(`${what} has a character that is not text`)
  return v
}

/** A box that lies wholly on the frame. */
export function readBox(v: unknown): Box {
  const b = record(v, 'box', ['x', 'y', 'w', 'h'])
  const box = { x: whole(b.x, 'x'), y: whole(b.y, 'y'), w: whole(b.w, 'w'), h: whole(b.h, 'h') }
  if (box.w < 1 || box.h < 1 || box.x + box.w > COLUMNS || box.y + box.h > ROWS) refuse('a box is not on the frame')
  return box
}

export function readTexts(v: unknown, kind?: Kind): Texts {
  const known = kind ? KINDS[kind] : ['text', 'label', 'covers', 'leads']
  const t = record(v, 'texts', known), out: Texts = {}
  for (const key of Object.keys(t) as (keyof Texts)[]) {
    const value = plain(t[key], key, LONGEST.text)
    if (key === 'leads' && !(LEADS as readonly string[]).includes(value)) refuse('an action leads somewhere this version does not know')
    out[key] = value
  }
  if (kind && out[KINDS[kind][0]] === undefined) refuse(`a ${kind} has no ${KINDS[kind][0]}`)
  return out
}

function readOp(v: unknown): Op {
  const op = (v as Fields | null)?.op
  if (op === 'put') {
    const p = record(v, 'put', ['op', 'id', 'kind', 'box', 'ref', 'texts'])
    if (typeof p.kind !== 'string' || !Object.hasOwn(KINDS, p.kind)) return refuse('a piece is of a kind this version does not know')
    const kind = p.kind as Kind
    if (p.ref !== undefined && kind !== 'result' && kind !== 'evidence') refuse(`a ${kind} stands for no result`)
    return {
      op, id: pieceId(p.id), kind, box: readBox(p.box), texts: readTexts(p.texts, kind),
      ...(p.ref === undefined ? {} : { ref: plain(p.ref, 'ref', 2000) }),
    }
  }
  if (op === 'set') {
    const s = record(v, 'set', ['op', 'id', 'box', 'texts'])
    if (s.box === undefined && s.texts === undefined) refuse('a set changes nothing')
    return {
      op, id: pieceId(s.id), ...(s.box === undefined ? {} : { box: readBox(s.box) }),
      ...(s.texts === undefined ? {} : { texts: readTexts(s.texts) }),
    }
  }
  if (op === 'remove') return { op, id: pieceId(record(v, 'remove', ['op', 'id']).id) }
  return refuse('an operation this version does not know')
}
const pieceId = (v: unknown): string => isPieceId(v) ? v : refuse('a piece has no usable id')

const HEAD = ['v', 'project', 'conversation', 'turn', 'attempt', 'seq', 'type']

/** One event from outside, or why it is refused. An event is taken whole or not at all. Never throws. */
export function readEvent(v: unknown): Heard {
  try {
    const type = (v as Fields | null)?.type
    const own = type === 'open' ? ['subject', 'base'] : type === 'say' ? ['text'] : type === 'propose' ? ['ops']
      : type === 'failed' ? ['why'] : type === 'done' || type === 'cancelled' ? [] : refuse('an event this version does not know')
    const e = record(v, 'event', [...HEAD, ...own])
    if (e.v !== VERSION) refuse('an event of another version')
    const head: Head = {
      v: 1, project: plain(e.project, 'project', LONGEST.name), conversation: plain(e.conversation, 'conversation', LONGEST.name),
      turn: plain(e.turn, 'turn', LONGEST.name), attempt: counted(e.attempt, 'attempt'), seq: counted(e.seq, 'seq'),
    }
    if ((head.seq === 0) !== (type === 'open')) refuse('a turn opens with its number 0, and only then')
    switch (type) {
      case 'open': return { ok: true, event: { ...head, type, subject: plain(e.subject, 'subject', 2000), base: whole(e.base, 'base') } }
      case 'say': return { ok: true, event: { ...head, type, text: plain(e.text, 'text', LONGEST.say, true) } }
      case 'failed': return { ok: true, event: { ...head, type, why: plain(e.why, 'why', LONGEST.text) } }
      case 'propose': {
        if (!Array.isArray(e.ops) || !e.ops.length || e.ops.length > MOST_OPS) return refuse(`a proposal has 1 to ${MOST_OPS} operations`)
        return { ok: true, event: { ...head, type, ops: e.ops.map(readOp) } }
      }
      default: return { ok: true, event: { ...head, type: type as 'done' | 'cancelled' } }
    }
  } catch (e) {
    return { ok: false, why: e instanceof Refused ? e.message : 'an event that cannot be read' }
  }
}
