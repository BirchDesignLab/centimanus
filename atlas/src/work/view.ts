// Where each step of a program stands, from three sources that know different things: the conductor
// (what the dependencies allow, and the engine's runs), GitHub (pull requests and their heads) and
// the assignments (who said they have it). The facts, the clock and the one look at the disk it needs
// (the runs of a folder a statement names) are passed in; it writes nothing and starts nothing.
//
// The seven things stay apart, each in a field of its own, because none of them stands in for
// another: a step can be ready and taken, held and not running, merged and still held. One answer is
// made from them, and it is about dispatch only: `clear` when the step is ready, nobody is offered it
// or holds it, and everything that says so is known. Whatever is not known, does not add up or cannot
// be read withholds, and every reason names where it comes from.

import path from 'node:path'
import { commandFor, engineArgs, stepFolder, waitingLines } from '../../../conductor/src/main.ts'
import { flagsOf } from '../../../conductor/src/make.ts'
import { doneName, mergedInto, unreadText } from '../../../conductor/src/facts.ts'
import type { PullRequest } from '../../../conductor/src/facts.ts'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import type { Need, Program, Step } from '../../../conductor/src/program.ts'
import type { Approval, Run } from '../../../conductor/src/runs.ts'
import { mayStart, queue, stateOf, unruled, unsettled } from '../../../conductor/src/state.ts'
import type { Facts, PrRef, QueueItem, StepState } from '../../../conductor/src/state.ts'
import { isRevision, keyOf } from '../ids.ts'
import type { ChangeRef } from '../ids.ts'
import type { Listing } from '../nav/index.ts'
import { mendOf, reviewOf } from './rest.ts'
import type { Mend, ReviewBranch } from './rest.ts'
import { settle } from './assignments.ts'
import type { Holder, Named, Offer, Ownership, Statement } from './assignments.ts'

// A statement recorded longer ago than this is marked old. It counts all the same.
export const OLD_AFTER_MS = 24 * 60 * 60 * 1000

export type Source = 'conductor' | 'pull requests' | 'engine runs' | 'assignments' | 'program'
export type Reason = { source: Source; text: string; records?: number[] }

// The newest head known of the step's branch, and the pull request that says it. Never a merge's commit.
export type Revision = { id: string; pull: number; state: PullRequest['state']; url: string }
// `branch` is the step's own, or one a statement names. `head` is null when it was read without one. `fork`: whether that
// branch is another repository's, null where gh did not say.
export type PullEvidence = { branch: string; number: number; url: string; state: PullRequest['state']; base: string; head: string | null; mergedAt: string | null; fork: boolean | null }
// `cameTo` is what the run's own reader reported. It is not a check that somebody ran. `review` is there
// for a finished review of the engine's that did not approve: what it says is next, and why.
export type RunEvidence = { run: string; folder: string; is: 'live' | 'ended' | 'died' | 'never began' | 'not known'; how: string | null; cameTo: string | null; why?: string; review?: { next: 'adjudicate' | 'fresh-review'; why: string | null } }
export type Process = { seen: 'live' | 'ended' | 'none' | 'not known'; runs: string[]; lookedIn: string[]; text: string }

// How a statement stands beside the head known now. Said of another revision, it accepts nothing about
// this one, and its sayer still holds the work.
export type About = 'this head' | 'another revision' | 'no revision said' | 'head not known'
export type Told = { who: string; request: string; says: 'offer' | 'accept'; records: number[]; recorded: number; old: boolean; about: About }

// The start as a program takes it, with no shell between: the engine's arguments from `brief` or `wave` on,
// what the step leaves for the developer to say, whether it names what follows a complete run, and the
// folder it is worked in (`engine folder` makes it from these four).
export type Launch = {
  args: string[]
  missing: { what: string; hole: string }[]
  then: 'push' | 'pr' | null
  place: { repo: string; branch: string; base: string; at: string }
}

