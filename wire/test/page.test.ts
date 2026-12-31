// What the inbox page is given of the wire, and the key a browser is paired with. Temp records
// files and data folders, made-up hands, and times that are said.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { mock, test } from 'node:test'
import { readHands } from '../src/hands.ts'
import { append, readRows } from '../src/log.ts'
import type { Event } from '../src/log.ts'
import { run } from '../src/main.ts'
import type { Io } from '../src/main.ts'
import { pageState } from '../src/page.ts'
import type { PageState } from '../src/page.ts'
import { ask, claim, hear } from '../src/wire.ts'
import { A, B, C, T0, world, YOU } from './helpers.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

// Three hands that are here at T0, and a way to write a row at a time of the test's own.
function three() {
  const w = world()
  for (const hand of [A, B, C]) hear(w.call(hand))
  const row = (event: Event, after = 0): number => {
    const r = append(w.db, event, T0 + after)
    assert.ok(r.ok)
    return r.id
  }
  const page = (after = 0): PageState & { ok: true } => {
    const p = pageState({ db: w.db, data: w.data, now: T0 + after })
    assert.ok(p.ok, JSON.stringify(p))
    return p
  }
  return { ...w, row, page }
}
const say = (from: string, to: string[], text: string, extra: object = {}): Event => ({ t: 'say', from, to, said: to[0] as string, text, ...extra })
const heard = (hand: string, ids: number[]): Event => ({ t: 'heard', hand, upto: 0, ids })

// ---------- state --page ----------

test('the page is given the hands, their claims and asks, and no human hand', () => {
  const w = three()
  claim(w.call(A, 0, { doing: 'the redesign' }), { what: 'gpu', why: 'train' })
  claim(w.call(YOU), { what: 'port:1', forMinutes: 60 })
  ask(w.call(B), { text: 'drop it?', options: ['yes', 'no'] })
  const p = w.page(1000)
  assert.deepEqual([p.now, p.hands.map((h) => h.handle).sort()], [T0 + 1000, ['claude:7a63', 'claude:c0ff', 'codex:abcd']])
  const a = p.hands.find((h) => h.hand === A)
  assert.deepEqual(Object.keys(a ?? {}).sort(), ['claims', 'doing', 'hand', 'handle', 'project', 'vendor', 'worktree'], 'no time of day in a hand')
  assert.deepEqual([a?.doing, a?.project, a?.claims.map((c) => [c.thing, c.why, c.since])], ['the redesign', 'lab', [['gpu', 'train', T0]]])
  assert.deepEqual(p.claims.map((c) => [c.handle, c.thing]), [['claude:7a63', 'gpu'], ['human:you', 'port:1']], 'the claims of a human hand show')
  assert.deepEqual(p.asks.map((q) => [q.handle, q.text, q.options, q.here, q.at]), [['codex:abcd', 'drop it?', ['yes', 'no'], true, T0]])
  assert.deepEqual(w.page(DAY).asks.map((q) => q.here), [false])
})

