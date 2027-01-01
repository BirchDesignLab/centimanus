// A pair (#13): both vendors read one contract, one writes checks while nothing is built, the other builds in a
// folder of its own, and the engine runs the checks on it and puts faults in to see whether they are caught. Here
// is what a pair is launched with and the rules that are arithmetic. What is done to a folder is in pairsteps.ts,
// the account of it in pairaccount.ts, and the order and the prompts in workflows/pair.js.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { nameOf } from './brief.ts'
import type { BriefIO } from './brief.ts'
import { namedLinks } from './bring.ts'
import { commandEnv, commandProblem } from './judge.ts'
import type { Told } from './judge.ts'
import { git, realOf } from './paths.ts'
import type { LineRan } from './ran.ts'
import type { SeatMap, SeatRule } from './runtime.ts'
import { noGate, takeGate, wholeGate } from './show.ts'
import type { Gate } from './show.ts'
import type { ModelTier } from './seats/tiers.ts'
import { DEFAULT_VENDOR, VENDORS, VENDOR_NAMES, isVendor } from './seats/vendors.ts'
import type { Vendor } from './seats/vendors.ts'
import { FLAGS_ALONE } from './wave.ts'

export const PAIR_SCRIPT = path.join(import.meta.dirname, '..', 'workflows', 'pair.js')
export function isPairScript(script: string): boolean {
  const norm = (p: string): string => (process.platform === 'win32' ? realOf(p).toLowerCase() : realOf(p))
  return norm(script) === norm(PAIR_SCRIPT)
}

// ---------- the command line ----------
export const PAIR_USAGE = 'usage: npm run engine -- pair <contract.md | -> --repo <dir> --check <command> --build <command | none> --cap <n> [--builds claude|codex] [--check-min <n>] [--name <text>] [--show | --expect <digest>] [--run-id-file <file>] [run\'s options]'

// The paid calls of one that goes well, and the most without an answer of the person's: two readings and the
// comparing, the checks and one repair, the build and two rounds of fixing, the faults.
export const callsOf = (build: string): { usual: number; most: number } => (build === 'none' ? { usual: 5, most: 8 } : { usual: 6, most: 9 })
export const FEWEST = 6
export const MOST_DEMANDS = 12
const MOST_MIN = 30
// How often each command runs at most in a pair of so many demands that nobody has to answer: the checks twice on what
// is there first, both on the build and its two rounds of fixing, before the faults, with each, and after them, and
// once more where a commit hook rewrote the checks.
export function runsOf(demands: number, build: string): { check: number; build: number } {
  const both = 3 + 1 + (build === 'none' ? 0 : demands + 2)
  return { check: 2 + both, build: build === 'none' ? 0 : both }
}

export type PairOptions = { text: string; repo: string; check: string; build: string; cap: number; builds: Vendor; checkMin: number; name: string; file: string | null; gate: Gate; rest: string[] }

// The options no pair takes, and why: its launch, and one that goes on from it.
export const NOT_TAKEN: Record<string, string> = {
  '--then': 'a pair pushes nothing. Once it is done, "review --then pr" has its branch reviewed and opened',
  '--seats': 'who does what is fixed: one builds and the other checks. --builds says which',
  '--fallback': 'it would put one vendor on both sides, and then nobody checks apart from who builds',
  '--args': 'they are made from the flags',
  '--cwd': 'the folder is --repo',
  '--add-dir': 'no seat of a pair is told of another folder',
  '--run-dir': "the run's folder is the usual one",
}

