import assert from 'node:assert/strict'
import { test } from 'node:test'
import { digest } from '../src/digest.ts'
import type { DigestEvent } from '../src/digest.ts'
import { Store } from '../src/store.ts'
import type { HookEvent } from '../src/types.ts'
import { PERMISSION_GRACE_MS, QUEUED_GRACE_MS } from '../src/view.ts'

const SINCE = 1000
const NOW = 1_000_000

type Step = Partial<HookEvent> & { hook_event_name: string }
const ev = (session: string, at: number, step: Step): DigestEvent => ({ at, session, payload: { session_id: session, cwd: 'C:\\src\\lab', ...step } })

const known: Record<string, { project: string; title: string; firstEventAt: number }> = {
  a: { project: 'lab', title: 'Alpha', firstEventAt: 500 },
  b: { project: 'lab', title: 'Beta', firstEventAt: 500 },
  c: { project: 'site', title: 'Gamma', firstEventAt: 500 },
}
const run = (events: DigestEvent[], o: { since?: number | null; now?: number; sessions?: typeof known } = {}) =>
  digest(events, { since: o.since === undefined ? SINCE : o.since, now: o.now ?? NOW, sessionOf: (id) => (o.sessions ?? known)[id] ?? null })

const ask = { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which one?', options: [{ label: 'x' }] }] } }
const bash = { tool_name: 'Bash', tool_input: { command: 'git push', description: 'Push' } }
const done = { hook_event_name: 'Stop', last_assistant_message: 'Done.' }

test('a finished turn counts once, and a Stop that leaves an agent running is not one', () => {
  const d = run([
    ev('a', 2000, done),
    ev('b', 2000, { hook_event_name: 'Stop', last_assistant_message: 'Not yet.', background_tasks: [{ type: 'agent', description: 'x' }] }),
  ])
  assert.equal(d.totals.turnsEnded, 1)
  assert.deepEqual(d.projects[0]?.sessions.map((s) => s.id), ['a'])
})

test('a turn ended counts only if the inbox would have held it: a queued prompt inside the grace clears it unseen', () => {
  const queued = run([ev('a', 2000, done), ev('a', 2000 + QUEUED_GRACE_MS - 1, { hook_event_name: 'UserPromptSubmit', prompt: 'next' })])
  assert.equal(queued.totals.turnsEnded, 0)
  const held = run([ev('a', 2000, done), ev('a', 2000 + QUEUED_GRACE_MS, { hook_event_name: 'UserPromptSubmit', prompt: 'next' })])
  assert.equal(held.totals.turnsEnded, 1)
  const standing = run([ev('a', 2000, done)], { now: 2000 + QUEUED_GRACE_MS })
  assert.equal(standing.totals.turnsEnded, 1)
  const young = run([ev('a', 2000, done)], { now: 2000 + QUEUED_GRACE_MS - 1 })
  assert.equal(young.totals.turnsEnded, 0)
})

test('a failed turn is a failure, not a turn ended', () => {
  const d = run([ev('a', 2000, { hook_event_name: 'StopFailure', error: 'rate_limit' })])
  assert.equal(d.totals.failures, 1)
  assert.equal(d.totals.turnsEnded, 0)
})

test('a question that arrives as two events is one stop; so is a plan', () => {
  const d = run([
    ev('a', 2000, { hook_event_name: 'PreToolUse', ...ask }),
    ev('a', 2001, { hook_event_name: 'PermissionRequest', ...ask }),
    ev('b', 3000, { hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan: 'Do it' } }),
  ])
  assert.equal(d.totals.stops, 2)
  assert.equal(d.projects[0]?.sessions.find((s) => s.id === 'a')?.stops, 1)
})

test('a permission the host answered at once is not a stop', () => {
  const d = run([ev('a', 2000, { hook_event_name: 'PermissionRequest', ...bash }), ev('a', 2005, { hook_event_name: 'PostToolUse', tool_name: 'Bash' })])
  assert.equal(d.totals.stops, 0)
})

