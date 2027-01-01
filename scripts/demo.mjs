#!/usr/bin/env node
// A made-up afternoon, to look at the inbox without touching real sessions or settings.
//
//   npm run demo        then open http://127.0.0.1:7718/
//
// It runs its own inbox on its own port with a throwaway journal under sandbox/demo-data/<port>/, emptied
// at each start, so that two demos can run side by side (CENTIMANUS_DEMO_PORT). It fills that with
// invented sessions in every state, and keeps one of them changing so the page can be seen to
// update by itself. Two more show a workflow run, built from the run the tests are held against
// (server/test/fixtures/run-w3): one replayed at speed, start to end in about ninety seconds and
// then again, and one a minute old that moves at the pace it really ran. One more is an engine run,
// made up and written to disk under the demo's data folder as the engine writes one, then read by
// the engine's own loop (scripts/demo-engine.mjs). The sessions are on a made-up wire too, kept in
// memory (scripts/demo-wire.mjs): claims, messages and one question to answer. Five made-up programs
// stand behind /api/work (scripts/demo-work.mjs), kept in memory too. Nothing here reads Claude Code's
// settings or the desktop app's records.

import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAhead } from '../server/src/ahead.ts'
import { DesktopIndex } from '../server/src/desktop.ts'
import { createTalk } from '../server/src/talk.ts'
import { createEngineRuns } from '../server/src/engine-runs.ts'
import { createApp } from '../server/src/http.ts'
import { buildRun, cutRun, readReplies } from '../server/src/run.ts'
import { createRuns, summary } from '../server/src/runs.ts'
import { engineChild } from '../server/src/child.ts'
import { createGo, runWaits } from '../server/src/go.ts'
import { leftFor } from '../server/src/left.ts'
import { writeEngineRun } from './demo-engine.mjs'
import { writeStoppedRuns } from './demo-go.mjs'
import { createDemoWire } from './demo-wire.mjs'
import { createDemoWork } from './demo-work.mjs'
import { Store } from '../server/src/store.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const asked = process.env.CENTIMANUS_DEMO_PORT ?? '7718'
// The port is had before anything is emptied, and is handed to the inbox below without being let go. Whoever has
// the port has the folder of that name.
const door = net.createServer()
try {
  await once(door.listen(Number(asked), '127.0.0.1'), 'listening')
} catch (e) {
  console.error(e.code === 'EADDRINUSE' ? `Port ${asked} is taken. A demo may already be running there. CENTIMANUS_DEMO_PORT names another.` : e.message)
  process.exit(1)
}
const { port } = door.address()
const dataDir = path.join(root, 'sandbox', 'demo-data', String(port))
const token = 'demo-token-demo-token-demo-token'

fs.rmSync(dataDir, { recursive: true, force: true })
const store = new Store(path.join(dataDir, 'journal.db'))

const MIN = 60_000
const now = Date.now()
// One event, some minutes ago.
const at = (minutesAgo, session, cwd, event, more = {}) => store.ingest({ hook_event_name: event, session_id: session, cwd, permission_mode: 'default', ...more }, 'claude-code', now - minutesAgo * MIN)

// --- an agent stopped on a permission prompt, four minutes and counting
at(38, 'checkout', 'C:\\work\\harbor-site', 'UserPromptSubmit', { session_title: 'Checkout flow, wave 3', prompt: 'Run wave 3 of the checkout plan. Stop before anything leaves the machine.' })
at(37, 'checkout', 'C:\\work\\harbor-site', 'SubagentStart', { agent_id: 'a1', agent_type: 'implementer' })
at(9, 'checkout', 'C:\\work\\harbor-site', 'SubagentStop', { agent_id: 'a1', agent_type: 'implementer' })
at(5, 'checkout', 'C:\\work\\harbor-site', 'PostToolBatch', { tool_calls: [{ tool_name: 'Bash' }, { tool_name: 'Read' }] })
at(4, 'checkout', 'C:\\work\\harbor-site', 'PermissionRequest', {
  tool_name: 'Bash',
  tool_input: { command: 'git push origin release/checkout-3', description: 'Push the wave 3 branch so the reviewer can pull it' },
})
at(3.9, 'checkout', 'C:\\work\\harbor-site', 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })

