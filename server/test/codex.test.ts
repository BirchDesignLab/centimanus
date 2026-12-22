import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createCodexLanes } from '../src/codex-lanes.ts'
import { codexEvent, freshReading, readLine, repoFromRoots, threadOf, toolLine } from '../src/codex.ts'
import type { CodexFact } from '../src/codex.ts'
import { summarize, trailKind } from '../src/describe.ts'
import { reduce } from '../src/reduce.ts'
import { Store } from '../src/store.ts'
import type { HookEvent, SessionState } from '../src/types.ts'
import { CODEX_GONE_MS, buildInbox, toRow } from '../src/view.ts'
import type { ViewContext } from '../src/view.ts'
import { stateOf } from '../../web/src/words.ts'

// A Codex lane's rollout, in the shapes of a capture of 59 real rollouts written by `codex exec`,
// cli 0.177.4 (scripts/probes/codex-rollouts.mjs, 12-16-26): each line has timestamp, ordinal,
// type and payload. Only the fields the reading uses are filled; the real first line also carries
// the instructions and account ids, which are never taken.
const ID = '01a2814e-c261-7a22-b553-530ea745332e'
const T = (s: number): string => new Date(Date.UTC(2026, 11, 17, 0, 0, s)).toISOString()
const T0 = Date.parse(T(0))
let n = 0
const line = (type: string, payload: Record<string, unknown>, s = n): string => JSON.stringify({ timestamp: T(s), ordinal: n++, type, payload })

function rollout(over: { source?: unknown; parent?: string; complete?: Record<string, unknown> | null } = {}): string[] {
  n = 0
  const out = [
    line('session_meta', {
      id: ID,
      session_id: ID,
      cwd: 'C:\\git\\mardiGras-codex-grows-my-block',
      runtime_workspace_roots: ['C:\\git\\mardiGras-codex-grows-my-block', 'C:\\git\\mardiGras\\.git'],
      originator: 'codex_exec',
      cli_version: '0.177.4',
      source: over.source ?? 'exec',
      ...(over.parent ? { parent_thread_id: over.parent } : {}),
      creator_account_id: 'never-taken',
      base_instructions: { text: 'You are Codex' },
      git: { commit_hash: '6b734ec', branch: 'codex/grows-my-block', repository_url: 'https://example.invalid/r.git' },
    }),
    line('event_msg', { type: 'task_started', turn_id: 't1', started_at: 1797465752 }),
    line('response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'You are Codex' }] }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for C:\\git\\x\n\n<INSTRUCTIONS>' }] }),
    line('turn_context', { turn_id: 't1', cwd: 'C:\\git\\mardiGras-codex-grows-my-block', model: 'gpt-6.3-astra', effort: 'high' }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Read AGENTS.md first. Then do the lane brief below.\n\n# Lane GN-A: my block\n\nBuild it.' }] }),
    line('response_item', { type: 'reasoning', summary: [] }),
    line('response_item', { type: 'custom_tool_call', name: 'exec', input: 'const r = await tools.exec_command({cmd: "git status --short"});' }),
    line('response_item', { type: 'custom_tool_call_output', output: 'lots of output' }),
    line('event_msg', { type: 'token_count' }),
    line('response_item', { type: 'function_call', name: 'shell', arguments: '{"command":["npm","test"]}' }),
  ]
  if (over.complete !== null) out.push(line('event_msg', { type: 'task_complete', turn_id: 't1', last_agent_message: 'Implemented GN3 and GN4.\nLeft unpushed.', duration_ms: 1816373, ...(over.complete ?? {}) }))
  return out
}

const facts = (lines: string[]): CodexFact[] => {
  const r = freshReading()
  for (const l of lines) readLine(r, l)
  return r.skip ? [] : r.facts
}

const lane = (lines: string[], until = Infinity): SessionState => {
  let s: SessionState | undefined
  for (const f of facts(lines)) if (f.ordinal <= until) s = reduce(s, codexEvent(ID, f), Date.parse(f.t))
  assert.ok(s)
  return s
}