test('messages: the last 24 hours, at most 100, unsettled ones kept before settled ones and blocking first', () => {
  const w = three()
  w.row(say(A, [B], 'too old'), -DAY - 1)
  const open = w.row(say(A, [B], 'not heard'), -5 * HOUR)
  w.row(say(A, [B], 'blocking, not heard', { blocking: true }), -4 * HOUR)
  const seen = w.row(say(A, [B], 'blocking, heard and not answered', { blocking: true }), -3 * HOUR)
  w.row(heard(B, [seen]))
  const replied = w.row(say(A, [B], 'blocking, answered with no state', { blocking: true }), -3 * HOUR)
  w.row(heard(B, [replied]))
  const reply = w.row(say(B, [A], 'looking', { re: replied }), -3 * HOUR)
  const done = w.row(say(A, [B], 'blocking and done', { blocking: true }), -2 * HOUR)
  w.row(heard(B, [done]))
  w.row(say(B, [A], 'did it', { re: done, state: 'done' }), -2 * HOUR)
  const settled: number[] = []
  for (let i = 0; i < 100; i++) settled.push(w.row(say(C, [B], `settled ${i}`), -HOUR + i))
  w.row(heard(B, settled))
  // The two replies are to a hand that has not heard them, so they are unsettled too.
  const p = w.page()
  assert.equal(p.messages.length, 100)
  assert.deepEqual(p.messages.slice(0, 6).map((m) => m.text), ['blocking, answered with no state', 'blocking, heard and not answered', 'blocking, not heard', 'did it', 'looking', 'not heard'])
  assert.deepEqual(p.messages.slice(6, 8).map((m) => m.text), ['settled 99', 'settled 98'], 'then the newest')
  assert.equal(p.more.messages, 100 + 7 - 100, 'blocking and done is settled, and left out with the old settled ones')
  assert.ok(!p.messages.some((m) => m.text === 'too old' || m.id === done))
  assert.deepEqual(p.messages.find((m) => m.id === replied), {
    id: replied,
    at: T0 - 3 * HOUR,
    from: { hand: A, handle: 'claude:7a63' },
    said: B,
    text: 'blocking, answered with no state',
    blocking: true,
    re: null,
    files: 0,
    to: [{ hand: B, handle: 'codex:abcd', state: 'answered', reply }],
  })
  assert.deepEqual(p.messages.find((m) => m.id === open)?.to.map((t) => t.state), ['open'])
  // A receiver that left before hearing leaves the message unsettled.
  const later = w.page(HOUR)
  assert.deepEqual(later.messages.find((m) => m.id === open)?.to.map((t) => t.state), ['gone'])
})

test("messages: the wire's notices are from the wire, and one with no terminal behind it says so", () => {
  const w = three()
  w.row(say('wire:wire', [A], 'your claim lapsed'))
  w.row(say('human:me', [A], 'piped', { noTerminal: true }))
  const p = w.page()
  assert.deepEqual(p.messages.map((m) => [m.from.hand, m.from.handle, m.noTerminal ?? false]), [['human:me', 'human:me', true], ['wire:wire', 'the wire', false]])
})

test('refusals: one per hand, thing and holder with a count, of the last 24 hours, at most 50', () => {
  const w = three()
  w.row({ t: 'refused', hand: B, thing: 'old', show: 'old', by: A }, -DAY - 1)
  claim(w.call(A), { what: 'gpu' })
  const standing = w.page().claims[0]?.id as number
  for (const after of [1000, 3000]) w.row({ t: 'refused', hand: B, thing: 'gpu', show: 'gpu', by: A }, after)
  w.row({ t: 'refused', hand: C, thing: 'gpu', show: 'gpu', by: A }, 2000)
  const p = w.page(4000)
  assert.deepEqual(p.refusals, [
    { hand: B, handle: 'codex:abcd', thing: 'gpu', show: 'gpu', by: { hand: A, handle: 'claude:7a63' }, at: T0 + 3000, times: 2, claim: standing },
    { hand: C, handle: 'claude:c0ff', thing: 'gpu', show: 'gpu', by: { hand: A, handle: 'claude:7a63' }, at: T0 + 2000, times: 1, claim: standing },
  ])
  assert.equal(p.more.refusals, 0)
  // Released: nothing that caused it stands. A claim made after the refusal did not cause it.
  w.row({ t: 'release', hand: A, thing: 'gpu' }, 5000)
  assert.deepEqual(w.page(5000).refusals.map((r) => r.claim), [null, null])
  claim(w.call(A, 6000), { what: 'gpu' })
  assert.deepEqual(w.page(6000).refusals.map((r) => r.claim), [null, null])
  for (let i = 0; i < 53; i++) w.row({ t: 'refused', hand: B, thing: `port:${i}`, show: `port:${i}`, by: A }, 7000 + i)
  const many = w.page(8000)
  assert.deepEqual([many.refusals.length, many.more.refusals, many.refusals[0]?.thing], [50, 5, 'port:52'])
})

