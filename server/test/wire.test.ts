// The server's reader of the wire. A made-up runner and clock stand where the child process and the
// time would be, on temp folders; the last tests run the real thing.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { open } from '../../records/src/db.ts'
import { run } from '../../wire/src/main.ts'
import { ask, claim } from '../../wire/src/wire.ts'
import { createWire, recordsFile, wireChild, wireLook, WIRE_MAX_OUTPUT, WIRE_STALE_MS } from '../src/wire.ts'
import type { WireRun } from '../src/wire.ts'
import type { WireAnswer } from '../src/types.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const T = 1_000_000

const EMPTY = { hands: [], claims: [], refusals: [], asks: [], answered: [], messages: [], more: { messages: 0, refusals: 0, asks: 0, answered: 0 } }
const pageSays = (over: object = {}): object => ({ ok: true, now: 1, ...EMPTY, ...over })
const ran = (stdout: string): WireRun => ({ ok: true, stdout, error: '', timedOut: false })
const failed = (over: Partial<WireRun> = {}): WireRun => ({ ok: false, stdout: '', error: 'boom', timedOut: false, ...over })
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function folder(t: TestContext) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-wire-'))
  t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 10 }))
  const db = path.join(data, 'records.db')
  const hands = path.join(data, 'wire', 'hands')
  return { data, db, hands }
}

// A reader whose child answers when the test says.
function bench(t: TestContext, o: { hands?: boolean } = {}) {
  const f = folder(t)
  if (o.hands !== false) fs.mkdirSync(f.hands, { recursive: true })
  let at = T
  let changes = 0
  const calls: { args: string[]; input: string | undefined; done: (r: WireRun) => void }[] = []
  const wire = createWire({ data: f.data, db: f.db, now: () => at, onChange: () => void changes++, run: (args, input) => new Promise((done) => calls.push({ args, input, done })) })
  const later = (ms: number): void => void (at += ms)
  const tick = async (): Promise<number> => {
    wire.tick()
    await settle()
    return calls.length
  }
  // The child that is out answers, after `took` milliseconds.
  const reply = async (result: WireRun = ran(JSON.stringify(pageSays())), took = 0): Promise<void> => {
    later(took)
    calls.at(-1)?.done(result)
    await settle()
  }
  // Something is written: the records file grows.
  const write = (file: string = f.db): void => fs.appendFileSync(file, 'x')
  return { ...f, wire, calls, later, tick, reply, write, now: () => at, changes: () => changes }
}

const known = (a: WireAnswer): Extract<WireAnswer, { known: true }> => {
  assert.ok(a.known, JSON.stringify(a))
  return a
}

// ---------- rule 7 ----------

test('with no hands folder no child is ever started, and the wire is not in use', async (t) => {
  const b = bench(t, { hands: false })
  b.write()
  for (let i = 0; i < 5; i++) {
    b.later(WIRE_STALE_MS)
    assert.equal(await b.tick(), 0)
  }
  const view = known(b.wire.view())
  assert.deepEqual(view, { known: true, used: false, at: b.now(), ...EMPTY })
  assert.deepEqual([b.wire.version(), b.changes()], [0, 0])

  fs.mkdirSync(b.hands, { recursive: true })
  assert.equal(await b.tick(), 1, 'the first hand brings the first read')
  await b.reply()
  assert.equal(known(b.wire.view()).used, true)
  fs.rmSync(b.hands, { recursive: true })
  assert.equal(await b.tick(), 1)
  assert.equal(known(b.wire.view()).used, false)
})

