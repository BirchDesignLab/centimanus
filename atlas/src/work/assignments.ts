// Who said they have a step: the statements of kind `assignment`, and what a set of them comes to.
// Pure. What comes out is what somebody said, never proof that anything runs.
//
// A statement is one entry of the list `<program>/<step>`, said in the first line of its body. The
// lines after it are free words. Who says it is the record's `meta.who`.
//
//   offer <request>; to: <who>   the work is offered to somebody. It is not theirs until they accept.
//   accept <request>             the one who says it has the work.
//   release <request>            the one who accepted gives it back.
//   void <record id>             that statement was a mistake. The file is append only, so without this
//                                one bad entry would hold a step for good. It counts for the sayer's
//                                own statement, or for one that cannot be read.
//
// The first three take `; branch: <name>`, `; worktree: <folder>` and `; revision: <full commit id>`
// as well. The branch and worktree the records' command line keeps in meta are where the writer
// stood, not the work's, so they are never read as an assignment's.
//
// The set decides, not the order it is given in: a request id is one hand-over, from its offer to its
// release. An accept recorded after its own release is somebody taking the work up again under an id
// that is over, so it holds the work and is said to be wrong.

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
// `put`: the name was once written with put. No entry can be added to it after that, dropped or not.
export type Statement = { record: number; at: number; project: string; name: string; who: string | null; words: string; said: Said | { says: 'unreadable'; why: string } | { says: 'put'; dropped: boolean } }

// ---------- reading one ----------

const tidy = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim().replace(/\s+/g, ' ') : null)

const PLACE = ['branch', 'worktree', 'revision']
const TAKES = new Map([['offer', ['to', ...PLACE]], ['accept', PLACE], ['release', PLACE], ['void', []]])

// `accept r-1; branch: x; worktree: y`, or why it is not a statement.
function read(line: string): Said | string {
  const [head = '', ...more] = line.split(';').map((p) => p.trim())
  const [, says = '', id = ''] = /^(\S+)\s+(\S+)$/.exec(head) ?? []
  const takes = TAKES.get(says)
  if (takes === undefined) return 'its first line does not start with offer, accept, release or void and one id'
  const given = new Map<string, string>()
  for (const part of more) {
    if (part === '') continue
    const at = part.indexOf(':')
    const key = part.slice(0, Math.max(0, at)).trim()
    const value = tidy(part.slice(at + 1))
    if (!takes.includes(key)) return `"${part}" in its first line is not one of ${takes.map((k) => `${k}: <${k}>`).join(', ') || 'what a void takes: it takes nothing more'}`
    if (value === null || given.has(key)) return `its ${key} is empty or given twice`
    given.set(key, value)
  }
  if (says === 'void') return /^[1-9]\d*$/.test(id) ? { says, record: Number(id) } : 'a void names the id of a record'
  const place = { branch: given.get('branch') ?? null, worktree: given.get('worktree') ?? null, revision: given.get('revision') ?? null }
  if (place.revision !== null && !isRevision(place.revision)) return 'its revision is not the full id of a commit'
  if (says !== 'offer') return { says: says as 'accept' | 'release', request: id, ...place }
  const to = given.get('to')
  return to === undefined ? 'an offer names who it is offered to' : { says, request: id, to, ...place }
}

/** One record as a statement. What cannot be read is a statement too, and says why. `dropped`: its name is, as a whole. */
export function statementOf(row: Pick<Row, 'id' | 'at' | 'project' | 'name' | 'how' | 'body' | 'meta'>, dropped = false): Statement {
  const who = tidy(row.meta.who)
  const body = row.body.trim()
  const is = (said: Statement['said'], words: string): Statement => ({ record: row.id, at: row.at, project: row.project, name: row.name, who, words, said })
  if (row.how !== 'add') return is({ says: 'put', dropped }, body)
  const [first = '', ...rest] = body.split('\n')
  const said = read(first)
  if (typeof said === 'string') return is({ says: 'unreadable', why: said }, body)
  return who === null ? is({ says: 'unreadable', why: 'it does not say who says it' }, body) : is(said, rest.join('\n').trim())
}

// ---------- what a set of them comes to ----------

type Common = { request: string; branch: string | null; worktree: string | null; records: number[]; at: number; words: string }
export type Holder = Common & { who: string; revisions: string[] }
export type Offer = Common & { to: string; by: string; revision: string | null }
// Something said that does not add up. Every one of them withholds.
export type Trouble = { text: string; records: number[] }
// A branch or a worktree a statement names, as it names it. `open`: its request is not over.
export type Named = { what: 'branch' | 'worktree'; name: string; request: string; open: boolean; records: number[] }

