// The two ways on in the middle of a step that are not its start: its pull request is mended, and its branch is
// reviewed. Each is clear, or withheld with why, or null where there is nothing of the kind to do. Pure: the
// runs, what stands against any work on the step, and the commit its branch is at are passed in.
//
// Both are a paid run in the step's folder, so neither is clear while somebody holds the step, while a run is out
// there or a stopped one is not settled, or while any of that is not known. `run` is the step's newest run: whoever
// goes by an answer from a moment ago sees by it that another one has come and gone since.

import { isRed } from '../../../conductor/src/checks.ts'
import type { Standing } from '../../../conductor/src/checks.ts'
import { apart, openLines, quote, reviewArgs, reviewCommand } from '../../../conductor/src/main.ts'
import type { Program, Step } from '../../../conductor/src/program.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { vendorOf } from '../../../conductor/src/forecast.ts'
import type { Approval, Run } from '../../../conductor/src/runs.ts'
import { NOT_WHOLE, began, cameTo, isReviewRun, unfinished, waveOf } from '../../../conductor/src/state.ts'
import type { StepState } from '../../../conductor/src/state.ts'
import type { Launch, Reason } from './view.ts'

// `on`: who mends it, null where the person is to say: with conflicts Claude, since a Codex seat cannot end a
// merge from a worktree, else the vendor that built it. `standing`: what is to be mended, at which commit.
// `commands`: the free ones that settle a branch that is not at that commit.
type Vendor = 'claude' | 'codex'
export type Mend = { answer: 'clear'; on: Vendor | null; pull: number; standing: Standing; run: string | null; place: Launch['place'] } | { answer: 'withheld'; reasons: Reason[]; commands: string[] }
// `on`: who reviews, where the step names one, else null: the engine goes by who built, and where it cannot tell it
// asks. `builds`: who the step says builds it. `pull`: its red pull request, which the push updates, with the commit
// it stands at. `head`: the commit that would be reviewed, the same one where there is a pull request. `commands`: the
// free ones: what opens the pull request of a commit that is approved already, what settles a branch that is not where
// its pull request is, or what the engine says of a run of which it is not known or that is to be gone on from.
export type ReviewBranch = { answer: 'clear'; command: string; launch: Launch; on: Vendor | null; builds: Vendor | null; pull: { number: number; head: string } | null; head: string; run: string } | { answer: 'withheld'; reasons: Reason[]; commands: string[] }

export type Of = {
  step: Step
  program: Program
  state: StepState
  runs: Known<Run[]>
  // Why it is not known whether the step's runs left something open beside its pull request (unsettled, state.ts).
  unsure: string | null
  // What stands against any work on the step but the conductor's state of it: who holds it, runs elsewhere.
  against: Reason[]
  place: Launch['place']
  // The commit the step's branch is at.
  tip: Known<string>
  // Whether a review read all that the step's pull request would hold, or a part of it.
  coverOf: (a: Approval) => Known<'whole' | 'part'>
}

const redOf = (s: StepState): Extract<StepState, { kind: 'in review' }> | null => (s.kind === 'in review' && isRed(s.standing) ? s : null)
const builderOf = (step: Step): Vendor | null => {
  const built = vendorOf(step)
  return built === 'not said' ? null : built
}
const says = (text: string, source: Reason['source'] = 'engine runs'): Reason => ({ source, text })

// A branch that is not where its red pull request is, in the words and with the commands of a mending, for both.
function apartOf({ step, program }: Of, pull: number, head: string, tip: string): { answer: 'withheld'; reasons: Reason[]; commands: string[] } {
  const { says: where, commands } = apart(step, program, pull, head, tip)
  return { answer: 'withheld', reasons: [says(where, 'pull requests')], commands }
}

const noHead = (pull: number): Reason => says(`gh did not say which commit pull request #${pull} stands at`, 'pull requests')

export function mendOf(o: Of): Mend | null {
  const { step, state, runs, unsure, against, place, tip } = o
  const red = redOf(state)
  if (!red?.standing) return null
  const { standing, after, pr } = red
  const reasons = [...against]
  if (after) reasons.push(says(`its newest run, ${after.runId}, ${after.died ? 'died' : `ended without finishing (${after.how})`}: that is settled first`))
  if (unsure !== null) reasons.push(says(unsure))
  if (standing.head === null) reasons.push(noHead(pr.number))
  if (reasons.length > 0) return { answer: 'withheld', reasons, commands: [] }
  // A tip that is not known is left to the look, which makes the folder first, and the branch with it.
  if (tip.known && standing.head !== null && tip.value !== standing.head) return apartOf(o, pr.number, standing.head, tip.value)
  const on = standing.conflicts === 'yes' ? 'claude' : builderOf(step)
  return { answer: 'clear', on, pull: pr.number, standing, run: (runs.known && runs.value.find(began)?.runId) || null, place }
}

