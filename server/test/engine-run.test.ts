// An engine run as a Run, its cut, and its books. The launch fixture is one real launch from slice
// 0's probe (scripts/probes/engine-launch-fixture.mjs): a lean Claude seat and a Codex seat.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildEngineRun, engineBooks, readEngineRecord } from '../src/engine-run.ts'
import { createReads } from '../src/reads.ts'
import { cutRun, RUN_SLICE_MS } from '../src/run.ts'
import { createRuns, summary } from '../src/runs.ts'
import { Store } from '../src/store.ts'
import type { Spec } from './engine-runs-fixture.ts'
import { agentOf, asStoodAt, BUILDER, CHECKER, CLAUDE, CLAUDE_USAGE, CODEX_USAGE, journalOf, launchRun, s, T, W0, waveRun } from './engine-runs-fixture.ts'

test("a retry's stream belongs only to the attempt that started in the shared folder", () => {
  const lines = waveRun(true).map((l) => l.key === 'p' && l.attempt === 2 && l.type === 'agent_end' ? { ...l, at: s(15) } : l)
  const input = asStoodAt(lines, s(200), null)
  const stream = JSON.stringify({ type: 'assistant', timestamp: s(3), message: { id: 'm', usage: { input_tokens: 5 } } })
  const run = buildEngineRun({ ...input, outputs: { 'C:/run/agents/01-preflight': stream } })
  assert.deepEqual(agentOf(run, 'preflight').burn, [])
  assert.equal(agentOf(cutRun(run, s(10)), 'preflight', 2).tokens.input, 5)
  assert.equal(agentOf(run, 'preflight', 2).tokens.input, 5)
})

test('a lost Claude seat writing after the engine disappeared cannot restart the replay', () => {
  const lines = waveRun(false).filter((l) => l.at <= s(7))
  const input = asStoodAt(lines, s(200), s(80))
  const late = JSON.stringify({ type: 'assistant', timestamp: s(120), message: { id: 'late', usage: { input_tokens: 17 } } })
  for (const dir of Object.keys(input.outputs)) input.outputs[dir] += '\n' + late
  const run = buildEngineRun(input)
  assert.equal(run.state, 'unconfirmed')
  assert.equal(agentOf(run, 'implementer').usageKnown, false)
  assert.deepEqual(cutRun(run, s(80)), buildEngineRun(asStoodAt(lines, s(80), s(80))))
})

test('each seat closes its last slice at its end, even when the run ends before the next tick', () => {
  const journal = journalOf(launchRun())
  const at = (now: number) => buildEngineRun({ id: 'en_launch', journal, outputs: { [BUILDER]: CLAUDE }, goneAt: null, now })
  const whole = at(T('11:21:00'))
  for (const run of [at(whole.endedAt!), cutRun(whole, whole.endedAt!)]) {
    assert.deepEqual(agentOf(run, 'checker').tokens, CODEX_USAGE)
    assert.equal(run.lastWordAt, T('11:20:17.279'))
  }
  for (const [seat, usage] of [['builder', CLAUDE_USAGE], ['checker', CODEX_USAGE]] as const) {
    const end = agentOf(whole, seat).end!
    assert.equal(agentOf(cutRun(whole, end - 1), seat).usageKnown, false)
    assert.deepEqual(agentOf(cutRun(whole, end), seat).tokens, usage)
  }
})

test('a partial stream is visible while working and cannot stand in for an unreported final usage', () => {
  const lines = waveRun(true).map((l) => l.type === 'agent_end' && l.key === 'i' ? { ...l, usageKnown: false, usage: null } : l)
  const build = (t: number) => buildEngineRun(asStoodAt(lines, t, null))
  const whole = build(s(200))
  assert.ok(agentOf(build(s(31)), 'implementer').tokens.input > 0)
  for (const t of [s(31), s(44), s(60)]) assert.deepEqual(cutRun(whole, t), build(t))
  assert.equal(agentOf(whole, 'implementer').usageKnown, false)
  assert.equal(agentOf(whole, 'implementer').tokens.input, 0)
  assert.equal(summary(whole).tokens, engineBooks(journalOf(lines)).tokens)
})

