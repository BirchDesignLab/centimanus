// The review of a whole branch before its pull request is opened: who reviews and who fixes, on which
// commits, with what cap, whether the run that came out of it approved, and the push of the very commit it
// approved. Ruled 12-31-26: a wave launched with --then pr is reviewed first, by the vendor that did not
// build. The review is the kit's own `branch-review`, run as any run is; main.ts starts it.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Prior } from './continue.ts'
import { JOURNAL_FILE, hashOf, readJournalChecked } from './journal.ts'
import type { Line } from './journal.ts'
import { runFolderNow } from './keep.ts'
import { declaredDispatch, kitDispatch, kitName } from './kit.ts'
import { describeSeats } from './launch.ts'
import { pushArgs } from './outgoing.ts'
import { challenger, isPairScript } from './pair.ts'
import { git, runsDir } from './paths.ts'
import { KEPT_ARGS, KEPT_PLAN, fallbackOf, vendorsIn } from './preflight.ts'
import type { Tree } from './preflight.ts'
import { REVIEW } from './reader.ts'
import { ruleFor } from './runtime.ts'
import type { SeatMap } from './runtime.ts'
import { BUILD_LABEL, READER_LABEL, isBriefScript } from './seatcommit.ts'
import type { Tree as TreeSeen } from './seatcommit.ts'
import { isSignedIn, signInRefusal } from './seats/room.ts'
import type { LimitsRead, SignIn } from './seats/room.ts'
import { DEFAULT_VENDOR, VENDORS, VENDOR_NAMES, isVendor } from './seats/vendors.ts'
import type { Vendor } from './seats/vendors.ts'
import { noGate, takeGate } from './show.ts'
import type { Gate } from './show.ts'
import type { Then } from './wave.ts'

// The most calls one review makes: reviewer, its head check, ruler, fixer, progress, the head check after
// the fix, re-reviewer (branch-review.js of tare 1.7.26, read 12-31-26; two when it approves at once).
// One more is for a call that failed and is made again.
export const REVIEW_CAP = 8
// How many times a review whose calls failed is gone on from by itself, where no wave's --retries says.
export const REVIEW_RETRIES = 1

// ---------- what is asked for ----------
export type Asked = { by: Vendor | 'none' | null; cap: number | null }
export const nothingAsked = (): Asked => ({ by: null, cap: null })
const NAMES = VENDOR_NAMES.join('|')

export function vendorNamed(a: string, v: string): Vendor {
  if (!isVendor(v)) throw new Error(`${a} must be ${VENDOR_NAMES.join(' or ')}, not "${v}"`)
  return v
}
export function thenNamed(v: string): Then {
  if (v !== 'push' && v !== 'pr') throw new Error(`--then must be push or pr, not "${v}"`)
  return v
}

// Takes --review and --review-cap from a command's own parser, as takeGate does. False for any other.
export function takeReview(r: Asked, a: string, next: () => string): boolean {
  if (a === '--review') {
    const v = next()
    if (v !== 'none' && !isVendor(v)) throw new Error(`--review must be ${VENDOR_NAMES.join(', ')} or none, not "${v}"`)
    r.by = v
  } else if (a === '--review-cap') {
    const v = next()
    r.cap = v.trim() === '' ? Number.NaN : Number(v)
    if (!Number.isInteger(r.cap) || r.cap < 1) throw new Error(`--review-cap must be a whole number of 1 or more, not "${v}"`)
  } else return false
  return true
}

export const REVIEW_USAGE = `usage: npm run engine -- review --repo <dir> --plan <plan.md> --cap <n> [--on ${NAMES}] [--then push|pr] [--show | --expect <digest>] [--run-id-file <file>] [run's options]`
export type ReviewOptions = { repo: string; plan: string; on: Vendor | null; then: Then | null; gate: Gate; rest: string[] }

export function parseReview(argv: string[], alone: ReadonlySet<string>): ReviewOptions {
  let [repo, plan, on, then]: [string | null, string | null, Vendor | null, Then | null] = [null, null, null, null]
  const gate = noGate()
  const rest: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const next = (): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '--repo') repo = path.resolve(next())
    else if (a === '--plan') plan = path.resolve(next())
    else if (a === '--on') on = vendorNamed(a, next())
    else if (a === '--then') then = thenNamed(next())
    else if (takeGate(gate, a, next)) continue
    else if (['--cwd', '--args', '--seats', '--builds', '--fallback'].includes(a)) throw new Error(`${a} is not taken: a review works in --repo, on args and seats of its own; --on says who reviews`)
    else if (a.startsWith('--')) {
      rest.push(a)
      if (!alone.has(a) && i + 1 < argv.length) rest.push(argv[++i] as string)
    } else throw new Error(`unexpected argument ${a}`)
  }
  if (!repo || !plan) throw new Error(REVIEW_USAGE)
  return { repo, plan, on, then, gate, rest }
}

