// What one observation says of each run, job and pull request, whichever reading it came in. Where two
// readings of one observation tell of one thing, the later one is heard. Every fact keeps when it was
// read, since an observation can hold a reading much older than itself. Pure.

import { known } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import type { Evidence, JobFacts, Outcome, PullFacts, RunFacts } from '../evidence/shape.ts'
import { quoted, word } from '../evidence/words.ts'
import { keyOf } from '../ids.ts'
import type { ChangeRef, Ref } from '../ids.ts'
import type { Listing } from '../nav/index.ts'
import type { StepView, View } from '../work/view.ts'
import type { Observation } from './observation.ts'

/** One thing said, with what says it. `change` is the change's name, null for what is of no one change. */
export type Entry = { kind: string; change: string | null; text: string; refs: string[]; records: number[]; urls: string[] }

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const texts = (xs: (string | null | undefined)[]): string[] => [...new Set(xs.filter((x) => typeof x === 'string'))].sort(cmp)

export function entry(kind: string, change: string | null, text: string, from: { refs?: (string | null | undefined)[]; records?: number[]; urls?: (string | null | undefined)[] } = {}): Entry {
  return { kind, change, text, refs: texts(from.refs ?? []), records: [...new Set(from.records ?? [])].sort((a, b) => a - b), urls: texts(from.urls ?? []) }
}

/** A text that is equal for equal things, in whatever order their fields and lists were given. */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).sort(cmp).join(',')}]`
  if (typeof v !== 'object' || v === null) return JSON.stringify(v) ?? 'null'
  return `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${JSON.stringify(k)}:${canon(x)}`).sort(cmp).join(',')}}`
}
export const same = (a: unknown, b: unknown): boolean => canon(a) === canon(b)

/** In one order, each once, whatever order they came in. */
export const tidy = <T extends { change: string | null }>(xs: T[]): T[] =>
  [...new Map(xs.map((x) => [canon(x), x])).entries()].sort(([a, x], [b, y]) => cmp(x.change ?? '', y.change ?? '') || cmp(a, b)).map(([, x]) => x)
export const sorted = texts

export const when = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z')
export const short = (revision: string): string => revision.slice(0, 10)

