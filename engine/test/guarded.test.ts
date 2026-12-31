import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { keepClaudeLimits } from '../src/budget.ts'
import { findLock, lockFile, readLock } from '../src/checkout.ts'
import type { Lock } from '../src/checkout.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { buildEngineRun } from '../../server/src/engine-run.ts'
import { runsDir, stopFile } from '../src/paths.ts'
import { lookNow, spaced } from '../src/post.ts'
import type { Guard } from '../src/preflight.ts'
import { run } from '../src/runtime.ts'
import { feedbackOps } from '../src/signals.ts'
import type { FeedbackRecord } from '../src/signals.ts'
import type { RunEnd, RunSpec } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import { runProcess } from '../src/seats/proc.ts'
import type { Limits } from '../src/seats/room.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { fixture, guard, limits, repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

type Ran = { end: RunEnd; lines: Line[]; of: (type: string) => Line[]; logs: string[]; dir: string }

const read = (dir: string): Line[] => readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
function ran(end: RunEnd, dir: string): Ran {
  const lines = read(dir)
  const of = (type: string) => lines.filter((l) => l.type === type)
  return { end, lines, of, logs: of('log').map((l) => String(l.message)), dir }
}
const spec = (script: string, dir: string, seat: FakeSeat, o: Partial<RunSpec> = {}): RunSpec => ({
  runId: 'en_test', script: fixture(script), args: {}, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 50, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: () => {}, ...o,
})
async function go(script: string, reply: (req: SeatRequest, nth: number) => FakeReply, o: Partial<RunSpec> = {}): Promise<Ran & { seat: FakeSeat }> {
  const dir = o.runDir ?? tmp('engine-run-')
  const seat = fakeSeat('claude', reply)
  return { ...ran(await run(spec(script, dir, seat, o)), dir), seat }
}

// ---------- agents at once ----------
test('no more agents run at once than the limit, and a call waiting its turn is not yet reserved', async () => {
  let now = 0
  let most = 0
  const reservedWhenStarted: number[] = []
  const dir = tmp('engine-run-')
  const labels = ['a', 'b', 'c', 'd', 'e', 'f']
  const r = await go('fan.js', () => {
    now += 1
    most = Math.max(most, now)
    reservedWhenStarted.push(read(dir).filter((l) => l.type === 'agent_reserved').length - read(dir).filter((l) => l.type === 'agent_end').length)
    setTimeout(() => (now -= 1), 25)
    return { output: 'ok', afterMs: 25 }
  }, { args: { labels }, maxAtOnce: 2, runDir: dir })
  assert.deepEqual(r.end, { how: 'returned', result: labels.map(() => 'ok') })
  assert.equal(most, 2)
  // At every start, the reservations not yet ended were the calls running: never the ones waiting.
  assert.ok(reservedWhenStarted.every((n) => n >= 1 && n <= 2), String(reservedWhenStarted))
  assert.equal(r.of('agent_reserved').length, 6)
})

test('with the limit left alone, four run at once', async () => {
  let now = 0
  let most = 0
  await go('fan.js', () => {
    now += 1
    most = Math.max(most, now)
    setTimeout(() => (now -= 1), 20)
    return { output: 'ok', afterMs: 20 }
  }, { args: { labels: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } })
  assert.equal(most, 4)
})

test('a cap met while calls wait their turn: none of the waiting ones is started', async () => {
  const r = await go('fan.js', () => ({ output: 'ok', afterMs: 15 }), { args: { labels: ['a', 'b', 'c', 'd', 'e'] }, maxAtOnce: 2, cap: 3 })
  assert.deepEqual(r.end, { how: 'capped' })
  assert.equal(r.seat.calls.length, 3)
  assert.equal(r.of('agent_end').length, 3)
  assert.deepEqual(r.logs, [], 'the script heard nothing of the calls that were not made')
})

// ---------- a process that could not be started ----------
test('a process that could not be started is tried once more, under the same key, and both attempts are in the books', async () => {
  const r = await go('labels.js', (_req, nth) => (nth === 1 ? { unstarted: true } : { output: 'ok' }), { args: { labels: ['a'] } })
  assert.deepEqual(r.end, { how: 'returned', result: ['ok', 'ok'] })
  const first = r.of('agent_reserved').filter((l) => l.label === 'a')
  assert.deepEqual(first.map((l) => l.attempt), [1, 2])
  assert.equal(first[0]?.key, first[1]?.key)
  assert.deepEqual(r.of('agent_end').filter((l) => l.key === first[0]?.key).map((l) => [l.attempt, l.ok]), [[1, false], [2, true]])
  assert.equal(r.of('agent_start').filter((l) => l.key === first[0]?.key).length, 1, 'only the attempt that started has a start')
})