test('explicit zero usage is known at the seat end and stays known in replay', () => {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const lines = waveRun(true).map((l) => l.type === 'agent_end' && l.key === 'r' ? { ...l, usage } : l)
  const run = buildEngineRun(asStoodAt(lines, s(200), null))
  assert.equal(agentOf(run, 'review').usageKnown, true)
  assert.equal(agentOf(cutRun(run, s(70)), 'review').usageKnown, false)
  assert.equal(agentOf(cutRun(run, s(71)), 'review').usageKnown, true)
})

test('the books count a reported price even if no usage was reported', () => {
  const lines = waveRun(true).map((l) => l.type === 'agent_end' && l.key === 'i2' ? { ...l, costUsd: 0.75 } : l)
  const books = engineBooks(journalOf(lines))
  assert.equal(books.costUsd, 0.001 + 0.0023 + 0.75)
  assert.equal(books.unpriced, 1)
  assert.equal(books.unknown, 3)
})

test('a cut of the books matches the journal then, including an interrupted or missing run end', () => {
  for (const gone of [null, s(150)]) {
    const lines = waveRun(gone === null)
    const input = asStoodAt(lines, s(200), gone)
    const run = { ...buildEngineRun(input), books: engineBooks(input.journal, gone) }
    for (const n of [0, 1, 5, 6, 31, 44, 71, 92, 95, 149, 150, 200]) {
      const then = asStoodAt(lines, s(n), gone)
      assert.deepEqual(cutRun(run, s(n)).books, engineBooks(then.journal, then.goneAt), 'at ' + n)
    }
  }
})

test("the launch run: each seat's total is its vendor's own, Codex's from its end and nothing before", () => {
  // A Codex seat's raw output is not Claude's stream, whatever it holds.
  const run = buildEngineRun({ id: 'en_launch', journal: journalOf(launchRun()), outputs: { [BUILDER]: CLAUDE, [CHECKER]: CLAUDE }, goneAt: null, now: T('11:21:00') })
  assert.equal(run.source, 'engine')
  assert.equal(run.state, 'ended')
  assert.equal(run.status, 'completed')
  assert.equal(run.how, 'returned')
  assert.equal(run.startedAt, T('11:20:05.717'), "the run's start is its own, not its first agent's")
  const b = agentOf(run, 'builder')
  const c = agentOf(run, 'checker')
  assert.deepEqual(b.tokens, CLAUDE_USAGE)
  assert.deepEqual([b.vendor, b.model, b.effort, b.attempt, b.denials], ['claude', 'haiku', null, 1, 0])
  assert.deepEqual(c.tokens, CODEX_USAGE)
  assert.deepEqual([c.vendor, c.model, c.effort], ['codex', 'gpt-6-luna', 'low'])
  // Codex's gross input on its own line, 34,266, is the net and the cached part together.
  assert.equal(c.tokens.input + c.tokens.cacheRead, 34_266)
  // Ended at 17.279, in the second slice: nothing of it before that.
  assert.deepEqual(c.burn, [[1, 17_370, 144, 16_896, 0]])
  assert.equal(cutRun(run, T('11:20:15.717')).agents.find((a) => a.label === 'checker')?.usageKnown, false)
})
test("a Claude seat's input and cache are drawn as its replies came, and its output at its end", () => {
  // The same seat, its end 40 s on: the stream's lines sit in the first slice, the end in the fourth.
  const run = buildEngineRun({ id: 'en_launch', journal: journalOf(launchRun(T('11:20:45.000'))), outputs: { [BUILDER]: CLAUDE }, goneAt: null, now: T('11:21:00') })
  const b = agentOf(run, 'builder')
  assert.deepEqual(b.burn, [
    [0, 4, 0, 8_644, 9_273],
    [3, 0, 708, 0, 0],
  ])
  assert.deepEqual(b.tokens, CLAUDE_USAGE)
  // With no raw output read, the whole total lands at the end, as Codex's does.
  const bare = buildEngineRun({ id: 'en_launch', journal: journalOf(launchRun(T('11:20:45.000'))), outputs: {}, goneAt: null, now: T('11:21:00') })
  assert.deepEqual(agentOf(bare, 'builder').burn, [[3, 4, 708, 8_644, 9_273]])
})

