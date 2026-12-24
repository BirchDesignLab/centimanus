// What one observation says of each run, job and pull request, whichever reading it came in. Where two
// readings of one observation tell of one thing, the later one is heard. Every fact keeps when it was
// read, since an observation can hold a reading much older than itself. Pure.

import type { Known } from '../../../conductor/src/known.ts'
import type { Evidence, JobFacts, Outcome, PullFacts, RunFacts } from '../evidence/shape.ts'
import { keyOf } from '../ids.ts'
import type { ChangeRef, Ref } from '../ids.ts'
import type { Listing } from '../nav/index.ts'
import type { StepView } from '../work/view.ts'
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
export const runName = (r: RunFacts): string => `run ${r.run} attempt ${r.attempt}`
/** A name from a source as text. Whoever opens a pull request can write one, so it is quoted, on one line, and comes after what this says itself. */
export const quoted = (name: string): string => {
  const one = name.replace(/[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]+/gu, ' ').replaceAll('"', "'").trim()
  return `"${one.length > 120 ? `${one.slice(0, 120)}...` : one}"`
}
// GitHub's own words are one word each. Anything else is a text like any other.
export const word = (s: string): string => (/^[a-z][a-z_]{0,39}$/.test(s) ? s : quoted(s))
export const outcome = (o: Outcome): string => (o.conclusion === null ? `${word(o.status)}, with no conclusion yet` : word(o.conclusion))
export const nameOf = (s: StepView): string => s.change.change

// ---------- what an observation says of each thing ----------

export type Fact<T> = { read: number; recorded: boolean; value: T }
export type RunFact = Fact<RunFacts> & {
  key: string
  jobs: Map<string, Fact<JobFacts>>
  /** When a reading had every job there will be of it, or null when none had. */
  whole: number | null
  /** Why the jobs are not all here, or not here at all. */
  short: string | null
}

/** `state` as GitHub's own three: open, closed, merged. `mergedAs` is why the merge's commit is not known, when it is not. */
export type Pull = { number: number; url: string; state: string; head: string | null; changes: string[] }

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

export type Index = { runs: Map<string, RunFact>; pulls: Map<string, Fact<Pull>>; scopes: Map<string, Scope> }

const changeKey = (c: ChangeRef): string => keyOf(c)

// The later of two facts. Two of one moment that differ are taken in the order of their texts, so that
// the order of the readings decides nothing.
const later = <T extends { read: number }>(a: T | undefined, b: T, of: (x: T) => unknown): T =>
  a === undefined || b.read > a.read || (b.read === a.read && canon(of(b)) > canon(of(a))) ? b : a

function readingsInto(evidence: Evidence[], out: Index): void {
  for (const e of evidence) {
    const { project, change, revision, repo } = e.asked
    const { at: read, recorded } = e
    const at = changeKey({ kind: 'change', project, change, revision })
    const id = JSON.stringify([repo, at])
    const { runs, pulls } = e
    const mine: Scope = { key: at, repo, change, revision, read, recorded, runs: { known: runs.known, whole: runs.known && runs.value.complete, why: runs.known ? runs.value.why : runs.why, read }, pulls, pullsRead: read }
    const held = out.scopes.get(id)
    if (held === undefined) out.scopes.set(id, mine)
    else {
      const last = later(held, mine, (x) => x)
      const first = last === held ? mine : held
      // One reading of the two that had every run is enough: a narrower one takes nothing from it.
      const best = [last, first].find((s) => s.runs.whole) ?? [last, first].find((s) => s.runs.known) ?? last
      const ties = !last.pulls.known && first.pulls.known ? first : last
      out.scopes.set(id, { ...last, runs: best.runs, pulls: ties.pulls, pullsRead: ties.pullsRead })
    }

    for (const r of runs.known ? runs.value.runs : []) {
      const key = keyOf(r.ref)
      const before = out.runs.get(key)
      const jobs = new Map(before?.jobs)
      for (const j of r.jobs.known ? r.jobs.value.jobs : []) jobs.set(keyOf(j.ref), later(jobs.get(keyOf(j.ref)), { read, recorded, value: j }, (x) => x.value))
      // While a run goes on its list is open, whatever the reading says: a job that needs others is made only when those end.
      const ended = r.status === 'completed'
      const whole = ended && r.jobs.known && r.jobs.value.complete ? Math.max(read, before?.whole ?? read) : (before?.whole ?? null)
      const short = whole !== null ? null : !r.jobs.known ? r.jobs.why : ended || !r.jobs.value.complete ? r.jobs.value.why : 'the run has not ended, and more jobs may come'
      const fact: RunFact = { read, recorded, value: r, key, jobs, whole, short }
      const last = later(before, fact, (x) => x.value)
      out.runs.set(key, { ...last, jobs, whole, short: whole === null ? last.short : null })
    }
    for (const p of pulls.known ? pulls.value : []) {
      const state = p.mergedAs === null ? p.state.toLowerCase() : 'merged'
      pullInto(out, { read, recorded, value: { number: p.number, url: p.url, state, head: p.head, changes: [change] } })
    }
  }
}

function pullInto(out: Index, p: Fact<Pull>): void {
  const held = out.pulls.get(p.value.url)
  const last = later(held, p, (x) => x.value)
  const other = last === p ? held : p
  out.pulls.set(p.value.url, { ...last, value: { ...last.value, head: last.value.head ?? (other?.read === last.read ? other.value.head : null), changes: texts([...last.value.changes, ...(other?.value.changes ?? [])]) } })
}

export function indexOf(o: Observation): Index {
  const out: Index = { runs: new Map(), pulls: new Map(), scopes: new Map() }
  readingsInto(o.evidence, out)
  if (o.work.known) {
    const read = o.work.value.sources.find((s) => s.source === 'pull requests')?.at ?? o.work.value.at
    for (const s of o.work.value.steps) for (const p of s.evidence.pulls.known ? s.evidence.pulls.value : []) pullInto(out, { read, recorded: false, value: { number: p.number, url: p.url, state: p.state.toLowerCase(), head: p.head, changes: [nameOf(s)] } })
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
  // Heads are the work view's alone: a pull request tied to a commit may be another change's.
  return { at: o.at, complete: false, keys: [...keys].sort(cmp), heads: work?.heads ?? {} }
}
