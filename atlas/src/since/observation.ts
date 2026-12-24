// One observation: what was read of a program and of the runs of its changes, and when. It is one JSON
// text, made of what `atlas work --json` and `atlas evidence --json` print:
//
//   { "v": 1, "at": <ms>, "work": <the view> | { "known": false, "why": "..." }, "evidence": [<a reading>, ...] }
//
// `at` is when the observation was finished, so nothing in it was read later. Reading one never throws
// and never mends: it gives the whole thing or the first reason it does not. A field this does not know
// is passed over, since the two commands may say more one day. Pure: no file, no clock.

import { known } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { runIdOf } from '../evidence/shape.ts'
import type { Evidence } from '../evidence/shape.ts'
import { momentOf } from '../evidence/words.ts'
import { isRevision, keyOf } from '../ids.ts'
import type { Ref } from '../ids.ts'
import type { Read } from '../nav/index.ts'
import type { Process, View } from '../work/view.ts'

export type Observation = { at: number; work: Known<View>; evidence: Evidence[] }

const VERSION = 1

class Refused extends Error {}
function refuse(why: string): never {
  throw new Refused(why)
}

// ---------- the shape ----------

// A check goes over a value and refuses with the path to what is wrong.
type Check = (v: unknown, at: string) => void
type Fields = Record<string, unknown>

const test = (is: (v: unknown) => boolean, what: string): Check => (v, at) => {
  if (!is(v)) refuse(`${at} is not ${what}`)
}
const text = test((v) => typeof v === 'string', 'a text')
const flag = test((v) => typeof v === 'boolean', 'true or false')
const whole = test((v) => Number.isSafeInteger(v), 'a whole number')
// No date can be written for a time beyond this.
const ms = test((v) => Number.isFinite(v) && Math.abs(v as number) <= 8.64e15, 'a time in ms')
// A time with no zone would be read as this machine's.
const stamp = test((v) => momentOf(v) !== null, 'a time in UTC, as 2026-12-10T12:00:00Z')
const commit = test((v) => typeof v === 'string' && isRevision(v), 'the full id of a commit')
const one = (...of: unknown[]): Check => test((v) => of.includes(v), `one of ${of.map((x) => JSON.stringify(x)).join(', ')}`)
const absent = test((v) => v === undefined, 'absent, as it is in what the view prints')
const orNull = (check: Check): Check => (v, at) => (v === null ? undefined : check(v, at))
const optional = (check: Check): Check => (v, at) => (v === undefined ? undefined : check(v, at))
const list = (check: Check): Check => (v, at) => {
  if (!Array.isArray(v)) return refuse(`${at} is not a list`)
  v.forEach((x, i) => check(x, `${at}[${i}]`))
}
const object = (v: unknown, at: string): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : refuse(`${at} is not an object`))
const fields = (of: Record<string, Check>): Check => (v, at) => {
  const o = object(v, at)
  for (const [name, check] of Object.entries(of)) check(Object.hasOwn(o, name) ? o[name] : undefined, `${at}.${name}`)
}
const knownOr = (check: Check): Check => (v, at) => {
  const o = object(v, at)
  flag(o.known, `${at}.known`)
  if (o.known === true) check(o.value, `${at}.value`)
  else text(o.why, `${at}.why`)
}

