import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildRun, cutRun, readReplies, RUN_SLICE_MS, type RunInput } from '../src/run.ts'
import { summary } from '../src/runs.ts'
import type { Run, RunAgent, RunOutcome, RunStop } from '../src/types.ts'
import { at, prepare, replayEnd, taskOf, type Moment } from '../../web/src/run/model.ts'
import { needs, raisedBy, readout, sayCost, sayDone, sayNow, sayTask, toLookAt, usual } from '../../web/src/run/say.ts'
import { tables } from '../../web/src/run/tables.ts'
import { clock } from '../../web/src/time.ts'
import { duration, spell, tokenCount } from '../../web/src/words.ts'

// Made-up runs, in the Run's own shape. Every agent's time is in seconds after T0, and the first
// agent starts at T0, so a slice's number counts from there.

const T0 = Date.UTC(2026, 10, 22, 14, 0, 0)
const sec = (s: number): number => T0 + s * 1000

interface Spec {
  id?: string
  label?: string
  phase?: string
  start: number | null
  end?: number | null
  state?: RunAgent['state']
  outcome?: RunOutcome
  // null: no billing of it is known.
  tokens?: number | null
  asks?: number
  wants?: number
  held?: RunAgent['held']
  fails?: number
  of?: number
  what?: RunAgent['what']
}

let ids = 0
function agent(s: Spec): RunAgent {
  const start = s.start === null ? null : sec(s.start)
  const end = s.end == null ? null : sec(s.end)
  const state = s.state ?? (end === null ? 'running' : 'returned')
  const known = s.tokens !== null
  const amount = s.tokens ?? 1000
  // Billed in one slice: the last whole one before its end, or the one it started in.
  const k = end !== null ? Math.max(0, Math.floor((end - T0) / RUN_SLICE_MS) - 1) : start !== null ? Math.floor((start - T0) / RUN_SLICE_MS) : 0
  const back = state === 'returned'
  return {
    id: s.id ?? `x${++ids}`,
    label: s.label ?? '',
    phase: s.phase ?? '',
    model: 'opus',
    start,
    end: state === 'running' ? null : end,
    state,
    seenAt: state === 'running' ? null : end,
    outcome: back ? (s.held ? 'blocked' : (s.outcome ?? 'done')) : null,
    fails: back ? (s.fails ?? null) : null,
    of: back ? (s.of ?? null) : null,
    what: back ? (s.what ?? null) : null,
    asks: back ? (s.asks ?? 0) : 0,
    wants: back ? (s.wants ?? 0) : 0,
    held: back ? (s.held ?? null) : null,
    usageKnown: known,
    tokens: { input: known ? amount : 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    burn: known ? [[k, amount, 0, 0, 0]] : [],
    hook: { start, stop: state === 'running' ? null : end },
    vendor: 'claude',
    effort: null,
    attempt: 1,
    denials: null,
    task: null,
    group: null,
    unended: false,
  }
}

interface RunSpec {
  // The wake: its status and when, in seconds.
  ended?: { status: NonNullable<Run['status']>; at: number }
  sessionEndedAt?: number
  stops?: RunStop[]
}

function makeRun(specs: Spec[], o: RunSpec = {}): Run {
  const agents = specs.map(agent)
  const times = agents.flatMap((a) => [a.start, a.end]).filter((v): v is number => v !== null)
  const endedAt = o.ended ? sec(o.ended.at) : null
  return {
    id: 'wf_test',
    source: 'workflow',
    openedAt: null,
    how: null,
    endedWhy: null,
    name: o.ended ? 'test' : null,
    nameAt: endedAt,
    state: o.ended ? 'ended' : 'running',
    status: o.ended?.status ?? null,
    unconfirmedWhy: null,
    startedAt: times.length ? Math.min(...times) : null,
    endedAt,
    lastWordAt: times.length ? Math.max(...times) : null,
    asOf: Math.max(endedAt ?? 0, ...times),
    slice: RUN_SLICE_MS,
    timesFrom: 'hooks',
    sessionEndedAt: o.sessionEndedAt === undefined ? null : sec(o.sessionEndedAt),
    stops: o.stops ?? [],
    agents,
  }
}

const moment = (run: Run, t: number): Moment => at(prepare(run), sec(t))
const T1 = '▸ sdd-task'
const T2 = '▸ sdd-task #2'
const T3 = '▸ sdd-task #3'
const T4 = '▸ sdd-task #4'

// Every piece of text the words give at a moment, for the rules that hold over all of them.
function everything(m: Moment): string[] {
  const cost = sayCost(m)
  return [
    ...needs(m).map((w) => w.text),
    ...raisedBy(m).map((r) => r.text),
    ...toLookAt(m).items,
    ...sayNow(m),
    ...sayDone(m),
    ...m.chapters.flatMap((c) => sayTask(m, c.k)),
    cost.figure,
    cost.line,
    cost.detail,
    ...m.agents.flatMap((a) => {
      const r = readout(m, a)
      return r ? [...r.parts, ...(r.tokens ?? []).map((x) => `${x.label} ${x.value}`)] : []
    }),
  ]
}

// The helpers

test('durations and counts are said one way', () => {
  assert.equal(duration(0), '0s')
  assert.equal(duration(40_000), '40s')
  assert.equal(duration(245_000), '4m 05s')
  assert.equal(duration(31 * 60_000 + 20_000), '31m')
  assert.equal(duration(70 * 60_000), '1h 10m')
  assert.equal(duration(3 * 3_600_000), '3h')
  assert.equal(duration(-5), '0s')
  assert.equal(duration(47 * 3_600_000), '47h')
  assert.equal(duration(77 * 3_600_000), '3d 5h')
  assert.equal(duration(72 * 3_600_000), '3d')
  assert.equal(duration(1797 * 3_600_000), '74d')
  assert.equal(spell(0), 'no')
  assert.equal(spell(2), 'two')
  assert.equal(spell(12), 'twelve')
  assert.equal(spell(13), '13')
})

// prepare and at

test('a session that ends inside the last billing slice replays through that slice', () => {
  const run = makeRun([{ start: 0, end: 5 }], { sessionEndedAt: 8 })
  const whole = cutRun(run, sec(15))
  assert.equal(whole.state, 'unconfirmed')
  assert.deepEqual(at(prepare(whole), replayEnd(whole)).agents, prepare(whole).agents)
})

test('a seat is its label without a round, -pre, -impl or task suffix, and its side comes from the label then the phase', () => {
  const p = prepare(
    makeRun([
      { label: 'implementer', phase: T1, start: 0, end: 10 },
      { label: 'verify-head-impl', phase: T1, start: 11, end: 12 },
      { label: 'gate-0', phase: T1, start: 13, end: 14 },
      { label: 'fixer-r2', phase: T1, start: 15, end: 16 },
      { label: 'fixer-pre', phase: T1, start: 17, end: 18 },
      { label: 'verify-head-t4', phase: 'Wave', start: 19, end: 20 },
      { label: 'odd', phase: 'Wave', start: 21, end: 22 },
      { label: 'odd', phase: 'Review', start: 23, end: 24 },
      { label: '', phase: '', start: 25, end: 26 },
    ]),
  )
  assert.deepEqual(
    p.agents.map((a) => [a.seat, a.round, a.side]),
    [
      ['implementer', 0, 'make'],
      ['verify-head', 0, 'check'],
      ['gate', 0, 'check'],
      ['fixer', 2, 'make'],
      ['fixer', 'pre', 'make'],
      ['verify-head', 0, 'check'],
      ['odd', 0, 'check'],
      ['odd', 0, 'check'],
      ['agent', 0, 'unknown'],
    ],
  )
})

test('a task\'s end is observed when the next chapter has begun or the run ended, whatever its agents returned', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, outcome: 'concerns' },
      { label: 'gate-0', phase: T1, start: 110, end: 150, outcome: 'pass' },
      { label: 'implementer', phase: T2, start: 200, end: 300 },
      { label: 'gate-0', phase: T2, start: 310, end: 350, outcome: 'pass' },
    ],
    { ended: { status: 'completed', at: 360 } },
  )
  assert.equal(taskOf(moment(run, 160), 0).ending, 'under way')
  assert.equal(taskOf(moment(run, 200), 0).ending, 'clean')
  assert.equal(taskOf(moment(run, 355), 1).ending, 'under way')
  assert.equal(taskOf(moment(run, 360), 1).ending, 'clean')
})