export function parsePair(argv: string[], io: BriefIO): PairOptions {
  const o: { file?: string; repo?: string; check?: string; build?: string; cap?: string; builds?: string; checkMin?: string; name?: string } = {}
  const named: Record<string, keyof typeof o> = { '--repo': 'repo', '--check': 'check', '--build': 'build', '--cap': 'cap', '--builds': 'builds', '--check-min': 'checkMin', '--name': 'name' }
  const rest: string[] = []
  const gate = noGate()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const next = (): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    const key = Object.hasOwn(named, a) ? named[a] : undefined
    if (key) o[key] = next()
    else if (takeGate(gate, a, next)) continue
    else if (Object.hasOwn(NOT_TAKEN, a)) throw new Error(`${a} is not taken by a pair: ${NOT_TAKEN[a]}`)
    else if (a.startsWith('--')) {
      rest.push(a)
      if (!FLAGS_ALONE.has(a) && i + 1 < argv.length) rest.push(argv[++i] as string)
    } else if (a === '-' || !a.startsWith('-')) {
      if (o.file !== undefined) throw new Error(`unexpected argument ${a}: the contract is one file, or - for stdin`)
      o.file = a
    } else throw new Error(`unexpected argument ${a}`)
  }
  if (o.file === undefined) throw new Error(PAIR_USAGE)
  if (o.repo === undefined) throw new Error("--repo is needed: the checkout of the step's branch")
  if (o.check === undefined) throw new Error('--check is needed: the command that runs test files and writes a JUnit report, with {files} where the files go, for example "node --test --test-reporter=junit {files}"')
  if (o.build === undefined) throw new Error('--build is needed: the command that ends with 0 when what was built builds and loads. "none" where there is none, and then no fault can be counted as caught and the pair is never complete')
  for (const kind of ['check', 'build'] as const) {
    const problem = kind === 'build' && o.build === 'none' ? null : commandProblem(o[kind] as string, kind)
    if (problem) throw new Error(`--${kind} cannot be run: ${problem}`)
  }
  const whole = (v: string | undefined, dflt: number): number => (v === undefined ? dflt : v.trim() === '' ? Number.NaN : Number(v))
  if (o.cap === undefined) throw new Error('--cap is needed: the most paid attempts this run may make')
  const cap = whole(o.cap, 0)
  if (!Number.isInteger(cap) || cap < FEWEST) throw new Error(`--cap must be a whole number of ${FEWEST} or more, not "${o.cap}": a pair that goes well makes ${callsOf(o.build).usual} paid calls, and up to ${callsOf(o.build).most} without an answer of yours`)
  const checkMin = whole(o.checkMin, 5)
  if (!Number.isInteger(checkMin) || checkMin < 1 || checkMin > MOST_MIN) throw new Error(`--check-min must be a whole number of minutes from 1 to ${MOST_MIN}, not "${o.checkMin}"`)
  const builds = o.builds ?? DEFAULT_VENDOR
  if (!isVendor(builds)) throw new Error(`--builds must be ${VENDOR_NAMES.join(' or ')}, not "${builds}": the other one writes the checks`)
  if (o.name !== undefined && !o.name.trim()) throw new Error('--name is empty')
  const text = o.file === '-' ? io.readStdin() : io.readFile(o.file)
  if (!text.trim()) throw new Error(`the contract is empty: ${o.file === '-' ? 'nothing came on stdin' : o.file}`)
  return { text, repo: path.resolve(o.repo), check: o.check, build: o.build, cap, builds, checkMin, name: o.name?.trim() ?? nameOf(text), file: o.file === '-' ? null : path.resolve(o.file), gate: wholeGate(gate), rest }
}

// ---------- what its run is given ----------
// `folder`, `made`: the second folder and the branch in it. `file`: the contract's, for the review after it.
export type Answer = { at: string; text: string }
export type PairArgs = { contract: string; name: string; check: string; build: string; checkMin: number; builds: Vendor; folder: string; made: string; file?: string; answers?: Answer[] }
export const challenger = (builds: Vendor): Vendor => VENDOR_NAMES.find((v) => v !== builds) as Vendor

const there = (p: string): boolean => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined

const mainOf = (repo: string): string => realOf(/^worktree (.*)$/m.exec(git(repo, ['worktree', 'list', '--porcelain']).out)?.[1] ?? repo)

// Where a project keeps its packages. Git ignores them, so a new worktree has none.
const PACKAGES = ['node_modules', '.venv']
/** Those that one folder has and the other has not. */
export const packagesOnlyIn = (a: string, b: string): string[] => PACKAGES.filter((d) => there(path.join(a, d)) && !there(path.join(b, d)))
/** The files that say which packages there are. */
export const namesPackages = (file: string): boolean => /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|uv\.lock|Pipfile(?:\.lock)?)$/i.test(file)

