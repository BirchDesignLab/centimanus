import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { envVar } from './env.ts'
import type { DesktopInfo } from './types.ts'

// The Claude desktop app keeps one JSON record per session on disk. From it this takes three
// things the hooks do not carry: the title the developer sees, a link that opens the session in
// the app, and when the session was last on screen.
//
// Nothing documents that format. So: a handful of fields, read only, and any surprise means
// "nothing known" rather than an error. Without it the inbox still works, minus titles, links and
// the automatic "seen".
export function defaultDesktopDir(): string | null {
  const set = envVar('CENTIMANUS_DESKTOP_DIR')
  if (set !== undefined) return set || null
  if (process.platform === 'win32') return process.env.APPDATA ? path.join(process.env.APPDATA, 'Claude', 'claude-code-sessions') : null
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions')
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'Claude', 'claude-code-sessions')
}

interface Entry {
  mtimeMs: number
  activityAt: number
  cliIds: string[]
  info: DesktopInfo
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const stamp = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function read(file: string, mtimeMs: number): Entry | null {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    const localId = text(j.sessionId)
    if (!localId || !/^local_[0-9a-f-]{36}$/.test(localId)) return null
    const prior = Array.isArray(j.priorCliSessionIds) ? j.priorCliSessionIds : []
    const cliIds = [j.cliSessionId, ...prior].filter((x): x is string => typeof x === 'string' && x !== '')
    return {
      mtimeMs,
      activityAt: stamp(j.lastActivityAt),
      cliIds,
      info: {
        localId,
        title: text(j.title),
        cwd: text(j.cwd),
        focusedAt: stamp(j.lastFocusedAt),
        archived: j.isArchived === true,
        // The address the app itself hands out for opening a session from outside it.
        link: `claude://claude.ai/epitaxy/${localId}`,
      },
    }
  } catch {
    // mid-write, or a format this does not know
    return null
  }
}

export class DesktopIndex {
  private dir: string | null
  private maxAgeMs: number
  private files = new Map<string, Entry>()
  private byCli = new Map<string, DesktopInfo>()
  private lastScan = 0

  constructor(dir: string | null = defaultDesktopDir(), maxAgeMs: number = 30 * 86400_000) {
    this.dir = dir
    this.maxAgeMs = maxAgeMs
  }

  get known(): boolean {
    return this.files.size > 0
  }

  // By Claude Code session id, which is what a hook event carries.
  lookup(cliSessionId: string): DesktopInfo | null {
    return this.byCli.get(cliSessionId) ?? null
  }

  // Re-reads the records that changed since the last look. True when something the inbox shows moved.
  refresh(now: number = Date.now(), minIntervalMs = 1500): boolean {
    if (!this.dir || now - this.lastScan < minIntervalMs) return false
    this.lastScan = now
    let names: string[]
    try {
      names = fs.readdirSync(this.dir, { recursive: true }) as string[]
    } catch {
      return false
    }
    let changed = false
    let touched = false
    const present = new Set<string>()
    for (const rel of names) {
      const base = path.basename(rel)
      if (!base.startsWith('local_') || !base.endsWith('.json')) continue
      const file = path.join(this.dir, rel)
      let mtimeMs: number
      try {
        mtimeMs = fs.statSync(file).mtimeMs
      } catch {
        continue
      }
      present.add(file)
      if (now - mtimeMs > this.maxAgeMs) continue
      const had = this.files.get(file)
      if (had && had.mtimeMs === mtimeMs) continue
      const entry = read(file, mtimeMs)
      if (!entry) continue
      if (!had || had.info.title !== entry.info.title || had.info.focusedAt !== entry.info.focusedAt || had.info.archived !== entry.info.archived || had.cliIds.join() !== entry.cliIds.join()) changed = true
      this.files.set(file, entry)
      touched = true
    }
    for (const file of [...this.files.keys()]) {
      if (!present.has(file)) {
        this.files.delete(file)
        changed = true
        touched = true
      }
    }
    if (touched) {
      this.byCli.clear()
      // When two records claim one id, the more recently active wins.
      const entries = [...this.files.values()].sort((a, b) => a.activityAt - b.activityAt)
      for (const e of entries) for (const id of e.cliIds) this.byCli.set(id, e.info)
    }
    return changed
  }
}
