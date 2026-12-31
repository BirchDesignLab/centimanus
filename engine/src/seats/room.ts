// Whether Codex has room, from what Codex itself last wrote about the account's limits. Read
// 11-24-26 (scripts/probes/codex-room.mjs): a session's rollout file under Codex's home has lines
// whose `payload` carries `rate_limits`, with `primary` and `secondary`, each `used_percent`,
// `window_minutes` (300 and 10080) and `resets_at` in seconds. They are written during a turn, so
// they are as old as the last Codex turn on the machine. Age is the line's own time, not the file's.

import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { runProcess, seatEnv } from './proc.ts'
import type { Vendor } from './vendors.ts'

export type SignInOptions = {
  env: NodeJS.ProcessEnv
  proc: typeof runProcess
  platform?: NodeJS.Platform
  query?: (bin: string, args: string[], options: SpawnSyncOptions) => { status: number | null; stdout?: unknown }
}
// `signed in with user token`: neither this process nor the CLI's own login signs Claude in, and a token
// that a call can use is set for the user. A Claude call is then given it as it starts (seats/claude.ts,
// `readUserToken`).
export type SignIn = 'signed in' | 'signed in with user token' | 'signed out' | 'failed' | 'timed out'
export const isSignedIn = (s: SignIn): boolean => s === 'signed in' || s === 'signed in with user token'
export const login = { claude: 'claude auth login', codex: 'codex login' }
// Why a vendor's calls cannot be made, and what to do. `so`: what came of it, for one call.
export const signInRefusal = (vendor: Vendor, state: SignIn, so = ''): string =>
  `${vendor === 'claude' ? 'Claude' : 'Codex'} ${state === 'signed out' ? 'is signed out' : `sign-in check ${state}`}${so}. Run ${login[vendor]}`
export const CLAUDE_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN'

// The one command that asks Windows for the user's token, by its full path, with no shell and nothing of
// our environment but SystemRoot. Null when there is nobody to ask. It may throw.
function askUserToken(reading: Pick<SpawnSyncOptions, 'stdio' | 'encoding'>, o?: SignInOptions): { status: number | null; stdout?: unknown } | null {
  if ((o?.platform ?? process.platform) !== 'win32') return null
  // Never from a test: Node sets NODE_TEST_CONTEXT for whatever `node --test` starts. A seat made there
  // with no stand-in once came down to here, and would have had the developer's own token in its hands.
  const query: SignInOptions['query'] = o ? o.query : process.env.NODE_TEST_CONTEXT ? undefined : spawnSync
  const root = (o?.env ?? process.env).SystemRoot
  if (!query || !root) return null
  return query(path.win32.join(root, 'System32', 'reg.exe'), ['query', 'HKCU\\Environment', '/v', CLAUDE_TOKEN], {
    shell: false, windowsHide: true, timeout: 2000, env: { SystemRoot: root }, ...reading,
  })
}

// Only the exit status answers whether the name exists. One that is there is then read once, by the same
// rules as for a call, and dropped: an empty or unreadable one is no sign-in, and found out here it costs
// nothing. Later, the other vendor's calls would have been paid for first.
function userHasToken(o?: SignInOptions): boolean {
  try {
    return askUserToken({ stdio: 'ignore' }, o)?.status === 0 && 'token' in readUserToken(o)
  } catch {
    return false
  }
}

