import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, mock, test } from 'node:test'
import { DesktopIndex } from '../src/desktop.ts'
import { READ_NOTICE_MS, createApp } from '../src/http.ts'
import type { App } from '../src/http.ts'
import { createReads } from '../src/reads.ts'
import { createRoom, engineRoom, ROOM_CACHE_MS, ROOM_UNKNOWN_MS } from '../src/room.ts'
import type { RoomRun, RoomRunner } from '../src/room.ts'
import type { Reads } from '../src/reads.ts'
import { Store } from '../src/store.ts'
import { createWire } from '../src/wire.ts'
import type { Detail, Digest, Inbox, KeyCheck, RunSummary, ServedRun, Wire, WireAnswer } from '../src/types.ts'

const TOKEN = 'test-token-0123456789abcdefghij'
let app: App
let port = 0
let webRoot = ''
let clock = 1_000_000

interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  text: string
}

// Raw requests: fetch will not let a test set Host or Sec-Fetch-Site.
function request(method: string, pathname: string, o: { headers?: Record<string, string>; body?: string; port?: number } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: o.port ?? port, method, path: pathname, headers: o.headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(o.body)
  })
}

const post = (pathname: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> =>
  request('POST', pathname, { body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })

const hook = (body: unknown): Promise<Reply> => post(`/hook/${TOKEN}`, body)

async function inbox(): Promise<Inbox> {
  return JSON.parse((await request('GET', '/api/inbox')).text) as Inbox
}

let reads: Reads

before(async () => {
  webRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-web-'))
  fs.mkdirSync(path.join(webRoot, 'assets'))
  fs.writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><title>inbox</title>')
  fs.writeFileSync(path.join(webRoot, 'assets', 'app.js'), 'console.log(1)')
  fs.writeFileSync(path.join(path.dirname(webRoot), 'inbox-secret.txt'), 'not for serving')
  reads = createReads({ recheckMs: 0 })
  app = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: TOKEN, webRoot, now: () => clock, reads })
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  port = (app.server.address() as AddressInfo).port
})

after(async () => {
  await app.close()
  reads.close()
  fs.rmSync(webRoot, { recursive: true, force: true })
  fs.rmSync(path.join(path.dirname(webRoot), 'inbox-secret.txt'), { force: true })
})

test('a hook post is journaled and answered with an empty 200', async () => {
  const reply = await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'aaa', cwd: 'C:\\src\\lab', prompt: 'Ship the fix' })
  assert.equal(reply.status, 200)
  assert.equal(reply.text, '')
  const rows = (await inbox()).rows
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.group, 'working')
  assert.equal(rows[0]?.title, 'Ship the fix')
  assert.equal(rows[0]?.project, 'lab')
})

test('junk still gets an empty 200 and changes nothing', async () => {
  const before = (await inbox()).rows.length
  for (const body of ['not json', '[]', '{}', JSON.stringify({ hook_event_name: 'Stop' }), JSON.stringify({ hook_event_name: 'Inbox.Seen', session_id: 'aaa' })]) {
    const reply = await hook(body)
    assert.equal(reply.status, 200)
    assert.equal(reply.text, '')
  }
  const rows = (await inbox()).rows
  assert.equal(rows.length, before)
  assert.equal(rows[0]?.seen, false)
  const health = JSON.parse((await request('GET', '/api/health')).text) as { dropped: number }
  assert.equal(health.dropped, 5)
})

const health = async (): Promise<{ dropped: number; staleToken: number; events: number }> => JSON.parse((await request('GET', '/api/health')).text) as { dropped: number; staleToken: number; events: number }
const EMPTY = { status: 200, text: '' }
const slim = (r: Reply): { status: number; text: string } => ({ status: r.status, text: r.text })

test('the hook address answers a wrong token, a wrong method and a wrong host with an empty 200 and journals nothing', async () => {
  const before = await health()
  const stop = JSON.stringify({ hook_event_name: 'Stop', session_id: 'zzz' })
  assert.deepEqual(slim(await post('/hook/wrong', stop)), EMPTY)
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH', 'HEAD']) assert.deepEqual(slim(await request(method, `/hook/${TOKEN}`, { body: stop })), EMPTY, method)
  assert.deepEqual(slim(await post(`/hook/${TOKEN}`, stop, { host: 'evil.example' })), EMPTY)
  assert.deepEqual(slim(await post(`/hook/${TOKEN}`, stop, { host: `evil.example:${port}` })), EMPTY)
  const after = await health()
  assert.equal(after.events, before.events, 'nothing was journaled')
  assert.equal(after.dropped, before.dropped, 'none of these is a dropped body')
})

test('a wrong token is counted apart from a dropped body, and shown in /api/health', async () => {
  const before = await health()
  await post('/hook/wrong', { hook_event_name: 'Stop', session_id: 'zzz' })
  await post('/hook/', { hook_event_name: 'Stop', session_id: 'zzz' })
  const mid = await health()
  assert.equal(mid.staleToken, before.staleToken + 2)
  assert.equal(mid.dropped, before.dropped)
  // A wrong method or host with the right token is not a stale token, and a junk body is not one either.
  await request('GET', `/hook/${TOKEN}`)
  await post(`/hook/${TOKEN}`, '{}', { host: 'evil.example' })
  await hook('not json')
  const after = await health()
  assert.equal(after.staleToken, mid.staleToken)
  assert.equal(after.dropped, mid.dropped + 1)
})

// A request that says its body is large and then sends none of it: the answer must not wait for it.
function unfinished(method: string, pathname: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: { 'content-length': '1000000', ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        req.destroy()
        resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.on('error', reject)
    req.write('{')
  })
}

test('both posting addresses answer a wrong token, method or host at once, before the body is read', async () => {
  const before = await health()
  const json = { 'content-type': 'application/json' }
  for (const root of ['hook', 'engine']) {
    assert.deepEqual(await unfinished('POST', `/${root}/wrong`, json), EMPTY, `${root}: wrong token`)
    assert.deepEqual(await unfinished('PUT', `/${root}/${TOKEN}`, json), EMPTY, `${root}: wrong method`)
    assert.deepEqual(await unfinished('POST', `/${root}/${TOKEN}`, { ...json, host: 'evil.example' }), EMPTY, `${root}: wrong host`)
  }
  const after = await health()
  assert.equal(after.events, before.events)
  assert.equal(after.staleToken, before.staleToken + 2, 'the two wrong tokens, and nothing else')
})