// The command that reviews a branch by itself, as it is printed for a person to run.
export const reviewLine = (o: { repo: string; plan: string; on: string | null; then?: Then | null }): string =>
  `npm run engine -- review --repo "${o.repo}" --plan "${o.plan}" --cap <n>${o.on ? ` --on ${o.on}` : ''}${o.then ? ` --then ${o.then}` : ''}`

export const isFile = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true
export const noPlan = (plan: string): string => `the plan is not there, or is no file: ${plan}`

// The plan a review is of, as a person knows it: its args name it, but after a wave they name the copy that was
// kept in the wave's run folder, and its launch names the plan itself.
export function planOfReview(p: Pick<Prior, 'args' | 'launch'>): string | null {
  const [at, plan] = [(p.args as { planPath?: unknown } | null)?.planPath, p.launch?.plan]
  if (typeof at !== 'string') return null
  return path.basename(at) === KEPT_PLAN && typeof plan === 'string' ? plan : at
}

// The same for a review that ended, from what its own run kept. Null for one that names no plan or repo.
export function againLine(p: Pick<Prior, 'args' | 'seatMap' | 'launch'>): string | null {
  const repo = (p.args as { repoDir?: unknown } | null)?.repoDir
  const plan = planOfReview(p)
  const on = p.seatMap ? ruleFor(p.seatMap, 'reviewer').seat : null
  return plan !== null && typeof repo === 'string' ? reviewLine({ repo, plan, on: isVendor(on) ? on : null }) : null
}

// ---------- who ----------
export const otherThan = (v: Vendor): Vendor => VENDOR_NAMES.find((x) => x !== v) ?? v

// The reviewer's vendor reviews, the builder's fixes, since nobody looks again at a fix of their own. The
// ruler, the head checks and the progress checker are left to the default, on the kit's own choice.
export const reviewSeats = (by: Vendor, builder: Vendor): SeatMap => ({
  default: { seat: DEFAULT_VENDOR },
  rules: { 'reviewer*': VENDORS[by].models.review, 're-reviewer': VENDORS[by].models.review, fixer: VENDORS[builder].models.build, 'fixer-retry': VENDORS[builder].models.build },
})

const FIX_LABELS = ['fixer-pre', 'fixer-r1', 'fixer-r2', 'fixer']
export type Who = { by: Vendor; builder: Vendor; why: string }

// Who reviews a wave's branch, by the seats of its implementer and its fixers. When both vendors build,
// the one that does not take the implementer reviews.
export function whoReviews(map: SeatMap, named: Vendor | null): Who | { problem: string } {
  const seat = ruleFor(map, 'implementer').seat
  if (!isVendor(seat)) {
    if (named) return { by: named, builder: otherThan(named), why: `${VENDORS[named].name} reviews, as --review says` }
    return { problem: `who builds cannot be told from the seat map, whose implementer is "${seat}": say who reviews with --review ${NAMES}, or --review none` }
  }
  const by = named ?? otherThan(seat)
  const [builds, reviews] = [VENDORS[seat].name, VENDORS[by].name]
  const both = FIX_LABELS.some((l) => ruleFor(map, l).seat === otherThan(seat))
  return { by, builder: seat, why: by === seat ? `${reviews} reviews, as --review says, and builds here too, so the review is not independent` : both ? `${reviews} reviews: both vendors build here, and ${builds} takes the implementer` : `${reviews} reviews, since ${builds} builds here` }
}

// ---------- on what ----------
export type Place = { branch: string; onto: string; base: string }

