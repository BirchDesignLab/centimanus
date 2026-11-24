// The engine's journal, as the inbox reads it. Pure: text in, lines out. No file is read here.
//
// The engine writes `<run folder>/journal.jsonl`, one JSON object per line, each with `seq` (from
// 1, no gaps), `t` (ISO time) and `type`. The server does not import the engine: this is its own
// reader of that format, tolerant of anything it does not expect. The shapes are the engine's own
// (engine/src/journal.ts and the plan's table), held by a journal the engine's tests write.

import type { HookEvent } from './types.ts'

export interface EngineLine {
  seq: number
  t: string
  type: string
  [key: string]: unknown
}

// A run's id as the engine makes them. Nothing else is looked up or shown as a run.
export const ENGINE_RUN_ID = /^en_[a-z0-9]{6,40}$/

// The lines above `after`, in `seq` order. A line that is not JSON, or has no `seq`, `t` or
// `type`, is skipped. Text after the last newline is a write still in progress and is not a line.
// The reading stops at a gap: a line whose number is not the next one is not taken, nor anything
// after it, so a line is never journaled ahead of one that has not arrived.
export function readEngineJournal(text: string, after = 0): EngineLine[] {
  const found = new Map<number, EngineLine>()
  const lines = text.split('\n')
  for (const raw of lines.slice(0, -1)) {
    const l = parseEngineLine(raw)
    // The first of a number wins: a line is journaled once.
    if (l && l.seq > after && !found.has(l.seq)) found.set(l.seq, l)
  }
  return takeRun(found, after)
}

// One whole line of the journal, or null when it is not one.
export function parseEngineLine(raw: string): EngineLine | null {
  if (!raw.trim()) return null
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return null
  }
  if (v === null || typeof v !== 'object') return null
  const l = v as EngineLine
  if (!Number.isInteger(l.seq) || l.seq < 1 || typeof l.type !== 'string' || !l.type || typeof l.t !== 'string') return null
  return l
}

// The lines numbered after + 1, after + 2 and so on, for as long as there is no gap.
export function takeRun(found: ReadonlyMap<number, EngineLine>, after: number): EngineLine[] {
  const out: EngineLine[] = []
  for (let n = after + 1; ; n++) {
    const l = found.get(n)
    if (!l) break
    out.push(l)
  }
  return out
}

// A line as a journal event: the run's id is the session id, and the name begins `Engine.`. The
// hook address refuses such a name, so only the inbox's own reading of a run can journal one.
export function engineEvent(runId: string, line: EngineLine): HookEvent {
  return { ...line, hook_event_name: `Engine.${line.type}`, session_id: runId }
}

// When the line says it happened, or null when its time cannot be read.
export function engineTime(line: EngineLine): number | null {
  const at = Date.parse(line.t)
  return Number.isNaN(at) ? null : at
}

export interface Registration {
  runId: string
  runDir: string
  lock: string | null
}

// The small file the engine writes for a run under the inbox's data folder. Null for anything
// that is not one: nothing known.
export function readRegistration(text: string): Registration | null {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return null
  }
  if (v === null || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  if (typeof r.runId !== 'string' || !ENGINE_RUN_ID.test(r.runId) || typeof r.runDir !== 'string' || !r.runDir) return null
  return { runId: r.runId, runDir: r.runDir, lock: typeof r.lock === 'string' && r.lock ? r.lock : null }
}

// When a run's owner last touched its checkout's lock, from the lock's own text. Null when the
// text is not a lock, or is another run's.
export function lockTouch(text: string, runId: string): number | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown>
    if (v.runId !== runId || typeof v.touchedAt !== 'string') return null
    const at = Date.parse(v.touchedAt)
    return Number.isNaN(at) ? null : at
  } catch {
    return null
  }
}
