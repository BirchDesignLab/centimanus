// A command of the project is run by the engine itself, its report is read, and each check gets a word. The
// person names the command, and it runs on code that seats wrote, with the person's rights and no sandbox:
// whoever calls this has their yes for that very command.
//
// The word is never better than what was shown. A pass needs a test of its own in the report, out of its own
// file where the report tells it, an exit code that agrees, and files that are the same after the run as
// before. What the code under test does to the report itself is not seen: it can run in the same process.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { NotAReport, readJunit } from './junit.ts'
import type { Entry } from './junit.ts'
import { runProcess, seatEnv } from './seats/proc.ts'
import type { ProcOptions } from './seats/proc.ts'

export const MOST_OUTPUT = 8 * 1024 * 1024
const LONGEST_SAID = 500
const windows = process.platform === 'win32'

// ---------- what a command may be ----------
// Only letters, digits and `. _ - /`: such a name means the same to every shell, and is no option.
export const plainName = (name: string): boolean => /^[A-Za-z0-9._/-]+$/.test(name) && !/(?:^|\/)-/.test(name)

// Why the engine cannot run this command, for the person who typed it. Null when it can.
export function commandProblem(command: string, kind: 'check' | 'build', onWindows = windows): string | null {
  const times = (what: string): number => command.split(what).length - 1
  if (!command.trim()) return 'it is empty'
  if (/[\r\n\0]/.test(command)) return 'it is more than one line'
  if (kind === 'build' && times('{files}') + times('{report}')) return '{files} and {report} are for --check alone'
  if (kind === 'check' && times('{files}') !== 1) return "it must hold {files} once: the engine puts the checks' files there"
  if (times('{report}') > 1) return "it may hold {report} once: the engine puts the report's path there"
  for (const what of ['{files}', '{report}']) {
    const before = command.slice(0, Math.max(0, command.indexOf(what)))
    if (['"', "'"].some((q) => before.split(q).length % 2 === 0)) return `${what} stands in quotes: leave them out, the engine puts them where they are needed`
  }
  // See `shell`: it would reach the program as it is.
  if (onWindows && /%[^%\s]+%/.test(command)) return 'it has a variable between percent signs, which is not filled in here: write what it stands for'
  return null
}

// ---------- its environment ----------
// A name looks like a key or a token when one of these is in it, or when one of its words is one of those below.
const SECRET = /TOKEN|SECRET|PASSW|PASSPHRASE|CREDENTIAL|COOKIE|BEARER|CONNECTION_?STRING|[^A-Z0-9]PWD$/
const SECRET_WORD = /^(?:.*KEYS?|PASS|PAT|PW|AUTH|JWT)$/
export function looksSecret(name: string): boolean {
  const up = name.toUpperCase()
  return SECRET.test(up) || up.split(/[^A-Z0-9]+/).some((w) => SECRET_WORD.test(w))
}

// An address with a password in it, under whatever name: `postgres://me:word@host`.
const holdsPassword = (value: string | undefined): boolean => /:\/\/[^\s/:@]*:[^\s/@]+@/.test(value ?? '')

// A seat's environment without what looks like a key or a token. `taken`: the names of all that was taken
// out, what a seat does not get either included. The value of a name that looks like one is never read.
export function commandEnv(from: NodeJS.ProcessEnv = process.env): { env: NodeJS.ProcessEnv; taken: string[] } {
  const names = Object.keys(from)
  const env = seatEnv([], Object.fromEntries(names.filter((k) => !looksSecret(k) && !holdsPassword(from[k])).map((k) => [k, from[k]])))
  return { env, taken: names.filter((k) => !Object.hasOwn(env, k)).sort() }
}

// ---------- one command ----------
// `why`: null when it ended by itself, with `exit`; else what became of it. `unended`: the process that the
// engine could not end. `tail`: the end of what it printed, for the person alone: it can hold a check's words.
export type CommandRun = { exit: number | null; why: string | null; ms: number; unended: number | null; stdout: string; tail: string }
export type CommandOptions = {
  cwd: string
  timeoutMs: number
  from?: NodeJS.ProcessEnv
  signal?: AbortSignal
  onStart?: (pid: number) => void
  onUnended?: () => void // told at once, before anything else can go wrong
  // For tests: how it is ended, when it is past its time, and how much it may print.
  proc?: Pick<ProcOptions, 'kill' | 'endWaitMs' | 'overdue' | 'maxOutput'>
}

