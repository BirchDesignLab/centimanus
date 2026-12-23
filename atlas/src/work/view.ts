// Where each step of a program stands, from three sources that know different things: the conductor
// (what the dependencies allow, and the engine's runs), GitHub (pull requests and their heads) and
// the assignments (who said they have it). Pure: the facts and the clock are passed in.
//
// The seven things stay apart, each in a field of its own, because none of them stands in for
// another: a step can be ready and taken, held and not running, merged and still held. One answer is
// made from them, and it is about dispatch only: `clear` when the step is ready, nobody is offered it
// or holds it, and everything that says so is known. Whatever is not known, does not add up or cannot
// be read withholds, and every reason names where it comes from.

import { commandFor, stepFolder } from '../../../conductor/src/main.ts'
import { doneName } from '../../../conductor/src/facts.ts'
import type { PullRequest } from '../../../conductor/src/facts.ts'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import type { Program, Step } from '../../../conductor/src/program.ts'
import type { Run } from '../../../conductor/src/runs.ts'
import { mayStart, stateOf } from '../../../conductor/src/state.ts'
import type { Facts, StepState } from '../../../conductor/src/state.ts'
import { isRevision, keyOf } from '../ids.ts'
import type { ChangeRef } from '../ids.ts'
import { settle } from './assignments.ts'
import type { Holder, Offer, Ownership, Statement } from './assignments.ts'

// A statement recorded longer ago than this is marked old. It counts all the same.
export const OLD_AFTER_MS = 24 * 60 * 60 * 1000

export type Source = 'conductor' | 'pull requests' | 'engine runs' | 'assignments' | 'program'
export type Reason = { source: Source; text: string; records?: number[] }

// The newest head known of the step's branch, and the pull request that says it. Never a merge's commit.
export type Revision = { id: string; pull: number; state: PullRequest['state']; url: string }
export type PullEvidence = { number: number; url: string; state: PullRequest['state']; base: string; head: string | null; mergedAt: string | null }
// `cameTo` is what the run's own reader reported. It is not a check that somebody ran.
export type RunEvidence = { run: string; is: 'live' | 'ended' | 'died' | 'never began' | 'not known'; how: string | null; cameTo: string | null; why?: string }
export type Process = { seen: 'live' | 'ended' | 'none' | 'not known'; runs: string[]; lookedIn: string | null; text: string }

// How a statement stands beside the head known now. Said of another revision, it accepts nothing about
// this one, and its sayer still holds the work.
export type About = 'this head' | 'another revision' | 'no revision said' | 'head not known'
export type Told = { who: string; request: string; says: 'offer' | 'accept'; records: number[]; recorded: number; old: boolean; about: About }

export type StepView = {
  step: string
  kind: Step['kind']
  change: ChangeRef
  branch: string | null
  revision: Known<Revision>
  eligibility: StepState
  ownership: Known<Ownership>
  evidence: { pulls: Known<PullEvidence[]>; runs: Known<RunEvidence[]> }
  process: Process
  freshness: { records: number; pulls: number; runs: number; statements: Told[] }
  dispatch: { answer: 'clear'; reasons: []; command: string } | { answer: 'withheld'; reasons: Reason[] }
}

export type Read = { source: 'records' | 'pull requests' | 'engine runs'; at: number; known: boolean; cut: boolean; why?: string }

export type View = {
  project: string
  program: string
  at: number
  oldAfter: number
  sources: Read[]
  // What is wrong with the program as a whole. It withholds every step.
  problems: Reason[]
  // How many of the ready steps the conductor would start now: every clear step is clear by itself.
  atOnce: number
  room: number
  steps: StepView[]
}

export type Input = {
  project: string
  program: Program
  // The program record has more than one current version.
  split: boolean
  facts: Facts
  // Every statement kept under the program's name, whichever step it names.
  statements: Known<Statement[]>
  read: { records: number; pulls: number; runs: number }
  at: number
  oldAfter?: number
}

