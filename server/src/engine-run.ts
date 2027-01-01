// One engine run as a Run, and its books. Pure: it takes the run's journal and each Claude seat's
// raw output as text, and reads no file. Nothing here throws; anything unexpected is "nothing known".
//
// Billing over time. A Claude seat's stream gives each reply's input, cache read and cache write with
// a time, and they add up to what its result line reports; its output count is only as it stood when
// each block began (scripts/probes/stream-usage.mjs). So input and cache are drawn as the replies
// came, and everything else the seat's end reported lands at that end. A Codex seat keeps each reply's
// usage, with its time, from its rollout (#100), and those are drawn as they came, output included;
// with none kept, its total is drawn from the end and nothing before it.

import { parseEngineLine, takeRun, type EngineLine } from './engine.ts'
import type { Fold } from './tail.ts'
import {
  burnOf,
  earliest,
  isObject,
  lastWordOf,
  NOTHING_BACK,
  num,
  outcomeOf,
  readCodexReplies,
  readReplies,
  saidSinceOf,
  short,
  stamp,
  stateOf,
  text,
  timesFromOf,
  tokensOf,
  totalBooks,
  RUN_SLICE_MS,
} from './run.ts'
import type { AgentFacts, ReplyLine, RunPicture, RunUsed, RunWake } from './run.ts'
import type { BookLine, BookPoints, Books, Run, RunAgent, VendorBooks } from './types.ts'

export interface EngineRunInput {
  id: string
  // The run's journal.jsonl as read so far: its text, or the record a fold made of it.
  journal: string | EngineRecord
  // Each Claude seat's raw output by the outDir its reservation named: its text, or what the reply
  // fold made of it. Absent: nothing drawn before its end.
  outputs: Record<string, string | AgentFacts>
  // Each Codex seat's kept replies (token-count.jsonl) by its outDir, as `outputs`. Kept apart: a seat
  // that falls back to the other vendor keeps the same folder.
  codexOutputs?: Record<string, string | AgentFacts>
  // When the run was found not running: its owner's last touch and the grace after it, once that
  // has passed. Null while it runs, and once its end is in.
  goneAt: number | null
  now: number
}

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number }

// How the engine's way of ending reads as a run's status.
const STATUS: Record<string, NonNullable<Run['status']>> = {
  returned: 'completed',
  threw: 'failed',
  precondition: 'failed',
  capped: 'failed',
  interrupted: 'killed',
  unkept: 'failed',
  broke: 'failed',
}
// A way that is not known, or none, is a failure. Only the names above count, and not what every object has.
const statusOf = (how: string | null): NonNullable<Run['status']> => (how !== null && Object.hasOwn(STATUS, how) ? STATUS[how]! : 'failed')

const word = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null)

function usageOf(v: unknown): Usage | null {
  if (!isObject(v)) return null
  const n = (k: string): number => num(v[k]) ?? 0
  return { input: n('input'), output: n('output'), cacheRead: n('cacheRead'), cacheWrite: n('cacheWrite') }
}

// A call's points as its end gave them (#91). Null for anything else: a journal from before has none.
function pointsOf(v: unknown): BookPoints | null {
  if (!isObject(v)) return null
  const overlapped = num(v.overlapped)
  if (overlapped === null) return null
  return { fiveHour: num(v.fiveHour), weekly: num(v.weekly), overlapped }
}

// What the run's end said each vendor's windows moved, from its first reading to its last.
function usedOf(close: EngineLine | null): RunUsed | null {
  const at = close ? stamp(close.t) : null
  if (!close || at === null || !isObject(close.used)) return null
  const vendors: Record<string, VendorBooks['run']> = {}
  for (const [vendor, u] of Object.entries(close.used)) {
    if (!isObject(u)) continue
    const reset = isObject(u.reset) && (u.reset.fiveHour === true || u.reset.weekly === true)
    vendors[vendor] = { fiveHour: num(u.fiveHour), weekly: num(u.weekly), readings: num(u.readings) ?? 0, reset }
  }
  return { at, vendors }
}

