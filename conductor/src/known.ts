// "Not known": the one way the conductor says a fact could not be read (no gh, no network, a run
// folder that is gone, a records file that will not open). Every reader in this package returns a
// value of this shape or holds one, never a bare null and never a throw, so that the state (task 3)
// can treat a fact that is not known as poison: a step that leans on it is not known, never done and
// never not done (decision D6 of the plan). Pure.

export type NotKnown = { known: false; why: string }
export type Known<T> = { known: true; value: T } | NotKnown

export const known = <T>(value: T): Known<T> => ({ known: true, value })
export const notKnown = (why: string): NotKnown => ({ known: false, why })

export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
