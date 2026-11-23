import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { reduce } from '../src/reduce.ts'
import type { HookEvent, SessionState } from '../src/types.ts'

// Real hook posts, captured by scripts/probes/hook-probe.mjs from `claude -p` runs.
function fixture(name: string): Array<{ at: number; body: HookEvent }> {
  return JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
}

function replay(events: Array<{ at: number; body: HookEvent }>, count = events.length): SessionState {
  let s: SessionState | undefined
  for (const { at, body } of events.slice(0, count)) s = reduce(s, body, at)
  assert.ok(s)
  return s
}

// Captured from a desktop app session by scripts/probes/journal-peek.mjs --json.
test('real desktop turn: the app guessing the next prompt changes nothing', () => {
  const events = fixture('desktop-turn-end')
  assert.deepEqual(events.map((e) => e.body.hook_event_name), ['Stop', 'SubagentStop', 'UserPromptSubmit'])
  const [stop, guess] = events
  assert.ok(stop && guess)
  assert.equal(guess.body.agent_type, '')

  const stopped = replay(events, 1)
  assert.equal(stopped.need?.kind, 'turn_end')

  // A real subagent still running, and a row the developer just put away.
  const before: SessionState = { ...stopped, subagents: 1, forgottenAt: stop.at + 1 }
  const after = reduce(before, guess.body, guess.at)
  assert.deepEqual(after, before)

  const next = replay(events)
  assert.equal(next.status, 'working')
  assert.equal(next.title, 'Project path forward')
  assert.equal(next.turns, 1)
})

const SID = 's1'
function run(...steps: Array<Partial<HookEvent> & { hook_event_name: string }>): SessionState {
  let s: SessionState | undefined
  let at = 1000
  for (const step of steps) s = reduce(s, { session_id: SID, cwd: 'C:\\src\\lab', ...step }, (at += 1000))
  assert.ok(s)
  return s
}

const prompt = { hook_event_name: 'UserPromptSubmit', prompt: 'Ship the fix' }
const bash = { tool_name: 'Bash', tool_input: { command: 'git push origin main', description: 'Push' } }

