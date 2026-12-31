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
import { atlasChild, createWork, WORK_FRESH_MS, WORK_KEPT_MS, WORK_MAX_CHILDREN, WORK_MAX_KEPT, WORK_MAX_OUTPUT, WORK_MAX_WAITING, WORK_TIMEOUT_MS } from '../src/work.ts'
import type { AtlasRun } from '../src/work.ts'
import { GH_TOGETHER_MS } from '../../conductor/src/facts.ts'
import { open } from '../../records/src/db.ts'
import { put } from '../../records/src/records.ts'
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

// ---------- the reader: a made-up runner and clock stand for the child and the time ----------

const T = 1_000_000
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
const ran = (body: unknown): AtlasRun => ({ ok: true, stdout: typeof body === 'string' ? body : JSON.stringify(body), error: '', timedOut: false })
const failed = (over: Partial<AtlasRun> = {}): AtlasRun => ({ ok: false, stdout: '', error: 'boom', timedOut: false, ...over })
const view = (over: object = {}): object => ({ project: 'p', program: 'n', at: 5, oldAfter: 1, sources: [], problems: [], atOnce: 1, room: 1, steps: [], waiting: { items: [], unsure: [] }, ...over })
const programs = { at: 5, programs: [{ project: 'p', name: 'n', repo: null, steps: null, written: 1, trouble: null }] }

// A reader whose child answers when the test says.
function bench() {
  let at = T
  const calls: { args: string[]; done: (r: AtlasRun) => void }[] = []
  const work = createWork({ data: 'D', db: 'R', now: () => at, run: (args) => new Promise((done) => calls.push({ args, done })) })
  const later = (ms: number): void => void (at += ms)
  // One ask, and its answer if a child had to be started for it.
  const read = async (result: AtlasRun = ran(view()), o: { name?: string; fresh?: boolean; took?: number } = {}) => {
    const before = calls.length
    const got = work.program('p', o.name ?? 'n', o.fresh ?? false)
    await settle()
    const started = calls.length - before
    if (started > 0) {
      later(o.took ?? 0)
      calls.at(-1)?.done(result)
    }
    return { answer: await got, started }
  }
  return { work, calls, later, read, now: () => at }
}

const good = (a: WorkProgramAnswer): Extract<WorkProgramAnswer, { known: true }> => {
  assert.ok(a.known, JSON.stringify(a))
  return a
}

test('the child is given the command and the records file, and the answer says when the read began', async () => {
  const b = bench()
  const list = b.work.programs()
  await settle()
  assert.deepEqual(b.calls[0]?.args, ['programs', '--db', 'R', '--json'])
  b.later(300)
  b.calls[0]?.done(ran(programs))
  assert.deepEqual(await list, { known: true, at: T, programs: programs.programs, failed: null })
  const one = await b.read(ran(view()), { took: 2000 })
  assert.deepEqual(b.calls[1]?.args, ['work', 'n', '--project', 'p', '--db', 'R', '--json'])
  assert.deepEqual(one.answer, { known: true, at: T + 300, view: view(), failed: null })
})

test('nothing is read until a page asks, and a second ask joins the read that is out', async () => {
  const b = bench()
  b.later(10 * WORK_KEPT_MS)
  await settle()
  assert.equal(b.calls.length, 0)
  const asks = [b.work.program('p', 'n', false), b.work.program('p', 'n', false), b.work.program('p', 'n', true)]
  await settle()
  assert.equal(b.calls.length, 1)
  b.calls[0]?.done(ran(view()))
  const [a, c, d] = await Promise.all(asks)
  assert.ok(a === c && c === d)
})

test('each program has a read and an answer of its own, however its names could be run together', async () => {
  const b = bench()
  const asks = [b.work.program('a b', 'c', false), b.work.program('a', 'b c', false)]
  await settle()
  assert.equal(b.calls.length, 2)
  b.calls[0]?.done(ran(view({ room: 1 })))
  b.calls[1]?.done(ran(view({ room: 2 })))
  assert.deepEqual((await Promise.all(asks)).map((a) => good(a).view.room), [1, 2])
})

test('an answer is kept for 60 seconds from the end of its read', async () => {
  const b = bench()
  await b.read(ran(view()), { took: 3000 })
  b.later(WORK_KEPT_MS - 1)
  assert.equal((await b.read()).started, 0)
  b.later(1)
  assert.equal((await b.read()).started, 1)
  assert.deepEqual([WORK_KEPT_MS, WORK_FRESH_MS], [60_000, 5_000])
})

test('fresh reads again, no sooner than 5 seconds after the last read ended', async () => {
  const b = bench()
  await b.read(ran(view()), { took: 30_000 })
  b.later(WORK_FRESH_MS - 1)
  const held = await b.read(ran(view()), { fresh: true })
  assert.deepEqual([held.started, good(held.answer).at], [0, T])
  b.later(1)
  const again = await b.read(ran(view({ room: 2 })), { fresh: true })
  assert.deepEqual([again.started, good(again.answer).at, good(again.answer).view.room], [1, b.now(), 2])
})

