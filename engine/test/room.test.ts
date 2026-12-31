import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { keepClaudeLimits, markOut } from '../src/budget.ts'
import { holdOne } from '../src/hold.ts'
import { roomCommand, seams } from '../src/main.ts'
import { dataFolder } from '../src/paths.ts'
import { BUDGETS, ROOM_DEFAULTS, admit, codexRoom, inForce, isUsageWall, limitsIn, noLimits, oldFigures, readCodexLimits, readLimits, readUserToken, setLimit, vendorRoom, wallUntil } from '../src/seats/room.ts'
import type { Limits, SignIn, SignInOptions } from '../src/seats/room.ts'
import { limits, signedIn, tmp } from './helpers.ts'

const NOW = Date.parse('2026-11-24T12:00:00Z')
const HOUR = 3_600_000

// A made-up line with the fields the probe recorded in Codex's rollout files, and nothing else.
const line = (at: string, five: number, week: number, fiveResets: number, weekResets: number) =>
  JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: five, window_minutes: 300, resets_at: fiveResets }, secondary: { used_percent: week, window_minutes: 10080, resets_at: weekResets }, plan_type: 'plus' } } })
const secs = (ms: number) => Math.round(ms / 1000)

test('room: both windows under their limits, on fresh figures', () => {
  const r = codexRoom(limits(NOW, 40, 78), NOW)
  assert.deepEqual(r, { ok: true, why: 'room', fiveHour: 40, weekly: 78, ageMinutes: 1 })
})

test("the defaults are the developer's ruling of 11-24-26: 90 percent of either window, with no ask below it; six hours is still asked", () => {
  assert.deepEqual(ROOM_DEFAULTS, { fiveHourMax: 90, weeklyMax: 90, maxAgeHours: 6 })
})

test('no room: either window over its limit', () => {
  const five = codexRoom(limits(NOW, 91, 10), NOW)
  assert.equal(five.ok, false)
  assert.match(five.why, /five-hour window is at 91 percent, over 90/)
  const week = codexRoom(limits(NOW, 10, 91), NOW)
  assert.equal(week.ok, false)
  assert.match(week.why, /weekly window is at 91 percent, over 90/)
  assert.equal(codexRoom(limits(NOW, 90, 90), NOW).ok, true, 'at the limit is still room')
  assert.equal(codexRoom(limits(NOW, 85, 10), NOW).ok, true, "over the session's old 80 is room now")
  assert.equal(codexRoom(limits(NOW, 85, 10), NOW, { fiveHourMax: 80, weeklyMax: 90, maxAgeHours: 6 }).ok, false, 'a seat map may set its own')
})

test('stale: figures older than the limit are too old, whatever they say', () => {
  const r = codexRoom(limits(NOW, 5, 5, 7 * HOUR, 9 * HOUR), NOW)
  assert.equal(r.ok, false)
  assert.match(r.why, /7 hours old, past the 6 allowed/)
  assert.equal(r.ageMinutes, 420)
  assert.equal(codexRoom(limits(NOW, 5, 5, 5 * HOUR, 9 * HOUR), NOW).ok, true)
})

test('missing: no figures is not room', () => {
  const r = codexRoom(null, NOW)
  assert.equal(r.ok, false)
  assert.equal(r.fiveHour, null)
  assert.match(r.why, /no figures/)
  const one = codexRoom({ at: NOW - 1000, windows: [{ usedPercent: 5, windowMinutes: 300, resetsAt: NOW + HOUR }] }, NOW)
  assert.equal(one.ok, false)
  assert.match(one.why, /only one of its two windows/)
})

test('a window whose reset has passed is read as reset', () => {
  // Written an hour ago at 95 percent, with the five-hour window due to reset half an hour later.
  const r = codexRoom(limits(NOW, 95, 50, HOUR, HOUR / 2), NOW)
  assert.equal(r.ok, true)
  assert.equal(r.fiveHour, 0)
  assert.equal(r.weekly, 50)
  // Old figures are still too old while a window they name has not reset...
  assert.equal(codexRoom(limits(NOW, 95, 50, 10 * HOUR, HOUR), NOW).ok, false)
  // ...and are read as reset once every window has.
  const all = codexRoom({ at: NOW - 200 * HOUR, windows: [{ usedPercent: 99, windowMinutes: 300, resetsAt: NOW - 195 * HOUR }, { usedPercent: 99, windowMinutes: 10080, resetsAt: NOW - HOUR }] }, NOW)
  assert.deepEqual([all.ok, all.fiveHour, all.weekly], [true, 0, 0])
})

test("the figures are the last line that has them, at the line's own time", () => {
  const text = [
    '{"timestamp":"2026-11-24T10:00:00Z","type":"session_meta","payload":{}}',
    line('2026-11-24T10:00:05Z', 3, 76, secs(NOW + HOUR), secs(NOW + 50 * HOUR)),
    'not json rate_limits',
    line('2026-11-24T10:20:00Z', 11, 78, secs(NOW + HOUR), secs(NOW + 50 * HOUR)),
    '{"timestamp":"2026-11-24T10:21:00Z","type":"event_msg","payload":{"type":"task_complete"}}',
    '',
  ].join('\n')
  const l = limitsIn(text)
  assert.equal(l?.at, Date.parse('2026-11-24T10:20:00Z'))
  assert.deepEqual(l?.windows.map((w) => [w.usedPercent, w.windowMinutes]), [[11, 300], [78, 10080]])
  assert.equal(l?.windows[0]?.resetsAt, secs(NOW + HOUR) * 1000, 'seconds are read as seconds')
  assert.equal(limitsIn('{"timestamp":"x","payload":{"rate_limits":{}}}\n'), null)
  assert.equal(limitsIn(''), null)
})