export type StepView = {
  step: string
  kind: Step['kind']
  change: ChangeRef
  // As the program has them: what the step is, what it needs, the vendor of a session and the cap of its
  // paid call. What draws the steps' threads.
  what: string | null
  needs: Need[]
  on: 'claude' | 'codex' | null
  cap: number | null
  branch: string | null
  // The start it would have, whatever is against it now; null for a step of the developer's own. It is no word on
  // whether it may start: that is `dispatch` alone.
  launch: Launch | null
  revision: Known<Revision>
  eligibility: StepState
  // Of a step in review: what its runs left open beside the pull request, a review that did not approve or a run
  // that asks. `unsure`: that it is not known whether one of them did. Each null where there is none, and for a step
  // in any other state, which says it itself.
  unsettled: string | null
  unsure: string | null
  ownership: Known<Ownership>
  evidence: { pulls: Known<PullEvidence[]>; runs: Known<RunEvidence[]> }
  process: Process
  freshness: { records: number; pulls: number; runs: number; statements: Told[] }
  // `again`: only its newest run, which died, keeps it from being clear, and this is the launch it would have.
  // Never after a review or over finished work: the step's work is there then, and would be paid for twice.
  dispatch: { answer: 'clear'; reasons: []; command: string; launch: Launch } | { answer: 'withheld'; reasons: Reason[]; again?: { run: string; launch: Launch } }
  // The two other ways on, in the middle of a step (rest.ts): a red pull request mended, and a complete wave's
  // branch reviewed. Null where there is nothing of the kind to do.
  mend: Mend | null
  review: ReviewBranch | null
}

export type Read = { source: 'records' | 'pull requests' | 'engine runs'; at: number; known: boolean; cut: boolean; why?: string }

// One thing that waits on the developer, as the conductor's queue has it: `text` and `commands` are what
// `conduct status` prints for it. `asks` is a stopped run's questions.
export type Waiting = {
  kind: QueueItem['kind']
  step: string | null
  ruling: string | null
  text: string
  asks: string[]
  runId: string | null
  pull: PrRef | null
  commands: string[]
}
// `unsure`: why more may wait than the items. With none of either, nothing waits.
export type Queue = { items: Waiting[]; unsure: Reason[] }

export type View = {
  project: string
  program: string
  // The id of the program's record: another one is another version of the program.
  version: number
  // The branch that the steps' pull requests are to be merged into, and the one that the engine opens them into:
  // origin's default, null where that is not known.
  base: string
  into: string | null
  at: number
  oldAfter: number
  sources: Read[]
  // What is wrong with the program as a whole. It withholds every step.
  problems: Reason[]
  // How many of the ready steps the conductor would start now: every clear step is clear by itself.
  atOnce: number
  room: number
  // The places of `atOnce` that nothing takes, ready steps or none.
  free: number
  steps: StepView[]
  waiting: Queue
}

export type Input = {
  project: string
  program: Program
  version: number
  // What is wrong with the program as it was read, when something is.
  problem: string | null
  // The records file it was read from, when a terminal would not find it by itself: the commands name it.
  db?: string
  facts: Facts
  // Every statement that is this program's or may be: see statementsIn in command.ts.
  statements: Known<Statement[]>
  read: { records: number; pulls: number; runs: number }
  at: number
  oldAfter?: number
  // The runs of a folder, and a name for it that is the same however the folder is written.
  runsIn: (folder: string) => Known<Run[]>
  sameFolder: (folder: string) => string
  // The commit a branch of the program's repository is at.
  tipOf: (branch: string) => Known<string>
  // Origin's default branch.
  into: Known<string>
  // Whether a review of a branch read all that its pull request would hold, or a part of it.
  coverOf: (branch: string, a: Approval) => Known<'whole' | 'part'>
}

/** The conductor's state in its own words, which begin with the state in some and not in others. */
export const stateText = (s: StepState): string => (s.reason.startsWith(`${s.kind}:`) ? s.reason : `${s.kind}: ${s.reason}`)

// ---------- the parts of one step ----------

const prOf = (p: PullRequest): PullEvidence => ({ branch: p.headRefName, number: p.number, url: p.url, state: p.state, base: p.baseRefName, head: p.headRefOid !== undefined && isRevision(p.headRefOid) ? p.headRefOid : null, mergedAt: p.mergedAt, fork: p.isCrossRepository ?? null })