interface Attempt {
  id: string
  reserved: EngineLine
  start: EngineLine | null
  end: EngineLine | null
}

export interface EngineRecord {
  lines: EngineLine[]
  open: EngineLine | null
  close: EngineLine | null
  attempts: Attempt[]
  // The task each workflow ran, by its trail.
  tasks: Map<string, string>
  taskEnds: Map<string, number>
  root: string | null
}

// The journal's lines by number, a line at a time, for a file read as it grows. The first of a
// number wins, and the record stops at a gap, as the inbox journals them.
export const engineRecordFold: Fold<Map<number, EngineLine>, EngineRecord> = {
  start: () => new Map(),
  line(found, raw) {
    const l = parseEngineLine(raw)
    if (l && !found.has(l.seq)) found.set(l.seq, l)
  },
  result: (found) => recordOf(takeRun(found, 0)),
}

// The journal's text as a record. Text after the last newline is a write still in progress.
export function readEngineRecord(journal: string): EngineRecord {
  const s = engineRecordFold.start()
  const parts = typeof journal === 'string' ? journal.split('\n') : []
  for (const raw of parts.slice(0, -1)) engineRecordFold.line(s, raw)
  return engineRecordFold.result(s)
}

const recordFrom = (v: unknown): EngineRecord => (typeof v === 'string' ? readEngineRecord(v) : isObject(v) && Array.isArray(v.lines) ? (v as unknown as EngineRecord) : readEngineRecord(''))

function recordOf(lines: EngineLine[]): EngineRecord {
  const out: EngineRecord = { lines, open: null, close: null, attempts: [], tasks: new Map(), taskEnds: new Map(), root: null }
  const byId = new Map<string, Attempt>()
  for (const l of lines) {
    if (l.type === 'run_start' && !out.open) out.open = l
    else if (l.type === 'run_end' && !out.close) out.close = l
    else if (l.type === 'workflow_start' && typeof l.trail === 'string') {
      out.root ??= l.trail
      const task = word(l.task)
      if (task !== null) out.tasks.set(l.trail, task)
    } else if (l.type === 'workflow_end' && typeof l.trail === 'string' && out.tasks.has(l.trail)) {
      const end = stamp(l.t)
      if (end !== null) out.taskEnds.set(l.trail, end)
    } else if (l.type === 'agent_reserved' || l.type === 'agent_start' || l.type === 'agent_end') {
      if (typeof l.key !== 'string' || !Number.isInteger(l.attempt)) continue
      const id = `${l.key}.${l.attempt as number}`
      const a = byId.get(id)
      if (l.type === 'agent_reserved') {
        if (a) continue
        const fresh: Attempt = { id, reserved: l, start: null, end: null }
        byId.set(id, fresh)
        out.attempts.push(fresh)
      } else if (a && l.type === 'agent_start') a.start ??= l
      else if (a && l.type === 'agent_end') a.end ??= l
    }
  }
  return out
}

// The task an agent's workflow ran, or the nearest one above it that ran one.
function taskOf(trail: unknown, tasks: Map<string, string>): { task: string | null; group: string | null } {
  if (typeof trail !== 'string') return { task: null, group: null }
  for (let t = trail; t; t = t.includes('/') ? t.slice(0, t.lastIndexOf('/')) : '') {
    const task = tasks.get(t)
    if (task !== undefined) return { task, group: t }
  }
  return { task: null, group: null }
}

const time = (l: EngineLine | null): number | null => (l ? stamp(l.t) : null)

