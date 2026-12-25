// What a first message to Claude needs, and whether it is there. What both looks share is tested with Codex's
// (`look.test.ts`). Both commands are stand-ins, but for the last test: there the engine's own command runs,
// on figures made here. No Claude Code is looked for or started.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { noLimits, vendorRoom } from '../../engine/src/seats/room.ts'
import type { Limits, SignIn } from '../../engine/src/seats/room.ts'
import { VERSIONS } from '../src/claude.ts'
import { CLAUDE_UNSEEN, createClaudeLook, signInWith } from '../src/look-claude.ts'
import { ROOM } from '../src/look.ts'
import type { Item, Look, LookOptions } from '../src/look.ts'
import { FOREIGN } from './claude-bench.ts'
import { closing, folder } from './helpers.ts'

const FAKE = path.join(import.meta.dirname, 'fake-look.mjs')
type Does = { says?: string; code?: number; stays?: true; flood?: true }
type Started = { which: 'version' | 'room'; args: string[]; pid: number; cwd: string; data?: string; names: string[]; home?: string }

const VERSION = { says: `${VERSIONS[0]} (Claude Code)\n` }
const HOUR = 3_600_000
/** The engine's own words and shape for these figures of the conversations' own. `old` is in minutes. `runs` is how full the runs saw both windows. */
const claudeOf = (o: { state?: SignIn; five?: number | null; week?: number | null; out?: number; old?: number; runs?: number } = {}) => {
  const now = Date.now(), window = (used: number | null | undefined, windowMinutes: number) => (used === null ? [] : [{ usedPercent: used ?? 12, windowMinutes, resetsAt: now + HOUR }])
  const windows = [...window(o.five, 300), ...window(o.week, 10080)]
  const limits: Limits | null = windows.length ? { at: now - (o.old ?? 7) * 60_000, windows, source: 'last call' } : null
  const runs: Limits = { at: now - 3 * 60_000, windows: [...window(o.runs ?? 66, 300), ...window(o.runs ?? 66, 10080)], source: 'last call' }
  return vendorRoom('claude', 'Claude', runs, o.out ?? 0, now, noLimits().claude, o.state ?? 'signed in', limits)
}
const says = (claude: unknown): Does => ({ says: JSON.stringify({ at: 1, vendors: { claude, codex: {} }, problems: ['C:\\Users\\somebody\\x of somebody@example.com'] }) })
const room = (o?: Parameters<typeof claudeOf>[0]): Does => says(claudeOf(o))

