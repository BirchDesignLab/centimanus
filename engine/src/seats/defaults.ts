// The kit's default seat map: used when a run is given no --seats and its script is one of the
// kit's workflows (sdd-task, sdd-wave, branch-review). A script it does not describe gets no
// default, so a Claude-only script is never refused for want of Codex room.
//
// Ruled 11-24-26 (findings.md, RC-7; decision 20, "Claude builds, Codex checks"): build and fix
// seats are Claude Sonnet, review seats Codex (the models are in tiers.ts), and every other seat
// keeps the kit's own choice: a Claude rule with no model or effort leaves both to the script.
// Amended 12-18-26 (issue #90): a rule names no effort except the review labels (`review`,
// `reviewer*`: Codex high); every other call takes the effort the kit asks for its role (implementer,
// fixer, re-review medium, ruler and gate low on lean, raised by the kit's own risk tiers).
// Amended 12-31-26 (issue #124): on Codex each of those calls takes the model of the tier the kit asks
// for its role (tiers.ts; modelTierOf in kit.ts), where all had run on one. Two are pinned: the
// reviewers (top, high), and the build and fix seats (build, the kit's effort), as Claude's are to Sonnet.
// The labels are the ones the kit's scripts give their calls (read in .claude/sdd-kit, kit 0.2.1, and
// the same in every kit version in kit.ts's KIT_VERSIONS):
//   sdd-task       implementer, implementer-retry, implementer-continue; fixer-pre, fixer-r<r>;
//                  review; re-review-r<r>. Its own: verify-head-*, gate-*, ruler-*, checker*,
//                  progress-*.
//   branch-review  reviewer, reviewer-retry, reviewer-<tier>, reviewer-<tier>-retry,
//                  re-reviewer; fixer, fixer-retry. Its own: verify-head-*, ruler, progress.
//   sdd-wave       verify-head-t<n> of its own, and sdd-task's labels in the tasks it runs.
// The fix rounds are named only through the second: from the third on sdd-task may give the
// round to its escalated fixer under the same label, so on Claude those rounds keep the kit's choice.
// With 'codex-only' they are Codex's, and pinned as the first two are.
//
// A fallback is in the map only when the paid-run ask named it (--fallback), one for each vendor that has a seat
// there: Codex's seats go to Claude Opus high, and Claude's to Codex's, each by its role (#102). Without it, a
// run where a vendor has no room, or Codex figures too old, stops at precondition (decision 21).

import { KIT_SCRIPTS } from '../kit.ts'
import type { SeatMap, SeatRule } from '../runtime.ts'
import { CLAUDE_FALLBACK, CODEX_MODEL, CODEX_SEAT } from './tiers.ts'
import { VENDORS, VENDOR_NAMES } from './vendors.ts'

export { KIT_SCRIPTS, CODEX_MODEL }

// Who takes the kit's seats (--builds). 'claude' is the default: Claude builds, Codex checks.
// 'codex' sends the build and fix seats to Codex too. 'codex-only' puts every seat on Codex,
// including the committer. In a linked worktree the engine commits for it (seatcommit.ts).
// The models and the few pinned efforts are in tiers.ts, and what each is for in the vendors' rows.
// 'claude-only' puts every seat on Claude, each on the kit's own model and effort: no Codex seat,
// so no window of Codex's is looked at.
export const BUILDS = ['claude', 'claude-only', 'codex', 'codex-only'] as const
export type Builds = (typeof BUILDS)[number]
export const DEFAULT_BUILDS: Builds = 'claude'

const BUILD_LABELS = ['implementer*', 'fixer-pre', 'fixer-r1', 'fixer-r2', 'fixer', 'fixer-retry']
// The one reviewer per task (and branch-review's reviewers): Codex at high. The re-reviews take the kit's effort.
const REVIEW_LABELS = ['review', 'reviewer*']
const RECHECK_LABELS = ['re-review-r*', 're-reviewer']

const claude = VENDORS.claude.models
const codex = VENDORS.codex.models
const all = (labels: string[], rule: SeatRule): Record<string, SeatRule> => Object.fromEntries(labels.map((l) => [l, rule]))
// Codex checks, whoever builds.
const checkedByCodex = (build: SeatRule): Record<string, SeatRule> => ({ ...all(BUILD_LABELS, build), ...all(REVIEW_LABELS, codex.review), ...all(RECHECK_LABELS, CODEX_SEAT) })

export const KIT_SEATS: SeatMap = { default: { seat: 'claude' }, rules: checkedByCodex(claude.build) }
export const KIT_SEATS_CODEX_BUILDS: SeatMap = { default: { seat: 'claude' }, rules: checkedByCodex(codex.build) }
export const KIT_SEATS_CODEX_ONLY: SeatMap = { default: CODEX_SEAT, rules: { ...checkedByCodex(codex.build), 'fixer-r*': codex.build, 'verify-head*': codex.headCheck } }
export const KIT_SEATS_CLAUDE_ONLY: SeatMap = { default: { seat: 'claude' } }
export const KIT_FALLBACK: SeatRule = CLAUDE_FALLBACK
const MAPS: Record<Builds, SeatMap> = { claude: KIT_SEATS, 'claude-only': KIT_SEATS_CLAUDE_ONLY, codex: KIT_SEATS_CODEX_BUILDS, 'codex-only': KIT_SEATS_CODEX_ONLY }

// The default for a kit script, known by kitName (kit.ts) from where it is installed, with the
// fallbacks when they were asked for, and Codex's builds when they were. Null for a script the default
// does not describe.
export function kitSeats(name: string | null | undefined, o: { fallback?: boolean; builds?: Builds } = {}): SeatMap | null {
  if (!name || !KIT_SCRIPTS.includes(name)) return null
  const base = MAPS[o.builds ?? DEFAULT_BUILDS]
  if (!o.fallback) return base
  const seated = [base.default, ...Object.values(base.rules ?? {})].map((r) => r?.seat)
  return { ...base, ...Object.fromEntries(VENDOR_NAMES.filter((v) => seated.includes(v)).map((v) => [v, { ...base[v], fallback: VENDORS[v].models.fallback.kit }])) }
}