test('until the first read ends the wire is not known, never "nothing has joined"', async (t) => {
  const unread = { known: false, reason: 'not read yet' }
  const b = bench(t)
  assert.deepEqual(b.wire.view(), unread, 'before any look')
  await b.tick()
  assert.deepEqual(b.wire.view(), unread, 'while the first read is out')
  await b.reply()
  assert.equal(known(b.wire.view()).used, true)

  // The first hand arrives while nobody looks, or with the look.
  const later = bench(t, { hands: false })
  assert.equal(known(later.wire.view()).used, false)
  fs.mkdirSync(later.hands, { recursive: true })
  assert.deepEqual(later.wire.view(), unread)
  await later.tick()
  assert.deepEqual(later.wire.view(), unread)
  await later.reply()
  assert.equal(known(later.wire.view()).used, true)
})

// ---------- rule 8 ----------

test('a changed look starts one read, the same look none until 30 seconds, never two at once', async (t) => {
  const b = bench(t)
  assert.equal(await b.tick(), 1)
  assert.deepEqual(b.calls[0]?.args, ['state', '--page', '--data', b.data, '--db', b.db])
  assert.equal(await b.tick(), 1, 'one is out')
  await b.reply()
  assert.equal(await b.tick(), 1, 'the same look')
  b.later(WIRE_STALE_MS - 1)
  assert.equal(await b.tick(), 1)
  b.later(1)
  assert.equal(await b.tick(), 2, '30 seconds old: a hand going quiet writes nothing the look sees')
  b.write()
  assert.equal(await b.tick(), 2, 'never two at once, whatever was written')
  await b.reply()
  assert.equal(await b.tick(), 3)
  await b.reply()

  for (const file of [b.db, `${b.db}-wal`, path.join(b.hands, 'a.json')]) {
    const n = b.calls.length
    b.write(file)
    assert.equal(await b.tick(), n + 1, path.basename(file))
    await b.reply()
  }
  // A hand file being written again is the same name, and its temp file is not a hand.
  const n = b.calls.length
  b.write(path.join(b.hands, 'a.json'))
  b.write(path.join(b.hands, 'a.json.1.abcd.tmp'))
  assert.equal(await b.tick(), n)
})

test('never sooner after a read than ten times what that read took', async (t) => {
  const b = bench(t)
  await b.tick()
  await b.reply(undefined, 2000)
  b.write()
  assert.equal(await b.tick(), 1)
  b.later(19_999)
  assert.equal(await b.tick(), 1)
  b.later(1)
  assert.equal(await b.tick(), 2)
  // A very slow one holds off the 30 second read too.
  await b.reply(undefined, 5000)
  b.later(49_999)
  assert.equal(await b.tick(), 2)
  b.later(1)
  assert.equal(await b.tick(), 3)
})

test('a write during a read brings one more', async (t) => {
  const b = bench(t)
  await b.tick()
  b.write()
  await b.reply()
  assert.equal(await b.tick(), 2, 'the look was taken before the child started')
  await b.reply()
  assert.equal(await b.tick(), 2)
})

// ---------- rule 10 ----------

const BAD: [string, WireRun, RegExp][] = [
  ['fails', failed({ error: 'the records file could not be opened' }), /records file could not be opened/],
  ['refuses', failed({ stdout: JSON.stringify({ ok: false, refused: 'the wire log could not be read: busy' }) }), /could not be read: busy/],
  ['hangs', failed({ timedOut: true, error: '' }), /did not answer in time/],
  ['prints nonsense', ran('nonsense'), /could not be read/],
  ['prints half an answer', ran(JSON.stringify({ ok: true, now: 1, hands: [] })), /could not be read/],
  ['prints null', ran('null'), /could not be read/],
  ['prints over 4 MB', ran(JSON.stringify(pageSays({ claims: ['x'.repeat(WIRE_MAX_OUTPUT)] }))), /over 4 MB/],
]

