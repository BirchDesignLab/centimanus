// No false opening, held to every world there is. A small program and facts with holes in them are made
// from a seed; every way to fill the holes is tried, the change is made to each filled world, and what is
// ready and has a place there is worked out here by itself (truth below, not whatIf's own). Then:
//
//   what whatIf says would be ready is ready in every world;
//   what it says would fit is ready, held by nobody and has a place in every world;
//   what it says would not fit has a place in no world;
//   what it says waits is ready in no world, for exactly the needs that are missing in every one;
//   and the same of each layer further on, with what the layer supposes done in that world as well.
//
// Pure: no files, no process, no clock. The seeds are fixed, so a failure comes back.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PullRequest } from '../src/facts.ts'
import type { Change, Given, Holder } from '../src/given.ts'
import { known, notKnown } from '../src/known.ts'
import type { Known } from '../src/known.ts'
import { order, parseProgram } from '../src/program.ts'
import type { Program } from '../src/program.ts'
import type { Run } from '../src/runs.ts'
import { stateOf } from '../src/state.ts'
import { whatIf } from '../src/whatif.ts'
import type { Layer } from '../src/whatif.ts'

function random(seed: number): (n: number) => number {
  let a = seed >>> 0
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) % n
  }
}

const live: Run = { runId: 'live', ended: known(false), how: known(null), what: known(null), asks: known([]), ownerAlive: known(true), next: known(null), stopPoint: known(null) }
type Pr = 'none' | 'open' | 'merged'
// One world, with nothing in it not known.
type World = { prs: Map<string, Pr>; rulings: string[]; done: string[]; runs: Map<string, boolean>; held: string[] }
// What the facts do not say of it.
type Holes = { prs: boolean; cut: string[]; rulings: boolean; done: boolean; runs: string[]; holds: boolean }
const NO_HOLES: Holes = { prs: false, cut: [], rulings: false, done: false, runs: [], holds: false }

const IDS = ['a', 'b', 'c', 'd']
const RULINGS = ['x', 'y']

function made(seed: number): { program: Program; world: World; holes: Holes; changes: Change[] } {
  const pick = random(seed)
  const kinds = IDS.map(() => (pick(4) === 0 ? 'you' : 'wave'))
  const steps = IDS.map((id, i) => {
    const needs: string[] = []
    for (let j = 0; j < i; j++) if (pick(3) === 0) needs.push(`${kinds[j] === 'you' || pick(4) === 0 ? 'done' : 'merged'}:${IDS[j]}`)
    for (const r of RULINGS) if (pick(4) === 0) needs.push(`ruled:${r}`)
    return kinds[i] === 'you' ? { id, kind: 'you', needs } : { id, kind: 'wave', tasks: '1', cap: 1, branch: id, needs }
  })
  const got = parseProgram(JSON.stringify({ version: 1, name: 'n', repo: '.', base: 'main', atOnce: 1 + pick(3), steps }))
  const program = got.ok ? got.program : assert.fail(JSON.stringify(got.problems))
  const work = IDS.filter((_, i) => kinds[i] !== 'you')
  const yours = IDS.filter((_, i) => kinds[i] === 'you')
  const world: World = {
    prs: new Map(work.map((id) => [id, (['none', 'none', 'open', 'merged'] as const)[pick(4)] as Pr])),
    rulings: RULINGS.filter(() => pick(2) === 0),
    done: yours.filter(() => pick(2) === 0),
    runs: new Map(work.map((id) => [id, pick(5) === 0])),
    held: work.filter(() => pick(5) === 0),
  }
  const holes: Holes = { prs: pick(6) === 0, cut: work.filter((id) => world.prs.get(id) !== 'merged' && pick(6) === 0), rulings: pick(4) === 0, done: pick(4) === 0, runs: work.filter(() => pick(6) === 0), holds: pick(6) === 0 }
  const changes: Change[] = []
  for (const id of work) if (world.prs.get(id) !== 'merged' && pick(4) === 0) changes.push({ kind: 'merged', step: id })
  for (const id of yours) if (pick(3) === 0) changes.push({ kind: 'done', step: id })
  for (const r of RULINGS) if (pick(3) === 0) changes.push({ kind: 'ruled', ruling: r })
  for (const id of work) if (pick(8) === 0) changes.push(pick(2) === 0 ? { kind: 'released', step: id } : { kind: 'held', step: id, who: 'new' })
  if (pick(4) === 0) changes.push({ kind: 'atOnce', atOnce: 1 + pick(3) })
  if (pick(4) === 0) changes.push({ kind: 'order', steps: [...IDS].reverse() })
  return { program, world, holes, changes }
}