const ctx = (now: number, over: Partial<ViewContext> = {}): ViewContext => ({ now, desktop: () => null, desktopKnown: true, ...over })

test('a rollout file name gives its thread id; anything else gives none', () => {
  assert.equal(threadOf(`rollout-2026-12-16T18-02-32-${ID}.jsonl`), ID)
  assert.equal(threadOf(`rollout-2026-12-16T18-02-32-${ID}.jsonl.zst`), null)
  assert.equal(threadOf('notes.jsonl'), null)
})

test('the repository is the one whose .git a workspace root is', () => {
  assert.equal(repoFromRoots(['C:\\git\\mardiGras-codex-x', 'C:\\git\\mardiGras\\.git']), 'mardiGras')
  assert.equal(repoFromRoots(['/home/me/src/lab/.git/']), 'lab')
  assert.equal(repoFromRoots(['C:\\git\\x']), null)
  assert.equal(repoFromRoots('C:\\git\\x\\.git'), null)
})

test('a tool line is the command it ran', () => {
  assert.equal(toolLine('exec', 'const r = await tools.exec_command({cmd: "git status\\n --short"});'), 'git status --short')
  assert.equal(toolLine('shell', '{"command":["npm","test"]}'), 'npm test')
  assert.equal(toolLine('shell', '{"cmd":"ls"}'), 'ls')
  assert.equal(toolLine('apply_patch', '*** Begin Patch'), 'apply_patch')
  assert.equal(toolLine('', ''), 'a tool')
  assert.equal(toolLine('exec', `{"cmd":"${'x'.repeat(300)}"}`).length, 160)
})

test('a lane rollout gives its lifecycle facts and nothing of the instructions or account', () => {
  const got = facts(rollout())
  assert.deepEqual(got.map((f) => f.kind), ['start', 'task_started', 'context', 'prompt', 'tool', 'tool', 'task_complete'])
  assert.deepEqual(got.map((f) => f.ordinal), [0, 1, 4, 5, 7, 10, 11])
  const start = got[0]
  assert.deepEqual([start?.cwd, start?.branch, start?.repo, start?.cli], ['C:\\git\\mardiGras-codex-grows-my-block', 'codex/grows-my-block', 'mardiGras', '0.177.4'])
  assert.ok(!JSON.stringify(got).includes('never-taken'))
  assert.ok(!JSON.stringify(got).includes('You are Codex'))
  assert.ok(!JSON.stringify(got).includes('lots of output'))
  // The brief is the first user message that is not Codex's own preamble.
  assert.match(String(got[3]?.prompt), /^Read AGENTS\.md first/)
  assert.deepEqual([got[4]?.tool, got[5]?.tool], ['git status --short', 'npm test'])
  assert.deepEqual([got[6]?.message, got[6]?.error, got[6]?.durationMs], ['Implemented GN3 and GN4.\nLeft unpushed.', null, 1816373])
})

test('only the first brief is taken, and only after a first line that says it is a lane', () => {
  const lines = rollout()
  const extra = JSON.stringify({ timestamp: T(99), ordinal: 99, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'second' }] } })
  assert.equal(facts([...lines, extra]).filter((f) => f.kind === 'prompt').length, 1)
  // Without its first line nothing is taken: it may be a subagent's.
  assert.deepEqual(facts(lines.slice(1)), [])
})

test('a subagent of a lane, or a session not started by codex exec, is left out', () => {
  assert.deepEqual(facts(rollout({ source: { subagent: 'review' } })), [])
  assert.deepEqual(facts(rollout({ source: 'cli' })), [])
  assert.deepEqual(facts(rollout({ parent: 'abc' })), [])
})

test('damaged lines and lines without an ordinal, time or type are passed over', () => {
  const r = freshReading()
  for (const l of ['', 'not json', '{"type":"session_meta"}', JSON.stringify({ timestamp: T(0), ordinal: -1, type: 'x', payload: {} }), JSON.stringify({ timestamp: T(0), ordinal: 1.5, type: 'x', payload: {} }), 'null']) readLine(r, l)
  assert.deepEqual(r.facts, [])
  assert.equal(r.started, false)
})