test("read from Codex's home: the newest figures across its session files, and nothing known when there are none", () => {
  const home = tmp('engine-codex-')
  assert.equal(readCodexLimits(home), null)
  const day = path.join(home, 'sessions', '2026', '11', '24')
  fs.mkdirSync(day, { recursive: true })
  fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), `${line('2026-11-24T08:00:00Z', 1, 70, secs(NOW), secs(NOW))}\n`)
  fs.writeFileSync(path.join(day, 'rollout-b.jsonl'), `${line('2026-11-24T11:00:00Z', 11, 78, secs(NOW), secs(NOW))}\n`)
  fs.writeFileSync(path.join(day, 'rollout-c.jsonl'), 'no limits here\n')
  fs.writeFileSync(path.join(day, 'other.jsonl'), `${line('2026-11-24T11:30:00Z', 99, 99, secs(NOW), secs(NOW))}\n`)
  // The file's own time is not the figures' time: the older file is touched last.
  fs.utimesSync(path.join(day, 'rollout-a.jsonl'), new Date(NOW), new Date(NOW))
  const l = readCodexLimits(home)
  assert.equal(l?.at, Date.parse('2026-11-24T11:00:00Z'))
  assert.equal(l?.windows[0]?.usedPercent, 11)
})

// ---------- refused for usage ----------
// Codex's own words, from a real run's journal (12-14-26).
const REFUSED = 'codex failed: {"message":"You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 2:20 PM."}'

test('a usage refusal is known by Codex\'s own words, and nothing else is', () => {
  assert.equal(isUsageWall('codex', { error: REFUSED }), true)
  assert.equal(isUsageWall('codex', { error: 'codex failed: the model refused' }), false)
  assert.equal(isUsageWall('codex', {}), false)
})

test('when to try again: the last reset among the windows the figures show used up, a minute on', () => {
  const short = { usedPercent: 100, windowMinutes: 300, resetsAt: NOW + HOUR }
  const long = { usedPercent: 40, windowMinutes: 10080, resetsAt: NOW + 48 * HOUR }
  assert.equal(wallUntil('codex', { error: REFUSED }, { at: NOW, windows: [short, long] }, NOW), NOW + HOUR + 60_000)
  assert.equal(wallUntil('codex', { error: REFUSED }, { at: NOW, windows: [short, { ...long, usedPercent: 100 }] }, NOW), NOW + 48 * HOUR + 60_000, 'both used up: the later reset')
})

test('when to try again, with no window shown used up: the time of day the message names, the next such time', () => {
  const noon = new Date(2026, 11, 14, 12, 0, 0).getTime()
  assert.equal(wallUntil('codex', { error: REFUSED }, limits(noon, 50, 50), noon), new Date(2026, 11, 14, 14, 20, 0).getTime() + 60_000)
  const evening = new Date(2026, 11, 14, 18, 0, 0).getTime()
  assert.equal(wallUntil('codex', { error: REFUSED }, null, evening), new Date(2026, 11, 15, 14, 20, 0).getTime() + 60_000, 'already past today')
  assert.equal(wallUntil('codex', { error: 'try again at 12:05 AM' }, null, noon), new Date(2026, 11, 15, 0, 5, 0).getTime() + 60_000)
})

test('when to try again, with neither: the short window\'s reset, or not known', () => {
  assert.equal(wallUntil('codex', { error: 'usage limit' }, limits(NOW, 50, 50, 0, HOUR), NOW), NOW + HOUR + 60_000)
  assert.equal(wallUntil('codex', { error: 'usage limit' }, null, NOW), null)
})

// Claude's usage refusal is its seat's `wall`: a `rate_limit_event` whose `rate_limit_info.status` is
// "rejected", read by seats/claude.ts. The shape is from Claude Code's documentation (the Agent SDK
// TypeScript reference, SDKRateLimitEvent, read 12-18-26); no capture of one exists, as making one
// would spend a window. Its words are never read: Codex's are not Claude's.
test("a Claude usage refusal is known by its seat's wall, not by words; it is tried again at the reset it named", () => {
  assert.equal(isUsageWall('claude', { error: 'x', wall: { until: NOW + HOUR } }), true)
  assert.equal(isUsageWall('claude', { error: 'x', wall: { until: null } }), true)
  assert.equal(isUsageWall('claude', { error: REFUSED }), false, "Codex's words are not Claude's")
  assert.equal(isUsageWall('codex', { error: 'x', wall: { until: NOW + HOUR } }), false, "a wall is Claude's")
  assert.equal(wallUntil('claude', { wall: { until: NOW + HOUR } }, null, NOW), NOW + HOUR + 60_000)
  // A window the figures show used up and resetting later wins: the later of the two.
  const week = { at: NOW, windows: [{ usedPercent: 40, windowMinutes: 300, resetsAt: NOW + 2 * HOUR }, { usedPercent: 100, windowMinutes: 10080, resetsAt: NOW + 30 * HOUR }] }
  assert.equal(wallUntil('claude', { wall: { until: NOW + HOUR } }, week, NOW), NOW + 30 * HOUR + 60_000)
  // No reset named: the figures, as Codex's; a time of day in the words is not read for Claude.
  assert.equal(wallUntil('claude', { error: 'try again at 2:20 PM', wall: { until: null } }, limits(NOW, 50, 50, 0, HOUR), NOW), NOW + HOUR + 60_000)
  assert.equal(wallUntil('claude', { error: 'try again at 2:20 PM', wall: { until: null } }, null, NOW), null)
  assert.equal(wallUntil('claude', { wall: { until: NOW - HOUR } }, null, NOW), null, 'a reset already past says nothing')
})

// ---------- the limits the developer sets: limits.json in the inbox's data folder ----------
const where = (): string => path.join(tmp('engine-limits-'), 'limits.json')
const DEFAULT = { fiveHourMax: 'default', weeklyMax: 'default', reserve: 'default', weeklyReserve: 'default' } as const

test('limits.json: missing or damaged is the defaults, never an error; a damaged one is said', () => {
  const none = readLimits(where())
  assert.deepEqual([none.claude.budget, none.codex.budget], [BUDGETS.claude, BUDGETS.codex])
  assert.deepEqual([none.claude.from, none.codex.from, none.problems, none.exists], [DEFAULT, DEFAULT, [], false])
  for (const text of ['{not json', '', '[1,2]', 'null', '"90"']) {
    const f = where()
    fs.writeFileSync(f, text)
    const got = readLimits(f)
    assert.deepEqual([got.claude.budget, got.codex.budget, got.exists], [BUDGETS.claude, BUDGETS.codex, true], text)
    assert.equal(got.problems.length, 1, text)
    assert.match(got.problems[0] as string, /limits\.json cannot be read, so the defaults are in force/, text)
  }
})