// The branch of origin a pull request would go into: its default.
function intoOf(cwd: string): { onto: string } | { problem: string } {
  const said = git(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  if (!said.ok || !said.out) return { problem: `the branch a pull request would go into cannot be told, since origin's default branch is not known here. Set it: git -C "${cwd}" remote set-head origin --auto` }
  return { onto: said.out.replace(/^origin\//, '') }
}

// The branch checked out, the one a pull request would go into, and where they part.
export function placeOf(cwd: string): Place | { problem: string } {
  const branch = git(cwd, ['branch', '--show-current']).out
  if (!branch) return { problem: `no branch is checked out in ${cwd}, so there is none to review or push` }
  const into = intoOf(cwd)
  if ('problem' in into) return into
  const { onto } = into
  if (onto === branch) return { problem: `${branch} is checked out, which is the branch a pull request would go into: nothing is reviewed or pushed from it` }
  const base = git(cwd, ['merge-base', `origin/${onto}`, 'HEAD'])
  if (!base.ok || !base.out) return { problem: `${branch} and origin/${onto} have no commit in common here. Bring it up to date: git -C "${cwd}" fetch origin` }
  return { branch, onto, base: base.out }
}

// Why a branch may not go out into `onto`, the branch that the look named: by `now`, its pull request would go
// into another one, or that cannot be told. Null when it stays.
export const elsewhere = (now: Place | { problem: string }, onto: string): string | null =>
  'problem' in now ? now.problem : now.onto === onto ? null : `a pull request would now go into ${now.onto}, and not into ${onto}`

// Why a review with these args is of a part of the branch only: a pull request into `onto` holds every commit
// since the two part, so it must read from there, or from before. And the kit cuts each reviewer's diff to the
// files of its slice (`slices`, branch-review.js of tare 1.7.26, read 12-31-26), so every file changed must be
// in one: git is asked, with the names as the kit hands them to it. Null when all of it is read. `head`: a
// commit of the branch.
export function partOf(cwd: string, onto: string, args: unknown, head = 'HEAD'): string | null {
  const a = (args ?? {}) as { base?: unknown; head?: unknown; slices?: unknown }
  const part = (what: string): string => `${what}: it is of a part of what a pull request would hold. Review all of it with "engine -- review"`
  const from = git(cwd, ['merge-base', `refs/remotes/origin/${onto}`, head]).out
  if (typeof a.base !== 'string' || !a.base || !git(cwd, ['merge-base', '--is-ancestor', a.base, from]).ok) return part(`the review reads from ${String(a.base).slice(0, 12)} on, and the branch parts from ${onto} at ${from.slice(0, 12)}`)
  if (a.slices === undefined || a.slices === null) return null
  const files = (Array.isArray(a.slices) ? a.slices : []).flatMap((s: { files?: unknown } | null) => (Array.isArray(s?.files) ? s.files.map(String) : []))
  const changed = (only: string[]) => git(cwd, ['diff', '--name-only', '--no-renames', `${a.base}..${typeof a.head === 'string' ? a.head : head}`, '--', ...only])
  // With no file named git would take them all.
  const [all, read] = [changed([]), files.length ? changed(files) : { ok: true, out: '' }]
  if (!all.ok || !read.ok) return part("which of the branch's files the review's slices hold cannot be told")
  const held = new Set(read.out.split('\n'))
  const left = all.out.split('\n').filter((f) => f && !held.has(f))
  return left.length ? part(`${left.length} file(s) that the branch changes are in none of the review's slices, the first ${left[0]}`) : null
}

// The kit's own script, beside the wave's or in the kit installed in the repo.
export function scriptIn(kit: string): { script: string; problem: string | null } {
  const script = path.join(kit, `${REVIEW}.js`)
  return { script, problem: kitName(script) === REVIEW && fs.existsSync(script) ? null : `the kit in ${kit} has no ${REVIEW}` }
}

// The args of one review. Its folder is its own, by the head it reads. No file of it is written in the
// repo: a review's file would be a change after the commit it approves. `like`: the args of the wave
// before it, for what they say of the project and for the tasks it ran: the kit tells its reviewer that the
// range delivers the plan, and a wave is often a part of one.
export function reviewArgs(o: Place & { repo: string; plan: string; head: string; folder: string; like?: unknown }): Record<string, unknown> {
  const like = (o.like !== null && typeof o.like === 'object' ? o.like : {}) as Record<string, unknown>
  const of = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
  const workDir = `${o.folder}-review-${o.head.slice(0, 8)}`
  const tasks = Array.isArray(like.tasks) ? like.tasks.map((t) => String(of(t).task)).join(', ') : null
  return {
    ...Object.fromEntries(['trailer', 'budget', 'tier'].filter((k) => like[k] !== undefined).map((k) => [k, like[k]])),
    base: o.base, head: o.head, repoDir: o.repo, branch: o.branch, workDir, scratchRoot: path.join(workDir, 'scratch'), runLabel: `review-${o.head.slice(0, 8)}`, planPath: o.plan,
    questions: [tasks ? `The wave before this review ran task ${tasks} of the plan: is all they ask for in this range? What the plan's other tasks ask for is no missing work, and no finding.` : 'This branch may be one part of the plan: which of its tasks are in this range?'],
    // A null takes the key out of the profile the kit was stamped with.
    profile: { ...of(like.profile), review: { ...of(of(like.profile).review), artifactDir: null } },
  }
}

// ---------- the review of a wave, worked out as the wave is launched ----------
type Reviewer = Who & { seatMap: SeatMap; line: string }
export type Planned = {
  // Null when nobody reviews, or when it cannot be told who would. `line`: the command that makes it by itself.
  // `text`: the plan as it was read for this launch, and `copy`: where the wave's run keeps it for the review.
  // `instead`: who reviews where the builder's seats went to the reviewer's vendor, and that one built all of it.
  // `again`: the command that reviews it later. Where the builder may be another by then, it asks the runs who built.
  review: (Reviewer & { cap: number; script: string; plan: string; text: Buffer; copy: string; onto: string; instead: Reviewer | null; again: string }) | null
  reasons: string[] // what would stop it later, and so stops the launch now
  notes: string[]
  lines: (fell: Vendor[]) => string[] // its seats, as a look and a start print them. `fell`: whose seats go to the fallback now
  facts: () => unknown // for the digest; the script is read anew each time
  changed: () => boolean // the kit's script is another one than as the wave was launched: it lies in the repo the wave works in
}

// `map`, `script`, `args`, `runDir`: the wave's own. `options`: the run's options the review is started with too.
// `seatsOnly`: its branch may not be there yet, so it is not asked for, and no vendor is asked anything.
export async function planReview(o: {
  asked: Asked; map: SeatMap; script: string; args: unknown; plan: string | null; runDir: string; repo: string; options: Record<string, unknown>
  signIn: (v: Vendor) => Promise<SignIn>; noRoom: (v: Vendor) => string | null
  shown: { lean: boolean; permissionMode?: string; limits: LimitsRead }; seatsOnly?: boolean
}): Promise<Planned> {
  if (o.asked.by === 'none') return { review: null, reasons: [], notes: [], lines: () => ['no one reviews the whole branch before its pull request is opened (--review none)'], facts: () => 'none', changed: () => false }
  const cap = o.asked.cap ?? REVIEW_CAP
  const problems: string[] = []
  const who = whoReviews(o.map, o.asked.by)
  if ('problem' in who) problems.push(who.problem)
  const into = o.seatsOnly ? intoOf(o.repo) : placeOf(o.repo)
  const place = 'problem' in into ? into : { branch: '', base: '', ...into }
  const { script, problem } = scriptIn(path.dirname(o.script))
  if (problem) problems.push(problem)
  if (o.plan === null) problems.push('the run before kept no plan, which a review reads: name it with --plan <plan.md>')
  // Read once: what the digest is of is what is kept.
  const text = o.plan !== null && isFile(o.plan) ? fs.readFileSync(o.plan) : null
  if (o.plan !== null && !text) problems.push(noPlan(o.plan))
  // With no branch to open it into there is no pull request either, so doing without the review is no way on there.
  const said = (): string[] => [...('problem' in place ? [`the review before the pull request: ${place.problem}`] : []), ...problems.map((p) => `the review before the pull request: ${p}. Or --review none, for none`)]
  if ('problem' in who) return { review: null, reasons: said(), notes: [], lines: () => [], facts: () => null, changed: () => false }

  const reviewer = (w: Who): Reviewer => ({ ...w, seatMap: reviewSeats(w.by, w.builder), line: reviewLine({ repo: o.repo, plan: o.plan ?? '', on: w.by, then: 'pr' }) })
  const first = reviewer(who)
  const { seatMap } = first
  // The builder's seats may go to the vendor that is to review what it did not build.
  const [builds, reviews] = [VENDORS[who.builder].name, VENDORS[who.by].name]
  const goes = who.by !== who.builder && fallbackOf(o.map, who.builder)?.seat === who.by
  const instead = goes && !o.asked.by ? reviewer({ by: who.builder, builder: who.by, why: `${builds} reviews, since ${reviews} built all of it in its place` }) : null
  const notes: string[] = []
  // A vendor the wave has a seat for is checked with the wave, but for one whose seats may go to a fallback:
  // the wave then does without it, and its review does not.
  const own = vendorsIn(seatMap).filter((v) => !vendorsIn(o.map).includes(v) || fallbackOf(o.map, v))
  for (const v of o.seatsOnly ? [] : own) {
    const state = await o.signIn(v)
    if (!isSignedIn(state)) problems.push(signInRefusal(v, state))
    else {
      const no = o.noRoom(v)
      if (no) notes.push(`the review before the pull request has no room now, and ${o.options.wait ? 'waits for it' : 'is refused if it has none'} once the wave is complete: ${no}`)
    }
  }
  const args = reviewArgs({ repo: o.repo, plan: o.plan ?? '', head: '', folder: '', like: o.args, ...('problem' in place ? { branch: '', onto: '', base: '' } : place) })
  const dispatched = problem ? null : (await declaredDispatch(REVIEW, script, args)) ?? kitDispatch(REVIEW, script, args)
  const onto = 'problem' in place ? null : place.onto
  const seats = (map: SeatMap): string[] => describeSeats(map, { cap, from: 'file', dispatched, ...o.shown }).slice(1)
  const head = `the review of the whole branch, before its pull request${onto ? ` into ${onto}` : ''}: `
  const ends = `${own.includes(who.by) ? ' (--review none for none)' : ''}; cap: ${cap} paid attempts of its own`
  const lines = (fell: Vendor[]): string[] => goes && fell.includes(who.builder) ? [
    `then ${head}${builds} has no room now, so ${reviews} ${instead ? `builds. Where it built every commit of the branch, ${builds} reviews and ${reviews} fixes; else ${reviews} reviews, and the review is not independent` : 'builds and reviews: the review is not independent'}${ends}`,
    ...(instead ? [...seats(instead.seatMap), `as planned, where ${builds} builds: ${who.why}`] : []),
    ...seats(seatMap),
  ] : [
    `${goes ? 'as planned,' : 'then'} ${head}${who.why}${ends}`,
    ...seats(seatMap),
    ...(goes ? [`if ${builds}'s seats went to ${reviews}, ${reviews} reviews a branch it built in, and that is said: the review is not independent${instead ? `. But where it built every commit of the branch, ${builds} reviews and ${reviews} fixes:` : ''}`] : []),
    ...(instead ? seats(instead.seatMap) : []),
  ]
  const hash = (file: string): string | null => (fs.existsSync(file) ? hashOf(fs.readFileSync(file)) : null)
  const was = hash(script)
  // With the vendors' rows: a map may leave the model to them.
  const facts = (): unknown => ({ by: who.by, builder: who.builder, onto, script: hash(script), plan: [o.plan, text && hashOf(text)], seats: { map: seatMap, dispatched, rows: vendorsIn(seatMap).map((v) => VENDORS[v]) }, cap, options: o.options, ...(instead ? { instead: instead.seatMap } : {}) })
  return { review: o.plan === null || !text || onto === null ? null : { ...first, cap, script, plan: o.plan, text, copy: path.join(o.runDir, KEPT_PLAN), onto, instead, again: instead ? reviewLine({ repo: o.repo, plan: o.plan, on: null, then: 'pr' }) : first.line }, reasons: said(), notes, lines, facts, changed: () => hash(script) !== was }
}

// ---------- who built, by what the runs left ----------
// An attempt that built nothing: refused for usage, and the call's next one found the tree as it had, clean and
// at the same commit.
function builtNothing(lines: Line[], l: Line): boolean {
  const of = (type: string, attempt: number): Line | undefined => lines.find((x) => x.type === type && x.key === l.key && x.attempt === attempt)
  const n = Number(l.attempt)
  const [was, now] = [l.tree, of('agent_reserved', n + 1)?.tree] as Array<TreeSeen | null | undefined>
  return of('agent_end', n)?.wall === true && was?.changed === 0 && now?.changed === 0 && was.head === now.head
}

// Which vendors built the commits of base..head, with the runs that say so. `whole`: every one of those
// commits is of a run whose builders are known. A run that goes on from another, and found a tree that was not
// clean as its first call began, commits what the one before left: whoever built there built its commits too, as
// far back as that goes. A journal with a line that cannot be read, or is not there, names those it has, and `whole`
// is false: the line may be of another one. `checks`: who wrote the checks of a pair, with the pairs: its builder is
// the one it was launched with, whichever of its runs made the last call.
export function buildersOf(data: string, repo: string, base: string, head: string): { by: Map<string, string[]>; checks: Map<string, string[]>; whole: boolean } {
  const list = (range: string): string[] => git(repo, ['rev-list', range]).out.split('\n').filter(Boolean)
  const open = new Set(list(`${base}..${head}`))
  const left = new Set(open)
  const [by, checks] = [new Map<string, string[]>(), new Map<string, string[]>()]
  const add = (to: Map<string, string[]>, seat: string, run: string): Map<string, string[]> => to.set(seat, [...new Set([...(to.get(seat) ?? []), run])])
  let broken = false // a run that counts cannot be read, or not all of it
  const linesOf = (runId: string): { lines: Line[]; torn: boolean; builds: Vendor | null } | null => {
    try {
      const reg = JSON.parse(fs.readFileSync(path.join(runsDir(data), `${runId}.json`), 'utf8')) as { runDir: string }
      const folder = runFolderNow(data, runId, reg.runDir)
      const { lines, damaged, missing } = readJournalChecked(fs.readFileSync(path.join(folder, JOURNAL_FILE), 'utf8'))
      const pair = isPairScript(String(lines.find((l) => l.type === 'run_start')?.script)) ? (JSON.parse(fs.readFileSync(path.join(folder, KEPT_ARGS), 'utf8')) as { builds?: unknown }).builds : null
      return { lines, torn: damaged + missing > 0, builds: isVendor(pair) ? pair : null }
    } catch {
      return null
    }
  }
  // [vendor, run] of each that built what this run committed. `on`: the runs on the way to it.
  const built = (runId: string, { lines, torn }: { lines: Line[]; torn: boolean }, on: string[] = []): Array<[string, string]> => {
    if (torn) broken = true
    const start = lines.find((l) => l.type === 'run_start')
    const calls = lines.filter((l) => l.type === 'agent_reserved')
    const brief = isBriefScript(String(start?.script))
    const own = calls.filter((l) => (brief ? l.label !== READER_LABEL : BUILD_LABEL.test(String(l.label))) && !builtNothing(lines, l)).map((l): [string, string] => [String(l.seat), runId])
    const before = start?.follows
    if (typeof before !== 'string' || (calls[0]?.tree as TreeSeen | null | undefined)?.changed === 0 || on.includes(before)) return own
    const left = linesOf(before)
    if (!left) broken = true
    return left ? [...own, ...built(before, left, [...on, runId])] : own
  }
  let files: string[] = []
  try {
    files = fs.readdirSync(runsDir(data)).filter((f) => f.endsWith('.json'))
  } catch {
    // No run was ever registered here.
  }
  for (const f of files) {
    const runId = f.slice(0, -'.json'.length)
    const read = linesOf(runId)
    if (!read) continue // it says nothing, so its commits are of nobody known
    const added = read.lines.findLast((l) => l.type === 'files_added')
    const [from, to] = [added?.from, added?.to]
    if (typeof from !== 'string' || typeof to !== 'string' || from === to || !open.has(to)) continue
    const who: Array<[string, string]> = read.builds ? [[read.builds, runId]] : built(runId, read)
    if (read.builds) add(checks, challenger(read.builds), runId)
    if (read.torn) broken = true
    if (!who.length) continue
    for (const [seat, run] of who) add(by, seat, run)
    for (const sha of list(`${from}..${to}`)) left.delete(sha)
  }
  return { by, checks, whole: open.size > 0 && left.size === 0 && !broken }
}

// What follows an approval, for the look at a review that is named with --then.
export const goesOut = (then: Then, place: Pick<Place, 'branch' | 'onto'>): string =>
  `the commit it approves is pushed as ${place.branch}${then === 'pr' ? `, with a pull request into ${place.onto}` : ''}`

// Who built, when the runs alone settle it: one vendor, and every commit of it. Asking is better than guessing.
export function builderTold(b: { by: Map<string, string[]>; whole: boolean }): { builder: Vendor; says: string } | { problem: string } {
  const [first, ...more] = [...b.by]
  if (b.whole && first && !more.length && isVendor(first[0])) return { builder: first[0], says: `${VENDORS[first[0]].name} built every commit of it, by what run ${first[1].join(', ')} left` }
  const why = !first ? 'no run kept here made its commits' : more.length ? `more than one built it: ${[...b.by.keys()].join(', ')}` : 'not every commit of it is of a run kept here'
  return { problem: `who built this branch cannot be told (${why}): say who reviews it with --on ${NAMES}. The other one fixes` }
}

// Said at the end when the reviewer's vendor built what it reviewed, or part of it: by a fallback, for one.
export function ownWork(b: { by: Map<string, string[]> }, by: Vendor): string | null {
  const runs = b.by.get(by)
  const { name } = VENDORS[by]
  return runs ? `${name} reviewed this branch and built in it too (run ${runs.join(', ')}): the review is not independent` : null
}

// Said before such a review and after it. Its findings on those checks are of its vendor's own work.
export function ownChecks(b: { checks: Map<string, string[]> }, by: Vendor): string | null {
  const runs = b.checks.get(by)
  return runs ? `${VENDORS[by].name} reviews this branch and wrote the checks in it too (pair ${runs.join(', ')}): of those it is no second pair of eyes` : null
}

// ---------- the approval, and the push of that commit ----------
// The commit a review's run approves, or why it approves none. Read anew from what the run left: a push stands
// on the result itself, so a journal that calls it complete is not enough here, though readPrior goes by it.
export function approvedBy(p: Prior | { refused: string }): { sha: string } | { not: string } {
  if ('refused' in p) return { not: p.refused }
  if (p.root !== REVIEW) return { not: `run ${p.runId} is no review` }
  const sha = p.outcome?.head
  if (p.how !== 'returned' || p.unread || p.next !== 'nothing' || p.outcome?.what !== 'complete' || typeof sha !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha)) return { not: `review ${p.runId} did not approve` }
  if (p.result === undefined) return { not: `the result of review ${p.runId} is gone or cannot be read, and its approval stands on it: ${path.join(p.runDir, 'result.json')}` }
  return { sha: sha.toLowerCase() }
}

export type Ran = { status: number | null; out: string }
export type Runs = (cmd: string, args: string[]) => Ran
export const runIn = (cwd: string): Runs => (cmd, args) => {
  const got = spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 120_000 })
  return { status: got.status, out: `${got.stdout ?? ''}${got.stderr ?? ''}`.trim() || String(got.error ?? '') }
}