test('asks: at most 50 open, one older than a day whose asker is gone left out first; at most 20 answered in the last 24 hours', () => {
  const w = three()
  const stale = w.row({ t: 'ask', hand: 'claude:dead0000', text: 'stale' }, -DAY - 1)
  const old = w.row({ t: 'ask', hand: A, text: 'old, asker here' }, -2 * DAY)
  for (let i = 0; i < 49; i++) w.row({ t: 'ask', hand: B, text: `q${i}` }, i)
  const p = w.page(100)
  assert.deepEqual([p.asks.length, p.more.asks], [50, 1])
  assert.ok(p.asks.some((q) => q.id === old) && !p.asks.some((q) => q.id === stale))
  assert.equal(p.asks[0]?.text, 'q48', 'newest first')

  const ids: number[] = []
  for (let i = 0; i < 23; i++) ids.push(w.row({ t: 'ask', hand: C, text: `did ${i}` }, 1000))
  w.row({ t: 'answer', ask: ids[0] as number, text: 'long ago', who: YOU }, -DAY - 1)
  const answers = ids.slice(1).map((id, i) => w.row({ t: 'answer', ask: id, text: `yes ${i + 1}`, who: YOU }, 2000 + i))
  w.row(heard(C, [answers.at(-1) as number]))
  const q = w.page(3000)
  assert.deepEqual([q.answered.length, q.more.answered], [20, 2])
  assert.deepEqual(q.answered[0], { hand: C, handle: 'claude:c0ff', ask: ids[22], question: 'did 22', text: 'yes 22', at: T0 + 2021, heard: true })
  assert.deepEqual(q.answered[1]?.heard, false)
})

test('reading the page marks nothing and takes no mail', () => {
  const w = three()
  claim(w.call(A), { what: 'gpu' })
  w.row(say(B, [A], 'mail'))
  const before = [readRows(w.db).length, readHands(w.data)]
  w.page(1000)
  const out: string[] = []
  const code = run(['state', '--page', '--db', w.file, '--data', w.data], io(w, { out }))
  assert.equal(code, 0)
  const page = JSON.parse(out.join('')) as PageState & { ok: true }
  assert.deepEqual(Object.keys(page).sort(), ['answered', 'asks', 'claims', 'hands', 'messages', 'more', 'now', 'ok', 'refusals'])
  assert.deepEqual([readRows(w.db).length, readHands(w.data)], before)
})

// ---------- the command line ----------

type World = ReturnType<typeof world>

function io(w: World, o: { out?: string[]; err?: string[]; env?: Io['env']; tty?: boolean | Io['tty']; input?: PassThrough } = {}): Io {
  const tty = typeof o.tty === 'object' ? o.tty : { input: o.tty ?? true, output: o.tty ?? true }
  return { cwd: w.lab, home: w.home, now: () => T0, env: o.env ?? {}, pid: 100, input: o.input ?? new PassThrough(), tty, out: (t) => void o.out?.push(t), err: (t) => void o.err?.push(t) }
}

// `pair` with `typed` on standard input: the word it asks for unless another is given.
async function pairIn(w: World, data: string, o: Parameters<typeof io>[1] & { typed?: string } = {}) {
  const input = new PassThrough()
  const out: string[] = []
  const err: string[] = []
  const ran = run(['pair', '--data', data], io(w, { ...o, out, err, input }))
  input.end(o.typed ?? 'pair\n')
  const code = await ran
  return { code, out: out.join(''), err: err.join('') }
}

// The key on a line of its own, to paste.
const keyIn = (out: string): string => /^  ([\w-]+)$/m.exec(out)?.[1] as string

test('pair is refused without a terminal on both ends or in a Claude Code shell, and writes nothing', async () => {
  const w = world()
  for (const tty of [{ input: false, output: true }, { input: true, output: false }, { input: false, output: false }]) {
    const r = await pairIn(w, w.data, { tty })
    assert.deepEqual([r.code, r.out], [2, ''])
    assert.match(r.err, /pair.*terminal/)
  }
  for (const env of [{ CLAUDECODE: '1' }, { CLAUDE_CODE_ENTRYPOINT: '' }]) {
    const r = await pairIn(w, w.data, { env })
    assert.deepEqual([r.code, r.out], [2, ''])
    assert.match(r.err, /Claude Code/)
  }
  assert.equal(fs.existsSync(w.data), false, 'nothing was made')
})

