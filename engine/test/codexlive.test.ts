// Codex's windows read live from its account (#73): the reply's shape, the conversation, and the
// fall back to Codex's own files. Nothing here starts Codex.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { askCodex, codexLimitsNow, codexLiveLimits } from '../src/seats/codexlive.ts'
import { roomLine, vendorRoom } from '../src/seats/room.ts'
import { tmp } from './helpers.ts'

const FIX = path.join(import.meta.dirname, 'fixtures')
// scripts/probes/live-windows.mjs, 12-18-26, Codex CLI 0.177.4: the reply, scrubbed.
const REPLY = JSON.parse(fs.readFileSync(path.join(FIX, 'codex', 'rate-limits-read.json'), 'utf8'))
const AT = 1797560000000

test('the account read names both windows, in percent, with their resets in ms, as live figures', () => {
  assert.deepEqual(codexLiveLimits(REPLY, AT), {
    at: AT, source: 'live',
    windows: [{ usedPercent: 50, windowMinutes: 300, resetsAt: 1797568134000 }, { usedPercent: 8, windowMinutes: 10080, resetsAt: 1798154934000 }],
  })
  assert.equal(codexLiveLimits({}, AT), null)
  assert.equal(codexLiveLimits(null, AT), null)
  assert.equal(codexLiveLimits({ rateLimits: { primary: { usedPercent: '50' } } }, AT), null)
})

test('the conversation: initialize, then the read, and the reply comes back; a server that does not answer is null in time', async () => {
  assert.deepEqual(await askCodex(process.execPath, 10_000, [path.join(FIX, 'fake-app-server.mjs')]), REPLY)
  const t0 = Date.now()
  assert.equal(await askCodex(process.execPath, 500, [path.join(FIX, 'fake-app-server.mjs'), 'silent']), null)
  assert.ok(Date.now() - t0 < 5000)
  assert.equal(await askCodex(path.join(FIX, 'no-such-program.exe'), 2000), null)
})

test('live first; with no answer, or no codex to start, the figures in Codex\'s files, marked as from the last call', () => {
  const home = tmp('codex-home-')
  const day = path.join(home, 'sessions', '2026', '12', '17')
  fs.mkdirSync(day, { recursive: true })
  const line = { timestamp: '2026-12-17T20:00:00.000Z', payload: { rate_limits: { primary: { used_percent: 100, window_minutes: 300, resets_at: 1797568134 }, secondary: { used_percent: 100, window_minutes: 10080, resets_at: 1798154934 } } } }
  fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), `${JSON.stringify(line)}\n`)
  const live = codexLiveLimits(REPLY, AT)
  assert.equal(codexLimitsNow(home, () => live, () => 'codex'), live)
  const kept = codexLimitsNow(home, () => null, () => 'codex')
  assert.equal(kept?.source, 'last call')
  assert.equal(kept?.windows[0]?.usedPercent, 100)
  let asked = false
  const none = codexLimitsNow(home, () => ((asked = true), live), () => {
    throw new Error('not found')
  })
  assert.equal(asked, false, 'no codex to start: nothing is asked')
  assert.equal(none?.source, 'last call')
})

test('room says where the figures came from: live, or from the last call and what that cannot see', () => {
  const b = { fiveHourMax: 90, weeklyMax: 90, reserve: 3, weeklyReserve: 1 }
  const live = codexLiveLimits(REPLY, AT)
  assert.match(roomLine('Codex', live, 0, AT, b), /figures 0 min old, live from the account;/)
  const old = live ? { ...live, at: AT - 230 * 60_000, source: 'last call' as const } : null
  assert.match(roomLine('Codex', old, 0, AT, b), /figures 230 min old, from the last call: a reset or other use since then is not seen;/)
  const f = { budget: b, from: { fiveHourMax: 'default', weeklyMax: 'default', reserve: 'default', weeklyReserve: 'default' } } as const
  assert.equal(vendorRoom('codex', 'Codex', live, 0, AT, f, 'signed in').source, 'live')
  assert.equal(vendorRoom('codex', 'Codex', null, 0, AT, f, 'signed in').source, null)
})
