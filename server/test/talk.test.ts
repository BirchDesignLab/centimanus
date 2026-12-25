// The conversations on the page, through the server's own addresses: with the real child process and
// the offline script, and with a made-up child where it has to hang, die or talk nonsense. No Codex can
// be started here: it is never let through, and PATH is empty.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Line } from '../../talk/src/lines.ts'
import { lookOf } from '../../talk/src/settings.ts'
import { wait, within } from '../../talk/test/wait.ts'
import { linesIn } from '../../talk/test/whole.ts'
import { DesktopIndex } from '../src/desktop.ts'
import { createApp, TALK_IDLE_MS } from '../src/http.ts'
import { createReads } from '../src/reads.ts'
import { Store } from '../src/store.ts'
import { createTalk, MOST_LISTENING, TALK_REST_MS } from '../src/talk.ts'
import type { Talk, TalkAnswer, TalkListener } from '../src/talk.ts'

const TOKEN = 'test-token-0123456789abcdefghij'
const OWN = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }
const FIRST = 'When I come back, show me the last result I inspected and give me a way back to the whole project.'
const SELECTED = { provider: 'offline', subject: 'p/demo/c/12', label: 'Change 12' }
type Reply = { status: number; text: string; json: TalkAnswer & { [k: string]: unknown } }
type Event = { id: string; event: string; data: string }

async function bench(t: TestContext, set: Record<string, string>, o: { script?: string; timeoutMs?: number; lookMs?: number; now?: () => number; talk?: Talk } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-talk-'))
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|CENTIMANUS_.*)$/i.test(k))), PATH: '', ...set }
  const children: { process: ChildProcess; gone: Promise<void> }[] = []
  const args = o.script === undefined ? ['--disable-warning=ExperimentalWarning', path.join(import.meta.dirname, '..', '..', 'talk', 'src', 'main.ts'), 'serve', '--data', data] : ['-e', o.script]
  const talk = o.talk ?? createTalk({
    data, env, timeoutMs: o.timeoutMs ?? 30_000, ...(o.lookMs ? { lookMs: o.lookMs } : {}), ...(o.now ? { now: o.now } : {}),
    start() {
      const process_ = spawn(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
      children.push({ process: process_, gone: new Promise((resolve) => process_.on('exit', () => resolve())) })
      return process_
    },
  })
  const app = createApp({ store: new Store(':memory:'), desktop: new DesktopIndex(null), token: TOKEN, webRoot: data, reads: createReads(), talk })
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
  const port = (app.server.address() as AddressInfo).port
  const request = (method: string, p: string, body?: string, headers: Record<string, string> = {}): Promise<Reply> => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let text = ''
      res.setEncoding('utf8').on('data', (d: string) => { text += d }).on('end', () => resolve({ status: res.statusCode ?? 0, text, json: text.startsWith('{') ? (JSON.parse(text) as Reply['json']) : ({} as Reply['json']) }))
    })
    req.on('error', reject)
    req.end(body)
  })
  const post = (body: unknown, headers: Record<string, string> = OWN) => request('POST', '/api/talk', typeof body === 'string' ? body : JSON.stringify(body), headers)
  const query = (where: object): string => new URLSearchParams(where as Record<string, string>).toString()
  const listen = async (where: object, headers: Record<string, string> = {}) => {
    const events: Event[] = []
    const waits = new Set<() => void>()
    let ended = false
    let rest = ''
    const wake = (): void => { for (const w of [...waits]) w() }
    const req = http.get({ host: '127.0.0.1', port, path: `/api/talk/stream?${query(where)}`, headers })
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => { req.on('response', resolve); req.on('error', reject) })
    req.on('error', () => {})
    res.on('error', () => {})
    res.setEncoding('utf8').on('data', (d: string) => {
      const blocks = (rest + d).split('\n\n')
      rest = blocks.pop() ?? ''
      for (const block of blocks) {
        const of = (name: string): string => block.split('\n').find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2) ?? ''
        if (block.includes('data: ')) events.push({ id: of('id'), event: of('event'), data: of('data') })
      }
      wake()
    }).on('close', () => { ended = true; wake() })
    const until = async (what: string, is: () => boolean): Promise<void> => void (await wait(what, is, { waits, heard: () => ({ ended, events: events.length, last: events.at(-1) }) }))
    const lines = (): Line[] => events.filter((e) => !e.event).map((e) => JSON.parse(e.data) as Line)
    return {
      status: res.statusCode, events, lines, close: () => req.destroy(), ended: () => until('the end of the stream', () => ended),
      seq: (n: number) => until(`event ${n}`, () => lines().some((l) => l.kind === 'event' && l.event.seq === n)), over: () => until('the end of an answer', () => lines().some((l) => l.kind === 'ended')),
    }
  }
  t.after(async () => {
    await Promise.all([app.close(), talk.close()])
    for (const c of children) {
      c.process.kill()
      await c.gone
    }
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10 })
  })
  const hook = () => request('POST', `/hook/${TOKEN}`, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'go' }), { 'content-type': 'application/json' })
  const begun = async (project = 'demo') => ({ project, conversation: (await post({ do: 'start', project, ...SELECTED })).json.conversation as string })
  const send = (where: object, over: object = {}) => post({ do: 'send', ...where, message: 'm1', ...SELECTED, base: 0, text: FIRST, ...over })
  return { data, children, talk, app, port, get: (p: string) => request('GET', p), request, post, listen, query, hook, begun, send }
}
const OFFLINE = { CENTIMANUS_TALK: 'offline', CENTIMANUS_TALK_PACE: '0' }

