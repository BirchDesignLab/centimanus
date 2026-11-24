import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
// The server's own rule for its data folder. The engine does not import it; this test does.
import { dataDir as serverDataDir } from '../../server/src/config.ts'
import { GONE_MS, clearReport, findLock, heldReason, lockFile, openCalls, ownerAlive, readLock, release, take, touch } from '../src/checkout.ts'
import type { Lock } from '../src/checkout.ts'
import { Journal } from '../src/journal.ts'
import { dataDir, locksDir } from '../src/paths.ts'
import { tmp } from './helpers.ts'

const NOW = Date.parse('2026-11-24T12:00:00Z')
const lock = (repo: string, over: Partial<Lock> = {}): Lock => ({ runId: 'en_one', repo, runDir: path.join(repo, 'sandbox', 'engine', 'en_one'), pid: process.pid, startedAt: new Date(NOW).toISOString(), touchedAt: new Date(NOW).toISOString(), ...over })

test("the engine finds the inbox's data folder by the server's own rule", () => {
  const before = process.env.ONETOOL_DATA
  try {
    delete process.env.ONETOOL_DATA
    assert.equal(dataDir(), serverDataDir())
    process.env.ONETOOL_DATA = tmp('engine-data-')
    assert.equal(dataDir(), serverDataDir())
  } finally {
    if (before === undefined) delete process.env.ONETOOL_DATA
    else process.env.ONETOOL_DATA = before
  }
})

test('two runs on one checkout: the second is refused', () => {
  const data = tmp('engine-data-')
  const repo = tmp('engine-repo-')
  assert.equal(heldReason(data, repo, NOW), null)
  assert.equal(take(data, lock(repo)), true)
  assert.equal(take(data, lock(repo, { runId: 'en_two' })), false)
  assert.match(String(heldReason(data, repo, NOW + 1000)), /owned by run en_one, which is running/)
  assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_one', 'the first owner still holds it')
  // The same folder, spelled another way, is the same checkout.
  assert.equal(lockFile(data, repo), lockFile(data, `${repo.replace(/\\/g, '/').toUpperCase()}/`.replace(/\/$/, '')))
  // Another checkout is free.
  assert.equal(heldReason(data, tmp('engine-repo-'), NOW), null)
})

test('a lock whose owner is gone is not taken', () => {
  const data = tmp('engine-data-')
  const repo = tmp('engine-repo-')
  take(data, lock(repo))
  // Its process id no longer names a process.
  assert.equal(ownerAlive(lock(repo), NOW, () => false), false)
  assert.match(String(heldReason(data, repo, NOW, () => false)), /still held by run en_one, which is not running\. It is not taken over/)
  // Or its last touch is too old, whatever the process id names now.
  assert.equal(ownerAlive(lock(repo), NOW + GONE_MS + 1, () => true), false)
  assert.equal(ownerAlive(lock(repo), NOW + GONE_MS - 1, () => true), true)
  assert.match(String(heldReason(data, repo, NOW + GONE_MS + 1, () => true)), /not running/)
  assert.equal(take(data, lock(repo, { runId: 'en_two' })), false, 'the next run cannot take it')
  assert.equal((readLock(lockFile(data, repo)) as Lock).runId, 'en_one')
})

test('a touch moves the time on; only the owner gives the checkout back', () => {
  const data = tmp('engine-data-')
  const repo = tmp('engine-repo-')
  const mine = lock(repo)
  take(data, mine)
  touch(data, mine, NOW + 10_000)
  const read = readLock(lockFile(data, repo)) as Lock
  assert.equal(read.touchedAt, new Date(NOW + 10_000).toISOString())
  assert.equal(read.runId, 'en_one')
  assert.deepEqual(fs.readdirSync(locksDir(data)).filter((n) => n.endsWith('.tmp')), [], 'no half-written file is left')
  assert.equal(release(data, repo, 'en_two'), false)
  assert.notEqual(readLock(lockFile(data, repo)), null)
  assert.equal(release(data, repo, 'en_one'), true)
  assert.equal(heldReason(data, repo, NOW), null)
})

test('a lock that cannot be read still holds the checkout', () => {
  const data = tmp('engine-data-')
  const repo = tmp('engine-repo-')
  fs.mkdirSync(locksDir(data), { recursive: true })
  fs.writeFileSync(lockFile(data, repo), '{"runId": "en_')
  assert.equal(readLock(lockFile(data, repo)), 'damaged')
  assert.match(String(heldReason(data, repo, NOW)), /cannot be read/)
  assert.equal(take(data, lock(repo)), false)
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
    { label: 'implementer', seat: 'claude', attempt: 1, pid: 4242, session: 's-1' },
    { label: 'review', seat: 'codex', attempt: 2, pid: null, session: null },
  ])
})

test('clear lists what a dead run recorded and ends nothing', async () => {
  const data = tmp('engine-data-')
  const repo = tmp('engine-repo-')
  const runDir = path.join(repo, 'sandbox', 'engine', 'en_one')
  // A process the dead run started and left behind. It is this test's to end, not clear's.
  const left = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  try {
    await new Promise((done) => left.once('spawn', done))
    const j = new Journal(runDir)
    j.write('run_start', { runId: 'en_one' })
    j.write('agent_reserved', { key: 'a', label: 'implementer', seat: 'claude', attempt: 1 })
    j.write('agent_start', { key: 'a', attempt: 1, pid: left.pid })
    take(data, lock(repo, { runDir, pid: 999_999_999, touchedAt: new Date(NOW - 5 * 60_000).toISOString() }))

    const r = clearReport(data, 'en_one', NOW)
    assert.equal(r?.alive, false)
    assert.equal(r?.ended, false)
    assert.deepEqual(r?.open, [{ label: 'implementer', seat: 'claude', attempt: 1, pid: left.pid, session: null }])
    // Nothing was ended, and the checkout is still held: releasing is a separate word.
    assert.equal(left.exitCode, null)
    assert.doesNotThrow(() => process.kill(left.pid as number, 0), 'the process it listed is still running')
    assert.equal(findLock(data, 'en_one')?.runId, 'en_one')
    assert.equal(clearReport(data, 'en_none', NOW), null)
  } finally {
    left.kill()
  }
})
