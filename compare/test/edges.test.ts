// The records of what git said of each edge: made once, listed, and refused when they are not what was
// listed. A damaged record can be a valid one of the same edge, so its own sense is not enough.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { edgeUnits, recordsOf } from '../src/edges.ts'
import { openStore } from '../src/git.ts'
import type { Range, Unit } from '../src/units.ts'
import { unitOf, units } from '../src/units.ts'
import { again, chained, everyChoice } from './chains.ts'
import type { World } from './chains.ts'
import { capturesIn, tmp } from './helpers.ts'
import type { Files } from './helpers.ts'

type Kept = { layout: number; from: string; to: string; units: Unit[] }

const tree = (w: World, k: number): string => w.made[k]?.tree as string
const recordOf = (w: World, k: number): string => path.join(w.store.dir, 'edges', `${tree(w, k - 1)}-${tree(w, k)}.json`)
const listingOf = (w: World): string => path.join(w.store.dir, 'edges.json')
const text = (file: string): string => fs.readFileSync(file, 'utf8')

// Writes a record and then the listing to match, as someone who meant to would. What is still refused
// is refused for what the record says.
function forge(w: World, k: number, body: string): void {
  fs.writeFileSync(recordOf(w, k), body)
  const listing = JSON.parse(text(listingOf(w))) as { edges: Record<string, string> }
  listing.edges[`${tree(w, k - 1)}-${tree(w, k)}`] = `1:${crypto.createHash('sha256').update(body).digest('hex')}`
  fs.writeFileSync(listingOf(w), JSON.stringify(listing))
}

const range = (u: Unit | undefined): Range => u?.range as Range

// Both ways of taking one "x" out of two give the same finish. Which it was decides what a later
// change stands on.
const TWO: Files[] = [{ f: 'x\nx\n' }, { f: 'x\n' }, { f: 'v\n' }]
const other = (first: number): typeof units => (store, from, to) =>
  units(store, from, to).map((u) =>
    u.range?.newCount === 0 ? unitOf(from, to, u.id, { kind: null, path: u.path, from: null, files: u.files }, 'hunk', { oldAt: first, oldCount: 1, newAt: first, newCount: 0 }, u.hint) : u,
  )
const second = (w: World): unknown => everyChoice(w)['2']

test('ranges are asked of git once and read from the record ever after, whatever git would say later', () => {
  const [upper, lower] = [chained(TWO, other(0)), chained(TWO, other(1))]
  assert.deepEqual([second(upper), second(lower)], [{ f: '100644 x\nv\n' }, { f: '100644 v\nx\n' }], 'the two answers are told apart')

  for (const [w, first] of [[upper, 1], [lower, 0]] as const) {
    const before = second(w)
    const [from, to] = [tree(w, 0), tree(w, 1)]
    assert.notDeepEqual(other(first)(w.store, from, to), edgeUnits(w.store, from, to), 'git would answer otherwise now')
    assert.deepEqual(edgeUnits(w.store, from, to, other(first)), edgeUnits(w.store, from, to))
    assert.deepEqual(second({ ...w, chain: again(w) }), before)
  }
})

test('a record slid to the other valid match, its names kept, is refused: it would give other bytes under the same names', () => {
  const w = chained(TWO)
  const file = recordOf(w, 1)
  const good = text(file)
  const record = JSON.parse(good) as Kept
  const slid = range(record.units[0])
  slid.oldAt = slid.newAt = 1 - slid.oldAt
  fs.writeFileSync(file, JSON.stringify(record, null, 2))
  assert.throws(() => again(w), /and it is not as it was written\./)
  // With a listing that agrees, the name tells: it is made of the range.
  forge(w, 1, JSON.stringify(record, null, 2))
  assert.throws(() => again(w), /and it does not say what differs between these two captures\./)
  forge(w, 1, good)
  assert.deepEqual(again(w).units, w.chain.units)
})