test('a child that fails leaves the last good answer and its time; with none it is not known, and why', async (t) => {
  for (const [how, result, why] of BAD) {
    const none = bench(t)
    await none.tick()
    await none.reply(result)
    const view = none.wire.view()
    assert.ok(!view.known, how)
    assert.match(view.reason, why, how)
    assert.deepEqual([none.wire.version(), none.changes()], [1, 1], how)

    const some = bench(t)
    await some.tick()
    await some.reply(ran(JSON.stringify(pageSays({ claims: [{ thing: 'gpu' }] }))))
    const good = some.wire.view()
    some.later(WIRE_STALE_MS)
    await some.tick()
    await some.reply(result)
    assert.equal(some.wire.view(), good, how)
    assert.deepEqual([known(some.wire.view()).at, some.wire.version()], [T, 1], how)
  }
})

test('a failed read is tried again after 30 seconds, whatever was written meanwhile', async (t) => {
  const b = bench(t)
  await b.tick()
  await b.reply(failed())
  b.write()
  b.later(WIRE_STALE_MS - 1)
  assert.equal(await b.tick(), 1)
  b.later(1)
  assert.equal(await b.tick(), 2)
  await b.reply()
  assert.equal(known(b.wire.view()).used, true)
})

test('a runner that throws is "not known", never a throw', async (t) => {
  const f = folder(t)
  fs.mkdirSync(f.hands, { recursive: true })
  const wire = createWire({ data: f.data, db: f.db, run: () => Promise.reject(new Error('no')) })
  wire.tick()
  await settle()
  assert.equal(wire.view().known, false)
})

// ---------- rule 12 ----------

test('the number moves when a claim, message, ask or hand changes, and not when only times do', async (t) => {
  const b = bench(t)
  const read = async (over: object): Promise<number> => {
    b.later(WIRE_STALE_MS)
    await b.tick()
    await b.reply(ran(JSON.stringify(pageSays(over))))
    return b.wire.version()
  }
  const hand = { hand: 'claude:a', handle: 'claude:a', doing: null }
  let state: Record<string, unknown> = { hands: [{ ...hand, seen: 1, calledAt: 1 }] }
  assert.equal(await read(state), 1)
  assert.equal(await read({ ...state, now: 2, hands: [{ ...hand, seen: 9, calledAt: 9 }] }), 1)
  assert.equal(known(b.wire.view()).at, b.now(), 'and the answer kept is the new one')
  const changes: [string, unknown][] = [
    ['hands', [{ ...hand, doing: 'the redesign' }]],
    ['claims', [{ id: 1, thing: 'gpu', since: 1 }]],
    ['messages', [{ id: 2, at: 1, to: [{ state: 'open' }] }]],
    ['messages', [{ id: 2, at: 1, to: [{ state: 'heard' }] }]],
    ['asks', [{ id: 3, at: 1, here: true }]],
    ['answered', [{ ask: 3, at: 2, heard: false }]],
    ['refusals', [{ thing: 'gpu', at: 4, times: 1 }]],
    ['more', { messages: 1, refusals: 0, asks: 0, answered: 0 }],
  ]
  let version = 1
  for (const [key, value] of changes) {
    state = { ...state, [key]: value }
    assert.equal(await read(state), ++version, key)
    assert.equal(await read(state), version, `${key}, again`)
  }
  assert.equal(b.changes(), version)
})

// ---------- rule 9, and the real child ----------

test('the records file is named as the wire names it', () => {
  assert.equal(recordsFile('some-data', {}), path.join('some-data', 'records.db'))
  assert.equal(recordsFile('some-data', { CENTIMANUS_RECORDS: 'x.db' }), path.resolve('x.db'))
})