// What a Codex seat keeps beside its output (#100): one line per reply, its time and its own usage, as
// the seat takes them from its rollout's token_count lines (shape from scripts/probes/codex-token-count.mjs,
// CLI 0.177.4). Codex's input_tokens holds the cached part. These two add up to the checker's total.
const CODEX_REPLIES = [
  { timestamp: '2026-11-24T11:20:08.000Z', last_token_usage: { input_tokens: 17_000, cached_input_tokens: 8_000, cache_write_input_tokens: 0, output_tokens: 60, reasoning_output_tokens: 0, total_tokens: 17_060 } },
  { timestamp: '2026-11-24T11:20:27.000Z', last_token_usage: { input_tokens: 17_266, cached_input_tokens: 8_896, cache_write_input_tokens: 0, output_tokens: 84, reasoning_output_tokens: 0, total_tokens: 17_350 } },
].map((l) => JSON.stringify(l)).join('\n') + '\n'
const checkerEndsAt = (at: number) => launchRun().map((l) => (l.type === 'agent_end' && l.key === 'c' ? { ...l, at } : l.type === 'workflow_end' || l.type === 'run_end' ? { ...l, at: at + 1 } : l))

test("a Codex seat's replies are drawn as they came, from the lines it kept of its rollout, and its total is still its end's (#100)", () => {
  const journal = journalOf(checkerEndsAt(T('11:20:45.000')))
  const run = buildEngineRun({ id: 'en_launch', journal, outputs: {}, codexOutputs: { [CHECKER]: CODEX_REPLIES }, goneAt: null, now: T('11:21:00') })
  const c = agentOf(run, 'checker')
  // Fresh input net of the cached part, as the seat's own total counts it.
  assert.deepEqual(c.burn, [
    [0, 9_000, 60, 8_000, 0],
    [2, 8_370, 84, 8_896, 0],
  ])
  assert.deepEqual(c.tokens, CODEX_USAGE)
  // Cut at 20 s: only the first reply was in.
  assert.deepEqual(agentOf(cutRun(run, T('11:20:20')), 'checker').burn, [[0, 9_000, 60, 8_000, 0]])
  // Without them, as before: the whole total at its end.
  assert.deepEqual(agentOf(buildEngineRun({ id: 'en_launch', journal, outputs: {}, goneAt: null, now: T('11:21:00') }), 'checker').burn, [[3, 17_370, 144, 16_896, 0]])
  // A Claude seat's kept replies are never read as Codex's, nor Codex's as Claude's.
  const crossed = buildEngineRun({ id: 'en_launch', journal, outputs: { [CHECKER]: CLAUDE }, codexOutputs: { [BUILDER]: CODEX_REPLIES }, goneAt: null, now: T('11:21:00') })
  assert.deepEqual(agentOf(crossed, 'checker').burn, [[3, 17_370, 144, 16_896, 0]])
  assert.deepEqual(agentOf(crossed, 'builder').burn, [[0, 4, 708, 8_644, 9_273]])
})

test("the runs source reads a Codex seat's kept replies from inside the run's folder (#100)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-engine-run-'))
  const runDir = path.join(root, 'run')
  const checker = path.join(runDir, 'agents', '02-checker')
  fs.mkdirSync(checker, { recursive: true })
  fs.writeFileSync(path.join(checker, 'token-count.jsonl'), CODEX_REPLIES)
  const lines = checkerEndsAt(T('11:20:45.000')).map((l) => (l.key === 'c' && l.type === 'agent_reserved' ? { ...l, outDir: checker } : l))
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), journalOf(lines))
  const clock = T('11:21:00')
  const q = createReads({ now: () => clock, recheckMs: 0 })
  const store = new Store(':memory:')
  const runs = createRuns({ store, reads: q, now: () => clock, engine: { registration: (id) => (id === 'en_launch' ? { runId: id, runDir, lock: null } : null), touch: () => null } })
  try {
    let got = runs.get('en_launch', 'en_launch')
    for (let i = 0; i < 12; i++) {
      await q.drain()
      got = runs.get('en_launch', 'en_launch')
    }
    assert.ok(got)
    assert.equal(got.reading, null)
    assert.deepEqual(agentOf(got, 'checker').burn, [
      [0, 9_000, 60, 8_000, 0],
      [2, 8_370, 84, 8_896, 0],
    ])
  } finally {
    q.close()
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a cut of the whole engine run equals a build from what had been written by then', () => {
  for (const [end, gone] of [
    [true, null],
    [false, s(150)],
  ] as const) {
    const lines = waveRun(end)
    const whole = buildEngineRun(asStoodAt(lines, s(200), gone))
    const moments = [s(-2), s(0), s(0.5)]
    for (let k = 1; k <= 210; k += 3) moments.push(s(k))
    for (const t of moments) {
      assert.deepEqual({ ...cutRun(whole, t), asOf: 0 }, { ...buildEngineRun(asStoodAt(lines, t, gone)), asOf: 0 }, `${end ? 'ended' : 'gone'}, at ${(t - W0) / 1000} s`)
    }
    // The moments reach the states that matter.
    assert.equal(cutRun(whole, s(-2)).startedAt, null)
    assert.equal(cutRun(whole, s(30)).state, 'running')
    assert.equal(agentOf(cutRun(whole, s(30)), 'implementer').state, 'running')
    assert.equal(agentOf(cutRun(whole, s(30)), 'implementer').denials, null, 'refusals are known at its end')
    assert.equal(agentOf(cutRun(whole, s(50)), 'implementer').denials, 2)
    if (end) {
      assert.equal(whole.state, 'ended')
      assert.equal(whole.status, 'killed')
      assert.equal(cutRun(whole, s(94)).how, null)
    } else {
      assert.equal(whole.state, 'unconfirmed')
      assert.equal(whole.sessionEndedAt, s(150))
    }
    assert.equal(agentOf(whole, 'review', 1).state, 'returned')
  }
})

