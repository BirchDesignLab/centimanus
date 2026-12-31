// No message goes out before the engine has said that there is room, and the call is counted until its
// Codex has gone. Both programs are stand-ins, but for the last tests: there the engine's own command
// runs, on figures made here, in a data folder made here. No Codex is looked for, and no account read.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { createCodex } from '../src/codex.ts'
import { HOLD } from '../src/hold.ts'
import type { Provider, Tell } from '../src/provider.ts'
import { providersOf } from '../src/settings.ts'
import { bench, notes, problemOf } from './bench.ts'
import type { HoldPlan } from './bench.ts'
import type { Plan } from './fake-app-server.ts'
import { closing, folder, kindsIn } from './helpers.ts'
import { wait, within } from './wait.ts'

type Bench = ReturnType<typeof bench>
const until = async (is: () => boolean, heard?: () => unknown): Promise<void> => void (await wait(`this is so: ${is}`, is, heard ? { heard } : {}))
const lives = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const letGo = async (b: Bench, times = 1) => {
  await until(() => b.held().filter((h) => h.letGo).length >= times, b.held)
  return b.held().flatMap((h) => h.letGo ?? [])
}
/** Nothing of a message may have gone: no thread, new or old, and no turn. */
const nothingSent = (b: Bench, before = 0): void => {
  if (!fs.existsSync(path.join(b.fake, 'heard.jsonl'))) return
  const all = b.heard().slice(before).flatMap((h) => h.method ?? [])
  assert.deepEqual(all.filter((m) => m.startsWith('thread/') || m.startsWith('turn/')), [])
}

test('the engine is asked once for each message, after all that costs nothing and before any thread', async (t) => {
  const b = bench(t)
  b.send('one')
  assert.equal((await b.r.ended()).how, 'done')
  const from = b.r.lines.length
  b.send('two')
  assert.equal((await b.r.ended(from)).how, 'done')
  assert.deepEqual((await letGo(b, 2)).map((l) => l.codexGone), [true, true], 'it is kept until its Codex has gone')
  const asked = b.held().flatMap((h) => h.asked ?? [])
  assert.equal(asked.length, 2)
  const free = ['initialize', 'initialized', 'account/read', 'account/rateLimits/read', 'config/read']
  assert.deepEqual(asked[0]?.before, free)
  assert.deepEqual(asked[1]?.before.slice(-free.length), free)
  for (const a of asked) {
    assert.equal(a.data, b.dir, 'the data folder the conversation is in')
    assert.equal(fs.realpathSync.native(a.cwd), fs.realpathSync.native(path.join(b.data, 'empty')))
    assert.deepEqual(a.names.filter((n) => /^(CLAUDE|ANTHROPIC|OPENAI|CENTIMANUS|ONETOOL)/i.test(n)), ['CENTIMANUS_DATA'], 'it reads the account that the message would go out on')
  }
})

const FIX = '(limit 90, from the default; to change it: npm run engine -- room --set codex.five-hour=96)'
test("a no is said in the engine's words, with when there is room again, and nothing is sent", async (t) => {
  const no = (until: unknown): string => `${JSON.stringify({ ok: false, why: 'x', plain: "Codex's five-hour window is at 95 percent, over 90", fix: FIX, until })}\n`
  const said = `Codex's five-hour window is at 95 percent, over 90 ${FIX}.`
  const at = Date.now() + 3_600_000
  const when = new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  await Promise.all(([[at, `${said} There is room again ${when}.`], [null, said], [1, said], ['soon', said]] as const).map(async ([until, words]) => {
    const b = bench(t, {}, { holds: { says: no(until) } })
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: no room')
    assert.equal(end.how === 'failed' && end.words, words)
    await b.talk.close()
    nothingSent(b)
  }))
})

test('a no holds for a thread that is there too, nothing is tried again by itself, and a retry asks anew', async (t) => {
  const b = bench(t)
  b.send('one')
  await b.r.ended()
  await letGo(b)
  b.holds({ says: '{"ok":false,"plain":"No.","fix":"","until":null}\n' })
  const [before, from] = [b.heard().length, b.r.lines.length]
  b.send('two')
  assert.equal(problemOf(await b.r.ended(from)), 'failed: no room')
  await letGo(b, 2)
  nothingSent(b, before)
  assert.equal(b.held().filter((h) => h.asked).length, 2)
  b.holds({})
  const again = b.r.lines.length
  b.retry('t2', 1)
  assert.equal((await b.r.ended(again)).how, 'done')
  assert.equal(b.held().filter((h) => h.asked).length, 3)
})

