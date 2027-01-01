// The conductor's command line: check a program, keep it in records, say where it stands and what
// may start, and take the developer's word (a done, a ruling). Run it as `npm run conduct -- <command>`.
//
//   check <file>                         every problem (exit 2), or the order and the longest chain
//   put <file>                           check, then write the program to records over its current version
//   add <name> <brief file> ...          a brief becomes a session step at the end of a program (add.ts)
//   plan <name> <plan.md> ...            the table under Steps in a plan becomes the program (plan.ts)
//   status <name> [--project <p>]        each step's state, what waits on the developer, what may start
//   dry <name> [--project <p>]           what is left, rough: calls, minutes, window points, sittings, earliest finish
//   done <name> <step> [--text <note>]   the developer says a you step is done
//   rule <name> <ruling> --text <words>  the developer makes a ruling
//   fix <name> <step> [--on <vendor>]    the brief that mends a pull request that cannot be merged (fix.ts)
//   whatif <file> --facts <file> --change <file> [--json]
//                                        what a change would unlock, from three files and nothing else
//
// It starts nothing and pays for nothing: the engine commands it prints are for the developer or a
// session to run. The only process the package starts is `gh` (facts.ts); this file starts none.
// Every write goes through the records' own `put`, so who and when are kept as the records keep them
// (--who, the folder, the worktree and the branch; the time is the record's own).
//
// Exit codes, as the records': 0 done, 2 refused or wrong usage (the reason on stderr), 3 a write
// landed and the record is now split.
//
// `run` takes everything outside the process as arguments (the records file, the data folder, the
// `gh` runner, liveness, whether a folder exists) so a test calls it with stand-ins.

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs as parseOptions } from 'node:util'
import type { DatabaseSync } from 'node:sqlite'
import { open as openFile } from '../../records/src/db.ts'
import { parseArgs } from '../../records/src/main.ts'
import type { Parsed } from '../../records/src/main.ts'
import { get, list, put } from '../../records/src/records.ts'
import type { Meta, Row } from '../../records/src/records.ts'
import { branchOf, dataDir, projectOf, recordsFile } from '../../records/src/where.ts'
import { add } from './add.ts'
import { actionsOf, repositoryOf } from './checks.ts'
import { COSTS } from './costs.ts'
import type { Costs } from './costs.ts'
import { fix } from './fix.ts'
import { findFlags } from './make.ts'
import { forecast, minutesText, rangeText, vendorOf } from './forecast.ts'
import type { Forecast } from './forecast.ts'
import { DONE_KIND, RULING_KIND, completeBranches, doneName, ghRunner, mergedInto, openInto, openRecords, pullRequests, rulings, saidDone, standings, within } from './facts.ts'
import type { Runner } from './facts.ts'
import { flat, parseChange, parseFacts, textFaults } from './given.ts'
import type { Checked } from './given.ts'
import { known } from './known.ts'
import { plan } from './plan.ts'
import { ENGINE_OPTIONS, folderPart, optionArgs, order, parseProgram } from './program.ts'
import type { Problem, Program, Step } from './program.ts'
import { processAlive, runsFor } from './runs.ts'
import type { Run } from './runs.ts'
import { mayStart, queue, stateOf } from './state.ts'
import type { Facts, QueueItem, StepState } from './state.ts'
import type { Known } from './known.ts'
import { whatIfText } from './whatif-text.ts'
import { whatIf } from './whatif.ts'

export const PROGRAM_KIND = 'program'

const USAGE = `conduct: the steps of one build, where each stands, and what may start. It starts nothing.

  check <file>
  put <file>
  add <name> <brief file> --id <step> --branch <branch> [...]   (add --help for the rest)
  plan <name> <plan.md> [--repo <dir>] [...] [--show | --draft] (plan --help for the rest)
  status <name> [--project <p>]
  dry <name> [--project <p>]
  done <name> <step> [--text <note>]
  rule <name> <ruling> --text <words>
  fix <name> <step> [--on claude|codex]                         (fix --help for the rest)
  whatif <file> --facts <facts.json> --change <change.json> [--json]

whatif reads the three files it is given and nothing else: what the change would unlock, supposed.
dry is a rough figure from few runs, every figure with its source; it pays for nothing.
fix makes the brief that mends a pull request whose checks failed or that has conflicts, and prints its
engine command. It starts nothing.
put, add, plan, status, dry, done, rule and fix keep and read the program in the records file (--db <file>, or the
machine's). A program is found by its name; --project <p> says which when two projects have one.
add, plan, done, rule and fix take --who <text>, kept with the record as the records' own writes keep it.`

// ---------- what a step runs in, and the commands printed for it ----------

// A path that is absolute on either kind of system: C:/x is so on Linux too.
const absolute = (p: string): boolean => path.posix.isAbsolute(p) || path.win32.isAbsolute(p)

// The program's repo, slashes forward and none at the end. A relative one is taken from the folder the
// conductor runs in, which is where gh is pointed at it and where planPath and projectOf take it from.
export const repoFolder = (repo: string): string => (absolute(repo) ? repo : path.resolve(repo)).replace(/\\/g, '/').replace(/\/+$/, '')

/**
 * The folder a step's branch is worked in: a worktree beside the repository, named
 * `<repo folder>-<branch>` (a `/` in the branch is a `-`), as the registrations of real runs are
 * (C:/git/mardiGras-sweep-tour). Slashes forward, no trailing slash. One function so it can change.
 */