test('a task_complete error that is not a string is kept as text', () => {
  const got = facts(rollout({ complete: { error: { kind: 'usage_limit' } } }))
  assert.equal(got.at(-1)?.error, '{"kind":"usage_limit"}')
})

test('a lane is at work from its start, in its folder, titled by its brief, on its model', () => {
  const s = lane(rollout(), 7)
  assert.equal(s.status, 'working')
  assert.equal(s.ended, false)
  assert.equal(s.cwd, 'C:\\git\\mardiGras-codex-grows-my-block')
  assert.equal(s.model, 'gpt-6.3-astra')
  assert.equal(s.title, 'Lane GN-A: my block')
  assert.equal(s.turns, 1)
  assert.match(String(s.lastPrompt), /^Read AGENTS/)
  assert.equal(s.lastPromptAt, Date.parse(T(5)))
  assert.equal(s.turnStartedAt, T0)
  assert.deepEqual(s.codex, { repo: 'mardiGras', branch: 'codex/grows-my-block', effort: 'high', tool: 'git status --short', durationMs: null, thread: false, open: true, parent: null, asked: null, tokens: null })
  assert.equal(s.lastEvent, 'Codex.tool')
  assert.equal(s.events, 5)
  assert.equal(s.engine, null)
})

test('a lane is at work from its first line, before any task or tool', () => {
  const s = lane(rollout(), 0)
  assert.deepEqual([s.status, s.ended, s.turnStartedAt, s.cwd, s.title, s.model], ['working', false, T0, 'C:\\git\\mardiGras-codex-grows-my-block', null, null])
})