test('the engine address counts a wrong token with the hook address, and nothing else', async () => {
  const before = await health()
  await request('POST', '/engine/wrong', { body: '{"runId":"en_abc123"}' })
  await request('GET', `/engine/${TOKEN}`)
  await request('POST', `/engine/${TOKEN}`, { body: '{"runId":"en_abc123"}', headers: { host: 'evil.example' } })
  const after = await health()
  assert.equal(after.staleToken, before.staleToken + 1)
  assert.equal(after.dropped, before.dropped)
})

test('only this machine, by its own address', async () => {
  assert.equal((await request('GET', '/api/inbox', { headers: { host: 'evil.example' } })).status, 403)
  assert.equal((await request('GET', '/', { headers: { host: `evil.example:${port}` } })).status, 403)
  assert.equal((await request('GET', '/api/inbox', { headers: { host: `localhost:${port}` } })).status, 200)
})

test('another site cannot read or act', async () => {
  assert.equal((await request('GET', '/api/inbox', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await request('GET', '/api/inbox', { headers: { origin: 'https://evil.example' } })).status, 403)
  assert.equal((await post('/api/sessions/aaa/seen', {}, { origin: 'https://evil.example' })).status, 403)
  // A plain form post from a page cannot carry JSON.
  assert.equal((await request('POST', '/api/sessions/aaa/seen', { body: '{}', headers: { 'content-type': 'text/plain' } })).status, 415)
})

test('a finished turn can be marked seen, snoozed and forgotten', async () => {
  clock += 5000
  await hook({ hook_event_name: 'Stop', session_id: 'aaa', last_assistant_message: 'Shipped.\n\nWant the changelog too?' })
  clock += 10_000
  let row = (await inbox()).rows[0]
  assert.equal(row?.group, 'move')
  assert.equal(row?.headline, 'Shipped.')
  assert.equal(row?.ask, 'Want the changelog too?')

  const detail = JSON.parse((await request('GET', '/api/sessions/aaa')).text) as Detail
  assert.equal(detail.lastPrompt, 'Ship the fix')
  assert.equal(detail.lastMessage, 'Shipped.\n\nWant the changelog too?')
  assert.deepEqual(detail.trail.map((t) => t.event), ['Stop', 'UserPromptSubmit'])
  assert.equal(detail.trail[1]?.summary, 'You: Ship the fix')

  assert.equal((await post('/api/sessions/aaa/seen', {})).status, 200)
  row = (await inbox()).rows[0]
  assert.equal(row?.group, 'recent')

  assert.equal((await post('/api/sessions/aaa/unseen', {})).status, 200)
  assert.equal((await inbox()).rows[0]?.group, 'move')

  assert.equal((await post('/api/sessions/aaa/snooze', { minutes: 30 })).status, 200)
  row = (await inbox()).rows[0]
  assert.equal(row?.group, 'quiet')
  assert.equal(row?.snoozeUntil, clock + 30 * 60_000)
  clock += 31 * 60_000
  assert.equal((await inbox()).rows[0]?.group, 'move')

  assert.equal((await post('/api/sessions/aaa/forget', {})).status, 200)
  assert.equal((await inbox()).rows.length, 0)
  assert.equal((await request('GET', '/api/sessions/aaa')).status, 200)
  assert.equal((await request('GET', '/api/sessions/nope')).status, 404)
  assert.equal((await post('/api/sessions/nope/seen', {})).status, 404)
})

test('an open inbox hears about every change', async () => {
  const seen: string[] = []
  const req = http.get({ host: '127.0.0.1', port, path: '/api/stream' })
  const res = await new Promise<http.IncomingMessage>((resolve) => req.on('response', resolve))
  assert.equal(res.headers['content-type'], 'text/event-stream')
  res.setEncoding('utf8')
  const next = (): Promise<string> => new Promise((resolve) => res.once('data', (d: string) => resolve(d)))
  seen.push(await next())
  const pending = next()
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'bbb', cwd: 'C:\\src\\other', prompt: 'Hello' })
  seen.push(await pending)
  req.destroy()
  assert.match(seen[0] ?? '', /^retry: 2000\ndata: \d+\n\n$/)
  assert.match(seen[1] ?? '', /^data: \d+\n\n$/)
  const first = Number(/data: (\d+)/.exec(seen[0] ?? '')?.[1])
  const second = Number(/data: (\d+)/.exec(seen[1] ?? '')?.[1])
  assert.equal(second, first + 1)
})

test('the interface is served, and nothing beside it', async () => {
  const home = await request('GET', '/')
  assert.equal(home.status, 200)
  assert.match(home.headers['content-type'] ?? '', /^text\/html/)
  assert.equal(home.headers['cache-control'], 'no-cache')
  assert.match(String(home.headers['content-security-policy']), /default-src 'self'/)

  const asset = await request('GET', '/assets/app.js')
  assert.equal(asset.text, 'console.log(1)')
  assert.match(asset.headers['cache-control'] ?? '', /immutable/)

  // An address inside the app falls back to the app.
  assert.match((await request('GET', '/session/abc')).text, /<title>inbox<\/title>/)
  assert.equal((await request('GET', '/assets/missing.js')).status, 404)
  // A file that sits right beside the interface's folder, asked for every way a path can climb.
  for (const climb of ['/%2e%2e/inbox-secret.txt', '/..%2finbox-secret.txt', '/..%5cinbox-secret.txt', '/assets/..%2f..%2finbox-secret.txt']) {
    const reply = await request('GET', climb)
    assert.notEqual(reply.status, 200, climb)
    assert.doesNotMatch(reply.text, /not for serving/, climb)
  }
  assert.equal((await request('GET', '/..%2finbox-secret.txt')).status, 403)
  assert.equal((await request('DELETE', '/')).status, 405)
})

test('a session with a transcript carries its cost in the detail and tokens in the row', async () => {
  const file = path.join(webRoot, 'ccc.jsonl')
  fs.copyFileSync(new URL('./fixtures/transcript-main.jsonl', import.meta.url), file)
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'ccc', cwd: 'C:\src\lab', prompt: 'Count it', transcript_path: file })
  // The queue reads what the first fetch asked for; the figure is there from the next.
  assert.equal((JSON.parse((await request('GET', '/api/sessions/ccc')).text) as Detail).cost, null)
  await reads.drain()
  const detail = JSON.parse((await request('GET', '/api/sessions/ccc')).text) as Detail
  assert.equal(detail.cost?.main.replies, 30)
  assert.equal(detail.cost?.tokens, 60 + 19591 + 77218)
  assert.equal(detail.cost?.dollars, null)
  assert.equal((await inbox()).rows.find((r) => r.id === 'ccc')?.tokens, 60 + 19591 + 77218)
  const none = JSON.parse((await request('GET', '/api/sessions/aaa')).text) as Detail
  assert.equal(none.cost, null)
  assert.equal(none.row.tokens, null)
  await post('/api/sessions/ccc/forget', {})
})

