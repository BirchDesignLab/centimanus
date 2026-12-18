// Claude's figures brought up to date by one Haiku call when they are old (#73): when it is made, what
// it keeps, what is said, and the setting that governs it. Nothing here starts Claude.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { keepClaudeLimits, readClaudeLimits } from '../src/budget.ts'
import { roomCommand, seams } from '../src/main.ts'
import { preflight } from '../src/preflight.ts'
import type { Guard, Launch } from '../src/preflight.ts'
import { PING_MODEL, PING_PROMPT, pingClaude, pingLine, wantsPing } from '../src/seats/claudeping.ts'
import type { Ping } from '../src/seats/claudeping.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import { parseSet, readLimits, setLimit } from '../src/seats/room.ts'
import { fixture, guard, limits, repo } from './helpers.ts'
import type { Repo } from './helpers.ts'

const NOW = Date.parse('2026-12-18T06:00:00Z')
const MIN = 60_000

test('a ping is wanted when nothing is known, or the figures are older than the setting; never at 0', () => {
  assert.equal(wantsPing(null, NOW, 60), true)
  assert.equal(wantsPing(limits(NOW, 10, 10, 61 * MIN), NOW, 60), true)
  assert.equal(wantsPing(limits(NOW, 10, 10, 59 * MIN), NOW, 60), false)
  assert.equal(wantsPing(null, NOW, 0), false)
  assert.equal(wantsPing(null, NOW, undefined), false)
})

