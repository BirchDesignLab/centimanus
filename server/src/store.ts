import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { StatementSync } from 'node:sqlite'
import { summarize } from './describe.ts'
import { REDUCER_VERSION, reduce } from './reduce.ts'
import { clip } from './text.ts'
import type { HookEvent, SessionState, TrailItem } from './types.ts'

const KEEP_STRING = 32_000
const KEEP_DAYS = 30

// The journal and what it adds up to.
//
// events:   every event as it arrived, append-only. The source of truth.
// sessions: each session's state after its last event. A cache: it can always be rebuilt by
//           replaying events through the reducer, which is what happens when the rules change.
//
// The engine's runs will write to the same journal under their own `source`.
export class Store {
  private db: DatabaseSync
  private states = new Map<string, SessionState>()
  private insertEvent: StatementSync
  private upsertSession: StatementSync
  private selectTrail: StatementSync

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
        payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_by_session ON events (session_id, id);
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        last_event_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `)
    this.insertEvent = this.db.prepare('INSERT INTO events (ts, source, session_id, event, agent_id, payload) VALUES (?, ?, ?, ?, ?, ?)')
    this.upsertSession = this.db.prepare(
      'INSERT INTO sessions (id, state, last_event_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET state = excluded.state, last_event_at = excluded.last_event_at',
    )
    this.selectTrail = this.db.prepare('SELECT id, ts, event, agent_id, payload FROM events WHERE session_id = ? ORDER BY id DESC LIMIT ?')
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

  all(): SessionState[] {
    return [...this.states.values()]
  }

  get(id: string): SessionState | undefined {
    return this.states.get(id)
  }

  // The session's latest events, newest first.
  trail(sessionId: string, limit = 60): TrailItem[] {
    const rows = this.selectTrail.all(sessionId, limit) as Array<{ id: number; ts: number; event: string; agent_id: string | null; payload: string }>
    return rows.map((r) => {
      let summary = ''
      try {
        summary = summarize(JSON.parse(r.payload) as HookEvent)
      } catch {
        // an unreadable row still shows as an event
      }
      return { id: r.id, at: r.ts, event: r.event, agent: r.agent_id, summary }
    })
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

// What is worth keeping of an event. Tool output can be a whole file and nothing here reads it.
export function slim(e: HookEvent): HookEvent {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(e)) {
    if (k === 'tool_response') continue
    if (k === 'tool_calls' && Array.isArray(v)) {
      out[k] = v.slice(0, 50).map((c) => ({ tool_name: c && typeof c === 'object' ? (c as Record<string, unknown>).tool_name : undefined }))
      continue
    }
    out[k] = trim(v, 0)
  }
  return out as HookEvent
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
