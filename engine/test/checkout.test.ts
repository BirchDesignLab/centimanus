import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { test } from 'node:test'
// The server's own rules for its data folder and a lock's touch. The engine does not import them;
// this test does.
import { dataDir as serverDataDir } from '../../server/src/config.ts'
import { lockTouch } from '../../server/src/engine.ts'
import { clearReport, findLock, heldReason, journalSays, liveness, lockFile, openCalls, pipeName, pipeTiming, readLock, release, releaseIfGone, take, touch, whoHolds } from '../src/checkout.ts'
import type { ClearReport, Holding, Lock } from '../src/checkout.ts'
import { Journal } from '../src/journal.ts'
import { dataDir, locksDir } from '../src/paths.ts'
import { fixture, sh, tmp } from './helpers.ts'

const NOW = Date.parse('2026-11-24T12:00:00Z')
const lock = (repo: string, over: Partial<Lock> = {}): Lock => ({ runId: 'en_one', repo, runDir: path.join(repo, 'sandbox', 'engine', 'en_one'), pid: process.pid, startedAt: new Date(NOW).toISOString(), touchedAt: new Date(NOW).toISOString(), ...over })

// A throwaway git checkout: a run owns a checkout, and keeps a marker in its own git folder.
function checkout(): string {
  const dir = tmp('engine-repo-')
  sh(dir, 'init', '-q', '.')
  return dir
}
const markerOf = (repo: string): string => path.join(sh(repo, 'rev-parse', '--absolute-git-dir'), 'centimanus-checkout.json')
// The name the marker had before the rename (#121): a run that died before it may have left one.
const oldMarkerOf = (repo: string): string => path.join(sh(repo, 'rev-parse', '--absolute-git-dir'), 'onetool-checkout.json')

// Takes the checkout, or fails the test saying why it could not.
async function own(data: string, l: Lock): Promise<Holding> {
  const got = await take(data, l)
  if ('refused' in got) assert.fail(`the checkout was refused: ${got.refused}`)
  return got
}
// What clear found, or the test fails saying what it said instead.
async function report(data: string, runId: string | null, repo?: string): Promise<ClearReport> {
  const r = await clearReport(data, runId, repo)
  if (r === null || 'failed' in r) return assert.fail(`clear found nothing to report: ${JSON.stringify(r)}`)
  return r
}
// What a run that died leaves: its lock file, and no process holding the checkout.
function leave(data: string, l: Lock): void {
  fs.mkdirSync(locksDir(data), { recursive: true })
  fs.writeFileSync(lockFile(data, l.repo), JSON.stringify(l, null, 2))
}

// ---------- another process as the owner ----------
// Takes the checkout in a process of its own (fixtures/holder.ts) and waits for its first line.
// A process that says nothing in time is killed and the test fails: a hang is not waited out.
type Holder = { child: ChildProcess; first: { took: boolean; refused?: string; pid?: number }; lines: () => string[] }
const gone = (child: ChildProcess): boolean => child.exitCode !== null || child.signalCode !== null
async function holder(c: { data: string; repo: string; runId: string; then: 'hold' | 'stall' | 'end' | 'leave' }, limitMs = 15_000): Promise<Holder> {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fixture('holder.ts'), JSON.stringify(c)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let out = ''
  let err = ''
  child.stdout?.setEncoding('utf8').on('data', (d: string) => (out += d))
  child.stderr?.setEncoding('utf8').on('data', (d: string) => (err += d))
  const lines = () => out.split('\n').filter((l) => l.trim())
  // Settled once, on whichever comes first: its first line, its exit by code or by signal, or the
  // limit. The polling stops on every one of them.
  const first = await new Promise<string | null>((done) => {
    const settle = (v: string | null): void => {
      clearInterval(look)
      clearTimeout(t)
      done(v)
    }
    const t = setTimeout(() => settle(null), limitMs)
    const look = setInterval(() => {
      if (lines().length || gone(child)) settle(lines()[0] ?? null)
    }, 10)
  })
  if (first === null) {
    child.kill()
    assert.fail(`the holder said nothing in ${limitMs} ms: ${err}`)
  }
  return { child, first: JSON.parse(first), lines }
}
// Kills a holder hard and waits until it is gone. One that outlives the wait fails the test.
async function kill(h: Holder, limitMs = 10_000): Promise<void> {
  if (gone(h.child)) return
  const went = new Promise<boolean>((done) => {
    const t = setTimeout(() => done(false), limitMs)
    h.child.once('exit', () => {
      clearTimeout(t)
      done(true)
    })
  })
  h.child.kill('SIGKILL')
  assert.equal(await went, true, `the holder ${h.child.pid} was killed and is still there`)
}

