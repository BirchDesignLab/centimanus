// The chain of captures in a store: what each change needs with git's own ranges, the bytes of every
// choice, whole files from one capture to the next, and the ranges written down once.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { captures, chainOf, edgeUnits, NOT_RUN } from '../src/chain.ts'
import type { Chain } from '../src/chain.ts'
import { git, gitStarts, openStore } from '../src/git.ts'
import type { Store } from '../src/git.ts'
import { units } from '../src/units.ts'
import type { Unit } from '../src/units.ts'
import { capturesIn, lines, tmp } from './helpers.ts'
import type { Files } from './helpers.ts'

type World = { store: Store; made: { commit: string; tree: string }[]; chain: Chain }

function world(all: Files[], derive?: typeof units): World {
  const store = openStore(tmp('compare-store'))
  const made = capturesIn(store, ...all)
  if (derive) for (let k = 1; k < made.length; k++) edgeUnits(store, made[k - 1]?.tree as string, made[k]?.tree as string, derive)
  return { store, made, chain: chainOf(store, made[0]?.commit as string, made[made.length - 1]?.commit as string) }
}

// What a tree holds: each file as "mode content".
const holds = (store: Store, tree: string): Record<string, string> =>
  Object.fromEntries(
    git(store, ['ls-tree', '-r', '-z', tree])
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .map((e) => [e.slice(e.indexOf('\t') + 1), `${e.slice(0, 6)} ${git(store, ['cat-file', 'blob', e.split(/[ \t]/)[2] as string]).toString('utf8')}`]),
  )

/** Every choice of units, named by the units in it: what its tree holds, or why there is none. */
function everyChoice(w: World): Record<string, Record<string, string> | string> {
  const out: Record<string, Record<string, string> | string> = {}
  for (let mask = 0; mask < 1 << w.chain.units.length; mask++) {
    const ids = w.chain.units.map((u) => u.id).filter((id) => mask & (1 << (id - 1)))
    const r = w.chain.build(ids)
    out[ids.join('+')] = 'cannot' in r ? r.cannot : holds(w.store, r.tree)
  }
  return out
}

/** The bytes of the one file under every choice. */
function everyText(...texts: string[]): { needs: number[][]; got: Record<string, string> } {
  const w = world(texts.map((f) => ({ f })))
  const got = Object.entries(everyChoice(w)).map(([ids, r]) => [ids, typeof r === 'string' ? r : (r.f ?? '').slice('100644 '.length)])
  return { needs: w.chain.units.map((u) => u.requires), got: Object.fromEntries(got) }
}

// Review 4's case. B took the LF off a line that A had made the last. With A left out there is a line
// below it again, and the two would run together as "xy".
test('a line that lost its newline at the end of a file requires the unit that made it the last', () => {
  assert.deepEqual(everyText('x\ny\n', 'x\n', 'x'), { needs: [[], [1]], got: { '': 'x\ny\n', 1: 'x\n', 2: NOT_RUN, '1+2': 'x' } })
  // With its LF kept it can stand above the line again.
  assert.deepEqual(everyText('x\ny\n', 'x\n', 'X\n'), { needs: [[], []], got: { '': 'x\ny\n', 1: 'x\n', 2: 'X\ny\n', '1+2': 'X\n' } })
})

test('1 to 2 to 3 is two units, and the second requires the first', () => {
  const start = lines('top', 'n = 1', 'end')
  const got = everyText(start, lines('top', 'n = 2', 'end'), lines('top', 'n = 3', 'end'))
  assert.deepEqual(got, { needs: [[], [1]], got: { '': start, 1: lines('top', 'n = 2', 'end'), 2: NOT_RUN, '1+2': lines('top', 'n = 3', 'end') } })
})

test('A to B and back to A is two units, though the finish is the start again', () => {
  const w = world([{ f: 'a\n' }, { f: 'b\n' }, { f: 'a\n' }])
  assert.deepEqual(w.chain.units.map((u) => [u.capture, u.requires]), [[1, []], [2, [1]]])
  assert.deepEqual(everyChoice(w), { '': { f: '100644 a\n' }, 1: { f: '100644 b\n' }, 2: NOT_RUN, '1+2': { f: '100644 a\n' } })
  const back = w.chain.build([1, 2])
  assert.deepEqual(back, { tree: w.made[0]?.tree, changed: [] })
})