test('the trail pages by kind, and one event opens whole', async () => {
  const id = 'trail-http'
  const base = { session_id: id, cwd: 'C:\src\lab' }
  await hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Count me' })
  for (let i = 0; i < 3; i += 1) await hook({ ...base, hook_event_name: 'PostToolBatch' })
  await hook({ ...base, hook_event_name: 'Stop', last_assistant_message: 'Done.' })

  // The detail opens on the events worth reading first, with a count of every kind.
  const detail = JSON.parse((await request('GET', `/api/sessions/${id}`)).text) as Detail
  assert.deepEqual(detail.trailCounts, { you: 1, turn: 1, need: 0, agent: 0, tool: 3 })
  assert.deepEqual(detail.trail.map((t) => t.event), ['Stop', 'UserPromptSubmit'])

  const tools = JSON.parse((await request('GET', `/api/sessions/${id}/trail?kinds=tool&limit=2`)).text) as { items: Array<{ id: number; kind: string }>; more: boolean }
  assert.deepEqual(tools.items.map((t) => t.kind), ['tool', 'tool'])
  assert.equal(tools.more, true)

  const all = JSON.parse((await request('GET', `/api/sessions/${id}/trail?kinds=nonsense`)).text) as { items: Array<{ id: number }>; more: boolean }
  assert.equal(all.items.length, 5)
  assert.equal(all.more, false)

  const one = await request('GET', `/api/events/${all.items[0]?.id}`)
  assert.equal(one.status, 200)
  assert.equal((JSON.parse(one.text) as { event: string }).event, 'Stop')
  assert.equal((await request('GET', '/api/events/999999')).status, 404)
  assert.equal((await post(`/api/sessions/${id}/trail`, {})).status, 405)
})

test('the digest is empty until the page has been looked at, then counts what came after', async () => {
  const empty = JSON.parse((await request('GET', '/api/since')).text) as Digest
  assert.equal(empty.since, null)
  assert.equal(empty.totals.projects, 0)

  clock += 1000
  const looked = JSON.parse((await post('/api/looked', {})).text) as { ok: boolean; looked: number }
  assert.deepEqual(looked, { ok: true, looked: clock })

  clock += 1000
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'dig1', cwd: 'C:\\src\\lab', prompt: 'Go' })
  clock += 1000
  await hook({ hook_event_name: 'Stop', session_id: 'dig1', cwd: 'C:\\src\\lab', last_assistant_message: 'Done.' })
  clock += 3000
  const d = JSON.parse((await request('GET', '/api/since')).text) as Digest
  assert.equal(d.since, looked.looked)
  assert.equal(d.totals.turnsEnded, 1)
  assert.equal(d.totals.started, 1)
  assert.equal(d.projects[0]?.project, 'lab')

  // Looking again starts the count over.
  clock += 1000
  await post('/api/looked', {})
  assert.equal((JSON.parse((await request('GET', '/api/since')).text) as Digest).totals.projects, 0)
})

test('the digest addresses keep the checks the others have', async () => {
  assert.equal((await request('GET', '/api/since', { headers: { host: 'evil.example' } })).status, 403)
  assert.equal((await request('GET', '/api/since', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await post('/api/looked', {}, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await request('POST', '/api/looked', { body: '{}', headers: { 'content-type': 'text/plain' } })).status, 415)
  assert.equal((await request('GET', '/api/looked')).status, 405)
  assert.equal((await post('/api/since', {})).status, 405)
})

// Task 2: no request waits on a file. Each of these runs its own inbox over its own queue.
async function ownApp(q: Reads): Promise<{ app: App; port: number }> {
  const own = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: TOKEN, webRoot, now: () => clock, reads: q })
  await new Promise<void>((resolve) => own.server.listen(0, '127.0.0.1', resolve))
  return { app: own, port: (own.server.address() as AddressInfo).port }
}

// Input, output and cache write: the 3,044,289 of cache read is left out of a total.
const MAIN_TOKENS = 60 + 19591 + 77218

