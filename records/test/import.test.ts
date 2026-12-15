// Reading a folder of loose files into the records: what is written, what is skipped, and that the
// folder itself is never touched.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { importFolder } from '../src/import.ts'
import { MAX_BODY_BYTES, get, history, list, put } from '../src/records.ts'
import { clock, fresh, mk, tmp } from './helpers.ts'

const P = 'lab'

// Every file under a folder with a hash of its bytes and its modified time, to see that nothing moved.
function snapshot(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((d) => path.join(d.parentPath, d.name))
    .sort()
    .map((f) => (fs.statSync(f).isDirectory() ? `${f} dir` : `${f} ${crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')} ${fs.statSync(f).mtimeMs}`))
}

function plans(): { folder: string } {
  const folder = tmp('import')
  fs.writeFileSync(path.join(folder, 'alpha.md'), '# alpha\n')
  fs.writeFileSync(path.join(folder, 'beta.txt'), 'beta\n')
  mk(folder, 'engine', 'phase-1')
  fs.writeFileSync(path.join(folder, 'engine', 'phase-1', 'tasks.md'), 'tasks\n')
  return { folder }
}

test('the first import writes one versioned record a file, named by its path with the extension off', () => {
  const { db } = fresh()
  const { folder } = plans()
  fs.writeFileSync(path.join(folder, 'notes.json'), '{}')
  const r = importFolder({ db, folder, project: P, kind: 'plan', now: 5 })
  assert.deepEqual([r.files, r.added, r.changed, r.same, r.skipped], [3, 3, 0, 0, []])
  assert.deepEqual(list(db).map((l) => l.name), ['alpha', 'beta', 'engine/phase-1/tasks'])
  const got = get(db, { project: P, kind: 'plan', name: 'engine/phase-1/tasks' })
  const head = got?.form === 'versioned' ? got.heads[0] : undefined
  assert.equal(head?.body, 'tasks\n')
  assert.deepEqual([head?.meta.import, head?.meta.source, typeof head?.meta.mtime], [true, path.join(folder, 'engine', 'phase-1', 'tasks.md'), 'number'])
})

test('a second import with nothing changed writes nothing', () => {
  const { db } = fresh()
  const { folder } = plans()
  importFolder({ db, folder, project: P, kind: 'plan', now: 5 })
  const r = importFolder({ db, folder, project: P, kind: 'plan', now: 6 })
  assert.deepEqual([r.added, r.changed, r.same, r.skipped], [0, 0, 3, []])
  assert.equal(history(db, { project: P, kind: 'plan', name: 'alpha' }).length, 1)
  assert.equal((db.prepare('select count(*) as n from records').get() as { n: number }).n, 3)
})

test('a changed file writes one new version over the old one', () => {
  const { db } = fresh()
  const { folder } = plans()
  importFolder({ db, folder, project: P, kind: 'plan', now: 5 })
  fs.writeFileSync(path.join(folder, 'alpha.md'), '# alpha, changed\n')
  const r = importFolder({ db, folder, project: P, kind: 'plan', now: 6 })
  assert.deepEqual([r.added, r.changed, r.same], [0, 1, 2])
  assert.deepEqual(history(db, { project: P, kind: 'plan', name: 'alpha' }).map((h) => [h.id, h.over, h.body]), [[1, [], '# alpha\n'], [4, [1], '# alpha, changed\n']])
})

test('a record that is split, dropped or a list is skipped and reported, not written to', () => {
  const { db } = fresh()
  const { folder } = plans()
  const now = clock()
  // alpha: split. beta: dropped. engine/phase-1/tasks: a list.
  put(db, { project: P, kind: 'plan', name: 'alpha', body: 'one', now: now() })
  put(db, { project: P, kind: 'plan', name: 'alpha', body: 'a', over: [1], now: now() })
  put(db, { project: P, kind: 'plan', name: 'alpha', body: 'b', over: [1], now: now() })
  put(db, { project: P, kind: 'plan', name: 'beta', body: 'one', now: now() })
  db.exec(`insert into records (at, project_id, kind, name, how, body, sha) select 9, 1, 'plan', 'beta', 'drop', '', ''`)
  db.prepare('insert into overs (record_id, over_id) values (?, ?)').run(5, 4)
  db.exec(`insert into records (at, project_id, kind, name, how, body, sha) values (9, 1, 'plan', 'engine/phase-1/tasks', 'add', 'x', '')`)
  const before = (db.prepare('select count(*) as n from records').get() as { n: number }).n
  const r = importFolder({ db, folder, project: P, kind: 'plan', now: 7 })
  assert.deepEqual([r.added, r.changed, r.same], [0, 0, 0])
  assert.deepEqual(r.skipped.map((s) => s.name), ['alpha', 'beta', 'engine/phase-1/tasks'])
  assert.match(r.skipped[0]?.reason ?? '', /split: current versions 2, 3/)
  assert.match(r.skipped[1]?.reason ?? '', /dropped at 5/)
  assert.match(r.skipped[2]?.reason ?? '', /is a list/)
  assert.equal((db.prepare('select count(*) as n from records').get() as { n: number }).n, before)
})