// What a launch does around the push: `stopped` is asked right before it, `pushing` is told as it begins, and
// `opening` is asked before the pull request, whether that may still be opened. So a stop knows which of the
// two it came before (stop.ts).
export type Steps = { stopped: () => Promise<boolean>; pushing: () => void; opening: () => Promise<boolean> }
// What was not done, and whether the commit is pushed all the same. `failed`: git or gh said no. `lines`: what
// is said beside it: the places that hold it back, and what to do.
export type Left = { why: string; pushed: boolean; failed?: true; lines?: string[] }
// Asked of a commit and the branch it is to be pushed as: what in it is not to go out (outgoing.ts), or null.
export type Held = (sha: string, branch: string) => { why: string; lines: string[] } | null

export const tail = (r: Ran): string => r.out.split('\n').slice(-2).join(' ')
// As `git push -u` leaves it. Nothing hangs on it.
export const track = (run: Runs, branch: string): Ran => run('git', ['branch', `--set-upstream-to=origin/${branch}`, branch])

// Opens the pull request of a commit that was pushed. gh writes its words from the commits of the branch as it
// is here by then, so one that has moved on since would send words of a commit that did not go out.
export function openPull(o: { run: Runs; say: (line: string) => void; branch: string; sha: string; onto?: string }): Left | null {
  const now = o.run('git', ['rev-parse', '--verify', `refs/heads/${o.branch}`])
  if (now.status !== 0 || now.out !== o.sha) return { why: `${o.branch} is pushed, and no pull request was opened: it has moved on here since, and what is new would be told in it`, pushed: true }
  const pr = o.run('gh', ['pr', 'create', '--fill', ...(o.onto ? ['--base', o.onto] : []), '--head', o.branch])
  if (pr.status !== 0) return { why: `${o.branch} is pushed, and no pull request was opened: ${tail(pr)}`, pushed: true, failed: true }
  o.say(`opened ${pr.out.split('\n').at(-1) ?? 'a pull request'}`)
  return null
}

