// The conductor's reducer: from a program and the facts read this tick, each step's state, what waits
// on the developer, and what may start. Pure: no files, no process, no clock; the same inputs give the
// same output. The facts come from facts.ts and runs.ts (any of them may be "not known", known.ts);
// the plan's decisions D3 (state is derived every tick, never stored) and D6 (a fact that cannot be
// read never counts as done and never as not done) are what this file is.
//
// THE STATES: done, waits, ready, running, stopped, in review, not known.
//
// What each step kind is judged by
//   wave, session  its branch's pull requests (facts.prs) and the runs in its folder (facts.runs).
//   you            facts.done only (what the developer said with `conduct done`). A you step has no
//                  branch and no runs; a you step in facts.done is done whatever else is true.
//                  `conduct done` on a wave or session step is ignored: those are done by their merge.
//
// PRECEDENCE for a wave or session step, first that applies wins:
//   1. its PR list is not known                          -> not known
//   2. a pull request on its branch merged into program.base (mergedInto) -> done, whatever the runs say
//   3. the list is cut at its limit (truncated) and the branch was not asked for by name (facts.ts
//      completeBranches puts it in `complete`), whatever the list holds for it
//                                                        -> not known (a merged or an open one may be
//                                                           cut away)
//   4. the newest run's end, owner or outcome is not known, or the run list is not known
//                                                        -> not known. One case comes after 6 instead: a
//      run that returned and of which only what it came to cannot be read (a review an older engine called
//      complete, runs.ts). It is surely not running, so an open pull request is still there to merge, and
//      with none the step holds no slot and the run is in the queue to be looked at.
//   5. the newest run is live (not ended, owner alive)   -> running
//   6. an open pull request into program.base            -> in review (the newest such one). A PR open
//      into another branch is not this program's and is ignored. What its checks came to and whether it has
//      conflicts (facts.standings) is said with it and changes no state: what other steps hang on is the
//      merge. It changes what waits on the developer: see THE QUEUE below.
//      Runs that do not count, left out before "the newest" is taken: a run that ended at
//      `precondition` never began (the engine refused its launch), so the step falls to the run before
//      it, or to its needs. (A registered run whose folder and lock are both gone is left out by
//      runs.ts.)
//   7. the newest run ended without finishing            -> stopped. That is any `how` but "returned",
//      and "returned" whose outcome is stopped or parked; asks are the run's questions. A review whose next
//      is fresh-review or adjudicate is not approved and is stopped whatever its outcome says; it asks
//      nothing, and `review` says why. A run not ended
//      whose owner is dead died: stopped too, with died true and no questions, and `before` when the step's
//      work is there already, or may be: an earlier run of it is complete, or it is not known to be not.
//      A run that returned complete with no merged or open PR is not stopped: it is waits on the
//      developer (on: 'pull-request'), so it is never started again over finished work. Where that run is a
//      wave whose launch was to have its branch reviewed next, no review came of it: that is said, with
//      the command. Where it is another run, after a wave that is not complete by the newest run of it, that
//      is said in place of asking for the pull request.
//      A run that returned with no outcome (a script with no reader), or with an outcome of a kind this
//      reducer does not know, is not known: whether it finished cannot be told.
//   8. otherwise the needs decide (below).
// Where a merge is asked for (6), or a pull request to be opened (7), noteOf says what the step's newest
// review came to, whatever runs came after it. It changes no state.
// Running beats in review: a live run holds the checkout and a slot, so it must be seen first. In
// review beats stopped: the open pull request is the fact on GitHub, a stopped run's questions may
// be older than it.
//
// NEEDS (step 8, and for a you step after its own done check). Each need is evaluated on facts, never
// through the state of the step it names (so a step's runs being unknown does not poison merged:<it>):
//   merged:X, done:X (X wave/session)  holds when X's branch has a PR merged into the base
//   done:X (X you)                     holds when X is in facts.done
//   ruled:N                            holds when N is in facts.rulings
// Every need holds -> ready. Any need's fact is not known -> not known, even if another need is known
// not to hold (the plan's "never ready, never done", with the one rule that is simplest to say and to
// check: any input leaned on that is unknown makes the step unknown). Otherwise waits, with a blocker
// for each need that does not hold. A step not known only through its needs does not hold a slot; a
// step not known through its own PRs or runs may be running, so mayStart counts it as holding one, unless
// its newest run surely ended (4).
// A ready you step is the developer's to do: it is not started, it is in the queue.
//
// Facts.runs has an entry per step id with the runs already attached to that step by the caller (Task
// 4 knows which folder is a step's). A step with no entry has no runs: empty, not "not known".
//
// THE QUEUE of a step in review, by the commit its pull request stands at now (checks.ts)
//   a check failed, or it has conflicts   red, in place of the merge: what is wrong, and where the step's
//                                         newest run is one that stopped or died, that run by its name, so
//                                         that nobody starts a second one beside it
//   its checks still run                  nothing yet; the step's reason says that they run
//   passed, none, or not known            merge; the last two are said in its words, and so are a check that
//                                         waits for a person and one that failed in another run (checks.ts)
// Whether it has conflicts is not known while GitHub works it out: that is said and holds nothing back.
// Facts with no standing of it (a facts file of whatif) say nothing of its checks, and it is a merge.