// needs

test('needs: the run part\'s warm line is only a run killed or failed', () => {
  const agents = [{ label: 'implementer', phase: T1, start: 0, end: 100 }]
  const killed = needs(moment(makeRun(agents, { ended: { status: 'killed', at: 120 } }), 130))
  assert.deepEqual(killed, [{ text: 'The run was killed.', since: sec(120) }])
  const failed = needs(moment(makeRun(agents, { ended: { status: 'failed', at: 120 } }), 130))
  assert.deepEqual(failed, [{ text: 'The run failed.', since: sec(120) }])
  assert.deepEqual(needs(moment(makeRun(agents, { ended: { status: 'completed', at: 120 } }), 130)), [])
  assert.deepEqual(needs(moment(makeRun(agents), 110)), [])
  // Before the wake came, a run that was killed is not yet known to be.
  assert.deepEqual(needs(moment(makeRun(agents, { ended: { status: 'killed', at: 120 } }), 110)), [])
})

// raisedBy

test('raisedBy: a line for each need still open, oldest first, naming the seat and its task', () => {
  const run = makeRun(
    [
      { id: 'i', label: 'implementer', phase: T3, start: 0, end: 40 },
      { id: 'v', label: 'verify-head-impl', phase: T3, start: 45, end: null },
      { id: 'r', label: 'review', phase: T3, start: 45, end: null },
    ],
    {
      stops: [
        { at: sec(30), until: sec(35), kind: 'question', agentId: 'i' },
        { at: sec(80), until: null, kind: 'question', agentId: 'r' },
        { at: sec(70), until: null, kind: 'permission', agentId: 'v' },
      ],
    },
  )
  assert.deepEqual(raisedBy(moment(run, 100)), [
    { agentId: 'v', text: 'Raised by the verify head of task 3, in the run below.' },
    { agentId: 'r', text: 'Raised by the review of task 3, in the run below.' },
  ])
  // A need cleared after the moment was still open at it.
  assert.deepEqual(
    raisedBy(moment(run, 32)).map((r) => r.agentId),
    ['i'],
  )
  assert.deepEqual(raisedBy(moment(run, 36)), [])
})