test('with no setting no process is started, whatever is asked, and the page is told that nobody answers', async (t) => {
  const b = await bench(t, {})
  const state = await b.get('/api/talk/state')
  assert.equal(state.status, 200)
  assert.deepEqual(state.json, { ok: true, providers: [], first: null, provider: 'none', ready: false, why: 'Nobody answers here: CENTIMANUS_TALK is not set.' })
  const where = { project: 'demo', conversation: `c-${'0'.repeat(32)}` }
  for (const r of [await b.post({ do: 'start', project: 'demo', ...SELECTED }), await b.send(where), await b.get(`/api/talk?${b.query(where)}`), await b.get(`/api/talk/stream?${b.query(where)}`)]) {
    assert.equal(r.status, 422)
    assert.ok(!r.json.ok && r.json.code === 'nobody', r.text)
  }
  assert.equal(b.children.length, 0)
  assert.ok(!fs.existsSync(path.join(b.data, 'talk')))
})

test('nothing is started before a page asks', async (t) => {
  const b = await bench(t, OFFLINE)
  await b.hook()
  await b.get('/api/inbox')
  assert.equal(b.children.length, 0)
  const { providers, ...state } = (await b.get('/api/talk/state')).json as Reply['json'] & { providers: { id: string }[] }
  assert.deepEqual([providers.map((p) => p.id), state], [['offline'], { ok: true, first: 'offline', provider: 'offline', ready: true }])
  assert.equal(b.children.length, 1)
})

test('a post from anything but the page itself is refused, and only the fields of a page go further', async (t) => {
  const b = await bench(t, OFFLINE)
  const good = { do: 'start', project: 'demo', ...SELECTED }
  assert.equal((await b.post(good, { 'sec-fetch-site': 'same-origin' })).status, 415)
  assert.equal((await b.post(good, { 'content-type': 'application/json' })).status, 403)
  for (const site of ['none', 'same-site', 'cross-site']) assert.equal((await b.post(good, { ...OWN, 'sec-fetch-site': site })).status, 403, site)
  assert.equal((await b.post(good, { ...OWN, host: 'evil.example' })).status, 403)
  assert.equal((await b.post(good, { ...OWN, origin: 'https://evil.example' })).status, 403)
  assert.equal((await b.post({ ...good, label: 'x'.repeat(1_100_000) })).status, 413)
  for (const body of ['{nope', 'null', '[]', '{}', '{"do":"kept"}', '{"do":"follow"}', '{"do":"state"}', '{"do":"look"}', '{"do":"thread/start"}', '{"do":["send"]}']) assert.equal((await b.post(body)).status, 400, body)
  for (const [method, p] of [['PUT', '/api/talk'], ['POST', '/api/talk/state'], ['POST', '/api/talk/stream'], ['POST', '/api/talk/look']] as const) assert.equal((await b.request(method, p, '{}', OWN)).status, 405)
  assert.equal((await b.get('/api/talk/more')).status, 404)
  assert.equal(b.children.length, 0, 'none of it reached the child')

  // A child that says back what it was asked.
  const script = "require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const { id, ...got } = JSON.parse(l); console.log(JSON.stringify({ id, ok: true, got })) })"
  const echo = await bench(t, OFFLINE, { script })
  assert.deepEqual((await echo.post({ ...good, id: 7, of: 1, program: 'x', shared: 'y', env: {} })).json, { ok: true, got: good })
  assert.deepEqual((await echo.post({ ...good, do: 'preview', id: 7 })).json, { ok: true, got: { ...good, do: 'preview' } })
  assert.deepEqual((await echo.post({ ...good, do: 'send', include: [], unseen: ['t1'], digest: 'd', seen: 1 })).json, { ok: true, got: { ...good, do: 'send', include: [], unseen: ['t1'], digest: 'd' } })
  for (const what of ['start', 'preview', 'send', 'retry', 'new thread']) assert.deepEqual((await echo.post({ ...good, do: what, scope: 's', goOn: true })).json, { ok: true, got: { ...good, do: what, scope: 's', goOn: true } }, what)
})