// The reply lines to draw for one attempt: a Claude seat's input and cache as they came, with output
// left out, or a Codex seat's replies whole; then one line at its end for whatever the end reported
// beyond them.
function linesOf(a: Attempt, outputs: EngineRunInput['outputs'], codex: NonNullable<EngineRunInput['codexOutputs']>, reported: Usage | null): ReplyLine[] {
  const out: ReplyLine[] = []
  const start = time(a.reserved)
  const end = time(a.end)
  const seat = a.reserved.seat
  const kept = seat === 'claude' ? outputs : seat === 'codex' ? codex : {}
  const raw = typeof a.reserved.outDir === 'string' && Object.hasOwn(kept, a.reserved.outDir) ? kept[a.reserved.outDir] : undefined
  const facts: unknown = typeof raw === 'string' ? (seat === 'codex' ? readCodexReplies(raw) : readReplies(raw)) : raw
  // A retry appends to the same file. A failed launch owns none of it.
  if (a.start && isObject(facts)) {
    for (const l of Array.isArray(facts.lines) ? facts.lines : []) {
      if (!isObject(l) || typeof l.id !== 'string') continue
      const at = num(l.at)
      if (at === null || (start !== null && at < start) || (end !== null && at > end)) continue
      out.push({ at, id: l.id, input: num(l.input) ?? 0, output: seat === 'codex' ? (num(l.output) ?? 0) : 0, cacheRead: num(l.cacheRead) ?? 0, cacheWrite: num(l.cacheWrite) ?? 0 })
    }
  }
  if (end !== null && reported) {
    // Each reply's last line is what it reached.
    const reached = new Map<string, ReplyLine>()
    for (const l of out) reached.set(l.id, l)
    const drawn: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    for (const l of reached.values()) {
      drawn.input += l.input
      drawn.output += l.output
      drawn.cacheRead += l.cacheRead
      drawn.cacheWrite += l.cacheWrite
    }
    const rest = {
      input: Math.max(0, reported.input - drawn.input),
      output: Math.max(0, reported.output - drawn.output),
      cacheRead: Math.max(0, reported.cacheRead - drawn.cacheRead),
      cacheWrite: Math.max(0, reported.cacheWrite - drawn.cacheWrite),
    }
    // An id no reply can have: the seat's end, as one more reply.
    out.push({ at: end, id: `\u0000end ${a.id}`, ...rest })
  }
  return out
}

export function buildEngineRun(input: EngineRunInput): RunPicture {
  const src: Record<string, unknown> = isObject(input) ? input : {}
  const now = num(src.now) ?? 0
  const outputs = isObject(src.outputs) ? (src.outputs as EngineRunInput['outputs']) : {}
  const codexOutputs = isObject(src.codexOutputs) ? (src.codexOutputs as NonNullable<EngineRunInput['codexOutputs']>) : {}
  const p = recordFrom(src.journal)
  const openedAt = time(p.open)
  const closedAt = time(p.close)
  const how = p.close && typeof p.close.how === 'string' ? p.close.how : null
  const goneAt = closedAt === null ? num(src.goneAt) : null
  // A run may name itself in its first line (a brief does): that is the row's name, from the start. Else
  // the script's own name, known once the run has ended.
  const own = word(p.open?.name)
  const wake: RunWake | null = closedAt === null ? null : { at: closedAt, status: statusOf(how), name: p.root }

  // A run's slices count from its own start; with none read yet, from its first agent's.
  const starts = p.attempts.map((a) => time(a.reserved))
  const startedAt = openedAt ?? earliest(starts)
  const lostAt = closedAt ?? goneAt
  const agents: RunAgent[] = p.attempts.map((a, i): RunAgent => {
    const r = a.reserved
    // An attempt starts when it was reserved: a paid call is written down before it starts, and a
    // cut can only know what was written by then.
    const start = starts[i] ?? null
    const end = time(a.end)
    const reported = a.end?.usageKnown === true ? usageOf(a.end.usage) : null
    // A seat may keep writing after its owner disappears. Replay stops with the owner.
    const until = end === null && lostAt !== null ? Math.min(now, lostAt) : now
    const burn = startedAt !== null ? burnOf(linesOf(a, outputs, codexOutputs, reported), startedAt, until, end) : []
    // Keep partial slices for replay before the loss or failure. Only the vendor can give a final total.
    const usageKnown = end !== null ? reported !== null : lostAt === null && burn.length > 0
    const { task, group } = taskOf(r.trail, p.tasks)
    const base: RunAgent = {
      id: a.id,
      label: short(r.label),
      phase: short(r.phase),
      model: word(r.model),
      start,
      end: null,
      state: 'running',
      seenAt: null,
      ...NOTHING_BACK,
      usageKnown,
      tokens: tokensOf(usageKnown ? burn : []),
      burn,
      hook: { start, stop: end },
      vendor: word(r.seat),
      effort: word(r.effort),
      attempt: num(r.attempt) ?? 1,
      task,
      group,
    }
    if (a.end && end !== null) {
      const denials = num(a.end.denials)
      const unended = a.end.unended === true
      if (a.end.ok === true) return { ...base, state: 'returned', seenAt: end, end, ...outcomeOf(a.end.output), denials, unended }
      return { ...base, state: 'failed', seenAt: end, end, denials, unended }
    }
    // No end for it: lost once the run ended, or was found not running.
    if (lostAt !== null) return { ...base, state: 'lost', seenAt: lostAt, end: lostAt }
    return base
  })

  const lastWordAt = lastWordOf(agents, startedAt, true)
  const run = stateOf(wake, goneAt, lastWordAt, saidSinceOf(agents, startedAt), now)
  return {
    id: text(src.id),
    source: 'engine',
    taskEnds: Object.fromEntries(p.taskEnds),
    openedAt,
    how: closedAt === null ? null : how,
    endedWhy: closedAt !== null && typeof p.close?.reason === 'string' && p.close.reason ? p.close.reason : null,
    name: own ?? wake?.name ?? null,
    nameAt: wake?.at ?? (own === null ? null : openedAt),
    ...run,
    startedAt,
    lastWordAt,
    asOf: now,
    slice: RUN_SLICE_MS,
    timesFrom: timesFromOf(agents),
    sessionEndedAt: goneAt,
    stops: [],
    agents,
  }
}

