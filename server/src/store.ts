import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { StatementSync } from 'node:sqlite'
import { summarize, trailKind } from './describe.ts'
import { codexEvent, codexTime } from './codex.ts'
import type { CodexFact } from './codex.ts'
import { engineEvent, engineTime } from './engine.ts'
import type { EngineLine } from './engine.ts'
import { REDUCER_VERSION, reduce } from './reduce.ts'
import { clip } from './text.ts'
import type { HookEvent, JournalEvent, SessionState, TrailCounts, TrailItem, TrailKind, TrailPage } from './types.ts'

const KEEP_STRING = 32_000
// The most of a wake's end that is kept when the wake is clipped: its diagnostics and what follows.
const KEEP_WAKE_END = 4_000
const KEEP_DAYS = 30

// The journal and what it adds up to.
//
// events:   every event as it arrived, append-only. The source of truth.
// sessions: each session's state after its last event. A cache: it can always be rebuilt by
//           replaying events through the reducer, which is what happens when the rules change.
//
// The engine's runs are journaled here too, under the source `engine`: each line of a run's own
// journal once, by the run's id and the line's number (the outside id), at the line's own time.
// A Codex lane's facts likewise, under the source `codex`, by its thread id and the rollout
// line's ordinal.
export class Store {
  private db: DatabaseSync
  private states = new Map<string, SessionState>()
  private insertEvent: StatementSync
  private insertOutside: StatementSync
  private upsertSession: StatementSync

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        ts INTEGER NOT NULL,
        source TEXT NOT NULL,
        session_id TEXT NOT NULL,
        event TEXT NOT NULL,
        agent_id TEXT,
        payload TEXT NOT NULL,
        outside_id TEXT
      );
      CREATE INDEX IF NOT EXISTS events_by_session ON events (session_id, id);
      CREATE INDEX IF NOT EXISTS events_by_ts ON events (ts);
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        last_event_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `)
    // A journal from before the engine has no outside id. The column is added; its rows keep none.
    const columns = this.db.prepare('PRAGMA table_info(events)').all() as Array<{ name: string }>
    if (!columns.some((c) => c.name === 'outside_id')) this.db.exec('ALTER TABLE events ADD COLUMN outside_id TEXT')
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS events_by_outside ON events (source, session_id, outside_id) WHERE outside_id IS NOT NULL')
    this.insertOutside = this.db.prepare('INSERT OR IGNORE INTO events (ts, source, session_id, event, agent_id, payload, outside_id) VALUES (?, ?, ?, ?, NULL, ?, ?)')
    this.insertEvent = this.db.prepare('INSERT INTO events (ts, source, session_id, event, agent_id, payload) VALUES (?, ?, ?, ?, ?, ?)')
    this.upsertSession = this.db.prepare(
      'INSERT INTO sessions (id, state, last_event_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET state = excluded.state, last_event_at = excluded.last_event_at',
    )
    this.prune(Date.now())
    this.load()
  }

  // Journals one event and returns the session's new state.
  ingest(e: HookEvent, source: string, at: number = Date.now()): SessionState {
    const kept = slim(e)
    this.insertEvent.run(at, source, e.session_id, e.hook_event_name, typeof e.agent_id === 'string' ? e.agent_id : null, JSON.stringify(kept))
    // Reduced from what was kept, not what arrived, so a replay gives the same answer.
    const next = reduce(this.states.get(e.session_id), kept, at)
    this.states.set(next.id, next)
    this.upsertSession.run(next.id, JSON.stringify(next), next.lastEventAt)
    return next
  }

  // Journals one line of an engine run's own journal, once, at the line's own time, and returns
  // the run's new state. Null when the line was already held, or is older than what is kept: a
  // run that was pruned is not put back.
  ingestEngine(runId: string, line: EngineLine, now: number = Date.now()): SessionState | null {
    const at = engineTime(line) ?? now
    if (at < now - KEEP_DAYS * 86400_000) return null
    const kept = slim(engineEvent(runId, line))
    const done = this.insertOutside.run(at, 'engine', runId, kept.hook_event_name, JSON.stringify(kept), String(line.seq))
    if (Number(done.changes) === 0) return null
    const next = reduce(this.states.get(runId), kept, at)
    this.states.set(next.id, next)
    this.upsertSession.run(next.id, JSON.stringify(next), next.lastEventAt)
    return next
  }

  // Journals one fact of a Codex lane's rollout, once, at the line's own time, and returns the
  // lane's new state. Null when the fact was already held, or is older than what is kept.
  ingestCodex(threadId: string, fact: CodexFact, now: number = Date.now()): SessionState | null {
    const at = codexTime(fact) ?? now
    if (at < now - KEEP_DAYS * 86400_000) return null
    const kept = slim(codexEvent(threadId, fact))
    const done = this.insertOutside.run(at, 'codex', threadId, kept.hook_event_name, JSON.stringify(kept), String(fact.ordinal))
    if (Number(done.changes) === 0) return null
    const next = reduce(this.states.get(threadId), kept, at)
    this.states.set(next.id, next)
    this.upsertSession.run(next.id, JSON.stringify(next), next.lastEventAt)
    return next
  }

  // The highest rollout ordinal held for a Codex lane, or -1.
  codexOrdinal(threadId: string): number {
    const row = this.db.prepare("SELECT MAX(CAST(outside_id AS INTEGER)) AS n FROM events WHERE source = 'codex' AND session_id = ?").get(threadId) as { n: number | null }
    return row.n ?? -1
  }

  // Several writes as one: they reach the disk together, which is what makes a burst of lines cheap.
  together<T>(work: () => T): T {
    this.db.exec('BEGIN')
    try {
      const out = work()
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  // The highest line number held for an engine run, or 0.
  engineSeq(runId: string): number {
    const row = this.db.prepare("SELECT MAX(CAST(outside_id AS INTEGER)) AS n FROM events WHERE source = 'engine' AND session_id = ?").get(runId) as { n: number | null }
    return row.n ?? 0
  }

  all(): SessionState[] {
    return [...this.states.values()]
  }

  get(id: string): SessionState | undefined {
    return this.states.get(id)
  }

  // The session's latest events, newest first.
  trail(sessionId: string, limit = 60): TrailItem[] {
    return this.trailPage(sessionId, { limit }).items
  }

  // A page of the session's events, newest first: only some kinds, and only older than an id, when asked.
  trailPage(sessionId: string, o: { limit?: number; before?: number; kinds?: readonly TrailKind[] } = {}): TrailPage {
    const limit = Math.max(1, Math.min(Math.floor(o.limit ?? 60), 5000))
    const rows = this.db
      .prepare('SELECT id, ts, event, agent_id, payload FROM events WHERE session_id = ? AND id < ? ORDER BY id DESC')
      .all(sessionId, o.before ?? Number.MAX_SAFE_INTEGER) as Array<{ id: number; ts: number; event: string; agent_id: string | null; payload: string }>
    const items: TrailItem[] = []
    for (const r of rows) {
      // A payload is read only when it is needed: for a prompt's kind, and for a row that is kept.
      let e: HookEvent | null | undefined
      const parsed = (): HookEvent | null => {
        if (e === undefined) {
          try {
            e = JSON.parse(r.payload) as HookEvent
          } catch {
            e = null
          }
        }
        return e
      }
      const prompt = r.event === 'UserPromptSubmit' ? parsed()?.prompt : ''
      const kind = trailKind(r.event, r.agent_id, typeof prompt === 'string' ? prompt : '')
      if (o.kinds && !o.kinds.includes(kind)) continue
      if (items.length === limit) return { items, more: true }
      let summary = ''
      try {
        const event = parsed()
        // an unreadable row still shows as an event
        if (event) summary = summarize(event)
      } catch {
        summary = ''
      }
      items.push({ id: r.id, at: r.ts, event: r.event, agent: r.agent_id, kind, summary })
    }
    return { items, more: false }
  }

  // How many of the session's events are of each kind.
  trailCounts(sessionId: string): TrailCounts {
    const counts: TrailCounts = { you: 0, turn: 0, need: 0, agent: 0, tool: 0 }
    const rows = this.db
      .prepare("SELECT event, agent_id, CASE WHEN event = 'UserPromptSubmit' AND agent_id IS NULL THEN payload END AS payload FROM events WHERE session_id = ?")
      .all(sessionId) as Array<{ event: string; agent_id: string | null; payload: string | null }>
    for (const r of rows) {
      let prompt = ''
      if (r.payload) {
        try {
          const p = (JSON.parse(r.payload) as HookEvent).prompt
          if (typeof p === 'string') prompt = p
        } catch {
          prompt = ''
        }
      }
      counts[trailKind(r.event, r.agent_id, prompt)] += 1
    }
    return counts
  }

  // One event as it was kept, or null.
  event(id: number): JournalEvent | null {
    const r = this.db.prepare('SELECT id, ts, event, session_id, agent_id, payload FROM events WHERE id = ?').get(id) as
      | { id: number; ts: number; event: string; session_id: string; agent_id: string | null; payload: string }
      | undefined
    if (!r) return null
    let payload: unknown = null
    try {
      payload = JSON.parse(r.payload)
    } catch {
      payload = r.payload
    }
    return { id: r.id, at: r.ts, event: r.event, session: r.session_id, agent: r.agent_id, payload }
  }

  // When the developer last looked at the inbox page, or null if never.
  looked(): number | null {
    const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get('looked') as { v: string } | undefined
    const n = row ? Number(row.v) : NaN
    return Number.isFinite(n) ? n : null
  }

  setLooked(at: number): void {
    this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run('looked', String(at))
  }

  // Journal rows after a time, oldest first, without the inbox's own marks.
  eventsSince(ts: number): Array<{ at: number; session: string; payload: HookEvent }> {
    const rows = this.db.prepare("SELECT ts, session_id, payload FROM events WHERE ts > ? AND source != 'inbox' ORDER BY id").all(ts) as Array<{ ts: number; session_id: string; payload: string }>
    const out: Array<{ at: number; session: string; payload: HookEvent }> = []
    for (const r of rows) {
      try {
        out.push({ at: r.ts, session: r.session_id, payload: JSON.parse(r.payload) as HookEvent })
      } catch {
        // an unreadable row is left out
      }
    }
    return out
  }

  // A session's events as they were kept, oldest first, for a replay through the reducer.
  sessionEvents(sessionId: string): Array<{ at: number; payload: HookEvent }> {
    const rows = this.db.prepare('SELECT ts, payload FROM events WHERE session_id = ? ORDER BY id').all(sessionId) as Array<{ ts: number; payload: string }>
    const out: Array<{ at: number; payload: HookEvent }> = []
    for (const r of rows) {
      try {
        out.push({ at: r.ts, payload: JSON.parse(r.payload) as HookEvent })
      } catch {
        // an unreadable row is left out
      }
    }
    return out
  }

  // When the session last ended: its newest main-thread SessionEnd, or null. Read beside the state,
  // since an agent's event after the end moves the state's lastEventAt and leaves it ended.
  sessionEndedAt(sessionId: string): number | null {
    const row = this.db.prepare("SELECT ts FROM events WHERE session_id = ? AND event = 'SessionEnd' AND (agent_id IS NULL OR agent_id = '') ORDER BY id DESC LIMIT 1").get(sessionId) as
      | { ts: number }
      | undefined
    return row ? row.ts : null
  }

  // When each of a session's workflow agents started and stopped, by agent id, as the hooks said.
  agentTimes(sessionId: string): Record<string, { start?: number; stop?: number }> {
    const rows = this.db
      .prepare("SELECT ts, event, agent_id, payload FROM events WHERE session_id = ? AND event IN ('SubagentStart', 'SubagentStop') AND agent_id IS NOT NULL ORDER BY id")
      .all(sessionId) as Array<{ ts: number; event: string; agent_id: string; payload: string }>
    const out: Record<string, { start?: number; stop?: number }> = Object.create(null)
    for (const r of rows) {
      try {
        if ((JSON.parse(r.payload) as HookEvent).agent_type !== 'workflow-subagent') continue
      } catch {
        continue
      }
      const times = (out[r.agent_id] ??= {})
      if (r.event === 'SubagentStart') times.start = r.ts
      else times.stop = r.ts
    }
    return out
  }

  // The vendor's word that a run ended: the first wake of the session with a terminal status whose
  // diagnostics name that run's folder and no other. Its name is the one a Stop listed for the
  // same task. Null when there is none.
  runWake(sessionId: string, runId: string): { at: number; status: string; name: string | null } | null {
    // Only prompts whose text holds both are parsed; the checks below decide.
    const prompts = this.db
      .prepare("SELECT ts, payload FROM events WHERE session_id = ? AND event = 'UserPromptSubmit' AND instr(payload, '<task-notification>') > 0 AND instr(payload, ?) > 0 ORDER BY id")
      .all(sessionId, runId) as Array<{ ts: number; payload: string }>
    for (const r of prompts) {
      let prompt: unknown
      try {
        prompt = (JSON.parse(r.payload) as HookEvent).prompt
      } catch {
        continue
      }
      const wake = typeof prompt === 'string' ? wakeOf(prompt) : null
      if (!wake || wake.folders.length !== 1 || wake.folders[0] !== runId) continue
      return { at: r.ts, status: wake.status, name: wake.task === null ? null : this.workflowName(sessionId, wake.task) }
    }
    return null
  }

  // The name of the workflow a Stop of the session listed under that task id, the latest one listed.
  private workflowName(sessionId: string, taskId: string): string | null {
    const rows = this.db.prepare("SELECT payload FROM events WHERE session_id = ? AND event = 'Stop' ORDER BY id").all(sessionId) as Array<{ payload: string }>
    let name: string | null = null
    for (const r of rows) {
      let tasks: unknown
      try {
        tasks = (JSON.parse(r.payload) as HookEvent).background_tasks
      } catch {
        continue
      }
      if (!Array.isArray(tasks)) continue
      for (const t of tasks as unknown[]) {
        if (!t || typeof t !== 'object') continue
        const task = t as Record<string, unknown>
        if (task.type === 'workflow' && task.id === taskId && typeof task.name === 'string') name = task.name
      }
    }
    return name
  }

  stats(): { events: number; sessions: number } {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }
    return { events: row.n, sessions: this.states.size }
  }

  // Replays the whole journal through the reducer.
  rebuild(): void {
    this.states.clear()
    const rows = this.db.prepare('SELECT ts, payload FROM events ORDER BY id').all() as Array<{ ts: number; payload: string }>
    for (const r of rows) {
      let e: HookEvent
      try {
        e = JSON.parse(r.payload) as HookEvent
      } catch {
        continue
      }
      if (typeof e.session_id !== 'string' || typeof e.hook_event_name !== 'string') continue
      this.states.set(e.session_id, reduce(this.states.get(e.session_id), e, r.ts))
    }
    this.db.exec('BEGIN')
    try {
      this.db.exec('DELETE FROM sessions')
      for (const s of this.states.values()) this.upsertSession.run(s.id, JSON.stringify(s), s.lastEventAt)
      this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run('reducer_version', String(REDUCER_VERSION))
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  close(): void {
    this.db.close()
  }

  private load(): void {
    const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get('reducer_version') as { v: string } | undefined
    if (!row || row.v !== String(REDUCER_VERSION)) {
      this.rebuild()
      return
    }
    const rows = this.db.prepare('SELECT state FROM sessions').all() as Array<{ state: string }>
    for (const r of rows) {
      try {
        const s = JSON.parse(r.state) as SessionState
        this.states.set(s.id, s)
      } catch {
        // rebuilt on the next version bump
      }
    }
  }

  private prune(now: number): void {
    const cutoff = now - KEEP_DAYS * 86400_000
    this.db.prepare('DELETE FROM events WHERE ts < ?').run(cutoff)
    this.db.prepare('DELETE FROM sessions WHERE last_event_at < ?').run(cutoff)
  }
}

const TERMINAL_WAKE = new Set(['completed', 'failed', 'killed'])
// A run's folder named in a wake's diagnostics: a run id that is a whole path segment, with a slash
// of either kind before it and a slash, a space or the end after it. In the real wake the folder is
// written ...\subagents\workflows\<run>/journal.jsonl; the same diagnostics say
// resumeFromRunId: '<run>', which no slash comes before, so it is not a second folder.
const RUN_FOLDER = /(?<=[\\/])wf_[\w-]{1,64}(?=[\\/]|\s|$)/g
// How clip() marks a string cut at its end.
const CLIPPED_AT_END = /\n\[\d+ more characters not kept\]$/

// A wake that says a task is over: a prompt that begins <task-notification>, with a status of
// completed, failed or killed. Null for anything else. The tags come in the order task-id, status,
// result, diagnostics, so the diagnostics are the last such tag: a result that quotes one does not
// count. Shape from 11 real wakes, three of them workflows (see the README).
export function wakeOf(prompt: string): { status: string; task: string | null; folders: string[] } | null {
  if (!prompt.startsWith('<task-notification>')) return null
  const status = /<status>([^<]*)<\/status>/.exec(prompt)?.[1]?.trim() ?? ''
  if (!TERMINAL_WAKE.has(status)) return null
  const task = /<task-id>([^<]*)<\/task-id>/.exec(prompt)?.[1]?.trim() || null
  // A wake journaled before its end was kept was clipped at its end: its diagnostics are gone, and
  // a block still in it is one its result quoted.
  if (CLIPPED_AT_END.test(prompt)) return { status, task, folders: [] }
  const open = prompt.lastIndexOf('<diagnostics>')
  const close = open < 0 ? -1 : prompt.indexOf('</diagnostics>', open)
  const diagnostics = close < 0 ? '' : prompt.slice(open + '<diagnostics>'.length, close)
  return { status, task, folders: [...new Set(diagnostics.match(RUN_FOLDER) ?? [])] }
}

// What is worth keeping of an event. Tool output can be a whole file and nothing here reads it.
export function slim(e: HookEvent): HookEvent {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(e)) {
    if (k === 'tool_response') continue
    if (k === 'tool_calls' && Array.isArray(v)) {
      out[k] = v.slice(0, 50).map((c) => ({ tool_name: c && typeof c === 'object' ? (c as Record<string, unknown>).tool_name : undefined }))
      continue
    }
    out[k] = k === 'prompt' && typeof v === 'string' ? clipPrompt(v) : trim(v, 0)
  }
  return out as HookEvent
}

// A wake's diagnostics come after its result, and they are what says which run ended. So a wake
// too long to keep whole loses the middle of its result, not its end: the last diagnostics block
// and what follows it are kept, up to KEEP_WAKE_END characters. Any other prompt keeps its start.
function clipPrompt(s: string): string {
  if (s.length <= KEEP_STRING) return s
  const open = s.startsWith('<task-notification>') ? s.lastIndexOf('<diagnostics>') : -1
  if (open < 0) return clip(s, KEEP_STRING)
  const end = s.slice(open, open + KEEP_WAKE_END)
  const head = s.slice(0, Math.min(open, KEEP_STRING - end.length))
  const left = s.length - head.length - end.length
  return left > 0 ? `${head}
[${left} more characters not kept]
${end}` : s
}

function trim(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return v.length > KEEP_STRING ? clip(v, KEEP_STRING) : v
  if (Array.isArray(v)) return depth > 6 ? [] : v.slice(0, 200).map((x) => trim(x, depth + 1))
  if (v && typeof v === 'object') {
    if (depth > 6) return {}
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) o[k] = trim(x, depth + 1)
    return o
  }
  return v
}
