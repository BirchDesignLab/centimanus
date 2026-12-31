// What a first message needs, and whether it is there: each thing in each state it can be in, and that a
// look changes nothing, starts only its two commands and is no promise. Both commands are stand-ins, but
// for the last tests: there the engine's own command runs, on figures made here. No Codex is looked for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { vendorRoom } from '../../engine/src/seats/room.ts'
import type { Limits, SignIn } from '../../engine/src/seats/room.ts'
import { CODEX_VERSION } from '../src/codex.ts'
import { createLook, ROOM, UNSEEN } from '../src/look.ts'
import type { Item, Look, LookOptions } from '../src/look.ts'
import { lookOf } from '../src/settings.ts'
import { bench, problemOf } from './bench.ts'
import { closing, folder } from './helpers.ts'
import { wait } from './wait.ts'
import { linesIn } from './whole.ts'

const FAKE = path.join(import.meta.dirname, 'fake-look.mjs')
/** What a stand-in does: what it says, how it ends, that it stays, or that it never stops talking. */
type Does = { says?: string; code?: number; stays?: true; flood?: true }
type LookPlan = { version?: Does; room?: Does }
type Started = { which: 'version' | 'room'; args: string[]; pid: number; cwd: string; data?: string; names: string[] }

const VERSION = { says: `codex-cli ${CODEX_VERSION}\n` }
const HOUR = 3_600_000
/** The engine's own words and shape for these figures. */
const room = (o: { state?: SignIn; five?: number | null; week?: number | null; out?: number; source?: 'live' | 'last call'; old?: number } = {}): Does => {
  const now = Date.now()
  const window = (used: number | null | undefined, windowMinutes: number) => (used === null ? [] : [{ usedPercent: used ?? 12, windowMinutes, resetsAt: now + HOUR }])
  const windows = [...window(o.five, 300), ...window(o.week, 10080)]
  const from = { fiveHourMax: 'default', weeklyMax: 'default', reserve: 'default', weeklyReserve: 'default' } as const
  const limits: Limits | null = windows.length ? { at: now - (o.old ?? 0) * 60_000, windows, source: o.source ?? 'live' } : null
  const codex = vendorRoom('codex', 'Codex', limits, o.out ?? 0, now, { budget: { fiveHourMax: 90, weeklyMax: 90, reserve: 20, weeklyReserve: 3 }, from }, o.state ?? 'signed in')
  return { says: JSON.stringify({ at: now, vendors: { claude: {}, codex }, problems: ['C:\\Users\\somebody\\x of somebody@example.com'], dataFolder: { dir: 'C:\\Users\\somebody\\data', why: 'x' }, limitsFile: { path: '/home/somebody/limits.json', exists: true } }, null, 2) }
}
const codexIn = (does: Does): Record<string, unknown> => (JSON.parse(does.says!) as { vendors: { codex: Record<string, unknown> } }).vendors.codex

function looking(t: TestContext, plan: LookPlan = {}, over: Partial<LookOptions> = {}) {
  const dir = folder(t), data = path.join(dir, 'data')
  fs.mkdirSync(data)
  const does = (p: LookPlan): void => fs.writeFileSync(path.join(dir, 'look.json'), JSON.stringify({ version: VERSION, room: room(), ...p }))
  does(plan)
  const looker = createLook({
    yes: true, data, program: () => ({ file: process.execPath, args: [FAKE, dir, '--version'] }), room: { file: process.execPath, args: [FAKE, dir, 'room', '--json'] },
    env: { ...process.env, CODEX_HOME: 'h', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE: 'x', CENTIMANUS_X: 'x', CODEX_THREAD: 'x' }, ...over,
  })
  closing(t, () => looker.close())
  const started = (): Started[] => linesIn(path.join(dir, 'look.jsonl'))
  return { dir, data, does, looker, started, look: () => looker.look() }
}
const item = (l: Look, what: Item['what']): Item => l.items.find((i) => i.what === what) ?? assert.fail(`${what} is not there`)
const states = (l: Look): string[] => l.items.map((i) => i.is)
const lives = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (is: () => boolean): Promise<void> => void (await wait(`this is so: ${is}`, is))