/** The conductor's state in its own words, which begin with the state in some and not in others. */
export const stateText = (s: StepState): string => (s.reason.startsWith(`${s.kind}:`) ? s.reason : `${s.kind}: ${s.reason}`)

// ---------- the parts of one step ----------

function pullsOf(step: Step, facts: Facts): Known<PullRequest[]> {
  if (step.branch === undefined) return known([])
  if (!facts.prs.known) return notKnown(`the pull request list is not known: ${facts.prs.why}`)
  const mine = facts.prs.value.byBranch.get(step.branch) ?? []
  if (mine.length === 0 && facts.prs.value.truncated && !facts.prs.value.complete.has(step.branch)) return notKnown(`the pull request list is cut at its limit and branch ${step.branch} is not in it`)
  return known(mine)
}

function revisionOf(step: Step, pulls: Known<PullRequest[]>): Known<Revision> {
  if (step.branch === undefined) return notKnown('the step has no branch')
  if (!pulls.known) return pulls
  // An open pull request follows its branch; a closed or merged one stays where it was.
  const open = pulls.value.filter((p) => p.state === 'OPEN')
  const newest = open[0] ?? pulls.value[0]
  if (newest === undefined) return notKnown(`branch ${step.branch} has no pull request, so nothing says its head`)
  if (new Set(open.map((p) => p.headRefOid)).size > 1) return notKnown(`the open pull requests of ${step.branch} stand at different commits: ${open.map((p) => `#${p.number}`).join(', ')}`)
  if (newest.headRefOid === undefined || !isRevision(newest.headRefOid)) return notKnown(`pull request #${newest.number} was read without its head commit`)
  return known({ id: newest.headRefOid, pull: newest.number, state: newest.state, url: newest.url })
}

function runOf(r: Run): RunEvidence {
  const how = r.how.known ? r.how.value : null
  const cameTo = r.what.known ? r.what.value : null
  const unknown = (why: string): RunEvidence => ({ run: r.runId, is: 'not known', how, cameTo, why })
  if (!r.ended.known) return unknown(r.ended.why)
  if (r.ended.value) return r.how.known ? { run: r.runId, is: how === 'precondition' ? 'never began' : 'ended', how, cameTo } : unknown(r.how.why)
  if (!r.ownerAlive.known) return unknown(r.ownerAlive.why)
  return { run: r.runId, is: r.ownerAlive.value ? 'live' : 'died', how, cameTo }
}

function processOf(step: Step, program: Program, runs: Known<RunEvidence[]>): Process {
  if (step.kind === 'you') return { seen: 'none', runs: [], lookedIn: null, text: 'no process is looked for: the step is the developer\'s own' }
  const lookedIn = stepFolder(step, program)
  if (!runs.known) return { seen: 'not known', runs: [], lookedIn, text: `not known: ${runs.why}` }
  const of = (...is: RunEvidence['is'][]): RunEvidence[] => runs.value.filter((r) => is.includes(r.is))
  const live = of('live')
  if (live.length > 0) return { seen: 'live', runs: live.map((r) => r.run), lookedIn, text: `engine run ${live.map((r) => r.run).join(', ')} is live` }
  const unknown = of('not known')
  if (unknown.length > 0) return { seen: 'not known', runs: unknown.map((r) => r.run), lookedIn, text: `not known of engine run ${unknown.map((r) => `${r.run}: ${r.why}`).join('; ')}` }
  const newest = of('ended', 'died')[0]
  const only = `Only engine runs of ${lookedIn} are looked at: work outside the engine does not show here`
  if (newest !== undefined) return { seen: 'ended', runs: [newest.run], lookedIn, text: `the newest engine run, ${newest.run}, ${newest.is === 'died' ? 'died' : 'ended'}. ${only}` }
  return { seen: 'none', runs: [], lookedIn, text: `no process seen. ${only}` }
}

// ---------- the statements beside what is known now ----------

function toldOf(o: Ownership, revision: Known<Revision>, at: number, oldAfter: number): Told[] {
  const about = (said: string[]): About => (said.length === 0 ? 'no revision said' : !revision.known ? 'head not known' : said.includes(revision.value.id) ? 'this head' : 'another revision')
  return [
    ...o.holders.map((h): Told => ({ who: h.who, request: h.request, says: 'accept', records: h.records, recorded: h.at, old: at - h.at > oldAfter, about: about(h.revisions) })),
    ...o.offers.map((f): Told => ({ who: f.by, request: f.request, says: 'offer', records: f.records, recorded: f.at, old: at - f.at > oldAfter, about: about(f.revision === null ? [] : [f.revision]) })),
  ]
}

const where = (x: Holder | Offer): string => [x.branch === null ? '' : ` on branch ${x.branch}`, x.worktree === null ? '' : ` in worktree ${x.worktree}`].join('')

function ownReasons(o: Ownership, told: Told[]): Reason[] {
  const marks = (says: Told['says'], x: Holder | Offer): string => {
    const t = told.find((y) => y.says === says && y.records[0] === x.records[0])
    return [t?.old ? '; the statement is old and still counts' : '', t?.about === 'another revision' ? '; it was said of another revision than the head known now' : ''].join('')
  }
  return [
    ...o.holders.map((h): Reason => ({ source: 'assignments', text: `${h.who} says they hold it${where(h)} (request ${h.request})${marks('accept', h)}`, records: h.records })),
    ...o.offers.map((f): Reason => ({ source: 'assignments', text: `it is offered to ${f.to} by ${f.by}${where(f)} (request ${f.request}), who has not accepted${marks('offer', f)}`, records: f.records })),
    ...o.trouble.map((t): Reason => ({ source: 'assignments', text: t.text, records: t.records })),
  ]
}

// ---------- the view ----------

export function viewOf(i: Input): View {
  const { project, program, facts, at } = i
  const oldAfter = i.oldAfter ?? OLD_AFTER_MS
  const states = stateOf(program, facts)
  const stateBy = new Map(states.map((s) => [s.step, s]))

  // The statements by the step they name.
  const prefix = doneName(program, '')
  const byStep = new Map<string, Statement[]>()
  for (const s of i.statements.known ? i.statements.value : []) {
    if (!s.name.startsWith(prefix)) continue
    const id = s.name.slice(prefix.length)
    byStep.set(id, [...(byStep.get(id) ?? []), s])
  }
  const owned = new Map(program.steps.map((s) => [s.id, settle(byStep.get(s.id) ?? [])]))

  const problems: Reason[] = []
  if (i.split) problems.push({ source: 'program', text: `program ${program.name} has more than one current version, and one of them was read` })
  for (const [id, statements] of [...byStep].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // A longer name is another program's (`<program>/<more>/<step>`): no step id has a slash.
    if (owned.has(id) || id.includes('/')) continue
    const o = settle(statements)
    const open = [...o.holders.flatMap((h) => h.records), ...o.offers.flatMap((f) => f.records), ...o.trouble.flatMap((t) => t.records)]
    if (open.length > 0) problems.push({ source: 'assignments', text: `an assignment names step "${id}", which the program does not have, so which step it is about is not known`, records: [...new Set(open)].sort((a, b) => a - b) })
  }

  // One request id on two steps that are not done is one id for two things.
  const steps = new Map<string, string[]>()
  for (const [id, o] of owned) if (stateBy.get(id)?.kind !== 'done') for (const r of o.requests) steps.set(r, [...(steps.get(r) ?? []), id])
  for (const [request, on] of steps) {
    if (on.length < 2) continue
    for (const id of on) owned.get(id)?.trouble.push({ text: `request ${request} is used for two things: steps ${on.join(' and ')}`, records: (byStep.get(id) ?? []).filter((s) => 'request' in s.said && s.said.request === request).map((s) => s.record).sort((a, b) => a - b) })
  }

  const room = mayStart(states, program).length
  const views = program.steps.map((step): StepView => {
    const state = stateBy.get(step.id) as StepState
    const pulls = pullsOf(step, facts)
    const revision = revisionOf(step, pulls)
    const got = facts.runs.get(step.id) ?? known([])
    const runs: Known<RunEvidence[]> = got.known ? known(got.value.map(runOf)) : got
    const ownership: Known<Ownership> = i.statements.known ? known(owned.get(step.id) as Ownership) : i.statements
    const told = ownership.known ? toldOf(ownership.value, revision, at, oldAfter) : []

    // A step that is done is not dispatched because it is done. What was left unreleased on it is
    // shown in its ownership and is no reason of its own.
    const reasons: Reason[] = []
    if (state.kind !== 'ready') reasons.push({ source: 'conductor', text: stateText(state) })
    else if (step.kind === 'you') reasons.push({ source: 'conductor', text: 'it is the developer\'s own to do, and is never dispatched' })
    else if (room === 0) reasons.push({ source: 'conductor', text: `the program runs ${program.atOnce} at once, and that many are running or may be` })
    if (state.kind !== 'done') {
      if (!ownership.known) reasons.push({ source: 'assignments', text: `who holds it is not known: ${ownership.why}` })
      else reasons.push(...ownReasons(ownership.value, told))
      // The conductor counts only pull requests into the base. An open one from this branch is work all the same.
      for (const p of pulls.known ? pulls.value : []) if (p.state === 'OPEN' && p.baseRefName !== program.base) reasons.push({ source: 'pull requests', text: `pull request #${p.number} is open from its branch into ${p.baseRefName}, not ${program.base}: ${p.url}` })
      reasons.push(...problems)
    }

    return {
      step: step.id,
      kind: step.kind,
      change: { kind: 'change', project, change: doneName(program, step.id) },
      branch: step.branch ?? null,
      revision,
      eligibility: state,
      ownership,
      evidence: { pulls: pulls.known ? known(pulls.value.map((p) => ({ number: p.number, url: p.url, state: p.state, base: p.baseRefName, head: p.headRefOid ?? null, mergedAt: p.mergedAt }))) : pulls, runs },
      process: processOf(step, program, runs),
      freshness: { ...i.read, statements: told },
      dispatch: reasons.length === 0 ? { answer: 'clear', reasons: [], command: commandFor(step, program) } : { answer: 'withheld', reasons },
    }
  })

  const lost = [i.statements, facts.rulings, facts.done].find((k) => !k.known)
  const unseen = views.find((v) => v.process.seen === 'not known')
  const sources: Read[] = [
    { source: 'records', at: i.read.records, known: lost === undefined, cut: false, ...(lost !== undefined && !lost.known ? { why: lost.why } : {}) },
    { source: 'pull requests', at: i.read.pulls, known: facts.prs.known, cut: facts.prs.known && facts.prs.value.truncated, ...(facts.prs.known ? {} : { why: facts.prs.why }) },
    { source: 'engine runs', at: i.read.runs, known: unseen === undefined, cut: false, ...(unseen === undefined ? {} : { why: `${unseen.step}: ${unseen.process.text}` }) },
  ]
  return { project, program: program.name, at, oldAfter, sources, problems, atOnce: program.atOnce, room, steps: views }
}

// ---------- for whoever keeps an address ----------

export type Listing = { at: number; complete: boolean; keys: string[]; heads: Record<string, string> }

/**
 * The keys of every ref the view can show, and the head known of each change. Not complete when a
 * source was not known or was cut, or a pull request was read without its head: a key that is not in
 * it may still name something. The engine's registration of a run carries no commit, so no run has a
 * ref and none is listed.
 */
export function listingOf(view: View): Listing {
  const keys = [keyOf({ kind: 'project', project: view.project })]
  const heads: Record<string, string> = {}
  let complete = view.sources.every((s) => s.known && !s.cut)
  for (const s of view.steps) {
    const key = keyOf(s.change)
    keys.push(key)
    if (s.revision.known) {
      keys.push(keyOf({ ...s.change, revision: s.revision.value.id }))
      heads[key] = s.revision.value.id
    } else if (s.evidence.pulls.known && s.evidence.pulls.value.length > 0) complete = false
  }
  return { at: view.at, complete, keys, heads }
}
