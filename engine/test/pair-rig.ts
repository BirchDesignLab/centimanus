// A whole pair on stand-ins for both vendors, in a throwaway repository: the seats write real files, and the
// engine runs real `node --test` on them. Nothing is paid for, and no vendor's program is started.
//
// The piece of work is a small one: `slug(text)` in src/slug.mjs, with two demands.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { resultsOf } from '../src/continue.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { seams } from '../src/main.ts'
import { PAIR_SCRIPT, pairArgs, pairSeatMap } from '../src/pair.ts'
import type { Answer, PairArgs } from '../src/pair.ts'
import { notAsLeft, pairSteps } from '../src/pairsteps.ts'
import type { StepsOptions } from '../src/pairsteps.ts'
import { run } from '../src/runtime.ts'
import type { Own, RunEnd, RunSpec } from '../src/runtime.ts'
import type { runProcess } from '../src/seats/proc.ts'
import type { Seat, SeatRequest } from '../src/seats/types.ts'
import type { Vendor } from '../src/seats/vendors.ts'
import type { Look } from '../src/show.ts'
import { guard, limits, sh, tmp } from './helpers.ts'

// Node would take a test run inside this one for a part of it.
delete process.env.NODE_TEST_CONTEXT
delete process.env.NODE_OPTIONS

export const CONTRACT = '# Slugs\n\n`slug(text)` in `src/slug.mjs` joins the words of a text with a dash, in small letters: `Hello World` gives `hello-world`.\nAn empty text is refused with an error.\n'
export const CHECK = 'node --test --test-reporter=junit {files}'
export const BUILD = 'node --check src/slug.mjs'
const LONG = 'This made-up project turns any title into the last part of an address.'

// ---------- the repository ----------
// It is in a folder of its own, so that the second one lies beside it there. `linked`: the step is worked in a
// worktree of it.
export type World = { dir: string; main: string; head: string; data: string }
export function world(linked = false, under = 'engine-pair-'): World {
  const main = path.join(tmp(under), 'slugs')
  fs.mkdirSync(main)
  sh(main, 'init', '-q', '-b', 'main', '.')
  for (const [k, v] of [['user.name', 'test'], ['user.email', 'test@example.invalid'], ['core.autocrlf', 'false']] as const) sh(main, 'config', k, v)
  fs.writeFileSync(path.join(main, '.gitignore'), 'sandbox/\n')
  fs.writeFileSync(path.join(main, 'README.md'), `# Slugs\n\n${LONG}\n`)
  sh(main, 'add', '.')
  sh(main, 'commit', '-q', '-m', 'init')
  const dir = linked ? path.join(path.dirname(main), 'the-step') : main
  if (linked) sh(main, 'worktree', 'add', '-q', '-b', 'step', dir)
  else sh(dir, 'checkout', '-q', '-b', 'step')
  return { dir, main, head: sh(dir, 'rev-parse', 'HEAD'), data: tmp('engine-data-') }
}

// ---------- what the seats do when all goes well ----------
const LINES = [
  { says: 'the words are joined with a dash in small letters', example: 'Hello World gives hello-world' },
  { says: 'an empty text is refused with an error', example: 'an empty text throws' },
]
export const READING = { lines: LINES, asks: [] as string[] }
export const SORTED = { demands: [{ says: 'words are joined with a dash, in small letters', from: ['C1', 'B1'] }, { says: 'an empty text is refused', from: ['C2', 'B2'] }], differ: [] as unknown[] }
export const TEST = 'test/slug.pair.test.mjs'
export const checksText = (more = ''): string => `import test from 'node:test'
import assert from 'node:assert/strict'
const load = async () => (await import('../src/slug.mjs').catch(() => ({}))).slug ?? (() => 'nothing')
const tried = async (text) => {
  const slug = await load()
  try {
    return slug(text)
  } catch {
    return 'an error'
  }
}
test('D1.1 words are joined', async () => {
  const joinedWithADash = await tried('Hello World')
  assert.equal(joinedWithADash, 'hello-world', \`D1.1: "Hello World" gives hello-world; got "\${joinedWithADash}"\`)
})
test('D2.1 an empty text is refused', async () => {
  const whatCameOfAnEmptyText = await tried('')
  assert.equal(whatCameOfAnEmptyText, 'an error', \`D2.1: an empty text is refused; got "\${whatCameOfAnEmptyText}"\`)
})
${more}`
export const CHECKS = { checks: [{ id: 'D1.1', file: TEST }, { id: 'D2.1', file: TEST }], cannotRunYet: [] as unknown[], asks: [] as string[] }
export const GOOD = "export function slug(text) {\n  if (text === '') throw new Error('empty')\n  return text.toLowerCase().split(' ').join('-')\n}\n"
export const WORK = { message: 'feat: slugs\n\nAs the contract asks.\n', left: '', asks: [] as string[] }
export const FAULTS = {
  faults: [
    { demand: 'D1', file: 'src/slug.mjs', find: "join('-')", replace: "join('_')", breaks: 'Hello World gives hello_world' },
    { demand: 'D2', file: 'src/slug.mjs', find: "if (text === '') throw", replace: "if (text === ' ') throw", breaks: 'an empty text gives an empty slug' },
  ],
}