export type Ownership = {
  // Accepted and not released, by their own word.
  holders: Holder[]
  // Offered, and the one it was offered to has not accepted.
  offers: Offer[]
  trouble: Trouble[]
  // Where the work was said to be, of released requests too: work given back may still be there.
  named: Named[]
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
  const gave = new Map(releases.map((g) => [last(g).who, last(g).record]))
  const gaveBack = (a: Told): boolean => (gave.get(a.who) ?? 0) > a.record
  const before = out.trouble.length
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
    if (gaveBack(a)) continue
    const where = (own: (string | null)[], everybody: string[]): string | null => last(names(own)) ?? (everybody.length === 1 ? (everybody[0] as string) : null)
    out.holders.push({ who: a.who, request, branch: where(g.map((s) => s.said.branch), branches), worktree: where(g.map((s) => s.said.worktree), worktrees), revisions: names(g.map((s) => s.said.revision)), records: ids(g), at: a.at, words: a.words })
    if (gave.has(a.who)) out.trouble.push({ text: `${a.who} accepted request ${request} again after it was released: release it again, and take the work under a new request id`, records: numbers([a.record, gave.get(a.who) as number]) })
    if (offers.length === 0) out.trouble.push({ text: `${a.who} accepted request ${request}, and no offer of it is on record`, records: ids(g) })
    else if (!offeredTo.includes(a.who)) out.trouble.push({ text: `${a.who} accepted request ${request}, which was offered to ${offeredTo.join(' and ')}`, records: ids([...g, ...offers.flat()]) })
  }
  for (const g of releases) if (!took.has(last(g).who)) out.trouble.push({ text: `${last(g).who} released request ${request} and never accepted it`, records: ids(g) })
  if (accepts.length > 0 && accepts.every((g) => gaveBack(last(g)))) out.released.push(request)

  const open = out.trouble.length > before || out.holders.some((h) => h.request === request) || out.offers.some((o) => o.request === request)
  for (const what of ['branch', 'worktree'] as const) for (const name of what === 'branch' ? branches : worktrees) out.named.push({ what, name, request, open, records: ids(told.filter((s) => s.said[what] === name)) })
}

/** What the statements about one step come to. The same set gives the same answer in any order, and one given twice changes nothing. */
export function settle(statements: Statement[]): Ownership {
  const all = [...new Map(statements.map((s) => [s.record, s])).values()].sort((a, b) => a.record - b.record)
  const byId = new Map(all.map((s) => [s.record, s]))
  const out: Ownership = { holders: [], offers: [], trouble: [], named: [], requests: [], released: [], voided: [], notes: [] }

  const voided = new Set<number>()
  for (const s of all) {
    if (s.said.says !== 'void') continue
    const target = byId.get(s.said.record)
    if (target !== undefined && target.said.says !== 'void' && (target.said.says === 'unreadable' || target.who === s.who)) voided.add(target.record)
    else out.notes.push(`record ${s.record} voids record ${s.said.record}, ${target === undefined ? 'which is not a statement about this step' : target.said.says === 'void' ? 'which is itself a void' : `which only ${String(target.who)} may void`}: it counts for nothing`)
  }
  out.voided = numbers([...voided])

  const put = ids(all.filter((s) => s.said.says === 'put'))
  if (put.length > 0) out.trouble.push({ text: 'it was written with put once, and nothing can be added under this name after that, not even a release: give the step another id in the program', records: put })
  const spoken: Told[] = []
  for (const s of all) {
    if (s.said.says === 'void' || s.said.says === 'put' || voided.has(s.record)) continue
    if (s.said.says === 'unreadable') out.trouble.push({ text: `a statement${s.who === null ? '' : ` by ${s.who}`} cannot be read: ${s.said.why}. A void of it takes it back`, records: [s.record] })
    else spoken.push({ record: s.record, at: s.at, who: s.who ?? '', words: s.words, said: s.said })
  }
  for (const told of by(spoken, (s) => s.said.request)) settleRequest(told, out)

  const hands = names(out.holders.map((h) => h.who))
  if (hands.length > 1) out.trouble.push({ text: `${hands.length} say they hold it at once: ${hands.join(' and ')}`, records: numbers(out.holders.flatMap((h) => h.records)) })
  return out
}