test("each agent knows its kit task by its workflow's trail: two tasks, one seat outside both", () => {
  const run = buildEngineRun(asStoodAt(waveRun(true), s(200), null))
  const by = run.agents.map((a) => [a.label, a.attempt, a.task, a.group])
  assert.deepEqual(by, [
    ['preflight', 1, null, null],
    ['preflight', 2, null, null],
    ['implementer', 1, '3', 'sdd-wave/sdd-task#1'],
    ['review', 1, '3', 'sdd-wave/sdd-task#1'],
    ['implementer', 1, '5', 'sdd-wave/sdd-task#2'],
    ['review', 1, '5', 'sdd-wave/sdd-task#2'],
  ])
  assert.deepEqual(
    run.agents.map((a) => a.state),
    ['failed', 'returned', 'returned', 'returned', 'failed', 'lost'],
  )
})

test('the books: one finished, one never started, one died with usage unknown, one that may have run', () => {
  const books = engineBooks(journalOf(waveRun(true)))
  assert.deepEqual(
    books.lines.map((l) => [l.label, l.attempt, l.state, l.usage === null ? 'unknown' : 'known', l.costUsd]),
    [
      ['preflight', 1, 'not started', 'unknown', null],
      ['preflight', 2, 'finished', 'known', 0.001],
      ['implementer', 1, 'finished', 'known', 0.0023],
      ['review', 1, 'finished', 'known', null],
      ['implementer', 1, 'failed', 'unknown', null],
      ['review', 1, 'may have run', 'unknown', null],
    ],
  )
  assert.equal(books.attempts, 6, 'every reservation counts against the cap')
  assert.equal(books.known, 3)
  assert.equal(books.unknown, 3)
  // Input, output and cache write; cache reads apart.
  assert.equal(books.tokens, 5 + 9 + 100 + (4 + 708 + 9_273) + (17_370 + 144))
  assert.equal(books.cacheRead, 8_644 + 16_896)
  assert.equal(books.costUsd, 0.001 + 0.0023)
  assert.equal(books.unpriced, 1, "Codex's attempt has usage and no price")
  assert.equal(books.denials, 2)
  assert.equal(books.lines[2]?.task, '3')
  // While the run goes on, an attempt with no end is running, not "may have run".
  assert.equal(engineBooks(journalOf(waveRun(false))).lines[5]?.state, 'running')
  assert.equal(engineBooks(journalOf(waveRun(false)), s(150)).lines[5]?.state, 'may have run')
})

test('a journal read in pieces makes the same record, and stops at a gap', () => {
  const text = journalOf(waveRun(true))
  assert.deepEqual(readEngineRecord(text.slice(0, text.length - 5)).lines.length, waveRun(true).length - 1, 'a torn last line is not a line')
  const lines = text.split('\n')
  lines.splice(3, 1)
  assert.equal(readEngineRecord(lines.join('\n')).lines.length, 3)
})