export const put = (dir: string, name: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
  fs.writeFileSync(path.join(dir, name), text)
}
// `events`: lines that the vendor's program prints. What a tool gave back is what the search goes by.
export type Act = { output?: unknown; fail?: string; events?: unknown[]; never?: true }
export type Play = (req: SeatRequest, nth: number) => Act
export const opened = (text: string): unknown => ({ type: 'item.completed', item: { type: 'command_execution', aggregated_output: text } })
export const builds = (text = GOOD, more: Partial<typeof WORK> = {}): Play => (req) => {
  put(req.cwd, 'src/slug.mjs', text)
  return { output: { ...WORK, ...more }, events: [opened(`# Slugs\n${LONG}`)] }
}
export const writes = (text = checksText(), more: Partial<typeof CHECKS> = {}): Play => (req) => {
  put(req.cwd, TEST, text)
  return { output: { ...CHECKS, ...more } }
}
const WELL: Record<string, Play> = {
  'reading-check': () => ({ output: READING }), 'reading-build': () => ({ output: READING }), compare: () => ({ output: SORTED }),
  checks: writes(), implementer: builds(), faults: () => ({ output: FAULTS }),
}

export type Asked = SeatRequest & { vendor: string }
// Both vendors' seats, which do what `plays` says for a label, else for what it begins with, else what goes well.
export function players(plays: Record<string, Play> = {}): { seats: Record<string, Seat>; calls: Asked[] } {
  const calls: Asked[] = []
  const seat = (name: string): Seat => ({
    name,
    async run(req) {
      calls.push({ ...req, vendor: name })
      const all: Record<string, Play | undefined> = { ...WELL, ...plays }
      const play = all[req.label] ?? all[req.label.replace(/-r?\d+$/, '')]
      if (!play) throw new Error(`nobody says what "${req.label}" does`)
      const act = play(req, calls.filter((c) => c.label === req.label).length)
      req.onStart?.(1000 + calls.length)
      fs.mkdirSync(req.outDir, { recursive: true })
      fs.writeFileSync(path.join(req.outDir, 'events.jsonl'), (act.events ?? []).map((e) => `${JSON.stringify(e)}\n`).join(''))
      const base = { session: null, usage: { input: 1, cacheWrite: 0, cacheRead: 0, output: 1 }, costUsd: null, ms: 1, denials: 0, started: true }
      if (act.never) {
        await new Promise((done) => req.signal?.addEventListener('abort', done, { once: true }))
        return { ok: false, output: null, ...base, failure: 'ended', error: 'ended by the engine' }
      }
      return act.fail ? { ok: false, output: null, ...base, failure: 'exit', error: act.fail } : { ok: true, output: act.output, ...base }
    },
  })
  return { seats: { claude: seat('claude'), codex: seat('codex') }, calls }
}