import { isRed, standingText } from './checks.ts'
import type { Standing } from './checks.ts'
import { mergedInto, openInto, unreadText } from './facts.ts'
import type { PullRequest, PullRequests } from './facts.ts'
import { known, notKnown } from './known.ts'
import type { Known } from './known.ts'
import { order } from './program.ts'
import type { Need, Program, Step } from './program.ts'
import { notApproved } from './runs.ts'
import type { Review, Run } from './runs.ts'

export type Facts = {
  prs: Known<PullRequests>
  // Names of the `ruling` records in the project.
  rulings: Known<string[]>
  // Ids of the program's steps the developer said done.
  done: Known<string[]>
  // Per step id, the runs in that step's folder, newest first. No entry: none.
  runs: Map<string, Known<Run[]>>
  // By number, what the checks of the open pull requests into the base came to. Left out: not asked for.
  standings?: Map<number, Standing>
}

export type PrRef = { number: number; url: string }

// The earlier run that keeps a step whose newest run died from being started again. `complete` false: what
// it came to is not known.
export type Before = { runId: string; complete: boolean }

// The step's newest run, beside a red pull request, when it is one that stopped or died.
export type After = { runId: string; died: boolean; how: string }

// Who a need that does not hold waits on.
//   merge         a pull request of another step is to be merged (or opened, then merged); step, and pr
//                 when it is open
//   ruling        the developer has not ruled; ruling is the name
//   developer     a you step the developer has not said done; step
//   pull-request  the step's own finished run has no pull request: the developer opens one
export type Blocker = { on: 'merge' | 'ruling' | 'developer' | 'pull-request'; need: string; text: string; step?: string; ruling?: string; pr?: PrRef; runId?: string }

type Base = { step: string; reason: string }
export type StepState =
  | (Base & { kind: 'done'; by: 'merge' | 'said'; pr?: PrRef })
  | (Base & { kind: 'waits'; blockers: Blocker[] })
  | (Base & { kind: 'ready'; owner: 'conductor' | 'developer' })
  | (Base & { kind: 'running'; runId: string })
  // how is the way it ended, or what it came to when it returned stopped or parked; returned is
  // whether run_end's how was `returned`; next and stopPoint are the run's own (runs.ts): what a
  // `continue` accepts depends on them.
  | (Base & { kind: 'stopped'; runId: string; how: string; asks: string[]; died: boolean; returned: boolean; next: string | null; stopPoint: string | null; isReview?: true; review?: Review; before?: Before })
  // note: what its newest review came to. after: only there when it is red.
  | (Base & { kind: 'in review'; pr: PrRef; note?: string; standing?: Standing; after?: After })
  // ended: the step's newest run, when it surely ended and only what it came to is not known.
  | (Base & { kind: 'not known'; because: string[]; holdsSlot: boolean; ended?: string })

export type StateKind = StepState['kind']