test('the design goes through whole, however large the canvas makes it, and stands in what was shared', async (t) => {
  const b = await bench(t, OFFLINE)
  const where = await b.begun()
  const words = '\u5b57'.repeat(600)
  const pieces = Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, kind: 'result', box: { x: 0, y: 0, w: 4, h: 2 }, texts: { label: words, text: words, covers: words }, set: [], pinned: false, offered: true }))
  const design = { brief: { v: 1, project: 'demo', revision: 0, columns: 24, rows: 16, pieces, removed: [], choices: [] }, picked: 'p3' }
  assert.equal((await b.send(where, { design: { ...design, picked: '../x' } })).status, 400)
  const r = await b.send(where, { design })
  assert.deepEqual([r.status, r.json.turn], [200, 't1'], r.text.slice(0, 200))
  const lines = (await b.get(`/api/talk?${b.query(where)}`)).json.lines as Line[]
  const m = lines.find((l) => l.kind === 'message')
  assert.ok(m?.kind === 'message' && m.shared.includes(words) && m.shared.includes('Picked, as data: "p3"') && m.text === FIRST)
})

test('a refusal comes with what a preview would say now, and a message goes once the request says so', async (t) => {
  const b = await bench(t, OFFLINE)
  const where = await b.begun()
  const page = await b.listen(where)
  await b.post({ do: 'direct', fault: 'fail', at: 1 })
  await b.send(where)
  await page.over()
  const no = await b.send(where, { message: 'm2' })
  assert.deepEqual([no.status, no.json.ok, no.json.code, no.json.thread, no.json.unseen], [422, false, 'unseen turns', 'new', ['t1']])
  const { shared, digest } = (await b.post({ do: 'preview', ...where, ...SELECTED, base: 0, text: FIRST })).json
  assert.ok(typeof shared === 'string' && no.json.shared === shared && no.json.digest === digest)
  assert.equal((await b.send(where, { message: 'm2', include: [] })).status, 422, 'a yes has to say to what')
  assert.equal((await b.send(where, { message: 'm2', include: [], unseen: no.json.unseen })).status, 422, 'and to which text')
  const all = { message: 'm2', include: ['t1'], unseen: no.json.unseen }, other = await b.send(where, { ...all, digest })
  assert.deepEqual([other.status, other.json.code, other.json.included], [422, 'other text', ['t1']])
  assert.equal((await b.send(where, { ...all, digest: other.json.digest })).status, 200)
  page.close()
})