// Text of somebody else's, for a terminal: no color, no control but a new line, and not all of it.
const bare = (text: string): string => text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replaceAll('\t', ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '').trim()
const clean = (text: string): string => bare(text).slice(0, LONGEST_SAID)

// Through the system's shell, since npm, npx and most tools are .cmd files. On Windows the line goes by a
// variable: as an argument its quotes would be escaped in a way that cmd.exe does not read.
function shell(line: string, env: NodeJS.ProcessEnv): { cmd: string; args: string[]; env: NodeJS.ProcessEnv } {
  if (!windows) return { cmd: '/bin/sh', args: ['-c', line], env }
  return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', '%CENTIMANUS_COMMAND%'], env: { ...env, CENTIMANUS_COMMAND: line } }
}

export async function runCommand(line: string, o: CommandOptions): Promise<CommandRun> {
  // cmd.exe takes no longer one, and says so with an exit code like any other.
  if (windows && line.length > 8000) return { exit: null, why: `it could not be started: the command is ${line.length} characters long, and Windows takes 8000`, ms: 0, unended: null, stdout: '', tail: '' }
  const { cmd, args, env } = shell(line, commandEnv(o.from).env)
  const maxOutput = o.proc?.maxOutput ?? MOST_OUTPUT
  const r = await runProcess(cmd, args, { cwd: o.cwd, env, input: '', timeoutMs: o.timeoutMs, ...(o.signal ? { signal: o.signal } : {}), ...(o.onStart ? { onStart: o.onStart } : {}), ...o.proc, maxOutput })
  if (r.unended) o.onUnended?.()
  const why = !r.started ? `it could not be started: ${clean(r.stderr)}`
    : r.tooMuch ? `it printed more than ${maxOutput} bytes and was ended`
    : r.aborted ? 'the engine was asked to end it'
    : r.timedOut ? `it was not over after ${o.timeoutMs / 1000} seconds and was ended`
    : r.code === null ? 'something else ended it'
    : null
  return {
    exit: r.code,
    why: r.unended ? `${why ?? 'it was ended'}, and process ${r.pid}, or something it started, would not go` : why,
    ms: r.ms,
    unended: r.unended ? (r.pid ?? 0) : null,
    stdout: r.stdout,
    tail: bare(r.stderr.trim() || r.stdout.trim()).slice(-LONGEST_SAID),
  }
}

// ---------- the tracked files ----------
// One digest over the commit and all that the index and the tracked files differ from it. Null when git cannot say.
export function trackedMark(cwd: string): string | null {
  const env = { ...process.env }
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[k]
  const hash = createHash('sha256')
  const diff = ['diff', '--binary', '--no-ext-diff', '--no-textconv', '--no-color']
  for (const args of [['rev-parse', 'HEAD'], [...diff, '--cached', 'HEAD'], [...diff, 'HEAD']]) {
    const got = spawnSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], { cwd, env, timeout: 60_000, maxBuffer: 256 * 1024 * 1024, windowsHide: true })
    if (got.error || got.status !== 0) return null
    hash.update(`${got.stdout.length}\n`).update(got.stdout)
  }
  return hash.digest('hex')
}

// ---------- the checks ----------
export type Check = { id: string; file: string } // D1.1, and its file from the folder it is run in, with `/`
export type Word = 'pass' | 'failed' | 'broke' | 'did not run' | 'not known'
// `said`: what its failure said, or why there is nothing. `file`: its own file, where the report says that the
// result is of it; null where the report does not tell.
export type Told = { id: string; word: Word; said: string | null; file: string | null }
// `unknown`: why every word is "not known"; null when they are the report's. `others`: failures in the report
// that are of no check, a file that could not be loaded for one.
export type Judged = { checks: Told[]; unknown: string | null; others: Array<{ name: string; said: string }>; exit: number | null; ms: number; unended: number | null; tail: string }
export type JudgeOptions = CommandOptions & {
  command: string
  checks: Check[]
  scratch: string // a folder of the engine's: a new one is made in it for the report
  // Asked right before the start and right after the end: what is not as it should be of the sealed files.
  held?: () => string | null
}