export type QueueItem =
  // A pull request to merge.
  | { kind: 'merge'; step: string; pr: PrRef; note?: string; text: string }
  // A pull request that cannot be merged as it stands: a check failed, or it has conflicts.
  | { kind: 'red'; step: string; pr: PrRef; standing: Standing; note?: string; after?: After; text: string }
  // A you step whose needs hold.
  | { kind: 'you'; step: string; text: string }
  // A ruling that steps are ready but for. One item per ruling, steps in the program's order.
  | { kind: 'ruling'; ruling: string; steps: string[]; text: string }
  // A stopped run: what it asks, or for a review why it is not approved, and the run id to continue.
  | { kind: 'answer'; step: string; runId: string; asks: string[]; died: boolean; returned: boolean; how: string; next: string | null; stopPoint: string | null; isReview?: true; review?: Review; before?: Before; text: string }
  // A run that ended and of which it is not known what it came to: look at it.
  | { kind: 'look'; step: string; runId: string; text: string }
  // A finished run with no pull request: open one.
  | { kind: 'pull-request'; step: string; runId: string; text: string }

const ref = (p: PullRequest): PrRef => ({ number: p.number, url: p.url })
const uniq = (xs: string[]): string[] => [...new Set(xs)]

// ---------- facts about one step ----------

// The pull request merged into the base, or undefined when none; not known when the list is not
// known, or is cut, shows no such merge and the branch was not asked for by name.
function mergeFact(step: Step | undefined, program: Program, facts: Facts): Known<PullRequest | undefined> {
  if (step === undefined) return notKnown('there is no such step')
  if (step.branch === undefined) return notKnown(`step ${step.id} has no branch to find a pull request by`)
  if (!facts.prs.known) return notKnown(`the pull request list is not known: ${facts.prs.why}`)
  const prs = facts.prs.value.byBranch.get(step.branch)
  const merged = mergedInto(prs, program.base)
  if (merged !== undefined) return known(merged)
  if (facts.prs.value.truncated && !facts.prs.value.complete.has(step.branch)) return notKnown(`the pull request list is cut at its limit and branch ${step.branch} was not asked for by name${unreadText(facts.prs.value, step.branch)}, so whether it has another pull request is not known`)
  return known(undefined)
}

// The newest open pull request into the base, if the list has one. Only called with a known list.
const openPr = (step: Step, program: Program, facts: Facts): PullRequest | undefined => {
  if (!facts.prs.known || step.branch === undefined) return undefined
  return openInto(facts.prs.value.byBranch.get(step.branch), program.base)
}

// ---------- one need ----------

type Hold = { status: 'holds' } | { status: 'fails'; blocker: Blocker } | { status: 'unknown'; why: string }

function holdOf(n: Need, program: Program, facts: Facts, byId: Map<string, Step>): Hold {
  const label = `${n.kind}:${n.name}`
  if (n.kind === 'ruled') {
    if (!facts.rulings.known) return { status: 'unknown', why: `${label}: the rulings are not known: ${facts.rulings.why}` }
    if (facts.rulings.value.includes(n.name)) return { status: 'holds' }
    return { status: 'fails', blocker: { on: 'ruling', need: label, ruling: n.name, text: `the ruling "${n.name}" has not been made` } }
  }
  const target = byId.get(n.name)
  if (target === undefined) return { status: 'unknown', why: `${label}: there is no step "${n.name}"` }
  if (target.kind === 'you') {
    if (!facts.done.known) return { status: 'unknown', why: `${label}: what the developer said done is not known: ${facts.done.why}` }
    if (facts.done.value.includes(target.id)) return { status: 'holds' }
    return { status: 'fails', blocker: { on: 'developer', need: label, step: target.id, text: `${target.id} has not been said done by the developer` } }
  }
  const merged = mergeFact(target, program, facts)
  if (!merged.known) return { status: 'unknown', why: `${label}: ${merged.why}` }
  if (merged.value !== undefined) return { status: 'holds' }
  const open = openPr(target, program, facts)
  if (open !== undefined) return { status: 'fails', blocker: { on: 'merge', need: label, step: target.id, pr: ref(open), text: `${target.id} has pull request #${open.number} open, not yet merged into ${program.base}` } }
  return { status: 'fails', blocker: { on: 'merge', need: label, step: target.id, text: `${target.id} has no pull request merged into ${program.base}` } }
}

