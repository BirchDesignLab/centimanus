#!/usr/bin/env node
// Prints what the journal holds, read only: one line per event, oldest first.
//
//   node scripts/probes/journal-peek.mjs              counts per event, then the last 40 events
//   node scripts/probes/journal-peek.mjs --last 200   more of them
//   node scripts/probes/journal-peek.mjs --keys       each event's payload keys, once per event name
//   node scripts/probes/journal-peek.mjs --dump Stop  the latest payload of one event, in full
//
// Written to see which events a real desktop session fires, since the docs were the only
// source for several of them. Prompts and tool inputs are in the payloads: keep the output
// under sandbox/ if it is saved.

import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const args = process.argv.slice(2)
const value = (flag) => {
  const at = args.indexOf(flag)
  return at >= 0 ? args[at + 1] : undefined
}
const file = path.resolve(value('--db') ?? 'data/journal.db')
const last = Number(value('--last') ?? 40)
const db = new DatabaseSync(file, { readOnly: true })

const clock = (ts) => new Date(ts).toTimeString().slice(0, 8)
const short = (id) => String(id).slice(0, 8)

const dump = value('--dump')
if (dump) {
  const row = db.prepare('SELECT ts, session_id, payload FROM events WHERE event = ? ORDER BY id DESC LIMIT 1').get(dump)
  if (!row) console.log(`no ${dump} in ${file}`)
  else console.log(`${clock(row.ts)} ${short(row.session_id)}\n${JSON.stringify(JSON.parse(row.payload), null, 2)}`)
} else if (args.includes('--keys')) {
  const rows = db.prepare('SELECT event, payload FROM events ORDER BY id').all()
  const seen = new Map()
  for (const r of rows) {
    const keys = seen.get(r.event) ?? new Set()
    for (const k of Object.keys(JSON.parse(r.payload))) keys.add(k)
    seen.set(r.event, keys)
  }
  for (const [event, keys] of seen) console.log(`${event}\n  ${[...keys].join(', ')}`)
} else {
  const counts = db.prepare('SELECT source, event, COUNT(*) AS n FROM events GROUP BY source, event ORDER BY n DESC').all()
  console.log(file)
  for (const c of counts) console.log(`${String(c.n).padStart(5)}  ${c.source}  ${c.event}`)
  console.log('')
  const rows = db.prepare('SELECT ts, session_id, event, agent_id, payload FROM events ORDER BY id DESC LIMIT ?').all(last).reverse()
  for (const r of rows) {
    const p = JSON.parse(r.payload)
    const note = p.tool_name ?? p.notification_type ?? p.reason ?? p.agent_type ?? ''
    console.log(`${clock(r.ts)}  ${short(r.session_id)}  ${r.event}${r.agent_id ? `  agent ${short(r.agent_id)}` : ''}${note ? `  ${note}` : ''}`)
  }
}
