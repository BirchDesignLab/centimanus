// The windows are looked at before every paid call: what is known of them, how many calls are out
// across every run, and what a run does when one more may not start.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { callsOut, keepClaudeLimits, markOut, readClaudeLimits, roomDir } from '../src/budget.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import type { Guard } from '../src/preflight.ts'
import { run } from '../src/runtime.ts'
import type { RunEnd, RunSpec, SeatMap } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import { BUDGETS, admit, claudeLimits, roomLine } from '../src/seats/room.ts'
import type { Limits, Window } from '../src/seats/room.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { fixture, guard, limits, repo, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

const NOW = Date.parse('2026-12-14T18:00:00Z')
const HOUR = 3_600_000
const at = (fiveHour: number, weekly: number, resetIn = 2 * HOUR): Limits => limits(NOW, fiveHour, weekly, 0, resetIn)

// ---------- one more call, or not ----------
test('figures that are not known let a call start: they are known once one has run', () => {
  assert.deepEqual(admit('Codex', null, 3, NOW, BUDGETS.codex), { ok: true, fiveHour: null, weekly: null })
})

test('a call starts while the window, with what it is allowed and what every call out is allowed, stays within 100', () => {
  const b = BUDGETS.codex // 20 points a call
  assert.equal(admit('Codex', at(80, 10), 0, NOW, b).ok, true, '80 and 20 is 100')
  assert.equal(admit('Codex', at(60, 10), 1, NOW, b).ok, true)
  assert.equal(admit('Codex', at(20, 10), 3, NOW, b).ok, true, 'four at once only while the window is nearly empty')
  const crowded = admit('Codex', at(61, 10), 1, NOW, b)
  assert.deepEqual([crowded.ok, 'why' in crowded && crowded.why, 'until' in crowded && crowded.until], [false, "Codex's five-hour window is at 61 percent with 1 call(s) out, each allowed 20 points", null], 'it waits for a call to come back, not for the reset')
  const alone = admit('Codex', at(81, 10), 0, NOW, b)
  assert.deepEqual([alone.ok, 'why' in alone && alone.why, 'until' in alone && alone.until], [false, "Codex's five-hour window is at 81 percent, and a call is allowed 20 points", NOW + 2 * HOUR])
})

test('never above the share kept for the developer, in either window, and the weekly one is looked at first', () => {
  const over = admit('Claude', at(91, 50), 0, NOW, BUDGETS.claude)
  assert.deepEqual([over.ok, 'why' in over && over.why], [false, "Claude's five-hour window is at 91 percent, over 90"])
  const week = admit('Claude', at(95, 95), 0, NOW, BUDGETS.claude)
  assert.deepEqual([week.ok, 'why' in week && week.why, 'until' in week && week.until], [false, "Claude's weekly window is at 95 percent, over 90", NOW + 48 * HOUR])
  assert.equal(admit('Claude', at(87, 76), 0, NOW, BUDGETS.claude).ok, true, 'the figures of 12-14-26, and a little more')
  assert.equal(admit('Claude', at(40, 50), 0, NOW, { ...BUDGETS.claude, fiveHourMax: 30 }).ok, false, 'a seat map may keep more')
})

test('a window whose reset time has passed is read as reset', () => {
  assert.deepEqual(admit('Codex', at(100, 10, -1000), 0, NOW, BUDGETS.codex), { ok: true, fiveHour: 0, weekly: 10 })
})

// ---------- Claude's own figures ----------
// A real line from a Claude seat's stream (12-14-26), less its ids.
const EVENT = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1797278400, rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false, unifiedWindows: { five_hour: { utilization: 0.11, resetsAt: 1797278400, status: 'allowed' }, seven_day: { utilization: 0.71, resetsAt: 1797534000, status: 'allowed' } } } }

test("Claude's windows are read from its own stream, and anything else is nothing known", () => {
  assert.deepEqual(claudeLimits(EVENT, NOW), { at: NOW, windows: [{ usedPercent: 11, windowMinutes: 300, resetsAt: 1797278400000 }, { usedPercent: 71, windowMinutes: 10080, resetsAt: 1797534000000 }] })
  assert.equal(claudeLimits({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }, NOW), null)
  assert.equal(claudeLimits(null, NOW), null)
  assert.equal(claudeLimits({ rate_limit_info: { unifiedWindows: { five_hour: { utilization: 'high' } } } }, NOW), null)
})