// The second folder's place, beside the repository: the same for a look and for its start, since it is made from
// what the two are of. One whose folder or branch is there is passed over.
export function placeBeside(o: { repo: string; contract: string }): { folder: string; made: string } {
  const top = git(o.repo, ['rev-parse', '--show-toplevel'])
  if (!top.ok) throw new Error(`--repo is not a git checkout: ${o.repo}`)
  if (realOf(top.out) !== realOf(o.repo)) throw new Error(`--repo is not the top of its checkout: that is ${path.resolve(top.out)}`)
  const head = git(o.repo, ['rev-parse', 'HEAD'])
  if (!head.ok) throw new Error(`${o.repo} has no commit`)
  if (!git(o.repo, ['branch', '--show-current']).out) throw new Error(`no branch is checked out in ${o.repo}, and a pair commits on one`)
  const main = mainOf(o.repo)
  const beside = path.dirname(main)
  if (git(beside, ['rev-parse', '--git-dir']).ok) throw new Error(`a pair makes a second folder beside the repository, and ${beside} is itself inside one`)
  for (let n = 0; ; n++) {
    const id = createHash('sha256').update([realOf(o.repo), head.out, o.contract, String(n)].join('\u0000')).digest('hex').slice(0, 8)
    const [folder, made] = [path.join(beside, `${path.basename(main)}-build-${id}`), `centimanus/build-${id}`]
    if (!there(folder) && !git(o.repo, ['show-ref', '--verify', '--quiet', `refs/heads/${made}`]).ok) return { folder, made }
  }
}

export const pairArgs = (o: Pick<PairOptions, 'text' | 'name' | 'repo' | 'check' | 'build' | 'checkMin' | 'builds'> & { file?: string | null }): PairArgs => ({ contract: o.text, name: o.name, check: o.check, build: o.build, checkMin: o.checkMin, builds: o.builds, ...placeBeside({ repo: o.repo, contract: o.text }), ...(o.file ? { file: o.file } : {}) })

// Who does what. The two rows are the same jobs whichever vendor has them.
export const READS = ['reading-check', 'reading-build', 'compare', 'faults']
export const CHECKS_LABEL = /^checks/
/** Why nothing goes on from a run of a pair, by its journal: who writes its checks put one into git, or was not looked
 *  after once it had begun (pairsteps.ts). Null where that is not so. */
export function endedForGood(lines: Array<{ type: string; [k: string]: unknown }>): string | null {
  const said = lines.flatMap((l, at) => (l.output !== null && typeof l.output === 'object' && 'never' in l.output ? [{ at, never: l.output.never }] : []))
  const never = said.find((s) => typeof s.never === 'string')?.never
  if (never !== undefined) return String(never)
  const last = lines.findLastIndex((l) => l.type === 'agent_reserved' && CHECKS_LABEL.test(String(l.label)))
  return last < 0 || said.some((s) => s.at > last) ? null : 'who writes the checks may still have been at work as the run ended, so whether it put one into git, where who builds could find it, is not known. Nothing goes on from here: start a new pair'
}
export function pairSeatMap(builds: Vendor): SeatMap {
  const on = (v: Vendor, tier: ModelTier, effort: string): SeatRule => ({ seat: v, model: VENDORS[v].tiers[tier].model, effort })
  const other = challenger(builds)
  return {
    default: on(builds, 'build', 'high'),
    rules: {
      'reading-check': on(other, 'build', 'medium'), 'reading-build': on(builds, 'build', 'medium'), compare: on(builds, 'top', 'medium'),
      'checks*': on(other, 'top', 'high'), implementer: on(builds, 'build', 'high'), 'fixer*': on(builds, 'build', 'high'), faults: on(builds, 'build', 'high'),
    },
  }
}