test('a message is sent, followed, cut off and gone on with, without a gap or a double', async (t) => {
  const b = await bench(t, OFFLINE)
  const where = await b.begun()
  const page = await b.listen(where)
  assert.equal(page.status, 200)
  await b.post({ do: 'direct', hold: 4 })
  assert.deepEqual((await b.send(where)).json, { ok: true, provider: 'offline', turn: 't1', attempt: 0 })
  assert.deepEqual((await b.send(where)).json, { ok: true, provider: 'offline', turn: 't1', attempt: 0, again: true })
  const second = await b.send(where, { message: 'm2' })
  assert.deepEqual([second.status, second.json.code], [422, 'under way'])
  await page.seq(3)
  page.close()
  const last = page.events.at(-1)!.id
  await b.post({ do: 'direct', go: true, hold: 6 })
  // The address still has the old number, as a browser's does. The header is newer.
  const back = await b.listen({ ...where, after: 0 }, { 'last-event-id': last })
  const other = await b.listen({ ...where, after: 2 })
  await back.seq(5)
  await b.post({ do: 'direct', go: true })
  await Promise.all([back.over(), other.over()])
  const all = [...page.events, ...back.events]
  assert.deepEqual(all.map((e) => Number(e.id)), all.map((_, i) => i + 1))
  assert.deepEqual(other.events, all.slice(2))
  const kept = await b.get(`/api/talk?${b.query(where)}`)
  assert.deepEqual(kept.json.lines, all.map((e) => JSON.parse(e.data) as Line))
  assert.ok(all.every((e) => e.data.includes('"provider":"offline"')))
})

test('two projects never mix, through the address either', async (t) => {
  const b = await bench(t, OFFLINE)
  const one = await b.begun('one')
  await b.send(one)
  const mixed = { project: 'two', conversation: one.conversation }
  assert.equal((await b.get(`/api/talk?${b.query(mixed)}`)).status, 404)
  assert.equal((await b.listen(mixed)).status, 404)
  assert.equal((await b.send(mixed, { message: 'm9' })).status, 404)
  assert.equal((await b.post({ do: 'cancel', ...mixed, turn: 't1', attempt: 0 })).status, 404)
})

test('the child is killed in the middle of an answer: the page is told, and the next request finds it broken off', async (t) => {
  const b = await bench(t, OFFLINE)
  const where = await b.begun()
  const page = await b.listen(where)
  await b.post({ do: 'direct', hold: 3 })
  await b.send(where)
  await page.seq(2)
  b.children[0]!.process.kill()
  await page.ended()
  assert.equal(page.events.at(-1)?.event, 'gone')
  assert.match(page.events.at(-1)?.data ?? '', /What was said is kept/)
  const back = await b.listen(where, { 'last-event-id': page.events.at(-2)!.id })
  await back.over()
  const end = back.lines().at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'restarted')
  assert.equal(b.children.length, 2)
  assert.equal((await b.post({ do: 'retry', provider: 'offline', ...where, turn: 't1', attempt: 1 })).status, 200)
})

test('a child that hangs holds no hook and no other page, and is ended', async (t) => {
  const b = await bench(t, OFFLINE, { script: 'process.stdin.resume()', timeoutMs: 1_500 })
  let answered = false
  const asking = b.get('/api/talk/state').then((r) => { answered = true; return r })
  const hook = await b.hook()
  assert.deepEqual([hook.status, hook.text], [200, ''])
  assert.equal((await b.get('/api/health')).status, 200)
  assert.equal(answered, false, 'both were answered while the child said nothing')
  const r = await asking
  assert.equal(r.status, 503)
  assert.ok(!r.json.ok && r.json.code === 'stopped' && /did not answer/.test(r.json.error))
  await within('the end of the child', b.children[0]!.gone)
})

test('a child that dies at once or talks nonsense is not started again and again', async (t) => {
  for (const script of ['process.exit(1)', 'console.log("hello"); process.stdin.resume()', 'console.log("null"); process.stdin.resume()']) {
    let at = 1_000_000
    const b = await bench(t, OFFLINE, { script, now: () => at })
    assert.equal((await b.get('/api/talk/state')).status, 503)
    assert.equal((await b.get('/api/talk/state')).status, 503)
    assert.equal(b.children.length, 1, script)
    at += TALK_REST_MS
    assert.equal((await b.get('/api/talk/state')).status, 503)
    assert.equal(b.children.length, 2, script)
  }
})

test('when the server ends the child ends, and what was under way is written down', async (t) => {
  const b = await bench(t, OFFLINE)
  const where = await b.begun()
  const page = await b.listen(where)
  await b.post({ do: 'direct', hold: 3 })
  await b.send(where)
  await page.seq(2)
  await Promise.all([b.app.close(), b.talk.close()])
  await within('the end of the child', b.children[0]!.gone)
  await page.ended()
  assert.equal(b.children[0]!.process.exitCode, 0, 'it ended by itself')
  const kept = fs.readFileSync(path.join(b.data, 'talk', where.conversation, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Line)
  const end = kept.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'shut down')
  assert.deepEqual(await b.talk.ask({ do: 'state' }), { ok: false, code: 'stopped', error: 'The inbox is closing.' })
  assert.equal(b.children.length, 1)
})