// --- an agent stopped on a question
at(26, 'limiter', 'C:\\work\\ledger-api', 'UserPromptSubmit', { session_title: 'Rate limiter rewrite', prompt: 'Replace the fixed-window limiter with a sliding one. Keep the public interface.' })
at(11, 'limiter', 'C:\\work\\ledger-api', 'PreToolUse', {
  tool_name: 'AskUserQuestion',
  tool_input: {
    questions: [
      {
        question: 'Which store should hold the counters?',
        options: [
          { label: 'Redis', description: 'Already deployed; one more key per client' },
          { label: 'Postgres', description: 'No new moving part; slower under burst' },
          { label: 'In memory', description: 'Fastest; resets on every deploy' },
        ],
      },
    ],
  },
})

// --- a plan waiting for approval, already looked at
at(95, 'search', 'C:\\work\\atlas', 'UserPromptSubmit', { session_title: 'Search index migration', prompt: 'Plan the move from the nightly rebuild to incremental indexing. Plan only.' })
at(81, 'search', 'C:\\work\\atlas', 'PreToolUse', {
  tool_name: 'ExitPlanMode',
  tool_input: { plan: '# Incremental indexing\n\n1. Add a change feed table and a trigger on documents.\n2. Run a consumer that reads the feed and updates the index.\n3. Run both paths for a week and compare.\n4. Switch the nightly rebuild off.' },
})
store.ingest({ hook_event_name: 'Inbox.Seen', session_id: 'search' }, 'inbox', now - 70 * MIN)

// --- a turn that died on an error
at(64, 'import', 'C:\\work\\atlas', 'UserPromptSubmit', { session_title: 'Nightly import job', prompt: 'Find out why the import skipped 412 rows last night.' })
at(52, 'import', 'C:\\work\\atlas', 'StopFailure', { error: 'rate_limit', error_details: 'Usage limit reached. Resets at 6:00 PM.' })

// --- two finished turns nobody has looked at: one ends on a question, one just reports
at(31, 'docs', 'C:\\work\\field-notes', 'UserPromptSubmit', { session_title: 'Docs pass for the API', prompt: 'Go through the API reference and fix whatever no longer matches the code.' })
at(7, 'docs', 'C:\\work\\field-notes', 'Stop', {
  last_assistant_message:
    'Fixed 14 pages; 3 need a decision from you.\n\n## What changed\n\n- **Pagination**: every list endpoint now documents `cursor`, not `page`.\n- **Errors**: the table of codes matches `errors.ts` again.\n- Removed the section on webhooks v1, which the code dropped in March.\n\n## What I left alone\n\n| Page | Why |\n|---|---|\n| Rate limits | The numbers in the code and in the contract disagree |\n| Auth | Two flows are documented; only one exists |\n| Changelog | Not mine to rewrite |\n\nShould the rate-limit page follow the code or the contract?',
  background_tasks: [],
})
at(44, 'flaky', 'C:\\work\\ledger-api\\.claude\\worktrees\\flaky-auth-7c2e', 'UserPromptSubmit', { session_title: 'Flaky test hunt', prompt: 'auth.spec fails about one run in twenty. Find out why.' })
at(23, 'flaky', 'C:\\work\\ledger-api\\.claude\\worktrees\\flaky-auth-7c2e', 'Stop', {
  last_assistant_message: 'Found it. Two tests share one fake clock, so whichever runs second starts with the token already expired.\n\nThe fix is one line in `fixtures/clock.ts`: build the clock per test. 200 runs in a row now pass.',
  background_tasks: [{ id: 'bg1', type: 'shell', status: 'running', description: 'npm run test:watch', command: 'npm run test:watch' }],
})

// --- working: one mid-turn with agents out, one waiting on a workflow it launched
at(14, 'themes', 'C:\\work\\harbor-site', 'UserPromptSubmit', { session_title: 'Theme schools, stage 6', prompt: 'Build the three remaining theme schools from the stage 6 plan, one agent each.' })
for (const id of ['t1', 't2', 't3']) at(13, 'themes', 'C:\\work\\harbor-site', 'SubagentStart', { agent_id: id, agent_type: 'builder' })
at(1, 'themes', 'C:\\work\\harbor-site', 'PostToolBatch', { agent_id: 't2', tool_calls: [{ tool_name: 'Edit' }] })
at(49, 'wave', 'C:\\work\\field-notes', 'UserPromptSubmit', { session_title: 'Wave controller', prompt: 'Launch wave 2 and report when it stops.' })
at(48, 'wave', 'C:\\work\\field-notes', 'Stop', {
  last_assistant_message: 'Wave 2 is running in the background: six tasks, gate after each. I will report when it stops or finishes.',
  background_tasks: [{ id: 'wf1', type: 'workflow', status: 'running', description: 'wave 2: six tasks' }],
})

