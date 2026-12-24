// The way back to the place somebody left, and what newer there is beside it. The place is the one that
// was left, whatever was read since: a newer result is offered with what it covers and what cannot be
// told of it, and nobody is moved to it. Pure.

import type { JobFacts, Outcome, RunFacts } from '../evidence/shape.ts'
import { quoted, word } from '../evidence/words.ts'
import { keyOf } from '../ids.ts'
import type { Ref, ResultRef, RunRef } from '../ids.ts'
import { here, linkOf, placeOf, resume, standing } from '../nav/index.ts'
import type { Listing, Nav, Standing, Viewport } from '../nav/index.ts'
import { outcome, runName, sorted, when } from './facts.ts'
import type { Fact, Index, RunFact } from './facts.ts'

type Read = Outcome & { read: number }

export type Newer = {
  run: string
  url: string
  revision: string
  attempt: number
  covers: 'the same revision' | 'another revision'
  /** Whether its revision is the head of the change now, as the work view has it. */
  head: 'yes' | 'no' | 'not known'
  outcome: Outcome
  /** The one job of it with the name of the job left, when it started there. By its name only: no source ties two jobs together. */
  job: (Outcome & { ref: string; url: string; name: string; ran: JobFacts['ran']; by: 'name' }) | null
  text: string
  cannotTell: string[]
  read: number
}

/** The thing left: the place itself, or what was selected in it. `then` and `now` are what each observation read of this very thing. */
export type Subject = { of: 'place' | 'selection'; ref: string; name: string | null; is: Standing['is']; then: Read | null; now: Read | null; text: string; newer: Newer[]; why: string | null }

export type Back = {
  /** Opens the place exactly as it was left. */
  link: string
  place: { ref: string; area: string | null; selection: string | null; viewport: Viewport; time: number | null }
  /** Whether somebody is on a detour from it, or stands on it. */
  from: 'a detour' | 'the place itself'
  head: { now: string; moved: boolean } | null
  subjects: Subject[]
}

const began = (r: RunFacts): number => Date.parse(r.startedAt ?? r.createdAt)

// What is newer than the run left: a later attempt of it, or a later run of the same workflow on the
// same change. Of another workflow nothing says that it looks at the same.
function isNewer(r: RunFacts, left: RunFacts): boolean {
  if (r.ref.project !== left.ref.project || r.ref.change !== left.ref.change) return false
  if (r.run === left.run) return r.ref.revision === left.ref.revision && r.attempt > left.attempt
  return r.workflow.id === left.workflow.id && Date.parse(r.createdAt) > Date.parse(left.createdAt)
}

const named = (f: RunFact, name: string): JobFacts[] => [...f.jobs.values()].map((j) => j.value).filter((j) => j.name === name)

type Match = { job: Newer['job']; text: string; doubt: string | null }

// The job of a newer run that goes by the name of the one left, if that can be said at all.
function matchOf(f: RunFact, left: RunFact, job: JobFacts): Match {
  const none = (text: string): Match => ({ job: null, text, doubt: null })
  if (f.jobs.size === 0) return none(`its jobs were not read, so none can be looked for by its name: ${f.short ?? 'it does not say why'}`)
  const there = named(f, job.name)
  if (named(left, job.name).length > 1) return none(`the run left has more than one job of that name, so which one of this run goes with it cannot be told`)
  if (there.length > 1) return none(`it has more than one job of that name, so which one goes with the job left cannot be told`)
  const [j] = there
  if (j === undefined) return none(f.whole === null ? `no job of that name is among the jobs read, which are not all: ${f.short ?? 'it does not say why'}` : 'it has no job of that name')
  if (j.ran === 'not started') return none(`the job of that name did not start in that attempt (${outcome(j)}), so there is no result of it there`)
  const how = { 'in this attempt': j.conclusion === null ? 'it was started there and has no result yet' : 'it ran there', 'in an earlier attempt': 'it was not run again there: this is what an earlier attempt came to, listed again', 'not known': 'whether it ran there, or only in an attempt before, is not known' }[j.ran]
  return {
    job: { ref: keyOf(j.ref), url: j.url, name: j.name, status: j.status, conclusion: j.conclusion, ran: j.ran, by: 'name' },
    text: `the job of that name is ${outcome(j)}; ${how}`,
    doubt: f.whole === null || left.whole === null ? 'whether there is only one job of that name, since not every job was read' : null,
  }
}

// The run as the later of the two readings has it. Jobs that one did not read are still known from the
// other, and `stale` says so.
function bestOf(then: RunFact | undefined, now: RunFact | undefined): { f: RunFact; stale: string | null } {
  const [last, other] = now === undefined || (then !== undefined && then.read > now.read) ? [then as RunFact, now] : [now, then]
  if (now === undefined) return { f: last, stale: `what became of it since ${when(last.read)}: the later observation does not have it` }
  if (last.jobs.size > 0 || other === undefined || other.jobs.size === 0) return { f: last, stale: null }
  return { f: { ...last, jobs: other.jobs, whole: other.whole, short: other.short }, stale: `what became of its jobs since ${when(other.read)}: they were not read again` }
}

