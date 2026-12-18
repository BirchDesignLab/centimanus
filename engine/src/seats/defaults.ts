// The kit's default seat map: used when a run is given no --seats and its script is one of the
// kit's workflows (sdd-task, sdd-wave, branch-review). A script it does not describe gets no
// default, so a Claude-only script is never refused for want of Codex room.
//
// Ruled 11-24-26 (findings.md, RC-7; decision 20, "Claude builds, Codex checks"): build and fix
// seats are Claude Sonnet, review seats Codex (the models are in tiers.ts), and every other seat
// keeps the kit's own choice: a Claude rule with no model or effort leaves both to the script.
// Amended 12-18-26 (issue #90): a rule names no effort except the review labels (`review`,
// `reviewer*`: Codex high), and on Codex the head checks (low); every other call takes the effort the
// kit asks for its role (implementer, fixer, re-review medium, ruler and gate low on lean, raised by
// the kit's own risk tiers). The labels
// are the ones the kit's scripts give their calls (read in .claude/sdd-kit, kit 0.2.1, and the
// same in every kit version in kit.ts's KIT_VERSIONS):
//   sdd-task       implementer, implementer-retry, implementer-continue; fixer-pre, fixer-r<r>;
//                  review; re-review-r<r>. Its own: verify-head-*, gate-*, ruler-*, checker*,
//                  progress-*.
//   branch-review  reviewer, reviewer-retry, reviewer-<tier>, reviewer-<tier>-retry,
//                  re-reviewer; fixer, fixer-retry. Its own: verify-head-*, ruler, progress.
//   sdd-wave       verify-head-t<n> of its own, and sdd-task's labels in the tasks it runs.
// The fix rounds are named only through the second: from the third on sdd-task may give the
// round to its escalated fixer under the same label, so those rounds keep the kit's choice.
//
// Codex's fallback, Claude Opus high, is in the map only when the paid-run ask named it (--fallback):
// without it, a run where Codex has no room, or figures too old, stops at precondition (decision 21).

import { KIT_SCRIPTS } from '../kit.ts'
import type { SeatMap, SeatRule } from '../runtime.ts'
import { CLAUDE_BUILD, CLAUDE_FALLBACK, CODEX_HEAD_SEAT, CODEX_MODEL, CODEX_REVIEW_SEAT, CODEX_SEAT } from './tiers.ts'

export { KIT_SCRIPTS, CODEX_MODEL }

// Who takes the kit's seats (--builds). 'claude' is the default: Claude builds, Codex checks.
// 'codex' sends the build and fix seats to Codex too. 'codex-only' puts every seat on Codex, the
// kit's own gate, ruler and head checks included, except the committer (Codex cannot commit in a
// linked worktree), which stays Claude. The models
// and the few pinned efforts are in tiers.ts.
// 'claude-only' puts every seat on Claude, each on the kit's own model and effort: no Codex seat,
// so no window of Codex's is looked at.
export type Builds = 'claude' | 'claude-only' | 'codex' | 'codex-only'

const BUILD_LABELS = ['implementer*', 'fixer-pre', 'fixer-r1', 'fixer-r2', 'fixer', 'fixer-retry']
// The one reviewer per task (and branch-review's reviewers): Codex at high. The re-reviews take the kit's effort.
const REVIEW_LABELS = ['review', 'reviewer*']
const RECHECK_LABELS = ['re-review-r*', 're-reviewer']

function mapFor(builds: Builds): SeatMap {
  if (builds === 'claude-only') return { default: { seat: 'claude' } }
  const build: SeatRule = builds === 'claude' ? CLAUDE_BUILD : CODEX_SEAT
  return {
    default: builds === 'codex-only' ? CODEX_SEAT : { seat: 'claude' },
    rules: {
      ...Object.fromEntries(BUILD_LABELS.map((l) => [l, build])),
      ...Object.fromEntries(REVIEW_LABELS.map((l) => [l, CODEX_REVIEW_SEAT])),
      ...Object.fromEntries(RECHECK_LABELS.map((l) => [l, CODEX_SEAT])),
      // The kit asks Haiku for these with no effort; Codex always takes one, so they go low.
      ...(builds === 'codex-only' ? { 'verify-head*': CODEX_HEAD_SEAT } : {}),
      // Kit 1.7.0's committer, and from 1.7.1 its one after each fixer round (committer-pre, committer-r<n>), for a task whose implementer cannot write git (commit "controller"): a
      // Codex seat cannot commit in a linked worktree either, so it is Claude, on the kit's own model.
      ...(builds === 'codex-only' ? { 'committer*': { seat: 'claude' } } : {}),
    },
  }
}

export const KIT_SEATS: SeatMap = mapFor('claude')
export const KIT_SEATS_CODEX_BUILDS: SeatMap = mapFor('codex')
export const KIT_SEATS_CODEX_ONLY: SeatMap = mapFor('codex-only')
export const KIT_SEATS_CLAUDE_ONLY: SeatMap = mapFor('claude-only')
export const KIT_FALLBACK: SeatRule = CLAUDE_FALLBACK

// The default for a kit script, known by kitName (kit.ts) from where it is installed, with the
// fallback when it was asked for, and Codex's builds when they were. Null for a script the default
// does not describe.
export function kitSeats(name: string | null | undefined, o: { fallback?: boolean; builds?: Builds } = {}): SeatMap | null {
  if (!name || !KIT_SCRIPTS.includes(name)) return null
  const base = o.builds === 'codex-only' ? KIT_SEATS_CODEX_ONLY : o.builds === 'codex' ? KIT_SEATS_CODEX_BUILDS : o.builds === 'claude-only' ? KIT_SEATS_CLAUDE_ONLY : KIT_SEATS
  return o.fallback ? { ...base, codex: { ...base.codex, fallback: KIT_FALLBACK } } : base
}
