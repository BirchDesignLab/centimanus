// The rules of the records: what lands, what is refused, and what a reader sees. These are the
// proofs for the records area of scripts/ci/sensitive.json (S6), with writers.test.ts.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { BUSY_MS, SCHEMA_VERSION, mustBeWal, open } from '../src/db.ts'
import { MAX_BODY_BYTES, add, drop, get, getById, history, list, projects, put, search, transaction } from '../src/records.ts'
import type { Written } from '../src/records.ts'
import { clock, fresh, tmp } from './helpers.ts'
import path from 'node:path'

const P = 'lab'
const base = (now: () => number) => ({ project: P, kind: 'plan', name: 'engine', now: now() })
const refused = (w: Written): string => (w.ok ? assert.fail(`landed: ${JSON.stringify(w)}`) : w.refused)

test('the first put of a name lands, and the project is made with it', () => {
  const { db } = fresh()
  const now = clock()
  const w = put(db, { ...base(now), body: 'one', root: 'C:/git/lab', meta: { who: 'ann' } })
  assert.deepEqual(w, { ok: true, id: 1 })
  assert.deepEqual(projects(db), [{ name: 'lab', root: 'C:/git/lab', firstAt: Date.parse('2026-12-14T12:00:00Z'), records: 1 }])
  const row = getById(db, 1)
  assert.equal(row?.body, 'one')
  assert.equal(row?.how, 'put')
  assert.equal(row?.sha.length, 64)
  assert.deepEqual(row?.meta, { who: 'ann' })
})

test('a put with no over on a record that exists is refused, and the refusal names the head', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  const w = put(db, { ...base(now), body: 'two' })
  assert.equal(w.ok, false)
  assert.deepEqual(w.ok ? null : w.heads, [1])
  assert.match(refused(w), /current version is 1/)
  assert.equal(history(db, { project: P, kind: 'plan', name: 'engine' }).length, 1, 'nothing was written')
})

test('a put over the head lands, and the old version is no longer current', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  const w = put(db, { ...base(now), body: 'two', over: [1] })
  assert.deepEqual(w, { ok: true, id: 2 })
  const got = get(db, { project: P, kind: 'plan', name: 'engine' })
  assert.equal(got?.form, 'versioned')
  assert.deepEqual(got?.form === 'versioned' && got.heads.map((h) => h.id), [2])
  assert.deepEqual(history(db, { project: P, kind: 'plan', name: 'engine' }).map((r) => [r.id, r.over]), [[1, []], [2, [1]]])
})

test('a put over the head with the same body writes nothing and says unchanged', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  assert.deepEqual(put(db, { ...base(now), body: 'one', over: [1] }), { ok: true, id: 1, unchanged: true })
  assert.equal(history(db, { project: P, kind: 'plan', name: 'engine' }).length, 1)
})

test('a put that names a version of a record that does not exist is refused', () => {
  const { db } = fresh()
  const w = put(db, { ...base(clock()), body: 'one', over: [1] })
  assert.match(refused(w), /no version to write over/)
  assert.equal(history(db, { project: P, kind: 'plan', name: 'engine' }).length, 0)
})

test('two puts over the same version both land, and the record is split with both ids', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  assert.deepEqual(put(db, { ...base(now), body: 'from ann', over: [1] }), { ok: true, id: 2 })
  assert.deepEqual(put(db, { ...base(now), body: 'from bo', over: [1] }), { ok: true, id: 3, split: [2, 3] })
  const got = get(db, { project: P, kind: 'plan', name: 'engine' })
  assert.equal(got?.form === 'versioned' && got.split, true)
  assert.deepEqual(got?.form === 'versioned' && got.heads.map((h) => h.id), [3, 2], 'newest first')
  assert.deepEqual(list(db).map((l) => [l.split, l.head, l.count]), [[true, 3, 3]])
})

test('a put over both heads settles the split', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  put(db, { ...base(now), body: 'a', over: [1] })
  put(db, { ...base(now), body: 'b', over: [1] })
  assert.deepEqual(put(db, { ...base(now), body: 'both', over: [2, 3] }), { ok: true, id: 4 })
  const got = get(db, { project: P, kind: 'plan', name: 'engine' })
  assert.deepEqual(got?.form === 'versioned' && [got.split, got.heads.map((h) => h.id)], [false, [4]])
})

