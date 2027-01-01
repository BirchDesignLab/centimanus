import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reduce } from '../src/reduce.ts'
import type { HookEvent, SessionState } from '../src/types.ts'
import { ENGINE_GONE_MS, QUIET_WINDOW_MS, buildDetail, buildInbox, claimedBy, followedBy, toRow } from '../src/view.ts'
import type { ViewContext } from '../src/view.ts'

const T0 = 1_000_000
const RUN = 'en_abc123'
const HOUR = 3600_000
type Step = [string, Record<string, unknown>?]

function run(...steps: Step[]): SessionState {
  let s: SessionState | undefined
  let at = T0
  for (const [type, data] of steps) s = reduce(s, { hook_event_name: `Engine.${type}`, session_id: RUN, ...(data ?? {}) } as HookEvent, (at += 1000))
  assert.ok(s)
  return s
}
function hooks(id: string, at: number, ...steps: Array<Partial<HookEvent> & { hook_event_name: string }>): SessionState {
  let s: SessionState | undefined
  for (const step of steps) s = reduce(s, { session_id: id, cwd: 'C:\\src\\lab', ...step }, (at += 1000))
  assert.ok(s)
  return s
}

// The desktop app's records are present and know nothing of an engine run: a session they do not
// know is not the developer's own. Every test here holds that a run is, all the same.
const ctx = (now: number, over: Partial<ViewContext> = {}): ViewContext => ({ now, desktop: () => null, desktopKnown: true, ...over })

const start: Step = ['run_start', { runId: RUN, script: 'C:\\kit\\sdd-task.js', cwd: 'C:\\src\\lab', cap: 12 }]
const reserved = (key: string, label: string): Step => ['agent_reserved', { key, label, seat: 'claude', attempt: 1 }]
const started = (key: string): Step => ['agent_start', { key, attempt: 1, pid: 4242 }]
const task: Step = ['workflow_start', { trail: 'sdd-task', task: 4 }]
const complete: Step = ['run_end', { how: 'returned', outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0 }, next: 'nothing' }]