test('the runs source serves an engine run by its id, reads raw output only inside its folder, and lists it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-engine-run-'))
  const runDir = path.join(root, 'run')
  const inside = path.join(runDir, 'agents', '01-builder')
  const outside = path.join(root, 'elsewhere')
  fs.mkdirSync(inside, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  fs.writeFileSync(path.join(inside, 'events.jsonl'), CLAUDE)
  fs.writeFileSync(path.join(outside, 'events.jsonl'), CLAUDE)
  const lines = launchRun(T('11:20:45.000')).map((l) => (l.key === 'b' && l.type === 'agent_reserved' ? { ...l, outDir: inside } : l.key === 'c' && l.type === 'agent_reserved' ? { ...l, seat: 'claude', outDir: outside } : l))
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), journalOf(lines))
  const clock = T('11:21:00')
  const q = createReads({ now: () => clock, recheckMs: 0 })
  const store = new Store(':memory:')
  const runs = createRuns({
    store,
    reads: q,
    now: () => clock,
    engine: { registration: (id) => (id === 'en_launch' ? { runId: id, runDir, lock: null } : null), touch: () => null },
  })
  try {
    let got = runs.get('en_launch', 'en_launch')
    for (let i = 0; i < 12; i++) {
      await q.drain()
      got = runs.get('en_launch', 'en_launch')
    }
    assert.ok(got)
    assert.equal(got.reading, null)
    assert.deepEqual(agentOf(got, 'builder').burn, [
      [0, 4, 0, 8_644, 9_273],
      [3, 0, 708, 0, 0],
    ])
    // The second seat's folder is outside the run's: its stream is not read, and its total lands at its end.
    assert.equal(agentOf(got, 'checker').burn.length, 1)
    assert.equal(got.books?.attempts, 2)
    assert.equal(runs.get('wf_other', 'en_launch'), null, 'an engine run is served under its own id only')
    assert.equal(runs.get('en_nothere', 'en_nothere'), null)
    const { reading: _r, books: _b, ...run } = got
    assert.deepEqual(runs.list('en_launch'), [summary(run)])
  } finally {
    q.close()
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an engine run whose owner stopped touching its lock is not running, from a minute after the touch', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-engine-run-'))
  const lines = launchRun().filter((l) => l.type !== 'run_end' && l.type !== 'workflow_end' && !(l.type === 'agent_end' && l.key === 'c'))
  fs.writeFileSync(path.join(root, 'journal.jsonl'), journalOf(lines))
  let clock = T('11:20:30')
  const touched = T('11:20:20')
  const q = createReads({ now: () => clock, recheckMs: 0 })
  const store = new Store(':memory:')
  const runs = createRuns({ store, reads: q, now: () => clock, engine: { registration: (id) => ({ runId: id, runDir: root, lock: null }), touch: () => touched } })
  try {
    for (let i = 0; i < 6; i++) {
      runs.get('en_launch', 'en_launch')
      await q.drain()
    }
    assert.equal(runs.get('en_launch', 'en_launch')?.state, 'running')
    clock = touched + 60_000
    const gone = runs.get('en_launch', 'en_launch')
    assert.equal(gone?.state, 'unconfirmed')
    assert.equal(gone?.sessionEndedAt, touched + 60_000)
    assert.equal(gone && agentOf(gone, 'checker').state, 'lost')
    assert.equal(gone?.books?.lines[1]?.state, 'may have run')
  } finally {
    q.close()
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('the slice width is the one the run picture uses', () => {
  assert.equal(buildEngineRun({ id: 'en_x', journal: '', outputs: {}, goneAt: null, now: 0 }).slice, RUN_SLICE_MS)
})

test("a run that names itself in its first line is that name's row, from the start and after it ends; one that does not is the script's, once it has ended", () => {
  const lines = launchRun()
  const named = lines.map((l) => (l.type === 'run_start' ? { ...l, name: 'Fix the parser' } : l))
  const live = buildEngineRun({ id: 'en_launch', journal: journalOf(named.slice(0, 4)), outputs: {}, goneAt: null, now: T('11:20:10') })
  assert.equal(live.state, 'running')
  assert.deepEqual([live.name, live.nameAt], ['Fix the parser', T('11:20:05.717')])
  const done = buildEngineRun({ id: 'en_launch', journal: journalOf(named), outputs: { [BUILDER]: CLAUDE, [CHECKER]: CLAUDE }, goneAt: null, now: T('11:21:00') })
  assert.equal(done.name, 'Fix the parser', "its own name, not the script's")
  const plain = buildEngineRun({ id: 'en_launch', journal: journalOf(lines), outputs: {}, goneAt: null, now: T('11:21:00') })
  assert.equal(plain.name, 'pair')
  const early = buildEngineRun({ id: 'en_launch', journal: journalOf(lines.slice(0, 4)), outputs: {}, goneAt: null, now: T('11:20:10') })
  assert.deepEqual([early.name, early.nameAt], [null, null])
})

// The two things a book line takes from the journal that the tests above only ever met in their
// plainest shape: whether usage is known, and which task an attempt belongs to.
const bookOf = (lines: ReturnType<typeof waveRun>) => engineBooks(journalOf(lines))

test('usage is known only where the seat end says so and gives a figure; a figure beside "not known" is not counted', () => {
  const figure = { input: 11, output: 22, cacheRead: 33, cacheWrite: 44 }
  const base = (end: Record<string, unknown>) => [
    { at: s(0), type: 'run_start', runId: 'en_known', script: 'x.js', cap: 4, pid: 1 },
    { at: s(1), type: 'workflow_start', trail: 'x' },
    { at: s(2), type: 'agent_reserved', key: 'a', trail: 'x', label: 'seat', phase: 'P', seat: 'claude', model: 'haiku', attempt: 1, outDir: 'C:/run/agents/01-seat' },
    { at: s(3), type: 'agent_start', key: 'a', attempt: 1, pid: 2 },
    { at: s(9), type: 'agent_end', key: 'a', attempt: 1, ok: true, costUsd: null, ms: 6000, denials: 0, ...end },
    { at: s(10), type: 'run_end', how: 'returned' },
  ]
  const known = bookOf(base({ usageKnown: true, usage: figure }))
  assert.deepEqual([known.known, known.unknown, known.tokens, known.lines[0]?.usage], [1, 0, 11 + 22 + 44, figure])
  for (const [what, end] of [
    ['usageKnown false beside a figure', { usageKnown: false, usage: figure }],
    ['no usageKnown beside a figure', { usage: figure }],
    ['usageKnown true and no figure', { usageKnown: true, usage: null }],
    ['usageKnown true and a figure that is not one', { usageKnown: true, usage: 'lots' }],
  ] as const) {
    const books = bookOf(base(end))
    assert.deepEqual([books.known, books.unknown, books.tokens, books.lines[0]?.usage], [0, 1, 0, null], what)
  }
})

test("an attempt's task is the nearest one at or above its trail, by whole steps of the trail", () => {
  const seat = (key: string, trail: string, at: number) => [
    { at: s(at), type: 'agent_reserved', key, trail, label: key, phase: 'P', seat: 'claude', model: 'haiku', attempt: 1, outDir: `C:/run/agents/${key}` },
    { at: s(at + 1), type: 'agent_end', key, attempt: 1, ok: true, usageKnown: false, usage: null, costUsd: null, ms: 1, denials: 0 },
  ]
  const lines = [
    { at: s(0), type: 'run_start', runId: 'en_walk', script: 'x.js', cap: 9, pid: 1 },
    { at: s(1), type: 'workflow_start', trail: 'wave' },
    { at: s(2), type: 'workflow_start', trail: 'wave/task#1', task: 3 },
    { at: s(3), type: 'workflow_start', trail: 'wave/task#1/fix#1' },
    { at: s(4), type: 'workflow_start', trail: 'wave/task#1/fix#1/deep#1', task: 8 },
    { at: s(5), type: 'workflow_start', trail: 'wave/task#10' },
    ...seat('own', 'wave/task#1', 10),
    ...seat('below', 'wave/task#1/fix#1', 20),
    ...seat('two', 'wave/task#1/fix#1/other#1', 30),
    ...seat('nearer', 'wave/task#1/fix#1/deep#1/x#1', 40),
    ...seat('outside', 'wave', 50),
    ...seat('sibling', 'wave/task#10', 60),
    { at: s(90), type: 'run_end', how: 'returned' },
  ]
  const want = [['own', '3'], ['below', '3'], ['two', '3'], ['nearer', '8'], ['outside', null], ['sibling', null]]
  assert.deepEqual(bookOf(lines).lines.map((l) => [l.label, l.task]), want)
  const run = buildEngineRun(asStoodAt(lines, s(200), null))
  assert.deepEqual(run.agents.map((a) => [a.label, a.task]), want)
  assert.equal(agentOf(run, 'below').group, 'wave/task#1', 'and the group is the trail that ran the task')
})

// ---------- window points (#91) ----------
// The wave with each call's points on its end, and what the run's end said each vendor used.
const USED = {
  claude: { calls: 3, usageUnknown: 1, input: 9, cacheWrite: 9373, cacheRead: 8644, output: 717, readings: 3, fiveHour: 1.5, weekly: 0.2, reset: { fiveHour: false, weekly: false } },
  codex: { calls: 1, usageUnknown: 0, input: 17370, cacheWrite: 0, cacheRead: 16896, output: 144, readings: 3, fiveHour: 7, weekly: 1, reset: { fiveHour: true, weekly: false } },
}
const measured = () => waveRun(true).map((l) => {
  if (l.type === 'agent_end' && l.key === 'i') return { ...l, points: { fiveHour: 1.5, weekly: 0.2, overlapped: 0 } }
  if (l.type === 'agent_end' && l.key === 'r') return { ...l, limits: { at: s(71), source: 'live', windows: [] }, points: { fiveHour: 4, weekly: null, overlapped: 1 } }
  if (l.type === 'run_end') return { ...l, used: USED }
  return l
})

test("the books carry each call's points and each vendor's totals, with the run's own figure from its end", () => {
  const books = engineBooks(journalOf(measured()))
  assert.deepEqual(books.lines.map((l) => l.points), [null, null, { fiveHour: 1.5, weekly: 0.2, overlapped: 0 }, { fiveHour: 4, weekly: null, overlapped: 1 }, null, null])
  assert.deepEqual(books.vendors, [
    { vendor: 'claude', attempts: 4, known: 2, input: 9, cacheWrite: 9373, cacheRead: 8644, output: 717, fiveHour: 1.5, weekly: 0.2, approximate: true, run: { fiveHour: 1.5, weekly: 0.2, readings: 3, reset: false } },
    { vendor: 'codex', attempts: 2, known: 1, input: 17370, cacheWrite: 0, cacheRead: 16896, output: 144, fiveHour: 4, weekly: null, approximate: true, run: { fiveHour: 7, weekly: 1, readings: 3, reset: true } },
  ])
  assert.equal(books.usedAt, s(95))
})

test('a journal from before, with no points and no totals at its end, still has its books: every vendor added up, no points', () => {
  const books = engineBooks(journalOf(waveRun(true)))
  assert.ok(books.lines.every((l) => l.points === null))
  assert.deepEqual(books.vendors.map((v) => [v.vendor, v.attempts, v.fiveHour, v.weekly, v.run]), [['claude', 4, null, null, null], ['codex', 2, null, null, null]])
  assert.equal(books.usedAt, null)
  // Points that are not points are nothing known.
  const odd = waveRun(true).map((l) => (l.type === 'agent_end' ? { ...l, points: { fiveHour: 'x' } } : l.type === 'run_end' ? { ...l, used: 'x' } : l))
  assert.ok(engineBooks(journalOf(odd)).lines.every((l) => l.points === null))
})

test("a cut before the run's end has the calls' points and not the run's own figure; at its end, both", () => {
  const lines = measured()
  const input = asStoodAt(lines, s(200), null)
  const run = { ...buildEngineRun(input), books: engineBooks(input.journal, null) }
  for (const n of [44, 71, 94, 95, 200]) {
    const then = asStoodAt(lines, s(n), null)
    assert.deepEqual(cutRun(run, s(n)).books, engineBooks(then.journal, then.goneAt), 'at ' + n)
  }
  assert.equal(cutRun(run, s(94)).books?.vendors.find((v) => v.vendor === 'codex')?.run, null)
  assert.deepEqual(cutRun(run, s(95)).books?.vendors.find((v) => v.vendor === 'codex')?.run, { fiveHour: 7, weekly: 1, readings: 3, reset: true })
})

// Task 1 of the run endings (12-31): the lines are the engine's own (engine/src/runtime.ts RunEnd, the writes
// of run_end and agent_end).
const endedWith = (close: Record<string, unknown>, agent: Record<string, unknown> = { ok: true }) => {
  const lines: Spec[] = [
    { at: W0, type: 'run_start', runId: 'en_x', script: 'x.js', cap: 4, pid: 1 },
    { at: s(1), type: 'agent_reserved', key: 'a', trail: 'x', label: 'builder', phase: 'P', seat: 'claude', attempt: 1, outDir: 'C:/run/agents/01' },
    { at: s(1), type: 'agent_start', key: 'a', attempt: 1, pid: 2 },
    { at: s(2), type: 'agent_end', key: 'a', attempt: 1, ms: 1000, usageKnown: false, ...agent },
    { at: s(3), type: 'run_end', ...close },
  ]
  return { lines, run: buildEngineRun({ id: 'en_x', journal: journalOf(lines), outputs: {}, goneAt: null, now: s(10) }) }
}

test("a run's status follows how it ended, and one ended in a way not known, or none, is failed", () => {
  // The old fallback said completed for these: an end that cannot be read is not a success.
  const want: Array<[Record<string, unknown>, string]> = [
    [{ how: 'returned' }, 'completed'],
    [{ how: 'threw' }, 'failed'],
    [{ how: 'precondition' }, 'failed'],
    [{ how: 'capped' }, 'failed'],
    [{ how: 'interrupted' }, 'killed'],
    [{ how: 'broke', error: 'the engine broke: x' }, 'failed'],
    [{ how: 'unkept', error: "the script's result could not be kept: x" }, 'failed'],
    [{ how: 'vanished' }, 'failed'],
    [{}, 'failed'],
  ]
  for (const [close, status] of want) assert.equal(endedWith(close).run.status, status, JSON.stringify(close))
})

// An object has these names without being given them: a plain look-up found them, and the ended run was drawn as running.
test('a way to end that is the name of something every object has is not known either: the run has ended, and failed', () => {
  const known = endedWith({ how: 'broke' }).run
  for (const how of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const { run } = endedWith({ how })
    assert.deepEqual([run.state, run.status, run.endedAt], ['ended', 'failed', known.endedAt], how)
  }
  assert.notEqual(known.endedAt, null)
})

test('endedWhy is the reason of the end, and null for an empty or no reason, and before the end in a cut', () => {
  const { run } = endedWith({ how: 'interrupted', reason: 'Claude has no room' })
  assert.equal(run.endedWhy, 'Claude has no room')
  assert.equal(endedWith({ how: 'interrupted', reason: '' }).run.endedWhy, null)
  assert.equal(endedWith({ how: 'interrupted' }).run.endedWhy, null)
  assert.equal(endedWith({ how: 'interrupted', reason: 5 }).run.endedWhy, null)
  assert.equal(cutRun(run, s(2)).endedWhy, null)
  assert.equal(cutRun(run, s(3)).endedWhy, 'Claude has no room')
})

test('an agent the engine could not end is unended in the picture, and a cut before its end does not know it', () => {
  const { run } = endedWith({ how: 'returned' }, { ok: false, unended: true })
  assert.equal(agentOf(run, 'builder').unended, true)
  assert.equal(agentOf(cutRun(run, s(1)), 'builder').unended, false)
  assert.equal(agentOf(cutRun(run, s(2)), 'builder').unended, true)
  for (const other of [{ ok: false }, { ok: false, unended: false }, { ok: false, unended: 'true' }, { ok: true }]) assert.equal(agentOf(endedWith({ how: 'returned' }, other).run, 'builder').unended, false, JSON.stringify(other))
})

test('a returned agent the engine could not end is unended too, in its cut and in the summary', () => {
  const { run } = endedWith({ how: 'returned' }, { ok: true, unended: true })
  assert.equal(agentOf(run, 'builder').state, 'returned')
  assert.equal(agentOf(run, 'builder').unended, true)
  assert.equal(agentOf(cutRun(run, s(1)), 'builder').unended, false)
  assert.equal(agentOf(cutRun(run, s(2)), 'builder').unended, true)
  assert.equal(summary(run).toLookAt, 1)
  assert.equal(agentOf(endedWith({ how: 'returned' }, { ok: true, unended: 'true' }).run, 'builder').unended, false)
})

test('an unended agent is one more thing to look at, beside its failing', () => {
  assert.equal(summary(endedWith({ how: 'returned' }, { ok: false }).run).toLookAt, 1)
  assert.equal(summary(endedWith({ how: 'returned' }, { ok: false, unended: true }).run).toLookAt, 2)
})
