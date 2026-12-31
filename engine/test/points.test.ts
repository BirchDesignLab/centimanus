// What each call took of its vendor's windows, and what a run used on each vendor (#91): the steps
// between readings, resets, calls at once, Codex's live read after each call, and the run's end.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { keepClaudeLimits } from '../src/budget.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { Meter, stepOf, usedLine, windowStep } from '../src/points.ts'
import type { Guard } from '../src/preflight.ts'
import { run } from '../src/runtime.ts'
import type { RunEnd, RunSpec } from '../src/runtime.ts'
import { readCodexLiveAsync } from '../src/seats/codexlive.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { Limits } from '../src/seats/room.ts'
import { FIXTURES, fixture, guard, repo } from './helpers.ts'
import type { Repo } from './helpers.ts'

const HOUR = 3_600_000
const T0 = Date.now()
const FIVE_RESET = T0 + 2 * HOUR
const WEEK_RESET = T0 + 48 * HOUR
// One reading: used percents at a time, both windows' resets fixed unless a test moves them.
const reading = (n: number, fiveHour: number, weekly: number, source: Limits['source'] = 'live', fiveReset = FIVE_RESET): Limits => ({
  at: T0 + n * 1000, source,
  windows: [{ usedPercent: fiveHour, windowMinutes: 300, resetsAt: fiveReset }, { usedPercent: weekly, windowMinutes: 10080, resetsAt: WEEK_RESET }],
})

// ---------- the steps, pure ----------
test('a step is what each window moved; a reset, a fall, or a window not named is null, never a negative', () => {
  assert.deepEqual(stepOf(reading(0, 10, 5), reading(1, 14, 6)), { fiveHour: 4, weekly: 1 })
  assert.deepEqual(stepOf(reading(0, 10.2, 5), reading(1, 10.5, 5)), { fiveHour: 0.3, weekly: 0 }, "Claude's tenths")
  assert.deepEqual(stepOf(reading(0, 80, 5), reading(1, 3, 6, 'live', FIVE_RESET + 5 * HOUR)), { fiveHour: null, weekly: 1 }, 'the reset time moved')
  assert.deepEqual(stepOf(reading(0, 80, 5), reading(1, 70, 6)), { fiveHour: null, weekly: 1 }, 'the used percent fell')
  assert.equal(windowStep({ usedPercent: 10, windowMinutes: 300, resetsAt: T0 }, { usedPercent: 12, windowMinutes: 300, resetsAt: T0 }, T0 + 1), null, 'its reset time passed between the readings')
  assert.equal(windowStep({ usedPercent: 10, windowMinutes: 300, resetsAt: FIVE_RESET }, { usedPercent: 12, windowMinutes: 300, resetsAt: FIVE_RESET + 1000 }, T0), 2, "Codex's reset time moves a second between reads: the same window")
  assert.deepEqual(stepOf(reading(0, 10, 5), { at: T0 + 1000, windows: [{ usedPercent: 12, windowMinutes: 300, resetsAt: FIVE_RESET }] }), { fiveHour: 2, weekly: null })
})

test('a window that the account does not have is not known and is not a reset', () => {
  const weeklyAlone = (n: number, weekly: number): Limits => ({ at: T0 + n * 1000, source: 'live', windows: [{ usedPercent: weekly, windowMinutes: 10080, resetsAt: WEEK_RESET }] })
  const m = new Meter(() => T0)
  m.look('codex', weeklyAlone(0, 11))
  assert.deepEqual(m.finish(m.begin('codex'), { started: true, usage: null }, weeklyAlone(1, 12)), { fiveHour: null, weekly: 1, overlapped: 0 })
  assert.deepEqual(m.totals().codex, { calls: 1, usageUnknown: 1, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, readings: 2, fiveHour: null, weekly: 1, reset: { fiveHour: false, weekly: false } })
})

test("the meter: a call's points are from the reading before it, and a room check's reading counts only while none of the vendor's calls is out", () => {
  const m = new Meter(() => T0)
  m.look('codex', reading(0, 10, 5))
  const a = m.begin('codex')
  const b = m.begin('codex')
  m.look('codex', reading(1, 50, 50)) // taken while two are out: not a reading
  assert.deepEqual(m.finish(a, { started: true, usage: { input: 10, cacheWrite: 0, cacheRead: 100, output: 5 } }, reading(2, 14, 6)), { fiveHour: 4, weekly: 1, overlapped: 1 })
  const c = m.begin('codex') // starts while b is out
  assert.deepEqual(m.finish(b, { started: true, usage: null }, reading(3, 15, 6)), { fiveHour: 1, weekly: 0, overlapped: 2 })
  assert.equal(m.finish(c, { started: true, usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1 } }, null), null, 'no reading at its end: no points')
  m.leave(c)
  const d = m.begin('codex')
  assert.equal(m.finish(d, { started: false, usage: null }, reading(2, 99, 99)), null, 'a reading no newer than the last is not one')
  assert.deepEqual(m.totals(), { codex: { calls: 3, usageUnknown: 1, input: 11, cacheWrite: 0, cacheRead: 100, output: 6, readings: 3, fiveHour: 5, weekly: 1, reset: { fiveHour: false, weekly: false } } })
})