test('the process the server starts by itself has the conversations of its data folder, and ends with it', async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-talk-'))
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|CENTIMANUS_.*)$/i.test(k))), PATH: '', ...OFFLINE }
  // Nothing is said of how it is started.
  const talk = createTalk({ data, env, timeoutMs: 30_000 })
  const next = createTalk({ data, env, timeoutMs: 30_000 })
  t.after(async () => {
    await Promise.all([talk.close(), next.close()])
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10 })
  })
  assert.equal((await talk.ask({ do: 'state' }) as { first?: string }).first, 'offline')
  const { conversation } = (await talk.ask({ do: 'start', project: 'demo', ...SELECTED })) as { conversation?: string }
  const where = { project: 'demo', conversation }
  const lines: Line[] = []
  let over = (): void => {}
  const ended = new Promise<void>((resolve) => { over = resolve })
  const followed = await talk.follow({ ...where, after: 0 }, {
    line(text) {
      lines.push(JSON.parse(text) as Line)
      if (lines.at(-1)?.kind === 'ended') over()
    },
    gone: () => {},
  })
  assert.equal(followed.ok, true)
  assert.equal((await talk.ask({ do: 'send', ...where, message: 'm1', ...SELECTED, base: 0, text: FIRST })).ok, true)
  await within('the end of an answer', ended, () => lines)
  const end = lines.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'done')
  assert.ok(lines.every((l) => l.provider === 'offline'))
  assert.equal(fs.readFileSync(path.join(data, 'talk', String(conversation), 'journal.jsonl'), 'utf8').trimEnd().split('\n').length, lines.length)
  // The hold on the folder goes with the process: another has it at once.
  await talk.close()
  assert.equal((await next.ask({ do: 'state' })).ok, true)
})

/** A file for what a child was asked, in a folder that no other test has. */
function keptIn(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-talk-kept-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }))
  return path.join(dir, 'asked.jsonl')
}
// Children that say yes to whatever they are asked, or nothing, and keep what they were asked.
const KEEPS = (answers: boolean): string => `require('readline').createInterface({ input: process.stdin }).on('line', (l) => { require('fs').appendFileSync(process.env.KEPT, l + '\\n'); ${answers ? 'console.log(JSON.stringify({ id: JSON.parse(l).id, ok: true }))' : ''} })`

test('a page that goes is no longer told anything, and only so many may listen at once', async (t) => {
  const kept = keptIn(t)
  const b = await bench(t, { ...OFFLINE, KEPT: kept }, { script: KEEPS(true) })
  const pages = await Promise.all(Array.from({ length: MOST_LISTENING }, () => b.listen({ project: 'demo', conversation: 'c' })))
  assert.ok(pages.every((p) => p.status === 200))
  const more = await b.listen({ project: 'demo', conversation: 'c' })
  assert.equal(more.status, 503)
  const asked = () => linesIn<{ id: number; do: string; of?: number }>(kept)
  assert.equal(asked().length, MOST_LISTENING, 'the one too many was not even asked for')
  pages[0]!.close()
  await wait('the child is told that a page has gone', () => asked().some((a) => a.do === 'unfollow'), { heard: asked })
  const [first] = asked().filter((a) => a.do === 'unfollow')
  assert.ok(asked().some((a) => a.do === 'follow' && a.id === first?.of))
  assert.equal((await b.listen({ project: 'demo', conversation: 'c' })).status, 200, 'and there is room for another')
  for (const p of pages) p.close()
})

test('only so many requests wait at once: one more is refused at once, and the others are not touched', async (t) => {
  const kept = keptIn(t)
  const b = await bench(t, { ...OFFLINE, KEPT: kept }, { script: KEEPS(false) })
  let answered = 0
  const waiting = Array.from({ length: 50 }, () => b.talk.ask({ do: 'state' }).then((a) => { answered++; return a }))
  const more = await b.talk.ask({ do: 'state' })
  assert.ok(!more.ok && more.code === 'stopped' && /Too much/.test(more.error))
  assert.equal(answered, 0)
  await b.talk.close()
  assert.ok((await Promise.all(waiting)).every((a) => !a.ok && a.code === 'stopped'))
})