// Pushes the approved commit as `branch`, and with `pr` opens a pull request, unless one is open: then the
// push updated it. HEAD and the tree are read once more first, and the commit is named in the push itself:
// what is committed after the approval does not go out, whenever it comes. Null when all of it is done.
export async function pushApproved(o: { then: Then; branch: string; onto: string; sha: string; say: (line: string) => void; run: Runs; tree: () => Tree; held: Held; steps?: Steps | undefined }): Promise<Left | null> {
  const not = (what: string): Left => ({ why: `the review approves ${o.sha.slice(0, 12)}, and the checkout ${what}`, pushed: false })
  const head = o.run('git', ['rev-parse', 'HEAD'])
  if (head.status !== 0 || head.out.toLowerCase() !== o.sha) return not(`is at ${head.status === 0 ? head.out.slice(0, 12) : 'a commit that cannot be read'}`)
  const tree = o.tree()
  if (!tree.ok || tree.paths.length) return not(tree.ok ? 'holds changes that are not in it' : 'cannot be read')
  const held = o.held(o.sha, o.branch)
  if (held) return { ...held, pushed: false }
  // Last, since the three above take a while and hear nothing: a stop that came meanwhile is let in here.
  if (await o.steps?.stopped()) return { why: 'the launch was stopped', pushed: false }
  o.steps?.pushing()
  const pushed = o.run('git', pushArgs(o.sha, o.branch))
  if (pushed.status !== 0) return { why: `the review approves ${o.branch}, and it was not pushed: ${tail(pushed)}`, pushed: false, failed: true }
  o.say(`pushed ${o.branch} at ${o.sha.slice(0, 12)}, the commit the review approves`)
  track(o.run, o.branch)
  if (o.then !== 'pr') return null
  const open = openOf(o.run('gh', ['pr', 'list', '--head', o.branch, '--base', o.onto, '--state', 'open', '--json', 'url,isCrossRepository']))
  if (open) {
    o.say(`updated ${open}, which was open already`)
    return null
  }
  if (o.steps && !(await o.steps.opening())) return { why: stoppedAtPush(o.branch), pushed: true }
  return openPull(o)
}
export const stoppedAtPush = (branch: string): string => `the launch was stopped: ${branch} is pushed, and no pull request was opened`

