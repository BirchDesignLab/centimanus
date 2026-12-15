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

// Codex's own words when the account's window is used up, from a real run's journal (12-14-26):
// "You've hit your usage limit. Upgrade to Pro (...), visit ... to purchase more credits or try
// again at 2:20 PM."
export const isUsageWall = (error: string | undefined): boolean => typeof error === 'string' && /usage limit/i.test(error)

// When a call Codex refused for usage can be made again, with a minute to spare (`spare`): the last reset
// among the windows its own figures show used up; else the time of day its message names, the
// next such time; else the short window's reset. Null when nothing says. Pure.
export function wallUntil(error: string | undefined, limits: Limits | null, now: number, spare = 60_000): number | null {
  const ahead = (limits?.windows ?? []).filter((w) => w.resetsAt > now)
  const full = ahead.filter((w) => w.usedPercent >= 99)
  if (full.length) return Math.max(...full.map((w) => w.resetsAt)) + spare
  const m = /try again at (\d{1,2}):(\d{2})\s*([AP]M)/i.exec(error ?? '')
  if (m) {
    const hour = (Number(m[1]) % 12) + (/p/i.test(m[3] as string) ? 12 : 0)
    const at = new Date(now)
    at.setHours(hour, Number(m[2]), 0, 0)
    if (at.getTime() <= now) at.setDate(at.getDate() + 1)
    return at.getTime() + spare
  }
  const short = ahead.sort((a, b) => a.windowMinutes - b.windowMinutes)[0]
  return short ? short.resetsAt + spare : null
}

// ---------- one more call, or not ----------
// Claude's windows, from a `rate_limit_event` line of a seat's own stream. Captured 12-14-26 in
// 53 of 53 Claude calls (scripts/probes/window-costs.mjs): `rate_limit_info.unifiedWindows` has
// `five_hour` and `seven_day`, each `utilization` from 0 to 1 and `resetsAt` in seconds.
export function claudeLimits(event: unknown, at: number): Limits | null {
  const w = (event as { rate_limit_info?: { unifiedWindows?: Record<string, { utilization?: unknown; resetsAt?: unknown }> } } | null)?.rate_limit_info?.unifiedWindows
  if (!w || typeof w !== 'object') return null
  const one = (v: { utilization?: unknown; resetsAt?: unknown } | undefined, windowMinutes: number): Window | null =>
    v && typeof v.utilization === 'number' && typeof v.resetsAt === 'number' ? { usedPercent: Math.round(v.utilization * 1000) / 10, windowMinutes, resetsAt: v.resetsAt < 1e12 ? v.resetsAt * 1000 : v.resetsAt } : null
  const windows = [one(w.five_hour, 300), one(w.seven_day, 10080)].filter((x): x is Window => x !== null)
  return windows.length ? { at, windows } : null
}

// How far a vendor's windows may be filled, and what one call is allowed for: the points of each
// window a single call may still use once it has started. A call starts only when the window, with
// that much allowed for it and for every call already out, stays within 100; and never above the
// `Max`, which is the share left for the developer's own sessions.
export type Budget = { fiveHourMax: number; weeklyMax: number; reserve: number; weeklyReserve: number }
// The reserves are from 12-14-26 (window-costs.mjs and Codex's own figures that day). Codex on
// the 20 dollar plan: a session moved its five-hour window 4 points at the median, 21 at the
// ninetieth percentile, 46 at most; a day of them moved the weekly 36. Claude on the Max plan: a
// call moved the five-hour window 0 to 2 points, one of 53 moved it 14.
export const BUDGETS: Record<'claude' | 'codex', Budget> = {
  codex: { fiveHourMax: ROOM_DEFAULTS.fiveHourMax, weeklyMax: ROOM_DEFAULTS.weeklyMax, reserve: 20, weeklyReserve: 3 },
  claude: { fiveHourMax: 90, weeklyMax: 90, reserve: 3, weeklyReserve: 1 },
}

export type Admit =
  | { ok: true; fiveHour: number | null; weekly: number | null }
  // `until`: when the window that is in the way resets. Null when only the calls already out are
  // in the way: it is looked at again as they come back.
  | { ok: false; why: string; until: number | null; fiveHour: number | null; weekly: number | null }

// Whether one more call may start on a vendor. `out`: paid calls already out on it, across every
// run. Figures that are not known let the call start: they are known once a call has run. A window
// whose reset time has passed is read as reset. Pure.
export function admit(who: string, limits: Limits | null, out: number, now: number, b: Budget): Admit {
  const byLength = [...(limits?.windows ?? [])].sort((x, y) => x.windowMinutes - y.windowMinutes)
  const short = byLength.find((w) => w.windowMinutes <= 24 * 60)
  const long = byLength.find((w) => w.windowMinutes > 24 * 60)
  const used = (w: Window | undefined): number | null => (w ? (w.resetsAt <= now ? 0 : w.usedPercent) : null)
  const fiveHour = used(short)
  const weekly = used(long)
  const base = { fiveHour, weekly }
  const check = (name: string, u: number | null, w: Window | undefined, max: number, reserve: number): Admit | null => {
    if (u === null) return null
    const until = w && w.resetsAt > now ? w.resetsAt : null
    if (u > max) return { ok: false, why: `${who}'s ${name} window is at ${u} percent, over ${max}`, until, ...base }
    if (u + reserve > 100) return { ok: false, why: `${who}'s ${name} window is at ${u} percent, and a call is allowed ${reserve} points`, until, ...base }
    if (u + (out + 1) * reserve > 100) return { ok: false, why: `${who}'s ${name} window is at ${u} percent with ${out} call(s) out, each allowed ${reserve} points`, until: null, ...base }
    return null
  }
  return check('weekly', weekly, long, b.weeklyMax, b.weeklyReserve) ?? check('five-hour', fiveHour, short, b.fiveHourMax, b.reserve) ?? { ok: true, ...base }
}

// One vendor's windows as a line: where each stands, how old the figures are, the calls out, and
// whether one more call may start. Pure.
export function roomLine(who: string, limits: Limits | null, out: number, now: number, b: Budget): string {
  const a = admit(who, limits, out, now, b)
  const may = a.ok ? 'one more call may start' : `not now: ${a.why}${a.until === null ? '' : `, until ${new Date(a.until).toISOString()}`}`
  if (!limits) return `${who}: nothing known of its windows yet; ${out} call(s) out; ${may}`
  const show = (v: number | null): string => (v === null ? 'not known' : `${v} percent`)
  return `${who}: five-hour ${show(a.fiveHour)}, weekly ${show(a.weekly)} (figures ${Math.max(0, Math.round((now - limits.at) / 60_000))} min old; a call is allowed ${b.reserve} and ${b.weeklyReserve} points, up to ${b.fiveHourMax} and ${b.weeklyMax}); ${out} call(s) out; ${may}`
}