test('anew reads again whatever is kept, and never joins a read that began before it', async () => {
  const b = bench()
  await b.read()
  const first = b.work.anew('p', 'n')
  await settle()
  assert.equal(b.calls.length, 2, 'what was just read is not taken')
  const second = b.work.anew('p', 'n')
  const page = b.work.program('p', 'n', false)
  await settle()
  assert.equal(b.calls.length, 2, 'one at a time')
  b.calls[1]?.done(ran(view({ room: 1 })))
  assert.equal(good(await first).view.room, 1)
  await settle()
  assert.equal(b.calls.length, 3, 'the read that was out began before the second was asked')
  b.calls[2]?.done(ran(view({ room: 2 })))
  assert.deepEqual([good(await second).view.room, good(await page).view.room], [2, 2])
  assert.equal((await b.read()).started, 0, 'and what it read is kept for the page')
  const failing = b.work.anew('p', 'n')
  await settle()
  b.calls[3]?.done(failed())
  assert.equal(good(await failing).failed?.reason, 'boom', 'a read that failed says so beside what is older')
})

test('forget: the next ask reads again, and one that is out is not taken for it', async () => {
  const b = bench()
  await b.read()
  b.work.forget()
  assert.equal((await b.read()).started, 1)
  assert.equal((await b.read()).started, 0)
  const out = b.work.program('p', 'n', true)
  b.later(WORK_FRESH_MS)
  const before = b.work.program('p', 'n', true)
  await settle()
  b.work.forget()
  const after = b.work.program('p', 'n', false)
  b.calls.at(-1)?.done(ran(view({ room: 5 })))
  await out
  assert.equal(good(await before).view.room, 5)
  await settle()
  b.calls.at(-1)?.done(ran(view({ room: 6 })))
  assert.equal(good(await after).view.room, 6)
})

const BAD: [string, AtlasRun, RegExp][] = [
  ['fails', failed({ error: 'no program n in p' }), /no program n in p/],
  ['fails without a word', failed({ error: '' }), /the atlas failed/],
  ['hangs', failed({ timedOut: true, error: '' }), /did not answer in time/],
  ['prints nonsense', ran('nonsense'), /could not be read/],
  ['prints null', ran('null'), /could not be read/],
  ['prints half an answer', ran({ project: 'p', program: 'n', steps: [] }), /could not be read/],
  ['prints another answer', ran(programs), /could not be read/],
  ['prints over 4 MB', ran(JSON.stringify(view({ program: 'x'.repeat(WORK_MAX_OUTPUT) }))), /over 4 MB/],
]

test('a read that fails keeps the last good answer beside why, and with none it is not known', async () => {
  for (const [how, result, why] of BAD) {
    const none = bench()
    const first = (await none.read(result, { took: 10 })).answer
    assert.ok(!first.known, how)
    assert.equal(first.at, T, how)
    assert.match(first.reason, why, how)
    // It is kept too: a page that asks again starts nothing for a while.
    assert.equal((await none.read()).started, 0, how)

    const some = bench()
    await some.read()
    some.later(WORK_KEPT_MS)
    const after = good((await some.read(result)).answer)
    assert.deepEqual([after.at, after.view, after.failed?.at], [T, view(), T + WORK_KEPT_MS], how)
    assert.match(after.failed?.reason ?? '', why, how)
    some.later(WORK_KEPT_MS)
    const mended = good((await some.read()).answer)
    assert.deepEqual([mended.at, mended.failed], [some.now(), null], how)
  }
})

test('the list of programs is read, kept and failed the same way', async () => {
  const b = bench()
  const ask = async (result: AtlasRun) => {
    const before = b.calls.length
    const got = b.work.programs()
    await settle()
    if (b.calls.length > before) b.calls.at(-1)?.done(result)
    return got
  }
  assert.deepEqual(await ask(ran(view())), { known: false, at: T, reason: "the atlas's answer could not be read" })
  b.later(WORK_KEPT_MS)
  await ask(ran(programs))
  b.later(WORK_KEPT_MS)
  const after = await ask(failed({ error: 'locked' }))
  assert.ok(after.known)
  assert.deepEqual([after.programs, after.failed], [programs.programs, { at: b.now(), reason: 'locked' }])
})

test('a runner that throws is "not known", never a throw, and its turn is given back', async () => {
  const work = createWork({ data: 'D', db: 'R', run: () => Promise.reject(new Error('no')) })
  for (let i = 0; i <= WORK_MAX_CHILDREN; i++) {
    const got = await work.program('p', `n${i}`, false)
    assert.ok(!got.known)
    assert.match(got.reason, /could not be started/)
  }
})