// Whether two words name one commit: a review's args may have it in short.
const same = (a: string, b: string): boolean => Math.min(a.length, b.length) >= 7 && (a.startsWith(b) || b.startsWith(a))

/**
 * Of a wave that is complete by the newest run of it, with no later run unsettled, and whose branch has no review of
 * the commit it is at, with no pull request or one that is red at that very commit. A review that did not approve is
 * made anew once the branch has another commit than those it had; until then what it left is the person's to settle.
 * One that died is made again as it is.
 *
 * A commit that is approved is not reviewed again, and is pushed by hand only where the review's kept result says so and
 * it read the whole branch. Where one of the two is not known, that is said and neither is offered; a review that read a
 * part only is none of the branch.
 */
export function reviewOf(o: Of): ReviewBranch | null {
  const { step, program, state, runs, against, place, tip, coverOf } = o
  if (step.kind !== 'wave' || !runs.known) return null
  const noPull = state.kind === 'waits' && state.blockers.some((b) => b.on === 'pull-request')
  if (!noPull && redOf(state) === null && !(state.kind === 'stopped' && state.isReview) && !(state.kind === 'not known' && state.ended !== undefined)) return null
  const all = runs.value.filter(began)
  const [newest, wave, last, seen] = [all[0], waveOf(all), all.find((r) => !isReviewRun(r)), all.find(isReviewRun)]
  if (!newest || !wave || !last) return null
  const no = (reasons: Reason[], commands: string[] = []): ReviewBranch => ({ answer: 'withheld', reasons, commands })
  if (against.length > 0) return no(against)
  // What the engine says of a run, and how it is gone on from. One that waits to be looked at has that command already.
  const wait = (run: string): string[] => (state.kind === 'not known' ? [] : [`npm run engine -- wait ${quote(run, 'the run id')}`])
  const [half, open] = [unfinished(wave), unfinished(last)]
  if (half !== null) return no([says(`${NOT_WHOLE}: ${half}. That is gone on from first`)], wait(wave.runId))
  if (open !== null) return no([says(`${open}: that is settled first`)], wait(last.runId))
  if (!tip.known) return no([says(tip.why)])
  const head = tip.value
  const red = redOf(state)
  const pull = red && { number: red.pr.number, head: red.standing?.head ?? null }
  if (pull?.head === null) return no([noHead(pull.number)])
  if (pull && pull.head !== head) return apartOf(o, pull.number, pull.head as string, head)
  if (seen) {
    const got = cameTo(seen)
    const commits = seen.commits ?? { head: null, all: [] }
    if (got.is === 'not known') return no([says(`what review ${seen.runId} came to is not known${seen.what.known ? '' : `: ${seen.what.why}`}`)], wait(seen.runId))
    if (got.is === 'approved' && commits.head === null) return no([says(`which commit review ${seen.runId} approved is not known`)])
    if (got.is === 'approved' && same(commits.head as string, head)) {
      const approved = `review ${seen.runId} approved ${head.slice(0, 12)}`
      if (!seen.approval?.sha) return no([says(`${approved} by its journal alone: its kept result is gone, so whether it did is not known`)], wait(seen.runId))
      const cover = coverOf(seen.approval)
      if (!cover.known) return no([says(`${approved}, where the branch is, and ${cover.why}`)], wait(seen.runId))
      if (cover.value === 'whole') return no([says(`${approved}, where the branch is${noPull ? ': what is missing is its pull request, which is free' : ''}`)], noPull ? openLines(step, program, place.branch, head) : [])
    }
    if (got.is !== 'approved' && !(seen.ended.known && !seen.ended.value)) {
      if (commits.all.length === 0) return no([says(`which commit review ${seen.runId} read is not known`)])
      if (commits.all.some((c) => same(c, head))) return no([says(`the branch is at ${head.slice(0, 12)}, which review ${seen.runId} had: ${got.is === 'not approved' ? 'settle what it left first. With a new commit the branch is reviewed anew' : 'go on from that one'}`)])
    }
  }
  const { args, missing } = reviewArgs(step, program)
  return { answer: 'clear', command: reviewCommand(step, program), launch: { args, missing, then: 'pr', place }, on: step.review === undefined || step.review === 'none' ? null : step.review, builds: builderOf(step), pull: pull && { number: pull.number, head }, head, run: newest.runId }
}
