import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { createReads } from '../src/reads.ts'
import type { Reads } from '../src/reads.ts'
import { RUN_SLICE_MS, buildRun, readReplies } from '../src/run.ts'
import type { RunInput } from '../src/run.ts'
import { createRuns, runStops, summary } from '../src/runs.ts'
import type { RunEvent, RunsSource } from '../src/runs.ts'
import { slim, Store, wakeOf } from '../src/store.ts'
import type { HookEvent, Run, ServedRun } from '../src/types.ts'
import { PERMISSION_GRACE_MS } from '../src/view.ts'

// The fixture, laid out as a real session in a temp folder: <root>/session-run-w3.jsonl, and the
// run's files in <root>/session-run-w3/subagents/workflows/wf_5a9bbcc2-452/.

const FIX = new URL('./fixtures/run-w3/', import.meta.url)
const read = (name: string): string => fs.readFileSync(new URL(name, FIX), 'utf8')
const RUN = 'wf_5a9bbcc2-452'
const SESSION = 'session-run-w3'
interface Row {
  at: number
  source: string
  event: HookEvent
}
const ROWS: Row[] = JSON.parse(read('hooks.json')).events
const IDS = Array.from({ length: 15 }, (_, i) => `a${i + 1}`)
const WAKE = ROWS.find((r) => r.event.hook_event_name === 'UserPromptSubmit')
assert.ok(WAKE)
const FIRST = ROWS[0]?.at ?? 0

let root = ''
let transcript = ''
let runDir = ''
let clock = 0
let q: Reads
let store: Store
let runs: RunsSource

// Every string of an event with {session} replaced by the session's transcript path without .jsonl.
function placed<T>(v: T): T {
  if (typeof v === 'string') return v.replaceAll('{session}', transcript.replace(/\.jsonl$/, '')) as T
  if (Array.isArray(v)) return v.map(placed) as T
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, placed(x)])) as T
  return v
}

const opening = (): Row => ({ at: FIRST - 1000, source: 'claude-code', event: { hook_event_name: 'SessionStart', session_id: SESSION, transcript_path: transcript, cwd: 'C:\\src\\lab' } })

function feed(rows: Row[]): void {
  for (const r of [opening(), ...rows]) store.ingest(placed(r.event), r.source, r.at)
}

// Asks, and lets the queue read what was asked for, until nothing more is asked.
async function readAll<T>(ask: () => T): Promise<T> {
  for (let i = 0; i < 12; i += 1) {
    ask()
    await q.drain()
  }
  return ask()
}

const wakeWith = (prompt: string): Row => ({ ...WAKE, event: { ...WAKE.event, prompt } })
const notification = (result: string, diagnostics: string): string =>
  `<task-notification>\n<task-id>task-1</task-id>\n<status>completed</status>\n<result>${result}</result>\n<diagnostics>${diagnostics}</diagnostics>\n</task-notification>`
const folderOf = (run: string): string => `{session}\\subagents\\workflows\\${run}/journal.jsonl`

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-runs-'))
  transcript = path.join(root, `${SESSION}.jsonl`)
  fs.writeFileSync(transcript, '')
  runDir = path.join(root, SESSION, 'subagents', 'workflows', RUN)
  fs.mkdirSync(runDir, { recursive: true })
  fs.copyFileSync(new URL('journal.jsonl', FIX), path.join(runDir, 'journal.jsonl'))
  for (const id of IDS) {
    fs.copyFileSync(new URL(`agent-${id}.jsonl`, FIX), path.join(runDir, `agent-${id}.jsonl`))
    // As the vendor writes it: one object, no newline after it.
    fs.writeFileSync(path.join(runDir, `agent-${id}.meta.json`), read(`agent-${id}.meta.json`).trim())
  }
  clock = (WAKE?.at ?? 0) + 60_000
  q = createReads({ now: () => clock, recheckMs: 0 })
  store = new Store(':memory:')
  runs = createRuns({ store, reads: q, now: () => clock })
})

afterEach(() => {
  q.close()
  store.close()
  fs.rmSync(root, { recursive: true, force: true })
})

