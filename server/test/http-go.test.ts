// The addresses that start, stop and record from the page, and the wire's answer beside them: one check of
// who posts for them all. A made-up Go stands where go.ts would be.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { ClearReport } from '../../engine/src/checkout.ts'
import { liveness } from '../../engine/src/checkout.ts'
import { DesktopIndex } from '../src/desktop.ts'
import { createGo } from '../src/go.ts'
import { createApp } from '../src/http.ts'
import { Store } from '../src/store.ts'
import type { AheadGo } from '../src/ahead.ts'
import type { Ahead, Go, PlanIn, Wire } from '../src/types.ts'

const OWN = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }
const KEY = 'k'.repeat(32)
const RUN = 'en_abcdefgh00000001'
const IN = { key: KEY, project: 'p', program: 'q' }
const POSTS: [string, object][] = [
  ['/api/go/look', { key: KEY, what: { run: RUN, answer: 'words of my own' } }],
  ['/api/go/look', { key: KEY, what: { run: RUN, decisions: [{ item: 'S1', decision: 'fix', reason: 'words of my own' }] } }],
  ['/api/go/start', { key: KEY, ticket: 'a-ticket' }],
  ['/api/go/stop', { key: KEY, run: RUN }],
  ['/api/go/clear', { key: KEY, run: RUN, release: false }],
  ['/api/ahead/look', { key: KEY, what: { project: 'p', program: 'q', steps: [{ id: 's', on: 'codex' }], cap: 9, hours: 6 } }],
  ['/api/ahead/start', { key: KEY, ticket: 'a-ticket' }],
  ['/api/ahead/stop', { key: KEY }],
  ['/api/work/done', { ...IN, step: 's' }],
  ['/api/work/rule', { ...IN, ruling: 'r', text: 'words of my own' }],
  ['/api/plan/look', { key: KEY, file: 'words of my own', program: 'q' }],
  ['/api/plan/keep', { key: KEY, file: 'words of my own', program: 'q', repo: 'r', base: 'b', atOnce: '2', digest: 'd' }],
]

type Reply = { status: number; text: string }
async function appWith(t: TestContext, go: Go | undefined, lines: string[] = [], wire?: Wire, ahead: AheadGo | undefined = go && (go as unknown as AheadGo)) {
  const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-web-'))
  const app = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: 'test-token-0123456789abcdefghij', webRoot, go, ahead, planIn: go as unknown as PlanIn | undefined, wire, log: (l) => lines.push(l) })
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  const { port } = app.server.address() as AddressInfo
  t.after(async () => {
    await app.close()
    fs.rmSync(webRoot, { recursive: true, force: true })
  })
  return (method: string, pathname: string, body: unknown, headers: Record<string, string> = OWN): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
      })
      req.on('error', reject)
      req.end(typeof body === 'string' ? body : JSON.stringify(body))
    })
}
function madeGo(answer: () => Promise<unknown>) {
  const asked: [string, unknown][] = []
  const each = (name: string) => (input: unknown) => (asked.push([name, input]), answer())
  return { asked, go: { look: each('look'), start: each('start'), stop: each('stop'), clear: each('clear'), done: each('done'), rule: each('rule'), keep: each('keep') } as Go }
}
const taken = async (): Promise<unknown> => ({ ok: true, line: 'l' })

test('each address passes on its own act: 200 when it is taken, 422 with its words when it is not', async (t) => {
  const { go, asked } = madeGo(taken)
  const post = await appWith(t, go)
  for (const [url, body] of POSTS) assert.deepEqual([(await post('POST', url, body)).status, asked.at(-1)], [200, [url.split('/').at(-1), body]])
  const not = { ok: false, error: 'why not', key: true, began: 'no' }
  const refusing = await appWith(t, madeGo(async () => not).go)
  for (const [url, body] of POSTS) {
    const r = await refusing('POST', url, body)
    assert.deepEqual([r.status, JSON.parse(r.text)], [422, not])
  }
})

test("on every one of them, and on the wire's answer: another method, type, site, size or body is refused in that order, and nothing is asked", async (t) => {
  const { go, asked } = madeGo(taken)
  const wire: Wire = { version: () => 0, view: () => ({ known: false, reason: '' }), tick: () => {}, answer: async (i) => (asked.push(['answer', i]), { ok: true }) }
  const post = await appWith(t, go, [], wire)
  for (const [url, body] of [...POSTS, ['/api/wire/answer', { key: KEY, ask: 1, text: 'x' }] as [string, object]]) {
    const status = async (method: string, b: unknown, headers: Record<string, string>): Promise<number> => (await post(method, url, b, headers)).status
    const big = JSON.stringify({ ...body, pad: 'x'.repeat(70_000) })
    // Each is wrong in all that comes after it too.
    assert.equal(await status('PUT', big, {}), 405, url)
    assert.equal(await status('POST', big, {}), 415, url)
    assert.equal(await status('POST', big, { 'content-type': 'text/plain', 'sec-fetch-site': 'same-origin' }), 415, url)
    assert.equal(await status('POST', big, { 'content-type': 'application/json' }), 403, `${url}: a program sends no such header`)
    for (const site of ['none', 'same-site', 'cross-site']) assert.equal(await status('POST', body, { ...OWN, 'sec-fetch-site': site }), 403, url)
    assert.equal(await status('POST', body, { ...OWN, origin: 'https://evil.example' }), 403, url)
    assert.equal(await status('POST', body, { ...OWN, host: 'evil.example' }), 403, url)
    assert.equal(await status('POST', big, OWN), 413, url)
    for (const b of ['{nope', '', 'null', '[]', '{}']) assert.equal(await status('POST', b, OWN), 400, `${url} ${b}`)
    if (url !== '/api/wire/answer') assert.equal(await status('POST', { ...body, extra: 1 }, OWN), 400, url)
  }
  for (const url of ['/api/go/other', '/api/ahead/other']) assert.equal((await post('POST', url, {})).status, 404)
  assert.deepEqual(asked, [])
})

