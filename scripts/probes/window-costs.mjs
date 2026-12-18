// What one seat costs each usage window, and how full its context got, from the runs registered
// under the data folder. Reads each call's raw output as the engine kept it; counts only.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/window-costs.mjs
//   CENTIMANUS_DATA names another data folder. Findings: scripts/probes/README.md.
//
// Claude: `rate_limit_event` lines in the seat's stream carry `unifiedWindows.five_hour` and
// `seven_day`, each `utilization` (0 to 1) and `resetsAt` (seconds). Context is the largest
// input + cache read + cache write of any one reply.
// Codex: `turn.completed` in its --json stream carries tokens; its windows are in its own
// rollout files (codex-room.mjs), not in the stream.
import fs from 'node:fs'
import path from 'node:path'

const data = process.env.CENTIMANUS_DATA ? path.resolve(process.env.CENTIMANUS_DATA) : path.join(import.meta.dirname, '..', '..', 'data')
const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0
}
const calls = []
const shapes = new Set()
for (const f of fs.readdirSync(path.join(data, 'engine-runs'))) {
  let reg
  try { reg = JSON.parse(fs.readFileSync(path.join(data, 'engine-runs', f), 'utf8')) } catch { continue }
  let lines
  try { lines = fs.readFileSync(path.join(reg.runDir, 'journal.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { continue }
  const reserved = new Map(lines.filter((l) => l.type === 'agent_reserved').map((l) => [`${l.key}:${l.attempt}`, l]))
  for (const end of lines.filter((l) => l.type === 'agent_end')) {
    const r = reserved.get(`${end.key}:${end.attempt}`)
    if (!r) continue
    const c = { run: reg.runId, label: r.label, seat: r.seat, model: r.model, effort: r.effort, ms: end.ms, ok: end.ok, usage: end.usage, five: [], week: [], peak: 0, t0: Date.parse(r.t), t1: Date.parse(end.t) }
    let text = ''
    try { text = fs.readFileSync(path.join(r.outDir, 'events.jsonl'), 'utf8') } catch { /* not kept */ }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let j
      try { j = JSON.parse(line) } catch { continue }
      if (j.type === 'rate_limit_event') {
        const w = j.rate_limit_info?.unifiedWindows
        shapes.add(Object.keys(j.rate_limit_info ?? {}).sort().join(','))
        if (typeof w?.five_hour?.utilization === 'number') c.five.push(w.five_hour.utilization)
        if (typeof w?.seven_day?.utilization === 'number') c.week.push(w.seven_day.utilization)
        c.status = j.rate_limit_info?.status
      }
      const u = j.type === 'assistant' ? j.message?.usage : null
      if (u) c.peak = Math.max(c.peak, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0))
    }
    calls.push(c)
  }
}
const claude = calls.filter((c) => c.seat === 'claude')
const withFigures = claude.filter((c) => c.five.length)
console.log(`${calls.length} calls in ${new Set(calls.map((c) => c.run)).size} runs: ${claude.length} on Claude, ${calls.length - claude.length} on Codex`)
console.log(`Claude calls whose stream named its windows: ${withFigures.length} of ${claude.length}; fields seen: ${[...shapes].join(' | ')}`)
console.log(`  events per call: median ${pct(withFigures.map((c) => c.five.length), 0.5)}, most ${Math.max(0, ...withFigures.map((c) => c.five.length))}`)
const by = new Map()
for (const c of withFigures) {
  const k = `${c.model ?? '?'}/${c.effort ?? '-'}`
  const d = Math.round((Math.max(...c.five) - Math.min(...c.five)) * 100)
  const a = by.get(k) ?? []
  a.push({ d, min: c.ms / 60000, out: c.usage?.output ?? 0 })
  by.set(k, a)
}
console.log('  five-hour points one call moved, by model and effort (figures come in whole points):')
for (const [k, a] of [...by].sort()) console.log(`    ${k}: ${a.length} calls, median ${pct(a.map((x) => x.d), 0.5)}, most ${Math.max(...a.map((x) => x.d))}; minutes median ${pct(a.map((x) => x.min), 0.5).toFixed(1)}; output tokens median ${pct(a.map((x) => x.out), 0.5)}`)
const fiveAll = withFigures.flatMap((c) => c.five)
const weekAll = withFigures.flatMap((c) => c.week)
console.log(`  five-hour seen from ${Math.round(Math.min(...fiveAll) * 100)} to ${Math.round(Math.max(...fiveAll) * 100)} percent; weekly from ${Math.round(Math.min(...weekAll) * 100)} to ${Math.round(Math.max(...weekAll) * 100)}`)
const peaks = claude.filter((c) => c.peak > 0)
console.log(`context, the largest single reply's input, Claude: median ${pct(peaks.map((c) => c.peak), 0.5)}, p90 ${pct(peaks.map((c) => c.peak), 0.9)}, most ${Math.max(0, ...peaks.map((c) => c.peak))} tokens`)
for (const c of [...peaks].sort((a, b) => b.peak - a.peak).slice(0, 4)) console.log(`    ${c.label} [${c.model}/${c.effort ?? '-'}]: ${c.peak} tokens, ${(c.ms / 60000).toFixed(1)} min`)
const codex = calls.filter((c) => c.seat === 'codex')
console.log(`Codex: ${codex.length} calls, ${codex.filter((c) => !c.ok).length} failed; input median ${pct(codex.filter((c) => c.usage).map((c) => c.usage.input + c.usage.cacheRead), 0.5)}, output median ${pct(codex.filter((c) => c.usage).map((c) => c.usage.output), 0.5)}; minutes median ${pct(codex.map((c) => c.ms / 60000), 0.5).toFixed(1)}`)
// How many Codex seats ran at once across runs, minute by minute.
let most = 0
for (const c of codex) most = Math.max(most, codex.filter((o) => o.t0 <= c.t0 && o.t1 > c.t0).length)
console.log(`  most Codex seats at once across runs: ${most}`)