// toLookAt

const lookRun = makeRun(
  [
    { label: 'implementer', phase: T1, start: 0, end: 100 },
    { label: 'implementer', phase: T2, start: 200, end: 300, asks: 2 },
    { label: 'review', phase: T3, start: 380, end: 390, outcome: 'fail' },
    { label: 'fixer-r1', phase: T3, start: 400, end: 500, held: 'blocked' },
    { label: 'fixer-r2', phase: T3, start: 510, end: 550, held: 'needs context' },
    { label: 'gate-0', phase: T4, start: 600, end: 620, state: 'failed' },
    { label: 'gate-1', phase: T4, start: 630, end: 640, state: 'failed' },
    { label: 'verify-head-impl', phase: T4, start: 650, end: 660, state: 'lost' },
    { label: 'ruler', phase: T4, start: 670, end: 700, wants: 1 },
  ],
  { ended: { status: 'completed', at: 800 } },
)

test('toLookAt: each kind of record has its line, oldest first, and a no is not one of them', () => {
  const m = moment(lookRun, 900)
  const look = toLookAt(m)
  assert.deepEqual(look.items, [
    'The implementer of task 2 returned two questions.',
    'The fixer of task 3 stopped, blocked.',
    'The fixer of task 3 stopped, needing context.',
    'Two agents failed.',
    'One agent never reported a result.',
    'The ruler of task 4 marked one thing for you.',
  ])
  // Counted as the list line counts it: one for each agent and each thing it holds.
  assert.equal(look.count, 7)
  assert.equal(look.count, summary(m.run).toLookAt)
  assert.ok(!look.items.some((s) => /review|said no/.test(s)))
})

test('toLookAt: one failed agent, two lost, and nothing known before it was', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, state: 'failed' },
      { label: 'review', phase: T1, start: 110, end: 120, state: 'lost' },
      { label: 'gate-0', phase: T1, start: 110, end: 130, state: 'lost' },
    ],
    { ended: { status: 'completed', at: 140 } },
  )
  assert.deepEqual(toLookAt(moment(run, 150)).items, ['One agent failed.', 'Two agents never reported a result.'])
  assert.deepEqual(toLookAt(moment(run, 50)), { count: 0, items: [] })
})

test('a question returned and a reviewer\'s answer in the same run still reads as two questions, and is not warm', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, asks: 2, outcome: 'concerns' },
      { label: 'review', phase: T1, start: 110, end: 200, outcome: 'pass' },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const m = moment(run, 220)
  assert.deepEqual(toLookAt(m).items, ['The implementer of task 1 returned two questions.'])
  assert.deepEqual(needs(m), [])
})

// sayNow

test('sayNow: the task and step, then the longest-running seat, with no earlier seat to compare on a first step', () => {
  const run = makeRun([
    { label: 'implementer', phase: T1, start: 0, end: 120, outcome: 'concerns' },
    { label: 'verify-head-impl', phase: T1, start: 120, end: 124 },
    { label: 'review', phase: T1, start: 125, end: null },
    { label: 'gate-0', phase: T1, start: 125, end: null },
  ])
  assert.deepEqual(sayNow(moment(run, 200)), ['Task 1 is built. Two are checking it at once.', 'The review has run 1m 15s and used 1.0k tokens.'])
  // The task's own account counts the checks still at work, not the one that is done.
  assert.deepEqual(sayTask(moment(run, 200), 0), ['Task 1. Built in 2m on 1.0k tokens. Two are checking it at once.'])
  const building = makeRun([{ label: 'implementer', phase: T1, start: 0, end: null }])
  assert.deepEqual(sayNow(moment(building, 60)), ['Task 1 is being built.', 'The implementer has run 1m and used 1.0k tokens.'])
})

test('sayNow: the same seat earlier in this run is what usual means', () => {
  const run = makeRun([
    { label: 'implementer', phase: T1, start: 0, end: 100 },
    { label: 'review', phase: T1, start: 110, end: 200, outcome: 'pass' },
    { label: 'implementer', phase: T2, start: 300, end: 400 },
    { label: 'review', phase: T2, start: 410, end: 530, outcome: 'pass' },
    { label: 'implementer', phase: T3, start: 600, end: 700 },
    { label: 'review', phase: T3, start: 710, end: null },
  ])
  assert.deepEqual(sayNow(moment(run, 900)), ['Task 3 is built. The review is checking it.', 'The review has run 3m 10s and used 1.0k tokens. No review before it in this run took longer than 2m.'])
  assert.equal(sayNow(moment(run, 760))[1], 'The review has run 50s and used 1.0k tokens. The two before it took 1m 30s to 2m.')
  assert.deepEqual(usual(moment(run, 760)), [{ agentId: run.agents[5]?.id, at: sec(710 + 120) }])
  assert.deepEqual(usual(moment(run, 900)), [])
})

