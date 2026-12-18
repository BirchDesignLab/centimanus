// What a wave costs, per task: calls made, minutes, and how far each vendor's five-hour window moved,
// from the engine run folders that can still be reached. Written before conductor/src/forecast.ts, whose
// costs table (conductor/src/costs.ts) is held to what this finds and to the earlier probes' figures.
//
// Usage: node scripts/probes/wave-costs.mjs [<data folder>] [--also <folder>]...
// The data folder is the argument, else $CENTIMANUS_DATA, else <repo>/data. Registrations under
// <data>/engine-runs name run folders; each --also folder is searched (as run-ends.mjs searches) for run
// folders holding a journal.jsonl whose run_start names a runId.
// Read only: nothing is written, nothing is run, nothing is paid. Raw output goes under sandbox/ by
// redirecting it.
//
// A call is an agent_reserved line and its agent_end. Minutes of a call are agent_end.ms; minutes of a run
// are run_start to its last line. Claude's five-hour window is read from the rate_limit_event lines of a
// call's kept events.jsonl (as window-costs.mjs does); Codex's is not in its stream, so it is not here.
// "Per task" needs the task count: the run's args file, when it is still there, lists `tasks`. A run
// whose count cannot be read has per-run figures only. A script whose name has no "wave" in it is not a
// wave (a smoke script, a fixture) and is counted apart.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const also = []
let dataArg = null
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--also') also.push(path.resolve(args[++i] ?? ''))
  else dataArg = args[i]
}
const data = path.resolve(dataArg ?? process.env.CENTIMANUS_DATA ?? path.join(root, 'data'))
const at = (arr, f) => {
  const s = [...arr].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor(f * s.length))] : null
}
const fig = (arr, d = 1) => (arr.length ? `median ${at(arr, 0.5).toFixed(d)}, high ${Math.max(...arr).toFixed(d)} (of ${arr.length})` : 'no figure')
const lines = (file) => {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch {
    return null
  }
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

console.log(`data folder: ${data}`)
for (const a of also) console.log(`also searched: ${a}`)

// ---------- which run folders ----------
const regDir = path.join(data, 'engine-runs')
let names = []
try { names = fs.readdirSync(regDir).filter((n) => n.endsWith('.json')) } catch (e) { console.log(`no ${regDir}: ${e.code}`) }
const folders = new Map()
let gone = 0
for (const n of names) {
  const r = readJson(path.join(regDir, n))
  if (!r || typeof r.runDir !== 'string') continue
  if (fs.existsSync(path.join(r.runDir, 'journal.jsonl'))) folders.set(r.runDir, 'registered')
  else gone += 1
}
console.log(`registrations: ${names.length}; their run folders gone: ${gone}; still there: ${folders.size}`)
function find(dir, depth, into) {
  if (depth > 6) return
  let ents
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  if (ents.some((e) => e.isFile() && e.name === 'journal.jsonl')) into.add(dir)
  for (const e of ents) if (e.isDirectory() && !['node_modules', '.git', 'agents'].includes(e.name)) find(path.join(dir, e.name), depth + 1, into)
}
const found = new Set()
for (const a of also) find(a, 0, found)
for (const d of found) if (!folders.has(d)) folders.set(d, 'found by --also')

// ---------- each run ----------
const runs = []
for (const dir of folders.keys()) {
  const j = lines(path.join(dir, 'journal.jsonl'))
  const start = j?.find((l) => l.type === 'run_start' && typeof l.runId === 'string')
  if (!start) continue
  const reserved = new Map(j.filter((l) => l.type === 'agent_reserved').map((l) => [`${l.key}:${l.attempt}`, l]))
  const calls = []
  for (const end of j.filter((l) => l.type === 'agent_end')) {
    const r = reserved.get(`${end.key}:${end.attempt}`)
    if (!r) continue
    const five = []
    for (const e of lines(path.join(r.outDir ?? '', 'events.jsonl')) ?? []) {
      const u = e.type === 'rate_limit_event' ? e.rate_limit_info?.unifiedWindows?.five_hour?.utilization : undefined
      if (typeof u === 'number') five.push(u)
    }
    calls.push({ seat: r.seat, minutes: (end.ms ?? 0) / 60000, moved: five.length ? Math.round((Math.max(...five) - Math.min(...five)) * 100) : null })
  }
  const argsFile = typeof start.argsFile === 'string' ? readJson(start.argsFile) : null
  const tasks = Array.isArray(argsFile?.tasks) ? argsFile.tasks.length : null
  const t0 = Date.parse(start.t)
  const t1 = Date.parse(j.at(-1).t)
  const script = path.basename(String(start.script).replace(/\\/g, '/'))
  runs.push({ dir, how: folders.get(dir), id: start.runId, script, isWave: /wave/i.test(script), calls, tasks, minutes: Number.isFinite(t1 - t0) ? (t1 - t0) / 60000 : null, ended: j.some((l) => l.type === 'run_end') })
}
console.log(`engine run folders reached: ${runs.length} (${runs.filter((r) => r.how === 'registered').length} registered, ${runs.filter((r) => r.how !== 'registered').length} found by --also)`)
console.log(`  wave scripts (a name with "wave"): ${runs.filter((r) => r.isWave).length}; other scripts (smoke, fixtures, probes): ${runs.filter((r) => !r.isWave).length}`)
const waves = runs.filter((r) => r.isWave)
for (const r of runs) console.log(`  ${r.id}  ${r.script}  ${r.isWave ? 'wave' : 'not a wave'}  calls ${r.calls.length}  minutes ${r.minutes === null ? '?' : r.minutes.toFixed(1)}  tasks ${r.tasks ?? 'not readable'}  run_end ${r.ended ? 'yes' : 'no'}  [${r.how}]`)

// ---------- figures ----------
console.log('\n== per wave run (a name with "wave"; an exercised or demo folder is still not a real wave, see below)')
console.log(`  calls: ${fig(waves.map((r) => r.calls.length), 0)}`)
console.log(`  minutes: ${fig(waves.map((r) => r.minutes).filter((m) => m !== null))}`)
const withTasks = waves.filter((r) => r.tasks)
console.log(`  wave runs whose task count is readable: ${withTasks.length} of ${waves.length}`)
console.log(`  per task, calls: ${fig(withTasks.map((r) => r.calls.length / r.tasks))}; minutes: ${fig(withTasks.filter((r) => r.minutes !== null).map((r) => r.minutes / r.tasks))}`)
console.log('\n== five-hour window points one call moved, from kept events (Claude only)')
for (const seat of ['claude', 'codex']) {
  const all = runs.flatMap((r) => r.calls).filter((c) => c.seat === seat)
  const moved = all.map((c) => c.moved).filter((m) => m !== null)
  console.log(`  ${seat}: ${all.length} calls reached; with a window figure: ${moved.length}; ${seat === 'codex' ? 'Codex windows are not in its stream (codex-room.mjs reads its rollout files)' : fig(moved, 0)}`)
}
// demo-data is the inbox's made-up afternoon (npm run demo), not a run that was paid for.
const real = waves.filter((r) => !/demo-data/.test(r.dir) && r.calls.some((c) => c.minutes > 0))
console.log(`\nwave runs reached with a call that took time (not an instant stand-in): ${real.length}`)
if (real.length === 0) console.log("no real wave run folder can be reached on this machine: the figures to use are the earlier probes' (window-costs.mjs, merge-waits.mjs) and queryModule's recorded waves, see README.")