test('it is tried once more only: twice unstarted is a failed call, and the script decides', async () => {
  const r = await go('labels.js', (req) => (req.label === 'a' ? { unstarted: true } : { output: 'ok' }), { args: { labels: ['a'] } })
  assert.deepEqual(r.end, { how: 'returned', result: [null, 'ok'] })
  assert.equal(r.seat.calls.filter((c) => c.label === 'a').length, 2)
})

test('a call that started and failed is not tried again', async () => {
  const r = await go('labels.js', (req) => (req.label === 'a' ? { fail: 'the window is used up' } : { output: 'ok' }), { args: { labels: ['a'] } })
  assert.equal(r.seat.calls.filter((c) => c.label === 'a').length, 1)
  assert.deepEqual(r.end, { how: 'returned', result: [null, 'ok'] })
})

test('the second try counts against the cap, and is not made past it', async () => {
  const r = await go('labels.js', () => ({ unstarted: true }), { args: { labels: [] }, cap: 1 })
  assert.equal(r.seat.calls.length, 1)
  assert.deepEqual(r.end, { how: 'returned', result: [null] })
})

// ---------- the engine ending a run ----------
test('ended in the ordinary way: the seats it started are ended first, their calls are in the books, and the script hears nothing', async () => {
  const stopper = new AbortController()
  setTimeout(() => stopper.abort(), 60)
  const r = await go('cap-race.js', () => ({ never: true }), { signal: stopper.signal })
  assert.deepEqual(r.end, { how: 'interrupted' })
  const ended = r.of('agent_end')
  assert.equal(ended.length, 1)
  assert.deepEqual([ended[0]?.ok, ended[0]?.error], [false, 'ended by the engine'])
  assert.deepEqual(r.logs, [], 'the script was not handed a null for a call the engine ended')
  assert.equal(r.lines.at(-1)?.how, 'interrupted')
  assert.equal(r.seat.calls.length, 1, 'nothing new was started')
})

test('a seat that could not be ended says so in the journal', async () => {
  const stopper = new AbortController()
  setTimeout(() => stopper.abort(), 40)
  const r = await go('throws.js', () => ({ never: true, unendable: true }), { signal: stopper.signal })
  assert.deepEqual(r.end, { how: 'interrupted' })
  assert.match(String(r.of('agent_end')[0]?.error), /could not end it: process \d+ may still be running/)
})

// ---------- a run that owns its checkout ----------
async function guarded(r: Repo, script: string, reply: (req: SeatRequest, nth: number) => FakeReply, o: Partial<RunSpec> = {}, g: Partial<Guard> = {}) {
  return go(script, reply, { runId: 'en_g1', args: r.args, cwd: r.dir, runDir: r.runDir, guard: guard(r.data, g), ...o })
}

test('a checked run: preflight comes before the first reservation, the checkout is held while it runs and given back after', async () => {
  const r = repo()
  let during: Lock | 'damaged' | null = null
  let registered: unknown = null
  const got = await guarded(r, 'labels.js', () => {
    during = readLock(lockFile(r.data, r.dir))
    registered = JSON.parse(fs.readFileSync(path.join(runsDir(r.data), 'en_g1.json'), 'utf8'))
    return { output: 'ok' }
  }, { args: { ...r.args, labels: ['a'] } })
  assert.equal(got.end.how, 'returned')
  const types = got.lines.map((l) => l.type)
  assert.deepEqual(types.slice(0, 3), ['run_start', 'preflight_ok', 'workflow_start'])
  assert.deepEqual(types.slice(-2), ['files_added', 'run_end'])
  const ok = got.of('preflight_ok')[0] as Line
  assert.deepEqual([ok.head, ok.branch, ok.codex, ok.fallback], [r.head, 'main', null, false])
  // While it ran: the lock names this run and process, and the inbox has been told where the run is.
  const lock = during as unknown as Lock
  // The lock names the repo as git does, in full; the test's own folder may be spelled short.
  assert.deepEqual([lock.runId, lock.pid, fs.realpathSync.native(lock.repo)], ['en_g1', process.pid, fs.realpathSync.native(r.dir)])
  assert.deepEqual(registered, { runId: 'en_g1', runDir: r.runDir, repo: lock.repo, lock: lockFile(r.data, r.dir) })
  // After: the checkout is free, and the run is still known.
  assert.equal(findLock(r.data, 'en_g1'), null)
  assert.ok(fs.existsSync(path.join(runsDir(r.data), 'en_g1.json')))
  assert.deepEqual(got.of('files_added')[0]?.files, [])
})

