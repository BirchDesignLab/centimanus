import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reduce } from '../src/reduce.ts'
import type { DesktopInfo, HookEvent, RunSummary, SessionState } from '../src/types.ts'
import type { SessionCost } from '../src/cost.ts'
import { buildDetail, buildInbox, HEADLESS_GRACE_MS, PERMISSION_GRACE_MS, QUEUED_GRACE_MS, RECENT_WINDOW_MS, toRow } from '../src/view.ts'
import type { ViewContext } from '../src/view.ts'

const T0 = 1_000_000

function session(id: string, ...steps: Array<Partial<HookEvent> & { hook_event_name: string }>): SessionState {
  let s: SessionState | undefined
  let at = T0
  for (const step of steps) s = reduce(s, { session_id: id, cwd: `C:\\src\\${id}`, ...step }, (at += 1000))
  assert.ok(s)
  return s
}

const info = (over: Partial<DesktopInfo> = {}): DesktopInfo => ({ localId: 'local_x', title: 'Portal Stage 6', cwd: 'C:\\src\\lab', focusedAt: 0, archived: false, link: 'claude://claude.ai/epitaxy/local_x', ...over })

// Every session the developer's own, unless a test says otherwise.
const ctx = (now: number, over: Partial<ViewContext> = {}): ViewContext => ({ now, desktop: () => null, desktopKnown: false, ...over })

const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'Ship the fix' }
const stop = { hook_event_name: 'Stop', last_assistant_message: 'Shipped.' }
const ask = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'git push' } }

test('a young permission request still counts as working', () => {
  const s = session('a', prompt, ask)
  const since = s.need?.since ?? 0
  assert.equal(toRow(s, ctx(since + 1000))?.group, 'working')
  assert.equal(toRow(s, ctx(since + PERMISSION_GRACE_MS))?.group, 'needs')
})