// The address of the pull request that is open from this repository's own branch. Null where there is none,
// or where it cannot be told: it is then opened, and gh says no to a second one.
function openOf(said: Ran): string | null {
  try {
    const all = JSON.parse(said.out) as Array<{ url?: unknown; isCrossRepository?: unknown }>
    const url = said.status === 0 ? all.find((p) => p.isCrossRepository === false)?.url : null
    return typeof url === 'string' ? url : null
  } catch {
    return null
  }
}

// A word of a printed command as PowerShell and bash both read it back. A branch that neither pair of quotes can carry
// is left to be written by hand, and so is one that is not to be said (no branch has a space in its name).
const BY_HAND = '<the branch>'
export function word(v: string): string {
  if (v.endsWith(BY_HAND) || /^[\p{L}\p{N}_./:-][\p{L}\p{M}\p{N}_./:+=@#-]*$/u.test(v)) return v
  if (!/[$`\\!"\u201c-\u201e]/.test(v)) return `"${v}"`
  return /['"\u2018-\u201b]/.test(v) ? v.replace(/^(.*:refs\/heads\/)?.*$/, `$1${BY_HAND}`) : `'${v}'`
}

// The commands that push a commit as the engine itself does, and open its pull request, for a person to run. With no
// `onto` gh takes the default branch.
export const byHand = (o: { sha: string; branch: string; onto?: string | undefined; then: Then | null; pushed: boolean }): string[] => [
  ...(o.pushed ? [] : [['git', ...pushArgs(o.sha, o.branch)]]),
  ...(o.then === 'push' ? [] : [['gh', 'pr', 'create', ...(o.onto ? ['--base', o.onto] : []), '--head', o.branch]]),
].map((words) => words.map(word).join(' '))

// What is left to do with a commit that was approved and is not out, or has no pull request. It is free, so
// it is said before any command that pays for the review again.
export function freeLines(o: { repo: string; sha: string; branch: string; onto: string; then: Then | null; pushed: boolean }): string[] {
  return [`the commit is approved, so what is left of this is free. In ${o.repo}:`, ...byHand(o).map((c) => `  ${c}`)]
}
