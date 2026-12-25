// `room --hold <codex|claude>`: one paid call let through and counted for somebody who is not a run. First
// the rule by itself, then the command as a process of its own, with a throwaway data folder. No Codex and no
// Claude is started: PATH is empty, and the figures are a file as Codex or the engine writes it, or a
// stand-in's reply.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { callsOut, markOut, readClaudeLimits, roomDir } from '../src/budget.ts'
import { heard, holdOne, LOCK } from '../src/hold.ts'
import type { HoldAnswer } from '../src/hold.ts'
import { claudeLimits, oldFigures } from '../src/seats/room.ts'
import type { Limits, Vendor } from '../src/seats/room.ts'
import { fixture, limits, tmp } from './helpers.ts'

const NOW = Date.parse('2026-12-14T18:00:00Z')
const HOUR = 3_600_000
const live = new AbortController().signal
const marks = (data: string, vendor: Vendor = 'codex'): string[] => {
  try {
    return fs.readdirSync(path.join(roomDir(data), vendor))
  } catch {
    return []
  }
}
type Over = Partial<Parameters<typeof holdOne>[0]>
const ask = (data: string, figures: Limits | null, over: Over = {}) => holdOne({ vendor: 'codex', data, limits: figures, signal: live, now: () => NOW, settle: async () => {}, ...over })
const no = (a: HoldAnswer | undefined): Extract<HoldAnswer, { ok: false }> => {
  assert.ok(a && !a.ok, JSON.stringify(a))
  return a
}

// ---------- the rule ----------
test('with room, one call is marked as out until it is let go', async () => {
  const data = tmp('engine-data-')
  const h = await ask(data, limits(NOW, 40, 10))
  assert.deepEqual(h?.answer, { ok: true, vendor: 'codex', fiveHour: 40, weekly: 10, out: 0 })
  assert.equal(callsOut(data, 'codex', NOW), 1)
  h?.release()
  h?.release()
  assert.equal(callsOut(data, 'codex', NOW), 0)
  assert.deepEqual(marks(data), [])
})

test('over a limit: no, in the words of a launch, with the setting named and the reset', async () => {
  const data = tmp('engine-data-')
  const five = no((await ask(data, limits(NOW, 91, 10, 0)))?.answer)
  assert.deepEqual(five, {
    ok: false, why: `${five.plain} ${five.fix}`, plain: "Codex's five-hour window is at 91 percent, over 90",
    fix: '(limit 90, from the default; to change it: npm run engine -- room --set codex.five-hour=92)', until: NOW + 2 * HOUR,
  })
  fs.writeFileSync(path.join(data, 'limits.json'), JSON.stringify({ codex: { weeklyMax: 50 } }))
  const week = no((await ask(data, limits(NOW, 10, 60, 0)))?.answer)
  assert.equal(week.plain, "Codex's weekly window is at 60 percent, over 50")
  assert.equal(week.fix, '(limit 50, from limits.json; to change it: npm run engine -- room --set codex.weekly=61)')
  assert.equal(week.until, NOW + 48 * HOUR)
  assert.deepEqual(marks(data), [], 'and nothing is marked')
})

test('over a reserve: no, with the reserve named; calls that are out count, of whatever run', async () => {
  const data = tmp('engine-data-')
  const alone = no((await ask(data, limits(NOW, 81, 10, 0)))?.answer)
  assert.equal(alone.plain, "Codex's five-hour window is at 81 percent, and a call is allowed 20 points")
  assert.match(alone.fix, /--set codex\.reserve=19\)$/)
  assert.equal(alone.until, NOW + 2 * HOUR)
  const back = markOut(data, 'codex', 'en_a', 1, NOW)
  const crowded = no((await ask(data, limits(NOW, 61, 10, 0)))?.answer)
  assert.equal(crowded.plain, "Codex's five-hour window is at 61 percent with 1 call(s) out, each allowed 20 points")
  assert.equal(crowded.until, null, 'no reset is waited for: a call has to come back')
  assert.equal(callsOut(data, 'codex', NOW), 1, "the other's mark stays, and none is added")
  const fits = await ask(data, limits(NOW, 60, 10, 0))
  assert.ok(fits?.answer.ok && fits.answer.out === 1)
  fits.release()
  back()
  const free = await ask(data, limits(NOW, 61, 10, 0))
  assert.ok(free?.answer.ok)
  free.release()
})