test("the engine finds the inbox's data folder by the server's own rule", () => {
  const before = process.env.CENTIMANUS_DATA
  try {
    delete process.env.CENTIMANUS_DATA
    assert.equal(dataDir(), serverDataDir())
    process.env.CENTIMANUS_DATA = tmp('engine-data-')
    assert.equal(dataDir(), serverDataDir())
  } finally {
    if (before === undefined) delete process.env.CENTIMANUS_DATA
    else process.env.CENTIMANUS_DATA = before
  }
})

test('the same folder, spelled another way, is the same checkout: one pipe, one lock file', { skip: process.platform !== 'win32' && 'case is told apart off Windows' }, () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const lower = repo.toLowerCase()
  const upper = repo.toUpperCase()
  assert.notEqual(lower, upper)
  assert.equal(pipeName(data, lower), pipeName(data, upper))
  assert.equal(pipeName(data, repo), pipeName(data, `${repo.replace(/\\/g, '/')}/`))
  assert.match(pipeName(data, repo), /^\\\\\.\\pipe\\onetool-checkout-[0-9a-f]{20}$/)
  assert.equal(lockFile(data, lower), lockFile(data, upper))
  assert.notEqual(pipeName(data, repo), pipeName(data, tmp('engine-repo-')), 'another checkout is another pipe')
})

test('a junction to the checkout reaches the same pipe and lock file', () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const alias = path.join(tmp('engine-link-'), 'alias')
  fs.symlinkSync(repo, alias, 'junction')
  assert.equal(pipeName(data, alias), pipeName(data, repo))
  assert.equal(lockFile(data, alias), lockFile(data, repo))
})

test('distinct folders whose names lowercase alike have separate pipes and locks', (t) => {
  const data = tmp('engine-data-')
  const dir = tmp('engine-repo-')
  // Windows can keep a Latin K and the Kelvin sign apart, though both lowercase to k.
  const a = path.join(dir, process.platform === 'win32' ? 'K' : 'Foo')
  const b = path.join(dir, process.platform === 'win32' ? 'K' : 'foo')
  fs.mkdirSync(a)
  if (fs.existsSync(b)) return t.skip('this disk treats the two names as one')
  fs.mkdirSync(b)
  assert.notEqual(pipeName(data, a), pipeName(data, b))
  assert.notEqual(lockFile(data, a), lockFile(data, b))
})

test('two takes in one process: the second is refused and told who owns it', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  assert.equal(await heldReason(data, repo), null)
  const a = await own(data, lock(repo))
  try {
    const b = await take(data, lock(repo, { runId: 'en_two' }))
    assert.ok('refused' in b)
    assert.match(b.refused, new RegExp(`owned by run en_one, which is running \\(process ${process.pid}`))
    assert.match(String(await heldReason(data, repo)), /owned by run en_one, which is running/)
    assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_one', 'the first owner still holds it')
    assert.equal(await heldReason(data, checkout()), null, 'another checkout is free')
  } finally {
    await release(a)
  }
})

test('two processes: the second cannot take the checkout while the first holds it, and is told who holds it', { timeout: 30_000 }, async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const h = await holder({ data, repo, runId: 'en_far', then: 'hold' })
  try {
    assert.equal(h.first.took, true)
    const got = await take(data, lock(repo))
    assert.ok('refused' in got)
    assert.match(got.refused, new RegExp(`owned by run en_far, which is running \\(process ${h.child.pid}`))
    assert.deepEqual(await whoHolds(data, repo).then((a) => (typeof a === 'object' && a ? [a.runId, a.pid] : a)), ['en_far', h.child.pid])
    // Nor can it be had from a third process.
    const third = await holder({ data, repo, runId: 'en_third', then: 'end' })
    assert.equal(third.first.took, false)
    assert.match(String(third.first.refused), /owned by run en_far/)
  } finally {
    await kill(h)
  }
})

test('an owner killed hard: the pipe is free, its lock stays, a take is refused with its facts until clear --release, and then the checkout can be had', { timeout: 30_000 }, async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const h = await holder({ data, repo, runId: 'en_dead', then: 'hold' })
  assert.equal(h.first.took, true)
  await kill(h)
  assert.equal(await whoHolds(data, repo), null, 'the pipe was freed with the process')
  assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_dead', 'the lock file stays')
  const refused = await take(data, lock(repo))
  assert.ok('refused' in refused)
  assert.match(refused.refused, /left by run en_dead, which is not running/)
  assert.match(refused.refused, /npm run engine -- clear en_dead/)
  assert.equal(refused.refused, await heldReason(data, repo), 'preflight says it the same way')
  assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_dead', 'a refused take leaves the lock as it was')
  assert.match(liveness(await report(data, 'en_dead')), /not running/)
  assert.deepEqual(await releaseIfGone(data, 'en_dead'), { how: 'released' })
  assert.equal(readLock(lockFile(data, repo)), null)
  const next = await own(data, lock(repo, { runId: 'en_next' }))
  await release(next)
})