test('limits.json: a partial file changes only the figures it names, and says where each came from', () => {
  const f = where()
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 95 }, codex: { fiveHourMax: 70 } }))
  const got = readLimits(f)
  assert.deepEqual(got.claude.budget, { ...BUDGETS.claude, weeklyMax: 95 })
  assert.deepEqual(got.claude.from, { ...DEFAULT, weeklyMax: 'limits.json' })
  assert.deepEqual(got.codex.budget, { ...BUDGETS.codex, fiveHourMax: 70 })
  assert.deepEqual(got.codex.from, { ...DEFAULT, fiveHourMax: 'limits.json' })
  assert.deepEqual(got.problems, [])
  assert.equal(got.file, f)
})

test('limits.json: a figure that is not a whole number from 1 to 100 is left at its default and said; the others stand', () => {
  const f = where()
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 0, fiveHourMax: 101 }, codex: { weeklyMax: 90.5, fiveHourMax: '80' } }))
  const bad = readLimits(f)
  assert.deepEqual([bad.claude.budget, bad.codex.budget], [BUDGETS.claude, BUDGETS.codex])
  assert.equal(bad.problems.length, 4)
  assert.match(bad.problems.join('\n'), /claude\.weeklyMax is 0: a limit is a whole number from 1 to 100/)
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 150, fiveHourMax: 100 }, gemini: { weeklyMax: 5 }, codex: { weekly: 5 } }))
  const mixed = readLimits(f)
  assert.deepEqual([mixed.claude.budget.weeklyMax, mixed.claude.budget.fiveHourMax], [90, 100])
  assert.match(mixed.problems.join('\n'), /gemini is not a vendor/)
  assert.match(mixed.problems.join('\n'), /codex\.weekly is not a limit/)
  assert.equal(mixed.problems.length, 3)
})

test('--set: writes the file, keeps the other keys, and =default takes a key away', () => {
  const f = where()
  const a = setLimit(f, 'claude.weekly=95')
  assert.ok(a.ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { claude: { weeklyMax: 95 } })
  assert.equal(a.ok && a.line, 'Claude limits: five-hour 90 (default), weekly 95 (limits.json)')
  assert.ok(setLimit(f, 'codex.five-hour=75').ok)
  assert.ok(setLimit(f, 'claude.five-hour=100').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { claude: { weeklyMax: 95, fiveHourMax: 100 }, codex: { fiveHourMax: 75 } })
  const back = setLimit(f, 'claude.weekly=default')
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { claude: { fiveHourMax: 100 }, codex: { fiveHourMax: 75 } })
  assert.equal(back.ok && back.line, 'Claude limits: five-hour 100 (limits.json), weekly 90 (default)')
  assert.ok(setLimit(f, 'claude.five-hour=default').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { codex: { fiveHourMax: 75 } }, 'a vendor with no key left is dropped')
  assert.ok(setLimit(f, 'codex.five-hour=default').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), {})
  assert.ok(setLimit(f, 'codex.weekly=default').ok, 'taking away a key that is not there is not an error')
  // Keys this version does not know are kept, not dropped.
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 80, future: true }, note: 'mine' }))
  assert.ok(setLimit(f, 'claude.five-hour=85').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { claude: { weeklyMax: 80, future: true, fiveHourMax: 85 }, note: 'mine' })
})

test('--set: a bad vendor, window or number is refused by name, and nothing is written', () => {
  const f = where()
  const refused = (spec: string): string => {
    const r = setLimit(f, spec)
    assert.equal(r.ok, false, spec)
    return r.ok ? '' : r.error
  }
  assert.match(refused('gemini.weekly=90'), /"gemini" is not a vendor: claude or codex/)
  assert.match(refused('claude.daily=90'), /"daily" is not a window: five-hour or weekly/)
  assert.match(refused('claude.weekly=0'), /"0" is not a limit: a whole number from 1 to 100, or default/)
  assert.match(refused('claude.weekly=101'), /"101" is not a limit/)
  assert.match(refused('claude.weekly=9.5'), /"9\.5" is not a limit/)
  assert.match(refused('claude.weekly=lots'), /"lots" is not a limit/)
  assert.match(refused('claude.weekly='), /is not a limit/)
  assert.match(refused('claude.weekly'), /--set <claude\|codex>\.<five-hour\|weekly>=<n>/)
  assert.match(refused('weekly=90'), /--set <claude\|codex>\.<five-hour\|weekly>=<n>/)
  assert.equal(fs.existsSync(f), false)
  // A file that cannot be read is not written over: what is in it may be the developer's.
  fs.writeFileSync(f, '{oops')
  assert.match(refused('claude.weekly=95'), /limits\.json cannot be read.*left as it is/)
  assert.equal(fs.readFileSync(f, 'utf8'), '{oops')
})

// ---------- the per-call reserves (#66) ----------
test('--set: a reserve is written as reserve or weeklyReserve, 0 to 100, kept beside the limits, and =default takes it away', () => {
  const f = where()
  const a = setLimit(f, 'codex.reserve=10')
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { codex: { reserve: 10 } })
  assert.equal(a.ok && a.line, 'Codex reserves: five-hour 10 (limits.json), weekly 3 (default)')
  assert.ok(setLimit(f, 'codex.weekly-reserve=0').ok, '0 holds no points back and is allowed')
  assert.ok(setLimit(f, 'codex.five-hour=80').ok)
  assert.ok(setLimit(f, 'claude.reserve=100').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { codex: { reserve: 10, weeklyReserve: 0, fiveHourMax: 80 }, claude: { reserve: 100 } })
  const got = readLimits(f)
  assert.deepEqual(got.codex.budget, { ...BUDGETS.codex, reserve: 10, weeklyReserve: 0, fiveHourMax: 80 })
  assert.deepEqual(got.codex.from, { fiveHourMax: 'limits.json', weeklyMax: 'default', reserve: 'limits.json', weeklyReserve: 'limits.json' })
  assert.deepEqual(got.claude.from, { ...DEFAULT, reserve: 'limits.json' })
  assert.deepEqual(got.problems, [])
  const back = setLimit(f, 'codex.reserve=default')
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { codex: { weeklyReserve: 0, fiveHourMax: 80 }, claude: { reserve: 100 } })
  assert.equal(back.ok && back.line, 'Codex reserves: five-hour 20 (default), weekly 0 (limits.json)')
  assert.ok(setLimit(f, 'codex.weekly-reserve=default').ok)
  assert.ok(setLimit(f, 'codex.five-hour=default').ok)
  assert.ok(setLimit(f, 'claude.reserve=default').ok)
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), {})
})