test('figures that are not known, too old or of one window only are a no, where a run would start its call', async () => {
  const data = tmp('engine-data-')
  const one: Limits = { at: NOW, windows: [{ usedPercent: 1, windowMinutes: 300, resetsAt: NOW + HOUR }] }
  for (const [figures, why] of [[null, /no figures/], [one, /only one of its two windows/], [limits(NOW, 1, 1, 7 * HOUR, 20 * HOUR), /7 hours old/]] as const) {
    const a = no((await ask(data, figures))?.answer)
    assert.match(a.plain, why)
    assert.deepEqual([a.why, a.fix, a.until], [a.plain, '', null])
  }
  assert.deepEqual(marks(data), [])
})

test('a run that counted before the mark and marked after it is seen: the count is taken again after the mark', async () => {
  const data = tmp('engine-data-')
  const a = no((await ask(data, limits(NOW, 61, 10), {
    settle: async () => {
      assert.equal(callsOut(data, 'codex', NOW), 1, 'the mark is there first, so a run that counts now sees it')
      markOut(data, 'codex', 'en_run', 1, NOW)
    },
  }))?.answer)
  assert.match(a.plain, /with 1 call\(s\) out/)
  assert.equal(marks(data).length, 1, "only the run's own is left")
})

test('of two at the same moment one is let through when there is room for one', async () => {
  const data = tmp('engine-data-')
  const both = await Promise.all([1, 2].map(() => ask(data, limits(NOW, 61, 10), { settle: () => new Promise((go) => setImmediate(go)) })))
  assert.deepEqual(both.map((h) => h?.answer.ok).sort(), [false, true])
  assert.equal(marks(data).length, 1)
  for (const h of both) h?.release()
})

test('another that never finishes its look is not waited for without end, and nothing is let through', async () => {
  const data = tmp('engine-data-')
  fs.mkdirSync(roomDir(data), { recursive: true })
  const other = new DatabaseSync(path.join(roomDir(data), LOCK))
  other.exec('begin immediate')
  assert.match(no((await ask(data, limits(NOW, 1, 1), { lockMs: 1 }))?.answer).plain, /another/)
  other.close()
  const h = await ask(data, limits(NOW, 1, 1), { lockMs: 1 })
  assert.ok(h?.answer.ok)
  h.release()
})

test('a mark that cannot be written lets nothing through', async () => {
  const data = tmp('engine-data-')
  fs.mkdirSync(roomDir(data), { recursive: true })
  fs.writeFileSync(path.join(roomDir(data), 'codex'), 'a file where the folder goes')
  assert.match(no((await ask(data, limits(NOW, 1, 1)))?.answer).plain, /could not be marked/)
  const other = tmp('engine-data-')
  fs.writeFileSync(roomDir(other), 'x')
  assert.match(no((await ask(other, limits(NOW, 1, 1)))?.answer).plain, /could not be marked/)
})

test('a stop while it is decided leaves no mark and no answer', async () => {
  const data = tmp('engine-data-')
  const stop = new AbortController()
  assert.equal(await ask(data, limits(NOW, 1, 1), { signal: stop.signal, settle: async () => stop.abort() }), null)
  assert.deepEqual(marks(data), [])
  assert.equal(await ask(data, limits(NOW, 1, 1), { signal: stop.signal }), null, 'nor one that came before it')
})

