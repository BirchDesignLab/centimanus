// The rule of what each change needs, held to the reference and its verifier in ref/.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineage } from '../src/lineage.ts'
import type { Range, Unit } from '../src/units.ts'
import { planOf, port, reference, verify } from './oracle.ts'
import type { Hint, Rows } from './oracle.ts'

const one = (text: string): Rows => ({ p: reference.lines(new Uint8Array(Buffer.from(text))) })

// 24 chains written by hand, then 512 from a seed: every capture comes back, every choice that holds
// what it requires gives the bytes of an independent model, and every other is refused.
test('the verifier passes on the production rule: fixtures, prefixes, and every choice of every seeded chain', () => {
  assert.deepEqual(verify(port), { fixtures: 24, seed: '0x51a7c0de', chains: 512, prefixes: 2866, selections: 73472, closed: 18723, blocked: 54749 })
})

// The adapter turns away what the reference does. Ranges it let through would be checked by nobody.
test('ranges for a path that is not there, or of five numbers, are refused by the reference and by the adapter', () => {
  const captures = [one('a\nb\n'), one('A\nb\n')]
  const good: Hint = [0, 1, 0, 1]
  const wrong: [string, Rows[], Record<string, Hint[]>][] = [
    ['a path that is not there', captures, { p: [good], q: [good] }],
    ['a path that came with this capture', [{}, one('a\n')], { p: [good] }],
    ['a range of five numbers', captures, { p: [[...good, 0] as unknown as Hint] }],
  ]
  for (const make of [reference.lineage, port]) {
    assert.equal(make(captures, [{ p: [good] }]).units.length, 1)
    for (const [what, given, hints] of wrong) assert.throws(() => make(given, [hints]), `${make === port ? 'the adapter' : 'the reference'}: ${what}`)
  }
})

// The verifier follows what is required to its end, and looks at the inferred mark in one fixture.
test('what each unit reads, and which are inferred, are as the reference has them on chains full of equal lines', () => {
  let x = 0x2545f491
  const pick = (n: number): number => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return (x >>> 0) % n
  }
  let units = 0
  let inferred = 0
  for (let chain = 0; chain < 300; chain++) {
    const lines = Array.from({ length: pick(8) }, () => pick(30))
    const captures: Rows[] = []
    for (let k = 0; k < 6; k++) {
      captures.push(one(lines.map((n) => `${n}\n`).join('')))
      for (let edits = 1 + pick(2); edits > 0; edits--) lines.splice(pick(lines.length + 1), pick(3), ...Array.from({ length: pick(3) }, () => pick(30)))
    }
    const want = reference.lineage(captures).units
    const got = port(captures).units
    assert.deepEqual(
      got.map((u) => [u.edge, u.range, u.requires, u.inferred]),
      want.map((u) => [u.edge, u.range, u.requires, u.inferred]),
      `chain ${chain}`,
    )
    units += got.length
    inferred += got.filter((u) => u.inferred).length
  }
  assert.ok(inferred > 100 && units - inferred > 100, `${inferred} of ${units} are inferred`)
})

test('the units of a version come in the order of their places, not of their captures', () => {
  // The last line first, then the first, then a line taken out between them, then the last again.
  const { plan } = planOf([one('a\nb\nc\nd\n'), one('a\nb\nc\nD\n'), one('A\nb\nc\nD\n'), one('A\nc\nD\n'), one('A\nc\nDD\n')])
  assert.deepEqual(plan.places([1, 2, 3, 4]), [2, 3, 4], 'the first unit has no line left')
  assert.deepEqual(plan.places([1, 2, 3]), [2, 3, 1])
  assert.deepEqual(plan.places([1, 3]), [3, 1])
  assert.deepEqual(plan.places([4]), [], 'no version, no places')
})

// What a store or a record of ranges could give that is wrong. Each is refused with the file named.
test('edges that do not follow from each other, and ranges that do not fit, are refused', () => {
  const contents: Record<string, string> = { one: 'a\nb\nc\n', two: 'A\nb\nC\n', three: 'x\nx\n', four: 'x\n' }
  const edit = (from: string, to: string, ...ranges: [number, number, number, number][]): Unit[] =>
    ranges.map(([oldAt, oldCount, newAt, newCount]) => {
      const range: Range = { oldAt, oldCount, newAt, newCount }
      return { id: 1, name: '', path: 'f', from: null, kind: 'hunk', line: 1, removed: 0, added: 0, hint: '', files: [{ path: 'f', fromMode: '100644', fromOid: from, mode: '100644', oid: to }], range }
    })
  const plan = (start: string, ...edges: Unit[][]) => lineage(new Map([['f', { mode: '100644', oid: start }]]), edges, (oid) => Buffer.from(contents[oid] ?? ''))
  assert.equal(plan('one', edit('one', 'two', [0, 1, 0, 1], [2, 1, 2, 1])).units.length, 2)
  assert.throws(() => plan('one', edit('one', 'two', [0, 1, 0, 1])), /^Error: f: .*do not give the finish back/)
  assert.throws(() => plan('one', edit('one', 'two', [0, 1, 0, 1], [1, 2, 1, 2])), /f: .*do not keep the lines between them/)
  assert.throws(() => plan('one', edit('one', 'two', [0, 1, 0, 1], [1.5, 1, 1.5, 1])), /f: .*do not keep the lines between them/)
  assert.throws(() => plan('three', edit('three', 'four', [0, 1, 1, 0])), /f: .*do not keep the lines between them/)
  assert.throws(() => plan('one', edit('one', 'one', [1, 1, 1, 1])), /f: .*changes nothing/)
  assert.throws(() => plan('two', edit('one', 'two', [0, 1, 0, 1], [2, 1, 2, 1])), /edge 1 of the chain does not find f as the one before left it/)
  assert.throws(() => plan('one').replay([1]), /there is no unit 1/)
})

// What is required keeps a unit from being laid where it was not made. Should a unit ever fail to say
// what it requires, its place still has to be found, and nothing is put near it instead.
test('a unit whose place is not there gives no version, even when it does not say what it requires', () => {
  const lifetime: Rows[] = [one('a\n'), {}, one('b\n'), one('c\n')]
  const cases: [string, Rows[], number][] = [
    ['a line that is not there', [one('a\n'), one('a\nb\n'), one('a\nB\n')], 2],
    ['two neighbours that are not side by side', [one('x\ny\nz\n'), one('x\nz\n'), one('x\nq\nz\n')], 2],
    ['a last line that is not the last', [one('x\ny\n'), one('x\n'), one('x')], 2],
    ['a file that is not there', [{}, one('a\n'), one('b\n')], 2],
    ['a file made anew under the same name', lifetime, 3],
    ['a path that is not free', lifetime, 2],
    ['a file that is not as it was when it went', [one('a\nb\n'), one('A\nb\n'), {}], 2],
  ]
  for (const [what, captures, id] of cases) {
    const { plan } = planOf(captures)
    const unit = plan.units[id - 1]
    assert.ok(unit?.requires.length, what)
    assert.equal(plan.check([id]).ok, false, what)
    unit.requires = []
    assert.deepEqual(plan.check([id]), { ok: true }, what)
    assert.deepEqual(plan.replay([id]), { ok: false, reason: 'preimage', outcome: 'unknown', edge: unit.edge }, what)
  }
})