test('a line changed under an equal one put in above it later stays the line it was', () => {
  // B changes the lower "x", which is the start's own: the copy A put above it is another line.
  const got = everyText(lines('x', 'end'), lines('x', 'mid', 'x', 'end'), lines('x', 'mid', 'X', 'end'))
  // Git reads A as "mid" and "x" put below the first, so the lower one is A's.
  assert.deepEqual(got.needs, [[], [1]])
  assert.equal(got.got['2'], NOT_RUN)
  const above = everyText(lines('p', 'x', 'end'), lines('x', 'p', 'x', 'end'), lines('x', 'p', 'X', 'end'))
  assert.deepEqual(above, {
    needs: [[], []],
    got: { '': lines('p', 'x', 'end'), 1: lines('x', 'p', 'x', 'end'), 2: lines('p', 'X', 'end'), '1+2': lines('x', 'p', 'X', 'end') },
  })
})

test('a guard taken out, and what was then written where it stood', () => {
  const start = lines('go() {', 'if (!ok) return', 'pay()', '}')
  // The line below the guard can change with the guard still there.
  assert.deepEqual(everyText(start, lines('go() {', 'pay()', '}'), lines('go() {', 'pay(2)', '}')).got, {
    '': start,
    1: lines('go() {', 'pay()', '}'),
    2: lines('go() {', 'if (!ok) return', 'pay(2)', '}'),
    '1+2': lines('go() {', 'pay(2)', '}'),
  })
  // A line put in its place cannot: it stands between two lines that only its going brought together.
  assert.deepEqual(everyText(start, lines('go() {', 'pay()', '}'), lines('go() {', 'log()', 'pay()', '}')), {
    needs: [[], [1]],
    got: { '': start, 1: lines('go() {', 'pay()', '}'), 2: NOT_RUN, '1+2': lines('go() {', 'log()', 'pay()', '}') },
  })
})

test('two captures in a row that hold the same are one point: captures and edges are counted apart', () => {
  const w = world([{ f: 'a\n' }, { f: 'a\n' }, { f: 'b\n' }, { f: 'b\n' }, { f: 'c\n' }])
  assert.deepEqual(w.chain.captures.map((c) => [c.number, c.edge]), [[0, null], [1, null], [2, 1], [3, null], [4, 2]])
  assert.deepEqual(w.chain.units.map((u) => [u.id, u.edge, u.capture]), [[1, 1, 2], [2, 2, 4]])
  assert.match(w.chain.captures[4]?.at ?? '', /^\d{4}-\d\d-\d\dT/)
})

test('a chain of one edge has the units, numbers and names of one diff, and a later edge changes none of them', () => {
  const start: Files = { 'b.txt': lines('a', 'm', 'z'), 'old.txt': 'moves\n', 'p.bin': Buffer.from([0, 1]) }
  const next: Files = { 'b.txt': lines('A', 'm', 'Z'), 'a.txt': 'new\n', 'new.txt': 'moves\n', 'p.bin': Buffer.from([0, 2]) }
  const w = world([start, next])
  const bare = (all: Unit[]) => all.map(({ id, name, path: p, from, kind, line, removed, added, hint, files, range }) => ({ id, name, path: p, from, kind, line, removed, added, hint, files, range }))
  const flat = units(w.store, w.made[0]?.tree as string, w.made[1]?.tree as string)
  assert.equal(flat.length, 5)
  assert.deepEqual(bare(w.chain.units), flat)
  const longer = world([start, next, { ...next, 'b.txt': lines('A', 'm', 'ZZ') }])
  assert.deepEqual(longer.chain.units.slice(0, 5).map((u) => u.name), flat.map((u) => u.name))
})

