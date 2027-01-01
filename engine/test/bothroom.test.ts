// A look with --fallback either way round, as a go-ahead of the inbox reads it: whether one more call may start
// (`room`), and who is paid (`seats`). The seats are stand-ins, the repos are throwaway, and nothing is paid for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { keepClaudeLimits } from '../src/budget.ts'
import { briefCommand, seams, waveCommand } from '../src/main.ts'
import { limitsFile } from '../src/seats/room.ts'
import type { Limits } from '../src/seats/room.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import type { Look, SeatsOnly } from '../src/show.ts'
import { waveOf } from './both-rig.ts'
import { limits } from './helpers.ts'
import { setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'
import { lookAt, world } from './show-world.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

const free = (): Limits => limits(Date.now(), 10, 10)
// Full for hours, and under the limit with less left than one call is allowed, by the near window and by the far one.
const far = (): Limits => limits(Date.now(), 10, 96)
const near = (): Limits => limits(Date.now(), 96, 10)
const tightFar = (): Limits => limits(Date.now(), 10, 85)
const tightNear = (): Limits => limits(Date.now(), 81, 10)
const RESERVES = { claude: { reserve: 20, weeklyReserve: 20 }, codex: { reserve: 20, weeklyReserve: 20 } }

for (const [from, to] of [['claude', 'codex'], ['codex', 'claude']] as const) test(`the room of a look with --fallback: no where the run would wait or be refused, yes where the seats go over and the other has room: on ${from}`, async () => {
  type Case = [name: string, own: () => Limits, other: () => Limits, room: Array<[string, boolean]>]
  const cases: Case[] = [
    ['room', free, free, [[from, true]]],
    ['full, and the seats go over at the start', far, free, [[to, true]]],
    ['full until soon, and they go over all the same', near, free, [[to, true]]],
    ['full, and the other too', far, far, [[to, false]]],
    ['full, and at the other the first call would wait', far, tightNear, [[to, false]]],
    ['too little for a call until far off: it goes over', tightFar, free, [[from, true]]],
    ['the same, and the other is full', tightFar, far, [[from, false]]],
    ['the same, and the other has too little for a call', tightFar, tightFar, [[from, false]]],
    ['too little for a call until soon: it waits', tightNear, free, [[from, false]]],
  ]
  for (const [name, own, other, room] of cases) {
    const w = world({ codex: from === 'codex' ? own : other })
    keepClaudeLimits(w.r.data, from === 'claude' ? own() : other())
    fs.writeFileSync(limitsFile(w.r.data), JSON.stringify(RESERVES))
    const seen = await lookAt(w, briefCommand, [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', from, '--fallback'])
    assert.deepEqual(seen.room.map((v) => [v.vendor, v.ok]), room, name)
    assert.ok(seen.room.every((v) => v.ok === (v.why === null)), name)
  }
})

test('a vendor whose seats would go to one that is signed out has no room', async () => {
  const w = world({ signedOut: true })
  keepClaudeLimits(w.r.data, tightFar())
  fs.writeFileSync(limitsFile(w.r.data), JSON.stringify(RESERVES))
  const seen = await lookAt(w, briefCommand, [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', 'claude', '--fallback'])
  assert.deepEqual(seen.room.map((v) => [v.vendor, v.ok]), [['claude', false]])
})

const said = async (s: Setup, ...more: string[]): Promise<Look> => {
  s.said.length = 0
  assert.equal(await waveCommand([...s.argv, ...more, '--show']), 0, text(s).slice(-2000))
  return JSON.parse(s.said.find((l) => l.startsWith('{')) as string) as Look
}

for (const [from, to] of [['claude', 'codex'], ['codex', 'claude']] as const) test(`a wave and its review: the review has no fallback, and who is paid is another where the seats go over at the launch: ${from} builds`, async () => {
  const s = waveOf(from, true)
  const give = (of: 'claude' | 'codex', is: () => Limits): void => {
    if (of === 'claude') keepClaudeLimits(s.data, is())
    else seams.codexLimits = is
  }
  const room = (l: Look): Array<[string, boolean]> => l.room.map((v) => [v.vendor, v.ok])
  give('claude', free)
  give('codex', free)
  const yes = await said(s, '--seats-only')
  const review = s.argv
  const wave = review.filter((a, i) => a !== '--then' && review[i - 1] !== '--then')
  s.argv = wave
  const yesAlone = await said(s, '--seats-only')
  s.argv = review
  const open = await said(s)
  assert.deepEqual(open.seats, yes.seats)
  assert.ok(yes.seats.some((l) => l.startsWith(`with the fallback, when ${VENDORS[from].name} has no room`)), yes.seats.join('\n'))
  assert.deepEqual(room(open), [['claude', true], ['codex', true]])

  // The wave goes over, and the review asks for both: one of them has none for it now.
  give(from, far)
  const gone = await said(s)
  assert.deepEqual(gone.problems, [])
  assert.deepEqual(room(gone), [['claude', from !== 'claude'], ['codex', from !== 'codex']])
  assert.notDeepEqual(gone.seats, yes.seats)
  assert.ok(gone.seats.includes(`${VENDORS[from].name} has no room now: its seats go to the fallback for the whole run`))

  // With no review the wave goes over, and that is a yes. Who is paid is still another.
  s.argv = wave
  const only = await said(s)
  assert.deepEqual(room(only), [[to, true]])
  assert.notDeepEqual(only.seats, yesAlone.seats)
  give(from, free)
  assert.deepEqual((await said(s)).seats, yesAlone.seats)
})

// `went`: the vendor called first for the wave. Claude's figures are old, and the first ping finds it full.
for (const [name, options, codex, is, went] of [
  ['goes to Codex', ['--builds', 'claude-only'], free, 1, 'codex'],
  ['has room at nobody', ['--builds', 'claude-only'], far, 1, undefined],
  ['goes to Codex, and then has a review', ['--builds', 'claude-only', '--then', 'pr'], free, 3, 'codex'],
  ['is of both, and goes to Codex', [], free, 1, 'codex'],
  ['is of both, comes from Codex to Claude, and has room at nobody', ['--builds', 'codex'], far, 1, undefined],
] as const) test(`the small calls beside the cap with --fallback, where a launch of Claude ${name}: no more are made than are said`, async () => {
  const s = setup()
  seams.codexLimits = codex
  let made = 0
  const called: string[] = []
  seams.ping = async () => {
    made++
    keepClaudeLimits(s.data, made === 1 ? far() : free())
    return { ok: true, limits: null, ms: 1, costUsd: null }
  }
  const was = s.reply
  // Each call fails once, so that the launch goes on by itself once.
  s.reply = (req, on) => {
    const wave = req.label.startsWith('implementer')
    if (wave) called.push(on)
    // Old again before each start: all that may ping, does.
    fs.rmSync(path.join(s.data, 'engine-room', 'claude-limits.json'), { force: true })
    return !wave || called.length === 1 ? { fail: 'down' } : was(req, on)
  }
  s.argv = [...s.argv.filter((a, i) => a !== '--then' && s.argv[i - 1] !== '--then'), '--retries', '1', '--fallback', ...options]
  const { small } = await said(s, '--seats-only') as unknown as SeatsOnly
  const { digest } = await said(s)
  assert.equal(made, 0, 'no look makes one')
  await waveCommand([...s.argv, '--expect', digest])
  assert.deepEqual([small, made, called[0]], [is, is, went], text(s).slice(-2500))
})