// signin-status.mjs: claude.txt. A hung check runs Node in place of the CLI.
test('sign-in: signed out, failed and timed out all stop before the first reservation', async () => {
  for (const why of ['signed out', 'failed', 'timed out']) {
    const r = repo()
    const got = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: ['a'] } }, {
      signIn: { env: {}, proc: async (_, __, o) => {
        if (why === 'failed') throw new Error('private diagnostic')
        if (why === 'timed out') return runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { ...o, env: process.env, timeoutMs: 100 })
        return { started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: '' }
      } },
    })
    assert.equal(got.end.how, 'precondition')
    assert.deepEqual(got.lines.map(l => l.type), ['run_start', 'preflight_failed', 'run_end'])
    assert.match(String(got.of('preflight_failed')[0]?.reasons), new RegExp(`Claude.*${why}.*claude auth login`))
    assert.doesNotMatch(JSON.stringify(got.lines), /private diagnostic/)
    assert.equal(got.seat.calls.length, 0)
  }
})

test('a run that fails preflight starts no seat, reserves nothing, and takes no lock', async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
  const got = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: ['a'] } })
  assert.equal(got.end.how, 'precondition')
  assert.deepEqual(got.lines.map((l) => l.type), ['run_start', 'preflight_failed', 'run_end'])
  assert.match(String((got.of('preflight_failed')[0]?.reasons as string[])[0]), /the tree is not clean/)
  assert.equal(got.seat.calls.length, 0)
  assert.equal(readLock(lockFile(r.data, r.dir)), null)
  // Decisions d7 and d17 (RC-2, #2): a refused launch is under "Needs you". It is registered, with no
  // lock, so the inbox reads its journal; seen 12-17, when Codex's room refused launches nobody saw.
  const reg = JSON.parse(fs.readFileSync(path.join(runsDir(r.data), 'en_g1.json'), 'utf8'))
  assert.deepEqual([reg.runId, path.resolve(reg.runDir), reg.lock ?? null], ['en_g1', path.resolve(got.dir), null])
  const row = buildEngineRun({ id: 'en_g1', journal: fs.readFileSync(path.join(got.dir, JOURNAL_FILE), 'utf8'), outputs: {}, goneAt: null, now: Date.now() })
  assert.equal(row.how, 'precondition')
})

test('a run folder outside the worked repo is refused before anything is written: no folder made, nothing in one that exists', async () => {
  const r = repo()
  const made = path.join(tmp('engine-outside-'), 'not-yet')
  const got = await run(spec('labels.js', made, fakeSeat('claude', () => ({ output: 'ok' })), { runId: 'en_out', args: { ...r.args, labels: [] }, cwd: r.dir, guard: guard(r.data), keep: true }))
  assert.equal(got.how, 'precondition')
  assert.match((got as { reasons: string[] }).reasons.join(), /outside the worked repo/)
  assert.equal(fs.existsSync(made), false, 'no folder was made outside the repo')
  // A folder that exists already is left as it was: no journal, no kept launch.
  const there = tmp('engine-outside-')
  fs.writeFileSync(path.join(there, 'keep.txt'), 'unrelated')
  const again = await run(spec('labels.js', there, fakeSeat('claude', () => ({ output: 'ok' })), { runId: 'en_out2', args: { ...r.args, labels: [] }, cwd: r.dir, guard: guard(r.data), keep: true }))
  assert.equal(again.how, 'precondition')
  assert.deepEqual(fs.readdirSync(there), ['keep.txt'])
})

test('a run folder that already holds a run is refused, and nothing in it is written over', async () => {
  const r = repo()
  const first = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: [] }, keep: true })
  assert.equal(first.end.how, 'returned')
  const before = fs.readFileSync(path.join(r.runDir, JOURNAL_FILE), 'utf8')
  const keptArgs = fs.readFileSync(path.join(r.runDir, 'args.json'), 'utf8')
  const second = await run(spec('labels.js', r.runDir, fakeSeat('claude', () => ({ output: 'no' })), { runId: 'en_g2', args: { ...r.args, labels: ['x'] }, cwd: r.dir, guard: guard(r.data), keep: true }))
  assert.equal(second.how, 'precondition')
  assert.match((second as { reasons: string[] }).reasons.join(), /already holds a run/)
  assert.equal(fs.readFileSync(path.join(r.runDir, JOURNAL_FILE), 'utf8'), before)
  assert.equal(fs.readFileSync(path.join(r.runDir, 'args.json'), 'utf8'), keptArgs)
})