// A file that comes, goes, moves, is binary or changes its mode is one unit whole. What is made on it
// requires it, and it requires all that made the file it takes.
test('whole files from capture to capture: come, edited, moved, edited, gone, and come again', () => {
  const w = world([{ k: 'k\n' }, { k: 'k\n', f: 'one\ntwo\n' }, { k: 'k\n', f: 'one\nTWO\n' }, { k: 'k\n', g: 'one\nTWO\n' }, { k: 'k\n', g: 'ONE\nTWO\n' }, { k: 'k\n' }, { k: 'k\n', g: 'again\n' }])
  assert.deepEqual(
    w.chain.units.map((u) => [u.kind, u.path, u.requires]),
    [
      ['added', 'f', []],
      ['hunk', 'f', [1]],
      ['moved', 'g', [1, 2]],
      ['hunk', 'g', [3]],
      ['deleted', 'g', [3, 4]],
      ['added', 'g', [5]],
    ],
  )
  const all = everyChoice(w)
  const built = Object.entries(all).filter(([, r]) => typeof r !== 'string')
  const k = '100644 k\n'
  assert.deepEqual(Object.fromEntries(built), {
    '': { k },
    1: { k, f: '100644 one\ntwo\n' },
    '1+2': { k, f: '100644 one\nTWO\n' },
    '1+2+3': { k, g: '100644 one\nTWO\n' },
    '1+2+3+4': { k, g: '100644 ONE\nTWO\n' },
    '1+2+3+4+5': { k },
    '1+2+3+4+5+6': { k, g: '100644 again\n' },
  })
  assert.ok(Object.values(all).every((r) => typeof r !== 'string' || r === NOT_RUN))
})

test('a mode is kept by what is edited after it, and by nothing made without it', () => {
  const w = world([{ 'a.sh': lines('a', 'm', 'z') }, { 'a.sh': ['100755', lines('a', 'm', 'z')] }, { 'a.sh': ['100755', lines('A', 'm', 'z')] }, { 'b.sh': ['100755', lines('A', 'm', 'z')] }])
  assert.deepEqual(w.chain.units.map((u) => [u.kind, u.requires]), [['mode', []], ['hunk', [1]], ['moved', [1, 2]]])
  const all = everyChoice(w)
  assert.deepEqual(all['1'], { 'a.sh': `100755 ${lines('a', 'm', 'z')}` })
  assert.deepEqual(all['1+2'], { 'a.sh': `100755 ${lines('A', 'm', 'z')}` })
  assert.deepEqual(all['1+2+3'], { 'b.sh': `100755 ${lines('A', 'm', 'z')}` })
  assert.equal(all['2'], NOT_RUN)
})

test('text that turns binary and back is whole at each turn, and is split again after', () => {
  const w = world([{ f: lines('a', 'm', 'z') }, { f: lines('A', 'm', 'z') }, { f: Buffer.from('A\0\n') }, { f: lines('b', 'm', 'z') }, { f: lines('b', 'm', 'Z') }])
  assert.deepEqual(w.chain.units.map((u) => [u.kind, u.requires]), [['hunk', []], ['binary', [1]], ['binary', [2]], ['hunk', [3]]])
  assert.deepEqual(everyChoice(w)['1+2+3+4'], { f: `100644 ${lines('b', 'm', 'Z')}` })
})

test('a file too large to split is taken whole at both ends, and what is edited after requires that', () => {
  const small = lines('a', 'm')
  const w = world([{ f: small, g: 'g\n' }, { f: lines('a', 'm', 'more'), g: 'G\n' }, { f: 'b\nm\n', g: 'G\n' }, { f: 'b\nM\n', g: 'G\n' }], (store, from, to) => units(store, from, to, { hint: 1000, split: 6 }))
  assert.deepEqual(w.chain.units.map((u) => [u.kind, u.path, u.requires]), [['large', 'f', []], ['hunk', 'g', []], ['large', 'f', [1]], ['hunk', 'f', [3]]])
  assert.deepEqual(everyChoice(w)['1+3+4'], { f: '100644 b\nM\n', g: '100644 g\n' })
})

test('a choice whose files no folder could hold is said as that, not as something missing', () => {
  const w = world([{ x: 'a file\n' }, { 'x/inner.txt': 'a folder now\n' }])
  assert.deepEqual(w.chain.build([2]), { cannot: 'x is a file in one of these and a folder in another' })
})

