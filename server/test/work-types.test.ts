// The server writes out the shapes the atlas prints, since it imports nothing of it. `tsc -p server`
// holds them to each other: these lines do not type check when the two differ by a field or a value.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProgramRow, Programs } from '../../atlas/src/work/programs.ts'
import type { View } from '../../atlas/src/work/view.ts'
import type { WorkProgramRow, WorkPrograms, WorkView } from '../src/types.ts'

// Every field made required, so that an optional one that only one side has is seen too.
type All<T> = T extends (infer U)[] ? All<U>[] : T extends object ? { [K in keyof T]-?: All<T[K]> } : T
type Each<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Same<A, B> = Each<A, B> extends true ? Each<All<A>, All<B>> : false

test('the shapes in types.ts are the atlas\'s own', () => {
  const view: Same<WorkView, View> = true
  const programs: Same<WorkPrograms, Programs> = true
  const row: Same<WorkProgramRow, ProgramRow> = true
  // And the check would catch one field, optional or not.
  const extra: Same<WorkProgramRow & { more?: string }, ProgramRow> = false
  const other: Same<{ a: { b: 'x' | 'y' } }, { a: { b: 'x' } }> = false
  assert.deepEqual([view, programs, row, extra, other], [true, true, true, false, false])
})