const ids = list(whole)
const reason = fields({ source: one('conductor', 'pull requests', 'engine runs', 'assignments', 'program'), text, records: optional(ids) })
const pr = fields({ number: whole, url: text })
const common = { request: text, branch: orNull(text), worktree: orNull(text), records: ids, at: ms, words: text }
const ownership = fields({
  holders: list(fields({ ...common, who: text, revisions: list(commit) })),
  offers: list(fields({ ...common, to: text, by: text, revision: orNull(commit) })),
  trouble: list(fields({ text, records: ids })),
  named: list(fields({ what: one('branch', 'worktree'), name: text, request: text, open: flag, records: ids })),
  requests: list(text),
  released: list(text),
  voided: ids,
  notes: list(text),
})
const blocker = fields({ on: one('merge', 'ruling', 'developer', 'pull-request'), need: text, text, step: optional(text), ruling: optional(text), pr: optional(pr), runId: optional(text) })
const BY_STATE = new Map<string, Check>([
  ['done', fields({ by: one('merge', 'said'), pr: optional(pr) })],
  ['waits', fields({ blockers: list(blocker) })],
  ['ready', fields({ owner: one('conductor', 'developer') })],
  ['running', fields({ runId: text })],
  ['stopped', fields({ runId: text, how: text, asks: list(text), died: flag, stopPoint: orNull(text), next: optional(orNull(text)), review: optional(fields({ why: text })) })],
  ['in review', fields({ pr, note: optional(text) })],
  ['not known', fields({ because: list(text) })],
])
const state: Check = (v, at) => {
  fields({ kind: one(...BY_STATE.keys()), step: text, reason: text })(v, at)
  BY_STATE.get((v as { kind: string }).kind)?.(v, at)
}
const dispatch: Check = (v, at) => {
  fields({ answer: one('clear', 'withheld'), reasons: list(reason) })(v, at)
  const { answer, reasons } = v as { answer: string; reasons: unknown[] }
  if ((answer === 'clear') !== (reasons.length === 0)) refuse(`${at} is ${answer} with ${reasons.length} reasons`)
}
const step = fields({
  step: text,
  kind: text,
  change: fields({ kind: one('change'), project: text, change: text, revision: absent }),
  branch: orNull(text),
  revision: knownOr(fields({ id: commit, pull: whole, state: text, url: text })),
  eligibility: state,
  ownership: knownOr(ownership),
  evidence: fields({
    pulls: knownOr(list(fields({ branch: text, number: whole, url: text, state: text, base: text, head: orNull(commit), mergedAt: orNull(text) }))),
    runs: knownOr(list(fields({ run: text, folder: text, is: one('live', 'ended', 'died', 'never began', 'not known'), how: orNull(text), cameTo: orNull(text), why: optional(text), review: optional(fields({ next: one('adjudicate', 'fresh-review'), why: orNull(text) })) }))),
  }),
  process: fields({ seen: one('live', 'ended', 'none', 'not known'), runs: list(text), lookedIn: list(text), text }),
  freshness: fields({ statements: list(fields({ who: text, request: text, says: one('offer', 'accept'), records: ids, about: one('this head', 'another revision', 'no revision said', 'head not known') })) }),
  dispatch,
})
const view = fields({
  project: text,
  program: text,
  at: ms,
  sources: list(fields({ source: one('records', 'pull requests', 'engine runs'), at: ms, known: flag, cut: flag, why: optional(text) })),
  problems: list(reason),
  atOnce: whole,
  room: whole,
  steps: list(step),
})

const outcome = { status: text, conclusion: orNull(text) }
const ref = (kind: string, more: Record<string, Check> = {}): Check => fields({ kind: one(kind), project: text, change: text, revision: commit, run: text, ...more })
const job = fields({ ...outcome, ref: ref('result', { result: text }), job: text, name: text, url: text, startedAt: orNull(stamp), completedAt: orNull(stamp), ran: one('in this attempt', 'in an earlier attempt', 'not started', 'not known') })
const run = fields({
  ...outcome,
  ref: ref('run'),
  run: text,
  attempt: whole,
  newestAttempt: knownOr(whole),
  workflow: fields({ id: text, path: text, name: text }),
  event: text,
  branch: orNull(text),
  url: text,
  createdAt: stamp,
  startedAt: orNull(stamp),
  filedUnder: commit,
  checkedOut: knownOr(commit),
  jobs: knownOr(fields({ complete: flag, why: orNull(text), total: orNull(whole), jobs: list(job) })),
})
const reading = fields({
  v: one(1),
  source: one('github actions'),
  at: ms,
  recorded: flag,
  asked: fields({ repo: text, project: text, change: text, revision: commit, run: orNull(text), attempt: orNull(whole), job: orNull(text) }),
  runs: knownOr(fields({ complete: flag, why: orNull(text), runs: list(run) })),
  elsewhere: list(fields({ run: text, attempt: whole, filedUnder: commit, url: text })),
  pulls: knownOr(list(fields({ number: whole, url: text, state: text, head: commit, mergedAs: orNull(knownOr(commit)) }))),
})