/**
 * The rulings a step needs that are not made, in the words that its state has for it before it began, and of which of them
 * that is not known. Once a step began its state no longer looks at its needs. A merge or a `you` step it needs says when it
 * may begin; a ruling says what its work is to be, so what is paid for on it later waits for that too.
 */
export const unruled = (step: Step, program: Program, facts: Facts): { ruling: string; text: string; known: boolean }[] =>
  step.needs.filter((n) => n.kind === 'ruled').flatMap((n) => {
    const h = holdOf(n, program, facts, new Map())
    return h.status === 'holds' ? [] : [{ ruling: n.name, text: h.status === 'fails' ? h.blocker.text : h.why, known: h.status === 'fails' }]
  })

// ---------- one step ----------

type Verdict =
  | { is: 'none' }
  | { is: 'running'; runId: string }
  | { is: 'stopped'; runId: string; how: string; asks: string[]; died: boolean; returned: boolean; next: string | null; stopPoint: string | null; why?: string; isReview?: true; review?: Review; before?: Before }
  // half: that the step's wave did not come to complete, where the run is another one, after it; and wave, its run.
  | { is: 'finished'; runId: string; toReview?: string; half?: string; wave?: string }
  // ended: the run's id, when it surely ended and only what it came to is not known.
  | { is: 'unknown'; why: string; ended?: string }

// A run that ended at precondition never began: it does not count.
export const began = (r: Run): boolean => !(r.ended.known && r.ended.value && r.how.known && r.how.value === 'precondition')

// Why a review is not approved. Words a facts file gave as a question are its reason.
function reasonIn(run: Run): Review {
  const said = run.asks.known ? run.asks.value.join(' ') : ''
  return run.review ?? { why: said || (run.next.known && run.next.value === 'adjudicate' ? 'it left findings to rule on' : 'a fresh review is needed'), args: 'either', head: null }
}

// What a review came to, for the words beside a merge.
type CameTo = { is: 'approved' | 'not known' } | { is: 'not approved' | 'unfinished'; text: string }
export function cameTo(run: Run): CameTo {
  if (!run.ended.known || !run.how.known) return { is: 'not known' }
  if (!run.ended.value) return run.ownerAlive.known && !run.ownerAlive.value ? { is: 'unfinished', text: '(died)' } : { is: 'not known' }
  if (run.how.value !== 'returned') return { is: 'unfinished', text: `(${run.how.value ?? 'ended'})` }
  if (!run.next.known) return { is: 'not known' }
  if (notApproved(run.next.value)) return { is: 'not approved', text: reasonIn(run).why }
  if (!run.what.known) return { is: 'not known' }
  if (run.what.value === 'complete') return { is: 'approved' }
  if (run.what.value !== 'stopped' && run.what.value !== 'parked') return { is: 'not known' }
  const at = run.stopPoint.known && run.stopPoint.value !== null ? `stopped at ${run.stopPoint.value}` : run.what.value
  return { is: 'unfinished', text: `(${at})${run.asks.known && run.asks.value.length > 0 ? `, and asks: ${run.asks.value.join(' | ')}` : ''}` }
}

export const isReviewRun = (r: Run): boolean => r.isReview === true || (r.next.known && notApproved(r.next.value))

// A merge is the developer's, so what the newest review came to is said beside it, and that a run came
// after it. Nothing for an approval with no run after it, or where no run is known to be a review.
function noteOf(runs: Known<Run[]> | undefined): string {
  const counted = runs?.known ? runs.value.filter(began) : []
  const newest = counted[0]
  const other = newest !== undefined && !isReviewRun(newest) && newest.how.known && newest.how.value === 'returned' && !newest.what.known ? '; what its newest run came to is not known' : ''
  const i = counted.findIndex(isReviewRun)
  if (i === -1) return other
  const got = cameTo(counted[i] as Run)
  // After a run that a facts file gives, which may be a review itself, "its newest" would say too much.
  const later = i > 0
  switch (got.is) {
    case 'approved':
      return later ? `${other}; a run came after the review that approved it` : ''
    case 'not known':
      return `${other}${later ? '; a run came after a review, and whether that approved it is not known' : '; whether its newest review approved it is not known'}`
    case 'not approved':
      return `${other}; ${later ? 'a run came after a review that' : 'its newest review'} is not approved: ${got.text}`
    case 'unfinished':
      return `${other}; ${later ? 'a run came after a review that' : 'its newest review'} did not finish ${got.text}`
  }
}