function givenOf(w: World, h: Holes): Given {
  const pull = (id: string, i: number, pr: Pr): PullRequest[] => (pr === 'none' || h.cut.includes(id) ? [] : [{ number: i + 1, state: pr === 'open' ? 'OPEN' : 'MERGED', headRefName: id, baseRefName: 'main', mergedAt: pr === 'open' ? null : 't', url: 'u' }])
  const byBranch = new Map([...w.prs].map(([id, pr], i) => [id, pull(id, i, pr)]))
  const runs = new Map<string, Known<Run[]>>([...w.runs].map(([id, on]) => [id, h.runs.includes(id) ? notKnown('a hole') : known(on ? [live] : [])]))
  return {
    facts: {
      prs: h.prs ? notKnown('a hole') : known({ byBranch, truncated: h.cut.length > 0, complete: new Set([...w.prs.keys()].filter((id) => !h.cut.includes(id))) }),
      rulings: h.rulings ? notKnown('a hole') : known(w.rulings),
      done: h.done ? notKnown('a hole') : known(w.done),
      runs,
    },
    holds: h.holds ? notKnown('a hole') : known(w.held.map((step): Holder => ({ step, who: 'w' }))),
  }
}

const subsets = <T>(xs: T[]): T[][] => xs.reduce<T[][]>((all, x) => [...all, ...all.map((s) => [...s, x])], [[]])

// Every world the facts allow.
function filled(w: World, h: Holes): World[] {
  const work = [...w.prs.keys()]
  let out: World[] = [w]
  for (const id of h.prs ? work : h.cut) out = out.flatMap((o) => (['none', 'open', 'merged'] as const).map((pr) => ({ ...o, prs: new Map(o.prs).set(id, pr) })))
  for (const id of h.runs) out = out.flatMap((o) => [true, false].map((on) => ({ ...o, runs: new Map(o.runs).set(id, on) })))
  if (h.rulings) out = out.flatMap((o) => subsets(RULINGS).map((rulings) => ({ ...o, rulings })))
  if (h.done) out = out.flatMap((o) => subsets(IDS.filter((id) => !work.includes(id))).map((done) => ({ ...o, done })))
  if (h.holds) out = out.flatMap((o) => subsets(work).map((held) => ({ ...o, held })))
  return out
}

// The change made to a world by hand, then who is ready and who has a place, counted by hand.
function truth(program: Program, w: World, changes: Change[]): { ready: string[]; line: string[]; fits: string[]; missing: Map<string, string[]> } {
  const at: World = { prs: new Map(w.prs), runs: w.runs, rulings: [...w.rulings], done: [...w.done], held: [...w.held] }
  let atOnce = program.atOnce
  let steps = program.steps
  for (const c of changes) {
    if (c.kind === 'merged') at.prs.set(c.step, 'merged')
    else if (c.kind === 'done') at.done.push(c.step)
    else if (c.kind === 'ruled') at.rulings.push(c.ruling)
    else if (c.kind === 'released') at.held = at.held.filter((x) => x !== c.step)
    else if (c.kind === 'held') at.held.push(c.step)
    else if (c.kind === 'atOnce') atOnce = c.atOnce
    else steps = c.steps.map((id) => program.steps.find((s) => s.id === id) ?? assert.fail(id))
  }
  const states = stateOf(program, givenOf(at, NO_HOLES).facts)
  const ready = states.filter((s) => s.kind === 'ready').map((s) => s.step)
  const busy = states.filter((s) => s.kind === 'running' || (s.kind !== 'done' && at.held.includes(s.step))).length
  const line = order({ ...program, steps }).steps.filter((s) => s.kind !== 'you' && ready.includes(s.id) && !at.held.includes(s.id)).map((s) => s.id)
  return { ready, line, fits: line.slice(0, Math.max(0, atOnce - busy)), missing: new Map(states.map((s) => [s.step, s.kind === 'waits' ? s.blockers.map((b) => b.need) : []])) }
}

// The changes with what the first layers suppose done as well, layer by layer.
function layered(program: Program, changes: Change[], layers: Layer[]): Change[][] {
  let all = changes
  return layers.map((l) => (all = [...all, ...l.assumes.map((x): Change => (program.steps.find((s) => s.id === x.step)?.kind === 'you' ? { kind: 'done', step: x.step } : { kind: 'merged', step: x.step }))]))
}