// Everything known of a branch's pull requests. A list that is cut knows it only of a branch that was
// asked for by name, or that it shows to be merged into the base.
function pullsOf(branch: string, facts: Facts, base: string): Known<PullEvidence[]> {
  if (!facts.prs.known) return notKnown(`the pull request list is not known: ${facts.prs.why}`)
  const { byBranch, truncated, complete } = facts.prs.value
  const mine = byBranch.get(branch)
  if (truncated && !complete.has(branch) && mergedInto(mine, base) === undefined) return notKnown(`the pull request list is cut at its limit and branch ${branch} was not asked for by name${unreadText(facts.prs.value, branch)}`)
  return known((mine ?? []).map(prOf))
}

function revisionOf(step: Step, state: StepState, pulls: Known<PullEvidence[]>): Known<Revision> {
  if (step.branch === undefined) return notKnown('the step has no branch')
  if (!pulls.known) return pulls
  // Done by a merge, it is what was merged. Else an open pull request follows its branch, and a closed
  // one stays where it was.
  const merge = state.kind === 'done' ? pulls.value.find((p) => p.number === state.pr?.number) : undefined
  const open = pulls.value.filter((p) => p.state === 'OPEN')
  const newest = merge ?? open[0] ?? pulls.value[0]
  if (newest === undefined) return notKnown(`branch ${step.branch} has no pull request, so nothing says its head`)
  if (merge === undefined && new Set(open.map((p) => p.head)).size > 1) return notKnown(`the open pull requests of ${step.branch} stand at different commits: ${open.map((p) => `#${p.number}`).join(', ')}`)
  if (newest.head === null) return notKnown(`pull request #${newest.number} was read without its head commit`)
  return known({ id: newest.head, pull: newest.number, state: newest.state, url: newest.url })
}

function runOf(r: Run, folder: string): RunEvidence {
  const how = r.how.known ? r.how.value : null
  const cameTo = r.what.known ? r.what.value : null
  const unknown = (why: string): RunEvidence => ({ run: r.runId, folder, is: 'not known', how, cameTo, why })
  if (!r.ended.known) return unknown(r.ended.why)
  if (r.ended.value) {
    if (!r.how.known) return unknown(r.how.why)
    const next = r.next.known && how === 'returned' && (r.next.value === 'adjudicate' || r.next.value === 'fresh-review') ? r.next.value : null
    return { run: r.runId, folder, is: how === 'precondition' ? 'never began' : 'ended', how, cameTo, ...(next === null ? {} : { review: { next, why: r.review?.why ?? null } }) }
  }
  if (!r.ownerAlive.known) return unknown(r.ownerAlive.why)
  return { run: r.runId, folder, is: r.ownerAlive.value ? 'live' : 'died', how, cameTo }
}

// What the runs of the step's folder, and of every worktree a statement names, come to together.
function processOf(folders: string[], runs: Known<RunEvidence[]>): Process {
  const is = (seen: Process['seen'], these: RunEvidence[], text: string): Process => ({ seen, runs: these.map((r) => r.run), lookedIn: folders, text })
  if (folders.length === 0) return is('none', [], 'no process is looked for: the step is the developer\'s own')
  if (!runs.known) return is('not known', [], `not known: ${runs.why}`)
  const live = runs.value.filter((r) => r.is === 'live')
  if (live.length > 0) return is('live', live, `engine run ${live.map((r) => r.run).join(', ')} is live`)
  const unknown = runs.value.filter((r) => r.is === 'not known')
  if (unknown.length > 0) return is('not known', unknown, `not known of engine run ${unknown.map((r) => `${r.run}: ${r.why}`).join('; ')}`)
  // A run's id begins with when it was made.
  const newest = runs.value.filter((r) => r.is !== 'never began').sort((a, b) => (a.run < b.run ? 1 : -1))[0]
  const only = `Only engine runs of ${folders.join(' and ')} are looked at: work outside the engine does not show here`
  return newest === undefined ? is('none', [], `no process seen. ${only}`) : is('ended', [newest], `the newest engine run, ${newest.run}, ${newest.is}. ${only}`)
}

// ---------- the statements beside what is known now ----------

function toldOf(o: Ownership, revision: Known<Revision>, at: number, oldAfter: number): Told[] {
  const about = (said: string[]): About => (said.length === 0 ? 'no revision said' : !revision.known ? 'head not known' : said.includes(revision.value.id) ? 'this head' : 'another revision')
  return [
    ...o.holders.map((h): Told => ({ who: h.who, request: h.request, says: 'accept', records: h.records, recorded: h.at, old: at - h.at > oldAfter, about: about(h.revisions) })),
    ...o.offers.map((f): Told => ({ who: f.by, request: f.request, says: 'offer', records: f.records, recorded: f.at, old: at - f.at > oldAfter, about: about(f.revision === null ? [] : [f.revision]) })),
  ]
}

// A reason made of statements: it says which project they were filed under when it is not the program's.
type Say = (text: string, records: number[]) => Reason

const where = (x: Holder | Offer): string => [x.branch === null ? '' : ` on branch ${x.branch}`, x.worktree === null ? '' : ` in worktree ${x.worktree}`].join('')

function ownReasons(o: Ownership, told: Told[], said: Say): Reason[] {
  const marks = (says: Told['says'], x: Holder | Offer): string => {
    const t = told.find((y) => y.says === says && y.records[0] === x.records[0])
    return [t?.old ? '; the statement is old and still counts' : '', t?.about === 'another revision' ? '; it was said of another revision than the head known now' : ''].join('')
  }
  return [
    ...o.holders.map((h) => said(`${h.who} says they hold it${where(h)} (request ${h.request})${marks('accept', h)}`, h.records)),
    ...o.offers.map((f) => said(`it is offered to ${f.to} by ${f.by}${where(f)} (request ${f.request}), who has not accepted${marks('offer', f)}`, f.records)),
    ...o.trouble.map((t) => said(t.text, t.records)),
  ]
}

// ---------- the places the statements name ----------

// `busy`: a run is live there, or may be.
type Places = { pulls: PullEvidence[]; runs: RunEvidence[]; folders: string[]; reasons: Reason[]; busy: boolean }
const NOWHERE: Places = { pulls: [], runs: [], folders: [], reasons: [], busy: false }

// What is on the branches and in the worktrees named for a step, beside its own. Work given back may
// still be there, so a released request's are looked at too.
function placesOf(named: Named[], step: Step, folder: string, i: Input): Places {
  const out: Places = { pulls: [], runs: [], folders: [], reasons: [], busy: false }
  const seen = new Set([`branch ${step.branch}`, `worktree ${i.sameFolder(folder)}`])
  for (const n of named) {
    const at = path.resolve(i.program.repo, n.name)
    const key = n.what === 'branch' ? `branch ${n.name}` : `worktree ${i.sameFolder(at)}`
    if (seen.has(key)) continue
    seen.add(key)
    const say = (source: Source, text: string): unknown => out.reasons.push({ source, text: `${text}, which request ${n.request} named (record ${n.records.join(', ')}). If it is not this step's work, a void of what named it ends this` })
    if (n.what === 'branch') {
      const pulls = pullsOf(n.name, i.facts, i.program.base)
      if (!pulls.known) say('pull requests', `what is on branch ${n.name} is not known (${pulls.why})`)
      for (const p of pulls.known ? pulls.value : []) {
        out.pulls.push(p)
        if (p.state !== 'CLOSED') say('pull requests', `pull request #${p.number} is ${p.state.toLowerCase()} from branch ${n.name}`)
      }
    } else {
      out.folders.push(at.replace(/\\/g, '/'))
      const runs = i.runsIn(at)
      if (!runs.known) say('engine runs', `what ran in worktree ${n.name} is not known (${runs.why})`)
      const there = runs.known ? runs.value.map((x) => runOf(x, at.replace(/\\/g, '/'))) : []
      // As the conductor judges a step's own folder: a run that died is past once a later one there has ended.
      const newest = there.find((r) => r.is !== 'never began')
      if (!runs.known || there.some((r) => r.is === 'live' || r.is === 'not known')) out.busy = true
      for (const r of there) {
        out.runs.push(r)
        if (r.is === 'live' || r.is === 'not known' || (r.is === 'died' && r === newest)) say('engine runs', `engine run ${r.run} ${r.is === 'live' ? 'is live' : r.is === 'died' ? 'died' : `is not known to have ended (${r.why})`} in worktree ${n.name}`)
      }
    }
  }
  return out
}

// ---------- what waits ----------

function waitingOf(item: QueueItem, program: Program, find: string): Waiting {
  return {
    kind: item.kind,
    step: item.kind === 'ruling' ? null : item.step,
    ruling: item.kind === 'ruling' ? item.ruling : null,
    text: item.text,
    asks: item.kind === 'answer' ? item.asks : [],
    runId: 'runId' in item && item.runId !== '' ? item.runId : null,
    pull: item.kind === 'merge' || item.kind === 'red' ? item.pr : null,
    commands: waitingLines(item, program, find),
  }
}

// A step that is not known is in no queue, though something may wait on it: but for one whose run
// ended, which is there to be looked at.
const unseenBy = (states: StepState[]): Reason[] => states.flatMap((s): Reason[] => (s.kind === 'not known' && s.ended === undefined ? [{ source: 'conductor', text: `${s.step}: ${s.reason}` }] : []))

const launchOf = (step: Step, program: Program): Launch => ({
  ...engineArgs(step, program),
  then: step.then ?? null,
  place: { repo: program.repo, branch: step.branch ?? step.id, base: program.base, at: stepFolder(step, program) },
})

// ---------- the view ----------

export function viewOf(i: Input): View {
  const { project, program, facts, at } = i
  const oldAfter = i.oldAfter ?? OLD_AFTER_MS
  const states = stateOf(program, facts)
  const stateBy = new Map(states.map((s) => [s.step, s]))

  // The statements by the step they name. One that names no step may be about any of them.
  const byStep = new Map(program.steps.map((s) => [doneName(program, s.id), [] as Statement[]]))
  const strays = new Map<string, Statement[]>()
  const filedIn = new Map<number, string>()
  for (const s of i.statements.known ? i.statements.value : []) {
    filedIn.set(s.record, s.project)
    const mine = byStep.get(s.name)
    if (mine !== undefined) mine.push(s)
    // Dropped, a name that was put can be left: it is no step's, and nothing more can be said under it.
    else if (s.said.says !== 'put' || !s.said.dropped) strays.set(JSON.stringify([s.project, s.name]), [...(strays.get(JSON.stringify([s.project, s.name])) ?? []), s])
  }
  const said: Say = (text, records) => {
    const others = [...new Set(records.map((r) => filedIn.get(r)))].filter((p) => p !== undefined && p !== project)
    return { source: 'assignments', text: others.length === 0 ? text : `${text}; filed under project ${others.join(' and ')}, so what ends it is written with --project ${others.join(' or ')}`, records }
  }
  const owned = new Map(program.steps.map((s) => [s.id, settle(byStep.get(doneName(program, s.id)) ?? [])]))

  const problems: Reason[] = []
  if (i.problem !== null) problems.push({ source: 'program', text: i.problem })
  for (const [, statements] of [...strays].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const o = settle(statements)
    const open = [...o.holders, ...o.offers, ...o.trouble].flatMap((x) => x.records)
    if (open.length > 0) problems.push(said(`an assignment is filed as "${(statements[0] as Statement).name}", which is no step of a program kept there, so it may be about any step: release it, void it, or drop it if it was put`, [...new Set(open)].sort((a, b) => a - b)))
  }

  // One request id on two steps that are not done is one id for two things.
  const steps = new Map<string, string[]>()
  for (const [id, o] of owned) if (stateBy.get(id)?.kind !== 'done') for (const r of o.requests) steps.set(r, [...(steps.get(r) ?? []), id])
  for (const [request, on] of steps) {
    if (on.length < 2) continue
    for (const id of on) owned.get(id)?.trouble.push({ text: `request ${request} is used for two things: steps ${on.join(' and ')}. A void by who wrote the wrong one ends it`, records: (byStep.get(doneName(program, id)) ?? []).filter((s) => 'request' in s.said && s.said.request === request).map((s) => s.record).sort((a, b) => a - b) })
  }

  // Where the steps are worked on, beside their own branches and folders. A step of the developer's own is nowhere.
  const folders = new Map(program.steps.flatMap((s) => (s.kind === 'you' ? [] : [[s.id, stepFolder(s, program)] as const])))
  const places = new Map(program.steps.map((s) => [s.id, folders.has(s.id) ? placesOf(owned.get(s.id)?.named ?? [], s, folders.get(s.id) as string, i) : NOWHERE]))

  // Work under way that the conductor cannot see takes a place too: a step somebody holds, or one with
  // a run live or not known to have ended in a worktree named for it. In whatever state the step is:
  // a pull request open for review does not end the work. Only done does, or a release.
  const under = (s: StepState): boolean => s.kind !== 'done' && folders.has(s.step) && ((owned.get(s.step)?.holders.length ?? 0) > 0 || places.get(s.step)?.busy === true)
  const working = states.map((s): StepState => (under(s) ? { kind: 'running', step: s.step, runId: '', reason: 'held' } : s))
  const room = mayStart(working, program).length
  const busy = working.filter((s) => s.kind === 'running' || (s.kind === 'not known' && s.holdsSlot)).map((s) => s.step)

  const free = Math.max(0, program.atOnce - busy.length)

  const views = program.steps.map((step): StepView => {
    const state = stateBy.get(step.id) as StepState
    const mine = step.branch === undefined ? known([]) : pullsOf(step.branch, facts, program.base)
    const revision = revisionOf(step, state, mine)
    const folder = folders.get(step.id) ?? null
    const got = facts.runs.get(step.id) ?? known([])
    const named = places.get(step.id) ?? NOWHERE
    const pulls = mine.known ? known([...mine.value, ...named.pulls]) : mine
    const runs = got.known ? known([...got.value.map((r) => runOf(r, folder ?? '')), ...named.runs]) : got
    const ownership: Known<Ownership> = i.statements.known ? known(owned.get(step.id) as Ownership) : i.statements
    const told = ownership.known ? toldOf(ownership.value, revision, at, oldAfter) : []

    // A step that is done is not dispatched because it is done. What was left unreleased on it is
    // shown in its ownership and is no reason of its own.
    const reasons: Reason[] = []
    if (state.kind !== 'ready') reasons.push({ source: 'conductor', text: stateText(state) })
    else if (step.kind === 'you') reasons.push({ source: 'conductor', text: 'it is the developer\'s own to do, and is never dispatched' })
    else if (room === 0 && !busy.includes(step.id)) reasons.push({ source: 'conductor', text: `the program runs ${program.atOnce} at once, and ${busy.join(', ')} run, may be running or are held: one of them is to end first` })
    if (state.kind !== 'done') {
      if (!ownership.known) reasons.push({ source: 'assignments', text: `who holds it is not known: ${ownership.why}` })
      else reasons.push(...ownReasons(ownership.value, told, said))
      if (folder !== null) {
        for (const [other, o] of owned) {
          if (other === step.id || stateBy.get(other)?.kind === 'done') continue
          for (const n of o.named) if (n.open && (n.what === 'branch' ? n.name === step.branch : i.sameFolder(path.resolve(program.repo, n.name)) === i.sameFolder(folder))) reasons.push(said(`its ${n.what === 'branch' ? 'branch' : 'folder'} ${n.name} is named by request ${n.request} on step ${other}, which is open: release it, or void it if it names the wrong one`, n.records))
        }
        // The conductor counts an open one into the base, and one merged into it. Any other that is not
        // closed is work on the step all the same.
        for (const p of mine.known ? mine.value : []) if (p.state !== 'CLOSED' && (p.base !== program.base || (p.state === 'MERGED' && p.mergedAt === null))) reasons.push({ source: 'pull requests', text: `pull request #${p.number} is ${p.state.toLowerCase()} from its branch into ${p.base}${p.base === program.base ? ' with no time of its merge' : `, not ${program.base}`}: ${p.url}. If that is not this step's work, give the step another branch in the program` })
        reasons.push(...named.reasons)
      }
      reasons.push(...problems)
    }

    // Died, over no finished work, with nothing else against it, a place free, and ready if its runs are left out.
    const again = state.kind === 'stopped' && state.died && !state.isReview && !state.before && reasons.length === 1 && free > 0 && stateOf(program, { ...facts, runs: new Map([...facts.runs].filter(([id]) => id !== step.id)) }).find((s) => s.step === step.id)?.kind === 'ready'
      ? { again: { run: state.runId, launch: launchOf(step, program) } }
      : {}
    const against = reasons.slice(Number(state.kind !== 'ready'))
    const open = state.kind === 'in review' ? unsettled(facts.runs.get(step.id)) : { left: null, unsure: null }
    const asked = unruled(step, program, facts)
    const rulings = { reasons: asked.map(({ text }): Reason => ({ source: 'conductor', text })), commands: asked.filter((r) => r.known).flatMap(({ ruling, text }) => waitingLines({ kind: 'ruling', ruling, steps: [step.id], text }, program, flagsOf(project, i.db ?? null))) }

    const of = { step, program, state, runs: got, left: open.left, unsure: open.unsure, against, rulings, fork: (state.kind === 'in review' && mine.known && mine.value.find((p) => p.number === state.pr.number)?.fork) ?? null, place: launchOf(step, program).place, tip: step.branch === undefined ? notKnown('the step has no branch') : i.tipOf(step.branch), coverOf: (a: Approval) => i.coverOf(step.branch ?? '', a) }

    return {
      step: step.id,
      kind: step.kind,
      change: { kind: 'change', project, change: doneName(program, step.id) },
      what: step.what ?? null,
      needs: step.needs,
      on: step.on ?? null,
      cap: step.cap ?? null,
      branch: step.branch ?? null,
      launch: step.kind === 'you' ? null : launchOf(step, program),
      revision,
      eligibility: state,
      unsettled: open.left,
      unsure: open.unsure,
      ownership,
      evidence: { pulls, runs },
      process: processOf(folder === null ? [] : [folder, ...named.folders], runs),
      freshness: { ...i.read, statements: told },
      dispatch: reasons.length === 0 ? { answer: 'clear', reasons: [], command: commandFor(step, program), launch: launchOf(step, program) } : { answer: 'withheld', reasons, ...again },
      mend: mendOf(of),
      review: reviewOf(of),
    }
  })

  const lost = [i.statements, facts.rulings, facts.done].find((k) => !k.known)
  const unseen = views.find((v) => v.process.seen === 'not known')
  const sources: Read[] = [
    { source: 'records', at: i.read.records, known: lost === undefined, cut: false, ...(lost !== undefined && !lost.known ? { why: lost.why } : {}) },
    { source: 'pull requests', at: i.read.pulls, known: facts.prs.known, cut: facts.prs.known && facts.prs.value.truncated, ...(facts.prs.known ? {} : { why: facts.prs.why }) },
    { source: 'engine runs', at: i.read.runs, known: unseen === undefined, cut: false, ...(unseen === undefined ? {} : { why: `${unseen.step}: ${unseen.process.text}` }) },
  ]
  const waiting: Queue = { items: queue(states, program).map((w) => waitingOf(w, program, flagsOf(project, i.db ?? null))), unsure: [...problems, ...unseenBy(states)] }
  return { project, program: program.name, version: i.version, base: program.base, into: i.into.known ? i.into.value : null, at, oldAfter, sources, problems, atOnce: program.atOnce, room, free, steps: views, waiting }
}

// ---------- for the navigation ----------

/**
 * The keys of every ref the view can show, every head among its evidence with them, and the head known
 * of each change. Never complete: it is of one program, and it has no area, no head a branch stood at
 * before, and no run, since the engine's registration of one carries no commit. What is not in it may
 * be there all the same.
 */
export function listingOf(view: View): Listing {
  const keys = [keyOf({ kind: 'project', project: view.project })]
  const heads: Record<string, string> = {}
  for (const s of view.steps) {
    const key = keyOf(s.change)
    const pulls = s.evidence.pulls.known ? s.evidence.pulls.value : []
    if (s.revision.known) heads[key] = s.revision.value.id
    keys.push(key, ...[...new Set(pulls.flatMap((p) => (p.head === null ? [] : [p.head])))].map((revision) => keyOf({ ...s.change, revision })))
  }
  return { at: view.at, complete: false, keys, heads }
}
