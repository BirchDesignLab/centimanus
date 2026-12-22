// Running the cells: what each outcome is, where a cell runs, and a save that lands meanwhile.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { now, pin, run, show } from '../src/compare.ts'
import type { Outcome, RunAsk } from '../src/compare.ts'
import { PASS, picture, read, recipe, tmp, world, write } from './helpers.ts'

function two(): { root: string; data: string } {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  now(w)
  return w
}

const outcomes = async (w: { root: string; data: string }, file: string, over: Partial<RunAsk> = {}): Promise<Outcome[]> =>
  (await run({ ...w, a: [1], b: [2], recipe: file, ...over })).cells.map((c) => c.outcome)

// Fails only with both changes, as the experiment does.
const NEEDS_BOTH = `import fs from 'node:fs'
const both = fs.readFileSync('a.txt', 'utf8') === 'A\\n' && fs.readFileSync('b.txt', 'utf8') === 'B\\n'
process.stdout.write(JSON.stringify({ summary: both ? 'both are there' : 'not both' }))
process.exit(both ? 1 : 0)
`

test('rule 8: pass and fail are told apart, with what the trace says in the table', async () => {
  const w = two()
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(NEEDS_BOTH) })
  assert.deepEqual(
    r.cells.map((c) => [c.name, c.outcome, c.summary]),
    [
      ['neither', 'pass', 'not both'],
      ['A', 'pass', 'not both'],
      ['B', 'pass', 'not both'],
      ['both', 'fail', 'both are there'],
    ],
  )
})

const four = (o: Outcome): Outcome[] => [o, o, o, o]

test('rule 8: a build that fails is "does not build", and one that does not end is "timed out"', async () => {
  const w = two()
  assert.deepEqual(await outcomes(w, recipe(PASS, { build: ['node', '-e', 'process.exit(1)'] })), four('does not build'))
  assert.deepEqual(await outcomes(w, recipe(PASS, { build: ['node', '-e', 'process.exit(0)'] })), four('pass'))
  assert.deepEqual(await outcomes(w, recipe(PASS, { build: ['node', '-e', 'setInterval(() => {}, 1000)'], timeoutMs: 700 })), four('timed out'))
})

test('rule 8: a check that does not end is "timed out", one that breaks is "crashed", neither a failed check', async () => {
  const w = two()
  assert.deepEqual(await outcomes(w, recipe('setInterval(() => {}, 1000)\n', { timeoutMs: 700 })), four('timed out'))
  assert.deepEqual(await outcomes(w, recipe('process.exit(3)\n')), four('crashed'))
  assert.deepEqual(await outcomes(w, recipe(PASS, { check: ['no-such-program-anywhere'] })), four('crashed'))
})

test('rule 8: under --twice two different outcomes are "differs between runs", and the same one stays itself', async () => {
  const w = two()
  const seen = path.join(tmp('compare-seen'), 'seen')
  const flips = `import fs from 'node:fs'
const file = process.env.SEEN
const n = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0
fs.writeFileSync(file, String(n + 1))
process.exit(n % 2)
`
  const env = { ...process.env, SEEN: seen }
  const differs: Outcome = 'differs between runs'
  assert.deepEqual(await outcomes(w, recipe(flips, { env: ['SEEN'] }), { env, twice: true }), [differs, differs, differs, differs])
  assert.deepEqual(await outcomes(w, recipe('process.exit(1)\n'), { twice: true }), ['fail', 'fail', 'fail', 'fail'])
})

test('a check that ended in time is not "timed out" because something it started still holds its output', async () => {
  const w = two()
  const leaves = `import { spawn } from 'node:child_process'
import os from 'node:os'
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { cwd: os.tmpdir(), detached: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref()
`
  assert.deepEqual(await outcomes(w, recipe(leaves, { timeoutMs: 1200 })), four('pass'))
})

test('a check is given only the environment the recipe names', async () => {
  const w = two()
  const script = 'process.exit(process.env.GIVEN === "yes" && process.env.HELD === undefined ? 0 : 1)\n'
  const env = { ...process.env, GIVEN: 'yes', HELD: 'secret' }
  assert.deepEqual(await outcomes(w, recipe(script, { env: ['GIVEN'] }), { env }), ['pass', 'pass', 'pass', 'pass'])
})

test('rule 9: a cell runs in a fresh folder outside the checkout, and what a check writes there stays out of the worktree', async () => {
  const w = two()
  const script = `import fs from 'node:fs'
process.stdout.write(JSON.stringify({ cwd: process.cwd(), here: fs.readdirSync('.').sort() }))
fs.writeFileSync('a.txt', 'written by the check\\n')
fs.writeFileSync('left.txt', 'x')
`
  const before = picture(w.root)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(script), twice: true })
  assert.deepEqual(picture(w.root), before)
  const folders = new Set<string>()
  for (const cell of r.cells) {
    assert.equal(cell.outcome, 'pass')
    const trace = JSON.parse(fs.readFileSync(cell.trace ?? '', 'utf8')) as { cwd: string; here: string[] }
    assert.deepEqual(trace.here, ['a.txt', 'b.txt'], 'fresh: nothing an earlier run left')
    assert.ok(trace.cwd.startsWith(path.join(w.data, 'compare') + path.sep), trace.cwd)
    assert.ok(!trace.cwd.startsWith(w.root + path.sep), trace.cwd)
    folders.add(trace.cwd)
    assert.equal(fs.existsSync(trace.cwd), false, 'removed after the run')
  }
  assert.equal(folders.size, 4)
})

test('rule 10: a save that lands while cells run survives, the table names its own finish, and show says it moved', async () => {
  const w = two()
  const n = now(w)
  const r = await run({
    ...w,
    a: [1],
    b: [2],
    recipe: recipe(NEEDS_BOTH),
    during: (cell) => {
      if (cell === 'neither') write(w.root, 'a.txt', 'a third save\n')
    },
  })
  assert.equal(read(w.root, 'a.txt'), 'a third save\n')
  assert.equal(r.finish.tree, n.finish.tree)
  assert.deepEqual(
    r.cells.map((c) => c.outcome),
    ['pass', 'pass', 'pass', 'fail'],
  )
  const after = show(w)
  assert.equal(after.record.finish.tree, n.finish.tree)
  assert.equal(after.moved, true)

  write(w.root, 'a.txt', 'A\n')
  assert.equal(show(w).moved, false)
})

test('run wants a pin and then a now, and a recipe that captures as the pin did', async () => {
  const w = world()
  const file = recipe(PASS)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: file }), /pin first/)
  pin(w)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: file }), /run `now` first/)
  write(w.root, 'a.txt', 'two\n')
  now(w)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: recipe(PASS, { capture: { exclude: ['x/'] } }) }), /pin again/)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: path.join(w.root, 'none.json') }), /cannot read the recipe/)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: recipe(PASS, { chek: [] }) }), /chek/)
})