test("only a live Codex reading counts, and Claude's kept figures only while fresh", () => {
  const m = new Meter(() => T0 + 20 * 60_000)
  m.look('codex', reading(0, 10, 5, 'last call'))
  m.look('claude', reading(0, 10, 5, 'last call')) // twenty minutes old
  const a = m.begin('codex')
  const c = m.begin('claude')
  assert.equal(m.finish(a, { started: true, usage: null }, reading(1, 12, 5)), null, 'no reading before it')
  assert.equal(m.finish(c, { started: true, usage: null }, reading(1, 12, 5, undefined)), null)
  const fresh = new Meter(() => T0 + 5 * 60_000)
  fresh.look('claude', reading(0, 10, 5, 'last call'))
  assert.deepEqual(fresh.finish(fresh.begin('claude'), { started: true, usage: null }, reading(1, 12, 5, undefined)), { fiveHour: 2, weekly: 0, overlapped: 0 })
})

test("the run's end line: calls, tokens, and each window's points from the first reading to the last", () => {
  const base = { calls: 3, usageUnknown: 0, input: 12345, cacheWrite: 0, cacheRead: 1234567, output: 2345, readings: 4, fiveHour: 12, weekly: 3, reset: { fiveHour: false, weekly: false } }
  assert.equal(usedLine('codex', base), 'Codex used: 3 calls; fresh in 12,345, cache read 1,234,567, out 2,345; five-hour 12 points, weekly 3 points, first reading to last (4 readings)')
  assert.equal(usedLine('claude', { ...base, calls: 1, cacheWrite: 50, usageUnknown: 1, weekly: 1, reset: { fiveHour: true, weekly: false } }), 'Claude used: 1 call; fresh in 12,345, cache write 50, cache read 1,234,567, out 2,345 (1 call(s) reported none); five-hour 12 points (a reset between readings is left out), weekly 1 point, first reading to last (4 readings)')
  assert.equal(usedLine('codex', { ...base, readings: 1, fiveHour: null, weekly: null }), 'Codex used: 3 calls; fresh in 12,345, cache read 1,234,567, out 2,345; window points not known (1 reading of its windows)')
})

// ---------- a run ----------
type Ran = { end: RunEnd; lines: Line[]; of: (type: string) => Line[]; said: string[] }
let made = 0
async function launch(r: Repo, script: string, labels: string[], seats: Record<string, FakeSeat>, o: Partial<RunSpec> = {}, g: Partial<Guard> = {}): Promise<Ran> {
  const dir = path.join(r.dir, 'sandbox', 'engine', `en_p${++made}`)
  const said: string[] = []
  const end = await run({
    runId: `en_p${made}`, script: fixture(script), args: { ...r.args, labels }, argsFile: null, seats, seatMap: { default: { seat: 'codex', model: 'gpt-x', effort: 'medium' } }, cap: 50, runDir: dir, cwd: r.dir,
    extraDirs: [], timeoutMs: 5000, say: (l) => said.push(l), lookMs: 30, guard: guard(r.data, g), ...o,
  })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  return { end, lines, of: (type) => lines.filter((l) => l.type === type), said }
}
// Codex's windows as the account answers, one reading after another: the check at the start, then the
// read after each call.
function account(seq: Array<[number, number] | [number, number, number]>): { codexLimits: () => Limits; codexLive: () => Promise<Limits | null>; asked: { checks: number; live: number } } {
  let n = 0
  const asked = { checks: 0, live: 0 }
  const next = (): Limits => {
    const s = seq[Math.min(n, seq.length - 1)] as number[]
    n += 1
    return { ...reading(n, s[0] as number, s[1] as number, 'live', s[2] ?? FIVE_RESET), at: Date.now() + n }
  }
  return { asked, codexLimits: () => (asked.checks++, next()), codexLive: async () => (asked.live++, next()) }
}
const ok = (u: FakeReply['usage'] = { input: 100, cacheWrite: 0, cacheRead: 2000, output: 50 }) => (): FakeReply => ({ output: 'ok', usage: u })