test("the vendor's own notice ends the wait at once", () => {
  const s = session('a', prompt, ask, { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
  const row = toRow(s, ctx((s.need?.since ?? 0) + 2500))
  assert.equal(row?.group, 'needs')
  assert.equal(row?.kind, 'permission')
  assert.equal(row?.headline, 'Run: git push')
})

test('a finished turn is your move until it is seen', () => {
  const s = session('a', prompt, stop)
  const now = s.lastEventAt + 60_000
  const row = toRow(s, ctx(now))
  assert.equal(row?.group, 'move')
  assert.equal(row?.headline, 'Shipped.')

  const seen = reduce(s, { hook_event_name: 'Inbox.Seen', session_id: 'a' }, now)
  const after = toRow(seen, ctx(now + 1))
  assert.equal(after?.group, 'recent')
  assert.equal(after?.seen, true)
})

// A prompt queued in the desktop app landed 360 ms after Stop in a real session.
test('a turn that only just ended is not your move yet', () => {
  const s = session('a', prompt, stop)
  const since = s.need?.since ?? 0
  assert.equal(toRow(s, ctx(since + 360))?.group, 'working')
  assert.equal(toRow(s, ctx(since + QUEUED_GRACE_MS))?.group, 'move')

  const queued = reduce(s, { session_id: 'a', hook_event_name: 'UserPromptSubmit', prompt: 'And the next thing' }, since + 360)
  const row = toRow(queued, ctx(since + QUEUED_GRACE_MS))
  assert.equal(row?.group, 'working')
  assert.equal(row?.headline, 'And the next thing')
})

test('looking at the session in the desktop app counts as seeing it', () => {
  const s = session('a', prompt, stop)
  const since = s.need?.since ?? 0
  const before = toRow(s, ctx(since + 5000, { desktopKnown: true, desktop: () => info({ focusedAt: since - 1 }) }))
  assert.equal(before?.group, 'move')
  assert.equal(before?.title, 'Portal Stage 6')
  assert.equal(before?.project, 'lab')
  assert.equal(before?.link, 'claude://claude.ai/epitaxy/local_x')

  const after = toRow(s, ctx(since + 5000, { desktopKnown: true, desktop: () => info({ focusedAt: since + 1 }) }))
  assert.equal(after?.group, 'recent')
})

test('a stopped agent stays listed after it is seen, marked as seen', () => {
  const s = session('a', prompt, ask, { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
  const since = s.need?.since ?? 0
  const row = toRow(s, ctx(since + 9000, { desktopKnown: true, desktop: () => info({ focusedAt: since + 100 }) }))
  assert.equal(row?.group, 'needs')
  assert.equal(row?.seen, true)
})

test('a headless run never becomes the developer’s move', () => {
  const known = { desktopKnown: true, desktop: () => null }
  const running = session('h', prompt)
  assert.equal(toRow(running, ctx(running.lastEventAt + 1, known))?.group, 'runs')

  const stopped = session('h', prompt, stop)
  const since = stopped.need?.since ?? 0
  assert.equal(toRow(stopped, ctx(since + 100, known))?.group, 'runs')
  // Past the grace and still open: someone is sitting at a terminal.
  assert.equal(toRow(stopped, ctx(since + HEADLESS_GRACE_MS, known))?.group, 'move')

  const ended = session('h', prompt, stop, { hook_event_name: 'SessionEnd', reason: 'other' })
  assert.equal(toRow(ended, ctx(ended.lastEventAt + 100, known)), null)
})

test('a seen session stays under Recent for six hours, then goes quiet', () => {
  const s = reduce(session('a', prompt, stop), { hook_event_name: 'Inbox.Seen', session_id: 'a' }, T0 + 5000)
  const last = s.lastEventAt
  assert.equal(toRow(s, ctx(last + RECENT_WINDOW_MS - 1))?.group, 'recent')
  assert.equal(toRow(s, ctx(last + RECENT_WINDOW_MS))?.group, 'quiet')
  // Idle with nothing to see counts the same way.
  const idle = session('i', prompt, stop, { hook_event_name: 'SessionEnd', reason: 'other' })
  const seenIdle = reduce(idle, { hook_event_name: 'Inbox.Seen', session_id: 'i' }, idle.lastEventAt + 1)
  assert.equal(toRow(seenIdle, ctx(seenIdle.lastEventAt + 60_000))?.group, 'recent')
  assert.equal(toRow(seenIdle, ctx(seenIdle.lastEventAt + RECENT_WINDOW_MS))?.group, 'quiet')
})

test('a session known only by its end, as when the app closes, is quiet and not recent', () => {
  const closed = session('c', { hook_event_name: 'SessionEnd', reason: 'other' })
  assert.equal(toRow(closed, ctx(closed.lastEventAt + 60_000))?.group, 'quiet')
  // An old session the app closes again does not come back as recent.
  const old = session('o', prompt, stop)
  const later = reduce(old, { hook_event_name: 'SessionEnd', session_id: 'o', reason: 'other' }, old.lastEventAt + RECENT_WINDOW_MS + 1)
  const seen = reduce(later, { hook_event_name: 'Inbox.Seen', session_id: 'o' }, later.lastEventAt + 1)
  assert.equal(toRow(seen, ctx(later.lastEventAt + 60_000))?.group, 'quiet')
})

test('snoozed, archived and forgotten sessions leave the list', () => {
  const s = session('a', prompt, stop)
  const now = s.lastEventAt + 5000
  const snoozed = reduce(s, { hook_event_name: 'Inbox.Snooze', session_id: 'a', until: now + 60_000 }, now)
  assert.equal(toRow(snoozed, ctx(now + 1))?.group, 'quiet')
  assert.equal(toRow(snoozed, ctx(now + 60_001))?.group, 'move')

  assert.equal(toRow(s, ctx(now, { desktopKnown: true, desktop: () => info({ archived: true }) })), null)
  assert.equal(toRow(reduce(s, { hook_event_name: 'Inbox.Forget', session_id: 'a' }, now), ctx(now + 1)), null)
})

test('a worktree is named by its project and branch', () => {
  let s: SessionState | undefined
  s = reduce(s, { hook_event_name: 'UserPromptSubmit', session_id: 'w', cwd: 'C:\\src\\lab\\.claude\\worktrees\\lab-page-8b63', prompt: 'Plan the page' }, T0)
  const row = toRow(s, ctx(T0 + 1))
  assert.equal(row?.project, 'lab')
  assert.equal(row?.branch, 'lab-page-8b63')
  assert.equal(row?.title, 'Plan the page')
})

test('the inbox lists stopped agents first, then finished turns, then the rest', () => {
  const blocked = session('blocked', prompt, ask, { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
  const failed = session('failed', prompt, { hook_event_name: 'StopFailure', error: 'server_error' }, { hook_event_name: 'Notification', notification_type: 'auth_success' })
  const finished = session('finished', prompt, stop)
  const busy = session('busy', prompt)
  const seen = reduce(session('seen', prompt, stop), { hook_event_name: 'Inbox.Seen', session_id: 'seen' }, T0 + 5000)

  const inbox = buildInbox([seen, busy, finished, failed, blocked], ctx(T0 + 20_000), 7)
  assert.deepEqual(inbox.rows.map((r) => `${r.group}:${r.id}`), ['needs:failed', 'needs:blocked', 'move:finished', 'working:busy', 'recent:seen'])
  assert.deepEqual(inbox.counts, { needs: 2, move: 1, working: 1, runs: 0, recent: 1, quiet: 0, unseen: 3 })
  assert.equal(inbox.revision, 7)
})

const costOf = (tokens: number): SessionCost => {
  const none = { replies: 0, models: {} }
  return { main: none, agents: none, total: none, tokens, dollars: null, pricedAsOf: null }
}

test('cost and tokens come from the lookup, and are null without one', () => {
  const s = session('a', prompt, stop)
  const now = s.lastEventAt + 60_000
  const seen: Array<string | null> = []
  const cost = costOf(1234)
  const lookup = (p: string | null): SessionCost | null => {
    seen.push(p)
    return cost
  }
  const row = toRow(s, ctx(now, { cost: lookup }))
  assert.equal(row?.tokens, 1234)
  assert.deepEqual(seen, [s.transcriptPath])
  assert.equal(buildDetail(s, ctx(now, { cost: lookup }), [])?.cost, cost)

  assert.equal(toRow(s, ctx(now))?.tokens, null)
  assert.equal(buildDetail(s, ctx(now), [])?.cost, null)
  assert.equal(toRow(s, ctx(now, { cost: () => null }))?.tokens, null)
})

test("a session's runs come from the lookup by its id, and are empty without one", () => {
  const s = session('a', prompt, stop)
  const now = s.lastEventAt + 60_000
  const run: RunSummary = { id: 'wf_1', name: 'sdd-wave', state: 'ended', status: 'completed', startedAt: T0, endedAt: T0 + 5000, lastWordAt: T0 + 5000, agents: 3, atWork: 0, tokens: 900, noes: 1, toLookAt: 0 }
  const asked: string[] = []
  const runs = (id: string): RunSummary[] => {
    asked.push(id)
    return [run]
  }
  assert.deepEqual(buildDetail(s, ctx(now, { runs }), [])?.runs, [run])
  assert.deepEqual(asked, ['a'])
  assert.deepEqual(buildDetail(s, ctx(now), [])?.runs, [])
})
