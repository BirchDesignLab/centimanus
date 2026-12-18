// Replay a reservation limit against the public demo. No vendor CLI or user run is opened.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeEngineRun } from '../../scripts/demo-engine.mjs'

const [raw = '8', ...extra] = process.argv.slice(2)
const cap = Number(raw)
if (extra.length || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(cap)) {
  console.error('Usage: node docs/examples/rehearse.mjs [positive integer cap]')
  process.exit(2)
}

function demoEvents() {
  const dir = mkdtempSync(join(tmpdir(), 'centimanus-rehearsal-'))
  try {
    const id = writeEngineRun(dir, Date.UTC(2026, 0, 1))
    const file = join(dir, 'engine-run-folders', id, 'journal.jsonl')
    return readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// The fixture writes each seat in full, even when two seats overlap. Reconstruct elapsed
// time before counting outcomes. The sequence number breaks ties at the same instant.
const events = demoEvents().sort((a, b) => Date.parse(a.t) - Date.parse(b.t) || a.seq - b.seq)
const reservations = events.filter(e => e.type === 'agent_reserved')
const blocked = reservations[cap]
const before = blocked ? events.slice(0, events.indexOf(blocked)) : events
const completed = before.filter(e => e.type === 'agent_end')
const measured = completed.filter(e => e.usageKnown && e.usage)
const tokens = measured.reduce((sum, { usage }) => sum + usage.input + usage.cacheWrite + usage.output, 0)

console.log(`Demo / cap ${cap} / ${Math.min(cap, reservations.length)} of ${reservations.length} reservations admitted`)
if (blocked) {
  const seconds = (Date.parse(blocked.t) - Date.parse(events[0].t)) / 1000
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  console.log(`First blocked at ${time}: ${blocked.label} (${blocked.seat}, attempt ${blocked.attempt})`)
  console.log(`Still in flight at that event: ${cap - completed.length}`)
} else {
  console.log('The cap admits every recorded attempt.')
}
console.log(`Recorded tokens so far: ${measured.length ? tokens : 'unknown'} (cache reads separate)`)
console.log(`Ended attempts without usage: ${completed.length - measured.length}`)
console.log('Replay stops at the first difference. Later outcomes and savings are unknown.')