// ---------- a run of it ----------
export type Ran = { end: RunEnd; result: Record<string, unknown>; lines: Line[]; of: (type: string, name?: string) => Line[]; calls: Asked[]; runDir: string; runId: string; args: PairArgs; logs: string; w: World }
let made = 0
export async function pair(o: { w?: World; plays?: Record<string, Play>; builds?: Vendor; build?: string; check?: string; answers?: Answer[]; after?: Ran; over?: Partial<RunSpec>; own?: (own: Own) => Own; each?: (lines: Line[]) => void; proc?: StepsOptions['proc'] } = {}): Promise<Ran> {
  const w = o.w ?? o.after?.w ?? world()
  const runId = `en_pair0000${String(++made).padStart(8, '0')}` // in the form of a real one, by which the conductor knows it
  const runDir = path.join(w.dir, 'sandbox', 'engine', runId)
  const args: PairArgs = { ...(o.after?.args ?? pairArgs({ text: CONTRACT, name: 'Slugs', repo: w.dir, check: o.check ?? CHECK, build: o.build ?? BUILD, checkMin: 1, builds: o.builds ?? 'claude' })), ...(o.answers ? { answers: o.answers } : {}) }
  const { seats, calls } = players(o.plays)
  // `each`: told of the journal as it is, again and again while the run goes.
  const file = path.join(runDir, JOURNAL_FILE)
  const watch = o.each && setInterval(() => fs.existsSync(file) && o.each?.(readJournal(fs.readFileSync(file, 'utf8'))), 50)
  const steps = pairSteps({ args, cwd: w.dir, runDir, runId, data: w.data, ...(o.proc ? { proc: o.proc } : {}) })
  // `own`: something of it otherwise.
  const end = await run({
    runId, script: PAIR_SCRIPT, args, argsFile: null, seats, seatMap: pairSeatMap(args.builds), cap: 20, runDir, cwd: w.dir, extraDirs: [], timeoutMs: 60_000, say: () => {},
    guard: guard(w.data, { codexLimits: () => limits(Date.now(), 10, 10) }), own: o.own?.(steps) ?? steps,
    ...(o.after ? { follows: o.after.runId, replay: resultsOf(o.after.lines).results } : {}), ...o.over,
  }).finally(() => clearInterval(watch))
  const lines = readJournal(fs.readFileSync(file, 'utf8'))
  const of = (type: string, name?: string): Line[] => lines.filter((l) => l.type === type && (name === undefined || l.name === name || l.label === name))
  return { end, result: (end.how === 'returned' ? end.result : {}) as Record<string, unknown>, lines, of, calls, runDir, runId, args, logs: of('log').map((l) => String(l.message)).join('\n'), w }
}
// Why a run is not gone on from as things are now, and '' where it is.
export const notLeft = (r: Ran, args = r.args, seatMap: unknown = pairSeatMap(r.args.builds)): string => notAsLeft({ args, seatMap, cwd: r.w.dir, runId: r.runId, runDir: r.runDir, data: r.w.data }).join()
const clean = (dir: string): string => sh(dir, 'status', '--porcelain')
// Both folders are as git knows them.
export const keptClean = (r: Ran): void => assert.deepEqual([clean(r.w.dir), fs.existsSync(r.args.folder) ? clean(r.args.folder) : ''], ['', ''])
export const headIn = (dir: string): string => sh(dir, 'rev-parse', 'HEAD')
export const labels = (r: Ran): string[] => r.calls.map((c) => c.label)
type Put = { word: string; why: string }
// What each fault came to, and the faults that are named in the place of those that go well.
export const plants = (r: Ran): string[] => r.lines.filter((l) => l.type === 'step_end' && String(l.name).startsWith('plant ')).map((l) => `${String(l.name)}: ${(l.output as Put).word}: ${(l.output as Put).why}`)
export const faults = (...list: Array<Partial<(typeof FAULTS)['faults'][number]>>) => ({ faults: () => ({ output: { faults: list.map((f, i) => ({ ...FAULTS.faults[i], ...f })) } }) })

// ---------- the same by the commands ----------
// A person at a terminal: the contract in a file, and stand-ins in the place of what the command finds on this
// machine. `plays` may be changed between two commands.
export function desk(o: { w?: World; plays?: Record<string, Play> } = {}) {
  const w = o.w ?? world()
  const contract = path.join(tmp('engine-contract-'), 'contract.md')
  fs.writeFileSync(contract, CONTRACT)
  const plays: Record<string, Play> = { ...o.plays }
  const { seats, calls } = players(plays)
  const [out, err]: [string[], string[]] = [[], []]
  process.env.CENTIMANUS_DATA = w.data
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  const proc: typeof runProcess = async (_bin, args) => ({ started: true, timedOut: false, ms: 1, code: 0, stdout: args[0] === 'auth' ? '{"loggedIn":true}' : '{"type":"result","is_error":false,"result":"ok"}\n', stderr: args[0] === 'login' ? 'Logged in using ChatGPT\n' : '' })
  Object.assign(seams, {
    seats, proc, signIn: { env: {}, proc, platform: 'linux' }, cli: (seat: string) => `/bin/${seat}`, codexLimits: () => limits(Date.now(), 10, 10), codexLive: async () => null,
    say: (l: string) => out.push(l), err: (l: string) => err.push(l),
  })
  const look = async (command: (argv: string[]) => Promise<number>, argv: string[]): Promise<Look> => {
    out.length = 0
    assert.equal(await command([...argv, '--show']), 0, err.join('\n'))
    return JSON.parse(out.join('\n')) as Look
  }
  return { w, contract, plays, calls, out, err, look, argv: (...more: string[]): string[] => [contract, '--repo', w.dir, '--check', CHECK, '--build', BUILD, '--cap', '9', ...more] }
}
