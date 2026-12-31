// The models and efforts the engine's own defaults name, in one place: a model that is replaced is
// one edit here. A vendor's row (vendors.ts) says what the engine uses which for. Nothing else in the
// engine spells a model for a seat. A --seats file names its own.

import type { SeatRule } from '../runtime.ts'

// Codex's model for the kit's default. Checked 12-14-26 on a ChatGPT login, Codex CLI 0.177.4:
// gpt-6.3-astra works; 6.3 sol, luna and terra are rejected. Effort high and xhigh are known good;
// max and ultra were accepted without an error but are unproven.
// gpt-6-luna (no .3) ran in codex exec on 12-16-26, per mambo's Codex lane logs; unproven in the engine.
export const CODEX_MODEL = 'gpt-6.3-astra'

// Efforts the engine itself pins. Everywhere else a seat rule names a model and no effort, so each
// call takes the one the kit asks for its role (runtime.ts: `rule.effort ?? opts.effort`); pinning an
// effort on a rule throws the kit's per-role, per-risk-tier choice away (issue #90: a pinned-high
// Codex implementer ran 789 s and took Codex's five-hour window from 9 to 65 percent).
// The one reviewer per task is the main quality gate: on Codex it stays high.
export const CODEX_REVIEW_EFFORT = 'high'
// The kit asks Haiku for its head checks with no effort; on Codex, which always takes one, they go low.
export const CODEX_HEAD_EFFORT = 'low'
// A free-form brief has no kit role to ask for an effort, so it carries its own defaults (brief.ts):
// Codex high, Claude high. Not used by any kit seat map.
export const CODEX_EFFORT = 'high'
export const CLAUDE_BRIEF_EFFORT = 'high'

// Claude's model for build and fix work, for a brief, and for a call that names none.
export const CLAUDE_MODEL = 'sonnet'
// The small call that brings Claude's figures up to date (claudeping.ts).
export const PING_MODEL = 'haiku'

// A Claude seat on the model and effort the script asks for.
export const CLAUDE_SEAT: SeatRule = { seat: 'claude' }
// The default's Claude seat for build and fix work: the model only, the effort is the kit's per role
// (Sonnet medium on the lean preset).
export const CLAUDE_BUILD: SeatRule = { seat: 'claude', model: CLAUDE_MODEL }

// What a run's Codex seats go to when Codex has no room and the paid-run ask named --fallback.
export const CLAUDE_FALLBACK: SeatRule = { seat: 'claude', model: 'opus', effort: 'high' }

// Codex seats: the model, and the kit's effort for the role.
export const CODEX_SEAT: SeatRule = { seat: 'codex', model: CODEX_MODEL }
export const CODEX_REVIEW_SEAT: SeatRule = { seat: 'codex', model: CODEX_MODEL, effort: CODEX_REVIEW_EFFORT }
export const CODEX_HEAD_SEAT: SeatRule = { seat: 'codex', model: CODEX_MODEL, effort: CODEX_HEAD_EFFORT }
