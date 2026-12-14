import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { ROOM_DEFAULTS, codexRoom, isUsageWall, limitsIn, readCodexLimits, wallUntil } from '../src/seats/room.ts'
import { limits, tmp } from './helpers.ts'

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
  assert.equal(isUsageWall(REFUSED), true)
  assert.equal(isUsageWall('codex failed: the model refused'), false)
  assert.equal(isUsageWall(undefined), false)
})

test('when to try again: the last reset among the windows the figures show used up, a minute on', () => {
  const short = { usedPercent: 100, windowMinutes: 300, resetsAt: NOW + HOUR }
  const long = { usedPercent: 40, windowMinutes: 10080, resetsAt: NOW + 48 * HOUR }
  assert.equal(wallUntil(REFUSED, { at: NOW, windows: [short, long] }, NOW), NOW + HOUR + 60_000)
  assert.equal(wallUntil(REFUSED, { at: NOW, windows: [short, { ...long, usedPercent: 100 }] }, NOW), NOW + 48 * HOUR + 60_000, 'both used up: the later reset')
})

test('when to try again, with no window shown used up: the time of day the message names, the next such time', () => {
  const noon = new Date(2026, 11, 14, 12, 0, 0).getTime()
  assert.equal(wallUntil(REFUSED, limits(noon, 50, 50), noon), new Date(2026, 11, 14, 14, 20, 0).getTime() + 60_000)
  const evening = new Date(2026, 11, 14, 18, 0, 0).getTime()
  assert.equal(wallUntil(REFUSED, null, evening), new Date(2026, 11, 15, 14, 20, 0).getTime() + 60_000, 'already past today')
  assert.equal(wallUntil('try again at 12:05 AM', null, noon), new Date(2026, 11, 15, 0, 5, 0).getTime() + 60_000)
})

test('when to try again, with neither: the short window\'s reset, or not known', () => {
  assert.equal(wallUntil('usage limit', limits(NOW, 50, 50, 0, HOUR), NOW), NOW + HOUR + 60_000)
  assert.equal(wallUntil('usage limit', null, NOW), null)
})
