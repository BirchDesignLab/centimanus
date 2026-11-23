#!/usr/bin/env node
// What the agents of workflow runs return, as shapes: which fields a seat's result record has and
// which short enum values they take. Asked because the first probe (workflow-runs.mjs) read two
// fields and drew everything else as "done" (docs/proposals/run-picture/REVIEW.md), and a picture
// of a run needs every way a seat can say no, stop, or ask.
//
//   node scripts/probes/workflow-shapes.mjs                 every run under ~/.claude/projects
//   node scripts/probes/workflow-shapes.mjs <project:run>   only the runs named
//
// Reads, and only reads, each run's journal.jsonl, and asks whether each agent's transcript and
// meta file exist without opening them. Prints field names, value types, counts, and the values of
// short enum-like strings (letters, spaces, hyphens and underscores, at most 24 long). No prompt
// text, no reply text, no path and no session id.
//
// Project folders never to be read are listed in docs/private/probe-skip.txt, one pattern a line.
// That file is not committed, because the names are the developer's. Without it the probe reads
// only the runs named on the command line, never every project.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.join(os.homedir(), '.claude', 'projects')
const picks = process.argv.slice(2).map((p) => p.split(':'))
const ENUM = /^[A-Za-z][A-Za-z_ -]{0,23}$/
let skips = null
try {
  skips = fs
    .readFileSync(path.join('docs', 'private', 'probe-skip.txt'), 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => new RegExp(l, 'i'))
} catch {
  // no list
}
if (!skips && !picks.length) {
  console.error('No docs/private/probe-skip.txt, so every project will not be read. Name the runs: <project:run> ...')
  process.exit(1)
}
const SKIP = { test: (name) => (skips ?? []).some((re) => re.test(name)) }

const stemOf = (label) =>
  String(label ?? '')
    .split(':')[0]
    .replace(/-(r[0-9]+|[0-9]+|impl|pre|t[0-9]+)$/, '')
    .slice(0, 32) || '(no label)'

// field path -> { types: Map, values: Map }
const seats = new Map()
const note = (seat, field, v) => {
  if (!seats.has(seat)) seats.set(seat, { n: 0, noResult: 0, nonObject: 0, fields: new Map() })
  const f = seats.get(seat).fields
  if (!f.has(field)) f.set(field, { n: 0, types: new Map(), values: new Map() })
  const e = f.get(field)
  e.n += 1
  const t = v === null ? 'null' : Array.isArray(v) ? (v.length ? 'array' : 'empty array') : typeof v
  e.types.set(t, (e.types.get(t) ?? 0) + 1)
  if (typeof v === 'boolean') e.values.set(String(v), (e.values.get(String(v)) ?? 0) + 1)
  else if (typeof v === 'string' && ENUM.test(v)) e.values.set(v, (e.values.get(v) ?? 0) + 1)
}

// The fields a picture of a run would read, added up over every seat: field -> value -> agents.
// A list field counts an agent once per value it holds.
const SIGNALS = ['status', 'verdict', 'ok', 'cases[].result', 'checks[].verdict', 'verdicts[].verdict', 'results[].result', 'rulings[].decision', 'declined[].kind']
const ASKS = ['questions', 'founder_questions', 'open_for_founder', 'openQuestions']
const signals = new Map(SIGNALS.map((s) => [s, new Map()]))
const asks = new Map(ASKS.map((s) => [s, 0]))
const tally = (r) => {
  for (const s of SIGNALS) {
    const [list, key] = s.includes('[].') ? s.split('[].') : [null, s]
    const seen = new Set()
    if (!list) {
      const v = r[key]
      if (typeof v === 'boolean' || (typeof v === 'string' && ENUM.test(v))) seen.add(String(v))
    } else if (Array.isArray(r[list])) {
      for (const item of r[list]) {
        const v = item && typeof item === 'object' ? item[key] : undefined
        if (typeof v === 'boolean' || (typeof v === 'string' && ENUM.test(v))) seen.add(String(v))
      }
    }
    for (const v of seen) signals.get(s).set(v, (signals.get(s).get(v) ?? 0) + 1)
  }
  for (const a of ASKS) if (Array.isArray(r[a]) && r[a].length) asks.set(a, asks.get(a) + 1)
}