test('the key and your words are in no log line and no answer, whatever fails', async (t) => {
  const lines: string[] = []
  const post = await appWith(t, madeGo(() => Promise.reject(new Error(`${KEY} words of my own`))).go, lines)
  const said: string[] = []
  for (const [url, body] of POSTS) {
    const r = await post('POST', url, body)
    assert.equal(r.status, 422)
    // Whether an engine was started is not known then, and is not said to be.
    if (url === '/api/plan/keep') assert.equal((JSON.parse(r.text) as { kept?: string }).kept, 'not known')
    if (url === '/api/go/start') assert.equal((JSON.parse(r.text) as { began?: string }).began, 'not known')
    said.push(r.text)
    said.push((await post('POST', url, { ...body, key: 7 })).text)
  }
  assert.ok(![...lines, ...said].some((l) => l.includes(KEY) || l.includes('words of my own')), said.join('\n'))
})

test('the go-ahead there is, or was last, is read with no key and changes nothing', async (t) => {
  const one = { project: 'p', program: 'q', live: true } as Ahead
  const post = await appWith(t, undefined, [], undefined, { read: () => one } as AheadGo)
  const r = await post('GET', '/api/ahead', '', {})
  assert.equal(r.status, 200)
  const { now, ahead } = JSON.parse(r.text) as { now: number; ahead: Ahead }
  assert.deepEqual([typeof now, ahead], ['number', one])
  assert.equal((await post('POST', '/api/ahead', {})).status, 405)
  assert.equal((await post('GET', '/api/ahead', '', { host: 'evil.example' })).status, 403)
  assert.equal((JSON.parse((await (await appWith(t, undefined))('GET', '/api/ahead', '', {})).text) as { ahead: unknown }).ahead, null)
})

test('with no Go given nothing is started, and that is said', async (t) => {
  const post = await appWith(t, undefined)
  for (const [url, body] of POSTS) {
    const r = await post('POST', url, body)
    assert.deepEqual([r.status, (JSON.parse(r.text) as { error: string }).error], [422, url.startsWith('/api/plan/') ? 'this server keeps no plan' : 'this server starts nothing'])
  }
})

test('a folder is given back only with the right key and from this page: any other release asks the engine nothing and takes nothing from the rightful one', async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-go-'))
  t.after(() => fs.rmSync(data, { recursive: true, force: true }))
  const asked: string[][] = []
  const never = (): never => assert.fail('nothing else is asked')
  const go = createGo({
    data, db: path.join(data, 'records.db'), conduct: never, work: { anew: never, forget: () => {} },
    engine: { ask: async (args) => (asked.push(args), { started: true, code: 0, stdout: liveness({ owner: null } as ClearReport), stderr: '', timedOut: false }), start: never },
    key: async (key) => (key === KEY ? { ok: true } : { ok: false, error: 'that is not the key', key: true }),
    runs: { waits: never, known: (run) => run === RUN, over: () => false, left: never, look: never },
  })
  const post = await appWith(t, go)
  const clear = async (body: object, headers: Record<string, string> = OWN): Promise<number> => (await post('POST', '/api/go/clear', { run: RUN, ...body }, headers)).status
  assert.equal(await clear({ key: KEY, release: false }), 200)
  assert.equal(await clear({ release: true }), 400, 'no key')
  assert.equal(await clear({ key: '', release: true }), 400)
  assert.equal(await clear({ key: 'w'.repeat(32), release: true }), 422, 'a wrong one')
  for (const site of ['cross-site', 'same-site', 'none']) assert.equal(await clear({ key: KEY, release: true }, { ...OWN, 'sec-fetch-site': site }), 403)
  assert.equal(await clear({ key: KEY, release: true }, { ...OWN, origin: 'https://evil.example' }), 403)
  assert.deepEqual(asked, [['clear', RUN]])
  assert.equal(await clear({ key: KEY, release: true }), 200)
  assert.deepEqual(asked, [['clear', RUN], ['clear', RUN, '--release']])
  assert.equal(await clear({ key: KEY, release: true }), 422, 'once for each showing')
  assert.equal(asked.length, 2)
})

test('a hook post is answered while a look and a start are out', async (t) => {
  const post = await appWith(t, madeGo(() => new Promise(() => {})).go)
  for (const [url, body] of POSTS) post('POST', url, body).catch(() => {})
  await new Promise((r) => setTimeout(r, 100))
  const r = await post('POST', '/hook/test-token-0123456789abcdefghij', { hook_event_name: 'UserPromptSubmit', session_id: 'w1', prompt: 'go' })
  assert.deepEqual(r, { status: 200, text: '' })
})
