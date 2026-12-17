import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { RESULT_GRACE_MS, RUN_SLICE_MS, RUN_STALE_MS, buildRun, cutRun, outcomeOf, readJournal, readReplies } from '../src/run.ts'
import type { AgentFacts, RunInput } from '../src/run.ts'
import type { Run } from '../src/types.ts'
import { readUsage, totalTokens } from '../src/usage.ts'

// Made-up records, in the shapes the fixture has.

const T0 = Date.parse('2026-11-22T10:00:00.000Z')
const s = (n: number): number => T0 + n * 1000

const launched = JSON.stringify({ type: 'launched' })
const started = (agentId: string, label = 'seat', phase = 'phase'): string => JSON.stringify({ type: 'started', key: 'k', agentId, label, phase })
const result = (agentId: string, r: unknown): string => JSON.stringify({ type: 'result', key: 'k', agentId, result: r })
const failed = (agentId: string): string => JSON.stringify({ type: 'failed', key: 'k', agentId })
const lines = (...l: string[]): string => l.join('\n') + '\n'

const plain = (at: number, type = 'user'): string => JSON.stringify({ type, timestamp: new Date(at).toISOString() })
const reply = (at: number, id: string, u: { i?: number; o?: number; r?: number; w?: number }): string =>
  JSON.stringify({
    type: 'assistant',
    timestamp: new Date(at).toISOString(),
    message: { id, model: 'm1', usage: { input_tokens: u.i ?? 0, output_tokens: u.o ?? 0, cache_read_input_tokens: u.r ?? 0, cache_creation_input_tokens: u.w ?? 0 } },
  })
const facts = (...l: string[]): AgentFacts => readReplies(l.join('\n'))

const input = (over: Partial<RunInput>): RunInput => ({
  id: 'wf_test',
  journal: '',
  agents: {},
  hooks: {},
  stops: [],
  wake: null,
  sessionEndedAt: null,
  now: s(0),
  ...over,
})

const agentOf = (run: Run, id: string) => {
  const a = run.agents.find((x) => x.id === id)
  assert.ok(a, `agent ${id}`)
  return a
}

// readJournal

test('the journal gives its line types, started in file order, and skips what is not JSON', () => {
  const text = [launched, started('b'), started('a'), result('a', { ok: true }), '{not json', failed('b'), result('a', { ok: false }), '{"type":"res'].join('\n')
  const j = readJournal(text)
  assert.equal(j.launched, true)
  assert.deepEqual(
    j.started.map((x) => x.agentId),
    ['b', 'a'],
  )
  assert.deepEqual(j.results.get('a'), { ok: false }, 'the last result line stands')
  assert.deepEqual([...j.failed], ['b'])
  assert.equal(readJournal(started('x')).launched, false)
})

test('a label and a phase are cut at the first colon and to 32 characters', () => {
  const j = readJournal(lines(started('a', 'implementer: build the parser for me', '▸ sdd-task: Task 3 does a thing'), started('b', 'x'.repeat(40), 'y'.repeat(40))))
  assert.deepEqual(j.started[0], { agentId: 'a', label: 'implementer', phase: '▸ sdd-task' })
  assert.deepEqual(j.started[1], { agentId: 'b', label: 'x'.repeat(32), phase: 'y'.repeat(32) })
})

// readReplies

test('a transcript gives its first and last times and each reply line with its own counts', () => {
  const f = facts(plain(s(1)), reply(s(2), 'm1', { i: 1, o: 10 }), reply(s(3), 'm1', { i: 1, o: 20 }), reply(s(4), 'm1', { i: 1, o: 30, r: 5, w: 6 }), plain(s(5), 'attachment'), '{"type":"assis')
  assert.equal(f.first, s(1))
  assert.equal(f.last, s(5))
  assert.equal(f.usageKnown, true)
  assert.deepEqual(f.lines, [
    { at: s(2), id: 'm1', input: 1, output: 10, cacheRead: 0, cacheWrite: 0 },
    { at: s(3), id: 'm1', input: 1, output: 20, cacheRead: 0, cacheWrite: 0 },
    { at: s(4), id: 'm1', input: 1, output: 30, cacheRead: 5, cacheWrite: 6 },
  ])
})

test('a transcript with no reply line has no usage, and lines without a usage object or a string id are not replies', () => {
  const f = facts(
    plain(s(1)),
    JSON.stringify({ type: 'assistant', timestamp: new Date(s(2)).toISOString(), message: { id: 'x' } }),
    JSON.stringify({ type: 'assistant', timestamp: new Date(s(3)).toISOString(), message: { id: 7, usage: {} } }),
    JSON.stringify({ type: 'user', timestamp: new Date(s(4)).toISOString(), message: { id: 'u', usage: {} } }),
  )
  assert.equal(f.usageKnown, false)
  assert.deepEqual(f.lines, [])
  assert.equal(f.first, s(1))
  assert.equal(f.last, s(4))
  assert.deepEqual(readReplies(''), { first: null, last: null, lines: [], usageKnown: false })
})

// outcomeOf: rules 5 and 6

const none = { fails: null, of: null, what: null, asks: 0, wants: 0, held: null }

