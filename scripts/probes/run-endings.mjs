#!/usr/bin/env node
// #2 (fix wave 3): which of its rows real runs have hit. Read only.
//
//   node scripts/probes/run-endings.mjs [--data <folder>]
//
// For every run registered in the data folder's engine-runs/, reads its journal (if its folder is still
// there) and counts: the script's name, how it ended (returned, threw, precondition, capped,
// interrupted with or without a reason, broke, unkept), what the reader made of it, calls given up on
// (agent_end.unended), calls whose refused-command count was 0 or missing, and branch-review endings.
// Prints counts and run ids only.

import fs from 'node:fs'
import path from 'node:path'

const argv = process.argv.slice(2)
const data = path.resolve(argv.includes('--data') ? argv[argv.indexOf('--data') + 1] : 'data')
const runs = path.join(data, 'engine-runs')
const count = new Map()
const add = (k, id) => {
  const v = count.get(k) ?? { n: 0, ids: [] }
  v.n += 1
  if (v.ids.length < 4) v.ids.push(id)
  count.set(k, v)
}
let gone = 0
for (const f of fs.readdirSync(runs).filter((f) => f.endsWith('.json'))) {
  const id = f.replace(/\.json$/, '')
  let reg
  try {
    reg = JSON.parse(fs.readFileSync(path.join(runs, f), 'utf8'))
  } catch {
    add('registration unreadable', id)
    continue
  }
  let text
  try {
    text = fs.readFileSync(path.join(reg.runDir, 'journal.jsonl'), 'utf8')
  } catch {
    gone += 1
    continue
  }
  const lines = text.split('\n').filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l)]
    } catch {
      return []
    }
  })
  const start = lines.find((l) => l.type === 'run_start')
  const end = lines.find((l) => l.type === 'run_end')
  const script = path.basename(String(start?.script ?? '?')).replace(/\.js$/, '')
  add(`script ${script}`, id)
  if (!end) add('no run_end', id)
  else {
    add(`end ${end.how}${end.how === 'interrupted' ? (end.reason ? ' with reason' : ' no reason') : ''}`, id)
    if (end.outcome) add(`read ${end.outcome.what} next ${end.next}`, id)
    if (script === 'branch-review') add(`branch-review end ${end.how} read ${end.outcome?.what ?? 'null'}`, id)
  }
  for (const l of lines) {
    if (l.type !== 'agent_end') continue
    if (l.unended) add('call unended', id)
    if (l.denials === undefined || l.denials === null) add('call denials missing', id)
  }
}
console.log(JSON.stringify({ data, registered: fs.readdirSync(runs).length, folderGone: gone, counts: Object.fromEntries([...count].sort()) }, null, 1))
