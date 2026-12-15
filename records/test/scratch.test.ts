// A scratch folder is made under the data folder and recorded; the sweep names old ones and removes none.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { list } from '../src/records.ts'
import { scratchFor, scratchList, scratchSweep } from '../src/scratch.ts'
import { fresh, tmp } from './helpers.ts'

const DAY = 86_400_000
const T0 = Date.parse('2026-12-14T09:08:07Z')

test('a scratch folder is made under the data folder, named by the time and a random part, and recorded', () => {
  const { db } = fresh()
  const dataDir = tmp('data')
  const folder = scratchFor({ db, dataDir, project: 'lab', label: 'migration run', meta: { who: 'ann' }, now: T0, rand: () => 'abc123' })
  assert.equal(folder, path.join(dataDir, 'scratch', 'lab', '20261214-090807-abc123-migration_run'))
  assert.equal(fs.statSync(folder).isDirectory(), true)
  assert.deepEqual(fs.readdirSync(folder), [])
  assert.deepEqual(list(db).map((l) => [l.kind, l.name, l.form, l.count]), [['scratch', 'folders', 'list', 1]])
  const [entry] = scratchList({ db })
  assert.deepEqual([entry?.path, entry?.project, entry?.exists, entry?.at], [folder, 'lab', true, T0])
})

test('without a label the name ends at the random part, and a label is limited to 40 safe characters', () => {
  const { db } = fresh()
  const dataDir = tmp('data')
  assert.equal(path.basename(scratchFor({ db, dataDir, project: 'lab', now: T0, rand: () => 'aaaaaa' })), '20261214-090807-aaaaaa')
  const long = scratchFor({ db, dataDir, project: 'lab', label: `a/b\\c:${'x'.repeat(60)}`, now: T0, rand: () => 'bbbbbb' })
  assert.equal(path.basename(long), `20261214-090807-bbbbbb-a_b_c_${'x'.repeat(34)}`)
  assert.equal(path.dirname(long), path.join(dataDir, 'scratch', 'lab'), 'a label cannot leave the folder')
})

test('a project name cannot lead out of the scratch folder', () => {
  const { db } = fresh()
  const dataDir = tmp('data')
  const dots = scratchFor({ db, dataDir, project: '..', now: T0, rand: () => 'eeeeee' })
  assert.equal(path.dirname(dots), path.join(dataDir, 'scratch', '_'))
  const folder = scratchFor({ db, dataDir, project: '../..', now: T0, rand: () => 'cccccc' })
  assert.equal(path.dirname(path.dirname(folder)), path.join(dataDir, 'scratch'))
  assert.ok(path.relative(path.join(dataDir, 'scratch'), folder).split(path.sep).length === 2)
})

test('two folders drawn with the same random part are not shared: the second is refused, not reused', () => {
  const { db } = fresh()
  const dataDir = tmp('data')
  scratchFor({ db, dataDir, project: 'lab', now: T0, rand: () => 'dddddd' })
  assert.throws(() => scratchFor({ db, dataDir, project: 'lab', now: T0, rand: () => 'dddddd' }), /EEXIST/)
  assert.equal(scratchList({ db }).length, 1)
})

test('the list says which folders are still there, and can be kept to one project', () => {
  const { db } = fresh()
  const dataDir = tmp('data')
  const a = scratchFor({ db, dataDir, project: 'lab', now: T0, rand: () => 'aaaaaa' })
  scratchFor({ db, dataDir, project: 'other', now: T0 + 1, rand: () => 'bbbbbb' })
  fs.rmSync(a, { recursive: true })
  assert.deepEqual(scratchList({ db }).map((f) => [f.project, f.exists]), [['lab', false], ['other', true]])
  assert.deepEqual(scratchList({ db, project: 'other' }).map((f) => f.project), ['other'])
})

test('the sweep returns only folders older than the limit that still exist, and removes nothing', () => {
  const { db } = fresh()
  const dataDir = tmp('data')
  const old = scratchFor({ db, dataDir, project: 'lab', now: T0 - 10 * DAY, rand: () => 'aaaaaa' })
  const gone = scratchFor({ db, dataDir, project: 'lab', now: T0 - 20 * DAY, rand: () => 'bbbbbb' })
  const young = scratchFor({ db, dataDir, project: 'lab', now: T0 - 2 * DAY, rand: () => 'cccccc' })
  fs.rmSync(gone, { recursive: true })
  fs.writeFileSync(path.join(old, 'keep.txt'), 'keep')
  const swept = scratchSweep({ db, olderThanMs: 7 * DAY, now: T0 })
  assert.deepEqual(swept.map((f) => f.path), [old])
  assert.equal(fs.existsSync(old), true)
  assert.equal(fs.readFileSync(path.join(old, 'keep.txt'), 'utf8'), 'keep')
  assert.equal(fs.existsSync(young), true)
  assert.deepEqual(scratchSweep({ db, olderThanMs: DAY, now: T0 }).map((f) => f.path), [old, young])
  assert.deepEqual(scratchSweep({ db, olderThanMs: 30 * DAY, now: T0 }), [])
})