test('the newest figures heard by any run are the ones kept', () => {
  const data = tmp('engine-data-')
  assert.equal(readClaudeLimits(data), null)
  keepClaudeLimits(data, { at: NOW, windows: [{ usedPercent: 11, windowMinutes: 300, resetsAt: NOW + HOUR }] })
  keepClaudeLimits(data, { at: NOW - 1000, windows: [{ usedPercent: 5, windowMinutes: 300, resetsAt: NOW + HOUR }] })
  assert.equal(readClaudeLimits(data)?.windows[0]?.usedPercent, 11, 'an older figure does not replace a newer one')
  fs.writeFileSync(path.join(roomDir(data), 'claude-limits.json'), 'not json')
  assert.equal(readClaudeLimits(data), null)
})

test("a window of Claude's that cannot be is not known, and the other one counts all the same", () => {
  const at = Math.round(NOW / 1000), H = 3600
  const five = (utilization: unknown, resetsAt: unknown = at + H) => claudeLimits({ rate_limit_info: { unifiedWindows: { five_hour: { utilization, resetsAt }, seven_day: { utilization: 0.5, resetsAt: at + 9 * H } } } }, NOW)?.windows.map((w) => w.usedPercent)
  for (const used of [-5, -0.001, 1e308, Infinity, NaN, null]) assert.deepEqual(five(used), [50], String(used))
  for (const reset of [0, -1, Infinity, NaN, at + 29 * H + 1, 884_541_340_800]) assert.deepEqual(five(0.2, reset), [50], String(reset))
  for (const reset of [1, at - H, at + 5 * H, at + 29 * H]) assert.deepEqual(five(0.2, reset), [20, 50], String(reset))
  assert.deepEqual([five(0), five(1.2)], [[0, 50], [120, 50]])
  const week = (resetsAt: number) => claudeLimits({ rate_limit_info: { unifiedWindows: { seven_day: { utilization: 1, resetsAt } } } }, NOW)
  assert.ok(week(at + 8 * 24 * H))
  assert.equal(week(at + 8 * 24 * H + 1), null)
})

for (const whose of ['runs', 'conversations'] as const) {
  const five = (usedPercent: number, resetsAt = NOW + HOUR): Window => ({ usedPercent, windowMinutes: 300, resetsAt })
  const week = (usedPercent: number, resetsAt = NOW + 48 * HOUR): Window => ({ usedPercent, windowMinutes: 10080, resetsAt })
  const read = (data: string) => readClaudeLimits(data, whose)

  test(`${whose}: a window that a new line does not have is carried on until it resets, with its own age`, () => {
    const data = tmp('engine-data-')
    keepClaudeLimits(data, { at: NOW - 3 * HOUR, windows: [five(30), week(95)] }, whose)
    keepClaudeLimits(data, { at: NOW - HOUR, windows: [five(40)] }, whose)
    keepClaudeLimits(data, { at: NOW, windows: [five(50)] }, whose)
    const had = read(data) as Limits
    assert.deepEqual([had.at, had.windows], [NOW, [five(50), { ...week(95), at: NOW - 3 * HOUR }]])
    assert.equal(admit('Claude', had, 0, NOW, BUDGETS.claude).ok, false, 'known full and not reset is a no')
    assert.match(roomLine('Claude', had, 0, NOW, BUDGETS.claude), /figures 180 min old/, 'as old as the oldest of them')
    keepClaudeLimits(data, { at: NOW + 1, windows: [week(3)] }, whose)
    assert.deepEqual(read(data)?.windows, [week(3), { ...five(50), at: NOW }], 'a new figure takes its place')
    keepClaudeLimits(data, { at: NOW + HOUR, windows: [week(4)] }, whose)
    assert.deepEqual(read(data)?.windows, [week(4)], 'one that has reset is not carried on')
  })

  test(`${whose}: figures from more than five minutes ahead of the clock are not known, and keep no newer ones out`, () => {
    const data = tmp('engine-data-'), now = Date.now(), MIN = 60_000
    const from = (at: number, used: number): Limits => ({ at, windows: [five(used, at + HOUR), week(used, at + HOUR)] })
    keepClaudeLimits(data, from(now + 4 * MIN, 1), whose)
    assert.equal(read(data)?.windows[0]?.usedPercent, 1)
    keepClaudeLimits(data, from(now + 90 * 24 * HOUR, 2), whose)
    assert.equal(read(data), null)
    keepClaudeLimits(data, from(now, 100), whose)
    assert.deepEqual(read(data)?.windows.map((w) => w.usedPercent), [100, 100])
  })

  test(`${whose}: a file with figures that cannot be is not gone by, nor carried on`, () => {
    const data = tmp('engine-data-')
    fs.mkdirSync(roomDir(data), { recursive: true })
    const file = path.join(roomDir(data), whose === 'runs' ? 'claude-limits.json' : 'claude-talk-limits.json')
    for (const windows of [[week(100, 9e15)], [week(-5)], [{ ...week(1), usedPercent: null }], [null], []]) {
      fs.writeFileSync(file, JSON.stringify({ at: NOW - HOUR, windows }))
      assert.equal(read(data), null, JSON.stringify(windows))
    }
    fs.writeFileSync(file, JSON.stringify({ at: NOW - HOUR, windows: [week(100, 9e15)] }))
    keepClaudeLimits(data, { at: NOW, windows: [five(1)] }, whose)
    assert.deepEqual(read(data)?.windows, [five(1)])
  })
}