// --- quiet: seen, snoozed, ended
at(190, 'release', 'C:\\work\\harbor-site', 'UserPromptSubmit', { session_title: 'Release notes for 4.2', prompt: 'Draft the release notes from the merged pull requests.' })
at(171, 'release', 'C:\\work\\harbor-site', 'Stop', { last_assistant_message: 'Draft is in `docs/releases/4.2.md`: 9 changes, 2 fixes, 1 removal.' })
store.ingest({ hook_event_name: 'Inbox.Seen', session_id: 'release' }, 'inbox', now - 160 * MIN)
at(130, 'deps', 'C:\\work\\ledger-api', 'UserPromptSubmit', { session_title: 'Dependency review', prompt: 'List the dependencies with open advisories and say which are reachable.' })
at(118, 'deps', 'C:\\work\\ledger-api', 'Stop', { last_assistant_message: 'Four advisories, one reachable: the multipart parser. Want me to open the upgrade as its own change?' })
store.ingest({ hook_event_name: 'Inbox.Snooze', session_id: 'deps', until: now + 45 * MIN }, 'inbox', now - 100 * MIN)

// --- Codex threads opened by hand, as the inbox reads them from their rollouts: one that asked a
// question and works on, and one at work with a helper of its own (counted on its row, not a row).
function codexThread(id, facts) {
  facts.forEach(([minutesAgo, kind, data], ordinal) => store.ingestCodex(id, { ordinal, t: new Date(now - minutesAgo * MIN).toISOString(), kind, ...data }, now))
}
const opened = (cwd, branch, more = {}) => ({ cwd, branch, repo: null, cli: '0.179.0', parent: null, name: null, ...more })
const on = (cwd) => ({ model: 'gpt-6.3-astra', effort: 'medium', cwd, mode: 'on-request' })
codexThread('00000000-0000-4000-8000-000000000001', [
  [17, 'opened', opened('C:\\work\\atlas', 'main')],
  [17, 'turn_started', {}],
  [17, 'context', on('C:\\work\\atlas')],
  [17, 'said', { prompt: 'Add CSV export to the reports page.' }],
  [3, 'asked', { id: 'demo-question', questions: [{ title: 'Which separator should the export use?', options: ['Comma', 'Semicolon'] }] }],
  [1, 'ran', { tool: 'npm test' }],
])
codexThread('00000000-0000-4000-8000-000000000002', [
  [8, 'opened', opened('C:\\work\\harbor-site', 'main')],
  [8, 'turn_started', {}],
  [8, 'context', on('C:\\work\\harbor-site')],
  [8, 'said', { prompt: 'Check the image pipeline for oversized files.' }],
  [6, 'agent', { what: 'started', name: 'size_audit' }],
  [2, 'ran', { tool: 'npm run build' }],
])
codexThread('00000000-0000-4000-8000-000000000003', [
  [6, 'opened', opened('C:\\work\\harbor-site', 'main', { parent: '00000000-0000-4000-8000-000000000002', name: 'size_audit' })],
  [6, 'turn_started', {}],
  [6, 'context', on('C:\\work\\harbor-site')],
  [1, 'ran', { tool: 'node scripts/sizes.mjs' }],
])

// The developer last looked 100 minutes ago, partway through the afternoon, so the page opens with a strip.
store.setLooked(now - 100 * MIN)

// --- two sessions with a workflow run: the captured run, read once, then cut at a moving time
const fixture = path.join(root, 'server', 'test', 'fixtures', 'run-w3')
const readFix = (name) => fs.readFileSync(path.join(fixture, name), 'utf8')
const captured = JSON.parse(readFix('hooks.json'))
const hooks = {}
for (const r of captured.events) {
  if (!r.event.agent_id) continue
  const h = (hooks[r.event.agent_id] ??= {})
  if (r.event.hook_event_name === 'SubagentStart') h.start = r.at
  if (r.event.hook_event_name === 'SubagentStop') h.stop = r.at
}
const woke = captured.events.find((r) => r.event.hook_event_name === 'UserPromptSubmit' && r.event.prompt?.startsWith('<task-notification>'))
const journal = readFix('journal.jsonl')
const agentIds = journal
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((l) => l.type === 'started')
  .map((l) => l.agentId)