// Another process that keeps the records file open and writes a row for each line it is sent.
function writer(db: string) {
  const src = (file: string): string => pathToFileURL(path.join(ROOT, 'records', 'src', file)).href
  const code = `
    import readline from 'node:readline'
    import { open } from ${JSON.stringify(src('db.ts'))}
    import { add } from ${JSON.stringify(src('records.ts'))}
    const db = open(${JSON.stringify(db)})
    for await (const line of readline.createInterface({ input: process.stdin })) {
      if (line === 'checkpoint') db.exec('pragma wal_checkpoint(restart)')
      else add(db, { project: 'machine', kind: 'wire', name: 'log', body: line, now: Date.now() })
      process.stdout.write('done\\n')
    }
    db.close()
  `
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const send = async (line: string): Promise<void> => {
    child.stdin.write(`${line}\n`)
    assert.equal((await lines.next()).value, 'done')
  }
  const end = (): Promise<void> =>
    new Promise((resolve) => {
      if (child.exitCode !== null) return resolve()
      child.once('exit', () => resolve())
      child.stdin.end()
    })
  return { send, end }
}

test('the look sees a write by another process that keeps the file open, also after a checkpoint, and a read does not change it', async (t) => {
  const f = folder(t)
  fs.mkdirSync(f.hands, { recursive: true })
  const w = writer(f.db)
  try {
    const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30))
    const seen = async (): Promise<void> => {
      await pause()
      const before = wireLook(f.data, f.db)
      await w.send(JSON.stringify({ t: 'ask', hand: 'claude:a', text: 'which?' }))
      assert.notEqual(wireLook(f.data, f.db), before)
    }
    await w.send(JSON.stringify({ t: 'ask', hand: 'claude:a', text: 'first' }))
    for (let i = 0; i < 5; i++) await seen()
    for (let i = 0; i < 5; i++) {
      await w.send('checkpoint')
      await seen()
    }
    const before = wireLook(f.data, f.db)
    const read = await wireChild()(['state', '--page', '--data', f.data, '--db', f.db])
    assert.equal(read.ok, true, read.error)
    assert.equal(wireLook(f.data, f.db), before)
  } finally {
    await w.end()
  }
})

test('the real runner: a child that cannot finish in time is ended and said so', async (t) => {
  const f = folder(t)
  const run = await wireChild(1)(['state', '--page', '--data', f.data, '--db', f.db])
  assert.deepEqual([run.ok, run.timedOut], [false, true])
})

// ---------- rules 13 and 14 ----------

const TAKEN = ran(JSON.stringify({ ok: true, ask: 4 }))
const INPUT = { key: 'a-key-that-is-long-enough', ask: 4, text: 'keep it, please' }
const kinds = (b: ReturnType<typeof bench>): string[] => b.calls.map((c) => c.args[0] as string)

test('answers go one at a time, the key and the words on standard input only', async (t) => {
  const b = bench(t)
  const first = b.wire.answer(INPUT)
  const second = b.wire.answer({ ...INPUT, ask: 5 })
  await settle()
  assert.deepEqual(kinds(b), ['answer'])
  assert.deepEqual(b.calls[0]?.args, ['answer', '--page', '--data', b.data, '--db', b.db])
  assert.deepEqual(JSON.parse(b.calls[0]?.input ?? ''), INPUT)
  b.calls[0]?.done(failed({ stdout: JSON.stringify({ ok: false, error: 'ask 4 is already answered', key: false }) }))
  assert.deepEqual(await first, { ok: false, error: 'ask 4 is already answered', key: false })
  await settle()
  assert.deepEqual(kinds(b), ['answer', 'answer'], 'a refused answer brings no read')
  b.calls[1]?.done(failed({ stdout: JSON.stringify({ ok: false, error: `no, ${INPUT.key}`, key: true }) }))
  const not = await second
  assert.ok(!not.ok && not.key && !not.error.includes(INPUT.key))
})