test("each Codex call's end carries its windows, read live, and its points; the check before the next call takes that reading instead of reading again", async () => {
  const r = repo()
  const a = account([[10, 5], [14, 6], [20, 6]])
  const got = await launch(r, 'labels.js', ['one'], { claude: fakeSeat('claude', ok()), codex: fakeSeat('codex', ok()) }, {}, a)
  assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok'] })
  const ends = got.of('agent_end')
  assert.equal(ends[0]?.limits && (ends[0].limits as Limits).source, 'live')
  assert.deepEqual((ends[0]?.limits as Limits).windows.map((w) => w.usedPercent), [14, 6])
  assert.deepEqual(ends.map((e) => e.points), [{ fiveHour: 4, weekly: 1, overlapped: 0 }, { fiveHour: 6, weekly: 0, overlapped: 0 }])
  assert.deepEqual(a.asked, { checks: 1, live: 2 }, 'one read at the start, then one after each call: none twice')
  const used = got.of('run_end')[0]?.used
  assert.deepEqual(used, { codex: { calls: 2, usageUnknown: 0, input: 200, cacheWrite: 0, cacheRead: 4000, output: 100, readings: 3, fiveHour: 10, weekly: 1, reset: { fiveHour: false, weekly: false } } })
  assert.ok(got.said.includes('Codex used: 2 calls; fresh in 200, cache read 4,000, out 100; five-hour 10 points, weekly 1 point, first reading to last (3 readings)'), got.said.join('\n'))
})

test('a window that resets between readings gives null for that window, and the run says it left the step out', async () => {
  const r = repo()
  const a = account([[60, 5], [68, 6], [2, 7, FIVE_RESET + 5 * HOUR]])
  const got = await launch(r, 'labels.js', ['one'], { claude: fakeSeat('claude', ok()), codex: fakeSeat('codex', ok()) }, {}, a)
  assert.deepEqual(got.of('agent_end').map((e) => e.points), [{ fiveHour: 8, weekly: 1, overlapped: 0 }, { fiveHour: null, weekly: 1, overlapped: 0 }])
  const used = got.of('run_end')[0]?.used as { codex: { fiveHour: number; weekly: number; reset: unknown } }
  assert.deepEqual([used.codex.fiveHour, used.codex.weekly, used.codex.reset], [8, 2, { fiveHour: true, weekly: false }])
})

test('calls out at the same time each say how many others of the vendor were out with them', async () => {
  const r = repo()
  const a = account([[10, 5], [12, 5], [15, 6], [16, 6]])
  const got = await launch(r, 'fan.js', ['a', 'b', 'c'], { claude: fakeSeat('claude', ok()), codex: fakeSeat('codex', () => ({ output: 'ok', afterMs: 40 })) }, {}, a)
  assert.equal(got.end.how, 'returned')
  assert.deepEqual(got.of('agent_end').map((e) => (e.points as { overlapped: number }).overlapped), [2, 2, 2])
  const sum = got.of('agent_end').reduce((n, e) => n + ((e.points as { fiveHour: number }).fiveHour ?? 0), 0)
  assert.equal(sum, 6, "the calls' points add up to what the window moved over them")
})

test('a read after a call that fails, throws or is not back in time records nothing, and the call is ended all the same', async () => {
  const r = repo()
  for (const codexLive of [async () => null, async () => { throw new Error('no codex') }]) {
    const got = await launch(r, 'labels.js', ['one'], { claude: fakeSeat('claude', ok()), codex: fakeSeat('codex', ok()) }, {}, { codexLimits: account([[10, 5]]).codexLimits, codexLive })
    assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok'] })
    assert.ok(got.of('agent_end').every((e) => e.limits === undefined && e.points === undefined))
    assert.match(got.said.find((l) => l.startsWith('Codex used')) ?? '', /^Codex used: 2 calls; .*; window points not known \(1 reading of its windows\)$/)
  }
  // A call that never started reads nothing.
  let live = 0
  const never = await launch(r, 'labels.js', ['one'], { claude: fakeSeat('claude', ok()), codex: fakeSeat('codex', () => ({ unstarted: true })) }, {}, { codexLimits: account([[10, 5]]).codexLimits, codexLive: async () => (live++, null) })
  assert.equal(never.end.how, 'returned')
  assert.equal(live, 0)
})