// ---------- what the shape does not say ----------

const key = (r: Ref, at: string): string => {
  try {
    return keyOf(r)
  } catch (e) {
    return refuse(`${at} names nothing: ${(e as Error).message}`)
  }
}

function once(names: string[], what: string): void {
  const twice = names.find((n, i) => names.indexOf(n) !== i)
  if (twice !== undefined) refuse(`${what} ${JSON.stringify(twice)} is there twice`)
}

// What a step's runs come to together, as the view says it in `process.seen`.
function seenOf(s: View['steps'][number]): Process['seen'] {
  const { runs } = s.evidence
  if (s.process.lookedIn.length === 0) return 'none'
  if (!runs.known) return 'not known'
  const is = new Set(runs.value.map((r) => r.is))
  return is.has('live') ? 'live' : is.has('not known') ? 'not known' : is.has('ended') || is.has('died') ? 'ended' : 'none'
}

// The view has rules for what is clear, and a file that breaks them was not printed by it.
function whyNotClear(s: View['steps'][number], v: View): string | null {
  const { pulls, runs } = s.evidence
  if (s.kind === 'you' || s.eligibility.kind !== 'ready' || s.eligibility.owner !== 'conductor') return `it is ${s.eligibility.kind === 'ready' ? "the developer's own" : s.eligibility.kind}`
  if (!s.ownership.known) return 'who holds it is not known'
  const { holders, offers, trouble } = s.ownership.value
  if (holders.length + offers.length + trouble.length > 0) return 'it is held, offered, or what was said of it does not add up'
  if (!pulls.known || pulls.value.some((p) => p.state !== 'CLOSED')) return 'its pull requests are not known, or one is not closed'
  if (!runs.known || runs.value.some((r) => r.is === 'live' || r.is === 'not known')) return 'an engine run is live there, or may be'
  if (s.process.seen === 'live' || s.process.seen === 'not known') return `something is at it, or may be: ${JSON.stringify(s.process.text)}`
  // The first folder is the step's own, and the conductor judges its runs. In another, named for the
  // step, a run that died is past once a later one there has ended. The newest is first.
  const elsewhere = s.process.lookedIn.slice(1).map((folder) => runs.value.find((r) => r.folder === folder && r.is !== 'never began'))
  if (elsewhere.some((r) => r?.is === 'died')) return 'an engine run died in a worktree named for it'
  const other = v.steps.find((x) => x.step !== s.step && x.eligibility.kind !== 'done' && x.ownership.known && x.ownership.value.named.some((n) => n.open && n.what === 'branch' && n.name === s.branch))
  if (other !== undefined) return `its branch is named by an open request on step ${other.step}`
  return v.problems.length > 0 ? 'the program has a problem' : v.room < 1 ? 'the program has room for none' : null
}

function checkView(v: View, at: number): void {
  key({ kind: 'project', project: v.project }, 'work.project')
  if (v.at > at) refuse('the work was read after the observation says it was finished')
  const late = v.sources.find((s) => s.at > v.at)
  if (late !== undefined) refuse(`work: its ${late.source} were read after the view was made`)
  once(v.sources.map((s) => s.source), 'work: the source')
  for (const s of ['records', 'pull requests', 'engine runs']) if (!v.sources.some((x) => x.source === s)) refuse(`work: nothing says when the ${s} were read`)
  once(v.steps.map((s) => s.step), 'work: the step')
  for (const s of v.steps) {
    const mine = key(s.change, `work: step ${s.step}`)
    if (s.change.project !== v.project || s.change.change !== `${v.program}/${s.step}`) refuse(`work: step ${s.step} is under the name of another change, ${mine}`)
    const why = s.dispatch.answer === 'clear' ? whyNotClear(s, v) : null
    if (why !== null) refuse(`work: step ${s.step} contradicts itself: a start is clear, and ${why}`)
    if (s.process.seen !== seenOf(s)) refuse(`work: step ${s.step} contradicts itself: what is seen at it is ${s.process.seen}, and its engine runs come to ${seenOf(s)}`)
  }
}

