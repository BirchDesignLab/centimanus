#!/usr/bin/env node
// Slice 0, probe 1 of docs/plans/2026-11-24-engine.md: the launch as it will be made.
//
//   node scripts/probes/engine-launch.mjs [--default-context]
//
// Starts the spike's two-agent example (one Claude seat on Haiku, one Codex seat on gpt-6-luna at
// low effort), with the inbox up, and then reads the inbox's journal, read only, for anything the
// seats sent to the hook address. Costs a fraction of a cent and a little of the Codex plan.
//
// It answers: did both seats run on the machine's own logins; did either send hook events, under
// which session ids; does a seat's own id match what the engine recorded for it.
// --default-context runs the Claude seat without the lean flags, as a control.
//
// Prints ids cut to 8 characters, event names and counts. No prompt or reply text.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const spike = path.resolve(root, '..', 'onetool-spike')
const control = process.argv.includes('--default-context')
const out = path.join(root, 'sandbox', 'engine-plan', control ? 'launch-control' : 'launch')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const seats = path.join(out, 'seats.json')
fs.writeFileSync(seats, JSON.stringify({ default: { seat: 'claude' }, rules: { checker: { seat: 'codex', model: 'gpt-6-luna', effort: 'low' } } }, null, 2))

const short = (id) => String(id ?? '').slice(0, 8)
const t0 = Date.now()
const args = ['src/run.ts', 'examples/pair-smoke.js', '--seats', seats, '--run-dir', path.join(out, 'run'), '--timeout-min', '5']
if (control) args.push('--default-context')
const ran = spawnSync(process.execPath, args, { cwd: spike, encoding: 'utf8' })
const t1 = Date.now()
fs.writeFileSync(path.join(out, 'stdout.txt'), ran.stdout ?? '')
fs.writeFileSync(path.join(out, 'stderr.txt'), ran.stderr ?? '')
console.log(`spike exit ${ran.status}, ${Math.round((t1 - t0) / 1000)} s${control ? ' (default context)' : ' (lean)'}`)

// What the spike's own journal says each seat was.
const journal = path.join(out, 'run', 'journal.jsonl')
const seatSessions = new Map()
if (fs.existsSync(journal)) {
  for (const line of fs.readFileSync(journal, 'utf8').split('\n')) {
    if (!line.trim()) continue
    let e
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (e.type !== 'agent_end') continue
    seatSessions.set(e.session, e.label)
    const u = e.usage ?? {}
    console.log(`  ${e.label}: seat ${e.seat}, model ${e.model ?? '(none)'}${e.effort ? `/${e.effort}` : ''}, ok ${e.ok}, ${Math.round(e.ms / 1000)} s, in ${u.input} out ${u.output} cache read ${u.cacheRead} write ${u.cacheWrite}, cost ${e.costUsd ?? 'not reported'}, session ${short(e.session)}${e.error ? `, error: ${String(e.error).slice(0, 160)}` : ''}`)
  }
}

// What reached the inbox while the run was going, and a little after.
await new Promise((r) => setTimeout(r, 4000))
const db = new DatabaseSync(path.join(root, 'data', 'journal.db'), { readOnly: true })
const rows = db.prepare('SELECT ts, source, session_id, event, agent_id, payload FROM events WHERE ts >= ? ORDER BY id').all(t0 - 1000)
const bySession = new Map()
for (const r of rows) {
  const s = bySession.get(r.session_id) ?? { events: {}, source: r.source, cwd: null, first: r.ts }
  s.events[r.event] = (s.events[r.event] ?? 0) + 1
  try {
    const p = JSON.parse(r.payload)
    if (typeof p.cwd === 'string') s.cwd = p.cwd
  } catch {
    // not JSON: leave the folder unknown
  }
  bySession.set(r.session_id, s)
}
console.log(`\ninbox journal: ${rows.length} event(s) in ${bySession.size} session(s) since the run began`)
for (const [id, s] of bySession) {
  const seat = seatSessions.get(id)
  const inSpike = s.cwd ? path.resolve(s.cwd).toLowerCase().startsWith(spike.toLowerCase()) : false
  console.log(`  ${short(id)}  ${seat ? `SEAT ${seat}` : inSpike ? 'in the spike folder, not a recorded seat' : 'another session'}  ${Object.entries(s.events).map(([k, n]) => `${k} x${n}`).join(', ')}`)
}
const seen = [...seatSessions.keys()].filter((id) => bySession.has(id)).length
console.log(`\n${seen} of ${seatSessions.size} seat session(s) sent hook events to the inbox`)