test('the launch is kept once its folder is checked: the args and the seat map, and the journal names the kept args beside it', async () => {
  const r = repo()
  const seatMap = { rules: { a: { seat: 'claude', model: 'opus' } } }
  const got = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: [] }, seatMap, keep: true })
  assert.equal(got.end.how, 'returned')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.runDir, 'args.json'), 'utf8')), { ...r.args, labels: [] })
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.runDir, 'seats.json'), 'utf8')), seatMap)
  // Named relative: the file beside the journal, wherever the two are moved together.
  assert.equal(got.lines[0]?.argsFile, 'args.json')
})

test('a folder whose launch was refused can be named again: the refused record is set aside, not in the way', async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
  const refusedRun = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { runId: 'en_first', args: { ...r.args, labels: [] }, keep: true })
  assert.equal(refusedRun.end.how, 'precondition')
  fs.rmSync(path.join(r.dir, 'stray.txt'))
  const again = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { runId: 'en_second', args: { ...r.args, labels: ['a'] }, keep: true })
  assert.deepEqual(again.end, { how: 'returned', result: ['ok', 'ok'] })
  assert.equal(again.lines[0]?.runId, 'en_second', 'the journal is the new run\'s alone')
  assert.equal(again.lines.filter((l) => l.type === 'run_start').length, 1)
  // What the refused launch left is kept, under its own id.
  const aside = path.join(r.runDir, 'refused-en_first')
  assert.deepEqual(read(aside).map((l) => l.type), ['run_start', 'preflight_failed', 'run_end'])
  assert.ok(fs.existsSync(path.join(aside, 'args.json')))
})

test('two runs with different ids on one checkout: the second is refused while the first runs, and goes once it has ended', async () => {
  const r = repo()
  let release!: () => void
  const hold = new Promise<void>((done) => (release = done))
  let second: Ran | null = null
  const first = await guarded(r, 'labels.js', () => ({ output: 'ok', afterMs: 1 }), {
    args: { ...r.args, labels: [] },
    // The second run is tried from inside the first one's only call.
    seats: {
      claude: {
        name: 'claude',
        run: async (req) => {
          const dir = path.join(r.dir, 'sandbox', 'engine', 'run2')
          second = ran(await run(spec('labels.js', dir, fakeSeat('claude', () => ({ output: 'no' })), { runId: 'en_g2', args: { ...r.args, labels: [] }, cwd: r.dir, guard: guard(r.data) })), dir)
          release()
          req.onStart?.(1)
          return { ok: true, output: 'ok', session: null, usage: null, costUsd: null, ms: 1, denials: 0, started: true }
        },
      },
    },
  })
  await hold
  const refusedRun = second as unknown as Ran
  assert.equal(refusedRun.end.how, 'precondition')
  assert.match(String((refusedRun.of('preflight_failed')[0]?.reasons as string[])[0]), /owned by run en_g1, which is running/)
  assert.equal(refusedRun.of('agent_reserved').length, 0)
  assert.equal(first.end.how, 'returned')
  // The first has ended in the ordinary way, so the checkout is free again.
  const third = await go('labels.js', () => ({ output: 'ok' }), { runId: 'en_g3', args: { ...r.args, labels: [] }, cwd: r.dir, runDir: path.join(r.dir, 'sandbox', 'engine', 'run3'), guard: guard(r.data) })
  assert.equal(third.end.how, 'returned')
})

test('a run that died leaves its lock, and the next run is refused until it is cleared', async () => {
  const r = repo()
  // What a dead engine leaves: its lock file, and no process holding the checkout.
  fs.mkdirSync(path.dirname(lockFile(r.data, r.dir)), { recursive: true })
  fs.writeFileSync(lockFile(r.data, r.dir), JSON.stringify({ runId: 'en_dead', repo: r.dir, runDir: r.runDir, pid: 999_999_999, startedAt: new Date(0).toISOString(), touchedAt: new Date(Date.now() - 5 * 60_000).toISOString() }))
  // A new folder: the dead run's own is not written in (see the next test).
  const got = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: [] }, runDir: path.join(r.dir, 'sandbox', 'engine', 'run2') })
  assert.equal(got.end.how, 'precondition')
  assert.match(String((got.of('preflight_failed')[0]?.reasons as string[])[0]), /left by run en_dead, which is not running/)
  assert.equal((readLock(lockFile(r.data, r.dir)) as Lock).runId, 'en_dead', 'it was not taken over')
})

