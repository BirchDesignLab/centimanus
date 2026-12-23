// The records file is read and left as it was: its bytes, and what is beside it. SQLite itself is
// used, on temp files, since what is held here is what it does.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import type { Known } from '../../../conductor/src/known.ts'
import { open } from '../../../records/src/db.ts'
import { add } from '../../../records/src/records.ts'
import { fresh, tmp } from '../../../records/test/helpers.ts'
import { readRecords } from '../../src/work/readonly.ts'

const note = (db: DatabaseSync, body: string): unknown => add(db, { project: 'example', kind: 'note', name: 'n', body, now: 1 })
const count = (db: DatabaseSync): number => Number((db.prepare('select count(*) as n from records').get() as { n: number }).n)
const why = (k: Known<unknown>): string => (k.known ? assert.fail(`known: ${String(k.value)}`) : k.why)
const beside = (file: string): Record<string, string> => Object.fromEntries(fs.readdirSync(path.dirname(file)).sort().map((n) => [n, n.endsWith('-shm') ? 'there' : fs.readFileSync(path.join(path.dirname(file), n)).toString('base64')]))

test('a file nobody has open: read, its bytes the same, and nothing made beside it', () => {
  const { db, file } = fresh()
  note(db, 'one')
  db.close()
  const before = beside(file)
  assert.deepEqual(Object.keys(before), ['records.db'])
  assert.deepEqual(readRecords(file, count), { known: true, value: 1 })
  assert.deepEqual(beside(file), before)
})

test('a file a writer has open: what is only in its -wal is read too, and nothing changes', () => {
  const { db, file } = fresh()
  note(db, 'one')
  const before = beside(file)
  assert.deepEqual(Object.keys(before), ['records.db', 'records.db-shm', 'records.db-wal'])
  assert.deepEqual(readRecords(file, count), { known: true, value: 1 })
  assert.deepEqual(beside(file), before)
})

test('a file whose writer was killed: what it had written is read, and nothing changes', () => {
  const { db, file } = fresh()
  db.close()
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]); db.exec(\"insert into projects (name, first_at) values ('left', 1)\"); process.kill(process.pid, 'SIGKILL')", file])
  const before = beside(file)
  assert.deepEqual(Object.keys(before), ['records.db', 'records.db-shm', 'records.db-wal'])
  assert.deepEqual(readRecords(file, (r) => (r.prepare('select name from projects').get() as { name: string }).name), { known: true, value: 'left' })
  assert.deepEqual(beside(file), before)
})

test('one of the -wal and the -shm that stays without the other, or an unfinished write: not known, and nothing is made', () => {
  for (const end of ['-wal', '-shm', '-journal']) {
    const { db, file } = fresh()
    db.close()
    fs.writeFileSync(`${file}${end}`, 'x')
    const before = beside(file)
    assert.match(why(readRecords(file, count)), /beside it/)
    assert.deepEqual(beside(file), before)
  }
})

test('no file, a folder, not a database, another version: not known, and nothing is made', () => {
  const dir = tmp('atlas-work')
  assert.match(why(readRecords(path.join(dir, 'in', 'none.db'), count)), /no records file/)
  assert.deepEqual(fs.readdirSync(dir), [])
  assert.match(why(readRecords(dir, count)), /no records file/)
  const junk = path.join(dir, 'junk.db')
  fs.writeFileSync(junk, 'not a database, and longer than a header of a hundred bytes. '.repeat(4))
  assert.match(why(readRecords(junk, count)), /could not be read/)
  for (const version of [0, 2]) {
    const file = path.join(dir, `v${version}.db`)
    const db = open(file)
    db.exec(`pragma user_version = ${version}`)
    db.close()
    const before = fs.readFileSync(file)
    assert.match(why(readRecords(file, count)), new RegExp(`of version ${version}, and this reader knows 1`))
    assert.ok(before.equals(fs.readFileSync(file)))
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), ['junk.db', 'v0.db', 'v2.db'])
})

test('one without the other for a moment is waited for', (t) => {
  const { db, file } = fresh()
  db.close()
  fs.writeFileSync(`${file}-wal`, '')
  // The writer is done closing by the third look.
  let looks = 0
  const real = fs.existsSync
  t.mock.method(fs, 'existsSync', (f: string) => {
    if (f.endsWith('-wal') && ++looks === 3) fs.rmSync(f)
    return real(f)
  })
  assert.deepEqual(readRecords(file, count), { known: true, value: 0 })
  assert.ok(looks >= 3)
})

test('all that is read is of one moment', () => {
  const { db, file } = fresh()
  note(db, 'one')
  assert.deepEqual(readRecords(file, (r) => {
    const before = count(r)
    note(db, 'two')
    return [before, count(r)]
  }), { known: true, value: [1, 1] })
})

test('a writer that comes under an immutable read and stays is seen by its -wal alone', () => {
  const { db, file } = fresh()
  db.close()
  let writer: DatabaseSync | undefined
  const got = readRecords(file, (r) => {
    const n = count(r)
    if (writer === undefined) note((writer = open(file)), 'late')
    return n
  })
  writer?.close()
  assert.deepEqual(got, { known: true, value: 1 })
})

test('the last writer closes under the read: its -wal stays with what it wrote, and the next command folds it in', () => {
  const { db, file } = fresh()
  note(db, 'one')
  assert.deepEqual(readRecords(file, (r) => {
    const n = count(r)
    db.close()
    return n
  }), { known: true, value: 1 })
  assert.deepEqual(Object.keys(beside(file)), ['records.db', 'records.db-shm', 'records.db-wal'])
  assert.deepEqual(readRecords(file, count), { known: true, value: 1 })
  open(file).close()
  assert.deepEqual(Object.keys(beside(file)), ['records.db'])
  assert.deepEqual(readRecords(file, count), { known: true, value: 1 })
})

test('a file written while it is read is read again', () => {
  const { db, file } = fresh()
  db.close()
  let looks = 0
  const got = readRecords(file, (r) => {
    const n = count(r)
    if (looks++ === 0) {
      const w = open(file)
      note(w, 'late')
      w.close()
    }
    return n
  })
  assert.deepEqual(got, { known: true, value: 1 })
  assert.equal(looks, 2)
})

test('the connection cannot write', () => {
  const { db, file } = fresh()
  db.close()
  assert.match(why(readRecords(file, (r) => note(r, 'x'))), /readonly/)
})