test('a call that is out for longer than a mark counts is still counted while it is held', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const data = tmp('engine-data-')
  let now = NOW
  const h = await ask(data, limits(NOW, 1, 1), { now: () => now })
  for (let i = 0; i < 8; i++) {
    now += HOUR
    t.mock.timers.tick(HOUR)
  }
  assert.equal(callsOut(data, 'codex', now), 1)
  h?.release()
  t.mock.timers.tick(2 * HOUR)
  assert.deepEqual(marks(data), [], 'and it is not made again once it is let go')
})

// ---------- Claude ----------
const claude = (data: string, figures: Limits | null, over: Over = {}) => ask(data, figures, { vendor: 'claude', ...over })
const MIN = 60_000

test('Claude: with new figures the rules are those of a run, and the age is said', async () => {
  const data = tmp('engine-data-')
  const h = await claude(data, limits(NOW, 40, 10, 12 * MIN))
  assert.deepEqual(h?.answer, { ok: true, vendor: 'claude', fiveHour: 40, weekly: 10, out: 0, ageMinutes: 12, old: null })
  assert.deepEqual([callsOut(data, 'claude', NOW), callsOut(data, 'codex', NOW)], [1, 0], 'it is a call to Claude that is out')
  h?.release()
  assert.deepEqual(marks(data, 'claude'), [])

  const over = no((await claude(data, limits(NOW, 91, 10, 0)))?.answer)
  assert.deepEqual(over, {
    ok: false, why: `${over.plain} ${over.fix}`, plain: "Claude's five-hour window is at 91 percent, over 90",
    fix: '(limit 90, from the default; to change it: npm run engine -- room --set claude.five-hour=92)', until: NOW + 2 * HOUR,
  })
  fs.writeFileSync(path.join(data, 'limits.json'), JSON.stringify({ codex: { weeklyMax: 5 }, claude: { fiveHourMax: 100, weeklyMax: 50 } }))
  assert.match(no((await claude(data, limits(NOW, 10, 60, 0)))?.answer).why, /weekly window is at 60 percent, over 50 .*limits\.json.*claude\.weekly=61/)
  const both = no((await claude(data, limits(NOW, 100.5, 60)))?.answer)
  assert.match(both.plain, /five-hour/, 'the launch rule goes first, as for a run')
  const reserve = no((await claude(data, limits(NOW, 98, 10, 0)))?.answer)
  assert.match(reserve.why, /^Claude's five-hour window is at 98 percent, and a call is allowed 3 points .*claude\.reserve=2\)$/)
  const back = [1, 2].map((n) => markOut(data, 'claude', 'en_a', n, NOW))
  const crowded = no((await claude(data, limits(NOW, 92, 10, 0)))?.answer)
  assert.match(crowded.plain, /with 2 call\(s\) out, each allowed 3 points$/)
  assert.equal(crowded.until, null)
  for (const b of back) b()
})

test('Claude: old figures and none are let through, and that is said in words', async () => {
  const data = tmp('engine-data-')
  const yes = async (figures: Limits | null) => {
    const h = await claude(data, figures)
    assert.ok(h?.answer.ok && h.answer.vendor === 'claude', JSON.stringify(h))
    assert.equal(marks(data, 'claude').length, 1, 'and it is counted')
    h.release()
    return h.answer
  }
  assert.equal((await yes(limits(NOW, 40, 10, 60 * MIN))).old, null, 'the limit itself is not over it')
  const old = await yes(limits(NOW, 40, 10, 61 * MIN))
  assert.deepEqual([old.ageMinutes, old.old], [61, "What is known of Claude's windows is 61 minutes old, and only a call brings newer figures."])
  assert.match((await yes(limits(NOW, 40, 10, 50 * HOUR))).old ?? '', / 50 hours old/)
  const none = await yes(null)
  assert.deepEqual([none.fiveHour, none.weekly, none.ageMinutes, none.old], [null, null, null, "Nothing is known of how full Claude's windows are, and only a call can tell."])
  const one = await yes({ at: NOW, windows: [{ usedPercent: 1, windowMinutes: 300, resetsAt: NOW + HOUR }] })
  assert.deepEqual([one.ageMinutes, one.old], [0, "Nothing is known of how full Claude's weekly window is, and only a call can tell."])
  // The age is the developer's setting.
  fs.writeFileSync(path.join(data, 'limits.json'), JSON.stringify({ claude: { pingAfterMin: 10 } }))
  assert.match((await yes(limits(NOW, 40, 10, 11 * MIN))).old ?? '', / 11 minutes old/)
})

test('Claude: a window that was full and has not reset is a no however old that is, and one that has reset is not', async () => {
  const data = tmp('engine-data-')
  const full = (five: number, week: number): Limits => ({ at: NOW - 100 * HOUR, windows: [{ usedPercent: 95, windowMinutes: 300, resetsAt: NOW + five }, { usedPercent: 95, windowMinutes: 10080, resetsAt: NOW + week }] })
  const a = no((await claude(data, full(-HOUR, HOUR)))?.answer)
  assert.deepEqual([a.plain, a.until], ["Claude's weekly window is at 95 percent, over 90", NOW + HOUR])
  assert.deepEqual(marks(data, 'claude'), [])
  const h = await claude(data, full(-HOUR, -1))
  assert.ok(h?.answer.ok && h.answer.vendor === 'claude' && h.answer.fiveHour === 0 && h.answer.weekly === 0)
  assert.match(h.answer.old ?? '', /100 hours old/)
  h.release()
})

test('the words for old figures are one pure rule, with the default age where no ping is ever wanted', () => {
  const at = (min: number) => limits(NOW, 1, 1, min * MIN)
  assert.deepEqual([oldFigures(at(60), NOW, 60), oldFigures(at(60), NOW, 0), oldFigures(at(60), NOW, undefined)], [null, null, null])
  for (const setting of [60, 0, undefined]) assert.match(oldFigures(at(61), NOW, setting) ?? '', /61 minutes old/)
  assert.match(oldFigures({ at: NOW, windows: [] }, NOW, 60) ?? '', /^Nothing is known of how full Claude's windows are/)
  assert.equal(oldFigures(at(-5), NOW, 60), null, 'a clock that was set back')
})

// As a call's own stream has it: captured 12-14-26 (scripts/probes/window-costs.mjs), with other figures.
const event = (five: number, week: number, over: object = {}) => ({
  type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: five / 100, resetsAt: Math.round((NOW + HOUR) / 1000) }, seven_day: { utilization: week / 100, resetsAt: Math.round((NOW + 48 * HOUR) / 1000) } } }, ...over,
})
const used = (data: string) => readClaudeLimits(data)?.windows.map((w) => w.usedPercent)