export function stepFolder(step: Pick<Step, 'id' | 'branch'>, program: Pick<Program, 'repo'>): string {
  const repo = repoFolder(program.repo)
  const at = repo.lastIndexOf('/')
  const parent = at < 0 ? '' : repo.slice(0, at + 1)
  const base = at < 0 ? repo : repo.slice(at + 1)
  return `${parent}${base}-${folderPart(step.branch ?? step.id)}`
}

// ---------- one word of a printed command ----------

// No shell touches these: letters, digits and a few signs, some of them only after the first. A comma is
// not one (PowerShell makes a list of `1,2`, and writes `1.0,2.0` as `1,2`), nor is a `-` at the front
// (PowerShell cuts `-x.y` in two). The only words with one are our own flags.
const BARE = /^(?:[\p{L}\p{N}_./:+][\p{L}\p{M}\p{N}_./:+=@~#-]*|--[a-z][a-z-]*|--)$/u

// What neither pair of quotes can carry to the program: a line break or another control character, a
// `"` (Windows PowerShell drops it on the way), nothing at all (the same), `--%` (the same), and a `\` at
// the end of a word with a space (the same). On Windows, Git Bash also rewrites a word that starts with a
// slash or has one after `=`, `@` or a one-letter flag into a Windows path, quoted or not.
const lost = (v: string): boolean =>
  v === '' || v === '--%' || /[\p{Cc}\u2028\u2029"]/u.test(v) || (/\s/.test(v) && v.endsWith('\\')) || (process.platform === 'win32' && /^\/(?!\/[^/]+\/)|=\/|^-[A-Za-z]\/|^@\//.test(v))

/**
 * A word as PowerShell and Bash both read it back: bare when no shell touches it, else in double quotes
 * when nothing in it is special there, else in single quotes. PowerShell takes the curly quote marks for
 * straight ones. Null where there is no such form.
 */
export function shellForm(value: string): string | null {
  if (lost(value)) return null
  if (BARE.test(value)) return value
  if (!/[$`\\!\u201c-\u201e]/.test(value)) return `"${value}"`
  return /['\u2018-\u201b]/.test(value) ? null : `'${value}'`
}

// The one rule, for a printed line: where there is no form, a placeholder names the field.
export const quote = (value: string, field = 'the value'): string => shellForm(value) ?? `<write ${field} by hand>`

// Words from a run, a brief or a program on the one line they are printed in: a line break is a space,
// and other control characters, the ones that turn the reading direction among them, are left out.
export const oneLine = (s: string): string => s.replace(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/g, ' ').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, '')

// The plan as the engine's wave command will find it: it resolves --plan against the folder it is run
// in (path.resolve in engine/src/wave.ts), which is not the repository's, so a relative plan is
// printed resolved against the program's repo. Slashes forward, as stepFolder.
const planPath = (program: Pick<Program, 'repo' | 'plan'>): string | undefined => {
  if (program.plan === undefined) return undefined
  if (absolute(program.plan)) return program.plan
  const repo = repoFolder(program.repo)
  // A Windows repo on another system is not one path.resolve can take.
  return path.isAbsolute(repo) ? path.resolve(repo, program.plan).replace(/\\/g, '/') : path.posix.join(repo, program.plan.replace(/\\/g, '/'))
}

// ---------- a step's engine command: the arguments first, then the text ----------

// One word of the command, or a flag and its value. A value the step does not name has no value and
// the hole the printed command shows in its place.
type Item = { flag?: string; value: string | undefined; hole?: string }

// What a step leaves for the developer to say: the flag (or the brief file) and its hole in the text.
export type Missing = { what: string; hole: string }

// The step's engine options as items: a flag with its value, or a flag alone.
function optionItems(step: Step): Item[] {
  const words = optionArgs(step)
  const out: Item[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i] as string
    const takes = ENGINE_OPTIONS.some((o) => o.flag === word && o.shape !== 'flag')
    out.push(takes ? { flag: word, value: words[++i] } : { value: word })
  }
  return out
}

/**
 * A wave step's `engine wave` command: only flags the engine's wave command takes (--plan --task
 * --repo --cap, --commit, --then; --builds goes through to the run, which takes it). --kit, --retries,
 * --name, --budget and --carries are not named by a step and are not said.
 */
const waveItems = (step: Step, program: Program): Item[] => [
  { value: 'wave' },
  { flag: '--plan', value: planPath(program), hole: '<plan.md>' },
  { flag: '--task', value: step.tasks, hole: '<tasks>' },
  { flag: '--repo', value: stepFolder(step, program) },
  { flag: '--cap', value: step.cap === undefined ? undefined : String(step.cap), hole: '<n>' },
  ...optionItems(step),
]

/**
 * A session step's command: the vendor-neutral `engine brief` command (#44), whose usage is at the
 * top of engine/src/main.ts. Kept in this one function so its shape can change with the engine's. The
 * brief is positional (a file, or `-`); there is no --branch, --repo is the step's folder. The engine
 * options the step names follow, as ENGINE_OPTIONS (program.ts) gives them.
 */
const sessionItems = (step: Step, program: Program): Item[] => [
  { value: 'brief' },
  { value: step.brief, hole: '<brief file>' },
  { flag: '--on', value: step.on, hole: '<claude|codex>' },
  { flag: '--repo', value: stepFolder(step, program) },
  { flag: '--cap', value: step.cap === undefined ? undefined : String(step.cap), hole: '<n>' },
  ...optionItems(step),
]

const itemsFor = (step: Step, program: Program): Item[] => (step.kind === 'session' ? sessionItems(step, program) : waveItems(step, program))

/**
 * A step's engine command as a list of arguments, from `brief` or `wave` on, for a program that
 * starts it with no shell between. A value the step does not name is not in the list: it is in
 * `missing`, and the list is not to be run while that has anything in it.
 */
export const engineArgs = (step: Step, program: Program): { args: string[]; missing: Missing[] } => listed(itemsFor(step, program))

function listed(items: Item[]): { args: string[]; missing: Missing[] } {
  const args: string[] = []
  const missing: Missing[] = []
  for (const { flag, value, hole } of items) {
    if (value === undefined) missing.push({ what: flag ?? 'brief file', hole: hole as string })
    else args.push(...(flag === undefined ? [value] : [flag, value]))
  }
  return { args, missing }
}

// The same command as one line to paste: the holes stand where a value is missing.
const printed = (items: Item[]): string => ['npm', 'run', 'engine', '--', ...items.flatMap(({ flag, value, hole }) => [...(flag === undefined ? [] : [flag]), value === undefined ? (hole as string) : quote(value, flag ?? 'the brief file')])].join(' ')

export const waveCommand = (step: Step, program: Program): string => printed(waveItems(step, program))
export const sessionCommand = (step: Step, program: Program): string => printed(sessionItems(step, program))

// The command for a step that may start, whichever its kind.
export const commandFor = (step: Step, program: Program): string => printed(itemsFor(step, program))

// The cap of a review where the step names none: REVIEW_CAP in engine/src/review.ts, to which a test holds it.
export const REVIEW_CAP = 8

/**
 * The review of a wave's branch by itself, with its pull request once it is approved (`engine review`). Who reviews
 * is said only where the step says it: else the engine goes by who built.
 */
const reviewItems = (step: Step, program: Program): Item[] => [
  { value: 'review' },
  { flag: '--repo', value: stepFolder(step, program) },
  { flag: '--plan', value: planPath(program), hole: '<plan.md>' },
  { flag: '--cap', value: String(step.reviewCap ?? REVIEW_CAP) },
  ...(step.review === undefined || step.review === 'none' ? [] : [{ flag: '--on', value: step.review }]),
  { flag: '--then', value: 'pr' },
]
export const reviewArgs = (step: Step, program: Program): { args: string[]; missing: Missing[] } => listed(reviewItems(step, program))
export const reviewCommand = (step: Step, program: Program): string => printed(reviewItems(step, program))

/**
 * What opens the pull request of a commit that a review approved, by hand and free: the two that the engine prints
 * for it (`byHand`, engine/src/review.ts), into the program's base. The engine may have held that push back for what
 * is in it, so the look through what would go out stands first.
 */
export const openLines = (step: Step, program: Program, branch: string, sha: string): string[] => [
  `${printed([{ value: 'outgoing' }, { flag: '--repo', value: stepFolder(step, program) }])}   # first: whether a name that may not go out is in it`,
  `git -C ${quote(repoFolder(program.repo), 'the repository')} push --no-follow-tags --recurse-submodules=no origin ${quote(`${sha}:refs/heads/${branch}`, 'the commit and the branch')}`,
  oneLine(`gh pr create --base ${quote(program.base, 'the base')} --head ${quote(branch, 'the branch')}   # in ${repoFolder(program.repo)}`),
]

/**
 * That a step's branch is not where its pull request is, and the two free commands that settle it: which of them it
 * takes is the person's to see. Nothing is paid for on that branch before: what it came to could not be pushed.
 */
export const apart = (step: Step, program: Program, pull: number, head: string, tip: string): { says: string; commands: string[] } => {
  const at = `git -C ${quote(stepFolder(step, program), "the step's folder")}`
  const branch = quote(step.branch ?? '', 'the branch')
  return {
    says: `its branch is at ${tip.slice(0, 12)} here, and pull request #${pull} at ${head.slice(0, 12)}`,
    commands: [`${at} pull --ff-only origin ${branch}   # if it is behind`, `${at} push origin ${branch}   # if it is ahead (a push that failed), unless the engine held it back for what is in it`],
  }
}

/**
 * What to run for a stopped run, mirroring what the engine accepts (planOf and readPrior in
 * engine/src/continue.ts, read 12-16-26), with no --args and no --answer given:
 *   no run_end (died): readPrior refuses it ("it is running, or it died"); `clear` then gives the
 *     checkout back, which is the developer's word only, and the wave command starts the work again.
 *   returned, next nothing (planOf: "is complete"): refused; the wave command again.
 *   next new-wave: accepted without --answer (planOf: a new wave of the tasks not done); with
 *     --answer it is refused ("that is ruled on, not answered").
 *   returned, next answer: bare continue is refused ("waits for an answer") unless a call failed,
 *     which is not known here; --answer is accepted when the outcome is stopped with a stop point
 *     that is not a fixer round (/^fixer-r/) and the run is no branch review, which planOf refuses an
 *     answer for; otherwise the answer goes in the args: --args <file>. Where a ruler escalated
 *     (decidable there: ruler-concerns, ruler-review) each finding is decided on with --decide.
 *   returned, next fresh-review (read 12-23-26): accepted bare, with nothing replayed, while the branch is at
 *     the head the run's args name; past it, or with no args kept, only --args with the new head.
 *   returned, next adjudicate: bare is refused; the findings are ruled on, and --args with a new head is a
 *     new review. (A call that failed may let it on bare. That is not known here, and not said.)
 *   any other end (capped, broke, interrupted, unkept, threw, returned with next rule): accepted
 *     bare, replaying the calls it made; a capped run gets --cap <n>.
 * A run that ended at precondition never gets here (state.ts leaves it out).
 */
export function continueLines(item: Extract<QueueItem, { kind: 'answer' }>, wave: string): string[] {
  const id = quote(item.runId, 'the run id')
  const cont = `npm run engine -- continue ${id}`
  // Over a review or finished work the step is not started again: that would pay for the same work twice.
  const { before } = item
  const instead = item.isReview ? 'the review is then made again by hand' : before && `${before.complete ? '' : 'whether '}run ${oneLine(before.runId)} before it is complete${before.complete ? '' : ' is not known'}, so the step is not started again`
  if (item.died && instead) return [`npm run engine -- clear ${id} --release   (gives the checkout back: on the developer's word only; ${instead})`]
  if (item.died) return [`npm run engine -- clear ${id} --release   (gives the checkout back: on the developer's word only)`, `then start it again: ${wave}`]
  if (item.returned && item.next === 'nothing') return [wave]
  if (item.next === 'new-wave') return [cont]
  if (item.returned && item.next === 'answer') {
    const at = item.how === 'stopped' ? item.stopPoint : null
    if ((at === 'ruler-concerns' || at === 'ruler-review') && !item.isReview) return [`${cont} --decide "<item>=<fix|stands|verified>:<reason>"   (once for each finding, all of them at once)`]
    // An answer is added for the kit's task and wave scripts and a brief: a review takes it in its args.
    if (at !== null && !/^fixer-r/.test(at) && !item.isReview) return [`${cont} --answer <text>`]
    return [`${cont} --args <file>   (the answer goes in that file${at === null ? '' : `: stopped at ${oneLine(at)}`})`]
  }
  if (item.returned && item.next === 'adjudicate') return [`npm run engine -- wait ${id}   (says what it left, and the file to rule on it from)`, `${cont} --args <file>   (once the branch has a new head, named in that file)`]
  if (item.returned && item.next === 'fresh-review') {
    const said = item.review?.args ?? 'either'
    // Minors alone never start a fix pass, so the branch is where the review began unless it is seen not to be.
    const way = said === 'either' && item.stopPoint === 'minorsOnly' ? 'same' : said
    const head = item.review?.head
    if (way === 'new') return [`${cont} --args <file>   (the file names the branch's head${head ? `: ${oneLine(head.slice(0, 12))}, or a newer one` : ''})`]
    if (way === 'either') return [`${cont}   (while the branch is at the head that run's args name)`, `${cont} --args <file>   (once it is past it: the file names the branch's head)`]
  }
  if (item.how === 'capped') return [`${cont} --cap <n>`]
  return [cont]
}

// ---------- the facts ----------

// What the commands are given from outside: nothing here reads the machine by itself.
export type Env = {
  // The records file, and the inbox's data folder (its engine-runs folder holds the runs).
  records: string
  data: string
  // The only process the conductor starts.
  gh: Runner
  alive: (pid: number) => boolean
  exists: (folder: string) => boolean
}

/**
 * Gathers the facts of one program: one `gh` call (and, when its list is cut at the limit, one more for
 * each wave or session branch the list shows no merge into the base for), one more for the checks when a
 * step has a pull request open into the base, the rulings and dones, the runs in each step's folder.
 * also: other branches to ask for by name when the list is cut. All the `gh` calls have one bound together
 * (GH_TOGETHER_MS); what there was no time for is not known.
 */
export function gather(program: Program, project: string, db: Known<DatabaseSync>, env: Pick<Env, 'data' | 'gh' | 'alive'> & { now: () => number }, also: string[] = []): Facts {
  const gh = within(env.gh, env.now)
  const runs = new Map<string, Known<Run[]>>()
  for (const s of program.steps) if (s.kind !== 'you') runs.set(s.id, runsFor(stepFolder(s, program), { data: env.data, isAlive: env.alive }))
  const list = pullRequests(program.repo, gh)
  const settled = (branch: string): boolean => list.known && mergedInto(list.value.byBranch.get(branch), program.base) !== undefined
  const branches = program.steps.flatMap((s) => (s.kind !== 'you' && s.branch !== undefined && !settled(s.branch) ? [s.branch] : []))
  const prs = completeBranches(program.repo, list, [...branches, ...also], gh)
  const open = branches.flatMap((b) => (prs.known ? openInto(prs.value.byBranch.get(b), program.base) ?? [] : []))
  return { prs, rulings: rulings(db, project), done: saidDone(db, project, program), runs, standings: standings(program.repo, program.base, open, gh) }
}

// ---------- the records ----------

// Thrown for a refusal: `run` catches it, and so must whoever calls findProgram.
export class Usage extends Error {}
function refuse(message: string): never {
  throw new Usage(message)
}

const ok = (k: Known<DatabaseSync>): DatabaseSync => (k.known ? k.value : refuse(k.why))

// The current versions of a record, unless every one is a drop (or there is none).
function current(db: DatabaseSync, project: string, kind: string, name: string): { heads: Row[]; live: Row | null } {
  const got = get(db, { project, kind, name })
  if (!got || got.form !== 'versioned') return { heads: [], live: null }
  const live = got.heads.find((h) => h.how !== 'drop') ?? null
  return { heads: got.heads, live }
}

// The project a program is kept in, and the program: found by name across the projects, or in the
// one named. Two with one name is a refusal that says so.
export function findProgram(db: DatabaseSync, name: string, only: string | undefined): { project: string; program: Program; id: number } {
  const found = list(db, { kind: PROGRAM_KIND, ...(only === undefined ? {} : { project: only }) }).filter((l) => l.name === name && !l.dropped)
  if (found.length === 0) refuse(`no program ${name}${only === undefined ? '' : ` in ${only}`}. Write one with: conduct put <file>`)
  if (found.length > 1) refuse(`a program ${name} is kept in ${found.map((f) => f.project).join(' and ')}: say which with --project`)
  const at = found[0] as (typeof found)[number]
  const { live } = current(db, at.project, PROGRAM_KIND, name)
  if (live === null) refuse(`no program ${name} in ${at.project}`)
  const parsed = parseProgram((live as Row).body)
  if (!parsed.ok) refuse(`program ${name} in ${at.project} does not pass its check:\n${describe(parsed.problems)}`)
  return { project: at.project, program: parsed.program, id: (live as Row).id }
}

// The project a program drives: the repository its `repo` is in, as the records' own where.ts
// names a folder's project; the folder's name when it is not a repository on this machine.
export const projectFor = (program: Program): string => projectOf(program.repo)?.project ?? (path.basename(program.repo.replace(/[\\/]+$/, '')) || program.repo)

const describe = (problems: Problem[]): string => problems.map((p) => `  ${p.where}: ${p.message}`).join('\n')

// ---------- the commands ----------

export type Io = {
  cwd: string
  now: () => number
  out: (text: string) => void
  err: (text: string) => void
  env: Env
}

function readFile(io: Io, file: string): string {
  try {
    return fs.readFileSync(path.resolve(io.cwd, file), 'utf8')
  } catch {
    return refuse(`cannot read ${file}`)
  }
}

function checkedProgram(io: Io, file: string): { program: Program; text: string } | null {
  const text = readFile(io, file)
  const parsed = parseProgram(text)
  if (!parsed.ok) {
    io.err(`${file} does not pass its check, ${parsed.problems.length} problem${parsed.problems.length === 1 ? '' : 's'}:\n${describe(parsed.problems)}\n`)
    return null
  }
  return { program: parsed.program, text }
}

function check(io: Io, file: string): number {
  const got = checkedProgram(io, file)
  if (got === null) return 2
  const { steps, chain } = order(got.program)
  io.out(`${got.program.name}: ${steps.length} step${steps.length === 1 ? '' : 's'}, in this order\n`)
  for (const s of steps) io.out(`  ${s.id}  ${s.kind}${s.needs.length > 0 ? `  needs ${s.needs.map((n) => `${n.kind}:${n.name}`).join(', ')}` : ''}\n`)
  io.out(`longest chain (${chain.length}): ${chain.join(' -> ')}\n`)
  return 0
}

const meta = (p: Parsed, io: Io): Meta => {
  const place = projectOf(io.cwd)
  const m: Meta = {}
  if (p.value.who) m.who = p.value.who
  m.cwd = io.cwd
  m.worktree = place?.worktree ?? null
  m.branch = branchOf(io.cwd)
  return m
}

// What a write came to, said as the records say it.
function wrote(io: Io, w: ReturnType<typeof put>, kind: string, name: string, project: string): number {
  if (!w.ok) {
    io.err(`${w.refused}\n`)
    return 2
  }
  io.out(`${kind} ${name}: version ${w.id} (project ${project})${w.unchanged ? ', unchanged, nothing written' : ''}\n`)
  if (w.split) {
    io.err(`${kind} ${name} is now split: two writers wrote over the same version. Current versions: ${w.split.join(', ')}.\n`)
    return 3
  }
  return 0
}

function putProgram(io: Io, p: Parsed, file: string): number {
  const got = checkedProgram(io, file)
  if (got === null) return 2
  const project = projectFor(got.program)
  const db = ok(openOrMake(io))
  try {
    const { heads } = current(db, project, PROGRAM_KIND, got.program.name)
    const w = put(db, { project, root: projectOf(got.program.repo)?.root ?? null, kind: PROGRAM_KIND, name: got.program.name, body: got.text, ...(heads.length > 0 ? { over: heads.map((h) => h.id) } : {}), meta: meta(p, io), now: io.now() })
    return wrote(io, w, 'program', got.program.name, project)
  } finally {
    db.close()
  }
}

// `put` makes the file when there is none, as the records' own commands do.
function openOrMake(io: Io): Known<DatabaseSync> {
  if (fs.existsSync(io.env.records)) return openRecords(io.env.records)
  fs.mkdirSync(path.dirname(io.env.records), { recursive: true })
  return known(openNew(io.env.records))
}

// The records' own open makes the file; facts.ts's openRecords refuses a file that is not there.
const openNew = (file: string): DatabaseSync => openFile(file)

const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - s.length))

// What mends a pull request that is red, the free way first: a check can fail by chance. With conflicts a
// run again mends nothing. The seat that settles them is Claude's: see fix.ts. What is said beside a command is
// a comment to PowerShell and to Bash, so a whole line can be pasted, and an address is never read as one.
function redLines({ step: id, pr, standing, after }: Extract<QueueItem, { kind: 'red' }>, program: Program, find: string): string[] {
  const out: string[] = []
  const { checks } = standing
  const conflicts = standing.conflicts === 'yes'
  // A check of another place has no run to start again and no log to ask for: only its address says more.
  if (checks.is === 'failed') for (const f of checks.failed) if (f.url !== '' && actionsOf(f.url, pr.url) === null) out.push(`# see ${oneLine(f.url)}`)
  const runs = checks.is === 'failed' ? new Set(checks.failed.flatMap((f) => actionsOf(f.url, pr.url)?.run ?? [])) : new Set<string>()
  const goesOn = checks.is === 'failed' && checks.running && runs.size > 0
  if (!conflicts) for (const run of runs) out.push(`gh run rerun ${run} --failed --repo ${quote(repositoryOf(pr.url) ?? '', '--repo')}   # free${goesOn ? ', once that run has ended' : ''}: a check can fail by chance`)
  if (after) out.push(`npm run engine -- wait ${quote(after.runId, 'the run id')}   # what that run came to, and how to go on from it`)
  const step = program.steps.find((s) => s.id === id)
  const vendor = step === undefined ? 'not said' : vendorOf(step)
  const on = conflicts ? (vendor === 'claude' ? '' : ' --on claude') : vendor === 'not said' ? ' --on <claude|codex>' : ''
  const once = [goesOn ? 'once that run has ended, since it has no log before' : '', after ? `only once ${goesOn ? `run ${oneLine(after.runId)}` : 'that run'} is settled` : ''].filter((x) => x !== '').join(', and ')
  return [...out, `npm run conduct -- fix ${quote(program.name, 'the program')} ${quote(id, 'the step')}${on}${find}   # ${once === '' ? '' : `${once}: `}makes the brief that mends it, and prints the paid command that runs it`]
}

/**
 * The lines `status` prints under one thing that waits on the developer: what to run for it, if anything.
 * find: what the conductor's own commands need to find this very program (flagsOf in make.ts).
 */
export function waitingLines(item: QueueItem, program: Program, find = ''): string[] {
  if (item.kind === 'answer') {
    const step = program.steps.find((x) => x.id === item.step)
    return continueLines(item, step === undefined ? '<the wave command>' : commandFor(step, program))
  }
  if (item.kind === 'red') return redLines(item, program, find)
  if (item.kind === 'look') return [`npm run engine -- wait ${quote(item.runId, 'the run id')}   (reads its result again; if it approved, a pull request is to be opened)`]
  if (item.kind === 'you') return [`npm run conduct -- done ${quote(program.name, 'the program')} ${quote(item.step, 'the step')}${find}`]
  if (item.kind === 'ruling') return [`npm run conduct -- rule ${quote(program.name, 'the program')} ${quote(item.ruling, 'the ruling')}${find} --text <words>`]
  return []
}

export function statusText(program: Program, states: StepState[], env: Pick<Env, 'exists'>, find = ''): string {
  const out: string[] = []
  const wide = Math.max(...program.steps.map((s) => s.id.length))
  const kindWide = Math.max(...states.map((s) => s.kind.length))
  out.push(oneLine(`${program.name}  ${program.repo}  base ${program.base}  ${program.atOnce} at once`))
  if (states.every((s) => s.kind === 'not known')) out.push('', 'Nothing is known: every step is not known, so nothing is ready and nothing is done. The reasons are below; fix them and ask again.')
  out.push('', 'Steps')
  for (const st of states) out.push(`  ${pad(st.step, wide)}  ${pad(st.kind, kindWide)}  ${oneLine(st.reason)}`)

  const waiting = queue(states, program)
  out.push('', 'Waiting on you')
  if (waiting.length === 0) out.push('  nothing')
  for (const item of waiting) {
    out.push(`  - ${oneLine(item.text)}`)
    for (const l of waitingLines(item, program, find)) out.push(`      ${l}`)
  }

  const start = mayStart(states, program)
  out.push('', 'May start now')
  if (start.length === 0) out.push('  nothing')
  for (const s of start) {
    out.push(`  ${s.id}${s.kind === 'session' ? '  (session)' : ''}`)
    out.push(`      ${commandFor(s, program)}`)
    const folder = stepFolder(s, program)
    if (!env.exists(folder)) out.push(oneLine(`      first: make the worktree ${folder} on branch ${s.branch ?? s.id}`))
  }
  return `${out.join('\n')}\n`
}

// A program found by name and its steps' states, gathered once: what status, dry and fix go by.
export function statesOf(io: Io, name: string, only: string | undefined): { project: string; program: Program; states: StepState[] } {
  const db = openRecords(io.env.records)
  const dbv = ok(db)
  try {
    const { project, program } = findProgram(dbv, name, only)
    return { project, program, states: stateOf(program, gather(program, project, db, { ...io.env, now: io.now })) }
  } finally {
    dbv.close()
  }
}

function status(io: Io, p: Parsed, name: string): number {
  const { project, program, states } = statesOf(io, name, p.value.project)
  const given = { pos: p.pos, value: new Map(Object.entries(p.value)), flag: p.flag }
  io.out(statusText(program, states, io.env, findFlags(given, program.name, project, io.env.records)))
  return 0
}

const paren = (xs: string[]): string => (xs.length === 0 ? '' : ` (${xs.join(', ')})`)

/** The forecast as text: every figure on a line with its source; nothing is printed without one. */
export function dryText(program: Program, f: Forecast): string {
  const out: string[] = [`${program.name}  ${program.repo}  base ${program.base}`, '']
  if (f.empty) {
    out.push('Nothing is left: every step is done, so there is nothing to forecast.')
    return `${out.join('\n')}\n`
  }
  out.push(`Left: ${f.remaining.join(', ')}`, '')
  out.push('Work')
  out.push(`  calls    ${f.calls === null ? 'no figure' : rangeText(f.calls)}${f.calls === null ? '' : `\n      source: ${f.calls.source}`}`)
  out.push(`  minutes  ${f.minutes === null ? 'no figure' : rangeText(f.minutes, minutesText)}${f.minutes === null ? '' : `\n      source: ${f.minutes.source}`}`)
  if (f.noFigure.length > 0) out.push(`  no figure for: ${f.noFigure.join(', ')} (a session step has no figure yet, so it adds nothing above)`)
  out.push('', 'Five-hour window points, by vendor')
  if (f.windows.length === 0) out.push('  none: no wave or session step has work left')
  for (const w of f.windows) {
    if (w.points === null) out.push(`  ${w.vendor}: no figure${w.vendor === 'not said' ? ' (the step names no vendor in builds or on)' : ''}${paren(w.steps)}`)
    else out.push(`  ${w.vendor}: ${rangeText(w.points)} points${paren(w.steps)}\n      source: ${w.points.source}`)
    if (w.perCallHigh !== null) out.push(`      one call has moved it ${w.perCallHigh.points} points; that is not in the range`)
  }
  const s = f.sittings
  out.push('', `Sittings for you: ${s.total}`)
  out.push(`  merges ${s.merges.length}${paren(s.merges)}; your steps ${s.you.length}${paren(s.you)}; rulings ${s.rulings.length}${paren(s.rulings)}; answers ${s.answers.length}${paren(s.answers)}`)
  out.push(`      source: ${s.source}`)
  out.push('', 'Earliest finish')
  if (f.finish === null) out.push('  no figure')
  else {
    out.push(`  ${rangeText(f.finish, minutesText)}${f.finish.atLeast ? ' at least (a step in the chain has no figure)' : ''}, if each merge takes ${minutesText(f.finish.mergeWait)}`)
    out.push(`      chain: ${f.finish.chain.join(' -> ')}`)
    out.push(`      source: ${f.finish.source}`)
  }
  out.push('', 'This is a rough figure from few runs: no real wave run folder was left to measure, and every figure above is as good as its source.')
  return `${out.join('\n')}\n`
}

function dry(io: Io, p: Parsed, name: string, costs: Costs = COSTS): number {
  const { program, states } = statesOf(io, name, p.value.project)
  io.out(dryText(program, forecast(program, states, costs)))
  return 0
}

function done(io: Io, p: Parsed, name: string, stepId: string): number {
  const dbv = ok(openRecords(io.env.records))
  try {
    const { project, program } = findProgram(dbv, name, p.value.project)
    const step = program.steps.find((s) => s.id === stepId)
    if (step === undefined) return refuse(`program ${name} has no step ${stepId}. Its steps: ${program.steps.map((s) => s.id).join(', ')}`)
    if (step.kind !== 'you') return refuse(`${stepId} is a ${step.kind} step: it is done when its pull request is merged into ${program.base}, not when somebody says so`)
    const record = doneName(program, stepId)
    const { heads, live } = current(dbv, project, DONE_KIND, record)
    if (live !== null) {
      io.out(`${stepId} was already said done (version ${live.id})\n`)
      return 0
    }
    const w = put(dbv, { project, kind: DONE_KIND, name: record, body: p.value.text ?? '', ...(heads.length > 0 ? { over: heads.map((h) => h.id) } : {}), meta: meta(p, io), now: io.now() })
    return wrote(io, w, 'done', record, project)
  } finally {
    dbv.close()
  }
}

function rule(io: Io, p: Parsed, name: string, ruling: string): number {
  if (p.value.text === undefined || p.value.text.trim() === '') return refuse('a ruling needs its words: --text <words>')
  const dbv = ok(openRecords(io.env.records))
  try {
    const { project } = findProgram(dbv, name, p.value.project)
    const { heads } = current(dbv, project, RULING_KIND, ruling)
    const w = put(dbv, { project, kind: RULING_KIND, name: ruling, body: p.value.text, ...(heads.length > 0 ? { over: heads.map((h) => h.id) } : {}), meta: meta(p, io), now: io.now() })
    return wrote(io, w, 'ruling', ruling, project)
  } finally {
    dbv.close()
  }
}

const WHATIF_USAGE = 'usage: conduct whatif <program.json> --facts <facts.json> --change <change.json> [--json]'

/**
 * What a change would unlock, from three files. It takes no Env: the records, `gh`, the run folders and
 * the clock are not here to be read. The problems of all three files are reported at once.
 */
export function whatif(argv: string[], io: Pick<Io, 'cwd' | 'out' | 'err'>): number {
  const wrong = (why: string): number => {
    io.err(`${why}\n${WHATIF_USAGE}\n`)
    return 2
  }
  let got
  try {
    got = parseOptions({ args: argv, allowPositionals: true, options: { facts: { type: 'string', multiple: true }, change: { type: 'string', multiple: true }, json: { type: 'boolean' }, help: { type: 'boolean' } } })
  } catch (e) {
    return wrong(e instanceof Error ? e.message : String(e))
  }
  const { positionals, values } = got
  if (values.help) {
    io.out(`${WHATIF_USAGE}\n`)
    return 0
  }
  if (positionals.length !== 1 || values.facts?.length !== 1 || values.change?.length !== 1) return wrong('whatif takes one program, one --facts and one --change')
  const files = [positionals[0], values.facts[0], values.change[0]] as [string, string, string]

  const problems: string[] = []
  const read = <T>(file: string, parse: (text: string) => Checked<T>): T | null => {
    let bytes: Buffer
    try {
      bytes = fs.readFileSync(path.resolve(io.cwd, file))
    } catch {
      problems.push(`cannot read ${file}`)
      return null
    }
    let text: string
    try {
      // Bytes read as a stand-in character could make two names one. The mark Windows writes first is let through.
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      problems.push(`${file} is not UTF-8. In Windows PowerShell 5.1 write it with: Set-Content -Encoding utf8`)
      return null
    }
    const r = parse(text)
    if (r.ok) return r.value
    problems.push(`${file} does not pass its check, ${r.faults.length} problem${r.faults.length === 1 ? '' : 's'}:\n${r.faults.map((f) => `  ${flat(`${f.where}: ${f.message}`)}`).join('\n')}`)
    return null
  }
  const program = read(files[0], (text) => {
    const p = parseProgram(text)
    const faults = [...textFaults(text, ['what']), ...(p.ok ? [] : p.problems)]
    return p.ok && faults.length === 0 ? { ok: true, value: p.program } : { ok: false, faults }
  })
  const given = read(files[1], (text) => parseFacts(text, program))
  const changes = read(files[2], (text) => parseChange(text, program, given))
  if (program === null || given === null || changes === null) {
    io.err(`${problems.join('\n')}\n`)
    return 2
  }
  const result = whatIf(program, given, changes)
  io.out(values.json ? `${JSON.stringify(result, null, 2)}\n` : whatIfText(result))
  return 0
}

/** Runs one command line. Returns the exit code. */
export function run(argv: string[], io: Io): number {
  // Before anything else is looked at: it has options of its own, and no use for the records file.
  if (argv[0] === 'whatif') return whatif(argv.slice(1), io)
  // It takes the engine's options, which the parser below does not know.
  if (argv[0] === 'add') return add(argv.slice(1), io)
  // --draft and the rest are its own.
  if (argv[0] === 'plan') return plan(argv.slice(1), io)
  // --on is its own.
  if (argv[0] === 'fix') return fix(argv.slice(1), io)
  const parsed = parseArgs(argv)
  if (!parsed.ok) {
    io.err(`${parsed.error}\n`)
    return 2
  }
  const p = parsed.parsed
  if (p.flag.has('help')) {
    io.out(`${USAGE}\n`)
    return 0
  }
  if (!p.command) {
    io.err(`${USAGE}\n`)
    return 2
  }
  const records = p.value.db ? path.resolve(io.cwd, p.value.db) : io.env.records
  const here: Io = { ...io, env: { ...io.env, records } }
  try {
    const arity = (n: number, shape: string): void => {
      if (p.pos.length !== n) refuse(`usage: conduct ${p.command} ${shape}`)
    }
    const [a = '', b = ''] = p.pos
    switch (p.command) {
      case 'check':
        arity(1, '<file>')
        return check(here, a)
      case 'put':
        arity(1, '<file>')
        return putProgram(here, p, a)
      case 'status':
        arity(1, '<name> [--project <p>]')
        return status(here, p, a)
      case 'dry':
        arity(1, '<name> [--project <p>]')
        return dry(here, p, a)
      case 'done':
        arity(2, '<name> <step> [--text <note>]')
        return done(here, p, a, b)
      case 'rule':
        arity(2, '<name> <ruling> --text <words>')
        return rule(here, p, a, b)
    }
    return refuse(`unknown command ${p.command}. Commands: check, put, add, plan, status, dry, done, rule, fix, whatif`)
  } catch (e) {
    if (e instanceof Usage) {
      io.err(`${e.message}\n`)
      return 2
    }
    throw e
  }
}

if (import.meta.main) {
  const code = run(process.argv.slice(2), {
    cwd: process.cwd(),
    now: Date.now,
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    env: { records: recordsFile(), data: dataDir(), gh: ghRunner, alive: processAlive, exists: (f) => fs.existsSync(f) },
  })
  process.exitCode = code
}