const whole = buildRun({
  id: captured.run,
  journal,
  agents: Object.fromEntries(agentIds.map((id) => [id, { model: JSON.parse(readFix(`agent-${id}.meta.json`)).model, facts: readReplies(readFix(`agent-${id}.jsonl`)) }])),
  hooks,
  stops: [],
  wake: { at: woke.at, status: 'completed', name: 'wave 3' },
  sessionEndedAt: null,
  now: woke.at + 60_000,
})
const began = whole.startedAt
const length = whole.endedAt - began

// The run with every time moved by the same amount. A slice is counted from the run's start, so
// the billing moves with it.
const later = (t, by) => (typeof t === 'number' ? t + by : t)
const moved = (run, by) => ({
  ...run,
  nameAt: later(run.nameAt, by),
  startedAt: later(run.startedAt, by),
  endedAt: later(run.endedAt, by),
  lastWordAt: later(run.lastWordAt, by),
  asOf: later(run.asOf, by),
  sessionEndedAt: later(run.sessionEndedAt, by),
  stops: run.stops.map((x) => ({ ...x, at: later(x.at, by), until: later(x.until, by) })),
  agents: run.agents.map((a) => ({ ...a, start: later(a.start, by), end: later(a.end, by), seenAt: later(a.seenAt, by), hook: { start: later(a.hook.start, by), stop: later(a.hook.stop, by) } })),
})

// "replay": from its start to its end in ninety seconds, twenty more on the landed face, then again.
// It is cut at a moment of the run's own time and then moved so that moment is now.
const SPEED = length / 90_000
const CYCLE = 110_000
// "minute": started a minute before the demo did, and moves at the pace it ran.
const runNow = {
  replay: () => {
    const into = Math.round(Math.min(((Date.now() - now) % CYCLE) * SPEED, length + 20_000))
    return moved(cutRun(whole, began + into), Date.now() - (began + into))
  },
  minute: () => cutRun(moved(whole, now - 60_000 - began), Date.now()),
}
// The engine run is read as the real inbox reads one; the other two are the cut runs above.
writeEngineRun(dataDir, now)
writeStoppedRuns(dataDir, now)
let notify = () => {}
const engine = createEngineRuns({ store, dir: dataDir, onChange: () => notify() })
const real = createRuns({ store, engine })
const runs = {
  list: (sessionId) => (runNow[sessionId] ? [summary(runNow[sessionId]())] : real.list(sessionId)),
  get: (sessionId, runId) => (runNow[sessionId] ? (runId === whole.id ? { ...runNow[sessionId](), reading: null, books: null } : null) : real.get(sessionId, runId)),
}
at(1.6, 'replay', 'C:\\work\\field-notes', 'UserPromptSubmit', { session_title: 'Wave 3, replayed at speed', prompt: 'Run wave 3. This one is a replay: ten minutes of a real run in ninety seconds, then again.' })
at(1.5, 'replay', 'C:\\work\\field-notes', 'PostToolBatch', { tool_calls: [{ tool_name: 'Workflow' }] })
at(1.1, 'minute', 'C:\\work\\field-notes', 'UserPromptSubmit', { session_title: 'Wave 4, its first minutes', prompt: 'Run wave 4.' })
at(1, 'minute', 'C:\\work\\field-notes', 'PostToolBatch', { tool_calls: [{ tool_name: 'Workflow' }] })