test('whatever is not a plain yes is a no, and it is said that nothing was sent', async (t) => {
  const cases: [string, HoldPlan, RegExp][] = [
    ['it ends early', { die: true }, /ended without an answer/],
    ['a line that never ends', { says: 'x'.repeat(100_000), stays: true }, /not an answer/],
    ...['hello\n', '[1]\n', 'null\n', '{}\n', '{"ok":"yes"}\n', '{"ok":1}\n', '{"ok":false}\n', '{"ok":false,"plain":"","fix":""}\n', '\n> a banner\n{"ok":true}\n'].map((says): [string, HoldPlan, RegExp] => [says, { says }, /not an answer/]),
  ]
  await Promise.all(cases.map(async ([what, holds, why]) => {
    const b = bench(t, {}, { holds })
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: no room', what)
    assert.ok(end.how === 'failed' && why.test(end.words) && /nothing was sent/.test(end.words), `${what}: ${JSON.stringify(end)}`)
    await b.talk.close()
    nothingSent(b)
    const pid = b.held()[0]?.asked?.pid
    assert.ok(pid && !lives(pid), what)
  }))
  const b = bench(t, {}, { hold: { file: path.join(folder(t), 'nothing-here.exe'), args: [] } })
  b.send('go')
  const end = await b.r.ended()
  assert.ok(end.how === 'failed' && end.problem === 'no room' && /could not be started/.test(end.words), JSON.stringify(end))
  await b.talk.close()
  nothingSent(b)
})

test('an engine that does not answer in time is a no as well, and is ended', async (t) => {
  // The time is in the test's own hand: it is over once the engine was asked, however long this machine took to start it.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const holds of [{ silent: true }, { silent: true, stays: true }] as const) {
    const b = bench(t, {}, { holds })
    closing(t, () => t.mock.timers.reset())
    b.send('go')
    await until(() => b.held().length > 0, b.held)
    t.mock.timers.tick(44_000)
    assert.ok(!kindsIn(b.r.lines).includes('ended'), 'it has 45 seconds')
    t.mock.timers.tick(1_000)
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: no room')
    assert.ok(end.how === 'failed' && /did not answer in time/.test(end.words) && /nothing was sent/.test(end.words), JSON.stringify(end))
    await b.talk.close()
    nothingSent(b)
    assert.ok(!lives(b.held()[0]?.asked?.pid as number))
  }
})

const COMMAND = { told: 'item/started', params: { item: { type: 'commandExecution', id: 'x' } } }
test('however an answer ends, the call is let go, and only once its Codex has gone', async (t) => {
  const taken = async (b: Bench): Promise<void> => void (await b.r.until((l) => l.kind === 'taken'))
  const open: Plan['turn'] = [{ delta: 'x' }, { until: 'interrupt' }]
  const ways: [string, Plan, string, ((b: Bench) => unknown)?, Parameters<typeof bench>[2]?][] = [
    ['done', {}, 'done'],
    ['failed', { turn: [{ end: 'failed' }] }, 'failed: turn failed'],
    ['its thread is refused', { on: { 'thread/start': { over: { approvalPolicy: 'on-request' } } } }, 'failed: limits not taken'],
    ['stopped', { turn: open }, 'cancelled', (b) => b.cancel()],
    ['a stop it does not hear', { turn: open, interrupt: 'deaf', stays: true }, 'cancelled', (b) => b.cancel(), { cancelMs: 30 }],
    ['silent', { turn: open }, 'broken off: no answer', undefined, { times: { quiet: 50 } }],
    ['it dies', { turn: [{ delta: 'x' }, { die: true }] }, 'broken off: child died'],
    ['it is ended for what it did', { turn: [COMMAND, { until: 'interrupt' }], stays: true }, 'failed: past its limits'],
    ['the inbox closes', { turn: open }, 'broken off: shut down', (b) => b.talk.close()],
    ['the inbox closes, and it does not go', { turn: open, stays: true }, 'broken off: shut down', (b) => b.talk.close()],
  ]
  await Promise.all(ways.map(async ([what, plan, how, act, o]) => {
    const b = bench(t, plan, o)
    b.send('go')
    if (act) {
      await taken(b)
      assert.equal(b.held().filter((h) => h.letGo).length, 0, `${what}: it is held while the answer comes`)
      await act(b)
    }
    assert.equal(problemOf(await b.r.ended()), how, what)
    assert.deepEqual(await letGo(b), [{ codexGone: true }], what)
    const pid = b.held()[0]?.asked?.pid as number
    await until(() => !lives(pid))
  }))
})