test("Codex with no room and a fallback: its seats go to the fallback, and the journal says the checks are same-vendor", async () => {
  const r = repo()
  const codex = fakeSeat('codex', () => ({ output: 'x' }))
  const claude = fakeSeat('claude', () => ({ output: 'c' }))
  const seatMap = { rules: { review: { seat: 'codex', model: 'gpt-x', effort: 'high' } }, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }
  const dir = r.runDir
  const end = await run(spec('labels.js', dir, claude, { runId: 'en_g1', args: { ...r.args, labels: ['review'] }, cwd: r.dir, seats: { claude, codex }, seatMap, guard: guard(r.data, { codexLimits: () => limits(Date.now(), 95, 50) }) }))
  const got = ran(end, dir)
  assert.deepEqual(got.end, { how: 'returned', result: ['c', 'c'] })
  assert.equal(codex.calls.length, 0)
  const ok = got.of('preflight_ok')[0] as Line
  assert.deepEqual([ok.fallback, ok.sameVendor, (ok.codex as { ok: boolean }).ok], [true, true, false])
  assert.deepEqual(got.of('agent_reserved').map((l) => [l.label, l.seat, l.model]), [['review', 'claude', 'opus'], ['agent-2', 'claude', undefined]])
  // run_start keeps the map as it was asked for.
  assert.deepEqual((got.lines[0]?.seatMap as typeof seatMap).rules.review.seat, 'codex')
})