test('sayNow: a fix round is counted from the rounds seen, and a no before it is said as order', () => {
  const run = makeRun([
    { label: 'implementer', phase: T1, start: 0, end: 100 },
    { label: 'review', phase: T1, start: 110, end: 200, outcome: 'fail' },
    { label: 'fixer-r5', phase: T1, start: 210, end: null },
  ])
  assert.equal(sayNow(moment(run, 260))[0], 'Task 1, fix round one. The review said no; a fixer is on it.')
})

test('sayNow: nothing billed for five minutes is said as a fact', () => {
  const run = makeRun([{ label: 'implementer', phase: T1, start: 0, end: null }])
  assert.deepEqual(sayNow(moment(run, 400)), ['Task 1 is being built.', 'The implementer has run 6m 40s and used 1.0k tokens.', 'Nothing billed has been seen for 6m 30s.'])
  assert.equal(sayNow(moment(run, 200)).length, 2)
})

test('sayNow: a run with no agent, and an agent whose tokens are not recorded', () => {
  assert.deepEqual(sayNow(at(prepare(makeRun([])), sec(10))), ['The run has been launched.', 'No agent has started.'])
  const run = makeRun([{ label: 'implementer', phase: T1, start: 0, end: null, tokens: null }])
  const said = sayNow(moment(run, 60))
  assert.equal(said[1], 'The implementer has run 1m; its tokens are not recorded.')
  assert.ok(!said.join(' ').includes('0 tokens'))
})

test('sayNow: a run whose end was not reported says since when, and what had not returned', () => {
  const run = makeRun([{ label: 'implementer', phase: T1, start: 0, end: null }])
  assert.deepEqual(sayNow(moment(run, 10 + 70 * 60)), ['No word of this run for 1h 10m.', 'Its end was not reported.', 'The implementer of task 1 had not returned when the record stops.'])
  const closed = makeRun([{ label: 'implementer', phase: T1, start: 0, end: null }], { sessionEndedAt: 60 })
  assert.deepEqual(sayNow(moment(closed, 100)), [`Its session ended at ${clock(sec(60))}.`, "The run's end was not reported.", 'The implementer of task 1 had not returned when the record stops.'])
  assert.deepEqual(usual(moment(closed, 100)), [])
})

test('a run that stopped for hours and wrote again reads as running again', () => {
  const run = makeRun([
    { label: 'implementer', start: 0, end: 100 },
    { label: 'writer', start: 3 * 3600, end: null },
  ])
  assert.deepEqual(sayNow(moment(run, 2 * 3600)), ['No word of this run for 1h 58m.', 'Its end was not reported.'])
  const again = sayNow(moment(run, 3 * 3600 + 60))
  assert.deepEqual(again, ['One at work.', 'The writer has run 1m and used 1.0k tokens.'])
})

test('a run whose status is completed ended, and is never said to have gone well', () => {
  const run = makeRun([{ label: 'implementer', phase: T1, start: 0, end: 100 }], { ended: { status: 'completed', at: 110 } })
  const m = moment(run, 120)
  assert.deepEqual(sayNow(m), ['The run ended.'])
  for (const s of everything(m)) assert.doesNotMatch(s, /succe|went well|went fine|\bok\b/i)
})

// sayDone and sayTask

test('sayDone: one fixer labelled -r5 is one fix round', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100 },
      { label: 'review', phase: T1, start: 110, end: 200, outcome: 'fail' },
      { label: 'fixer-r5', phase: T1, start: 210, end: 300 },
      { label: 're-review-r5', phase: T1, start: 310, end: 400, outcome: 'pass' },
    ],
    { ended: { status: 'completed', at: 410 } },
  )
  const m = moment(run, 420)
  assert.deepEqual(taskOf(m, 0).rounds, [5])
  assert.equal(sayDone(m)[0], 'One task in 6m 50s. One needed one fix round. 4.0k tokens: 2.0k tokens making, 2.0k tokens checking.')
  assert.deepEqual(sayTask(m, 0), ['Task 1. Built in 1m 40s on 1.0k tokens. One checked it; the review said no.', 'Fix round one took 1m 30s on 1.0k tokens.', 'Ended after 6m 40s on 4.0k tokens.'])
})

test('sayDone: a task whose last gate said no with no fix round ended on a no', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, outcome: 'concerns' },
      { label: 'review', phase: T1, start: 110, end: 200, outcome: 'pass' },
      { label: 'gate-0', phase: T1, start: 110, end: 150, outcome: 'fail' },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const m = moment(run, 220)
  assert.equal(taskOf(m, 0).clean, false)
  assert.match(sayDone(m)[0] ?? '', /^One task in 3m 30s\. One ended on a no\./)
})

