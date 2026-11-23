#!/usr/bin/env node
// How a workflow run shows up in the inbox's own journal, and how that lines up with what the run
// leaves on disk. Asked before planning a live picture of a run: which facts are the vendor's own
// events, and which would have to be read from files.
//
//   node scripts/probes/workflow-live.mjs [journal.db]        default data/journal.db
//
// Reads, and only reads, the journal and the run folders the journal points at. Prints ids, names,
// statuses, counts and time differences. No prompt text, no reply text, no path.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(process.argv[2] ?? path.join('data', 'journal.db'), { readOnly: true })
const rows = (sql, ...a) => db.prepare(sql).all(...a)
const tag = (text, name) => (new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text) ?? [])[1] ?? ''
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`

// 1. A workflow left running at the end of a turn: Stop.background_tasks.
const tasks = new Map()
for (const r of rows("SELECT ts, session_id, payload FROM events WHERE event='Stop' ORDER BY id")) {
  let list
  try {
    list = JSON.parse(r.payload).background_tasks
  } catch {
    continue
  }
  for (const t of Array.isArray(list) ? list : []) {
    if (t?.type !== 'workflow') continue
    const seen = tasks.get(t.id) ?? { name: t.name, session: r.session_id, firstStop: r.ts, stops: 0, keys: Object.keys(t).join(','), text: JSON.stringify(t) }
    seen.stops += 1
    seen.lastStop = r.ts
    tasks.set(t.id, seen)
  }
}

// 2. The wake when a background task reports back: a prompt nobody typed, <task-notification>.
const wakes = []
for (const r of rows("SELECT ts, session_id, payload FROM events WHERE event='UserPromptSubmit' ORDER BY id")) {
  let prompt
  try {
    prompt = JSON.parse(r.payload).prompt
  } catch {
    continue
  }
  if (typeof prompt !== 'string' || !/^\s*<task-notification>/.test(prompt)) continue
  wakes.push({ ts: r.ts, session: r.session_id, id: tag(prompt, 'task-id').trim(), status: tag(prompt, 'status').trim(), tags: [...new Set(prompt.match(/<[a-z-]+>/g) ?? [])].join(' '), text: prompt })
}

// 3. Each workflow agent's start and stop, as hook events.
const agents = new Map()
for (const r of rows("SELECT ts, event, session_id, agent_id, payload FROM events WHERE event IN ('SubagentStart','SubagentStop') ORDER BY id")) {
  let p
  try {
    p = JSON.parse(r.payload)
  } catch {
    continue
  }
  if (p.agent_type !== 'workflow-subagent') continue
  const a = agents.get(p.agent_id) ?? { session: r.session_id }
  if (r.event === 'SubagentStart') a.start = r.ts
  else {
    a.stop = r.ts
    a.file = typeof p.agent_transcript_path === 'string' ? p.agent_transcript_path : null
  }
  agents.set(p.agent_id, a)
}

// 4. The run folders those agents wrote in, and what each folder's own journal says.
const runs = new Map()
for (const [id, a] of agents) {
  if (!a.file) continue
  const dir = path.dirname(a.file)
  const run = runs.get(dir) ?? { id: path.basename(dir), session: a.session, hookAgents: [] }
  run.hookAgents.push({ id, ...a })
  runs.set(dir, run)
}

console.log(`workflow tasks seen on Stop: ${tasks.size}`)
for (const [id, t] of tasks) {
  const wake = wakes.find((w) => w.id === id)
  console.log(`  task ${id} name=${t.name} keys=${t.keys} listed on ${t.stops} Stop(s); wake: ${wake ? `status=${wake.status} ${secs(wake.ts - t.firstStop)} after the first Stop that listed it` : 'none journaled'}`)
}
console.log(`task-notification wakes: ${wakes.length}, of which for a workflow task: ${wakes.filter((w) => tasks.has(w.id)).length}`)
if (wakes[0]) console.log(`  wake tags: ${wakes[0].tags}`)
console.log(`  wake statuses: ${JSON.stringify(Object.fromEntries([...new Set(wakes.map((w) => w.status))].map((s) => [s, wakes.filter((w) => w.status === s).length])))}`)

console.log(`workflow agents by hook: ${agents.size} (${[...agents.values()].filter((a) => a.start && a.stop).length} with both a start and a stop)`)
for (const [dir, run] of runs) {
  const lines = []
  try {
    for (const l of fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').split('\n')) {
      try {
        if (l) lines.push(JSON.parse(l))
      } catch {
        // a half-written line is skipped
      }
    }
  } catch {
    console.log(`  run ${run.id}: its journal could not be read`)
    continue
  }
  const started = lines.filter((l) => l.type === 'started')
  const results = new Set(lines.filter((l) => l.type === 'result').map((l) => l.agentId))
  const byHook = new Map(run.hookAgents.map((a) => [a.id, a]))
  const startGaps = []
  const stopGaps = []
  let order = 0
  let prev = -Infinity
  for (const s of started) {
    const h = byHook.get(s.agentId)
    if (!h) continue
    if (h.start >= prev) order += 1
    prev = h.start ?? prev
    let first = null
    let last = null
    try {
      for (const l of fs.readFileSync(path.join(dir, `agent-${s.agentId}.jsonl`), 'utf8').split('\n')) {
        const m = /"timestamp":"([^"]+)"/.exec(l)
        const ts = m ? Date.parse(m[1]) : NaN
        if (!Number.isFinite(ts)) continue
        first = first ?? ts
        last = ts
      }
    } catch {
      // no transcript
    }
    if (first !== null && h.start) startGaps.push(first - h.start)
    if (last !== null && h.stop) stopGaps.push(h.stop - last)
  }
  const span = (g) => (g.length ? `${secs(Math.min(...g))} to ${secs(Math.max(...g))}` : 'none')
  const hookTimes = run.hookAgents.flatMap((a) => [a.start, a.stop]).filter(Boolean)
  const task = [...tasks].find(([, t]) => t.session === run.session && t.firstStop >= Math.min(...hookTimes) - 60_000 && t.firstStop <= Math.max(...hookTimes))
  const wake = task ? wakes.find((w) => w.id === task[0]) : null
  console.log(`  run ${run.id}: journal lines ${JSON.stringify(Object.fromEntries([...new Set(lines.map((l) => l.type))].map((t) => [t, lines.filter((l) => l.type === t).length])))}`)
  console.log(`    started ${started.length}, with a result ${started.filter((s) => results.has(s.agentId)).length}, matched to a hook start by agent id ${started.filter((s) => byHook.has(s.agentId)).length}; journal order follows hook start order for ${order} of ${started.length}`)
  console.log(`    first transcript line after the hook start: ${span(startGaps)}; hook stop after the last transcript line: ${span(stopGaps)}`)
  console.log(`    task on Stop: ${task ? `${task[0]} (${task[1].name})` : 'not matched'} (matched by time within the session); wake after the last agent's stop: ${wake ? secs(wake.ts - Math.max(...hookTimes)) : 'none'}`)
  // Is the run's folder name written anywhere the vendor's events carry, so no matching by time is needed?
  const where = [task && task[1].text.includes(run.id) ? 'the task on Stop' : null, wake && wake.text.includes(run.id) ? `the wake (${['output-file', 'summary', 'result', 'diagnostics'].filter((t) => tag(wake.text, t).includes(run.id)).join(', ') || 'outside its named tags'})` : null].filter(Boolean)
  console.log(`    the run's folder name appears in: ${where.length ? where.join(' and ') : 'neither the task on Stop nor the wake'}`)
}
