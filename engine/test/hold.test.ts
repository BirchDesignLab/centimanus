// `room --hold codex`: one paid call let through and counted for somebody who is not a run. First the
// rule by itself, then the command as a process of its own, with a throwaway data folder. No Codex is
// started: PATH is empty, and the figures are a file as Codex writes it, or a stand-in's reply.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { callsOut, markOut, roomDir } from '../src/budget.ts'
import { holdOne, LOCK } from '../src/hold.ts'
import type { HoldAnswer } from '../src/hold.ts'
import type { Limits } from '../src/seats/room.ts'
import { fixture, limits, tmp } from './helpers.ts'

const NOW = Date.parse('2026-12-14T18:00:00Z')
const HOUR = 3_600_000
const live = new AbortController().signal
const marks = (data: string): string[] => {
  try {
    return fs.readdirSync(path.join(roomDir(data), 'codex'))
  } catch {
    return []
  }
}
type Over = Partial<Parameters<typeof holdOne>[0]>
const ask = (data: string, figures: Limits | null, over: Over = {}) => holdOne({ data, limits: figures, signal: live, now: () => NOW, settle: async () => {}, ...over })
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

test('the command: for Codex only and with nothing beside it; anything else prints no line that could be taken for a yes', async (t) => {
  await Promise.all([['--hold'], ['--hold', 'claude'], ['--hold', 'codex', '--json'], ['--refresh', '--hold', 'codex'], ['--hold', 'codex', '--hold', 'codex']].map(async (args) => {
    const h = start(t, tmp('engine-data-'), tmp('codex-home-'), [MAIN, 'room', ...args])
    assert.equal(await h.gone, 2, args.join(' '))
    assert.equal(h.out(), '')
    assert.match(h.err(), /room --hold codex/)
  }))
})