test('with nobody named, somebody not known or the script it is one line, and nothing is started', async (t) => {
  const data = folder(t)
  const one = (env: Record<string, string>): Promise<Look> => lookOf({ PATH: '', ...env }, data).look()
  const none = await one({})
  assert.deepEqual([none.provider, none.ready, states(none), none.unseen], ['none', false, ['missing'], []])
  assert.equal(none.items[0]!.words, 'Nobody answers here: CENTIMANUS_TALK is not set.')
  assert.match(none.items[0]!.fix ?? '', /CENTIMANUS_TALK=offline/)
  const odd = await one({ CENTIMANUS_TALK: 'somebody' })
  assert.deepEqual([odd.provider, odd.ready, states(odd)], ['none', false, ['missing']])
  assert.match(odd.items[0]!.words, /says "somebody", and nobody of that name is known/)
  const script = await one({ CENTIMANUS_TALK: 'offline' })
  assert.deepEqual([script.provider, script.ready, states(script), script.items[0]!.fix, script.unseen], ['offline', true, ['ready'], null, []])
  assert.match(script.items[0]!.words, /no model.*nothing leaves this machine/)
  assert.deepEqual(fs.readdirSync(data), [])
})

test('all of it there: every item is ready, in order, and what cannot be learned for free is said', async (t) => {
  const said = await looking(t).look()
  assert.deepEqual(said.items.map((i) => i.what), ['second yes', 'program', 'version', 'sign-in', 'windows', 'one more call'])
  assert.deepEqual([said.provider, said.ready, new Set(states(said))], ['codex', true, new Set(['ready'])], JSON.stringify(said))
  assert.ok(said.items.every((i) => i.fix === null && i.words.trim()))
  assert.match(item(said, 'windows').words, /12 percent.*12 percent/)
  assert.deepEqual(said.unseen, UNSEEN)
  assert.equal(UNSEEN.length, 1)
  // What it means is said with the yes, given or not.
  assert.match(item(said, 'second yes').words, /leaves this machine.*OpenAI.*your own.*sign-in.*allowance/)
})

test('it starts its two commands once each, with nothing of an agent about them, and only the engine is told the data folder', async (t) => {
  const l = looking(t)
  await l.look()
  const all = l.started().sort((a, b) => a.which.localeCompare(b.which))
  assert.deepEqual(all.map((s) => s.args), [['room', '--json'], ['--version']])
  assert.deepEqual(all.map((s) => s.data), [l.data, undefined])
  const repo = fs.realpathSync.native(path.resolve(import.meta.dirname, '..', '..'))
  for (const s of all) {
    assert.deepEqual(s.names.filter((n) => /^(CLAUDE|ANTHROPIC|OPENAI|CENTIMANUS|ONETOOL|CODEX)/i.test(n)).sort(), ['CODEX_EXEC_SERVER_URL', 'CODEX_HOME', ...(s.which === 'room' ? ['CENTIMANUS_DATA'] : [])].sort())
    assert.ok(!fs.realpathSync.native(s.cwd).startsWith(repo), 'not in a checkout, whose settings it would read')
  }
})

test("the second yes is said to be the person's own, and all the rest is looked at without it", async (t) => {
  const l = looking(t, {}, { yes: false })
  const said = await l.look()
  assert.deepEqual([said.ready, states(said)], [false, ['missing', 'ready', 'ready', 'ready', 'ready', 'ready']])
  const yes = item(said, 'second yes')
  assert.match(yes.words, /yours to give.*leaves this machine.*OpenAI.*your own.*sign-in.*allowance/)
  assert.match(yes.fix ?? '', /CENTIMANUS_TALK_LIVE=yes/)
  assert.equal(l.started().length, 2)
})