test('sayDone: a gate that said yes and a last seat that is a ruler with no verdict is clean', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, outcome: 'concerns' },
      { label: 'gate-0', phase: T1, start: 110, end: 150, outcome: 'pass' },
      { label: 'ruler-review', phase: T1, start: 160, end: 200 },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const m = moment(run, 220)
  assert.equal(taskOf(m, 0).clean, true)
  assert.match(sayDone(m)[0] ?? '', /One needed no fix\./)
})

test('sayDone: a task in which no check said yes or no is not clean and ended with no verdict', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100 },
      { label: 'verify-head-impl', phase: T1, start: 105, end: 110 },
      { label: 'ruler-review', phase: T1, start: 160, end: 200 },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const m = moment(run, 220)
  assert.equal(taskOf(m, 0).clean, false)
  assert.match(sayDone(m)[0] ?? '', /One ended with no verdict\./)
  assert.equal(readout(m, m.agents[2]!)?.parts.includes('finished, no verdict recorded'), true)
})

test('sayCost: a run in which no task got a verdict leads with what it billed, not a share of building', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100 },
      { label: 'ruler-review', phase: T1, start: 160, end: 200 },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const cost = sayCost(moment(run, 220))
  assert.match(cost.figure, / tokens?$/)
  assert.equal(cost.line, 'and no check gave a verdict.')
  // While it runs there is no ending yet, so the share still leads.
  assert.match(sayCost(moment(run, 180)).figure, /%$/)
})

test('sayDone: a check seat that said no in half the tasks or more is named', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100 },
      { label: 'critic', phase: T1, start: 110, end: 150, outcome: 'fail' },
      { label: 'implementer', phase: T2, start: 200, end: 300 },
      { label: 'critic', phase: T2, start: 310, end: 350, outcome: 'fail' },
      { label: 'implementer', phase: T3, start: 400, end: 500 },
      { label: 'critic', phase: T3, start: 510, end: 550, outcome: 'pass' },
    ],
    { ended: { status: 'completed', at: 560 } },
  )
  const said = sayDone(moment(run, 570))
  assert.match(said[0] ?? '', /^Three tasks in 9m 20s\. One needed no fix and two ended on a no\./)
  assert.ok(said.includes('The critic said no in two of three tasks.'))
})

test('a run with no named seats and 70 agents that never reported', () => {
  const specs: Spec[] = Array.from({ length: 70 }, (_, i) => ({ start: i, end: 100 + i, state: 'lost', tokens: null }))
  const m = moment(makeRun(specs, { ended: { status: 'completed', at: 300 } }), 310)
  assert.equal(m.named, false)
  assert.deepEqual(sayDone(m), [
    '70 agents in 5m, as many as 70 at once. Tokens not recorded. This run did not name its seats, so nothing is sorted into making and checking.',
  ])
  assert.deepEqual(toLookAt(m), { count: 70, items: ['70 agents never reported a result.'] })
  const cost = sayCost(m)
  assert.equal(cost.figure, 'tokens not recorded')
  assert.equal(cost.line, 'for 70 agents, and no seat is named.')
  for (const s of everything(m)) assert.doesNotMatch(s, /\b0 tokens/)
})

test('a total over agents whose tokens are not recorded never says them as zero', () => {
  // Some recorded: the known figure, and how many are not recorded.
  const some = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100 },
      { label: 'review', phase: T1, start: 110, end: 200, outcome: 'pass', tokens: null },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const ms = moment(some, 220)
  assert.deepEqual(sayTask(ms, 0), ['Task 1. Built in 1m 40s on 1.0k tokens. One checked it; none said no.', 'Ended after 3m 20s on 1.0k tokens with one agent not recorded.'])
  assert.equal(sayDone(ms)[0], 'One task in 3m 30s. One needed no fix. 1.0k tokens with one agent not recorded: 1.0k tokens making, none recorded for checking.')
  assert.deepEqual(sayCost(ms), {
    figure: '100%',
    line: 'of the tokens went to building; nothing went round again.',
    detail: 'One task: one needed no fix. The tokens of one agent are not recorded and are left out.',
  })

  // None recorded: "tokens not recorded", never a figure.
  const none = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, tokens: null },
      { label: 'review', phase: T1, start: 110, end: 200, outcome: 'pass', tokens: null },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const mn = moment(none, 220)
  assert.deepEqual(sayTask(mn, 0), ['Task 1. Built in 1m 40s, tokens not recorded. One checked it; none said no.', 'Ended after 3m 20s; tokens not recorded.'])
  assert.equal(sayDone(mn)[0], 'One task in 3m 30s. One needed no fix. Tokens not recorded.')
  assert.deepEqual(sayCost(mn), { figure: 'tokens not recorded', line: 'for two agents.', detail: 'One task: one needed no fix.' })
  for (const s of everything(mn)) assert.doesNotMatch(s, /\b0 tokens|0%|Nothing has been billed|Nothing billed has been seen/)

  // A phase that is not a task, and a run with no named seats, some recorded.
  const phase = makeRun(
    [
      { label: 'writer', phase: 'Research', start: 0, end: 100 },
      { label: 'writer', phase: 'Research', start: 0, end: 100, tokens: null },
    ],
    { ended: { status: 'completed', at: 110 } },
  )
  assert.deepEqual(sayTask(moment(phase, 120), 0), ['Research. Two agents, 1.0k tokens with one agent not recorded, 1m 40s.'])
  const bare = makeRun([{ start: 0, end: 100 }, { start: 0, end: 100, tokens: null }], { ended: { status: 'completed', at: 110 } })
  const mb = moment(bare, 120)
  assert.equal(sayDone(mb)[0], 'Two agents in 1m 50s, as many as two at once. 1.0k tokens with one agent not recorded. This run did not name its seats, so nothing is sorted into making and checking.')
  assert.deepEqual(sayCost(mb), { figure: '1.0k tokens', line: 'with one agent not recorded, and no seat is named.', detail: 'Without labels the run cannot be divided into building, checking and rework.' })
})