test('a child that never ends its line is ended', async (t) => {
  const b = await bench(t, OFFLINE, { script: "process.stdin.once('data', () => { for (let i = 0; i < 25; i++) process.stdout.write('x'.repeat(1024 * 1024)) })" })
  const r = await b.talk.ask({ do: 'state' })
  assert.ok(!r.ok && r.code === 'stopped' && /stopped/.test(r.error))
  await within('the end of the child', b.children[0]!.gone)
})

// A conversation as long as one may be, in the hand of the test: `line` gives a page one, `gone` resolves
// once a page was let go or has left.
const LONG = Array.from({ length: 200 }, (_, i) => JSON.stringify({ line: i + 1, kind: 'note', words: 'x'.repeat(20_000) }))
/** Ticks the clock that the test has in its hand until the page was let go. */
const letGo = async (t: TestContext, hand: { gone: Promise<void> }): Promise<void> => {
  let gone = false
  void hand.gone.then(() => { gone = true })
  await wait('the page is let go', () => {
    if (!gone) t.mock.timers.tick(TALK_IDLE_MS)
    return gone
  })
}
function inHand(first: string[]) {
  let leave = (): void => {}
  let ask = (): void => {}
  const gone = new Promise<void>((resolve) => { leave = resolve })
  const asked = new Promise<void>((resolve) => { ask = resolve })
  const listeners: TalkListener[] = []
  const talk: Talk = {
    ask: async () => ({ ok: true }),
    async follow(_, listener) {
      listeners.push(listener)
      ask()
      for (const l of first) listener.line(l)
      return { ok: true, stop: () => leave() }
    },
    close: async () => {},
  }
  return { talk, gone, asked, line: (text: string) => { for (const l of listeners) l.line(text) }, over: () => { for (const l of listeners) l.gone('no more') } }
}

test('a page that does not read is let go, and nothing more is had for it', async (t) => {
  // What it was given may all be in the system's own hands, so the signs of life count too: they are
  // the only thing it is given from then on.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const hand = inHand(LONG)
  const b = await bench(t, OFFLINE, { talk: hand.talk })
  const page = net.connect(b.port, '127.0.0.1').on('error', () => {}).pause()
  t.after(() => void page.destroy())
  page.write(`GET /api/talk/stream?project=demo&conversation=c HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\n\r\n`)
  await within('the page asks', hand.asked)
  await letGo(t, hand)
})

test('nor is one kept that does not read that there is no more, and it is given nothing after that', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const hand = inHand(LONG)
  const b = await bench(t, OFFLINE, { talk: hand.talk })
  const page = net.connect(b.port, '127.0.0.1').on('error', () => {}).pause()
  t.after(() => void page.destroy())
  page.write(`GET /api/talk/stream?project=demo&conversation=c HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\n\r\n`)
  await within('the page asks', hand.asked)
  await b.hook()
  t.mock.timers.tick(10_000)
  for (const l of LONG) hand.line(l)
  hand.over()
  // A sign of life is due now. Written after the end it would be an error that nothing catches.
  t.mock.timers.tick(10_000)
  await b.hook()
  await letGo(t, hand)
})

test('a whole conversation, as long as one may be, gets through to a page that reads', async (t) => {
  const b = await bench(t, OFFLINE)
  const where = await b.begun()
  const file = path.join(b.data, 'talk', where.conversation, 'journal.jsonl')
  // Written as the answers before it would have been, for a process that has not read it yet.
  b.children[0]!.process.kill()
  await within('the end of the child', b.children[0]!.gone)
  const at = { v: 1, ...where, turn: 't1', attempt: 0 }
  const says = Array.from({ length: 209 }, (_, i) => ({ kind: 'event', event: { ...at, type: 'say', seq: i + 1, text: 'x'.repeat(20_000) } }))
  const rows = [
    { kind: 'message', turn: 't1', message: 'm1', ...SELECTED, base: 0, text: 'go', shared: 'go' }, { kind: 'event', event: { ...at, type: 'open', subject: SELECTED.subject, base: 0, seq: 0 } },
    ...says, { kind: 'event', event: { ...at, type: 'done', seq: says.length + 1 } }, { kind: 'ended', turn: 't1', attempt: 0, how: 'done' },
  ]
  fs.appendFileSync(file, rows.map((r, i) => `${JSON.stringify({ line: i + 2, at: 1, provider: 'offline', ...r })}\n`).join(''))
  assert.ok(fs.statSync(file).size > 4 * 1024 * 1024, 'no conversation is longer: an answer is stopped there')
  const page = await b.listen(where)
  await page.over()
  assert.deepEqual(page.events.map((e) => Number(e.id)), Array.from({ length: rows.length + 1 }, (_, i) => i + 1))
  page.close()
})