test('no program: what hangs on it is not looked at, and nothing is started', async (t) => {
  const l = looking(t, {}, { yes: false, program: () => null })
  const said = await l.look()
  assert.deepEqual([said.ready, states(said)], [false, ['missing', 'missing', 'not known', 'not known', 'not known', 'not known']])
  assert.ok(item(said, 'program').fix?.includes(CODEX_VERSION))
  for (const i of said.items.slice(2)) {
    assert.match(i.words, /^Not looked at/)
    assert.equal(i.fix, null)
  }
  assert.deepEqual(l.started(), [])
})

test('the version is the one this was written for, or it is missing, or it is not known', async (t) => {
  const of = async (version: Does, over: Partial<LookOptions> = {}): Promise<Item> => {
    const l = looking(t, { version }, over), said = await l.look()
    assert.deepEqual(states(said).filter((_, i) => i !== 2), ['ready', 'ready', 'ready', 'ready', 'ready'], 'the rest is looked at all the same')
    assert.equal(said.ready, false)
    assert.doesNotMatch(JSON.stringify(said), /somebody/)
    await until(() => l.started().every((s) => !lives(s.pid)))
    return item(said, 'version')
  }
  const other = await of({ says: 'codex-cli 0.178.0\n' })
  assert.equal(other.is, 'missing')
  assert.match(other.words, /0\.178\.0.*0\.177\.4/)
  assert.match(other.fix ?? '', /0\.177\.4/)
  for (const longer of ['0.177.40', '0.177.4-alpha.1', '10.177.4']) assert.equal((await of({ says: `codex-cli ${longer}\n` })).is, 'missing', longer)
  const odd: [string, Does][] = [
    ['another program', { says: 'Python 3.14.0\n' }], ['two lines', { says: `codex-cli ${CODEX_VERSION}\nand more\n` }], ['nothing', {}], ['it fails', { ...VERSION, code: 1 }],
    ['a path and an address', { says: 'codex-cli C:\\Users\\somebody somebody@example.com\n' }], ['a flood', { flood: true, stays: true }],
  ]
  for (const [what, does] of odd) assert.equal((await of(does)).is, 'not known', what)
  const slow = await of({ ...VERSION, stays: true }, { times: { version: 700 } })
  assert.deepEqual([slow.is, /in time/.test(slow.words)], ['not known', true])
  const none = await of(VERSION, { program: () => ({ file: path.join(import.meta.dirname, 'nothing-here.exe'), args: ['--version'] }) })
  assert.deepEqual([none.is, /could not be started/.test(none.words)], ['not known', true])
})