test('what a call shows of the windows is kept as a run keeps it, and any other line is dropped', () => {
  const data = tmp('engine-data-')
  let now = NOW
  const hear = heard(data, () => now++)
  const say = (text: string): void => hear(Buffer.from(text))
  const others = ['hello', '', 'null', '[]', '7', '{"type":"assistant"}', JSON.stringify(event(1, 1, { type: 'result' })), '{"type":"rate_limit_event"}', '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected"}}']
  for (const other of others) say(`${other}\n`)
  assert.ok(!fs.existsSync(roomDir(data)), 'nothing was written')
  const row = `${JSON.stringify(event(12, 34))}\n`
  say(row.slice(0, 40))
  assert.equal(used(data), undefined, 'half a line is none yet')
  say(row.slice(40))
  assert.deepEqual(readClaudeLimits(data), { ...claudeLimits(event(12, 34), now - 1), source: 'last call' })
  // A line that is longer than its limit is dropped whole, however it comes, and the next one counts.
  const long = `${JSON.stringify(event(50, 50, { x: 'x'.repeat(70_000) }))}\n`
  say(long)
  for (const [from, to] of [[0, 66_000], [66_000, 69_000], [69_000, long.length]] as const) say(long.slice(from, to))
  assert.deepEqual(used(data), [12, 34])
  say('x'.repeat(70_000))
  say(`${JSON.stringify(event(60, 60))}\n`)
  assert.deepEqual(used(data), [12, 34], 'the end of a long line is not a line')
  say(`${JSON.stringify(event(13, 35))}\n`)
  assert.deepEqual(used(data), [13, 35])
})

