// A worked repo named by its Windows short (8.3) name, as a CI runner's temp folder is
// (C:\Users\RUNNER~1\...): git names its top folder in full, so a run folder must be judged where
// it lands, not by how the two are spelled, and one checkout is one checkout however it is named.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { clearReport, heldReason, lockFile, markerFile, pipeName, take } from '../src/checkout.ts'
import type { Lock } from '../src/checkout.ts'
import { runFolder } from '../src/preflight.ts'
import { repo, sh, tmp } from './helpers.ts'

type Names = { long: string; short: string }

// A folder by both its names, the long one as the disk keeps it. A probe that fails, times out,
// prints nothing or reaches another folder throws: the test fails. Only a verified absence of short
// names (the probe worked and the short spelling is the long one) is a string, the reason for a
// skip, and under CENTIMANUS_REQUIRE_SHORT_NAMES=1 (the short-TEMP job sets it) even that throws.
// Only an ancestor need have an 8.3 alias (RUNNER~1 is one), so the whole candidate is compared
// with the native long path, and both must reach the same folder. The tests' own folders may be
// named either way, so both are worked out here.
function bothNames(dir: string): Names | string {
  const long = fs.realpathSync.native(dir)
  const out = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${long}") do @echo %~sI"`], { windowsVerbatimArguments: true, encoding: 'utf8', timeout: 30_000 })
  if (out.error) throw new Error(`the short-name probe failed to run: ${out.error.message}`)
  if (out.status !== 0) throw new Error(`the short-name probe exited with status ${out.status}: ${(out.stderr ?? '').trim()}`)
  const short = (out.stdout ?? '').trim()
  if (!short) throw new Error('the short-name probe printed nothing')
  let reached: string
  try {
    reached = fs.realpathSync.native(short)
  } catch (e) {
    throw new Error(`the short name ${short} does not resolve: ${(e as Error).message}`)
  }
  if (reached.toLowerCase() !== long.toLowerCase()) throw new Error(`the short name ${short} reaches ${reached}, not ${long}`)
  if (short.toLowerCase() === long.toLowerCase()) {
    const none = `this disk keeps no short name for ${long}`
    if (process.env.CENTIMANUS_REQUIRE_SHORT_NAMES === '1') throw new Error(`${none}, and this run requires one`)
    return none
  }
  return { long, short }
}

const win = { skip: process.platform !== 'win32' && 'short names are a Windows thing' }

// A throwaway checkout, by both its names.
function checkout(): Names | string {
  const dir = tmp('engine-repo-')
  sh(dir, 'init', '-q', '.')
  return bothNames(dir)
}
const lock = (repo: string, over: Partial<Lock> = {}): Lock => ({ runId: 'en_short', repo, runDir: path.join(repo, 'sandbox', 'engine', 'en_short'), pid: process.pid, startedAt: new Date().toISOString(), touchedAt: new Date().toISOString(), ...over })

test('a repo named by its short name: a run folder inside it, ignored, is not refused as outside', win, (t) => {
  const r = repo()
  const names = bothNames(r.dir)
  if (typeof names === 'string') return t.skip(names)
  for (const top of [names.short, names.long]) {
    const res = runFolder(top, path.join(top, 'sandbox', 'engine', 'run1'), r.data)
    assert.deepEqual(res.reasons, [], top)
  }
})

test('a checkout named by its short name and by its long one is one checkout: one pipe, one lock file, one marker', win, (t) => {
  const names = checkout()
  if (typeof names === 'string') return t.skip(names)
  const data = tmp('engine-data-')
  assert.equal(pipeName(data, names.short), pipeName(data, names.long))
  assert.equal(lockFile(data, names.short), lockFile(data, names.long))
  assert.equal(markerFile(names.short), markerFile(names.long))
})

test('a checkout taken by its short name is held by its long one: the second take is told who owns it', win, async (t) => {
  const names = checkout()
  if (typeof names === 'string') return t.skip(names)
  const data = tmp('engine-data-')
  const a = await take(data, lock(names.short))
  assert.ok(!('refused' in a), JSON.stringify(a))
  try {
    assert.match(String(await heldReason(data, names.long)), /owned by run en_short, which is running/)
    const b = await take(data, lock(names.long, { runId: 'en_long' }))
    assert.ok('refused' in b)
    assert.match(b.refused, /owned by run en_short, which is running/)
  } finally {
    await a.letGo()
  }
})

test("a data folder named two ways: the marker's lock file and the lock file here are one record, not two", win, async (t) => {
  const repoNames = checkout()
  const dataNames = bothNames(tmp('engine-data-'))
  if (typeof repoNames === 'string') return t.skip(repoNames)
  if (typeof dataNames === 'string') return t.skip(dataNames)
  const a = await take(dataNames.short, lock(repoNames.long))
  assert.ok(!('refused' in a), JSON.stringify(a))
  // The run dies with its lock damaged: both records stay.
  fs.writeFileSync(a.file, 'not a lock')
  await a.letGo()
  const r = await clearReport(dataNames.long, null, repoNames.long)
  assert.ok(r !== null && !('failed' in r), JSON.stringify(r))
  assert.equal(r.damaged.length, 1, r.damaged.join('\n'))
})

test('a repo named by its short name: a run folder through a junction out of it is said to lead outside through the junction', win, (t) => {
  const r = repo()
  const names = bothNames(r.dir)
  if (typeof names === 'string') return t.skip(names)
  const away = tmp('engine-away-')
  fs.mkdirSync(path.join(r.dir, 'sandbox'), { recursive: true })
  fs.symlinkSync(away, path.join(r.dir, 'sandbox', 'out'), 'junction')
  const res = runFolder(names.short, path.join(names.short, 'sandbox', 'out', 'run'), r.data)
  assert.equal(res.reasons.length, 1, res.reasons.join('\n'))
  assert.match(res.reasons[0] as string, /leads outside the worked repo through a link or junction/)
})
