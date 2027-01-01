import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REDUCER_VERSION, reduce } from '../src/reduce.ts'
import type { HookEvent, SessionState } from '../src/types.ts'

// An engine run's lines, as the inbox journals them: names that begin Engine., the run's id as
// the session id. The fields are the engine's own (the plan's journal table).
const T0 = 1_000_000
const RUN = 'en_abc123'
type Step = [string, Record<string, unknown>?]

function run(...steps: Step[]): SessionState {
  let s: SessionState | undefined
  let at = T0
  for (const [type, data] of steps) s = reduce(s, { hook_event_name: `Engine.${type}`, session_id: RUN, ...(data ?? {}) } as HookEvent, (at += 1000))
  assert.ok(s)
  return s
}

const start: Step = ['run_start', { runId: RUN, script: 'C:\\kit\\sdd-task.js', cwd: 'C:\\src\\lab', cap: 12 }]
const reserved = (key: string, label: string, attempt = 1): Step => ['agent_reserved', { key, label, seat: 'claude', attempt }]
const started = (key: string, attempt = 1): Step => ['agent_start', { key, attempt, pid: 4242 }]
const ended = (key: string, attempt = 1): Step => ['agent_end', { key, attempt, ok: true }]
const end = (how: string, more: Record<string, unknown> = {}): Step => ['run_end', { how, ...more }]

test('a run is at work from its start, named by its script, in the folder it works in', () => {
  const s = run(start)
  assert.equal(s.status, 'working')
  assert.equal(s.ended, false)
  assert.equal(s.title, 'sdd-task.js')
  assert.equal(s.cwd, 'C:\\src\\lab')
  assert.equal(s.turnStartedAt, T0 + 1000)
  assert.deepEqual([s.engine?.script, s.engine?.cap, s.engine?.how], ['sdd-task.js', 12, null])
  assert.equal(s.need, null)
  assert.equal(s.events, 1)
  assert.equal(s.lastEvent, 'Engine.run_start')
})

test('an ordinary session has no engine state, and an engine line makes one', () => {
  assert.equal(reduce(undefined, { hook_event_name: 'UserPromptSubmit', session_id: 'aaa', prompt: 'hi' }, T0).engine, null)
  assert.notEqual(run(start).engine, null)
})

test('the repo a run was checked in is kept', () => {
  assert.equal(run(start, ['preflight_ok', { repo: 'C:\\src\\lab' }]).engine?.repo, 'C:\\src\\lab')
})

test('a paid call is open from its reservation to its end, and counted as an attempt', () => {
  const s = run(start, reserved('k1', 'implementer'))
  assert.deepEqual(s.engine?.calls, [{ id: 'k1#1', label: 'implementer', seat: 'claude', started: false }])
  assert.equal(s.engine?.attempts, 1)
  const two = run(start, reserved('k1', 'review'), reserved('k2', 'gate-0'), started('k2'), ended('k1'))
  assert.deepEqual(two.engine?.calls, [{ id: 'k2#1', label: 'gate-0', seat: 'claude', started: true }])
  assert.equal(two.engine?.attempts, 2)
  assert.equal(run(start, reserved('k1', 'review'), started('k1'), ended('k1')).engine?.calls.length, 0)
})

test('a start marks its own attempt, and an end closes its own attempt', () => {
  // The first attempt could not be started and ended; the second is reserved under the same key.
  const s = run(start, reserved('k1', 'review', 1), ended('k1', 1), reserved('k1', 'review', 2))
  assert.deepEqual(s.engine?.calls, [{ id: 'k1#2', label: 'review', seat: 'claude', started: false }])
  assert.equal(s.engine?.attempts, 2)
  assert.equal(run(start, reserved('k1', 'review', 1), reserved('k2', 'gate', 1), started('k2', 1)).engine?.calls.find((c) => c.id === 'k1#1')?.started, false)
})

test('the task at work is the one a workflow names, from its start to its end', () => {
  const at = run(start, ['workflow_start', { trail: 'sdd-wave' }], ['workflow_start', { trail: 'sdd-wave/sdd-task#1', task: 4 }])
  assert.equal(at.engine?.task, '4')
  const between = run(start, ['workflow_start', { trail: 'w/t#1', task: 4 }], ['workflow_end', { trail: 'w/t#1', task: 4, how: 'returned' }])
  assert.equal(between.engine?.task, null)
  // The end of a workflow that names no task, or another, leaves the task at work alone.
  const still = run(start, ['workflow_start', { trail: 'w/t#2', task: 5 }], ['workflow_end', { trail: 'w/x#1', how: 'returned' }], ['workflow_end', { trail: 'w/t#1', task: 4, how: 'returned' }])
  assert.equal(still.engine?.task, '5')
})