// What task 1 builds from the same records, read straight from the fixture.
function expected(over: Partial<RunInput> = {}): Run {
  const hooks: RunInput['hooks'] = {}
  for (const r of ROWS) {
    if (!r.event.agent_id) continue
    const h = (hooks[r.event.agent_id] ??= {})
    if (r.event.hook_event_name === 'SubagentStart') h.start = r.at
    if (r.event.hook_event_name === 'SubagentStop') h.stop = r.at
  }
  return buildRun({
    id: RUN,
    journal: read('journal.jsonl'),
    agents: Object.fromEntries(IDS.map((id) => [id, { model: JSON.parse(read(`agent-${id}.meta.json`)).model as string, facts: readReplies(read(`agent-${id}.jsonl`)) }])),
    hooks,
    stops: [],
    wake: { at: WAKE?.at ?? 0, status: 'completed', name: 'sdd-wave' },
    sessionEndedAt: null,
    now: clock,
    ...over,
  })
}

const served = async (): Promise<ServedRun | null> => readAll(() => runs.get(SESSION, RUN))

test('the run reads back as task 1 fixed it, and its summary is the list', async () => {
  feed(ROWS)
  const got = await served()
  assert.ok(got)
  const { reading, books, ...run } = got
  assert.equal(reading, null)
  assert.equal(books, null, 'a workflow run has no books of its own')
  assert.deepEqual(run, expected())
  assert.equal(run.agents.length, 15)
  assert.ok(run.agents.every((a) => a.state === 'returned'))
  assert.equal(run.state, 'ended')
  assert.equal(run.status, 'completed')
  assert.equal(run.name, 'sdd-wave')
  assert.equal(run.agents[0]?.model, 'sonnet')
  assert.deepEqual(runs.list(SESSION), [summary(run)])
})

test('the store gives the hook times of workflow agents only, and the wake that names the run', () => {
  feed([...ROWS, { at: FIRST + 5, source: 'claude-code', event: { hook_event_name: 'SubagentStart', session_id: SESSION, agent_id: 'gp1', agent_type: 'general-purpose' } }])
  const times = store.agentTimes(SESSION)
  assert.deepEqual(Object.keys(times).sort(), [...IDS].sort())
  assert.equal(times.a1?.start, ROWS.find((r) => r.event.agent_id === 'a1' && r.event.hook_event_name === 'SubagentStart')?.at)
  assert.equal(times.a1?.stop, ROWS.find((r) => r.event.agent_id === 'a1' && r.event.hook_event_name === 'SubagentStop')?.at)
  // resumeFromRunId names the run too, and is not a second folder.
  assert.match(WAKE?.event.prompt ?? '', /resumeFromRunId: 'wf_5a9bbcc2-452'/)
  assert.deepEqual(store.runWake(SESSION, RUN), { at: WAKE?.at, status: 'completed', name: 'sdd-wave' })
  assert.equal(store.runWake(SESSION, 'wf_5a9bbcc2'), null)
  assert.equal(store.runWake('another', RUN), null)
  assert.equal(Object.keys(store.agentTimes('another')).length, 0)
})

test('a wake that is still running is no end, and a wake no Stop listed has no name', () => {
  const running = (WAKE?.event.prompt ?? '').replace('<status>completed</status>', '<status>running</status>')
  feed([...ROWS.filter((r) => r !== WAKE), wakeWith(running)])
  assert.equal(store.runWake(SESSION, RUN), null)

  const other = new Store(':memory:')
  try {
    for (const r of [opening(), WAKE]) other.ingest(placed(r.event), r.source, r.at)
    assert.deepEqual(other.runWake(SESSION, RUN), { at: WAKE?.at, status: 'completed', name: null })
  } finally {
    other.close()
  }
})

test('a wake whose result text names the run but whose diagnostics do not is not its end', async () => {
  feed([...ROWS.filter((r) => r !== WAKE), wakeWith(notification(folderOf(RUN), 'Per-agent results: none'))])
  assert.equal(store.runWake(SESSION, RUN), null)
  const got = await served()
  assert.ok(got)
  assert.notEqual(got.state, 'ended')
  assert.equal(got.state, 'running')
  assert.equal(got.endedAt, null)
})

test('a wake naming two folders ends neither', async () => {
  feed([...ROWS.filter((r) => r !== WAKE), wakeWith(notification('left out', `${folderOf(RUN)}\n${folderOf('wf_other-1')}`))])
  assert.equal(store.runWake(SESSION, RUN), null)
  assert.equal(store.runWake(SESSION, 'wf_other-1'), null)
  const got = await served()
  assert.equal(got?.state, 'running')
})