test('a run with phases and no tasks', () => {
  const run = makeRun(
    [
      { label: 'writer', phase: 'Research', start: 0, end: 100 },
      { label: 'critic', phase: 'Review', start: 120, end: 200, outcome: 'pass' },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const m = moment(run, 220)
  assert.deepEqual(
    m.chapters.map((c) => [c.title, c.isTask]),
    [
      ['Research', false],
      ['Review', false],
    ],
  )
  assert.equal(m.taskRun, false)
  assert.deepEqual(sayTask(m, 0), ['Research. One agent, 1.0k tokens, 1m 40s.'])
  assert.equal(sayDone(m)[0], 'Two agents in 3m 30s. 2.0k tokens: 1.0k tokens making, 1.0k tokens checking.')
  assert.equal(sayCost(m).detail, 'Two phases, no fix rounds named.')
  assert.equal(sayNow(moment(run, 150))[0], 'Review. One at work.')
  // The critic is billed when its last slice closes, at 200 s.
  assert.deepEqual(sayTask(moment(run, 195), 1), ['Review. One agent, tokens not recorded, 1m 15s so far.'])
})

test('a run whose phases interleave has no chapters', () => {
  const run = makeRun([
    { label: 'writer', phase: 'A', start: 0, end: null },
    { label: 'critic', phase: 'B', start: 50, end: null },
  ])
  const m = moment(run, 100)
  assert.deepEqual(m.chapters, [])
  assert.deepEqual(sayNow(m), ['Two at work at once: one making, one checking.', 'The writer has run 1m 40s and used 1.0k tokens.'])
})

// sayCost

test('sayCost: rework is fix rounds after a check, and a fix before review is building, named apart', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100, tokens: 4000 },
      { label: 'fixer-pre', phase: T1, start: 101, end: 120, tokens: 1000 },
      { label: 'review', phase: T1, start: 130, end: 200, outcome: 'fail', tokens: 2000 },
      { label: 'fixer-r1', phase: T1, start: 210, end: 300, tokens: 2000 },
      { label: 're-review-r1', phase: T1, start: 310, end: 400, outcome: 'pass', tokens: 1000 },
    ],
    { ended: { status: 'completed', at: 410 } },
  )
  assert.deepEqual(sayCost(moment(run, 420)), {
    figure: '30%',
    line: 'of the tokens went to rework.',
    detail: 'One task: one went back once. Of the rework, 67% was the fixing and 33% was checking the fix. A fix made before review took 10% and is counted as building.',
  })
  const mid = sayCost(moment(run, 250))
  // The fixer's billing has not come yet, so nothing has gone round again so far.
  assert.equal(mid.figure, '71%')
  assert.equal(mid.line, 'of the tokens so far have gone to building; nothing has gone round again.')
  // The fixer at work has no billing yet: its tokens are not recorded and are said apart.
  assert.equal(mid.detail, 'One task begun; one under way. A fix made before review took 14% and is counted as building. The tokens of one agent are not recorded and are left out.')
})

// readout

test('readout: one agent in words, the four token counts apart, a no as said no and never failed', () => {
  const run = makeRun(
    [
      { label: 'implementer', phase: T1, start: 0, end: 100 },
      { label: 'review', phase: T1, start: 110, end: 200, outcome: 'fail', fails: 3, of: 5, what: 'cases' },
    ],
    { ended: { status: 'completed', at: 210 } },
  )
  const m = moment(run, 220)
  const r = readout(m, m.agents[1]!)
  assert.deepEqual(r, {
    title: 'review',
    parts: ['task 1', 'opus', 'began 1m 50s in, ran 1m 30s', '1.0k tokens', 'said no, three of five cases did not pass'],
    tokens: [
      { label: 'input', value: '1.0k tokens' },
      { label: 'output', value: '0 tokens' },
      { label: 'cache read', value: '0 tokens' },
      { label: 'cache write', value: '0 tokens' },
    ],
  })
  assert.equal(readout(moment(run, 50), m.agents[1]!), null)
})