// The page polls Room on arrival, even when folded. Keep the tour off real accounts and limits.
const figure = (value) => ({ value, source: 'default' })
const vendor = (name, fiveHour, weekly, reserve, weeklyReserve) => ({
  name, signIn: { state: 'signed in', step: null },
  windows: { fiveHour: { usedPercent: fiveHour, resetsAt: null }, weekly: { usedPercent: weekly, resetsAt: null } },
  figuresAt: null, ageMinutes: null, source: null, conversations: null, pingAfterMin: null,
  limits: { fiveHour: figure(90), weekly: figure(90) },
  reserves: { fiveHour: figure(reserve), weekly: figure(weeklyReserve) },
  callsOut: 0, mayStart: { ok: true, refusal: null },
})
const room = {
  read: async () => ({
    known: true,
    room: {
      at: now,
      vendors: {
        claude: vendor('Claude (demo)', 38, 64, 3, 1),
        codex: vendor('Codex (demo)', 62, 45, 20, 3),
      },
      problems: ['Demo figures only. Settings are read-only.'],
      dataFolder: { dir: `sandbox/demo-data/${port}`, why: 'demo' },
      limitsFile: { path: `sandbox/demo-data/${port}/limits.json`, exists: false },
    },
  }),
  set: async () => ({ ok: false, error: 'Demo settings are read-only.', key: false }),
}
const wire = createDemoWire({ start: now, onChange: () => notify() })
// The canvas's conversations, in a folder of this run alone and gone with it. The script answers, at a pace one
// can watch. Whatever this machine is set to, the second yes that lets Codex answer is taken out.
const { CENTIMANUS_TALK_LIVE: _, ...env } = process.env
const talkDir = fs.mkdtempSync(path.join(dataDir, 'talk-'))
const talk = createTalk({ data: talkDir, env: { ...env, CENTIMANUS_TALK: 'offline', CENTIMANUS_TALK_PACE: '650' } })
const work = createDemoWork({ start: now, data: dataDir })
// The page's controls start scripts/demo-go.mjs in the engine's place, by the server's own code. The conductor is
// not run: a done or a ruling is kept in memory. The one key that is right here is the one printed below.
const PAIRING = 'demo'.repeat(8)
const key = async (given) => (given === PAIRING ? { ok: true } : { ok: false, error: 'that is not the key of this demo: it is printed where the demo was started', key: true })
const demoEngine = engineChild(dataDir, path.join(root, 'scripts', 'demo-go.mjs'))
const go = createGo({
  data: dataDir,
  db: path.join(dataDir, 'none.db'),
  engine: demoEngine,
  conduct: work.conduct,
  key,
  work,
  runs: { waits: (what) => runWaits(store.all(), what), known: (run) => Boolean(store.get(run)?.engine), over: (run) => store.get(run)?.ended === true, left: (what) => leftFor(store.get(what.run)?.engine ?? null, engine.registration(what.run)?.runDir ?? null, what), look: (run) => void engine.look(run) },
})
const ahead = createAhead({ data: dataDir, port: Number(asked), engine: demoEngine, work, way: go.way, onChange: () => notify() })
const app = createApp({ store, desktop: new DesktopIndex(null), token, webRoot: path.join(root, 'web', 'dist'), runs, engine, room, wire, key, work, go, ahead, talk })
notify = () => app.notify()
engine.start()
// The two runs move by the clock alone, so open pages are told once a second.
setInterval(() => app.notify(), 1000).unref()
app.server.listen(door, () => {
  console.log(`demo inbox  http://127.0.0.1:${port}/`)
  console.log('one session ("Live example") changes every few seconds; two show a workflow run; two are engine runs, and one of them asks; the rest stand still')
  console.log(`the atlas   http://127.0.0.1:${port}/?atlas  (open Thread and say what you need; a script answers, and no model is called)`)
  console.log(`the wire    http://127.0.0.1:${port}/#/wire  (made up; to pair this browser paste ${PAIRING})`)
  console.log(`the builds  http://127.0.0.1:${port}/  (under Builds; made up: five programs, one of them cannot be read)`)
})

// One session that keeps moving, through the real hook address, so the page is seen to update.
const hook = (body) =>
  fetch(`http://127.0.0.1:${port}/hook/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: 'live', cwd: 'C:\\work\\atlas', session_title: 'Live example', ...body }) }).catch(() => {})

const steps = [
  [0, { hook_event_name: 'UserPromptSubmit', prompt: 'Count the lines in every file and tell me the longest.' }],
  [5, { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_name: 'Glob' }] }],
  [5, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'wc -l src/**/*.ts | sort -n | tail -5', description: 'Count lines' } }],
  [12, { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_name: 'Bash' }] }],
  [4, { hook_event_name: 'Stop', last_assistant_message: 'The longest is `src/reduce.ts` at 214 lines.', background_tasks: [] }],
  [20, null],
]

async function live() {
  for (;;) {
    for (const [wait, body] of steps) {
      await new Promise((r) => setTimeout(r, wait * 1000))
      if (body) await hook(body)
      if (body) wire.port(body.hook_event_name !== 'Stop')
    }
  }
}
void live()

let ending = false
async function end() {
  if (ending) return
  ending = true
  await talk.close()
  fs.rmSync(talkDir, { recursive: true, force: true, maxRetries: 10 })
  process.exit(0)
}
process.on('SIGINT', end)
process.on('SIGTERM', end)