const sessionEnd = (at: number): Row => ({ at, source: 'claude-code', event: { hook_event_name: 'SessionEnd', session_id: SESSION, reason: 'other' } })

test('a session that ended leaves its run unconfirmed, never ended', async () => {
  // At the run's last word: its newest reply line, hook start or hook stop. That reply's slice
  // ends after it, so this is the session closed while the slice was still open.
  const replies = IDS.flatMap((id) => readReplies(read(`agent-${id}.jsonl`)).lines.map((l) => l.at))
  const hooked = ROWS.filter((r) => r.event.agent_id && (r.event.hook_event_name === 'SubagentStart' || r.event.hook_event_name === 'SubagentStop')).map((r) => r.at)
  const endedAt = Math.max(...replies, ...hooked)
  feed([...ROWS.filter((r) => r !== WAKE), sessionEnd(endedAt)])
  const got = await served()
  assert.ok(got?.lastWordAt && got.lastWordAt > endedAt, 'the last slice ends after the session did')
  assert.equal(got?.state, 'unconfirmed')
  assert.equal(got?.unconfirmedWhy, 'session ended')
  assert.equal(got?.sessionEndedAt, endedAt)
  assert.equal(got?.status, null)
  assert.equal(runs.list(SESSION)[0]?.state, 'unconfirmed')
})

test("a session's end is the time of its SessionEnd, not of a workflow agent's event after it", async () => {
  const endedAt = (WAKE?.at ?? 0) + RUN_SLICE_MS
  const late = { at: endedAt + 2000, source: 'claude-code', event: { hook_event_name: 'SubagentStop', session_id: SESSION, agent_id: 'a1', agent_type: 'workflow-subagent' } }
  feed([...ROWS.filter((r) => r !== WAKE), sessionEnd(endedAt), late])
  assert.equal(store.get(SESSION)?.ended, true)
  assert.equal(store.sessionEndedAt(SESSION), endedAt)
  assert.equal((await served())?.sessionEndedAt, endedAt)
  // A session that has not ended has no end, and neither does one that started again.
  assert.equal(store.sessionEndedAt('another'), null)
  store.ingest({ hook_event_name: 'UserPromptSubmit', session_id: SESSION, prompt: 'Go' }, 'claude-code', endedAt + 3000)
  assert.equal((await served())?.sessionEndedAt, null)
})