test('a record that is reordered, short of a unit, renamed, mistyped or of another edge is refused, listed so or not, and left as it is', () => {
  const start: Files = { 'b.txt': 'a\nm\nz\n', 'came.txt': 'c\n', 'old.txt': 'moves\n', 'p.bin': Buffer.from([0, 1]), 's.sh': 's\n' }
  const w = chained([start, { 'b.txt': 'A\nm\nZ\n', 'new.txt': 'moves\n', 'p.bin': Buffer.from([0, 2]), 's.sh': ['100755', 's\n'] }, { ...start, 'b.txt': 'a\nm\n' }])
  assert.deepEqual(w.chain.units.filter((u) => u.edge === 1).map((u) => [u.kind, u.path]), [['hunk', 'b.txt'], ['hunk', 'b.txt'], ['deleted', 'came.txt'], ['moved', 'new.txt'], ['binary', 'p.bin'], ['mode', 's.sh']])
  const file = recordOf(w, 1)
  const good = text(file)
  const numbered = (list: Unit[]): Unit[] => list.map((u, i) => ({ ...u, id: i + 1 }))
  const at = (list: Unit[], k: number, over: Record<string, unknown>): Unit[] => list.map((u, i) => (i === k ? ({ ...u, ...over } as Unit) : u))
  const file0 = (u: Unit | undefined, over: Record<string, unknown>): Record<string, unknown> => ({ files: [{ ...u?.files[0], ...over }, ...(u?.files.slice(1) ?? [])] })
  const cases: [string, (list: Unit[]) => unknown][] = [
    ['turned round', (list) => [...list].reverse()],
    ['turned round and numbered again', (list) => numbered([...list].reverse())],
    ['two whole files swapped', (list) => numbered([...list.slice(0, 2), list[3], list[2], ...list.slice(4)] as Unit[])],
    ['a whole file left out', (list) => numbered(list.filter((u) => u.kind !== 'deleted'))],
    ['a file\'s hunks left out', (list) => numbered(list.slice(2))],
    ['the last one left out', (list) => list.slice(0, -1)],
    ['one twice', (list) => numbered([...list, list[5] as Unit])],
    ['a move told as two', (list) => numbered(list.flatMap((u) => (u.kind === 'moved' ? [{ ...u, kind: 'deleted' as const, path: 'old.txt', from: null, files: u.files.slice(0, 1) }, { ...u, kind: 'added' as const, from: null, files: u.files.slice(1) }] : [u])))],
    ['another name', (list) => at(list, 2, { name: '000000' })],
    ['another number', (list) => at(list, 0, { id: 7 })],
    ['another path', (list) => at(list, 0, { path: 'c.txt' })],
    ['another content', (list) => at(list, 4, file0(list[4], { oid: list[4]?.files[0]?.fromOid }))],
    ['another mode', (list) => at(list, 5, file0(list[5], { mode: '100644' }))],
    ['a hunk that says binary', (list) => at(list, 0, { kind: 'binary' })],
    ['a binary that says hunk', (list) => at(list, 4, { kind: 'hunk' })],
    // Named and counted as a whole file is, so that nothing but the missing range is wrong.
    ['a hunk with no range that is right otherwise', (list) => at(list, 4, unitOf(tree(w, 0), tree(w, 1), 5, { kind: null, path: 'p.bin', from: null, files: list[4]?.files ?? [] }, 'hunk', null, ''))],
    ['a range with one field more', (list) => at(list, 0, { range: { ...range(list[0]), more: 1 } })],
    ['a line as text', (list) => at(list, 0, { line: '1' })],
    ['a count of another range', (list) => at(list, 0, { removed: 2 })],
    ['a range with half a line', (list) => at(list, 0, { range: { ...range(list[0]), oldAt: 0.5 } })],
    ['a range with an end below nought', (list) => at(list, 0, { range: { ...range(list[0]), oldCount: -1 } })],
    ['no range', (list) => at(list, 0, { range: null })],
    ['a range of a whole file', (list) => at(list, 2, { range: range(list[0]) })],
    ['no hint', (list) => at(list, 0, { hint: null })],
    ['one field more', (list) => at(list, 0, { more: 1 })],
    ['null for a unit', (list) => [null, ...list.slice(1)]],
    ['no list', () => ({})],
  ]
  for (const [what, change] of cases) {
    const record = JSON.parse(good) as Kept
    const bad = JSON.stringify({ ...record, units: change(record.units) }, null, 2)
    assert.notEqual(`${bad}\n`, good, what)
    fs.writeFileSync(file, bad)
    assert.throws(() => again(w), /it is not as it was written/, what)
    assert.equal(text(file), bad, `${what}: nothing was made in its place`)
    forge(w, 1, bad)
    assert.throws(() => again(w), /it does not say what differs between these two captures/, `${what}, listed so`)
    forge(w, 1, good)
  }
  for (const bad of ['', 'null', '{"layout":1', good.replace('"layout": 1', '"layout": 2'), text(recordOf(w, 2))]) {
    fs.writeFileSync(file, bad)
    assert.throws(() => again(w), /it is not as it was written/)
    forge(w, 1, bad)
    assert.throws(() => again(w), /it is not the record of these two captures/)
    forge(w, 1, good)
  }
  assert.deepEqual(again(w).units, w.chain.units)
})