// The user's token, read right before the one Claude call it is for. The caller hands it to that child
// and keeps it nowhere. `lost` is a fixed sentence: nothing that was read or thrown is ever in it.
// The form is reg.exe's own (seen on another name, 12-30-26): the key on a line, then the name, its type
// and the value. All of it has to match, so a value over two lines is not cut to its first. A token is
// printable ASCII with no space, and a % would be a reference that nobody filled in. A " or a \ is refused
// too: JSON writes both another way, and `hide` (proc.ts) looks for the value as it is.
export function readUserToken(o?: SignInOptions): { token: string } | { lost: string } {
  const lost = (how: string) => ({ lost: `the Claude token set for your user ${how}, so the call was not started. Set it again (claude setup-token makes one) or run ${login.claude}, then go again` })
  try {
    const r = askUserToken({ stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }, o)
    if (r?.status === 1) return lost('is gone')
    const m = r?.status === 0 && typeof r.stdout === 'string' ? /^\s*HKEY_[^\r\n]*\r?\n[ \t]+CLAUDE_CODE_OAUTH_TOKEN[ \t]+REG_(?:EXPAND_)?SZ(?:[ \t]+([\s\S]*?))?\s*$/i.exec(r.stdout) : null
    if (m && !m[1]) return lost('is empty')
    if (m?.[1] && /^[!#$&-[\]-~]+$/.test(m[1])) return { token: m[1] }
  } catch {
    // What was thrown may hold what was read: nothing of it is said.
  }
  return lost('could not be read')
}

// scripts/probes/signin-status.mjs, 12-17-26. Both CLIs document exit 0 for signed in.
// Exit 1 can also be a broken check. Only the captured signed-out replies say signed out.
// No CLI output or exception text goes into a reason, the journal or a room line.
export async function signIn(vendor: Vendor, bin: string | null, cwd: string, o?: SignInOptions): Promise<SignIn> {
  const from = o?.env ?? process.env
  // The order: this process's own token, the CLI's own login, and the user's token only when that says
  // signed out. A login is never overridden by it, since that could be another account.
  if (vendor === 'claude' && CLAUDE_TOKEN in from) return 'signed in'
  if (!bin) return 'failed'
  try {
    const args = vendor === 'claude' ? ['auth', 'status'] : ['login', 'status']
    const env = seatEnv(vendor === 'codex' ? ['CODEX_HOME'] : [], from)
    const r = await (o?.proc ?? runProcess)(bin, args, { cwd, env, input: '', timeoutMs: 10_000 })
    if (r.timedOut) return 'timed out'
    if (!r.started || r.aborted || r.unended) return 'failed'
    if (vendor === 'claude') {
      const status = JSON.parse(r.stdout)
      if (r.code === 0 && status?.loggedIn === true) return 'signed in'
      if (r.code === 1 && status?.loggedIn === false) return userHasToken(o) ? 'signed in with user token' : 'signed out'
    } else {
      if (r.code === 0) return 'signed in'
      if (r.code === 1 && /^Not logged in\r?$/m.test(r.stderr)) return 'signed out'
    }
  } catch {
    // The check could not run or its answer could not be read.
  }
  return 'failed'
}

// resetsAt in ms. `at`: when it was heard, where that was before the figures it stands with (`carryOn`).
export type Window = { usedPercent: number; windowMinutes: number; resetsAt: number; at?: number }
// at: the line's own time, ms. source: where the figures came from, when the reader knows: `live`, the
// vendor's account asked just now (codexlive.ts); `last call`, what the last call left behind, which
// does not see a reset or the developer's own use since; `call`, a call's own output as it ended (a
// Codex seat's rollout, seats/codex.ts readRollout), as current as a live read made then.
export type Limits = { at: number; windows: Window[]; source?: 'live' | 'last call' | 'call' }

// How old figures are: as old as the oldest window in them.
const heardAt = (l: Limits): number => Math.min(l.at, ...l.windows.map((w) => w.at ?? l.at))
export const ageOf = (l: Limits, now: number): number => Math.max(0, Math.round((now - heardAt(l)) / 60_000))

export type RoomSettings = { fiveHourMax: number; weeklyMax: number; maxAgeHours: number }
// Room was ruled by the developer, 11-24-26: Codex takes its seats while each window is at or
// below 90 percent, with no ask. How old the figures may be (six hours) is still the session's
// suggestion, asked of the developer. A seat map may set its own.
export const ROOM_DEFAULTS: RoomSettings = { fiveHourMax: 90, weeklyMax: 90, maxAgeHours: 6 }

// `plain` and `fix`: for a window over its limit, when the caller says where the limit came from,
// `why` is the plain words and then the fix; the two are kept apart so a message can put its own
// words between them.
// until: when the window over its limit resets, ms; absent when no window is over (figures missing or old).
export type Room = { ok: boolean; why: string; plain?: string; fix?: string; until?: number; fiveHour: number | null; weekly: number | null; ageMinutes: number | null }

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

// Whether the figures are of an account with no five-hour window: they name a weekly one and no
// shorter one (seen live on the developer's Codex account, 12-30-26). Said of Codex only: Claude's
// events name both, so one that is not there is not known. Pure.
export const noFiveHour = (l: Limits | null): boolean => !!l && l.windows.length > 0 && l.windows.every((w) => w.windowMinutes > 24 * 60)

// Room, no room, or not known. A window whose reset time has passed is read as reset. Figures
// older than the limit are too old, unless every window they name has reset since. A weekly window
// alone is held by itself (`noFiveHour`); with no weekly one there is no room. Pure.
export function codexRoom(limits: Limits | null, now: number, s: RoomSettings = ROOM_DEFAULTS, origin?: Origin): Room {
  if (!limits) return { ok: false, why: 'Codex has written no figures for its limits on this machine', fiveHour: null, weekly: null, ageMinutes: null }
  const ageMinutes = Math.round((now - limits.at) / 60_000)
  const used = (w: Window | undefined) => (w ? (w.resetsAt <= now ? 0 : w.usedPercent) : null)
  const byLength = [...limits.windows].sort((a, b) => a.windowMinutes - b.windowMinutes)
  const short = byLength.find((w) => w.windowMinutes <= 24 * 60)
  const long = byLength.find((w) => w.windowMinutes > 24 * 60)
  const fiveHour = used(short)
  const weekly = used(long)
  const base = { fiveHour, weekly, ageMinutes }
  if (weekly === null) return { ok: false, why: "Codex's figures name no weekly window, only a shorter one", ...base }
  const allReset = limits.windows.every((w) => w.resetsAt <= now)
  if (now - limits.at > s.maxAgeHours * 3_600_000 && !allReset) {
    return { ok: false, why: `Codex's figures are ${Math.round(ageMinutes / 60)} hours old, past the ${s.maxAgeHours} allowed, and not every window has reset since`, ...base }
  }
  return overLimit('Codex', { fiveHour, weekly, short, long }, now, s, origin, base)
}

// fiveHour null: there is no such window, and its limit holds nothing.
type Read = { fiveHour: number | null; weekly: number; short: Window | undefined; long: Window | undefined }

// A window over its limit, as a launch check says it: the plain words, when it resets, and the fix
// when the caller says where the limit came from. Codex's and Claude's alike (#101). Pure.
function overLimit(who: string, r: Read, now: number, s: Pick<RoomSettings, 'fiveHourMax' | 'weeklyMax'>, origin: Origin | undefined, base: Pick<Room, 'fiveHour' | 'weekly' | 'ageMinutes'>): Room {
  const over = (name: string, key: LimitKey, used: number, max: number, w: Window | undefined): Room => {
    const plain = `${who}'s ${name} window is at ${used} percent, over ${max}`
    const until = w && w.resetsAt > now ? { until: w.resetsAt } : {}
    if (!origin) return { ok: false, why: plain, ...until, ...base }
    const fix = fixFor(origin, key, max, used)
    return { ok: false, why: `${plain} ${fix}`, plain, fix, ...until, ...base }
  }
  if (r.fiveHour !== null && r.fiveHour > s.fiveHourMax) return over('five-hour', 'fiveHourMax', r.fiveHour, s.fiveHourMax, r.short)
  if (r.weekly > s.weeklyMax) return over('weekly', 'weeklyMax', r.weekly, s.weeklyMax, r.long)
  return { ok: true, why: 'room', ...base }
}

// Claude's room at launch (#101), from its last call's figures as the ping left them. Read as Codex's
// is, with two differences. Nothing known lets the run start, as it lets any Claude call start
// (`admit`): Claude has no free read of its windows, so its first call is what tells them. Figures of
// any age are taken as they stand: a window's use only grows until it resets, and a window whose reset
// has passed is read as reset, so old figures can only understate a window, never refuse wrongly. Pure.
export function claudeRoom(limits: Limits | null, now: number, s: Pick<RoomSettings, 'fiveHourMax' | 'weeklyMax'>, origin?: Origin): Room {
  if (!limits) return { ok: true, why: "nothing known of Claude's windows: its first call tells them", fiveHour: null, weekly: null, ageMinutes: null }
  const ageMinutes = Math.round((now - limits.at) / 60_000)
  const used = (w: Window | undefined) => (w ? (w.resetsAt <= now ? 0 : w.usedPercent) : null)
  const byLength = [...limits.windows].sort((a, b) => a.windowMinutes - b.windowMinutes)
  const short = byLength.find((w) => w.windowMinutes <= 24 * 60)
  const long = byLength.find((w) => w.windowMinutes > 24 * 60)
  const fiveHour = used(short)
  const weekly = used(long)
  return overLimit('Claude', { fiveHour: fiveHour ?? 0, weekly: weekly ?? 0, short, long }, now, s, origin, { fiveHour, weekly, ageMinutes })
}

// THE RULE FOR CLAUDE'S OLD FIGURES WHERE A PERSON SENDS ONE MESSAGE (`claudeHold`, below). It is the
// developer's to change, and it is here and nowhere else. The figures are those that the conversations' own
// calls left. A run pings first; a hold pays for nothing, since a ping costs about what the message does. So
// figures that are older than `claude.ping-after`, or not there, do not stop a call, and this is what is
// said of them; null when there is nothing to say. What stops a call is a window that is known to be full
// and has not reset, however old that is (`claudeRoom`, `admit`). Where no run may ping (0) the default is
// the age. Pure.
export function oldFigures(limits: Limits | null, now: number, pingAfterMin: number | undefined): string | null {
  const has = (is: (minutes: number) => boolean): boolean => (limits?.windows ?? []).some((w) => is(w.windowMinutes))
  const missing = [...(has((m) => m <= 24 * 60) ? [] : ['five-hour']), ...(has((m) => m > 24 * 60) ? [] : ['weekly'])]
  if (!limits || missing.length) return `Nothing is known of how full Claude's ${missing.length === 1 ? `${missing[0]} window is` : 'windows are'} for these conversations, and only a call can tell.`
  const age = now - heardAt(limits)
  if (age <= (pingAfterMin || (BUDGETS.claude.pingAfterMin as number)) * 60_000) return null
  const minutes = Math.round(age / 60_000)
  return `What is known of Claude's windows for these conversations is ${minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`} old, and only a call brings newer figures.`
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

// What a failed call's result says of a usage refusal: its error, and Claude's `wall` (seats/types.ts).
export type Refusal = { error?: string; wall?: { until: number | null } }

// A call the vendor refused for usage, so nothing ran.
// Codex: by its own words when the account's window is used up, from a real run's journal (12-14-26):
// "You've hit your usage limit. Upgrade to Pro (...), visit ... to purchase more credits or try
// again at 2:20 PM."
// Claude: by the seat's `wall`, which seats/claude.ts sets from a `rate_limit_event` whose status is
// "rejected" (documented: the Agent SDK TypeScript reference, SDKRateLimitEvent; not captured). Its
// words are not read: none are documented.
export function isUsageWall(vendor: Vendor, r: Refusal): boolean {
  if (vendor === 'claude') return r.wall !== undefined
  return typeof r.error === 'string' && /usage limit/i.test(r.error)
}

// When a call the vendor refused for usage can be made again, with a minute to spare (`spare`): the
// last reset among Claude's refusal's own and the windows its figures show used up; else, for Codex,
// the time of day its message names, the next such time; else the short window's reset. Null when
// nothing says. Pure.
export function wallUntil(vendor: Vendor, r: Refusal, limits: Limits | null, now: number, spare = 60_000): number | null {
  const ahead = (limits?.windows ?? []).filter((w) => w.resetsAt > now)
  const named = vendor === 'claude' && typeof r.wall?.until === 'number' && r.wall.until > now ? [r.wall.until] : []
  const full = [...named, ...ahead.filter((w) => w.usedPercent >= 99).map((w) => w.resetsAt)]
  if (full.length) return Math.max(...full) + spare
  const m = vendor === 'codex' ? /try again at (\d{1,2}):(\d{2})\s*([AP]M)/i.exec(r.error ?? '') : null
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
// `five_hour` and `seven_day`, each `utilization` from 0 to 1 and `resetsAt` in seconds. A window whose
// figures cannot be (`canBe`) is not known.
export function claudeLimits(event: unknown, at: number): Limits | null {
  const w = (event as { rate_limit_info?: { unifiedWindows?: Record<string, { utilization?: unknown; resetsAt?: unknown }> } } | null)?.rate_limit_info?.unifiedWindows
  if (!w || typeof w !== 'object') return null
  const one = (v: { utilization?: unknown; resetsAt?: unknown } | undefined, windowMinutes: number): Window | null =>
    v && typeof v.utilization === 'number' && typeof v.resetsAt === 'number' ? { usedPercent: Math.round(v.utilization * 1000) / 10, windowMinutes, resetsAt: v.resetsAt < 1e12 ? v.resetsAt * 1000 : v.resetsAt } : null
  const windows = [one(w.five_hour, 300), one(w.seven_day, 10080)].filter((x): x is Window => x !== null && canBe(x, at))
  return windows.length ? { at, windows } : null
}

// Whether a window heard at `at` can be one: used by a finite figure that is not below zero, with a reset
// after the epoch and no further ahead than the window is long, with a day to spare for a clock that is
// off. A full window that never resets would be a no for good. Pure.
const SPARE_MS = 24 * 3_600_000
export const canBe = (w: Window, at: number): boolean =>
  Number.isFinite(w.usedPercent) && w.usedPercent >= 0 && w.resetsAt > 0 && w.resetsAt - at <= w.windowMinutes * 60_000 + SPARE_MS

// New figures of Claude's over those that were there. A window that the new ones do not have is carried on
// while its reset is ahead: until then it can only have filled since, so what stopped a call goes on
// stopping it. It keeps the time it was heard at. Pure.
export function carryOn(had: Limits | null, heard: Limits): Limits {
  const left = (had?.windows ?? []).filter((w) => w.resetsAt > heard.at && !heard.windows.some((h) => h.windowMinutes === w.windowMinutes))
  return left.length ? { ...heard, windows: [...heard.windows, ...left.map((w) => ({ ...w, at: w.at ?? (had as Limits).at }))] } : heard
}

// How far a vendor's windows may be filled, and what one call is allowed for: the points of each
// window a single call may still use once it has started. A call starts only when the window, with
// that much allowed for it and for every call already out, stays within 100; and never above the
// `Max`, which is the share left for the developer's own sessions.
// pingAfterMin (Claude only): how old Claude's figures may be before a run that uses Claude makes one
// small Haiku call to bring them up to date (claudeping.ts); 0 never pings. Codex is read live.
export type Budget = { fiveHourMax: number; weeklyMax: number; reserve: number; weeklyReserve: number; pingAfterMin?: number }
// The reserves are from 12-14-26 (window-costs.mjs and Codex's own figures that day). Codex on
// the 20 dollar plan: a session moved its five-hour window 4 points at the median, 21 at the
// ninetieth percentile, 46 at most; a day of them moved the weekly 36. Claude on the Max plan: a
// call moved the five-hour window 0 to 2 points, one of 53 moved it 14.
export const BUDGETS: Record<'claude' | 'codex', Budget> = {
  codex: { fiveHourMax: ROOM_DEFAULTS.fiveHourMax, weeklyMax: ROOM_DEFAULTS.weeklyMax, reserve: 20, weeklyReserve: 3 },
  claude: { fiveHourMax: 90, weeklyMax: 90, reserve: 3, weeklyReserve: 1, pingAfterMin: 60 },
}

export type Admit =
  | { ok: true; fiveHour: number | null; weekly: number | null }
  // `until`: when the window that is in the way resets. Null when only the calls already out are
  // in the way: it is looked at again as they come back.
  // `plain`: the refusal's own words; `fix`: how to change the limit or the reserve that refused
  // (empty when no origin was given); `why` is the two together.
  | { ok: false; why: string; plain: string; fix: string; until: number | null; fiveHour: number | null; weekly: number | null }

// Whether one more call may start on a vendor. `out`: paid calls already out on it, across every
// run. Figures that are not known let the call start: they are known once a call has run. A window
// whose reset time has passed is read as reset. Pure.
export function admit(who: string, limits: Limits | null, out: number, now: number, b: Budget, origin?: Origin): Admit {
  const byLength = [...(limits?.windows ?? [])].sort((x, y) => x.windowMinutes - y.windowMinutes)
  const short = byLength.find((w) => w.windowMinutes <= 24 * 60)
  const long = byLength.find((w) => w.windowMinutes > 24 * 60)
  const used = (w: Window | undefined): number | null => (w ? (w.resetsAt <= now ? 0 : w.usedPercent) : null)
  const fiveHour = used(short)
  const weekly = used(long)
  const base = { fiveHour, weekly }
  const no = (plain: string, until: number | null, fix = ''): Admit => ({ ok: false, why: fix ? `${plain} ${fix}` : plain, plain, fix, until, ...base })
  const check = (name: string, key: LimitKey, rkey: ReserveKey, u: number | null, w: Window | undefined, max: number, reserve: number): Admit | null => {
    if (u === null) return null
    const until = w && w.resetsAt > now ? w.resetsAt : null
    // A limit refusal is given the way to change the limit. A reserve refusal is given the way to
    // change the reserve, not the limit: a higher limit would not let it past.
    if (u > max) return no(`${who}'s ${name} window is at ${u} percent, over ${max}`, until, origin ? fixFor(origin, key, max, u) : '')
    if (u + reserve > 100) return no(`${who}'s ${name} window is at ${u} percent, and a call is allowed ${reserve} points`, until, origin ? reserveFixFor(origin, rkey, reserve, u, out) : '')
    if (u + (out + 1) * reserve > 100) return no(`${who}'s ${name} window is at ${u} percent with ${out} call(s) out, each allowed ${reserve} points`, null, origin ? reserveFixFor(origin, rkey, reserve, u, out) : '')
    return null
  }
  return check('weekly', 'weeklyMax', 'weeklyReserve', weekly, long, b.weeklyMax, b.weeklyReserve) ?? check('five-hour', 'fiveHourMax', 'reserve', fiveHour, short, b.fiveHourMax, b.reserve) ?? { ok: true, ...base }
}

