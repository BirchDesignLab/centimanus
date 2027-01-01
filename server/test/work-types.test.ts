// The server writes out the shapes the atlas and the engine's look print, since it imports nothing of them. `tsc -p server`
// holds them to each other: these lines do not type check when the two differ by a field or a value.

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { parseFolder } from '../../engine/src/folder.ts'
import type { Look } from '../../engine/src/show.ts'
import { parseStop } from '../../engine/src/stop.ts'
import { parseWave } from '../../engine/src/wave.ts'
import type { ProgramRow, Programs } from '../../atlas/src/work/programs.ts'
import type { View } from '../../atlas/src/work/view.ts'
import type { GoLook, WorkProgramRow, WorkPrograms, WorkView } from '../src/types.ts'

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

test("a look is the engine's own, without what stays on the server and with the folder, the brief and the pull request of the moment beside it", () => {
  const look: Same<Omit<GoLook, 'folder' | 'brief' | 'dest'>, Omit<Look, 'digest' | 'name'>> = true
  assert.equal(look, true)
})

// The engine's own parsers, which start nothing.
test("the engine takes the arguments go.ts adds, as they are added", () => {
  const digest = 'a'.repeat(64)
  const wave = parseWave(['--plan', 'p.md', '--task', '1', '--repo', 'C:/work/x', '--cap', '3', '--then', 'pr', '--name', 'wmyb2o28d', '--expect', digest, '--run-id-file', 'C:/data/go/x.id'], {}, 0)
  assert.deepEqual([wave.then, wave.name], ['pr', 'wmyb2o28d'])
  assert.ok(JSON.stringify(wave).includes(digest))
  assert.throws(() => parseWave(['--plan', 'p.md', '--task', '1', '--repo', 'x', '--cap', '3', '--expect', digest, '--show'], {}, 0), /--show starts nothing/)
  const [repo, at] = [path.resolve('x'), path.resolve('x-b')]
  assert.deepEqual(parseFolder(['--repo', repo, '--branch', 'b', '--base', 'main', '--at', at]), { repo, branch: 'b', base: 'main', at })
  assert.equal(parseStop(['en_abcdefgh00000001']), 'en_abcdefgh00000001')
})