test('a page that reads stays, however long it listens', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hand = inHand(LONG)
  const b = await bench(t, OFFLINE, { talk: hand.talk })
  const page = await b.listen({ project: 'demo', conversation: 'c' })
  // A whole conversation given at once, then a line now and then.
  for (let n = 1; n <= 4; n++) {
    hand.line(JSON.stringify({ line: LONG.length + n, kind: 'event', event: { seq: n } }))
    await page.seq(n)
    t.mock.timers.tick(TALK_IDLE_MS - 1)
  }
  assert.equal(page.events.length, LONG.length + 4)
  // And with nothing said for long.
  await b.hook()
  t.mock.timers.tick(TALK_IDLE_MS * 4)
  let left = false
  void hand.gone.then(() => { left = true })
  await b.hook()
  assert.equal(left, false)
  page.close()
  await within('the page has left', hand.gone)
})

test('Codex named and not let through: the page is told why, and nothing is begun', async (t) => {
  const b = await bench(t, { CENTIMANUS_TALK: 'codex' })
  const state = (await b.get('/api/talk/state')).json
  assert.deepEqual([state.ok, state.provider, state.ready], [true, 'codex', false])
  const { scope } = (state.providers as { scope: string }[])[0]!
  for (const [provider, code, over] of [['codex', 'nobody', { scope }], ['codex', 'other provider', {}], ['codex', 'other provider', { scope: 'f'.repeat(32) }], ['offline', 'other provider', {}]] as const) {
    const r = await b.post({ do: 'start', project: 'demo', ...SELECTED, provider, ...over })
    assert.deepEqual([r.status, r.json.code], [422, code])
  }
})