// Whether one more call of Codex may start, for somebody who asks before there is a run: the launch
// rule (`codexRoom`), then `admit`. What a hold says and what `room` says. Figures that would let a
// launch start no call are a no here too. Pure.
export function codexMayStart(limits: Limits | null, out: number, now: number, b: Budget, origin: Origin): Admit {
  const room = codexRoom(limits, now, { ...ROOM_DEFAULTS, fiveHourMax: b.fiveHourMax, weeklyMax: b.weeklyMax }, origin)
  if (room.ok) return admit('Codex', limits, out, now, b, origin)
  return { ok: false, why: room.why, plain: room.plain ?? room.why, fix: room.fix ?? '', until: room.until ?? null, fiveHour: room.fiveHour, weekly: room.weekly }
}

// What `room --hold claude` says of one more call, and what `room --json` says that it would say. Two sets of
// figures are held to a run's rules, each alone: the launch rule (`claudeRoom`), then `admit`. `own` is what
// the conversations' own calls showed, `runs` what those of the runs did. They are kept apart since the
// sign-ins may be of two accounts, and nobody here can tell. So a no of either is a no, and one by the runs'
// figures says that it is; a yes has the figures and the age of `own`. Pure.
export type ClaudeHold =
  | { ok: true; fiveHour: number | null; weekly: number | null; ageMinutes: number | null; old: string | null }
  | { ok: false; plain: string; fix: string; until: number | null }
