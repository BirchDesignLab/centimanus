// A session's workflow runs: found in its folder, read through the one queue, built by run.ts, and
// served. An engine run is the other source: found by its id among the runs the engine registered,
// read from its own folder through the same queue, built by engine-run.ts, served by the same route. Read only and optional: no transcript path, a missing folder or an unreadable file is
// "nothing known", never an error. No request reads a file; each is answered from what the queue
// has read so far, and says how far that is.

import path from 'node:path'
import { ENGINE_RUN_ID } from './engine.ts'
import type { Registration } from './engine.ts'
import { buildEngineRun, engineBooks, engineRecordFold, lastLineAt, outDirsOf } from './engine-run.ts'
import type { EngineRunInput } from './engine-run.ts'
import { reduce } from './reduce.ts'
import { transcripts } from './reads.ts'
import type { Fold, Reads } from './reads.ts'
import { buildRun, codexRepliesFold, readJournal, repliesFold } from './run.ts'
import type { RunInput } from './run.ts'
import type { Store } from './store.ts'
import type { HookEvent, NeedKind, Run, RunReading, RunStop, RunSummary, ServedRun, SessionState } from './types.ts'
import { ENGINE_GONE_MS, PERMISSION_GRACE_MS } from './view.ts'

// What a run's folder is called. Nothing from an address is joined to a path: an id that matches
// this is looked up among the folders as listed, and the listed name is the one used.
export const RUN_ID = /^wf_[\w-]{1,64}$/

export interface RunEvent {
  at: number
  payload: HookEvent
}

export interface RunsSource {
  // The session's runs, newest first: empty when nothing is known.
  list(sessionId: string): RunSummary[]
  // One run by the name of one of the session's own run folders, or null.
  get(sessionId: string, runId: string): ServedRun | null
}

// What the runs source asks of the engine's loop: a run's registration as listed, and when its
// owner last touched its lock.
export interface EngineLookup {
  registration(runId: string): Registration | null
  touch(runId: string): number | null
}

export interface RunsOptions {
  store: Store
  // The engine's runs. Absent: none are served.
  engine?: EngineLookup
  // Where files are read: the server's one queue unless given.
  reads?: Reads
  now?: () => number
}

// The journal's lines, whole, as text for readJournal.
const journalFold: Fold<string[], string> = {
  start: () => [],
  line(s, raw) {
    if (raw.trim()) s.push(raw)
  },
  result: (s) => s.join('\n'),
}

function modelOf(text: string | null): string | null {
  if (text === null) return null
  try {
    const meta: unknown = JSON.parse(text)
    const model = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).model : null
    return typeof model === 'string' ? model : null
  } catch {
    return null
  }
}

// Each need one of the run's agents raised, replayed through the reducer as it is, the way the
// digest does: when it was raised, and when the state next held a different need or none (null
// while it stands). A permission counts only if it stood, by the digest's rule: confirmed by the
// vendor's notice, or held 6.5 s, by when it was cleared or by now.
export function runStops(events: readonly RunEvent[], agentIds: Iterable<string>, now: number): RunStop[] {
  const ids = new Set(agentIds)
  const out: RunStop[] = []
  let state: SessionState | undefined
  let open: { at: number; kind: NeedKind; agentId: string; stood: boolean } | null = null
  const keep = (o: { at: number; kind: NeedKind; agentId: string; stood: boolean }, until: number | null): void => {
    if (o.stood || (until ?? now) - o.at >= PERMISSION_GRACE_MS) out.push({ at: o.at, until, kind: o.kind, agentId: o.agentId })
  }
  for (const e of events) {
    try {
      state = reduce(state, e.payload, e.at)
    } catch {
      continue
    }
    const need = state.need
    if (open && !(need && need.kind === open.kind && need.since === open.at && need.agent === open.agentId)) {
      keep(open, e.at)
      open = null
    }
    if (open && need?.provisional === false) open.stood = true
    if (!open && need && need.agent !== null && ids.has(need.agent)) {
      open = { at: need.since, kind: need.kind, agentId: need.agent, stood: need.kind !== 'permission' || need.provisional === false }
    }
  }
  if (open) keep(open, null)
  return out
}

// One run as a list line shows it.
export function summary(run: Run): RunSummary {
  const agents = run.agents
  const count = (f: (a: Run['agents'][number]) => number): number => agents.reduce((n, a) => n + f(a), 0)
  return {
    id: run.id,
    name: run.name,
    state: run.state,
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    lastWordAt: run.lastWordAt,
    agents: agents.length,
    // An agent still running in a run that ended, or whose end is unconfirmed, is not at work: it had
    // not returned when the record stops.
    atWork: run.state === 'running' ? count((a) => (a.state === 'running' ? 1 : 0)) : 0,
    // Cache reads are left out, as the run's page leaves them out: each reply reads the cache again.
    tokens: count((a) => a.tokens.input + a.tokens.output + a.tokens.cacheWrite),
    noes: count((a) => (a.outcome === 'fail' ? 1 : 0)),
    toLookAt: count((a) => (a.asks > 0 ? 1 : 0) + (a.held !== null ? 1 : 0) + (a.wants > 0 ? 1 : 0) + ((a.denials ?? 0) > 0 ? 1 : 0) + (a.state === 'failed' || a.state === 'lost' ? 1 : 0) + (a.unended ? 1 : 0)),
  }
}

interface Folder {
  id: string
  dir: string
  files: string[]
}

const newestFirst = (a: RunSummary, b: RunSummary): number => (b.startedAt ?? Number.MAX_SAFE_INTEGER) - (a.startedAt ?? Number.MAX_SAFE_INTEGER) || b.id.localeCompare(a.id)

