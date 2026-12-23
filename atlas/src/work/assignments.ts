// Who said they have a step: the statements of kind `assignment`, and what a set of them comes to.
// Pure. What comes out is what somebody said, never proof that anything runs.
//
// A statement is one entry of the list `<program>/<step>`. It says one thing:
//
//   offer <request>       the work is offered to somebody. It is not theirs until they accept.
//   accept <request>      the one who says it has the work.
//   release <request>     the one who accepted gives it back.
//   void <record id>      that statement was a mistake. The file is append only, so without this one
//                         bad entry would hold a step for good. It counts for the sayer's own
//                         statement, or for one that cannot be read.
//
// Where it is read from. A program that writes through the records' own `add` puts it in the record's
// meta, as `assignment: { says, request, to?, branch?, worktree?, revision? }`, and the body is the
// words. The records' command line writes only its own meta (who, and the folder it was run in), so
// from there the first line of the body says the same: `accept r-1; branch: x; worktree: y`. Who says
// it is `meta.who` in both. The branch and worktree the command line keeps in meta are where the
// writer stood, not the work's, so they are never read as an assignment's.
//
// The set decides, not its order: a request id is one hand-over, from its offer to its release, and
// once it is released it is over whatever else is said of it. Taking the work again needs a new id.

import type { Row } from '../../../records/src/records.ts'
import { isRevision } from '../ids.ts'

export const ASSIGNMENT_KIND = 'assignment'

export type Place = { branch: string | null; worktree: string | null; revision: string | null }
export type Said =
  | ({ says: 'offer'; request: string; to: string } & Place)
  | ({ says: 'accept' | 'release'; request: string } & Place)
  | { says: 'void'; record: number }

// One entry of the list. `at` is when it was recorded, which may be after what it tells of. `words` is
// what is free text in it: the body, without the first line when that line is the statement.
export type Statement = { record: number; at: number; name: string; who: string | null; words: string; said: Said | { says: 'unreadable'; why: string } }

// ---------- reading one ----------

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const tidy = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim().replace(/\s+/g, ' ') : null)

const PLACE = ['branch', 'worktree', 'revision']
const TAKES: Record<string, string[]> = { offer: ['request', 'to', ...PLACE], accept: ['request', ...PLACE], release: ['request', ...PLACE], void: ['record'] }

function check(o: Obj): Said | string {
  const takes = typeof o.says === 'string' && Object.hasOwn(TAKES, o.says) ? TAKES[o.says] : undefined
  if (takes === undefined) return 'it says none of offer, accept, release and void'
  const odd = Object.keys(o).find((k) => k !== 'says' && !takes.includes(k))
  if (odd !== undefined) return `${String(o.says)} takes no "${odd}"`
  if (o.says === 'void') return typeof o.record === 'number' && Number.isInteger(o.record) && o.record > 0 ? { says: 'void', record: o.record } : 'a void names the id of a record'
  const request = tidy(o.request)
  if (request === null || /\s/.test(request)) return 'it names no request id, or one with a space in it'
  const bad = PLACE.find((k) => o[k] !== undefined && tidy(o[k]) === null)
  if (bad !== undefined) return `its ${bad} is not a text`
  const place = { branch: tidy(o.branch), worktree: tidy(o.worktree), revision: tidy(o.revision) }
  if (place.revision !== null && !isRevision(place.revision)) return 'its revision is not the full id of a commit'
  if (o.says !== 'offer') return { says: o.says as 'accept' | 'release', request, ...place }
  const to = tidy(o.to)
  return to === null ? 'an offer names who it is offered to' : { says: 'offer', request, to, ...place }
}