// Rule 1.
test('a hook post, the inbox and a session open no transcript, on a session whose transcript grew', async () => {
  const q = createReads({ recheckMs: 0 })
  const own = await ownApp(q)
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-rule1-'))
  try {
    const file = path.join(folder, 'grew.jsonl')
    const sub = path.join(folder, 'grew', 'subagents')
    fs.mkdirSync(sub, { recursive: true })
    fs.copyFileSync(new URL('./fixtures/transcript-main.jsonl', import.meta.url), file)
    fs.copyFileSync(new URL('./fixtures/transcript-agent.jsonl', import.meta.url), path.join(sub, 'agent-1.jsonl'))
    const at = { port: own.port }
    const send = (body: unknown): Promise<Reply> => request('POST', `/hook/${TOKEN}`, { ...at, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
    await send({ hook_event_name: 'UserPromptSubmit', session_id: 'grew', cwd: 'C:\\src\\lab', prompt: 'Grow', transcript_path: file })
    const tokens = async (): Promise<number | null | undefined> => (JSON.parse((await request('GET', '/api/inbox', at)).text) as Inbox).rows.find((r) => r.id === 'grew')?.tokens
    while ((await tokens()) === null || !q.idle()) await q.drain()
    const agentTokens = 24 + 6597 + 52243
    assert.equal(await tokens(), MAIN_TOKENS + agentTokens)

    // A reply of its own id, so the growth adds a known count.
    fs.appendFileSync(file, JSON.stringify({ type: 'assistant', message: { id: 'grown-1', model: 'claude-mythos-5-2', usage: { output_tokens: 1000 } } }) + '\n')
    const opened = q.reads()
    const listed = q.listings()
    assert.equal((await send({ hook_event_name: 'PostToolBatch', session_id: 'grew', transcript_path: file })).status, 200)
    assert.equal((await request('GET', '/api/inbox', at)).status, 200)
    assert.equal((await request('GET', '/api/sessions/grew', at)).status, 200)
    assert.equal(q.reads(), opened)
    assert.equal(q.listings(), listed)
    // The figure is the one already folded until the queue catches up, off every request.
    assert.equal(await tokens(), MAIN_TOKENS + agentTokens)
    q.recheck()
    await q.drain()
    assert.equal(q.reads(), opened + 1)
    assert.equal(await tokens(), MAIN_TOKENS + agentTokens + 1000)
  } finally {
    await own.app.close()
    q.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

// Rule 5.
test('a hook post made while a 20 MB read is queued is answered before that read finishes', async () => {
  const q = createReads({ recheckMs: 0 })
  const own = await ownApp(q)
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-rule5-'))
  try {
    const file = path.join(folder, 'big.jsonl')
    const lines: string[] = []
    const pad = 'p'.repeat(900)
    for (let i = 0; i < 21_000; i += 1) lines.push(JSON.stringify({ type: 'assistant', pad, message: { id: `m${i}`, model: 'claude-big', usage: { output_tokens: 1 } } }))
    fs.writeFileSync(file, lines.join('\n') + '\n')
    assert.ok(fs.statSync(file).size >= 20 * 1024 * 1024)
    const at = { port: own.port }
    const send = (body: unknown): Promise<Reply> => request('POST', `/hook/${TOKEN}`, { ...at, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
    await send({ hook_event_name: 'UserPromptSubmit', session_id: 'big', cwd: 'C:\\src\\lab', prompt: 'Big', transcript_path: file })
    // The fetch asks for the file; the queue starts reading it after the answer.
    assert.equal((await request('GET', '/api/inbox', at)).status, 200)
    assert.equal(q.idle(), false)
    const reply = await send({ hook_event_name: 'PostToolBatch', session_id: 'big' })
    assert.equal(reply.status, 200)
    assert.equal(reply.text, '')
    assert.equal(q.idle(), false)
    assert.ok(q.bytes() < fs.statSync(file).size)
    while (!q.idle()) await q.drain()
    const row = (JSON.parse((await request('GET', '/api/inbox', at)).text) as Inbox).rows.find((r) => r.id === 'big')
    assert.equal(row?.tokens, 21_000)
  } finally {
    await own.app.close()
    q.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

// Rule 6.
test('ten notices of change within 250 ms reach a stream client as one message', async () => {
  const q = createReads({ recheckMs: 0 })
  let tell = (): void => {}
  const own = await ownApp({ ...q, onChange: (fn) => ((tell = fn), () => {}) })
  try {
    const req = http.get({ host: '127.0.0.1', port: own.port, path: '/api/stream' })
    const res = await new Promise<http.IncomingMessage>((resolve) => req.on('response', resolve))
    res.setEncoding('utf8')
    let text = ''
    res.on('data', (d: string) => (text += d))
    // Lets what was written reach the client. Turns of the event loop, not timers: the timers are
    // the test's.
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r))
    }
    // Waits for the stream to say what `until` looks for, however slow the machine is. The bound
    // only ends a hang; no assertion is about how long the stream took.
    const seen = async (until: () => boolean, ms = 30_000): Promise<void> => {
      for (const end = Date.now() + ms; !until(); ) {
        if (Date.now() > end) assert.fail(`the stream did not say it in ${ms} ms: ${JSON.stringify(text)}`)
        await new Promise((r) => setImmediate(r))
      }
    }
    const messagesFrom = (from: number): string[] => text.slice(from).match(/data: \d+\n\n/g) ?? []
    await seen(() => text.endsWith('\n\n'))
    const opening = text
    assert.match(opening, /^retry: 2000\ndata: \d+\n\n$/)
    // Time is the test's own: the server's window is a timer, and the timer is moved by hand. So
    // the ten notices are spread across one window (each a step apart) however loaded the machine
    // is, and no assertion depends on how long anything really took.
    mock.timers.enable({ apis: ['setTimeout'] })
    const step = READ_NOTICE_MS / 20
    for (let i = 0; i < 10; i += 1) {
      tell()
      mock.timers.tick(step)
    }
    await settle()
    assert.deepEqual(messagesFrom(opening.length), [], 'no message before the window has run')
    // The window runs out: one message. Another whole window passes: no other.
    mock.timers.tick(READ_NOTICE_MS)
    await seen(() => messagesFrom(opening.length).length > 0)
    mock.timers.tick(READ_NOTICE_MS * 2)
    await settle()
    assert.equal(messagesFrom(opening.length).length, 1)
    // A notice after that window opens the next one: its own message, not a lost one.
    tell()
    mock.timers.tick(READ_NOTICE_MS)
    await seen(() => messagesFrom(opening.length).length > 1)
    req.destroy()
    assert.equal(messagesFrom(opening.length).length, 2)
  } finally {
    mock.timers.reset()
    await own.app.close()
    q.close()
  }
})

// Task 3: a session's runs, over HTTP.
test("a session's runs and one run are served, refused where they should be, and open no transcript", async () => {
  const q = createReads({ recheckMs: 0 })
  const own = await ownApp(q)
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-runs-'))
  try {
    const run = 'wf_5a9bbcc2-452'
    const file = path.join(folder, 'withruns.jsonl')
    fs.writeFileSync(file, '')
    const runDir = path.join(folder, 'withruns', 'subagents', 'workflows', run)
    fs.mkdirSync(runDir, { recursive: true })
    const fixture = new URL('./fixtures/run-w3/', import.meta.url)
    for (const name of fs.readdirSync(fixture)) if (/^(journal\.jsonl|agent-.*\.(jsonl|meta\.json))$/.test(name)) fs.copyFileSync(new URL(name, fixture), path.join(runDir, name))
    const at = { port: own.port }
    const get = (p: string, headers: Record<string, string> = {}): Promise<Reply> => request('GET', p, { ...at, headers })
    await request('POST', `/hook/${TOKEN}`, { ...at, body: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'withruns', cwd: 'C:\\src\\lab', transcript_path: file }), headers: { 'content-type': 'application/json' } })

    // The first answer is what the queue had read: nothing yet. Then the run.
    assert.deepEqual(JSON.parse((await get('/api/sessions/withruns/runs')).text), [])
    for (let i = 0; i < 12; i += 1) {
      await get('/api/sessions/withruns/runs')
      await get(`/api/sessions/withruns/runs/${run}`)
      // The session's cost reads the same agent files with a fold of its own.
      await get('/api/sessions/withruns')
      await q.drain()
    }
    const list = await get('/api/sessions/withruns/runs')
    assert.equal(list.status, 200)
    const summaries = JSON.parse(list.text) as RunSummary[]
    assert.deepEqual(
      summaries.map((r) => [r.id, r.agents]),
      [[run, 15]],
    )
    const one = await get(`/api/sessions/withruns/runs/${run}`)
    assert.equal(one.status, 200)
    const served = JSON.parse(one.text) as ServedRun
    assert.equal(served.id, run)
    assert.equal(served.agents.length, 15)
    assert.equal(served.reading, null)
    const detail = JSON.parse((await get('/api/sessions/withruns')).text) as Detail
    assert.deepEqual(detail.runs, summaries)

    // Not a listed folder, not a run id, not a session: 404. Not a GET: 405. Another site or host: 403.
    for (const p of ['/api/sessions/withruns/runs/wf_nothere', '/api/sessions/withruns/runs/other', '/api/sessions/withruns/runs/wf_', `/api/sessions/withruns/runs/..%2f${run}`, `/api/sessions/withruns/runs/${run}/x`, '/api/sessions/nope/runs', `/api/sessions/nope/runs/${run}`]) {
      assert.equal((await get(p)).status, 404, p)
    }
    for (const p of ['/api/sessions/withruns/runs', `/api/sessions/withruns/runs/${run}`]) {
      assert.equal((await request('POST', p, { ...at, body: '{}', headers: { 'content-type': 'application/json' } })).status, 405, p)
      assert.equal((await get(p, { 'sec-fetch-site': 'cross-site' })).status, 403, p)
      assert.equal((await get(p, { origin: 'https://evil.example' })).status, 403, p)
      assert.equal((await get(p, { host: 'evil.example' })).status, 403, p)
    }

    // Neither address, nor the session, opens a file: a grown transcript waits for the queue.
    fs.appendFileSync(path.join(runDir, 'agent-a1.jsonl'), JSON.stringify({ type: 'user', timestamp: new Date(served.endedAt ?? 0).toISOString() }) + '\n')
    const opened = q.reads()
    const listed = q.listings()
    assert.equal((await get('/api/sessions/withruns/runs')).status, 200)
    assert.equal((await get(`/api/sessions/withruns/runs/${run}`)).status, 200)
    assert.equal((await get('/api/sessions/withruns')).status, 200)
    assert.equal(q.reads(), opened)
    assert.equal(q.listings(), listed)
    q.recheck()
    await q.drain()
    assert.equal(q.reads(), opened + 1)
  } finally {
    await own.app.close()
    q.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }
})

// The layout is git's own (gitrepository-layout): a linked worktree's `.git` is a file naming
// <main>/.git/worktrees/<name>.
test('a session in a worktree beside its main checkout is served under the repository, and the hook is still answered at once', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-wt-')))
  const main = path.join(root, 'lab')
  const lane = path.join(root, 'lab-pages-a')
  fs.mkdirSync(path.join(main, '.git', 'worktrees', 'lab-pages-a'), { recursive: true })
  fs.mkdirSync(lane)
  fs.writeFileSync(path.join(lane, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'lab-pages-a')}\n`)
  const id = 'wt-session-1'
  const answered = await hook({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd: lane, prompt: 'build the lane' })
  assert.deepEqual([answered.status, answered.text], [200, ''])
  const row = (await inbox()).rows.find((r) => r.id === id)
  assert.deepEqual([row?.project, row?.branch], ['lab', 'lab-pages-a'])
  // A folder with nothing to read keeps its own name.
  await hook({ hook_event_name: 'UserPromptSubmit', session_id: 'wt-session-2', cwd: path.join(root, 'loose'), prompt: 'x' })
  assert.equal((await inbox()).rows.find((r) => r.id === 'wt-session-2')?.project, 'loose')
})

test('/api/health names the data folder in use and why, and null when it is not told', async () => {
  assert.equal((JSON.parse((await request('GET', '/api/health')).text) as { data: unknown }).data, null)
  const q = createReads({ recheckMs: 0 })
  const data = { dir: path.join(os.tmpdir(), 'main-checkout', 'data'), why: 'main checkout' }
  const own = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: TOKEN, webRoot, now: () => clock, reads: q, data })
  await new Promise<void>((resolve) => own.server.listen(0, '127.0.0.1', resolve))
  try {
    const reply = await request('GET', '/api/health', { port: (own.server.address() as AddressInfo).port })
    assert.deepEqual((JSON.parse(reply.text) as { data: unknown }).data, data)
  } finally {
    await own.close()
    q.close()
  }
})

// ---------- the room ----------
// The engine is never run here: a stub stands where the child process would be, and records what it was given.
const ROOM_JSON = JSON.stringify({ at: 1, vendors: { claude: { name: 'Claude' }, codex: { name: 'Codex' } }, problems: [], dataFolder: { dir: 'd', why: 'CENTIMANUS_DATA' }, limitsFile: { path: 'f', exists: false } })

const ROOM_KEY = 'k'.repeat(32)
const roomKey: KeyCheck = async (key) => {
  if (key === 'throws') throw new Error(`failed on ${key}`)
  return key === ROOM_KEY ? { ok: true } : { ok: false, error: 'that is not the key', key: true }
}
// As a paired browser posts it. A text is posted as it is.
const set = (c: { post: (p: string, body: unknown, headers?: Record<string, string>) => Promise<Reply> }, body: unknown): Promise<Reply> => c.post('/api/room/set', body !== null && typeof body === 'object' ? { pairing: ROOM_KEY, ...body } : body, OWN)
async function inRoomApp(run: RoomRunner, fn: (c: { get: (p: string) => Promise<Reply>; post: (p: string, body: unknown, headers?: Record<string, string>) => Promise<Reply>; request: typeof request; tick: (ms: number) => void; port: number }) => Promise<void>): Promise<void> {
  let at = 5_000_000
  const roomApp = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: TOKEN, webRoot, now: () => at, reads, room: createRoom({ run, now: () => at }), key: roomKey })
  await new Promise<void>((resolve) => roomApp.server.listen(0, '127.0.0.1', resolve))
  const p = (roomApp.server.address() as AddressInfo).port
  try {
    await fn({
      port: p,
      tick: (ms) => { at += ms },
      request: (m, u, o = {}) => request(m, u, { ...o, port: p }),
      get: (u) => request('GET', u, { port: p }),
      post: (u, body, headers = {}) => request('POST', u, { port: p, body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }),
    })
  } finally {
    await roomApp.close()
  }
}

test('GET /api/room: the engine is asked for --json, and the answer is kept for a short while', async () => {
  const given: string[][] = []
  await inRoomApp(async (args) => { given.push(args); return { ok: true, stdout: ROOM_JSON } }, async (c) => {
    const first = await c.get('/api/room')
    assert.equal(first.status, 200)
    assert.equal(JSON.parse(first.text).known, true)
    assert.equal(JSON.parse(first.text).room.vendors.codex.name, 'Codex')
    await c.get('/api/room')
    await Promise.all([c.get('/api/room'), c.get('/api/room')])
    assert.deepEqual(given, [['--json']], 'one child however often the page asks')
    c.tick(ROOM_CACHE_MS - 1)
    await c.get('/api/room')
    assert.equal(given.length, 1)
    c.tick(2)
    await c.get('/api/room')
    assert.equal(given.length, 2, 'asked again once the answer is old')
  })
})

test('GET /api/room: at the same moment, one child is started and every asker gets its answer', async () => {
  let started = 0
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  await inRoomApp(async () => { started += 1; await gate; return { ok: true, stdout: ROOM_JSON } }, async (c) => {
    const asks = [c.get('/api/room'), c.get('/api/room'), c.get('/api/room')]
    await new Promise((r) => setTimeout(r, 50))
    release()
    const replies = await Promise.all(asks)
    assert.deepEqual(replies.map((r) => JSON.parse(r.text).known), [true, true, true])
    assert.equal(started, 1)
  })
})

test('GET /api/room: an engine that times out, fails or answers nonsense is "not known", a 200 the page can read, kept only briefly', async () => {
  const answers: RoomRun[] = [
    { ok: false, error: 'private stderr text', timedOut: true },
    { ok: false, error: 'private stderr text', timedOut: false },
    { ok: true, stdout: 'not json' },
    { ok: true, stdout: '{"vendors":{}}' },
    { ok: true, stdout: ROOM_JSON },
  ]
  let n = 0
  await inRoomApp(async () => answers[n++] as RoomRun, async (c) => {
    const seen: unknown[] = []
    for (let i = 0; i < 4; i++) {
      const r = await c.get('/api/room')
      assert.equal(r.status, 200)
      assert.doesNotMatch(r.text, /private stderr text/, 'what the engine wrote to stderr is not passed on')
      seen.push(JSON.parse(r.text))
      c.tick(ROOM_UNKNOWN_MS + 1)
    }
    assert.deepEqual(seen, [
      { known: false, reason: 'the engine did not answer in time' },
      { known: false, reason: 'the engine could not say' },
      { known: false, reason: "the engine's answer could not be read" },
      { known: false, reason: "the engine's answer could not be read" },
    ])
    assert.equal(JSON.parse((await c.get('/api/room')).text).known, true, 'it is asked again, and a good answer shows')
  })
})

test('GET /api/room: a runner that throws is "not known", not a 500', async () => {
  await inRoomApp(async () => { throw new Error('spawn failed') }, async (c) => {
    const r = await c.get('/api/room')
    assert.equal(r.status, 200)
    assert.equal(JSON.parse(r.text).known, false)
  })
})

test('POST /api/room/set: the key is checked before the engine is started: none, a wrong one, or one that could not be checked changes nothing', async () => {
  const given: string[][] = []
  await inRoomApp(async (args) => { given.push(args); return { ok: true, stdout: 'set\n' } }, async (c) => {
    const good = { vendor: 'claude', key: 'weekly', value: 90 }
    assert.equal((await c.post('/api/room/set', good, OWN)).status, 400, 'no key')
    assert.equal((await c.post('/api/room/set', { ...good, pairing: '' }, OWN)).status, 400)
    const wrong = await c.post('/api/room/set', { ...good, pairing: 'w'.repeat(32) }, OWN)
    assert.deepEqual([wrong.status, JSON.parse(wrong.text)], [422, { ok: false, error: 'that is not the key', key: true }])
    const lost = await c.post('/api/room/set', { ...good, pairing: 'throws' }, OWN)
    assert.equal(lost.status, 422)
    assert.ok(!lost.text.includes('throws'))
    for (const site of ['cross-site', 'same-site', 'none']) assert.equal((await c.post('/api/room/set', { ...good, pairing: ROOM_KEY }, { ...OWN, 'sec-fetch-site': site })).status, 403, site)
    assert.deepEqual(given, [])
    assert.equal((await set(c, good)).status, 200)
    assert.deepEqual(given, [['--set', 'claude.weekly=90']])
  })
})

test('POST /api/room/set: the spec the child is given is built from the checked parts, and the cache is dropped', async () => {
  const given: string[][] = []
  await inRoomApp(async (args) => { given.push(args); return args[0] === '--set' ? { ok: true, stdout: 'Claude limits: five-hour 90 (default), weekly 95 (limits.json)\nwritten to f\n' } : { ok: true, stdout: ROOM_JSON } }, async (c) => {
    await c.get('/api/room')
    const done = await set(c, { vendor: 'claude', key: 'weekly', value: 95 })
    assert.equal(done.status, 200)
    assert.deepEqual(JSON.parse(done.text), { ok: true, line: 'Claude limits: five-hour 90 (default), weekly 95 (limits.json)' })
    assert.deepEqual(given[1], ['--set', 'claude.weekly=95'])
    await c.get('/api/room')
    assert.deepEqual(given.map((g) => g[0]), ['--json', '--set', '--json'], 'the next read starts a new child')
    assert.equal(JSON.parse((await set(c, { vendor: 'codex', key: 'weekly-reserve', value: 'default' })).text).ok, true)
    assert.deepEqual(given[3], ['--set', 'codex.weekly-reserve=default'])
    await set(c, { vendor: 'codex', key: 'reserve', value: 0 })
    assert.deepEqual(given[4], ['--set', 'codex.reserve=0'])
    await set(c, { vendor: 'codex', key: 'five-hour', value: 100 })
    assert.deepEqual(given[5], ['--set', 'codex.five-hour=100'])
  })
})

test('POST /api/room/set: a read that was out when a change came does not put its old answer in the cache', async () => {
  const given: string[][] = []
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => { release = r })
  await inRoomApp(async (args) => {
    given.push(args)
    if (args[0] === '--json' && given.length === 1) await gate
    return args[0] === '--set' ? { ok: true, stdout: 'set\n' } : { ok: true, stdout: ROOM_JSON }
  }, async (c) => {
    const old = c.get('/api/room')
    await new Promise((r) => setTimeout(r, 50))
    await set(c, { vendor: 'claude', key: 'reserve', value: 1 })
    release()
    await old
    await c.get('/api/room')
    assert.deepEqual(given.map((g) => g[0]), ['--json', '--set', '--json'])
  })
})

test("POST /api/room/set: the engine's refusal is the answer, and the cache is dropped all the same", async () => {
  await inRoomApp(async (args) => args[0] === '--set' ? { ok: false, error: '"0" is not a limit: a whole number from 1 to 100, or default', timedOut: false } : { ok: true, stdout: ROOM_JSON }, async (c) => {
    const r = await set(c, { vendor: 'claude', key: 'weekly', value: 0 })
    assert.equal(r.status, 422)
    assert.deepEqual(JSON.parse(r.text), { ok: false, error: '"0" is not a limit: a whole number from 1 to 100, or default', key: false })
  })
})

test('POST /api/room/set: another content type, a bad body, vendor, key or value is refused and no child is started', async () => {
  const given: string[][] = []
  await inRoomApp(async (args) => { given.push(args); return { ok: true, stdout: ROOM_JSON } }, async (c) => {
    const good = { pairing: ROOM_KEY, vendor: 'claude', key: 'weekly', value: 90 }
    assert.equal((await c.request('POST', '/api/room/set', { body: JSON.stringify(good), headers: { 'content-type': 'text/plain' } })).status, 415)
    assert.equal((await c.request('POST', '/api/room/set', { body: JSON.stringify(good), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415)
    assert.equal((await c.request('POST', '/api/room/set', { body: JSON.stringify(good) })).status, 415, 'no content type')
    assert.equal((await c.request('POST', '/api/room/set', { body: JSON.stringify(good), headers: { 'content-type': 'application/json' } })).status, 403, 'a program that does not say it is the page')
    assert.equal((await set(c, '{nope')).status, 400)
    assert.equal((await set(c, 'null')).status, 400)
    assert.equal((await set(c, '[]')).status, 400)
    const bad: unknown[] = [
      { ...good, vendor: 'gemini' }, { ...good, vendor: 'claude --x' }, { ...good, vendor: undefined },
      { ...good, key: 'five-hour=1 --set x' }, { ...good, key: 'reserves' }, { ...good, key: '' },
      { ...good, value: -1 }, { ...good, value: 101 }, { ...good, value: 1.5 }, { ...good, value: '90' }, { ...good, value: 'Default' },
      { ...good, value: null }, { ...good, value: Number.MAX_SAFE_INTEGER }, { ...good, value: ['default'] },
    ]
    for (const b of bad) assert.equal((await set(c, b)).status, 400, JSON.stringify(b))
    assert.equal((await set(c, { ...good, extra: '--json' })).status, 400, 'nor is a field that is not asked for')
    assert.deepEqual(given, [])
  })
})

test('the room routes take the method they name, and answer to the same Host and site rules as the rest of /api/', async () => {
  const given: string[][] = []
  await inRoomApp(async (args) => { given.push(args); return { ok: true, stdout: ROOM_JSON } }, async (c) => {
    assert.equal((await c.request('POST', '/api/room', { body: '{}', headers: { 'content-type': 'application/json' } })).status, 405)
    assert.equal((await c.request('GET', '/api/room/set')).status, 405)
    assert.equal((await c.request('GET', '/api/room', { headers: { host: 'evil.example' } })).status, 403)
    assert.equal((await c.request('GET', '/api/room', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
    const body = JSON.stringify({ pairing: ROOM_KEY, vendor: 'claude', key: 'weekly', value: 90 })
    assert.equal((await c.request('POST', '/api/room/set', { body, headers: { 'content-type': 'application/json', host: 'evil.example' } })).status, 403)
    assert.equal((await c.request('POST', '/api/room/set', { body, headers: { 'content-type': 'application/json', origin: 'https://evil.example' } })).status, 403)
    assert.equal((await c.request('POST', '/api/room/set', { body, headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' } })).status, 403)
    assert.deepEqual(given, [], 'none of them started a child')
  })
})

test('the real runner: one engine child, started without a shell, that answers "not known" when it cannot finish', async () => {
  // The engine's own entry is used with a timeout so short that it cannot finish: the answer is a refusal, not a hang.
  const run = await engineRoom(1)(['--json'])
  assert.equal(run.ok, false)
  assert.equal(run.ok === false && run.timedOut, true)
})

// ---------- the wire ----------
// A made-up Wire stands where the reader would be: the routes only pass on what it says.
const NOT_IN_USE: WireAnswer = { known: true, used: false, at: 1, hands: [], claims: [], refusals: [], asks: [], answered: [], messages: [], more: { messages: 0, refusals: 0, asks: 0, answered: 0 } }

function madeWire(over: Partial<Wire> = {}): Wire {
  return { version: () => 0, view: () => NOT_IN_USE, tick: () => {}, answer: async () => ({ ok: true }), ...over }
}

// The headers a browser sends with a post from the page itself.
const OWN = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }

async function inWireApp(wire: Wire | undefined, fn: (c: { app: App; port: number; get: (p: string, headers?: Record<string, string>) => Promise<Reply>; answer: (body: unknown, headers?: Record<string, string>) => Promise<Reply>; request: typeof request }) => Promise<void>, o: { log?: (line: string) => void } = {}): Promise<void> {
  const wireApp = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: TOKEN, webRoot, now: () => clock, reads, wire, ...o })
  await new Promise<void>((resolve) => wireApp.server.listen(0, '127.0.0.1', resolve))
  const p = (wireApp.server.address() as AddressInfo).port
  try {
    await fn({
      app: wireApp,
      port: p,
      get: (u, headers = {}) => request('GET', u, { port: p, headers }),
      answer: (body, headers = OWN) => request('POST', '/api/wire/answer', { port: p, body: typeof body === 'string' ? body : JSON.stringify(body), headers }),
      request: (m, u, opts = {}) => request(m, u, { ...opts, port: p }),
    })
  } finally {
    await wireApp.close()
  }
}

test('GET /api/wire answers from the Wire given, and /api/inbox carries its number', async () => {
  const view: WireAnswer = { known: false, reason: 'made up' }
  await inWireApp(madeWire({ view: () => view, version: () => 7 }), async (c) => {
    const r = await c.get('/api/wire')
    assert.deepEqual([r.status, JSON.parse(r.text)], [200, view])
    assert.equal((JSON.parse((await c.get('/api/inbox')).text) as Inbox).wire, 7)
    assert.equal((await c.request('POST', '/api/wire', { body: '{}', headers: OWN })).status, 405)
  })
})

test('GET /api/wire makes its text once for each answer kept, not for each request', async () => {
  let made = 0
  const answer = (reason: string): WireAnswer => ({ known: false, reason, toJSON: () => (made++, { known: false, reason }) }) as WireAnswer
  let view = answer('one')
  await inWireApp(madeWire({ view: () => view }), async (c) => {
    for (let i = 0; i < 5; i++) assert.equal((await c.get('/api/wire')).text, '{"known":false,"reason":"one"}')
    assert.equal(made, 1)
    view = answer('two')
    for (let i = 0; i < 5; i++) assert.equal((await c.get('/api/wire')).text, '{"known":false,"reason":"two"}')
    assert.equal(made, 2)
  })
})

test('with no Wire given, the wire is not in use', async () => {
  await inWireApp(undefined, async (c) => {
    const r = JSON.parse((await c.get('/api/wire')).text) as WireAnswer
    assert.ok(r.known && !r.used && r.hands.length === 0)
    assert.equal((JSON.parse((await c.get('/api/inbox')).text) as Inbox).wire, 0)
    const done = await c.answer({ key: 'k', ask: 1, text: 'yes' })
    assert.deepEqual([done.status, (JSON.parse(done.text) as { ok: boolean; key: boolean }).key], [422, false])
  })
})

test('POST /api/wire/answer gives the Wire the three fields: 200 when it is taken, 422 with its words when refused', async () => {
  const given: unknown[] = []
  let refusing = false
  const wire = madeWire({ answer: async (body) => (given.push(body), refusing ? { ok: false, error: 'ask 4 is already answered', key: false } : { ok: true }) })
  await inWireApp(wire, async (c) => {
    const body = { key: 'k', ask: 4, text: 'keep it' }
    const done = await c.answer(body)
    assert.deepEqual([done.status, JSON.parse(done.text)], [200, { ok: true }])
    assert.deepEqual(given, [body])
    refusing = true
    const not = await c.answer(body)
    assert.deepEqual([not.status, JSON.parse(not.text)], [422, { ok: false, error: 'ask 4 is already answered', key: false }])
  })
})

test('GET /api/wire and a hook post are answered while the child that reads the wire hangs', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-wire-'))
  fs.mkdirSync(path.join(data, 'wire', 'hands'), { recursive: true })
  let started = 0
  const wire = createWire({ data, db: path.join(data, 'records.db'), run: () => (started++, new Promise(() => {})) })
  try {
    await inWireApp(wire, async (c) => {
      const stream = http.get({ host: '127.0.0.1', port: c.port, path: '/api/stream' })
      await new Promise((resolve) => stream.on('response', resolve))
      assert.equal(started, 1, 'an open page starts a read at once')
      const r = await c.get('/api/wire')
      assert.deepEqual([r.status, JSON.parse(r.text)], [200, { known: false, reason: 'not read yet' }])
      const posted = await c.request('POST', `/hook/${TOKEN}`, { body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'w1', prompt: 'go' }), headers: { 'content-type': 'application/json' } })
      assert.deepEqual(slim(posted), EMPTY)
      stream.destroy()
    })
  } finally {
    fs.rmSync(data, { recursive: true, force: true })
  }
})

test('the wire is looked at only while a page is open, on the 2.5 second timer', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  let ticks = 0
  try {
    await inWireApp(madeWire({ tick: () => void ticks++ }), async (c) => {
      mock.timers.tick(10_000)
      await c.get('/api/wire')
      await c.get('/api/inbox')
      assert.equal(ticks, 0, 'no page is open')
      const watching = async (): Promise<number> => (JSON.parse((await c.get('/api/health')).text) as { watching: number }).watching
      const stream = http.get({ host: '127.0.0.1', port: c.port, path: '/api/stream' })
      stream.on('error', () => {})
      await new Promise((resolve) => stream.on('response', resolve))
      assert.equal(ticks, 1, 'at once when one opens')
      mock.timers.tick(5000)
      assert.equal(ticks, 3)
      stream.destroy()
      while ((await watching()) > 0) await new Promise((resolve) => setImmediate(resolve))
      mock.timers.tick(10_000)
      assert.equal(ticks, 3)
    })
  } finally {
    mock.timers.reset()
  }
})

test('POST /api/wire/answer: another method, type, size, body or site is refused, and the wire is not asked', async () => {
  const given: unknown[] = []
  const good = { key: 'k', ask: 4, text: 'keep it' }
  await inWireApp(madeWire({ answer: async (body) => (given.push(body), { ok: true }) }), async (c) => {
    assert.equal((await c.request('GET', '/api/wire/answer', { headers: OWN })).status, 405)
    const json = { 'sec-fetch-site': 'same-origin' }
    assert.equal((await c.answer(good, { ...json, 'content-type': 'text/plain' })).status, 415)
    assert.equal((await c.answer(good, json)).status, 415, 'no content type')
    // The header has to be there: a program sends none, and that is not "same origin".
    assert.equal((await c.answer(good, { 'content-type': 'application/json' })).status, 403)
    for (const site of ['none', 'same-site', 'cross-site', '']) assert.equal((await c.answer(good, { ...OWN, 'sec-fetch-site': site })).status, 403, site)
    assert.equal((await c.answer(good, { ...OWN, origin: 'https://evil.example' })).status, 403)
    assert.equal((await c.answer(good, { ...OWN, host: 'evil.example' })).status, 403)
    assert.equal((await c.answer({ ...good, text: 'x'.repeat(70_000) })).status, 413)
    for (const body of ['{nope', 'null', '[]', '"yes"']) assert.equal((await c.answer(body)).status, 400, body)
    for (const body of [{}, { ...good, key: '' }, { ...good, key: 7 }, { ...good, ask: '4' }, { ...good, ask: 0 }, { ...good, ask: 1.5 }, { ...good, text: ' ' }, { ...good, text: ['x'] }]) assert.equal((await c.answer(body)).status, 400, JSON.stringify(body))
    assert.deepEqual(given, [])
    assert.equal((await c.answer({ ...good, extra: '--force' })).status, 200)
    assert.deepEqual(given, [good], 'the three fields and no other reach the wire')
  })
})

test('the key and your words are in no log line and the key in no answer, whatever fails', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-wire-'))
  fs.mkdirSync(path.join(data, 'wire', 'hands'), { recursive: true })
  const body = { key: 'the-secret-key-of-this-test', ask: 4, text: 'words of my own' }
  const lines: string[] = []
  const args: string[] = []
  const wire = createWire({
    data,
    db: path.join(data, 'records.db'),
    run: async (a) => {
      args.push(...a)
      return { ok: false, stdout: '', error: `${body.key} ${body.text}`, timedOut: false }
    },
  })
  const thrower = madeWire({ answer: () => Promise.reject(new Error(`${body.key} ${body.text}`)) })
  try {
    for (const w of [wire, thrower]) {
      await inWireApp(
        w,
        async (c) => {
          const r = await c.answer(body)
          assert.equal(r.status, 422)
          assert.ok(!r.text.includes(body.key) && !r.text.includes(body.text), r.text)
        },
        { log: (line) => void lines.push(line) },
      )
    }
    assert.ok(args.length > 0 && !args.join(' ').includes(body.key) && !args.join(' ').includes(body.text))
    assert.deepEqual(lines.filter((l) => l.includes(body.key) || l.includes(body.text)), [])
  } finally {
    fs.rmSync(data, { recursive: true, force: true })
  }
})
