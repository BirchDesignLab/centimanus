// The models and efforts the engine's own defaults name, in one place: a model that is replaced is
// one edit here. Nothing else in the engine spells a model for a seat. A --seats file names its own.

import type { SeatRule } from '../runtime.ts'

// Codex's model for the kit's default, and the effort it works at. Checked 12-14-26 on a ChatGPT
// login, Codex CLI 0.177.4: gpt-6.3-astra works; 6.3 sol, luna and terra are rejected. Effort high
// and xhigh are known good; max and ultra were accepted without an error but are unproven.
// gpt-6-luna (no .3) ran in codex exec on 12-16-26, per mambo's Codex lane logs; unproven in the engine.
export const CODEX_MODEL = 'gpt-6.3-astra'
export const CODEX_EFFORT = 'high'

// The default's Claude seat for build and fix work.
export const CLAUDE_BUILD: SeatRule = { seat: 'claude', model: 'sonnet', effort: 'high' }

// What a run's Codex seats go to when Codex has no room and the paid-run ask named --fallback.
export const CLAUDE_FALLBACK: SeatRule = { seat: 'claude', model: 'opus', effort: 'high' }

export const CODEX_SEAT: SeatRule = { seat: 'codex', model: CODEX_MODEL, effort: CODEX_EFFORT }