test('a record that is gone, or a listing that is gone or damaged, is refused and nothing is worked out again', () => {
  const w = chained(TWO)
  const [file, listing] = [recordOf(w, 1), listingOf(w)]
  const [record, listed] = [text(file), text(listing)]
  fs.rmSync(file)
  assert.throws(() => again(w), /edges[\\/][0-9a-f-]+\.json holds the ranges .* and it is gone\..*Put the file back as it was, or pin again/)
  assert.equal(fs.existsSync(file), false)
  fs.writeFileSync(file, record)

  fs.rmSync(listing)
  assert.throws(() => again(w), /edges\.json lists the ranges .* and it is gone\. Put it back/)
  assert.equal(fs.existsSync(listing), false)
  // A digest of another making is not one of ours that went wrong: it is refused all the same.
  for (const bad of ['', '[]', '{"layout":1}', '{"layout":1,"edges":[]}', listed.replace('"layout": 1', '"layout": 2'), listed.replace('"1:', '"2:'), listed.replace(/"1:[0-9a-f]+"/, '7')]) {
    fs.writeFileSync(listing, bad)
    assert.throws(() => again(w), /edges\.json lists the ranges .* and it is damaged\. Put it back/, bad)
    assert.equal(text(listing), bad)
  }
  fs.writeFileSync(listing, listed)
  assert.deepEqual(again(w).units, w.chain.units)
})

test('a record a command wrote and did not live to list is taken as it is, and listed', () => {
  const w = chained(TWO, other(0))
  const [listing, key] = [listingOf(w), `${tree(w, 0)}-${tree(w, 1)}`]
  const listed = JSON.parse(text(listing)) as { edges: Record<string, string> }
  const { [key]: digest, ...rest } = listed.edges
  fs.writeFileSync(listing, JSON.stringify({ ...listed, edges: rest }))
  assert.deepEqual(range(edgeUnits(w.store, tree(w, 0), tree(w, 1), other(1))[0]), { oldAt: 0, oldCount: 1, newAt: 0, newCount: 0 })
  assert.deepEqual(JSON.parse(text(listing)).edges, listed.edges)
  assert.ok(digest)
})

test('a first command that ends between two records leaves a chain that can still be read', () => {
  const store = openStore(path.join(tmp('compare-store'), 'store'))
  const made = capturesIn(store, ...TWO)
  const pairs = [1, 2].map((k): [string, string] => [made[k - 1]?.tree as string, made[k]?.tree as string])
  let asked = 0
  const ends: typeof units = (...given) => {
    if (++asked === 2) throw new Error('ended here')
    return other(0)(...given)
  }
  assert.throws(() => recordsOf(store, pairs, ends), /ended here/)
  assert.equal(fs.readdirSync(path.join(store.dir, 'edges')).length, 1)
  const [first] = recordsOf(store, pairs, other(1))
  assert.deepEqual(range(first?.[0]).oldAt, 0, 'the first answer stands')
})

test('units that are not what differs between two captures are never written down', () => {
  const w = chained(TWO.slice(0, 1))
  const two = chained(TWO.slice(0, 2))
  assert.throws(() => edgeUnits(two.store, tree(two, 1), tree(two, 0), () => []), /is not what differs between them, so nothing was written down/)
  assert.equal(fs.existsSync(path.join(two.store.dir, 'edges', `${tree(two, 1)}-${tree(two, 0)}.json`)), false)
  assert.equal(fs.existsSync(listingOf(w)), false, 'a chain of no edge writes nothing')
})