test('a result that is not an object is done', () => {
  for (const r of [undefined, null, 'DONE', 3, true, []]) assert.deepEqual(outcomeOf(r), { outcome: 'done', ...none }, String(r))
})

test('BLOCKED and NEEDS_CONTEXT are blocked, and say how', () => {
  assert.deepEqual(outcomeOf({ status: 'BLOCKED' }), { ...none, outcome: 'blocked', held: 'blocked' })
  assert.deepEqual(outcomeOf({ status: 'NEEDS_CONTEXT' }), { ...none, outcome: 'blocked', held: 'needs context' })
  assert.equal(outcomeOf({ status: 'BLOCKED', verdict: 'fail' }).outcome, 'blocked', 'blocked comes before a no')
})

test('each way of saying no is a fail', () => {
  for (const verdict of ['fail', 'FAIL', 'block', 'BLOCK', 'fixes', 'issues-found']) assert.deepEqual(outcomeOf({ verdict }), { ...none, outcome: 'fail' }, verdict)
  assert.deepEqual(outcomeOf({ ok: false }), { ...none, outcome: 'fail' })
  assert.deepEqual(outcomeOf({ mustFix: ['a'] }), { ...none, outcome: 'fail' })
  assert.deepEqual(outcomeOf({ regressions: [{}] }), { ...none, outcome: 'fail' })
  assert.equal(outcomeOf({ mustFix: [], regressions: [] }).outcome, 'done', 'empty lists say nothing')
})

test('a no from a list of verdicts says how many said no, of how many, and which list', () => {
  assert.deepEqual(outcomeOf({ cases: [{ result: 'pass' }, { result: 'fail' }, { result: 'FAIL' }] }), { ...none, outcome: 'fail', fails: 2, of: 3, what: 'cases' })
  assert.deepEqual(outcomeOf({ checks: [{ verdict: 'FAIL' }, { verdict: 'PASS' }] }), { ...none, outcome: 'fail', fails: 1, of: 2, what: 'checks' })
  assert.deepEqual(outcomeOf({ verdicts: [{ verdict: 'NOT ADDRESSED' }, { verdict: 'ADDRESSED' }] }), { ...none, outcome: 'fail', fails: 1, of: 2, what: 'findings' })
  assert.deepEqual(outcomeOf({ results: [{ result: 'failed' }] }), { ...none, outcome: 'fail', fails: 1, of: 1, what: 'results' })
})

test('each way of saying yes is a pass', () => {
  for (const verdict of ['pass', 'PASS', 'approve', 'clean']) assert.deepEqual(outcomeOf({ verdict }), { ...none, outcome: 'pass' }, verdict)
  assert.deepEqual(outcomeOf({ ok: true }), { ...none, outcome: 'pass' })
  assert.deepEqual(outcomeOf({ cases: [{ result: 'pass' }, { result: 'PASS' }] }), { ...none, outcome: 'pass' })
  assert.equal(outcomeOf({ cases: [] }).outcome, 'done', 'an empty list of cases is no yes')
  assert.equal(outcomeOf({ cases: [{ result: 'pass' }, { result: 'not-run' }] }).outcome, 'done', 'cases not all pass are no yes')
})

test('a result holding both a yes and a no is a fail', () => {
  assert.equal(outcomeOf({ verdict: 'pass', cases: [{ result: 'fail' }] }).outcome, 'fail')
  assert.equal(outcomeOf({ ok: true, mustFix: ['x'] }).outcome, 'fail')
  assert.equal(outcomeOf({ verdict: 'approve', ok: false }).outcome, 'fail')
})

test('DONE_WITH_CONCERNS is concerns, and only when nothing said yes or no', () => {
  assert.deepEqual(outcomeOf({ status: 'DONE_WITH_CONCERNS' }), { ...none, outcome: 'concerns' })
  assert.equal(outcomeOf({ status: 'DONE_WITH_CONCERNS', ok: true }).outcome, 'pass')
})

test('a word not named is neither a yes nor a no', () => {
  const seen = [
    { verdict: 'confirmed' },
    { verdict: 'PARTIAL' },
    { cases: [{ result: 'inconclusive' }] },
    { cases: [{ result: 'not-run' }] },
    { checks: [{ verdict: 'CANT_VERIFY' }] },
    { results: [{ result: 'needsJudgment' }] },
    { status: 'DONE' },
    { verdicts: [{ verdict: 'ADDRESSED' }] },
    {},
  ]
  for (const r of seen) assert.deepEqual(outcomeOf(r), { ...none, outcome: 'done' }, JSON.stringify(r))
})

test('asks sums the four question lists and wants counts what was marked for the developer', () => {
  const r = outcomeOf({
    questions: [null, null],
    founder_questions: [null],
    open_for_founder: [null],
    openQuestions: [null, null, null],
    answers: [null, null],
    declined: [{ kind: 'needsDeveloper' }, { kind: 'noChangeNeeded' }, { kind: 'needsDeveloper' }],
    rulings: [{ decision: 'escalate' }, { decision: 'fix' }],
  })
  assert.equal(r.asks, 7)
  assert.equal(r.wants, 3)
  assert.equal(outcomeOf({ questions: 'two' }).asks, 0, 'only lists count')
  assert.equal(outcomeOf({ status: 'BLOCKED', questions: [null] }).asks, 1, 'a blocked seat still says what it asked')
})