test("a seat's own session id is claimed by the run, once", () => {
  const s = run(start, ['agent_session', { key: 'k1', session: 'sess-1' }], ['agent_session', { key: 'k2', session: 'sess-2' }], ['agent_session', { key: 'k1', session: 'sess-1' }])
  assert.deepEqual(s.engine?.sessions, ['sess-1', 'sess-2'])
})

test('a run that a reader read as complete is ended, and asks nothing', () => {
  const s = run(start, end('returned', { outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0 }, next: 'nothing' }))
  assert.equal(s.ended, true)
  assert.equal(s.status, 'idle')
  assert.equal(s.need, null)
  assert.equal(s.endReason, 'returned')
  assert.deepEqual([s.engine?.how, s.engine?.what, s.engine?.next], ['returned', 'complete', 'nothing'])
  assert.equal(s.lastMessage, 'Complete')
  assert.equal(s.lastMessageAt, s.lastEventAt)
})

test('a script that returned with no reader is only said to have returned, never passed', () => {
  const s = run(start, end('returned'))
  assert.equal(s.need, null)
  assert.equal(s.lastMessage, 'The script returned')
  assert.deepEqual([s.engine?.how, s.engine?.what, s.engine?.next], ['returned', null, null])
})

test('a stop that wants an answer needs the developer: which task, where, how many, and what to do next', () => {
  const s = run(start, end('returned', { outcome: { what: 'stopped', task: 4, stopPoint: 'ruler-review', questions: 0, escalated: 2, parked: 0, problem: 'the ruler could not decide' }, next: 'answer' }))
  assert.equal(s.status, 'waiting')
  assert.equal(s.ended, true)
  assert.equal(s.need?.kind, 'question')
  assert.equal(s.need?.headline, 'Task 4 stopped at ruler-review: 2 escalations')
  assert.match(String(s.need?.detail), /the ruler could not decide\n\nAnswer it: run again with the same args/)
  assert.deepEqual([s.engine?.what, s.engine?.next, s.engine?.stopPoint, s.engine?.stoppedTask], ['stopped', 'answer', 'ruler-review', '4'])
  const one = run(start, end('returned', { outcome: { what: 'stopped', stopPoint: 'implementer', questions: 1, escalated: 0, parked: 0 }, next: 'answer' }))
  assert.equal(one.need?.headline, 'Stopped at implementer: 1 question')
})

test('what to do next is said for each kind of result that is not simply done', () => {
  const parked = run(start, end('returned', { outcome: { what: 'parked', questions: 0, escalated: 0, parked: 3 }, next: 'rule' }))
  assert.equal(parked.need?.headline, 'Parked: 3 parked')
  assert.match(String(parked.need?.detail), /Rule on what is parked/)
  const wave = run(start, end('returned', { outcome: { what: 'stopped', task: 2, questions: 0, escalated: 0, parked: 0, problem: 'sdd-task threw' }, next: 'new-wave' }))
  assert.equal(wave.need?.headline, 'Task 2 stopped')
  assert.match(String(wave.need?.detail), /Start a new wave from the returned head/)
  const review = run(start, end('returned', { outcome: { what: 'stopped', stopPoint: 'minorsOnly', questions: 0, escalated: 0, parked: 0 }, next: 'fresh-review' }))
  assert.equal(review.need?.headline, 'Stopped at minorsOnly')
  assert.match(String(review.need?.detail), /Run a fresh review/)
})

// A branch review's outcomes, as engine/src/reader.ts writes them from what the kit's branch-review.js
// returns (its `done()` and its last return, read 12-23-26 in tare 1.6.1 to 1.7.26). The names are made up.
const ART = 'docs/reviews/lantern-signal.md'
const none = { questions: 0, escalated: 0, parked: 0 }
const UNWRITTEN = `the review reports that its artifact was not written: ${ART}`

const FRESH = 'Run a fresh review. It is paid for again and can end the same way: if it does with the branch as it is, look at how the review is set up.'