test('--set: a bad reserve is refused by name and nothing is written; a limit still cannot be 0', () => {
  const f = where()
  const refused = (spec: string): string => {
    const r = setLimit(f, spec)
    assert.equal(r.ok, false, spec)
    return r.ok ? '' : r.error
  }
  for (const bad of ['101', '-1', '9.5', 'lots', '', '00', '05']) assert.match(refused(`codex.reserve=${bad}`), /is not a reserve: a whole number from 0 to 100, or default/, bad)
  assert.match(refused('codex.weekly-reserve=150'), /"150" is not a reserve/)
  assert.match(refused('codex.reserves=5'), /"reserves" is not a window: five-hour or weekly, or a reserve: reserve or weekly-reserve/)
  assert.match(refused('codex.weekly=0'), /"0" is not a limit/)
  assert.equal(fs.existsSync(f), false)
})

test('limits.json: a reserve that is not a whole number from 0 to 100 is left at its default and said; 0 is read', () => {
  const f = where()
  fs.writeFileSync(f, JSON.stringify({ claude: { reserve: 101, weeklyReserve: -1 }, codex: { reserve: 2.5, weeklyReserve: '3' } }))
  const bad = readLimits(f)
  assert.deepEqual([bad.claude.budget, bad.codex.budget], [BUDGETS.claude, BUDGETS.codex])
  assert.deepEqual([bad.claude.from, bad.codex.from], [DEFAULT, DEFAULT])
  assert.equal(bad.problems.length, 4)
  assert.match(bad.problems.join('\n'), /claude\.reserve is 101: a reserve is a whole number from 0 to 100; the default stays/)
  fs.writeFileSync(f, JSON.stringify({ codex: { reserve: 0, weeklyReserve: 100, bogus: 1 } }))
  const ok = readLimits(f)
  assert.deepEqual([ok.codex.budget.reserve, ok.codex.budget.weeklyReserve], [0, 100])
  assert.equal(ok.problems.length, 1)
  assert.match(ok.problems[0] as string, /codex\.bogus is not a limit or reserve/)
})

test("a run's seat map beats limits.json for a reserve, and says so", () => {
  const f = where()
  fs.writeFileSync(f, JSON.stringify({ codex: { reserve: 10, weeklyReserve: 2 } }))
  const forced = inForce(readLimits(f).codex, { reserve: 5 })
  assert.deepEqual([forced.budget.reserve, forced.budget.weeklyReserve], [5, 2])
  assert.deepEqual(forced.from, { ...DEFAULT, reserve: 'seat map', weeklyReserve: 'limits.json' })
  assert.deepEqual(inForce(readLimits(f).codex, { reserve: 0 }).budget.reserve, 0)
})

test("precedence: the default, then limits.json, then the run's seat map", () => {
  const f = where()
  fs.writeFileSync(f, JSON.stringify({ claude: { weeklyMax: 95, fiveHourMax: 80 } }))
  const file = readLimits(f).claude
  const forced = inForce(file, { weeklyMax: 60, reserve: 5, fallback: { seat: 'claude' }, maxAgeHours: 'x' })
  assert.deepEqual(forced.budget, { ...BUDGETS.claude, fiveHourMax: 80, weeklyMax: 60, reserve: 5 })
  assert.deepEqual(forced.from, { ...DEFAULT, fiveHourMax: 'limits.json', weeklyMax: 'seat map', reserve: 'seat map' })
  assert.deepEqual(inForce(file, undefined), file)
  assert.deepEqual(inForce(readLimits(where()).codex, { fiveHourMax: 50 }).from, { ...DEFAULT, fiveHourMax: 'seat map' })
})

test("Codex's own room check takes the same figures as its budget, and a refusal names the fix", () => {
  const read = readLimits(where())
  assert.equal(read.codex.budget.fiveHourMax, ROOM_DEFAULTS.fiveHourMax)
  assert.equal(read.codex.budget.weeklyMax, ROOM_DEFAULTS.weeklyMax)
  const refused = codexRoom(limits(NOW, 91, 10), NOW, { fiveHourMax: 90, weeklyMax: 90, maxAgeHours: 6 }, { vendor: 'codex', from: read.codex.from })
  assert.equal(refused.ok, false)
  assert.equal(refused.plain, "Codex's five-hour window is at 91 percent, over 90")
  assert.equal(refused.fix, '(limit 90, from the default; to change it: npm run engine -- room --set codex.five-hour=92)')
  assert.equal(refused.why, `${refused.plain} ${refused.fix}`)
  assert.equal(codexRoom(limits(NOW, 91, 10), NOW).fix, undefined, 'no fix without the origin of the figures')
})