// buildRun

test('rule 1: one agent per started line, in file order', () => {
  const run = buildRun(input({ journal: lines(launched, started('b', 'review: of x', 'Wave'), started('a', 'implementer')) }))
  assert.deepEqual(
    run.agents.map((a) => [a.id, a.label, a.phase]),
    [
      ['b', 'review', 'Wave'],
      ['a', 'implementer', 'phase'],
    ],
  )
})

test('rule 2: a start is the hook start, else the first transcript line, else none, and an agent with none is kept', () => {
  const run = buildRun(
    input({
      journal: lines(started('h'), started('f'), started('n')),
      agents: { h: { model: 'sonnet', facts: facts(plain(s(1))) }, f: { model: null, facts: facts(plain(s(3)), plain(s(4))) } },
      hooks: { h: { start: s(2) } },
      now: s(5),
    }),
  )
  assert.equal(agentOf(run, 'h').start, s(2))
  assert.equal(agentOf(run, 'h').model, 'sonnet')
  assert.equal(agentOf(run, 'f').start, s(3))
  assert.equal(agentOf(run, 'n').start, null)
  assert.equal(agentOf(run, 'n').model, null)
  assert.equal(run.agents.length, 3)
  assert.equal(run.startedAt, s(2))
})

test('rules 3 and 4: an agent with a result line has returned, seen at its hook stop', () => {
  const run = buildRun(
    input({
      journal: lines(started('a'), result('a', { verdict: 'pass', questions: [null] })),
      agents: { a: { model: null, facts: facts(plain(s(1)), plain(s(8))) } },
      hooks: { a: { start: s(1), stop: s(9) } },
      now: s(20),
    }),
  )
  const a = agentOf(run, 'a')
  assert.equal(a.state, 'returned')
  assert.equal(a.seenAt, s(9))
  assert.equal(a.end, s(9))
  assert.equal(a.outcome, 'pass')
  assert.equal(a.asks, 1)
})

test('rules 3 and 4: with no hook stop, a returned agent is seen and ends at its last transcript line', () => {
  const run = buildRun(
    input({
      journal: lines(started('a'), result('a', { ok: true })),
      agents: { a: { model: null, facts: facts(plain(s(1)), plain(s(8))) } },
      now: s(20),
    }),
  )
  const a = agentOf(run, 'a')
  assert.equal(a.state, 'returned')
  assert.equal(a.seenAt, s(8))
  assert.equal(a.end, s(8))
  assert.equal(run.timesFrom, 'files')
})