test('pair reads the same shell markers the installer does', () => {
  const read = (file: string): string => fs.readFileSync(path.join(import.meta.dirname, '..', 'src', file), 'utf8')
  const markers = (file: string): string | undefined => /const MARKERS = (\[[^\]]*\])/.exec(read(file))?.[1]
  assert.ok(markers('install.ts'))
  assert.equal(markers('page.ts'), markers('install.ts'))
})

test('pair prints a new key to paste and no address that holds it; the file holds only its hash', async () => {
  const w = world()
  const r = await pairIn(w, w.data, { env: { CENTIMANUS_PORT: '7799' } })
  assert.equal(r.code, 0, r.err)
  const key = keyIn(r.out)
  assert.equal(Buffer.from(key, 'base64url').length, 24)
  assert.equal(r.out.split(key).length, 2, 'the key is said once')
  assert.ok(r.out.includes(`\n  ${key}\n`), 'alone, to paste')
  assert.match(r.out, /paste/)
  assert.ok(r.out.includes('http://127.0.0.1:7799/#/wire'), r.out)
  for (const address of r.out.match(/https?:\/\/\S+/g) ?? []) assert.ok(!address.includes(key) && !address.includes('pair/'), address)
  const file = path.join(w.data, 'page-key.json')
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(!text.includes(key))
  assert.deepEqual(JSON.parse(text), { sha256: crypto.createHash('sha256').update(key).digest('hex'), made: T0 })
  assert.deepEqual(fs.readdirSync(w.data), ['page-key.json'], 'no records file, and no temp file left')

  assert.match((await pairIn(w, w.data)).out, /http:\/\/127\.0\.0\.1:7717\/#\/wire/)
  assert.notEqual((JSON.parse(fs.readFileSync(file, 'utf8')) as { sha256: string }).sha256, (JSON.parse(text) as { sha256: string }).sha256)
})

test('pair says the key in use ends and wants the word pair typed: any other line changes nothing', async () => {
  const w = world()
  const file = path.join(w.data, 'page-key.json')
  const both = { input: true, output: true }
  const first = await pairIn(w, w.data, { tty: both })
  assert.equal(first.code, 0, first.err)
  const kept = fs.readFileSync(file, 'utf8')
  assert.ok(first.out.indexOf('ends the one in use') >= 0 && first.out.indexOf('ends the one in use') < first.out.indexOf('Type pair'), first.out)
  for (const typed of ['', '\n', 'yes\n', 'y\n', 'Pair\n', 'pair \n', ' pair\n', 'install\n', 'no\npair\n']) {
    const r = await pairIn(w, w.data, { tty: both, typed })
    assert.equal(r.code, 2, JSON.stringify(typed))
    assert.match(r.err, /"pair" was not typed/)
    assert.doesNotMatch(r.out, /[\w-]{32}/, 'no key is shown')
    assert.equal(fs.readFileSync(file, 'utf8'), kept, JSON.stringify(typed))
  }
  assert.deepEqual(fs.readdirSync(w.data), ['page-key.json'])
})

// `answer --page` with `input` on standard input.
async function answerIn(w: World, input: string, o: { data?: string; db?: string; env?: Io['env'] } = {}) {
  const stdin = new PassThrough()
  const out: string[] = []
  const err: string[] = []
  // As the server runs it: no terminal at either end.
  const ran = run(['answer', '--page', '--data', o.data ?? w.data, '--db', o.db ?? w.file], io(w, { out, err, input: stdin, tty: false, ...(o.env ? { env: o.env } : {}) }))
  stdin.end(input)
  const code = await ran
  return { code, said: JSON.parse(out.join('')) as { ok: boolean; ask?: number; error?: string; key?: boolean }, err: err.join(''), out: out.join('') }
}

test('answer --page with no key file, a wrong key or other input writes no row and opens no records file', async () => {
  const w = world()
  const data = path.join(w.dir, 'other')
  const db = path.join(w.dir, 'other.db')
  const at = { data, db }
  const withKey = (key: string): string => JSON.stringify({ key, ask: 1, text: 'yes' })

  const unpaired = await answerIn(w, withKey('anything'), at)
  assert.deepEqual([unpaired.code, unpaired.said.ok, unpaired.said.key], [2, false, true])
  assert.match(unpaired.said.error ?? '', /npm run wire -- pair/)

  const key = keyIn((await pairIn(w, data)).out)
  const wrong = await answerIn(w, withKey(`${key}x`), at)
  assert.deepEqual([wrong.code, wrong.said.ok, wrong.said.key], [2, false, true])

  const bad = ['', 'yes', 'null', '[]', '"key"', JSON.stringify({ key, ask: 1 }), JSON.stringify({ key, ask: '1', text: 'x' }), JSON.stringify({ key, ask: 1.5, text: 'x' }), JSON.stringify({ key, ask: 0, text: 'x' }), JSON.stringify({ key, ask: 1, text: 7 }), JSON.stringify({ key: 7, ask: 1, text: 'x' }), JSON.stringify({ key, ask: 1, text: 'x', who: 'human:other' }), JSON.stringify({ key, ask: 1, text: 'x'.repeat(2_000_000) })]
  for (const input of bad) {
    const r = await answerIn(w, input, at)
    assert.deepEqual([r.code, r.said.ok, r.said.key], [2, false, false], input.slice(0, 60))
    assert.ok(!r.out.includes(key) && !r.err.includes(key))
  }
  // A key file that is there and holds no hash: an error, and nothing that tells the page its key is wrong.
  for (const text of ['{', 'null', '{"sha256":7}', '{"sha256":"abc","made":1}']) {
    fs.writeFileSync(path.join(data, 'page-key.json'), text)
    const damaged = await answerIn(w, withKey(key), at)
    assert.deepEqual([damaged.code, damaged.said.ok, damaged.said.key], [2, false, false], text)
    assert.match(damaged.said.error ?? '', /damaged.*npm run wire -- pair/, text)
  }
  assert.equal(fs.existsSync(db), false, 'the records file was never opened')
  assert.equal(fs.existsSync(path.join(data, 'wire')), false, 'no hand was made')
})

test('a key file that cannot be read is an error that does not say the key is wrong; only a missing one is no pairing', async () => {
  const w = world()
  const file = path.join(w.data, 'page-key.json')
  // A folder where the file should be: there, and not to be read.
  fs.mkdirSync(file, { recursive: true })
  const r = await answerIn(w, JSON.stringify({ key: 'a'.repeat(32), ask: 1, text: 'yes' }))
  assert.deepEqual([r.code, r.said.ok, r.said.key], [2, false, false])
  assert.match(r.said.error ?? '', /could not be read/)
  assert.equal(fs.existsSync(w.file) && w.events().length > 0, false)
  fs.rmdirSync(file)
  assert.equal((await answerIn(w, JSON.stringify({ key: 'a'.repeat(32), ask: 1, text: 'yes' }))).said.key, true)
})

test('a key file held for a moment by another program is read again', async (t) => {
  const w = three()
  const asked = ask(w.call(A), { text: 'drop it?' })
  assert.ok(asked.did === 'asked')
  const key = keyIn((await pairIn(w, w.data)).out)
  const real = fs.readFileSync
  let held = 2
  const read = mock.method(fs, 'readFileSync', ((file: fs.PathOrFileDescriptor, ...rest: []) => {
    if (String(file).endsWith('page-key.json') && held-- > 0) throw Object.assign(new Error('held'), { code: 'EBUSY' })
    return real(file, ...rest)
  }) as typeof fs.readFileSync)
  t.after(() => read.mock.restore())
  assert.deepEqual((await answerIn(w, JSON.stringify({ key, ask: asked.id, text: 'keep it' }))).said, { ok: true, ask: asked.id })
  assert.ok(held < 0, 'it was held, and then read')
})

test('answer --page with the right key answers once, as the developer', async () => {
  const w = three()
  const asked = ask(w.call(A), { text: 'drop it?' })
  assert.ok(asked.did === 'asked')
  const ended = keyIn((await pairIn(w, w.data)).out)
  const key = keyIn((await pairIn(w, w.data)).out)
  assert.equal((await answerIn(w, JSON.stringify({ key: ended, ask: asked.id, text: 'yes' }))).said.key, true, 'a second pair ended the first key')

  // The server may have been started from a session's shell: the key is the proof here.
  const done = await answerIn(w, JSON.stringify({ key, ask: asked.id, text: 'keep it' }), { env: { CLAUDECODE: '1' } })
  assert.deepEqual([done.code, done.said, done.err], [0, { ok: true, ask: asked.id }, ''])
  assert.deepEqual(w.events().filter((e) => e.t === 'answer'), [{ t: 'answer', ask: asked.id, text: 'keep it', who: 'human:you' }])
  assert.deepEqual(w.page(1000).answered.map((a) => [a.text, a.heard, 'noTerminal' in a]), [['keep it', false, false]])

  const again = await answerIn(w, JSON.stringify({ key, ask: asked.id, text: 'no' }))
  assert.deepEqual([again.code, again.said], [2, { ok: false, error: `ask ${asked.id} is already answered`, key: false }])
  const none = await answerIn(w, JSON.stringify({ key, ask: 999, text: 'no' }))
  assert.deepEqual(none.said, { ok: false, error: 'there is no ask 999', key: false })
  assert.equal(w.events().filter((e) => e.t === 'answer').length, 1)
})

// `key --page` with `input` on standard input.
async function keyIs(w: World, input: string, data = w.data) {
  const stdin = new PassThrough()
  const out: string[] = []
  const err: string[] = []
  const ran = run(['key', '--page', '--data', data], io(w, { out, err, input: stdin, tty: false }))
  stdin.end(input)
  return { code: await ran, said: JSON.parse(out.join('')) as unknown, all: out.join('') + err.join('') }
}

test('key --page says whether a key is the one paired with, and does nothing else', async () => {
  const w = world()
  const data = path.join(w.dir, 'other')
  const unpaired = await keyIs(w, JSON.stringify({ key: 'a'.repeat(32) }), data)
  assert.deepEqual([unpaired.code, (unpaired.said as { key: boolean }).key], [2, true])
  assert.match((unpaired.said as { error: string }).error, /no browser is paired.*npm run wire -- pair/)
  assert.equal(fs.existsSync(data), false, 'no folder is made')

  const key = keyIn((await pairIn(w, data)).out)
  assert.deepEqual(await keyIs(w, JSON.stringify({ key }), data), { code: 0, said: { ok: true }, all: '{"ok":true}\n' })
  const wrong = await keyIs(w, JSON.stringify({ key: `${key}x` }), data)
  assert.deepEqual([wrong.code, (wrong.said as { ok: boolean }).ok, (wrong.said as { key: boolean }).key], [2, false, true])
  assert.ok(!wrong.all.includes(key))
  for (const input of ['', 'null', '[]', '{', JSON.stringify(key), JSON.stringify({}), JSON.stringify({ key: 7 }), JSON.stringify({ key, ask: 1 }), JSON.stringify({ key: 'x'.repeat(2_000_000) })]) {
    const r = await keyIs(w, input, data)
    assert.deepEqual([r.code, (r.said as { ok: boolean }).ok, (r.said as { key: boolean }).key], [2, false, false], input.slice(0, 40))
    assert.ok(!r.all.includes(key))
  }
  assert.deepEqual(fs.readdirSync(data), ['page-key.json'], 'no records file and no hand')
  const err: string[] = []
  for (const argv of [['key', '--data', data], ['key', '--page', key, '--data', data], ['key', '--page', '--db', w.file, '--data', data], ['key', '--page', '--json', '--data', data]]) assert.equal(run(argv, io(w, { out: [], err, tty: false })), 2, argv.join(' '))
})

const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.ts')

// `answer --page` as processes of their own, each given its input only once all of them have started.
async function answerAtOnce(w: World, inputs: string[]): Promise<{ ok: boolean; error?: string }[]> {
  const children = inputs.map(() => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN, 'answer', '--page', '--data', w.data, '--db', w.file], { cwd: w.lab, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }))
  const said = children.map(
    (c) =>
      new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
        let out = ''
        let err = ''
        c.stdout.on('data', (d) => (out += d))
        c.stderr.on('data', (d) => (err += d))
        c.on('close', () => {
          try {
            resolve(JSON.parse(out) as { ok: boolean; error?: string })
          } catch {
            reject(new Error(`no answer from the child: ${err}`))
          }
        })
      }),
  )
  await new Promise((resolve) => setTimeout(resolve, 600))
  children.forEach((c, i) => c.stdin.end(inputs[i]))
  return Promise.all(said)
}

