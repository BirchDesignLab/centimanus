import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { clearReport, findLock, liveness, lockFile, readLock, releaseIfGone, take, whoHolds } from '../src/checkout.ts'
import type { Lock } from '../src/checkout.ts'
import { JOURNAL_FILE, Journal, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { runsDir } from '../src/paths.ts'
import { run } from '../src/runtime.ts'
import type { RunSpec } from '../src/runtime.ts'
import { claudeSeat } from '../src/seats/claude.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import type { Seat, SeatRequest, SeatResult } from '../src/seats/types.ts'
import { catchStrays } from '../src/strays.ts'
import { fixture, guard, repo, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

// How a run ends when something goes wrong after it took its checkout, and what it leaves.

// A bound against a hang, not a measure of speed: each test makes a git repo and a pipe first,
// which takes about a second here, several on a loaded machine (one took 7.9 s in a full run) and
// about four times as long on GitHub's runner. Tests that start processes in checkout.test.ts
// use the same bound.
const BOUND_MS = 30_000

const read = (dir: string): Line[] => readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
const types = (dir: string): string[] => read(dir).map((l) => l.type)

// Whatever way the run ends, the pipe it held is let go: no process holds the checkout after it.
async function guarded(r: Repo, script: string, reply: (req: SeatRequest, nth: number) => FakeReply, o: Partial<RunSpec> = {}) {
  const seat = fakeSeat('claude', reply)
  const said: string[] = []
  const end = await run({
    runId: 'en_l1', script: fixture(script), args: r.args, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir: r.runDir, cwd: r.dir, extraDirs: [],
    timeoutMs: 5000, say: (line) => said.push(line), guard: guard(r.data), ...o,
  })
  assert.equal(await whoHolds(r.data, r.dir), null, `the run ended ${end.how} and its checkout's pipe is still held`)
  return { end, seat, said }
}

// A run with no guard, in a folder of its own.
async function bare(script: string, reply: (req: SeatRequest, nth: number) => FakeReply, o: Partial<RunSpec> = {}) {
  const dir = tmp('engine-run-')
  const seat = fakeSeat('claude', reply)
  const said: string[] = []
  const end = await run({
    runId: 'en_b1', script: fixture(script), args: {}, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir: dir, cwd: dir, extraDirs: [],
    timeoutMs: 5000, say: (line) => said.push(line), ...o,
  })
  return { end, seat, said, dir }
}

// Runs a case in a process of its own and waits, a while at most, for that process to end by itself
// and its pipes to close. Every JSON line it printed is part of the answer.
async function alone(c: Record<string, unknown>, waitMs = 15_000): Promise<{ exited: boolean; code: number | null; out: Record<string, unknown>; stderr: string }> {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fixture('alone.ts'), JSON.stringify(c)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d))
  child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d))
  let code: number | null = null
  child.once('exit', (n) => (code = n))
  const closed = await new Promise<boolean>((done) => {
    const t = setTimeout(() => done(false), waitMs)
    child.once('close', () => {
      clearTimeout(t)
      done(true)
    })
  })
  if (!closed) {
    child.kill()
    await new Promise((done) => child.once('close', done))
  }
  const out: Record<string, unknown> = {}
  for (const line of stdout.split('\n')) {
    try {
      Object.assign(out, JSON.parse(line))
    } catch {
      // not the case's line
    }
  }
  return { exited: closed, code: closed ? code : null, out, stderr }
}

// Ends a process this test left, and waits until it is gone, so nothing it held outlives the test.
// Its pipes went to the engine's process, which has exited, so its going is all there is to wait
// for. One still there after the wait fails the test; nothing expires in silence.
async function endAndWait(pid: number): Promise<void> {
  if (!(pid > 0)) return
  try {
    process.kill(pid)
  } catch {
    return
  }
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await new Promise((done) => setTimeout(done, 50))
  }
  throw new Error(`process ${pid} was ended and is still there`)
}