test("a made-up question raised by one of the run's agents and then answered appears in stops with both times", async () => {
  // In the longest quiet stretch of a3's own events, so nothing of a3's clears it first.
  const a3 = ROWS.filter((r) => r.event.agent_id === 'a3').map((r) => r.at)
  let gap = [0, 0]
  for (let i = 1; i < a3.length; i += 1) if ((a3[i] ?? 0) - (a3[i - 1] ?? 0) > (gap[1] ?? 0) - (gap[0] ?? 0)) gap = [a3[i - 1] ?? 0, a3[i] ?? 0]
  const asked = (gap[0] ?? 0) + 500
  const answered = asked + 1500
  assert.ok(answered < (gap[1] ?? 0))
  const agent = { session_id: SESSION, agent_id: 'a3', agent_type: 'workflow-subagent', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which one?' }] } }
  feed(
    [
      ...ROWS,
      { at: asked, source: 'claude-code', event: { ...agent, hook_event_name: 'PreToolUse' } },
      { at: answered, source: 'claude-code', event: { ...agent, hook_event_name: 'PostToolUse' } },
    ].sort((a, b) => a.at - b.at),
  )
  const got = await served()
  assert.deepEqual(got?.stops, [{ at: asked, until: answered, kind: 'question', agentId: 'a3' }])
})

test('while the files are still being read the run is what has been read, and says how far', async () => {
  feed(ROWS)
  let got: ServedRun | null = null
  for (let i = 0; i < 12 && !(got && got.agents.length > 0); i += 1) {
    await q.drain()
    got = runs.get(SESSION, RUN)
  }
  assert.ok(got)
  assert.deepEqual(got.reading, { done: 0, of: 15 })
  assert.equal(got.agents.length, 15)
  assert.ok(got.agents.every((a) => !a.usageKnown && a.model === null))
  assert.equal((await served())?.reading, null)
})

test('a session with no folder, no transcript, or that is not known gives none', async () => {
  fs.rmSync(path.join(root, SESSION), { recursive: true, force: true })
  feed(ROWS)
  assert.deepEqual(await readAll(() => runs.list(SESSION)), [])
  assert.equal(await readAll(() => runs.get(SESSION, RUN)), null)

  store.ingest({ hook_event_name: 'UserPromptSubmit', session_id: 'bare', prompt: 'hi' }, 'claude-code', FIRST)
  assert.deepEqual(runs.list('bare'), [])
  assert.equal(runs.get('bare', RUN), null)
  assert.deepEqual(runs.list('unknown'), [])
  assert.equal(runs.get('unknown', RUN), null)
  assert.equal(q.idle(), true)
})

test('a run id that is not one of the folders listed is refused', async () => {
  feed(ROWS)
  // A folder that holds no journal is not a run, and neither is one whose name is not a run id.
  fs.mkdirSync(path.join(root, SESSION, 'subagents', 'workflows', 'wf_empty'))
  fs.mkdirSync(path.join(root, SESSION, 'subagents', 'workflows', 'other'))
  fs.copyFileSync(new URL('journal.jsonl', FIX), path.join(root, SESSION, 'subagents', 'workflows', 'other', 'journal.jsonl'))
  assert.deepEqual(
    (await readAll(() => runs.list(SESSION))).map((r) => r.id),
    [RUN],
  )
  for (const id of ['wf_nothere', 'wf_empty', 'other', `../workflows/${RUN}`, `${RUN}/..`, 'wf_', `wf_${'x'.repeat(65)}`, '']) {
    assert.equal(await readAll(() => runs.get(SESSION, id)), null, id)
  }
})

test('the list is newest first', async () => {
  const later = path.join(root, SESSION, 'subagents', 'workflows', 'wf_later')
  fs.mkdirSync(later)
  fs.writeFileSync(path.join(later, 'journal.jsonl'), '{"type":"launched"}\n{"type":"started","agentId":"z1","label":"seat","phase":"p"}\n')
  feed([...ROWS, { at: (WAKE?.at ?? 0) + 1000, source: 'claude-code', event: { hook_event_name: 'SubagentStart', session_id: SESSION, agent_id: 'z1', agent_type: 'workflow-subagent' } }])
  const list = await readAll(() => runs.list(SESSION))
  assert.deepEqual(
    list.map((r) => r.id),
    ['wf_later', RUN],
  )
  assert.equal(list[0]?.state, 'running')
  assert.equal(list[0]?.atWork, 1)
})

// runStops, on made-up events.

const T0 = 1_800_000_000_000
const ev = (at: number, e: Partial<HookEvent> & { hook_event_name: string }): RunEvent => ({ at: T0 + at, payload: { session_id: 's', ...e } })
const by = (agent: string) => ({ agent_id: agent, agent_type: 'workflow-subagent' })
const askQ = { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which one?' }] } }
const bash = { tool_name: 'Bash', tool_input: { command: 'git push' } }
const turn = ev(0, { hook_event_name: 'UserPromptSubmit', prompt: 'Go' })

test("runStops keeps a need raised by one of the run's agents, with when it was raised and cleared", () => {
  const events = [turn, ev(1000, { hook_event_name: 'PreToolUse', ...by('a1'), ...askQ }), ev(4000, { hook_event_name: 'PostToolUse', ...by('a1'), ...askQ })]
  assert.deepEqual(runStops(events, ['a1'], T0 + 10_000), [{ at: T0 + 1000, until: T0 + 4000, kind: 'question', agentId: 'a1' }])
  // Another agent's, and the main thread's, are not the run's.
  assert.deepEqual(runStops(events, ['a2'], T0 + 10_000), [])
  const main = [turn, ev(1000, { hook_event_name: 'PreToolUse', ...askQ }), ev(4000, { hook_event_name: 'PostToolUse', ...askQ })]
  assert.deepEqual(runStops(main, ['a1'], T0 + 10_000), [])
})

test('runStops: a need still standing has no until, and two events of one question count once', () => {
  const events = [turn, ev(1000, { hook_event_name: 'PreToolUse', ...by('a1'), ...askQ }), ev(1000, { hook_event_name: 'PermissionRequest', ...by('a1'), ...askQ })]
  assert.deepEqual(runStops(events, ['a1'], T0 + 10_000), [{ at: T0 + 1000, until: null, kind: 'question', agentId: 'a1' }])
})

test("runStops: a permission counts only if it stood, by the digest's rule", () => {
  const ask = (at: number) => ev(at, { hook_event_name: 'PermissionRequest', ...by('a1'), ...bash })
  const back = (at: number) => ev(at, { hook_event_name: 'PostToolBatch', ...by('a1') })
  // Answered by the host within the hold: not kept.
  assert.deepEqual(runStops([turn, ask(1000), back(3000)], ['a1'], T0 + 60_000), [])
  // Lasted the hold: kept.
  assert.deepEqual(runStops([turn, ask(1000), back(1000 + PERMISSION_GRACE_MS)], ['a1'], T0 + 60_000), [{ at: T0 + 1000, until: T0 + 1000 + PERMISSION_GRACE_MS, kind: 'permission', agentId: 'a1' }])
  // Confirmed by the vendor's notice, then answered at once: kept.
  const notice = ev(1500, { hook_event_name: 'Notification', ...by('a1'), notification_type: 'permission_prompt', message: 'Claude needs your permission' })
  assert.deepEqual(runStops([turn, ask(1000), notice, back(2000)], ['a1'], T0 + 60_000), [{ at: T0 + 1000, until: T0 + 2000, kind: 'permission', agentId: 'a1' }])
  // Still standing: kept once it has stood the hold by now, not before.
  assert.deepEqual(runStops([turn, ask(1000)], ['a1'], T0 + 2000), [])
  assert.deepEqual(runStops([turn, ask(1000)], ['a1'], T0 + 1000 + PERMISSION_GRACE_MS), [{ at: T0 + 1000, until: null, kind: 'permission', agentId: 'a1' }])
})

test('runStops: one need giving way to another closes the first when the second is raised', () => {
  const events = [
    turn,
    ev(1000, { hook_event_name: 'PreToolUse', ...by('a1'), ...askQ }),
    ev(5000, { hook_event_name: 'PreToolUse', ...by('a2'), ...askQ }),
    ev(9000, { hook_event_name: 'PostToolUse', ...by('a2'), ...askQ }),
  ]
  assert.deepEqual(runStops(events, ['a1', 'a2'], T0 + 10_000), [
    { at: T0 + 1000, until: T0 + 5000, kind: 'question', agentId: 'a1' },
    { at: T0 + 5000, until: T0 + 9000, kind: 'question', agentId: 'a2' },
  ])
  assert.doesNotThrow(() => runStops([{ at: 1, payload: null as unknown as HookEvent }], ['a1'], 2))
})

// summary, on made-up runs.

const iso = (n: number): string => new Date(T0 + n * 1000).toISOString()
const line = (n: number, id: string, o: number): string =>
  JSON.stringify({ type: 'assistant', timestamp: iso(n), message: { id, usage: { input_tokens: 1, output_tokens: o, cache_read_input_tokens: 10, cache_creation_input_tokens: 100 } } })
const j = (...rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
const st = (agentId: string) => ({ type: 'started', agentId, label: 'seat', phase: 'p' })
const res = (agentId: string, result: unknown) => ({ type: 'result', agentId, result })

test('summary counts what a list line shows', () => {
  const run = buildRun({
    id: 'wf_s',
    journal: j(
      { type: 'launched' },
      st('ask'),
      res('ask', { status: 'DONE', questions: ['q1', 'q2'] }),
      st('no'),
      res('no', { verdict: 'fail' }),
      st('held'),
      res('held', { status: 'BLOCKED' }),
      st('wants'),
      res('wants', { declined: [{ kind: 'needsDeveloper' }] }),
      st('dead'),
      { type: 'failed', agentId: 'dead' },
      st('work'),
    ),
    agents: { ask: { model: null, facts: readReplies(line(5, 'm1', 1000)) } },
    hooks: { ask: { start: T0, stop: T0 + 6000 }, no: { start: T0 }, held: { start: T0 }, wants: { start: T0 }, dead: { start: T0 }, work: { start: T0 } },
    stops: [],
    wake: null,
    sessionEndedAt: null,
    now: T0 + 30_000,
  })
  assert.deepEqual(summary(run), {
    id: 'wf_s',
    name: null,
    state: 'running',
    status: null,
    startedAt: T0,
    endedAt: null,
    lastWordAt: run.lastWordAt,
    agents: 6,
    atWork: 1,
    // Input, output and cache write. The 10 of cache read is left out.
    tokens: 1 + 1000 + 100,
    noes: 1,
    toLookAt: 4,
  })
  // Once the run has ended, nothing is at work and an agent with nothing back never reported.
  const ended = buildRun({ id: 'wf_s', journal: j(st('a'), st('b'), res('b', {})), agents: {}, hooks: { a: { start: T0 }, b: { start: T0 } }, stops: [], wake: { at: T0 + 9000, status: 'completed', name: 'x' }, sessionEndedAt: null, now: T0 + 30_000 })
  assert.equal(summary(ended).atWork, 0)
  assert.equal(summary(ended).toLookAt, 1)
  assert.equal(summary(ended).name, 'x')
  assert.equal(summary(ended).endedAt, T0 + 9000)
})

test('a wake reads its status, task and the run folders its diagnostics name, and nothing quoted in its result', () => {
  assert.deepEqual(wakeOf(notification('left out', folderOf(RUN))), { status: 'completed', task: 'task-1', folders: [RUN] })
  assert.deepEqual(wakeOf(notification(`<diagnostics>${folderOf(RUN)}</diagnostics>`, 'Per-agent results: none'))?.folders, [])
  assert.deepEqual(wakeOf(notification('left out', `${folderOf(RUN)}\n${folderOf(RUN)}`))?.folders, [RUN])
  assert.deepEqual(wakeOf(notification('left out', `C:\\x\\${RUN}.bak\\journal.jsonl or ${RUN}/journal.jsonl`))?.folders, [])
  assert.equal(wakeOf(notification('left out', folderOf(RUN)).replace('completed', 'killed'))?.status, 'killed')
  assert.equal(wakeOf(notification('left out', folderOf(RUN)).replace('completed', 'running')), null)
  assert.equal(wakeOf(`You said: ${notification('left out', folderOf(RUN))}`), null)
})

test('a wake too long to keep whole keeps its diagnostics, and one clipped at its end names no folder', () => {
  const OTHER = 'wf_0ther-run'
  // A result longer than the journal keeps, quoting another run's wake whole.
  const long = notification(`${notification('left out', folderOf(OTHER))}\n${'x'.repeat(80_000)}`, folderOf(RUN)).replace(/<\/task-notification>$/, '<usage>left out</usage>\n</task-notification>')
  const kept = slim({ session_id: SESSION, hook_event_name: 'UserPromptSubmit', prompt: long }).prompt as string
  assert.ok(kept.length < 33_000, `kept ${kept.length}`)
  assert.ok(kept.startsWith('<task-notification>\n<task-id>task-1</task-id>'))
  assert.ok(kept.endsWith(`<diagnostics>${folderOf(RUN)}</diagnostics>\n<usage>left out</usage>\n</task-notification>`))
  assert.match(kept, /\n\[\d+ more characters not kept\]\n<diagnostics>/)
  assert.deepEqual(wakeOf(kept), { status: 'completed', task: 'task-1', folders: [RUN] })
  // The store ends the run on it.
  const store = new Store(':memory:')
  store.ingest({ session_id: SESSION, hook_event_name: 'UserPromptSubmit', prompt: long }, 'test', 1000)
  assert.deepEqual(store.runWake(SESSION, RUN), { at: 1000, status: 'completed', name: null })
  assert.equal(store.runWake(SESSION, OTHER), null)
  store.close()
  // A wake journaled before this, clipped at its end: the block left in it is the quoted one.
  const old = `${long.slice(0, 32_000)}\n[${long.length - 32_000} more characters not kept]`
  assert.ok(old.includes(`<diagnostics>${folderOf(OTHER)}</diagnostics>`))
  assert.deepEqual(wakeOf(old), { status: 'completed', task: 'task-1', folders: [] })
  // Diagnostics too long to keep are cut, and then name nothing.
  const huge = slim({ session_id: SESSION, hook_event_name: 'UserPromptSubmit', prompt: notification('x'.repeat(40_000), `${'y'.repeat(9_000)} ${folderOf(RUN)}`) }).prompt as string
  assert.ok(huge.length < 33_000)
  assert.deepEqual(wakeOf(huge)?.folders, [])
  // Any other long prompt keeps its start, as before.
  const said = slim({ session_id: SESSION, hook_event_name: 'UserPromptSubmit', prompt: 'p'.repeat(40_000) }).prompt as string
  assert.equal(said, `${'p'.repeat(32_000)}\n[8000 more characters not kept]`)
})