test('one ask answered by several processes at once gets one answer: one ok, the others told it is already answered', async () => {
  const w = three()
  // A log of some length, so that reading it takes long enough for the others to read it too.
  for (let i = 0; i < 1500; i++) w.row(say(C, [B], `earlier ${i}`), -HOUR)
  const key = keyIn((await pairIn(w, w.data)).out)
  for (let round = 0; round < 5; round++) {
    const asked = ask(w.call(A), { text: `q${round}` })
    assert.ok(asked.did === 'asked')
    const said = await answerAtOnce(w, [1, 2, 3, 4].map((i) => JSON.stringify({ key, ask: asked.id, text: `answer ${i}` })))
    assert.equal(w.events().filter((e) => e.t === 'answer' && e.ask === asked.id).length, 1, `round ${round}: ${JSON.stringify(said)}`)
    assert.equal(said.filter((s) => s.ok).length, 1, `round ${round}: ${JSON.stringify(said)}`)
    assert.deepEqual(said.filter((s) => !s.ok), Array.from({ length: 3 }, () => ({ ok: false, error: `ask ${asked.id} is already answered`, key: false })))
  }
})

test('answer --page takes no words on the command line, and answer without it still needs a terminal', async () => {
  const w = three()
  const asked = ask(w.call(A), { text: 'drop it?' })
  assert.ok(asked.did === 'asked')
  await pairIn(w, w.data)
  const on = ['--db', w.file, '--data', w.data]
  const n = w.events().length
  const tried = (argv: string[]): [number, string] => {
    const err: string[] = []
    return [run(argv, io(w, { err, tty: false })) as number, err.join('')]
  }
  for (const argv of [['answer', '--page', String(asked.id), 'yes', ...on], ['answer', '--page', '--as', 'me', ...on]]) assert.equal(tried(argv)[0], 2, argv.join(' '))
  const [code, why] = tried(['answer', String(asked.id), 'yes', ...on])
  assert.equal(code, 2)
  assert.match(why, /developer's voice.*terminal/)
  assert.equal(w.events().length, n)
})

test('answer --page takes no mail: what waits for the developer stays open and the next hear shows it', async () => {
  const w = three()
  const asked = ask(w.call(A), { text: 'drop it?' })
  assert.ok(asked.did === 'asked')
  const mail = w.row(say(B, [YOU], 'STOP: the backup failed', { blocking: true }))
  const key = keyIn((await pairIn(w, w.data)).out)
  const done = await answerIn(w, JSON.stringify({ key, ask: asked.id, text: 'keep it' }))
  assert.deepEqual(done.said, { ok: true, ask: asked.id })
  assert.deepEqual(w.page(1000).messages.find((m) => m.id === mail)?.to.map((t) => t.state), ['open'])
  assert.deepEqual(w.events().filter((e) => e.t === 'heard' && e.hand === YOU), [])
  const next = hear(w.call(YOU, 2000))
  assert.deepEqual(next.mail.map((m) => m.id), [mail])
})