test("a run killed under one data folder holds its checkout under any other: a marker in the checkout's own git folder refuses the take until clear --release removes it and the lock file", { timeout: 30_000 }, async () => {
  const dataA = tmp('engine-data-')
  const dataB = tmp('engine-data-')
  const repo = checkout()
  const marker = markerOf(repo)
  const h = await holder({ data: dataA, repo, runId: 'en_dead', then: 'hold' })
  try {
    assert.equal(h.first.took, true)
    assert.ok(fs.existsSync(marker), "the owner keeps a marker in the checkout's own git folder")
    assert.equal(sh(repo, 'status', '--porcelain', '--ignored'), '', 'the marker leaves the tree clean')
  } finally {
    await kill(h)
  }
  const refused = await take(dataB, lock(repo))
  assert.ok('refused' in refused, 'a take under another data folder is refused')
  assert.match(refused.refused, /left by run en_dead, which is not running/)
  assert.equal(await heldReason(dataB, repo), refused.refused, 'preflight says it the same way')
  assert.equal(readLock(lockFile(dataB, repo)), null, 'nothing was written under the other data folder')
  // clear, from the other data folder, finds the run by its checkout.
  assert.equal(await clearReport(dataB, 'en_dead'), null, 'by run alone, the other data folder knows nothing of it')
  const r = await clearReport(dataB, 'en_dead', repo)
  assert.ok(r !== null && !('failed' in r))
  assert.equal(r.runId, 'en_dead')
  assert.match(liveness(r), /not running/)
  assert.deepEqual(await releaseIfGone(dataB, 'en_dead', repo), { how: 'released' })
  assert.equal(fs.existsSync(marker), false, 'the marker is removed')
  assert.equal(readLock(lockFile(dataA, repo)), null, 'and the lock file it names, under the first data folder')
  await release(await own(dataB, lock(repo, { runId: 'en_next' })))
  assert.equal(fs.existsSync(marker), false, 'a normal end removes the marker')
})

test('a take writes the marker under the new name, centimanus-checkout.json, and not the old one', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const h = await own(data, lock(repo))
  try {
    assert.ok(fs.existsSync(markerOf(repo)), 'the marker has the new name')
    assert.equal(fs.existsSync(oldMarkerOf(repo)), false, 'nothing is written under the old name')
  } finally {
    await release(h)
  }
  assert.equal(fs.existsSync(markerOf(repo)), false, 'a normal end removes it')
})

test('a marker under the old name, left by a run that died, still refuses a take until clear --release removes it', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const old = oldMarkerOf(repo)
  // What an engine from before the rename left: a marker, and the lock file it names.
  const dead = lock(repo, { runId: 'en_old', pid: 999_999_999 })
  leave(data, dead)
  fs.writeFileSync(old, JSON.stringify({ runId: 'en_old', pid: dead.pid, startedAt: dead.startedAt, repo, runDir: dead.runDir, lockFile: lockFile(data, repo) }, null, 2))
  fs.rmSync(lockFile(data, repo))
  const refused = await take(data, lock(repo))
  assert.ok('refused' in refused, 'an old-name marker holds the checkout')
  assert.match(refused.refused, /left by run en_old, which is not running/)
  assert.equal(await heldReason(data, repo), refused.refused, 'preflight says it the same way')
  assert.equal(fs.existsSync(markerOf(repo)), false, 'a refused take writes no marker')
  const r = await report(data, 'en_old', repo)
  assert.equal(r.runId, 'en_old')
  assert.equal(r.runDir, dead.runDir, 'clear reads the run folder from the old-name marker')
  assert.deepEqual(await releaseIfGone(data, 'en_old', repo), { how: 'released' })
  assert.equal(fs.existsSync(old), false, 'clear --release removes the old-name marker')
  await release(await own(data, lock(repo, { runId: 'en_next' })))
})