// ---------- calls out, across runs ----------
test('a call that is out is counted until it is back; one whose process is gone, or too old to be a call, is not', () => {
  const data = tmp('engine-data-')
  assert.equal(callsOut(data, 'codex', NOW), 0)
  const back = markOut(data, 'codex', 'en_a', 1, NOW)
  markOut(data, 'codex', 'en_b', 1, NOW)
  markOut(data, 'claude', 'en_a', 2, NOW)
  assert.deepEqual([callsOut(data, 'codex', NOW), callsOut(data, 'claude', NOW)], [2, 1])
  back()
  back()
  assert.equal(callsOut(data, 'codex', NOW), 1)
  assert.equal(callsOut(data, 'codex', NOW, () => false), 0, 'its run died without taking the mark away')
  assert.equal(callsOut(data, 'codex', NOW + 7 * HOUR), 0)
  fs.writeFileSync(path.join(roomDir(data), 'codex', 'half'), '{')
  assert.equal(callsOut(data, 'codex', NOW), 1)
})

// ---------- a run at the edge of a window ----------
type Reply = (req: SeatRequest, nth: number) => FakeReply
type Ran = { end: RunEnd; lines: Line[]; of: (type: string) => Line[]; logs: string[] }
const ok: Reply = () => ({ output: 'ok' })
const toCodex = (fallback: boolean): SeatMap => ({
  default: { seat: 'claude' }, rules: { 'r*': { seat: 'codex', model: 'gpt-x', effort: 'high' } },
  ...(fallback ? { codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } } : {}),
})
let made = 0
async function launch(r: Repo, labels: string[], seats: Record<string, FakeSeat>, o: Partial<RunSpec> = {}, g: Partial<Guard> = {}): Promise<Ran> {
  const dir = path.join(r.dir, 'sandbox', 'engine', `en_b${++made}`)
  const end = await run({
    runId: `en_b${made}`, script: fixture('labels.js'), args: { ...r.args, labels }, argsFile: null, seats, seatMap: {}, cap: 50, runDir: dir, cwd: r.dir,
    extraDirs: [], timeoutMs: 5000, say: () => {}, lookMs: 30, guard: guard(r.data, g), ...o,
  })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const of = (type: string) => lines.filter((l) => l.type === type)
  return { end, lines, of, logs: of('log').map((l) => String(l.message)) }
}
// Room when the run is checked at its start, then whatever the test says.
const then = (later: () => Limits): (() => Limits) => {
  let asked = 0
  return () => (asked++ === 0 ? limits(Date.now(), 10, 10) : later())
}