test('--wait: Codex with no room and its reset near: the run starts, keeps Codex, and its first call waits for the reset (#55)', async () => {
  // Codex's five-hour window reads 95 percent, resetting in a minute, until the run has looked twice
  // (the launch check, then the first call's room check); then it has reset. No clock in the test.
  let reads = 0
  const room = () => (++reads <= 2 ? limits(Date.now(), 95, 50, 0, 60_000) : limits(Date.now(), 10, 50))
  const seatMap = { rules: { review: { seat: 'codex', model: 'gpt-x', effort: 'high' } }, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }
  const r = repo()
  const codex = fakeSeat('codex', () => ({ output: 'x' }))
  const claude = fakeSeat('claude', () => ({ output: 'c' }))
  const end = await run(spec('labels.js', r.runDir, claude, { runId: 'en_w1', args: { ...r.args, labels: ['review'] }, cwd: r.dir, seats: { claude, codex }, seatMap, lookMs: 20, wait: true, guard: guard(r.data, { codexLimits: room }) }))
  const got = ran(end, r.runDir)
  assert.equal(got.end.how, 'returned')
  const ok = got.of('preflight_ok')[0] as Line
  assert.equal(ok.fallback, false, 'Codex keeps its seats, a fallback named or not')
  assert.equal(got.of('agent_reserved')[0]?.seat, 'codex')
  const logs = got.of('log').map((l) => String(l.message))
  assert.ok(logs.some((m) => /"review" waits: Codex's five-hour window is at 95 percent/.test(m)), JSON.stringify(logs))
  assert.equal(codex.calls.length, 1)
})

test("--wait: Claude with no room and its reset near: the run starts and its first Claude call waits for the reset; without it, refused at precondition (#101)", async () => {
  // Claude's five-hour window at 95 percent, resetting within the longest wait. The first call's
  // room check waits; once it has said so, the figures are brought up to date as a reset would.
  const full = (at: number): Limits => ({ at, windows: [{ usedPercent: 95, windowMinutes: 300, resetsAt: at + 3_600_000 }, { usedPercent: 10, windowMinutes: 10080, resetsAt: at + 48 * 3_600_000 }] })
  const r = repo()
  keepClaudeLimits(r.data, full(Date.now()))
  const refusedRun = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: ['a'] } })
  assert.equal(refusedRun.end.how, 'precondition')
  assert.match(String((refusedRun.of('preflight_failed')[0]?.reasons as string[])[0]), /^Claude's five-hour window is at 95 percent, over 90, and Claude's seats have no fallback .*add --wait to start now and let the first Claude call wait for it$/)
  assert.equal(refusedRun.seat.calls.length, 0)

  const w = repo()
  keepClaudeLimits(w.data, full(Date.now()))
  const reset = (line: string): void => {
    if (/"a" waits: /.test(line)) keepClaudeLimits(w.data, limits(Date.now() + 1, 0, 10, 0))
  }
  const got = await guarded(w, 'labels.js', () => ({ output: 'ok' }), { args: { ...w.args, labels: ['a'] }, lookMs: 20, wait: true, say: reset })
  assert.equal(got.end.how, 'returned')
  assert.ok(got.logs.some((m) => /^Claude's five-hour window is at 95 percent, over 90: --wait, so the run starts and its first Claude call waits for the reset at /.test(m)), JSON.stringify(got.logs))
  assert.ok(got.logs.some((m) => /"a" waits: Claude's five-hour window is at 95 percent/.test(m)), JSON.stringify(got.logs))
  assert.equal(got.seat.calls.length, 2)
})

test("at the run's end the files its commits added are listed, with marks", async () => {
  const r = repo()
  const got = await guarded(r, 'labels.js', () => {
    fs.mkdirSync(path.join(r.dir, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(r.dir, 'scripts', 'probe.mjs'), 'x')
    fs.writeFileSync(path.join(r.dir, 'a.ts'), 'x')
    fs.writeFileSync(String(r.args.reportPath), 'a report')
    sh(r.dir, 'add', 'scripts/probe.mjs', 'a.ts')
    sh(r.dir, 'add', '-f', path.relative(r.dir, String(r.args.reportPath)))
    sh(r.dir, 'commit', '-q', '-m', 'the task')
    return { output: 'ok' }
  }, { args: { ...r.args, labels: [] } })
  const added = got.of('files_added')[0] as Line
  assert.equal(added.from, r.head)
  assert.equal(added.to, sh(r.dir, 'rev-parse', 'HEAD'))
  assert.deepEqual((added.files as Array<{ path: string; mark: string | null }>).sort((a, b) => a.path.localeCompare(b.path)), [
    { path: 'a.ts', mark: null },
    { path: 'sandbox/engine/run1/kit/task-1-report.md', mark: 'work' },
    { path: 'scripts/probe.mjs', mark: 'scripts' },
  ])
})

// ---------- telling the inbox to look ----------
test('a checked run asks the inbox to look: only after it is registered, and at once when it ends', async () => {
  const r = repo()
  const posts: Array<{ id: string; registered: boolean; ended: boolean }> = []
  const got = await guarded(r, 'labels.js', () => ({ output: 'ok', afterMs: 5 }), { args: { ...r.args, labels: ['a', 'b'] } }, {
    post: (id) => posts.push({ id, registered: fs.existsSync(path.join(runsDir(r.data), 'en_g1.json')), ended: read(r.runDir).some((l) => l.type === 'run_end') }),
  })
  assert.equal(got.end.how, 'returned')
  assert.ok(posts.length >= 2, 'a burst of lines is one post, not one a line')
  assert.ok(posts.length < got.lines.length)
  assert.ok(posts.every((p) => p.id === 'en_g1' && p.registered))
  assert.equal(posts.at(-1)?.ended, true, 'the last post comes after the last line is on disk')
})

test('a request to stop that comes as the run ends by itself is taken away with it: nobody will look for it any more', async () => {
  const r = repo()
  const request = stopFile(r.data, 'en_g1')
  let came = false
  // The last post comes right after the run's last line, so the request comes when no look is left.
  const got = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: ['a'] } }, {
    post: () => {
      if (!read(r.runDir).some((l) => l.type === 'run_end')) return
      fs.writeFileSync(request, '')
      came = true
    },
  })
  assert.equal(got.end.how, 'returned')
  assert.ok(came)
  assert.ok(!fs.existsSync(request))
})

test('a run that fails preflight posts nothing: the inbox was never told of it', async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
  let posts = 0
  await guarded(r, 'labels.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: [] } }, { post: () => (posts += 1) })
  assert.equal(posts, 0)
})

test('the post carries the run id and nothing else, to the address with the inbox token', async () => {
  const data = tmp('engine-data-')
  assert.equal(lookNow(data, 1), null, 'no token: the inbox has never run here, and nothing is posted')
  fs.writeFileSync(path.join(data, 'token'), 'a-token-of-at-least-24-characters\n')
  const seen: Array<{ method?: string; url?: string; body: string }> = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, body })
      res.writeHead(200).end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    const post = lookNow(data, (server.address() as AddressInfo).port)
    assert.ok(post)
    post('en_abc123')
    await new Promise((done) => setTimeout(done, 200))
    assert.deepEqual(seen, [{ method: 'POST', url: '/engine/a-token-of-at-least-24-characters', body: '{"runId":"en_abc123"}' }])
  } finally {
    await new Promise((done) => server.close(done))
  }
})

test('with no inbox listening the post is lost and nothing breaks', async () => {
  const data = tmp('engine-data-')
  fs.writeFileSync(path.join(data, 'token'), 'a-token-of-at-least-24-characters\n')
  // A port nothing listens on: taken, then let go.
  const probe = http.createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
  const port = (probe.address() as AddressInfo).port
  await new Promise((done) => probe.close(done))
  const post = lookNow(data, port)
  assert.ok(post)
  assert.doesNotThrow(() => post('en_abc123'))
  await new Promise((done) => setTimeout(done, 100))
})