test("the ping: one Haiku call, read-only, with a one-word prompt; the windows it heard are kept as Claude's figures", async () => {
  const r = repo()
  const heard = limits(Date.now(), 12, 30, 0)
  const seat = fakeSeat('claude', () => ({ output: 'ok', limits: heard }))
  const p = await pingClaude(r.data, seat)
  assert.equal(seat.calls.length, 1)
  assert.deepEqual([seat.calls[0]?.model, seat.calls[0]?.prompt, seat.calls[0]?.writable, seat.calls[0]?.label], [PING_MODEL, PING_PROMPT, false, 'ping'])
  assert.ok(fs.existsSync(path.join(r.data, 'engine-room', 'pings')), 'its raw output is kept under the room folder')
  assert.equal(fs.existsSync(seat.calls[0]?.cwd as string), false, 'its own folder is gone after')
  assert.equal(p.ok, true)
  assert.deepEqual(p.limits?.windows, heard.windows)
  assert.deepEqual(readClaudeLimits(r.data)?.windows, heard.windows)
  assert.match(pingLine(p, 240), /^Claude's figures: they were 240 min old, so a Haiku ping was made \(\d+s\); they are now live\. To change when: npm run engine -- room --set claude\.ping-after=<minutes>, 0 never$/)
})

test('a ping that fails, or names no windows, keeps the old figures and says so', async () => {
  const r = repo()
  const old = limits(Date.now(), 95, 95, 300 * MIN)
  keepClaudeLimits(r.data, old)
  const failed = await pingClaude(r.data, fakeSeat('claude', () => ({ fail: 'Not logged in' })))
  assert.equal(failed.ok, false)
  assert.match(pingLine(failed, 300), /a Haiku ping to bring them up to date failed \(Not logged in\): the old figures stand/)
  const silent = await pingClaude(r.data, fakeSeat('claude', () => ({ output: 'ok' })))
  assert.equal(silent.ok, false)
  assert.equal(silent.error, 'the call named no windows')
  assert.equal(readClaudeLimits(r.data)?.at, old.at)
})

// ---------- before a run ----------
const counted = (): { ping: () => Promise<Ping>; n: () => number } => {
  let n = 0
  return { ping: async () => (n++, { ok: true, limits: null, ms: 1000, costUsd: 0.0002 }), n: () => n }
}
function check(r: Repo, over: Partial<Launch> = {}, g: Partial<Guard> = {}) {
  return preflight({ script: fixture('labels.js'), args: r.args, seatMap: {}, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: ['claude', 'codex'], ...over }, guard(r.data, { now: () => NOW, ...g }))
}

test("a launch with a Claude seat pings when Claude's figures are old, and says it; fresh figures, a refused launch, no Claude seat or a 0 setting: no ping", async () => {
  const r = repo()
  const a = counted()
  keepClaudeLimits(r.data, limits(NOW, 10, 10, 90 * MIN))
  const c = await check(r, {}, { ping: a.ping })
  assert.deepEqual(c.reasons, [])
  assert.equal(a.n(), 1)
  assert.match(c.notes.join('\n'), /Claude's figures: they were 90 min old, so a Haiku ping was made/)

  const fresh = repo()
  keepClaudeLimits(fresh.data, limits(NOW, 10, 10, 5 * MIN))
  const b = counted()
  await check(fresh, {}, { ping: b.ping })
  assert.equal(b.n(), 0, 'fresh figures')

  const dirty = repo()
  fs.writeFileSync(path.join(dirty.dir, 'README.md'), 'changed\n')
  const d = counted()
  const refusedRun = await check(dirty, {}, { ping: d.ping })
  assert.ok(refusedRun.reasons.length > 0)
  assert.equal(d.n(), 0, 'a refused launch pays for nothing')

  const codexOnly = repo()
  const e = counted()
  await check(codexOnly, { seatMap: { default: { seat: 'codex', model: 'm', effort: 'high' } } }, { ping: e.ping, codexLimits: () => limits(NOW, 10, 10) })
  assert.equal(e.n(), 0, 'no Claude seat')

  const off = repo()
  assert.equal(setLimit(path.join(off.data, 'limits.json'), 'claude.ping-after=0').ok, true)
  const f = counted()
  await check(off, {}, { ping: f.ping })
  assert.equal(f.n(), 0, 'ping-after 0')
})

// ---------- the setting ----------
test("ping-after is Claude's setting: minutes from 0 to 1440 or default, refused for Codex, read from limits.json with its source", () => {
  assert.deepEqual(parseSet('claude.ping-after=30'), { vendor: 'claude', key: 'pingAfterMin', value: 30 })
  assert.deepEqual(parseSet('claude.ping-after=0'), { vendor: 'claude', key: 'pingAfterMin', value: 0 })
  assert.deepEqual(parseSet('claude.ping-after=default'), { vendor: 'claude', key: 'pingAfterMin', value: null })
  assert.match((parseSet('claude.ping-after=1441') as { error: string }).error, /from 0 to 1440/)
  assert.match((parseSet('codex.ping-after=30') as { error: string }).error, /ping-after is for Claude/)
  const r = repo()
  const file = path.join(r.data, 'limits.json')
  assert.equal(readLimits(file).claude.budget.pingAfterMin, 60)
  assert.equal(readLimits(file).claude.from.pingAfterMin, undefined, 'the default, not named')
  const set = setLimit(file, 'claude.ping-after=15')
  assert.ok(set.ok && /^Claude ping: a Haiku call before a run when the figures are over 15 min old \(limits\.json\)$/.test(set.line), JSON.stringify(set))
  assert.deepEqual([readLimits(file).claude.budget.pingAfterMin, readLimits(file).claude.from.pingAfterMin], [15, 'limits.json'])
  fs.writeFileSync(file, JSON.stringify({ claude: { pingAfterMin: -1 }, codex: { pingAfterMin: 5 } }))
  const bad = readLimits(file)
  assert.equal(bad.claude.budget.pingAfterMin, 60)
  assert.equal(bad.problems.length, 2, bad.problems.join(' | '))
})

test('room --refresh pings and says it; room alone never does', async () => {
  const r = repo()
  process.env.CENTIMANUS_DATA = r.data
  const said: string[] = []
  const a = counted()
  Object.assign(seams, { ping: a.ping, say: (l: string) => said.push(l), err: (l: string) => said.push(l), cli: () => null, codexLimits: () => null })
  try {
    await roomCommand([])
    assert.equal(a.n(), 0)
    assert.ok(said.some((l) => /^Claude ping: a Haiku call before a run when the figures are over 60 min old \(default\)$/.test(l)), said.join('\n'))
    await roomCommand(['--refresh'])
    assert.equal(a.n(), 1)
    assert.ok(said.some((l) => /nothing was known of them, so a Haiku ping was made/.test(l)), said.join('\n'))
  } finally {
    delete seams.ping
  }
})