test('a call waits while calls out on its vendor leave it no room, and starts when one is back: Codex is never asked meanwhile', async () => {
  const r = repo()
  const codex = fakeSeat('codex', ok)
  // Another run's call is out on Codex, and the window is at 70: two calls of 20 points do not fit.
  const back = markOut(r.data, 'codex', 'en_other', 1, Date.now())
  // It comes back once this run has looked twice and found no room.
  let looks = 0
  const figures = then(() => {
    if (++looks === 3) back()
    return limits(Date.now(), 70, 10)
  })
  const got = await launch(r, ['r1'], { claude: fakeSeat('claude', ok), codex }, { seatMap: toCodex(false) }, { codexLimits: figures })
  assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok'] })
  assert.equal(codex.calls.length, 1)
  assert.ok(got.logs.some((m) => /"r1" waits: Codex's five-hour window is at 70 percent with 1 call\(s\) out, each allowed 20 points \(reserve 20, from the default; to change it: npm run engine -- room --set codex\.reserve=15\)$/.test(m)), got.logs.join('\n'))
  assert.equal(callsOut(r.data, 'codex', Date.now()), 0, 'its own mark is taken away when the call is back')
})

test('a window over its share is waited out when the reset is near: the call is made after it, and is never refused', async () => {
  const r = repo()
  const codex = fakeSeat('codex', ok)
  // The reset is a moment after the run first looks.
  let resets = 0
  const figures = then(() => {
    resets ||= Date.now() + 150
    return { at: Date.now(), windows: [{ usedPercent: 96, windowMinutes: 300, resetsAt: resets }, { usedPercent: 10, windowMinutes: 10080, resetsAt: Date.now() + 48 * HOUR }] }
  })
  const got = await launch(r, ['r1'], { claude: fakeSeat('claude', ok), codex }, { seatMap: toCodex(false) }, { codexLimits: figures })
  assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok'] })
  assert.ok(Date.now() >= resets)
  assert.ok(got.logs.some((m) => /"r1" waits: Codex's five-hour window is at 96 percent, over 90, until /.test(m)))
  assert.equal(got.of('agent_reserved').filter((l) => l.label === 'r1').length, 1, 'one paid attempt, not a refused one and a second')
})

test("a reset further off than the longest wait: Codex's seats go to the fallback when one is named, and the run is ended to be gone on from when none is", async () => {
  const r = repo()
  const far = then(() => limits(Date.now(), 10, 96))
  const codex = fakeSeat('codex', ok)
  const claude = fakeSeat('claude', ok)
  const fell = await launch(r, ['r1', 'r2'], { claude, codex }, { seatMap: toCodex(true) }, { codexLimits: far })
  assert.deepEqual(fell.end, { how: 'returned', result: ['ok', 'ok', 'ok'] })
  assert.equal(codex.calls.length, 0)
  assert.deepEqual(fell.of('agent_reserved').map((l) => [l.label, l.seat]).slice(0, 2), [['r1', 'claude'], ['r2', 'claude']])
  assert.ok(fell.logs.some((m) => /Codex's weekly window is at 96 percent, over 90: Codex's seats go to the fallback \(claude opus\/high\)/.test(m)))

  const none = fakeSeat('codex', ok)
  const ended = await launch(r, ['r1'], { claude: fakeSeat('claude', ok), codex: none }, { seatMap: toCodex(false) }, { codexLimits: then(() => limits(Date.now(), 10, 96)) })
  assert.equal(ended.end.how, 'interrupted')
  assert.match(String((ended.end as { reason?: string }).reason), /Codex's weekly window is at 96 percent, over 90, until .*: nothing more is started\. Go on from this run after that/)
  assert.equal(none.calls.length, 0, 'the wall is never hit')
  assert.equal(ended.of('agent_reserved').length, 0, 'and nothing is written down as paid')
})

test("Claude's windows are kept from each call's own stream, and the next call is held to them; a call that filled its context is said", async () => {
  const r = repo()
  const full: Limits = { at: Date.now(), windows: [{ usedPercent: 12, windowMinutes: 300, resetsAt: Date.now() + 2 * HOUR }, { usedPercent: 95, windowMinutes: 10080, resetsAt: Date.now() + 48 * HOUR }] }
  const claude = fakeSeat('claude', () => ({ output: 'ok', limits: full, context: { peak: 170_000, window: 200_000 } }))
  const got = await launch(r, ['a', 'b'], { claude })
  assert.equal(claude.calls.length, 1, 'the first call ran on figures nobody had yet; the second is not started')
  assert.equal(got.end.how, 'interrupted')
  assert.match(String((got.end as { reason?: string }).reason), /Claude's weekly window is at 95 percent, over 90/)
  assert.deepEqual(readClaudeLimits(r.data), { ...full, source: 'last call' }, 'read back as from the last call (#73)')
  const ended = got.of('agent_end')[0] as Line
  assert.deepEqual([ended.limits, ended.context], [full, { peak: 170_000, window: 200_000 }])
  assert.ok(got.logs.some((m) => /"a" filled 85 percent of its context window \(170000 of 200000 tokens\): the task is near too big for one seat/.test(m)))
})

// ---------- said in one line ----------
test('a vendor\'s windows as one line: where they stand, how old, the calls out, and whether one more may start', () => {
  assert.equal(roomLine('Codex', at(67, 36), 1, NOW + 5 * 60_000, BUDGETS.codex), "Codex: five-hour 67 percent, weekly 36 percent (figures 5 min old; a call is allowed 20 and 3 points, up to 90 and 90); 1 call(s) out; not now: Codex's five-hour window is at 67 percent with 1 call(s) out, each allowed 20 points")
  assert.equal(roomLine('Claude', null, 0, NOW, BUDGETS.claude), 'Claude: nothing known of its windows yet; 0 call(s) out; one more call may start')
  assert.match(roomLine('Claude', at(12, 76), 0, NOW, BUDGETS.claude), /^Claude: five-hour 12 percent, weekly 76 percent .*; 0 call\(s\) out; one more call may start$/)
})

// ---------- a call that failed, and what it left ----------
// From a real run (12-14-26): a fixer ran its whole 45 minutes, timed out, and left about 124
// changed lines in the tree that nothing recorded.
test('what a failed call left in the tree is kept beside its output, and the tree is left as it is', async () => {
  const r = repo()
  const file = path.join(r.dir, 'half-fixed.txt')
  const claude = fakeSeat('claude', (req) => (req.label === 'a' ? { fail: 'timed out after 2700s', write: { file, text: 'most of the fix\n' } } : { output: 'ok' }))
  const got = await launch(r, ['a'], { claude })
  assert.deepEqual(got.end, { how: 'returned', result: [null, 'ok'] })
  const said = got.logs.find((m) => /"a" failed, and the tree has 1 changed path\(s\) after it: the diff as it stood is kept in /.test(m))
  assert.ok(said, got.logs.join('\n'))
  const kept = fs.readFileSync(String(said).split('kept in ')[1] as string, 'utf8')
  assert.match(kept, /# git status --porcelain\n\?\? half-fixed\.txt/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'most of the fix\n')
  // A call that failed and left nothing says nothing.
  const clean = await launch(repo(), ['a'], { claude: fakeSeat('claude', () => ({ fail: 'broke' })) })
  assert.equal(clean.logs.filter((m) => /kept in/.test(m)).length, 0)
})

// ---------- a refusal for a full window ends with the fix ----------
const ORIGIN = (vendor: 'claude' | 'codex', from: Partial<Record<'fiveHourMax' | 'weeklyMax', 'default' | 'limits.json' | 'seat map'>> = {}) => ({ vendor, from: { fiveHourMax: 'default' as const, weeklyMax: 'default' as const, ...from } })
const whyOf = (a: ReturnType<typeof admit>): string => ('why' in a ? a.why : 'ADMITTED')

test('a refusal for a full window names the window, the limit, where it came from, and the command that changes it', () => {
  const week = admit('Claude', at(50, 95), 0, NOW, BUDGETS.claude, ORIGIN('claude'))
  assert.equal(whyOf(week), "Claude's weekly window is at 95 percent, over 90 (limit 90, from the default; to change it: npm run engine -- room --set claude.weekly=96)")
  const five = admit('Codex', at(91.5, 10), 0, NOW, BUDGETS.codex, ORIGIN('codex'))
  assert.equal(whyOf(five), "Codex's five-hour window is at 91.5 percent, over 90 (limit 90, from the default; to change it: npm run engine -- room --set codex.five-hour=92)")
  // The next whole number above the figure, and never above 100.
  assert.match(whyOf(admit('Claude', at(100, 10), 0, NOW, { ...BUDGETS.claude, fiveHourMax: 99 }, ORIGIN('claude'))), /\(limit 99, from the default; to change it: npm run engine -- room --set claude\.five-hour=100\)$/)
  // From the file, and from the run's seat map (where the command would not help).
  assert.match(whyOf(admit('Claude', at(50, 96), 0, NOW, { ...BUDGETS.claude, weeklyMax: 95 }, ORIGIN('claude', { weeklyMax: 'limits.json' }))), /\(limit 95, from limits\.json; to change it: npm run engine -- room --set claude\.weekly=97\)$/)
  assert.match(whyOf(admit('Claude', at(40, 50), 0, NOW, { ...BUDGETS.claude, fiveHourMax: 30 }, ORIGIN('claude', { fiveHourMax: 'seat map' }))), /over 30 \(limit 30, from the run's seat map; change it there\)$/)
  // The plain words and the fix are kept apart, so a message can put its own words between them.
  assert.ok(!week.ok && week.plain === "Claude's weekly window is at 95 percent, over 90" && week.fix.startsWith('(limit 90'))
  // A refusal the reserve causes is given the way to change the reserve, not a limit that would not help.
  const crowded = admit('Codex', at(61, 10), 1, NOW, BUDGETS.codex, ORIGIN('codex'))
  assert.equal(whyOf(crowded), "Codex's five-hour window is at 61 percent with 1 call(s) out, each allowed 20 points (reserve 20, from the default; to change it: npm run engine -- room --set codex.reserve=19)")
  assert.equal(whyOf(admit('Codex', at(81, 10), 0, NOW, BUDGETS.codex, ORIGIN('codex'))), "Codex's five-hour window is at 81 percent, and a call is allowed 20 points (reserve 20, from the default; to change it: npm run engine -- room --set codex.reserve=19)")
})

test('room line: the refusal carries the fix, and the line is the same as before without one', () => {
  assert.match(roomLine('Claude', at(95, 50), 0, NOW, BUDGETS.claude, ORIGIN('claude')), /; 0 call\(s\) out; not now: Claude's five-hour window is at 95 percent, over 90, until 2026-12-14T20:00:00\.000Z \(limit 90, from the default; to change it: npm run engine -- room --set claude\.five-hour=96\)$/)
  assert.doesNotMatch(roomLine('Claude', at(95, 50), 0, NOW, BUDGETS.claude), /room --set/)
})

test("a run is held to the limit in limits.json over the default, and to its seat map over the file; the stop says how to change it", async () => {
  const full: Limits = { at: Date.now(), windows: [{ usedPercent: 12, windowMinutes: 300, resetsAt: Date.now() + 2 * HOUR }, { usedPercent: 95, windowMinutes: 10080, resetsAt: Date.now() + 48 * HOUR }] }
  const seat = (): FakeSeat => fakeSeat('claude', () => ({ output: 'ok', limits: full }))

  const stopped = repo()
  const a = seat()
  const refused = await launch(stopped, ['a', 'b'], { claude: a })
  assert.equal(refused.end.how, 'interrupted')
  assert.match(String((refused.end as { reason?: string }).reason), /Claude's weekly window is at 95 percent, over 90, until .*: nothing more is started\. Go on from this run after that \(limit 90, from the default; to change it: npm run engine -- room --set claude\.weekly=96\)$/)
  assert.equal(a.calls.length, 1)

  const filed = repo()
  fs.writeFileSync(path.join(filed.data, 'limits.json'), JSON.stringify({ claude: { weeklyMax: 99 } }))
  const b = seat()
  const went = await launch(filed, ['a', 'b'], { claude: b })
  assert.equal(went.end.how, 'returned', 'the file lets it past the default of 90')
  assert.equal(b.calls.length, 3, 'every call the script makes')

  const mapped = repo()
  fs.writeFileSync(path.join(mapped.data, 'limits.json'), JSON.stringify({ claude: { weeklyMax: 99 } }))
  const c = seat()
  const held = await launch(mapped, ['a', 'b'], { claude: c }, { seatMap: { claude: { weeklyMax: 80 } } })
  assert.equal(held.end.how, 'interrupted', "the run's seat map beats the file")
  assert.match(String((held.end as { reason?: string }).reason), /over 80, until .*nothing more is started\. Go on from this run after that \(limit 80, from the run's seat map; change it there\)$/)
  assert.equal(c.calls.length, 1)

  // A damaged file is the defaults.
  const damaged = repo()
  fs.writeFileSync(path.join(damaged.data, 'limits.json'), '{')
  const d = seat()
  const defaults = await launch(damaged, ['a', 'b'], { claude: d })
  assert.equal(defaults.end.how, 'interrupted', 'a damaged file is the defaults, not an error')
})