test('a refusal a reserve causes names the reserve, where it came from, and the largest figure that lets the call past', () => {
  const why = (a: ReturnType<typeof admit>): string => ('why' in a ? a.why : 'ADMITTED')
  const here = (from: Partial<Record<'reserve' | 'weeklyReserve', 'default' | 'limits.json' | 'seat map'>> = {}) => ({ vendor: 'codex' as const, from: { ...DEFAULT, ...from } })
  // The 12-17 case: five-hour at 81, a call allowed 20. 100 - 81 = 19 is the most that lets it past.
  const asked = admit('Codex', limits(NOW, 81, 10), 0, NOW, BUDGETS.codex, here())
  assert.equal(why(asked), "Codex's five-hour window is at 81 percent, and a call is allowed 20 points (reserve 20, from the default; to change it: npm run engine -- room --set codex.reserve=19)")
  assert.match(why(admit('Codex', limits(NOW, 81, 10), 0, NOW, { ...BUDGETS.codex, reserve: 20 }, here({ reserve: 'limits.json' }))), /\(reserve 20, from limits\.json; to change it: npm run engine -- room --set codex\.reserve=19\)$/)
  // The weekly one, and a fractional figure rounds down.
  assert.match(why(admit('Codex', limits(NOW, 10, 98.5), 0, NOW, { ...BUDGETS.codex, weeklyMax: 100 }, here())), /^Codex's weekly window is at 98\.5 percent, and a call is allowed 3 points \(reserve 3, from the default; to change it: npm run engine -- room --set codex\.weekly-reserve=1\)$/)
  // At the top of the window the answer is 0, not a negative figure.
  assert.match(why(admit('Codex', limits(NOW, 100, 10), 0, NOW, { ...BUDGETS.codex, fiveHourMax: 100 }, here())), /room --set codex\.reserve=0\)$/)
  // With calls out, the figure leaves room for each of them: 100 - 61 = 39, over 2 calls is 19.
  const crowded = admit('Codex', limits(NOW, 61, 10), 1, NOW, BUDGETS.codex, here())
  assert.equal(why(crowded), "Codex's five-hour window is at 61 percent with 1 call(s) out, each allowed 20 points (reserve 20, from the default; to change it: npm run engine -- room --set codex.reserve=19)")
  assert.equal(crowded.ok === false && crowded.until, null)
  // A seat map's reserve is the run's own: no command.
  assert.match(why(admit('Codex', limits(NOW, 81, 10), 0, NOW, BUDGETS.codex, here({ reserve: 'seat map' }))), /\(reserve 20, from the run's seat map; change it there\)$/)
  // Without an origin there is no fix, and a limit refusal is as it was.
  assert.equal(why(admit('Codex', limits(NOW, 81, 10), 0, NOW, BUDGETS.codex)), "Codex's five-hour window is at 81 percent, and a call is allowed 20 points")
  assert.equal(why(admit('Codex', limits(NOW, 91, 10), 0, NOW, BUDGETS.codex, here())), "Codex's five-hour window is at 91 percent, over 90 (limit 90, from the default; to change it: npm run engine -- room --set codex.five-hour=92)")
})

test('lowering the reserve to the figure the refusal named lets the call through, and one more does not', () => {
  const f = where()
  const at = limits(NOW, 81, 10)
  const read = () => inForce(readLimits(f).codex, undefined)
  const refused = admit('Codex', at, 0, NOW, read().budget, { vendor: 'codex', from: read().from })
  assert.equal(refused.ok, false)
  const fix = refused.ok === false ? /room --set (\S+)=(\d+)\)/.exec(refused.fix) : null
  assert.deepEqual(fix?.slice(1), ['codex.reserve', '19'])
  assert.ok(setLimit(f, `${fix?.[1]}=${fix?.[2]}`).ok)
  assert.equal(admit('Codex', at, 0, NOW, read().budget, { vendor: 'codex', from: read().from }).ok, true)
  assert.equal(admit('Codex', at, 1, NOW, read().budget).ok, false, 'a call already out takes its share too')
  assert.ok(setLimit(f, 'codex.reserve=20').ok)
  assert.equal(admit('Codex', at, 0, NOW, read().budget).ok, false)
  assert.ok(setLimit(f, 'codex.reserve=0').ok)
  assert.equal(admit('Codex', limits(NOW, 90, 10), 5, NOW, read().budget).ok, true, 'a reserve of 0 holds nothing back, whatever is out')
  assert.ok(setLimit(f, 'codex.reserve=default').ok)
  assert.equal(admit('Codex', at, 0, NOW, read().budget).ok, false, 'the default is back')
})

// ---------- the room command ----------
// Runs `room` with the data folder and Codex's home pointed at throwaway folders.
async function inRoom<T>(data: string, fn: (lines: string[]) => Promise<T>): Promise<T> {
  const lines: string[] = []
  const was = [process.env.CENTIMANUS_DATA, process.env.CODEX_HOME]
  process.env.CENTIMANUS_DATA = data
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  Object.assign(seams, { cli: (seat: string) => `/bin/${seat}`, signIn: signedIn, say: (l: string) => lines.push(l) })
  try {
    return await fn(lines)
  } finally {
    for (const [i, k] of ['CENTIMANUS_DATA', 'CODEX_HOME'].entries()) {
      if (was[i] === undefined) delete process.env[k]
      else process.env[k] = was[i] as string
    }
    delete seams.say
    delete seams.cli
    delete seams.signIn
  }
}

// signin-status.mjs: claude.txt and codex-empty.txt.
test('room sign-in: with a Windows user token a signed-out Claude is signed in, and the value is read once and said nowhere', async () => {
  await inRoom(tmp('engine-data-'), async lines => {
    let reads = 0
    const queries: unknown[] = []
    seams.signIn = {
      platform: 'win32', env: { SystemRoot: 'C:\\Windows' },
      query: (bin, args, options) => {
        queries.push([bin, args, options.shell, options.stdio])
        if (options.stdio === 'ignore') return { status: 0 }
        reads++
        return { status: 0, stdout: 'HKEY_CURRENT_USER\\Environment\r\n    CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    private-token-value\r\n' }
      },
      proc: async () => ({ started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: 'Not logged in\n' }),
    }
    assert.equal(await roomCommand([]), 0)
    assert.match(lines[0]!, /^Claude: .*; signed in with the token set for your user; one more call may start$/)
    assert.match(lines[2]!, /^Codex: .*signed out.*codex login/)
    assert.doesNotMatch(lines[2]!, /token|terminal/)
    assert.doesNotMatch(lines.join('\n'), /private-token-value/)
    assert.equal(reads, 1)
    const asked = ['C:\\Windows\\System32\\reg.exe', ['query', 'HKCU\\Environment', '/v', 'CLAUDE_CODE_OAUTH_TOKEN'], false]
    assert.deepEqual(queries, [[...asked, 'ignore'], [...asked, ['ignore', 'pipe', 'ignore']]], 'whether it is there first, by the exit status alone')
  })
})

// The form of reg.exe's answer was seen on another name, 12-30-26 (`reg query HKCU\\Environment /v TEMP`).
test("reading the user's token: one fixed command, the value only from an answer of the known form, and a fixed sentence for anything else", () => {
  const secret = 'never-show-this-7f3a'
  const asked: unknown[] = []
  const read = (answer: () => { status: number | null; stdout?: unknown }, over: Partial<SignInOptions> = {}) => readUserToken({
    platform: 'win32', env: { SystemRoot: 'C:\\Windows', PATH: 'x' }, proc: signedIn.proc, query: (...a) => (asked.push(a), answer()), ...over,
  })
  const reg = (line: string) => () => ({ status: 0, stdout: `\r\nHKEY_CURRENT_USER\\Environment\r\n    ${line}\r\n\r\n` })
  assert.deepEqual(read(reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ${secret}`)), { token: secret })
  assert.deepEqual(asked, [['C:\\Windows\\System32\\reg.exe', ['query', 'HKCU\\Environment', '/v', 'CLAUDE_CODE_OAUTH_TOKEN'], { shell: false, windowsHide: true, timeout: 2000, env: { SystemRoot: 'C:\\Windows' }, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }]])
  assert.deepEqual(read(reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_EXPAND_SZ    ${secret}`)), { token: secret })
  const other = "!#$&'()*+,-./09:;<=>?@AZ[]^_`az{|}~"
  assert.deepEqual(read(reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ${other}`)), { token: other })
  const lost = (how: string) => ({ lost: `the Claude token set for your user ${how}, so the call was not started. Set it again (claude setup-token makes one) or run claude auth login, then go again` })
  assert.deepEqual(read(() => ({ status: 1, stdout: secret })), lost('is gone'))
  assert.deepEqual(read(reg('CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ')), lost('is empty'))
  assert.deepEqual(read(reg('CLAUDE_CODE_OAUTH_TOKEN    REG_SZ')), lost('is empty'))
  for (const odd of [
    reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ${secret}\r\nand-more`), reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ${secret} and more`), reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_BINARY    ${secret}`),
    reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_EXPAND_SZ    %${secret}%`), reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ${secret}\0`), reg(`ANOTHER_NAME    REG_SZ    ${secret}`),
    // JSON writes these two another way, so the value would not be found in what a seat prints.
    reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ab"${secret}`), reg(`CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ab\\${secret}`),
    () => ({ status: 0, stdout: secret }), () => ({ status: 0 }), () => ({ status: null, stdout: secret }), () => { throw new Error(secret) },
  ]) assert.deepEqual(read(odd), lost('could not be read'))
  asked.length = 0
  assert.deepEqual(read(reg(''), { platform: 'linux' }), lost('could not be read'))
  assert.deepEqual(asked, [], 'nothing is asked outside Windows')
})