// The clock is the test's own: under load, real time can pass the gap between two calls the test
// makes back to back, and a burst would then look like two posts.
test('posts are spaced: the first at once, a burst as one more, the last when asked', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  let n = 0
  const s = spaced(() => (n += 1), 40)
  s.soon()
  assert.equal(n, 1)
  s.soon()
  s.soon()
  s.soon()
  assert.equal(n, 1)
  t.mock.timers.tick(39)
  assert.equal(n, 1, 'nothing more inside the gap')
  t.mock.timers.tick(1)
  assert.equal(n, 2, 'the burst goes as one post when the gap ends')
  t.mock.timers.tick(40)
  // The gap has passed, so the next goes at once; one asked for inside the gap waits...
  s.soon()
  assert.equal(n, 3)
  t.mock.timers.tick(10)
  s.soon()
  assert.equal(n, 3)
  // ...unless a post is made now, which takes its place.
  s.now()
  assert.equal(n, 4)
  t.mock.timers.tick(200)
  assert.equal(n, 4, 'a post made now leaves none waiting')
})

test('a run is held to the limits in limits.json: a figure the file raises lets a call past 90, and one the seat map lowers stops it', async () => {
  const full = { at: Date.now(), windows: [{ usedPercent: 12, windowMinutes: 300, resetsAt: Date.now() + 3_600_000 }, { usedPercent: 95, windowMinutes: 10080, resetsAt: Date.now() + 48 * 3_600_000 }] }
  const how = async (file: object | null, seatMap: RunSpec['seatMap'] = {}): Promise<string> => {
    const r = repo()
    if (file) fs.writeFileSync(path.join(r.data, 'limits.json'), JSON.stringify(file))
    return (await guarded(r, 'labels.js', () => ({ output: 'ok', limits: full }), { args: { ...r.args, labels: ['a', 'b'] }, seatMap })).end.how
  }
  assert.equal(await how(null), 'interrupted', 'the default is 90 and the weekly window is at 95')
  assert.equal(await how({ claude: { weeklyMax: 99 } }), 'returned', 'the file lets it past')
  assert.equal(await how({ claude: { weeklyMax: 99 } }, { claude: { weeklyMax: 80 } }), 'interrupted', "the run's seat map beats the file")
})

// ---------- feedback signals (signals.ts; the shared format v1) ----------

// Every record a run wrote under the data folder's feedback/, in order, with the file it is in.
function signalsIn(data: string, runId: string): Array<FeedbackRecord & { file: string }> {
  const top = path.join(data, 'feedback')
  if (!fs.existsSync(top)) return []
  const out: Array<FeedbackRecord & { file: string }> = []
  for (const month of fs.readdirSync(top).sort()) {
    const file = path.join(top, month, `centimanus-engine-${runId}.jsonl`)
    if (!fs.existsSync(file)) continue
    for (const l of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) out.push({ ...(JSON.parse(l) as FeedbackRecord), file })
  }
  return out
}

test('a checked run writes its signals as they happen: a run that is still going, or dies, has its earlier ones on disk', async () => {
  const r = repo()
  const stop = new AbortController()
  let during: string[] = []
  let hanging!: () => void
  const hung = new Promise<void>((done) => (hanging = done))
  const going = guarded(r, 'labels.js', (_req, nth) => {
    if (nth === 1) return { fail: 'timed out after 60s', failure: 'timeout' }
    hanging()
    return { never: true }
  }, { runId: 'en_sig1', args: { ...r.args, labels: ['a', 'b'] }, signal: stop.signal })
  await hung
  during = signalsIn(r.data, 'en_sig1').map((s) => `${s.signature} ${String(s.detail?.code)}`)
  stop.abort()
  const got = await going
  assert.deepEqual(during, ['seat:failed timeout'], 'on disk while the run still has a call out')
  assert.equal(got.of('agent_end')[0]?.failure, 'timeout', 'the journal keeps the kind as well')
  const all = signalsIn(r.data, 'en_sig1')
  assert.deepEqual(all.map((s) => s.signature), ['seat:failed'], 'ended by the developer: no run:stopped')
  const s = all[0] as FeedbackRecord & { file: string }
  assert.equal(path.dirname(path.dirname(s.file)), path.join(r.data, 'feedback'))
  assert.equal(s.run, 'en_sig1')
  assert.equal(s.project, path.basename(r.dir), 'no origin remote: the repo folder name')
  assert.match(s.ref ?? '', /^en_sig1:\d+$/)
})