test('at most two children at once, the rest take turns, and past a bound an ask is answered without one', async () => {
  const b = bench()
  assert.equal(WORK_MAX_CHILDREN, 2)
  const total = WORK_MAX_CHILDREN + WORK_MAX_WAITING
  const asks = Array.from({ length: total }, (_, i) => b.work.program('p', `n${i}`, false))
  await settle()
  assert.equal(b.calls.length, 2)
  const over = await b.work.program('p', 'one too many', false)
  assert.ok(!over.known)
  assert.match(over.reason, /too many reads are waiting/)
  // One that waits is joined like one that is out.
  const joined = b.work.program('p', `n${total - 1}`, false)

  for (let i = 0; i < total; i++) {
    assert.equal(b.calls.length, Math.min(total, i + 2), `after ${i}`)
    b.calls[i]?.done(ran(view()))
    await settle()
  }
  assert.deepEqual(b.calls.map((c) => c.args[1]), Array.from({ length: total }, (_, i) => `n${i}`))
  for (const a of await Promise.all([...asks, joined])) good(a)
  // The refusal was not kept.
  assert.equal((await b.read(ran(view()), { name: 'one too many' })).started, 1)
})

test('the answers kept are bounded: the one read longest ago is read again', async () => {
  const b = bench()
  for (let i = 0; i < WORK_MAX_KEPT; i++) await b.read(ran(view()), { name: `n${i}` })
  assert.equal((await b.read(ran(view()), { name: 'n0' })).started, 0)
  await b.read(ran(view()), { name: 'more' })
  assert.equal((await b.read(ran(view()), { name: 'n1' })).started, 0)
  assert.equal((await b.read(ran(view()), { name: 'n0' })).started, 1)
})

// ---------- it can never slow the hook address ----------

test('a hook post is answered while the child that reads hangs, and while others wait behind it', async (t) => {
  let started = 0
  const ask = await appWith(t, createWork({ data: 'D', db: 'R', run: () => (started++, new Promise(() => {})) }))
  const hanging = ['/api/work', programUrl({ project: 'p', name: 'a' }), programUrl({ project: 'p', name: 'b' })].map((url) => ask('GET', url).catch(() => null))
  while (started < WORK_MAX_CHILDREN) await settle()
  const posted = await ask('POST', `/hook/${TOKEN}`, { body: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'w1', prompt: 'go' }), headers: { 'content-type': 'application/json' } })
  assert.deepEqual(posted, { status: 200, text: '' })
  assert.equal(await Promise.race([...hanging, Promise.resolve('out')]), 'out')
})

// ---------- the real child ----------

function records(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-work-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10 }))
  const data = path.join(root, 'data')
  fs.mkdirSync(data)
  return { root, data, db: path.join(data, 'records.db') }
}

test('the real atlas: the programs and one of them, as the types have them, and nothing is written', async (t) => {
  const r = records(t)
  // The repository is a folder that is not there, so gh cannot be started in it and asks nobody.
  const program = { version: 1, name: 'site', repo: `${r.root.replace(/\\/g, '/')}/gone`, base: 'main', steps: [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'try', kind: 'you' }] }
  const db = open(r.db)
  assert.ok(put(db, { project: 'example', kind: 'program', name: 'site', body: JSON.stringify(program), now: T }).ok)
  db.close()
  const before = fs.readFileSync(r.db)
  const work = createWork({ data: r.data, db: r.db })

  const list = await work.programs()
  assert.ok(list.known, JSON.stringify(list))
  assert.deepEqual(list.programs, [{ project: 'example', name: 'site', repo: program.repo, steps: 2, written: T, trouble: null }])

  const one = good(await work.program('example', 'site', false))
  assert.equal(one.failed, null)
  assert.deepEqual(one.view.steps.map((s) => [s.step, s.eligibility.kind, s.dispatch.answer]), [['A', 'not known', 'withheld'], ['try', 'ready', 'withheld']])
  assert.match(one.view.sources.find((s) => s.source === 'pull requests')?.why ?? '', /gh could not be run/)
  assert.deepEqual(one.view.waiting.items.map((i) => [i.kind, i.commands]), [['you', [`npm run conduct -- done site try --project example --db ${r.db.replace(/\\/g, '/')}`]]])
  assert.equal(one.view.waiting.unsure.length, 1)
  assert.deepEqual(fs.readFileSync(r.db), before)
  assert.deepEqual(fs.readdirSync(r.data), ['records.db'])

  // A name with what a shell would read is one argument, and the atlas's refusal comes back as it said it.
  const odd = await work.program('example', 'x" & echo hi', false)
  assert.ok(!odd.known)
  assert.equal(odd.reason, 'no program x" & echo hi in example. Write one with: conduct put <file>')
})

test('the real atlas: no records file is not known, with why; and a child past its time is ended', async (t) => {
  const r = records(t)
  const list = await createWork({ data: r.data, db: r.db }).programs()
  assert.ok(!list.known)
  assert.match(list.reason, /^there is no records file at /)
  assert.equal(fs.existsSync(r.db), false)
  assert.equal((await atlasChild(r.data, 1)(['programs', '--db', r.db])).timedOut, true)
})

test('the server\'s own start reads the builds of its data folder', () => {
  const main = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8')
  assert.match(main, /createWork\(\{ data: dataDir\(\), db: recordsFile\(dataDir\(\)\) \}\)/)
})

test('all that the atlas may ask gh together ends well before the child is ended', () => {
  assert.ok(GH_TOGETHER_MS + 10_000 <= WORK_TIMEOUT_MS)
})