// Node sets NODE_TEST_CONTEXT for what `node --test` starts. A count stands in for the start of any
// process, so nothing real is asked here with the rule or without it.
test("reading the user's token: a test that gives no stand-in starts nothing, and is answered as if there were none", { skip: process.platform !== 'win32' }, () => {
  const [spawnSync, context] = [childProcess.spawnSync, process.env.NODE_TEST_CONTEXT]
  let starts = 0
  childProcess.spawnSync = (() => (starts++, { status: 1 })) as unknown as typeof spawnSync
  syncBuiltinESMExports()
  try {
    process.env.NODE_TEST_CONTEXT = 'child-v8'
    assert.match(JSON.stringify(readUserToken()), /could not be read/)
    assert.equal(starts, 0)
    delete process.env.NODE_TEST_CONTEXT
    assert.match(JSON.stringify(readUserToken()), /is gone/)
    assert.equal(starts, 1, 'outside a test it is asked, and the count sees it')
  } finally {
    if (context === undefined) delete process.env.NODE_TEST_CONTEXT
    else process.env.NODE_TEST_CONTEXT = context
    childProcess.spawnSync = spawnSync
    syncBuiltinESMExports()
  }
})

// signin-status.mjs: claude.txt, codex.txt and codex-empty.txt, plus a failed check.
test('room sign-in: each vendor reports its own status without exposing diagnostics', async () => {
  await inRoom(tmp('engine-data-'), async lines => {
    seams.signIn = { env: {}, proc: async (bin, ...rest) => bin === '/bin/claude'
      ? { started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: '' }
      : signedIn.proc(bin, ...rest) }
    assert.equal(await roomCommand([]), 0)
    assert.match(lines[0]!, /^Claude: .*signed out.*claude auth login/)
    assert.doesNotMatch(lines[0]!, /may start/)
    assert.match(lines[2]!, /^Codex: .*signed in/)
    lines.length = 0
    seams.signIn = { env: {}, proc: async bin => ({
      started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: bin === '/bin/codex' ? 'Not logged in\n' : 'private diagnostic',
    }) }
    assert.equal(await roomCommand([]), 0)
    assert.match(lines[0]!, /^Claude: .*sign-in not known/)
    assert.doesNotMatch(lines.join('\n'), /private diagnostic|may start/)
    assert.match(lines[2]!, /^Codex: .*signed out.*codex login/)
  })
})

test("room: each vendor's limits with where they come from, the file, and how to change one", async () => {
  const text = await inRoom(tmp('engine-data-'), async (lines) => {
    assert.equal(await roomCommand([]), 0)
    return lines.join('\n')
  })
  assert.match(text, /^Claude: nothing known of its windows yet/m)
  assert.match(text, /^  limits: five-hour 90 \(default\), weekly 90 \(default\); reserves: five-hour 3 \(default\), weekly 1 \(default\)$/m)
  assert.match(text, /^  limits: five-hour 90 \(default\), weekly 90 \(default\); reserves: five-hour 20 \(default\), weekly 3 \(default\)$/m)
  assert.match(text, /^Codex: /m)
  assert.match(text, /limits file: .*limits\.json \(not made yet: the defaults are in force\)/)
  assert.match(text, /to change one: npm run engine -- room --set <claude\|codex>\.<five-hour\|weekly>=<n>/)
  assert.match(text, /to change a reserve .*: npm run engine -- room --set <claude\|codex>\.<reserve\|weekly-reserve>=<n>/)
})

