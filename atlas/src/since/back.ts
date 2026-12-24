// The way back to the place somebody left, and what newer there is beside it. The place is the one that
// was left, whatever was read since: a newer result is offered with what it covers and what cannot be
// told of it, and nobody is moved to it. Pure.

import type { JobFacts, Outcome, RunFacts } from '../evidence/shape.ts'
import { quoted, word } from '../evidence/words.ts'
import { keyOf } from '../ids.ts'
import type { Ref, ResultRef, RunRef } from '../ids.ts'
import { here, linkOf, resume, standing } from '../nav/index.ts'
import type { Listing, Nav, Standing, Viewport } from '../nav/index.ts'
import { because, outcome, repoId, runName, short, sorted, told, when } from './facts.ts'
import type { Fact, Head, Index, RunFact } from './facts.ts'

type Read = Outcome & { read: number }

export type Newer = {
  run: string
  url: string
  revision: string
  attempt: number
  covers: 'the same revision' | 'another revision'
  /** When it began, by the source's own time, or null when the source does not say. */
  began: number | null
  /** Whether its revision is the head of the change, as that was last read. */
  head: 'yes' | 'no' | 'not known'
  outcome: Outcome
  /** The one job of it with the name of the job left, when it started there. By its name only: no source ties two jobs together. */
  job: (Outcome & { ref: string; url: string; name: string; ran: JobFacts['ran']; by: 'name'; read: number }) | null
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
  /** The head of its change as last read, and whether that is another revision than the place's. */
  head: { now: string; moved: boolean; read: number } | null
  subjects: Subject[]
}

const began = (r: RunFacts): number => Date.parse(r.startedAt ?? r.createdAt)

function beganText(r: RunFacts, left: RunFacts): string {
  if (r.startedAt === null) return `when it began is not said, only that the run was made ${when(Date.parse(r.createdAt))}`
  const by = left.startedAt === null ? null : Date.parse(r.startedAt) - Date.parse(left.startedAt)
  return `it began ${when(Date.parse(r.startedAt))}${by === null ? ', and when the run left began is not said' : by < 0 ? ', before the run left did' : by === 0 ? ', in the same second as the run left' : ''}`
}

// What is newer than the run left: a later attempt of it, or a run of the same workflow on the same change
// that was made or that began later. Of another workflow nothing says that it looks at the same.
function isNewer(f: RunFact, of: RunFact): boolean {
  const [r, left] = [f.value, of.value]
  if (repoId(f.repo) !== repoId(of.repo) || r.ref.project !== left.ref.project || r.ref.change !== left.ref.change) return false
  if (r.run === left.run) return r.ref.revision === left.ref.revision && r.attempt > left.attempt
  return r.workflow.id === left.workflow.id && (Date.parse(r.createdAt) > Date.parse(left.createdAt) || began(r) > began(left))
}

const named = (f: RunFact, name: string): Fact<JobFacts>[] => [...f.jobs.values()].filter((j) => j.value.name === name)

type Match = { job: Newer['job']; text: string; doubts: string[] }