// Whatever was not put together here is somebody else's text: a person's name, a reason a source gave,
// a sentence of the work view with such a name in it. It is quoted, so that it cannot pass for ours.
export const told = (s: string): string => quoted(s, 600)
/** An id as it stands when it is one word of plain letters, else quoted. */
export const idText = (s: string): string => (/^[A-Za-z0-9][\w./#-]{0,79}$/.test(s) ? s : quoted(s))
export const people = (names: string[]): string => sorted(names).map((n) => quoted(n)).join(' and ')
export const because = (why: string | null | undefined): string => (why === null || why === undefined ? 'it does not say why' : told(why))

export const runName = (r: RunFacts): string => `run ${idText(r.run)} attempt ${r.attempt}`
export const outcome = (o: Outcome): string => (o.conclusion === null ? `${word(o.status)}, with no conclusion yet` : word(o.conclusion))
export const nameOf = (s: StepView): string => s.change.change
/** Where a step stands, and why in the view's own words. */
export const standsText = (s: StepView['eligibility']): string => {
  const why = told(s.reason.startsWith(`${s.kind}: `) ? s.reason.slice(s.kind.length + 2) : s.reason)
  return s.kind === 'not known' ? `where it stands is not known: ${why}` : `${s.kind === 'waits' ? 'it waits' : `it is ${s.kind}`} by the conductor's rules: ${why}`
}
/** When the work was read: by the oldest of its sources, since what came after that may not be in it. */
export const workRead = (v: View): number => Math.min(v.at, ...v.sources.map((s) => s.at))

/**
 * The reasons of the work view that something was not read. A pull request or an engine run it did read is
 * among its evidence, and a reason about one begins with its name.
 */
export function unread(s: StepView): string[] {
  const { pulls, runs } = s.evidence
  const names = [...(pulls.known ? pulls.value.map((p) => `pull request #${p.number} `) : []), ...(runs.known ? runs.value.map((r) => `engine run ${r.run} `) : [])]
  return s.dispatch.reasons.filter((r) => (r.source === 'pull requests' || r.source === 'engine runs') && !names.some((n) => r.text.startsWith(n))).map((r) => r.text)
}

/**
 * The pull requests of a change that this observation has otherwise than the work view does: open or merged
 * where the view has none, or in another state than the view has. The view did not count them.
 */
export function unseen(s: StepView, index: Index): Pull[] {
  const has = new Map((s.evidence.pulls.known ? s.evidence.pulls.value : []).map((p) => [p.url, p.state.toLowerCase()]))
  return [...index.pulls.values()].map((f) => f.value).filter((p) => p.changes.includes(nameOf(s)) && p.state !== (has.get(p.url) ?? 'closed'))
}
export const pullText = (f: Fact<Pull> | undefined): string => (f === undefined ? '' : `pull request #${f.value.number} ${f.value.state === null ? 'is in a state that is not known' : `is ${word(f.value.state)}`}, ${readText(f)}`)
const readText = (r: { read: number; recorded: boolean }): string => `${r.recorded ? 'from a recording begun' : 'read'} ${when(r.read)}`

// ---------- what an observation says of each thing ----------

export type Fact<T> = { read: number; recorded: boolean; value: T }
export type RunFact = Fact<RunFacts> & {
  key: string
  repo: string
  jobs: Map<string, Fact<JobFacts>>
  /** When a reading had every job there will be of it, or null when none had. */
  whole: number | null
  /** Why the jobs are not all here, or not here at all. */
  short: string | null
}

/** What one observation has as several values, and cannot say which of them held. `told` has each with its reading, `read` is the last of those. */
export type Clash = { of: 'state' | 'head'; values: string[]; told: string[]; read: number }

/**
 * A pull request, by its url, from every reading of it. `state` is open, closed or merged. A later reading
 * wins. Where two that differ cannot be put in order, the state or the head is null and `clash` has them.
 * `older`: the heads that earlier readings had.
 */
export type Pull = { number: number; url: string; state: string | null; head: string | null; headRead: number; changes: string[]; clash: Clash[]; older: { head: string; read: number }[] }

/** The head of a change: of the pull request the work view has for it, as the latest reading of that one has it. */
export type Head = { id: string; read: number; pull: number; url: string }
/** Or why it is not known. `clash`: the heads it may be, when another pull request may be the change's by now. When the readings of one differ, that one has them. */
export type HeadRead = { known: true; value: Head } | { known: false; why: string; clash: Clash | null }

/** All that was asked about the runs of one change at one revision of one repository. */
export type Scope = {
  key: string
  repo: string
  change: string
  revision: string
  read: number
  recorded: boolean
  runs: { known: boolean; whole: boolean; why: string | null; read: number }
  pulls: Known<PullFacts[]>
  pullsRead: number
}

export type Index = { runs: Map<string, RunFact>; pulls: Map<string, Fact<Pull>>; scopes: Map<string, Scope>; heads: Map<string, HeadRead> }

const changeKey = (c: ChangeRef): string => keyOf(c)

type PullReading = { read: number; recorded: boolean; number: number; url: string; state: string; head: string | null; change: string }

/** A repository to compare by. GitHub takes its name in any case. */
export const repoId = (repo: string): string => repo.toLowerCase()
export const scopeId = (repo: string, key: string): string => JSON.stringify([repoId(repo), key])

// The readings, the later one after the earlier. Two of one moment go in the order of their texts, so that
// the order they were given in decides nothing.
const inOrder = <T>(xs: T[], at: (x: T) => number): T[] => xs.toSorted((a, b) => at(a) - at(b) || cmp(canon(a), canon(b)))

function readingsInto(evidence: Evidence[], out: Index, pullsRead: PullReading[]): void {
  for (const e of inOrder(evidence, (x) => x.at)) {
    const { project, change, revision, repo } = e.asked
    const { at: read, recorded, runs, pulls } = e
    const at = changeKey({ kind: 'change', project, change, revision })
    const mine: Scope = { key: at, repo, change, revision, read, recorded, runs: { known: runs.known, whole: runs.known && runs.value.complete, why: runs.known ? runs.value.why : runs.why, read }, pulls, pullsRead: read }
    const held = out.scopes.get(scopeId(repo, at))
    // A reading that had every run is not undone by a later one that asked for less, or that failed.
    const first = held !== undefined && !mine.runs.whole && (held.runs.whole || (held.runs.known && !mine.runs.known))
    const tied = held !== undefined && held.pulls.known && !pulls.known ? held : mine
    out.scopes.set(scopeId(repo, at), { ...mine, runs: first ? held.runs : mine.runs, pulls: tied.pulls, pullsRead: tied.pullsRead })

    for (const r of runs.known ? runs.value.runs : []) {
      const key = keyOf(r.ref)
      const before = out.runs.get(key)
      const jobs = new Map(before?.jobs)
      for (const j of r.jobs.known ? r.jobs.value.jobs : []) jobs.set(keyOf(j.ref), { read, recorded, value: j })
      // While a run goes on its list is open, whatever the reading says: a job that needs others is made only when those end.
      const ended = r.status === 'completed'
      const whole = ended && r.jobs.known && r.jobs.value.complete ? read : (before?.whole ?? null)
      const why = !r.jobs.known ? r.jobs.why : ended || !r.jobs.value.complete ? r.jobs.value.why : 'the run has not ended, and more jobs may come'
      out.runs.set(key, { read, recorded, value: r, key, repo, jobs, whole, short: whole === null ? why : null })
    }
    for (const p of pulls.known ? pulls.value : []) pullsRead.push({ read, recorded, number: p.number, url: p.url, state: p.mergedAs === null ? p.state.toLowerCase() : 'merged', head: p.head, change })
  }
}

// What the readings of one thing come to: the latest. A reading from a recording was made at some time
// after the recording was begun, so another one can be put after it only by a guess.
function settled(readings: PullReading[], of: (r: PullReading) => string | null): { value: string | null; read: number; clash: PullReading[]; older: PullReading[] } {
  const has = readings.filter((r) => of(r) !== null)
  const last = has.at(-1)
  if (last === undefined) return { value: null, read: readings.at(-1)?.read ?? 0, clash: [], older: [] }
  const others = has.filter((r) => of(r) !== of(last))
  const unordered = others.filter((r) => r.read === last.read || r.recorded)
  return unordered.length > 0 ? { value: null, read: last.read, clash: [...unordered, last], older: [] } : { value: of(last), read: last.read, clash: [], older: others }
}

function pullOf(given: PullReading[]): Fact<Pull> {
  const readings = inOrder(given, (x) => x.read)
  const last = readings.at(-1) as PullReading
  const state = settled(readings, (r) => r.state)
  const head = settled(readings, (r) => r.head)
  // A merge is not undone, so one reading of it is enough.
  const merged = state.clash.some((r) => r.state === 'merged')
  const clashOf = (kind: Clash['of'], rs: PullReading[], value: (r: PullReading) => string, show: (s: string) => string): Clash[] =>
    rs.length === 0 ? [] : [{ of: kind, values: texts(rs.map(value)), told: rs.map((r) => `${show(value(r))} (${readText(r)})`), read: Math.max(...rs.map((r) => r.read)) }]
  const clash = [...clashOf('state', merged ? [] : state.clash, (r) => r.state, word), ...clashOf('head', head.clash, (r) => r.head ?? '', short)]
  return {
    read: state.read, recorded: last.recorded,
    value: { number: last.number, url: last.url, state: merged ? 'merged' : state.value, head: head.value, headRead: head.read, changes: texts(readings.map((r) => r.change)), clash, older: head.older.map((r) => ({ head: r.head as string, read: r.read })) },
  }
}

export const clashText = (c: Clash): string => `${c.of === 'state' ? 'it is' : 'its head is'} ${c.told.join(' and ')}, and which came later cannot be told`

// The head of a change. The work view says which pull request is the change's, and the head is the one last
// read of it, by whoever read it. But when that one was closed since, or another stands open that the work
// does not have, the work's word on which one it is may be out of date.
function headOf(s: StepView, read: number, index: Index): HeadRead | null {
  if (!s.revision.known) return null
  const { id, pull, url, state } = s.revision.value
  const own = index.pulls.get(url)
  if (own === undefined) return { known: true, value: { id, read, pull, url } }
  const since = unseen(s, index).flatMap((p) => index.pulls.get(p.url) ?? []).filter((f) => {
    if (f.value.url === url) return state === 'OPEN' && f.value.state !== 'merged'
    // One read before the work did not have it is no news to it. A recording may have been read after.
    return (f.value.state === 'open' || f.value.state === null) && (f.read >= read || f.recorded)
  })
  const { value: p } = own
  if (since.length === 0) return p.head === null ? { known: false, why: p.clash.filter((c) => c.of === 'head').map(clashText).join('; '), clash: null } : { known: true, value: { id: p.head, read: p.headRead, pull, url } }
  const may = [own, ...since.filter((f) => f !== own)].map(({ value: v }) => ({ v, clash: v.clash.find((c) => c.of === 'head') }))
  return {
    known: false,
    why: `the work, read ${when(read)}, has it from pull request #${pull}, but ${sorted(since.map(pullText)).join(' and ')}`,
    clash: {
      of: 'head',
      values: texts(may.flatMap(({ v, clash }) => clash?.values ?? [v.head])),
      told: may.flatMap(({ v, clash }) => clash?.told ?? (v.head === null ? [] : [`${short(v.head)} (pull request #${v.number}, read ${when(v.headRead)})`])),
      read: Math.max(...may.map(({ v }) => v.headRead)),
    },
  }
}

export function indexOf(o: Observation): Index {
  const out: Index = { runs: new Map(), pulls: new Map(), scopes: new Map(), heads: new Map() }
  const readings: PullReading[] = []
  readingsInto(o.evidence, out, readings)
  const view = o.work.known ? o.work.value : null
  const read = view?.sources.find((s) => s.source === 'pull requests')?.at ?? 0
  for (const s of view?.steps ?? []) for (const p of s.evidence.pulls.known ? s.evidence.pulls.value : []) readings.push({ read, recorded: false, number: p.number, url: p.url, state: p.state.toLowerCase(), head: p.head, change: nameOf(s) })
  for (const url of texts(readings.map((r) => r.url))) out.pulls.set(url, pullOf(readings.filter((r) => r.url === url)))
  for (const s of view?.steps ?? []) {
    const head = headOf(s, read, out)
    if (head !== null) out.heads.set(nameOf(s), head)
  }
  return out
}

// ---------- for the navigation ----------

/**
 * What an observation can show, as a listing. `work` is the listing the work view gives of itself, or
 * null when it was not read. Never complete: the evidence is of the revisions asked for, the attempts
 * read and no area, so what is not in it may be there all the same.
 */
export function listingIn(o: Observation, index: Index, work: Listing | null): Listing {
  const keys = new Set(work?.keys)
  const list = (ref: Ref): unknown => keys.add(keyOf(ref))
  for (const e of o.evidence) list({ kind: 'project', project: e.asked.project })
  for (const { value: r, jobs, key } of index.runs.values()) {
    const { project, change, revision } = r.ref
    list({ kind: 'change', project, change })
    list({ kind: 'change', project, change, revision })
    for (const k of [key, ...jobs.keys()]) keys.add(k)
  }
  // Only the work view says which pull request is a change's: one tied to a commit may be another's.
  const heads = [...index.heads].flatMap(([change, h]) => (h.known && work !== null ? [[keyOf({ kind: 'change', project: projectOf(o) ?? '', change }), h.value.id]] : []))
  return { at: o.at, complete: false, keys: [...keys].sort(cmp), heads: Object.fromEntries(heads) }
}

export const projectOf = (o: Observation): string | null => (o.work.known ? o.work.value.project : (o.evidence[0]?.asked.project ?? null))
