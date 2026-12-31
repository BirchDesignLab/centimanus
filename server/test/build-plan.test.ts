// The build page's layout: from steps to columns, rows and threads. No two labels overlap, every need
// has its thread, and nothing is left out. One column width: a wide drawing scrolls in its own box.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { depthsOf, lay } from '../../web/src/build/plan.ts'
import type { Box, Plan, PlanStep } from '../../web/src/build/plan.ts'

const step = (id: string, needs: string[] = [], done = false): PlanStep => ({
  id,
  needs: needs.map((n) => (n.startsWith('ruled:') ? { kind: 'ruled', name: n.slice(6) } : { kind: 'merged', name: n })),
  done,
})

// 22 steps, 11 deep, five lanes that part and join again.
const LANES = ['map', 'sync', 'voice', 'photo', 'away']
const LONG = [
  step('base-1', [], true),
  step('base-2', ['base-1'], true),
  step('base-3', ['base-2'], true),
  ...LANES.map((l) => step(`${l}-1`, ['base-3'])),
  ...LANES.map((l) => step(`${l}-2`, [`${l}-1`])),
  step('case', ['map-2', 'sync-2']),
  step('sound', ['voice-2', 'photo-2']),
  step('origin', ['away-2']),
  step('case-2', ['case']),
  step('sound-2', ['sound', 'origin']),
  step('join', ['case-2', 'sound-2']),
  step('device', ['join']),
  step('show', ['device']),
  step('after', ['show']),
]
const CASES: Record<string, PlanStep[]> = {
  LONG,
  ONE: [step('only')],
  STAR: [step('root'), ...Array.from({ length: 9 }, (_, i) => step(`leaf-${i}`, ['root']))],
  SIX: [step('a'), step('b'), step('c'), step('d', ['a', 'ruled:paint']), step('e', ['b', 'ruled:paint']), step('f', ['c']), step('g', ['ruled:ink'])],
  MISSING: [step('a'), step('b', ['a', 'gone']), step('c', ['ruled:made-long-ago'])],
  // Long threads over steps in their own rows.
  OVER: [step('a'), step('b', ['a']), step('c', ['b']), step('d', ['c', 'a']), step('e', ['d', 'a']), step('x'), step('y', ['x', 'e'])],
  // The harbor checkout of the demo.
  HARBOR: [step('totals', [], true), step('address', ['totals']), step('summary', ['totals']), step('images', ['totals']), step('tax', ['totals']), step('emails', ['totals']), step('try-it', ['totals']), step('launch', ['address', 'summary']), step('gift-cards', ['totals', 'ruled:gift-card-refunds'])],
}

const each = (check: (name: string, steps: PlanStep[], plan: Plan) => void): void => {
  for (const [name, steps] of Object.entries(CASES)) check(name, steps, lay(steps))
}
const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

test('the long program is the shape the brief asks for', () => {
  assert.equal(LONG.length, 22)
  assert.equal(Math.max(...depthsOf(LONG).values()) + 1, 11)
  assert.equal(new Set(lay(LONG).nodes.map((n) => n.row)).size, 5)
})

test('every step is placed once, in the column of its depth', () => {
  each((at, steps, plan) => {
    assert.deepEqual(plan.nodes.map((n) => n.id), steps.map((s) => s.id), at)
    const depths = depthsOf(steps)
    for (const n of plan.nodes) assert.equal(n.col, depths.get(n.id), `${at}: ${n.id}`)
  })
})

test('no two labels overlap, and all of them are inside the drawing', () => {
  each((at, _steps, plan) => {
    for (const [i, n] of plan.nodes.entries()) {
      assert.ok(n.box.x >= 0 && n.box.y >= 0 && n.box.x + n.box.w <= plan.width && n.box.y + n.box.h <= plan.height, `${at}: ${n.id} is out`)
      for (const other of plan.nodes.slice(i + 1)) assert.ok(!overlaps(n.box, other.box), `${at}: ${n.id} over ${other.id}`)
    }
  })
})

test('every need has its thread, one that no step has and a ruling too', () => {
  each((at, steps, plan) => {
    const all = steps.flatMap((s) => s.needs.map((n) => [s.id, `${n.kind}:${n.name}`, n.kind !== 'ruled' && steps.some((x) => x.id === n.name) ? n.name : null]))
    assert.deepEqual(plan.threads.map((t) => [t.to, t.need, t.from]), all, at)
  })
})

test('a thread does not run through the mark of a third step', () => {
  each((at, _steps, plan) => {
    for (const t of plan.threads) {
      for (const n of plan.nodes) {
        if (n.id === t.to || n.id === t.from) continue
        for (let i = 1; i < t.points.length; i++) {
          const [ax, ay] = t.points[i - 1] as [number, number]
          const [bx, by] = t.points[i] as [number, number]
          for (let f = 0; f <= 1; f += 0.01) {
            const x = ax + (bx - ax) * f
            const y = ay + (by - ay) * f
            assert.ok(Math.abs(x - n.x) > 9 || Math.abs(y - n.y) > 9, `${at}: ${t.from ?? t.need} to ${t.to} runs through ${n.id}`)
          }
        }
      }
    }
  })
})

test('a thread is solid from a step that is done, and dotted from one that is not', () => {
  const plan = lay([step('a', [], true), step('b'), step('c', ['a', 'b'])])
  assert.deepEqual(plan.threads.map((t) => [t.from, t.solid]), [['a', true], ['b', false]])
})

test('a chain keeps one row, and the same program gives the same drawing', () => {
  const rows = new Map(lay(LONG).nodes.map((n) => [n.id, n.row]))
  for (const lane of LANES) assert.equal(rows.get(`${lane}-1`), rows.get(`${lane}-2`), lane)
  assert.equal(new Set(['base-1', 'base-2', 'base-3'].map((id) => rows.get(id))).size, 1)
  assert.equal(new Set(['join', 'device', 'show', 'after'].map((id) => rows.get(id))).size, 1)
  assert.deepEqual(lay(LONG), lay(structuredClone(LONG)))
})

test('needs that go round do not hang the layout, and every step is still placed', () => {
  assert.equal(lay([step('a', ['b']), step('b', ['a']), step('c', ['c'])]).nodes.length, 3)
})