// The job of a newer run that goes by the name of the one left, if that can be said at all.
function matchOf(f: RunFact, left: RunFact, job: JobFacts): Match {
  const none = (text: string): Match => ({ job: null, text, doubts: [] })
  if (f.jobs.size === 0) return none(`its jobs were not read, so there is none to look at: ${because(f.short)}`)
  const there = named(f, job.name)
  if (named(left, job.name).length > 1) return none(`the run left has more than one job of that name, so which one of this run goes with it cannot be told`)
  if (there.length > 1) return none(`it has more than one job of that name, so which one goes with the job left cannot be told`)
  const [fact] = there
  if (fact === undefined) return none(f.whole === null ? `no job of that name is among the jobs read, which are not all: ${because(f.short)}` : 'it has no job of that name')
  const { read, value: j } = fact
  // The run was read again and this job was not: what it was then is not what it is now.
  const old = read < f.read
  if (j.ran === 'not started') return none(`the job of that name did not start in that attempt (${outcome(j)}, read ${when(read)}), so there is no result of it there`)
  const how = {
    'in this attempt': j.conclusion !== null ? 'it ran there' : old ? 'it was started there' : 'it was started there and has no result yet',
    'in an earlier attempt': 'it was not run again there: this is what an earlier attempt came to, listed again',
    'not known': 'whether it ran there, or only in an attempt before, is not known',
  }[j.ran]
  return {
    job: { ref: keyOf(j.ref), url: j.url, name: j.name, status: j.status, conclusion: j.conclusion, ran: j.ran, by: 'name', read },
    text: old ? `the job of that name was ${outcome(j)} when it was read ${when(read)}, and was not read again with the run; ${how}` : `the job of that name is ${outcome(j)}; ${how}`,
    doubts: [
      ...(old ? [`what became of that job since ${when(read)}`] : []),
      ...(f.whole === null || left.whole === null ? ['whether there is only one job of that name, since not every job was read'] : []),
    ],
  }
}

// The run as the later of the two observations' readings has it, with every job either of them read, each
// as it was last read. So a name that one of them has twice is there twice.
function bestOf(then: RunFact | undefined, now: RunFact | undefined): { f: RunFact; stale: string | null } {
  if (then === undefined) return { f: now as RunFact, stale: null }
  if (now === undefined) return { f: then, stale: `what became of it since ${when(then.read)}: the later observation does not have it` }
  const [first, last] = then.read > now.read ? [now, then] : [then, now]
  const jobs = new Map(first.jobs)
  for (const [key, j] of last.jobs) if (j.read >= (jobs.get(key)?.read ?? j.read)) jobs.set(key, j)
  const whole = first.whole === null || last.whole === null ? (first.whole ?? last.whole) : Math.max(first.whole, last.whole)
  return { f: { ...last, jobs, whole, short: whole === null ? (last.short ?? first.short) : null }, stale: null }
}

function newerOf({ f, stale }: { f: RunFact; stale: string | null }, left: RunFact, job: JobFacts | null, heads: Index['heads']): Newer {
  const r = f.value
  const { revision } = r.ref
  const at = heads.get(r.ref.change)
  const head: Head | null = at?.known ? at.value : null
  const covers = revision === left.value.ref.revision ? 'the same revision' : 'another revision'
  const match = job === null ? null : matchOf(f, left, job)
  const is = head === null ? 'not known' : head.id === revision ? 'yes' : 'no'
  const [ours, theirs] = [r.checkedOut, left.value.checkedOut]
  const whys = sorted([ours, theirs].map((c) => (c.known ? null : told(c.why))))
  // One revision can be worked on as two commits, merged with a base that moved in between.
  const other = ours.known && theirs.known && covers === 'the same revision' && ours.value !== theirs.value ? '. Its jobs worked on another commit than those of the run left' : ''
  const cannotTell = [
    ...(stale === null ? [] : [stale]),
    ...(match?.doubts ?? []),
    ...(whys.length === 0 ? [] : [`which commits this run and the one left worked on: ${whys.join('; ')}`]),
    ...(is === 'not known' ? ['whether its revision is the head now'] : []),
    ...(r.event === left.value.event ? [] : [`whether it did the same work: it was started by ${word(r.event)}, and the run left by ${word(left.value.event)}`]),
  ]
  const where = covers === 'the same revision' ? 'on the same revision' : `on another revision, ${short(revision)}${head === null ? '' : `, which ${is === 'yes' ? 'is' : 'is not'} the head as read ${when(head.read)}`}`
  return {
    run: f.key, url: r.url, revision, attempt: r.attempt, began: r.startedAt === null ? null : began(r), covers, head: is, outcome: { status: r.status, conclusion: r.conclusion },
    job: match?.job ?? null,
    text: `${runName(r)} ${where}: ${outcome(r)}, read ${when(f.read)}; ${beganText(r, left.value)}${match === null ? '' : `. Looked for by its name alone: ${match.text}`}${other}`,
    cannotTell: sorted(cannotTell), read: f.read,
  }
}