test('dry writes nothing and says what it would do', () => {
  const { db } = fresh()
  const { folder } = plans()
  const r = importFolder({ db, folder, project: P, kind: 'plan', dry: true, now: 5 })
  assert.deepEqual([r.added, r.changed, r.same], [3, 0, 0])
  assert.equal((db.prepare('select count(*) as n from records').get() as { n: number }).n, 0)
  assert.equal((db.prepare('select count(*) as n from projects').get() as { n: number }).n, 0)
  importFolder({ db, folder, project: P, kind: 'plan', now: 5 })
  fs.writeFileSync(path.join(folder, 'alpha.md'), 'changed')
  const again = importFolder({ db, folder, project: P, kind: 'plan', dry: true, now: 6 })
  assert.deepEqual([again.added, again.changed, again.same], [0, 1, 2])
  assert.equal((db.prepare('select count(*) as n from records').get() as { n: number }).n, 3)
})

test('the folder is byte for byte as it was, after an import and after a dry one', () => {
  const { db } = fresh()
  const { folder } = plans()
  const before = snapshot(folder)
  importFolder({ db, folder, project: P, kind: 'plan', dry: true, now: 5 })
  assert.deepEqual(snapshot(folder), before)
  importFolder({ db, folder, project: P, kind: 'plan', now: 5 })
  importFolder({ db, folder, project: P, kind: 'plan', now: 6 })
  assert.deepEqual(snapshot(folder), before)
})

test('binary, oversized, undecodable and other files are skipped; node_modules and dot-folders are not entered', () => {
  const { db } = fresh()
  const folder = tmp('import')
  fs.writeFileSync(path.join(folder, 'good.md'), 'good')
  fs.writeFileSync(path.join(folder, 'nul.md'), Buffer.from([0x61, 0x00, 0x62]))
  fs.writeFileSync(path.join(folder, 'latin.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9]))
  fs.writeFileSync(path.join(folder, 'huge.md'), Buffer.alloc(MAX_BODY_BYTES + 1, 0x61))
  fs.writeFileSync(path.join(folder, 'image.png'), Buffer.from([0x89, 0x50]))
  fs.writeFileSync(path.join(folder, 'UPPER.MD'), 'upper')
  for (const dir of ['node_modules', '.git', '.hidden', path.join('sub', 'node_modules')]) {
    mk(folder, dir)
    fs.writeFileSync(path.join(folder, dir, 'inside.md'), 'no')
  }
  const r = importFolder({ db, folder, project: P, kind: 'note', now: 5 })
  assert.deepEqual(list(db).map((l) => l.name).sort(), ['UPPER', 'good'])
  assert.deepEqual(r.skipped.map((s) => s.name).sort(), ['huge', 'latin', 'nul'])
  assert.match(r.skipped.find((s) => s.name === 'nul')?.reason ?? '', /binary/)
  assert.match(r.skipped.find((s) => s.name === 'huge')?.reason ?? '', /5 MB/)
  assert.match(r.skipped.find((s) => s.name === 'latin')?.reason ?? '', /UTF-8/)
  assert.equal(r.files, 2)
})

test('the extensions are the ones asked for', () => {
  const { db } = fresh()
  const { folder } = plans()
  fs.writeFileSync(path.join(folder, 'data.json'), '{"a":1}')
  const r = importFolder({ db, folder, project: P, kind: 'plan', exts: ['.json'], now: 5 })
  assert.deepEqual([r.files, r.added], [1, 1])
  assert.deepEqual(list(db).map((l) => l.name), ['data'])
})

test('a file whose name is not a record name is skipped and said so', () => {
  const { db } = fresh()
  const folder = tmp('import')
  fs.writeFileSync(path.join(folder, `${'a'.repeat(201)}.md`), 'long')
  const r = importFolder({ db, folder, project: P, kind: 'plan', now: 5 })
  assert.equal(r.skipped.length, 1)
  assert.equal(r.added, 0)
})

test('a write that lands beside another writer\'s version is named in split', () => {
  const { db } = fresh()
  const { folder } = plans()
  importFolder({ db, folder, project: P, kind: 'plan', now: 5 })
  fs.writeFileSync(path.join(folder, 'alpha.md'), '# alpha, changed\n')
  // Another writer puts a version over the same head after the import has read it.
  const r = importFolder({
    db,
    folder,
    project: P,
    kind: 'plan',
    now: 6,
    beforeWrite: (name) => {
      if (name === 'alpha') put(db, { project: P, kind: 'plan', name, body: 'theirs', over: [1], now: 6 })
    },
  })
  assert.deepEqual(r.split, ['alpha'])
  assert.equal(r.changed, 1)
  assert.match(r.skipped[0]?.reason ?? '', /now split/)
  assert.equal(importFolder({ db, folder, project: P, kind: 'plan', now: 7 }).split.length, 0)
})
