// The units between two captures, and the versions built from them.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { now, pin, run } from '../src/compare.ts'
import { bytesCheck, bytesIn, lines, PASS, recipe, world, write } from './helpers.ts'

test('rule 4: one unit per zero-context hunk; added, deleted, binary and empty files whole', () => {
  const w = world({ 'two.txt': lines('a', 'b', 'c', 'd', 'e'), 'gone.txt': 'g\n', 'pic.bin': Buffer.from([0, 1, 2]), 'd\u00e9j\u00e0 vu.txt': 'v\n' })
  pin(w)
  write(w.root, 'two.txt', lines('a!', 'b', 'c', 'd', 'e!'))
  fs.rmSync(path.join(w.root, 'gone.txt'))
  write(w.root, 'pic.bin', Buffer.from([0, 9, 9]))
  write(w.root, 'came.txt', lines('x', 'y'))
  write(w.root, 'empty.txt', '')
  write(w.root, 'd\u00e9j\u00e0 vu.txt', 'w\n')
  assert.deepEqual(
    now(w).units.map((u) => [u.id, u.path, u.kind, u.line]),
    [
      [1, 'came.txt', 'added', 1],
      [2, 'd\u00e9j\u00e0 vu.txt', 'hunk', 1],
      [3, 'empty.txt', 'added', 1],
      [4, 'gone.txt', 'deleted', 1],
      [5, 'pic.bin', 'binary', 1],
      [6, 'two.txt', 'hunk', 1],
      [7, 'two.txt', 'hunk', 5],
    ],
  )
})

test('rule 4: all units give the finish tree, and a hunk left out does not move the others', async () => {
  const w = world({ 'f.txt': lines('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'), 'gone.txt': 'g\n', 'pic.bin': Buffer.from([0, 1, 2]) })
  pin(w)
  write(w.root, 'f.txt', lines('a', 'NEW1', 'NEW2', 'NEW3', 'b', 'c', 'e', 'f', 'g', 'NEW4', 'h', 'i', 'j'))
  fs.rmSync(path.join(w.root, 'gone.txt'))
  write(w.root, 'pic.bin', Buffer.from([0, 9, 9]))
  write(w.root, 'came.txt', 'x\n')
  const n = now(w)
  const at = (hint: string): number => n.units.find((u) => u.path === 'f.txt' && u.hint === hint)?.id ?? 0
  // The inserted block, and the line inserted after "g". The deleted "d" and the rest are held.
  const [block, late] = [at('NEW1'), at('NEW4')]
  const r = await run({ ...w, a: [block], b: [late], recipe: recipe(bytesCheck(['f.txt', 'gone.txt', 'came.txt'])) })
  assert.equal(r.held, 4)
  assert.equal(r.cells.find((c) => c.name === 'both')?.tree, n.finish.tree)
  assert.equal(bytesIn(r, 'neither')['f.txt'], lines('a', 'b', 'c', 'e', 'f', 'g', 'h', 'i', 'j'))
  assert.equal(bytesIn(r, 'A')['f.txt'], lines('a', 'NEW1', 'NEW2', 'NEW3', 'b', 'c', 'e', 'f', 'g', 'h', 'i', 'j'))
  assert.equal(bytesIn(r, 'B')['f.txt'], lines('a', 'b', 'c', 'e', 'f', 'g', 'NEW4', 'h', 'i', 'j'))
  assert.equal(bytesIn(r, 'neither')['gone.txt'], null)
  assert.equal(bytesIn(r, 'neither')['came.txt'], 'x\n')
})

test('rule 4: an emptied file and a lost last newline still give the finish', async () => {
  const w = world({ 'f.txt': lines('a'), 'g.txt': lines('b') })
  pin(w)
  write(w.root, 'f.txt', '')
  write(w.root, 'g.txt', 'b')
  now(w)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(['f.txt', 'g.txt'])) })
  assert.deepEqual(bytesIn(r, 'A'), { 'f.txt': '', 'g.txt': 'b\n' })
  assert.deepEqual(bytesIn(r, 'B'), { 'f.txt': 'a\n', 'g.txt': 'b' })
  assert.deepEqual(bytesIn(r, 'both'), { 'f.txt': '', 'g.txt': 'b' })
})