function beforeIn(earlier: Run[]): Before | undefined {
  const complete = (r: Run): boolean => r.what.known && r.what.value === 'complete'
  // One that returned with no outcome is not known to be complete either, as in verdictOf.
  const notKnown = (r: Run): boolean => !r.what.known || (r.what.value === null && r.how.known && r.how.value === 'returned')
  const run = earlier.find(complete) ?? earlier.find(notKnown)
  return run && { runId: run.runId, complete: complete(run) }
}

// What the newest run of the step says.
function verdictOf(runs: Known<Run[]> | undefined): Verdict {
  if (runs === undefined) return { is: 'none' }
  if (!runs.known) return { is: 'unknown', why: `its runs are not known: ${runs.why}` }
  const run = runs.value.find(began)
  if (run === undefined) return { is: 'none' }
  const id = run.runId
  const isReview = run.isReview ? { isReview: true as const } : {}
  if (!run.ended.known) return { is: 'unknown', why: `run ${id}: whether it ended is not known: ${run.ended.why}` }
  if (!run.ended.value) {
    if (!run.ownerAlive.known) return { is: 'unknown', why: `run ${id}: whether its owner is alive is not known: ${run.ownerAlive.why}` }
    if (run.ownerAlive.value) return { is: 'running', runId: id }
    const before = beforeIn(runs.value.filter((r) => r !== run))
    return { is: 'stopped', runId: id, how: 'died', asks: [], died: true, returned: false, next: null, stopPoint: null, ...isReview, ...(before ? { before } : {}) }
  }
  if (!run.how.known) return { is: 'unknown', why: `run ${id}: how it ended is not known: ${run.how.why}` }
  const how = run.how.value ?? 'ended'
  if (!run.next.known) return { is: 'unknown', why: `run ${id}: what it said to do next is not known: ${run.next.why}` }
  if (!run.stopPoint.known) return { is: 'unknown', why: `run ${id}: where it stopped is not known: ${run.stopPoint.why}` }
  const next = run.next.value
  const stopPoint = run.stopPoint.value
  if (how !== 'returned') return { is: 'stopped', runId: id, how, asks: run.asks.known ? run.asks.value : [], died: false, returned: false, next, stopPoint, ...(run.why === undefined ? {} : { why: run.why }), ...isReview }
  if (notApproved(next)) return { is: 'stopped', runId: id, how: 'stopped', asks: [], died: false, returned: true, next, stopPoint, ...isReview, review: reasonIn(run) }
  if (!run.what.known) return { is: 'unknown', why: `run ${id}: what it came to is not known: ${run.what.why}`, ended: id }
  const what = run.what.value
  if (what === 'complete') {
    const wave = waveOf(runs.value.filter(began))
    const half = wave === undefined || wave === run ? null : unfinished(wave)
    return { is: 'finished', runId: id, ...(run.toReview === undefined ? {} : { toReview: run.toReview }), ...(half === null ? {} : { half: `${NOT_WHOLE}: ${half}`, wave: (wave as Run).runId }) }
  }
  if (what === 'stopped' || what === 'parked') {
    if (!run.asks.known) return { is: 'unknown', why: `run ${id}: what it asks is not known: ${run.asks.why}` }
    return { is: 'stopped', runId: id, how: what, asks: run.asks.value, died: false, returned: true, next, stopPoint, ...isReview }
  }
  return { is: 'unknown', why: what === null ? `run ${id} returned with no outcome, so whether it finished is not known` : `run ${id} came to "${what}", which this reader does not know` }
}