function newerOf({ f, stale }: { f: RunFact; stale: string | null }, left: RunFact, job: JobFacts | null, listing: Listing): Newer {
  const r = f.value
  const { project, change, revision } = r.ref
  const head = standing(placeOf({ kind: 'change', project, change, revision }), listing).focus.head
  const covers = revision === left.value.ref.revision ? 'the same revision' : 'another revision'
  const match = job === null ? null : matchOf(f, left, job)
  const is = head === null ? 'not known' : head.moved ? 'no' : 'yes'
  const [ours, theirs] = [r.checkedOut, left.value.checkedOut]
  const whys = sorted([ours, theirs].map((c) => (c.known ? null : c.why)))
  // One revision can be worked on as two commits, merged with a base that moved in between.
  const other = ours.known && theirs.known && covers === 'the same revision' && ours.value !== theirs.value ? '. Its jobs worked on another commit than those of the run left' : ''
  const cannotTell = [
    ...(stale === null ? [] : [stale]),
    ...(match?.doubt ? [match.doubt] : []),
    ...(whys.length === 0 ? [] : [`which commits this run and the one left worked on: ${whys.join('; ')}`]),
    ...(is === 'not known' ? ['whether its revision is the head now'] : []),
    ...(r.event === left.value.event ? [] : [`whether it did the same work: it was started by ${word(r.event)}, and the run left by ${word(left.value.event)}`]),
  ]
  const where = covers === 'the same revision' ? 'on the same revision' : `on another revision, ${revision.slice(0, 10)}${is === 'yes' ? ', the head now' : is === 'no' ? ', which is not the head now' : ''}`
  return {
    run: f.key, url: r.url, revision, attempt: r.attempt, covers, head: is, outcome: { status: r.status, conclusion: r.conclusion },
    job: match?.job ?? null,
    text: `${runName(r)} ${where}: ${outcome(r)}${match === null ? '' : `. By its name alone, ${match.text}`}${other}`,
    cannotTell: sorted(cannotTell), read: f.read,
  }
}

const readOf = (f: Fact<Outcome> | undefined): Read | null => (f === undefined ? null : { status: f.value.status, conclusion: f.value.conclusion, read: f.read })

function subjectOf(of: Subject['of'], ref: ResultRef | RunRef, is: Standing['is'], bi: Index, ai: Index, listing: Listing): Subject {
  const { project, change, revision, run } = ref
  const runKey = keyOf({ kind: 'run', project, change, revision, run })
  const key = keyOf(ref)
  const fact = (i: Index): Fact<Outcome> | undefined => (ref.kind === 'run' ? i.runs.get(key) : i.runs.get(runKey)?.jobs.get(key))
  const [then, now] = [readOf(fact(bi)), readOf(fact(ai))]
  const seen = now !== null ? `it is ${outcome(now)}, read ${when(now.read)}` : then !== null ? `it was ${outcome(then)}, read ${when(then.read)}, and is not in the later observation, which does not say that it is gone` : 'neither observation read it'

  // The run left, from whichever observation has more of it: what it is called and what its jobs are.
  const lefts = [ai.runs.get(runKey), bi.runs.get(runKey)].filter((x) => x !== undefined)
  const left = lefts.find((f) => ref.kind === 'run' || f.jobs.has(key)) ?? lefts[0]
  const name = left === undefined ? null : ref.kind === 'run' ? left.value.workflow.name : (left.jobs.get(key)?.value.name ?? null)
  const done = (newer: Newer[], why: string | null): Subject => ({ of, ref: key, name, is, then, now, text: `${seen}${name === null ? '' : `: ${ref.kind === 'run' ? 'the workflow is ' : ''}${quoted(name)}`}`, newer, why })
  if (left === undefined) return done([], 'neither observation read the run left, so what is newer than it cannot be told')
  const job = ref.kind === 'run' ? null : (left.jobs.get(key)?.value ?? null)

  const all = [...new Set([...bi.runs.keys(), ...ai.runs.keys()])].map((k) => bestOf(bi.runs.get(k), ai.runs.get(k)))
  const newer = all.filter(({ f }) => isNewer(f.value, left.value)).sort(({ f: x }, { f: y }) => began(y.value) - began(x.value) || y.value.attempt - x.value.attempt || (x.key < y.key ? -1 : 1))
  const why = newer.length > 0 ? (ref.kind === 'result' && job === null ? 'the job left was read in neither observation, so its name is not known and no job is offered for it' : null) : 'nothing newer was read of it. That does not say there is nothing newer'
  return done(newer.map((f) => newerOf(f, left, job, listing)), why)
}

export function backTo(nav: Nav, bi: Index, ai: Index, listing: Listing): Back {
  const place = here(resume(nav))
  const { focus, selection } = standing(place, listing)
  const inRun = (ref: Ref | null): ref is ResultRef | RunRef => ref !== null && (ref.kind === 'result' || ref.kind === 'run')
  const subjects: Subject[] = []
  if (inRun(place.ref)) subjects.push(subjectOf('place', place.ref, focus.is, bi, ai, listing))
  if (inRun(place.selection) && selection !== null && keyOf(place.selection) !== keyOf(place.ref)) subjects.push(subjectOf('selection', place.selection, selection.is, bi, ai, listing))
  return {
    link: linkOf(place),
    place: { ref: keyOf(place.ref), area: place.area, selection: place.selection === null ? null : keyOf(place.selection), viewport: place.viewport, time: place.time },
    from: nav.left === null ? 'the place itself' : 'a detour',
    head: focus.head,
    subjects,
  }
}