// What a look and a start say of it, beside the seats. The names taken out are of this moment: they are not in the
// digest, since a start may have others. `repo`: the step's folder.
export function pairSays(a: PairArgs, goesOn: boolean, repo: string): string[] {
  const { usual, most } = callsOf(a.build)
  const none = a.build === 'none'
  const taken = commandEnv().taken
  const runs = runsOf(MOST_DEMANDS, a.build)
  const main = mainOf(repo)
  const linked = (d: string): boolean => there(path.join(main, d)) && namedLinks(main, []).some((n) => path.posix.join(n.replaceAll('\\', '/'), '.').replace(/\/$/, '') === d)
  const lacks = packagesOnlyIn(repo, a.folder).filter((d) => goesOn || (!linked(d) && !git(repo, ['ls-files', '--', d]).out))
  return [
    `The engine runs ${none ? 'this command' : 'these two commands'} itself, on your machine, with your rights and no sandbox, on code that the two seats wrote: --check: ${a.check}${none ? '' : ` ; --build: ${a.build}`}`,
    goesOn ? `Each run is ended after ${a.checkMin} minutes` : `At most ${runs.check} runs of the first${none ? '' : ` and ${runs.build} of the second`} without you, each ended after ${a.checkMin} minutes. Going on from a stop does again what was not known there, and an answer is one more round: both add to that`,
    `They get your environment without what looks like a key or a token and without the two vendors' own names${taken.length ? `: ${taken.join(', ')}` : ', of which there is none now'}. A secret under another name, or in a file, is not known for one: what else is in there they get`,
    ...(process.platform === 'win32' && `${a.check}${a.build}`.includes("'") ? ['There is a single quote in a command. On Windows they do not hold words together, and the program is given them as they are: use double quotes'] : []),
    `${VENDORS[a.builds].name} builds, in a second folder ${goesOn ? 'that is there' : 'that is made'} beside the repository: ${a.folder}, on branch ${a.made}. ${VENDORS[challenger(a.builds)].name} writes the checks. The folder and its branch are not removed`,
    ...(lacks.length ? [`${lacks.join(' and ')} ${lacks.length > 1 ? 'are' : 'is'} in ${repo} and ${goesOn ? 'not' : 'will not be'} in the second folder, so what needs ${lacks.length > 1 ? 'them' : 'it'} fails there. ${goesOn ? 'Link or install that there first' : 'Name that in worktree.symlinkDirectories in .claude/settings.json of the main checkout and it is linked, or install it there by hand when the pair stops for it'}`] : []),
    ...(goesOn ? [] : [`Usually ${usual} paid calls, at most ${most} without you. Each answer of yours at a stop can add one, inside the cap`]),
    'Nothing on this machine keeps who builds from reading the checks. They are written while nothing is built, none is ever in its folder while it works, and what its calls opened is looked through. The end says whether an access was seen, and no more than that',
    ...(none ? ['With --build none nothing shows that a fault builds, so none is asked for and the pair ends parked'] : []),
    'Of the runners only "node --test" was tried whole. pytest and vitest were not',
  ]
}

// ---------- two readings, laid together ----------
// The words of a model that has nothing to say.
export const saysNothing = (s: string): boolean => /^(?:none|nothing|no|n\/?a|[-\u2013\u2014]+)?[.!]?$/i.test(s.trim())
export type Reading = { lines: Array<{ says: string; example: string }>; asks: string[] }
export type Sorted = { demands: Array<{ says: string; from: string[] }>; differ: Array<{ question: string; from: string[] }> }
export type Line = { id: string; says: string; example: string }
export type Demand = { id: string; says: string; check: Line[]; build: Line[] }
// `left`: the demands that the person's answer left out.
export type Covered = { demands: Demand[]; questions: string[]; left: Demand[]; problem: string | null }