// `accept r-1; branch: x; worktree: y`, as the fields of a statement.
function fieldsOf(body: string): Obj | string {
  const [head = '', ...more] = (body.trim().split('\n')[0] ?? '').split(';').map((p) => p.trim())
  const m = /^(\S+)\s+(\S+)$/.exec(head)
  if (m === null) return 'its first line does not start with what is said and a request id'
  const o = Object.create(null) as Obj
  o.says = m[1]
  if (m[1] === 'void') o.record = Number(m[2])
  else o.request = m[2]
  for (const part of more) {
    if (part === '') continue
    const at = part.indexOf(':')
    const key = part.slice(0, Math.max(0, at)).trim()
    if (key === '' || Object.hasOwn(o, key)) return `"${part}" in its first line is not one new <key>: <value>`
    o[key] = part.slice(at + 1).trim()
  }
  return o
}

/** One record as a statement. What cannot be read is a statement too, and says why. */
export function statementOf(row: Pick<Row, 'id' | 'at' | 'name' | 'how' | 'body' | 'meta'>): Statement {
  const who = tidy(row.meta.who)
  const inMeta = Object.hasOwn(row.meta, 'assignment')
  const body = row.body.trim()
  const say = (said: Said | string): Statement => ({ record: row.id, at: row.at, name: row.name, who, words: inMeta || typeof said === 'string' ? body : body.split('\n').slice(1).join('\n').trim(), said: typeof said === 'string' ? { says: 'unreadable', why: said } : said })
  if (row.how !== 'add') return say(`it was written with ${row.how}, and an assignment is a list, written with add`)
  const fields = inMeta ? (isObj(row.meta.assignment) ? row.meta.assignment : 'its meta.assignment is not an object') : fieldsOf(row.body)
  if (typeof fields === 'string') return say(fields)
  const said = check(fields)
  return say(typeof said !== 'string' && who === null ? 'it does not say who says it' : said)
}

// ---------- what a set of them comes to ----------

type Common = { request: string; branch: string | null; worktree: string | null; records: number[]; at: number; words: string }
export type Holder = Common & { who: string; revisions: string[] }
export type Offer = Common & { to: string; by: string; revision: string | null }
// Something said that does not add up. Every one of them withholds.
export type Trouble = { text: string; records: number[] }

export type Ownership = {
  // Accepted and not released, by their own word.
  holders: Holder[]
  // Offered, and the one it was offered to has not accepted.
  offers: Offer[]
  trouble: Trouble[]
  // Every request id spoken of, and those everybody who accepted gave back.
  requests: string[]
  released: string[]
  // Records taken back by a void. A void that counts for nothing is in notes.
  voided: number[]
  notes: string[]
}

type Spoken = Exclude<Said, { says: 'void' }>
type Told<S = Spoken> = { record: number; at: number; who: string; words: string; said: S }

const numbers = (xs: number[]): number[] => [...new Set(xs)].sort((a, b) => a - b)
const ids = (xs: { record: number }[]): number[] => numbers(xs.map((x) => x.record))
const names = (xs: (string | null)[]): string[] => [...new Set(xs.filter((x) => x !== null))].sort()
const last = <T>(xs: T[]): T => xs[xs.length - 1] as T

// In groups of one key, the groups in the order of their keys.
function by<T>(xs: T[], key: (x: T) => string): T[][] {
  const groups = new Map<string, T[]>()
  for (const x of xs) groups.set(key(x), [...(groups.get(key(x)) ?? []), x])
  return [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, g]) => g)
}