test('room --set: writes limits.json in the data folder, prints the new line, and the next room shows the source', async () => {
  const data = tmp('engine-data-')
  await inRoom(data, async (lines) => {
    assert.equal(await roomCommand(['--set', 'claude.weekly=95']), 0)
    assert.deepEqual(lines, ['Claude limits: five-hour 90 (default), weekly 95 (limits.json)', `written to ${path.join(data, 'limits.json')}`])
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'limits.json'), 'utf8')), { claude: { weeklyMax: 95 } })
    lines.length = 0
    await assert.rejects(roomCommand(['--set', 'claude.weekly=lots']), /"lots" is not a limit/)
    await assert.rejects(roomCommand(['--set']), /--set needs/)
    await assert.rejects(roomCommand(['--nope']), /unknown option --nope/)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'limits.json'), 'utf8')), { claude: { weeklyMax: 95 } }, 'a refused set writes nothing')
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    assert.match(lines.join('\n'), /^  limits: five-hour 90 \(default\), weekly 95 \(limits\.json\); reserves: /m)
    assert.match(lines.join('\n'), /limits file: .*limits\.json$/m)
    // A damaged file is said once, and the defaults stand.
    fs.writeFileSync(path.join(data, 'limits.json'), '{')
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    assert.equal(lines.filter((l) => /limits\.json cannot be read/.test(l)).length, 1)
    assert.match(lines.join('\n'), /^  limits: five-hour 90 \(default\), weekly 90 \(default\); reserves: /m)
  })
})

test('room --set: writes a reserve, and the next room shows its figure and source', async () => {
  const data = tmp('engine-data-')
  await inRoom(data, async (lines) => {
    assert.equal(await roomCommand(['--set', 'codex.reserve=10']), 0)
    assert.deepEqual(lines, ['Codex reserves: five-hour 10 (limits.json), weekly 3 (default)', `written to ${path.join(data, 'limits.json')}`])
    assert.equal(await roomCommand(['--set=claude.weekly-reserve=0']), 0)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'limits.json'), 'utf8')), { codex: { reserve: 10 }, claude: { weeklyReserve: 0 } })
    await assert.rejects(roomCommand(['--set', 'codex.reserve=101']), /"101" is not a reserve/)
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    const text = lines.join('\n')
    assert.match(text, /^  limits: .*; reserves: five-hour 3 \(default\), weekly 0 \(limits\.json\)$/m)
    assert.match(text, /^  limits: .*; reserves: five-hour 10 \(limits\.json\), weekly 3 \(default\)$/m)
  })
})

test('room: says which data folder it is using and why, on one line', async () => {
  const data = tmp('engine-data-')
  await inRoom(data, async (lines) => {
    assert.equal(await roomCommand([]), 0)
    assert.deepEqual(lines.filter((l) => l.startsWith('data folder:')), [`data folder: ${data} (set by CENTIMANUS_DATA)`])
    // Without CENTIMANUS_DATA it is the folder dataFolder() finds, named for its reason.
    delete process.env.CENTIMANUS_DATA
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    const found = dataFolder()
    const why = found.why === 'main checkout' ? "the main checkout's, shared by its worktrees" : "this checkout's own"
    assert.deepEqual(lines.filter((l) => l.startsWith('data folder:')), [`data folder: ${found.dir} (${why})`])
  })
})

// ---------- room --json ----------
test("room --json: the conversations' own figures stand beside the runs', with what a hold would say by both", async () => {
  const now = Date.now(), f = noLimits(), data = tmp('engine-data-')
  const of = (runs: Limits | null, own: Limits | null, out = 0, state: SignIn = 'signed in') => vendorRoom('claude', 'Claude', runs, out, now, f.claude, state, own)
  const runs = limits(now, 10, 20), mine = limits(now, 30, 40, 90 * 60_000, 5 * HOUR)
  const both = of(runs, mine)
  assert.deepEqual([both.windows.fiveHour.usedPercent, both.windows.weekly.usedPercent, both.ageMinutes, both.mayStart], [10, 20, 1, { ok: true, refusal: null }])
  assert.deepEqual(both.conversations, {
    windows: { fiveHour: { usedPercent: 30, resetsAt: mine.windows[0]?.resetsAt }, weekly: { usedPercent: 40, resetsAt: mine.windows[1]?.resetsAt } },
    figuresAt: mine.at, ageMinutes: 90, old: oldFigures(mine, now, 60), mayStart: { ok: true, refusal: null },
  })
  assert.match(both.conversations?.old ?? '', /90 minutes old/)
  const none = { usedPercent: null, resetsAt: null }
  assert.deepEqual(of(runs, null).conversations, { windows: { fiveHour: none, weekly: none }, figuresAt: null, ageMinutes: null, old: oldFigures(null, now, 60), mayStart: { ok: true, refusal: null } })
  assert.equal(vendorRoom('codex', 'Codex', runs, 0, now, f.codex, 'signed in').conversations, null)
  assert.equal(of(runs, mine, 0, 'signed out').conversations?.mayStart.ok, true, 'the sign-in of the runs says nothing of theirs')

  // `mayStart` stays that of the runs, and the one beside it is the hold's own word.
  for (const [r, m, out, runsMay] of [[limits(now, 10, 95), limits(now, 1, 1), 0, false], [runs, limits(now, 95, 1), 0, true], [null, limits(now, 89, 1), 5, true], [limits(now, 89, 1), null, 5, false]] as const) {
    const room = of(r, m, out), may = room.conversations?.mayStart
    assert.deepEqual([room.mayStart.ok, may?.ok], [runsMay, false])
    const at = tmp('engine-data-')
    for (let n = 0; n < out; n++) markOut(at, 'claude', 'en_a', n, now)
    const held = await holdOne({ vendor: 'claude', data: at, limits: r, own: m, signal: new AbortController().signal, now: () => now, settle: async () => {} })
    assert.ok(held && !held.answer.ok && may?.refusal)
    assert.equal(may.refusal, `${held.answer.plain}${held.answer.until ? `, until ${new Date(held.answer.until).toISOString()}` : ''} ${held.answer.fix}`)
  }

  // The command reads each from its own file.
  keepClaudeLimits(data, runs)
  keepClaudeLimits(data, mine, 'conversations')
  await inRoom(data, async (lines) => {
    assert.equal(await roomCommand(['--json']), 0)
    const { claude, codex } = JSON.parse(lines[0] as string).vendors
    assert.deepEqual([claude.windows.fiveHour.usedPercent, claude.conversations.windows.fiveHour.usedPercent, claude.conversations.ageMinutes, codex.conversations], [10, 30, 90, null])
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    assert.match(lines.join('\n'), /^Claude: five-hour 10 percent, weekly 20 percent/m)
  })
})