test('a put over only one of two heads leaves it split, and says so', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  put(db, { ...base(now), body: 'a', over: [1] })
  put(db, { ...base(now), body: 'b', over: [1] })
  assert.deepEqual(put(db, { ...base(now), body: 'c', over: [2] }), { ok: true, id: 4, split: [3, 4] })
})

test('a write over a version that is already written over lands beside the newer one, as a split', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  put(db, { ...base(now), body: 'two', over: [1] })
  assert.deepEqual(put(db, { ...base(now), body: 'stale writer', over: [1] }), { ok: true, id: 3, split: [2, 3] }, 'nothing is lost and nobody wins silently')
})

test('an over that names a row of another record, or one that is not there, is refused', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), name: 'other', body: 'x' })
  put(db, { ...base(now), name: 'engine', body: 'one' })
  const w = put(db, { ...base(now), name: 'engine', body: 'two', over: [1] })
  assert.match(refused(w), /1 is not a version of plan engine/)
  assert.deepEqual(w.ok ? null : w.heads, [2])
  assert.equal(put(db, { ...base(now), name: 'engine', body: 'two', over: [99] }).ok, false)
  assert.deepEqual(put(db, { project: 'other', kind: 'plan', name: 'engine', body: 'p', now: now() }), { ok: true, id: 3 })
  assert.equal(put(db, { project: 'other', kind: 'plan', name: 'engine', body: 'q', over: [2], now: now() }).ok, false, 'the same name in another project is not this record')
  assert.equal(put(db, { ...base(now), name: 'engine', body: 'q', over: [0] }).ok, false)
  assert.equal(put(db, { ...base(now), name: 'engine', body: 'q', over: [1.5] }).ok, false)
})

test('a drop needs an over, the list hides a dropped name, and a put over the drop brings it back', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  assert.equal(drop(db, { ...base(now), over: [] }).ok, false)
  assert.deepEqual(drop(db, { ...base(now), over: [1] }), { ok: true, id: 2 })
  assert.deepEqual(list(db), [])
  assert.deepEqual(list(db, { all: true }).map((l) => [l.name, l.dropped]), [['engine', true]])
  assert.equal(getById(db, 2)?.how, 'drop')
  assert.equal(getById(db, 2)?.body, '')
  assert.deepEqual(put(db, { ...base(now), body: 'back', over: [2] }), { ok: true, id: 3 })
  assert.deepEqual(list(db).map((l) => [l.name, l.dropped, l.count]), [['engine', false, 3]])
})

test('a drop is never unchanged, even over a put whose body was empty', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: '' })
  assert.deepEqual(drop(db, { ...base(now), over: [1] }), { ok: true, id: 2 })
  assert.equal(history(db, { project: P, kind: 'plan', name: 'engine' }).length, 2)
})

test('add and put on one name refuse each other, either way round', () => {
  const { db } = fresh()
  const now = clock()
  add(db, { project: P, kind: 'ledger', name: 'runs', body: 'a', now: now() })
  assert.match(refused(put(db, { project: P, kind: 'ledger', name: 'runs', body: 'b', now: now() })), /is a list/)
  assert.match(refused(drop(db, { project: P, kind: 'ledger', name: 'runs', over: [1], now: now() })), /is a list/)
  put(db, { ...base(now), body: 'one' })
  assert.match(refused(add(db, { ...base(now), body: 'x' })), /versioned record/)
})

test('add always lands, with no overs, and a list reads back in order', () => {
  const { db } = fresh()
  const now = clock()
  const ids = ['a', 'b', 'c'].map((body) => add(db, { project: P, kind: 'ledger', name: 'runs', body, now: now() }))
  assert.deepEqual(ids, [{ ok: true, id: 1 }, { ok: true, id: 2 }, { ok: true, id: 3 }])
  const got = get(db, { project: P, kind: 'ledger', name: 'runs' })
  assert.deepEqual(got?.form === 'list' && got.entries.map((e) => e.body), ['a', 'b', 'c'])
  assert.deepEqual(history(db, { project: P, kind: 'ledger', name: 'runs' }).map((r) => r.over), [[], [], []])
  assert.deepEqual(list(db).map((l) => [l.form, l.count, l.head, l.split]), [['list', 3, 3, false]])
})