// The checks whose id a test's name begins with: `D1.1 an empty name`, `test_D1_1_empty`, and in vitest's
// `group > D1.1 an empty name` one of its parts. An id further on in a name is none.
export function idsIn(name: string): string[] {
  const ids = name.split(' > ').flatMap((part) => {
    const got = /^\s*(?:test[\s_-]*)?D(\d+)[._](\d+)(?![A-Za-z0-9]|\.\d)/i.exec(part)
    return got ? [`D${got[1]}.${got[2]}`] : []
  })
  return [...new Set(ids)]
}

// A file as the system names it, so that two names of one compare equal. Null when it is no file here. A
// path to another machine is not looked at: a report names it, and asking would go over the network.
function realFile(cwd: string, name: string): string | null {
  if (/^[\\/]{2}/.test(name) || name.length > 1000 || name.includes('\0')) return null
  try {
    const real = fs.realpathSync.native(path.resolve(cwd, name))
    if (!fs.statSync(real).isFile()) return null
    return windows ? real.toLowerCase() : real
  } catch {
    return null
  }
}

// The file a test is of, as far as the report tells: `file` (node), or a class name that is a path (vitest)
// or a module's (pytest: `tests.test_slug_pair.TestGroup`). `like`: a file with the ending to look for.
function fileOf(e: Entry, cwd: string, like: string): string | null {
  if (e.file !== null) return realFile(cwd, e.file)
  if (!e.classname) return null
  const parts = e.classname.split('.').slice(0, 50)
  const names = [e.classname, ...parts.map((_, i) => parts.slice(0, parts.length - i).join('/') + path.extname(like))]
  for (const name of names) {
    const found = realFile(cwd, name)
    if (found) return found
  }
  return null
}

const isRed = (e: Entry): boolean => !e.skipped && e.faults.length > 0
const saidOf = (e: Entry): string => clean(e.faults.map((f) => f.message ?? '').find((m) => m.trim()) ?? '') || 'it gave no message'

function wordOf(id: string, e: Entry): Word {
  if (e.skipped) return 'did not run'
  if (!e.faults.length) return 'pass'
  const own = new RegExp(`(?<![\\w.])${id.replace('.', '\\.')}:`)
  return e.faults.every((f) => !f.error && own.test(bare(f.message ?? '').split('\n', 1)[0] as string)) ? 'failed' : 'broke'
}

// What a report that could be read says of the checks, or why it says nothing.
function read(entries: Entry[], exit: number, o: { checks: Check[]; cwd: string }): { checks: Told[]; others: Judged['others'] } | string {
  const of = new Map<string, Entry>()
  const others: Judged['others'] = []
  for (const e of entries) {
    const ids = idsIn(e.name).filter((id) => o.checks.some((c) => c.id === id))
    if (ids.length > 1) return `one test in the report has the ids of ${ids.join(' and ')}`
    const id = ids[0]
    if (id === undefined) {
      if (isRed(e) && others.length < 10) others.push({ name: clean(e.name).slice(0, 200), said: saidOf(e) })
    } else if (of.has(id)) return `${id} is in the report twice`
    else of.set(id, e)
  }
  const checks: Told[] = []
  for (const { id, file } of o.checks) {
    const e = of.get(id)
    if (!e) {
      const group = entries.some((x) => x.suite !== null && idsIn(x.suite).includes(id))
      checks.push({ id, word: 'did not run', said: group ? 'its id is on a group of tests, not on one test' : 'the report has no test with its id', file: null })
      continue
    }
    const from = fileOf(e, o.cwd, file)
    if (from !== null && from !== realFile(o.cwd, file)) return `the report's result for ${id} is of another file than ${file}`
    const word = wordOf(id, e)
    checks.push({ id, word, said: word === 'pass' ? null : e.skipped ? 'it was skipped' : saidOf(e), file: from === null ? null : file })
  }
  const reds = entries.filter(isRed).length
  if (exit === 0 && reds) return `the command ended with 0, and its report has failures (${reds})`
  if (exit !== 0 && !reds) return `the command ended with ${exit}, and its report has no failure`
  if (exit !== 0 && checks.every((c) => c.word === 'pass')) return `the command ended with ${exit}, though every check passed: ${JSON.stringify(others[0]?.name)} failed beside them`
  return { checks, others }
}

