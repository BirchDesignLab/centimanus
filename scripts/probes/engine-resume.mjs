#!/usr/bin/env node
// Slice 0, probe 6 of docs/plans/2026-11-24-engine.md: a finished seat, resumed.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/engine-resume.mjs
//
// Takes the two seat sessions that engine-launch.mjs left finished (one Claude on Haiku, one Codex on
// gpt-6-luna at low), and through the spike's own seats: resumes each once with a question only the
// earlier turn can answer, then resumes each twice at the same moment. This is what a message
// between sessions would be. Three short calls to each vendor.
//
// Prints whether each call worked, how long it took, whether it remembered, and the session id it
// came back with, cut to 8 characters. No prompt or reply text beyond the one number.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const spike = path.resolve(root, '..', 'onetool-spike')
const { claudeSeat } = await import(pathToFileURL(path.join(spike, 'src', 'seats', 'claude.ts')).href)
const { codexSeat } = await import(pathToFileURL(path.join(spike, 'src', 'seats', 'codex.ts')).href)

const launch = path.join(root, 'sandbox', 'engine-plan', 'launch', 'run')
const ends = fs
  .readFileSync(path.join(launch, 'journal.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((e) => e.type === 'agent_end' && e.ok)
const result = JSON.parse(fs.readFileSync(path.join(launch, 'result.json'), 'utf8'))
const out = path.join(root, 'sandbox', 'engine-plan', 'resume')
fs.rmSync(out, { recursive: true, force: true })

const short = (id) => String(id ?? '').slice(0, 8)
const ask = 'Reply with only the number you reported as "files" in your earlier answer in this conversation. If you have no earlier answer, reply with the single word none.'

const seats = [
  { name: 'claude', seat: claudeSeat(), end: ends.find((e) => e.seat === 'claude'), model: 'haiku', effort: undefined, expect: result.builder?.files },
  { name: 'codex', seat: codexSeat(), end: ends.find((e) => e.seat === 'codex'), model: 'gpt-6-luna', effort: 'low', expect: result.checker?.files },
]

async function once(s, tag) {
  const r = await s.seat.run({ prompt: ask, cwd: spike, model: s.model, effort: s.effort, writable: false, extraDirs: [], outDir: path.join(out, `${s.name}-${tag}`), timeoutMs: 180_000, session: s.end.session })
  const text = typeof r.output === 'string' ? r.output.trim() : JSON.stringify(r.output)
  const remembered = r.ok && new RegExp(`\\b${s.expect}\\b`).test(text)
  console.log(`  ${s.name} ${tag}: ok ${r.ok}, ${Math.round(r.ms / 1000)} s, ${r.ok ? (remembered ? `remembered ${s.expect}` : `did NOT remember (said ${text.slice(0, 40)})`) : `error: ${String(r.error).slice(0, 200)}`}, came back as ${short(r.session)}${r.session === s.end.session ? ' (same id)' : ' (a different id)'}, in ${r.usage.input} out ${r.usage.output} cache read ${r.usage.cacheRead}`)
  return r
}

for (const s of seats) {
  if (!s.end) {
    console.log(`${s.name}: no finished seat to resume; run engine-launch.mjs first`)
    continue
  }
  console.log(`\n${s.name}, session ${short(s.end.session)}, expecting ${s.expect}`)
  console.log(' one resume:')
  await once(s, 'single')
  console.log(' two resumes at the same moment:')
  await Promise.all([once(s, 'pair-a'), once(s, 'pair-b')])
}
