// Real processes writing to one records file at the same moment. These are proofs for the records
// area of scripts/ci/sensitive.json (S6), with records.test.ts: the file takes six writers at once
// and loses nothing. Each case is a few seconds on Windows, most of it Node starting.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { open } from '../src/db.ts'
import { get, history, put } from '../src/records.ts'
import { tmp } from './helpers.ts'

const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.ts')
const CHILD = path.join(import.meta.dirname, 'child.ts')
const NODE = ['--disable-warning=ExperimentalWarning']
const WRITERS = 6

type Done = { code: number | null; out: string; err: string }

function start(args: string[]): Promise<Done> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...NODE, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    child.stderr.on('data', (d: Buffer) => (err += d.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out, err }))
  })
}

test('six processes write over the same version at once: every row lands, six heads, and one of them was alone', { timeout: 40_000 }, async () => {
  const file = path.join(tmp('writers'), 'records.db')
  const db = open(file)
  put(db, { project: 'lab', kind: 'plan', name: 'engine', body: 'the first version', now: 1 })
  db.close()

  const done = await Promise.all(Array.from({ length: WRITERS }, (_, i) => start([MAIN, 'put', 'plan', 'engine', '--over', '1', '--text', `body from writer ${i}`, '--who', `w${i}`, '--db', file, '--project', 'lab'])))

  const codes = done.map((d) => d.code).sort()
  assert.ok(codes.every((c) => c === 0 || c === 3), `exit codes ${codes.join(',')}: ${done.map((d) => d.err).join('|')}`)
  assert.equal(codes.filter((c) => c === 0).length, 1, 'exactly one write was the only one over that version')
  assert.equal(codes.filter((c) => c === 3).length, WRITERS - 1)

  const check = open(file)
  const rows = history(check, { project: 'lab', kind: 'plan', name: 'engine' })
  assert.equal(rows.length, 1 + WRITERS, 'no write was lost')
  assert.deepEqual(new Set(rows.slice(1).map((r) => r.body)), new Set(Array.from({ length: WRITERS }, (_, i) => `body from writer ${i}`)))
  assert.ok(rows.slice(1).every((r) => r.over.length === 1 && r.over[0] === 1))
  const got = get(check, { project: 'lab', kind: 'plan', name: 'engine' })
  assert.equal(got?.form === 'versioned' && got.heads.length, WRITERS)
  assert.equal(got?.form === 'versioned' && got.split, true)
  check.close()
})

test('six processes each add 50 entries to one list: 300 entries, none lost', { timeout: 60_000 }, async () => {
  const file = path.join(tmp('writers'), 'records.db')
  open(file).close()

  const done = await Promise.all(Array.from({ length: WRITERS }, (_, i) => start([CHILD, 'add', file, `w${i}`, '50'])))
  assert.deepEqual(done.map((d) => d.code), Array(WRITERS).fill(0), done.map((d) => d.err).join('|'))

  const check = open(file)
  const got = get(check, { project: 'lab', kind: 'ledger', name: 'runs' })
  const entries = got?.form === 'list' ? got.entries : []
  assert.equal(entries.length, WRITERS * 50)
  assert.equal(new Set(entries.map((e) => e.body)).size, WRITERS * 50, 'every line is there once')
  for (let i = 0; i < WRITERS; i++) {
    const mine = entries.filter((e) => e.meta.who === `w${i}`).map((e) => e.body)
    assert.deepEqual(mine, Array.from({ length: 50 }, (_, n) => `w${i} line ${n}`), 'and each writer\'s lines are in the order it wrote them')
  }
  const text = check.prepare("select count(*) as n from records_text where records_text match '\"line\"'").get() as { n: number }
  assert.equal(text.n, WRITERS * 50, 'and every one can be searched')
  check.close()
})

test('writers in a loop, each write slow: they take turns, none waits for another to run out of rows', { timeout: 40_000 }, async () => {
  const file = path.join(tmp('writers'), 'records.db')
  open(file).close()
  const writers = 4
  const each = 12

  const children = Array.from({ length: writers }, (_, i) => spawn(process.execPath, [...NODE, CHILD, 'hold', file, `w${i}`, String(each)], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true }))
  const done = children.map((child) => {
    let err = ''
    child.stderr?.on('data', (d: Buffer) => (err += d.toString()))
    return new Promise<Done>((resolve) => child.on('close', (code) => resolve({ code, out: '', err })))
  })
  await Promise.all(children.map((child, i) => Promise.race([new Promise((ready) => child.once('message', ready)), done[i]])))
  for (const child of children) if (child.connected) child.send('go')
  const ended = await Promise.all(done)
  assert.deepEqual(ended.map((d) => d.code), Array(writers).fill(0), ended.map((d) => d.err).join('|'))

  const check = open(file)
  const got = get(check, { project: 'lab', kind: 'ledger', name: 'runs' })
  const order = got?.form === 'list' ? got.entries.map((e) => e.meta.who) : []
  check.close()
  assert.equal(order.length, writers * each)
  // A turn is a run of rows by one writer. A writer that asks again at once and gets the file
  // leaves about one turn each; writers that let the others in leave most rows a turn of their own.
  const turns = order.filter((who, i) => who !== order[i - 1]).length
  assert.ok(turns >= 14, `${turns} turns in ${order.length} rows: ${order.join(' ')}`)
})

test('six processes open a brand-new file at the same moment: all succeed and the schema is whole', { timeout: 40_000 }, async () => {
  const file = path.join(tmp('writers'), 'new', 'records.db')
  const done = await Promise.all(Array.from({ length: WRITERS }, () => start([CHILD, 'open', file])))
  assert.deepEqual(done.map((d) => d.code), Array(WRITERS).fill(0), done.map((d) => d.err).join('|'))
  const seen = done.map((d) => JSON.parse(d.out) as { version: number; tables: string[] })
  assert.ok(seen.every((s) => s.version === 1))
  const names = new Set(seen[0]?.tables)
  for (const n of ['projects', 'records', 'overs', 'records_text', 'records_name', 'overs_over', 'records_no_update', 'records_no_delete', 'overs_no_update', 'overs_no_delete', 'records_to_text']) assert.ok(names.has(n), `${n} is there`)
  assert.ok(seen.every((s) => s.tables.join() === seen[0]?.tables.join()), 'every one saw the same schema')
})