test('markers under both names: both hold the checkout, and clear --release removes both', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const m = { runId: 'en_old', pid: 999_999_999, startedAt: new Date(NOW).toISOString(), repo, runDir: path.join(repo, 'sandbox', 'engine', 'en_old'), lockFile: lockFile(data, repo) }
  fs.writeFileSync(oldMarkerOf(repo), JSON.stringify(m))
  fs.writeFileSync(markerOf(repo), JSON.stringify(m))
  assert.match(String(await heldReason(data, repo)), /left by run en_old/)
  assert.deepEqual(await releaseIfGone(data, null, repo), { how: 'released' })
  assert.equal(fs.existsSync(oldMarkerOf(repo)) || fs.existsSync(markerOf(repo)), false, 'both are removed')
  // Only the old one, damaged: it still holds, and release removes it.
  fs.writeFileSync(oldMarkerOf(repo), 'not a marker')
  assert.match(String(await heldReason(data, repo)), /cannot be read/)
  assert.deepEqual(await releaseIfGone(data, null, repo), { how: 'released' })
  assert.equal(fs.existsSync(oldMarkerOf(repo)), false)
  await release(await own(data, lock(repo)))
})

test('each worktree of a repo is a checkout of its own, with a marker in its own git folder', async () => {
  const data = tmp('engine-data-')
  const main = checkout()
  fs.writeFileSync(path.join(main, 'README.md'), 'a repo\n')
  sh(main, 'add', '.')
  sh(main, 'commit', '-q', '-m', 'init')
  const wt = path.join(tmp('engine-wt-'), 'wt')
  sh(main, 'worktree', 'add', '-q', wt)
  assert.notEqual(markerOf(main), markerOf(wt))
  const a = await own(data, lock(main))
  const b = await own(data, lock(wt, { runId: 'en_two' }))
  try {
    assert.ok(fs.existsSync(markerOf(main)) && fs.existsSync(markerOf(wt)))
    assert.equal(sh(wt, 'status', '--porcelain'), '', "the worktree's marker leaves its tree clean")
  } finally {
    await release(a)
    await release(b)
  }
  assert.equal(fs.existsSync(markerOf(main)) || fs.existsSync(markerOf(wt)), false)
})

test('a stalled live owner: clear --release refuses, and says it is alive and not answering', { timeout: 30_000 }, async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const h = await holder({ data, repo, runId: 'en_stuck', then: 'stall' })
  try {
    assert.equal(h.first.took, true)
    // Its loop is blocked from a moment after its line.
    await new Promise((done) => setTimeout(done, 400))
    assert.equal(await whoHolds(data, repo), 'silent')
    const r = await report(data, 'en_stuck')
    assert.match(liveness(r), /alive, not answering/)
    assert.doesNotMatch(liveness(r), /not running/)
    const done = await releaseIfGone(data, 'en_stuck')
    assert.equal(done.how, 'alive')
    assert.match('says' in done ? done.says : '', /not answering/)
    assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_stuck', 'not released')
    const got = await take(data, lock(repo))
    assert.ok('refused' in got)
    assert.match(got.refused, /did not answer in time/)
  } finally {
    await kill(h)
  }
})

test('a pipe that never answers counts as a live owner and leaves both records', { timeout: 5000 }, async () => {
  const data = tmp('engine-data-')
  const a = await own(data, lock(checkout()))
  await a.letGo()
  const silent = net.createServer((c) => c.on('error', () => {}).resume())
  await new Promise<void>((done, fail) => silent.once('error', fail).listen(a.pipe, done))
  const before = pipeTiming.answerMs
  try {
    pipeTiming.answerMs = 25
    assert.equal((await report(data, 'en_one')).owner, 'silent')
    assert.equal((await releaseIfGone(data, 'en_one')).how, 'alive')
    assert.deepEqual(readLock(a.file), a.lock)
    assert.ok(fs.existsSync(a.marker))
  } finally {
    pipeTiming.answerMs = before
    silent.close()
  }
})

test('clear exits promptly without releasing a stalled owner with every pipe instance busy', { skip: process.platform !== 'win32' }, async () => {
  const data = tmp('engine-data-')
  const a = await own(data, lock(checkout()))
  const clients: number[] = []
  try {
    // Fill the listener without yielding. While spawnSync waits, this owner cannot answer
    // or accept another connection. Check that clear itself exits, even after it prints.
    assert.throws(() => {
      while (clients.length < 64) clients.push(fs.openSync(a.pipe, 'r+'))
    }, { code: 'EBUSY' })
    const main = path.join(import.meta.dirname, '../src/main.ts')
    const clear = spawnSync(process.execPath, [main, 'clear', 'en_one', '--release'], {
      env: { ...process.env, CENTIMANUS_DATA: data }, encoding: 'utf8', windowsHide: true, timeout: 6000,
    })
    assert.ifError(clear.error)
    assert.equal(clear.status, 1, clear.stderr)
    assert.match(clear.stdout, /alive, not answering/)
    assert.match(clear.stdout, /Not released/)
    assert.deepEqual(readLock(a.file), a.lock)
    assert.ok(fs.existsSync(a.marker))
  } finally {
    for (const fd of clients) fs.closeSync(fd)
    await release(a)
  }
})