test('real run: a permission request nobody answers, then the turn ends', () => {
  const events = fixture('probe-permission')
  const names = events.map((e) => e.body.hook_event_name)
  assert.deepEqual(names, ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolBatch', 'PreToolUse', 'PermissionRequest', 'PostToolBatch', 'Stop', 'SessionEnd'])

  const asked = replay(events, 6)
  assert.equal(asked.status, 'waiting')
  assert.equal(asked.need?.kind, 'permission')
  assert.equal(asked.need?.provisional, true)
  assert.equal(asked.need?.headline, 'Run: mkdir made-by-probe')
  assert.equal(asked.need?.tool, 'Bash')

  const refused = replay(events, 7)
  assert.equal(refused.need, null)
  assert.equal(refused.status, 'working')

  const stopped = replay(events, 8)
  assert.equal(stopped.need?.kind, 'turn_end')
  assert.match(stopped.need?.headline ?? '', /^I read note\.txt/)
  assert.equal(stopped.ended, false)

  const ended = replay(events)
  assert.equal(ended.ended, true)
  assert.equal(ended.need?.kind, 'turn_end')
  assert.equal(ended.turns, 1)
  assert.equal(ended.cwd, 'C:\\src\\onetool\\sandbox\\hook-probe')
})

test('real run: a background command reports back as a prompt the developer never typed', () => {
  const events = fixture('probe-background')
  const firstStop = events.findIndex((e) => e.body.hook_event_name === 'Stop')

  const stopped = replay(events, firstStop + 1)
  assert.deepEqual(stopped.background, ['shell: node -e "setTimeout(()=>{},15000)"'])
  // A shell may never end, so it does not hold the turn open.
  assert.equal(stopped.need?.kind, 'turn_end')
  assert.equal(stopped.need?.headline, 'started')

  const woken = replay(events, firstStop + 2)
  assert.equal(woken.status, 'working')
  assert.equal(woken.need, null)
  assert.equal(woken.turns, 1)
  assert.match(woken.lastPrompt ?? '', /^Use the Bash tool/)

  const done = replay(events)
  assert.equal(done.need?.kind, 'turn_end')
  assert.deepEqual(done.background, [])
})

test('real run: a subagent left running keeps the turn going', () => {
  const events = fixture('probe-subagent')
  const start = events.findIndex((e) => e.body.hook_event_name === 'SubagentStart')
  const firstStop = events.findIndex((e) => e.body.hook_event_name === 'Stop')
  const subStop = events.findIndex((e) => e.body.hook_event_name === 'SubagentStop')

  assert.equal(replay(events, start + 1).subagents, 1)

  const stopped = replay(events, firstStop + 1)
  assert.equal(stopped.status, 'working')
  assert.equal(stopped.need, null)
  assert.deepEqual(stopped.background, ['subagent: Read note.txt first word'])

  assert.equal(replay(events, subStop + 1).subagents, 0)

  const done = replay(events)
  assert.equal(done.need?.kind, 'turn_end')
  assert.equal(done.need?.headline, 'birch')
  assert.equal(done.turns, 1)
})

test('a prompt starts work and clears what was waiting', () => {
  const s = run(prompt, { hook_event_name: 'Stop', last_assistant_message: 'Done.' }, { hook_event_name: 'UserPromptSubmit', prompt: 'Next' })
  assert.equal(s.status, 'working')
  assert.equal(s.need, null)
  assert.equal(s.turns, 2)
  assert.equal(s.lastPrompt, 'Next')
})

test('the final message gives the headline, and its closing question the ask', () => {
  const s = run(prompt, { hook_event_name: 'Stop', last_assistant_message: '## Result\n\n**Fixed** the `parser`.\n\n- one\n- two\n\nWhich do I start on?' })
  assert.equal(s.need?.headline, 'Result')
  assert.equal(s.need?.ask, 'Which do I start on?')
  assert.equal(s.lastMessage?.startsWith('## Result'), true)
})

test('a permission request is provisional until the vendor says it has been waiting', () => {
  const asked = run(prompt, { hook_event_name: 'PermissionRequest', ...bash })
  assert.equal(asked.need?.provisional, true)
  assert.equal(asked.need?.headline, 'Run: git push origin main')
  assert.equal(asked.need?.detail, 'Push\n\ngit push origin main')

  const confirmed = run(prompt, { hook_event_name: 'PermissionRequest', ...bash }, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })
  assert.equal(confirmed.need?.provisional, false)
  assert.equal(confirmed.need?.headline, 'Run: git push origin main')
  assert.equal(confirmed.need?.since, 3000)
})

test('a permission notice with no request before it still raises the need', () => {
  const s = run(prompt, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })
  assert.equal(s.need?.kind, 'permission')
  assert.equal(s.need?.provisional, false)
  assert.equal(s.need?.headline, 'Claude needs your permission to use Bash')
})

test('the batch coming back settles a permission need, for the agent that asked only', () => {
  const settled = run(prompt, { hook_event_name: 'PermissionRequest', ...bash }, { hook_event_name: 'PostToolBatch' })
  assert.equal(settled.need, null)
  assert.equal(settled.status, 'working')

  const other = run(prompt, { hook_event_name: 'PermissionRequest', ...bash, agent_id: 'a1' }, { hook_event_name: 'PostToolBatch' }, { hook_event_name: 'PostToolBatch', agent_id: 'a2' })
  assert.equal(other.need?.kind, 'permission')
  assert.equal(other.need?.agent, 'a1')

  const own = run(prompt, { hook_event_name: 'PermissionRequest', ...bash, agent_id: 'a1' }, { hook_event_name: 'PostToolBatch', agent_id: 'a1' })
  assert.equal(own.need, null)
})