test('a usage wall, refused tools and a full context are signalled, and a run that stopped says why', async () => {
  const r = repo()
  const got = await guarded(r, 'labels.js', (_req, nth) => (nth === 1 ? { fail: 'limit reached', wall: { until: null }, failure: 'exit' } : { output: 'ok', denials: 2, context: { peak: 180, window: 200 } }), { runId: 'en_sig2', args: { ...r.args, labels: ['a'] }, cap: 2 })
  assert.equal(got.of('agent_end')[0]?.wall, true)
  const all = signalsIn(r.data, 'en_sig2')
  assert.deepEqual(all.map((s) => [s.signature, s.vendor ?? null, s.count ?? null, s.detail?.pct ?? null]), [['usage:wall', 'claude', null, null], ['seat:refused-tool', 'claude', 2, null], ['context:peak', 'claude', null, 90]])
  // At its cap: a stop for the developer.
  const c = repo()
  const capped = await guarded(c, 'labels.js', () => ({ output: 'ok' }), { runId: 'en_sig3', args: { ...c.args, labels: ['a', 'b'] }, cap: 1 })
  assert.equal(capped.end.how, 'capped')
  assert.deepEqual(signalsIn(c.data, 'en_sig3').map((s) => [s.signature, s.detail?.why]), [['run:stopped', 'capped']])
})

test("a launch Claude's window refuses is room:held, refused, and run:stopped at precondition; with --wait the call's wait is room:held in minutes", async () => {
  const full = (at: number): Limits => ({ at, windows: [{ usedPercent: 95, windowMinutes: 300, resetsAt: at + 3_600_000 }, { usedPercent: 10, windowMinutes: 10080, resetsAt: at + 48 * 3_600_000 }] })
  const r = repo()
  keepClaudeLimits(r.data, full(Date.now()))
  const refused = await guarded(r, 'labels.js', () => ({ output: 'ok' }), { runId: 'en_sig4', args: { ...r.args, labels: ['a'] } })
  assert.equal(refused.end.how, 'precondition')
  assert.deepEqual(signalsIn(r.data, 'en_sig4').map((s) => [s.signature, s.vendor ?? null, s.detail?.refused ?? null, s.detail?.why ?? null]), [['room:held', 'claude', true, null], ['run:stopped', null, null, 'precondition']])
  assert.equal(signalsIn(r.data, 'en_sig4')[0]?.detail?.minutes, 60)

  const w = repo()
  keepClaudeLimits(w.data, full(Date.now()))
  const reset = (line: string): void => {
    if (/"a" waits: /.test(line)) keepClaudeLimits(w.data, limits(Date.now() + 1, 0, 10, 0))
  }
  const waited = await guarded(w, 'labels.js', () => ({ output: 'ok' }), { runId: 'en_sig5', args: { ...w.args, labels: ['a'] }, lookMs: 20, wait: true, say: reset })
  assert.equal(waited.end.how, 'returned')
  assert.deepEqual(signalsIn(w.data, 'en_sig5').map((s) => [s.signature, s.vendor, s.detail?.refused, s.detail?.minutes]), [['room:held', 'claude', false, 0]])
})

test('a signal that cannot be written fails nothing: the run ends as it would have, and it is said once', async () => {
  const r = repo()
  const said: string[] = []
  const was = feedbackOps.append
  feedbackOps.append = () => {
    throw new Error('the disk said no')
  }
  let got: Awaited<ReturnType<typeof guarded>>
  try {
    got = await guarded(r, 'labels.js', () => ({ fail: 'boom', failure: 'exit' }), { runId: 'en_sig6', args: { ...r.args, labels: ['a', 'b'] }, say: (l) => said.push(l) })
  } finally {
    feedbackOps.append = was
  }
  assert.equal(got.end.how, 'returned')
  assert.equal(got.lines.at(-1)?.type, 'run_end')
  assert.equal(said.filter((l) => /feedback signals could not be written/.test(l)).length, 1, said.join('\n'))
  assert.deepEqual(signalsIn(r.data, 'en_sig6'), [])
})

test('a run with no guard writes no signals, wherever CENTIMANUS_DATA points', async () => {
  const data = tmp('engine-data-')
  const was = process.env.CENTIMANUS_DATA
  process.env.CENTIMANUS_DATA = data
  try {
    const got = await go('labels.js', () => ({ fail: 'boom', failure: 'exit' }), { args: { labels: ['a'] } })
    assert.equal(got.end.how, 'returned')
  } finally {
    if (was === undefined) delete process.env.CENTIMANUS_DATA
    else process.env.CENTIMANUS_DATA = was
  }
  assert.ok(!fs.existsSync(path.join(data, 'feedback')))
})