test('room --json: one object with both vendors, their sign-in, windows, limits, reserves, calls out, and the folder and file', async () => {
  const data = tmp('engine-data-')
  const now = Date.now()
  const stamp = (ms: number) => new Date(ms).toISOString()
  const out = await inRoom(data, async (lines) => {
    const day = path.join(process.env.CODEX_HOME as string, 'sessions', '2026', '12', '17')
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), `${line(stamp(now - 5 * 60_000), 40, 60, secs(now + 2 * HOUR), secs(now + 48 * HOUR))}\n`)
    assert.equal(await roomCommand(['--set', 'codex.weekly=70']), 0)
    lines.length = 0
    seams.signIn = { env: {}, proc: async (bin, ...rest) => bin === '/bin/claude' ? { started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: '' } : signedIn.proc(bin, ...rest) }
    assert.equal(await roomCommand(['--json']), 0)
    assert.equal(lines.length, 1, 'one object, nothing else')
    return JSON.parse(lines[0] as string)
  })
  assert.deepEqual(Object.keys(out.vendors), ['claude', 'codex'])
  const { claude, codex } = out.vendors
  assert.deepEqual(claude.signIn, { state: 'signed out', step: 'run claude auth login in a terminal' })
  assert.deepEqual(claude.windows, { fiveHour: { usedPercent: null, resetsAt: null }, weekly: { usedPercent: null, resetsAt: null } })
  assert.equal(claude.ageMinutes, null)
  assert.deepEqual(claude.mayStart, { ok: false, refusal: 'Claude is signed out: run claude auth login in a terminal' })
  assert.deepEqual(codex.signIn, { state: 'signed in', step: null })
  assert.deepEqual(codex.windows, { fiveHour: { usedPercent: 40, resetsAt: secs(now + 2 * HOUR) * 1000 }, weekly: { usedPercent: 60, resetsAt: secs(now + 48 * HOUR) * 1000 } })
  assert.ok(codex.ageMinutes >= 5 && codex.ageMinutes <= 6)
  assert.deepEqual(codex.limits, { fiveHour: { value: 90, source: 'default' }, weekly: { value: 70, source: 'limits.json' } })
  assert.deepEqual(codex.reserves, { fiveHour: { value: 20, source: 'default' }, weekly: { value: 3, source: 'default' } })
  assert.equal(codex.callsOut, 0)
  assert.deepEqual(codex.mayStart, { ok: true, refusal: null })
  assert.deepEqual(out.dataFolder, { dir: data, why: 'CENTIMANUS_DATA' })
  assert.deepEqual(out.limitsFile, { path: path.join(data, 'limits.json'), exists: true })
  assert.deepEqual(out.problems, [])
})

test('room --json: a refusal is the sentence room gives, and a damaged limits file is a problem, not an error', async () => {
  const data = tmp('engine-data-')
  const now = Date.now()
  const out = await inRoom(data, async (lines) => {
    const day = path.join(process.env.CODEX_HOME as string, 'sessions', '2026', '12', '17')
    fs.mkdirSync(day, { recursive: true })
    fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), `${line(new Date(now - 60_000).toISOString(), 95, 10, secs(now + 2 * HOUR), secs(now + 48 * HOUR))}\n`)
    fs.writeFileSync(path.join(data, 'limits.json'), '{')
    assert.equal(await roomCommand(['--json']), 0)
    const json = JSON.parse(lines[0] as string)
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    return { json, text: lines.join('\n') }
  })
  const { codex } = out.json.vendors
  assert.equal(codex.mayStart.ok, false)
  assert.match(codex.mayStart.refusal, /^Codex's five-hour window is at 95 percent, over 90, until .*to change it: npm run engine -- room --set codex\.five-hour=96\)$/)
  assert.ok(out.text.includes(codex.mayStart.refusal), 'the same sentence the text form says')
  assert.equal(out.json.problems.length, 1)
  assert.match(out.json.problems[0], /limits\.json cannot be read/)
  assert.equal(out.json.limitsFile.exists, true)
})

test('room --json: a user token needs no step, a sign-in that could not be checked gives its plain step, and no CLI text or token leaks', async () => {
  await inRoom(tmp('engine-data-'), async (lines) => {
    seams.signIn = {
      platform: 'win32', env: { SystemRoot: 'C:\Windows' },
      query: () => ({ status: 0, stdout: 'HKEY_CURRENT_USER\\Environment\r\n    CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    private-token-value\r\n' }),
      proc: async (bin) => bin === '/bin/claude'
        ? { started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: 'private diagnostic' }
        : { started: true, timedOut: false, ms: 1, code: 7, stdout: 'private diagnostic', stderr: 'private diagnostic' },
    }
    assert.equal(await roomCommand(['--json']), 0)
    const text = lines.join('\n')
    assert.doesNotMatch(text, /private-token-value|private diagnostic/)
    const { claude, codex } = JSON.parse(text).vendors
    assert.deepEqual(claude.signIn, { state: 'signed in with user token', step: null })
    assert.deepEqual(claude.mayStart, { ok: true, refusal: null })
    assert.equal(codex.signIn.state, 'failed')
    assert.equal(codex.signIn.step, 'the sign-in check did not answer; run codex login status in a terminal to see')
    assert.equal(codex.mayStart.ok, false)
    assert.match(codex.mayStart.refusal, /^Codex's sign-in is not known: /)
  })
})

test('room --json: is read only and does not mix with --set; the text form is not changed by it', async () => {
  const data = tmp('engine-data-')
  await inRoom(data, async (lines) => {
    await assert.rejects(roomCommand(['--json', '--set', 'claude.weekly=95']), /--json and --set are not given together/)
    assert.equal(fs.existsSync(path.join(data, 'limits.json')), false)
    assert.equal(await roomCommand(['--json']), 0)
    assert.equal(fs.existsSync(path.join(data, 'limits.json')), false, 'reading the room writes nothing')
    lines.length = 0
    assert.equal(await roomCommand([]), 0)
    assert.match(lines[0] as string, /^Claude: nothing known of its windows yet; 0 call\(s\) out; signed in; one more call may start$/)
  })
})