export function createRuns(o: RunsOptions): RunsSource {
  const from = o.reads ?? transcripts
  const now = o.now ?? (() => Date.now())

  // <transcript without .jsonl>/subagents/workflows, beside the subagents cost.ts reads.
  const workflowsOf = (state: SessionState | undefined): string | null =>
    state?.transcriptPath ? path.join(state.transcriptPath.replace(/\.jsonl$/, ''), 'subagents', 'workflows') : null

  // A listed name that is a run id, whose folder as listed holds a journal.
  const folderOf = (root: string, name: string): Folder | null => {
    if (!RUN_ID.test(name)) return null
    const dir = path.join(root, name)
    const files = from.folder(dir).value
    return files && files.includes('journal.jsonl') ? { id: name, dir, files } : null
  }

  function build(sessionId: string, state: SessionState, f: Folder, hooks: RunInput['hooks'], withStops: boolean): ServedRun {
    const journal = from.file(path.join(f.dir, 'journal.jsonl'), journalFold)
    const text = journal.value ?? ''
    const started = readJournal(text).started
    // Only files the folder listed are asked for, so an agent id from the journal is never a path.
    const listed = new Set(f.files)
    const agents: RunInput['agents'] = Object.create(null)
    let done = 0
    for (const { agentId } of started) {
      const metaName = `agent-${agentId}.meta.json`
      const transcriptName = `agent-${agentId}.jsonl`
      const meta = listed.has(metaName) ? from.whole(path.join(f.dir, metaName)) : null
      const replies = listed.has(transcriptName) ? from.file(path.join(f.dir, transcriptName), repliesFold) : null
      if ((meta?.settled ?? true) && (replies?.settled ?? true)) done += 1
      agents[agentId] = { model: modelOf(meta?.value ?? null), facts: replies?.value ?? null }
    }
    const at = now()
    const run = buildRun({
      id: f.id,
      journal: text,
      agents,
      hooks,
      stops: withStops ? runStops(o.store.sessionEvents(sessionId), started.map((s) => s.agentId), at) : [],
      wake: o.store.runWake(sessionId, f.id),
      // The time of the SessionEnd itself: an agent's event after it leaves the session ended but
      // moves its lastEventAt.
      sessionEndedAt: state.ended ? o.store.sessionEndedAt(sessionId) : null,
      now: at,
    })
    const reading: RunReading | null = journal.settled && done === started.length ? null : { done, of: started.length }
    return { ...run, reading, books: null }
  }

  // An engine run by its id, as the engine registered it. Each Claude seat's raw output, and each Codex
  // seat's kept replies, are read only from inside the run's folder, and only a file its folder listed.
  function buildEngine(runId: string): ServedRun | null {
    const reg = o.engine?.registration(runId)
    if (!reg) return null
    const runDir = path.resolve(reg.runDir)
    const journal = from.file(path.join(runDir, 'journal.jsonl'), engineRecordFold)
    if (!journal.value) return null
    const record = journal.value
    const outputs: EngineRunInput['outputs'] = Object.create(null)
    const codexOutputs: NonNullable<EngineRunInput['codexOutputs']> = Object.create(null)
    const kinds = [
      { dirs: outDirsOf(record, 'claude'), file: 'events.jsonl', fold: repliesFold, into: outputs },
      { dirs: outDirsOf(record, 'codex'), file: 'token-count.jsonl', fold: codexRepliesFold, into: codexOutputs },
    ]
    let done = 0
    let of = 0
    for (const k of kinds) {
      of += k.dirs.length
      for (const outDir of k.dirs) {
        const dir = path.resolve(runDir, outDir)
        const rel = path.relative(runDir, dir)
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
          done += 1
          continue
        }
        const listed = from.folder(dir)
        const replies = listed.value?.includes(k.file) ? from.file(path.join(dir, k.file), k.fold) : null
        if (replies?.value) k.into[outDir] = replies.value
        if (listed.settled && (replies?.settled ?? true)) done += 1
      }
    }
    const at = now()
    let goneAt: number | null = null
    if (record.close === null) {
      const last = o.engine?.touch(runId) ?? lastLineAt(record)
      if (last !== null && at - last >= ENGINE_GONE_MS) goneAt = last + ENGINE_GONE_MS
    }
    const run = buildEngineRun({ id: runId, journal: record, outputs, codexOutputs, goneAt, now: at })
    const reading: RunReading | null = journal.settled && done === of ? null : { done, of }
    return { ...run, reading, books: engineBooks(record, goneAt) }
  }

  return {
    list(sessionId) {
      try {
        // An engine run is its own session, and its one run.
        if (ENGINE_RUN_ID.test(sessionId)) {
          const run = buildEngine(sessionId)
          return run ? [summary(run)] : []
        }
        const state = o.store.get(sessionId)
        const root = workflowsOf(state)
        if (!state || !root) return []
        const folders: Folder[] = []
        for (const name of from.folder(root).value ?? []) {
          const f = folderOf(root, name)
          if (f) folders.push(f)
        }
        if (folders.length === 0) return []
        const hooks = o.store.agentTimes(sessionId)
        return folders.map((f) => summary(build(sessionId, state, f, hooks, false))).sort(newestFirst)
      } catch {
        return []
      }
    },
    get(sessionId, runId) {
      try {
        if (typeof runId === 'string' && ENGINE_RUN_ID.test(runId)) return runId === sessionId ? buildEngine(runId) : null
        if (typeof runId !== 'string' || !RUN_ID.test(runId)) return null
        const state = o.store.get(sessionId)
        const root = workflowsOf(state)
        if (!state || !root) return null
        const name = (from.folder(root).value ?? []).find((n) => n === runId)
        const f = name === undefined ? null : folderOf(root, name)
        return f ? build(sessionId, state, f, o.store.agentTimes(sessionId), true) : null
      } catch {
        return null
      }
    },
  }
}