test('a unit whose line had an equal beside it is marked inferred, and so is what is made on it', () => {
  const w = world([{ f: 'x\nx\n', g: 'a\n' }, { f: 'x\n', g: 'b\n' }, { f: 'v\n', g: 'b\n' }])
  assert.deepEqual(w.chain.units.map((u) => [u.path, u.inferred]), [['f', true], ['g', false], ['f', true]])
})

// Both ways of taking one "x" out of two give the same finish. Which it was decides what a later
// change stands on, so it is written down once.
test('ranges are asked of git once and read from the record ever after, whatever git would say later', () => {
  const texts: Files[] = [{ f: 'x\nx\n' }, { f: 'x\n' }, { f: 'v\n' }]
  const other = (first: number): typeof units => (store, from, to) =>
    units(store, from, to).map((u) => (u.range?.newCount === 0 ? { ...u, range: { oldAt: first, oldCount: 1, newAt: first, newCount: 0 } } : u))
  const second = (w: World): unknown => everyChoice(w)['2']
  const [upper, lower] = [world(texts, other(0)), world(texts, other(1))]
  assert.deepEqual([second(upper), second(lower)], [{ f: '100644 x\nv\n' }, { f: '100644 v\nx\n' }], 'the two answers are told apart')

  for (const [w, first] of [[upper, 1], [lower, 0]] as const) {
    const before = second(w)
    const [from, to] = [w.made[0]?.tree as string, w.made[1]?.tree as string]
    assert.notDeepEqual(other(first)(w.store, from, to), edgeUnits(w.store, from, to), 'git would answer otherwise now')
    assert.deepEqual(edgeUnits(w.store, from, to, other(first)), edgeUnits(w.store, from, to))
    const again = chainOf(w.store, w.made[0]?.commit as string, w.made[2]?.commit as string)
    assert.deepEqual(second({ ...w, chain: again }), before)
  }
})

test('a record of ranges that is broken, of another layout or of other ranges is refused, never made again', () => {
  const w = world([{ f: 'a\nm\nz\n' }, { f: 'A\nm\nZ\n' }])
  const dir = path.join(w.store.dir, 'edges')
  const [name] = fs.readdirSync(dir)
  assert.equal(name, `${w.made[0]?.tree}-${w.made[1]?.tree}.json`)
  const file = path.join(dir, name as string)
  const text = fs.readFileSync(file, 'utf8')
  const again = (): Chain => chainOf(w.store, w.made[0]?.commit as string, w.made[1]?.commit as string)
  for (const bad of ['', 'null', '{"layout":1', text.replace('"layout": 1', '"layout": 2')]) {
    fs.writeFileSync(file, bad)
    assert.throws(again, /is not the record of ranges it should be/)
    assert.equal(fs.readFileSync(file, 'utf8'), bad)
  }
  fs.writeFileSync(file, text.replace('"oldAt": 2', '"oldAt": 1'))
  assert.throws(again, /f: its changed ranges do not keep the lines between them/)
  fs.writeFileSync(file, text)
  assert.equal(again().units.length, 2)
})

test('captures that do not lead from the start to the finish are refused', () => {
  const store = openStore(tmp('compare-store'))
  const [one] = capturesIn(store, { f: 'a\n' })
  const [two] = capturesIn(store, { f: 'b\n' })
  assert.throws(() => captures(store, one?.commit as string, two?.commit as string), /do not lead from the start to the finish: pin again/)
})

test('a chain whose ranges are written down starts as few git processes for twelve captures as for two', () => {
  const texts = Array.from({ length: 12 }, (_, k): Files => ({ f: Array.from({ length: 24 }, (_, i) => `${i}${i < 2 * k && i % 2 === 0 ? '!' : ''}\n`).join('') }))
  const w = world(texts)
  assert.equal(w.chain.units.length, 11)
  let before = gitStarts()
  const again = chainOf(w.store, w.made[0]?.commit as string, w.made[11]?.commit as string)
  assert.ok(gitStarts() - before <= 3, `reading the chain started ${gitStarts() - before}`)
  before = gitStarts()
  assert.deepEqual(again.build(again.units.map((u) => u.id)), { tree: w.made[11]?.tree, changed: ['f'] })
  assert.ok(gitStarts() - before <= 3, `the build started ${gitStarts() - before}`)
})
