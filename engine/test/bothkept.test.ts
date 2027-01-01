// --fallback either way round (#102): what a run keeps of a refusal, and what the runs of a branch say together of who
// built it. The seats are stand-ins (both-rig.ts), the repos are throwaway, and nothing is paid for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { callsOut, keepClaudeLimits } from '../src/budget.ts'
import { branchCommand, continueCommand, reviewCommand, seams, waveCommand } from '../src/main.ts'
import { runsDir } from '../src/paths.ts'
import type { SeatMap } from '../src/runtime.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import type { Limits } from '../src/seats/room.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import { installedKit } from '../src/wave.ts'
import { BOTH, CODEX, HOUR, OPUS, farOff, free, scriptOf, start, tries, waveOf } from './both-rig.ts'
import type { Ran } from './both-rig.ts'
import { guard, limits, repo, sh } from './helpers.ts'
import { head, labels, runs, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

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

// ---------- who built, over runs that go on from one another ----------
// The kit's controller mode: the implementer leaves its work in the tree, and the committer commits it.
const CONTROLLER = `export const meta = {
  name: 'sdd-wave',
}
const tasks = []
for (const t of args.tasks) {
  for (const label of ['gate-0', 'implementer', 'committer', 'review']) {
    if ((await agent(label + ' ' + t.task, { label, model: 'sonnet' })) === null) return { status: 'stopped', stop: { task: t.task, stopPoint: label }, tasks }
  }
  tasks.push({ task: t.task, status: 'complete' })
}
return { status: 'complete', tasks }
`
// Two tasks on a branch whose every commit is of a run, capped after the first implementer. `idle`: an implementer
// that writes nothing.
async function cappedWave(idle: (on: string) => boolean = () => false): Promise<{ s: Setup; one: string }> {
  const s = waveOf('claude', true)
  fs.writeFileSync(path.join(installedKit(s.dir), 'sdd-wave.js'), CONTROLLER)
  sh(s.dir, 'push', '-q', 'origin', 'lane:main')
  sh(s.dir, 'fetch', '-q', 'origin')
  s.reply = (req, on) => {
    if (/^Review /.test(req.prompt)) return undefined
    if (req.label === 'implementer') {
      if (!idle(on)) fs.writeFileSync(path.join(s.dir, `${req.prompt.split('\n')[0]?.replace(' ', '-')}.txt`), `by ${on}\n`)
      return { output: { status: 'DONE', head: head(s), commits: [] } }
    }
    if (req.label !== 'committer') return { output: 'fine' }
    if (!/Engine note/.test(req.prompt) && sh(s.dir, 'status', '--porcelain')) {
      sh(s.dir, 'add', '-A')
      sh(s.dir, 'commit', '-q', '-m', `by ${on}`)
    }
    return { output: { committed: true, sha: head(s), subject: 's', committedFiles: [], ignored: [], failed: [], problem: '' } }
  }
  assert.equal(await waveCommand([...s.argv.filter((a) => a !== '--then' && a !== 'pr').map((a, i, all) => (all[i - 1] === '--cap' ? '2' : a)), '--commit', 'controller']), 1, text(s))
  return { s, one: String(runs(s)[0]?.p.runId) }
}
// The run that goes on from another, by its id. What was said before it is dropped.
async function goesOn(s: Setup, from: string, code: number, ...more: string[]): Promise<string> {
  s.said.length = 0
  assert.equal(await continueCommand([from, '--cap', '20', ...more]), code, text(s))
  return String(runs(s)[0]?.p.runId)
}
// Claude has no room as the next run begins, and has it again by the review, whose small calls are Claude's.
function onlyAtFirst(s: Setup): void {
  keepClaudeLimits(s.data, farOff())
  const { reply } = s
  s.reply = (req, on) => {
    if (on === 'codex') keepClaudeLimits(s.data, free())
    return reply(req, on)
  }
}
const review = (s: Setup, ...more: string[]): Promise<number> => reviewCommand(['--repo', s.dir, '--plan', s.plan, '--cap', '5', ...more])

test('Claude wrote the first task and was capped before it was committed; Codex commits it and builds the second: neither reviews as if it had not built, and both are named', async () => {
  const { s, one } = await cappedWave()
  assert.match(sh(s.dir, 'status', '--porcelain'), /implementer-1\.txt/)
  onlyAtFirst(s)
  const two = await goesOn(s, one, 0, '--then', 'pr')
  assert.match(text(s), new RegExp(`the whole branch is reviewed: Codex reviews, and it built here too \\(run ${two}\\), so the review is not independent$`, 'm'))
  assert.match(text(s), new RegExp(`^Codex reviewed this branch and built in it too \\(run ${two}\\): the review is not independent$`, 'm'))
  assert.deepEqual([labels(s.codex).includes('reviewer'), labels(s.claude).includes('reviewer')], [true, false])
  // By itself the review asks who is to make it, and Claude's says what Claude did.
  await assert.rejects(review(s), /more than one built it: (claude, codex|codex, claude)/)
  s.said.length = 0
  assert.equal(await review(s, '--on', 'claude'), 0, text(s))
  assert.match(text(s), new RegExp(`^Claude reviewed this branch and built in it too \\(run ${one}\\): the review is not independent$`, 'm'))
})

test('the same over a run between them that built nothing; and where one on the way cannot be read, who built is not known', async () => {
  const { s, one } = await cappedWave()
  keepClaudeLimits(s.data, farOff())
  const { reply } = s
  s.reply = (req, on) => (req.label === 'committer' ? { fail: 'it broke' } : reply(req, on))
  const between = await goesOn(s, one, 3)
  s.reply = reply
  await goesOn(s, between, 0)
  await assert.rejects(review(s), /more than one built it/)
  const file = path.join(runsDir(s.data), `${one}.json`)
  fs.renameSync(file, `${file}.gone`)
  await assert.rejects(review(s), /not every commit of it is of a run kept here/)
  // A line of it that cannot be read, or is not there, may be the one that says who built.
  fs.renameSync(`${file}.gone`, file)
  await assert.rejects(review(s), /more than one built it/)
  const journal = path.join((JSON.parse(fs.readFileSync(file, 'utf8')) as { runDir: string }).runDir, 'journal.jsonl')
  const whole = fs.readFileSync(journal, 'utf8')
  const line = whole.split('\n').find((l) => l.includes('"agent_reserved"') && l.includes('"implementer"')) as string
  for (const torn of ['{"seq":', null]) {
    fs.writeFileSync(journal, torn === null ? whole.replace(`${line}\n`, '') : whole.replace(line, torn))
    await assert.rejects(review(s), /not every commit of it is of a run kept here/)
  }
})

test('a run before that left nothing in the tree is no builder: what Codex made after it, Claude reviews', async () => {
  const { s, one } = await cappedWave((on) => on === 'claude')
  assert.equal(sh(s.dir, 'status', '--porcelain'), '')
  onlyAtFirst(s)
  await goesOn(s, one, 0, '--then', 'pr')
  assert.match(text(s), /the whole branch is reviewed: Claude reviews, since Codex built all of it in its place$/m)
  assert.doesNotMatch(text(s), /not independent$/m)
})

test('a wave that was capped and gone on from with nobody falling keeps its reviewer, and the review is independent', async () => {
  const { s, one } = await cappedWave()
  await goesOn(s, one, 0, '--then', 'pr')
  assert.match(text(s), /the whole branch is reviewed: Codex reviews, since Claude builds here$/m)
  assert.doesNotMatch(text(s), /not independent$/m)
  assert.equal(labels(s.codex).at(-1), 'reviewer')
})

// ---------- a branch of a wave ----------
test('a wave with --fallback is listed for a branch, and refused at a call for what its args name, as one without is', async () => {
  const { s, one } = await cappedWave()
  assert.ok(runs(s)[0]?.p.seatMap?.claude?.fallback)
  const was = s.claude.calls.length + s.codex.calls.length
  s.said.length = 0
  assert.equal(await branchCommand([one]), 0, text(s))
  assert.match(text(s), /^ *2 +implementer/m)
  for (const at of ['1', '2']) for (const go of [[], ['--go']]) await assert.rejects(branchCommand([one, '--at', at, '--effort', 'low', '--cap', '3', ...go]), /This is one of the kit's scripts: .* so it cannot be branched yet/)
  assert.equal(s.claude.calls.length + s.codex.calls.length, was)
})