function settleRequest(told: Told[], out: Ownership): void {
  const request = last(told).said.request
  out.requests.push(request)
  const offers = by(
    told.filter((s): s is Told<Extract<Said, { says: 'offer' }>> => s.said.says === 'offer'),
    (s) => JSON.stringify([s.said.to, s.who, s.said.branch, s.said.worktree, s.said.revision]),
  )
  const accepts = by(told.filter((s) => s.said.says === 'accept'), (s) => s.who)
  const releases = by(told.filter((s) => s.said.says === 'release'), (s) => s.who)
  const took = new Set(accepts.map((g) => last(g).who))
  const gaveBack = new Set(releases.map((g) => last(g).who))
  const offeredTo = names(offers.map((g) => last(g).said.to))

  // One id for two things: which of them a later word is about cannot be told, released or not.
  const branches = names(told.map((s) => s.said.branch))
  const worktrees = names(told.map((s) => s.said.worktree))
  const twice = [
    ...(offers.length > 1 ? [`${offers.length} different offers`] : []),
    ...(branches.length > 1 ? [`branches ${branches.join(' and ')}`] : []),
    ...(worktrees.length > 1 ? [`worktrees ${worktrees.join(' and ')}`] : []),
  ]
  if (twice.length > 0) out.trouble.push({ text: `request ${request} is used for two things: ${twice.join('; ')}`, records: ids(told) })

  for (const g of offers) {
    const o = last(g)
    if (!took.has(o.said.to)) out.offers.push({ to: o.said.to, by: o.who, request, branch: o.said.branch, worktree: o.said.worktree, revision: o.said.revision, records: ids(g), at: o.at, words: o.words })
  }
  for (const g of accepts) {
    const a = last(g)
    if (gaveBack.has(a.who)) continue
    const where = (own: (string | null)[], everybody: string[]): string | null => last(names(own)) ?? (everybody.length === 1 ? (everybody[0] as string) : null)
    out.holders.push({ who: a.who, request, branch: where(g.map((s) => s.said.branch), branches), worktree: where(g.map((s) => s.said.worktree), worktrees), revisions: names(g.map((s) => s.said.revision)), records: ids(g), at: a.at, words: a.words })
    if (offers.length === 0) out.trouble.push({ text: `${a.who} accepted request ${request}, and no offer of it is on record`, records: ids(g) })
    else if (!offeredTo.includes(a.who)) out.trouble.push({ text: `${a.who} accepted request ${request}, which was offered to ${offeredTo.join(' and ')}`, records: ids([...g, ...offers.flat()]) })
  }
  for (const g of releases) if (!took.has(last(g).who)) out.trouble.push({ text: `${last(g).who} released request ${request} and never accepted it`, records: ids(g) })
  if (accepts.length > 0 && accepts.every((g) => gaveBack.has(last(g).who))) out.released.push(request)
}

/** What the statements about one step come to. The same set gives the same answer in any order, and one given twice changes nothing. */
export function settle(statements: Statement[]): Ownership {
  const all = [...new Map(statements.map((s) => [s.record, s])).values()].sort((a, b) => a.record - b.record)
  const byId = new Map(all.map((s) => [s.record, s]))
  const out: Ownership = { holders: [], offers: [], trouble: [], requests: [], released: [], voided: [], notes: [] }

  const voided = new Set<number>()
  for (const s of all) {
    if (s.said.says !== 'void') continue
    const target = byId.get(s.said.record)
    if (target !== undefined && target.said.says !== 'void' && (target.said.says === 'unreadable' || target.who === s.who)) voided.add(target.record)
    else out.notes.push(`record ${s.record} voids record ${s.said.record}, ${target === undefined ? 'which is not a statement about this step' : target.said.says === 'void' ? 'which is itself a void' : `which only ${String(target.who)} may void`}: it counts for nothing`)
  }
  out.voided = numbers([...voided])

  const spoken: Told[] = []
  for (const s of all) {
    if (s.said.says === 'void' || voided.has(s.record)) continue
    if (s.said.says === 'unreadable') out.trouble.push({ text: `a statement${s.who === null ? '' : ` by ${s.who}`} cannot be read: ${s.said.why}`, records: [s.record] })
    else spoken.push({ record: s.record, at: s.at, who: s.who ?? '', words: s.words, said: s.said })
  }
  for (const told of by(spoken, (s) => s.said.request)) settleRequest(told, out)

  const hands = names(out.holders.map((h) => h.who))
  if (hands.length > 1) out.trouble.push({ text: `${hands.length} say they hold it at once: ${hands.join(' and ')}`, records: numbers(out.holders.flatMap((h) => h.records)) })
  return out
}
