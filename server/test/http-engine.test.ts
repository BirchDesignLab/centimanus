import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { DesktopIndex } from '../src/desktop.ts'
import { createEngineRuns } from '../src/engine-runs.ts'
import { createApp } from '../src/http.ts'
import type { App } from '../src/http.ts'
import { createReads } from '../src/reads.ts'
import type { Reads } from '../src/reads.ts'
import { Store } from '../src/store.ts'
import type { Inbox } from '../src/types.ts'

const TOKEN = 'test-token-0123456789abcdefghij'
const RUN = 'en_abc123'
let app: App
let port = 0
let store: Store
let reads: Reads
let dir = ''
let runDir = ''
let clock = Date.parse('2026-11-24T12:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

function request(method: string, pathname: string, body?: string, headers: Record<string, string> = { 'content-type': 'application/json' }): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(body)
  })
}
const look = (body: unknown, token = TOKEN) => request('POST', `/engine/${token}`, typeof body === 'string' ? body : JSON.stringify(body))
const inbox = async (): Promise<Inbox> => JSON.parse((await request('GET', '/api/inbox')).text) as Inbox

const lines = (n: number) =>
  [
    { type: 'run_start', runId: RUN, script: 'C:\\kit\\pair-smoke.js', cwd: 'C:\\src\\lab', cap: 2 },
    { type: 'preflight_ok', repo: 'C:\\src\\lab' },
    { type: 'agent_reserved', key: 'k1', label: 'builder', seat: 'claude', attempt: 1 },
    { type: 'agent_end', key: 'k1', attempt: 1, ok: true },
    { type: 'run_end', how: 'returned' },
  ]
    .slice(0, n)
    .map((l, i) => `${JSON.stringify({ seq: i + 1, t: iso(clock - 10_000 + i * 1000), ...l })}\n`)
    .join('')

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-data-'))
  runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-run-'))
  fs.mkdirSync(path.join(dir, 'engine-runs'))
  fs.writeFileSync(path.join(dir, 'engine-runs', `${RUN}.json`), JSON.stringify({ runId: RUN, runDir }))
  store = new Store(':memory:')
  reads = createReads({ recheckMs: 0 })
  const engine = createEngineRuns({ store, dir, now: () => clock, onChange: () => app.notify() })
  app = createApp({ store, desktop: new DesktopIndex(null), token: TOKEN, webRoot: dir, now: () => clock, reads, engine })
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  port = (app.server.address() as AddressInfo).port
})

after(async () => {
  await app.close()
  reads.close()
})

test('a post with a listed run id makes the inbox read that run, and is answered with an empty 200', async () => {
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), lines(3))
  const reply = await look({ runId: RUN })
  assert.deepEqual(reply, { status: 200, text: '' })
  const rows = (await inbox()).rows
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0]?.id, rows[0]?.group, rows[0]?.headline, rows[0]?.title], [RUN, 'working', 'builder at work', 'pair-smoke.js'])
})

test('the post carries no line: what is journaled is what the journal on disk says', async () => {
  const before = store.stats().events
  await look({ runId: RUN, type: 'run_end', how: 'returned', seq: 4, lines: [{ seq: 4, type: 'run_end' }] })
  assert.equal(store.stats().events, before)
  assert.equal(store.get(RUN)?.ended, false)
})

test('an unlisted id, a path in place of an id, a wrong token and a wrong method are all an empty 200 and change nothing', async () => {
  const before = store.stats()
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-other-'))
  fs.writeFileSync(path.join(outside, 'journal.jsonl'), lines(5).replaceAll(RUN, 'en_outside1'))
  for (const body of [{ runId: 'en_unlisted1' }, { runId: outside }, { runId: path.join(outside, 'journal.jsonl') }, { runId: '../engine-runs/en_abc123' }, { runId: 42 }, {}, 'not json', '']) {
    assert.deepEqual(await look(body), { status: 200, text: '' }, JSON.stringify(body))
  }
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), lines(4))
  assert.deepEqual(await look({ runId: RUN }, 'wrong-token-0123456789abcdefghij'), { status: 200, text: '' })
  assert.deepEqual(await request('GET', `/engine/${TOKEN}`), { status: 200, text: '' })
  assert.deepEqual(store.stats(), before)
})

test('a body too large is an empty 200 and is not read', async () => {
  const before = store.stats().events
  const reply = await look(JSON.stringify({ runId: RUN, pad: 'x'.repeat(4096) }))
  assert.deepEqual(reply, { status: 200, text: '' })
  assert.equal(store.stats().events, before)
  // The same id in a body of the right size is read.
  await look({ runId: RUN })
  assert.equal(store.stats().events, 4)
})

test('the hook address refuses a name that begins Engine.', async () => {
  const before = store.stats().events
  const reply = await request('POST', `/hook/${TOKEN}`, JSON.stringify({ hook_event_name: 'Engine.run_end', session_id: RUN, how: 'returned' }))
  assert.deepEqual(reply, { status: 200, text: '' })
  assert.equal(store.stats().events, before)
  assert.equal(store.get(RUN)?.ended, false)
  assert.equal((JSON.parse((await request('GET', '/api/health')).text) as { dropped: number }).dropped, 1)
})

test('a run that ended is still a row, with what it ended on', async () => {
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), lines(5))
  await look({ runId: RUN })
  const row = (await inbox()).rows[0]
  assert.deepEqual([row?.group, row?.headline, row?.ended, row?.engine?.how], ['recent', 'The script returned', true, 'returned'])
  clock += 3600_000
  assert.equal((await inbox()).rows[0]?.group, 'recent', 'an hour on, it is still there')
})

test('a run that stops touching its lock reads as not running, from the lock the inbox reads itself', async () => {
  const id = 'en_dead001'
  const dead = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-run-'))
  const lock = path.join(dir, 'engine-locks', 'dead.json')
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, JSON.stringify({ runId: id, touchedAt: iso(clock - 5000) }))
  fs.writeFileSync(path.join(dir, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir: dead, lock }))
  fs.writeFileSync(path.join(dead, 'journal.jsonl'), lines(3).replaceAll(RUN, id))
  await look({ runId: id })
  let row = (await inbox()).rows.find((r) => r.id === id)
  assert.deepEqual([row?.group, row?.engine?.notRunning], ['working', false])
  clock += 61_000
  row = (await inbox()).rows.find((r) => r.id === id)
  assert.deepEqual([row?.group, row?.kind, row?.engine?.notRunning], ['needs', 'failure', true])
})