test('a hold that does not go when it is asked to is ended when the inbox closes', async (t) => {
  const b = bench(t, {}, { holds: { stays: true } })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  await letGo(b)
  await b.talk.close()
  assert.ok(!lives(b.held()[0]?.asked?.pid as number))
})

test('a stop while the engine is being asked ends the asking at once, and nothing is sent', async (t) => {
  for (const holds of [{ silent: true }, { silent: true, stays: true }] as const) {
    // This Codex does not go by itself, so the asking does not end because Codex did.
    const b = bench(t, { stays: true }, { holds })
    b.send('go')
    await until(() => b.held().length > 0)
    b.cancel()
    const end = await b.r.ended()
    assert.ok(end.how === 'cancelled' && end.confirmed)
    // Nothing is closed here: it goes because of the stop, long before the limit for its answer.
    const pid = b.held()[0]?.asked?.pid as number
    await until(() => !lives(pid))
    assert.ok(lives(b.heard()[0]?.started?.pid as number))
    nothingSent(b)
  }
})

test('a hold that dies while the answer comes is noted, and the answer goes on', async (t) => {
  const b = bench(t, { on: { 'turn/start': { wait: true } } })
  b.send('go')
  await b.hears('turn/start')
  fs.writeFileSync(path.join(b.fake, 'drop'), '')
  await b.r.until((l) => l.kind === 'note')
  b.go()
  assert.equal((await b.r.ended()).how, 'done')
  assert.deepEqual(notes(b.r.lines), ['hold lost'])
})

test('a hold that dies before the message is out keeps it from going', async (t) => {
  const b = bench(t, { on: { 'thread/start': { wait: true } } })
  b.send('go')
  await b.hears('thread/start')
  fs.writeFileSync(path.join(b.fake, 'drop'), '')
  const end = await b.r.ended()
  assert.equal(problemOf(end), 'failed: no room')
  assert.ok(end.how === 'failed' && /nothing was sent/.test(end.words))
  b.go()
  await b.talk.close()
  assert.equal(b.of('turn/start').length, 0)
})

test('where nothing could be sent anyway the engine is not asked', async (t) => {
  const seen: Plan['on'][] = [
    { initialize: { over: { userAgent: 'centimanus/0.178.0 (x)' } } },
    { 'account/read': { result: { account: null, requiresOpenaiAuth: true } } },
    { 'account/rateLimits/read': { result: { ordinaryUsageAllowed: false, rateLimits: {} } } },
    { 'config/read': { error: { message: 'x' } } },
  ]
  await Promise.all(seen.map(async (on) => {
    const b = bench(t, { on: on! })
    b.send('go')
    assert.equal((await b.r.ended()).how, 'failed')
    await b.talk.close()
    assert.deepEqual(b.held(), [])
  }))
})

test('without the second yes neither program is started', async (t) => {
  const send = async (provider: Provider): Promise<string[]> => {
    const said: string[] = []
    await within('the end of an answer', new Promise<void>((resolve) => {
      const tell: Tell = {
        event: () => ({ ok: true }), thread: () => void said.push('thread'), taken: () => void said.push('taken'), note: () => void said.push('note'),
        ended(e) { said.push(e.how === 'failed' ? e.problem : e.how); resolve() },
      }
      provider.send({ name: 'n', subject: 's', text: 't', shared: 't', thread: null, goOn: false, unsure: [], before: [] }, tell)
    }), () => said)
    await provider.close()
    return said
  }
  const data = folder(t)
  const hold = { file: process.execPath, args: ['-e', "require('fs').writeFileSync(process.argv[1], '')", path.join(data, 'asked')] }
  assert.deepEqual(await send(createCodex({ program: () => ({ ok: false, problem: 'closed' }), folder: path.join(data, 'empty'), data, hold })), ['closed'])
  // As the settings make it, with the engine's own command in it.
  const { providers } = providersOf({ CENTIMANUS_TALK: 'codex', PATH: '' }, data)
  assert.deepEqual(await send(providers[0]!), ['closed'])
  assert.deepEqual(fs.readdirSync(data), [])
})