test('a brief with no heading is titled by its first line', () => {
  const lines = rollout()
  lines[5] = JSON.stringify({ timestamp: T(5), ordinal: 5, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the flaky test.\nThen stop.' }] } })
  assert.equal(lane(lines).title, 'Fix the flaky test.')
})

test('a lane whose task is complete has ended, needs nobody, and says what it came to', () => {
  const s = lane(rollout())
  assert.equal(s.ended, true)
  assert.equal(s.endReason, 'complete')
  assert.equal(s.need, null)
  assert.equal(s.status, 'idle')
  assert.equal(s.lastMessage, 'Implemented GN3 and GN4.\nLeft unpushed.')
  assert.equal(s.lastMessageAt, Date.parse(T(11)))
  assert.equal(s.codex?.durationMs, 1816373)
})

test('a lane that stopped on an error needs the developer', () => {
  const s = lane(rollout({ complete: { error: 'usage limit reached' } }))
  assert.equal(s.endReason, 'error')
  assert.equal(s.need?.kind, 'failure')
  assert.equal(s.need?.headline, 'Codex stopped on an error: usage limit reached')
  assert.match(String(s.need?.detail), /usage limit reached\n\nImplemented/)
  assert.equal(s.need?.since, Date.parse(T(11)))
  assert.equal(s.status, 'waiting')
})

test('a forgotten lane comes back on its next fact; task_started keeps the first start time', () => {
  let s = lane(rollout(), 4)
  s = reduce(s, { hook_event_name: 'Inbox.Forget', session_id: ID }, T0 + 50_000)
  assert.ok(s.forgottenAt > 0)
  s = reduce(s, codexEvent(ID, { ordinal: 20, t: T(60), kind: 'task_started' }), T0 + 60_000)
  assert.equal(s.forgottenAt, 0)
  assert.equal(s.turnStartedAt, T0)
  // A task_started on a lane that had ended puts it back to work.
  const done = lane(rollout())
  const again = reduce(done, codexEvent(ID, { ordinal: 30, t: T(70), kind: 'task_started' }), T0 + 70_000)
  assert.deepEqual([again.status, again.ended], ['working', false])
})

test('an empty model, effort or tool keeps what was known', () => {
  let s = lane(rollout())
  s = reduce(s, codexEvent(ID, { ordinal: 40, t: T(80), kind: 'context', model: null, effort: null }), T0 + 80_000)
  s = reduce(s, codexEvent(ID, { ordinal: 41, t: T(81), kind: 'tool', tool: '' }), T0 + 81_000)
  assert.deepEqual([s.model, s.codex?.effort, s.codex?.tool], ['gpt-6.3-astra', 'high', 'npm test'])
})

test('a lane at work is a working row under its repository, marked Codex, showing its last tool', () => {
  const s = lane(rollout(), 7)
  const row = toRow(s, ctx(Date.parse(T(30))))
  assert.ok(row)
  assert.equal(row.group, 'working')
  assert.equal(row.firstClass, true)
  assert.equal(row.project, 'mardiGras')
  assert.equal(row.branch, 'codex/grows-my-block')
  assert.equal(row.headline, 'Running: git status --short')
  assert.equal(row.since, T0)
  assert.deepEqual(row.codex, { model: 'gpt-6.3-astra', effort: 'high', notRunning: false })
  assert.equal(stateOf(row), 'Codex gpt-6.3-astra high · working')
  // Before its first tool it is starting.
  assert.equal(toRow(lane(rollout(), 5), ctx(Date.parse(T(30))))?.headline, 'Starting')
})

test('the repository lookup wins over what the roots named, while the worktree is there', () => {
  const row = toRow(lane(rollout(), 7), ctx(Date.parse(T(30)), { repo: () => ({ project: 'mambo', worktree: 'wt' }) }))
  assert.deepEqual([row?.project, row?.branch], ['mambo', 'wt'])
})

test('a finished lane is a recent row with what it came to', () => {
  const row = toRow(lane(rollout()), ctx(Date.parse(T(60))))
  assert.ok(row)
  assert.equal(row.group, 'recent')
  assert.equal(row.kind, null)
  assert.equal(row.headline, 'Implemented GN3 and GN4.')
  assert.equal(stateOf(row), 'Codex gpt-6.3-astra high · ended')
})

test('a lane that went still without finishing is not running, and does not ask for the developer', () => {
  const s = lane(rollout({ complete: null }))
  const last = Date.parse(T(10))
  const before = toRow(s, ctx(last + CODEX_GONE_MS - 1))
  assert.equal(before?.group, 'working')
  const row = toRow(s, ctx(last + CODEX_GONE_MS))
  assert.ok(row)
  assert.equal(row.group, 'recent')
  assert.equal(row.headline, 'Not running: Codex went still without finishing its task')
  assert.equal(row.since, last)
  assert.equal(row.codex?.notRunning, true)
  assert.equal(stateOf(row), 'Codex gpt-6.3-astra high · not running')
})

test("an engine run's Codex seat is shown under its run, not as a lane of its own", () => {
  let run: SessionState | undefined
  for (const [type, data] of [['run_start', { script: 'sdd-task.js', cwd: 'C:\\src\\lab' }], ['agent_session', { key: 'build', session: ID }]] as const) run = reduce(run, { hook_event_name: `Engine.${type}`, session_id: 'en_abc123', ...data } as HookEvent, T0)
  assert.ok(run)
  const inbox = buildInbox([run, lane(rollout(), 7)], ctx(Date.parse(T(30))), 1)
  assert.deepEqual(inbox.rows.map((r) => r.id), ['en_abc123'])
})

test('the trail says what each fact was', () => {
  const got = facts(rollout()).map((f) => codexEvent(ID, f))
  assert.deepEqual(got.map((e) => summarize(e)), ['Codex lane started on codex/grows-my-block', 'Codex at work', 'gpt-6.3-astra at high', 'Brief: Read AGENTS.md first. Then do the lane brief below.', 'git status --short', 'npm test', 'Implemented GN3 and GN4.'])
  assert.deepEqual(got.map((e) => trailKind(e.hook_event_name, null)), ['turn', 'turn', 'turn', 'turn', 'tool', 'tool', 'turn'])
  assert.equal(summarize(codexEvent(ID, { ordinal: 1, t: T(1), kind: 'task_complete', error: 'boom', message: null })), 'Stopped on an error: boom')
})

test('the store journals a fact once, by its ordinal, and replays to the same state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-store-'))
  try {
    const file = path.join(dir, 'journal.db')
    const store = new Store(file)
    assert.equal(store.codexOrdinal(ID), -1)
    const now = Date.parse(T(60))
    for (const f of facts(rollout())) assert.ok(store.ingestCodex(ID, f, now))
    assert.equal(store.ingestCodex(ID, facts(rollout())[0] as CodexFact, now), null)
    assert.equal(store.codexOrdinal(ID), 11)
    // Older than the journal keeps: not put back.
    assert.equal(store.ingestCodex('01a2814e-0000-7000-8000-000000000000', { ordinal: 0, t: T(0), kind: 'start' }, now + 31 * 86400_000), null)
    const live = store.get(ID)
    store.rebuild()
    assert.deepEqual(store.get(ID), live)
    store.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the loop reads recent rollouts as they grow, journals each fact once, and hears a lane go quiet', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-lanes-'))
  try {
    const now0 = Date.parse(T(30))
    const day = new Date(now0)
    const folder = path.join(dir, 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'))
    fs.mkdirSync(folder, { recursive: true })
    const file = path.join(folder, `rollout-2026-12-16T18-02-32-${ID}.jsonl`)
    const sub = path.join(folder, 'rollout-2026-12-16T18-02-33-01a2814e-1111-7000-8000-000000000000.jsonl')
    const lines = rollout({ complete: null })
    // Half of it, and a line still being written.
    fs.writeFileSync(file, lines.slice(0, 6).join('\n') + '\n' + (lines[6] ?? '').slice(0, 10))
    fs.writeFileSync(sub, rollout({ source: { subagent: 'review' } }).join('\n') + '\n')
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'x')
    const store = new Store(':memory:')
    let now = now0
    let told = 0
    const lanes = createCodexLanes({ store, dir: path.join(dir, 'sessions'), now: () => now, onChange: () => told++ })
    assert.equal(lanes.tick(), true)
    assert.equal(told, 1)
    assert.deepEqual([store.get(ID)?.status, store.get(ID)?.title, store.codexOrdinal(ID)], ['working', 'Lane GN-A: my block', 5])
    assert.equal(store.get('01a2814e-1111-7000-8000-000000000000'), undefined)
    // Nothing new: nothing changes.
    assert.equal(lanes.tick(), false)
    fs.writeFileSync(file, lines.join('\n') + '\n')
    assert.equal(lanes.tick(), true)
    assert.deepEqual([store.get(ID)?.codex?.tool, store.codexOrdinal(ID)], ['npm test', 10])
    const events = store.stats().events
    assert.equal(lanes.tick(), false)
    assert.equal(store.stats().events, events)
    // Still for long enough: the page is told once.
    now = Date.parse(T(10)) + CODEX_GONE_MS
    fs.utimesSync(file, new Date(now0), new Date(now0))
    assert.equal(lanes.tick(), true)
    assert.equal(lanes.tick(), false)
    // A rollout touched longer ago than the quiet window is not looked at.
    const store2 = new Store(':memory:')
    const old = createCodexLanes({ store: store2, dir: path.join(dir, 'sessions'), now: () => now0 + 49 * 3600_000, touchedAt: (f) => fs.statSync(f).mtimeMs })
    old.tick()
    assert.equal(store2.get(ID), undefined)
    // No folder, or reading turned off: nothing known.
    assert.equal(createCodexLanes({ store: new Store(':memory:'), dir: path.join(dir, 'missing') }).tick(), false)
    assert.equal(createCodexLanes({ store: new Store(':memory:'), dir: null }).tick(), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
