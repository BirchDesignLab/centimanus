import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { createReads, KEEP_MS, RECHECK_MS } from '../src/reads.ts'
import type { Reads } from '../src/reads.ts'
import { readUsage, usageFold } from '../src/usage.ts'

const MAIN = fs.readFileSync(new URL('./fixtures/transcript-main.jsonl', import.meta.url), 'utf8')
const AGENT = fs.readFileSync(new URL('./fixtures/transcript-agent.jsonl', import.meta.url), 'utf8')

let dir = ''
let file = ''
let clock = 0
let q: Reads

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-reads-'))
  file = path.join(dir, 'abc.jsonl')
  clock = 1_000_000
  q = createReads({ now: () => clock, recheckMs: 0 })
})
afterEach(() => {
  q.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the timings are the ones the brief names', () => {
  assert.equal(RECHECK_MS, 5000)
  assert.equal(KEEP_MS, 30_000)
})

test('an answer comes at once from what was folded: null before the first read, and the ask never reads', async () => {
  fs.writeFileSync(file, MAIN)
  assert.deepEqual(q.file(file, usageFold), { value: null, settled: false })
  assert.equal(q.reads(), 0)
  assert.equal(q.idle(), false)
  await q.drain()
  assert.equal(q.reads(), 1)
  assert.deepEqual(q.file(file, usageFold), { value: readUsage(MAIN), settled: true })
  assert.equal(q.idle(), true)
})

test('the queue yields to the event loop between steps', async () => {
  const line = JSON.stringify({ type: 'user', pad: 'z'.repeat(1000) })
  fs.writeFileSync(file, `${line}\n`.repeat(4000))
  q.file(file, usageFold)
  const between = await new Promise<boolean>((resolve) => setImmediate(() => resolve(q.idle())))
  assert.equal(between, false)
  assert.ok(q.reads() >= 1)
  await q.drain()
  assert.equal(q.file(file, usageFold).settled, true)
})

test('a read that changes an answer is told, and a re-check of an unchanged file is not', async () => {
  let told = 0
  const stop = q.onChange(() => (told += 1))
  fs.writeFileSync(file, MAIN)
  q.file(file, usageFold)
  await q.drain()
  assert.ok(told >= 1)
  const after = told
  q.recheck()
  await q.drain()
  assert.equal(told, after)
  fs.appendFileSync(file, AGENT)
  q.recheck()
  await q.drain()
  assert.equal(told, after + 1)
  assert.deepEqual(q.file(file, usageFold).value, readUsage(MAIN + AGENT))
  stop()
  fs.appendFileSync(file, AGENT)
  q.recheck()
  await q.drain()
  assert.equal(told, after + 1)
})

test('a path is kept up to date while it was asked for in the last 30 seconds, and then left alone', async () => {
  fs.writeFileSync(file, MAIN)
  q.file(file, usageFold)
  await q.drain()
  clock += KEEP_MS
  fs.appendFileSync(file, AGENT)
  q.recheck()
  await q.drain()
  assert.equal(q.reads(), 2)
  clock += 1
  fs.appendFileSync(file, AGENT)
  q.recheck()
  await q.drain()
  assert.equal(q.reads(), 2)
  // Asked for again: brought up to date on the next re-check.
  q.file(file, usageFold)
  q.recheck()
  await q.drain()
  assert.equal(q.reads(), 3)
  assert.deepEqual(q.file(file, usageFold).value, readUsage(MAIN + AGENT + AGENT))
})

test("a folder's names come sorted through the queue, and a missing folder is nothing known", async () => {
  const sub = path.join(dir, 'sub')
  fs.mkdirSync(sub)
  for (const name of ['b.jsonl', 'a.jsonl']) fs.writeFileSync(path.join(sub, name), '')
  assert.deepEqual(q.folder(sub), { value: null, settled: false })
  assert.deepEqual(q.folder(path.join(dir, 'none')), { value: null, settled: false })
  assert.equal(q.listings(), 0)
  await q.drain()
  assert.deepEqual(q.folder(sub), { value: ['a.jsonl', 'b.jsonl'], settled: true })
  assert.deepEqual(q.folder(path.join(dir, 'none')), { value: null, settled: true })
  assert.equal(q.listings(), 2)
  fs.writeFileSync(path.join(sub, 'c.jsonl'), '')
  let told = 0
  q.onChange(() => (told += 1))
  q.recheck()
  await q.drain()
  assert.deepEqual(q.folder(sub).value, ['a.jsonl', 'b.jsonl', 'c.jsonl'])
  assert.equal(told, 1)
})

test('a missing or unreadable file through the queue is nothing known, and nothing throws', async () => {
  const missing = path.join(dir, 'nope.jsonl')
  const folder = path.join(dir, 'folder.jsonl')
  fs.mkdirSync(folder)
  assert.doesNotThrow(() => q.file(missing, usageFold))
  assert.doesNotThrow(() => q.file(folder, usageFold))
  await q.drain()
  assert.deepEqual(q.file(missing, usageFold), { value: null, settled: true })
  assert.deepEqual(q.file(folder, usageFold), { value: null, settled: true })
})

test('the re-check runs by itself every few seconds while something is asked for', async () => {
  const timed = createReads({ recheckMs: 20 })
  try {
    fs.writeFileSync(file, MAIN)
    timed.file(file, usageFold)
    await timed.drain()
    fs.appendFileSync(file, AGENT)
    const deadline = Date.now() + 2000
    while (timed.reads() < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    await timed.drain()
    assert.deepEqual(timed.file(file, usageFold).value, readUsage(MAIN + AGENT))
  } finally {
    timed.close()
  }
})