test("the sign-in, the windows and one more call are the engine's to say, in each of their states", async (t) => {
  type Three = { all: unknown[]; signIn: Item; windows: Item; call: Item }
  const of = async (does: Does): Promise<Three> => {
    const said = await looking(t, { room: does }).look()
    assert.deepEqual(states(said).slice(0, 3), ['ready', 'ready', 'ready'])
    return { all: [...states(said).slice(3), said.ready], signIn: item(said, 'sign-in'), windows: item(said, 'windows'), call: item(said, 'one more call') }
  }
  let r = await of(room({ state: 'signed out', five: null, week: null }))
  assert.deepEqual(r.all, ['missing', 'not known', 'not known', false])
  assert.match(r.signIn.fix ?? '', /codex login/)
  assert.match(r.windows.words, /^Not looked at/)
  assert.match(r.call.words, /^Not looked at/)
  for (const state of ['failed', 'timed out'] as const) {
    r = await of(room({ state }))
    assert.deepEqual(r.all, ['not known', 'not known', 'not known', false], state)
    assert.match(r.signIn.fix ?? '', /codex login status/)
  }

  // A full window, a reserve, and calls that are out: the engine's words whole, with the setting that would change it.
  r = await of(room({ five: 95 }))
  assert.deepEqual(r.all, ['ready', 'ready', 'missing', false])
  assert.match(r.call.words, /^Codex's five-hour window is at 95 percent, over 90, until .*room --set codex\.five-hour=96\)\.$/)
  assert.ok(r.call.fix)
  r = await of(room({ week: 98 }))
  assert.match(r.call.words, /weekly window is at 98 percent, over 90, .*codex\.weekly=99\)\.$/)
  r = await of(room({ five: 50, out: 2 }))
  assert.deepEqual(r.all, ['ready', 'ready', 'missing', false])
  assert.match(r.call.words, /50 percent with 2 call\(s\) out, each allowed 20 points .*codex\.reserve=16\)\.$/)

  // Figures that are not there, or of the short window alone, are not known, and the engine's no for them is said.
  for (const [what, o] of [['none', { five: null, week: null }], ['no weekly one', { week: null }]] as const) {
    r = await of(room(o))
    assert.deepEqual(r.all, ['ready', 'not known', 'missing', false], what)
  }
  // An account with a weekly window and no five-hour one has all its figures with that one.
  r = await of(room({ five: null }))
  assert.deepEqual(r.all, ['ready', 'ready', 'ready', true])
  assert.equal(r.windows.words, 'Read just now: there is no five-hour window, the weekly one is at 12 percent.')
  r = await of(room({ source: 'last call', old: 30 }))
  assert.deepEqual(r.all, ['ready', 'not known', 'not known', false], 'old')
  assert.match(r.windows.words, /30 minutes old/)
  // A no of the engine's is a no, on old figures too.
  assert.deepEqual((await of(room({ source: 'last call', five: 95 }))).all, ['ready', 'not known', 'missing', false])
})

test('an engine that is silent, floods, fails or says something else leaves its three not known, and is ended', async (t) => {
  const cases: [string, Does, RegExp?][] = [
    ['silent', { stays: true }, /in time/], ['a flood', { flood: true, stays: true }], ['it fails', { ...room(), code: 2 }], ['nothing', {}],
    ...['hello', 'null', '[]', '{}', '{"vendors":null}', '{"vendors":{"codex":[]}}', '{"vendors":{"codex":{"signIn":"signed in"}}}'].map((says): [string, Does] => [says, { says }]),
  ]
  await Promise.all(cases.map(async ([what, does, words]) => {
    const l = looking(t, { room: does }, does.stays && !does.flood ? { times: { room: 1_500 } } : {})
    const said = await l.look()
    assert.deepEqual([said.ready, states(said)], [false, ['ready', 'ready', 'ready', 'not known', 'not known', 'not known']], what)
    if (words) assert.match(item(said, 'sign-in').words, words)
    await until(() => l.started().every((s) => !lives(s.pid)))
  }))
  // Half of an answer is never a yes, and never a no.
  const halves = [
    { mayStart: { ok: 'yes' } }, { mayStart: null }, { mayStart: { ok: false } }, { mayStart: { ok: false, refusal: 7 } }, { windows: { fiveHour: { usedPercent: '1' }, weekly: { usedPercent: 1 } } },
    { windows: 1 }, { source: null }, { signIn: { state: 'signed in?' } }, { signIn: null },
  ]
  for (const o of halves) {
    const said = await looking(t, { room: { says: JSON.stringify({ vendors: { codex: { ...codexIn(room()), ...o } } }) } }).look()
    assert.equal(said.ready, false, JSON.stringify(o))
    assert.ok(!states(said).includes('missing'), JSON.stringify(o))
  }
})

test('nothing private is in the words, whatever the two programs say', async (t) => {
  const bad = 'C:\\Users\\somebody\\.codex of somebody@example.com, /home/somebody/x'
  const codex = { ...codexIn(room({ five: 95 })), name: 'somebody' }
  const says = [{ signIn: { state: 'signed out', step: bad } }, { mayStart: { ok: false, refusal: bad } }, { signIn: { state: bad, step: bad } }, { signIn: { state: 'failed', step: bad } }]
  for (const o of says) {
    const l = looking(t, { version: { says: `codex-cli ${bad}\n` }, room: { says: JSON.stringify({ vendors: { codex: { ...codex, ...o } } }) } })
    const text = JSON.stringify(await l.look())
    assert.doesNotMatch(text, /somebody/)
    assert.ok(!text.includes(path.basename(l.dir)))
  }
})

