import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trailKind } from '../src/describe.ts'
import { Store } from '../src/store.ts'
import type { HookEvent } from '../src/types.ts'

const SID = 's1'
const ev = (hook_event_name: string, more: Record<string, unknown> = {}): HookEvent => ({ session_id: SID, hook_event_name, cwd: 'C:\\src\\lab', ...more }) as HookEvent

// One session: a prompt, three batches, a subagent that works, a permission, a turn's end, a wake-up.
function busy(): Store {
  const store = new Store(':memory:')
  const steps: HookEvent[] = [
    ev('UserPromptSubmit', { prompt: 'Ship the fix' }),
    ev('PostToolBatch'),
    ev('SubagentStart', { agent_id: 'a1', agent_type: 'general-purpose' }),
    ev('PostToolBatch', { agent_id: 'a1', agent_type: 'general-purpose' }),
    ev('PostToolBatch'),
    ev('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'git push' } }),
    ev('PostToolBatch'),
    ev('SubagentStop', { agent_id: 'a1', agent_type: 'general-purpose' }),
    ev('Stop', { last_assistant_message: 'Shipped.' }),
    ev('UserPromptSubmit', { prompt: '<task-notification>\n<summary>The build finished</summary>\n</task-notification>' }),
  ]
  let at = 1000
  for (const e of steps) store.ingest(e, 'test', (at += 1000))
  return store
}

test('every event has one kind, taken from its name and who sent it', () => {
  assert.equal(trailKind('UserPromptSubmit', null, 'Ship the fix'), 'you')
  assert.equal(trailKind('UserPromptSubmit', null, '<task-notification>done</task-notification>'), 'turn')
  assert.equal(trailKind('UserPromptSubmit', null, '<agent-message from="a1">report</agent-message>'), 'turn')
  assert.equal(trailKind('Inbox.Seen', null), 'you')
  for (const name of ['Stop', 'StopFailure', 'SessionStart', 'SessionEnd']) assert.equal(trailKind(name, null), 'turn', name)
  for (const name of ['PermissionRequest', 'PermissionDenied', 'Notification', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure']) assert.equal(trailKind(name, null), 'need', name)
  assert.equal(trailKind('PostToolBatch', null), 'tool')
  // Anything a subagent sent is the agent's, whatever the event.
  assert.equal(trailKind('PostToolBatch', 'a1'), 'agent')
  assert.equal(trailKind('Stop', 'a1'), 'agent')
  assert.equal(trailKind('SubagentStop', null), 'agent')
  assert.equal(trailKind('SomethingNew', null), 'tool')
})

test('the counts cover every event once', () => {
  const store = busy()
  assert.deepEqual(store.trailCounts(SID), { you: 1, turn: 2, need: 1, agent: 3, tool: 3 })
  assert.deepEqual(store.trailCounts('nobody'), { you: 0, turn: 0, need: 0, agent: 0, tool: 0 })
})

test('a page holds only the kinds asked for, newest first', () => {
  const store = busy()
  const key = store.trailPage(SID, { kinds: ['you', 'turn', 'need'] })
  assert.deepEqual(key.items.map((t) => t.event), ['UserPromptSubmit', 'Stop', 'PermissionRequest', 'UserPromptSubmit'])
  assert.deepEqual(key.items.map((t) => t.kind), ['turn', 'turn', 'need', 'you'])
  assert.equal(key.more, false)

  const all = store.trailPage(SID)
  assert.equal(all.items.length, 10)
  assert.equal(all.more, false)
  assert.equal(store.trail(SID, 3).length, 3)
})

test('a full page says there is more, and the next page starts where it stopped', () => {
  const store = busy()
  const first = store.trailPage(SID, { kinds: ['tool', 'agent'], limit: 4 })
  assert.equal(first.items.length, 4)
  assert.equal(first.more, true)

  const last = first.items.at(-1)
  assert.ok(last)
  const rest = store.trailPage(SID, { kinds: ['tool', 'agent'], limit: 4, before: last.id })
  assert.equal(rest.items.length, 2)
  assert.equal(rest.more, false)
  assert.ok(rest.items.every((t) => t.id < last.id))

  // Exactly as many as asked for is not "more".
  assert.equal(store.trailPage(SID, { kinds: ['tool'], limit: 3 }).more, false)
})

test('one event comes back whole, and a missing one is null', () => {
  const store = busy()
  const first = store.trailPage(SID).items.at(-1)
  assert.ok(first)
  const e = store.event(first.id)
  assert.equal(e?.event, 'UserPromptSubmit')
  assert.equal(e?.session, SID)
  assert.equal((e?.payload as { prompt?: string }).prompt, 'Ship the fix')
  assert.equal(store.event(999_999), null)
})
