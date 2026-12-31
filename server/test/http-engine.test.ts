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
import type { Detail, Inbox } from '../src/types.ts'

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

test("the digest leaves out a seat's hook session, which is the run's and not a row of its own", async () => {
  const id = 'en_seat001'
  const seatRun = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-run-'))
  fs.writeFileSync(path.join(dir, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir: seatRun }))
  assert.equal((await request('POST', '/api/looked', '{}')).status, 200)
  clock += 1000
  const journal = [
    { type: 'run_start', runId: id, script: 'C:\kit\pair-smoke.js', cwd: 'C:\src\lab', cap: 2 },
    { type: 'agent_reserved', key: 'k1', label: 'builder', seat: 'claude', attempt: 1 },
    { type: 'agent_session', key: 'k1', session: 'seat-9' },
  ]
  fs.writeFileSync(path.join(seatRun, 'journal.jsonl'), journal.map((l, i) => `${JSON.stringify({ seq: i + 1, t: iso(clock), ...l })}\n`).join(''))
  await look({ runId: id })
  for (const session_id of ['seat-9', 'solo-9']) await request('POST', `/hook/${TOKEN}`, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id, cwd: 'C:\src\lab', prompt: 'Go' }))
  clock += 1000
  const digest = JSON.parse((await request('GET', '/api/since')).text) as { projects: { sessions: { id: string }[] }[] }
  const seen = digest.projects.flatMap((p) => p.sessions.map((s) => s.id)).sort()
  assert.deepEqual(seen, [id, 'solo-9'])
  assert.ok((await inbox()).rows.every((r) => r.id !== 'seat-9'), 'the inbox hides it too')
})

test('a run whose folder was removed after it ended is read from the copy the engine kept in the data folder, on the row and on its run page (#120)', async () => {
  const id = 'en_kept01'
  const gone = path.join(os.tmpdir(), `inbox-run-gone-${process.pid}`)
  fs.writeFileSync(path.join(dir, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir: gone }))
  const kept = path.join(dir, 'engine-runs', id)
  fs.mkdirSync(kept)
  const ended = lines(5).replaceAll(RUN, id).replaceAll('C:\\\\src\\\\lab', 'C:\\\\src\\\\kept')
  fs.writeFileSync(path.join(kept, 'journal.jsonl'), ended)
  assert.equal(fs.existsSync(gone), false)
  await look({ runId: id })
  const row = (await inbox()).rows.find((r) => r.id === id)
  assert.ok(row, 'the run is a row')
  assert.equal(row.engine?.how, 'returned')
  // A request is answered from what the queue has read so far: asked, read, then asked again.
  const page = async () => JSON.parse((await request('GET', `/api/sessions/${id}/runs/${id}`)).text) as { id?: string; state?: string }
  await page()
  await reads.drain()
  const got = await page()
  assert.equal(got.id, id, 'its run page reads the kept journal')
  assert.equal(got.state, 'ended')
})

test("a run whose last line is old but whose lock is fresh is running, on the row and on its run page, and goes quiet when the lock does", async () => {
  const id = 'en_fresh01'
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-run-'))
  const lock = path.join(dir, 'engine-locks', 'fresh.json')
  const touch = (at: number) => fs.writeFileSync(lock, JSON.stringify({ runId: id, touchedAt: iso(at) }))
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  touch(clock - 1000)
  fs.writeFileSync(path.join(dir, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir: fresh, lock }))
  // Every line is five minutes old: only the lock says the owner is alive.
  // In a checkout of its own: a later run in the same checkout would mean this one was gone on from.
  const old = lines(3).replaceAll(RUN, id).replaceAll('C:\\\\src\\\\lab', 'C:\\\\src\\\\fresh').replace(/"t":"[^"]+"/g, `"t":"${iso(clock - 300_000)}"`)
  fs.writeFileSync(path.join(fresh, 'journal.jsonl'), old)
  await look({ runId: id })
  const state = async (): Promise<[string | undefined, boolean | undefined, string | undefined, number | null | undefined]> => {
    const row = (await inbox()).rows.find((r) => r.id === id)
    await reads.drain()
    const run = JSON.parse((await request('GET', `/api/sessions/${id}/runs/${id}`)).text) as { state?: string; sessionEndedAt?: number | null }
    return [row?.group, row?.engine?.notRunning, run.state, run.sessionEndedAt]
  }
  await state()
  assert.deepEqual(await state(), ['working', false, 'running', null])
  // The owner stops touching it.
  clock += 61_000
  await state()
  const gone = await state()
  assert.deepEqual(gone.slice(0, 3), ['needs', true, 'unconfirmed'])
  assert.equal(typeof gone[3], 'number')
  // And touches it again: the lock's touch is what the page reads, not what was read once.
  touch(clock - 500)
  clock += 3000
  await state()
  assert.deepEqual(await state(), ['working', false, 'running', null])
})

test("what a run left is read from the folder it is registered with, and from no name in an address", async () => {
  const left = async (id: string, method = 'GET') => {
    const r = await request(method, `/api/sessions/${encodeURIComponent(id)}/left`)
    return [r.status, JSON.parse(r.text)] as [number, { known: boolean; why?: string }]
  }
  assert.equal(store.get(RUN)?.engine !== null, true)
  assert.deepEqual(await left(RUN), [200, { known: false, why: 'its result is not there' }])
  fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify({ status: 'stopped' }))
  assert.deepEqual(await left(RUN), [200, { known: true, decide: [], others: [], more: 0, problem: null, asIs: null }])
  assert.equal((await left(RUN, 'POST'))[0], 405)
  for (const id of ['en_unlisted1', runDir, '../engine-runs/en_abc123']) assert.equal((await left(id))[0], 404, id)
})

test('a run that a later one in its checkout went on from is said to be, also opened by itself', async () => {
  const detail = async (id: string) => (JSON.parse((await request('GET', `/api/sessions/${id}`)).text) as Detail).row.engine?.followed
  const [id, next] = ['en_later00001', fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-run-'))]
  clock += 60_000
  fs.writeFileSync(path.join(next, 'journal.jsonl'), lines(3).replaceAll(RUN, id))
  fs.writeFileSync(path.join(dir, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir: next }))
  await look({ runId: id })
  assert.deepEqual([await detail(RUN), await detail(id)], [true, false])
})