export function claudeHold(own: Limits | null, runs: Limits | null, out: number, now: number, f: Figures): ClaudeHold {
  const origin: Origin = { vendor: 'claude', from: f.from }
  const by = (limits: Limits | null, whose: string) => {
    const room = claudeRoom(limits, now, f.budget, origin)
    const a = room.ok ? admit('Claude', limits, out, now, f.budget, origin) : { ok: false as const, plain: room.plain ?? room.why, fix: room.fix ?? '', until: room.until ?? null }
    return a.ok ? a : { ok: false as const, plain: `${whose}${a.plain}`, fix: a.fix, until: a.until }
  }
  const mine = by(own, '')
  if (!mine.ok) return mine
  const theirs = by(runs, 'By the figures of your engine runs, which may be of another account, ')
  if (!theirs.ok) return theirs
  return { ok: true, fiveHour: mine.fiveHour, weekly: mine.weekly, ageMinutes: own && ageOf(own, now), old: oldFigures(own, now, f.budget.pingAfterMin) }
}

// One vendor's windows as a line: where each stands, how old the figures are, the calls out, and
// whether one more call may start. Pure.
// Where the figures came from, as a room line says it after their age. Empty when not known.
export const sourceText = (l: Limits): string => (l.source === 'live' ? ', live from the account' : l.source === 'last call' ? ', from the last call: a reset or other use since then is not seen' : l.source === 'call' ? ", from the last call's own output" : '')