// ---------- the command ----------
const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.ts')
// Codex's own file of its figures, in a home of its own.
function homeWith(fiveHour: number, weekly: number): string {
  const home = tmp('codex-home-')
  const day = path.join(home, 'sessions', '2026', '12', '17')
  fs.mkdirSync(day, { recursive: true })
  const at = Date.now()
  const window = (used: number, minutes: number, hours: number) => ({ used_percent: used, window_minutes: minutes, resets_at: Math.round((at + hours * HOUR) / 1000) })
  fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), `${JSON.stringify({ timestamp: new Date(at).toISOString(), payload: { rate_limits: { primary: window(fiveHour, 300, 2), secondary: window(weekly, 10080, 48) } } })}\n`)
  return home
}
function start(t: { after(f: () => void): void }, data: string, home: string, args: string[] = [MAIN, 'room', '--hold', 'codex']) {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) if (k.toUpperCase() !== 'PATH') env[k] = v
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { env: { ...env, PATH: '', CENTIMANUS_DATA: data, CODEX_HOME: home }, windowsHide: true })
  t.after(() => void child.kill())
  let out = ''
  let err = ''
  let heard = (): void => {}
  const line = new Promise<void>((resolve) => { heard = resolve })
  child.stdout.on('data', (d: Buffer) => {
    out += d.toString('utf8')
    if (out.includes('\n')) heard()
  })
  child.stderr.on('data', (d: Buffer) => { err += d.toString('utf8') })
  const gone = new Promise<number | null>((resolve) => child.on('close', (code) => { heard(); resolve(code) }))
  const answer = async (): Promise<HoldAnswer> => {
    await line
    assert.ok(out, err)
    return JSON.parse(out) as HoldAnswer
  }
  return { child, gone, answer, out: () => out, err: () => err }
}

test('the command: one line, the mark for as long as its input is open, and then it goes', async (t) => {
  const data = tmp('engine-data-')
  const h = start(t, data, homeWith(40, 10))
  assert.deepEqual(await h.answer(), { ok: true, vendor: 'codex', fiveHour: 40, weekly: 10, out: 0 })
  assert.equal(callsOut(data, 'codex', Date.now()), 1)
  h.child.stdin.end()
  assert.equal(await h.gone, 0)
  assert.deepEqual(marks(data), [])
  assert.equal(h.out().trim().split('\n').length, 1)
})

test('the command: killed, its mark counts for nobody', async (t) => {
  const data = tmp('engine-data-')
  const h = start(t, data, homeWith(40, 10))
  await h.answer()
  assert.equal(callsOut(data, 'codex', Date.now()), 1)
  h.child.kill('SIGKILL')
  await h.gone
  assert.equal(callsOut(data, 'codex', Date.now()), 0)
})

test('the command: a no is one line, and it ends by itself with its input still open', async (t) => {
  const data = tmp('engine-data-')
  const h = start(t, data, homeWith(95, 10))
  const a = no(await h.answer())
  assert.match(a.plain, /five-hour window is at 95 percent, over 90$/)
  assert.ok(a.until && a.until > Date.now())
  assert.equal(await h.gone, 1)
  assert.equal(h.out().trim().split('\n').length, 1)
  assert.deepEqual(marks(data), [])
  const unknown = start(t, data, tmp('codex-home-'))
  assert.match(no(await unknown.answer()).plain, /no figures/)
})

