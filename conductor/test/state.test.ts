// The conductor's reducer, on plain values: no files, no process, no clock. Pull request and run
// fixtures have the shapes facts.test.ts and runs.test.ts use (a pull request as `gh pr list --json`
// gives it; a run as runsFor reads it from a run folder, cut from what scripts/probes/run-ends.mjs
// printed). Proofs for the conductor area of scripts/ci/sensitive.json once task 4 wires it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Checks, Standing } from '../src/checks.ts'
import type { PullRequest, PullRequests } from '../src/facts.ts'
import { known, notKnown } from '../src/known.ts'
import type { Known } from '../src/known.ts'
import { parseProgram } from '../src/program.ts'
import type { Program } from '../src/program.ts'
import type { Run } from '../src/runs.ts'
import { mayStart, queue, stateOf, unsettled } from '../src/state.ts'
import type { Facts, QueueItem, StateKind, StepState } from '../src/state.ts'

const program = (doc: unknown): Program => {
  const got = parseProgram(JSON.stringify(doc))
  return got.ok ? got.program : assert.fail(JSON.stringify(got.problems))
}

const pr = (number: number, head: string, over: Partial<PullRequest> = {}): PullRequest => ({
  number,
  state: 'OPEN',
  headRefName: head,
  baseRefName: 'main',
  mergedAt: null,
  url: `https://github.com/BirchDesignLab/mardiGras/pull/${number}`,
  ...over,
})
const merged = (number: number, head: string, over: Partial<PullRequest> = {}): PullRequest => pr(number, head, { state: 'MERGED', mergedAt: '2026-12-14T16:00:00Z', ...over })

const prList = (list: PullRequest[], truncated = false, complete: string[] = []): Known<PullRequests> => {
  const byBranch = new Map<string, PullRequest[]>()
  for (const p of [...list].sort((a, b) => b.number - a.number)) byBranch.set(p.headRefName, [...(byBranch.get(p.headRefName) ?? []), p])
  return known({ byBranch, truncated, complete: new Set(complete) })
}

const run = (runId: string, over: Partial<Run> = {}): Run => ({ runId, ended: known(true), how: known('returned'), what: known('complete'), asks: known([]), ownerAlive: known(false), next: known(null), stopPoint: known(null), ...over })
const live = (runId: string): Run => run(runId, { ended: known(false), how: known(null), what: known(null), asks: known([]), ownerAlive: known(true) })
const died = (runId: string): Run => run(runId, { ended: known(false), how: known(null), what: known(null), asks: known([]), ownerAlive: known(false) })
const asking = (runId: string, asks: string[]): Run => run(runId, { what: known('stopped'), asks: known(asks) })

type Given = { prs?: Known<PullRequests> | PullRequest[]; rulings?: Known<string[]> | string[]; done?: Known<string[]> | string[]; runs?: Record<string, Known<Run[]> | Run[]> }
const wrap = <T>(v: Known<T> | T): Known<T> => (typeof v === 'object' && v !== null && 'known' in v ? (v as Known<T>) : known(v as T))
function facts(g: Given = {}): Facts {
  const prs = g.prs === undefined ? prList([]) : Array.isArray(g.prs) ? prList(g.prs) : g.prs
  const runs = new Map<string, Known<Run[]>>()
  for (const [id, r] of Object.entries(g.runs ?? {})) runs.set(id, Array.isArray(r) ? known(r) : r)
  return { prs, rulings: wrap(g.rulings ?? []), done: wrap(g.done ?? []), runs }
}

const who = (i: QueueItem): string => (i.kind === 'ruling' ? i.ruling : i.step)
const at = (states: StepState[], id: string): StepState => states.find((s) => s.step === id) ?? assert.fail(`no state for ${id}`)
const kinds = (states: StepState[]): Record<string, StateKind> => Object.fromEntries(states.map((s) => [s.step, s.kind]))

// One of each kind, and a step to lean on.
const small = program({
  version: 1,
  name: 'small',
  repo: 'C:/git/r',
  base: 'main',
  atOnce: 2,
  steps: [
    { id: 'A', kind: 'wave', tasks: '1,2', branch: 'a', cap: 10, needs: [] },
    { id: 'B', kind: 'session', branch: 'b', needs: ['merged:A'] },
    { id: 'Y', kind: 'you', what: 'turn the key', needs: [] },
  ],
})

// ---------- one test per state ----------

test('done: a pull request merged into the base, whatever the runs say', () => {
  const s = at(stateOf(small, facts({ prs: [merged(7, 'a')], runs: { A: [live('en_x')] } })), 'A')
  assert.equal(s.kind, 'done')
  assert.deepEqual(s.kind === 'done' && [s.by, s.pr], ['merge', { number: 7, url: 'https://github.com/BirchDesignLab/mardiGras/pull/7' }])
})

test('done: a pull request merged somewhere else, or closed, is not a merge into the base', () => {
  assert.equal(at(stateOf(small, facts({ prs: [merged(7, 'a', { baseRefName: 'dev' })] })), 'A').kind, 'ready')
  assert.equal(at(stateOf(small, facts({ prs: [pr(7, 'a', { state: 'CLOSED' })] })), 'A').kind, 'ready')
})

test('done: a you step is done when the developer said so, and a wave is not done by being said', () => {
  const s = stateOf(small, facts({ done: ['Y', 'A'] }))
  assert.equal(at(s, 'Y').kind, 'done')
  assert.equal(at(s, 'Y').kind === 'done' && (at(s, 'Y') as { by: string }).by, 'said')
  assert.equal(at(s, 'A').kind, 'ready')
})

test('ready: a step whose needs hold and that nothing has started; a you step is ready for the developer', () => {
  const s = stateOf(small, facts())
  assert.equal(at(s, 'A').kind, 'ready')
  assert.equal((at(s, 'A') as { owner: string }).owner, 'conductor')
  assert.equal((at(s, 'Y') as { owner: string }).owner, 'developer')
})

