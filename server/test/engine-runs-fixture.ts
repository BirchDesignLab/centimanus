// Engine runs for the tests: one real launch from slice 0's probe, kept by
// scripts/probes/engine-launch-fixture.mjs (a lean Claude seat and a Codex seat), and a made-up wave
// of two kit tasks. Not a test file: the tests import it.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import type { EngineRunInput } from '../src/engine-run.ts'
import type { Run, RunAgent } from '../src/types.ts'

export const launch = (name: string): string => fs.readFileSync(new URL(`./fixtures/engine-launch/${name}`, import.meta.url), 'utf8')
export const CLAUDE = launch('claude.jsonl')

export type Spec = { at: number; type: string; [k: string]: unknown }
export const journalOf = (lines: Spec[]): string => lines.map(({ at, ...l }, i) => JSON.stringify({ seq: i + 1, t: new Date(at).toISOString(), ...l })).join('\n') + '\n'
export const T = (iso: string): number => Date.parse(`2026-11-24T${iso}Z`)
export const agentOf = (run: Run, label: string, attempt = 1): RunAgent => {
  const a = run.agents.find((x) => x.label === label && x.attempt === attempt)
  assert.ok(a, `no ${label}`)
  return a
}

export const BUILDER = 'C:/run/agents/01-builder'
export const CHECKER = 'C:/run/agents/02-checker'
export const CLAUDE_USAGE = { input: 4, cacheWrite: 9_273, cacheRead: 8_644, output: 708 }
export const CODEX_USAGE = { input: 17_370, cacheWrite: 0, cacheRead: 16_896, output: 144 }

// The launch probe's run as the engine journals it now, at the probe's own times.
export function launchRun(builderEnd = T('11:20:14.709')): Spec[] {
  return [
    { at: T('11:20:05.717'), type: 'run_start', runId: 'en_launch', script: 'pair.js', cap: 4, pid: 1 },
    { at: T('11:20:05.719'), type: 'workflow_start', trail: 'pair' },
    { at: T('11:20:05.720'), type: 'phase', trail: 'pair', title: 'Ask' },
    { at: T('11:20:05.721'), type: 'agent_reserved', key: 'b', trail: 'pair', label: 'builder', phase: 'Ask', seat: 'claude', model: 'haiku', attempt: 1, outDir: BUILDER },
    { at: T('11:20:05.722'), type: 'agent_start', key: 'b', attempt: 1, pid: 2 },
    { at: T('11:20:05.730'), type: 'agent_reserved', key: 'c', trail: 'pair', label: 'checker', phase: 'Ask', seat: 'codex', model: 'gpt-6-luna', effort: 'low', attempt: 1, outDir: CHECKER },
    { at: T('11:20:05.731'), type: 'agent_start', key: 'c', attempt: 1, pid: 3 },
    { at: builderEnd, type: 'agent_end', key: 'b', attempt: 1, ok: true, usageKnown: true, usage: CLAUDE_USAGE, costUsd: 0.00229544, ms: 8984, denials: 0, output: { files: 11 } },
    { at: T('11:20:17.279'), type: 'agent_end', key: 'c', attempt: 1, ok: true, usageKnown: true, usage: CODEX_USAGE, costUsd: null, ms: 11545, denials: 0, output: { files: 11 } },
    { at: T('11:20:17.280'), type: 'workflow_end', trail: 'pair', how: 'returned' },
    { at: T('11:20:17.280'), type: 'run_end', how: 'returned' },
  ]
}