test('the command: two at the same moment, and room for one', async (t) => {
  const data = tmp('engine-data-')
  const home = homeWith(61, 10)
  const both = [start(t, data, home), start(t, data, home)]
  assert.deepEqual((await Promise.all(both.map((h) => h.answer()))).map((a) => a.ok).sort(), [false, true])
  assert.equal(callsOut(data, 'codex', Date.now()), 1)
  for (const h of both) h.child.stdin.end()
  await Promise.all(both.map((h) => h.gone))
  assert.deepEqual(marks(data), [])
})

test('the command: the figures are read live, and input that closes while they are asked for ends it with no mark', async (t) => {
  const data = tmp('engine-data-')
  const asked = start(t, data, tmp('codex-home-'), [fixture('hold-live.ts')])
  assert.equal((await asked.answer()).ok, true, 'there is no file in this home, so this is the live reply')
  asked.child.stdin.end()
  assert.equal(await asked.gone, 0)
  const silent = start(t, data, tmp('codex-home-'), [fixture('hold-live.ts'), 'silent'])
  silent.child.stdin.end()
  assert.equal(await silent.gone, 0)
  assert.equal(silent.out(), '')
  assert.deepEqual(marks(data), [])
})

const CLAUDE = [MAIN, 'room', '--hold', 'claude']
test('the command for Claude: nothing is started or asked, and what the call shows is kept for the next one', async (t) => {
  const data = tmp('engine-data-')
  // Codex's own figures are there and full: they are not looked at.
  const h = start(t, data, homeWith(95, 95), CLAUDE)
  assert.deepEqual(await h.answer(), { ok: true, vendor: 'claude', fiveHour: null, weekly: null, out: 0, ageMinutes: null, old: "Nothing is known of how full Claude's windows are, and only a call can tell." })
  assert.equal(callsOut(data, 'claude', Date.now()), 1)
  const at = Date.now(), window = (utilization: number, hours: number) => ({ utilization, resetsAt: Math.round((at + hours * HOUR) / 1000) })
  h.child.stdin.end(`hello\n${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: window(0.95, 1), seven_day: window(0.1, 48) } } })}\n`)
  assert.equal(await h.gone, 0)
  assert.deepEqual([marks(data, 'claude'), used(data)], [[], [95, 10]])
  assert.equal(h.out().trim().split('\n').length, 1, 'and nothing more is said')
  const full = start(t, data, tmp('codex-home-'), CLAUDE)
  assert.match(no(await full.answer()).why, /^Claude's five-hour window is at 95 percent, over 90 .*claude\.five-hour=96\)$/)
  assert.equal(await full.gone, 1)
  assert.ok(!fs.existsSync(path.join(roomDir(data), 'pings')), 'it never pings')
})

test('the command for Codex drops whatever is on its input', async (t) => {
  const data = tmp('engine-data-')
  const h = start(t, data, homeWith(40, 10))
  await h.answer()
  h.child.stdin.end(`${JSON.stringify(event(12, 34))}\n`)
  assert.equal(await h.gone, 0)
  assert.equal(readClaudeLimits(data), null)
})

test('the command: for one of the two and with nothing beside it; anything else prints no line that could be taken for a yes', async (t) => {
  await Promise.all([['--hold'], ['--hold', 'gemini'], ['--hold=claude'], ['--hold', 'claude', 'codex'], ['--hold', 'claude', '--refresh'], ['--hold', 'codex', '--json'], ['--refresh', '--hold', 'codex'], ['--hold', 'codex', '--hold', 'codex']].map(async (args) => {
    const h = start(t, tmp('engine-data-'), tmp('codex-home-'), [MAIN, 'room', ...args])
    assert.equal(await h.gone, 2, args.join(' '))
    assert.equal(h.out(), '')
    assert.match(h.err(), /room --hold <codex\|claude>/)
  }))
})
