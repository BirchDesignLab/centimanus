// The forecast on plain values: a program, the states of its steps and a small costs table. No files,
// no process, no clock. Proofs for conductor/src/forecast.ts and costs.ts (not sensitive: a wrong
// forecast is a wrong line on a screen; it spends nothing).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COSTS, checkCosts, median, point, range } from '../src/costs.ts'
import type { Costs } from '../src/costs.ts'
import { forecast } from '../src/forecast.ts'
import type { Forecast } from '../src/forecast.ts'
import { parseProgram } from '../src/program.ts'
import type { Program } from '../src/program.ts'
import type { StepState } from '../src/state.ts'

const program = (steps: unknown[]): Program => {
  const got = parseProgram(JSON.stringify({ version: 1, name: 'sweep', repo: 'C:/git/mardiGras', base: 'main', atOnce: 2, steps }))
  return got.ok ? got.program : assert.fail(JSON.stringify(got.problems))
}

const costs: Costs = {
  callsPerTask: range(5, 10, 'test calls'),
  minutesPerTask: range(10, 30, 'test minutes'),
  reviewCalls: range(2, 7, 'test review'),
  windowPerCall: { claude: point(2, 14, 'test claude'), codex: point(4, 21, 'test codex') },
  mergeWaitMinutes: median(15, 'test merge wait'),
  session: null,
}
const withSession: Costs = { ...costs, session: { calls: range(8, 12, 'sess calls'), minutes: range(20, 40, 'sess minutes') } }

const done = (step: string): StepState => ({ kind: 'done', step, by: 'merge', reason: 'merged' })
const ready = (step: string): StepState => ({ kind: 'ready', step, owner: 'conductor', reason: 'ready' })
const waits = (step: string, rulings: string[] = []): StepState => ({
  kind: 'waits',
  step,
  reason: 'waits',
  blockers: rulings.map((r) => ({ on: 'ruling' as const, need: `ruled:${r}`, ruling: r, text: r })),
})

const steps = [
  { id: 'A', kind: 'wave', tasks: 'T1,T2,T3', branch: 'a', cap: 10, builds: 'codex', needs: [] },
  { id: 'drill', kind: 'you', what: 'drill', needs: ['merged:A'] },
  { id: 'B', kind: 'wave', tasks: 'T4,T5', branch: 'b', cap: 10, builds: 'claude', needs: ['merged:A', 'ruled:D-7', 'done:drill'] },
  { id: 'key', kind: 'session', branch: 'k', needs: [] },
]

const live = (f: Forecast) => (f.empty ? assert.fail('expected a forecast') : f)

test('nothing left: an empty forecast', () => {
  const p = program(steps)
  assert.deepEqual(forecast(p, p.steps.map((s) => done(s.id)), costs), { empty: true })
})

test('ranges scale by the number of tasks, and a figure carries its source', () => {
  const one = live(forecast(program([steps[0]]), [ready('A')], costs))
  assert.deepEqual(one.calls, { lo: 15, hi: 30, source: 'test calls' })
  assert.deepEqual(one.minutes, { lo: 30, hi: 90, source: 'test minutes' })
  const two = live(forecast(program([{ ...steps[0], tasks: 'T1,T2,T3,T4,T5,T6' }]), [ready('A')], costs))
  assert.equal(two.calls?.lo, 30)
  assert.equal(two.calls?.hi, 60)
  assert.equal(two.minutes?.hi, 180)
  const f = live(forecast(program([steps[0], { ...steps[2], needs: ['merged:A'] }]), [ready('A'), waits('B')], costs))
  assert.equal(f.calls?.lo, 25)
  assert.equal(f.calls?.hi, 50)
})

test('a step done is not counted; a step in review has its merge but no work left', () => {
  const p = program([steps[0], { ...steps[2], needs: ['merged:A'] }])
  const f = live(forecast(p, [{ kind: 'in review', step: 'A', reason: 'open', pr: { number: 3, url: 'u' } }, ready('B')], costs))
  assert.equal(f.calls?.lo, 10)
  assert.deepEqual(f.sittings.merges, ['A', 'B'])
  const g = live(forecast(p, [done('A'), ready('B')], costs))
  assert.deepEqual(g.remaining, ['B'])
  assert.deepEqual(g.sittings.merges, ['B'])
})

test("a wave that opens a pull request has its review's calls once, up to its cap, with their source; none, push and a pull request that is open have none", () => {
  const callsOf = (over: object, state: StepState = ready('A')) => live(forecast(program([{ ...steps[0], ...over }]), [state], costs))
  assert.deepEqual(callsOf({ then: 'pr' }).calls, { lo: 17, hi: 37, source: 'test calls; test review' })
  assert.deepEqual(callsOf({ then: 'pr', reviewCap: 3 }).calls, { lo: 17, hi: 33, source: 'test calls; test review' })
  assert.deepEqual(callsOf({ then: 'pr', reviewCap: 1 }).calls, { lo: 16, hi: 31, source: 'test calls; test review' })
  for (const over of [{ then: 'pr', review: 'none' }, { then: 'push', review: 'codex' }, {}]) assert.deepEqual(callsOf(over).calls, { lo: 15, hi: 30, source: 'test calls' })
  assert.equal(callsOf({ then: 'pr' }, { kind: 'in review', step: 'A', reason: 'open', pr: { number: 3, url: 'u' } }).calls, null)
  // The builder's window is not charged with calls that another vendor makes.
  assert.deepEqual(callsOf({ then: 'pr' }).windows, callsOf({}).windows)
})