test('a permission that lasted is a stop: answered late, firmed, or still standing', () => {
  const late = run([ev('a', 2000, { hook_event_name: 'PermissionRequest', ...bash }), ev('a', 2000 + PERMISSION_GRACE_MS, { hook_event_name: 'PostToolUse', tool_name: 'Bash' })])
  assert.equal(late.totals.stops, 1)
  const firm = run([
    ev('a', 2000, { hook_event_name: 'PermissionRequest', ...bash }),
    ev('a', 2100, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Waiting' }),
    ev('a', 2200, { hook_event_name: 'PostToolUse', tool_name: 'Bash' }),
  ])
  assert.equal(firm.totals.stops, 1)
  const standing = run([ev('a', 2000, { hook_event_name: 'PermissionRequest', ...bash })], { now: 2000 + PERMISSION_GRACE_MS })
  assert.equal(standing.totals.stops, 1)
  const young = run([ev('a', 2000, { hook_event_name: 'PermissionRequest', ...bash })], { now: 2000 + PERMISSION_GRACE_MS - 1 })
  assert.equal(young.totals.stops, 0)
})

test('a session is started when it first appeared after since, ended when it finishes ended', () => {
  const d = run([ev('a', 2000, { hook_event_name: 'SessionEnd', reason: 'other' }), ev('b', 2000, { hook_event_name: 'SessionStart' })], {
    sessions: { a: { project: 'lab', title: 'Alpha', firstEventAt: 500 }, b: { project: 'lab', title: 'Beta', firstEventAt: 1500 } },
  })
  const [first, second] = d.projects[0]?.sessions ?? []
  assert.equal(first?.id, 'a')
  assert.equal(first?.ended, true)
  assert.equal(first?.started, false)
  assert.equal(second?.id, 'b')
  assert.equal(second?.started, true)
  assert.equal(second?.ended, false)
  assert.equal(d.totals.started, 1)
  assert.equal(d.totals.ended, 1)
})

test('a session sessionOf does not know is left out whole', () => {
  const d = run([ev('zzz', 2000, { hook_event_name: 'StopFailure', error: 'x' })])
  assert.equal(d.projects.length, 0)
  assert.equal(d.totals.failures, 0)
})

test('with no since the digest is empty', () => {
  const d = run([ev('a', 2000, { hook_event_name: 'StopFailure', error: 'x' })], { since: null })
  assert.deepEqual(d, { since: null, until: NOW, totals: { failures: 0, stops: 0, turnsEnded: 0, started: 0, ended: 0, projects: 0, sessions: 0 }, projects: [] })
})

test('quiet sessions and projects are left out; the rest is totalled', () => {
  const d = run([
    ev('a', 2000, done),
    ev('b', 2000, done),
    ev('b', 2100, { hook_event_name: 'UserPromptSubmit', prompt: 'more' }),
    ev('b', 2200, { hook_event_name: 'StopFailure', error: 'x' }),
    ev('c', 2000, { hook_event_name: 'UserPromptSubmit', prompt: 'work' }),
  ])
  assert.deepEqual(d.projects.map((p) => p.project), ['lab'])
  assert.deepEqual(d.projects[0]?.sessions.map((s) => s.id), ['b', 'a'])
  assert.deepEqual(d.totals, { failures: 1, stops: 0, turnsEnded: 1, started: 0, ended: 0, projects: 1, sessions: 2 })
  assert.equal(d.until, NOW)
  assert.equal(d.since, SINCE)
})

test('projects and sessions order by failures, stops, turns ended, then name', () => {
  const d = run([ev('c', 2000, { hook_event_name: 'StopFailure', error: 'x' }), ev('b', 2000, done), ev('a', 2000, done)])
  assert.deepEqual(d.projects.map((p) => p.project), ['site', 'lab'])
  assert.deepEqual(d.projects[1]?.sessions.map((s) => s.title), ['Alpha', 'Beta'])
})

test('the store hands back events after a time, without the inbox marks, and remembers when you looked', () => {
  const store = new Store(':memory:')
  assert.equal(store.looked(), null)
  store.ingest({ hook_event_name: 'UserPromptSubmit', session_id: 'a', prompt: 'x' }, 'claude-code', 1000)
  store.ingest({ hook_event_name: 'Inbox.Seen', session_id: 'a' }, 'inbox', 1500)
  store.ingest({ hook_event_name: 'Stop', session_id: 'a' }, 'claude-code', 2000)
  assert.deepEqual(store.eventsSince(1000).map((e) => [e.at, e.payload.hook_event_name]), [[2000, 'Stop']])
  assert.deepEqual(store.eventsSince(0).map((e) => e.at), [1000, 2000])
  store.setLooked(1234)
  assert.equal(store.looked(), 1234)
  store.setLooked(5678)
  assert.equal(store.looked(), 5678)
  store.close()
})