// ---------- a throw after the checkout is taken ----------
for (const [what, script] of [['cannot be written', 'returns-bigint.js'], ['holds itself', 'returns-circular.js'], ['is a function', 'returns-function.js']] as const) {
  test(`a result that ${what} ends the run as unkept, not as a throw: the script returned, its last line written, the checkout given back`, async () => {
    const r = repo()
    const got = await guarded(r, script, () => ({ output: 'ok' }))
    assert.equal(got.end.how, 'unkept')
    assert.match('error' in got.end ? got.end.error : '', /the script's result could not be kept/)
    const lines = read(r.runDir)
    assert.deepEqual(lines.filter((l) => l.type === 'workflow_end').map((l) => l.how), ['returned'], 'the script itself returned')
    assert.equal(lines.at(-1)?.type, 'run_end')
    assert.equal(lines.at(-1)?.how, 'unkept')
    assert.equal(findLock(r.data, 'en_l1'), null, 'the checkout was given back')
  })
}

test('the engine failing to make the run known ends it as broke: the script never started, and the checkout is given back', async () => {
  const r = repo()
  // Where the run's small file goes is taken by a file, so the folder cannot be made.
  fs.writeFileSync(runsDir(r.data), 'in the way')
  const got = await guarded(r, 'two-calls.js', () => ({ output: 'ok' }))
  assert.equal(got.end.how, 'broke')
  const lines = read(r.runDir)
  assert.equal(lines.some((l) => l.type === 'workflow_start'), false)
  assert.equal(lines.at(-1)?.type, 'run_end')
  assert.equal(lines.at(-1)?.how, 'broke')
  assert.equal(got.seat.calls.length, 0)
  assert.equal(findLock(r.data, 'en_l1'), null)
})

test('the engine failing to keep a result ends the run as broke, while the script is in the journal as having returned', async () => {
  const r = repo()
  fs.mkdirSync(path.join(r.runDir, 'result.json'), { recursive: true })
  const got = await guarded(r, 'two-calls.js', () => ({ output: 'ok' }))
  assert.equal(got.end.how, 'broke')
  const lines = read(r.runDir)
  assert.deepEqual(lines.filter((l) => l.type === 'workflow_end').map((l) => l.how), ['returned'])
  assert.equal(lines.at(-1)?.how, 'broke')
  assert.equal(findLock(r.data, 'en_l1'), null)
})

test('a result that cannot be written: the engine process ends by itself, with the run ended and the checkout free', async () => {
  const r = repo()
  const got = await alone({ mode: 'run', runId: 'en_a1', script: fixture('returns-bigint.js'), args: r.args, runDir: r.runDir, cwd: r.dir, data: r.data })
  assert.equal(got.exited, true, 'nothing kept the process up')
  assert.equal(got.code, 0)
  assert.equal(got.out.how, 'unkept')
  assert.equal(types(r.runDir).at(-1), 'run_end')
  assert.equal(findLock(r.data, 'en_a1'), null)
})

test('an unawaited child workflow that throws does not take the engine down: the run ends in the ordinary way', async () => {
  const r = repo()
  const got = await alone({ mode: 'run', runId: 'en_a2', script: fixture('parent-unawaited.js'), args: { ...r.args, child: fixture('child-throws.js') }, runDir: r.runDir, cwd: r.dir, data: r.data })
  assert.equal(got.exited, true)
  assert.equal(got.code, 0, 'no unhandled rejection')
  assert.equal(got.out.how, 'returned')
  const lines = read(r.runDir)
  const child = lines.filter((l) => l.type === 'workflow_end' && l.trail === 'parent-unawaited/child-throws#1')
  assert.deepEqual(child.map((l) => l.how), ['threw'], "the child's throw is in the journal")
  assert.ok((child[0]?.seq ?? Infinity) < (lines.at(-1)?.seq ?? 0))
  assert.equal(lines.at(-1)?.type, 'run_end')
  assert.equal(findLock(r.data, 'en_a2'), null)
})

// ---------- a child workflow counts as pending ----------
test('an unawaited child workflow holds the run open: its call is made and ended before the run ends, with the checkout held', async () => {
  const r = repo()
  let heldDuring: string | null = null
  const got = await guarded(r, 'parent-unawaited.js', () => {
    heldDuring = (readLock(lockFile(r.data, r.dir)) as Lock | null)?.runId ?? null
    return { output: 'late answer', afterMs: 5 }
  }, { args: { ...r.args, child: fixture('child-late.js') } })
  assert.deepEqual(got.end, { how: 'returned', result: 'left early' })
  assert.equal(got.seat.calls.length, 1)
  assert.equal(heldDuring, 'en_l1', 'the checkout was still held when the child called its seat')
  await new Promise((done) => setTimeout(done, 100))
  const lines = read(r.runDir)
  const last = lines.at(-1) as Line
  assert.equal(last.type, 'run_end')
  // The child's own trail, its one call with its attempt, and its end: all before the run's.
  const trail = 'parent-unawaited/child-late#1'
  const reserved = lines.filter((l) => l.type === 'agent_reserved')
  assert.deepEqual(reserved.map((l) => [l.trail, l.label, l.attempt]), [[trail, 'late', 1]])
  const ended = lines.filter((l) => l.type === 'agent_end')
  assert.deepEqual(ended.map((l) => [l.key, l.attempt, l.ok]), [[reserved[0]?.key, 1, true]])
  const childEnd = lines.filter((l) => l.type === 'workflow_end' && l.trail === trail)
  assert.deepEqual(childEnd.map((l) => l.how), ['returned'])
  for (const l of [...reserved, ...ended, ...childEnd]) assert.ok(l.seq < last.seq)
  assert.equal(findLock(r.data, 'en_l1'), null)
})

test("nothing is written after the run's last line, even by a child still going", async () => {
  const dir = tmp('engine-run-')
  const stopper = new AbortController()
  setTimeout(() => stopper.abort(), 10)
  const end = await run({
    runId: 'en_l2', script: fixture('parent-unawaited.js'), args: { child: fixture('child-logs-late.js') }, argsFile: null, seats: { claude: fakeSeat('claude', () => ({ output: 'ok' })) },
    seatMap: {}, cap: 5, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: () => {}, signal: stopper.signal,
  })
  assert.deepEqual(end, { how: 'interrupted' })
  await new Promise((done) => setTimeout(done, 150))
  assert.equal(types(dir).at(-1), 'run_end')
})

// ---------- nothing is admitted once the run is ending ----------
test('a child started when the first child ends holds the run open: its call is made and in the books before the run ends', async () => {
  const r = repo()
  const g = globalThis as { __engineBarrier?: Promise<void> }
  let open!: () => void
  g.__engineBarrier = new Promise<void>((done) => (open = done))
  let ended = false
  const running = guarded(r, 'parent-chain.js', () => ({ output: 'held answer' }), { args: { ...r.args, a: fixture('child-quick.js'), b: fixture('child-held.js') } }).then((got) => {
    ended = true
    return got
  })
  try {
    // The second child is held at the barrier. The run must still be going, its checkout held.
    await new Promise((done) => setTimeout(done, 150))
    assert.equal(ended, false, 'the run did not end while the second child was still going')
    assert.equal(types(r.runDir).includes('run_end'), false)
    assert.equal(findLock(r.data, 'en_l1')?.runId, 'en_l1')
  } finally {
    open()
  }
  const got = await running
  delete g.__engineBarrier
  assert.deepEqual(got.end, { how: 'returned', result: 'left early' })
  assert.equal(got.seat.calls.length, 1)
  const lines = read(r.runDir)
  const last = lines.at(-1) as Line
  assert.equal(last.type, 'run_end')
  const trail = 'parent-chain/child-held#2'
  const reserved = lines.filter((l) => l.type === 'agent_reserved')
  assert.deepEqual(reserved.map((l) => [l.trail, l.label, l.attempt]), [[trail, 'held', 1]])
  const callEnds = lines.filter((l) => l.type === 'agent_end')
  assert.deepEqual(callEnds.map((l) => [l.key, l.attempt, l.ok]), [[reserved[0]?.key, 1, true]])
  assert.deepEqual(lines.filter((l) => l.type === 'workflow_end').map((l) => [l.trail, l.how]), [
    ['parent-chain', 'returned'], ['parent-chain/child-quick#1', 'returned'], [trail, 'returned'],
  ])
  for (const l of [...reserved, ...callEnds]) assert.ok(l.seq < last.seq)
  assert.equal(findLock(r.data, 'en_l1'), null)
})

test('a call or a child started after the run began to end is refused, and said', async () => {
  let open = (): void => {}
  const g = globalThis as { lateTimerGate?: Promise<void> }
  g.lateTimerGate = new Promise<void>((done) => (open = done))
  try {
    const got = await bare('late-timer.js', () => ({ output: 'ok' }), { args: { child: fixture('child.js') } })
    assert.deepEqual(got.end, { how: 'returned', result: 'done' })
    open()
    await new Promise((done) => setTimeout(done, 150))
    assert.equal(got.seat.calls.length, 0, 'no seat was called after the run ended')
    assert.ok(got.said.some((l) => /refused/.test(l) && /late/.test(l)), got.said.join('\n'))
    assert.ok(got.said.some((l) => /refused/.test(l) && /child\.js/.test(l)), got.said.join('\n'))
    assert.equal(types(got.dir).at(-1), 'run_end')
    assert.equal(types(got.dir).filter((t) => t === 'workflow_start').length, 1, 'the child never started')
  } finally {
    delete g.lateTimerGate
  }
})

// ---------- a seat that may still be running ----------
test('a seat the engine could not end keeps the checkout held, and clear lists it', async () => {
  const r = repo()
  const stopper = new AbortController()
  setTimeout(() => stopper.abort(), 40)
  const got = await guarded(r, 'throws.js', () => ({ never: true, unendable: true }), { signal: stopper.signal })
  assert.deepEqual(got.end, { how: 'interrupted' })
  const lines = read(r.runDir)
  assert.equal(lines.at(-1)?.type, 'run_end')
  const ended = lines.filter((l) => l.type === 'agent_end')
  assert.deepEqual(ended.map((l) => [l.attempt, l.unended]), [[1, true]], 'the journal says it may still be running')
  assert.equal(findLock(r.data, 'en_l1')?.runId, 'en_l1', 'the checkout is not given back')
  assert.ok(got.said.some((s) => /not given back/.test(s) && /clear en_l1/.test(s)))
  const report = await clearReport(r.data, 'en_l1')
  assert.ok(report !== null && !('failed' in report))
  assert.equal(report?.ended, true)
  assert.deepEqual(report?.open.map((c) => [c.label, c.attempt, c.unended, typeof c.pid]), [['only', 1, true, 'number']])
  assert.match(liveness(report!), /not running/)
  // The next run is refused until the developer releases it.
  const next = await take(r.data, other(r))
  assert.ok('refused' in next)
  assert.match(next.refused, /left by run en_l1, which is not running/)
  assert.deepEqual(await releaseIfGone(r.data, 'en_l1'), { how: 'released' })
  const after = await take(r.data, other(r))
  assert.ok(!('refused' in after))
  await after.letGo()
})

test('a lock file lost while a seat the engine could not end may still be running: a record stays in the checkout, and the next take is refused until clear --release', { timeout: BOUND_MS }, async () => {
  const r = repo()
  const got = await guarded(r, 'two-calls.js', (_req, nth) => {
    if (nth === 1) fs.rmSync(lockFile(r.data, r.dir))
    return { never: true, unendable: true }
  }, { touchMs: 20 })
  assert.equal(got.end.how, 'interrupted')
  assert.match(String('reason' in got.end ? got.end.reason : ''), /checkout was taken/)
  assert.deepEqual(read(r.runDir).filter((l) => l.type === 'agent_end').map((l) => [l.attempt, l.unended]), [[1, true]])
  assert.equal(readLock(lockFile(r.data, r.dir)), null, 'the lock file is not put back')
  assert.ok(got.said.some((s) => /clear en_l1 --cwd/.test(s)), got.said.join('\n'))
  // The next run is refused, though its lock file is gone.
  const next = await take(r.data, other(r))
  assert.ok('refused' in next, 'the checkout was had while a seat may still be running')
  assert.match(next.refused, /left by run en_l1, which is not running/)
  assert.match(next.refused, /could not end/)
  // clear finds it by the checkout, lists the call, and releases it on the developer's word.
  const report = await clearReport(r.data, 'en_l1', r.dir)
  assert.ok(report !== null && !('failed' in report), JSON.stringify(report))
  assert.deepEqual(report.open.map((c) => [c.label, c.unended]), [['first', true]])
  assert.match(String(report.reason), /could not end/)
  assert.deepEqual(await releaseIfGone(r.data, 'en_l1', r.dir), { how: 'released' })
  const after = await take(r.data, other(r))
  assert.ok(!('refused' in after), JSON.stringify(after))
  await after.letGo()
})

test('a seat that ends in the ordinary way leaves nothing open, and the checkout is given back', async () => {
  const r = repo()
  const stopper = new AbortController()
  setTimeout(() => stopper.abort(), 40)
  const got = await guarded(r, 'throws.js', () => ({ never: true }), { signal: stopper.signal })
  assert.deepEqual(got.end, { how: 'interrupted' })
  const ended = read(r.runDir).filter((l) => l.type === 'agent_end')
  assert.deepEqual(ended.map((l) => [l.attempt, l.ok, l.unended]), [[1, false, undefined]])
  assert.equal(findLock(r.data, 'en_l1'), null)
})

test('a seat given up on keeps its slot: no other call starts in its place while it may still be running', async () => {
  const stopper = new AbortController()
  setTimeout(() => stopper.abort(), 200)
  const got = await bare('fan.js', (_req, nth) => (nth === 1 ? { unendable: true, afterMs: 5 } : { output: 'ok' }), { args: { labels: ['a', 'b'] }, maxAtOnce: 1, signal: stopper.signal })
  assert.deepEqual(got.end, { how: 'interrupted' })
  assert.equal(got.seat.calls.length, 1, 'the second call never started')
  assert.deepEqual(read(got.dir).filter((l) => l.type === 'agent_end').map((l) => [l.attempt, l.unended]), [[1, true]])
  assert.ok(got.said.some((l) => /slot/.test(l)), got.said.join('\n'))
})

test('a seat given up on: its process ends by itself and is not held up by what the seat left running', async () => {
  const dir = tmp('engine-alone-')
  const got = await alone({ mode: 'orphan', outFile: path.join(dir, 'events.jsonl') })
  const grandchild = Number(got.out.grandchild)
  try {
    assert.equal(got.exited, true, 'the pipe the grandchild holds did not keep the process up')
    assert.equal(got.code, 0, 'no late write failed uncaught')
    assert.deepEqual([got.out.aborted, got.out.unended], [true, true])
  } finally {
    await endAndWait(grandchild)
  }
})

test('ending a process with no taskkill to be found neither throws nor ends the engine', { skip: process.platform !== 'win32' }, async () => {
  const got = await alone({ mode: 'kill-without-taskkill' })
  assert.equal(got.exited, true)
  assert.equal(got.code, 0)
  assert.equal(got.out.survived, true)
})

// ---------- promises nothing waited for ----------
test('a promise the script leaves failing with nothing waiting for it does not take the engine down, and is noted', async () => {
  const r = repo()
  const got = await alone({ mode: 'run', runId: 'en_a3', script: fixture('stray-rejection.js'), args: r.args, runDir: r.runDir, cwd: r.dir, data: r.data })
  assert.equal(got.exited, true)
  assert.equal(got.code, 0)
  assert.equal(got.out.how, 'returned')
  const lines = read(r.runDir)
  assert.equal(lines.filter((l) => l.type === 'log' && /a stray failure/.test(String(l.message))).length, 1)
  assert.equal(lines.at(-1)?.type, 'run_end')
  assert.equal(findLock(r.data, 'en_a3'), null)
})

test('a script that leaves a promise failing and returns at once: the failure is noted before the run ends', async () => {
  const r = repo()
  const got = await alone({ mode: 'run', runId: 'en_a4', script: fixture('stray-return.js'), args: r.args, runDir: r.runDir, cwd: r.dir, data: r.data })
  assert.equal(got.exited, true)
  assert.equal(got.code, 0)
  assert.equal(got.out.how, 'returned')
  assert.doesNotMatch(got.stderr, /a stray failure/, 'it was noted by the run, not after it')
  const lines = read(r.runDir)
  assert.equal(lines.filter((l) => l.type === 'log' && /a stray failure/.test(String(l.message))).length, 1)
  assert.equal(lines.at(-1)?.type, 'run_end')
})

test("a run installs no catch of its own for promises nothing waited for: one run cannot note another run's failure", async () => {
  const before = process.listenerCount('unhandledRejection')
  let during = -1
  await bare('two-calls.js', () => {
    during = process.listenerCount('unhandledRejection')
    return { output: 'ok' }
  })
  assert.equal(during, before)
  assert.equal(process.listenerCount('unhandledRejection'), before)
})

test("the process's one catch for strays is taken away when the run is over, and keeps no note of it", () => {
  const before = process.listenerCount('unhandledRejection')
  const c = catchStrays()
  assert.equal(process.listenerCount('unhandledRejection'), before + 1)
  const noted: unknown[] = []
  c.strays((e) => noted.push(e))
  // Handed one as Node would hand it, without failing this test through the runner's own catch.
  const added = process.listeners('unhandledRejection').at(-1) as (e: unknown, p: Promise<unknown>) => void
  added(new Error('during'), Promise.resolve())
  c.done()
  assert.equal(process.listenerCount('unhandledRejection'), before)
  assert.deepEqual(noted.map((e) => (e as Error).message), ['during'])
})

test('a child workflow whose file cannot be loaded is in the journal, not swallowed', async () => {
  const missing = path.join(tmp('engine-gone-'), 'no-such-child.js')
  const got = await bare('parent-missing.js', () => ({ output: 'ok' }), { args: { child: missing } })
  assert.deepEqual(got.end, { how: 'returned', result: 'left early' })
  const lines = read(got.dir)
  const said = lines.filter((l) => l.type === 'log' && String(l.message).includes('no-such-child.js'))
  assert.equal(said.length, 1)
  assert.match(String(said[0]?.message), /could not be loaded/)
  assert.ok((said[0]?.seq ?? Infinity) < (lines.at(-1)?.seq ?? 0))
})

// ---------- a throw inside a call ----------
test('a call whose reservation cannot be written does not leave the run waiting: the process ends by itself and the checkout is free', async () => {
  const r = repo()
  const got = await alone({ mode: 'run', runId: 'en_a5', script: fixture('bad-phase.js'), args: r.args, runDir: r.runDir, cwd: r.dir, data: r.data }, 8000)
  assert.equal(got.exited, true, 'nothing kept the process up')
  assert.equal(got.code, 0)
  assert.equal(got.out.how, 'broke', "the engine's own write failed: the script did not throw")
  const lines = read(r.runDir)
  assert.equal(lines.some((l) => l.type === 'workflow_end'), false, 'the script was handed nothing')
  assert.deepEqual(lines.map((l) => l.seq), lines.map((_, i) => i + 1), 'no number was lost to the failed write')
  assert.equal(lines.at(-1)?.type, 'run_end')
  assert.equal(findLock(r.data, 'en_a5'), null)
})

// ---------- the checkout taken away ----------
const other = (r: Repo): Lock => ({ runId: 'en_B', repo: r.dir, runDir: r.runDir, pid: process.pid, startedAt: new Date().toISOString(), touchedAt: new Date().toISOString() })

// With the pipe, a live owner's lock is never released or taken: its lock file changes under it
// only by hand.
const replaceByHand = (r: Repo): void => fs.writeFileSync(lockFile(r.data, r.dir), JSON.stringify(other(r), null, 2))

test('a run whose lock file was deleted by hand stops: no new call, and it ends interrupted saying why, putting nothing back', { timeout: BOUND_MS }, async () => {
  const r = repo()
  const got = await guarded(r, 'two-calls.js', (_req, nth) => {
    if (nth === 1) fs.rmSync(lockFile(r.data, r.dir))
    return { output: 'ok', afterMs: 150 }
  }, { touchMs: 20 })
  assert.equal(got.end.how, 'interrupted')
  assert.match(String('reason' in got.end ? got.end.reason : ''), /checkout was taken/)
  assert.equal(got.seat.calls.length, 1, 'no new call was started')
  const lines = read(r.runDir)
  assert.equal(lines.at(-1)?.how, 'interrupted')
  assert.match(String(lines.at(-1)?.reason), /checkout was taken/)
  assert.equal(readLock(lockFile(r.data, r.dir)), null, 'the lock was not put back')
})

test("a run whose lock file was replaced by hand stops, and leaves the other run's lock untouched", { timeout: BOUND_MS }, async () => {
  const r = repo()
  const got = await guarded(r, 'two-calls.js', (_req, nth) => {
    if (nth === 1) replaceByHand(r)
    return { output: 'ok', afterMs: 150 }
  }, { touchMs: 20 })
  assert.equal(got.end.how, 'interrupted')
  assert.match(String('reason' in got.end ? got.end.reason : ''), /checkout was taken/)
  assert.equal(got.seat.calls.length, 1)
  assert.equal((readLock(lockFile(r.data, r.dir)) as Lock).runId, 'en_B', "the other run's lock is still there")
})

test('a run whose lock was lost ends the seats it started, within the bounded wait', { timeout: BOUND_MS }, async () => {
  const r = repo()
  const got = await guarded(r, 'two-calls.js', (_req, nth) => {
    if (nth === 1) replaceByHand(r)
    return { never: true }
  }, { touchMs: 20 })
  assert.equal(got.end.how, 'interrupted')
  const lines = read(r.runDir)
  assert.deepEqual(lines.filter((l) => l.type === 'agent_end').map((l) => [l.attempt, l.ok, l.error]), [[1, false, 'ended by the engine']])
  assert.equal(got.seat.calls.length, 1)
  assert.equal((readLock(lockFile(r.data, r.dir)) as Lock).runId, 'en_B')
})

test('a lost checkout keeps its reason in the run\'s end, though the developer began ending the run first', { timeout: BOUND_MS }, async () => {
  const r = repo()
  const stopper = new AbortController()
  // A seat that takes a while to end. While it ends, its lock file is replaced by hand.
  const slow: Seat = {
    name: 'claude',
    run: (req) => {
      req.onStart?.(4242)
      return new Promise<SeatResult>((done) => {
        req.signal?.addEventListener('abort', () => {
          replaceByHand(r)
          setTimeout(() => done({ ok: false, output: null, session: null, usage: null, costUsd: null, ms: 0, denials: 0, started: true, error: 'ended by the engine' }), 300)
        }, { once: true })
      })
    },
  }
  setTimeout(() => stopper.abort(), 30)
  const end = await run({
    runId: 'en_l1', script: fixture('two-calls.js'), args: r.args, argsFile: null, seats: { claude: slow }, seatMap: {}, cap: 5, runDir: r.runDir, cwd: r.dir, extraDirs: [],
    timeoutMs: 5000, say: () => {}, guard: guard(r.data), signal: stopper.signal, touchMs: 20,
  })
  assert.equal(end.how, 'interrupted')
  assert.match(String('reason' in end ? end.reason : ''), /checkout was taken/)
  assert.match(String(read(r.runDir).at(-1)?.reason), /checkout was taken/)
  assert.equal((readLock(lockFile(r.data, r.dir)) as Lock).runId, 'en_B')
  assert.equal(await whoHolds(r.data, r.dir), null)
})

// ---------- the engine's own write failing inside a call ----------
// Makes the journal's writes of one type fail, as a disk that says no would.
function failing(type: string): () => void {
  const append = Journal.prototype.append
  Journal.prototype.append = function (text: string) {
    if (text.includes(`"type":"${type}"`)) throw new Error(`the disk refused ${type}`)
    append.call(this, text)
  }
  return () => {
    Journal.prototype.append = append
  }
}

test('a reservation that cannot be written ends the run as broke: the script is handed nothing, nothing starts, the checkout is given back', { timeout: BOUND_MS }, async () => {
  const r = repo()
  const restore = failing('agent_reserved')
  let got: Awaited<ReturnType<typeof guarded>>
  try {
    got = await guarded(r, 'two-calls.js', () => ({ output: 'ok' }))
  } finally {
    restore()
  }
  assert.equal(got.end.how, 'broke')
  assert.match('error' in got.end ? got.end.error : '', /the disk refused agent_reserved/)
  assert.equal(got.seat.calls.length, 0)
  const lines = read(r.runDir)
  assert.equal(lines.filter((l) => l.type === 'agent_start').length, 0)
  assert.equal(lines.some((l) => l.type === 'workflow_end'), false, 'the script was handed nothing: no throw and no null')
  assert.equal(lines.at(-1)?.type, 'run_end')
  assert.equal(lines.at(-1)?.how, 'broke')
  assert.equal(findLock(r.data, 'en_l1'), null)
})

test('a reservation that cannot be written inside parallel is not made a null for the branch', { timeout: BOUND_MS }, async () => {
  const r = repo()
  const restore = failing('agent_reserved')
  let got: Awaited<ReturnType<typeof guarded>>
  try {
    got = await guarded(r, 'fan.js', () => ({ output: 'ok' }), { args: { ...r.args, labels: ['a', 'b'] } })
  } finally {
    restore()
  }
  assert.equal(got.end.how, 'broke')
  const lines = read(r.runDir)
  assert.equal(lines.some((l) => l.type === 'log' && /parallel branch threw|fan returned/.test(String(l.message))), false, lines.map((l) => JSON.stringify(l)).join('\n'))
  assert.equal(lines.at(-1)?.how, 'broke')
  assert.equal(findLock(r.data, 'en_l1'), null)
})

test("a process's start that cannot be written ends the run as broke, from inside the process's own callback", { timeout: BOUND_MS }, async () => {
  const r = repo()
  const restore = failing('agent_start')
  let end: Awaited<ReturnType<typeof run>>
  try {
    end = await run({
      runId: 'en_l1', script: fixture('two-calls.js'), args: r.args, argsFile: null, seats: { claude: claudeSeat({ bin: process.execPath }) }, seatMap: {}, cap: 5, runDir: r.runDir, cwd: r.dir, extraDirs: [],
      timeoutMs: 5000, say: () => {}, guard: guard(r.data),
    })
  } finally {
    restore()
  }
  assert.equal(end.how, 'broke')
  assert.match('error' in end ? end.error : '', /the disk refused agent_start/)
  const lines = read(r.runDir)
  assert.equal(lines.filter((l) => l.type === 'agent_reserved').length, 1, 'no second call was made')
  assert.equal(lines.some((l) => l.type === 'workflow_end'), false)
  assert.equal(lines.at(-1)?.how, 'broke')
  assert.equal(findLock(r.data, 'en_l1'), null)
})

// ---------- the cap with a slot held ----------
test('a cap met while the one slot is held by a seat given up on: the run ends capped, with the checkout held', { timeout: BOUND_MS }, async () => {
  const r = repo()
  const got = await guarded(r, 'two-calls.js', (_req, nth) => (nth === 1 ? { unendable: true, afterMs: 5 } : { output: 'ok' }), { cap: 1, maxAtOnce: 1 })
  assert.deepEqual(got.end, { how: 'capped' })
  assert.equal(got.seat.calls.length, 1)
  const lines = read(r.runDir)
  assert.deepEqual(lines.filter((l) => l.type === 'capped').map((l) => l.cap), [1])
  assert.equal(lines.at(-1)?.how, 'capped')
  assert.equal(findLock(r.data, 'en_l1')?.runId, 'en_l1', 'a seat may still be running: the checkout is not given back')
})

// ---------- strays at the end of a run, and after it ----------
test('a stray left by the last child to end is noted before the run ends', async () => {
  const r = repo()
  const got = await alone({ mode: 'run', runId: 'en_a6', script: fixture('parent-unawaited.js'), args: { ...r.args, child: fixture('child-stray.js') }, runDir: r.runDir, cwd: r.dir, data: r.data })
  assert.equal(got.exited, true)
  assert.equal(got.code, 0)
  assert.equal(got.out.how, 'returned')
  assert.doesNotMatch(got.stderr, /a late stray/, 'it was noted by the run, not after it')
  const lines = read(r.runDir)
  const noted = lines.filter((l) => l.type === 'log' && /a late stray/.test(String(l.message)))
  assert.equal(noted.length, 1, lines.map((l) => JSON.stringify(l)).join('\n'))
  assert.ok((noted[0]?.seq ?? Infinity) < (lines.at(-1)?.seq ?? 0))
  assert.equal(lines.at(-1)?.type, 'run_end')
})

test('a stray whose reason cannot be made a string is still noted, and does not take the engine down', async () => {
  const r = repo()
  const got = await alone({ mode: 'run', runId: 'en_a7', script: fixture('stray-bare.js'), args: r.args, runDir: r.runDir, cwd: r.dir, data: r.data })
  assert.equal(got.exited, true)
  assert.equal(got.code, 0, got.stderr)
  assert.equal(got.out.how, 'returned')
  const lines = read(r.runDir)
  assert.equal(lines.filter((l) => l.type === 'log' && /a promise nothing waited for failed/.test(String(l.message))).length, 1)
  assert.equal(lines.at(-1)?.type, 'run_end')
})

test("the process's catch for strays lasts the run only: one after the run's end goes to stderr, not to the run", async () => {
  const r = repo()
  const got = await alone({ mode: 'run', runId: 'en_a8', script: fixture('stray-after.js'), args: r.args, runDir: r.runDir, cwd: r.dir, data: r.data })
  assert.equal(got.exited, true)
  assert.equal(got.out.how, 'returned')
  assert.match(got.stderr, /a failure after the run/)
  const lines = read(r.runDir)
  assert.equal(lines.some((l) => /a failure after the run/.test(String(l.message))), false)
  assert.equal(lines.at(-1)?.type, 'run_end')
})

// ---------- a result JSON would change ----------
const NESTED = [['fn', false, 'result.items[1].x'], ['sym', false, 'result.items[1].x'], ['nan', false, 'result.items[1].x'], ['fn', true, 'result.items[1]'], ['undef', true, 'result.items[1]']] as const
const NAMED: Record<string, string> = { fn: 'a function', sym: 'a symbol', undef: 'undefined', nan: 'NaN' }
for (const [which, inArray, where] of NESTED) {
  test(`a result holding ${NAMED[which]} deep inside${inArray ? ' an array' : ''} is unkept, and the error says where`, async () => {
    const got = await bare('returns-nested.js', () => ({ output: 'ok' }), { args: { which, inArray } })
    assert.equal(got.end.how, 'unkept')
    const error = 'error' in got.end ? got.end.error : ''
    assert.ok(error.includes(where), error)
    assert.equal(read(got.dir).at(-1)?.how, 'unkept')
  })
}

// A property that is undefined is left out by JSON and reads the same either way: a wave that
// stops early returns a stop with no stopPoint, and the result is kept.
test('a result holding an undefined property deep inside is kept, the property left out', async () => {
  const got = await bare('returns-nested.js', () => ({ output: 'ok' }), { args: { which: 'undef', inArray: false } })
  assert.equal(got.end.how, 'returned')
  const saved = JSON.parse(fs.readFileSync(path.join(got.dir, 'result.json'), 'utf8'))
  assert.deepEqual(saved, { ok: true, items: [1, {}] })
})

// ---------- the checkout cannot be given back ----------
test('a checkout that cannot be given back at the end is said, on the console and in the journal before its end, and left for clear', { timeout: BOUND_MS }, async () => {
  const r = repo()
  const file = lockFile(r.data, r.dir)
  // Removing the lock fails, as a disk that says no would, for as long as the run lasts.
  const io = fs as { rmSync: typeof fs.rmSync }
  const rm = io.rmSync
  io.rmSync = ((p: fs.PathLike, o?: fs.RmOptions) => {
    if (path.resolve(String(p)) === path.resolve(file)) throw Object.assign(new Error('EBUSY: the disk refused'), { code: 'EBUSY' })
    rm(p, o)
  }) as typeof fs.rmSync
  let got: Awaited<ReturnType<typeof guarded>>
  try {
    got = await guarded(r, 'two-calls.js', () => ({ output: 'ok' }))
  } finally {
    io.rmSync = rm
  }
  assert.equal(got.end.how, 'returned')
  const lines = read(r.runDir)
  const said = lines.filter((l) => l.type === 'log' && /not given back/.test(String(l.message)))
  assert.equal(said.length, 1, lines.map((l) => JSON.stringify(l)).join('\n'))
  assert.match(String(said[0]?.message), /clear en_l1/)
  assert.match(String(said[0]?.message), /EBUSY/, "the disk's own error is said")
  assert.ok((said[0]?.seq ?? Infinity) < (lines.at(-1)?.seq ?? 0))
  assert.ok(got.said.some((l) => /not given back/.test(l)), got.said.join('\n'))
  assert.equal(findLock(r.data, 'en_l1')?.runId, 'en_l1', 'left for clear')
})