test('a review whose result could not be read asks for the developer and says so', () => {
  // The run's end as the engine writes it when the reader does not know the result (engine/src/reader.ts).
  const problem = 'the review returned a result that cannot be read, so it is not an approval'
  const s = run(start, end('returned', { outcome: { what: 'stopped', problem, ...none }, next: 'fresh-review' }))
  assert.deepEqual([s.status, s.need?.headline], ['waiting', 'Not approved: a fresh review is needed'])
  assert.ok(s.need?.detail.startsWith(problem))
  // An inbox that kept rows made by older rules would not show it: the version says to make them again.
  assert.equal(REDUCER_VERSION, 12)
})

test('an approval without its artifact is never shown as complete: it asks for a fresh review and says the reason', () => {
  const s = run(start, end('returned', { outcome: { what: 'stopped', problem: UNWRITTEN, ...none, head: '1'.repeat(40), residual: 0, residualBlocking: 0 }, next: 'fresh-review' }))
  assert.equal(s.need?.kind, 'question')
  assert.equal(s.need?.headline, 'Not approved: a fresh review is needed')
  assert.equal(s.need?.detail, `${UNWRITTEN}\n\n${FRESH}`)
  assert.equal(s.lastMessage, 'Not approved: a fresh review is needed')
  assert.equal(s.status, 'waiting')
  assert.deepEqual([s.engine?.what, s.engine?.next], ['stopped', 'fresh-review'])
})

test('a review that left findings says how many and how many block, and asks for a ruling on each', () => {
  const left = (more: Record<string, unknown>) => run(start, end('returned', { outcome: { what: 'stopped', ...none, ...more }, next: 'adjudicate' }))
  const s = left({ residual: 3, residualBlocking: 2 })
  assert.equal(s.need?.headline, 'Not approved: 3 findings left, 2 blocking')
  assert.match(String(s.need?.detail), /^Rule on each finding the review left\. It is not approved\.$/)
  assert.deepEqual([s.status, s.engine?.next], ['waiting', 'adjudicate'])
  assert.equal(left({ residual: 1, residualBlocking: 1 }).need?.headline, 'Not approved: 1 finding left, 1 blocking')
  // How many block is said only when the engine could tell.
  assert.equal(left({ residual: 2 }).need?.headline, 'Not approved: 2 findings left')
  const empty = left({ residual: 0, residualBlocking: 0, problem: 'the review did not approve, and names no finding that is left' })
  assert.equal(empty.need?.headline, 'Not approved: 0 findings left, 0 blocking')
  assert.match(String(empty.need?.detail), /^the review did not approve, and names no finding that is left\n\n/)
})

test('a stray artifact is shown, with its path, on every ending that reports one', () => {
  const said = `The review reports a stray artifact, which stands for no approval. Delete it: ${ART}`
  const of = (outcome: Record<string, unknown>, next: string) => String(run(start, end('returned', { outcome: { what: 'stopped', ...none, strayArtifact: ART, ...outcome }, next })).need?.detail)
  assert.equal(of({ problem: 'why' }, 'fresh-review'), `why\n\n${said}\n\n${FRESH}`)
  assert.ok(of({ residual: 1, residualBlocking: 1 }, 'adjudicate').startsWith(`${said}\n\nRule on each`))
  assert.ok(of({ stopPoint: 'minorsOnly', residual: 1, residualBlocking: 0 }, 'fresh-review').includes(said))
  assert.ok(of({ stopPoint: 'ruler', escalated: 1 }, 'answer').startsWith(`${said}\n\nAnswer it`))
})

test('an approval that left minor findings is complete and says how many: they ask nothing', () => {
  const complete = (residual: number) => run(start, end('returned', { outcome: { what: 'complete', ...none, residual, residualBlocking: 0 }, next: 'nothing' }))
  assert.equal(complete(2).lastMessage, 'Complete, with 2 minor findings left')
  assert.equal(complete(2).need, null)
  assert.equal(complete(2).status, 'idle')
  assert.equal(complete(0).lastMessage, 'Complete')
})

// An engine before 12-23-26 called an approval complete with its artifact reported unwritten, and wrote no
// outcome for an ordinary `fixes`. Its journal holds nothing that tells either from the honest reading, so
// both rows stay as they were and no reason is made up. (The engine's own `wait` and `continue` read the
// kept result again, and do tell.)
test('the journal of an older engine reads as it did: a complete stays complete, and a fixes with no outcome only returned', () => {
  const complete = run(start, end('returned', { outcome: { what: 'complete', ...none, head: '1'.repeat(40) }, next: 'nothing' }))
  assert.deepEqual([complete.lastMessage, complete.need], ['Complete', null])
  const fixes = run(start, end('returned'))
  assert.deepEqual([fixes.lastMessage, fixes.need, fixes.engine?.next], ['The script returned', null, null])
})

