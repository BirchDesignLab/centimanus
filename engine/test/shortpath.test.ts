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

// The 8.3 name of a folder, or the folder itself where the disk keeps none.
function shortOf(p: string): string {
  const out = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${p}") do @echo %~sI"`], { windowsVerbatimArguments: true, encoding: 'utf8', timeout: 10_000 }).stdout
  return out.trim()
}

// A folder by both its names, the long one as the disk keeps it. Null where the disk keeps no
// short name. The tests' own folders may be named either way, so both are worked out here.
function bothNames(dir: string): { long: string; short: string } | null {
  const long = fs.realpathSync.native(dir)
  const short = shortOf(long)
  if (!short || short.toLowerCase() === long.toLowerCase()) return null
  return { long, short }
}

const win = { skip: process.platform !== 'win32' && 'short names are a Windows thing' }

// A throwaway checkout, by both its names.
function checkout(): { long: string; short: string } | null {
  const dir = tmp('engine-repo-')
  sh(dir, 'init', '-q', '.')
  return bothNames(dir)
}
const lock = (repo: string, over: Partial<Lock> = {}): Lock => ({ runId: 'en_short', repo, runDir: path.join(repo, 'sandbox', 'engine', 'en_short'), pid: process.pid, startedAt: new Date().toISOString(), touchedAt: new Date().toISOString(), ...over })

test('a repo named by its short name: a run folder inside it, ignored, is not refused as outside', win, (t) => {
  const r = repo()
  const names = bothNames(r.dir)
  if (!names) return t.skip('this disk keeps no short names')
  for (const top of [names.short, names.long]) {
    const res = runFolder(top, path.join(top, 'sandbox', 'engine', 'run1'), r.data)
    assert.deepEqual(res.reasons, [], top)
  }
})

test('a checkout named by its short name and by its long one is one checkout: one pipe, one lock file, one marker', win, (t) => {
  const names = checkout()
  if (!names) return t.skip('this disk keeps no short names')
  const data = tmp('engine-data-')
  assert.equal(pipeName(data, names.short), pipeName(data, names.long))
  assert.equal(lockFile(data, names.short), lockFile(data, names.long))
  assert.equal(markerFile(names.short), markerFile(names.long))
})

test('a checkout taken by its short name is held by its long one: the second take is told who owns it', win, async (t) => {
  const names = checkout()
  if (!names) return t.skip('this disk keeps no short names')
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
  if (!repoNames || !dataNames) return t.skip('this disk keeps no short names')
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
  if (!names) return t.skip('this disk keeps no short names')
  const away = tmp('engine-away-')
  fs.mkdirSync(path.join(r.dir, 'sandbox'), { recursive: true })
  fs.symlinkSync(away, path.join(r.dir, 'sandbox', 'out'), 'junction')
  const res = runFolder(names.short, path.join(names.short, 'sandbox', 'out', 'run'), r.data)
  assert.equal(res.reasons.length, 1, res.reasons.join('\n'))
  assert.match(res.reasons[0] as string, /leads outside the worked repo through a link or junction/)
})