export function roomLine(who: string, limits: Limits | null, out: number, now: number, b: Budget, origin?: Origin & { signIn?: SignIn }): string {
  const a = origin?.vendor === 'codex' ? codexMayStart(limits, out, now, b, origin) : admit(who, limits, out, now, b, origin)
  const parts: string[] = []
  if (origin?.signIn === 'signed in with user token') parts.push('signed in with the token set for your user')
  else if (origin?.signIn === 'signed out') parts.push(`signed out (run ${login[origin.vendor]})`)
  else if (origin?.signIn === 'signed in') parts.push('signed in')
  else if (origin?.signIn) parts.push('sign-in not known')
  if (!a.ok) parts.push(`not now: ${refusal(a)}`)
  else if (!origin?.signIn || isSignedIn(origin.signIn)) parts.push('one more call may start')
  const may = parts.join('; ')
  if (!limits) return `${who}: nothing known of its windows yet; ${out} call(s) out; ${may}`
  const show = (v: number | null): string => (v === null ? 'not known' : `${v} percent`)
  const none = origin?.vendor === 'codex' && noFiveHour(limits)
  const five = none ? 'no five-hour window' : `five-hour ${show(a.fiveHour)}`
  const allowed = none ? `${b.weeklyReserve} points, up to ${b.weeklyMax}` : `${b.reserve} and ${b.weeklyReserve} points, up to ${b.fiveHourMax} and ${b.weeklyMax}`
  return `${who}: ${five}, weekly ${show(a.weekly)} (figures ${ageOf(limits, now)} min old${sourceText(limits)}; a call is allowed ${allowed}); ${out} call(s) out; ${may}`
}

// ---------- the limits the developer sets ----------
// `limits.json` in the inbox's data folder: { "claude": { "fiveHourMax": n, "weeklyMax": n, "reserve": n,
// "weeklyReserve": n }, "codex": { ... } }. Every key is optional. A limit is a whole number from 1
// to 100; a reserve (the points of a window one call is allowed) is a whole number from 0 to 100.
// The order of precedence is the default
// (BUDGETS), then this file, then a run's own seat map (`claude` and `codex` in it), which is for
// a one-off run. Codex's room check at the start of a run and its budget during it both take
// their limits from here, so they cannot disagree.
export type LimitKey = 'fiveHourMax' | 'weeklyMax'
export type ReserveKey = 'reserve' | 'weeklyReserve'
export type PingKey = 'pingAfterMin'
export type BudgetKey = LimitKey | ReserveKey | PingKey
export type Source = 'default' | 'limits.json' | 'seat map'
// A reserve whose source is not given is read as the default.
export type Origin = { vendor: Vendor; from: Record<LimitKey, Source> & Partial<Record<ReserveKey, Source>> }
export type Figures = { budget: Budget; from: Record<LimitKey | ReserveKey, Source> & Partial<Record<PingKey, Source>> }
export type LimitsRead = { claude: Figures; codex: Figures; file: string; exists: boolean; problems: string[] }

