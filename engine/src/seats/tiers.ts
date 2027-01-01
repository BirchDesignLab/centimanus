// The models and efforts the engine's own defaults name, in one place: a model that is replaced is
// one edit here. A vendor's row (vendors.ts) says what the engine uses which for. Nothing else in the
// engine spells a model for a seat. A --seats file names its own.

import type { Fallback, SeatRule } from '../runtime.ts'

// ---------- the tiers ----------
// A model tier is a job, named by the size of model it wants, and each vendor says which of its models fills
// each (ruled 12-31-26, #124). `probe`: head checks and pings. `small`: gates, checkers, the committer.
// `build`: implement, fix, look again. `top`: review and rule.
// It is not the kit's risk tier (`tier` in a task's args, `tiers` in a profile), which says how much care a
// task gets and may raise what its roles ask for.
export const MODEL_TIERS = ['probe', 'small', 'build', 'top'] as const
export type ModelTier = (typeof MODEL_TIERS)[number]
export const isModelTier = (v: unknown): v is ModelTier => (MODEL_TIERS as readonly unknown[]).includes(v)
// All four, for every vendor. `effort`: the tier's own, sent only where neither the rule nor the call
// names one.
export type TierModels = Record<ModelTier, { model: string; effort?: string }>

export const CLAUDE_TIERS: TierModels = { probe: { model: 'haiku' }, small: { model: 'haiku' }, build: { model: 'sonnet' }, top: { model: 'opus' } }

// Checked 12-14-26 on a ChatGPT login, Codex CLI 0.177.4: gpt-6.3-astra works; 6.3 sol, luna and terra
// are rejected. Effort high and xhigh are known good; max and ultra were accepted without an error but
// are unproven.
// gpt-6-luna (no .3) ran in plain codex exec on 12-16-26, and one read-only brief in the engine on
// 12-31-26 (scripts/probes/README.md). No kit role has run on it yet.
export const CODEX_TIERS: TierModels = {
  probe: { model: 'gpt-6-luna', effort: 'low' }, small: { model: 'gpt-6-luna', effort: 'low' },
  build: { model: 'gpt-6.3-astra' }, top: { model: 'gpt-6.3-astra', effort: 'high' },
}

// Codex's model for a brief.
export const CODEX_MODEL = CODEX_TIERS.build.model

// Efforts the engine itself pins. Everywhere else a seat rule names no effort, so each
// call takes the one the kit asks for its role (runtime.ts, sentOf); pinning an
// effort on a rule throws the kit's per-role, per-risk-tier choice away (issue #90: a pinned-high
// Codex implementer ran 789 s and took Codex's five-hour window from 9 to 65 percent).
// The one reviewer per task is the main quality gate: on Codex it stays high.
export const CODEX_REVIEW_EFFORT = 'high'
// A free-form brief has no kit role to ask for an effort, so it carries its own defaults (brief.ts):
// Codex high, Claude high. Not used by any kit seat map.
export const CODEX_EFFORT = 'high'
export const CLAUDE_BRIEF_EFFORT = 'high'

// Claude's model for build and fix work, for a brief, and for a call that names none.
export const CLAUDE_MODEL = CLAUDE_TIERS.build.model
// The small call that brings Claude's figures up to date (claudeping.ts).
export const PING_MODEL = CLAUDE_TIERS.probe.model

// A Claude seat on the model and effort the script asks for.
export const CLAUDE_SEAT: SeatRule = { seat: 'claude' }
// The default's Claude seat for build and fix work: the model only, the effort is the kit's per role
// (Sonnet medium on the lean preset).
export const CLAUDE_BUILD: SeatRule = { seat: 'claude', model: CLAUDE_MODEL }

// What a run's Codex seats go to when Codex has no room and the paid-run ask named --fallback.
export const CLAUDE_FALLBACK: SeatRule = { seat: 'claude', model: CLAUDE_TIERS.top.model, effort: 'high' }

// Codex seats: the tier the kit asks for the role, and its effort. The head checks are asked on Haiku
// with no effort, so they go at the probe tier's own.
export const CODEX_SEAT: SeatRule = { seat: 'codex', tier: 'role' }
// Build and fix work is pinned to the build tier, as Claude's is to Sonnet: a small ask never makes a
// small model write the code. The effort is the kit's per role.
export const CODEX_BUILD: SeatRule = { seat: 'codex', tier: 'build' }
export const CODEX_HEAD_SEAT: SeatRule = CODEX_SEAT
// The one reviewer is pinned, whatever the kit asks.
export const CODEX_REVIEW_SEAT: SeatRule = { seat: 'codex', tier: 'top', effort: CODEX_REVIEW_EFFORT }

// What a kit run's Claude seats go to when Claude has no room and --fallback was given (ruled 12-31-26, #102):
// the seats that build and fix to Codex's build seat, every round of a fix too, the one reviewer to its review
// seat, and all else by the role's tier. The effort is the one the kit asks for the role.
export const CODEX_FALLBACK: Fallback = { ...CODEX_SEAT, rules: { 'implementer*': CODEX_BUILD, 'fixer*': CODEX_BUILD, review: CODEX_REVIEW_SEAT, 'reviewer*': CODEX_REVIEW_SEAT } }
