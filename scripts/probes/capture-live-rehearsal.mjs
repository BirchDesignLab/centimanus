// A rehearsal for capture-live.mjs, which gets one try at a real run. Plays the run-w3 fixture
// into a made-up projects folder and a made-up journal, sixty times faster than it ran, with
// capture-live watching. Then checks that what it captured is the fixture again, that its ticks
// only grow and end at each file's length, and that no tick ran ahead of what was on disk.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/capture-live-rehearsal.mjs
//
// Reads the fixture and nothing under ~/.claude. Everything it writes is under
// sandbox/run-live-sim/. About twenty seconds. Exits 1 on any failure.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SPEED = 60
const here = path.join('sandbox', 'run-live-sim')
const fx = path.join('server', 'test', 'fixtures', 'run-w3')
const RUN = 'wf_5a9bbcc2-452'
const SESSION = 'sim-session-0001'
const simRoot = path.join(here, 'projects')
const runDir = path.join(simRoot, 'P', SESSION, 'subagents', 'workflows', RUN)
const dbFile = path.join(here, 'journal.db')
const outDir = path.join(here, 'out')
for (const p of [simRoot, outDir, dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) fs.rmSync(p, { recursive: true, force: true })
fs.mkdirSync(path.dirname(runDir), { recursive: true })

const db = new DatabaseSync(dbFile)
db.exec('PRAGMA journal_mode = WAL; CREATE TABLE events (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, source TEXT NOT NULL, session_id TEXT NOT NULL, event TEXT NOT NULL, agent_id TEXT, payload TEXT NOT NULL);')
const insert = db.prepare('INSERT INTO events (ts, source, session_id, event, agent_id, payload) VALUES (?, ?, ?, ?, ?, ?)')

const lines = (f) => fs.readFileSync(path.join(fx, f), 'utf8').split('\n').filter(Boolean)
const hooks = JSON.parse(fs.readFileSync(path.join(fx, 'hooks.json'), 'utf8')).events
const journal = lines('journal.jsonl').map((l) => JSON.parse(l))
const agents = journal.filter((l) => l.type === 'started').map((l) => l.agentId)
const fake = (a) => `real${a.slice(1).padStart(13, '0')}` // what the "vendor" calls an agent here
const startAt = new Map(hooks.filter((h) => h.event.hook_event_name === 'SubagentStart').map((h) => [h.event.agent_id, h.at]))
const stopAt = new Map(hooks.filter((h) => h.event.hook_event_name === 'SubagentStop').map((h) => [h.event.agent_id, h.at]))
const t0 = Math.min(...hooks.map((h) => h.at))

// Everything that happens, as [run time ms, what to do].
const plan = []
let floor = t0 - 500
for (const l of journal) {
  const when = l.type === 'launched' ? t0 - 500 : l.type === 'started' ? startAt.get(l.agentId) : stopAt.get(l.agentId) + 300
  floor = Math.max(floor, when)
  const raw = JSON.stringify({ ...l, ...(l.agentId ? { agentId: fake(l.agentId) } : {}) })
  plan.push([floor, { file: 'journal.jsonl', text: raw, split: l.type === 'result' }])
}
for (const a of agents) {
  plan.push([startAt.get(a), { file: `agent-${fake(a)}.meta.json`, whole: fs.readFileSync(path.join(fx, `agent-${a}.meta.json`), 'utf8') }])
  let f = startAt.get(a)
  for (const l of lines(`agent-${a}.jsonl`)) {
    const ts = Date.parse(JSON.parse(l).timestamp)
    if (Number.isFinite(ts)) f = Math.max(f, ts)
    plan.push([f, { file: `agent-${fake(a)}.jsonl`, text: l }])
  }
}
for (const h of hooks) {
  const e = { ...h.event, session_id: SESSION }
  if (e.agent_id) e.agent_id = fake(e.agent_id)
  if (e.agent_transcript_path) e.agent_transcript_path = e.agent_transcript_path.replace('{session}', `X:\\sim\\${SESSION}`).replace(/agent-a\d+/, `agent-${e.agent_id}`)
  if (e.prompt) e.prompt = e.prompt.replace('{session}', `X:\\sim\\${SESSION}`).replace('task-1', 'tk9')
  if (e.background_tasks) e.background_tasks = e.background_tasks.map((t) => ({ ...t, id: 'tk9', description: 'made up' }))
  plan.push([h.at, { row: [h.at, h.source, SESSION, e.hook_event_name, e.agent_id ?? null, JSON.stringify(e)] }])
}
plan.sort((a, b) => a[0] - b[0])

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/probes/capture-live.mjs', '--project', 'P', '--root', simRoot, '--db', dbFile, '--out', outDir, '--max', '3'], { stdio: ['ignore', 'pipe', 'inherit'] })
let said = ''
child.stdout.on('data', (d) => (said += d))
const done = new Promise((r) => child.on('exit', r))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await sleep(1500)

// Play. `wrote` logs when each whole line of each file was on disk.
const wrote = new Map()
const began = Date.now()
fs.mkdirSync(runDir, { recursive: true })
for (const [when, what] of plan) {
  const due = began + (when - (t0 - 500)) / SPEED
  if (due > Date.now()) await sleep(due - Date.now())
  if (what.row) insert.run(...what.row)
  else if (what.whole !== undefined) fs.writeFileSync(path.join(runDir, what.file), what.whole)
  else {
    const file = path.join(runDir, what.file)
    if (!wrote.has(what.file)) wrote.set(what.file, [])
    // Logged just before the write that makes the line whole: the earliest it could be on disk.
    if (what.split) {
      // a line caught half written
      fs.appendFileSync(file, what.text.slice(0, 20))
      await sleep(450)
      wrote.get(what.file).push(Date.now())
      fs.appendFileSync(file, what.text.slice(20) + '\n')
    } else {
      wrote.get(what.file).push(Date.now())
      fs.appendFileSync(file, what.text + '\n')
    }
  }
}
console.log(`played ${plan.length} steps in ${((Date.now() - began) / 1000).toFixed(1)}s; waiting for the capture to end`)
const code = await done
db.close()
console.log(said.trim())
if (code !== 0) {
  console.log(`FAIL: capture-live exited ${code}`)
  process.exit(1)
}

// 1. What it captured is the fixture again.
let bad = 0
const fail = (m) => {
  bad += 1
  console.log(`FAIL: ${m}`)
}
for (const f of fs.readdirSync(fx)) {
  if (f === 'README.md' || f === 'hooks.json') continue
  const a = fs.readFileSync(path.join(fx, f), 'utf8')
  const b = fs.existsSync(path.join(outDir, f)) ? fs.readFileSync(path.join(outDir, f), 'utf8') : null
  if (a !== b) fail(`${f} differs from the fixture`)
}
const norm = (h) => JSON.stringify(h.events).split('session-out').join('session-run-w3')
if (norm(JSON.parse(fs.readFileSync(path.join(outDir, 'hooks.json'), 'utf8'))) !== JSON.stringify(hooks)) fail('hooks.json differs from the fixture')

// 2. The ticks: counts only grow, end at each file's length, and never run ahead of the writer.
const T = JSON.parse(fs.readFileSync(path.join(outDir, 'ticks.json'), 'utf8'))
const now = new Map()
let partials = 0
let ahead = 0
let behind = 0
let checked = 0
let hooksNow = 0
for (const t of T.ticks) {
  for (const [name, [n, partial]] of Object.entries(t.files ?? {})) {
    if (n < (now.get(name) ?? 0)) fail(`${name} shrank in the ticks`)
    now.set(name, n)
    if (partial) partials += 1
    if (name.endsWith('.meta.json')) continue
    const real = name === 'journal.jsonl' ? name : name.replace(/agent-a(\d+)/, (_, d) => `agent-${fake(`a${d}`)}`)
    const w = wrote.get(real) ?? []
    const onDisk = w.filter((x) => x <= t.at).length
    const settled = w.filter((x) => x <= t.at - 1300).length
    checked += 1
    if (n > onDisk) ahead += 1
    if (n < settled) behind += 1
  }
  if ('hooks' in t) {
    if (t.hooks < hooksNow) fail('hooks went down in the ticks')
    hooksNow = t.hooks
  }
}
for (const [name, n] of now) {
  const have = fs.readFileSync(path.join(outDir, name), 'utf8').split('\n').filter(Boolean).length
  if (n !== have) fail(`${name}: ticks end at ${n}, the file has ${have} lines`)
}
if (hooksNow !== hooks.length) fail(`ticks end at ${hooksNow} hooks, hooks.json has ${hooks.length}`)
if (ahead) fail(`${ahead} of ${checked} tick counts ran ahead of what was on disk`)
if (behind) fail(`${behind} of ${checked} tick counts were more than 1.3s stale`)
if (T.rewritten.length) fail(`rewritten: ${JSON.stringify(T.rewritten)}`)
if (T.journalSeen.length !== journal.length) fail(`journalSeen has ${T.journalSeen.length}, the journal ${journal.length} lines`)
console.log(`ticks ${T.ticks.length}, tick counts checked ${checked}, half-written lines caught ${partials}, wake seen ${T.wakeSeenAt !== null}`)
console.log(bad ? `${bad} FAILURES` : 'rehearsal: all checks pass')
process.exit(bad ? 1 : 0)