function looking(t: TestContext, plan: { version?: Does; room?: Does } = {}, over: Partial<LookOptions> = {}) {
  const dir = folder(t), data = path.join(dir, 'data')
  fs.mkdirSync(data)
  fs.writeFileSync(path.join(dir, 'look.json'), JSON.stringify({ version: VERSION, room: room(), ...plan }))
  const looker = createClaudeLook({
    yes: true, data, program: () => ({ file: process.execPath, args: [FAKE, dir, '--version'] }), room: { file: process.execPath, args: [FAKE, dir, 'room', '--json'] },
    env: { ...process.env, ...FOREIGN, CODEX_HOME: 'h', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', CLAUDE_CONFIG_DIR: 'x', CENTIMANUS_X: 'x' }, ...over,
  })
  closing(t, () => looker.close())
  const started = (): Started[] => (fs.existsSync(path.join(dir, 'look.jsonl')) ? fs.readFileSync(path.join(dir, 'look.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Started) : [])
  return { dir, data, started, look: () => looker.look() }
}
const item = (l: Look, what: Item['what']): Item => l.items.find((i) => i.what === what) ?? assert.fail(`${what} is not there`)
/** All that a look says, less the test's own folder, which the command to sign in names: anything can be in its path. */
const wordsOf = (said: unknown, l: { dir: string; data: string }): string =>
  [signInWith(path.join(l.data, 'talk', 'claude')), l.dir].reduce((all, own) => all.replaceAll(JSON.stringify(own).slice(1, -1), ''), JSON.stringify(said))
const states = (l: Look): string[] => l.items.map((i) => i.is)

test('all of it there: every item in order is ready but the sign-in, which nobody can be asked for free', async (t) => {
  const l = looking(t), said = await l.look()
  assert.deepEqual(said.items.map((i) => i.what), ['second yes', 'program', 'version', 'sign-in', 'windows', 'one more call'])
  assert.deepEqual(states(said), ['ready', 'ready', 'ready', 'not known', 'ready', 'ready'], JSON.stringify(said))
  assert.deepEqual([said.provider, said.ready, said.unseen], ['claude', false, CLAUDE_UNSEEN], 'what is not known is not ready')
  assert.match(item(said, 'second yes').words, /leaves this machine.*Anthropic.*sign-in.*allowance/)
  // Its age, and whose they are.
  assert.match(item(said, 'windows').words, /^The figures are 7 minutes old, from the last call of these conversations: the five-hour window is at 12 percent, the weekly one at 12 percent\. What your engine runs saw is kept apart.*may be of another account.*held to both/)
  assert.doesNotMatch(item(said, 'windows').words, /66/)
  assert.doesNotMatch(wordsOf(said, l), /codex|openai/i)
})

test('the sign-in is not looked at: the words say how to sign in, with the folder these conversations have', async (t) => {
  const l = looking(t), said = item(await l.look(), 'sign-in')
  assert.match(said.words, /a sign-in of their own.*not looked at|not looked at.*a sign-in of their own/)
  assert.ok(said.fix?.includes(signInWith(path.join(l.data, 'talk', 'claude'))), said.fix ?? '')
  assert.equal(signInWith("C:\\it's\\talk", 'win32'), "$env:CLAUDE_CONFIG_DIR = 'C:\\it''s\\talk'; claude auth login")
  assert.equal(signInWith('C:\\it\u2019s', 'win32'), "$env:CLAUDE_CONFIG_DIR = 'C:\\it\u2019\u2019s'; claude auth login", 'PowerShell ends a text at that one too')
  assert.equal(signInWith("/it's/$x", 'linux'), "CLAUDE_CONFIG_DIR='/it'\\''s/$x' claude auth login")
  // Nothing was asked of it but its version.
  assert.deepEqual(l.started().filter((s) => s.which === 'version').map((s) => s.args), [['--version']])
  assert.equal(l.started().length, 2)
})

test('the two commands get what they get for a message, and nothing is made', async (t) => {
  const l = looking(t)
  await l.look()
  const [engine, version] = l.started().sort((a, b) => a.which.localeCompare(b.which)) as [Started, Started]
  assert.deepEqual([engine.data, version.data], [l.data, undefined])
  assert.ok(![...engine.names, ...version.names].some((n) => /^(ANTHROPIC|OPENAI)|CENTIMANUS_X/i.test(n)))
  assert.ok(!engine.names.includes('CLAUDE_CONFIG_DIR'))
  // Claude Code gets the variables of its own short list. The engine looks for Codex too, and gets what a hold does.
  for (const name of Object.keys(FOREIGN)) assert.deepEqual([version.names.includes(name), engine.names.includes(name)], [false, true], name)
  assert.deepEqual([version.names.includes('CODEX_HOME'), engine.names.includes('CODEX_HOME')], [false, true])
  assert.equal(version.home, path.join(l.data, 'talk', 'claude'), 'its own config folder, never the person\'s')
  assert.ok(version.names.includes('DISABLE_AUTOUPDATER') && version.names.includes('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'))
  assert.deepEqual(fs.readdirSync(l.data), [])
})

test('no second yes, and no program: what is missing is said, and what hangs on it is not looked at', async (t) => {
  const odd = 'CENTIMANUS_TALK_LIVE says "x".'
  const closed = await looking(t, {}, { yes: false, odd }).look()
  assert.deepEqual(states(closed), ['missing', 'ready', 'ready', 'not known', 'ready', 'ready'])
  assert.ok(item(closed, 'second yes').words.includes(odd) && /yours to give/.test(item(closed, 'second yes').words))
  assert.match(item(closed, 'second yes').fix ?? '', /CENTIMANUS_TALK_LIVE=claude.*codex,claude/)
  const l = looking(t, {}, { program: () => null }), none = await l.look()
  assert.deepEqual(states(none), ['ready', 'missing', 'not known', 'not known', 'not known', 'not known'])
  assert.match(item(none, 'program').words, /Claude Code was not found/)
  for (const i of none.items.slice(2)) assert.match(i.words, /^Not looked at/)
  assert.deepEqual(l.started(), [])
})

test('the version is one of those that were tested, or it is missing, or it is not known', async (t) => {
  const of = async (version: Does): Promise<Item> => {
    const l = looking(t, { version }), said = await l.look()
    assert.doesNotMatch(wordsOf(said, l), /somebody/)
    return item(said, 'version')
  }
  const other = await of({ says: '2.1.332 (Claude Code)\n' })
  assert.deepEqual([other.is, /2\.1\.332.*2\.1\.331/.test(other.words), /2\.1\.331/.test(other.fix ?? '')], ['missing', true, true])
  const odd: [string, Does][] = [['no name', { says: '2.1.331\n' }], ['more', { says: '2.1.331 (Claude Code)\nand more\n' }], ['a path', { says: 'C:\\Users\\somebody (Claude Code)' }], ['it fails', { ...VERSION, code: 1 }], ['nothing', {}]]
  for (const [what, does] of odd) {
    const said = await of(does)
    assert.equal(said.is, 'not known', what)
  }
})

test("the windows and one more call are the engine's to say; old figures are said and stop nothing", async (t) => {
  const of = async (does: Does) => {
    const said = await looking(t, { room: does }).look()
    assert.equal(item(said, 'sign-in').is, 'not known')
    return { is: states(said).slice(4), windows: item(said, 'windows').words, call: item(said, 'one more call') }
  }
  let r = await of(room({ old: 180 }))
  assert.deepEqual(r.is, ['not known', 'ready'])
  assert.match(r.windows, /^What is known of Claude's windows for these conversations is 3 hours old/)
  assert.match(r.windows, /five-hour window is at 12 percent, the weekly one at 12 percent.*may be of another account/)
  r = await of(room({ five: null, week: null }))
  assert.deepEqual(r.is, ['not known', 'ready'])
  assert.match(r.windows, /^Nothing is known of how full Claude's windows are for these conversations/)
  r = await of(room({ week: null }))
  assert.deepEqual(r.is, ['not known', 'ready'])

  // A no of the engine's is a no, on old figures too, and in its own words.
  for (const old of [1, 180]) {
    r = await of(room({ five: 95, old }))
    assert.equal(r.is[1], 'missing')
    assert.match(r.call.words, /^Claude's five-hour window is at 95 percent, over 90, until .*claude\.five-hour=96\)\.$/)
    assert.ok(r.call.fix)
  }

  // A no by the figures of the runs is one too, and says whose they are.
  r = await of(room({ runs: 95 }))
  assert.deepEqual(r.is, ['ready', 'missing'])
  assert.match(r.call.words, /^By the figures of your engine runs, which may be of another account, Claude's .* at 95 percent/)

  // The engine looks at the sign-in of its runs, which is not the one of these conversations: it says nothing here.
  for (const state of ['signed out', 'signed out with user token', 'failed', 'timed out'] as const) {
    assert.deepEqual((await of(room({ state }))).is, ['ready', 'ready'], state)
    r = await of(room({ state, five: 95 }))
    assert.equal(r.is[1], 'missing', state)
    assert.match(r.call.words, /at 95 percent/)
  }
})

test('an engine that says nothing or something else leaves both not known, and half an answer is never a yes', async (t) => {
  for (const does of [{ code: 2 }, {}, { says: 'hello' }, { says: '{"vendors":{"claude":[]}}' }, { says: '{"vendors":{"codex":{}}}' }] as Does[]) {
    const said = await looking(t, { room: does }).look()
    assert.deepEqual(states(said).slice(3), ['not known', 'not known', 'not known'], JSON.stringify(does))
  }
  const bad = 'C:\\Users\\somebody\\x of somebody@example.com'
  const whole = claudeOf(), own = whole.conversations ?? assert.fail('the engine has no such figures')
  for (const [half, at] of [
    [{ mayStart: { ok: 'yes' } }, 5], [{ mayStart: null }, 5], [{ mayStart: { ok: false } }, 5], [{ mayStart: { ok: false, refusal: 7 } }, 5], [{ mayStart: { ok: false, refusal: '' } }, 5],
    [{ old: undefined }, 4], [{ old: 7 }, 4], [{ ageMinutes: null }, 4], [{ windows: { fiveHour: { usedPercent: '1' } } }, 4], [{ windows: 1 }, 4], [{ old: bad }, 4],
  ] as const) {
    const said = await looking(t, { room: says({ ...whole, conversations: { ...own, ...half } }) }).look()
    assert.equal(states(said)[at], 'not known', JSON.stringify(half))
    assert.doesNotMatch(JSON.stringify(said.items.filter((i) => i.what !== 'sign-in')), /somebody/)
  }
  // The figures of the runs are never taken for them.
  for (const conversations of [undefined, null, [], 'x']) {
    const said = await looking(t, { room: says({ ...whole, conversations }) }).look()
    assert.deepEqual(states(said).slice(4), ['not known', 'not known'], JSON.stringify(conversations))
  }
})

test("the engine's own command, with neither program to be found: old figures are read from the data folder, and nothing is made", async (t) => {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH')), PATH: '', CODEX_HOME: folder(t) }
  const l = looking(t, {}, { room: ROOM, env }), now = Date.now()
  fs.mkdirSync(path.join(l.data, 'engine-room'))
  fs.writeFileSync(path.join(l.data, 'engine-room', 'claude-talk-limits.json'), JSON.stringify({ at: now - 5 * HOUR, windows: [{ usedPercent: 41, windowMinutes: 300, resetsAt: now + HOUR }, { usedPercent: 7, windowMinutes: 10080, resetsAt: now + HOUR }] }))
  fs.writeFileSync(path.join(l.data, 'engine-room', 'claude-limits.json'), JSON.stringify({ at: now, windows: [{ usedPercent: 63, windowMinutes: 300, resetsAt: now + HOUR }] }))
  const files = (): string[] => (fs.readdirSync(l.data, { recursive: true }) as string[]).sort(), before = files()
  const said = await l.look()
  assert.deepEqual(states(said), ['ready', 'ready', 'ready', 'not known', 'not known', 'ready'], JSON.stringify(said))
  assert.match(item(said, 'windows').words, /5 hours old.*41 percent.*7 percent/)
  assert.doesNotMatch(item(said, 'windows').words, /63/)
  assert.deepEqual(files(), before)
})
