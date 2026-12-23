// The chain as the store has it, beside the reference. The verifier drives the rule on captures made
// in memory; here git reads the files, says which are binary, orders the paths and cuts the hunks.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NOT_RUN } from '../src/chain.ts'
import { git } from '../src/git.ts'
import { chained, everyChoice, holds } from './chains.ts'
import type { World } from './chains.ts'
import { lines } from './helpers.ts'
import { KINDS, reference } from './oracle.ts'
import type { Hint } from './oracle.ts'

type Texts = Record<string, string>

// A unit by what it is, for its number depends on the order each side lists an edge in.
const call = (capture: number, kind: string | undefined, path: string, from: string | null | undefined, range: number[] | null): string => JSON.stringify([capture, kind, path, from ?? null, kind === 'edit' ? range : null])

/** Units, what they require and the bytes of every choice, held to be the same in the store and in the reference. */
function bothWays(all: Texts[]): { w: World; ours: string[]; theirs: string[] } {
  const w = chained(all)
  const { units } = w.chain
  const rangeOf = (u: (typeof units)[number]): Hint | null => u.range && [u.range.oldAt, u.range.oldCount, u.range.newAt, u.range.newCount]
  const hints = all.slice(1).map((): Record<string, Hint[]> => ({}))
  for (const u of units) {
    const range = rangeOf(u)
    const edge = hints[u.capture - 1] as Record<string, Hint[]>
    if (range) edge[u.path] = [...(edge[u.path] ?? []), range]
  }
  const model = reference.lineage(all.map((files) => Object.fromEntries(Object.entries(files).map(([p, text]) => [p, reference.lines(new Uint8Array(Buffer.from(text)))]))), hints)
  // The reference has an edge between every two captures, so its edge is our capture's number.
  const ours = units.map((u) => call(u.capture, KINDS[u.kind], u.path, u.from, rangeOf(u)))
  const theirs = model.units.map((u) => call(u.edge, u.kind, u.path, u.from, u.range))
  assert.deepEqual([...ours].sort(), [...theirs].sort())

  const idOf = (name: string): number => theirs.indexOf(name)
  for (const [i, u] of units.entries()) {
    const name = ours[i] as string
    const other = model.units[idOf(name)]
    assert.deepEqual(u.requires.map((id) => ours[id - 1]).sort(), other?.requires.map((id) => theirs[id]).sort(), name)
    assert.equal(u.inferred, other?.inferred, name)
  }
  for (const [key, got] of Object.entries(everyChoice(w))) {
    const r = model.replay(key.split('+').filter(Boolean).map((id) => idOf(ours[Number(id) - 1] as string)))
    const want = r.ok ? Object.fromEntries(Object.entries(r.files).map(([p, rows]) => [p, `100644 ${Buffer.concat(rows).toString()}`])) : NOT_RUN
    assert.deepEqual(got, want, `the choice ${key}`)
  }
  return { w, ours, theirs }
}

test('a move listed before an edit here and after it there: the same units, requiring the same, holding the same', () => {
  const { ours, theirs } = bothWays([
    { a: lines('one', 'two'), b: lines('x', 'y') },
    { z: lines('one', 'two'), b: lines('x', 'Y') },
    { z: lines('one', 'TWO'), b: lines('x', 'YY') },
  ])
  assert.deepEqual(ours.slice(0, 2), [theirs[1], theirs[0]], 'the order differs, so a number alone would not do')
})

test('a capture that holds what the one before did, between two edits: captures and edges are counted apart', () => {
  const same = { f: lines('a', 'N', 'b'), g: 'g\n' }
  const { w } = bothWays([{ f: lines('a', 'b'), g: 'g\n' }, same, same, { f: lines('a', 'NN', 'b'), g: 'G\n' }])
  assert.deepEqual(w.chain.units.map((u) => [u.path, u.capture, u.edge, u.requires]), [['f', 1, 1, []], ['f', 3, 2, [1]], ['g', 3, 2, []]])
})

// What git makes of the one file between two captures: lines counted, or "-" for a binary one.
const counted = (w: World, k: number): string => git(w.store, ['diff-tree', '-r', '--numstat', w.made[k - 1]?.tree as string, w.made[k]?.tree as string]).toString().trim()

test('a NUL past where git looks for one leaves a file text: it is split, and every choice has its bytes', () => {
  // Git looks at the first 8,000 bytes.
  const rows = Array.from({ length: 1200 }, (_, i) => `line ${i}`)
  const text = (over: Record<number, string>): string => lines(...rows.map((r, i) => over[i] ?? r))
  const late = { 1190: 'late \0 one' }
  const later = { 1190: 'late \0 two' }
  const all = [text({}), text({ 3: 'top', ...late }), text({ 3: 'top', ...later })]
  assert.ok((all[1] as string).indexOf('\0') > 8000)
  const w = chained(all.map((f) => ({ f })))
  assert.deepEqual([counted(w, 1), counted(w, 2)], ['2\t2\tf', '1\t1\tf'], 'git counts its lines')
  assert.deepEqual(w.chain.units.map((u) => [u.kind, u.line, u.requires]), [['hunk', 4, []], ['hunk', 1191, []], ['hunk', 1191, [2]]])
  const want = (over: Record<number, string>): Texts => ({ f: `100644 ${text(over)}` })
  assert.deepEqual(everyChoice(w), { '': want({}), 1: want({ 3: 'top' }), 2: want(late), '1+2': want({ 3: 'top', ...late }), 3: NOT_RUN, '1+3': NOT_RUN, '2+3': want(later), '1+2+3': want({ 3: 'top', ...later }) })

  // The same near the top, and git says binary.
  const near = chained([{ f: text({}) }, { f: text({ 3: 'near \0' }) }])
  assert.deepEqual([counted(near, 1), near.chain.units.map((u) => u.kind)], ['-\t-\tf', ['binary']])
})

test('a mode changed with the content is one unit whole, and a hunk after it keeps the mode and requires it', () => {
  const w = chained([{ 'a.sh': lines('a', 'm', 'z') }, { 'a.sh': ['100755', lines('A', 'm', 'z')] }, { 'a.sh': ['100755', lines('A', 'm', 'Z')] }])
  assert.deepEqual([counted(w, 1), counted(w, 2)], ['1\t1\ta.sh', '1\t1\ta.sh'])
  assert.match(git(w.store, ['diff-tree', '-r', w.made[0]?.tree as string, w.made[1]?.tree as string]).toString(), /^:100644 100755 /)
  assert.deepEqual(w.chain.units.map((u) => [u.kind, u.requires]), [['mode', []], ['hunk', [1]]])
  assert.deepEqual(everyChoice(w), {
    '': { 'a.sh': `100644 ${lines('a', 'm', 'z')}` },
    1: { 'a.sh': `100755 ${lines('A', 'm', 'z')}` },
    2: NOT_RUN,
    '1+2': { 'a.sh': `100755 ${lines('A', 'm', 'Z')}` },
  })
  assert.deepEqual(holds(w.store, w.made[2]?.tree as string), { 'a.sh': `100755 ${lines('A', 'm', 'Z')}` })
})
