// A run that goes on from another: what it is started with, which calls are answered from the
// run before, and what happens when Codex refuses a call for usage.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { decidable, decisionIn, planOf, readPrior } from '../src/continue.ts'
import type { Plan, Prior } from '../src/continue.ts'
import { JOURNAL_FILE, keyOf, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { continueCommand } from '../src/main.ts'
import type { Guard } from '../src/preflight.ts'
import { run } from '../src/runtime.ts'
import type { Branch, RunEnd, RunSpec, SeatMap } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { Limits } from '../src/seats/room.ts'
import type { Seat, SeatRequest } from '../src/seats/types.ts'
import { fixture, guard, limits, repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { R1, approved, left, unwritten } from './review-shape.ts'

type Reply = (req: SeatRequest, nth: number) => FakeReply
type Ran = { id: string; end: RunEnd; lines: Line[]; of: (type: string) => Line[]; logs: string[]; seat: FakeSeat }

let made = 0
// One guarded run of labels.js in a throwaway checkout, in its own folder under sandbox/engine.
async function launch(r: Repo, labels: string[], reply: Reply, o: Partial<RunSpec> = {}, g: Partial<Guard> = {}): Promise<Ran> {
  const id = `en_c${++made}`
  const dir = path.join(r.dir, 'sandbox', 'engine', id)
  const seat = fakeSeat('claude', reply)
  const end = await run({
    runId: id, script: fixture('labels.js'), args: { ...r.args, labels }, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 50, runDir: dir, cwd: r.dir,
    extraDirs: [], timeoutMs: 5000, say: () => {}, keep: true, guard: guard(r.data, g), ...o,
  })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const of = (type: string) => lines.filter((l) => l.type === type)
  return { id, end, lines, of, logs: of('log').map((l) => String(l.message)), seat }
}
const prior = (r: Repo, id: string): Prior => {
  const p = readPrior(r.data, id)
  if ('refused' in p) throw new Error(p.refused)
  return p
}
const on = (r: Repo, id: string): Partial<RunSpec> => ({ follows: id, replay: prior(r, id).results })
const ok: Reply = () => ({ output: 'ok' })

// ---------- replay ----------
test('a run that continues another answers that run\'s calls from its journal and pays only for what is new', async () => {
  const r = repo()
  const first = await launch(r, ['a', 'b'], ok)
  const p = prior(r, first.id)
  assert.equal(p.paid, 3)
  assert.equal(p.results.size, 3)
  const rule = 'If a check refuses something, leave it out and report it; never encode, split or disguise a value to pass a check.'
  for (const call of first.seat.calls) assert.deepEqual(call.prompt.split('\n').filter((line) => line === rule), [rule])
  assert.equal(p.results.get(keyOf('labels', 'a', 'say a', 0)), 'ok', 'the journal still uses the script prompt alone')
  const second = await launch(r, ['a', 'b'], () => ({ output: 'new' }), on(r, first.id))
  assert.deepEqual(second.end, { how: 'returned', result: ['ok', 'ok', 'new'] })
  assert.deepEqual(second.of('agent_replayed').map((l) => [l.label, l.output, l.from]), [['a', 'ok', first.id], ['b', 'ok', first.id]])
  assert.equal(second.seat.calls.length, 1, 'only the call with no label, which is never matched, is made')
  assert.equal(second.of('agent_reserved').length, 1)
  assert.equal(second.lines[0]?.follows, first.id)
})

// #108. The same with the real seat, and a run that goes on from it: usertoken.test.ts.
test('a sign-in lost in the middle of a run ends it there: the call is not tried again, one still out is ended, and one that waits its turn is never reserved', async () => {
  const r = repo()
  const why = 'the sign-in is gone, so the call was not started'
  const got = await launch(r, ['a', 'b', 'c'], (req) => (req.label === 'b' ? { unstarted: true, signInLost: true, fail: why } : { never: true }), { script: fixture('fan.js'), maxAtOnce: 2 })
  assert.deepEqual(got.end, { how: 'interrupted', reason: why })
  assert.deepEqual(got.of('agent_reserved').map((l) => [l.label, l.attempt]), [['a', 1], ['b', 1]])
  assert.deepEqual(got.of('agent_end').map((l) => l.error).sort(), ['ended by the engine', why])
  assert.equal(got.lines.at(-1)?.reason, why)
  assert.equal(prior(r, got.id).paid, 2)
})

test('the first call the run before did not make ends the replay: every call after it runs, though it was made before', async () => {
  const r = repo()
  const first = await launch(r, ['a', 'b'], ok)
  const second = await launch(r, ['a', 'x', 'b'], () => ({ output: 'new' }), on(r, first.id))
  assert.deepEqual(second.of('agent_replayed').map((l) => l.label), ['a'])
  assert.deepEqual(second.seat.calls.map((c) => c.label).slice(0, 2), ['x', 'b'])
  assert.deepEqual(second.end, { how: 'returned', result: ['ok', 'new', 'new', 'new'] })
  assert.ok(second.logs.some((m) => /from "x" on, every call runs/.test(m)))
})

test('a call that failed in the run before is made again', async () => {
  const r = repo()
  const first = await launch(r, ['a', 'b'], (req) => (req.label === 'b' ? { fail: 'broke' } : { output: 'ok' }))
  assert.equal(prior(r, first.id).results.size, 2, 'a and the call with no label')
  assert.equal(prior(r, first.id).failed, 1)
  const second = await launch(r, ['a', 'b'], () => ({ output: 'new' }), on(r, first.id))
  assert.deepEqual(second.of('agent_replayed').map((l) => l.label), ['a'])
  assert.equal(second.seat.calls[0]?.label, 'b')
})

test('a call answered from the run before is not a paid attempt: it does not count against the cap', async () => {
  const r = repo()
  const first = await launch(r, ['a', 'b'], ok)
  const second = await launch(r, ['a', 'b'], ok, { ...on(r, first.id), cap: 1 })
  assert.equal(second.end.how, 'returned')
  assert.equal(second.of('capped').length, 0)
})

test('a run that continues one that itself continued takes the calls both made', async () => {
  const r = repo()
  const first = await launch(r, ['a'], ok)
  const second = await launch(r, ['a', 'b'], () => ({ output: 'two' }), on(r, first.id))
  const third = await launch(r, ['a', 'b', 'c'], () => ({ output: 'three' }), on(r, second.id))
  assert.deepEqual(third.of('agent_replayed').map((l) => [l.label, l.output]), [['a', 'ok'], ['b', 'two']])
  assert.equal(third.seat.calls[0]?.label, 'c')
})

test('a run whose folder was removed after it ended is gone on from, from the copy kept in the data folder (#120)', async () => {
  const r = repo()
  const first = await launch(r, ['a', 'b'], ok)
  const runDir = path.join(r.dir, 'sandbox', 'engine', first.id)
  fs.rmSync(runDir, { recursive: true, force: true })
  const p = prior(r, first.id)
  assert.equal(p.runDir, path.join(r.data, 'engine-runs', first.id), 'read from the kept copy')
  assert.equal(p.results.size, 3)
  assert.deepEqual(p.args, { ...r.args, labels: ['a', 'b'] }, 'its kept args are read from the copy')
  const second = await launch(r, ['a', 'b'], () => ({ output: 'new' }), on(r, first.id))
  assert.deepEqual(second.of('agent_replayed').map((l) => l.label), ['a', 'b'])
  assert.equal(second.seat.calls.length, 1)
})

// ---------- the checkout, as the run before left it ----------
test('a tree left changed stops a new run and not one that continues: it is said, and the run goes on', async () => {
  const r = repo()
  const first = await launch(r, ['a'], ok)
  fs.writeFileSync(path.join(r.dir, 'half-built.txt'), 'left by a stopped seat\n')
  const fresh = await launch(r, ['a'], ok)
  assert.equal(fresh.end.how, 'precondition')
  const second = await launch(r, ['a'], ok, on(r, first.id))
  assert.equal(second.end.how, 'returned')
  assert.ok(second.logs.some((m) => /not clean.*taken as the run before left it/.test(m)), second.logs.join('\n'))
})

test('a HEAD past the args\' base stops a new run and not one that continues', async () => {
  const r = repo()
  const first = await launch(r, ['a'], ok, { args: { ...r.args, base: r.head, labels: ['a'] } })
  fs.writeFileSync(path.join(r.dir, 'built.txt'), 'a task\'s commit\n')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'a task')
  const fresh = await launch(r, ['a'], ok, { args: { ...r.args, base: r.head, labels: ['a'] } })
  assert.equal(fresh.end.how, 'precondition')
  const second = await launch(r, ['a'], ok, { ...on(r, first.id), args: { ...r.args, base: r.head, labels: ['a'] } })
  assert.equal(second.end.how, 'returned')
  assert.ok(second.logs.some((m) => /past the args'/.test(m)), second.logs.join('\n'))
})

// ---------- what can be gone on from ----------
test('a run that is not registered, never began, or has no end is not gone on from', async () => {
  const r = repo()
  assert.match((readPrior(r.data, 'en_nope') as { refused: string }).refused, /no run en_nope is registered/)
  assert.match((readPrior(r.data, '../x') as { refused: string }).refused, /not a run id/)
  const first = await launch(r, ['a'], ok)
  // A launch refused for its folder is registered with a journal that ends at precondition.
  const refusedDir = path.join(r.data, 'engine-refused', 'en_ref')
  fs.mkdirSync(refusedDir, { recursive: true })
  fs.writeFileSync(path.join(refusedDir, JOURNAL_FILE), [{ seq: 1, t: 't', type: 'run_start', script: 's.js', cwd: r.dir, cap: 5 }, { seq: 2, t: 't', type: 'run_end', how: 'precondition' }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  fs.writeFileSync(path.join(r.data, 'engine-runs', 'en_ref.json'), JSON.stringify({ runId: 'en_ref', runDir: refusedDir }))
  assert.match((readPrior(r.data, 'en_ref') as { refused: string }).refused, /never began/)
  const file = path.join(prior(r, first.id).runDir, JOURNAL_FILE)
  const text = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
  fs.writeFileSync(file, `${text.slice(0, -1).join('\n')}\n`)
  assert.match((readPrior(r.data, first.id) as { refused: string }).refused, /has no end/)
})

test('a call the vendor answered more than once says so in its journal line and in what is printed (#74)', async () => {
  const r = repo()
  const said: string[] = []
  const got = await launch(r, ['a'], (req) => (req.label === 'a' ? { output: 'x\n\ny', results: 2 } : { output: 'ok' }), { say: (l: string) => said.push(l) })
  const ends = got.of('agent_end')
  assert.equal(ends.find((l) => String(l.key).includes('a'))?.results, 2)
  assert.equal(ends.filter((l) => l.results !== undefined).length, 1)
  assert.equal(said.filter((l) => /2 answers, kept in order/.test(l)).length, 1, said.join('\n'))
})

// ---------- the args the next run is given ----------
const base: Prior = {
  runId: 'en_p', runDir: '/runs/en_p', script: '/kit/sdd-wave.js', scriptHash: null, cwd: '/repo', cap: 20, paid: 4, how: 'returned', next: 'answer', outcome: null,
  args: null, seatMap: null, launch: null, result: null, results: new Map(), failed: 0,
}
const planned = (v: Plan | { refused: string }): Plan => {
  if ('refused' in v) throw new Error(v.refused)
  return v
}
const refusal = (v: Plan | { refused: string }): string => ('refused' in v ? v.refused : '')

test('an answer to a wave\'s stop is added under its task, at its stop point, after the answers already there', () => {
  const p: Prior = { ...base, outcome: { what: 'stopped', stopPoint: 'implementer', task: 12 }, args: { wave: 'w', tasks: [{ task: 12 }], answers: { '12': [{ at: 'precondition', text: 'first' }] } } }
  const got = planned(planOf('sdd-wave', p, { answers: ['yes, edit it'], head: 'abc' }))
  assert.equal(got.replay, true)
  assert.deepEqual((got.args as { answers: unknown }).answers, { '12': [{ at: 'precondition', text: 'first' }, { at: 'implementer', text: 'yes, edit it' }] })
  assert.deepEqual((got.args as { tasks: unknown }).tasks, [{ task: 12 }], 'every other arg is as it was')
})

test('an answer to a task\'s stop is added to its list', () => {
  const p: Prior = { ...base, outcome: { what: 'stopped', stopPoint: 'precondition:checker' }, args: { task: 3 } }
  assert.deepEqual((planned(planOf('sdd-task', p, { answers: ['a', 'b'], head: null })).args as { answers: unknown }).answers, [{ at: 'precondition:checker', text: 'a' }, { at: 'precondition:checker', text: 'b' }])
})

test('with no answer the same args go again, and the run before is replayed', () => {
  const p: Prior = { ...base, how: 'capped', next: null, args: { wave: 'w' } }
  assert.deepEqual(planned(planOf('sdd-wave', p, { answers: [], head: null })), { args: { wave: 'w' }, replay: true, says: ['the same args as the run before'] })
})

test('an answer is refused where the kit would not take it: a fixer round, no stop, a script with no reader', () => {
  const stop = { what: 'stopped', stopPoint: 'implementer', task: 1 }
  assert.match(refusal(planOf('sdd-wave', { ...base, outcome: { what: 'stopped', stopPoint: 'fixer-r1', task: 1 }, args: {} }, { answers: ['x'], head: null })), /ruling with a decision/)
  assert.match(refusal(planOf('sdd-wave', { ...base, how: 'threw', next: null, args: {} }, { answers: ['x'], head: null })), /did not stop at a point/)
  assert.match(refusal(planOf(null, { ...base, outcome: stop, args: {} }, { answers: ['x'], head: null })), /task and wave scripts and a brief only/)
  assert.match(refusal(planOf('sdd-wave', { ...base, outcome: stop, args: {} }, { answers: ['x'], args: {}, head: null })), /with --args the answers go in that file/)
  assert.match(refusal(planOf('sdd-wave', { ...base, next: 'nothing', args: {} }, { answers: [], head: null })), /is complete/)
  // A stop with no answer given: the same args would only stop there again, for nothing.
  assert.match(refusal(planOf('sdd-wave', { ...base, outcome: stop, args: {} }, { answers: [], head: null })), /stopped at implementer and waits for an answer/)
  // A review takes its answer in the args only, so --answer is not what it is told to pass.
  const review = refusal(planOf('branch-review', { ...approved, next: 'answer', outcome: { what: 'stopped', stopPoint: 'reviewer' } }, { answers: [], head: null }))
  assert.match(review, /stopped at reviewer and waits for an answer/)
  assert.doesNotMatch(review, /--answer/)
  // Unless a call failed in it: that call is made again, so the same args may get past the stop.
  assert.deepEqual(planned(planOf('sdd-wave', { ...base, outcome: stop, args: { wave: 'w' }, failed: 1 }, { answers: [], head: null })), { args: { wave: 'w' }, replay: true, says: ['the same args as the run before'] })
})

test('an answer to a brief\'s STOP is added to its answers, given together as one, and the run before is replayed', () => {
  const p: Prior = { ...base, script: '/engine/workflows/brief.js', outcome: { what: 'stopped', stopPoint: 'STOP', problem: 'Recut the map?' }, args: { brief: 'b', writable: true, name: 'n', commit: 'engine' } }
  const got = planned(planOf('brief', p, { answers: ['yes', 'and publish it'], head: null }))
  assert.equal(got.replay, true)
  assert.deepEqual((got.args as { answers: unknown }).answers, [{ at: 'STOP', text: 'yes\n\nand publish it' }])
  assert.equal((got.args as { brief: unknown }).brief, 'b', 'every other arg is as it was')
  // A second stop, answered: after the first answer.
  const again = planned(planOf('brief', { ...p, args: got.args }, { answers: ['no'], head: null }))
  assert.deepEqual((again.args as { answers: unknown }).answers, [{ at: 'STOP', text: 'yes\n\nand publish it' }, { at: 'STOP', text: 'no' }])
  // A brief that did not stop takes no answer; one that stopped takes no run with the same args.
  assert.match(refusal(planOf('brief', { ...p, outcome: null, next: null }, { answers: ['x'], head: null })), /did not stop at a point/)
  assert.match(refusal(planOf('brief', p, { answers: [], head: null })), /stopped at STOP and waits for an answer/)
})

// ---------- decisions ----------
const D = (item: string, decision = 'stands', reason = 'the spec asks for it') => ({ item, decision, reason })
const escalated = { status: 'stopped', stopped: 'ruler-review', escalated: [{ item: '[spec:S1]', text: 'one', decision: 'escalate' }, { item: 'quality:CV1', text: 'two' }], parked: [{ id: 'IC1' }], open: [{ id: 'critic:C1' }] }
const ruler: Prior = { ...base, outcome: { what: 'stopped', stopPoint: 'ruler-review', task: 3 }, args: { task: 3, answers: [{ at: 'implementer', text: 'first' }] }, result: escalated }

test('decisions on what a ruler escalated go in as the kit has them, for a task and for a wave\'s task, beside an answer or without', () => {
  const decisions = [D('spec:S1', 'fix', 'use the enum'), D('quality:CV1', 'verified')]
  const got = planned(planOf('sdd-task', ruler, { answers: [], decisions, head: null }))
  assert.equal(got.replay, true)
  assert.deepEqual((got.args as { answers: unknown }).answers, [{ at: 'implementer', text: 'first' }, { at: 'ruler-review', decisions }])
  assert.ok(!got.says.join().includes('use the enum'), 'a reason is in no line that is printed')
  const both = planned(planOf('sdd-task', ruler, { answers: ['a', 'b'], decisions, head: null }))
  assert.deepEqual((both.args as { answers: unknown[] }).answers.at(-1), { at: 'ruler-review', text: 'a\n\nb', decisions })
  const wave = planned(planOf('sdd-wave', { ...ruler, args: { wave: 'w', answers: { '2': [{ at: 'implementer', text: 'of two' }], '3': [{ at: 'implementer', text: 'first' }] } }, result: { status: 'stopped', stop: { task: 3, ...escalated } } }, { answers: [], decisions, head: null }))
  assert.deepEqual((wave.args as { answers: unknown }).answers, { '2': [{ at: 'implementer', text: 'of two' }], '3': [{ at: 'implementer', text: 'first' }, { at: 'ruler-review', decisions }] })
})

test('an answer or a decision is refused for a wave whose result names another task than its journal, or none', () => {
  const args = { wave: 'w', tasks: [{ task: 3 }, { task: 4 }] }
  const decisions = [D('spec:S1'), D('quality:CV1')]
  const ask = (stop: object, o: { answers: string[]; decisions?: typeof decisions }, stopPoint = 'ruler-review') =>
    planOf('sdd-wave', { ...ruler, args, outcome: { what: 'stopped', stopPoint, task: 3 }, result: { status: 'stopped', stop: { ...escalated, ...stop } } }, { ...o, head: null })
  for (const o of [{ answers: ['yes'] }, { answers: [], decisions }]) {
    for (const stop of [{ task: 4 }, {}]) assert.match(refusal(ask(stop, o)), /journal says task 3 stopped, and its result says (task 4|no task)/)
    assert.deepEqual(Object.keys((planned(ask({ task: 3 }, o)).args as { answers: object }).answers), ['3'])
  }
})

test('a finding that comes twice with other words is refused as not clear, and the same one twice is one', () => {
  const [one, two] = escalated.escalated as [object, object]
  const ask = (...left: object[]) => planOf('sdd-task', { ...ruler, result: { ...escalated, escalated: left } }, { answers: [], decisions: [D('spec:S1'), D('quality:CV1')], head: null })
  assert.match(refusal(ask(one, two, { ...one, text: 'another' })), /spec:S1 comes twice, with other words: .*not clear/)
  assert.ok(planned(ask(one, two, { ...one })).replay)
})

test("an earlier answer of a wave's task that is one object and no list is kept, as a task's is", () => {
  const first = { at: 'implementer', text: 'first' }
  const decisions = [D('spec:S1'), D('quality:CV1')]
  for (const o of [{ answers: ['yes'] }, { answers: [], decisions }]) {
    const got = planned(planOf('sdd-wave', { ...ruler, args: { wave: 'w', answers: { '3': first } }, result: { status: 'stopped', stop: { task: 3, ...escalated } } }, { ...o, head: null }))
    assert.deepEqual((got.args as { answers: Record<string, unknown[]> }).answers['3']?.slice(0, -1), [first])
  }
})

test('a fixer round takes no decision: the kit does not tell what is open in it from what was parked before', () => {
  const p: Prior = { ...ruler, args: { task: 3 }, result: { status: 'stopped', parked: [{ id: 'spec:S1' }, { id: 'gate-0-1' }], escalated: [{ item: 'spec:S1' }] } }
  for (const at of ['fixer-r1', 'fixer-r2', 'fixer-pre', 'gate-0', 'precondition:ruler-review']) {
    const stopped = { ...p, outcome: { what: 'stopped' as const, stopPoint: at } }
    assert.equal(decidable('sdd-task', stopped), null, at)
    assert.match(refusal(planOf('sdd-task', stopped, { answers: [], decisions: [D('spec:S1')], head: null })), /left nothing that --decide settles/)
  }
  assert.match(refusal(planOf('sdd-task', { ...p, outcome: { what: 'stopped', stopPoint: 'fixer-r1' }, result: { ...(p.result as object), stopped: 'fixer-r1' } }, { answers: ['words alone'], head: null })), /ruling with a decision.*pass --args/)
})

test('decisions are refused before anything is paid for: another item, one left out, one twice, another word, no reason, a stop that takes none, a review', () => {
  const both = [D('spec:S1'), D('quality:CV1')]
  const no = (decisions: ReturnType<typeof D>[], p: Prior = ruler, name = 'sdd-task', args?: unknown): string => refusal(planOf(name, p, { answers: [], decisions, head: null, ...(args ? { args } : {}) }))
  assert.match(no([...both, D('critic:C1')]), /left no item "critic:C1": it left spec:S1, quality:CV1/)
  assert.match(no([D('spec:S1')]), /quality:CV1 is left out/)
  assert.match(no([...both, D('spec:S1')]), /spec:S1 is decided twice/)
  assert.match(no([D('spec:S1', 'escalate'), D('quality:CV1')]), /one of fix, stands, verified/)
  assert.match(no([D('spec:S1', 'fix', ''), D('quality:CV1')]), /needs its reason/)
  for (const [over, name] of [[{ how: 'capped', next: null }, 'sdd-task'], [{ next: 'new-wave' }, 'sdd-wave'], [{ next: 'rule' }, 'sdd-task'], [{ outcome: { what: 'stopped', stopPoint: 'implementer' } }, 'sdd-task'], [{ result: null }, 'sdd-task'], [{ next: 'adjudicate' }, 'branch-review'], [{}, 'branch-review'], [{}, 'brief']] as const) assert.match(no(both, { ...ruler, ...over }, name), /left nothing that --decide settles/, JSON.stringify([over, name]))
  assert.match(no(both, { ...ruler, next: 'nothing' }), /is complete/)
  assert.match(no(both, ruler, 'sdd-task', {}), /with --args the decisions go in that file/)
  assert.match(refusal(planOf('sdd-task', ruler, { answers: [], head: null })), /--decide "<item>=<fix\|stands\|verified>:<reason>" for each of spec:S1, quality:CV1/)
})

test('--decide is one item, a word and a reason, which may hold anything; what is not that is refused without the words', () => {
  assert.deepEqual(decisionIn('spec:S1=fix: use a=b, "c": d\nand e '), { item: 'spec:S1', decision: 'fix', reason: 'use a=b, "c": d\nand e' })
  for (const bad of ['my own words', 'spec:S1=my own words', 'spec:S1: my own words']) assert.throws(() => decisionIn(bad), (e: Error) => /--decide needs/.test(e.message) && !e.message.includes('my own'), bad)
})

test('continue takes --decide, and refuses a wrong one before it starts anything', async () => {
  await assert.rejects(continueCommand(['en_x', '--decide', 'my own words']), (e: Error) => /--decide needs/.test(e.message) && !e.message.includes('my own'))
  await assert.rejects(continueCommand(['en_x', '--decide']), /--decide needs a value/)
})

// result.json is a file in the project: what goes on by it is held to what the journal says of the run.
test('a result that says another end than the journal is not gone by, for an answer, a decision or a new wave', () => {
  const decisions = [D('spec:S1', 'fix'), D('quality:CV1')]
  const of = (result: unknown, outcome: object = {}, name = 'sdd-task') => planOf(name, { ...ruler, outcome: { ...ruler.outcome, ...outcome }, result }, { answers: [], decisions, head: null })
  planned(of(escalated, { questions: 0, escalated: 2, parked: 1 }))
  const wrong: Array<[unknown, object, string]> = [
    [{ ...escalated, status: 'complete' }, {}, 'what'],
    [{ ...escalated, stopped: 'ruler-concerns' }, {}, 'stopPoint'],
    [{ ...escalated, escalated: escalated.escalated.slice(0, 1) }, { escalated: 2 }, 'escalated'],
    [{ ...escalated, status: 'odd' }, {}, 'what'],
  ]
  for (const [result, outcome, field] of wrong) assert.match(refusal(of(result, outcome)), new RegExp(`does not say the end that its journal says \\(${field}\\)`))
  assert.match(refusal(planOf('sdd-task', { ...ruler, result: { ...escalated, status: 'complete' } }, { answers: ['x'], head: null })), /does not say the end/)
  // One that is gone says nothing against an answer, which needs nothing of it.
  planned(planOf('sdd-task', { ...ruler, result: null }, { answers: ['x'], head: null }))
})

test('a new wave is refused when the result leaves out a task that the wave had come to', () => {
  const p: Prior = {
    ...base, next: 'new-wave', outcome: { what: 'parked', task: 14 }, args: { wave: 'w', tasks: [{ task: 13 }, { task: 14 }, { task: 15 }] },
    result: { status: 'parked', stop: { task: 14 }, tasks: [{ task: 13, status: 'complete' }, { task: 14, status: 'parked' }] },
  }
  assert.deepEqual((planned(planOf('sdd-wave', p, { answers: [], head: 'h' })).args as { tasks: unknown }).tasks, [{ task: 15 }])
  for (const tasks of [[], [{ task: 14, status: 'parked' }], [{ task: 13, status: 'complete' }]]) assert.match(refusal(planOf('sdd-wave', { ...p, result: { ...(p.result as object), tasks } }, { answers: [], head: 'h' })), /leaves out task 1[34], which it had come to/)
})

test('a wave that left a task parked goes on as a new wave of the tasks not done, from HEAD, with what it carried', () => {
  const p: Prior = {
    ...base, next: 'new-wave', outcome: { what: 'parked', task: 14 },
    args: { wave: 'w', base: 'old', tasks: [{ task: 13 }, { task: 14 }, { task: 15 }, { task: 16 }], answers: { '13': [{ at: 'implementer', text: 'x' }], '15': [{ at: 'implementer', text: 'y' }] } },
    result: { status: 'parked', stop: { task: 14 }, head: 'ret', carried: ['- Task 13 carry forward: z'], tasks: [{ task: 13, status: 'complete' }, { task: 14, status: 'parked' }] },
  }
  const got = planned(planOf('sdd-wave', p, { answers: [], head: 'now1234567890abcdef' }))
  assert.equal(got.replay, false, 'a new wave has new prompts: nothing is replayed')
  assert.deepEqual(got.args, { wave: 'w', base: 'now1234567890abcdef', tasks: [{ task: 15 }, { task: 16 }], carried: ['- Task 13 carry forward: z'], answers: { '15': [{ at: 'implementer', text: 'y' }] } })
  assert.ok(got.says.some((s) => /task 14 stays parked: rule on it/.test(s)))
  assert.match(refusal(planOf('sdd-wave', p, { answers: ['x'], head: 'h' })), /ruled on, not answered/)
  // With no list of its tasks, one that is complete would be paid for again.
  for (const tasks of [undefined, null, {}]) assert.match(refusal(planOf('sdd-wave', { ...p, result: { ...(p.result as object), tasks } }, { answers: [], head: 'h' })), /cannot be read as a wave's/)
  const none: Prior = { ...p, args: { wave: 'w', tasks: [{ task: 13 }, { task: 14 }] } }
  assert.match(refusal(planOf('sdd-wave', none, { answers: [], head: 'h' })), /no task left to run; task 14 stays parked/)
})

// ---------- a branch review: what goes on from one that returned ----------
test('going on from a review that wants a fresh one starts it with nothing replayed and no old answer', () => {
  const answers = [{ at: 'ruler', decisions: [{ item: 'F1', decision: 'stands', reason: 'as ruled' }] }]
  const got = planned(planOf('branch-review', { ...unwritten, args: { ...(approved.args as object), answers } }, { answers: [], head: R1 }))
  assert.equal(got.replay, false)
  assert.equal(got.fresh, true)
  assert.deepEqual(got.args, approved.args, 'a decision on F1 was on the last review\'s F1, and a fresh review numbers its own')
  assert.match(got.says.join('\n'), /fresh review.*nothing.*answered from/)
  // Known by what its reader said and not by where the script is: a copy outside an installed kit too.
  assert.equal(planned(planOf(null, unwritten, { answers: [], head: R1 })).replay, false)
  // The same when its result could not be read.
  assert.equal(planned(planOf('branch-review', { ...approved, next: null, unread: true }, { answers: [], head: R1 })).replay, false)
  assert.equal(planned(planOf('branch-review', { ...approved, next: null, unread: true }, { answers: [], args: { head: R1 }, head: R1 })).replay, false, 'nor by --args')
  // The same after minors only, which the kit says is run again fresh.
  assert.equal(planned(planOf('branch-review', { ...unwritten, outcome: { what: 'stopped', stopPoint: 'minorsOnly' } }, { answers: [], head: R1 })).replay, false)
})

test('a fresh review is not started over a branch that moved since, nor by an answer', () => {
  // The kit reviews the head its args name, so the same args would review the old one again.
  assert.match(refusal(planOf('branch-review', unwritten, { answers: [], head: '2'.repeat(40) })), /HEAD is 222222222222.*args name 111111111111.*--args/)
  assert.match(refusal(planOf('branch-review', unwritten, { answers: ['approved'], head: R1 })), /wants a fresh review, which no answer stands in for/)
})

test('args given for a review that wants a fresh one, or is complete, replay nothing either', () => {
  for (const p of [unwritten, { ...approved, outcome: { what: 'complete' } }]) {
    const got = planned(planOf('branch-review', p, { answers: [], args: { head: R1 }, head: R1 }))
    assert.deepEqual([got.args, got.replay, got.fresh], [{ head: R1 }, false, true])
  }
  assert.match(planned(planOf('branch-review', unwritten, { answers: [], args: { answers: [{ at: 'ruler' }] }, head: R1 })).says.join('\n'), /answers.*this review's own findings/)
  // A stop is still answered through the args, over what was replayed: the kit's own way.
  assert.equal(planned(planOf('branch-review', { ...approved, next: 'answer', outcome: { what: 'stopped', stopPoint: 'ruler' } }, { answers: [], args: {}, head: R1 })).replay, true)
})

test('a review that left findings is adjudicated: the same args are refused, and so is an answer', () => {
  assert.match(refusal(planOf('branch-review', left, { answers: [], head: R1 })), /left 3 finding\(s\).*Rule on each.*result\.json/)
  assert.match(refusal(planOf('branch-review', left, { answers: ['fine as it is'], head: R1 })), /left 3 finding\(s\)/)
  assert.match(refusal(planOf('branch-review', { ...left, failed: 1 }, { answers: ['x'], head: R1 })), /is a review that was not approved/)
  // A call that failed in it is made again, and the script may get past it, as at any stop.
  assert.equal(planned(planOf('branch-review', { ...left, failed: 1 }, { answers: [], head: R1 })).replay, true)
  // Not once it has a fix commit: the calls before the fix would be answered again, and speak of the old head.
  const R2 = '2'.repeat(40)
  for (const [p, head] of [
    [{ ...left, failed: 1, result: { fixCommits: [{ sha: R2 }] } }, R1],
    [{ ...left, failed: 1, outcome: { ...left.outcome, head: R2 } }, R1],
    [{ ...left, failed: 1 }, R2],
  ] as const) assert.match(refusal(planOf('branch-review', p, { answers: [], head })), /is a review that was not approved/)
  // Args at the same head may carry decisions on its findings; at another head it is a new review.
  assert.equal(planned(planOf('branch-review', left, { answers: [], args: { head: R1, answers: [] }, head: R1 })).replay, true)
  const next = planned(planOf('branch-review', left, { answers: [], args: { head: '2'.repeat(40) }, head: '2'.repeat(40) }))
  assert.deepEqual([next.replay, next.fresh], [false, true])
})

// ---------- Codex refuses a call for usage ----------
// Codex's own words, from a real run's journal (12-14-26).
const WALL = 'codex failed: {"message":"You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 2:20 PM."}'
const toCodex = (fallback: boolean): SeatMap => ({
  default: { seat: 'claude' }, rules: { 'r*': { seat: 'codex', model: 'gpt-x', effort: 'high' } },
  ...(fallback ? { codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } } : {}),
})

test('refused for usage with a fallback named: Codex\'s seats go to it for the rest of the run, and the call is made again', async () => {
  const r = repo()
  const codex = fakeSeat('codex', () => ({ fail: WALL }))
  const claude = fakeSeat('claude', ok)
  const got = await launch(r, ['r1', 'r2'], ok, { seats: { claude, codex }, seatMap: toCodex(true) }, { codexLimits: () => limits(Date.now(), 10, 10) })
  assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok', 'ok'] })
  assert.equal(codex.calls.length, 1, 'the second call for Codex never reaches it')
  assert.deepEqual(got.of('agent_reserved').map((l) => [l.label, l.seat, l.attempt]).slice(0, 3), [['r1', 'codex', 1], ['r1', 'claude', 2], ['r2', 'claude', 1]])
  assert.ok(got.logs.some((m) => /Codex refused "r1" for usage: its seats go to the fallback \(claude opus\/high\)/.test(m)))
})

test('refused for usage with no fallback: the call is held until Codex\'s own figures say the window resets, then made again', async () => {
  const r = repo()
  let asked = 0
  const codex = fakeSeat('codex', (_req, nth) => (nth === 1 ? { fail: WALL } : { output: 'late' }))
  let resets = 0
  const figures = (): Limits => {
    const now = Date.now()
    // Room when the run is checked and when the call is let start: the figures are as old as
    // Codex's last turn. Used up, and resetting in a moment, once it has been refused.
    if (asked++ < 2) return limits(now, 10, 10)
    resets ||= now + 40
    return { at: now, windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: resets }, { usedPercent: 10, windowMinutes: 10080, resetsAt: now + 48 * 3_600_000 }] }
  }
  const got = await launch(r, ['r1'], ok, { seats: { claude: fakeSeat('claude', ok), codex }, seatMap: toCodex(false), holdSpareMs: 10 }, { codexLimits: figures })
  assert.deepEqual(got.end, { how: 'returned', result: ['late', 'ok'] })
  assert.equal(codex.calls.length, 2)
  assert.deepEqual(got.of('agent_reserved').filter((l) => l.label === 'r1').map((l) => [l.seat, l.attempt]), [['codex', 1], ['codex', 2]], 'the second try is one more paid attempt')
  assert.ok(got.logs.some((m) => /the call is held until .*, then made again/.test(m)))
})

test('a reset further off than the longest wait, or none known, is not waited for: the call fails and the script decides', async () => {
  const r = repo()
  const codex = fakeSeat('codex', () => ({ fail: WALL }))
  const far = await launch(r, ['r1'], ok, { seats: { claude: fakeSeat('claude', ok), codex }, seatMap: toCodex(false), holdMaxMs: 0 }, { codexLimits: () => limits(Date.now(), 10, 10) })
  assert.deepEqual(far.end, { how: 'returned', result: [null, 'ok'] })
  assert.equal(codex.calls.length, 1)
  assert.equal(far.logs.filter((m) => /held until/.test(m)).length, 0)
})

test('any other failure of a Codex seat is a failed call, as before', async () => {
  const r = repo()
  const codex = fakeSeat('codex', () => ({ fail: 'the model refused' }))
  const got = await launch(r, ['r1'], ok, { seats: { claude: fakeSeat('claude', ok), codex }, seatMap: toCodex(true) }, { codexLimits: () => limits(Date.now(), 10, 10) })
  assert.deepEqual(got.end, { how: 'returned', result: [null, 'ok'] })
  assert.equal(got.of('agent_reserved').filter((l) => l.label === 'r1').length, 1)
})

// ---------- Claude refuses a call for usage (#101) ----------
// The seat's `wall` is read from a documented rejected `rate_limit_event` (seats.test.ts says which).
test('Claude refused for usage: the call is held until the reset its refusal named, then made again, where the map names no fallback', async () => {
  const r = repo()
  // The run's clock stands still: a reset is only waited for while it is ahead, and on a slow machine
  // a real one 40 ms off had passed before the refusal was read, which made this a failed call.
  const clock = Date.now()
  const until = clock + 40
  const claude = fakeSeat('claude', (_req, nth) => (nth === 1 ? { fail: 'refused', wall: { until } } : { output: 'late' }))
  const got = await launch(r, ['a'], ok, { seats: { claude }, holdSpareMs: 10 }, { now: () => clock })
  assert.deepEqual(got.end, { how: 'returned', result: ['late', 'late'] })
  assert.equal(claude.calls.length, 3)
  assert.deepEqual(got.of('agent_reserved').filter((l) => l.label === 'a').map((l) => [l.seat, l.attempt]), [['claude', 1], ['claude', 2]], 'the second try is one more paid attempt')
  assert.ok(got.logs.some((m) => m === `Claude refused "a" for usage: the call is held until ${new Date(until + 10).toISOString()}, then made again`), JSON.stringify(got.logs))
})

// A fake seat whose refused calls give the windows their own stream showed.
const refusedWith = (seat: FakeSeat, limits: Limits): Seat => ({
  name: seat.name,
  run: async (req) => {
    const r = await seat.run(req)
    return r.ok ? r : { ...r, limits }
  },
})

// A reset that passed between the vendor saying it and the engine reading it is no reason to fail.
test('Claude refused for usage with a named reset already past: the call is made again at once, one more paid attempt, and once only', async () => {
  const clock = Date.now()
  const passed = { fail: 'refused', wall: { until: clock - 1 } }
  // The refusal's own stream may still show a window that is not full, resetting days from now.
  const week: Limits = { at: clock, windows: [{ usedPercent: 40, windowMinutes: 10080, resetsAt: clock + 48 * 3_600_000 }] }
  for (const limits of [undefined, week]) {
    const claude = fakeSeat('claude', (_req, nth) => (nth === 1 ? passed : { output: 'late' }))
    const got = await launch(repo(), [], ok, { seats: { claude: limits ? refusedWith(claude, limits) : claude } }, { now: () => clock })
    assert.deepEqual(got.end, { how: 'returned', result: ['late'] })
    assert.deepEqual(got.of('agent_reserved').map((l) => l.attempt), [1, 2])
    assert.ok(got.logs.includes('Claude refused "agent-1" for usage, and the reset it named has passed: it is made again at once'), JSON.stringify(got.logs))
    assert.equal(got.logs.filter((m) => /held until/.test(m)).length, 0)
  }
  const twice = fakeSeat('claude', (_req, nth) => (nth <= 2 ? passed : { output: 'ok' }))
  const failed = await launch(repo(), [], ok, { seats: { claude: twice } }, { now: () => clock })
  assert.deepEqual(failed.end, { how: 'returned', result: [null] })
  assert.equal(twice.calls.length, 2)
  // At the cap it is not made again.
  const one = fakeSeat('claude', () => passed)
  const capped = await launch(repo(), [], ok, { seats: { claude: one }, cap: 1 }, { now: () => clock })
  assert.deepEqual([capped.of('agent_reserved').length, one.calls.length], [1, 1])
  // A window the figures show full until later is still waited for.
  const full: Limits = { at: clock, windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: clock + 20 }] }
  const waits = fakeSeat('claude', (_req, nth) => (nth === 1 ? passed : { output: 'late' }))
  const held = await launch(repo(), [], ok, { seats: { claude: refusedWith(waits, full) }, holdSpareMs: 5 }, { now: () => clock })
  assert.ok(held.logs.some((m) => m.endsWith(`the call is held until ${new Date(clock + 25).toISOString()}, then made again`)), JSON.stringify(held.logs))
  // The call a branch changes ends the run when it cannot be made again.
  const stubborn = fakeSeat('claude', () => passed)
  const branched = await launch(repo(), ['b'], ok, { seats: { claude: stubborn }, seatMap: { calls: { [said('b')]: { seat: 'claude', model: 'opus', effort: 'high' } } } }, { now: () => clock })
  assert.equal(branched.end.how, 'interrupted', JSON.stringify(branched.end))
  assert.match((branched.end as { reason: string }).reason, /^"b", the call this run changes, was refused for usage by Claude/)
  assert.deepEqual(branched.of('agent_reserved').map((l) => l.label), ['b', 'b'])
})

// The cap is a hard number: what was reserved while a call waited for its window counts.
test('calls held at a usage window are not made again past the cap: the run ends capped, and no script hears a null for them', async () => {
  const script = (body: string): string => {
    const at = path.join(tmp('engine-script-'), 'held.js')
    fs.writeFileSync(at, `export const meta = {\n  name: 'held',\n}\nconst ask = async (l) => log(\`\${l}: \${await agent(l, { label: l })}\`)\n${body}\nreturn 'done'\n`)
    return at
  }
  const clock = Date.now()
  const wall = { fail: 'refused', wall: { until: clock + 300 } }
  // One call held while the others take the rest of the cap.
  let a = 0
  const one = fakeSeat('claude', (req) => (req.label === 'a' && ++a === 1 ? wall : { output: 'ok' }))
  const r = await launch(repo(), [], ok, { script: script("await parallel([() => ask('a'), async () => { await ask('c'); await ask('b') }])"), seats: { claude: one }, cap: 3, holdSpareMs: 10 }, { now: () => clock })
  assert.deepEqual(r.end, { how: 'capped' })
  assert.deepEqual([r.of('agent_reserved').length, one.calls.length, r.of('capped').length], [3, 3, 1])
  assert.deepEqual([r.logs.filter((m) => /^[abc]: ok$/.test(m)).length, r.logs.filter((m) => /: null$/.test(m)).length], [2, 0])
  // Four held together at one window: one place is left, and one of them takes it.
  const four = fakeSeat('claude', (_req, nth) => (nth <= 4 ? wall : { output: 'ok' }))
  const s = await launch(repo(), [], ok, { script: script("await parallel(['a', 'b', 'c', 'd'].map((l) => () => ask(l)))"), seats: { claude: four }, cap: 5, holdSpareMs: 10 }, { now: () => clock })
  assert.deepEqual(s.end, { how: 'capped' })
  assert.deepEqual([s.of('agent_reserved').length, four.calls.length, s.of('capped').length], [5, 5, 1])
  assert.equal(s.logs.filter((m) => /^[abcd]: ok$/.test(m)).length, 1)
  assert.equal(s.logs.filter((m) => /: null$/.test(m)).length, 0)
})

test('a Claude refusal whose reset is past the longest wait, or any other Claude failure, is a failed call', async () => {
  const r = repo()
  const far = fakeSeat('claude', (_req, nth) => (nth === 1 ? { fail: 'refused', wall: { until: Date.now() + 3_600_000 } } : { output: 'ok' }))
  const a = await launch(r, ['a'], ok, { seats: { claude: far }, holdMaxMs: 60_000 })
  assert.deepEqual(a.end, { how: 'returned', result: [null, 'ok'] })
  assert.equal(a.logs.filter((m) => /held until/.test(m)).length, 0)
  const plain = fakeSeat('claude', (_req, nth) => (nth === 1 ? { fail: "You've hit your usage limit" } : { output: 'ok' }))
  const b = await launch(r, ['a'], ok, { seats: { claude: plain } })
  assert.deepEqual(b.end, { how: 'returned', result: [null, 'ok'] }, "Codex's words are not Claude's wall")
})

// The journal's `tree` on a reservation (seatcommit.ts, treeAt) is not part of a call's key or of
// what it returned.
test('a journal with a tree on its reservations replays as before, and a replayed call writes none', async () => {
  const r = repo()
  const first = await launch(r, ['a', 'b'], ok)
  assert.ok(first.of('agent_reserved').every((l) => (l.tree as { head: string }).head === r.head))
  const second = await launch(r, ['a', 'b'], () => ({ output: 'new' }), on(r, first.id))
  assert.deepEqual(second.end, { how: 'returned', result: ['ok', 'ok', 'new'] })
  assert.deepEqual(second.of('agent_replayed').map((l) => [l.label, l.output, 'tree' in l]), [['a', 'ok', false], ['b', 'ok', false]])
  assert.deepEqual(second.of('agent_reserved').map((l) => 'tree' in l), [true], 'only the call that was paid for')
  assert.deepEqual([...prior(r, second.id).results.keys()].slice(0, 2), [...prior(r, first.id).results.keys()].slice(0, 2))
})

// ---------- a branch: one call changed ----------
const said = (label: string, nth = 0): string => keyOf('labels', label, `say ${label}`, nth)
// A map that sends one call to Codex and leaves the rest where they were.
const moved = (label: string, over: Partial<SeatMap> = {}): SeatMap => ({ ...over, calls: { [said(label)]: { seat: 'codex', model: 'gpt-x', effort: 'high' } } })
const roomy = { codexLimits: () => limits(Date.now(), 10, 10) }

test('a changed call that failed is sent to its new seat again by the run that continues: the change is in the kept seats', async () => {
  const r = repo()
  const claude = fakeSeat('claude', ok)
  const codex = fakeSeat('codex', (_req, nth) => (nth === 1 ? { fail: 'broke' } : { output: 'x' }))
  const first = await launch(r, ['a', 'b'], ok, { seats: { claude, codex }, seatMap: moved('b') }, roomy)
  assert.deepEqual(first.end, { how: 'returned', result: ['ok', null, 'ok'] })
  const kept = prior(r, first.id).seatMap as SeatMap
  assert.deepEqual(kept, moved('b'))
  const second = await launch(r, ['a', 'b'], ok, { ...on(r, first.id), seats: { claude, codex }, seatMap: kept }, roomy)
  assert.deepEqual(second.end, { how: 'returned', result: ['ok', 'x', 'ok'] })
  assert.deepEqual(second.of('agent_reserved').map((l) => [l.label, l.seat])[0], ['b', 'codex'])
})

const FALLBACK = { codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }

test('a changed call that finds Codex full past the longest wait ends the run, and never goes to the fallback', async () => {
  const r = repo()
  const claude = fakeSeat('claude', ok)
  const codex = fakeSeat('codex', ok)
  let reads = 0
  const full = (): Limits => {
    // Room at the launch check; none when the call is let start. A run that asked for ever would not end.
    if (++reads > 20) throw new Error('the windows were read for ever')
    return limits(Date.now(), reads === 1 ? 10 : 95, 10)
  }
  const got = await launch(r, ['a', 'b', 'c'], ok, { seats: { claude, codex }, seatMap: moved('b', toCodex(true)), holdMaxMs: 60_000 }, { codexLimits: full })
  assert.equal(got.end.how, 'interrupted', JSON.stringify(got.end))
  assert.match((got.end as { reason: string }).reason, /Codex's five-hour window is at 95 percent/)
  assert.deepEqual(claude.calls.map((c) => c.label), ['a'], 'the changed call was not made on Claude')
  assert.equal(codex.calls.length, 0)
})

test('a changed call Codex refuses for usage waits for the reset and is made again on Codex, never on the fallback', async () => {
  const r = repo()
  const claude = fakeSeat('claude', ok)
  const again = fakeSeat('codex', (_req, nth) => (nth === 1 ? { fail: WALL } : { output: 'late' }))
  let resets = 0
  let asked = 0
  const near = (): Limits => {
    const now = Date.now()
    if (asked++ < 2) return limits(now, 10, 10)
    resets ||= now + 40
    return { at: now, windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: resets }, { usedPercent: 10, windowMinutes: 10080, resetsAt: now + 48 * 3_600_000 }] }
  }
  const held = await launch(r, ['b'], ok, { seats: { claude, codex: again }, seatMap: moved('b', FALLBACK), holdSpareMs: 10 }, { codexLimits: near })
  assert.deepEqual(held.end, { how: 'returned', result: ['late', 'ok'] })
  assert.deepEqual(held.of('agent_reserved').filter((l) => l.label === 'b').map((l) => l.seat), ['codex', 'codex'])
})

// A branch exists for its one changed call: without it, what follows is not paid for.
test('a changed call refused for usage that cannot be made again ends the run there, naming the call and the reset, before anything more is reserved', async () => {
  const at = '\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z'
  // Codex, its reset past the longest wait, with a fallback named and without one.
  for (const [n, over] of [FALLBACK, {}].entries()) {
    const r = repo()
    const claude = fakeSeat('claude', ok)
    const codex = fakeSeat('codex', () => ({ fail: WALL }))
    const far = await launch(r, ['b', 'c'], ok, { seats: { claude, codex }, seatMap: moved('b', over), holdMaxMs: 0 }, roomy)
    assert.equal(far.end.how, 'interrupted', `${n}: ${JSON.stringify(far.end)}`)
    assert.match((far.end as { reason: string }).reason, new RegExp(`^"b", the call this run changes, was refused for usage by Codex, and its reset at ${at} is past the longest wait`))
    assert.deepEqual(far.of('agent_reserved').map((l) => [l.label, l.seat]), [['b', 'codex']])
    assert.deepEqual([claude.calls.length, codex.calls.length], [0, 1])
  }
  // Claude, the same.
  const r = repo()
  const claude = fakeSeat('claude', () => ({ fail: 'refused', wall: { until: Date.now() + 3_600_000 } }))
  const onClaude: SeatMap = { calls: { [said('b')]: { seat: 'claude', model: 'opus', effort: 'high' } } }
  const got = await launch(r, ['b', 'c'], ok, { seats: { claude }, seatMap: onClaude, holdMaxMs: 60_000 })
  assert.equal(got.end.how, 'interrupted', JSON.stringify(got.end))
  assert.match((got.end as { reason: string }).reason, new RegExp(`^"b", the call this run changes, was refused for usage by Claude, and its reset at ${at} is past the longest wait`))
  assert.deepEqual(got.of('agent_reserved').map((l) => l.label), ['b'])
  // Refused each time it was made: it is held twice at most, and then the run ends too.
  const often = repo()
  let tries = 0
  const clock = Date.now() // stands still, so each reset is still ahead when its refusal is read
  const stubborn = fakeSeat('claude', () => (++tries <= 3 ? { fail: 'refused', wall: { until: clock + 20 } } : { output: 'ok' }))
  const held = await launch(often, ['b', 'c'], ok, { seats: { claude: stubborn }, seatMap: onClaude, holdSpareMs: 5 }, { now: () => clock })
  assert.equal(held.end.how, 'interrupted', JSON.stringify(held.end))
  assert.match((held.end as { reason: string }).reason, /^"b", the call this run changes, was refused for usage by Claude each of the 3 times it was made/)
  assert.deepEqual(held.of('agent_reserved').map((l) => l.label), ['b', 'b', 'b'])
})

test('another call that sends Codex to the fallback for the rest of the run does not take the changed call with it', async () => {
  const r = repo()
  const claude = fakeSeat('claude', () => ({ output: 'c' }))
  const codex = fakeSeat('codex', (req) => (req.label === 'r1' ? { fail: WALL.replace(/ or try again.*(?=")/, '') } : { output: 'x' }))
  const got = await launch(r, ['r1', 'b', 'r2'], ok, { seats: { claude, codex }, seatMap: moved('b', toCodex(true)) }, roomy)
  assert.deepEqual(got.of('agent_reserved').map((l) => [l.label, l.seat]).slice(0, 4), [['r1', 'codex'], ['r1', 'claude'], ['b', 'codex'], ['r2', 'claude']])
  assert.deepEqual(got.end, { how: 'returned', result: ['c', 'x', 'c', 'c'] })
  // Where that refusal named a reset, the changed call is not made before it either: here that is past the longest wait.
  const named = fakeSeat('codex', (req) => (req.label === 'r1' ? { fail: WALL } : { output: 'x' }))
  const ends = await launch(repo(), ['r1', 'b', 'r2'], ok, { seats: { claude, codex: named }, seatMap: moved('b', toCodex(true)), holdMaxMs: 0 }, roomy)
  assert.match(String((ends.end as { reason?: string }).reason), /^Codex refused a call for usage, until \S+: nothing more is started\. Go on from this run after that/)
  assert.deepEqual(ends.of('agent_reserved').map((l) => [l.label, l.seat]), [['r1', 'codex'], ['r1', 'claude']])
})

test('a branch is read as any run: its record names the run and the call it came from, and a continue of it takes what both made', async () => {
  const r = repo()
  const seats = { claude: fakeSeat('claude', ok), codex: fakeSeat('codex', () => ({ output: 'x' })) }
  const first = await launch(r, ['a', 'b', 'c'], ok)
  const replay = new Map([[said('a'), prior(r, first.id).results.get(said('a'))]])
  const branch: Branch = { n: 2, label: 'b', key: said('b'), commit: r.head, how: 'journal', was: { seat: 'claude', model: 'opus', effort: 'high' }, now: { seat: 'codex', model: 'gpt-x', effort: 'high' }, prompt: false }
  const second = await launch(r, ['a', 'b', 'c'], ok, { follows: first.id, replay, branch, seats, seatMap: moved('b'), cap: 2 }, roomy)
  assert.deepEqual(second.end, { how: 'capped' })
  assert.equal(second.lines[0]?.type, 'run_start')
  assert.deepEqual([second.lines[0]?.follows, second.lines[0]?.branch], [first.id, branch])
  const p = prior(r, second.id)
  assert.deepEqual([p.how, p.paid, p.cap, [...p.results.values()]], ['capped', 2, 2, ['ok', 'x', 'ok']])
  assert.deepEqual(p.seatMap, moved('b'))
  const third = await launch(r, ['a', 'b', 'c'], ok, { ...on(r, second.id), seats, seatMap: moved('b') }, roomy)
  assert.equal(third.end.how, 'returned')
  assert.deepEqual(third.of('agent_replayed').map((l) => [l.label, l.output]), [['a', 'ok'], ['b', 'x'], ['c', 'ok']])
  assert.equal('branch' in (third.lines[0] as Line), false)
})

test('a branch is refused where its checkout is not at its commit or is not clean, though it follows a run; nothing is paid for', async () => {
  const r = repo()
  const codex = fakeSeat('codex', ok)
  const claude = fakeSeat('claude', ok)
  const first = await launch(r, ['b'], ok)
  const branch: Branch = { n: 1, label: 'b', key: said('b'), commit: r.head, how: 'named', was: { seat: 'claude' }, now: { seat: 'codex', model: 'gpt-x' }, prompt: false }
  const o: Partial<RunSpec> = { follows: first.id, replay: new Map(), branch, seats: { claude, codex }, seatMap: moved('b') }
  fs.writeFileSync(path.join(r.dir, 'left.txt'), 'left\n')
  const dirty = await launch(r, ['b'], ok, o, roomy)
  assert.equal(dirty.end.how, 'precondition')
  assert.match(String(dirty.of('preflight_failed')[0]?.reasons), /^the tree is not clean/)
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'one more')
  const off = await launch(r, ['b'], ok, o, roomy)
  assert.equal(off.end.how, 'precondition')
  assert.match(String(off.of('preflight_failed')[0]?.reasons), /^the branch starts at commit/)
  assert.equal(codex.calls.length + claude.calls.length, 0)
  const there = await launch(r, ['b'], ok, { ...o, branch: { ...branch, commit: sh(r.dir, 'rev-parse', 'HEAD') } }, roomy)
  assert.deepEqual(there.end, { how: 'returned', result: ['ok', 'ok'] })
})

test('a branch refused for its run folder is on record in the data folder with the run and the call it came from', async () => {
  const r = repo()
  const branch: Branch = { n: 1, label: 'b', key: said('b'), commit: r.head, how: 'journal', was: { seat: 'claude' }, now: { seat: 'codex', model: 'gpt-x' }, prompt: true }
  const end = await run({
    runId: 'en_refused', script: fixture('labels.js'), args: { labels: ['b'] }, argsFile: null, seats: { claude: fakeSeat('claude', ok), codex: fakeSeat('codex', ok) }, seatMap: moved('b'), cap: 2,
    runDir: path.join(r.data, 'outside'), cwd: r.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, guard: guard(r.data, roomy), follows: 'en_first', replay: new Map(), branch,
  })
  assert.equal(end.how, 'precondition')
  const start = readJournal(fs.readFileSync(path.join(r.data, 'engine-refused', 'en_refused', JOURNAL_FILE), 'utf8'))[0]
  assert.deepEqual([start?.follows, start?.branch], ['en_first', branch])
})

// ---------- the command ----------
// The kept seat map names a seat the engine does not have, so the run it starts stops at
// precondition: nothing is paid for, whatever is installed on the machine.
test('the continue command starts a run that names the one it follows, with its kept args and seats and what is left of its cap', async () => {
  const r = repo()
  const nope = fakeSeat('nope', ok)
  const first = await launch(r, ['a'], ok, { seats: { nope }, seatMap: { default: { seat: 'nope', model: 'm', effort: 'high' } }, cap: 9, launch: { addDirs: [], timeoutMin: 7, atOnce: 2, lean: true } }, { cli: () => '/bin/nope' })
  assert.equal(first.end.how, 'returned')
  const main = path.join(import.meta.dirname, '..', 'src', 'main.ts')
  const got = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', main, 'continue', first.id], { encoding: 'utf8', env: { ...process.env, CENTIMANUS_DATA: r.data }, timeout: 60_000 })
  assert.equal(got.status, 1, got.stdout + got.stderr)
  assert.match(got.stdout, new RegExp(`continues run ${first.id}, which returned after 2 paid attempt\\(s\\)`))
  assert.match(got.stdout, /cap: 7 paid attempt\(s\), what is left of that run's 9/)
  assert.match(got.stderr, /names a seat that does not exist: "nope"/)
  const runs = fs.readdirSync(path.join(r.dir, 'sandbox', 'engine')).filter((d) => d !== first.id && d.startsWith('en_') && !d.startsWith('en_c'))
  assert.equal(runs.length, 1)
  const dir = path.join(r.dir, 'sandbox', 'engine', runs[0] as string)
  const start = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))[0] as Line
  assert.equal(start.follows, first.id)
  assert.equal(start.cap, 7)
  assert.deepEqual(start.launch, { addDirs: [], timeoutMin: 7, atOnce: 2, lean: true })
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'args.json'), 'utf8')), { ...r.args, repoDir: path.resolve(String(r.args.repoDir)), labels: ['a'] }, 'the kept args, their repoDir as the launch spells it')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'seats.json'), 'utf8')), { default: { seat: 'nope', model: 'm', effort: 'high' } })
})

test('the continue command says why a run cannot be gone on from, and starts nothing', () => {
  const r = repo()
  const main = path.join(import.meta.dirname, '..', 'src', 'main.ts')
  const got = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', main, 'continue', 'en_nope', '--answer', 'x'], { encoding: 'utf8', env: { ...process.env, CENTIMANUS_DATA: r.data }, timeout: 60_000 })
  assert.equal(got.status, 2)
  assert.match(got.stderr, /no run en_nope is registered/)
  assert.equal(fs.existsSync(path.join(r.dir, 'sandbox', 'engine')), true)
  assert.deepEqual(fs.readdirSync(path.join(r.dir, 'sandbox', 'engine')), ['run1'], 'only what the checkout began with')
})
