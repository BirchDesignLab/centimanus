// The kit's default seat map: used when a run is given no --seats and its script is one of the
// kit's workflows (sdd-task, sdd-wave, branch-review). A script it does not describe gets no
// default, so a Claude-only script is never refused for want of Codex room.
//
// Ruled 11-24-26 (findings.md, RC-7; decision 20, "Claude builds, Codex checks"): build and fix
// seats are Claude Sonnet high, review seats Codex at high effort, and every other seat keeps the
// kit's own choice: a Claude rule with no model or effort leaves both to the script. The labels
// are the ones the kit's scripts give their calls (read in .claude/sdd-kit, kit 0.2.1):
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

export { KIT_SCRIPTS }
export const CODEX_MODEL = 'gpt-6.2-astra'

const build: SeatRule = { seat: 'claude', model: 'sonnet', effort: 'high' }
const check: SeatRule = { seat: 'codex', model: CODEX_MODEL, effort: 'high' }

export const KIT_SEATS: SeatMap = {
  default: { seat: 'claude' },
  rules: {
    'implementer*': build,
    'fixer-pre': build,
    'fixer-r1': build,
    'fixer-r2': build,
    fixer: build,
    'fixer-retry': build,
    review: check,
    're-review-r*': check,
    'reviewer*': check,
    're-reviewer': check,
  },
}

export const KIT_FALLBACK: SeatRule = { seat: 'claude', model: 'opus', effort: 'high' }

// The default for a kit script, known by kitName (kit.ts) from where it is installed, with the
// fallback when it was asked for. Null for a script the default does not describe.
export function kitSeats(name: string | null | undefined, o: { fallback?: boolean } = {}): SeatMap | null {
  if (!name || !KIT_SCRIPTS.includes(name)) return null
  return o.fallback ? { ...KIT_SEATS, codex: { ...KIT_SEATS.codex, fallback: KIT_FALLBACK } } : KIT_SEATS
}