test('list is one line per name, filtered by project and kind; getById reads back what was written', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { project: 'lab', kind: 'plan', name: 'b', body: '1', now: now() })
  put(db, { project: 'lab', kind: 'plan', name: 'a', body: '1', now: now() })
  put(db, { project: 'lab', kind: 'note', name: 'a', body: '1', now: now() })
  put(db, { project: 'zed', kind: 'plan', name: 'a', body: '1', now: now() })
  assert.deepEqual(list(db).map((l) => `${l.project}/${l.kind}/${l.name}`), ['lab/note/a', 'lab/plan/a', 'lab/plan/b', 'zed/plan/a'])
  assert.deepEqual(list(db, { project: 'lab', kind: 'plan' }).map((l) => l.name), ['a', 'b'])
  assert.deepEqual(list(db, { project: 'nobody' }), [])
  assert.equal(getById(db, 99), null)
  assert.equal(getById(db, 4)?.project, 'zed')
  assert.equal(get(db, { project: 'lab', kind: 'plan', name: 'missing' }), null)
  assert.equal(get(db, { project: 'nobody', kind: 'plan', name: 'a' }), null)
})

test('history gives every row in order with the ids each was written over', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  put(db, { ...base(now), body: 'a', over: [1] })
  put(db, { ...base(now), body: 'b', over: [1] })
  put(db, { ...base(now), body: 'both', over: [3, 2] })
  assert.deepEqual(history(db, { project: P, kind: 'plan', name: 'engine' }).map((r) => [r.id, r.over]), [[1, []], [2, [1]], [3, [1]], [4, [2, 3]]])
})

test('a backslash in a name is kept as a slash, and a slash is allowed', () => {
  const { db } = fresh()
  put(db, { project: P, kind: 'plan', name: 'engine\\phase-1\\tasks', body: 'x', now: 1 })
  assert.deepEqual(list(db).map((l) => l.name), ['engine/phase-1/tasks'])
  assert.equal(get(db, { project: P, kind: 'plan', name: 'engine\\phase-1\\tasks' })?.form, 'versioned')
})

test('search finds a current version, and not a superseded one unless all', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'the walrus is here' })
  put(db, { ...base(now), body: 'the otter is here', over: [1] })
  assert.deepEqual(search(db, { words: 'otter' }).map((f) => f.id), [2])
  assert.deepEqual(search(db, { words: 'walrus' }), [])
  assert.deepEqual(search(db, { words: 'walrus', all: true }).map((f) => f.id), [1])
  assert.match(search(db, { words: 'otter' })[0]?.snippet ?? '', /\[otter\]/)
  assert.deepEqual(search(db, { words: 'otter', project: 'nobody' }), [])
  assert.deepEqual(search(db, { words: 'otter', kind: 'note' }), [])
  assert.deepEqual(search(db, { words: 'otter', kind: 'plan', project: P }).map((f) => f.id), [2])
  drop(db, { ...base(now), over: [2] })
  assert.deepEqual(search(db, { words: 'otter' }), [], 'a dropped record is not found')
  assert.deepEqual(search(db, { words: 'engine' }), [], 'nor by its name')
})

test('search finds list entries, newest first, and at most 50', () => {
  const { db } = fresh()
  const now = clock()
  for (let i = 0; i < 60; i++) add(db, { project: P, kind: 'ledger', name: 'runs', body: `run ${i} finished`, now: now() })
  const found = search(db, { words: 'finished' })
  assert.equal(found.length, 50)
  assert.equal(found[0]?.id, 60)
})

test('search survives quotes, dashes, colons, brackets and a lone star', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'a "quoted" word, a-dash, name: value, and (parens) AND OR NOT' })
  for (const words of ['"', '""', 'say "quoted"', '-dash', 'a-dash', 'name:', 'name: value', '*', '* *', '(parens)', 'AND', 'OR NOT', 'NEAR(', "it's", '^x', 'x*', '   ', '']) {
    assert.doesNotThrow(() => search(db, { words }), `words: ${JSON.stringify(words)}`)
  }
  assert.deepEqual(search(db, { words: 'quoted' }).map((f) => f.id), [1])
  assert.deepEqual(search(db, { words: '' }), [])
  assert.deepEqual(search(db, { words: 'AND' }).map((f) => f.id), [1], 'a keyword is a word')
})