test('a next this inbox does not know is not taken for nothing to do', () => {
  for (const what of ['stopped', 'complete']) {
    const s = run(start, end('returned', { outcome: { what, ...none, problem: 'p' }, next: 'something-new' }))
    assert.equal(s.need?.headline, 'Ended with a next step this inbox does not know: something-new', what)
    assert.match(String(s.need?.detail), /^p\n\nThe engine may be newer than the inbox\. Read the run's result\.$/)
    assert.equal(s.status, 'waiting')
    assert.equal(s.engine?.next, null)
  }
  const long = run(start, end('returned', { outcome: { what: 'stopped', ...none }, next: 'x'.repeat(200) }))
  assert.ok((long.need?.headline.length ?? 999) < 160, 'a long one is cut')
  // An outcome that says no next at all is read as before.
  assert.equal(run(start, end('returned', { outcome: { what: 'stopped', ...none } })).lastMessage, 'Ended stopped')
})

test('a run stopped at precondition needs the developer, with each reason', () => {
  const s = run(start, ['preflight_failed', { reasons: ['the tree is not clean: 2 path(s)', 'the args expect branch "x"'] }], end('precondition'))
  assert.equal(s.need?.kind, 'failure')
  assert.equal(s.need?.headline, 'Stopped before it started: the tree is not clean: 2 path(s)')
  assert.equal(s.need?.detail, 'the tree is not clean: 2 path(s)\nthe args expect branch "x"')
  assert.equal(s.status, 'waiting')
  assert.equal(s.engine?.how, 'precondition')
})

test('a script that threw failed', () => {
  const s = run(start, end('threw', { error: 'Error: bad args\n    at somewhere' }))
  assert.equal(s.need?.kind, 'failure')
  assert.equal(s.need?.headline, 'The script failed: Error: bad args')
  assert.equal(s.engine?.how, 'threw')
})

test('a run ended at its cap needs the developer', () => {
  const s = run(start, reserved('k1', 'a'), ended('k1'), ['capped', { cap: 12 }], end('capped'))
  assert.equal(s.need?.kind, 'failure')
  assert.equal(s.need?.headline, 'Ended at its cap of 12 paid attempts')
  assert.equal(s.ended, true)
})

test('a run the developer ended asks nothing', () => {
  const s = run(start, end('interrupted'))
  assert.equal(s.need, null)
  assert.equal(s.status, 'idle')
  assert.equal(s.lastMessage, 'Ended by the developer')
  assert.equal(s.engine?.how, 'interrupted')
})

// The engine's own words for a run it ended at a window (run en_mxqxrjam1de709b4, 12-17-26); the
// inbox said "Ended by the developer" and asked nothing (#2).
test('a run the engine ended, with its reason, is a failure under "Needs you" that says the reason', () => {
  const reason = "Claude's weekly window is at 93 percent, over 90, until 2026-12-17T19:00:00.000Z: nothing more is started. Go on from this run after that"
  const s = run(start, end('interrupted', { reason }))
  assert.equal(s.need?.kind, 'failure')
  assert.equal(s.need?.headline, `Ended by the engine: ${reason}`)
  assert.equal(s.need?.detail, reason)
  assert.equal(s.lastMessage, `Ended by the engine: ${reason}`)
  assert.equal(s.status, 'waiting')
  assert.equal(s.engine?.how, 'interrupted')
  // An empty reason is the developer's end, as before.
  assert.equal(run(start, end('interrupted', { reason: '' })).need, null)
})

test('an end the inbox does not know is a failure, not a pass', () => {
  const s = run(start, end('something new'))
  assert.equal(s.engine?.how, 'threw')
  assert.equal(s.need?.kind, 'failure')
})

test("a call left open at the end stays open: it may have run", () => {
  const s = run(start, reserved('k1', 'implementer'), end('interrupted'))
  assert.equal(s.engine?.calls.length, 1)
})

test('the reducer does not change the state it was given', () => {
  const before = run(start, reserved('k1', 'a'), ['agent_session', { key: 'k1', session: 's1' }])
  const copy = structuredClone(before)
  reduce(before, { hook_event_name: 'Engine.agent_end', session_id: RUN, key: 'k1', attempt: 1 } as HookEvent, T0 + 9000)
  reduce(before, { hook_event_name: 'Engine.agent_session', session_id: RUN, key: 'k2', session: 's2' } as HookEvent, T0 + 9000)
  reduce(before, { hook_event_name: 'Engine.agent_start', session_id: RUN, key: 'k1', attempt: 1 } as HookEvent, T0 + 9000)
  assert.deepEqual(before, copy)
})

test("the developer's marks work on a run as on any row", () => {
  const s = run(start, end('threw', { error: 'x' }))
  assert.equal(reduce(s, { hook_event_name: 'Inbox.Seen', session_id: RUN }, T0 + 9000).seenAt, T0 + 9000)
  assert.equal(reduce(s, { hook_event_name: 'Inbox.Forget', session_id: RUN }, T0 + 9000).forgottenAt, T0 + 9000)
  // A new line brings a forgotten run back.
  const forgotten = reduce(run(start), { hook_event_name: 'Inbox.Forget', session_id: RUN }, T0 + 9000)
  assert.equal(reduce(forgotten, { hook_event_name: 'Engine.log', session_id: RUN } as HookEvent, T0 + 9500).forgottenAt, 0)
})

test('what a launch was to do once complete is kept: a pull request where a review was to come first, else only that there was something', () => {
  // `launch` as engine/src/main.ts writes it.
  const then = (launch?: unknown): unknown => run(['run_start', { ...start[1], ...(launch === undefined ? {} : { launch }) }]).engine?.then
  assert.equal(then({ plan: 'p.md', goesOn: true, review: 'npm run engine -- review --repo r' }), 'pr')
  assert.equal(then({ plan: 'p.md', goesOn: true }), 'not said')
  for (const none of [undefined, null, {}, { goesOn: false }, { review: '' }, { review: 7 }, 'x']) assert.equal(then(none), null, JSON.stringify(none))
})

// The endings of task 1 (12-31). The lines are the engine's own, as engine/src/runtime.ts writes them:
// the type RunEnd and the writes of run_end, agent_end and step_end.
const failureOf = (s: SessionState) => {
  assert.equal(s.need?.kind, 'failure')
  return s.need!
}

test('the engine broke: headed by its first line, with its own opening words taken off, and the whole error as the detail', () => {
  const s = run(start, end('broke', { error: 'the engine broke: disk full\nat write' }))
  assert.equal(s.engine?.how, 'broke')
  assert.equal(failureOf(s).headline, 'The engine broke: disk full')
  assert.equal(s.need?.detail, 'the engine broke: disk full\nat write')
  assert.equal(s.lastMessage, 'The engine broke: disk full')
  assert.equal(s.status, 'waiting')
  assert.equal(run(start, end('broke', { error: 'no opening words' })).need?.headline, 'The engine broke: no opening words')
  assert.equal(run(start, end('broke')).need?.headline, 'The engine broke: no reason given')
})

test("a result that could not be kept: headed so, with the engine's opening words taken off", () => {
  const s = run(start, end('unkept', { error: "the script's result could not be kept: EPERM\nmore" }))
  assert.equal(s.engine?.how, 'unkept')
  assert.equal(failureOf(s).headline, 'The script returned, but its result could not be kept: EPERM')
  assert.equal(s.need?.detail, "the script's result could not be kept: EPERM\nmore")
  assert.equal(run(start, end('unkept', { error: 'plain' })).need?.headline, 'The script returned, but its result could not be kept: plain')
  assert.equal(run(start, end('unkept')).need?.headline, 'The script returned, but its result could not be kept: no reason given')
})

test('an end this inbox does not know is a failure that says so, and stays threw in the state', () => {
  const s = run(start, end('vanished', { error: 'why' }))
  assert.equal(s.engine?.how, 'threw')
  assert.equal(failureOf(s).headline, 'Ended in a way this inbox does not know: vanished')
  assert.equal(s.need?.detail, "why\n\nThe engine may be newer than the inbox. Read the run's journal.")
  const none = run(start, ['run_end', {}])
  assert.equal(failureOf(none).headline, 'Ended without saying how')
  assert.equal(none.need?.detail, "The engine may be newer than the inbox. Read the run's journal.")
  assert.equal(failureOf(run(start, end('threw', { error: 'boom' }))).headline, 'The script failed: boom')
})

test('the headlines keep a filename, an error code and an ending name as the engine wrote them', () => {
  assert.equal(run(start, end('broke', { error: 'the engine broke: could not read build_log.json' })).need?.headline, 'The engine broke: could not read build_log.json')
  assert.equal(run(start, end('unkept', { error: "the script's result could not be kept: ERR_FS_FILE_TOO_LARGE" })).need?.headline, 'The script returned, but its result could not be kept: ERR_FS_FILE_TOO_LARGE')
  assert.equal(failureOf(run(start, end('disk_full', { error: 'x' }))).headline, 'Ended in a way this inbox does not know: disk_full')
  assert.equal(failureOf(run(start, end('__proto__'))).headline, 'Ended in a way this inbox does not know: __proto__')
})

const CLEAR = (n: string): string => `The engine could not end: ${n}. Its checkout may still be held. See it with: npm run engine -- clear ${RUN}`

test('a call the engine could not end is named by its label, and one of a retry names its own', () => {
  const s = run(start, reserved('k1', 'review', 1), ended('k1', 1), reserved('k1', 'review', 2), reserved('k2', 'gate'), ['agent_end', { key: 'k1', attempt: 2, ok: false, unended: true }], ['agent_end', { key: 'zz', attempt: 1, ok: false, unended: true }])
  assert.deepEqual(s.engine?.unended, ['review', 'agent'])
  assert.deepEqual(run(start).engine?.unended, [])
})

test('a step the engine could not end is named, or called step', () => {
  const s = run(start, ['step_end', { key: 's1', name: 'push', ms: 5, output: null, known: false, unended: true }], ['step_end', { key: 's2', ms: 5, unended: true }])
  assert.deepEqual(s.engine?.unended, ['push', 'step'])
})

test('only unended true counts', () => {
  const s = run(start, reserved('k1', 'a'), reserved('k2', 'b'), ['agent_end', { key: 'k1', attempt: 1, ok: false, unended: false }], ['agent_end', { key: 'k2', attempt: 1, ok: false, unended: 'true' }], ['step_end', { key: 's', name: 'x', unended: 1 }], end('returned'))
  assert.deepEqual(s.engine?.unended, [])
  assert.equal(s.need, null)
})

test('an end that asked nothing, after one process was left, is a failure that says one may still run', () => {
  const left = ['agent_end', { key: 'k1', attempt: 1, ok: false, unended: true }] as Step
  const done = run(start, reserved('k1', 'builder'), left, end('returned', { next: 'nothing', outcome: { what: 'complete' } }))
  assert.equal(failureOf(done).headline, 'Complete, but one process may still be running')
  assert.equal(done.lastMessage, 'Complete, but one process may still be running')
  assert.equal(done.need?.detail, CLEAR('builder'))
  assert.equal(done.status, 'waiting')
  assert.deepEqual([done.engine?.what, done.engine?.next], ['complete', 'nothing'])
  const dev = run(start, reserved('k1', 'builder'), left, end('interrupted'))
  assert.equal(failureOf(dev).headline, 'Ended by the developer, but one process may still be running')
  const two = run(start, reserved('k1', 'builder'), left, ['step_end', { key: 's', name: 'push', unended: true }], end('returned'))
  assert.equal(failureOf(two).headline, 'The script returned, but 2 processes may still be running')
  assert.equal(two.need?.detail, CLEAR('builder, push'))
})

test('an end that already asks keeps its kind and headline, and the detail gets a paragraph', () => {
  const left = ['agent_end', { key: 'k1', attempt: 1, ok: false, unended: true }] as Step
  const capped = run(start, reserved('k1', 'builder'), left, end('capped'))
  assert.equal(capped.need?.headline, 'Ended at its cap of 12 paid attempts')
  assert.match(capped.need?.detail ?? '', /Its script did not finish and returned nothing\.\n\nThe engine could not end: builder\. Its checkout/)
  assert.equal(capped.need?.detail.endsWith(CLEAR('builder')), true)
  const stop = run(start, reserved('k1', 'builder'), left, end('returned', { next: 'answer', outcome: { what: 'stopped', problem: 'p' } }))
  assert.equal(stop.need?.kind, 'question')
  assert.equal(stop.need?.detail, `p\n\nAnswer it: run again with the same args and every answer so far, this one added.\n\n${CLEAR('builder')}`)
  assert.deepEqual([stop.engine?.what, stop.engine?.next], ['stopped', 'answer'])
})
