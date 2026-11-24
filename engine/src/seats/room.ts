// Whether Codex has room, from what Codex itself last wrote about the account's limits. Read
// 11-24-26 (scripts/probes/codex-room.mjs): a session's rollout file under Codex's home has lines
// whose `payload` carries `rate_limits`, with `primary` and `secondary`, each `used_percent`,
// `window_minutes` (300 and 10080) and `resets_at` in seconds. They are written during a turn, so
// they are as old as the last Codex turn on the machine. Age is the line's own time, not the file's.

import fs from 'node:fs'
import path from 'node:path'

export type Window = { usedPercent: number; windowMinutes: number; resetsAt: number } // resetsAt in ms
export type Limits = { at: number; windows: Window[] } // at: the line's own time, ms

export type RoomSettings = { fiveHourMax: number; weeklyMax: number; maxAgeHours: number }
// Room was ruled by the developer, 11-24-26: Codex takes its seats while each window is at or
// below 90 percent, with no ask. How old the figures may be (six hours) is still the session's
// suggestion, asked of the developer. A seat map may set its own.
export const ROOM_DEFAULTS: RoomSettings = { fiveHourMax: 90, weeklyMax: 90, maxAgeHours: 6 }

export type Room = { ok: boolean; why: string; fiveHour: number | null; weekly: number | null; ageMinutes: number | null }

function windowOf(v: unknown): Window | null {
  if (v === null || typeof v !== 'object') return null
  const w = v as Record<string, unknown>
  if (typeof w.used_percent !== 'number' || typeof w.window_minutes !== 'number' || typeof w.resets_at !== 'number') return null
  return { usedPercent: w.used_percent, windowMinutes: w.window_minutes, resetsAt: w.resets_at < 1e12 ? w.resets_at * 1000 : w.resets_at }
}

// The last line of one rollout file that carries limits and a time. Pure.
export function limitsIn(text: string): Limits | null {
  let last: Limits | null = null
  for (const line of text.split('\n')) {
    if (!line.includes('rate_limits')) continue
    let j: any
    try {
      j = JSON.parse(line)
    } catch {
      continue
    }
    const raw = j?.payload?.rate_limits ?? j?.payload?.info?.rate_limits ?? j?.rate_limits
    const at = Date.parse(String(j?.timestamp))
    if (!raw || typeof raw !== 'object' || Number.isNaN(at)) continue
    const windows = [windowOf(raw.primary), windowOf(raw.secondary)].filter((w): w is Window => w !== null)
    if (windows.length) last = { at, windows }
  }
  return last
}

// Room, no room, or not known. A window whose reset time has passed is read as reset. Figures
// older than the limit are too old, unless every window they name has reset since. Pure.
export function codexRoom(limits: Limits | null, now: number, s: RoomSettings = ROOM_DEFAULTS): Room {
  if (!limits) return { ok: false, why: 'Codex has written no figures for its limits on this machine', fiveHour: null, weekly: null, ageMinutes: null }
  const ageMinutes = Math.round((now - limits.at) / 60_000)
  const used = (w: Window | undefined) => (w ? (w.resetsAt <= now ? 0 : w.usedPercent) : null)
  const byLength = [...limits.windows].sort((a, b) => a.windowMinutes - b.windowMinutes)
  const short = byLength.find((w) => w.windowMinutes <= 24 * 60)
  const long = byLength.find((w) => w.windowMinutes > 24 * 60)
  const fiveHour = used(short)
  const weekly = used(long)
  const base = { fiveHour, weekly, ageMinutes }
  if (fiveHour === null || weekly === null) return { ok: false, why: "Codex's figures name only one of its two windows", ...base }
  const allReset = limits.windows.every((w) => w.resetsAt <= now)
  if (now - limits.at > s.maxAgeHours * 3_600_000 && !allReset) {
    return { ok: false, why: `Codex's figures are ${Math.round(ageMinutes / 60)} hours old, past the ${s.maxAgeHours} allowed, and not every window has reset since`, ...base }
  }
  if (fiveHour > s.fiveHourMax) return { ok: false, why: `Codex's five-hour window is at ${fiveHour} percent, over ${s.fiveHourMax}`, ...base }
  if (weekly > s.weeklyMax) return { ok: false, why: `Codex's weekly window is at ${weekly} percent, over ${s.weeklyMax}`, ...base }
  return { ok: true, why: 'room', ...base }
}

// The newest figures under Codex's home. Read only and optional: anything wrong is "not known".
export function readCodexLimits(home: string, files = 5): Limits | null {
  const found: Array<{ p: string; m: number }> = []
  const walk = (dir: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) {
        try {
          found.push({ p, m: fs.statSync(p).mtimeMs })
        } catch {
          // gone since it was listed
        }
      }
    }
  }
  walk(path.join(home, 'sessions'))
  let best: Limits | null = null
  for (const f of found.sort((a, b) => b.m - a.m).slice(0, files)) {
    try {
      const l = limitsIn(fs.readFileSync(f.p, 'utf8'))
      if (l && (!best || l.at > best.at)) best = l
    } catch {
      // unreadable: not known
    }
  }
  return best
}
