// The one form that takes a plan in: what is typed, what was looked at, and what is on its way. Kept outside
// the component, so that it is there after a look at a build. A look goes when a field changes: what is kept
// is what the page shows. What a plan is and what is wrong with one is the conductor's to say, not said here.

import { useSyncExternalStore } from 'react'
import type { PlanDraft, PlanLook, PlanWhat } from '../../../server/src/types.ts'
import { planKeep, planLook } from '../api.ts'
import type { BuildName } from './words.ts'

export type PlanFields = Record<keyof PlanWhat, string>
export type PlanBox = PlanFields & {
  open: boolean
  busy: 'look' | 'keep' | null
  seen: { look: PlanLook | null; problems: string[]; draft: PlanDraft | null } | null
  error: { lead: string; words: string } | null
}
const EMPTY: PlanBox = { file: '', program: '', repo: '', base: '', atOnce: '', open: false, busy: null, seen: null, error: null }

let box = EMPTY
const watching = new Set<() => void>()
function set(change: Partial<PlanBox>): void {
  box = { ...box, ...change }
  for (const tell of watching) tell()
}
const watch = (tell: () => void): (() => void) => {
  watching.add(tell)
  return () => watching.delete(tell)
}
export const usePlanBox = (): PlanBox => useSyncExternalStore(watch, () => box, () => box)

export const openPlan = (open: boolean): void => set({ open })
export const typePlan = (change: Partial<PlanFields>): void => {
  if (box.busy === null) set({ ...change, seen: null, error: null })
}

/** The fields as they are sent: a path in the quotes that Windows copies it with loses them, and an empty field is left out. */
export function planAsked(f: PlanFields): PlanWhat | null {
  const bare = (v: string): string => v.trim().replace(/^"(.*)"$/, '$1')
  const [file, program, repo, base, atOnce] = [bare(f.file), f.program.trim(), bare(f.repo), f.base.trim(), f.atOnce.trim()]
  if (!file || !program) return null
  return { file, program, ...(repo && { repo }), ...(base && { base }), ...(atOnce && { atOnce }) }
}

export async function lookAtPlan(): Promise<void> {
  if (box.busy !== null) return
  const what = planAsked(box)
  if (!what) return set({ seen: null, error: { lead: "Name the plan's file and the program first.", words: '' } })
  set({ busy: 'look', seen: null, error: null })
  try {
    const a = await planLook(what)
    set(a.ok ? { busy: null, seen: { look: a.look, problems: a.problems, draft: a.draft } } : { busy: null, error: { lead: 'The look did not work.', words: a.error } })
  } catch {
    set({ busy: null, error: { lead: 'The inbox did not answer.', words: '' } })
  }
}

/** Whether Keep has something to keep. */
export const mayKeep = (b: PlanBox): boolean => b.seen?.look != null && (b.seen.look.writes.program || b.seen.look.writes.plan)

const NOT_KNOWN = 'It is not known whether the plan was kept.'

/** Once for a look: it is gone as this is sent. */
export async function keepPlan(onKept: (b: BuildName) => void): Promise<void> {
  const what = planAsked(box)
  const digest = box.seen?.look?.digest
  if (box.busy !== null || !what || !digest || !mayKeep(box)) return
  set({ busy: 'keep', seen: null, error: null })
  try {
    const a = await planKeep({ ...what, digest })
    if (!a.ok) return set({ busy: null, error: { lead: a.kept === 'no' ? 'It was not kept.' : NOT_KNOWN, words: a.error } })
    set(EMPTY)
    onKept({ project: a.project, name: a.name })
  } catch {
    set({ busy: null, error: { lead: NOT_KNOWN, words: 'The inbox did not answer. Look at the plan again: when it was kept, there is nothing to keep.' } })
  }
}