// ---------- with the engine's own command ----------
const HOUR = 3_600_000
/** Codex's figures as it writes them to its own files. */
function figures(home: string, fiveHour: number, weekly: number): void {
  const day = path.join(home, 'sessions', '2026', '12', '17')
  fs.mkdirSync(day, { recursive: true })
  const at = Date.now()
  const window = (used: number, minutes: number, hours: number) => ({ used_percent: used, window_minutes: minutes, resets_at: Math.round((at + hours * HOUR) / 1000) })
  fs.writeFileSync(path.join(day, 'rollout-a.jsonl'), `${JSON.stringify({ timestamp: new Date(at).toISOString(), payload: { rate_limits: { primary: window(fiveHour, 300, 2), secondary: window(weekly, 10080, 48) } } })}\n`)
}
const marks = (b: Bench): string[] => {
  const dir = path.join(b.dir, 'engine-room', 'codex')
  return fs.existsSync(dir) ? fs.readdirSync(dir) : []
}
test("the engine's own command, from the message to its end: the call is counted while it is out and not after", async (t) => {
  const home = folder(t)
  figures(home, 40, 10)
  // PATH is empty, so the engine finds no Codex to ask and takes the figures from the file.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH')), PATH: '', CODEX_HOME: home }
  const b = bench(t, { on: { 'turn/start': { wait: true } } }, { hold: HOLD, env })
  b.send('go')
  await b.hears('turn/start')
  assert.equal(marks(b).length, 1)
  const mark = JSON.parse(fs.readFileSync(path.join(b.dir, 'engine-room', 'codex', marks(b)[0]!), 'utf8')) as { pid: number }
  assert.ok(lives(mark.pid) && mark.pid !== process.pid, 'and it is of a process that is there')
  b.go()
  assert.equal((await b.r.ended()).how, 'done')
  await until(() => !marks(b).length)

  // The limits are those of this data folder, and a refusal is the engine's.
  fs.writeFileSync(path.join(b.dir, 'limits.json'), JSON.stringify({ codex: { fiveHourMax: 30 } }))
  let [from, before] = [b.r.lines.length, b.heard().length]
  b.send('two')
  let end = await b.r.ended(from)
  assert.equal(problemOf(end), 'failed: no room')
  assert.ok(end.how === 'failed' && end.words.startsWith("Codex's five-hour window is at 40 percent, over 30 (limit 30, from limits.json; to change it: npm run engine -- room --set codex.five-hour=41). There is room again "), JSON.stringify(end))
  nothingSent(b, before)

  // So is another call that is out, of a run beside it.
  fs.writeFileSync(path.join(b.dir, 'limits.json'), JSON.stringify({ codex: { reserve: 31 } }))
  fs.writeFileSync(path.join(b.dir, 'engine-room', 'codex', 'en_a.1'), JSON.stringify({ pid: process.pid, at: Date.now() }))
  ;[from, before] = [b.r.lines.length, b.heard().length]
  b.retry('t2', 1)
  end = await b.r.ended(from)
  assert.ok(end.how === 'failed' && end.problem === 'no room' && /40 percent with 1 call\(s\) out, each allowed 31 points .*codex\.reserve=30\)\.$/.test(end.words), JSON.stringify(end))
  nothingSent(b, before)
  assert.deepEqual(marks(b), ['en_a.1'])
})

test("the engine's own command with a stand-in for its live read of the account", async (t) => {
  const file = path.resolve(import.meta.dirname, '..', '..', 'engine', 'test', 'fixtures', 'hold-live.ts')
  const b = bench(t, {}, { hold: { file: process.execPath, args: ['--disable-warning=ExperimentalWarning', file] } })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done', JSON.stringify(b.r.lines.at(-1)))
  assert.ok(kindsIn(b.r.lines).includes('thread'))
  await until(() => !marks(b).length)
  const silent = bench(t, {}, { hold: { file: process.execPath, args: ['--disable-warning=ExperimentalWarning', file, 'silent'] } })
  silent.send('go')
  await silent.hears('config/read')
  silent.cancel()
  assert.equal((await silent.r.ended()).how, 'cancelled')
  await silent.talk.close()
  nothingSent(silent)
  assert.deepEqual(marks(silent), [])
})
