// Made-up refs, and a freeze that goes all the way down, so a move that writes on its input throws.

import type { AreaRef, ChangeRef, ProjectRef, ResultRef, RunRef } from '../../src/ids.ts'

export const R1 = '1'.repeat(40)
export const R2 = '2'.repeat(40)

export const lab: ProjectRef = { kind: 'project', project: 'lab' }
export const area = (name: string): AreaRef => ({ kind: 'area', project: 'lab', area: name })
export const change = (name: string, revision?: string): ChangeRef => (revision === undefined ? { kind: 'change', project: 'lab', change: name } : { kind: 'change', project: 'lab', change: name, revision })
export const run = (name: string, revision: string, id = 'slow'): RunRef => ({ kind: 'run', project: 'lab', change: name, revision, run: id })
export const result = (name: string, revision: string, id = 'w2', of = 'slow'): ResultRef => ({ kind: 'result', project: 'lab', change: name, revision, run: of, result: id })

export function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) freeze(v)
  }
  return value
}

export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('nothing there')
  return value
}