test('window points are per vendor from builds or on; a step that names none is "not said" with no figure', () => {
  const f = live(forecast(program(steps), [ready('A'), waits('drill'), waits('B', ['D-7']), ready('key')], costs))
  const by = Object.fromEntries(f.windows.map((w) => [w.vendor, w]))
  assert.deepEqual(by.codex?.points, { lo: 60, hi: 120, source: 'test calls; test codex' })
  assert.deepEqual(by.claude?.points, { lo: 20, hi: 40, source: 'test calls; test claude' })
  assert.equal(by.claude?.perCallHigh?.points, 14)
  assert.equal(by['not said']?.points, null)
  assert.deepEqual(by['not said']?.steps, ['key'])
  const on = live(forecast(program([{ id: 's', kind: 'session', branch: 's', on: 'codex', needs: [] }]), [ready('s')], withSession))
  assert.deepEqual(on.windows[0]?.points, { lo: 32, hi: 48, source: 'test calls; test codex' })
})

test('a session has no figure unless the table gives one, and is named', () => {
  const f = live(forecast(program([steps[3]]), [ready('key')], costs))
  assert.equal(f.calls, null)
  assert.equal(f.minutes, null)
  assert.deepEqual(f.noFigure, ['key'])
  const g = live(forecast(program([steps[3]]), [ready('key')], withSession))
  assert.deepEqual(g.calls, { lo: 8, hi: 12, source: 'test calls; sess calls' })
  assert.deepEqual(g.noFigure, [])
})

test('sittings: merges, your steps, rulings still needed and stopped answers', () => {
  const stopped: StepState = { kind: 'stopped', step: 'key', reason: 'stopped', runId: 'r', how: 'capped', asks: [], died: false, returned: false, next: null, stopPoint: null }
  const f = live(forecast(program(steps), [ready('A'), waits('drill'), waits('B', ['D-7', 'D-8']), stopped], costs))
  assert.deepEqual(f.sittings.merges, ['A', 'B', 'key'])
  assert.deepEqual(f.sittings.you, ['drill'])
  assert.deepEqual(f.sittings.rulings, ['D-7', 'D-8'])
  assert.deepEqual(f.sittings.answers, ['key'])
  assert.equal(f.sittings.total, 7)
  assert.ok(f.sittings.source.length > 0)
})

test('earliest finish follows the needs chain and takes the median merge wait after each wave', () => {
  const f = live(forecast(program(steps), [ready('A'), waits('drill'), waits('B', ['D-7']), ready('key')], costs))
  // A (3 tasks: 30 to 90) + merge 15, then drill (0, you), then B (2 tasks: 20 to 60) + merge 15.
  assert.deepEqual(f.finish?.chain, ['A', 'drill', 'B'])
  assert.equal(f.finish?.lo, 30 + 15 + 0 + 20 + 15)
  assert.equal(f.finish?.hi, 90 + 15 + 0 + 60 + 15)
  assert.equal(f.finish?.mergeWait, 15)
  assert.equal(f.finish?.atLeast, true, 'a you step in the chain has no figure')
  assert.match(f.finish?.source ?? '', /test minutes; test merge wait/)
  // A done step is out of the chain.
  const g = live(forecast(program(steps), [done('A'), waits('drill'), waits('B', ['D-7']), ready('key')], costs))
  assert.deepEqual(g.finish?.chain, ['drill', 'B'])
  assert.equal(g.finish?.hi, 60 + 15)
})

test('a costs table with a figure that has no source is refused, and cannot be built', () => {
  assert.throws(() => range(1, 2, ''), /source/)
  assert.throws(() => range(1, 2, '   '), /source/)
  assert.throws(() => point(1, 2, ''), /source/)
  assert.throws(() => median(1, ''), /source/)
  assert.throws(() => range(3, 2, 'x'), /range/)
  const bad: Costs = { ...costs, mergeWaitMinutes: { median: 15, source: '' } }
  assert.deepEqual(checkCosts(bad), ['mergeWaitMinutes: no source'])
  const p = program([steps[0]])
  assert.throws(() => forecast(p, [ready('A')], bad), /refused.*mergeWaitMinutes: no source/)
  assert.throws(() => forecast(p, [ready('A')], { ...costs, callsPerTask: { lo: 1, hi: 2, source: '' } }), /callsPerTask: no source/)
})

test('the real costs table passes its own check and names the merge-waits probe', () => {
  assert.deepEqual(checkCosts(COSTS), [])
  assert.match(COSTS.mergeWaitMinutes.source, /merge-waits probe 12-14-26/)
  assert.match(COSTS.windowPerCall.claude.source, /window-costs probe 12-14-26/)
  assert.match(COSTS.callsPerTask.source, /queryModule recorded waves/)
})

test('a red pull request, or one whose checks run, is forecast as any that is open', () => {
  const p = program(steps)
  const of = (more: object) => forecast(p, [{ kind: 'in review', step: 'A', reason: 'open', pr: { number: 3, url: 'u' }, ...more }, waits('drill'), waits('B', ['D-7']), ready('key')], costs)
  const failed = { head: null, conflicts: 'yes', checks: { is: 'failed', running: false, failed: [{ name: 'Build', url: 'u' }] } }
  assert.deepEqual(of({ standing: failed, after: { runId: 'en_x', died: true, how: 'died' } }), of({}))
  assert.deepEqual(of({ standing: { ...failed, conflicts: 'no', checks: { is: 'running' } } }), of({}))
})
