// A worked repo named by its Windows short (8.3) name, as a CI runner's temp folder is
// (C:\Users\RUNNER~1\...): git names its top folder in full, so a run folder must be judged where
// it lands, not by how the two are spelled.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { runFolder } from '../src/preflight.ts'
import { repo } from './helpers.ts'

// The 8.3 name of a folder, or the folder itself where the disk keeps none.
function shortOf(p: string): string {
  const out = spawnSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${p}") do @echo %~sI"`], { windowsVerbatimArguments: true, encoding: 'utf8' }).stdout
  return out.trim()
}

test('a repo named by its short name: a run folder inside it, ignored, is not refused as outside', { skip: process.platform !== 'win32' }, (t) => {
  const r = repo()
  const short = shortOf(r.dir)
  if (path.basename(short).toLowerCase() === path.basename(r.dir).toLowerCase()) return t.skip('this disk keeps no short names')
  const res = runFolder(short, path.join(short, 'sandbox', 'engine', 'run1'), r.data)
  assert.deepEqual(res.reasons, [])
})