// The rules over everything said

test('no em dash, no word of what will happen, numbers up to twelve in words, and failed only for what failed', () => {
  const runs: Array<[Run, number[]]> = [
    [lookRun, [150, 450, 900]],
    [makeRun([{ label: 'implementer', phase: T1, start: 0, end: null }]), [60, 400, 4300]],
    [makeRun([{ label: 'implementer', phase: T1, start: 0, end: 100 }, { label: 'review', phase: T1, start: 110, end: 200, outcome: 'fail' }, { label: 'fixer-r1', phase: T1, start: 210, end: null }]), [150, 250]],
  ]
  for (const [run, times] of runs) {
    for (const t of times) {
      const m = moment(run, t)
      const failed = m.agents.some((a) => a.state === 'failed') || m.run.status === 'failed'
      for (const s of everything(m)) {
        assert.ok(!s.includes(String.fromCharCode(0x2014)), s)
        assert.doesNotMatch(s, /\bwill\b|\bgoing to\b|\bexpect/i)
        assert.doesNotMatch(s, /(?<![Tt]ask )\b(?:[0-9]|1[0-2])\b(?!\.\d|:| ?(?:tokens?\b|%))/, s)
        if (!failed) assert.doesNotMatch(s, /failed/, s)
      }
    }
  }
})

// The fixture: run-w3, a real wave scrubbed.

const dir = new URL('./fixtures/run-w3/', import.meta.url)
const read = (name: string): string => readFileSync(new URL(name, dir), 'utf8')
interface HookRow {
  at: number
  event: { hook_event_name: string; agent_id?: string; prompt?: string; background_tasks?: Array<{ id: string; type: string; name?: string }> }
}
const hookRows: HookRow[] = JSON.parse(read('hooks.json')).events
const agentIds = Array.from({ length: 15 }, (_, i) => `a${i + 1}`)

function fixture(): Run {
  const hooks: RunInput['hooks'] = {}
  for (const r of hookRows) {
    if (!r.event.agent_id) continue
    const h = (hooks[r.event.agent_id] ??= {})
    if (r.event.hook_event_name === 'SubagentStart') h.start = r.at
    if (r.event.hook_event_name === 'SubagentStop') h.stop = r.at
  }
  const wake = hookRows.find((r) => r.event.hook_event_name === 'UserPromptSubmit' && r.event.prompt?.startsWith('<task-notification>'))
  const status = /<status>(.*?)<\/status>/.exec(wake?.event.prompt ?? '')?.[1] ?? ''
  return buildRun({
    id: 'wf_5a9bbcc2-452',
    journal: read('journal.jsonl'),
    agents: Object.fromEntries(agentIds.map((id) => [id, { model: JSON.parse(read(`agent-${id}.meta.json`)).model as string, facts: readReplies(read(`agent-${id}.jsonl`)) }])),
    hooks,
    stops: [],
    wake: wake ? { at: wake.at, status, name: 'sdd-wave' } : null,
    sessionEndedAt: null,
    now: (wake?.at ?? 0) + 60_000,
  })
}

const w3 = fixture()

test('the fixture, landed: two tasks, one clean and one after one fix round', () => {
  const m = at(prepare(w3), w3.asOf)
  assert.deepEqual(
    m.chapters.map((c) => c.title),
    ['Task 1', 'Task 2'],
  )
  assert.equal(m.taskRun, true)
  const span = duration((w3.endedAt ?? 0) - (w3.startedAt ?? 0))
  assert.match(sayDone(m)[0] ?? '', new RegExp(`^Two tasks in ${span}\\. One needed no fix and one needed one fix round\\. `))
  assert.equal(sayCost(m).line, 'of the tokens went to rework.')
  assert.match(sayCost(m).detail, /^Two tasks: one needed no fix, one went back once\. Of the rework, /)
  assert.deepEqual(needs(m), [])
  assert.deepEqual(toLookAt(m), { count: 0, items: [] })
  assert.deepEqual(sayNow(m), ['The run ended.'])
})