// Marks around a part of an example make it no other one. Quotes around a number, a word of code or nothing stay: "1" is not 1.
const unmarked = (s: string): string => s.replace(/`/g, '').replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/"([^"]*)"|(?<![\p{L}\p{N}])'([^']*)'(?![\p{L}\p{N}])/gu, (all: string, a?: string, b?: string) => (/^\s*(?:[\d.,+-]*|true|false|null|undefined)\s*$/i.test(a ?? b ?? '') ? all : (a ?? b ?? '')))
// An example's words, and '' where there is none, however that is said.
const words = (s: string): string => {
  const out = unmarked(s).toLowerCase().replace(/\s+/g, '')
  return saysNothing(out) || /^\(?(?:noexamples?|noneexamples?|notapplicable|notgiven|nonegiven)(?:(?:is|are|was|were)?(?:given|named|provided|there))?(?:(?:in|by)thecontract)?\)?\.?$/.test(out) ? '' : out
}
const sameExamples = (a: Line[], b: Line[]): boolean => {
  const [x, y] = [a, b].map((lines) => [...new Set(lines.map((l) => words(l.example)))].sort()) as [string[], string[]]
  return x.length === y.length && x.every((e, i) => e === y[i])
}

// The demands that an answer leaves out: a line of its own, `leave out D3, D5`.
export const leftOut = (answer: string): string[] => answer.split(/\r\n?|\n/).flatMap((l) => (/^\s*leave out((?:[\s,]|and|D\d+)+?)[\s.]*$/i.exec(l)?.[1] ?? '').toUpperCase().match(/D\d+/g) ?? [])

/** Arithmetic, and no opinion: each line of both readings is in a demand, and whatever only one of them has, or
 *  has otherwise, is a question. The comparing seat cannot leave a difference out. The engine gives the ids.
 *  `names`: who read which. */
export function cover(o: { check: Reading; build: Reading; sorted: Sorted; answers: string[]; names: { check: string; build: string } }): Covered {
  const numbered = (letter: string, r: Reading): Line[] => r.lines.map((l, i) => ({ id: `${letter}${i + 1}`, says: l.says, example: l.example }))
  const [check, build] = [numbered('C', o.check), numbered('B', o.build)]
  const used = new Set<string>()
  const all: Demand[] = []
  const questions: string[] = []
  // A line that is named again counts where it came first: two demands on one line would hide that it is one.
  const add = (says: string, ids: string[]): Demand => {
    const from = ids.filter((id) => !used.has(id))
    for (const id of from) used.add(id)
    const d = { id: `D${all.length + 1}`, says, check: check.filter((l) => from.includes(l.id)), build: build.filter((l) => from.includes(l.id)) }
    all.push(d)
    return d
  }
  const given = (l: Line): string => (words(l.example) ? l.example.trim() : 'none')
  const example = (lines: Line[]): string => lines.map(given).join(' / ')
  const line = (lines: Line[]): string => lines.map((l) => `${l.says} (example: ${given(l)})`).join(' / ')
  const only = (d: Demand): string => `${d.id}: only ${d.check.length ? o.names.check : o.names.build} took the contract to ask for this: ${d.says} (example: ${example([...d.check, ...d.build])}). Is it asked for?`
  for (const s of o.sorted.demands) {
    const d = add(s.says, s.from)
    if (!d.check.length && !d.build.length) questions.push(`${d.id}: neither reading has this, and it came up as they were compared: ${d.says}. Is it asked for?`)
    else if (!d.check.length || !d.build.length) questions.push(only(d))
    else if ([...d.check, ...d.build].some((l) => !words(l.example))) questions.push(`${d.id}: ${d.says}. Not every line of it has an example, so whether the two mean the same cannot be told. ${o.names.check}: ${line(d.check)}. ${o.names.build}: ${line(d.build)}. Does each hold?`)
    else if (!sameExamples(d.check, d.build)) questions.push(`${d.id}: ${d.says}. The two give other examples of it. ${o.names.check}: ${example(d.check)}. ${o.names.build}: ${example(d.build)}. Does each hold?`)
  }
  for (const s of o.sorted.differ) questions.push(`${add(s.question, s.from).id}: ${s.question}`)
  for (const l of [...check, ...build]) if (!used.has(l.id)) questions.push(only(add(l.says, [l.id])))
  for (const [name, r] of [[o.names.check, o.check], [o.names.build, o.build]] as const) for (const q of r.asks) questions.push(`${name} asks: ${q}`)
  const out = new Set(o.answers.flatMap(leftOut))
  const demands = all.filter((d) => !out.has(d.id))
  const open = o.answers.length === 0 && questions.length > 0
  const how = 'One answer goes to all of it. A line "leave out D3" in it takes that one out'
  const problem = !demands.length ? 'nothing is asked for, by what is left of both readings'
    : demands.length > MOST_DEMANDS ? `that is ${demands.length} demands, and ${MOST_DEMANDS} are the most for one pair: it is more than one step. Make the contract smaller, or leave some out. ${how}`
    : open ? how : null
  return { demands, questions: open ? questions : [], left: all.filter((d) => out.has(d.id)), problem }
}

// What is not right in the list of the checks itself.
export function checksProblem(checks: Array<{ id: string; file: string }>, demands: string[]): string[] {
  const ids = checks.map((c) => c.id)
  return [
    ...ids.filter((id) => !/^D\d+\.\d+$/.test(id)).map((id) => `${JSON.stringify(id)} is no id of a check, as D1.1 is`),
    ...[...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].map((id) => `${id} is in the list twice`),
    ...ids.filter((id) => /^D\d+\.\d+$/.test(id) && !demands.includes(id.split('.')[0] as string)).map((id) => `${id} is for a demand that is not there`),
    ...demands.filter((d) => !ids.some((id) => id.startsWith(`${d}.`))).map((d) => `${d} has no check`),
  ]
}

// ---------- what a fault came to ----------
export type Fault = { id: string; demand: string; file: string; find: string; replace: string; breaks: string }
export type Came = { word: 'caught' | 'caught elsewhere' | 'not caught' | 'not counted'; by: string[]; why: string }

/** What one fault came to, with the original passing before it. It counts only where it built, a check failed at
 *  its own assertion, and the line it changed is known to have run. Where that cannot be told, another check of
 *  that one's file must still pass that was red before anything was built: what it needs is loaded then. A file
 *  that only broke as it was loaded fails checks too, and shows nothing: then all of them say what they said on the
 *  base, or no function of it ran that did before (`onlyLoads`: of what). `line`: as ran.ts tells it. */
export function cameTo(o: { demand: string; built: string | null; told: Told[]; base: Told[]; line: LineRan; onlyLoads: string | null }): Came {
  const no = (why: string): Came => ({ word: 'not counted', by: [], why })
  if (o.built !== null) return no(`it did not build: ${o.built}`)
  if (o.told.every((t) => t.word === 'pass')) return { word: 'not caught', by: [], why: 'every check passed with it in' }
  const before = new Map(o.base.map((t) => [t.id, t]))
  if (o.told.every((t) => t.word !== 'pass' && t.word === before.get(t.id)?.word && t.said === before.get(t.id)?.said)) return no('it only broke what is loaded: no check passed with it in, and each said word for word what it said before anything was built')
  if (o.onlyLoads !== null) return no(`it only broke the file as it loads: on the build as it is a function of ${o.onlyLoads} ran, and with it in none did`)
  const failed = o.told.filter((t) => t.word === 'failed')
  if (!failed.length) return no('no check failed at its own assertion: what did not pass broke off')
  if (o.line === 'did not run') return no('the line it changed did not run')
  const red = new Set(o.base.filter((t) => t.word !== 'pass').map((t) => t.id))
  const green = (t: Told): string | undefined => (t.file === null ? undefined : o.told.find((x) => x.word === 'pass' && x.file === t.file && red.has(x.id))?.id)
  const counts = failed.filter((t) => o.line === 'ran' || green(t) !== undefined)
  if (!counts.length) return no('whether the line it changed ran cannot be told, and no other check of the same file shows that what it needs was loaded')
  const own = counts.filter((t) => t.id.startsWith(`${o.demand}.`))
  const by = own.length ? own : counts
  const how = o.line === 'ran' ? 'and the line it changed ran' : `and ${green(by[0] as Told)}, of the same file, still passed`
  return { word: own.length ? 'caught' : 'caught elsewhere', by: by.map((t) => t.id), why: `${by.map((t) => t.id).join(', ')} failed at ${by.length > 1 ? 'their' : 'its'} own assertion, ${how}. ${by.length > 1 ? 'They' : 'It'} said: ${by.map((t) => (t.said ?? 'nothing').split('\n', 1)[0]).join(' ; ')}` }
}
