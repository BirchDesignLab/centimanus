// A Codex account with a weekly window and no five-hour one, read live 12-30-26 (Codex CLI 0.177.4):
// `{"windows":[{"usedPercent":11,"windowMinutes":10080,"resetsAt":1799200113000}]}`. `room`, a launch and a
// hold are held to the same word of the same figures.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { holdOne } from '../src/hold.ts'
import { roomCommand, seams } from '../src/main.ts'
import { preflight } from '../src/preflight.ts'
import { BUDGETS, roomLine } from '../src/seats/room.ts'
import type { Limits, Window } from '../src/seats/room.ts'
import { fixture, guard, repo, signedIn, tmp } from './helpers.ts'

const NOW = Date.now()
const HOUR = 3_600_000
const five = (usedPercent: number, resetsAt = NOW + 2 * HOUR): Window => ({ usedPercent, windowMinutes: 300, resetsAt })
const week = (usedPercent: number, resetsAt = NOW + 48 * HOUR): Window => ({ usedPercent, windowMinutes: 10080, resetsAt })
const of = (windows: Window[], agoMs = 1000): Limits => ({ at: NOW - agoMs, windows, source: 'live' })

// What each of the three says of these figures: the words of a no, or null for room.
async function said(figures: Limits | null): Promise<Record<'room' | 'json' | 'launch' | 'hold', string | null>> {
  const lines: string[] = []
  const was = [process.env.CENTIMANUS_DATA, process.env.CODEX_HOME]
  process.env.CENTIMANUS_DATA = tmp('engine-data-')
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  Object.assign(seams, { cli: (seat: string) => `/bin/${seat}`, signIn: signedIn, say: (l: string) => lines.push(l), codexLimits: () => figures })
  let line: string
  let json: { ok: boolean; refusal: string | null }
  try {
    assert.equal(await roomCommand([]), 0)
    line = lines.find((l) => l.startsWith('Codex: ')) as string
    lines.length = 0
    assert.equal(await roomCommand(['--json']), 0)
    json = JSON.parse(lines[0] as string).vendors.codex.mayStart
  } finally {
    for (const [i, k] of ['CENTIMANUS_DATA', 'CODEX_HOME'].entries()) {
      if (was[i] === undefined) delete process.env[k]
      else process.env[k] = was[i] as string
    }
    delete seams.say
    delete seams.cli
    delete seams.signIn
    delete seams.codexLimits
  }
  const r = repo()
  const seatMap = { default: { seat: 'codex', model: 'gpt-x', effort: 'medium' } }
  const launch = await preflight({ script: fixture('labels.js'), args: r.args, seatMap, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: ['claude', 'codex'] }, guard(r.data, { now: () => NOW, codexLimits: () => figures }))
  const held = await holdOne({ vendor: 'codex', data: tmp('engine-data-'), limits: figures, signal: new AbortController().signal, now: () => NOW, settle: async () => {} })
  assert.ok(held)
  held.release()
  return {
    room: line.endsWith('; one more call may start') ? null : line,
    json: json.ok ? null : json.refusal,
    launch: launch.reasons.length ? launch.reasons.join(' | ') : null,
    hold: held.answer.ok ? null : held.answer.plain,
  }
}

const CASES: Array<[string, Limits | null, RegExp | null]> = [
  ['both windows', of([five(40), week(11)]), null],
  ['weekly alone', of([week(11)]), null],
  ['weekly alone, at its limit', of([week(90)]), null],
  ['short alone', of([five(5)]), /Codex's figures name no weekly window/],
  ['none', null, /Codex has written no figures for its limits/],
  ['both, the five-hour one over', of([five(95), week(11)]), /Codex's five-hour window is at 95 percent, over 90/],
  ['both, the weekly one over', of([five(5), week(95)]), /Codex's weekly window is at 95 percent, over 90/],
  ['weekly alone, over', of([week(95)]), /Codex's weekly window is at 95 percent, over 90/],
  ['short alone, over', of([five(95)]), /Codex's figures name no weekly window/],
  ['weekly alone, too old', of([week(11)], 7 * HOUR), /Codex's figures are 7 hours old, past the 6 allowed/],
  ['weekly alone, old and reset since', of([week(99, NOW - HOUR)], 200 * HOUR), null],
]

test('room, a launch and a hold say the same of the same figures', async () => {
  for (const [name, figures, why] of CASES) {
    const got = await said(figures)
    for (const who of ['room', 'json', 'launch', 'hold'] as const) {
      if (why === null) assert.equal(got[who], null, `${name}: ${who} says no`)
      else assert.match(got[who] ?? `${who} says there is room`, why, `${name}: ${who}`)
    }
  }
})

test('the five-hour settings do nothing while there is no five-hour window, and room says that there is none', async () => {
  const data = tmp('engine-data-')
  fs.writeFileSync(path.join(data, 'limits.json'), JSON.stringify({ codex: { fiveHourMax: 1, reserve: 100 } }))
  const held = await holdOne({ vendor: 'codex', data, limits: of([week(50)]), signal: new AbortController().signal, now: () => NOW, settle: async () => {} })
  assert.deepEqual(held?.answer, { ok: true, vendor: 'codex', fiveHour: null, weekly: 50, out: 0 })
  held?.release()
  const origin = { vendor: 'codex' as const, from: { fiveHourMax: 'default' as const, weeklyMax: 'default' as const } }
  const budget = { ...BUDGETS.codex, fiveHourMax: 1, reserve: 100 }
  assert.equal(
    roomLine('Codex', of([week(11)]), 0, NOW, budget, origin),
    'Codex: no five-hour window, weekly 11 percent (figures 0 min old, live from the account; a call is allowed 3 points, up to 90); 0 call(s) out; one more call may start',
  )
  // A short window alone is not an account with none, and Claude's events name both: not there is not known.
  assert.match(roomLine('Codex', of([five(11)]), 0, NOW, BUDGETS.codex, origin), /^Codex: five-hour 11 percent, weekly not known .*; not now: Codex's figures name no weekly window/)
  assert.match(roomLine('Claude', of([week(11)]), 0, NOW, BUDGETS.claude, { ...origin, vendor: 'claude' }), /^Claude: five-hour not known, weekly 11 percent/)
})