test('at 40 moments over the fixture, every function says the same of the whole run as of the run cut there, and only what the records held by then', () => {
  const first = w3.startedAt ?? 0
  const end = w3.endedAt ?? 0
  const stops = agentIds.flatMap((id) => {
    const a = w3.agents.find((x) => x.id === id)
    return a?.hook.stop ? [a.hook.stop - 1, a.hook.stop] : []
  })
  const moments = [first - 1000, first, end - 1, end, end + 30_000, ...stops.slice(0, 20)]
  for (let i = 1; moments.length < 40; i++) moments.push(first + Math.round(((end - first) * i) / 16) + 7)
  assert.equal(new Set(moments).size, 40)
  const all = (m: Moment) => ({
    needs: needs(m),
    raisedBy: raisedBy(m),
    toLookAt: toLookAt(m),
    sayNow: sayNow(m),
    sayDone: sayDone(m),
    sayTask: m.chapters.map((c) => sayTask(m, c.k)),
    sayCost: sayCost(m),
    readout: w3.agents.map((a) => readout(m, a)),
    usual: usual(m),
  })
  const whole = prepare(w3)
  for (const t of moments) {
    assert.deepEqual(all(at(whole, t)), all(at(prepare(cutRun(w3, t)), t)), `at ${t - first} ms`)
  }
  // The same moments against the whole run's records, counted here with no cut: an agent is spoken
  // of once it has started and not before, and its tokens are those of the slices closed by then.
  let spoken = 0
  let billed = 0
  for (const t of moments) {
    const m = at(whole, t)
    for (const a of w3.agents) {
      const r = readout(m, a)
      if (a.start === null || a.start > t) {
        assert.equal(r, null, `${a.label} at ${t - first} ms`)
        continue
      }
      const closed = a.burn.filter((b) => Math.min(end, first + (b[0] + 1) * RUN_SLICE_MS) <= t)
      const tokens = closed.reduce((n, b) => n + b[1] + b[2] + b[4], 0)
      assert.ok(r, `${a.label} at ${t - first} ms`)
      assert.ok(r.parts.includes(closed.length ? tokenCount(tokens) : 'tokens not recorded'), `${a.label} at ${t - first} ms: ${r.parts.join(', ')}`)
      assert.equal(r.tokens === null, closed.length === 0)
      spoken++
      if (closed.length && closed.length < a.burn.length) billed++
    }
  }
  // Some of them mid-reply, where the whole run's figure would be the wrong one.
  assert.ok(spoken > 200 && billed > 20, `${spoken} readouts, ${billed} mid-reply`)
  // The moments reach the states that matter.
  assert.match(sayNow(at(whole, first + 60_000))[0] ?? '', /^Task 1 is being built\./)
  assert.deepEqual(sayNow(at(whole, end)), ['The run ended.'])
})

// The tables under the section

test('tables: by kind, by seat and by model, shares of what is in scope, and a task scopes them', () => {
  const run = makeRun(
    [
      { id: 'i1', label: 'implementer', phase: T1, start: 0, end: 100, tokens: 6000 },
      { id: 'r1', label: 'review', phase: T1, start: 100, end: 150, outcome: 'fail', tokens: 1000 },
      { id: 'f1', label: 'fixer-r1', phase: T1, start: 150, end: 200, tokens: 2000 },
      { id: 'rr', label: 're-review-r1', phase: T1, start: 200, end: 250, outcome: 'pass', tokens: 1000 },
      { id: 'i2', label: 'implementer', phase: T2, start: 300, end: 400, tokens: 10_000 },
      { id: 'r2', label: 'review', phase: T2, start: 400, end: 450, outcome: 'pass', tokens: null },
    ],
    { ended: { status: 'completed', at: 460 } },
  )
  const m = moment(run, 470)
  const all = tables(m, null)
  assert.equal(all.scope, 'The run')
  assert.equal(all.agents, 6)
  assert.deepEqual(
    all.kinds.map((r) => [r.label, r.agents, r.tokens, r.share]),
    [
      ['Building', 2, '16k tokens', '80%'],
      ['Checking', 2, '1.0k tokens', '5%'],
      ['Fixing', 1, '2.0k tokens', '10%'],
      ['Checking the fix', 1, '1.0k tokens', '5%'],
    ],
  )
  // The largest first.
  assert.deepEqual(
    all.seats.map((r) => [r.label, r.agents, r.share]),
    [
      ['implementer', 2, '80%'],
      ['fixer', 1, '10%'],
      ['re review', 1, '5%'],
      ['review', 2, '5%'],
    ],
  )
  assert.ok(Math.abs(all.kinds.reduce((n, r) => n + r.part, 0) - 1) < 1e-9)
  // Every agent in the order it started, as its readout says it.
  assert.deepEqual(
    all.every.map((e) => e.agentId),
    ['i1', 'r1', 'f1', 'rr', 'i2', 'r2'],
  )
  assert.equal(all.every[1]!.line, readout(m, { id: 'r1' })!.parts.join(' · '))
  // Named by seat and round, as the tables name seats.
  assert.deepEqual(
    all.every.map((e) => e.title),
    ['implementer', 'review', 'fixer, round 1', 're review, round 1', 'implementer', 'review'],
  )
  // A task scopes them, and its shares are of the task.
  const two = tables(m, 1)
  assert.equal(two.scope, 'Task 2')
  assert.deepEqual(
    two.kinds.map((r) => [r.label, r.agents, r.tokens, r.share]),
    [
      ['Building', 1, '10k tokens', '100%'],
      // Not recorded is never said as zero.
      ['Checking', 1, 'not recorded', ''],
    ],
  )
  // Cut mid-run, only what had been billed by then.
  const mid = tables(moment(run, 120), null)
  assert.deepEqual(
    mid.every.map((e) => e.agentId),
    ['i1', 'r1'],
  )
})