let runs = 0
let lines = 0
const lineTypes = new Map()
const lineKeys = new Map()
let nested = 0
// The journal's lines joined by agent id inside each run, so "started less results less failed" is
// a count of agents and not a subtraction of line totals.
const join = { agents: 0, startedTwice: 0, result: 0, failed: 0, both: 0, neither: 0, resultNoStart: 0, failedNoStart: 0, manyResults: 0, failedWithTranscript: 0, failedWithMeta: 0, neitherWithTranscript: 0, neitherInFreshRun: 0, runsWithNeither: 0, runsNoLaunched: 0 }
const has = (file) => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}
for (const project of fs.readdirSync(root)) {
  if (SKIP.test(project)) continue
  if (picks.length && !picks.some(([p]) => p === project)) continue
  let sessions = []
  try {
    sessions = fs.readdirSync(path.join(root, project))
  } catch {
    continue
  }
  for (const session of sessions) {
    const wfRoot = path.join(root, project, session, 'subagents', 'workflows')
    let wfs = []
    try {
      wfs = fs.readdirSync(wfRoot)
    } catch {
      continue
    }
    for (const wf of wfs) {
      if (picks.length && !picks.some(([p, w]) => p === project && w === wf)) continue
      let text
      try {
        text = fs.readFileSync(path.join(wfRoot, wf, 'journal.jsonl'), 'utf8')
      } catch {
        continue
      }
      runs += 1
      const started = new Map()
      const results = new Map()
      const failed = new Set()
      const resultLines = new Map()
      let launched = false
      let startedLines = 0
      for (const l of text.split('\n')) {
        if (!l) continue
        let j
        try {
          j = JSON.parse(l)
        } catch {
          continue
        }
        lines += 1
        lineTypes.set(j.type, (lineTypes.get(j.type) ?? 0) + 1)
        if (!lineKeys.has(j.type)) lineKeys.set(j.type, new Set())
        for (const k of Object.keys(j)) lineKeys.get(j.type).add(k)
        if (j.type === 'launched') launched = true
        if (j.type === 'started') {
          started.set(j.agentId, j)
          startedLines += 1
        }
        if (j.type === 'result') {
          results.set(j.agentId, j.result)
          resultLines.set(j.agentId, (resultLines.get(j.agentId) ?? 0) + 1)
        }
        if (j.type === 'failed') failed.add(j.agentId)
      }
      // The join. A run written in the last hour may still be going, so an agent with neither line
      // there may simply not be done.
      let fresh = false
      try {
        fresh = Date.now() - fs.statSync(path.join(wfRoot, wf, 'journal.jsonl')).mtimeMs < 3_600_000
      } catch {
        // not known
      }
      if (!launched) join.runsNoLaunched += 1
      join.agents += started.size
      join.startedTwice += startedLines - started.size
      let neitherHere = 0
      for (const id of started.keys()) {
        const r = results.has(id)
        const f = failed.has(id)
        if (r) join.result += 1
        if (f) join.failed += 1
        if (r && f) join.both += 1
        if (f) {
          if (has(path.join(wfRoot, wf, `agent-${id}.jsonl`))) join.failedWithTranscript += 1
          if (has(path.join(wfRoot, wf, `agent-${id}.meta.json`))) join.failedWithMeta += 1
        }
        if (!r && !f) {
          join.neither += 1
          neitherHere += 1
          if (has(path.join(wfRoot, wf, `agent-${id}.jsonl`))) join.neitherWithTranscript += 1
          if (fresh) join.neitherInFreshRun += 1
        }
      }
      if (neitherHere) join.runsWithNeither += 1
      for (const id of results.keys()) if (!started.has(id)) join.resultNoStart += 1
      for (const id of failed) if (!started.has(id)) join.failedNoStart += 1
      for (const n of resultLines.values()) if (n > 1) join.manyResults += 1
      // A run inside an agent would show as a deeper spawn depth in the agent's meta file.
      for (const id of started.keys()) {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(wfRoot, wf, `agent-${id}.meta.json`), 'utf8'))
          if (typeof meta.spawnDepth === 'number' && meta.spawnDepth > 1) nested += 1
        } catch {
          // no meta file
        }
      }
      for (const [id, s] of started) {
        const seat = stemOf(s.label)
        if (!seats.has(seat)) seats.set(seat, { n: 0, noResult: 0, nonObject: 0, fields: new Map() })
        const e = seats.get(seat)
        e.n += 1
        if (!results.has(id)) {
          e.noResult += 1
          continue
        }
        const r = results.get(id)
        if (!r || typeof r !== 'object' || Array.isArray(r)) {
          e.nonObject += 1
          continue
        }
        tally(r)
        for (const [k, v] of Object.entries(r)) {
          note(seat, k, v)
          // One level into arrays of objects: a verifier's cases, a recheck's verdicts, a ruler's rulings.
          if (Array.isArray(v)) for (const item of v) if (item && typeof item === 'object' && !Array.isArray(item)) for (const [k2, v2] of Object.entries(item)) if (typeof v2 === 'boolean' || (typeof v2 === 'string' && ENUM.test(v2))) note(seat, `${k}[].${k2}`, v2)
        }
      }
    }
  }
}