test('a live owner in this process is not released by clear either', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  try {
    const done = await releaseIfGone(data, 'en_one')
    assert.equal(done.how, 'alive')
    assert.match('says' in done ? done.says : '', new RegExp(`running \\(process ${process.pid}`))
    assert.match(liveness(await report(data, 'en_one')), /it is running/)
    assert.equal(findLock(data, 'en_one')?.runId, 'en_one')
  } finally {
    await release(a)
  }
})

test('a normal end leaves no lock file and a free pipe, in this process and in another', { timeout: 30_000 }, async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  assert.deepEqual(await release(a), { how: 'released' })
  assert.equal(readLock(lockFile(data, repo)), null)
  assert.equal(await whoHolds(data, repo), null)
  assert.deepEqual(fs.readdirSync(locksDir(data)), [], 'nothing is left in the locks folder')

  const h = await holder({ data, repo, runId: 'en_far', then: 'end' })
  const exited = await new Promise<boolean>((done) => {
    if (h.child.exitCode !== null) return done(true)
    const t = setTimeout(() => done(false), 10_000)
    h.child.once('exit', () => {
      clearTimeout(t)
      done(true)
    })
  })
  if (!exited) await kill(h)
  assert.equal(exited, true, 'a process that gave the checkout back ends by itself: the pipe does not keep it alive')
  assert.ok(h.lines().some((l) => /"released":"released"/.test(l)), h.lines().join('\n'))
  assert.equal(readLock(lockFile(data, repo)), null)
  assert.equal(await whoHolds(data, repo), null)
  await release(await own(data, lock(repo)))
})

test('a process that took the checkout and left its listener open ends by itself: the pipe never keeps it alive', { timeout: 30_000 }, async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const h = await holder({ data, repo, runId: 'en_left', then: 'leave' })
  assert.equal(h.first.took, true)
  const exited = await new Promise<boolean>((done) => {
    if (gone(h.child)) return done(true)
    const t = setTimeout(() => done(false), 10_000)
    h.child.once('exit', () => {
      clearTimeout(t)
      done(true)
    })
  })
  if (!exited) await kill(h)
  assert.equal(exited, true, 'the process with its listener still open did not end by itself')
  assert.equal(await whoHolds(data, repo), null)
})

test('a release lets the pipe go at once, though a client connected and never read its answer', { timeout: 30_000 }, async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  const client = spawn(process.execPath, [fixture('asker-stalled.mjs'), pipeName(data, repo)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let out = ''
  client.stdout?.setEncoding('utf8').on('data', (d: string) => (out += d))
  const wait = (ms: number) => new Promise<'late'>((done) => setTimeout(() => done('late'), ms).unref())
  try {
    const said = await Promise.race([new Promise<string>((done) => client.stdout?.once('data', () => setTimeout(() => done(out), 20))), wait(10_000)])
    assert.match(said, /connected/, `the client did not connect: ${said}`)
    // The owner has it, and has answered into a pipe nobody reads.
    await new Promise((done) => setTimeout(done, 300))
    const released = await Promise.race([release(a), wait(5000)])
    assert.deepEqual(released, { how: 'released' }, 'the release waited on a client that never reads')
    const next = await Promise.race([take(data, lock(repo, { runId: 'en_two' })), wait(5000)])
    assert.ok(next !== 'late' && !('refused' in next), `the checkout could not be had at once: ${JSON.stringify(next)}`)
    await release(next)
  } finally {
    client.kill('SIGKILL')
    if (!gone(client)) await Promise.race([new Promise((done) => client.once('exit', done)), wait(10_000)])
    await a.letGo()
  }
})

test('a normal end lets the pipe go though someone asking it is still connected', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  // One that asked and never hung up.
  const asker = net.connect({ path: pipeName(data, repo), allowHalfOpen: true })
  asker.on('error', () => {})
  await new Promise((done) => asker.once('data', done))
  try {
    assert.deepEqual(await release(a), { how: 'released' })
    assert.equal(await whoHolds(data, repo), null)
    await release(await own(data, lock(repo, { runId: 'en_two' })))
  } finally {
    asker.destroy()
  }
})

test('an owner let go without giving back (a seat may still be running): its lock stays, and the next take is refused until clear --release', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  await a.letGo()
  assert.equal(await whoHolds(data, repo), null, 'the pipe is free')
  assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_one', 'the lock stays')
  const got = await take(data, lock(repo, { runId: 'en_two' }))
  assert.ok('refused' in got)
  assert.match(got.refused, /left by run en_one, which is not running/)
  assert.deepEqual(await releaseIfGone(data, 'en_one'), { how: 'released' })
  await release(await own(data, lock(repo, { runId: 'en_two' })))
})