export const LIMITS_FILE = 'limits.json'
export const limitsFile = (data: string): string => path.join(data, LIMITS_FILE)

const WINDOWS: Record<BudgetKey, string> = { fiveHourMax: 'five-hour', weeklyMax: 'weekly', reserve: 'reserve', weeklyReserve: 'weekly-reserve', pingAfterMin: 'ping-after' }
const KEYS = Object.keys(WINDOWS) as BudgetKey[]
const isReserveKey = (k: BudgetKey): k is ReserveKey => k === 'reserve' || k === 'weeklyReserve'
const isPing = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1440
const PING_NOT_CODEX = 'ping-after is for Claude: Codex\'s windows are read live from its account'
const VENDORS: Vendor[] = ['claude', 'codex']
const SET_FORM = '--set <claude|codex>.<five-hour|weekly>=<n>, --set <claude|codex>.<reserve|weekly-reserve>=<n>, or --set claude.ping-after=<minutes>'
const isLimit = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100
const isReserve = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

// The way to change a limit that stopped a call, with the next whole number above the window's
// figure (at most 100), which is the least that lets it past. A seat map's limit is the run's own.
export function fixFor(o: Origin, key: LimitKey, max: number, used: number): string {
  const src = o.from[key]
  if (src === 'seat map') return `(limit ${max}, from the run's seat map; change it there)`
  const next = Math.min(100, Math.floor(used) + 1)
  return `(limit ${max}, from ${src === 'default' ? 'the default' : LIMITS_FILE}; to change it: npm run engine -- room --set ${o.vendor}.${WINDOWS[key]}=${next})`
}

// The way to change a reserve that stopped a call, with the largest whole number that lets it past
// (at least 0): the window's figure, with one more call and every call already out each allowed that
// many points, stays within 100. A seat map's reserve is the run's own.
export function reserveFixFor(o: Origin, key: ReserveKey, reserve: number, used: number, out: number): string {
  const src = o.from[key] ?? 'default'
  if (src === 'seat map') return `(reserve ${reserve}, from the run's seat map; change it there)`
  const calls = out + 1
  let next = Math.max(0, Math.floor((100 - used) / calls))
  while (next > 0 && used + calls * next > 100) next--
  return `(reserve ${reserve}, from ${src === 'default' ? 'the default' : LIMITS_FILE}; to change it: npm run engine -- room --set ${o.vendor}.${WINDOWS[key]}=${next})`
}

// A refusal as one sentence: its words, when the window resets, and the fix.
export function refusal(a: Pick<Extract<Admit, { ok: false }>, 'plain' | 'fix' | 'until'>): string {
  return `${a.plain}${a.until === null ? '' : `, until ${new Date(a.until).toISOString()}`}${a.fix ? ` ${a.fix}` : ''}`
}

// No file: the defaults, for a caller that has none to read.
export const noLimits = (file = ''): LimitsRead => ({ claude: defaults('claude'), codex: defaults('codex'), file, exists: false, problems: [] })
// The ping age's source is named only when limits.json sets it; absent, it is the default.
const defaults = (v: Vendor): Figures => ({ budget: { ...BUDGETS[v] }, from: { fiveHourMax: 'default', weeklyMax: 'default', reserve: 'default', weeklyReserve: 'default' } })

// The limits in force from the file: the defaults, with each figure the file gives over them. A
// missing file is the defaults. A file that cannot be read, or a figure that is not a whole number
// from 1 to 100 (a reserve: 0 to 100), leaves the default in its place and is named in `problems`; it is never an error.
export function readLimits(file: string): LimitsRead {
  const out = noLimits(file)
  const damaged = (why: string): LimitsRead => ({ ...noLimits(file), exists: true, problems: [`${LIMITS_FILE} cannot be read, so the defaults are in force (${file}: ${why})`] })
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return out
    return damaged((e as Error).message)
  }
  out.exists = true
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (e) {
    return damaged((e as Error).message)
  }
  if (!isObject(json)) return damaged('it is not an object')
  for (const [name, body] of Object.entries(json)) {
    if (!VENDORS.includes(name as Vendor)) {
      out.problems.push(`${LIMITS_FILE}: ${name} is not a vendor (claude or codex); ignored`)
      continue
    }
    const v = name as Vendor
    if (!isObject(body)) {
      out.problems.push(`${LIMITS_FILE}: ${v} is not an object like { "weeklyMax": 95 }; ignored`)
      continue
    }
    for (const [key, n] of Object.entries(body)) {
      const k = key as BudgetKey
      if (!KEYS.includes(k)) out.problems.push(`${LIMITS_FILE}: ${v}.${key} is not a limit or reserve (fiveHourMax, weeklyMax, reserve or weeklyReserve) or claude's pingAfterMin; ignored`)
      else if (k === 'pingAfterMin') {
        if (v !== 'claude') out.problems.push(`${LIMITS_FILE}: ${v}.${key}: ${PING_NOT_CODEX}; ignored`)
        else if (!isPing(n)) out.problems.push(`${LIMITS_FILE}: ${v}.${key} is ${JSON.stringify(n)}: minutes are a whole number from 0 to 1440 (0 never pings); the default stays`)
        else {
          out[v].budget.pingAfterMin = n
          out[v].from.pingAfterMin = 'limits.json'
        }
      } else if (isReserveKey(k) ? !isReserve(n) : !isLimit(n)) {
        out.problems.push(`${LIMITS_FILE}: ${v}.${key} is ${JSON.stringify(n)}: ${isReserveKey(k) ? 'a reserve is a whole number from 0 to 100' : 'a limit is a whole number from 1 to 100'}; the default stays`)
      } else {
        out[v].budget[k] = n as number
        out[v].from[k] = 'limits.json'
      }
    }
  }
  return out
}