/** The run that says whether a step's wave is complete: the newest one of it, since one that was gone on from counts by the last of its runs. */
export const waveOf = (counted: Run[]): Run | undefined => counted.find((r) => r.isWave === true)
/** What a run did in place of coming to complete, or null where it did. */
export function unfinished(run: Run): string | null {
  const v = verdictOf(known([run]))
  if (v.is === 'finished') return null
  if (v.is === 'stopped') return `run ${run.runId} ${v.died ? 'died' : `ended without finishing (${v.how})`}`
  return v.is === 'unknown' ? v.why : `run ${run.runId} is running`
}
export const NOT_WHOLE = 'the newest run of its wave did not come to complete'

/**
 * What a step's runs left open, for whoever would take its open pull request for one that only waits to be merged.
 * `left`: its newest review did not approve or did not finish, or its newest run did not come to complete.
 * `unsure`: that this is not known of one of them, and why. Fields of their own, so that nobody reads either out of
 * the words beside a merge.
 */
export function unsettled(runs: Known<Run[]> | undefined): { left: string | null; unsure: string | null } {
  const review = runs?.known ? runs.value.filter(began).find(isReviewRun) : undefined
  const got = review && cameTo(review)
  const v = runs?.known ? verdictOf(runs) : undefined
  const unsure = got?.is === 'not known' ? 'whether its newest review approved it is not known' : v?.is === 'unknown' ? v.why : null
  if (got?.is === 'not approved') return { left: `its newest review is not approved: ${got.text}`, unsure }
  if (got?.is === 'unfinished') return { left: `its newest review did not finish ${got.text}`, unsure }
  return { left: v?.is === 'stopped' ? `its newest run ${v.runId} ${v.died ? 'died without finishing' : `ended without finishing (${v.how})`}${v.asks.length > 0 ? `, and asks: ${v.asks.join(' | ')}` : ''}` : null, unsure }
}

const NK = (step: string, because: string[], holdsSlot: boolean, ended?: string): StepState => {
  const b = uniq(because)
  return { kind: 'not known', step, reason: `not known: ${b.join('; ')}`, because: b, holdsSlot, ...(ended === undefined ? {} : { ended }) }
}

// The steps before the needs: done, in review, running, stopped, finished with no pull request, or
// not known, from the step's own facts. undefined when the needs decide.
function ownState(step: Step, program: Program, facts: Facts): StepState | undefined {
  if (step.kind === 'you') {
    if (!facts.done.known) return NK(step.id, [`what the developer said done is not known: ${facts.done.why}`], false)
    if (facts.done.value.includes(step.id)) return { kind: 'done', step: step.id, by: 'said', reason: 'the developer said it is done' }
    return undefined
  }
  const merged = mergeFact(step, program, facts)
  if (merged.known && merged.value !== undefined) return { kind: 'done', step: step.id, by: 'merge', pr: ref(merged.value), reason: `pull request #${merged.value.number} is merged into ${program.base}` }
  if (!merged.known) return NK(step.id, [merged.why], true)

  const verdict = verdictOf(facts.runs.get(step.id))
  if (verdict.is === 'unknown' && verdict.ended === undefined) return NK(step.id, [verdict.why], true)
  if (verdict.is === 'running') return { kind: 'running', step: step.id, runId: verdict.runId, reason: `run ${verdict.runId} is running` }
  const open = openPr(step, program, facts)
  const note = noteOf(facts.runs.get(step.id))
  if (open !== undefined) {
    const standing = facts.standings?.get(open.number)
    const after = isRed(standing) && verdict.is === 'stopped' ? { runId: verdict.runId, died: verdict.died, how: verdict.how } : undefined
    return { kind: 'in review', step: step.id, pr: ref(open), ...(note ? { note } : {}), ...(standing ? { standing } : {}), ...(after ? { after } : {}), reason: `pull request #${open.number} is open: ${open.url}${standingText(standing, program.base)}${note}` }
  }
  if (verdict.is === 'unknown') return NK(step.id, [verdict.why], false, verdict.ended)
  if (verdict.is === 'stopped') {
    const reason = verdict.died ? `run ${verdict.runId} died without finishing` : `run ${verdict.runId} ended without finishing (${verdict.how})${verdict.why === undefined ? '' : `: ${verdict.why}`}${verdict.review ? `: not approved, ${verdict.review.why}` : ''}${verdict.asks.length > 0 ? ` and asks ${verdict.asks.length} question${verdict.asks.length === 1 ? '' : 's'}` : ''}`
    return { kind: 'stopped', step: step.id, runId: verdict.runId, how: verdict.how, asks: verdict.asks, died: verdict.died, returned: verdict.returned, next: verdict.next, stopPoint: verdict.stopPoint, ...(verdict.isReview ? { isReview: true } : {}), ...(verdict.review ? { review: verdict.review } : {}), ...(verdict.before ? { before: verdict.before } : {}), reason }
  }
  if (verdict.is === 'finished') {
    const text = verdict.half !== undefined ? `run ${verdict.runId} finished, and ${verdict.half}. Not all of its work may be on branch ${step.branch ?? ''}: see to that one first (npm run engine -- wait ${verdict.wave})${note}` : verdict.toReview !== undefined ? `run ${verdict.runId} is complete, and its branch ${step.branch ?? ''} was not reviewed, so no pull request into ${program.base} was opened. To have it reviewed and opened: ${verdict.toReview}${note}` : `run ${verdict.runId} finished and branch ${step.branch ?? ''} has no open or merged pull request into ${program.base}: one is to be opened${note}`
    return { kind: 'waits', step: step.id, reason: text, blockers: [{ on: 'pull-request', need: `pull-request:${step.id}`, step: step.id, runId: verdict.runId, text }] }
  }
  return undefined
}

