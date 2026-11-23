#!/usr/bin/env node
// What a workflow's own wake says it spent, against what the run picture adds up. Read only.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/wake-usage.mjs [--db data/journal.db]
//
// A workflow's wake carries <usage> with <subagent_tokens>: the vendor's figure for the run. This
// finds each such wake in the inbox's journal, finds the run's folder under ~/.claude/projects, and
// sums its agents' replies several ways (each reply once, by its last line) to see which the
// vendor's figure is. It prints run ids cut short and numbers, nothing else.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
const file = path.resolve(args.includes('--db') ? args[args.indexOf('--db') + 1] : 'data/journal.db')
const db = new DatabaseSync(file, { readOnly: true })
const root = path.join(os.homedir(), '.claude', 'projects')

// Every run folder on the machine, by its id.
const folders = new Map()
for (const project of fs.readdirSync(root)) {
  let sessions
  try {
    sessions = fs.readdirSync(path.join(root, project), { withFileTypes: true })
  } catch {
    continue
  }
  for (const s of sessions) {
    if (!s.isDirectory()) continue
    const dir = path.join(root, project, s.name, 'subagents', 'workflows')
    let runs
    try {
      runs = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const run of runs) folders.set(run, path.join(dir, run))
  }
}

const tag = (text, name) => text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? null
const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function sums(dir) {
  const out = { agents: 0, replies: 0, all: 0, inOut: 0, noRead: 0, lastContext: 0, lastAll: 0, output: 0 }
  for (const name of fs.readdirSync(dir)) {
    if (!/^agent-.*\.jsonl$/.test(name)) continue
    const last = new Map()
    for (const raw of fs.readFileSync(path.join(dir, name), 'utf8').split('\n')) {
      if (!raw.trim()) continue
      let j
      try {
        j = JSON.parse(raw)
      } catch {
        continue
      }
      const m = j?.message
      if (j.type !== 'assistant' || !m || typeof m.id !== 'string' || !m.usage) continue
      last.set(m.id, m.usage)
    }
    if (last.size === 0) continue
    out.agents += 1
    let final = null
    for (const u of last.values()) {
      const [i, o, r, w] = [n(u.input_tokens), n(u.output_tokens), n(u.cache_read_input_tokens), n(u.cache_creation_input_tokens)]
      out.replies += 1
      out.all += i + o + r + w
      out.inOut += i + o
      out.noRead += i + o + w
      out.output += o
      final = [i, o, r, w]
    }
    // The agent's last reply alone: what it held at its end.
    out.lastContext += final[0] + final[2] + final[3]
    out.lastAll += final[0] + final[1] + final[2] + final[3]
  }
  return out
}

const rows = db.prepare("SELECT payload FROM events WHERE event = 'UserPromptSubmit' ORDER BY id").all()
console.log('run        agents  vendor      all four     x      in+out    in+out+write  last reply, all  sum of output')
for (const row of rows) {
  const prompt = JSON.parse(row.payload).prompt
  if (typeof prompt !== 'string' || !prompt.startsWith('<task-notification>')) continue
  const usage = tag(prompt, 'usage')
  const run = prompt.match(/workflows[\\/]+([\w-]+)[\\/]+journal/)?.[1]
  if (!usage || !run) continue
  const vendor = Number(tag(usage, 'subagent_tokens'))
  const dir = folders.get(run)
  if (!dir) {
    console.log(`${run.slice(0, 11)}  folder not found`)
    continue
  }
  const s = sums(dir)
  const cell = (v, w) => String(v).padStart(w)
  console.log(
    `${run.slice(0, 11)}${cell(`${s.agents}/${tag(usage, 'agent_count')}`, 7)}${cell(vendor, 10)}${cell(s.all, 13)}${cell((s.all / vendor).toFixed(1), 6)}${cell(s.inOut, 12)}${cell(s.noRead, 14)}${cell(s.lastAll, 17)}${cell(s.output, 15)}`,
  )
}
