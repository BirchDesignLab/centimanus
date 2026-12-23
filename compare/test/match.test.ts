// The narrow mark: a hunk that could sit elsewhere, and what goes by it. Held to an oracle of its own
// (offsets.ts), and the reasons looked at apart from what each unit requires.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChainUnit } from '../src/lineage.ts'
import { offsets, shifted, touched } from './offsets.ts'
import type { Hint } from './offsets.ts'
import { planOf, reference } from './oracle.ts'
import type { Rows } from './oracle.ts'

const rowsOf = (text: string): Uint8Array[] => reference.lines(new Uint8Array(Buffer.from(text)))
const linesOf = (text: string): string[] => rowsOf(text).map((r) => Buffer.from(r).toString())
const captures = (texts: string[]): Rows[] => texts.map((t) => ({ f: rowsOf(t) }))
const hintOf = (u: ChainUnit): Hint => [u.range?.oldAt, u.range?.oldCount, u.range?.newAt, u.range?.newCount] as Hint

type Hints = Record<string, Hint[]>[]

// The units of a chain of one file, and each mark compared with every offset there is.
function checked(texts: string[], hints?: Hint[][]): { units: ChainUnit[]; hints: Hints; swayed: number } {
  const { plan } = planOf(captures(texts), hints?.map((h) => ({ f: h })))
  const { units } = plan
  const all: Hints = texts.slice(1).map((_, k) => ({ f: units.filter((u) => u.edge === k + 1).map(hintOf) }))
  const given = all.map((h, k): Record<string, Hint[]> => (h.f?.length || texts[k] !== texts[k + 1] ? h : {}))
  const base = reference.lineage(captures(texts), given)
  const choices = Array.from({ length: 1 << units.length }, (_, mask) => units.filter((_, i) => mask & (1 << i)).map((u) => u.id - 1))
  const outcome = (plan: typeof base, ids: number[]): string => {
    const r = plan.replay(ids)
    return r.ok ? Buffer.concat(r.files.f ?? []).toString('latin1') : 'none'
  }
  let swayed = 0
  for (const u of units) {
    if (!u.range) continue
    const [before, after] = [linesOf(texts[u.edge - 1] as string), linesOf(texts[u.edge] as string)]
    const ranges = all[u.edge - 1]?.f as Hint[]
    const k = units.filter((x) => x.edge === u.edge).indexOf(u)
    const other = offsets(before, after, ranges, k)
    const { up = 0, down = 0, lines = [], joins = null } = u.match ?? {}
    const story = `${JSON.stringify(texts)} unit ${u.id}`
    assert.deepEqual([...Array.from({ length: up }, (_, i) => i - up), ...Array.from({ length: down }, (_, i) => i + 1)], other, story)
    assert.equal(u.match === null, !other.length, story)
    assert.deepEqual(lines.flatMap(([first, last]) => Array.from({ length: last - first + 1 }, (_, i) => first + i)), touched(before, after, ranges, k), story)
    const [, , q, n] = hintOf(u)
    if (other.length) assert.deepEqual(joins, [q + Math.min(0, ...other), q + n + Math.max(0, ...other)], story)

    // At another place of this unit, a choice with neither it nor a unit that goes by it holds the same.
    const free = (id: number): boolean => id !== u.id - 1 && !units[id]?.depends.includes(u.id)
    for (const by of other) {
      const moved = reference.lineage(captures(texts), given.map((h, e) => (e === u.edge - 1 ? { f: shifted(ranges, k, by) } : h)))
      for (const ids of choices) {
        const differs = outcome(base, ids) !== outcome(moved, ids)
        if (differs) swayed++
        if (ids.every(free)) assert.ok(!differs, `${story} by ${by}: ${ids} has no mark and changed`)
      }
    }
  }
  return { units, hints: all, swayed }
}

/** Per unit: how far it could sit up and down, and the units it goes by. */
const marks = (texts: string[], hints?: Hint[][]): unknown[] => checked(texts, hints).units.map((u) => [u.match && [u.match.up, u.match.down], u.depends])
const l = (...rows: string[]): string => rows.map((r) => `${r}\n`).join('')

test('one of two equal lines taken out could be either; what then reads the one that stayed goes by it, requiring nothing', () => {
  const story = [l('x', 'x'), l('x'), l('v')]
  assert.deepEqual(marks(story, [[[0, 1, 0, 0]]]), [[[0, 1], []], [null, [1]]])
  assert.deepEqual(marks(story, [[[1, 1, 1, 0]]]), [[[1, 0], []], [null, [1]]])
  const { units, swayed } = checked(story, [[[1, 1, 1, 0]]])
  assert.deepEqual(units.map((u) => u.requires), [[], []])
  assert.ok(swayed > 0, 'the other match does change what a choice holds')
  assert.deepEqual(units[0]?.match, { up: 1, down: 0, lines: [[0, 0]], joins: [0, 1] })
})