// The books (decision 19): every attempt of every seat, seats outside tasks included, from the
// journal alone. Usage is the vendor's own figure from the attempt's end, or unknown.
export function engineBooks(journal: string | EngineRecord, goneAt: number | null = null): Books {
  const p = recordFrom(journal)
  const over = p.close !== null || num(goneAt) !== null
  const lines: BookLine[] = p.attempts.map((a) => {
    const r = a.reserved
    const e = a.end
    const usage = e && e.usageKnown === true ? usageOf(e.usage) : null
    const state: BookLine['state'] = e ? (a.start === null ? 'not started' : e.ok === true ? 'finished' : 'failed') : over ? 'may have run' : 'running'
    return {
      agentId: a.id,
      label: short(r.label),
      vendor: word(r.seat) ?? 'unknown',
      model: word(r.model),
      effort: word(r.effort),
      ...(r.web === true ? { web: true as const } : {}),
      attempt: num(r.attempt) ?? 1,
      task: taskOf(r.trail, p.tasks).task,
      state,
      start: time(r),
      end: time(e),
      ms: e ? num(e.ms) : null,
      usage,
      costUsd: e ? num(e.costUsd) : null,
      denials: e ? num(e.denials) : null,
      points: e ? pointsOf(e.points) : null,
    }
  })
  return totalBooks(lines, usedOf(p.close))
}

// The outDirs of the run's seats of one vendor, as their reservations named them, for the reader to fetch.
export function outDirsOf(journal: string | EngineRecord, seat: 'claude' | 'codex'): string[] {
  const out = new Set<string>()
  for (const a of recordFrom(journal).attempts) if (a.reserved.seat === seat && typeof a.reserved.outDir === 'string') out.add(a.reserved.outDir)
  return [...out]
}

// The time of the run's last line: when it was last heard from, with no lock to say.
export function lastLineAt(journal: string | EngineRecord): number | null {
  const lines = recordFrom(journal).lines
  const last = lines[lines.length - 1]
  return last ? stamp(last.t) : null
}