test('the key is checked by the wire alone, on standard input, one at a time and also with no wire in use', async (t) => {
  const b = bench(t, { hands: false })
  const right = b.wire.key(INPUT.key)
  const second = b.wire.key('another-key-of-some-length')
  await settle()
  assert.deepEqual(b.calls.map((c) => [c.args, c.input]), [[['key', '--page', '--data', b.data], JSON.stringify({ key: INPUT.key })]])
  b.calls[0]?.done(ran('{"ok":true}'))
  assert.deepEqual(await right, { ok: true })
  await settle()
  b.calls[1]?.done(failed({ stdout: JSON.stringify({ ok: false, error: 'not another-key-of-some-length', key: true }) }))
  assert.deepEqual(await second, { ok: false, error: 'not (the key)', key: true })

  // Anything but a plain yes is a no, in the server's words.
  for (const result of [failed({ error: INPUT.key }), failed({ timedOut: true }), ran('nonsense'), ran('{"ok":"yes"}'), failed({ stdout: '{"ok":true}' })]) {
    const c = bench(t)
    const asked = c.wire.key(INPUT.key)
    await settle()
    c.calls[0]?.done(result)
    const said = await asked
    assert.ok(!said.ok && !said.key && !said.error.includes(INPUT.key), JSON.stringify(said))
  }
  const many = bench(t)
  const all = Array.from({ length: 30 }, () => many.wire.key(INPUT.key))
  const over = await all[29]
  assert.ok(over && !over.ok && /too many/.test(over.error))
  assert.equal(many.calls.length, 1)
})

test('a short wrong key is not cut out of the words of a refusal; one of 20 characters or more is', async (t) => {
  const error = 'that is not the key this machine was last paired with'
  for (const [key, said] of [['a', error], ['that is not the key', error], ['that is not the key ', '(the key)this machine was last paired with']] as const) {
    const b = bench(t)
    const answered = b.wire.answer({ ...INPUT, key })
    await settle()
    b.calls[0]?.done(failed({ stdout: JSON.stringify({ ok: false, error, key: true }) }))
    assert.deepEqual(await answered, { ok: false, error: said, key: true }, key)
  }
})

test("a child that fails or hangs on an answer is a refusal in the server's own words", async (t) => {
  const cases: [WireRun, RegExp][] = [
    [failed({ error: `trace: ${INPUT.key} ${INPUT.text}` }), /could not answer/],
    [failed({ timedOut: true }), /did not answer in time/],
    [ran('nonsense'), /could not answer/],
    [failed({ stdout: JSON.stringify({ ok: true }) }), /could not answer/],
  ]
  for (const [result, why] of cases) {
    const b = bench(t)
    const answered = b.wire.answer(INPUT)
    await settle()
    b.calls[0]?.done(result)
    const not = await answered
    assert.ok(!not.ok && !not.key, String(why))
    assert.match(not.error, why)
    assert.ok(!not.error.includes(INPUT.key) && !not.error.includes(INPUT.text))
  }
})

test('at most 20 answers wait: past that one is refused at once and nothing of it is queued', async (t) => {
  const b = bench(t)
  // One out to the child and twenty behind it.
  const taken = Array.from({ length: 21 }, (_, i) => b.wire.answer({ ...INPUT, ask: i + 1 }))
  const past = await b.wire.answer({ ...INPUT, ask: 99 })
  assert.deepEqual([past.ok, !past.ok && past.key], [false, false])
  assert.match(!past.ok ? past.error : '', /too many answers are waiting/)
  assert.equal(b.calls.length, 1)
  for (let i = 0; i < 21; i++) {
    await settle()
    b.calls[i]?.done(failed({ stdout: JSON.stringify({ ok: false, error: 'no', key: false }) }))
    await taken[i]
  }
  await settle()
  assert.deepEqual(b.calls.map((c) => (JSON.parse(c.input ?? '{}') as { ask: number }).ask), Array.from({ length: 21 }, (_, i) => i + 1), 'the refused one never reaches the wire')
  // The queue has drained, so the next is taken.
  const next = b.wire.answer(INPUT)
  await settle()
  assert.equal(b.calls.length, 22)
  b.calls[21]?.done(TAKEN)
  assert.deepEqual(await next, { ok: true })
})