test('an update or a delete run straight against the tables fails with the append-only message', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  put(db, { ...base(now), body: 'two', over: [1] })
  const statements = ["update records set body = 'x' where id = 1", 'delete from records where id = 1', 'update overs set over_id = 1 where record_id = 2', 'delete from overs where record_id = 2', 'delete from records', 'update records set at = 0']
  for (const sql of statements) assert.throws(() => db.exec(sql), /records are append only/, sql)
  assert.equal(getById(db, 1)?.body, 'one')
  assert.equal(history(db, { project: P, kind: 'plan', name: 'engine' }).length, 2)
})

test('a kind is a lower-case word, and a name is 1 to 200 characters with no control characters', () => {
  const { db } = fresh()
  const put1 = (kind: string, name: string): Written => put(db, { project: P, kind, name, body: 'x', now: 1 })
  for (const kind of ['', 'Plan', '1plan', 'plan_x', 'pl an', 'a'.repeat(33), 'plan/x']) assert.equal(put1(kind, 'n').ok, false, `kind ${kind}`)
  for (const kind of ['plan', 'a', 'brief-2', 'a'.repeat(32)]) assert.equal(put1(kind, `n-${kind}`).ok, true, `kind ${kind}`)
  for (const name of ['', 'a'.repeat(201), 'a\nb', 'a\u0000b', 'a\tb', 'a\u007fb']) assert.equal(put1('plan', name).ok, false, `name ${JSON.stringify(name)}`)
  for (const name of ['a'.repeat(200), 'dir/sub/name', 'with space', 'caf\u00e9']) assert.equal(put1('plan', name).ok, true, `name ${name}`)
  assert.equal(add(db, { project: P, kind: 'Bad', name: 'n', body: 'x', now: 1 }).ok, false)
  assert.equal(add(db, { project: P, kind: 'ok', name: '', body: 'x', now: 1 }).ok, false)
  assert.equal(put(db, { project: '', kind: 'plan', name: 'n', body: 'x', now: 1 }).ok, false)
  assert.equal(drop(db, { project: P, kind: 'Bad', name: 'n', over: [1], now: 1 }).ok, false)
})

test('a body is 5 MB at most, counted in bytes', () => {
  const { db } = fresh()
  const edge = 'a'.repeat(MAX_BODY_BYTES)
  assert.equal(put(db, { project: P, kind: 'plan', name: 'edge', body: edge, now: 1 }).ok, true)
  assert.equal(put(db, { project: P, kind: 'plan', name: 'over', body: `${edge}a`, now: 1 }).ok, false)
  assert.equal(put(db, { project: P, kind: 'plan', name: 'bytes', body: '\u00e9'.repeat(MAX_BODY_BYTES / 2 + 1), now: 1 }).ok, false, 'two bytes a character')
  assert.equal(add(db, { project: P, kind: 'ledger', name: 'runs', body: `${edge}a`, now: 1 }).ok, false)
})

test('the project root is the last one seen, and a write that gives none keeps it', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one', root: 'C:/old' })
  put(db, { ...base(now), body: 'two', over: [1], root: 'C:/new' })
  assert.equal(projects(db)[0]?.root, 'C:/new')
  put(db, { ...base(now), body: 'three', over: [2] })
  assert.equal(projects(db)[0]?.root, 'C:/new')
})

test('opening the file again keeps what is there, in WAL mode, at version 1', () => {
  const { db, file } = fresh()
  put(db, { ...base(clock()), body: 'one' })
  db.close()
  const again = open(file)
  assert.equal(getById(again, 1)?.body, 'one')
  assert.equal((again.prepare('pragma user_version').get() as { user_version: number }).user_version, 1)
  assert.equal((again.prepare('pragma journal_mode').get() as { journal_mode: string }).journal_mode, 'wal')
  again.close()
})

test('mustBeWal passes wal and refuses any other answer, or none, naming the mode and the file', () => {
  mustBeWal({ journal_mode: 'wal' }, 'x.db')
  assert.throws(() => mustBeWal({ journal_mode: 'delete' }, 'x.db'), /WAL mode.*delete.*x\.db/)
  assert.throws(() => mustBeWal(undefined, 'x.db'), /WAL mode.*nothing.*x\.db/)
  assert.throws(() => mustBeWal({}, 'x.db'), /WAL mode/)
})

test('a file made by a newer version is refused, with both numbers, and left alone', () => {
  const file = path.join(tmp(), 'new.db')
  const raw = new DatabaseSync(file)
  raw.exec('pragma user_version = 99')
  raw.close()
  assert.throws(() => open(file), (e: Error) => /newer version/.test(e.message) && e.message.includes('99') && e.message.includes(String(SCHEMA_VERSION)) && /nothing was read or written/.test(e.message))
  const check = new DatabaseSync(file)
  assert.equal((check.prepare('select count(*) as n from sqlite_master').get() as { n: number }).n, 0, 'no schema was made')
  check.close()
})

