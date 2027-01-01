// What the engine sends to each vendor's program, prints before a paid run, says of a vendor's room, and
// says and writes at a vendor's window, held word for word. Each part is kept in a file of its own under
// fixtures/vendors/, made from the code; here it is made again and compared.
//
// The files were made from the engine as it was before a vendor became a row of data (#124), so that who
// reads that change can see that nothing came out another way. When something is changed on purpose, make
// them again and read their diff: it is what changed for a person and for a vendor.
//   VENDORS_RECORD=1 node --disable-warning=ExperimentalWarning --test engine/test/vendors.test.ts
// Nothing here starts a vendor's program, asks an account or pays for anything.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { mock, test } from 'node:test'
import { COSTS } from '../../conductor/src/costs.ts'
import { parseProgram } from '../../conductor/src/program.ts'
import { changedRule, laterSeat, parseBranch, sameSeat } from '../src/branch.ts'
import { briefSeatMap, parseBrief, runOptions } from '../src/brief.ts'
import { keepClaudeLimits, markOut } from '../src/budget.ts'
import { holdOne } from '../src/hold.ts'
import { JOURNAL_FILE, keyOf, readJournal } from '../src/journal.ts'
import { kitDispatch } from '../src/kit.ts'
import { describeSeats, parseRun, seatsFor } from '../src/launch.ts'
import { branchCommand, briefCommand, roomCommand, seams } from '../src/main.ts'
import { usedLine } from '../src/points.ts'
import { preflight } from '../src/preflight.ts'
import type { Guard } from '../src/preflight.ts'
import { run } from '../src/runtime.ts'
import type { RunSpec, SeatMap, SeatRule } from '../src/runtime.ts'
import { engineCommits } from '../src/seatcommit.ts'
import { claudeResult, claudeSeat } from '../src/seats/claude.ts'
import { pingClaude } from '../src/seats/claudeping.ts'
import { codexResult, codexSeat, readRollout } from '../src/seats/codex.ts'
import type { Builds } from '../src/seats/defaults.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import type { ProcResult, runProcess } from '../src/seats/proc.ts'
import { isUsageWall, signIn, wallUntil } from '../src/seats/room.ts'
import type { Limits, SignInOptions, Window } from '../src/seats/room.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { DEFAULT_VENDOR, VENDORS, VENDOR_NAMES, isVendor, rowOf } from '../src/seats/vendors.ts'
import { fixture, guard, limits, repo, signedIn, tmp } from './helpers.ts'

const BOTH = ['claude', 'codex'] as const
type Who = (typeof BOTH)[number]
const BUILDS: Builds[] = ['claude', 'claude-only', 'codex', 'codex-only']
const NOW = Date.parse('2026-12-14T18:00:00Z')
const HOUR = 3_600_000