const show = (m, max = 8) =>
  [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([k, n]) => `${k} x${n}`)
    .join(', ') + (m.size > max ? `, and ${m.size - max} more` : '')

console.log(`${runs} runs, ${lines} journal lines. Line types: ${show(lineTypes)}`)
for (const [t, keys] of lineKeys) console.log(`  ${t}: ${[...keys].join(', ')}`)
console.log(`agents whose meta file gives a spawn depth over 1: ${nested}`)
console.log('Joined by agent id, inside each run:')
console.log(`  agents started: ${join.agents} (started lines repeating an agent id: ${join.startedTwice}); runs with no launched line: ${join.runsNoLaunched}`)
console.log(`  with a result line: ${join.result}; with a failed line: ${join.failed}; with both: ${join.both}; with neither: ${join.neither}, in ${join.runsWithNeither} runs`)
console.log(`  result lines for an agent that never started: ${join.resultNoStart}; failed lines for one: ${join.failedNoStart}; agents with more than one result line: ${join.manyResults}`)
console.log(`  agents with a failed line: ${join.failedWithTranscript} of ${join.failed} have a transcript, ${join.failedWithMeta} a meta file`)
console.log(`  agents with neither line: ${join.neitherWithTranscript} of ${join.neither} have a transcript; ${join.neitherInFreshRun} are in a run written in the last hour`)
console.log('Across every seat, agents holding each value:')
for (const [s, m] of signals) console.log(`  ${s}: ${show(m, 14) || 'never seen'}`)
console.log(`  a list of questions that is not empty: ${[...asks].map(([k, n]) => `${k} x${n}`).join(', ')}`)
const order = [...seats.entries()].sort((a, b) => b[1].n - a[1].n)
console.log(`${order.length} seat names (labels cut at the first colon, round and task suffixes dropped). The 40 most used:`)
for (const [seat, e] of order.slice(0, 40)) {
  console.log(`\n${seat}  x${e.n}${e.noResult ? `, no result line x${e.noResult}` : ''}${e.nonObject ? `, result not an object x${e.nonObject}` : ''}`)
  for (const [field, f] of [...e.fields.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 14)) {
    console.log(`    ${field}: ${show(f.types, 4)}${f.values.size ? `  values: ${show(f.values, 8)}` : ''}`)
  }
}
const rest = order.slice(40)
if (rest.length) console.log(`\nand ${rest.length} more seat names, ${rest.reduce((s, [, e]) => s + e.n, 0)} agents, ${rest.reduce((s, [, e]) => s + e.noResult, 0)} of them with no result line`)