// A preflight seat retries before both kit tasks. The first task's implementer has a Claude stream.
export const W0 = T('12:00:00.000')
export const s = (n: number): number => W0 + n * 1000
export const IMPL = 'C:/run/agents/02-implementer'
export function waveRun(end: boolean, tasks: [number, number] = [3, 5]): Spec[] {
  const out: Spec[] = [
    { at: s(0), type: 'run_start', runId: 'en_wave', script: 'sdd-wave.js', cap: 20, pid: 1 },
    { at: s(0), type: 'workflow_start', trail: 'sdd-wave' },
    { at: s(1), type: 'agent_reserved', key: 'p', trail: 'sdd-wave', label: 'preflight', phase: 'Wave', seat: 'claude', model: 'haiku', attempt: 1, outDir: 'C:/run/agents/01-preflight' },
    { at: s(1), type: 'agent_end', key: 'p', attempt: 1, ok: false, usageKnown: false, usage: null, costUsd: null, ms: 0, denials: 0, error: 'claude could not be started' },
    { at: s(1), type: 'agent_reserved', key: 'p', trail: 'sdd-wave', label: 'preflight', phase: 'Wave', seat: 'claude', model: 'haiku', attempt: 2, outDir: 'C:/run/agents/01-preflight' },
    { at: s(2), type: 'agent_start', key: 'p', attempt: 2, pid: 2 },
    { at: s(6), type: 'agent_end', key: 'p', attempt: 2, ok: true, usageKnown: true, usage: { input: 5, cacheWrite: 100, cacheRead: 0, output: 9 }, costUsd: 0.001, ms: 4000, denials: 0, output: { ok: true } },
    { at: s(7), type: 'workflow_start', trail: 'sdd-wave/sdd-task#1', task: tasks[0] },
    { at: s(7), type: 'agent_reserved', key: 'i', trail: 'sdd-wave/sdd-task#1', label: 'implementer', phase: 'Implement', seat: 'claude', model: 'sonnet', effort: 'medium', attempt: 1, outDir: IMPL },
    { at: s(7), type: 'agent_start', key: 'i', attempt: 1, pid: 3 },
    { at: s(44), type: 'agent_end', key: 'i', attempt: 1, ok: true, usageKnown: true, usage: CLAUDE_USAGE, costUsd: 0.0023, ms: 37000, denials: 2, output: { status: 'DONE' } },
    { at: s(45), type: 'agent_reserved', key: 'r', trail: 'sdd-wave/sdd-task#1', label: 'review', phase: 'Review', seat: 'codex', model: 'gpt-6.2-astra', effort: 'high', attempt: 1, outDir: 'C:/run/agents/03-review' },
    { at: s(45), type: 'agent_start', key: 'r', attempt: 1, pid: 4 },
    { at: s(71), type: 'agent_end', key: 'r', attempt: 1, ok: true, usageKnown: true, usage: CODEX_USAGE, costUsd: null, ms: 26000, denials: null, output: { verdict: 'pass' } },
    { at: s(72), type: 'workflow_end', trail: 'sdd-wave/sdd-task#1', task: tasks[0], how: 'returned' },
    { at: s(73), type: 'workflow_start', trail: 'sdd-wave/sdd-task#2', task: tasks[1] },
    { at: s(73), type: 'agent_reserved', key: 'i2', trail: 'sdd-wave/sdd-task#2', label: 'implementer', phase: 'Implement', seat: 'claude', model: 'sonnet', effort: 'medium', attempt: 1, outDir: 'C:/run/agents/04-implementer' },
    { at: s(74), type: 'agent_start', key: 'i2', attempt: 1, pid: 5 },
    { at: s(90), type: 'agent_end', key: 'i2', attempt: 1, ok: false, usageKnown: false, usage: null, costUsd: null, ms: 16000, denials: 0, error: 'claude exited 1 with no result' },
    { at: s(91), type: 'agent_reserved', key: 'r2', trail: 'sdd-wave/sdd-task#2', label: 'review', phase: 'Review', seat: 'codex', model: 'gpt-6.2-astra', effort: 'high', attempt: 1, outDir: 'C:/run/agents/05-review' },
  ]
  if (end) out.push({ at: s(95), type: 'run_end', how: 'interrupted' })
  return out
}
// The implementer's stream, its replies moved to 10 s and 25 s into the run.
export const IMPL_STREAM = CLAUDE.split('\n')
  .filter(Boolean)
  .map((l, i) => {
    const o = JSON.parse(l) as Record<string, unknown>
    if (o.type === 'assistant') o.timestamp = new Date(i < 2 ? s(10 + i) : s(25)).toISOString()
    return JSON.stringify(o)
  })

// What a reader held at t: the journal's lines and the stream's lines written by then.
export function asStoodAt(lines: Spec[], t: number, goneAt: number | null): EngineRunInput {
  const stream = IMPL_STREAM.filter((l) => {
    const at = Date.parse(String((JSON.parse(l) as { timestamp?: string }).timestamp ?? ''))
    return Number.isFinite(at) && at <= t
  })
  return { id: 'en_wave', journal: journalOf(lines.filter((l) => l.at <= t)), outputs: { [IMPL]: stream.join('\n') }, goneAt: goneAt !== null && goneAt <= t ? goneAt : null, now: t }
}