test('a run before its first seat is a working row of its own, whatever the desktop app knows', () => {
  const s = run(start)
  const row = toRow(s, ctx(s.lastEventAt + 5000))
  assert.equal(row?.group, 'working', 'not "runs", and not left out as a session nobody opened')
  assert.equal(row?.firstClass, true)
  assert.equal(row?.headline, 'Starting')
  assert.equal(row?.title, 'sdd-task.js')
  assert.equal(row?.project, 'lab')
  assert.deepEqual(row?.engine, { script: 'sdd-task.js', how: null, next: null, what: null, stopPoint: null, followed: false, notRunning: false, task: null, seats: [], attempts: 0, cap: 12, then: null })
  // An ordinary session the desktop app does not know has no row once it is not working.
  const plain = hooks('aaa', T0, { hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { hook_event_name: 'Stop' }, { hook_event_name: 'SessionEnd' })
  assert.equal(toRow(plain, ctx(plain.lastEventAt + 60_000)), null)
  assert.equal(toRow(plain, ctx(plain.lastEventAt + 60_000))?.engine, undefined)
})

test('a run at work says which task and which seats', () => {
  const s = run(start, task, reserved('k1', 'review'), started('k1'), reserved('k2', 'gate-0'))
  const row = toRow(s, ctx(s.lastEventAt + 5000))
  assert.equal(row?.group, 'working')
  assert.equal(row?.headline, 'Task 4: review, gate-0 at work')
  assert.deepEqual([row?.engine?.task, row?.engine?.seats, row?.engine?.attempts], ['4', ['review', 'gate-0'], 2])
  const between = run(start, task, reserved('k1', 'review'), ['agent_end', { key: 'k1', attempt: 1 }])
  assert.equal(toRow(between, ctx(between.lastEventAt + 5000))?.headline, 'Task 4: between seats')
  const loose = run(start, reserved('k1', 'builder'))
  assert.equal(toRow(loose, ctx(loose.lastEventAt + 5000))?.headline, 'builder at work')
})

test('a precondition stop needs the developer, though the run has ended', () => {
  const s = run(start, ['preflight_failed', { reasons: ['the tree is not clean: 2 path(s)'] }], ['run_end', { how: 'precondition' }])
  const row = toRow(s, ctx(s.lastEventAt + 5000))
  assert.equal(row?.group, 'needs')
  assert.equal(row?.kind, 'failure')
  assert.equal(row?.headline, 'Stopped before it started: the tree is not clean: 2 path(s)')
  assert.equal(row?.ended, true)
  assert.equal(row?.engine?.how, 'precondition')
})

// The engine's brief reader (engine/src/reader.ts) writes this end when a seat's last line is STOP: <question>.
test('a brief that stopped to ask is a question under "Needs you", and its question is the detail', () => {
  const s = run(start, ['run_end', { how: 'returned', outcome: { what: 'stopped', stopPoint: 'STOP', problem: 'Recut the map?', questions: 0, escalated: 0, parked: 0 }, next: 'answer' }])
  const row = toRow(s, ctx(s.lastEventAt + 5000))
  assert.deepEqual([row?.group, row?.kind, row?.headline], ['needs', 'question', 'Stopped at STOP'])
  assert.match(s.need?.detail ?? '', /^Recut the map\?/)
})

// #110: the engine's brief reader writes this end when a seat says LEFT: <what>.
test('a brief that left part of its brief is under "Needs you", headed so, with what it left and how to go on', () => {
  const s = run(start, ['run_end', { how: 'returned', outcome: { what: 'stopped', stopPoint: 'LEFT', problem: 'the small towns', questions: 0, escalated: 0, parked: 0 }, next: 'answer' }])
  const row = toRow(s, ctx(s.lastEventAt + 5000))
  assert.deepEqual([row?.group, row?.kind, row?.headline], ['needs', 'question', 'Returned with part of the brief not done'])
  assert.match(s.need?.detail ?? '', /^Left: the small towns\n\nGo on with it \(continue, with an answer\), or take what is done: its work is committed\.$/)
})

test('a stop that wants an answer stays under "Needs you", a day on and seen or not', () => {
  const s = run(start, ['run_end', { how: 'returned', outcome: { what: 'stopped', task: 4, stopPoint: 'ruler-review', questions: 0, escalated: 2, parked: 0 }, next: 'answer' }])
  for (const later of [5000, HOUR, 24 * HOUR]) {
    const row = toRow(s, ctx(s.lastEventAt + later))
    assert.equal(row?.group, 'needs', `after ${later} ms`)
    assert.equal(row?.kind, 'question')
    assert.equal(row?.headline, 'Task 4 stopped at ruler-review: 2 escalations')
  }
  const seen = reduce(s, { hook_event_name: 'Inbox.Seen', session_id: RUN }, s.lastEventAt + 1000)
  const row = toRow(seen, ctx(s.lastEventAt + HOUR))
  assert.deepEqual([row?.group, row?.seen, row?.engine?.next], ['needs', true, 'answer'])
})

test('an owner that died: a run that never ended and stopped touching its lock is not running', () => {
  const s = run(start, task, reserved('k1', 'implementer'), started('k1'), reserved('k2', 'review'))
  const last = s.lastEventAt
  // Touched ten seconds ago: at work.
  const alive = toRow(s, ctx(last + 5 * 60_000, { engineTouch: () => last + 5 * 60_000 - 10_000 }))
  assert.deepEqual([alive?.group, alive?.engine?.notRunning], ['working', false])
  // Just under a minute: still at work. A minute: not running.
  assert.equal(toRow(s, ctx(last + ENGINE_GONE_MS - 1, { engineTouch: () => last }))?.group, 'working')
  const dead = toRow(s, ctx(last + ENGINE_GONE_MS, { engineTouch: () => last }))
  assert.equal(dead?.group, 'needs')
  assert.equal(dead?.kind, 'failure')
  assert.equal(dead?.headline, 'Not running: the engine stopped without ending this run')
  assert.equal(dead?.engine?.notRunning, true)
  assert.equal(dead?.since, last + ENGINE_GONE_MS)
  // What it left is said: which call was started, which was only reserved.
  const detail = buildDetail(s, ctx(last + 5 * 60_000, { engineTouch: () => last }), [])
  assert.match(String(detail?.need?.detail), /may still be running: implementer\./)
  assert.match(String(detail?.need?.detail), /it may have run: review\./)
  assert.match(String(detail?.need?.detail), /npm run engine -- clear en_abc123/)
})

test('with no lock that names the run, its own last line stands in for the touch', () => {
  const s = run(start, reserved('k1', 'implementer'))
  const none = { engineTouch: () => null }
  assert.equal(toRow(s, ctx(s.lastEventAt + 30_000, none))?.group, 'working')
  assert.equal(toRow(s, ctx(s.lastEventAt + ENGINE_GONE_MS, none))?.group, 'needs')
})

test('with nothing known of locks at all, a run is taken at its word', () => {
  const s = run(start, reserved('k1', 'implementer'))
  assert.equal(toRow(s, ctx(s.lastEventAt + 24 * HOUR))?.group, 'working')
})

test('a run that ended is never "not running", however old its lock', () => {
  const s = run(start, complete)
  const row = toRow(s, ctx(s.lastEventAt + 10 * 60_000, { engineTouch: () => null }))
  assert.deepEqual([row?.group, row?.kind, row?.engine?.notRunning], ['recent', null, false])
})

test('a run an hour ended is under recent, with what it ended on', () => {
  const s = run(start, complete)
  const row = toRow(s, ctx(s.lastEventAt + HOUR))
  assert.equal(row?.group, 'recent')
  assert.equal(row?.headline, 'Complete')
  assert.equal(row?.ended, true)
  assert.deepEqual([row?.engine?.how, row?.engine?.next], ['returned', 'nothing'])
  // A script with no reader is there too, and is not worded as passed.
  const plain = run(start, ['run_end', { how: 'returned' }])
  assert.equal(toRow(plain, ctx(plain.lastEventAt + HOUR))?.headline, 'The script returned')
})

test('a run a day ended is quiet, and two days on it has no row', () => {
  const s = run(start, complete)
  assert.equal(toRow(s, ctx(s.lastEventAt + 24 * HOUR))?.group, 'quiet')
  assert.equal(toRow(s, ctx(s.lastEventAt + QUIET_WINDOW_MS + 1)), null)
})

test("a seat's hook session is hidden under the run, whether it arrived before the run claimed it or after", () => {
  const seat = [{ hook_event_name: 'UserPromptSubmit', prompt: 'Implement task 4' }, { hook_event_name: 'PostToolBatch' }]
  const claim: Step = ['agent_session', { key: 'k1', session: 'seat-1' }]
  const none = { desktopKnown: false }

  // Before: the seat's first events are in, and the run has not yet said the id is its own.
  const early = hooks('seat-1', T0, ...seat)
  const unclaimed = run(start, reserved('k1', 'implementer'))
  let inbox = buildInbox([early, unclaimed], ctx(T0 + 10_000, none), 0)
  assert.deepEqual(inbox.rows.map((r) => r.id).sort(), [RUN, 'seat-1'], 'until it is claimed, it is a row like any other')
  inbox = buildInbox([early, run(start, reserved('k1', 'implementer'), claim)], ctx(T0 + 10_000, none), 0)
  assert.deepEqual(inbox.rows.map((r) => r.id), [RUN])

  // After: the run claimed the id first, and the seat's events arrive later.
  const late = hooks('seat-1', T0 + 60_000, ...seat)
  inbox = buildInbox([run(start, reserved('k1', 'implementer'), claim), late], ctx(T0 + 70_000, none), 0)
  assert.deepEqual(inbox.rows.map((r) => r.id), [RUN])
  assert.equal(inbox.counts.working, 1)

  // A session no run claimed is untouched, and the seat can still be opened by its address.
  const other = hooks('other-1', T0, ...seat)
  inbox = buildInbox([run(start, claim), late, other], ctx(T0 + 70_000, none), 0)
  assert.deepEqual(inbox.rows.map((r) => r.id).sort(), [RUN, 'other-1'])
  assert.deepEqual([...claimedBy([run(start, claim), late])], ['seat-1'])
  assert.equal(buildDetail(late, ctx(T0 + 70_000, { ...none, claimed: new Set(['seat-1']) }), [])?.row.id, 'seat-1')
})

test('a run that is not running is never shown as at work, snoozed or not', () => {
  const s = run(start, reserved('k1', 'implementer'))
  const snoozed = reduce(s, { hook_event_name: 'Inbox.Snooze', session_id: RUN, until: s.lastEventAt + 10 * HOUR }, s.lastEventAt + 1000)
  const row = toRow(snoozed, ctx(s.lastEventAt + 5 * 60_000, { engineTouch: () => null }))
  assert.notEqual(row?.group, 'working')
  assert.deepEqual([row?.group, row?.engine?.notRunning], ['quiet', true])
})

// The shapes are the engine's own journal lines; the day this is from is 12-14-26, when nine runs
// that had each been started again sat under "Needs you".
test('a run that another came after in the same checkout leaves "Needs you"; the newest one there stays', () => {
  const at = (id: string, t: number, cwd: string, ...steps: Step[]): SessionState => {
    let s: SessionState | undefined
    for (const [type, data] of steps) s = reduce(s, { hook_event_name: `Engine.${type}`, session_id: id, ...(data ?? {}) } as HookEvent, (t += 1000))
    assert.ok(s)
    assert.equal(s.cwd, cwd)
    return s
  }
  const begin = (id: string, cwd: string): Step => ['run_start', { runId: id, script: 'C:\\kit\\sdd-wave.js', cwd, cap: 12 }]
  const stopped: Step = ['run_end', { how: 'returned', outcome: { what: 'stopped', stopPoint: 'implementer', task: 3, questions: 1, escalated: 0, parked: 0 }, next: 'answer' }]
  const first = at('en_1', T0, 'C:\\src\\lab-a', begin('en_1', 'C:\\src\\lab-a'), stopped)
  const second = at('en_2', T0 + HOUR, 'C:/src/LAB-a/', begin('en_2', 'C:/src/LAB-a/'), stopped)
  const other = at('en_3', T0, 'C:\\src\\lab-b', begin('en_3', 'C:\\src\\lab-b'), stopped)
  const now = T0 + 2 * HOUR
  assert.deepEqual([...followedBy([first, second, other])], ['en_1'], 'one folder by two spellings is one checkout')
  const inbox = buildInbox([first, second, other], ctx(now), 1)
  const group = (id: string) => inbox.rows.find((r) => r.id === id)?.group
  assert.equal(group('en_1'), 'recent', 'it keeps its row')
  assert.equal(group('en_2'), 'needs')
  assert.equal(group('en_3'), 'needs', 'another checkout is not touched')
  assert.equal(inbox.counts.needs, 2)
  // Alone, the same run still needs the developer.
  assert.equal(toRow(first, ctx(now))?.group, 'needs')
})

test('a launch that was refused never ran, so the run before it in that checkout stays under "Needs you"', () => {
  const cwd = 'C:\\src\\lab'
  const at = (id: string, t: number, ...steps: Step[]): SessionState => {
    let s: SessionState | undefined
    for (const [type, data] of [['run_start', { runId: id, script: 'C:\\kit\\sdd-wave.js', cwd, cap: 12 }] as Step, ...steps]) s = reduce(s, { hook_event_name: `Engine.${type}`, session_id: id, ...(data ?? {}) } as HookEvent, (t += 1000))
    assert.ok(s)
    return s
  }
  const stopped: Step = ['run_end', { how: 'returned', outcome: { what: 'stopped', stopPoint: 'implementer', task: 3, questions: 1, escalated: 0, parked: 0 }, next: 'answer' }]
  const refusal: Step[] = [['preflight_failed', { reasons: ['the tree is not clean: 1 path(s)'] }], ['run_end', { how: 'precondition' }]]
  const first = at('en_1', T0, stopped)
  const refused = at('en_2', T0 + HOUR, ...refusal)
  const groups = (states: SessionState[]) => Object.fromEntries(buildInbox(states, ctx(T0 + 4 * HOUR), 1).rows.map((r) => [r.id, r.group]))
  assert.deepEqual([...followedBy([first, refused])], [])
  assert.equal(groups([first, refused]).en_1, 'needs')
  // A run that really went on still counts, with a refused one after it.
  const later = at('en_3', T0 + 2 * HOUR, stopped)
  const again = at('en_4', T0 + 3 * HOUR, ...refusal)
  assert.deepEqual([...followedBy([first, refused, later, again])].sort(), ['en_1', 'en_2'])
  assert.equal(groups([first, refused, later, again]).en_1, 'recent')
})
