// The effort each seat's adapter really sends, in one place: the adapters send it and the paid-run
// preview shows it, so what is shown is what is sent.

// Claude's Haiku takes no effort level.
export const takesEffort = (model: string | undefined): boolean => !(model && /haiku/i.test(model))

// What `claude` is given as --effort for this model, or undefined when it is given none.
export const claudeEffort = (model: string | undefined, effort: string | undefined): string | undefined => (effort && takesEffort(model) ? effort : undefined)

const CODEX_NAMES: Record<string, string> = { max: 'xhigh' }

// What `codex` is given as model_reasoning_effort, or undefined when it is given none.
export const codexEffort = (effort: string | undefined): string | undefined => (effort ? (CODEX_NAMES[effort] ?? effort) : undefined)