test('waits: names each need that does not hold and on whom', () => {
  const p = program({
    version: 1,
    name: 'w',
    repo: 'r',
    base: 'main',
    steps: [
      { id: 'A', kind: 'wave', tasks: '1', branch: 'a', cap: 1, needs: [] },
      { id: 'Y', kind: 'you', needs: [] },
      { id: 'Z', kind: 'wave', tasks: '2', branch: 'z', cap: 1, needs: ['merged:A', 'done:Y', 'ruled:D-7'] },
    ],
  })
  const z = at(stateOf(p, facts({ prs: [pr(4, 'a')] })), 'Z')
  assert.equal(z.kind, 'waits')
  if (z.kind !== 'waits') return
  assert.deepEqual(
    z.blockers.map((b) => [b.on, b.need, b.step ?? b.ruling]),
    [
      ['merge', 'merged:A', 'A'],
      ['developer', 'done:Y', 'Y'],
      ['ruling', 'ruled:D-7', 'D-7'],
    ],
  )
  assert.deepEqual(z.blockers[0]?.pr, { number: 4, url: 'https://github.com/BirchDesignLab/mardiGras/pull/4' })
  assert.equal(z.blockers[1]?.pr, undefined)
  assert.match(z.reason, /A has pull request #4 open/)
  assert.match(z.reason, /has no pull request merged into main|has not been said done|has not been made/)
})

test('running: the newest run is live', () => {
  const s = at(stateOf(small, facts({ runs: { A: [live('en_new'), asking('en_old', ['q'])] } })), 'A')
  assert.equal(s.kind, 'running')
  assert.equal(s.kind === 'running' && s.runId, 'en_new')
})

test('running beats an open pull request', () => {
  assert.equal(at(stateOf(small, facts({ prs: [pr(3, 'a')], runs: { A: [live('en_new')] } })), 'A').kind, 'running')
})

test('stopped: the newest run returned stopped, with what it asks and its id', () => {
  const s = at(stateOf(small, facts({ runs: { A: [asking('en_q', ['which table?', 'drop it?'])] } })), 'A')
  assert.equal(s.kind, 'stopped')
  if (s.kind !== 'stopped') return
  assert.deepEqual([s.runId, s.how, s.asks, s.died], ['en_q', 'stopped', ['which table?', 'drop it?'], false])
  assert.match(s.reason, /en_q/)
  assert.match(s.reason, /2 questions/)
})

test('stopped: a run capped, broken or interrupted ended without finishing', () => {
  for (const how of ['capped', 'broke', 'interrupted', 'threw', 'unkept']) {
    const s = at(stateOf(small, facts({ runs: { A: [run('en_c', { how: known(how), what: known(null) })] } })), 'A')
    assert.equal(s.kind, 'stopped', how)
    assert.equal(s.kind === 'stopped' && s.how, how)
  }
  // Why the engine ended it says when to go on.
  const why = 'No room. Go on from this run after noon'
  assert.equal(at(stateOf(small, facts({ runs: { A: [run('en_c', { how: known('interrupted'), what: known(null), why })] } })), 'A').reason, `run en_c ended without finishing (interrupted): ${why}`)
})

test('stopped: a run not ended whose owner is dead died', () => {
  const s = at(stateOf(small, facts({ runs: { A: [died('en_d')] } })), 'A')
  assert.equal(s.kind, 'stopped')
  assert.deepEqual(s.kind === 'stopped' && [s.died, s.asks], [true, []])
})

test('stopped: only the newest run counts', () => {
  assert.equal(at(stateOf(small, facts({ runs: { A: [run('en_new'), asking('en_old', ['q'])] } })), 'A').kind, 'waits')
})

test('in review: an open pull request into the base, newest if several', () => {
  const s = at(stateOf(small, facts({ prs: [pr(5, 'a', { state: 'CLOSED' }), pr(9, 'a'), pr(8, 'a')] })), 'A')
  assert.equal(s.kind, 'in review')
  assert.deepEqual(s.kind === 'in review' && s.pr, { number: 9, url: 'https://github.com/BirchDesignLab/mardiGras/pull/9' })
})

test('in review: a pull request open into another branch is not the program\'s', () => {
  assert.equal(at(stateOf(small, facts({ prs: [pr(9, 'a', { baseRefName: 'dev' })] })), 'A').kind, 'ready')
})

test('in review beats a stopped run', () => {
  assert.equal(at(stateOf(small, facts({ prs: [pr(9, 'a')], runs: { A: [asking('en_q', ['q'])] } })), 'A').kind, 'in review')
})

test('a run that finished with no pull request waits on the developer to open one, and is not ready again', () => {
  const s = at(stateOf(small, facts({ runs: { A: [run('en_ok')] } })), 'A')
  assert.equal(s.kind, 'waits')
  assert.deepEqual(s.kind === 'waits' && s.blockers.map((b) => [b.on, b.runId]), [['pull-request', 'en_ok']])
  const p = stateOf(small, facts({ runs: { A: [run('en_ok')] } }))
  assert.deepEqual(mayStart(p, small).map((x) => x.id), [])
})

test('not known: the PR list is not known, for wave and session steps; a you step is unaffected', () => {
  const s = stateOf(small, facts({ prs: notKnown('gh could not be run') }))
  assert.deepEqual(kinds(s), { A: 'not known', B: 'not known', Y: 'ready' })
  const a = at(s, 'A')
  assert.match(a.reason, /gh could not be run/)
})

test('not known: the list is cut at its limit, and the branch was not asked for by name and shows no merge', () => {
  const cut = stateOf(small, facts({ prs: prList([pr(1, 'other')], true) }))
  assert.equal(at(cut, 'A').kind, 'not known')
  assert.match(at(cut, 'A').reason, /cut at its limit/)
  // The same list, whole: no pull request, so ready. A cut list that holds an open or a
  // closed one may have lost the merged one, or an open one; only a merge into the base settles it.
  assert.equal(at(stateOf(small, facts({ prs: prList([pr(1, 'other')], false) })), 'A').kind, 'ready')
  for (const held of [pr(1, 'a'), pr(1, 'a', { state: 'CLOSED' }), { ...merged(1, 'a'), baseRefName: 'next' }]) assert.equal(at(stateOf(small, facts({ prs: prList([held], true) })), 'A').kind, 'not known')
  assert.equal(at(stateOf(small, facts({ prs: prList([pr(1, 'a')], true, ['a']) })), 'A').kind, 'in review')
  assert.equal(at(stateOf(small, facts({ prs: prList([pr(1, 'a', { state: 'CLOSED' })], true, ['a']) })), 'A').kind, 'ready')
  assert.equal(at(stateOf(small, facts({ prs: prList([merged(1, 'a')], true) })), 'A').kind, 'done')
})

test('not known: the runs are not known, or a run\'s end, owner or outcome is not', () => {
  const bad: Known<Run[]>[] = [
    notKnown('the data folder is not there'),
    known([run('e1', { ended: notKnown('journal gone') })]),
    known([live('e2')].map((r) => ({ ...r, ownerAlive: notKnown('no pid') }))),
    known([run('e3', { how: notKnown('no way') })]),
    known([run('e4', { what: notKnown('no reader') })]),
    known([run('e5', { what: known(null) })]),
    known([run('e6', { what: known('mystery') })]),
    known([asking('e7', ['q']), ].map((r) => ({ ...r, asks: notKnown('no result.json') }))),
  ]
  for (const runs of bad) {
    const s = at(stateOf(small, facts({ runs: { A: runs } })), 'A')
    assert.equal(s.kind, 'not known', JSON.stringify(runs))
    // It may be running, so it holds a slot. e4 surely ended.
    assert.equal(s.kind === 'not known' && s.holdsSlot, !(runs.known && runs.value[0]?.runId === 'e4'), JSON.stringify(runs))
  }
})

test('not known: a merged pull request is done even if the runs are not known', () => {
  assert.equal(at(stateOf(small, facts({ prs: [merged(7, 'a')], runs: { A: notKnown('gone') } })), 'A').kind, 'done')
})

test('not known: rulings or the said-done list not known', () => {
  const p = program({
    version: 1,
    name: 'k',
    repo: 'r',
    base: 'main',
    steps: [
      { id: 'Y', kind: 'you', needs: [] },
      { id: 'R', kind: 'wave', tasks: '1', branch: 'r', cap: 1, needs: ['ruled:x'] },
      { id: 'D', kind: 'wave', tasks: '2', branch: 'd', cap: 1, needs: ['done:Y'] },
    ],
  })
  assert.deepEqual(kinds(stateOf(p, facts({ rulings: notKnown('no db') }))), { Y: 'ready', R: 'not known', D: 'waits' })
  assert.deepEqual(kinds(stateOf(p, facts({ done: notKnown('no db') }))), { Y: 'not known', R: 'waits', D: 'not known' })
})

// ---------- poisoning ----------

const chain = program({
  version: 1,
  name: 'chain',
  repo: 'r',
  base: 'main',
  atOnce: 3,
  steps: [
    { id: 'A', kind: 'wave', tasks: '1', branch: 'a', cap: 1, needs: [] },
    { id: 'B', kind: 'wave', tasks: '2', branch: 'b', cap: 1, needs: ['merged:A'] },
    { id: 'C', kind: 'wave', tasks: '3', branch: 'c', cap: 1, needs: ['merged:B'] },
    { id: 'D', kind: 'wave', tasks: '4', branch: 'd', cap: 1, needs: ['ruled:x', 'merged:C'] },
  ],
})

test('poison: a need whose merge state is not known makes the step not known, not waits', () => {
  // The list is cut and A is not in it: A's merge state is not known. B has a (closed) pull request
  // and was asked for by name, so its own facts are known and only its need on A poisons it.
  const s = stateOf(chain, facts({ prs: prList([pr(2, 'b', { state: 'CLOSED' })], true, ['b']) }))
  assert.deepEqual(kinds(s), { A: 'not known', B: 'not known', C: 'not known', D: 'not known' })
  assert.match(at(s, 'B').reason, /merged:A/)
  assert.equal(at(s, 'B').kind === 'not known' && (at(s, 'B') as { holdsSlot: boolean }).holdsSlot, false)
})

test('poison: a step needing a known-merged step is not poisoned by an unknown one further back', () => {
  // The list is cut, A is merged (in the list), B is not in it (unknown), C leans on B, D on C.
  const s = stateOf(chain, facts({ prs: prList([merged(1, 'a'), pr(9, 'c')], true, ['c']) }))
  assert.deepEqual(kinds(s), { A: 'done', B: 'not known', C: 'in review', D: 'not known' })
})

test('poison: not known wins over a need known not to hold', () => {
  // D has its own (closed) pull request and was asked for by name; ruled:x fails (known), merged:C is not known
  // (C is not in the cut list) -> not known, never waits.
  const s = stateOf(chain, facts({ prs: prList([merged(1, 'a'), merged(2, 'b'), pr(9, 'd', { state: 'CLOSED' })], true, ['d']), rulings: [] }))
  assert.equal(at(s, 'C').kind, 'not known')
  assert.equal(at(s, 'D').kind, 'not known')
  assert.match(at(s, 'D').reason, /merged:C/)
})

test('poison: a step needing a merge is not known when its own runs are not, only if it leans on its facts', () => {
  // B's runs are not known; C needs merged:B, which is a PR fact: C is waits, not poisoned by B's runs.
  const s = stateOf(chain, facts({ prs: [merged(1, 'a')], runs: { B: notKnown('gone') } }))
  assert.deepEqual(kinds(s), { A: 'done', B: 'not known', C: 'waits', D: 'waits' })
})

// ---------- the queue ----------

const full = program({
  version: 1,
  name: 'full',
  repo: 'r',
  base: 'main',
  atOnce: 5,
  steps: [
    { id: 'W1', kind: 'wave', tasks: '1', branch: 'w1', cap: 1, needs: [] },
    { id: 'Y1', kind: 'you', what: 'run the drill', needs: [] },
    { id: 'W2', kind: 'wave', tasks: '2', branch: 'w2', cap: 1, needs: [] },
    { id: 'W3', kind: 'wave', tasks: '3', branch: 'w3', cap: 1, needs: ['ruled:D-7'] },
    { id: 'W4', kind: 'wave', tasks: '4', branch: 'w4', cap: 1, needs: ['ruled:D-7', 'merged:W1'] },
    { id: 'W5', kind: 'wave', tasks: '5', branch: 'w5', cap: 1, needs: ['ruled:D-8'] },
    { id: 'W6', kind: 'wave', tasks: '6', branch: 'w6', cap: 1, needs: [] },
  ],
})

test('queue: one item of each kind, in a deterministic order, each with what it needs', () => {
  const f = facts({ prs: [pr(21, 'w1'), pr(20, 'w2')], runs: { W6: [asking('en_q', ['which?'])] } })
  const s = stateOf(full, f)
  assert.deepEqual(kinds(s), { W1: 'in review', Y1: 'ready', W2: 'in review', W3: 'waits', W4: 'waits', W5: 'waits', W6: 'stopped' })
  const q = queue(s, full)
  assert.deepEqual(
    q.map((i) => [i.kind, who(i)]),
    [
      ['merge', 'W1'],
      ['you', 'Y1'],
      ['merge', 'W2'],
      ['ruling', 'D-7'],
      ['ruling', 'D-8'],
      ['answer', 'W6'],
    ],
  )
  const merge = q[0]
  assert.deepEqual(merge?.kind === 'merge' && merge.pr, { number: 21, url: 'https://github.com/BirchDesignLab/mardiGras/pull/21' })
  assert.match(q[0]?.text ?? '', /pull\/21/)
  const rule = q[3]
  // W4 also needs merged:W1, which is open: it is not "ready but for the ruling", so only W3 counts for D-7.
  assert.deepEqual(rule?.kind === 'ruling' && rule.steps, ['W3'])
  const answer = q[5]
  assert.deepEqual(answer?.kind === 'answer' && [answer.runId, answer.asks], ['en_q', ['which?']])
})

test('queue: a ruling several steps are ready but for is one item with the steps in order', () => {
  const f = facts({ prs: [merged(1, 'w1')] })
  const q = queue(stateOf(full, f), full)
  const rule = q.find((i) => i.kind === 'ruling' && i.ruling === 'D-7')
  assert.deepEqual(rule?.kind === 'ruling' && rule.steps, ['W3', 'W4'])
})

test('a run that is complete after a wave that is not says that its work may not all be there, and no pull request is asked for as if it were', () => {
  const capped = run('en_w', { isWave: true, how: known('capped') })
  const of = (...runs: Run[]): string => at(stateOf(small, facts({ runs: { A: runs } })), 'A').reason
  assert.equal(of(run('en_b'), capped), 'run en_b finished, and the newest run of its wave did not come to complete: run en_w ended without finishing (capped). Not all of its work may be on branch a: see to that one first (npm run engine -- wait en_w)')
  assert.match(of(run('en_b'), run('en_w', { isWave: true })), /one is to be opened$/)
  assert.match(of(run('en_x', { isWave: true }), capped), /one is to be opened$/)
})

test('queue: a finished run with no pull request is an item to open one', () => {
  const q = queue(stateOf(small, facts({ runs: { A: [run('en_ok')] } })), small)
  assert.deepEqual(q.map((i) => [i.kind, who(i)]), [['pull-request', 'A'], ['you', 'Y']])
})

test('queue: steps that are ready for the conductor, running, done or not known are not in it', () => {
  const f = facts({ prs: [merged(1, 'a')], runs: { B: [live('en_b')] }, done: ['Y'] })
  assert.deepEqual(queue(stateOf(small, f), small), [])
  assert.deepEqual(queue(stateOf(small, facts()), small).map((i) => i.kind), ['you'])
  assert.deepEqual(queue(stateOf(small, facts({ prs: notKnown('x') })), small).map((i) => i.kind), ['you'])
})

test('queue: oldest first is the program order that respects needs, then merge before you, then pull request number', () => {
  const p = program({
    version: 1,
    name: 'o',
    repo: 'r',
    base: 'main',
    steps: [
      { id: 'late', kind: 'wave', tasks: '1', branch: 'late', cap: 1, needs: ['merged:early'] },
      { id: 'early', kind: 'wave', tasks: '2', branch: 'early', cap: 1, needs: [] },
      { id: 'Y', kind: 'you', needs: [] },
    ],
  })
  // early (PR 30) is merged, late (PR 10) is open: late's PR number is lower, but early comes first in the chain.
  const s = stateOf(p, facts({ prs: [pr(30, 'early'), pr(10, 'late')] }))
  assert.deepEqual(queue(s, p).map(who), ['early', 'late', 'Y'])
  const s2 = stateOf(p, facts({ prs: [merged(30, 'early'), pr(10, 'late')] }))
  assert.deepEqual(queue(s2, p).map(who), ['late', 'Y'])
  // Same and same order twice: deterministic.
  assert.deepEqual(queue(s2, p), queue(stateOf(p, facts({ prs: [merged(30, 'early'), pr(10, 'late')] })), p))
})

// ---------- what may start ----------

test('mayStart: the ready wave and session steps, never a you step', () => {
  const s = stateOf(small, facts())
  assert.deepEqual(mayStart(s, small).map((x) => x.id), ['A'])
})

test('mayStart: at most atOnce less the steps running, in order', () => {
  const p = program({
    version: 1,
    name: 'n',
    repo: 'r',
    base: 'main',
    atOnce: 2,
    steps: ['A', 'B', 'C', 'D'].map((id) => ({ id, kind: 'wave', tasks: '1', branch: id.toLowerCase(), cap: 1, needs: [] })),
  })
  assert.deepEqual(mayStart(stateOf(p, facts()), p).map((x) => x.id), ['A', 'B'])
  assert.deepEqual(mayStart(stateOf(p, facts({ runs: { A: [live('e1')] } })), p).map((x) => x.id), ['B'])
  assert.deepEqual(mayStart(stateOf(p, facts({ runs: { A: [live('e1')], C: [live('e2')] } })), p).map((x) => x.id), [])
  // Three running of an atOnce of two (somebody started one by hand): none, never a negative.
  assert.deepEqual(mayStart(stateOf(p, facts({ runs: { A: [live('e1')], B: [live('e2')], C: [live('e3')] } })), p).map((x) => x.id), [])
  // A step in review or stopped does not hold a slot.
  assert.deepEqual(mayStart(stateOf(p, facts({ prs: [pr(1, 'a')], runs: { B: [asking('e', ['q'])] } })), p).map((x) => x.id), ['C', 'D'])
})

test('mayStart: follows the order that respects needs, not a need that is not met', () => {
  const p = program({
    version: 1,
    name: 'n',
    repo: 'r',
    base: 'main',
    atOnce: 3,
    steps: [
      { id: 'B', kind: 'wave', tasks: '2', branch: 'b', cap: 1, needs: ['merged:A'] },
      { id: 'A', kind: 'wave', tasks: '1', branch: 'a', cap: 1, needs: [] },
      { id: 'C', kind: 'wave', tasks: '3', branch: 'c', cap: 1, needs: [] },
    ],
  })
  assert.deepEqual(mayStart(stateOf(p, facts()), p).map((x) => x.id), ['A', 'C'])
  assert.deepEqual(mayStart(stateOf(p, facts({ prs: [merged(1, 'a')] })), p).map((x) => x.id), ['B', 'C'])
})

test('mayStart: a not-known PR list starts nothing at all', () => {
  const p = program({
    version: 1,
    name: 'n',
    repo: 'r',
    base: 'main',
    atOnce: 4,
    steps: [
      { id: 'A', kind: 'wave', tasks: '1', branch: 'a', cap: 1, needs: [] },
      { id: 'S', kind: 'session', branch: 's', needs: [] },
      { id: 'Y', kind: 'you', needs: [] },
    ],
  })
  const s = stateOf(p, facts({ prs: notKnown('no network') }))
  assert.deepEqual(kinds(s), { A: 'not known', S: 'not known', Y: 'ready' })
  assert.deepEqual(mayStart(s, p), [])
})

test('mayStart: a step that may be running (its runs are not known) holds a slot', () => {
  const p = program({
    version: 1,
    name: 'n',
    repo: 'r',
    base: 'main',
    atOnce: 2,
    steps: ['A', 'B', 'C'].map((id) => ({ id, kind: 'wave', tasks: '1', branch: id.toLowerCase(), cap: 1, needs: [] })),
  })
  const s = stateOf(p, facts({ runs: { A: notKnown('gone') } }))
  assert.deepEqual(mayStart(s, p).map((x) => x.id), ['B'])
})

// ---------- a six-step program walked from nothing merged to everything merged ----------

const six = program({
  version: 1,
  name: 'six',
  repo: 'C:/git/r',
  base: 'main',
  atOnce: 2,
  steps: [
    { id: 'A', kind: 'wave', tasks: '1,2', branch: 'a', cap: 10, needs: [] },
    { id: 'B', kind: 'wave', tasks: '3', branch: 'b', cap: 10, needs: ['merged:A', 'ruled:R'] },
    { id: 'C', kind: 'you', what: 'run the drill', needs: ['merged:A'] },
    { id: 'D', kind: 'wave', tasks: '4', branch: 'd', cap: 10, needs: ['merged:B', 'done:C'] },
    { id: 'E', kind: 'session', what: 'by hand', branch: 'e', needs: [] },
    { id: 'F', kind: 'wave', tasks: '5', branch: 'f', cap: 10, needs: ['merged:D', 'merged:E'] },
  ],
})

type Stage = { name: string; given: Given; kinds: Record<string, StateKind>; start: string[]; queue: string[] }
const stages: Stage[] = [
  { name: 'nothing merged', given: {}, kinds: { A: 'ready', B: 'waits', C: 'waits', D: 'waits', E: 'ready', F: 'waits' }, start: ['A', 'E'], queue: [] },
  { name: 'A running, E ready', given: { runs: { A: [live('e1')] } }, kinds: { A: 'running', B: 'waits', C: 'waits', D: 'waits', E: 'ready', F: 'waits' }, start: ['E'], queue: [] },
  { name: 'A in review, E stopped', given: { prs: [pr(1, 'a')], runs: { E: [asking('e2', ['which key?'])] } }, kinds: { A: 'in review', B: 'waits', C: 'waits', D: 'waits', E: 'stopped', F: 'waits' }, start: [], queue: ['merge:A', 'answer:E'] },
  { name: 'A merged, E in review', given: { prs: [merged(1, 'a'), pr(2, 'e')] }, kinds: { A: 'done', B: 'waits', C: 'ready', D: 'waits', E: 'in review', F: 'waits' }, start: [], queue: ['ruling:R', 'you:C', 'merge:E'] },
  { name: 'ruled R, C said done, E merged', given: { prs: [merged(1, 'a'), merged(2, 'e')], rulings: ['R'], done: ['C'] }, kinds: { A: 'done', B: 'ready', C: 'done', D: 'waits', E: 'done', F: 'waits' }, start: ['B'], queue: [] },
  { name: 'B in review', given: { prs: [merged(1, 'a'), merged(2, 'e'), pr(3, 'b')], rulings: ['R'], done: ['C'] }, kinds: { A: 'done', B: 'in review', C: 'done', D: 'waits', E: 'done', F: 'waits' }, start: [], queue: ['merge:B'] },
  { name: 'B merged', given: { prs: [merged(1, 'a'), merged(2, 'e'), merged(3, 'b')], rulings: ['R'], done: ['C'] }, kinds: { A: 'done', B: 'done', C: 'done', D: 'ready', E: 'done', F: 'waits' }, start: ['D'], queue: [] },
  { name: 'D merged', given: { prs: [merged(1, 'a'), merged(2, 'e'), merged(3, 'b'), merged(4, 'd')], rulings: ['R'], done: ['C'] }, kinds: { A: 'done', B: 'done', C: 'done', D: 'done', E: 'done', F: 'ready' }, start: ['F'], queue: [] },
  { name: 'everything merged', given: { prs: [merged(1, 'a'), merged(2, 'e'), merged(3, 'b'), merged(4, 'd'), merged(5, 'f')], rulings: ['R'], done: ['C'] }, kinds: { A: 'done', B: 'done', C: 'done', D: 'done', E: 'done', F: 'done' }, start: [], queue: [] },
]

for (const stage of stages) {
  test(`six steps: ${stage.name}`, () => {
    const s = stateOf(six, facts(stage.given))
    assert.deepEqual(kinds(s), stage.kinds)
    assert.deepEqual(mayStart(s, six).map((x) => x.id), stage.start)
    assert.deepEqual(queue(s, six).map((i) => `${i.kind}:${who(i)}`), stage.queue)
  })
}

test('stateOf is pure: the same inputs give the same output and the inputs are not changed', () => {
  const f = facts({ prs: [merged(1, 'a'), pr(2, 'e')], runs: { E: [asking('e', ['q'])] }, rulings: ['R'] })
  const before = JSON.stringify({ six, runs: [...f.runs] })
  const one = stateOf(six, f)
  const two = stateOf(six, f)
  assert.deepEqual(one, two)
  assert.equal(JSON.stringify({ six, runs: [...f.runs] }), before)
  assert.deepEqual(queue(one, six), queue(two, six))
})

test('a run that ended at precondition never began: the step falls to the run before it, or to its needs', () => {
  const refused = run('en_new', { how: known('precondition'), what: known(null) })
  assert.equal(at(stateOf(small, facts({ runs: { A: [refused] } })), 'A').kind, 'ready', 'no other run: ready again')
  const before = at(stateOf(small, facts({ runs: { A: [refused, run('en_old', { how: known('capped'), what: known(null) })] } })), 'A')
  assert.equal(before.kind, 'stopped')
  assert.equal(before.kind === 'stopped' && before.runId, 'en_old')
  assert.equal(at(stateOf(small, facts({ runs: { A: [refused, live('en_old')] } })), 'A').kind, 'running')
  // A precondition run that is not the newest changes nothing.
  assert.equal(at(stateOf(small, facts({ runs: { A: [run('en_new2', { how: known('capped'), what: known(null) }), refused] } })), 'A').kind, 'stopped')
})

test('a truncated list: a branch asked for by name (complete) is known, one that was not stays not known', () => {
  const cut = (complete: string[]): Facts => facts({ prs: prList([pr(1, 'other')], true, complete) })
  assert.equal(at(stateOf(small, cut([])), 'A').kind, 'not known')
  assert.equal(at(stateOf(small, cut(['a'])), 'A').kind, 'ready')
})

test('a stopped state carries the run\'s next and stop point, and the queue item too', () => {
  const r = run('en_s', { what: known('stopped'), asks: known(['q']), next: known('answer'), stopPoint: known('reviewer') })
  const states = stateOf(small, facts({ runs: { A: [r] } }))
  const s = at(states, 'A')
  assert.deepEqual(s.kind === 'stopped' && [s.returned, s.how, s.next, s.stopPoint], [true, 'stopped', 'answer', 'reviewer'])
  const item = queue(states, small).find((i) => i.kind === 'answer')
  assert.deepEqual(item?.kind === 'answer' && [item.returned, item.how, item.next, item.stopPoint], [true, 'stopped', 'answer', 'reviewer'])
})

// ---------- a review that is not approved ----------

test('a review that wants a fresh one, or left findings, is stopped with its reason as why, and waits on the developer', () => {
  const why = 'the review reports that its artifact was not written: docs/reviews/lantern-signal.md'
  for (const next of ['fresh-review', 'adjudicate']) {
    const review = { why, args: 'same' as const, head: null }
    const states = stateOf(small, facts({ runs: { A: [run('en_1', { what: known('stopped'), next: known(next), review })] } }))
    const s = at(states, 'A')
    assert.equal(s.kind, 'stopped')
    assert.equal(s.reason, `run en_1 ended without finishing (stopped): not approved, ${why}`)
    const item = queue(states, small).find((i) => i.kind === 'answer')
    assert.ok(item?.kind === 'answer')
    assert.deepEqual([item.step, item.asks, item.review], ['A', [], review])
    assert.equal(item.text, `A: ${s.reason}`)
    assert.equal(at(states, 'B').kind, 'waits', 'what needs it is not freed')
  }
})

test('a review is not approved by its next, whatever else its run says', () => {
  for (const over of [{ what: known('complete') }, { what: known(null) }, { what: notKnown('torn') }, { asks: notKnown('its result is gone') }]) {
    const s = at(stateOf(small, facts({ runs: { A: [run('en_1', { next: known('fresh-review'), ...over })] } })), 'A')
    assert.deepEqual([s.kind, s.kind === 'stopped' && s.asks], ['stopped', []], JSON.stringify(over))
  }
  // Words given as a question are kept, as the reason.
  const s = at(stateOf(small, facts({ runs: { A: [run('en_1', { what: known('stopped'), next: known('fresh-review'), asks: known(['the artifact was not written']) })] } })), 'A')
  assert.match(s.reason, /: not approved, the artifact was not written$/)
})

test('a review an older engine called complete does not hide its open pull request: it is in review, and in the queue to merge', () => {
  // As runs.ts reads it: the run returned, and only what it came to is not known.
  const old = run('en_1', { what: notKnown('it is a review called complete by an engine that could not tell'), next: known('nothing'), isReview: true })
  const open = stateOf(small, facts({ prs: [pr(7, 'a')], runs: { A: [old] } }))
  assert.equal(at(open, 'A').kind, 'in review')
  assert.deepEqual(queue(open, small).filter((i) => i.kind === 'merge').map(who), ['A'])
  const none = at(stateOf(small, facts({ runs: { A: [old] } })), 'A')
  assert.equal(none.kind, 'not known')
  assert.match(none.reason, /could not tell/)
  // Every other run not known still comes before an open pull request: it may be running, or came to nothing said.
  const others: Known<Run[]>[] = [
    notKnown('locked'), known([run('en_1', { ended: notKnown('torn') })]), known([run('en_1', { ended: known(false), ownerAlive: notKnown('no pid') })]),
    known([run('en_1', { how: notKnown('torn') })]), known([run('en_1', { next: notKnown('torn') })]), known([run('en_1', { what: known(null) })]), known([run('en_1', { what: known('new') })]),
  ]
  for (const runs of others) assert.equal(at(stateOf(small, facts({ prs: [pr(7, 'a')], runs: { A: runs } })), 'A').kind, 'not known')
})

test('an open pull request says when its newest review is not approved, or not known to be', () => {
  const says = (over: Partial<Run>): string[] => {
    const states = stateOf(small, facts({ prs: [pr(7, 'a')], runs: { A: [run('en_1', over)] } }))
    const s = at(states, 'A')
    assert.equal(s.kind, 'in review')
    const plain = [`pull request #7 is open: ${pr(7, 'a').url}`, `merge pull request #7 for A: ${pr(7, 'a').url}`]
    const text = queue(states, small).find((i) => i.kind === 'merge')?.text ?? ''
    return [s.reason, text].map((t, i) => (t.startsWith(plain[i] as string) ? t.slice((plain[i] as string).length) : assert.fail(t)))
  }
  const review = { why: 'its artifact was not written', args: 'same' as const, head: null }
  const not = '; its newest review is not approved: its artifact was not written'
  for (const next of ['fresh-review', 'adjudicate']) assert.deepEqual(says({ what: known('stopped'), next: known(next), review }), [not, not])
  const unsure = '; whether its newest review approved it is not known'
  assert.deepEqual(says({ what: notKnown('old'), isReview: true }), [unsure, unsure])
  // A review that approved, and a run that is no review and stopped at a question.
  for (const over of [{ next: known('nothing'), isReview: true as const }, { what: known('stopped'), next: known('answer'), asks: known(['q']) }]) assert.deepEqual(says(over), ['', ''])
  // Any other run that returned, of which it is not known what it came to.
  const what = '; what its newest run came to is not known'
  assert.deepEqual(says({ what: notKnown('torn') }), [what, what])
})

test('what is left open beside a pull request is told apart from the words: a review that did not approve or did not finish, and a newest run that did not come to complete', () => {
  const is = (...runs: Run[]): string | null => unsettled(known(runs)).left
  const over = { isReview: true as const }
  const left = { next: known('adjudicate'), review: { why: '2 finding(s) left', args: 'same' as const, head: null } }
  assert.equal(is(run('en_1', { ...over, ...left })), 'its newest review is not approved: 2 finding(s) left')
  assert.equal(is(run('en_2'), run('en_1', { ...over, ...left })), 'its newest review is not approved: 2 finding(s) left', 'whatever run came after')
  assert.equal(is(run('en_1', { ...over, how: known('capped') })), 'its newest review did not finish (capped)')
  assert.equal(is({ ...died('en_1'), ...over }), 'its newest review did not finish (died)')
  assert.equal(is(asking('en_1', ['which?', 'and when?'])), 'its newest run en_1 ended without finishing (stopped), and asks: which? | and when?')
  assert.equal(is(run('en_1', { how: known('capped') })), 'its newest run en_1 ended without finishing (capped)')
  assert.equal(is(died('en_1')), 'its newest run en_1 died without finishing')
  // One that never began is no run of it.
  const none = [[], [run('en_1')], [run('en_2', { how: known('precondition') }), run('en_1')], [run('en_2', { ...over, next: known('nothing') }), run('en_1', { ...over, ...left })], [run('en_2'), asking('en_1', ['q'])], [live('en_1')]]
  for (const runs of none) assert.equal(is(...runs), null, JSON.stringify(runs))
  assert.deepEqual([unsettled(undefined), unsettled(notKnown('x'))], [{ left: null, unsure: null }, { left: null, unsure: null }])
})

test('what is not known of a review, or of a newest run, is said as that, and never as nothing left open', () => {
  const over = { isReview: true as const }
  const is = (...runs: Run[]) => unsettled(known(runs))
  const review = { left: null, unsure: 'whether its newest review approved it is not known' }
  assert.deepEqual(is(run('en_1', { ...over, what: notKnown('old') })), review)
  assert.deepEqual(is(run('en_1', { ...over, next: notKnown('old') })), review)
  assert.deepEqual(is(run('en_1', { ...over, how: notKnown('torn') })), review)
  assert.deepEqual(is(run('en_1', { ...over, ended: notKnown('torn') })), review)
  assert.deepEqual(is(run('en_2'), run('en_1', { ...over, what: notKnown('old') })), review, 'whatever run came after')
  assert.deepEqual(is(run('en_1', { what: notKnown('torn') })), { left: null, unsure: 'run en_1: what it came to is not known: torn' })
  assert.deepEqual(is(run('en_2', { what: notKnown('torn') }), run('en_1', over)), { left: null, unsure: 'run en_2: what it came to is not known: torn' })
  // What is known to be left open is not hidden by it.
  assert.deepEqual(is(asking('en_2', ['q']), run('en_1', { ...over, what: notKnown('old') })), { left: 'its newest run en_2 ended without finishing (stopped), and asks: q', unsure: review.unsure })
})

// What is said beside the merge that is asked for, or with none open beside the pull request that is.
const asked = (runs: Run[], open: boolean): string => {
  const states = stateOf(small, facts({ prs: open ? [pr(7, 'a')] : [], runs: { A: runs } }))
  const s = at(states, 'A')
  const item = queue(states, small).find((i) => i.kind === (open ? 'merge' : 'pull-request')) ?? assert.fail(s.reason)
  const plain = open ? `merge pull request #7 for A: ${pr(7, 'a').url}` : 'A: run en_9 finished and branch a has no open or merged pull request into main: one is to be opened'
  assert.ok(item.text.startsWith(plain), item.text)
  const said = item.text.slice(plain.length)
  assert.ok(s.reason.endsWith(said), 'the state says it too')
  return said
}
const review = (over: Partial<Run>): Run => run('en_1', { isReview: true, ...over })
const later = run('en_9')

test('a review that is not approved is said beside the merge whatever runs came after it, and beside the pull request to be opened', () => {
  const left = review({ what: known('stopped'), next: known('adjudicate'), review: { why: '2 finding(s) left', args: 'new', head: null } })
  const unwritten = review({ what: known('stopped'), next: known('fresh-review'), review: { why: 'its artifact was not written', args: 'same', head: null } })
  for (const open of [true, false]) {
    assert.equal(asked([later, left], open), '; a run came after a review that is not approved: 2 finding(s) left')
    assert.equal(asked([later, run('en_5'), unwritten], open), '; a run came after a review that is not approved: its artifact was not written')
    assert.equal(asked([later, review({ what: notKnown('old') })], open), '; a run came after a review, and whether that approved it is not known')
    assert.equal(asked([later, review({})], open), '; a run came after the review that approved it')
    // The newest review counts, and a run that never began does not.
    assert.equal(asked([run('en_9', { isReview: true }), left], open), '')
    assert.equal(asked([run('en_z', { how: known('precondition'), what: known(null) }), run('en_9', { isReview: true })], open), '')
    assert.equal(asked([later, review({ how: known('precondition'), what: known(null) }), run('en_5')], open), '')
  }
})

test('a review that did not finish is said beside the merge: stopped at a question, capped, ended by hand or died', () => {
  const ends: [Partial<Run>, string][] = [
    ...['fixer', 'reviewer', 'precondition', 'ruler', 're-review'].map((p): [Partial<Run>, string] => [{ what: known('stopped'), next: known('answer'), stopPoint: known(p), asks: known(['which?', 'why?']) }, `(stopped at ${p}), and asks: which? | why?`]),
    [{ what: known('parked'), next: known('answer') }, '(parked)'],
    [{ how: known('capped'), what: known(null) }, '(capped)'],
    [{ how: known('interrupted'), what: known(null) }, '(interrupted)'],
    [{ ended: known(false), how: known(null), what: known(null) }, '(died)'],
  ]
  for (const [over, words] of ends) {
    assert.equal(asked([review(over)], true), `; its newest review did not finish ${words}`)
    for (const open of [true, false]) assert.equal(asked([later, review(over)], open), `; a run came after a review that did not finish ${words}`)
  }
  // Not sure of its end, its owner or its outcome: that is not known, and never an approval.
  for (const over of [{ ended: notKnown('x') }, { ended: known(false), ownerAlive: notKnown('x') }, { how: notKnown('x') }, { next: notKnown('x') }, { what: known(null) }, { what: known('new') }]) {
    assert.equal(asked([later, review(over)], true), '; a run came after a review, and whether that approved it is not known', JSON.stringify(over))
  }
})

test('a newest run not known to have finished its work is said beside the merge, and the review before it too', () => {
  const torn = run('en_9', { what: notKnown('torn') })
  assert.equal(asked([torn], true), '; what its newest run came to is not known')
  assert.equal(asked([torn, review({ next: known('adjudicate') })], true), '; what its newest run came to is not known; a run came after a review that is not approved: it left findings to rule on')
})

test('a run that surely ended and is not known in what it came to holds no slot, and with no open pull request is in the queue to be looked at', () => {
  const one = program({ version: 1, name: 'one', repo: 'C:/git/r', base: 'main', atOnce: 1, steps: [{ id: 'A', kind: 'session', branch: 'a', needs: [] }, { id: 'free', kind: 'session', branch: 'free', needs: [] }, { id: 'after', kind: 'session', branch: 'after', needs: ['merged:A'] }] })
  for (const prs of [[], [pr(7, 'a', { state: 'CLOSED' })]]) {
    const states = stateOf(one, facts({ prs, runs: { A: [review({ what: notKnown('it cannot be told'), next: known('nothing') })] } }))
    assert.deepEqual(kinds(states), { A: 'not known', free: 'ready', after: 'waits' }, 'it is not approved, and frees nothing')
    assert.deepEqual(mayStart(states, one).map((s) => s.id), ['free'])
    assert.deepEqual(queue(states, one), [{ kind: 'look', step: 'A', runId: 'en_1', text: 'A: not known: run en_1: what it came to is not known: it cannot be told' }])
  }
  // One that may be running takes a place as before, and there is nothing to look at.
  const unsure = stateOf(one, facts({ runs: { A: [review({ ended: notKnown('torn') })] } }))
  assert.deepEqual([mayStart(unsure, one), queue(unsure, one)], [[], []])
})

test('a run that died names the earlier run that is complete, else one of which that is not known, and no other', () => {
  const before = (...earlier: Run[]): unknown => {
    const states = stateOf(small, facts({ runs: { A: [died('en_d'), ...earlier] } }))
    const [s, i] = [at(states, 'A'), queue(states, small).find((x) => x.kind === 'answer')]
    assert.ok(s.kind === 'stopped' && i?.kind === 'answer')
    assert.deepEqual(i.before, s.before)
    return s.before
  }
  const torn = run('en_t', { what: notKnown('torn') })
  assert.equal(before(), undefined)
  assert.equal(before(run('en_s', { what: known('stopped') }), died('en_c')), undefined)
  assert.deepEqual(before(torn, run('en_w')), { runId: 'en_w', complete: true })
  assert.deepEqual(before(run('en_s', { what: known('parked') }), torn), { runId: 'en_t', complete: false })
  // One that returned, and nobody read what it came to. One that did not return is known not to be complete.
  const none = run('en_n', { what: known(null) })
  assert.deepEqual(before(none), { runId: 'en_n', complete: false })
  assert.deepEqual(before(none, run('en_w')), { runId: 'en_w', complete: true })
  assert.equal(before(run('en_c', { how: known('capped'), what: known(null) })), undefined)
})

test('a wave whose launch reviews its branch: running while the review runs, stopped where it stops, and in review once its pull request is open', () => {
  const wave = run('en_w')
  const kindOf = (newest: Run, prs: PullRequest[] = []) => at(stateOf(small, facts({ prs, runs: { A: [newest, wave] } })), 'A').kind
  assert.equal(kindOf({ ...live('en_1'), isReview: true }), 'running')
  assert.equal(kindOf({ ...live('en_1'), isReview: true }, [pr(1, 'a')]), 'running', 'also with a pull request that is open already')
  assert.equal(kindOf({ ...died('en_1'), isReview: true }), 'stopped')
  assert.equal(kindOf(review({ what: known('stopped'), next: known('answer'), stopPoint: known('reviewer') })), 'stopped')
  assert.equal(kindOf(review({ what: known('stopped'), next: known('adjudicate') })), 'stopped')
  assert.equal(kindOf(review({})), 'waits', 'approved, with its pull request still to be opened')
  assert.equal(kindOf(review({}), [pr(1, 'a')]), 'in review')
})

test('a wave whose launch was to review its branch, with no review after it: that is said with the command, and the state is the same', () => {
  const wave = run('en_w', { toReview: 'engine -- review X' })
  const of = (runs: Run[]) => at(stateOf(small, facts({ runs: { A: runs } })), 'A')
  const words = 'run en_w is complete, and its branch a was not reviewed, so no pull request into main was opened. To have it reviewed and opened: engine -- review X'
  // A review that was refused never began, so the wave is the newest run that counts.
  for (const runs of [[wave], [run('en_1', { isReview: true, how: known('precondition'), what: known(null) }), wave]]) {
    const s = of(runs)
    assert.deepEqual([s.kind, s.reason, s.kind === 'waits' && s.blockers.map((b) => [b.on, b.runId, b.text])], ['waits', words, [['pull-request', 'en_w', words]]])
  }
  assert.match(of([review({}), wave]).reason, /^run en_1 finished and branch a has no open or merged pull request into main: one is to be opened$/)
  assert.equal(of([run('en_1', { toReview: 'x', what: known('stopped') })]).kind, 'stopped')
})

test('a stopped review is told from another stopped run, for the command it goes on with', () => {
  const stopped = { what: known('stopped'), next: known('answer'), stopPoint: known('reviewer'), asks: known(['q']) }
  const mark = (r: Run): unknown => {
    const i = queue(stateOf(small, facts({ runs: { A: [r] } })), small).find((x) => x.kind === 'answer')
    return i?.kind === 'answer' ? i.isReview : assert.fail('nothing to answer')
  }
  assert.equal(mark(review(stopped)), true)
  assert.equal(mark(run('en_1', stopped)), undefined)
})

// ---------- a pull request that cannot be merged ----------

const standing = (checks: Checks, conflicts: Standing['conflicts'] = 'no'): Standing => ({ head: 'c'.repeat(40), checks, conflicts })
const FAILED: Checks = { is: 'failed', running: false, failed: [{ name: 'Build', url: 'https://github.com/x/y/actions/runs/1/job/2' }] }
// Step A of `small` with pull request 1 open and this said of it.
const open1 = (s: Standing | undefined, runs: Run[] = [], prs: PullRequest[] = [pr(1, 'a')]) => {
  const states = stateOf(small, { ...facts({ prs, runs: { A: runs } }), ...(s ? { standings: new Map([[1, s]]) } : {}) })
  return { states, a: at(states, 'A'), items: queue(states, small).filter((i) => who(i) === 'A') }
}

test('whatever its checks came to, an open pull request is in review, and what other steps wait for is the merge', () => {
  const plain = open1(undefined)
  for (const s of [standing({ is: 'passed' }), standing({ is: 'running' }), standing({ is: 'none' }), standing({ is: 'not known', why: 'w' }), standing(FAILED), standing({ is: 'passed' }, 'yes')]) {
    const got = open1(s)
    assert.equal(got.a.kind, 'in review')
    assert.deepEqual(got.a.kind === 'in review' && got.a.standing, s)
    assert.deepEqual(got.states.filter((x) => x.step !== 'A'), plain.states.filter((x) => x.step !== 'A'))
    assert.deepEqual(mayStart(got.states, small), mayStart(plain.states, small))
  }
})

test('red takes the place of the merge when a check failed or there are conflicts, and names what is wrong', () => {
  const url = pr(1, 'a').url
  const words = (s: Standing) => open1(s).items.map((i) => [i.kind, i.text])
  assert.deepEqual(words(standing(FAILED)), [['red', `pull request #1 for A cannot be merged: ${url}; its checks failed: Build`]])
  assert.deepEqual(words(standing({ is: 'passed' }, 'yes')), [['red', `pull request #1 for A cannot be merged: ${url}; it has conflicts with main`]])
  assert.deepEqual(words(standing({ is: 'running' }, 'yes')).map(([kind]) => kind), ['red'])
  assert.match(open1(standing(FAILED)).a.reason, /; its checks failed: Build$/)
})

test('while the checks run nothing is asked for, and the step says that they run', () => {
  const got = open1(standing({ is: 'running' }))
  assert.deepEqual(got.items, [])
  assert.match(got.a.reason, /is open: .*; its checks still run$/)
})

test('passed, none and not known are a merge as before; the last two are said in its words', () => {
  const before = open1(undefined).items
  assert.deepEqual(open1(standing({ is: 'passed' })).items, before)
  const text = (s: Standing) => open1(s).items.map((i) => [i.kind, i.text.replace(before[0]?.text ?? '', '')])
  assert.deepEqual(text(standing({ is: 'none' })), [['merge', '; it has no checks']])
  assert.deepEqual(text(standing({ is: 'not known', why: 'gh exited 1' }, 'not known')), [['merge', '; whether its checks passed is not known: gh exited 1']])
  assert.deepEqual(text(standing({ is: 'passed' }, 'not known')), [['merge', '; whether it has conflicts is not known']])
})

test('red says which run of the step stopped or died before, and none where the newest came to its end', () => {
  const red = (...runs: Run[]) => {
    const [i] = open1(standing(FAILED), runs).items
    return i?.kind === 'red' ? [i.after, i.text.split('Build')[1]] : assert.fail('not red')
  }
  assert.deepEqual(red(died('en_d'), run('en_w')), [{ runId: 'en_d', died: true, how: 'died' }, '; its newest run, en_d, died: see to that one before another is started'])
  assert.deepEqual(red(run('en_c', { how: known('capped') })), [{ runId: 'en_c', died: false, how: 'capped' }, '; its newest run, en_c, ended without finishing (capped): see to that one before another is started'])
  assert.deepEqual(red(run('en_w'), died('en_d')), [undefined, ''])
  // While one is live the step is running, and nothing is asked for.
  assert.deepEqual([open1(standing(FAILED), [live('en_l')]).a.kind, open1(standing(FAILED), [live('en_l')]).items], ['running', []])
  // Where it is not red there is nothing to start, so no run is named.
  const fine = open1(standing({ is: 'passed' }), [died('en_d')])
  assert.ok(fine.a.kind === 'in review' && fine.a.after === undefined && fine.items[0]?.kind === 'merge')
})

test('what its newest review came to is still said beside a red one', () => {
  const [i] = open1(standing(FAILED), [review({ next: known('adjudicate') })]).items
  assert.ok(i?.kind === 'red' && i.note !== undefined)
  assert.match(i.text, /; its checks failed: Build; its newest review is not approved: /)
})

test('a red one goes to the front of its own step, and no further', () => {
  const p = program({ version: 1, name: 'n', repo: '.', base: 'main', steps: [{ id: 'you', kind: 'you' }, { id: 'A', kind: 'session', branch: 'a' }, { id: 'B', kind: 'session', branch: 'b' }] })
  const states = stateOf(p, { ...facts({ prs: [pr(1, 'a'), pr(2, 'b')] }), standings: new Map([[2, standing(FAILED)]]) })
  assert.deepEqual(queue(states, p).map((i) => i.kind), ['you', 'merge', 'red'])
})