test('rule 5: "B alone" holds B\'s edit and not A\'s, though the file B saved held both', async () => {
  const start = lines('grace = 6500', '', 'other', '', 'if age < grace')
  const w = world({ 'view.txt': start })
  pin(w)
  write(w.root, 'view.txt', lines('grace = 7250', '', 'other', '', 'if age < grace'))
  const saved = lines('grace = 7250', '', 'other', '', 'if floor(age) < grace')
  write(w.root, 'view.txt', saved)
  assert.equal(now(w).units.length, 2)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(['view.txt'])) })
  assert.equal(bytesIn(r, 'neither')['view.txt'], start)
  assert.equal(bytesIn(r, 'A')['view.txt'], lines('grace = 7250', '', 'other', '', 'if age < grace'))
  assert.equal(bytesIn(r, 'B')['view.txt'], lines('grace = 6500', '', 'other', '', 'if floor(age) < grace'))
  assert.equal(bytesIn(r, 'both')['view.txt'], saved)
})

test('rule 6: a unit in both A and B, one that does not exist, and no unit are refused; the rest are held and counted', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' })
  pin(w)
  for (const name of ['a.txt', 'b.txt', 'c.txt']) write(w.root, name, 'changed\n')
  now(w)
  const r = recipe(PASS)
  await assert.rejects(run({ ...w, a: [1, 2], b: [2], recipe: r }), /unit #2 is in both A and B/)
  await assert.rejects(run({ ...w, a: [1], b: [9], recipe: r }), /there is no unit #9/)
  await assert.rejects(run({ ...w, a: [1], b: [], recipe: r }), /B names no unit/)
  const done = await run({ ...w, a: [1], b: [2], recipe: r })
  assert.equal(done.held, 1)
})

test('rule 7: a cell that cannot be built is said so and not run, and the others still run', async () => {
  const w = world({ x: 'a file\n' })
  pin(w)
  fs.rmSync(path.join(w.root, 'x'))
  write(w.root, 'x/inner.txt', 'a folder now\n')
  assert.deepEqual(
    now(w).units.map((u) => [u.id, u.path, u.kind]),
    [
      [1, 'x', 'deleted'],
      [2, 'x/inner.txt', 'added'],
    ],
  )
  const r = await run({ ...w, a: [2], b: [1], recipe: recipe(PASS) })
  assert.deepEqual(
    r.cells.map((c) => [c.name, c.outcome]),
    [
      ['neither', 'pass'],
      ['A', 'cannot be built'],
      ['B', 'pass'],
      ['both', 'pass'],
    ],
  )
  assert.equal(r.cells[1]?.trace, null)
})

test('a file renamed only in letter case and edited: the cell that would hold both names is not run, the others are', async () => {
  const w = world({ 'Foo.txt': 'old\n' })
  pin(w)
  fs.rmSync(path.join(w.root, 'Foo.txt'))
  write(w.root, 'foo.txt', 'new\n')
  const found = now(w).units
  const id = (kind: string): number => found.find((u) => u.kind === kind)?.id ?? 0
  const r = await run({ ...w, a: [id('added')], b: [id('deleted')], recipe: recipe(PASS) })
  assert.deepEqual(
    r.cells.map((c) => c.outcome),
    ['pass', 'cannot be built', 'pass', 'pass'],
  )
})

test('a change to a manifest or lockfile makes the cells that hold it not available', async () => {
  const w = world({ 'package.json': '{}\n', 'a.txt': 'a\n' })
  pin(w)
  write(w.root, 'package.json', '{ "x": 1 }\n')
  write(w.root, 'a.txt', 'b\n')
  now(w)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(PASS) })
  assert.deepEqual(
    r.cells.map((c) => [c.name, c.outcome]),
    [
      ['neither', 'pass'],
      ['A', 'pass'],
      ['B', 'not available'],
      ['both', 'not available'],
    ],
  )
})