test('with no hands folder no child is started for an answer either', async (t) => {
  const b = bench(t, { hands: false })
  assert.deepEqual(await b.wire.answer(INPUT), { ok: false, error: 'the wire is not in use', key: false })
  assert.equal(b.calls.length, 0)
})

test('a good answer brings a read at once, whatever the pace says', async (t) => {
  const b = bench(t)
  await b.tick()
  await b.reply(undefined, 5000)
  const answered = b.wire.answer(INPUT)
  await settle()
  b.calls[1]?.done(TAKEN)
  assert.deepEqual(await answered, { ok: true })
  await settle()
  assert.deepEqual(kinds(b), ['state', 'answer', 'state'])
})

test('a good answer while a read is out brings one more after it, never two at once', async (t) => {
  const b = bench(t)
  await b.tick()
  const answered = b.wire.answer(INPUT)
  await settle()
  b.calls[1]?.done(TAKEN)
  await answered
  await settle()
  assert.deepEqual(kinds(b), ['state', 'answer'], 'the read that is out may have begun before the answer')
  b.later(5000)
  b.calls[0]?.done(ran(JSON.stringify(pageSays())))
  await settle()
  assert.deepEqual(kinds(b), ['state', 'answer', 'state'])
})

// ---------- rule 15 ----------

test('the real thing: a claim, a refusal and an ask answered with a paired key', async (t) => {
  const f = folder(t)
  const A = 'claude:aaaa1111-0000-4000-8000-000000000001'
  const B = 'codex:019b0000-0000-7000-8000-00000000bbbb'
  const db = open(f.db)
  const call = (hand: string) => ({ db, data: f.data, home: f.data, now: Date.now(), caller: { hand, vendor: hand.startsWith('codex') ? ('codex' as const) : ('claude' as const), session: hand, pid: 1, cwd: f.data } })
  claim(call(A), { what: 'gpu', why: 'train' })
  claim(call(B), { what: 'gpu' })
  const asked = ask(call(A), { text: 'drop the old table?', options: ['yes', 'no'] })
  db.close()
  assert.ok(asked.did === 'asked')

  // The developer pairs a browser, in a terminal.
  let said = ''
  const typed = new PassThrough()
  const paired = run(['pair', '--data', f.data], { cwd: f.data, home: f.data, now: Date.now, env: {}, pid: 1, input: typed, tty: { input: true, output: true }, out: (text) => void (said += text), err: () => {} })
  typed.end('pair\n')
  assert.equal(await paired, 0)
  const key = /^  ([\w-]+)$/m.exec(said)?.[1] as string
  assert.ok(key)

  const wire = createWire({ data: f.data, db: f.db })
  const until = async (ready: () => boolean): Promise<void> => {
    for (let i = 0; i < 600 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 25))
    assert.ok(ready(), JSON.stringify(wire.view()))
  }
  wire.tick()
  await until(() => wire.version() > 0)
  const before = known(wire.view())
  assert.deepEqual([before.hands.length, before.claims.map((c) => c.thing), before.asks.map((a) => a.text)], [2, ['gpu'], ['drop the old table?']])
  assert.deepEqual(before.refusals.map((r) => [r.hand, r.by.hand, r.times, r.claim]), [[B, A, 1, before.claims[0]?.id]])

  const wrong = await wire.answer({ key: `${key}x`, ask: asked.id, text: 'yes' })
  assert.ok(!wrong.ok && wrong.key, JSON.stringify(wrong))
  assert.deepEqual(await wire.answer({ key, ask: asked.id, text: 'no, keep it' }), { ok: true })
  await until(() => known(wire.view()).answered.length === 1)
  const after = known(wire.view())
  assert.deepEqual([after.asks, after.answered.map((a) => [a.ask, a.text, a.heard])], [[], [[asked.id, 'no, keep it', false]]])
  const twice = await wire.answer({ key, ask: asked.id, text: 'yes' })
  assert.deepEqual(twice, { ok: false, error: `ask ${asked.id} is already answered`, key: false })
})
