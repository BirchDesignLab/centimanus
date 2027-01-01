// --fallback either way round (#102): what a run keeps of a refusal, and what the runs of a branch say together of who
// built it. The seats are stand-ins (both-rig.ts), the repos are throwaway, and nothing is paid for.

import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { callsOut } from '../src/budget.ts'
import { seams } from '../src/main.ts'
import type { SeatMap } from '../src/runtime.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import type { Limits } from '../src/seats/room.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import { BOTH, CODEX, HOUR, OPUS, free, scriptOf, start, tries } from './both-rig.ts'
import type { Ran } from './both-rig.ts'
import { guard, limits, repo } from './helpers.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

// ---------- a refusal is remembered ----------
// Each vendor's own way to name a reset: Claude's event has it, Codex's words have the time of day.
const clock = (at: number): string => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
const NAMES = {
  claude: (at: number): FakeReply => ({ fail: 'refused', failure: 'exit', wall: { until: at } }),
  codex: (at: number): FakeReply => ({ fail: `codex failed: You've hit your usage limit. Try again at ${clock(at)}.`, failure: 'exit' }),
}
const reasonOf = (got: Ran): string => String((got.end as { reason?: string }).reason)
const paidOn = (got: Ran, seat: string): number => got.of('agent_reserved').filter((l) => l.seat === seat).length
// One vendor's seats may go over and the other's stay at home: whose, by the name.
const STAYS = { claude: { default: { seat: 'claude' }, rules: { 'r*': CODEX }, codex: { fallback: OPUS } }, codex: { default: { seat: 'claude' }, rules: { 'r*': CODEX }, claude: { fallback: CODEX } } } satisfies Record<string, SeatMap>

for (const [from, to] of [['claude', 'codex'], ['codex', 'claude']] as const) {
  const [a, b] = [VENDORS[from].name, VENDORS[to].name]
  const [one, two] = from === 'claude' ? ['a1', 'a2'] : ['r1', 'r2']
  // Both are out at once. The first is refused at once and goes over, where it is refused too; the other one's
  // refusal comes after that. The figures of both show room all the while.
  const staggered = (own: Parameters<typeof start>[0]['own']): Promise<Ran> => start({
    labels: [one, two], own,
    [from]: (q: SeatRequest) => ({ ...NAMES[from](Date.now() + 3 * HOUR), afterMs: q.label === two ? 300 : 0 }), [to]: () => NAMES[to](Date.now() + 2 * HOUR),
  })

  test(`${b} refuses the first call that went over and names a reset past the longest wait: the next one of ${a}'s is not paid for there, and the run ends`, async () => {
    const got = await staggered({ holdMaxMs: HOUR })
    assert.equal(got.end.how, 'interrupted', got.logs)
    assert.match(reasonOf(got), new RegExp(`^No room on either vendor: ${a}'s window opens at \\S+, and ${b}'s at \\S+\\. Go on from this run after the earlier of the two, .*\\. Nothing more is started\\. ${b} refused a call for usage, and ${a}'s seats had come to it`))
    assert.deepEqual([tries(got, one), tries(got, two)], [[from, to], [from]])
    assert.deepEqual([paidOn(got, from), paidOn(got, to)], [2, 1])
    assert.deepEqual([callsOut(got.data, 'claude', Date.now()), callsOut(got.data, 'codex', Date.now())], [0, 0])
  })

  test(`and where ${b}'s reset is near enough, the next one waits for it with the first: one attempt was spent there`, async () => {
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 5000).unref()
    const got = await staggered({ signal: stop.signal, say: (l) => void (new RegExp(`"${two}" waits: `).test(l) && stop.abort()) })
    assert.equal(got.end.how, 'interrupted')
    assert.match(got.logs, new RegExp(`^"${two}" waits: ${b} refused a call for usage, until \\S+ \\(${a} has no room either, and its seats came here: `, 'm'))
    assert.deepEqual([paidOn(got, from), paidOn(got, to)], [2, 1])
  })
}