test('a subagent waiting on permission survives the developer typing in the main thread', () => {
  const s = run(prompt, { hook_event_name: 'PermissionRequest', ...bash, agent_id: 'a1' }, { hook_event_name: 'UserPromptSubmit', prompt: 'Also check the docs' })
  assert.equal(s.need?.kind, 'permission')
  assert.equal(s.status, 'waiting')
})

test('a question raises once and clears when it is answered', () => {
  const ask = { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which database?', options: [{ label: 'SQLite', description: 'One file' }, { label: 'Postgres' }] }] } }
  const asked = run(prompt, { hook_event_name: 'PreToolUse', ...ask }, { hook_event_name: 'PermissionRequest', ...ask })
  assert.equal(asked.need?.kind, 'question')
  assert.equal(asked.need?.headline, 'Which database?')
  assert.equal(asked.need?.detail, 'Which database?\n  - SQLite: One file\n  - Postgres')
  assert.equal(asked.need?.since, 3000)

  const answered = run(prompt, { hook_event_name: 'PreToolUse', ...ask }, { hook_event_name: 'PostToolUse', ...ask })
  assert.equal(answered.need, null)
  assert.equal(answered.status, 'working')
})

test('a plan waits for approval', () => {
  const s = run(prompt, { hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode', tool_input: { plan: '# Move the journal\n\n1. Add the table' } })
  assert.equal(s.need?.kind, 'plan')
  assert.equal(s.need?.headline, 'Plan ready: Move the journal')
})

test('a failed turn is a need of its own', () => {
  const s = run(prompt, { hook_event_name: 'StopFailure', error: 'rate_limit', error_details: 'Usage limit reached' })
  assert.equal(s.need?.kind, 'failure')
  assert.equal(s.need?.headline, 'Stopped on an error: rate limit')
  assert.equal(s.need?.detail, 'Usage limit reached')
})

test('work after a stop means the turn went on', () => {
  const s = run(prompt, { hook_event_name: 'Stop', last_assistant_message: 'Done.' }, { hook_event_name: 'PostToolBatch' })
  assert.equal(s.status, 'working')
  assert.equal(s.need, null)

  // A subagent still busy after the main thread stopped changes nothing.
  const sub = run(prompt, { hook_event_name: 'Stop', last_assistant_message: 'Done.' }, { hook_event_name: 'PostToolBatch', agent_id: 'a1' })
  assert.equal(sub.need?.kind, 'turn_end')
})

test('when the session ends nobody is left to answer a stopped agent', () => {
  const blocked = run(prompt, { hook_event_name: 'PermissionRequest', ...bash }, { hook_event_name: 'SessionEnd', reason: 'other' })
  assert.equal(blocked.need, null)
  assert.equal(blocked.status, 'idle')
  assert.equal(blocked.ended, true)

  const resumed = run(prompt, { hook_event_name: 'Stop', last_assistant_message: 'Done.' }, { hook_event_name: 'SessionEnd', reason: 'other' }, { hook_event_name: 'UserPromptSubmit', prompt: 'More' })
  assert.equal(resumed.ended, false)
  assert.equal(resumed.status, 'working')
})

test("the developer's marks change nothing about the session", () => {
  const stopped = run(prompt, { hook_event_name: 'Stop', last_assistant_message: 'Done.' })
  const seen = reduce(stopped, { hook_event_name: 'Inbox.Seen', session_id: SID }, 9000)
  assert.equal(seen.seenAt, 9000)
  assert.equal(seen.lastEventAt, stopped.lastEventAt)
  assert.equal(seen.events, stopped.events)
  assert.deepEqual(seen.need, stopped.need)

  assert.equal(reduce(seen, { hook_event_name: 'Inbox.Unseen', session_id: SID }, 9500).seenAt, 0)
  assert.equal(reduce(seen, { hook_event_name: 'Inbox.Snooze', session_id: SID, until: 99000 }, 9500).snoozeUntil, 99000)

  const forgotten = reduce(seen, { hook_event_name: 'Inbox.Forget', session_id: SID }, 9500)
  assert.equal(forgotten.forgottenAt, 9500)
  // Any new event brings it back.
  assert.equal(reduce(forgotten, { hook_event_name: 'UserPromptSubmit', session_id: SID, prompt: 'Again' }, 9900).forgottenAt, 0)
})

test('the first folder a session reports is its home', () => {
  const s = run(prompt, { hook_event_name: 'PostToolBatch', cwd: 'C:\\src\\lab\\packages\\x' })
  assert.equal(s.cwd, 'C:\\src\\lab')
})

// The rules below had no test until scripts/mutants.mjs broke each one and nothing failed.

const stopped = { hook_event_name: 'Stop', last_assistant_message: 'Done.' }
const request = { hook_event_name: 'PermissionRequest', ...bash }
const confirmed = { hook_event_name: 'Notification', notification_type: 'permission_prompt' }

test('every event is counted', () => {
  assert.equal(run(prompt, stopped).events, 2)
})

test("a subagent's transcript, mode and prompt do not replace the session's", () => {
  const s = run(
    { ...prompt, transcript_path: 'main.jsonl', permission_mode: 'auto' },
    { hook_event_name: 'PostToolBatch', agent_id: 'a1', transcript_path: 'agent.jsonl', permission_mode: 'plan' },
    { hook_event_name: 'UserPromptSubmit', agent_id: 'a1', prompt: 'An inner prompt' },
  )
  assert.equal(s.transcriptPath, 'main.jsonl')
  assert.equal(s.permissionMode, 'auto')
  assert.equal(s.turns, 1)
  assert.equal(s.lastPrompt, 'Ship the fix')
})

test('the model the session starts with is kept', () => {
  assert.equal(run({ hook_event_name: 'SessionStart', model: 'claude-test' }).model, 'claude-test')
})

test('a confirmed prompt raised again stays confirmed', () => {
  const s = run(prompt, request, confirmed, request)
  assert.equal(s.need?.kind, 'permission')
  assert.equal(s.need?.provisional, false)
})

test('a batch coming back does not clear a failed turn', () => {
  const s = run(prompt, { hook_event_name: 'StopFailure', error: 'server_error' }, { hook_event_name: 'PostToolBatch' })
  assert.equal(s.need?.kind, 'failure')
  assert.equal(s.status, 'waiting')
})

test('a result for another tool does not settle a waiting permission', () => {
  const s = run(prompt, request, { hook_event_name: 'PostToolUse', tool_name: 'Read' })
  assert.equal(s.need?.kind, 'permission')
})

test('a refusal settles the permission it refused', () => {
  const s = run(prompt, request, { hook_event_name: 'PermissionDenied', tool_name: 'Bash' })
  assert.equal(s.need, null)
  assert.equal(s.status, 'working')
})

test('a tool starting or finishing after a stop means the turn went on', () => {
  for (const hook_event_name of ['PreToolUse', 'PostToolUse']) {
    const s = run(prompt, stopped, { hook_event_name, tool_name: 'Bash' })
    assert.equal(s.need, null, hook_event_name)
    assert.equal(s.status, 'working', hook_event_name)
  }
})

test('a connected tool asking for input is a question until it is answered', () => {
  const asked = run(prompt, { hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'Pick a repo' })
  assert.equal(asked.need?.kind, 'question')
  assert.equal(asked.need?.tool, 'elicitation')
  assert.equal(asked.need?.headline, 'Pick a repo')

  const answered = run(prompt, { hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'Pick a repo' }, { hook_event_name: 'Notification', notification_type: 'elicitation_complete' })
  assert.equal(answered.need, null)
  assert.equal(answered.status, 'working')
})

test('an agent that needs input is a question', () => {
  const s = run(prompt, { hook_event_name: 'Notification', notification_type: 'agent_needs_input', message: 'Which branch?' })
  assert.equal(s.need?.kind, 'question')
  assert.equal(s.need?.tool, 'agent')
})

test("a subagent's stop or failure is not the session's", () => {
  const stop = run(prompt, { ...stopped, agent_id: 'a1' })
  assert.equal(stop.need, null)
  assert.equal(stop.status, 'working')

  const failure = run(prompt, { hook_event_name: 'StopFailure', error: 'server_error', agent_id: 'a1' })
  assert.equal(failure.need, null)
  assert.equal(failure.status, 'working')
})

test('the count of running agents never goes below zero', () => {
  const s = run(prompt, { hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'general-purpose' })
  assert.equal(s.subagents, 0)
})

// Seen in a real desktop session: four subagents handed back, each as a prompt nobody typed.
test('a subagent handing back is not a turn of the developer', () => {
  const s = run(prompt, stopped, { hook_event_name: 'UserPromptSubmit', prompt: '<agent-message from="a1b2c3">\n[Subagent hand-back] The report follows.\n</agent-message>' })
  assert.equal(s.turns, 1)
  assert.equal(s.lastPrompt, 'Ship the fix')
  assert.equal(s.status, 'working')
})

// A wake names the task that ended. Shapes from real captures: probe-background.json for a shell,
// the journal's workflow wakes for a workflow (scripts/probes/README.md, workflow-live.mjs).
const left = {
  hook_event_name: 'Stop',
  last_assistant_message: 'Started both.',
  background_tasks: [
    { id: 'wf1', type: 'workflow', status: 'running', description: 'sdd-wave', name: 'sdd-wave' },
    { id: 'bg2', type: 'shell', status: 'running', description: 'npm run dev', command: 'npm run dev' },
  ],
}
const wake = (id: string, status: string): { hook_event_name: string; prompt: string } => ({
  hook_event_name: 'UserPromptSubmit',
  prompt: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>${status}</status>\n<summary>It ${status}</summary>\n</task-notification>`,
})

test('a wake that says a task ended takes it out of what was left running, and leaves the rest', () => {
  assert.deepEqual(run(prompt, left).background, ['workflow: sdd-wave', 'shell: npm run dev'])
  for (const status of ['completed', 'failed', 'killed']) {
    const s = run(prompt, left, wake('wf1', status))
    assert.deepEqual(s.background, ['shell: npm run dev'], status)
    assert.deepEqual(s.backgroundIds, ['bg2'], status)
    assert.equal(s.turns, 1)
  }
  assert.deepEqual(run(prompt, left, wake('wf1', 'completed'), wake('bg2', 'completed')).background, [])
})

test('a wake for a task not listed, one that has not ended, or a hand-back takes nothing out', () => {
  const both = ['workflow: sdd-wave', 'shell: npm run dev']
  assert.deepEqual(run(prompt, left, wake('other', 'completed')).background, both)
  assert.deepEqual(run(prompt, left, wake('wf1', 'running')).background, both)
  assert.deepEqual(run(prompt, left, { hook_event_name: 'UserPromptSubmit', prompt: '<agent-message from="wf1">\n<task-id>wf1</task-id><status>completed</status>\n</agent-message>' }).background, both)
  // The developer quoting a notification is not a wake.
  assert.deepEqual(run(prompt, left, { hook_event_name: 'UserPromptSubmit', prompt: 'what is <task-notification><task-id>wf1</task-id><status>completed</status>' }).background, both)
})

test('the next Stop restates what is left running, ids and all', () => {
  const s = run(prompt, left, wake('wf1', 'completed'), { hook_event_name: 'Stop', last_assistant_message: 'Done.', background_tasks: [{ id: 'bg9', type: 'shell', status: 'running', description: 'tail' }] })
  assert.deepEqual(s.background, ['shell: tail'])
  assert.deepEqual(s.backgroundIds, ['bg9'])
  assert.deepEqual(run(prompt, left, { hook_event_name: 'SessionEnd', reason: 'exit' }).backgroundIds, [])
})