// ---------- the kept words ----------
// `name`: one of several that share the file.
function holds(part: string, now: unknown, name?: string): void {
  const file = fixture(path.join('vendors', `${part}.json`))
  const all = (): Record<string, unknown> => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {})
  if (process.env.VENDORS_RECORD === '1') {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(name === undefined ? now : { ...all(), [name]: now }, null, 1)}\n`)
  }
  assert.deepEqual(JSON.parse(JSON.stringify(now)), name === undefined ? all() : all()[name], `not as it is kept in ${file}`)
}
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const tried = (work: () => unknown): unknown => {
  try {
    return work()
  } catch (e) {
    return `refused: ${message(e)}`
  }
}
// JSON's text with each folder as a name, whichever way its separators are written and also by its full name
// where the temporary folder has a short one, and the separators after it as /.
function named(json: string, names: Record<string, string>): string {
  let text = json
  for (const [dir, name] of Object.entries(names)) {
    for (const p of new Set([dir, ...(fs.existsSync(dir) ? [fs.realpathSync.native(dir)] : [])])) for (const form of [JSON.stringify(p).slice(1, -1), p.replace(/\\/g, '/')]) text = text.split(form).join(name)
  }
  return text.replace(/(<[a-z ]+>)((?:\\\\[\w.-]+)+)/g, (_m, name: string, rest: string) => name + rest.replace(/\\\\/g, '/'))
}
const scrubbed = <T>(v: T, names: Record<string, string>): T => JSON.parse(named(JSON.stringify(v), names)) as T
const SESSION = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22}/

// ---------- the rows ----------
test("a row for each vendor, and a name that is nobody's is no vendor", () => {
  assert.deepEqual(VENDOR_NAMES, [...BOTH])
  assert.ok(isVendor(DEFAULT_VENDOR))
  for (const no of ['another', '', 'toString', '__proto__', 'constructor', undefined, null, 1]) assert.equal(isVendor(no), false, String(no))
  assert.deepEqual([rowOf('codex') === VENDORS.codex, rowOf('another'), rowOf('toString')], [true, null, null])
  for (const v of VENDOR_NAMES) {
    const { build, review, headCheck, fallback, ping } = VENDORS[v].models
    assert.deepEqual([build.seat, review.seat, headCheck.seat], [v, v, v], 'its own models are its own')
    assert.ok(Object.values(fallback).every((to) => [to, ...Object.values(to.rules ?? {})].every((r) => isVendor(r.seat) && r.seat !== v)), 'and it never falls back on itself')
    assert.equal(ping !== null, VENDORS[v].budget.pingAfterMin !== undefined, 'an age to ping at goes with a ping')
  }
})

test('what a row says that its program reports is what its adapter reads', () => {
  const ran = (events: unknown[]): ProcResult => ({ code: 0, stdout: events.map((e) => `${JSON.stringify(e)}\n`).join(''), stderr: '', timedOut: false, started: true, ms: 1 })
  const claude = claudeResult(ran([{ type: 'assistant', message: { usage: { input_tokens: 5 } } }, { type: 'result', result: 'ok', total_cost_usd: 0.1, permission_denials: [{}] }]), { timeoutMs: 1 }, 's')
  const codex = codexResult(ran([{ type: 'turn.completed', usage: { input_tokens: 5 } }]), 'ok', { timeoutMs: 1 })
  // Codex's context is in its rollout, not in its stream.
  const rollout = readRollout(fs.readFileSync(fixture('codex/rollout-token-count.jsonl'), 'utf8'))
  assert.deepEqual(VENDORS.claude.reports, { dollars: claude.costUsd !== null, refusals: claude.denials !== null, context: Boolean(claude.context) })
  assert.deepEqual(VENDORS.codex.reports, { dollars: codex.costUsd !== null, refusals: codex.denials !== null, context: rollout.context !== null })
})

// Claude's kept figures and its ping are the only ones there are. No type asks a second vendor for its own.
test("only Claude's row is read from its last call, or has a ping", () => {
  assert.deepEqual(VENDOR_NAMES.filter((v) => VENDORS[v].room === 'last call'), ['claude'], "it would write into Claude's kept file: first give it its own in runtime.ts (keepClaudeLimits after a call) and main.ts, holdCommand (readClaudeLimits, heard)")
  assert.deepEqual(VENDOR_NAMES.filter((v) => VENDORS[v].models.ping !== null), ['claude'], "it would start Claude's ping: first keep the sign-in by vendor in preflight.ts (claudeIn, g.ping) and say whose ping it is in main.ts, branchCommand (askLines, claude:)")
})

// The conductor may not import the engine, so it has a list of its own.
test("the conductor's vendors are the engine's", () => {
  const says = (on: string): string => JSON.stringify(parseProgram(JSON.stringify({ version: 1, name: 'p', project: 'p', steps: [{ id: 'a', kind: 'session', on }] })))
  for (const v of VENDOR_NAMES) assert.doesNotMatch(says(v), /on must be/, v)
  assert.ok(says('another').includes(JSON.stringify(`on must be ${VENDOR_NAMES.map((v) => `"${v}"`).join(' or ')}`).slice(1, -1)), says('another'))
  assert.deepEqual(Object.keys(COSTS.windowPerCall).sort(), [...VENDOR_NAMES].sort())
})

// What follows from which vendor it is, is a fact in its row (seats/vendors.ts) or its adapter's own form.
// A file that must compare all the same is named here, with one line that says why.
const COMPARES: Record<string, string> = {}
const IDS = VENDOR_NAMES.join('|')
// A vendor's id or its printed name, written out; or one taken from its row or from DEFAULT_VENDOR.
const NAME = `(['"\`])(?:${[...VENDOR_NAMES, ...VENDOR_NAMES.map((v) => VENDORS[v].name)].join('|')})\\1`
const TAKEN = `(?:\\bDEFAULT_VENDOR\\b|\\bVENDORS(?:\\??\\.(?:${IDS})\\b|\\[\\s*['"\`](?:${IDS})['"\`]\\s*\\])(?:\\??\\.\\w+)*)`
const COMPARED = [
  `[=!]==?\\s*(?:${NAME}|${TAKEN})`,
  `(?:${NAME}|${TAKEN})\\s*[=!]==?`,
  `\\bcase\\s+(?:${NAME}|${TAKEN})`,
  `\\.(?:has|includes|startsWith|endsWith|indexOf)\\(\\s*${NAME}`,
  `\\[\\s*${NAME}[^\\]]*\\](?:\\s*as const\\s*\\))?\\.(?:includes|indexOf|some|find)\\(`,
  `${NAME}\\s*\\|\\s*(['"])(?:${IDS})\\2`, // a copy of the type
].map((r) => new RegExp(r, 'g'))
// The lines of a text where a comparison begins. Comment lines are blanked and the rest is read whole, since
// one may be broken over two lines.
const compares = (text: string): number[] => {
  const code = text.replace(/^[ \t]*(?:\/\/|\*|\/\*).*$/gm, '')
  return [...new Set(COMPARED.flatMap((r) => [...code.matchAll(r)].map((m) => code.slice(0, m.index).split('\n').length)))].sort((a, b) => a - b)
}

test("no file of the engine compares with a vendor's name", () => {
  for (const made of [
    "if (seat === 'claude') x()", "  'codex' !== v", "case 'codex':", "seats.has('claude')", "(['claude', 'codex'] as const).includes(v)", "type Vendor = 'claude' | 'codex'",
    'if (vendor === DEFAULT_VENDOR) x()', 'DEFAULT_VENDOR !== r.seat', 'case DEFAULT_VENDOR:',
    'row === VENDORS.codex', 'VENDORS.claude.name !== row.name', "seat != VENDORS['codex'].program", 'case VENDORS.codex.name:',
    "row.name === 'Codex'", "'Claude' !== row.name", "switch (row.name) {\n  case 'Claude':",
    "seat.name ===\n  'claude'", 'vendor\n  !== DEFAULT_VENDOR', "seat ===\n  // why\n  'codex'", "type V =\n  | 'claude'\n  | 'codex'",
  ]) assert.equal(compares(made).length, 1, made)
  for (const made of ["// seat === 'claude'", "  * row.name === 'Codex'", "signIn('claude', bin)", "{ seat: 'claude' }", 'const v = DEFAULT_VENDOR', 'x ??= DEFAULT_VENDOR', 'VENDORS.codex.models', 'n === VENDORS[v].budget.reserve', "admit('Claude', limits)"]) assert.deepEqual(compares(made), [], made)
  const src = path.join(import.meta.dirname, '../src')
  const found = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).flatMap((f) => {
    const text = fs.readFileSync(path.join(src, f), 'utf8')
    return compares(text).map((n) => ({ file: f.replaceAll('\\', '/'), at: `${n}: ${text.split('\n')[n - 1]?.trim()}` }))
  })
  assert.deepEqual(found.filter((x) => !(x.file in COMPARES)), [], 'make it a fact in the row of seats/vendors.ts')
  assert.deepEqual(Object.keys(COMPARES).filter((f) => !found.some((x) => x.file === f)), [], 'named here and compares no more')
})

// ---------- what each program is started with ----------
const EFFORTS = [undefined, 'low', 'medium', 'high', 'xhigh', 'max']
const MODELS: Record<Who, Array<string | undefined>> = { claude: [undefined, 'haiku', 'sonnet', 'opus'], codex: [undefined, 'gpt-6.3-astra', 'gpt-6-luna'] }
type Options = { lean?: boolean; permissionMode?: string }

// One seat's real adapter on one request, up to its program, which is a stand-in that says nothing.
async function started(who: Who, over: Partial<SeatRequest>, o: Options = {}): Promise<{ bin: string; args: string[]; env: unknown; hide: unknown; input: string } | string> {
  const outDir = path.join(ALL_OUT, 'out')
  let got: unknown = null
  const proc: typeof runProcess = async (bin, args, p) => {
    const env = Object.fromEntries(Object.entries(p.env).filter(([k]) => /CLAUDE|ANTHROPIC|CODEX|OPENAI/i.test(k)))
    got = { bin, args: args.map((a) => a.replace(SESSION, '<session>')), env, hide: p.hide ?? null, input: p.input }
    return { code: 1, stdout: '', stderr: '', timedOut: false, started: true, ms: 1 }
  }
  const seat = who === 'claude' ? claudeSeat({ bin: '/bin/claude', proc, ...o }) : codexSeat({ bin: '/bin/codex', proc, ...o })
  try {
    await seat.run({ label: 'review', prompt: 'the prompt', cwd: '/repo', writable: true, extraDirs: [], outDir, timeoutMs: 1000, ...over })
  } catch (e) {
    return `refused: ${message(e)}`
  }
  return scrubbed(got, { [outDir]: '<out>' }) as Exclude<Awaited<ReturnType<typeof started>>, string>
}
const ALL_OUT = tmp('engine-out-')

// Codex's home has a config of its own, and no sign-in is a real one.
async function withHome<T>(work: () => Promise<T>): Promise<T> {
  const home = tmp('engine-codexhome-')
  fs.writeFileSync(path.join(home, 'config.toml'), 'model = "another"\n[windows]\nsandbox = "elevated"\n')
  const set = { CODEX_HOME: home, CLAUDE_CODE_OAUTH_TOKEN: 'made-up-token-1', OPENAI_API_KEY: 'made-up-key-1' }
  const was = Object.keys(set).map((k) => [k, process.env[k]] as const)
  Object.assign(process.env, set)
  try {
    return scrubbed(await work(), { [home]: '<codex home>' })
  } finally {
    for (const [k, v] of was) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' }, why: { type: 'string' } }, required: ['ok'] }
const MORE: Array<[string, Partial<SeatRequest>, Options?]> = [
  ['not writable', { writable: false }], ['the web', { writable: false, web: true }], ['the web and the pen', { web: true }],
  ['a schema', { schema: SCHEMA }], ['folders', { extraDirs: ['/a', '/b c'] }], ['the default context', {}, { lean: false }], ['a permission mode', {}, { permissionMode: 'default' }],
]

test('what each program is started with: every model and effort, a schema, folders, the pen, the web, the context', async () => {
  const line = (s: Awaited<ReturnType<typeof started>>): string => (typeof s === 'string' ? s : s.args.join(' '))
  holds('argv', await withHome(async () => {
    const out: Record<string, unknown> = {}
    for (const who of BOTH) {
      const pick = (m?: string, e?: string): Partial<SeatRequest> => ({ ...(m ? { model: m } : {}), ...(e ? { effort: e } : {}) })
      out[`${who}: the whole start`] = await started(who, pick(MODELS[who].at(-1), 'high'))
      for (const m of MODELS[who]) for (const e of EFFORTS) out[`${who}: ${m ?? 'no model'}, ${e ?? 'no effort'}`] = line(await started(who, pick(m, e)))
      for (const [name, over, o] of MORE) out[`${who}: ${name}`] = line(await started(who, { ...pick(MODELS[who][1]), ...over }, o))
      // Each with every other, as one digest: the lines above say what each does alone.
      const all: string[] = []
      for (const m of MODELS[who]) for (const e of EFFORTS) for (const pen of [{ writable: true }, { writable: false }, { writable: false, web: true }]) for (const schema of [{}, { schema: SCHEMA }]) for (const extraDirs of [[], ['/a']]) for (const lean of [true, false]) {
        all.push(line(await started(who, { ...pick(m, e), ...pen, ...schema, extraDirs }, { lean })))
      }
      out[`${who}: all of them together`] = `${all.length} starts, sha256 ${createHash('sha256').update(all.join('\n')).digest('hex')}`
    }
    return out
  }))
})

// Not in the kept words: only a pair's calls are asked for it (pair.ts), and for no other is anything sent otherwise.
test('a call that is to leave no session file is started with that one word more, and Codex has then no file to read', async () => {
  const WORD: Record<Who, string> = { claude: '--no-session-persistence', codex: '--ephemeral' }
  await withHome(async () => {
    for (const who of BOTH) {
      const [with_, without] = [await started(who, { noSession: true }), await started(who, {})]
      assert.ok(typeof with_ !== 'string' && typeof without !== 'string')
      assert.deepEqual(with_.args.filter((a) => a !== WORD[who]), without.args)
      assert.deepEqual([with_.args.includes(WORD[who]), without.args.includes(WORD[who])], [true, false])
    }
    return null
  })
  // A rollout of that very thread is there, and is not looked at.
  const home = tmp('engine-codexhome-')
  const at = new Date()
  const day = path.join(home, 'sessions', String(at.getFullYear()), String(at.getMonth() + 1).padStart(2, '0'), String(at.getDate()).padStart(2, '0'))
  fs.mkdirSync(day, { recursive: true })
  fs.copyFileSync(fixture('codex/rollout-token-count.jsonl'), path.join(day, 'rollout-now-t1.jsonl'))
  const proc: typeof runProcess = async () => ({ code: 0, stdout: '{"type":"thread.started","thread_id":"t1"}\n{"type":"turn.completed","usage":{"input_tokens":5}}\n', stderr: '', timedOut: false, started: true, ms: 1 })
  const ask = (more: Partial<SeatRequest>) => codexSeat({ bin: 'codex', home, proc }).run({ label: 'a', prompt: 'p', cwd: home, writable: true, extraDirs: [], outDir: tmp('engine-out-'), timeoutMs: 1000, ...more })
  assert.deepEqual([Boolean((await ask({})).context), (await ask({ noSession: true })).context], [true, undefined])
})

test('the one small call that brings figures up to date, and how each program is asked whether it is signed in', async () => {
  const answers: Record<string, Partial<ProcResult> | null> = {
    'claude says yes': { stdout: '{"loggedIn":true}' }, 'claude says no': { code: 1, stdout: '{"loggedIn":false}' }, 'exit 0 and no words': {}, 'codex says no': { code: 1, stderr: 'Not logged in\n' },
    'exit 1 and other words': { code: 1, stderr: 'broken' }, 'timed out': { timedOut: true, code: null }, 'not started': { started: false, code: null }, 'it throws': null,
  }
  holds('sign-in', await withHome(async () => {
    const out: Record<string, unknown> = {}
    const proc: typeof runProcess = async (bin, args, p) => {
      out.ping = { bin, args: args.join(' ').replace(SESSION, '<session>'), input: p.input, timeoutMs: p.timeoutMs }
      return { code: 1, stdout: '', stderr: 'no', timedOut: false, started: true, ms: 1 }
    }
    await pingClaude(tmp('engine-data-'), claudeSeat({ bin: '/bin/claude', proc }), NOW)
    for (const who of BOTH) {
      for (const [name, a] of Object.entries(answers)) {
        let asked = ''
        const o: SignInOptions = {
          env: { PATH: '/p', CODEX_HOME: '/c', OPENAI_API_KEY: 'k' }, platform: 'linux',
          proc: async (bin, args, p) => {
            asked = `${bin} ${args.join(' ')}, with ${Object.keys(p.env).join(' and ')}, ${p.timeoutMs} ms`
            if (!a) throw new Error('no')
            return { code: 0, stdout: '', stderr: '', timedOut: false, started: true, ms: 1, ...a }
          },
        }
        const said = await signIn(who, `/bin/${who}`, '/repo', o)
        out[`${who}: ${name}`] = `${said} (asked: ${asked})`
      }
      out[`${who}: no program`] = await signIn(who, null, '/repo', { env: {}, proc: signedIn.proc })
      out[`${who}: this process has a Claude token`] = await signIn(who, null, '/repo', { env: { CLAUDE_CODE_OAUTH_TOKEN: 'made-up-token-1' }, proc: signedIn.proc })
    }
    return out
  }))
})

// ---------- what is printed before a paid run ----------
const KIT = ['sdd-task', 'sdd-wave', 'branch-review']
function installKit(): string {
  const dir = path.join(tmp('engine-kit-'), 'sdd-kit').replace(/\\/g, '/')
  fs.mkdirSync(dir)
  for (const name of KIT) fs.writeFileSync(`${dir}/${name}.js`, `export const meta = { name: '${name}' }\nconst STAMPED_PROFILE = {} // sdd-kit:profile\nconst KIT = ${JSON.stringify({ version: '1.7.1', profile: 'test', dir })} // sdd-kit:kit\n`)
  fs.writeFileSync(`${dir}/sdd-kit.json`, JSON.stringify({ version: '1.7.1', scriptPaths: Object.fromEntries(KIT.map((n) => [n, `${dir}/${n}.js`])) }))
  return dir
}
const IO = { readFile: () => 'the brief', readStdin: () => '' }

test('what a paid-run preview prints: every --builds with every preset of the kit, the fallback on and off, and a brief on each vendor', () => {
  const kit = installKit()
  // Each line once, and a preview by their numbers: most lines are in many of them.
  const lines: string[] = []
  const previews: Record<string, string> = {}
  const add = (name: string, said: string[]): void => {
    for (const l of said) if (!lines.includes(l)) lines.push(l)
    previews[name] = said.map((l) => lines.indexOf(l)).join(' ')
  }
  for (const script of KIT) for (const budget of ['lean', 'standard', 'strict']) for (const builds of BUILDS) for (const fallback of [false, true]) {
    const args = script === 'sdd-task' ? { task: 1, budget, commit: 'controller', maxRounds: 3 } : script === 'sdd-wave' ? { budget, tasks: [{ task: 1 }, { task: 2 }] } : { budget }
    const { map, from } = seatsFor(script, null, fallback, builds)
    add(`${script}, ${budget}, --builds ${builds}${fallback ? ', --fallback' : ''}`, describeSeats(map, { cap: 7, lean: true, from, dispatched: kitDispatch(script, `${kit}/${script}.js`, args) }))
  }
  // By label, as a kit whose roles are not known is shown.
  for (const builds of BUILDS) add(`by label, --builds ${builds}`, describeSeats(seatsFor('sdd-task', null, true, builds).map, { cap: 7, lean: false, permissionMode: 'default', from: 'kit default' }))
  for (const on of BOTH) for (const [name, o] of [['writable', {}], ['read-only', { readOnly: true }], ['web', { web: true }], ['read-only web', { readOnly: true, web: true }]] as const) for (const fallback of [false, true]) {
    const b = parseBrief(['b.md', '--on', on, '--repo', '/repo', '--cap', '2'], IO)
    add(`a brief on ${on}, ${name}${fallback ? ', --fallback' : ''}`, describeSeats(briefSeatMap(b, fallback), { cap: 2, lean: true, from: 'brief', ...o }))
  }
  const maps: Record<string, SeatMap> = {
    'no seat map': {},
    'every form of a rule': {
      default: { seat: 'claude' }, claude: { weeklyMax: 40 }, codex: { fiveHourMax: 50, maxAgeHours: 2 },
      rules: { a: { seat: 'claude', model: 'haiku', effort: 'high' }, b: { seat: 'claude', model: 'opus' }, c: { seat: 'claude', effort: 'low' }, d: { seat: 'codex' }, e: { seat: 'codex', model: 'gpt-x' }, f: { seat: 'codex', model: 'gpt-x', effort: 'max' }, g: { seat: 'another', model: 'm', effort: 'max' }, h: { seat: 'another' } },
    },
    'Codex its own fallback': { default: { seat: 'codex', model: 'gpt-x' }, codex: { fallback: { seat: 'codex', model: 'gpt-y' } } },
    'a changed call on Codex': { default: { seat: 'codex', model: 'gpt-x' }, codex: { fallback: { seat: 'claude', model: 'opus' } }, calls: { abcdefghij: { seat: 'codex', model: 'gpt-x', effort: 'low', prompt: 'p' } } },
    'a changed call on Claude': { default: { seat: 'claude' }, calls: { abcdefghij: { seat: 'claude', model: 'opus', effort: 'low' } } },
  }
  for (const [name, map] of Object.entries(maps)) add(name, describeSeats(map, { cap: 7, lean: true, from: 'file' }))
  holds('previews', { previews, lines })
})

test('what is said of a vendor on the command line, and what each is given where nothing is named', () => {
  const brief = (...a: string[]) => tried(() => {
    const b = parseBrief(['b.md', '--repo', '/repo', '--cap', '2', ...a], IO)
    return { on: b.on, model: b.model, effort: b.effort, ...runOptions(b) }
  })
  const branch = (on: string) => tried(() => parseBranch(['en_1', '--at', '1', '--cap', '1', '--on', on]))
  const out: Record<string, unknown> = {
    'brief with no --on': brief(), 'brief --on another': brief('--on', 'another'), 'branch --on another': branch('another'), 'branch --on codex': branch('codex'), 'branch --on claude': branch('claude'),
    '--builds another': tried(() => parseRun(['s.js', '--cap', '1', '--builds', 'another'])),
    '--builds for a script of no kit': tried(() => seatsFor(null, null, false, 'codex')), '--fallback for a script of no kit': tried(() => seatsFor(null, null, true)),
  }
  for (const on of BOTH) {
    out[`brief --on ${on}`] = brief('--on', on)
    out[`brief --on ${on} --fallback`] = brief('--on', on, '--fallback')
    out[`brief --on ${on}, named`] = brief('--on', on, '--model', 'm', '--effort', 'e')
    out[`used on ${on}`] = usedLine(on, { calls: 1, usageUnknown: 0, input: 1, cacheWrite: 0, cacheRead: 2, output: 3, readings: 2, fiveHour: 1, weekly: 0, reset: { fiveHour: false, weekly: true } })
    const commits: string[] = []
    for (const commit of ['implementer', 'controller', 'none', 'engine']) for (const label of ['implementer', 'committer', 'review']) for (const seatCommits of [true, false]) {
      if (engineCommits({ seatCommits, vendor: on, label, args: { commit }, brief: commit === 'engine' })) commits.push(`${commit}, ${label}${seatCommits ? ', linked worktree' : ''}`)
    }
    out[`where the engine commits for ${on}`] = commits
  }
  const RULES: SeatRule[] = [{ seat: 'claude' }, { seat: 'claude', model: 'haiku', effort: 'low' }, { seat: 'claude', model: 'haiku' }, { seat: 'claude', model: 'opus', effort: 'max' }, { seat: 'codex', model: 'gpt-x', effort: 'max' }, { seat: 'codex', model: 'gpt-x', effort: 'xhigh' }, { seat: 'codex', model: 'gpt-x' }]
  const name = (r: SeatRule): string => [r.seat, r.model, r.effort].filter(Boolean).join(' ')
  for (const a of RULES) {
    for (const on of BOTH) out[`${name(a)}, changed to ${on}`] = name(changedRule(a, { on }))
    out[`${name(a)}, sent the same as`] = RULES.filter((b) => sameSeat(a, b)).map(name)
    for (const b of RULES) if (a.seat !== b.seat) out[`${name(a)}, where it was ${name(b)}`] = laterSeat(a, b)
  }
  holds('words', out)
})

// ---------- a vendor's room ----------
const five = (usedPercent: number, resetIn = 2 * HOUR): Window => ({ usedPercent, windowMinutes: 300, resetsAt: NOW + resetIn })
const week = (usedPercent: number, resetIn = 48 * HOUR): Window => ({ usedPercent, windowMinutes: 10080, resetsAt: NOW + resetIn })
const seen = (windows: Window[], agoMs = 60_000): Limits => ({ at: NOW - agoMs, windows })

// `own`: what the conversations' own calls to Claude showed. `out`: calls out on each vendor.
type State = { figures: Limits | null; own?: Limits; out?: number; file?: unknown; signed?: 'out' | 'failed' | 'timed out' | 'user token' }
const FREE = seen([five(10), week(20)])
const OWN = seen([five(1), week(2)])
const STATES = {
  room: { figures: FREE, own: OWN },
  'five-hour over its limit': { figures: seen([five(95), week(20)]), own: OWN },
  'weekly over its limit': { figures: seen([five(10), week(91.5)]), own: OWN },
  "the conversations' own over their limit": { figures: FREE, own: seen([five(99), week(2)]) },
  'over a reserve': { figures: seen([five(88), week(20)]), file: { claude: { reserve: 15 } } },
  'calls out': { figures: seen([five(60), week(20)]), out: 2, file: { claude: { reserve: 20 } } },
  'old figures': { figures: seen([five(10, HOUR), week(20)], 7 * HOUR), own: seen([five(10), week(20)], 3 * HOUR) },
  'old figures, every window reset': { figures: seen([five(99, -5 * HOUR), week(99, -HOUR)], 9 * HOUR) },
  'no figures': { figures: null },
  'weekly only': { figures: seen([week(11)]), own: seen([week(11)]) },
  'weekly only, over its limit': { figures: seen([week(97)]) },
  'five-hour only': { figures: seen([five(11)]) },
  "limits.json's own figures": { figures: seen([five(60), week(20)]), file: { claude: { fiveHourMax: 50, pingAfterMin: 0 }, codex: { fiveHourMax: 50, weeklyReserve: 0 } } },
  'a limits.json with faults': { figures: FREE, file: { another: {}, claude: { pingAfterMin: -1, weeklyMax: 'x' }, codex: { pingAfterMin: 5, what: 1, reserve: 101 } } },
  'signed out': { figures: FREE, signed: 'out' },
  'signed out, and full': { figures: seen([five(95), week(20)]), signed: 'out' },
  'signed out, with no figures': { figures: null, signed: 'out' },
  'sign-in not known': { figures: FREE, signed: 'failed' },
  'sign-in timed out': { figures: FREE, signed: 'timed out' },
  'a token set for the user': { figures: FREE, signed: 'user token' },
} satisfies Record<string, State>

const asks = (s: State['signed']): SignInOptions => ({
  env: { SystemRoot: 'C:\\Windows' }, platform: 'win32',
  query: () => (s === 'user token' ? { status: 0, stdout: '\r\nHKEY_CURRENT_USER\\Environment\r\n    CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    made-up-token-1\r\n' } : { status: 1 }),
  proc: async (bin, args, o) => {
    if (s === undefined) return signedIn.proc(bin, args, o)
    const no = args[0] === 'auth' ? { stdout: '{"loggedIn":false}', stderr: '' } : { stdout: '', stderr: 'Not logged in\n' }
    return { code: s === 'failed' ? 2 : 1, ...no, timedOut: s === 'timed out', started: true, ms: 1 }
  },
})

function dataOf(s: State): string {
  const data = tmp('engine-data-')
  if (s.file !== undefined) fs.writeFileSync(path.join(data, 'limits.json'), JSON.stringify(s.file))
  if (s.figures) keepClaudeLimits(data, s.figures)
  if (s.own) keepClaudeLimits(data, s.own, 'conversations')
  for (const who of BOTH) for (let n = 0; n < (s.out ?? 0); n++) markOut(data, who, 'en_other', n, NOW)
  return data
}

// What `room` prints, with everything it reads put in place.
async function room(argv: string[], data: string, s: State, more: Partial<typeof seams> = {}): Promise<string[]> {
  const lines: string[] = []
  const was = process.env.CENTIMANUS_DATA
  process.env.CENTIMANUS_DATA = data
  const mine: Partial<typeof seams> = { cli: (seat) => `/bin/${seat}`, signIn: asks(s.signed), say: (l) => lines.push(l), err: (l) => lines.push(`err: ${l}`), codexLimits: () => s.figures && { ...s.figures, source: 'live' }, ...more }
  Object.assign(seams, mine)
  try {
    const code = await roomCommand(argv)
    if (code) lines.push(`exit ${code}`)
  } catch (e) {
    lines.push(`refused: ${message(e)}`)
  } finally {
    if (was === undefined) delete process.env.CENTIMANUS_DATA
    else process.env.CENTIMANUS_DATA = was
    for (const k of Object.keys(mine) as Array<keyof typeof seams>) delete seams[k]
  }
  return lines
}
// With the clock standing still, for what reads it by itself.
async function still<T>(work: () => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  try {
    return await work()
  } finally {
    mock.timers.reset()
  }
}

test('what room prints and answers in JSON, and what a hold answers, in every state a vendor can be in', async () => {
  const text: Record<string, string[]> = {}
  const json: Record<string, unknown> = {}
  const hold: Record<string, unknown> = {}
  await still(async () => {
    for (const [name, s] of Object.entries(STATES) as Array<[string, State]>) {
      const data = dataOf(s)
      // The lines that are the same in every state are kept in the first one alone.
      text[name] = scrubbed((await room([], data, s)).filter((l) => name === 'room' || !/^(data folder|to change)/.test(l)), { [data]: '<data>' })
      const { vendors, ...rest } = JSON.parse((await room(['--json'], data, s)).join('\n')) as { vendors: Record<string, unknown> }
      json[name] = scrubbed({ ...Object.fromEntries(Object.entries(vendors).map(([v, r]) => [v, JSON.stringify(r)])), rest }, { [data]: '<data>' })
      for (const vendor of BOTH) {
        const held = await holdOne({ vendor, data, limits: s.figures, ...(vendor === 'claude' ? { own: s.own ?? null } : {}), signal: new AbortController().signal, now: () => NOW, settle: async () => {} })
        held?.release()
        hold[`${vendor}: ${name}`] = JSON.stringify(held?.answer)
      }
    }
  })
  holds('room', { text, json, hold })
})

test('room --set, --refresh and --hold: what each says for each vendor, and what each is refused with', async () => {
  const out: Record<string, unknown> = {}
  const free: State = { figures: FREE }
  await still(async () => {
    for (const vendor of [...BOTH, 'another']) for (const key of ['five-hour', 'weekly', 'reserve', 'weekly-reserve', 'ping-after', 'what']) for (const value of ['50', '101', '9999', 'default']) {
      const data = dataOf({ figures: null })
      const said = await room(['--set', `${vendor}.${key}=${value}`], data, free)
      const file = path.join(data, 'limits.json')
      out[`--set ${vendor}.${key}=${value}`] = scrubbed([...said, ...(fs.existsSync(file) ? [JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8')))] : [])], { [data]: '<data>' })
    }
    for (const argv of [['--set', 'nonsense'], ['--set'], ['--hold'], ['--hold', 'another'], ['--hold=codex'], ['--hold', 'codex', '--json'], ['--what'], ['--json', '--set', 'codex.weekly=1'], ['--refresh', '--set', 'codex.weekly=1']]) out[argv.join(' ')] = await room(argv, dataOf(free), free)
    const pings = { 'a ping that goes': { ok: true, limits: FREE, ms: 2400, costUsd: 0.0123 }, 'a ping that fails': { ok: false, limits: null, ms: 10, costUsd: null, error: 'no' } }
    for (const [name, ping] of Object.entries(pings)) for (const s of [free, { figures: null }]) out[`--refresh, ${name}, ${s.figures ? 'with figures' : 'with none'}`] = (await room(['--refresh'], dataOf(s), s, { ping: async () => ping }))[0]
  })
  holds('room-commands', out)
})

test("a call refused for usage: each vendor's is known in its own way alone, and when it can be made again", () => {
  const out: Record<string, unknown> = {}
  const refusals = { 'words of a usage limit': { error: "codex failed: You've hit your usage limit." }, 'a wall with a reset': { error: 'no', wall: { until: NOW + HOUR } }, 'a wall with none': { error: 'no', wall: { until: null } }, 'other words': { error: 'broke' }, nothing: {} }
  const figures = { none: null, 'one full': seen([five(100), week(20)]), 'none full': FREE }
  for (const who of BOTH) for (const [name, r] of Object.entries(refusals)) {
    out[`${who}: ${name}`] = { wall: isUsageWall(who, r), ...Object.fromEntries(Object.entries(figures).map(([f, l]) => [f, wallUntil(who, r, l, NOW)])) }
  }
  holds('walls', out)
})

// ---------- the check before a run ----------
const onCodex: SeatRule = { seat: 'codex', model: 'gpt-x' }
const LAUNCHES: Record<string, SeatMap> = {
  claude: { default: { seat: 'claude' } }, codex: { default: onCodex },
  'codex, with a fallback': { default: onCodex, rules: { a: { seat: 'claude' } }, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } },
  'claude, with a fallback': { default: { seat: 'claude' }, claude: { fallback: { seat: 'codex', model: 'gpt-x', effort: 'high' } } },
  'codex, its own fallback': { default: onCodex, codex: { fallback: { seat: 'codex', model: 'gpt-y' } } },
  'a changed call on codex, with a fallback': { default: { seat: 'claude' }, codex: { fallback: { seat: 'claude' } }, calls: { abcdefghij: onCodex } },
  'no model, and a seat nobody has': { default: { seat: 'codex' }, rules: { a: { seat: 'claude' }, b: { seat: 'another', model: 'm' } } },
}
for (const [who, map] of Object.entries(LAUNCHES)) test(`what the check before a run says: ${who}, with room and none, --wait, signed out, no program`, async () => {
  const r = repo()
  const out: Record<string, unknown> = {}
  const said = async (name: string, s: State, g: Partial<Guard> = {}, waitMs?: number): Promise<void> => {
    const told: string[] = []
    const c = await preflight({ script: fixture('labels.js'), args: r.args, seatMap: map, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: [...BOTH], ...(waitMs === undefined ? {} : { waitMs }) }, guard(dataOf(s), {
      now: () => NOW, codexLimits: () => s.figures, signIn: asks(s.signed), onSignIn: (v, state) => void told.push(`${v}: ${state}`),
      ping: async (state) => {
        told.push(`pinged, ${state}`)
        return { ok: false, limits: null, ms: 1, costUsd: null, error: 'a test' }
      }, ...g,
    }))
    const { reasons, notes, roomRefused, fallback, sameVendor } = c
    out[name] = scrubbed({ reasons, notes, told, roomRefused, fallback, sameVendor, seatMap: JSON.stringify(c.seatMap), codex: JSON.stringify(c.codex), claude: JSON.stringify(c.claude) }, { [r.dir]: '<repo>' })
  }
  await still(async () => {
    for (const state of ['room', 'five-hour over its limit', 'old figures', 'no figures', 'weekly only'] as const) await said(state, STATES[state])
    await said('five-hour over its limit, --wait', STATES['five-hour over its limit'], {}, 5 * HOUR)
    await said('weekly over its limit, --wait, too far', STATES['weekly over its limit'], {}, 5 * HOUR)
    if (who !== 'claude' && who !== 'codex') return
    for (const state of ['signed out', 'sign-in not known', 'sign-in timed out', 'a token set for the user'] as const) await said(state, STATES[state])
    await said('no program', STATES.room, { cli: () => null })
  })
  holds('preflight', out, who)
})

// ---------- a run at a vendor's window, and at its usage wall ----------
// `figures`: what each look at Codex's windows finds, the last one from then on. `live`: what the read after
// a Codex call finds. `ticks`: a second goes by at every look at the clock, not only at Codex's windows.
// `gap`: a minute goes by in each Claude call, so the check before the run is no longer fresh after it.
type Run = { map?: SeatMap; labels?: string[]; claude?: (nth: number, data: string) => FakeReply; codex?: (nth: number) => FakeReply; figures?: Limits[]; kept?: Limits; live?: Limits | null; ticks?: boolean; gap?: boolean; own?: Partial<RunSpec> }
const ON_CODEX: SeatMap = { default: { seat: 'claude' }, rules: { 'r*': { seat: 'codex', model: 'gpt-x', effort: 'high' } } }
const FALLS: SeatMap = { ...ON_CODEX, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }
const NEAR = seen([five(95), week(20)])
const FAR = seen([five(10), week(95)])
// Full, with a reset a moment after a test's clock comes to look at it.
const soon = (resetIn: number): Limits => seen([five(100, resetIn), week(20)])
const WORDS: FakeReply = { fail: "codex failed: You've hit your usage limit.", failure: 'exit' }
const wall = (until: number | null): FakeReply => ({ fail: 'refused', failure: 'exit', wall: { until } })
const once = (first: FakeReply) => (nth: number): FakeReply => (nth === 1 ? first : { output: 'ok' })
const changed = (label: string, rule: SeatRule): SeatMap => ({ ...FALLS, calls: { [keyOf('labels', label, `say ${label}`, 0)]: rule } })

const RUNS: Record<string, Run> = {
  'a call on each, with all that each says of itself': {
    claude: () => ({ output: 'ok', limits: seen([five(11), week(20)], 0), denials: 2, context: { peak: 170, window: 200 } }), codex: () => ({ output: 'ok', denials: 2, context: { peak: 170, window: 200 } }), live: seen([five(14), week(21)]),
  },
  'codex names its windows itself': { codex: () => ({ output: 'ok', limits: { ...seen([five(14), week(21)], -60_000), source: 'call' } }), live: null },
  'codex waits at its window': { gap: true, figures: [FREE, NEAR, NEAR, FREE] },
  'codex at a window too far, with a fallback': { gap: true, map: FALLS, figures: [FREE, FAR] },
  'codex at a window too far, with none': { gap: true, figures: [FREE, FAR] },
  'claude waits at its window': { labels: ['a'], ticks: true, claude: () => ({ output: 'ok', limits: seen([five(95, 30_000), week(20)], 0) }) },
  'claude at a window too far': { claude: () => ({ output: 'ok', limits: seen([five(11), week(95)], 0) }) },
  'codex at its wall, with a fallback': { map: FALLS, codex: once(WORDS) },
  'codex at its wall, with none': { codex: once(WORDS), figures: [FREE, soon(2200), FREE] },
  'codex at its wall each time': { codex: () => WORDS, figures: [FREE, soon(2200), soon(3200), FREE], own: { holdMaxMs: 60_000 } },
  'claude at its wall': { labels: ['a'], claude: once(wall(NOW + 1100)) },
  'claude at its wall, with a fallback': { map: { default: { seat: 'claude' }, claude: { fallback: { seat: 'codex', model: 'gpt-x', effort: 'high' } } }, claude: once(wall(null)) },
  'claude at its wall, its reset passed': { labels: ['a'], claude: once(wall(NOW - 1000)) },
  'claude at its wall, no reset known': { labels: ['a'], claude: once(wall(null)) },
  'claude in the words of codex': { labels: ['a'], claude: once(WORDS) },
  'codex with the wall of claude': { labels: ['r1'], codex: once(wall(NOW + 1100)) },
  'the changed call, codex at its wall': { map: changed('r1', { seat: 'codex', model: 'gpt-x' }), codex: () => WORDS, own: { holdMaxMs: 1000 } },
  'the changed call, claude at its wall': { map: changed('a', { seat: 'claude', model: 'opus' }), claude: () => wall(null) },
  'the changed call, codex at a window too far': { gap: true, map: changed('r1', { seat: 'codex', model: 'gpt-x' }), figures: [FREE, FAR] },
  'a launch with no room on either': { figures: [FAR], kept: FAR },
}

// What a run says, what it sends each seat, writes in its journal and signals, but for what is of this
// machine and this moment.
async function ran(s: Run): Promise<unknown> {
  const r = repo()
  if (s.kept) keepClaudeLimits(r.data, s.kept)
  const said: string[] = []
  const figures = [...(s.figures ?? [FREE])]
  const dir = path.join(r.dir, 'sandbox', 'engine', 'en_v')
  let clock = NOW
  const seats = { claude: fakeSeat('claude', (_q, nth) => {
    if (s.gap) clock += 60_000
    return s.claude?.(nth, r.data) ?? { output: 'ok' }
  }), codex: fakeSeat('codex', (_q, nth) => s.codex?.(nth) ?? { output: 'ok' }) }
  const later = (l: Limits): Limits => ({ ...l, at: (clock += 1000), source: 'live' })
  const end = await run({
    runId: 'en_v', script: fixture('labels.js'), args: { ...r.args, labels: s.labels ?? ['a', 'r1'] }, argsFile: null, seats, seatMap: s.map ?? ON_CODEX, cap: 9, runDir: dir, cwd: r.dir,
    extraDirs: [], timeoutMs: 5000, say: (l) => said.push(l), lookMs: 5, holdSpareMs: 20,
    guard: guard(r.data, {
      now: () => (s.ticks ? (clock += 1000) : clock),
      codexLimits: () => later((figures.length > 1 ? figures.shift() : figures[0]) as Limits),
      ...(s.live === undefined ? {} : { codexLive: async () => (s.live ? later(s.live) : null) }),
    }), ...s.own,
  })
  const names = { [dir]: '<run>', [r.dir]: '<repo>', [r.data]: '<data>', [r.head]: '<head>', [path.dirname(fixture('labels.js'))]: '<fixtures>' }
  const LEFT_OUT = ['t', 'pid', 'ms', 'startedAt', 'scriptHash', 'args', 'version', 'project']
  const clean = <T>(v: T): T => scrubbed(JSON.parse(JSON.stringify(v, (k, x: unknown) => (LEFT_OUT.includes(k) || (k === 'at' && typeof x === 'string' && x.includes('T')) ? `<${k}>` : typeof x === 'string' ? x.replace(/\b\d+(\.\d+)?s\b/g, '<n>s') : x))) as T, names)
  const feedback = path.join(r.data, 'feedback')
  const signals = fs.existsSync(feedback) ? fs.readdirSync(feedback, { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl')).flatMap((f) => fs.readFileSync(path.join(feedback, f), 'utf8').split('\n').filter(Boolean)) : []
  return {
    end: clean(end), said: clean(said),
    sent: Object.fromEntries(Object.entries(seats).map(([k, v]) => [k, v.calls.map((c) => `${c.label}: ${c.model ?? 'no model'}, ${c.effort ?? 'no effort'}`)])),
    journal: readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8')).map((l) => JSON.stringify(clean(l))), signals: signals.map((l) => JSON.stringify(clean(JSON.parse(l)))),
  }
}

for (const [name, s] of Object.entries(RUNS)) test(`what a run says, sends, writes and signals: ${name}`, async () => holds('runs', await ran(s), name))

// ---------- rules of a row that the files above do not hold ----------
const ALL_CLAUDE: SeatMap = { default: { seat: 'claude' } }

test('a fallback named under claude is gone by at its usage wall, as one under codex is', async () => {
  const map: SeatMap = { ...ALL_CLAUDE, claude: { fallback: { seat: 'codex', model: 'gpt-x' } } }
  const { sent } = (await ran({ labels: ['a'], map, claude: once(wall(null)) })) as { sent: Record<Who, string[]> }
  assert.deepEqual([sent.claude.length, sent.codex.length], [1, 2])
})

test("each Claude call goes by the kept file, which another run may have made newer since the call before", async () => {
  const { sent } = (await ran({
    labels: ['a', 'b'], map: ALL_CLAUDE, kept: seen([five(10), week(20)], 1000),
    claude: (nth, data) => {
      if (nth === 1) keepClaudeLimits(data, seen([five(10), week(95)], 0))
      return { output: 'ok' }
    },
  })) as { sent: Record<Who, string[]> }
  assert.deepEqual(sent.claude, ['a: opus, high'])
})

test("Codex's account is not read after a Claude call that named no windows", async () => {
  const { journal } = (await ran({ labels: ['a'], map: ALL_CLAUDE, live: seen([five(14), week(21)]) })) as { journal: string[] }
  const ends = journal.map((l) => JSON.parse(l) as { type: string; limits?: unknown }).filter((l) => l.type === 'agent_end')
  assert.deepEqual(ends.map((l) => l.limits), [undefined, undefined])
})

test('a Claude call that named no model is branched with none', async () => {
  const r = repo()
  const dir = path.join(r.dir, 'sandbox', 'engine', 'en_nomodel')
  // labels.js names a model on every call that has a label, and one with none cannot be branched at.
  const script = path.join(tmp('engine-script-'), 'nomodel.js')
  fs.writeFileSync(script, "export const meta = {\n  name: 'nomodel',\n}\nreturn await agent('say a', { label: 'a' })\n")
  const end = await run({ runId: 'en_nomodel', script, args: {}, argsFile: null, seats: { claude: fakeSeat('claude', () => ({ output: 'ok' })) }, seatMap: {}, cap: 9, runDir: dir, cwd: r.dir, extraDirs: [], timeoutMs: 5000, say: () => {}, keep: true, guard: guard(r.data) })
  assert.equal(end.how, 'returned')
  const said: string[] = []
  const mine: Partial<typeof seams> = { seats: { claude: fakeSeat('claude', () => ({ output: 'ok' })) }, cli: (seat) => `/bin/${seat}`, signIn: signedIn, codexLimits: () => null, say: (l) => said.push(l), err: (l) => said.push(`err: ${l}`) }
  const was = process.env.CENTIMANUS_DATA
  process.env.CENTIMANUS_DATA = r.data
  Object.assign(seams, mine)
  try {
    assert.equal(await branchCommand(['en_nomodel', '--at', '1', '--effort', 'low', '--cap', '1']), 0, said.join('\n'))
  } finally {
    if (was === undefined) delete process.env.CENTIMANUS_DATA
    else process.env.CENTIMANUS_DATA = was
    for (const k of Object.keys(mine) as Array<keyof typeof seams>) delete seams[k]
  }
  assert.match(said.join('\n'), /nothing has been made or paid for/)
})

// ---------- the whole command, over the real seats ----------
// Everything between the command line and the program of each vendor, a stand-in here: what is said on the
// way, and every program that is started, the small call for Claude's figures and the seats' own.
// `refuses`: every call to that vendor is refused for usage, as its program says it.
const REFUSES = {
  claude: [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }, { type: 'result', is_error: true, result: 'refused' }],
  codex: [{ type: 'turn.failed', error: { message: "You've hit your usage limit." } }],
}
const COMMANDS: Record<string, { flags: string[]; full?: boolean; refuses?: Who }> = {
  'claude, writable': { flags: ['--on', 'claude'] }, 'claude, the web': { flags: ['--on', 'claude', '--web'] },
  'codex, writable': { flags: ['--on', 'codex'] }, 'codex, the web': { flags: ['--on', 'codex', '--web'] },
  'codex, read-only, no room and a fallback': { flags: ['--on', 'codex', '--read-only', '--fallback'], full: true },
  'claude, writable, refused and a fallback': { flags: ['--on', 'claude', '--fallback'], refuses: 'claude' }, 'codex, writable, refused and a fallback': { flags: ['--on', 'codex', '--fallback'], refuses: 'codex' },
  'codex, no room, looked at': { flags: ['--on', 'codex', '--show'], full: true }, 'claude, looked at': { flags: ['--on', 'claude', '--show'] },
}
for (const [name, c] of Object.entries(COMMANDS)) test(`a whole brief, from its command to each program: ${name}`, async () => {
  const r = repo()
  const said: string[] = []
  const programs: string[] = []
  const proc: typeof runProcess = async (bin, args, p) => {
    programs.push(`${bin} ${args.join(' ')}`)
    p.onStart?.(1)
    if (c.refuses && bin === `/bin/${c.refuses}`) return { code: 1, stdout: REFUSES[c.refuses].map((e) => `${JSON.stringify(e)}\n`).join(''), stderr: '', timedOut: false, started: true, ms: 1 }
    const last = args.indexOf('-o')
    if (last > 0) fs.writeFileSync(args[last + 1] as string, 'done')
    const events = last > 0 ? [{ type: 'thread.started', thread_id: 't' }, { type: 'turn.completed', usage: { input_tokens: 5, cached_input_tokens: 2, output_tokens: 1 } }] : [{ type: 'result', result: 'done', total_cost_usd: 0.5, usage: { input_tokens: 3, output_tokens: 1 }, permission_denials: [] }]
    const stdout = events.map((e) => `${JSON.stringify(e)}\n`).join('')
    p.onStdout?.(stdout)
    return { code: 0, stdout, stderr: '', timedOut: false, started: true, ms: 1 }
  }
  const mine: Partial<typeof seams> = {
    proc, cli: (seat) => `/bin/${seat}`, signIn: signedIn, codexLimits: () => limits(Date.now(), c.full ? 95 : 10, 20), codexLive: async () => null,
    io: { readFile: () => 'the brief', readStdin: () => '' }, say: (l) => said.push(l), err: (l) => said.push(`err: ${l}`),
  }
  const was = process.env.CENTIMANUS_DATA
  process.env.CENTIMANUS_DATA = r.data
  Object.assign(seams, mine)
  try {
    const got = await withHome(async () => ({ exit: await briefCommand(['b.md', '--repo', r.dir, '--cap', '3', ...c.flags]), said: said.map((l) => (l.startsWith('{') ? JSON.parse(l) as unknown : l)), programs }))
    const names = { [r.dir]: '<repo>', [r.data]: '<data>', [r.head]: '<head>', [r.head.slice(0, 12)]: '<head>' }
    const text = JSON.stringify(scrubbed(got, names)).replace(new RegExp(SESSION, 'g'), '<session>').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<time>').replace(/en_[0-9a-z]{12,}/g, '<run id>').replace(/\b\d+(\.\d+)?s\b/g, '<n>s').replace(/[0-9a-f]{64}\.[0-9a-f]+/, '<digest>').replace(/"until":\d+/g, '"until":"<time>"')
    holds('commands', JSON.parse(text), name)
  } finally {
    if (was === undefined) delete process.env.CENTIMANUS_DATA
    else process.env.CENTIMANUS_DATA = was
    for (const k of Object.keys(mine) as Array<keyof typeof seams>) delete seams[k]
  }
})