// The report's text. Its folder was made for this run, so what is older was put there from elsewhere.
function reportText(file: string, since: number): string {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) throw new NotAReport('it was not written')
  if (!stat.isFile()) throw new NotAReport('what is in its place is not a file')
  if (stat.size > MOST_OUTPUT) throw new NotAReport(`it is over ${MOST_OUTPUT} bytes`)
  // Some file systems keep a time to two seconds.
  if (stat.mtimeMs < since - 2000) throw new NotAReport('it is older than this run')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file))
  } catch {
    throw new NotAReport('it is not UTF-8 text')
  }
}

/** Runs the checks' files by the person's command, once, and says what each check came to. */
export async function judge(o: JudgeOptions): Promise<Judged> {
  const problem = commandProblem(o.command, 'check')
  if (problem) throw new Error(`--check cannot be run: ${problem}`)
  const ids = o.checks.map((c) => c.id)
  if (!ids.length || new Set(ids).size !== ids.length || !ids.every((id) => /^D\d+\.\d+$/.test(id))) throw new Error(`these are not the ids of checks, each once: ${ids.join(', ')}`)
  const files = [...new Set(o.checks.map((c) => c.file))]
  const bad = files.find((f) => !plainName(f))
  if (bad !== undefined) throw new Error(`this name cannot be put into a command: ${JSON.stringify(bad)}`)

  const nothing = (why: string, ran?: CommandRun): Judged => ({
    checks: o.checks.map((c) => ({ id: c.id, word: 'not known', said: null, file: null })),
    unknown: why, others: [], exit: ran?.exit ?? null, ms: ran?.ms ?? 0, unended: ran?.unended ?? null, tail: ran?.tail ?? '',
  })
  let line = o.command.replace('{files}', () => files.join(' '))
  let report: string | null = null
  if (o.command.includes('{report}')) {
    const file = path.join(fs.mkdtempSync(path.join(o.scratch, 'judge-')), 'report.xml')
    const said = windows ? file.replaceAll('\\', '/') : file
    if (/["%$`\\\r\n]/.test(said)) return nothing(`it was not started: the report's place cannot be put into a command: ${said}`)
    line = line.replace('{report}', () => (/^[\w.:~/-]+$/.test(said) ? said : `"${said}"`))
    report = file
  }
  const before = trackedMark(o.cwd)
  if (before === null) return nothing('it was not started: git could not say what is in the folder')
  const early = o.held?.() ?? null
  if (early !== null) return nothing(`it was not started: ${early}`)

  const since = Date.now()
  const ran = await runCommand(line, o)
  // Said beside whatever else there is: the files have to be put right before they are used again.
  const late = o.held?.() ?? null
  const changed = trackedMark(o.cwd) !== before ? 'the run changed what git tracks' : late !== null ? `after the run ${late}` : null
  if (ran.why !== null || changed !== null) return nothing([ran.why, changed].filter((w) => w !== null).join('. Also: '), ran)
  try {
    const got = read(readJunit(report === null ? ran.stdout : reportText(report, since), report === null), ran.exit as number, o)
    if (typeof got === 'string') return nothing(got, ran)
    return { ...got, unknown: null, exit: ran.exit, ms: ran.ms, unended: null, tail: ran.tail }
  } catch (e) {
    if (e instanceof NotAReport) return nothing(`there is no report to go by: ${e.message}`, ran)
    throw e
  }
}