test('what is said to open opens in every world the facts allow, and what is said to be shut is shut in every one', () => {
  const seen = { further: 0, fit: 0, not: 0, open: 0, waits: 0, worlds: 0 }
  for (let seed = 1; seed <= 8000; seed++) {
    const { program, world, holes, changes } = made(seed)
    const got = whatIf(program, givenOf(world, holes), changes)
    const after = got.projected.steps
    const { layers } = got.difference.furtherOn
    const further = layered(program, changes, layers)
    seen.further += layers.filter((l) => l.moves).length
    for (const w of filled(world, holes)) {
      seen.worlds++
      for (const [i, l] of layers.entries()) {
        const then = truth(program, w, further[i] as Change[])
        for (const s of l.wouldBecomeReady) assert.ok(then.ready.includes(s.step), `seed ${seed}, layer ${i + 1}, ${s.step}: not ready in one world`)
        for (const id of l.wouldNowFit) assert.ok(then.fits.includes(id), `seed ${seed}, layer ${i + 1}, ${id}: no place in one world`)
        for (const s of l.wouldNotFit) assert.ok(!then.fits.includes(s.step), `seed ${seed}, layer ${i + 1}, ${s.step}: a place in one world`)
      }
      const real = truth(program, w, changes)
      for (const s of after) {
        const said = `seed ${seed}, step ${s.step}: ${s.state}, ${s.place.is}`
        if (s.state === 'ready') assert.ok(real.ready.includes(s.step), `${said}: not ready in one world`)
        if (s.place.is === 'would fit') assert.ok(real.fits.includes(s.step), `${said}: no place in one world`)
        if (s.place.is === 'would not fit') assert.ok(!real.fits.includes(s.step), `${said}: a place in one world`)
        if (s.state === 'waits') assert.deepEqual(got.difference.stillWaits.find((x) => x.step === s.step)?.left.map((l) => l.need), real.missing.get(s.step), said)
      }
    }
    seen.fit += after.filter((s) => s.place.is === 'would fit').length
    seen.not += after.filter((s) => s.place.is === 'would not fit').length
    seen.waits += got.difference.stillWaits.length
    seen.open += got.difference.wouldBecomeReady.length
  }
  // A comparison that never commits itself would pass the above.
  for (const [what, n] of Object.entries(seen)) assert.ok(n > 50, `only ${n} of ${what}`)
})

test('with nothing missing from the facts nothing is left open, and it is what the count by hand says', () => {
  let moved = 0
  for (let seed = 8001; seed <= 14000; seed++) {
    const { program, world, changes } = made(seed)
    const got = whatIf(program, givenOf(world, NO_HOLES), changes)
    const real = truth(program, world, changes)
    assert.deepEqual([got.notKnown, got.difference.fitNotKnown], [[], []], `seed ${seed}`)
    assert.deepEqual(got.projected.steps.filter((s) => s.place.is === 'would fit').map((s) => s.step).sort(), [...real.fits].sort(), `seed ${seed}`)
    // Each layer names exactly who gets a place in it, and exactly who is ready and has none.
    const { layers } = got.difference.furtherOn
    let before = real
    for (const [i, all] of layered(program, changes, layers).entries()) {
      const then = truth(program, world, all)
      const l = layers[i] as Layer
      const said = `seed ${seed}, layer ${i + 1}`
      if (l.moves) moved++
      assert.deepEqual([...l.wouldNowFit].sort(), then.fits.filter((id) => !before.fits.includes(id)).sort(), said)
      assert.deepEqual(l.wouldNotFit.map((x) => x.step).sort(), then.line.filter((id) => !then.fits.includes(id)).sort(), said)
      assert.deepEqual(l.wouldBecomeReady.map((x) => x.step).sort(), then.ready.filter((id) => !before.ready.includes(id)).sort(), said)
      for (const x of l.assumes) assert.ok(x.person || (x.heldBy.known && x.heldBy.value.length > 0) || before.fits.includes(x.step), `${said}: ${x.step} is supposed done with no place`)
      if (!l.moves) assert.deepEqual([then.fits.filter((id) => !before.fits.includes(id)), then.ready.filter((id) => !before.ready.includes(id))], [[], []], said)
      before = then
    }
  }
  assert.ok(moved > 150, `only ${moved} layers that move`)
})
