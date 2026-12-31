// A build's state on the server: the two addresses, and the reader that runs the atlas as a child.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { DesktopIndex } from '../src/desktop.ts'
import { createApp } from '../src/http.ts'
import { Store } from '../src/store.ts'
import type { Work, WorkProgramAnswer, WorkProgramsAnswer } from '../src/types.ts'

const TOKEN = 'test-token-0123456789abcdefghij'

type Reply = { status: number; text: string }
type Ask = (method: string, pathname: string, o?: { headers?: Record<string, string>; body?: string }) => Promise<Reply>

// An app of its own, with the reader given, and raw requests to it.
async function appWith(t: TestContext, work: Work | undefined): Promise<Ask> {
  const webRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-web-'))
  const app = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: TOKEN, webRoot, work })
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  const { port } = app.server.address() as AddressInfo
  t.after(async () => {
    await app.close()
    fs.rmSync(webRoot, { recursive: true, force: true })
  })
  return (method, pathname, o = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: o.headers }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
      })
      req.on('error', reject)
      req.end(o.body)
    })
}

// ---------- the two addresses ----------

const LIST: WorkProgramsAnswer = { known: false, at: 1, reason: 'made up list' }
const ONE: WorkProgramAnswer = { known: false, at: 2, reason: 'made up view' }
function madeWork() {
  const asked: unknown[] = []
  const work: Work = {
    programs: async () => (asked.push('programs'), LIST),
    program: async (...a) => (asked.push(a), ONE),
  }
  return { work, asked }
}
const programUrl = (q: Record<string, string>): string => `/api/work/program?${new URLSearchParams(q)}`

test('GET /api/work and /api/work/program answer what the reader says, with 200 also when it is not known', async (t) => {
  const { work, asked } = madeWork()
  const ask = await appWith(t, work)
  const list = await ask('GET', '/api/work')
  assert.deepEqual([list.status, JSON.parse(list.text)], [200, LIST])
  const one = await ask('GET', programUrl({ project: 'harbor-site', name: 'check out/2' }))
  assert.deepEqual([one.status, JSON.parse(one.text)], [200, ONE])
  await ask('GET', programUrl({ project: 'p', name: 'n', fresh: '1' }))
  await ask('GET', programUrl({ project: 'p', name: 'n', fresh: '0' }))
  assert.deepEqual(asked, ['programs', ['harbor-site', 'check out/2', false], ['p', 'n', true], ['p', 'n', false]])
})

test('anything but GET is 405 on both, and the reader is not asked', async (t) => {
  const { work, asked } = madeWork()
  const ask = await appWith(t, work)
  for (const url of ['/api/work', programUrl({ project: 'p', name: 'n' })]) {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) assert.equal((await ask(method, url, { headers: { 'content-type': 'application/json' } })).status, 405, `${method} ${url}`)
  }
  assert.equal((await ask('GET', '/api/work/other')).status, 404)
  assert.deepEqual(asked, [])
})

test('a name a command could misread never reaches the reader', async (t) => {
  const { work, asked } = madeWork()
  const ask = await appWith(t, work)
  const bad = ['', '-x', '--db', '-', 'a\nb', 'a\u0000b', 'a\tb', 'a\u007fb', 'a\u0085b', 'x'.repeat(201)]
  for (const value of bad) {
    for (const q of [{ project: value, name: 'n' }, { project: 'p', name: value }]) {
      const got = await ask('GET', programUrl(q))
      assert.equal(got.status, 400, JSON.stringify(q).slice(0, 80))
      assert.match((JSON.parse(got.text) as { error: string }).error, /project.*name/)
    }
  }
  for (const q of [{ project: 'p' }, { name: 'n' }] as Record<string, string>[]) assert.equal((await ask('GET', programUrl(q))).status, 400)
  assert.deepEqual(asked, [])
  assert.equal((await ask('GET', programUrl({ project: 'x'.repeat(200), name: 'a-b.c d' }))).status, 200)
  assert.equal(asked.length, 1)
})

test('another site is refused, and with no reader given the answer is that nothing is read', async (t) => {
  const { work, asked } = madeWork()
  const ask = await appWith(t, work)
  for (const url of ['/api/work', programUrl({ project: 'p', name: 'n' })]) assert.equal((await ask('GET', url, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.deepEqual(asked, [])

  const none = await appWith(t, undefined)
  for (const url of ['/api/work', programUrl({ project: 'p', name: 'n' })]) {
    const got = JSON.parse((await none('GET', url)).text) as WorkProgramsAnswer
    assert.ok(!got.known && got.reason === 'this server reads no work')
  }
})