test('insert or replace over an existing id cannot get round the append-only rule', () => {
  const { db } = fresh()
  put(db, { ...base(clock()), body: 'one' })
  assert.throws(() => db.exec(`insert or replace into records (id, at, project_id, kind, name, how, body, sha) values (1, 9, 1, 'plan', 'engine', 'put', 'changed', 'x')`), /append only/)
  assert.equal(getById(db, 1)?.body, 'one')
})

test('a search whose words hold a NUL or other control characters does not throw', () => {
  const { db } = fresh()
  put(db, { ...base(clock()), body: 'alpha beta' })
  assert.doesNotThrow(() => search(db, { words: 'alpha\u0000beta' }))
  assert.doesNotThrow(() => search(db, { words: '\u0001\u007f' }))
  assert.equal(search(db, { words: 'al\u0000pha' }).length, 0, 'control characters split words, they are not matched')
})

test('a writer blocked by another connection gives up with a busy error, and its connection stays good', () => {
  const { db: first, file } = fresh()
  const second = open(file)
  first.exec('begin immediate')
  const t0 = Date.now()
  assert.throws(() => put(second, { ...base(clock()), body: 'one', wait: 200 }), /locked|busy/i)
  assert.ok(Date.now() - t0 < 2000, 'it gave up in about the wait it was given')
  assert.equal((second.prepare('pragma busy_timeout').get() as { timeout: number }).timeout, BUSY_MS)
  assert.equal(second.isTransaction, false)
  first.exec('commit')
  assert.deepEqual(put(second, { ...base(clock()), body: 'one' }), { ok: true, id: 1 })
  second.close()
})

test('a write that fails half way leaves nothing: the record and its overs land together or not at all', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'one' })
  const count = () => (db.prepare('select count(*) as n from records').get() as { n: number }).n
  db.exec(`create trigger boom before insert on overs begin select raise(abort, 'boom'); end`)
  assert.throws(() => put(db, { ...base(now), body: 'two', over: [1] }), /boom/)
  assert.equal(count(), 1)
  assert.equal(db.isTransaction, false)
  db.exec('drop trigger boom')
  assert.deepEqual(put(db, { ...base(now), body: 'two', over: [1] }), { ok: true, id: 2 })
  assert.equal(count(), 2)
})

test('search stays in step with versions: old ones only with all, dropped ones not at all', () => {
  const { db } = fresh()
  const now = clock()
  put(db, { ...base(now), body: 'alpha' })
  put(db, { ...base(now), body: 'beta', over: [1] })
  assert.deepEqual(search(db, { words: 'alpha' }), [])
  assert.deepEqual(search(db, { words: 'alpha', all: true }).map((f) => f.id), [1])
  assert.deepEqual(search(db, { words: 'beta' }).map((f) => f.id), [2])
  drop(db, { project: P, kind: 'plan', name: 'engine', over: [2], now: now() })
  assert.deepEqual(search(db, { words: 'beta' }), [])
})

test('several adds inside one transaction land together or not at all, and no other writer gets between them', () => {
  const { db, file } = fresh()
  const other = open(file)
  const now = clock()
  const line = (body: string, wait?: number) => ({ project: P, kind: 'ledger', name: 'l', body, now: now(), ...(wait === undefined ? {} : { wait }) })
  const kept = (): string[] => {
    const got = get(db, { project: P, kind: 'ledger', name: 'l' })
    return got?.form === 'list' ? got.entries.map((e) => e.body) : []
  }

  const both = transaction(db, BUSY_MS, () => {
    add(db, line('one'))
    assert.throws(() => add(other, line('between', 30)), /locked|busy/i)
    return add(db, line('two'))
  })
  assert.equal(both.ok, true)
  assert.deepEqual(kept(), ['one', 'two'])

  assert.throws(
    () =>
      transaction(db, BUSY_MS, () => {
        add(db, line('three'))
        throw new Error('stop')
      }),
    /stop/,
  )
  assert.deepEqual(kept(), ['one', 'two'])
  assert.equal(add(other, line('after')).ok, true, 'the lock is let go')
  other.close()
})
