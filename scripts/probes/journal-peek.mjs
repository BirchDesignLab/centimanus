#!/usr/bin/env node
// Prints what the journal holds, read only: one line per event, oldest first.
//
//   node scripts/probes/journal-peek.mjs              counts per event, then the last 40 events
//   node scripts/probes/journal-peek.mjs --last 200   more of them
//   node scripts/probes/journal-peek.mjs --keys       each event's payload keys, once per event name
//   node scripts/probes/journal-peek.mjs --dump Stop  the latest payload of one event, in full
//   node scripts/probes/journal-peek.mjs --json 10 12  events 10 to 12 as a test fixture: the home
//                                                      folder as ~ and long strings clipped to 200
//   node scripts/probes/journal-peek.mjs --gaps        what followed each Stop, and how soon
//
// Written to see which events a real desktop session fires, since the docs were the only
// source for several of them. Prompts and tool inputs are in the payloads: keep the output
// under sandbox/ if it is saved.

import os from 'node:os'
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

const home = os.homedir()
const scrub = (v) => {
  if (typeof v === 'string') {
    const s = v.replaceAll(home, '~')
    return s.length > 200 ? `${s.slice(0, 200)} [clipped]` : s
  }
  if (Array.isArray(v)) return v.map(scrub)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]))
  return v
}

const dump = value('--dump')
const json = args.indexOf('--json')
if (args.includes('--gaps')) {
  // What followed each Stop in the same session, and how soon: sizes the hold before "Your move".
  const rows = db.prepare('SELECT id, ts, session_id, event FROM events ORDER BY session_id, id').all()
  for (let i = 0; i < rows.length - 1; i += 1) {
    const [a, b] = [rows[i], rows[i + 1]]
    if (a.event === 'Stop' && a.session_id === b.session_id) console.log(`${clock(a.ts)}  ${short(a.session_id)}  Stop -> ${b.event}  ${b.ts - a.ts} ms`)
  }
} else if (json >= 0) {
  const rows = db.prepare('SELECT ts, payload FROM events WHERE id BETWEEN ? AND ? ORDER BY id').all(Number(args[json + 1]), Number(args[json + 2]))
  console.log(JSON.stringify(rows.map((r) => ({ at: r.ts, body: scrub(JSON.parse(r.payload)) })), null, 2))
} else if (dump) {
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