function stateOfStep(step: Step, program: Program, facts: Facts, byId: Map<string, Step>): StepState {
  const own = ownState(step, program, facts)
  if (own !== undefined) return own

  const blockers: Blocker[] = []
  const unknown: string[] = []
  for (const n of step.needs) {
    const h = holdOf(n, program, facts, byId)
    if (h.status === 'fails') blockers.push(h.blocker)
    else if (h.status === 'unknown') unknown.push(h.why)
  }
  if (unknown.length > 0) return NK(step.id, unknown, false)
  if (blockers.length > 0) return { kind: 'waits', step: step.id, blockers, reason: `waits: ${blockers.map((b) => b.text).join('; ')}` }
  if (step.kind === 'you') return { kind: 'ready', step: step.id, owner: 'developer', reason: 'its needs hold; the developer is to do it' }
  return { kind: 'ready', step: step.id, owner: 'conductor', reason: step.needs.length === 0 ? 'it needs nothing and has not been started' : 'its needs hold and it has not been started' }
}

/** Each step's state, in the program's order. */
export function stateOf(program: Program, facts: Facts): StepState[] {
  const byId = new Map<string, Step>()
  for (const s of program.steps) if (!byId.has(s.id)) byId.set(s.id, s)
  return program.steps.map((s) => stateOfStep(s, program, facts, byId))
}

// ---------- the queue ----------

/**
 * What waits on the developer, oldest first. There are no timestamps, so "oldest" is the step's place
 * in the program's order that respects needs (order() of program.ts): a step earlier in a chain is
 * older. Ties (a ruling several steps wait for sits at its first step; two items of one step) go by
 * kind (red, merge, answer, look, pull-request, you, ruling) and then pull request number ascending. A pull
 * request to merge, or one that is red, is a step in review; a you step is a ready you step; a ruling is one that a waits
 * step is held up by and nothing else (every other need holds); an answer is a stopped step; a look is
 * a step whose newest run ended with what it came to not known, and that has no pull request open.
 */