const LOOK = '/api/talk/look'
const comes = async (is: () => boolean, heard?: () => unknown): Promise<void> => void (await wait(`this is so: ${is}`, is, heard ? { heard } : {}))
test('a look is for the page itself, and with no setting it is one line that starts nothing', async (t) => {
  const b = await bench(t, {})
  for (const headers of [{}, { 'sec-fetch-site': 'none' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { ...OWN, host: 'evil.example' }, { ...OWN, origin: 'https://evil.example' }] as Record<string, string>[]) {
    assert.equal((await b.request('GET', LOOK, undefined, headers)).status, 403, JSON.stringify(headers))
  }
  const r = await b.request('GET', LOOK, undefined, OWN)
  assert.equal(r.status, 200)
  // The server says it in the words the conversations have for it, and has no need of them.
  assert.deepEqual(r.json, { ok: true, ...await lookOf({}, b.data).look() })
  assert.match(JSON.stringify(r.json), /CENTIMANUS_TALK=offline for .*=codex for Codex, .*=claude for Claude/)
  assert.equal(b.children.length, 0)
  const on = await bench(t, OFFLINE)
  assert.equal((await on.get(LOOK)).status, 403)
  assert.equal(on.children.length, 0, 'a refused one starts nothing')
  const looked = await on.request('GET', LOOK, undefined, OWN)
  assert.deepEqual([looked.status, looked.json.provider, looked.json.ready], [200, 'offline', true])
  assert.deepEqual(fs.readdirSync(on.data), [])
})

test('a look can name who, those of one at once are one, and one that is not in the list is refused', async (t) => {
  const b = await bench(t, { CENTIMANUS_TALK: 'offline,codex' })
  const look = (of: string) => b.request('GET', LOOK + of, undefined, OWN)
  const all = await Promise.all(['', '?provider=offline', '?provider=codex', '?provider=codex'].map(look))
  assert.deepEqual(all.map((r) => [r.status, r.json.provider]), [[200, 'offline'], [200, 'offline'], [200, 'codex'], [200, 'codex']])
  assert.deepEqual([(await look('?provider=somebody')).json.code, (await look('?provider=')).json.code], ['other provider', 'bad request'])
  const kept = keptIn(t)
  // This one holds every look until it is asked for something else, and then says with each how many it was asked for.
  const script = "const looks = []; require('readline').createInterface({ input: process.stdin }).on('line', (l) => { require('fs').appendFileSync(process.env.KEPT, l + '\\n'); const m = JSON.parse(l); if (m.do === 'look') return looks.push(m); for (const { id, provider } of looks) console.log(JSON.stringify({ id, ok: true, of: provider ?? 'nobody named', looks: looks.length })); console.log(JSON.stringify({ id: m.id, ok: true })) })"
  const c = await bench(t, { ...OFFLINE, KEPT: kept }, { script }), { ask } = c.talk
  let came = 0
  c.talk.ask = (a) => { const answer = ask(a); if (a.do === 'look') came++; return answer }
  const four = Promise.all(['?provider=a', '?provider=a', '?provider=b', ''].map((of) => c.request('GET', LOOK + of, undefined, OWN)))
  // All four are at the server's own side of it and none is answered. What the child is told comes to it in order,
  // so by the time it lets go it has every look that it will ever have of them.
  await comes(() => came === 4, () => came)
  assert.equal((await ask({ do: 'state' })).ok, true)
  assert.deepEqual((await within('the four answers', four, () => linesIn(kept))).map((r) => [r.status, r.json]), ['a', 'a', 'b', 'nobody named'].map((of) => [200, { ok: true, of, looks: 3 }]))
  assert.deepEqual(linesIn<{ do: string; provider?: string }>(kept).map((l) => [l.do, l.provider]).sort(), [['look', undefined], ['look', 'a'], ['look', 'b'], ['state', undefined]])
})

test('neither the state, a stream nor any other page asks for a look', async (t) => {
  const kept = keptIn(t)
  const b = await bench(t, { ...OFFLINE, KEPT: kept }, { script: KEEPS(true) })
  await b.get('/api/talk/state')
  const page = await b.listen({ project: 'demo', conversation: 'c' })
  for (const p of ['/', '/api/inbox', '/api/talk?project=demo&conversation=c']) await b.get(p)
  assert.ok(!fs.readFileSync(kept, 'utf8').includes('look'))
  page.close()
})

test('a look that does not come has a time of its own: no hook waits, nobody else does, and the process stays', async (t) => {
  const kept = keptIn(t)
  // It answers everything but a look, and a look it is told of later.
  const script = "let late; require('readline').createInterface({ input: process.stdin }).on('line', (l) => { require('fs').appendFileSync(process.env.KEPT, l + '\\n'); const { id, do: what } = JSON.parse(l); if (what === 'look') late = id; else { console.log(JSON.stringify({ id, ok: true })); if (late) console.log(JSON.stringify({ id: late, ok: true, ready: true })) } })"
  const b = await bench(t, { ...OFFLINE, KEPT: kept }, { script, timeoutMs: 30_000, lookMs: 1_500 })
  const told = () => linesIn<{ do: string }>(kept).filter((l) => l.do === 'look').length
  // It runs already, so the time of a look is not spent on its start.
  assert.equal((await b.get('/api/talk/state')).status, 200)
  let answered = 0
  const looks = [1, 2, 3].map(() => b.request('GET', LOOK, undefined, OWN).then((r) => { answered++; return r }))
  await comes(() => told() > 0)
  const hook = await b.hook()
  assert.deepEqual([hook.status, hook.text, answered], [200, '', 0])
  for (const r of await Promise.all(looks)) {
    assert.equal(r.status, 503)
    assert.ok(!r.json.ok && r.json.code === 'stopped' && /took too long/.test(r.json.error), r.text)
  }
  assert.equal(told(), 1, 'those at once are one')
  // Its answer comes late and counts for nothing. The process is the same one.
  assert.equal((await b.get('/api/talk/state')).status, 200)
  assert.equal((await b.get('/api/talk/state')).status, 200)
  assert.equal(b.children.length, 1)
  assert.equal(b.children[0]!.process.exitCode, null)
  const more = b.request('GET', LOOK, undefined, OWN)
  await comes(() => told() === 2)
  await b.get('/api/talk/state')
  assert.deepEqual((await more).json, { ok: true, ready: true }, 'and another click is another look')
})