// A run's own seat map over what the file and the defaults gave: each of the four budget figures it
// sets as a number, which then comes from the seat map. Anything else in it (a fallback, an age) is not a limit and is left alone.
export function inForce(f: Figures, seat: unknown): Figures {
  if (!isObject(seat)) return f
  const budget = { ...f.budget }
  const from = { ...f.from }
  for (const k of ['fiveHourMax', 'weeklyMax', 'reserve', 'weeklyReserve'] as const) {
    const n = seat[k]
    if (typeof n !== 'number' || !Number.isFinite(n)) continue
    budget[k] = n
    from[k] = 'seat map'
  }
  return { budget, from }
}

// One vendor's two limits and where each came from, as `room`, `--set` and the seat lines say it.
export const figuresText = (f: Figures): string => `five-hour ${f.budget.fiveHourMax} (${f.from.fiveHourMax}), weekly ${f.budget.weeklyMax} (${f.from.weeklyMax})`

// One vendor's two reserves and where each came from, beside `figuresText`.
export const reservesText = (f: Figures): string => `five-hour ${f.budget.reserve} (${f.from.reserve}), weekly ${f.budget.weeklyReserve} (${f.from.weeklyReserve})`

// Claude's ping age and where it came from, beside `figuresText`.
export const pingText = (f: Figures): string => {
  const m = f.budget.pingAfterMin ?? 0
  return `${m === 0 ? 'never' : `a Haiku call before a run when the figures are over ${m} min old`} (${f.from.pingAfterMin ?? 'default'})`
}

// `--set <vendor>.<window>=<n | default>`: what it names, or why it cannot be.
export function parseSet(spec: string): { vendor: Vendor; key: BudgetKey; value: number | null } | { error: string } {
  const eq = spec.indexOf('=')
  const dot = spec.indexOf('.')
  if (eq < 0 || dot < 1 || dot > eq) return { error: `usage: npm run engine -- room ${SET_FORM}   (=default puts the default back)` }
  const [vendor, window, value] = [spec.slice(0, dot), spec.slice(dot + 1, eq), spec.slice(eq + 1)]
  if (!VENDORS.includes(vendor as Vendor)) return { error: `"${vendor}" is not a vendor: claude or codex` }
  const key = KEYS.find((k) => WINDOWS[k] === window)
  if (!key) return { error: `"${window}" is not a window: five-hour or weekly, or a reserve: reserve or weekly-reserve; or claude's ping-after` }
  if (key === 'pingAfterMin' && vendor !== 'claude') return { error: PING_NOT_CODEX }
  if (value === 'default') return { vendor: vendor as Vendor, key, value: null }
  if (key === 'pingAfterMin') {
    const m = /^(0|[1-9]\d{0,3})$/.test(value) ? Number(value) : NaN
    if (!isPing(m)) return { error: `"${value}" is not a ping age: minutes, a whole number from 0 to 1440 (0 never pings), or default` }
    return { vendor: vendor as Vendor, key, value: m }
  }
  if (isReserveKey(key)) {
    const r = /^(0|[1-9]\d{0,2})$/.test(value) ? Number(value) : NaN
    if (!isReserve(r)) return { error: `"${value}" is not a reserve: a whole number from 0 to 100, or default` }
    return { vendor: vendor as Vendor, key, value: r }
  }
  const n = /^[1-9]\d{0,2}$/.test(value) ? Number(value) : NaN
  if (!isLimit(n)) return { error: `"${value}" is not a limit: a whole number from 1 to 100, or default` }
  return { vendor: vendor as Vendor, key, value: n }
}