export function queue(states: StepState[], program: Program): QueueItem[] {
  const place = new Map<string, number>(order(program).steps.map((s, i) => [s.id, i]))
  const at = (id: string): number => place.get(id) ?? Number.MAX_SAFE_INTEGER
  const whatOf = new Map<string, string | undefined>(program.steps.map((s) => [s.id, s.what]))
  const items: QueueItem[] = []
  const rulings = new Map<string, string[]>()

  for (const s of states) {
    const label = whatOf.get(s.step) === undefined ? s.step : `${s.step} (${whatOf.get(s.step)})`
    if (s.kind === 'in review') {
      const said = `${standingText(s.standing, program.base)}${s.note ?? ''}`
      const note = s.note ? { note: s.note } : {}
      const { after, standing } = s
      if (standing && isRed(standing)) items.push({ kind: 'red', step: s.step, pr: s.pr, standing, ...note, ...(after ? { after } : {}), text: `pull request #${s.pr.number} for ${s.step} cannot be merged: ${s.pr.url}${said}${after ? `; its newest run, ${after.runId}, ${after.died ? 'died' : `ended without finishing (${after.how})`}: see to that one before another is started` : ''}` })
      else if (standing?.checks.is !== 'running') items.push({ kind: 'merge', step: s.step, pr: s.pr, ...note, text: `merge pull request #${s.pr.number} for ${s.step}: ${s.pr.url}${said}` })
    } else if (s.kind === 'ready' && s.owner === 'developer') items.push({ kind: 'you', step: s.step, text: `${label} is yours to do; then say it is done` })
    else if (s.kind === 'stopped') {
      const asks = s.asks.length > 0 ? `; it asks: ${s.asks.join(' | ')}` : ''
      items.push({ kind: 'answer', step: s.step, runId: s.runId, asks: s.asks, died: s.died, returned: s.returned, how: s.how, next: s.next, stopPoint: s.stopPoint, ...(s.isReview ? { isReview: true } : {}), ...(s.review ? { review: s.review } : {}), ...(s.before ? { before: s.before } : {}), text: `${s.step}: ${s.reason}${asks}` })
    } else if (s.kind === 'not known' && s.ended !== undefined) items.push({ kind: 'look', step: s.step, runId: s.ended, text: `${s.step}: ${s.reason}` })
    else if (s.kind === 'waits') {
      const pr = s.blockers.find((b) => b.on === 'pull-request')
      if (pr !== undefined && s.blockers.length === 1) items.push({ kind: 'pull-request', step: s.step, runId: pr.runId ?? '', text: `${s.step}: ${pr.text}` })
      else if (s.blockers.every((b) => b.on === 'ruling')) {
        for (const b of s.blockers) rulings.set(b.ruling ?? '', [...(rulings.get(b.ruling ?? '') ?? []), s.step])
      }
    }
  }
  for (const [ruling, steps] of rulings) {
    const sorted = [...steps].sort((a, b) => at(a) - at(b))
    items.push({ kind: 'ruling', ruling, steps: sorted, text: `rule on "${ruling}"; ${sorted.join(', ')} ${sorted.length === 1 ? 'is' : 'are'} ready but for it` })
  }

  const rank = { red: 0, merge: 1, answer: 2, look: 3, 'pull-request': 4, you: 5, ruling: 6 } as const
  const first = (i: QueueItem): number => (i.kind === 'ruling' ? at(i.steps[0] ?? '') : at(i.step))
  const prNumber = (i: QueueItem): number => (i.kind === 'merge' || i.kind === 'red' ? i.pr.number : 0)
  return items.sort((a, b) => first(a) - first(b) || rank[a.kind] - rank[b.kind] || prNumber(a) - prNumber(b) || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
}

// ---------- what may start ----------

/**
 * The ready wave and session steps that may be started now, in the program's order that respects
 * needs, at most program.atOnce less the steps that are running. A step not known through its own
 * pull requests or runs counts as running (it may be), but for one whose newest run surely ended.
 * you steps are never here: they are in the queue. A not-known PR list leaves every wave and session step not known, so nothing starts.
 */
export function mayStart(states: StepState[], program: Program): Step[] {
  const byId = new Map<string, StepState>(states.map((s) => [s.step, s]))
  const busy = states.filter((s) => s.kind === 'running' || (s.kind === 'not known' && s.holdsSlot)).length
  const room = Math.max(0, program.atOnce - busy)
  const ready = order(program).steps.filter((s) => s.kind !== 'you' && byId.get(s.id)?.kind === 'ready')
  return ready.slice(0, room)
}