test('once the reset has passed each goes on there: two attempts for the one refused, one for the one that waited', async () => {
  let until = 0
  const got = await start({
    labels: ['r1', 'r2'], codex: (q) => ({ ...NAMES.codex(Date.now() + 3 * HOUR), afterMs: q.label === 'r2' ? 300 : 0 }),
    claude: () => (Date.now() < (until ||= Date.now() + 2500) ? NAMES.claude(until) : { output: 'ok' }),
  })
  assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok'] }, got.logs)
  assert.deepEqual([tries(got, 'r1'), tries(got, 'r2')], [['codex', 'claude', 'claude'], ['codex', 'claude']])
})

test('a call held for a near reset asks again where another was refused meanwhile until later', async () => {
  let soon = 0
  const got = await start({
    labels: ['a1', 'a2'], map: STAYS.claude, claude: (q) => (q.label === 'a1' ? NAMES.claude((soon ||= Date.now() + 2500)) : { ...NAMES.claude(Date.now() + 48 * HOUR), afterMs: 400 }),
  })
  assert.equal(got.end.how, 'interrupted', got.logs)
  assert.match(reasonOf(got), /^Claude refused a call for usage, until \S+: nothing more is started\. Go on from this run after that/)
  assert.deepEqual([tries(got, 'a1'), tries(got, 'a2')], [['claude'], ['claude']])
})

test('a vendor whose own seats have nowhere to go: a call that begins after a refusal waits for the reset it named, whatever the figures say, and the other vendor is not held', async () => {
  // Where the map names no fallback at all it is as it was: the later call finds out for itself, and is paid for.
  for (const map of [STAYS.claude, { default: STAYS.claude.default, rules: STAYS.claude.rules }]) {
    let until = 0
    const got = await start({
      labels: [], map, claude: () => (Date.now() < (until ||= Date.now() + 2500) ? NAMES.claude(until) : { output: 'ok' }), codex: () => ({ output: 'ok', afterMs: 300 }),
      own: { script: scriptOf("return await parallel([() => agent('1', { label: 'a1' }), async () => { await agent('2', { label: 'r1' }); await agent('3', { label: 'r2' }); return agent('4', { label: 'a2' }) }])") },
    })
    assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok'] }, got.logs)
    assert.deepEqual([tries(got, 'a1'), tries(got, 'a2'), tries(got, 'r2')], [['claude', 'claude'], map === STAYS.claude ? ['claude'] : ['claude', 'claude'], ['codex']])
  }
})

test('a refusal is kept before the live read that follows it: a call that begins while that is out is not paid for', async () => {
  const late = (): Promise<Limits | null> => new Promise((done) => setTimeout(() => done(limits(Date.now(), 10, 10)), 600))
  const r = repo()
  const got = await start({
    r, labels: [], map: STAYS.codex, codex: () => NAMES.codex(Date.now() + 2 * HOUR), claude: () => ({ output: 'ok', afterMs: 100 }),
    own: { holdMaxMs: HOUR, guard: guard(r.data, { codexLimits: free, codexLive: late }), script: scriptOf("return await parallel([() => agent('1', { label: 'r1' }), async () => { await agent('2', { label: 'a1' }); return agent('3', { label: 'r2' }) }])") },
  })
  assert.equal(got.end.how, 'interrupted')
  assert.deepEqual([tries(got, 'r1'), tries(got, 'r2')], [['codex'], []])
})

test('a call that could not be started is not tried again at a vendor that refused another one meanwhile', async () => {
  const got = await start({ labels: ['a2', 'a1'], map: STAYS.claude, claude: (q) => (q.label === 'a1' ? { unstarted: true } : NAMES.claude(Date.now() + 2 * HOUR)), own: { holdMaxMs: HOUR } })
  assert.equal(got.end.how, 'interrupted')
  assert.deepEqual([tries(got, 'a1'), tries(got, 'a2')], [['claude'], ['claude']])
})

test('with no reset named, nothing is known to be shut: each call is made as before', async () => {
  const got = await start({ labels: ['r1', 'r2'], map: BOTH, codex: (q) => ({ ...NAMES.codex(Date.now() + HOUR), afterMs: q.label === 'r2' ? 300 : 0 }), claude: () => ({ fail: 'refused', failure: 'exit', wall: { until: null } }) })
  assert.deepEqual([tries(got, 'r1'), tries(got, 'r2')], [['codex', 'claude'], ['codex', 'claude']])
})