test("a Codex call whose own rollout gave its windows needs no live read after it: its points and its context are from the call (#100)", async () => {
  const r = repo()
  const a = account([[10, 5]])
  let n = 0
  // As the Codex seat hands them back from the call's rollout (seats/codex.ts readRollout).
  const codex = fakeSeat('codex', () => ({ output: 'ok', usage: { input: 100, cacheWrite: 0, cacheRead: 2000, output: 50 }, limits: { ...reading(++n, 10 + 3 * n, 5 + n, 'call'), at: Date.now() + 1000 * n }, context: { peak: 220_000, window: 258_400 } }))
  const got = await launch(r, 'labels.js', ['one'], { claude: fakeSeat('claude', ok()), codex }, {}, a)
  assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok'] })
  assert.deepEqual(a.asked, { checks: 1, live: 0 }, 'the read at the start only: none after a call')
  const ends = got.of('agent_end')
  assert.deepEqual(ends.map((e) => (e.limits as Limits).source), ['call', 'call'])
  assert.deepEqual(ends.map((e) => e.points), [{ fiveHour: 3, weekly: 1, overlapped: 0 }, { fiveHour: 3, weekly: 1, overlapped: 0 }])
  assert.deepEqual(ends.map((e) => e.context), [{ peak: 220_000, window: 258_400 }, { peak: 220_000, window: 258_400 }])
  assert.ok(got.said.some((l) => /"one" filled 85 percent of its context window \(220000 of 258400 tokens\): the task is near too big for one seat/.test(l)), got.said.join('\n'))
})

test("a Claude call's points are from its own stream's windows, after a fresh reading kept before it; a run with both vendors says each", async () => {
  const r = repo()
  keepClaudeLimits(r.data, { ...reading(0, 30, 70, undefined), at: Date.now() - 1000 })
  let n = 0
  const claude = fakeSeat('claude', () => ({ output: 'ok', usage: { input: 3, cacheWrite: 40, cacheRead: 500, output: 7 }, limits: { ...reading(++n, 30 + n, 70, undefined), at: Date.now() + n } }))
  const a = account([[10, 5], [13, 5]])
  const got = await launch(r, 'labels.js', ['one'], { claude, codex: fakeSeat('codex', ok()) }, { seatMap: { default: { seat: 'claude' }, rules: { one: { seat: 'codex', model: 'gpt-x', effort: 'medium' } } } }, a)
  assert.equal(got.end.how, 'returned', JSON.stringify(got.of('preflight_failed')))
  const ends = got.of('agent_end')
  assert.deepEqual(ends.map((e) => e.points), [{ fiveHour: 3, weekly: 0, overlapped: 0 }, { fiveHour: 1, weekly: 0, overlapped: 0 }])
  const used = got.of('run_end')[0]?.used as Record<string, { calls: number; fiveHour: number }>
  assert.deepEqual(Object.keys(used).sort(), ['claude', 'codex'])
  assert.deepEqual([used.claude?.calls, used.claude?.fiveHour, used.codex?.calls, used.codex?.fiveHour], [1, 1, 1, 3])
  assert.ok(got.said.some((l) => l.startsWith('Claude used: 1 call; fresh in 3, cache write 40, cache read 500, out 7; five-hour 1 point')), got.said.join('\n'))
})

test('a journal agent_end for a Codex call, as a test shows it', async () => {
  const r = repo()
  const got = await launch(r, 'two-calls.js', [], { claude: fakeSeat('claude', ok()), codex: fakeSeat('codex', ok()) }, {}, account([[40, 12], [43, 13], [45, 13]]))
  const end = { ...got.of('agent_end')[0] } as Record<string, unknown>
  for (const k of ['seq', 't', 'key', 'ms']) delete end[k]
  ;(end.limits as Limits).at = 0
  assert.deepEqual(end, {
    type: 'agent_end', attempt: 1, ok: true, usageKnown: true, usage: { input: 100, cacheWrite: 0, cacheRead: 2000, output: 50 }, costUsd: null, denials: 0, output: 'ok',
    limits: { at: 0, source: 'live', windows: [{ usedPercent: 43, windowMinutes: 300, resetsAt: FIVE_RESET }, { usedPercent: 13, windowMinutes: 10080, resetsAt: WEEK_RESET }] },
    points: { fiveHour: 3, weekly: 1, overlapped: 0 },
  })
})

test('the read after a call speaks to the app server without blocking, and gives nothing when it does not answer in time', async () => {
  const fake = path.join(FIXTURES, 'fake-app-server.mjs')
  const got = await readCodexLiveAsync(process.execPath, 10_000, [fake])
  assert.equal(got?.source, 'live')
  assert.deepEqual(got?.windows.map((w) => w.usedPercent), [50, 8])
  const t0 = Date.now()
  assert.equal(await readCodexLiveAsync(process.execPath, 300, [fake, 'silent']), null)
  assert.ok(Date.now() - t0 < 5000)
})