test('rules 3 and 4: an agent with a failed line and no transcript has failed, with no tokens and nothing returned', () => {
  const run = buildRun(input({ journal: lines(started('a'), failed('a')), hooks: { a: { start: s(1), stop: s(6) } }, now: s(20) }))
  const a = agentOf(run, 'a')
  assert.equal(a.state, 'failed')
  assert.equal(a.seenAt, s(6))
  assert.equal(a.end, s(6))
  assert.equal(a.outcome, null)
  assert.equal(a.usageKnown, false)
  assert.deepEqual(a.tokens, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
  assert.deepEqual(a.burn, [])

  const bare = agentOf(buildRun(input({ journal: lines(started('a'), failed('a')), now: s(20) })), 'a')
  assert.equal(bare.state, 'failed')
  assert.equal(bare.start, null)
  assert.equal(bare.end, null)
})

test('rules 3 and 4: a stop one second old with no result is still running; eleven seconds old it is lost', () => {
  const at = (now: number) =>
    agentOf(buildRun(input({ journal: lines(started('a')), agents: { a: { model: null, facts: facts(plain(s(1)), plain(s(5))) } }, hooks: { a: { start: s(1), stop: s(5) } }, now })), 'a')
  const young = at(s(6))
  assert.equal(young.state, 'running')
  assert.equal(young.seenAt, null)
  assert.equal(young.end, null)
  const old = at(s(16))
  assert.equal(old.state, 'lost')
  assert.equal(old.seenAt, s(5) + RESULT_GRACE_MS)
  assert.equal(old.end, s(5))
  assert.equal(old.outcome, null)
  assert.equal(at(s(5) + RESULT_GRACE_MS).state, 'lost', 'at exactly the grace')
  assert.equal(at(s(5) + RESULT_GRACE_MS - 1).state, 'running')
})

test('rules 3 and 4: an agent with nothing back when the run ended is lost, seen at the end', () => {
  const run = buildRun(
    input({
      journal: lines(started('a'), started('b')),
      agents: { a: { model: null, facts: facts(plain(s(1)), plain(s(7))) } },
      hooks: { a: { start: s(1) }, b: { start: s(2), stop: s(10) } },
      wake: { at: s(12), status: 'killed', name: null },
      now: s(13),
    }),
  )
  const a = agentOf(run, 'a')
  assert.equal(a.state, 'lost')
  assert.equal(a.seenAt, s(12))
  assert.equal(a.end, s(7))
  const b = agentOf(run, 'b')
  assert.equal(b.state, 'lost')
  assert.equal(b.seenAt, s(12), 'seen when the run ended, before its grace ran out')
  assert.equal(b.end, s(10))
})

test('rules 5 and 6: nothing is returned unless the agent returned', () => {
  const run = buildRun(input({ journal: lines(started('a'), started('b'), failed('b')), hooks: { a: { start: s(1) }, b: { start: s(1), stop: s(2) } }, now: s(3) }))
  for (const id of ['a', 'b']) {
    const a = agentOf(run, id)
    assert.deepEqual([a.outcome, a.fails, a.of, a.what, a.asks, a.wants, a.held], [null, null, null, null, 0, 0, null], id)
  }
})

test('rule 7: a reply whose count grows across three lines is billed when each line was written', () => {
  const f = facts(plain(s(0)), reply(s(2), 'm1', { o: 10 }), reply(s(12), 'm1', { o: 30 }), reply(s(25), 'm1', { o: 60, r: 100 }))
  const at = (now: number) => agentOf(buildRun(input({ journal: lines(started('a')), agents: { a: { model: null, facts: f } }, hooks: { a: { start: s(0) } }, now })), 'a')
  const whole = at(s(40))
  assert.deepEqual(whole.burn, [
    [0, 0, 10, 0, 0],
    [1, 0, 20, 0, 0],
    [2, 0, 30, 100, 0],
  ])
  assert.deepEqual(whole.tokens, { input: 0, output: 60, cacheRead: 100, cacheWrite: 0 })
  assert.equal(whole.usageKnown, true)
  const mid = at(s(25))
  assert.deepEqual(mid.burn, [
    [0, 0, 10, 0, 0],
    [1, 0, 20, 0, 0],
  ], 'a slice that has not ended is not given')
  assert.deepEqual(mid.tokens, { input: 0, output: 30, cacheRead: 0, cacheWrite: 0 })
  const first = at(s(5))
  assert.deepEqual(first.burn, [])
  assert.equal(first.usageKnown, false, 'nothing billed has been given yet')
})

test('an all-zero reply records usage once its slice closes', () => {
  const run = buildRun(input({ journal: lines(started('a')), agents: { a: { model: null, facts: facts(reply(s(2), 'm', {})) } }, hooks: { a: { start: s(0) } }, now: s(20) }))
  assert.equal(agentOf(run, 'a').usageKnown, true)
  assert.equal(agentOf(cutRun(run, s(9)), 'a').usageKnown, false)
  assert.equal(agentOf(cutRun(run, s(10)), 'a').usageKnown, true)
})

test('a workflow ending inside its last slice finishes replay with all its tokens', () => {
  const run = buildRun(input({
    journal: lines(started('a'), result('a', {})),
    agents: { a: { model: null, facts: facts(reply(s(4), 'm', { o: 12 })) } },
    hooks: { a: { start: s(0), stop: s(5) } },
    wake: { at: s(6), status: 'completed', name: 'quick' },
    now: s(20),
  }))
  assert.equal(agentOf(cutRun(run, s(3)), 'a').usageKnown, false)
  assert.equal(agentOf(cutRun(run, s(6)), 'a').tokens.output, 12)
})

test('rule 7: empty slices are left out and replies add up', () => {
  const f = facts(reply(s(1), 'm1', { i: 1, o: 5 }), reply(s(1), 'm2', { i: 2, o: 7 }), reply(s(45), 'm3', { w: 9 }), reply(s(46), 'm3', { w: 9 }))
  const a = agentOf(buildRun(input({ journal: lines(started('a')), agents: { a: { model: null, facts: f } }, hooks: { a: { start: s(0) } }, now: s(60) })), 'a')
  assert.deepEqual(a.burn, [
    [0, 3, 12, 0, 0],
    [4, 0, 0, 0, 9],
  ])
  assert.deepEqual(a.tokens, { input: 3, output: 12, cacheRead: 0, cacheWrite: 9 })
})

test('rule 7: slices are counted from the run start, and a line on a slice boundary closes that slice', () => {
  const f = facts(reply(s(15), 'm1', { o: 1 }), reply(s(20), 'm2', { o: 2 }), reply(s(20) + 1, 'm3', { o: 4 }))
  const run = buildRun(
    input({ journal: lines(started('a'), started('b')), agents: { b: { model: null, facts: f } }, hooks: { a: { start: s(0) }, b: { start: s(14) } }, now: s(60) }),
  )
  assert.equal(run.slice, RUN_SLICE_MS)
  assert.deepEqual(agentOf(run, 'b').burn, [
    [1, 0, 3, 0, 0],
    [2, 0, 4, 0, 0],
  ])
})

test('rule 8: startedAt is the earliest start and lastWordAt the newest start, stop or slice end', () => {
  const run = buildRun(
    input({
      journal: lines(started('a'), started('b'), started('c')),
      agents: { a: { model: null, facts: facts(reply(s(3), 'm', { o: 1 })) } },
      hooks: { a: { start: s(2), stop: s(4) }, b: { start: s(5) } },
      now: s(30),
    }),
  )
  assert.equal(run.startedAt, s(2))
  assert.equal(run.lastWordAt, s(2) + RUN_SLICE_MS)
  const later = buildRun(input({ journal: lines(started('a')), hooks: { a: { start: s(2), stop: s(40) } }, now: s(41) }))
  assert.equal(later.lastWordAt, s(40))
})

test('rule 8: a run that is launched and has no agent', () => {
  const run = buildRun(input({ journal: lines(launched), now: s(100) }))
  assert.deepEqual(run.agents, [])
  assert.equal(run.startedAt, null)
  assert.equal(run.lastWordAt, null)
  assert.equal(run.state, 'running')
  assert.equal(run.timesFrom, 'hooks')
})

test('rule 9: a wake that says completed, failed or killed ends the run', () => {
  for (const status of ['completed', 'failed', 'killed'] as const) {
    const run = buildRun(input({ journal: lines(started('a')), hooks: { a: { start: s(1) } }, wake: { at: s(9), status, name: 'sdd-wave' }, now: s(10) }))
    assert.equal(run.state, 'ended')
    assert.equal(run.status, status)
    assert.equal(run.endedAt, s(9))
    assert.equal(run.unconfirmedWhy, null)
  }
  const other = buildRun(input({ journal: lines(started('a')), hooks: { a: { start: s(1) } }, wake: { at: s(9), status: 'running', name: 'x' }, now: s(10) }))
  assert.equal(other.state, 'running')
  assert.equal(other.status, null)
  assert.equal(other.endedAt, null)
  assert.equal(other.name, 'x', 'a wake names the run whatever it says')
  assert.equal(other.nameAt, s(9))
})

test('rule 9: a session that ended leaves the run unconfirmed, and if the run writes again it is running again', () => {
  const base = { journal: lines(started('a')), hooks: { a: { start: s(0) } }, sessionEndedAt: s(20) }
  const quiet = buildRun(input({ ...base, agents: { a: { model: null, facts: facts(reply(s(5), 'm1', { o: 1 })) } }, now: s(40) }))
  assert.equal(quiet.lastWordAt, s(10))
  assert.equal(quiet.state, 'unconfirmed')
  assert.equal(quiet.unconfirmedWhy, 'session ended')
  assert.equal(quiet.endedAt, null)
  assert.equal(quiet.status, null)
  const again = buildRun(input({ ...base, agents: { a: { model: null, facts: facts(reply(s(5), 'm1', { o: 1 }), reply(s(45), 'm2', { o: 1 })) } }, now: s(60) }))
  assert.equal(again.lastWordAt, s(50))
  assert.equal(again.state, 'running')
  assert.equal(again.unconfirmedWhy, null)
  assert.equal(agentOf(again, 'a').state, 'running', 'unconfirmed never makes an agent lost')
})

test('rule 9: a session that ended in the slice of its run\'s last reply, after that reply, leaves the run unconfirmed', () => {
  // The reply at 5 s is billed in the slice that ends at 10 s; the session ended at 8 s, after it.
  const run = buildRun(input({ journal: lines(started('a')), agents: { a: { model: null, facts: facts(reply(s(5), 'm1', { o: 1 })) } }, hooks: { a: { start: s(0) } }, sessionEndedAt: s(8), now: s(40) }))
  assert.equal(run.lastWordAt, s(10))
  assert.equal(run.state, 'unconfirmed')
  assert.equal(run.unconfirmedWhy, 'session ended')
  assert.equal(cutRun(run, s(10)).unconfirmedWhy, 'session ended', 'a cut agrees once the slice has ended')
  assert.equal(cutRun(run, s(9)).unconfirmedWhy, 'session ended', 'and before, when the reply is not yet billed')
  assert.equal(cutRun(run, s(7)).state, 'running', 'before the session ended')
})

test('rule 9: an hour of nothing is unconfirmed, no word; a minute less is running', () => {
  const at = (now: number) => buildRun(input({ journal: lines(started('a')), hooks: { a: { start: s(0) } }, now }))
  const stale = at(s(0) + RUN_STALE_MS)
  assert.equal(stale.state, 'unconfirmed')
  assert.equal(stale.unconfirmedWhy, 'no word')
  assert.equal(agentOf(stale, 'a').state, 'running')
  assert.equal(at(s(0) + RUN_STALE_MS - 60_000).state, 'running')
})

test('rule 10: name, stops in time order, and where the times came from', () => {
  const stops = [
    { at: s(5), until: null, kind: 'question' as const, agentId: 'a' },
    { at: s(2), until: s(3), kind: 'permission' as const, agentId: 'a' },
  ]
  const run = buildRun(input({ journal: lines(started('a')), hooks: { a: { start: s(1) } }, stops, now: s(6) }))
  assert.deepEqual(
    run.stops.map((x) => x.at),
    [s(2), s(5)],
  )
  assert.equal(stops[0]?.at, s(5), 'the input is not reordered')
  assert.equal(run.name, null)
  assert.equal(run.nameAt, null)
  assert.equal(run.timesFrom, 'hooks')
  const both = buildRun(
    input({ journal: lines(started('a'), started('b'), started('c')), agents: { b: { model: null, facts: facts(plain(s(2))) } }, hooks: { a: { start: s(1) } }, now: s(6) }),
  )
  assert.equal(both.timesFrom, 'both')
})

// cutRun: rule 11

const madeUp = (): RunInput =>
  input({
    journal: lines(launched, started('a', 'implementer'), started('b', 'review'), started('n', 'ghost'), result('a', { status: 'DONE', questions: [null] }), result('b', { verdict: 'fail' })),
    agents: {
      a: { model: 'opus', facts: facts(plain(s(0)), reply(s(3), 'a1', { o: 5 }), reply(s(14), 'a1', { o: 9 }), reply(s(25), 'a2', { i: 1, r: 50 }), plain(s(29))) },
      b: { model: 'sonnet', facts: facts(plain(s(30)), reply(s(33), 'b1', { o: 3 }), plain(s(48))) },
    },
    hooks: { a: { start: s(0), stop: s(30) }, b: { start: s(30), stop: s(49) } },
    stops: [{ at: s(35), until: s(40), kind: 'question', agentId: 'b' }],
    wake: { at: s(50), status: 'completed', name: 'wave' },
    now: s(120),
  })

test('rule 11: a cut before an agent was seen shows it running with nothing returned', () => {
  const run = buildRun(madeUp())
  const cut = cutRun(run, s(31))
  assert.deepEqual(
    cut.agents.map((a) => a.id),
    ['a', 'b'],
    'the agent with no start waits for the last word',
  )
  const a = agentOf(cut, 'a')
  assert.equal(a.state, 'returned')
  assert.equal(a.asks, 1)
  const b = agentOf(cut, 'b')
  assert.deepEqual([b.state, b.seenAt, b.end, b.outcome, b.fails, b.of, b.what, b.held, b.asks, b.wants], ['running', null, null, null, null, null, null, null, 0, 0])
  assert.equal(cut.state, 'running')
  assert.equal(cut.name, null)
  assert.equal(cut.nameAt, null)
  assert.equal(cut.asOf, s(31))
  assert.deepEqual(cut.stops, [])
})

test('rule 11: a cut clears a stop not yet answered and keeps slices that had ended', () => {
  const run = buildRun(madeUp())
  const cut = cutRun(run, s(38))
  assert.deepEqual(cut.stops, [{ at: s(35), until: null, kind: 'question', agentId: 'b' }])
  assert.deepEqual(agentOf(cut, 'b').burn, [], 'its slice ends at 40 s')
  assert.deepEqual(agentOf(cutRun(run, s(40)), 'b').burn, [[3, 0, 3, 0, 0]])
  assert.deepEqual(cutRun(run, s(39)).stops, [{ at: s(35), until: null, kind: 'question', agentId: 'b' }])
  assert.deepEqual(cutRun(run, s(40)).stops, [{ at: s(35), until: s(40), kind: 'question', agentId: 'b' }])
})

test('rule 11: a cut equals a build from the inputs as they stood', () => {
  const whole = madeUp()
  const run = buildRun(whole)
  const at = s(26)
  const asStood = input({
    journal: lines(launched, started('a', 'implementer'), started('b', 'review')),
    agents: { a: { model: 'opus', facts: facts(plain(s(0)), reply(s(3), 'a1', { o: 5 }), reply(s(14), 'a1', { o: 9 }), reply(s(25), 'a2', { i: 1, r: 50 })) } },
    hooks: { a: { start: s(0) } },
    stops: [],
    wake: null,
    now: at,
  })
  // At 26 s, b has not started.
  assert.deepEqual(cutRun(run, at), buildRun({ ...asStood, journal: lines(launched, started('a', 'implementer')) }))
  assert.deepEqual(cutRun(run, s(120)), run, 'a cut at the moment it was read is the run')
  const after = cutRun(run, s(60))
  assert.deepEqual(
    after.agents.map((a) => a.id),
    ['a', 'b', 'n'],
  )
  assert.equal(after.state, 'ended')
  assert.equal(after.name, 'wave')
})

test('rule 11: a cut works out the state again: a session that ended, then wrote again', () => {
  const run = buildRun(
    input({ journal: lines(started('a')), agents: { a: { model: null, facts: facts(reply(s(5), 'm1', { o: 1 }), reply(s(45), 'm2', { o: 1 })) } }, hooks: { a: { start: s(0) } }, sessionEndedAt: s(20), now: s(60) }),
  )
  assert.equal(run.state, 'running')
  const cut = cutRun(run, s(40))
  assert.equal(cut.state, 'unconfirmed')
  assert.equal(cut.unconfirmedWhy, 'session ended')
  assert.equal(cutRun(run, s(15)).state, 'running', 'before the session ended')
  const stale = buildRun(input({ journal: lines(started('a')), hooks: { a: { start: s(0) } }, now: s(0) + 2 * RUN_STALE_MS }))
  assert.equal(cutRun(stale, s(0) + RUN_STALE_MS).unconfirmedWhy, 'no word')
  assert.equal(cutRun(stale, s(0) + RUN_STALE_MS - 1).state, 'running')
})

test('rule 11: a lost agent is running in a cut before its grace ran out', () => {
  const run = buildRun(input({ journal: lines(started('a')), hooks: { a: { start: s(0), stop: s(5) } }, now: s(30) }))
  assert.equal(agentOf(run, 'a').state, 'lost')
  assert.equal(agentOf(cutRun(run, s(6)), 'a').state, 'running')
  assert.equal(cutRun(run, s(6)).lastWordAt, s(5), 'its stop is still a word')
  assert.equal(cutRun(run, s(4)).lastWordAt, s(0))
  assert.equal(agentOf(cutRun(run, s(15)), 'a').state, 'lost')
})

test('rule 11: the run given to a cut is not changed', () => {
  const run = buildRun(madeUp())
  const before = structuredClone(run)
  cutRun(run, s(31))
  cutRun(run, s(1))
  assert.deepEqual(run, before)
})

// Rule 12

test('rule 12: nothing throws on any input', () => {
  const junk: unknown[] = [undefined, null, 0, 'x', [], {}, { books: { lines: [null] } }, { journal: 5, agents: 'x', hooks: [1], stops: 'no', wake: 7, now: 'soon' }]
  for (const j of junk) {
    assert.doesNotThrow(() => buildRun(j as RunInput))
    assert.doesNotThrow(() => cutRun(j as Run, s(1)))
    assert.doesNotThrow(() => cutRun(buildRun(j as RunInput), j as number))
    assert.doesNotThrow(() => readJournal(j as string))
    assert.doesNotThrow(() => readReplies(j as string))
    assert.doesNotThrow(() => outcomeOf(j))
  }
  const odd = buildRun(
    input({
      journal: lines(started('__proto__'), started('constructor'), started('a'), JSON.stringify({ type: 'started', agentId: 3 }), 'null', '[]', '"x"'),
      agents: { a: { model: 3 as unknown as string, facts: { first: 'x', last: null, lines: [null, { at: 'y' }], usageKnown: 1 } as unknown as AgentFacts } },
      hooks: { a: { start: 'x' as unknown as number } },
      stops: [null, { at: 'x' }] as unknown as RunInput['stops'],
      wake: { at: 'x', status: 3, name: 4 } as unknown as RunInput['wake'],
      now: s(5),
    }),
  )
  assert.deepEqual(
    odd.agents.map((a) => a.id),
    ['__proto__', 'constructor', 'a'],
  )
  assert.deepEqual(odd.stops, [])
  assert.equal(odd.name, null)
  assert.equal(odd.agents[0]?.model, null)
  assert.equal(odd.agents[2]?.model, null)
  assert.equal(odd.agents[2]?.start, null)
  assert.equal(odd.agents[2]?.usageKnown, false)
})

// The fixture: run-w3, a real wave scrubbed.

const dir = new URL('./fixtures/run-w3/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, dir), 'utf8')
interface HookRow {
  at: number
  event: { hook_event_name: string; agent_id?: string; prompt?: string; background_tasks?: Array<{ id: string; type: string; name?: string }> }
}
const hookRows: HookRow[] = JSON.parse(read('hooks.json')).events
const journalText = read('journal.jsonl')
const ids = Array.from({ length: 15 }, (_, i) => `a${i + 1}`)
const transcripts = Object.fromEntries(ids.map((id) => [id, read(`agent-${id}.jsonl`)]))
const models = Object.fromEntries(ids.map((id) => [id, JSON.parse(read(`agent-${id}.meta.json`)).model as string]))

// The wake as the store will find it: the prompt that begins <task-notification>, its status, and the
// name of the workflow a turn end listed under the same task id.
function wakeUpTo(t: number): RunInput['wake'] {
  const rows = hookRows.filter((r) => r.at <= t)
  const wake = rows.find((r) => r.event.hook_event_name === 'UserPromptSubmit' && r.event.prompt?.startsWith('<task-notification>'))
  if (!wake?.event.prompt) return null
  const status = /<status>(.*?)<\/status>/.exec(wake.event.prompt)?.[1] ?? ''
  const task = /<task-id>(.*?)<\/task-id>/.exec(wake.event.prompt)?.[1]
  let name: string | null = null
  for (const r of rows) for (const b of r.event.background_tasks ?? []) if (b.type === 'workflow' && b.id === task && b.name) name = b.name
  return { at: wake.at, status, name }
}

const hookTimes = (t: number): Record<string, { start?: number; stop?: number }> => {
  const out: Record<string, { start?: number; stop?: number }> = {}
  for (const r of hookRows) {
    if (r.at > t || !r.event.agent_id) continue
    const h = (out[r.event.agent_id] ??= {})
    if (r.event.hook_event_name === 'SubagentStart') h.start = r.at
    if (r.event.hook_event_name === 'SubagentStop') h.stop = r.at
  }
  return out
}

const wholeHooks = hookTimes(Infinity)
const wakeAt = wakeUpTo(Infinity)?.at ?? 0
const readAt = wakeAt + 60_000

const wholeInput = (): RunInput => ({
  id: 'wf_5a9bbcc2-452',
  journal: journalText,
  agents: Object.fromEntries(ids.map((id) => [id, { model: models[id] ?? null, facts: readReplies(transcripts[id] ?? '') }])),
  hooks: wholeHooks,
  stops: [],
  wake: wakeUpTo(Infinity),
  sessionEndedAt: null,
  now: readAt,
})

test('the fixture reads back as wave w3 ended', () => {
  const run = buildRun(wholeInput())
  assert.equal(run.agents.length, 15)
  assert.ok(run.agents.every((a) => a.state === 'returned'))
  const fails = run.agents.filter((a) => a.outcome === 'fail')
  assert.deepEqual(
    fails.map((a) => [a.id, a.label]),
    [['a3', 'review']],
  )
  const gates = run.agents.filter((a) => a.label.startsWith('gate'))
  assert.equal(gates.length, 3)
  assert.ok(gates.every((a) => a.outcome === 'pass'))
  const builders = run.agents.filter((a) => a.label === 'implementer')
  assert.equal(builders.length, 2)
  assert.ok(builders.every((a) => a.outcome === 'concerns'))
  assert.equal(run.timesFrom, 'hooks')
  assert.equal(run.state, 'ended')
  assert.equal(run.status, 'completed')
  assert.equal(run.endedAt, wakeAt)
  assert.equal(run.name, 'sdd-wave')
  assert.equal(run.startedAt, wholeHooks.a1?.start)
  assert.equal(agentOf(run, 'a1').model, 'sonnet')
})

test('over the fixture, each agent\'s slices add up to its transcript\'s tokens', () => {
  const run = buildRun(wholeInput())
  for (const a of run.agents) {
    const u = readUsage(transcripts[a.id] ?? '')
    const t = a.tokens
    assert.equal(t.input + t.output + t.cacheWrite, totalTokens(u), a.id)
    assert.equal(t.cacheRead, Object.values(u.models).reduce((n, m) => n + m.cacheRead, 0), a.id)
    assert.ok(a.usageKnown, a.id)
  }
})

// The prefix test. The inputs as they stood at a moment, rebuilt from the raw fixture and sharing
// no code with cutRun: transcript lines written by then, journal lines for agents that had started
// (for started) or stopped (for result and failed) by then, hook times by then, the wake if it had come.

function asStoodAt(t: number): RunInput {
  const times = Object.fromEntries(
    ids.map((id) => {
      const stamps = (transcripts[id] ?? '')
        .split('\n')
        .filter(Boolean)
        .map((l) => Date.parse(JSON.parse(l).timestamp))
        .filter((n) => Number.isFinite(n))
      return [id, { start: wholeHooks[id]?.start ?? Math.min(...stamps), stop: wholeHooks[id]?.stop ?? Math.max(...stamps) }]
    }),
  )
  const journal = journalText
    .split('\n')
    .filter(Boolean)
    .filter((l) => {
      const row = JSON.parse(l)
      if (row.type === 'launched') return true
      const when = times[row.agentId]
      if (!when) return false
      return row.type === 'started' ? when.start <= t : when.stop <= t
    })
    .join('\n')
  const agents = Object.fromEntries(
    ids.map((id) => {
      const text = (transcripts[id] ?? '')
        .split('\n')
        .filter(Boolean)
        .filter((l) => {
          const at = Date.parse(JSON.parse(l).timestamp)
          return Number.isFinite(at) && at <= t
        })
        .join('\n')
      return [id, { model: models[id] ?? null, facts: readReplies(text) }]
    }),
  )
  return { id: 'wf_5a9bbcc2-452', journal, agents, hooks: hookTimes(t), stops: [], wake: wakeUpTo(t), sessionEndedAt: null, now: t }
}

test('at 40 moments over the fixture, a cut of the whole run equals a build from the inputs as they stood', () => {
  const whole = buildRun(wholeInput())
  const first = wholeHooks.a1?.start ?? 0
  const a3stop = wholeHooks.a3?.stop ?? 0
  // a8's reply a8-m3 is written on lines at ...236.221, ...242.218 and ...243.890.
  const streaming = 1795341239000
  const moments = [first - 2000, first, a3stop - 1, a3stop, a3stop + 1000, streaming, first + 30 * RUN_SLICE_MS, wakeAt, wakeAt + 20_000]
  const span = wakeAt - first
  for (let i = 1; moments.length < 40; i++) moments.push(first + Math.round((span * i) / 35))
  assert.equal(new Set(moments).size, 40)
  for (const t of moments) {
    const cut = cutRun(whole, t)
    const built = buildRun(asStoodAt(t))
    assert.deepEqual({ ...cut, asOf: 0 }, { ...built, asOf: 0 }, `at ${t - first} ms`)
  }
  // The moments do reach the states that matter.
  assert.ok(agentOf(cutRun(whole, a3stop + 1000), 'a3').state === 'returned')
  assert.ok(agentOf(cutRun(whole, streaming), 'a8').state === 'running')
  assert.equal(cutRun(whole, wakeAt - 1).state, 'running')
  assert.equal(cutRun(whole, first - 2000).agents.length, 0)
})