test('a touch moves the time on, and the inbox reads it from the lock file as before', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  try {
    assert.equal(touch(a, NOW + 10_000), 'touched')
    const read = readLock(lockFile(data, repo)) as Lock
    assert.equal(read.touchedAt, new Date(NOW + 10_000).toISOString())
    assert.deepEqual([read.runId, read.pid, read.repo], ['en_one', process.pid, repo])
    assert.equal(lockTouch(fs.readFileSync(lockFile(data, repo), 'utf8'), 'en_one'), NOW + 10_000, "the server's reader")
    assert.deepEqual(fs.readdirSync(locksDir(data)).filter((n) => n.endsWith('.tmp')), [], 'no half-written file is left')
    // The owner's answer says the touch too.
    const ans = await whoHolds(data, repo)
    assert.equal(typeof ans === 'object' && ans ? ans.touchedAt : ans, new Date(NOW + 10_000).toISOString())
  } finally {
    await release(a)
  }
})

test('a lock file deleted or replaced by hand under its owner: the touch says lost and puts nothing back', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  try {
    fs.rmSync(lockFile(data, repo))
    assert.equal(touch(a, NOW + 10_000), 'lost')
    assert.equal(readLock(lockFile(data, repo)), null)
    leave(data, lock(repo, { runId: 'en_other' }))
    assert.equal(touch(a, NOW + 20_000), 'lost')
    assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_other', 'not written over')
    // Its release removes nothing that is not its own, and says why.
    const r = await release(a)
    assert.equal(r.how, 'not held')
    assert.match('why' in r ? r.why : '', /en_other/)
    assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_other')
    assert.equal(await whoHolds(data, repo), null, 'the pipe is let go all the same')
  } finally {
    await a.letGo()
  }
})

test('a touch that cannot write says it failed, and is not counted as a touch', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  try {
    // The file a touch writes first is in the way.
    fs.mkdirSync(`${lockFile(data, repo)}.${process.pid}.tmp`)
    assert.equal(touch(a, NOW + 10_000), 'failed')
    assert.equal((readLock(lockFile(data, repo)) as Lock).touchedAt, a.lock.touchedAt, 'the lock still says the last touch that took')
  } finally {
    fs.rmSync(`${lockFile(data, repo)}.${process.pid}.tmp`, { recursive: true, force: true })
    await release(a)
  }
})

// Makes removing `file` fail, as a disk that says no would. Gives back a way to undo it.
function refuseRemoving(file: string, code: string): () => void {
  const io = fs as { rmSync: typeof fs.rmSync }
  const rm = io.rmSync
  io.rmSync = ((p: fs.PathLike, o?: fs.RmOptions) => {
    if (path.resolve(String(p)) === path.resolve(file)) throw Object.assign(new Error(`${code}: the disk refused`), { code })
    rm(p, o)
  }) as typeof fs.rmSync
  return () => {
    io.rmSync = rm
  }
}

test("a release that cannot read or remove its lock says it failed, with the disk's error, and leaves the lock", async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const file = lockFile(data, repo)
  // Removing fails.
  const a = await own(data, lock(repo))
  let restore = refuseRemoving(file, 'EBUSY')
  let r: Awaited<ReturnType<typeof release>>
  try {
    r = await release(a)
  } finally {
    restore()
  }
  assert.equal(r.how, 'failed')
  assert.match('error' in r ? r.error : '', /EBUSY/)
  assert.equal((readLock(file) as Lock).runId, 'en_one', 'the lock is left')
  assert.equal(await whoHolds(data, repo), null, 'and the pipe is let go')
  // clear --release, the same.
  restore = refuseRemoving(file, 'EPERM')
  let c: Awaited<ReturnType<typeof releaseIfGone>>
  try {
    c = await releaseIfGone(data, 'en_one')
  } finally {
    restore()
  }
  assert.equal(c.how, 'failed')
  assert.match('error' in c ? c.error : '', /EPERM/)
  assert.equal((readLock(file) as Lock).runId, 'en_one')
  assert.deepEqual(await releaseIfGone(data, 'en_one'), { how: 'released' })

  // Reading fails: not taken for a missing lock.
  const b = await own(data, lock(repo))
  fs.rmSync(file)
  fs.mkdirSync(file)
  try {
    const r2 = await release(b)
    assert.equal(r2.how, 'failed')
    assert.match('error' in r2 ? r2.error : '', /EISDIR|EPERM|EACCES/)
  } finally {
    fs.rmSync(file, { recursive: true, force: true })
    await b.letGo()
  }
  // A lock that could not be removed keeps its marker: the checkout stays held until clear.
  assert.ok(fs.existsSync(markerOf(repo)), 'the marker is kept')
  assert.match(String(await heldReason(data, repo)), /left by run en_one/)
  assert.deepEqual(await releaseIfGone(data, 'en_one', repo), { how: 'released' })
  // A lock that is simply gone is not a failure: it is not held, and the marker goes with it.
  const d = await own(data, lock(repo))
  fs.rmSync(file)
  const r3 = await release(d)
  assert.equal(r3.how, 'not held')
  assert.equal(fs.existsSync(markerOf(repo)), false)
})