// Writes one limit or reserve into the file, keeping every other key (also those this version does not know),
// or takes it away with `default`. A file that cannot be read is left as it is: what is in it may
// be the developer's, and a write would lose it. Returns the vendor's limits as they stand after.
export function setLimit(file: string, spec: string): { ok: true; line: string } | { ok: false; error: string } {
  const set = parseSet(spec)
  if ('error' in set) return { ok: false, error: set.error }
  let body: Record<string, unknown> = {}
  if (fs.existsSync(file)) {
    const left = (why: string) => ({ ok: false as const, error: `${LIMITS_FILE} cannot be read (${why}); it is left as it is. Mend or delete ${file}, then set the limit again` })
    let json: unknown
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
      return left((e as Error).message)
    }
    if (!isObject(json)) return left('it is not an object')
    body = json
  }
  const mine = isObject(body[set.vendor]) ? { ...(body[set.vendor] as Record<string, unknown>) } : {}
  const had = set.key in mine
  if (set.value === null) delete mine[set.key]
  else mine[set.key] = set.value
  if (Object.keys(mine).length) body[set.vendor] = mine
  else delete body[set.vendor]
  if (set.value !== null || had) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`)
    fs.renameSync(tmp, file)
  }
  const now = readLimits(file)[set.vendor]
  const who = set.vendor === 'claude' ? 'Claude' : 'Codex'
  return { ok: true, line: set.key === 'pingAfterMin' ? `${who} ping: ${pingText(now)}` : isReserveKey(set.key) ? `${who} reserves: ${reservesText(now)}` : `${who} limits: ${figuresText(now)}` }
}

// ---------- the room as data ----------
// What `room --json` prints, for the inbox page: the same facts `room` says in words, in fields. It
// holds a sign-in's state and its plain step, never a token or any text a CLI printed.
export type RoomWindow = { usedPercent: number | null; resetsAt: number | null }
export type RoomFigure = { value: number; source: Source }
type Standing = {
  // The windows as `admit` reads them: a window past its reset is 0. `resetsAt` is in ms.
  windows: { fiveHour: RoomWindow; weekly: RoomWindow }
  // When the figures were written (ms) and how old they are; null when nothing is known of the windows.
  figuresAt: number | null
  ageMinutes: number | null
}
type MayStart = { ok: boolean; refusal: string | null }
// What the conversations' own calls to Claude showed, and what a hold would say (`claudeHold`): `old` is
// its sentence for figures that are old or not there, null when there is nothing to say.
export type ConversationsRoom = Standing & { old: string | null; mayStart: MayStart }
export type VendorRoom = Standing & {
  name: string
  signIn: { state: SignIn; step: string | null }
  // Where they came from: `live` (the account, just now), `last call` (what the last call left), or null.
  source: 'live' | 'last call' | null
  // Claude only, null for Codex: the figures of the canvas's conversations, which no run goes by.
  conversations: ConversationsRoom | null
  limits: { fiveHour: RoomFigure; weekly: RoomFigure }
  reserves: { fiveHour: RoomFigure; weekly: RoomFigure }
  // Claude only: the age in minutes past which a run pings for fresh figures (0 never); null for Codex.
  pingAfterMin: RoomFigure | null
  callsOut: number
  // Whether one more call of a run may start; `refusal` is the one sentence that says why not.
  mayStart: MayStart
}
export type RoomReport = {
  at: number
  vendors: Record<Vendor, VendorRoom>
  // What was said of limits.json before the lines (a file that cannot be read, a figure left at its default).
  problems: string[]
  dataFolder: { dir: string; why: string }
  limitsFile: { path: string; exists: boolean }
}

// The plain step a sign-in state needs, or null when it needs none.
export function signInStep(vendor: Vendor, state: SignIn): string | null {
  if (isSignedIn(state)) return null
  if (state === 'signed out') return `run ${login[vendor]} in a terminal`
  return `the sign-in check did not answer; run ${vendor === 'claude' ? 'claude auth status' : 'codex login status'} in a terminal to see`
}

// Where figures stand, as fields. Pure.
function standing(limits: Limits | null, now: number): Standing {
  const byLength = [...(limits?.windows ?? [])].sort((x, y) => x.windowMinutes - y.windowMinutes)
  const of = (w: Window | undefined): RoomWindow => (w ? { usedPercent: w.resetsAt <= now ? 0 : w.usedPercent, resetsAt: w.resetsAt } : { usedPercent: null, resetsAt: null })
  return {
    windows: { fiveHour: of(byLength.find((w) => w.windowMinutes <= 24 * 60)), weekly: of(byLength.find((w) => w.windowMinutes > 24 * 60)) },
    figuresAt: limits && heardAt(limits),
    ageMinutes: limits && ageOf(limits, now),
  }
}

// One vendor's room as fields. `own`: for Claude, what the conversations' own calls showed. Pure.
export function vendorRoom(vendor: Vendor, who: string, limits: Limits | null, out: number, now: number, f: Figures, state: SignIn, own: Limits | null = null): VendorRoom {
  // A Codex that is not signed in gives no new figures: its sign-in is said before what is wrong with them.
  const a = vendor === 'codex' && state === 'signed in' ? codexMayStart(limits, out, now, f.budget, { vendor, from: f.from }) : admit(who, limits, out, now, f.budget, { vendor, from: f.from })
  const hold = vendor === 'claude' ? claudeHold(own, limits, out, now, f) : null
  const step = signInStep(vendor, state)
  const notSignedIn = state === 'signed out' ? `${who} is signed out: ${step}` : `${who}'s sign-in is not known: ${step}`
  const mayStart = !a.ok ? { ok: false, refusal: refusal(a) } : !isSignedIn(state) ? { ok: false, refusal: notSignedIn } : { ok: true, refusal: null }
  return {
    name: who,
    signIn: { state, step },
    ...standing(limits, now),
    // A call's own figures are what the last call left, as the page says them.
    source: limits?.source === 'call' ? 'last call' : (limits?.source ?? null),
    conversations: hold && { ...standing(own, now), old: oldFigures(own, now, f.budget.pingAfterMin), mayStart: hold.ok ? { ok: true, refusal: null } : { ok: false, refusal: refusal(hold) } },
    limits: { fiveHour: { value: f.budget.fiveHourMax, source: f.from.fiveHourMax }, weekly: { value: f.budget.weeklyMax, source: f.from.weeklyMax } },
    reserves: { fiveHour: { value: f.budget.reserve, source: f.from.reserve }, weekly: { value: f.budget.weeklyReserve, source: f.from.weeklyReserve } },
    pingAfterMin: vendor === 'claude' ? { value: f.budget.pingAfterMin ?? 0, source: f.from.pingAfterMin ?? 'default' } : null,
    callsOut: out,
    mayStart,
  }
}