// A result shown on a commit it was not made on is the worst this could do, so every ref is held to
// what was asked for.
function checkReading(e: Evidence, at: number, what: string): void {
  if (e.at > at) refuse(`${what} was read after the observation says it was finished`)
  const { project, change, revision } = e.asked
  key({ kind: 'change', project, change, revision }, `${what}.asked`)
  if (!e.runs.known) return
  for (const r of e.runs.value.runs) {
    const mine: Ref = { kind: 'run', project, change, revision, run: runIdOf(r.run, r.attempt) }
    if (key(r.ref, `${what}: run ${r.run}`) !== key(mine, `${what}: run ${r.run}`)) refuse(`${what}: run ${r.run} attempt ${r.attempt} is under the name of another, ${keyOf(r.ref)}`)
    if (r.filedUnder !== revision) refuse(`${what}: run ${r.run} is filed under another commit than the one asked for`)
    if (!r.jobs.known) continue
    for (const j of r.jobs.value.jobs) if (key(j.ref, `${what}: job ${j.job}`) !== key({ ...mine, kind: 'result', result: j.job }, `${what}: job ${j.job}`)) refuse(`${what}: job ${j.job} is under the name of another, ${keyOf(j.ref)}`)
    once(r.jobs.value.jobs.map((j) => j.job), `${what}: the job`)
  }
  once(e.runs.value.runs.map((r) => keyOf(r.ref)), `${what}: the run`)
}

// Nothing the two commands print is nested nearly this deep, and what is could not be compared.
const DEEPEST = 60
function checkDepth(v: unknown): void {
  let level = [v]
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > DEEPEST) refuse(`it is nested more than ${DEEPEST} deep`)
    level = level.flatMap((x) => (typeof x === 'object' && x !== null ? Object.values(x) : []))
  }
}

function observationIn(source: string): Observation {
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch {
    refuse('it is not whole JSON')
  }
  checkDepth(raw)
  const o = object(raw, 'the observation')
  // Before the rest: another version may have other fields.
  if (o.v !== VERSION) refuse(o.v === undefined ? 'it has no version (v)' : `it is of version ${JSON.stringify(o.v)}, and this reads version ${VERSION}`)
  ms(o.at, 'at')
  const at = o.at as number
  // A view has no field `known`.
  const unread = Object.hasOwn(object(o.work, 'work'), 'known')
  if (unread) fields({ known: one(false), why: text })(o.work, 'work')
  else {
    view(o.work, 'work')
    checkView(o.work as View, at)
  }
  list(reading)(o.evidence, 'evidence')
  const readings = o.evidence as Evidence[]
  readings.forEach((e, i) => checkReading(e, at, `evidence[${i}]`))
  const projects = [...new Set([...(unread ? [] : [(o.work as View).project]), ...readings.map((e) => e.asked.project)])].sort()
  if (projects.length > 1) refuse(`it is of more than one project: ${projects.join(' and ')}`)
  return { at, work: unread ? (o.work as { known: false; why: string }) : known(o.work as View), evidence: readings }
}

/** The observation a text holds, whole, or why it is refused. */
export function readObservation(source: string): Read<Observation> {
  try {
    return { ok: true, value: observationIn(source) }
  } catch (e) {
    return { ok: false, why: e instanceof Refused ? e.message : `it cannot be read: ${String(e)}` }
  }
}

/** The text of an observation, for `readObservation`. */
export const writeObservation = (o: Observation): string => JSON.stringify({ v: VERSION, at: o.at, work: o.work.known ? o.work.value : o.work, evidence: o.evidence })