test('a lock that cannot be read, with no owner, still holds the checkout, and only clear --release by the checkout removes it', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  fs.mkdirSync(locksDir(data), { recursive: true })
  fs.writeFileSync(lockFile(data, repo), '{"runId": "en_')
  assert.equal(readLock(lockFile(data, repo)), 'damaged')
  assert.match(String(await heldReason(data, repo)), /cannot be read/)
  const got = await take(data, lock(repo))
  assert.ok('refused' in got)
  assert.match(got.refused, /cannot be read/)
  assert.doesNotMatch(got.refused, /by hand/, 'no advice to delete it by hand')
  assert.match(got.refused, /clear --cwd/)
  assert.equal(fs.readFileSync(lockFile(data, repo), 'utf8'), '{"runId": "en_', 'left as it was')
  assert.equal(await whoHolds(data, repo), null, 'the refused take let the pipe go')
  const r = await clearReport(data, null, repo)
  assert.ok(r !== null && !('failed' in r))
  assert.deepEqual(r.damaged, [lockFile(data, repo)])
  assert.deepEqual(await releaseIfGone(data, null, repo), { how: 'released' })
  assert.equal(fs.existsSync(lockFile(data, repo)), false)
  await release(await own(data, lock(repo)))
})

test('a marker that cannot be read, with no owner, holds the checkout until clear --release by the checkout', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  fs.writeFileSync(markerOf(repo), 'not a marker')
  const got = await take(data, lock(repo))
  assert.ok('refused' in got)
  assert.match(got.refused, /cannot be read/)
  assert.doesNotMatch(got.refused, /by hand/)
  assert.equal(await heldReason(data, repo), got.refused)
  assert.deepEqual(await releaseIfGone(data, null, repo), { how: 'released' })
  assert.equal(fs.existsSync(markerOf(repo)), false)
  await release(await own(data, lock(repo)))
})

test('a damaged lock under a live owner is not removed by clear: it is looked at again while the pipe is had', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const a = await own(data, lock(repo))
  try {
    fs.writeFileSync(lockFile(data, repo), 'damaged by hand')
    const done = await releaseIfGone(data, null, repo)
    assert.equal(done.how, 'alive')
    assert.equal(fs.readFileSync(lockFile(data, repo), 'utf8'), 'damaged by hand')
  } finally {
    await a.letGo()
  }
})

test('clear says when the locks folder or a lock in it cannot be read, not that nothing is held', async () => {
  // The locks folder is not a folder.
  const data = tmp('engine-data-')
  fs.writeFileSync(locksDir(data), 'not a folder')
  const c = await clearReport(data, 'en_one')
  assert.ok(c !== null && 'failed' in c, `said ${JSON.stringify(c)}`)
  assert.match(c.failed, /could not be read/)
  const r = await releaseIfGone(data, 'en_one')
  assert.equal(r.how, 'failed')
  // One lock in it cannot be read.
  const data2 = tmp('engine-data-')
  fs.mkdirSync(path.join(locksDir(data2), '0123456789abcdef0123.json'), { recursive: true })
  const c2 = await clearReport(data2, 'en_one')
  assert.ok(c2 !== null && 'failed' in c2, `said ${JSON.stringify(c2)}`)
  assert.match(c2.failed, /EISDIR|EPERM|EACCES/)
  assert.equal((await releaseIfGone(data2, 'en_one')).how, 'failed')
  // A folder that is not there yet is nothing held.
  assert.equal(await clearReport(tmp('engine-data-'), 'en_one'), null)
})

test('clear --release of a run that holds nothing says so', async () => {
  const data = tmp('engine-data-')
  assert.equal((await releaseIfGone(data, 'en_none')).how, 'not held')
  assert.equal(await clearReport(data, 'en_none'), null)
})