test('two at once share one look, and an answer is not kept', async (t) => {
  const l = looking(t)
  const [a, b] = await Promise.all([l.look(), l.look()])
  assert.deepEqual(a, b)
  assert.equal(l.started().length, 2)
  l.does({ version: { says: 'codex-cli 1.0.0\n' } })
  assert.equal((await l.look()).ready, false)
  assert.equal(l.started().length, 4)
})

test('closed in the middle of a look, both commands are ended, and none is started after that', async (t) => {
  const l = looking(t, { version: { stays: true }, room: { stays: true } })
  const said = l.look()
  await until(() => l.started().length === 2)
  await l.looker.close()
  assert.ok(l.started().every((s) => !lives(s.pid)))
  assert.equal((await said).ready, false)
  assert.equal((await l.look()).ready, false)
  assert.equal(l.started().length, 2)
})

// ---------- with the engine's own command ----------
const files = (dir: string): Record<string, string> => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile())
  .map((d) => path.join(d.parentPath, d.name)).sort().map((f) => [path.relative(dir, f), `${fs.statSync(f).mtimeMs} ${fs.readFileSync(f, 'latin1')}`]))
const fixture = (name: string) => ({ file: process.execPath, args: ['--disable-warning=ExperimentalWarning', path.resolve(import.meta.dirname, '..', '..', 'engine', 'test', 'fixtures', name)] })

test("the engine's own command, with no Codex to be found: nothing is known, and no file is made or changed", async (t) => {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH')), PATH: '', CODEX_HOME: folder(t) }
  const l = looking(t, {}, { room: ROOM, env })
  fs.mkdirSync(path.join(l.data, 'engine-room', 'codex'), { recursive: true })
  fs.writeFileSync(path.join(l.data, 'limits.json'), '{"codex":{"fiveHourMax":80}}')
  fs.writeFileSync(path.join(l.data, 'engine-room', 'codex', 'en_dead.1'), '{"pid":1,"at":1}')
  const before = files(l.data)
  const said = await l.look()
  assert.deepEqual(states(said), ['ready', 'ready', 'ready', 'not known', 'not known', 'not known'])
  assert.match(item(said, 'sign-in').fix ?? '', /codex login status/, 'the engine answered')
  assert.deepEqual(files(l.data), before)
})

test('a look that said ready is no promise: the room fills up, and the message is not sent', async (t) => {
  const b = bench(t, {}, { hold: fixture('hold-live.ts') })
  const l = looking(t, {}, { data: b.dir, room: fixture('room-live.ts') })
  fs.writeFileSync(path.join(b.dir, 'limits.json'), JSON.stringify({ codex: { reserve: 40 } }))
  const before = files(b.dir)
  const said = await l.look()
  assert.equal(said.ready, true, JSON.stringify(said))
  assert.deepEqual(files(b.dir), before, 'no mark, no lock and no setting')
  // Two calls of a run beside it.
  fs.mkdirSync(path.join(b.dir, 'engine-room', 'codex'), { recursive: true })
  for (const n of [1, 2]) fs.writeFileSync(path.join(b.dir, 'engine-room', 'codex', `en_a.${n}`), JSON.stringify({ pid: process.pid, at: Date.now() }))
  b.send('go')
  assert.equal(problemOf(await b.r.ended()), 'failed: no room')
  assert.deepEqual([...b.of('thread/start'), ...b.of('turn/start')], [])
  const after = await l.look()
  assert.deepEqual([after.ready, item(after, 'one more call').is], [false, 'missing'])
})
