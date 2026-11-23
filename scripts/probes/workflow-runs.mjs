#!/usr/bin/env node
// What a workflow run leaves on disk, as the shape a picture of it needs.
//
//   node scripts/probes/workflow-runs.mjs [out.json] [project:run ...]
//
// With no runs named it takes every run of this project. A run is named by its transcripts folder
// and its id, for example C--git-someproject:wf_0123abcd-456, so the big runs of other projects
// can be drawn too.
//
// Reads, and only reads, the transcripts folders under ~/.claude/projects: for each
// workflow run (subagents/workflows/<run>/) its journal.jsonl (who started, under which phase,
// what each returned), each agent's meta file (model) and transcript (first and last timestamp,
// tokens). Writes one JSON file: runs, each with its agents in start order. No prompt text, no
// reply text, no path and no session id is kept: labels, phases, models, times, tokens, outcomes.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const out = process.argv[2] ?? path.join('sandbox', 'workflow-runs.json')
const projects = path.join(os.homedir(), '.claude', 'projects')
const picks = process.argv.slice(3).map((p) => p.split(':'))
const wanted = (project, wf) => (picks.length ? picks.some(([p, w]) => p === project && w === wf) : project === 'C--git-onetool')

const outcome = (r) => {
  if (!r || typeof r !== 'object') return 'done'
  if (typeof r.verdict === 'string') return r.verdict === 'pass' ? 'pass' : 'fail'
  if (typeof r.ok === 'boolean') return r.ok ? 'pass' : 'fail'
  if (r.status === 'DONE_WITH_CONCERNS') return 'concerns'
  return 'done'
}

const runs = []
const folders = picks.length ? [...new Set(picks.map(([p]) => p))] : ['C--git-onetool']
for (const project of folders) {
 const root = path.join(projects, project)
 for (const session of fs.existsSync(root) ? fs.readdirSync(root) : []) {
  const wfRoot = path.join(root, session, 'subagents', 'workflows')
  if (!fs.existsSync(wfRoot) || !fs.statSync(wfRoot).isDirectory()) continue
  for (const wf of fs.readdirSync(wfRoot)) {
    if (!wanted(project, wf)) continue
    const dir = path.join(wfRoot, wf)
    const journal = path.join(dir, 'journal.jsonl')
    if (!fs.existsSync(journal)) continue
    const lines = []
    for (const l of fs.readFileSync(journal, 'utf8').split('\n')) {
      try {
        if (l) lines.push(JSON.parse(l))
      } catch {
        // a half-written line is skipped
      }
    }
    const results = new Map(lines.filter((l) => l.type === 'result').map((l) => [l.agentId, l.result]))
    const agents = []
    for (const s of lines.filter((l) => l.type === 'started')) {
      let first = null
      let last = null
      const replies = new Map()
      try {
        for (const l of fs.readFileSync(path.join(dir, `agent-${s.agentId}.jsonl`), 'utf8').split('\n')) {
          if (!l) continue
          let j
          try {
            j = JSON.parse(l)
          } catch {
            continue
          }
          const ts = j.timestamp ? Date.parse(j.timestamp) : NaN
          if (Number.isFinite(ts)) {
            first = first ?? ts
            last = ts
          }
          const u = j.message?.usage
          if (j.type === 'assistant' && u && j.message.id) replies.set(j.message.id, (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0))
        }
      } catch {
        // no transcript: the agent is listed without times
      }
      let model = null
      try {
        model = JSON.parse(fs.readFileSync(path.join(dir, `agent-${s.agentId}.meta.json`), 'utf8')).model ?? null
      } catch {
        // no meta file
      }
      if (first === null) continue
      agents.push({ label: s.label, phase: s.phase ?? '', model, start: first, end: last, tokens: [...replies.values()].reduce((a, b) => a + b, 0), outcome: outcome(results.get(s.agentId)), finished: results.has(s.agentId) })
    }
    if (!agents.length) continue
    agents.sort((a, b) => a.start - b.start)
    const t0 = agents[0].start
    runs.push({
      id: wf,
      project: project.replace(/^C--git-/, ''),
      startedAt: t0,
      seconds: Math.round((Math.max(...agents.map((a) => a.end)) - t0) / 1000),
      agents: agents.map((a) => ({ ...a, start: Math.round((a.start - t0) / 1000), end: Math.max(Math.round((a.end - t0) / 1000), Math.round((a.start - t0) / 1000) + 1) })),
    })
  }
 }
}
runs.sort((a, b) => a.startedAt - b.startedAt)
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, `${JSON.stringify(runs, null, 1)}\n`)
for (const r of runs) console.log(r.project, r.id, new Date(r.startedAt).toISOString().slice(0, 16), `${r.agents.length} agents`, `${r.seconds}s`, [...new Set(r.agents.map((a) => a.phase))].join(' | '))
console.log(`wrote ${out}`)