test('the calls a journal left open: started and never ended, or reserved and never started', () => {
  const j = new Journal(tmp('engine-run-'))
  const lines = [
    j.write('agent_reserved', { key: 'a', label: 'implementer', seat: 'claude', attempt: 1 }),
    j.write('agent_start', { key: 'a', attempt: 1, pid: 4242 }),
    j.write('agent_session', { key: 'a', session: 's-1' }),
    j.write('agent_reserved', { key: 'b', label: 'review', seat: 'codex', attempt: 1 }),
    j.write('agent_end', { key: 'b', attempt: 1, ok: false }),
    j.write('agent_reserved', { key: 'b', label: 'review', seat: 'codex', attempt: 2 }),
    j.write('agent_reserved', { key: 'c', label: 'gate-0', seat: 'claude', attempt: 1 }),
    j.write('agent_start', { key: 'c', attempt: 1, pid: 4243 }),
    j.write('agent_end', { key: 'c', attempt: 1, ok: true }),
  ]
  assert.deepEqual(openCalls(lines), [
    { label: 'implementer', seat: 'claude', attempt: 1, pid: 4242, session: 's-1', unended: false },
    { label: 'review', seat: 'codex', attempt: 2, pid: null, session: null, unended: false },
  ])
})

test('clear lists what a dead run recorded and ends nothing', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  const runDir = path.join(repo, 'sandbox', 'engine', 'en_one')
  // A process the dead run started and left behind. It is this test's to end, not clear's.
  const left = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  try {
    await new Promise((done) => left.once('spawn', done))
    const j = new Journal(runDir)
    j.write('run_start', { runId: 'en_one' })
    j.write('agent_reserved', { key: 'a', label: 'implementer', seat: 'claude', attempt: 1 })
    j.write('agent_start', { key: 'a', attempt: 1, pid: left.pid })
    leave(data, lock(repo, { runDir, pid: 999_999_999, touchedAt: new Date(NOW - 5 * 60_000).toISOString() }))

    const r = await report(data, 'en_one')
    assert.equal(r.owner, null, 'nobody holds its checkout')
    assert.equal(r.ended, false)
    assert.deepEqual(r.open, [{ label: 'implementer', seat: 'claude', attempt: 1, pid: left.pid, session: null, unended: false }])
    assert.match(liveness(r), /it is not running: no process holds its checkout \(last touch .*\)/)
    // Nothing was ended, and the checkout is still held: releasing is a separate word.
    assert.equal(left.exitCode, null)
    assert.doesNotThrow(() => process.kill(left.pid as number, 0), 'the process it listed is still running')
    assert.equal(findLock(data, 'en_one')?.runId, 'en_one')
  } finally {
    left.kill()
  }
})

test('clear over a journal it cannot read says nothing is known of its calls, not that none is open', async () => {
  const data = tmp('engine-data-')
  const repo = checkout()
  // The run folder the lock names is gone, so its journal cannot be read.
  leave(data, lock(repo, { runDir: path.join(repo, 'sandbox', 'engine', 'gone'), pid: 999_999_999 }))
  const r = await report(data, 'en_one')
  assert.equal(r.ended, false)
  assert.deepEqual(r.open, [])
  assert.match(String(r.journal), /it could not be read: .*(ENOENT|no such file)/)
  assert.match(String(journalSays(r)), /its journal tells nothing \(it could not be read: .*\): nothing is known of the calls it started/)
  assert.doesNotMatch(String(journalSays(r)), /records no call/)
  // A record that names no run folder: nothing is known either.
  assert.match(String(journalSays({ ...r, runDir: null, journal: 'no record names its run folder' })), /nothing is known of the calls it started/)
  // A journal read whole, with nothing open, says so.
  const runDir = path.join(repo, 'sandbox', 'engine', 'en_two')
  new Journal(runDir).write('run_start', { runId: 'en_two' })
  const data2 = tmp('engine-data-')
  leave(data2, lock(repo, { runId: 'en_two', runDir, pid: 999_999_999 }))
  const read = await report(data2, 'en_two')
  assert.equal(read.journal, null)
  assert.equal(journalSays(read), 'its journal records no call that was started and never ended')
})

test('a call the engine could not end stays open in the journal, with an end', () => {
  const j = new Journal(tmp('engine-run-'))
  const lines = [
    j.write('agent_reserved', { key: 'a', label: 'implementer', seat: 'claude', attempt: 1 }),
    j.write('agent_start', { key: 'a', attempt: 1, pid: 4242 }),
    j.write('agent_end', { key: 'a', attempt: 1, ok: false, unended: true, error: 'the engine could not end it' }),
    j.write('agent_reserved', { key: 'b', label: 'review', seat: 'codex', attempt: 1 }),
    j.write('agent_start', { key: 'b', attempt: 1, pid: 4243 }),
    j.write('agent_end', { key: 'b', attempt: 1, ok: false, error: 'ended by the engine' }),
  ]
  assert.deepEqual(openCalls(lines), [{ label: 'implementer', seat: 'claude', attempt: 1, pid: 4242, session: null, unended: true }])
})