test('among three equal lines a hunk goes on in each direction while the lines are equal', () => {
  const three = [l('x', 'x', 'x'), l('x', 'x')]
  assert.deepEqual(marks(three, [[[0, 1, 0, 0]]]), [[[0, 2], []]])
  assert.deepEqual(marks(three, [[[1, 1, 1, 0]]]), [[[1, 1], []]])
  assert.deepEqual(marks(three, [[[2, 1, 2, 0]]]), [[[2, 0], []]])
  // A pattern of two lines moves by one as well: "a b" out of "a b a b" is "b a" too.
  assert.deepEqual(marks([l('a', 'b', 'a', 'b'), l('a', 'b')], [[[0, 2, 0, 0]]]), [[[0, 2], []]])
})

test('lines put in at either edge of a file, with no line needed beyond them', () => {
  assert.deepEqual(marks([l('x', 'm'), l('x', 'x', 'm')], [[[0, 0, 0, 1]]]), [[[0, 1], []]])
  assert.deepEqual(marks([l('m', 'x'), l('m', 'x', 'x')], [[[2, 0, 2, 1]]]), [[[1, 0], []]])
  assert.deepEqual(marks([l('m'), l('x', 'm')]), [[null, []]])
  assert.deepEqual(marks([l('m'), l('m', 'x')]), [[null, []]])
})

test('lines are equal byte for byte: a CR, or a missing last LF, makes another line', () => {
  assert.deepEqual(marks(['x\r\nx\n', 'x\n']), [[null, []]])
  assert.deepEqual(marks(['x\r\nx\r\n', 'x\r\n'], [[[0, 1, 0, 0]]]), [[[0, 1], []]])
  assert.deepEqual(marks(['x\nx', 'x\n']), [[null, []]])
})

test('an equal line far off, with others between, marks nothing, though the wider suspicion is kept', () => {
  const start = l('f {', 'a', '}', 'only here', 'g {', 'b')
  const { units } = checked([start, start + l('}'), start + l('}', 'c'), start + l('};', 'c')])
  assert.deepEqual(units.map((u) => [u.match, u.depends, u.inferred]), [[null, [], true], [null, [], true], [null, [], true]])
})

test('what is made on a unit with a match goes by it through what it requires; an edit elsewhere does not', () => {
  // The second "x" put in, then changed, then changed again; and "far" beside.
  const story = [l('a', 'x', 'b', 'far'), l('a', 'x', 'x', 'b', 'far'), l('a', 'x', 'y', 'b', 'FAR'), l('a', 'x', 'z', 'b', 'FAR')]
  const { units } = checked(story, [[[2, 0, 2, 1]]])
  assert.deepEqual(units.map((u) => [u.requires, u.match && [u.match.up, u.match.down], u.depends]), [[[], [1, 0], []], [[1], null, [1]], [[], null, []], [[2], null, [1]]])
})

test('hunks side by side keep one line between them, so each stops there', () => {
  // One line between: neither can move toward the other.
  assert.deepEqual(marks([l('x', 'x', 'x', 'x'), l('x', 'x')], [[[0, 1, 0, 0], [2, 1, 1, 0]]]), [[null, []], [[0, 1], []]])
  // Two between: either can move by one, the other staying.
  assert.deepEqual(marks([l('x', 'x', 'x', 'x', 'x'), l('x', 'x', 'x')], [[[0, 1, 0, 0], [3, 1, 2, 0]]]), [[[0, 1], []], [[1, 1], []]])
})

test('on seeded chains of tiny files every mark is every offset there is, and an unmarked choice holds the same at each', () => {
  let x = 0x1b873593
  const pick = (n: number): number => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) % n
  }
  const count = { units: 0, direct: 0, reading: 0, swayed: 0 }
  for (let chain = 0; chain < 500; chain++) {
    const word = (): string => ['x', 'x', 'y', '}', 'x\r'][pick(5)] as string
    const rows = Array.from({ length: 1 + pick(5) }, word)
    const texts: string[] = []
    for (let k = 0; k < 4; k++) {
      texts.push(l(...rows).slice(0, pick(6) ? undefined : -1))
      rows.splice(pick(rows.length + 1), pick(3), ...Array.from({ length: pick(3) }, word))
      if (!rows.length) rows.push('x')
    }
    const { units, swayed } = checked(texts)
    count.units += units.length
    count.direct += units.filter((u) => u.match).length
    count.reading += units.filter((u) => u.depends.some((id) => !planClosure(units, u.id).has(id))).length
    count.swayed += swayed
  }
  assert.ok(count.direct > 100 && count.reading > 20 && count.swayed > 100 && count.units - count.direct > 200, JSON.stringify(count))
})

// All a unit requires, worked out here from the direct ones.
function planClosure(units: ChainUnit[], id: number): Set<number> {
  const all = new Set([id])
  for (const need of all) for (const more of units[need - 1]?.requires ?? []) all.add(more)
  return all
}
