// One made-up engine run for the demo, written to disk as the engine writes one: its registration
// under the demo's data folder, and a run folder with its journal and each Claude seat's stream. The
// demo's inbox then reads it the way the real one does, through the engine's loop and the runs
// source. A kit wave of two tasks: Claude builds, Codex reviews, one seat could not be started and
// was tried again, one was refused two commands, the second task's fix round said yes.

import fs from 'node:fs'
import path from 'node:path'

const SEC = 1000
const MIN = 60 * SEC

// A Claude seat's stream: a reply every so often, each reading the whole cache again and writing a little more.
function stream(from, to, every, model) {
  const lines = []
  let cache = 9000
  let n = 0
  for (let t = from + 4 * SEC; t < to - 2 * SEC; t += every, n++) {
    const write = 600 + ((n * 977) % 2400)
    lines.push({
      type: 'assistant',
      timestamp: new Date(t).toISOString(),
      message: { id: `msg_demo_${from}_${n}`, model, usage: { input_tokens: 3, cache_creation_input_tokens: write, cache_read_input_tokens: cache, output_tokens: 8 } },
    })
    cache += write
  }
  return lines
}

export function writeEngineRun(dataDir, now) {
  const runId = 'en_demowave1'
  const runDir = path.join(dataDir, 'engine-run-folders', runId)
  const agentsDir = path.join(runDir, 'agents')
  fs.mkdirSync(agentsDir, { recursive: true })
  const t0 = now - 34 * MIN
  const at = (m) => t0 + m * MIN
  const lines = []
  const put = (t, type, more = {}) => lines.push({ seq: lines.length + 1, t: new Date(t).toISOString(), type, ...more })
  const streams = {}
  let n = 0
  // One attempt of a seat: reserved, started, and ended with what its vendor reported.
  const seat = (o) => {
    const outDir = path.join(agentsDir, `${String(++n).padStart(2, '0')}-${o.label}`)
    const key = `k${n}`
    put(o.from, 'agent_reserved', { key, trail: o.trail, label: o.label, phase: o.phase, seat: o.seat, model: o.model, effort: o.effort, attempt: 1, outDir })
    if (o.notStarted) {
      put(o.from, 'agent_end', { key, attempt: 1, ok: false, usageKnown: false, usage: null, costUsd: null, ms: 0, denials: 0, error: 'claude could not be started' })
      put(o.from + SEC, 'agent_reserved', { key, trail: o.trail, label: o.label, phase: o.phase, seat: o.seat, model: o.model, effort: o.effort, attempt: 2, outDir })
    }
    const attempt = o.notStarted ? 2 : 1
    put(o.from + 2 * SEC, 'agent_start', { key, attempt, pid: 100000 + n, startedAt: new Date(o.from + 2 * SEC).toISOString() })
    let usage
    if (o.seat === 'claude') {
      const s = stream(o.from, o.to, o.every ?? 25 * SEC, o.model === 'haiku' ? 'claude-haiku-5-5' : `claude-${o.model}-5-5`)
      streams[outDir] = s
      usage = { input: s.length * 3, cacheWrite: s.reduce((x, l) => x + l.message.usage.cache_creation_input_tokens, 0), cacheRead: s.reduce((x, l) => x + l.message.usage.cache_read_input_tokens, 0), output: o.output }
    } else {
      usage = { input: o.input, cacheWrite: 0, cacheRead: o.cached, output: o.output }
    }
    // What the call moved its vendor's windows (#91), the way the engine records it.
    const points = o.seat === 'codex' ? { fiveHour: o.input > 30_000 ? 6 : 2, weekly: 1, overlapped: 0 } : o.model === 'haiku' ? null : { fiveHour: o.output > 1000 ? 1.2 : 0.3, weekly: 0.1, overlapped: 0 }
    if (points) {
      const v = (spent[o.seat] ??= { fiveHour: 0, weekly: 0 })
      v.fiveHour = Math.round((v.fiveHour + points.fiveHour) * 10) / 10
      v.weekly = Math.round((v.weekly + points.weekly) * 10) / 10
    }
    put(o.to, 'agent_end', { key, attempt, ok: true, usageKnown: true, usage, costUsd: o.seat === 'claude' ? o.cost : null, ms: o.to - o.from, denials: o.denials ?? 0, output: o.output_, ...(points ? { points } : {}) })
  }
  const spent = {}

  put(at(0), 'run_start', { runId, script: 'sdd-wave.js', scriptHash: 'demo', cwd: 'C:\\work\\field-notes', argsFile: null, seatMap: {}, cap: 30, pid: 100000 })
  put(at(0), 'preflight_ok', { repo: 'C:\\work\\field-notes', head: 'a1b2c3d', branch: 'main', seatMap: {}, codex: null, fallback: null, sameVendor: false })
  put(at(0), 'workflow_start', { trail: 'sdd-wave', script: 'sdd-wave.js', scriptHash: 'demo' })
  put(at(0), 'phase', { trail: 'sdd-wave', title: 'Wave' })
  seat({ trail: 'sdd-wave', label: 'verify-head-pre', phase: 'Wave', seat: 'claude', model: 'haiku', from: at(0.1), to: at(0.6), every: 10 * SEC, output: 40, cost: 0.002, notStarted: true, output_: { ok: true } })

  const task = (k, number, m0, fixRound) => {
    const trail = `sdd-wave/sdd-task#${k}`
    put(at(m0), 'workflow_start', { trail, script: 'sdd-task.js', scriptHash: 'demo', task: number })
    put(at(m0), 'phase', { trail, title: 'Implement' })
    seat({ trail, label: 'implementer', phase: 'Implement', seat: 'claude', model: 'sonnet', effort: 'medium', from: at(m0), to: at(m0 + 6), output: 4200, cost: 0.41, denials: k === 1 ? 2 : 0, output_: { status: 'DONE', questions: [], declined: [] } })
    put(at(m0 + 6.1), 'phase', { trail, title: 'Review' })
    seat({ trail, label: 'review', phase: 'Review', seat: 'codex', model: 'gpt-6.2-astra', effort: 'high', from: at(m0 + 6.1), to: at(m0 + 9), input: 61_000, cached: 240_000, output: 3100, output_: { verdict: fixRound ? 'fail' : 'pass', findings: [] } })
    seat({ trail, label: 'gate-0', phase: 'Gate', seat: 'claude', model: 'sonnet', effort: 'low', from: at(m0 + 6.2), to: at(m0 + 8), output: 600, cost: 0.06, output_: { ok: true, problems: [] } })
    if (fixRound) {
      put(at(m0 + 9.1), 'phase', { trail, title: 'Fix' })
      seat({ trail, label: 'fixer-r1', phase: 'Fix', seat: 'claude', model: 'sonnet', effort: 'medium', from: at(m0 + 9.1), to: at(m0 + 12), output: 1900, cost: 0.19, output_: { status: 'DONE' } })
      seat({ trail, label: 're-review-r1', phase: 'Review', seat: 'codex', model: 'gpt-6.2-astra', effort: 'high', from: at(m0 + 12.1), to: at(m0 + 13.5), input: 22_000, cached: 180_000, output: 900, output_: { verdict: 'pass', findings: [] } })
    }
    const end = fixRound ? m0 + 13.6 : m0 + 9.1
    put(at(end), 'workflow_end', { trail, script: 'sdd-task.js', scriptHash: 'demo', task: number, how: 'returned' })
    return end
  }
  const e1 = task(1, 4, 1, false)
  const e2 = task(2, 6, e1 + 0.2, true)
  put(at(e2 + 0.1), 'workflow_end', { trail: 'sdd-wave', script: 'sdd-wave.js', scriptHash: 'demo', how: 'returned' })
  const used = Object.fromEntries(Object.entries(spent).map(([v, p]) => [v, { readings: 6, ...p, reset: { fiveHour: false, weekly: false } }]))
  put(at(e2 + 0.1), 'run_end', { how: 'returned', used })

  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  for (const [dir, s] of Object.entries(streams)) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'events.jsonl'), s.map((l) => JSON.stringify(l)).join('\n') + '\n')
  }
  const reg = path.join(dataDir, 'engine-runs')
  fs.mkdirSync(reg, { recursive: true })
  fs.writeFileSync(path.join(reg, `${runId}.json`), JSON.stringify({ runId, runDir, repo: 'C:\\work\\field-notes', lock: null }, null, 2))
  return runId
}