const readOf = (f: Fact<Outcome> | undefined): Read | null => (f === undefined ? null : { status: f.value.status, conclusion: f.value.conclusion, read: f.read })

function subjectOf(of: Subject['of'], ref: ResultRef | RunRef, is: Standing['is'], bi: Index, ai: Index): Subject {
  const { project, change, revision, run } = ref
  const runKey = keyOf({ kind: 'run', project, change, revision, run })
  const key = keyOf(ref)
  const fact = (i: Index): Fact<Outcome> | undefined => (ref.kind === 'run' ? i.runs.get(key) : i.runs.get(runKey)?.jobs.get(key))
  const [then, now] = [readOf(fact(bi)), readOf(fact(ai))]
  const seen = now !== null ? `it is ${outcome(now)}, read ${when(now.read)}` : then !== null ? `it was ${outcome(then)}, read ${when(then.read)}, and is not in the later observation, which does not say that it is gone` : 'neither observation read it'

  // The run left, from whichever observation has more of it: what it is called and what its jobs are.
  const runs = [bi.runs.get(runKey), ai.runs.get(runKey)] as const
  const left = runs.every((x) => x === undefined) ? undefined : bestOf(...runs).f
  const name = left === undefined ? null : ref.kind === 'run' ? left.value.workflow.name : (left.jobs.get(key)?.value.name ?? null)
  const done = (newer: Newer[], why: string | null): Subject => ({ of, ref: key, name, is, then, now, text: `${seen}${name === null ? '' : `: ${ref.kind === 'run' ? 'the workflow is ' : ''}${quoted(name)}`}`, newer, why })
  if (left === undefined) return done([], 'neither observation read the run left, so what is newer than it cannot be told')
  const job = ref.kind === 'run' ? null : (left.jobs.get(key)?.value ?? null)

  const all = [...new Set([...bi.runs.keys(), ...ai.runs.keys()])].map((k) => bestOf(bi.runs.get(k), ai.runs.get(k)))
  const newer = all.filter(({ f }) => isNewer(f, left)).sort(({ f: x }, { f: y }) => began(y.value) - began(x.value) || y.value.attempt - x.value.attempt || (x.key < y.key ? -1 : 1))
  const why = newer.length > 0 ? (ref.kind === 'result' && job === null ? 'the job left was read in neither observation, so its name is not known and no job is offered for it' : null) : 'no later attempt of it was read, and no run of its workflow that was made or began later. That does not say there is none'
  return done(newer.map((f) => newerOf(f, left, job, ai.heads)), why)
}

export function backTo(nav: Nav, bi: Index, ai: Index, listing: Listing): Back {
  const place = here(resume(nav))
  const { focus, selection } = standing(place, listing)
  const at = 'change' in place.ref ? ai.heads.get(place.ref.change) : undefined
  const inRun = (ref: Ref | null): ref is ResultRef | RunRef => ref !== null && (ref.kind === 'result' || ref.kind === 'run')
  const subjects: Subject[] = []
  if (inRun(place.ref)) subjects.push(subjectOf('place', place.ref, focus.is, bi, ai))
  if (inRun(place.selection) && selection !== null && keyOf(place.selection) !== keyOf(place.ref)) subjects.push(subjectOf('selection', place.selection, selection.is, bi, ai))
  return {
    link: linkOf(place),
    place: { ref: keyOf(place.ref), area: place.area, selection: place.selection === null ? null : keyOf(place.selection), viewport: place.viewport, time: place.time },
    from: nav.left === null ? 'the place itself' : 'a detour',
    head: focus.head === null || at === undefined || !at.known ? null : { ...focus.head, read: at.value.read },
    subjects,
  }
}
