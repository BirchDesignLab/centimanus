// What is checked before a run's first paid call. It costs nothing and starts no seat. Every
// reason found is given, not only the first; any reason is "stopped at precondition".
//
// It knows three kinds of path in a script's args. An input must exist and be a file that can be
// read. An output's folder must exist or be creatable. A folder the run creates is created, and
// must be inside the worked repo and ignored by git, so nothing a run writes lands under the home
// folder or in a commit. Inside means where the path leads once links are followed, not only how
// it is spelled.

import fs from 'node:fs'
import path from 'node:path'
import { heldReason, namedRunDirs } from './checkout.ts'
import { JOURNAL_FILE, readJournal } from './journal.ts'
import type { Line } from './journal.ts'
import { hasContentClean, kitMerge, kitName, reviewSlices, stampedProfile, waveChildArgs, waveTaskScript } from './kit.ts'
import { git, landing, nearest, realOf, within } from './paths.ts'
import { ruleFor } from './runtime.ts'
import type { Fallback, SeatMap, SeatRule } from './runtime.ts'
import { NotStartable } from './seats/proc.ts'
import { ROOM_DEFAULTS, admit, claudeRoom, codexRoom, inForce, limitsFile, isSignedIn, signInRefusal, readLimits, signIn } from './seats/room.ts'
import type { Limits, Room, SignIn, SignInOptions } from './seats/room.ts'
import { MODEL_TIERS, isModelTier } from './seats/tiers.ts'
import { DEFAULT_VENDOR, VENDORS, VENDOR_NAMES, isLive, isVendor, rowOf } from './seats/vendors.ts'
import type { Vendor } from './seats/vendors.ts'
import { readClaudeLimits } from './budget.ts'
import { pingLine, pingName, wantsPing } from './seats/claudeping.ts'
import type { Ping } from './seats/claudeping.ts'

export type Guard = {
  data: string // the inbox's data folder
  cli: (seat: string) => string | null // the seat's program, null if absent, or a lookup error from which
  signIn?: SignInOptions
  // Told what the sign-in check said of each vendor with a seat, so a Claude seat goes by that answer.
  onSignIn?: (vendor: Vendor, state: SignIn) => void
  codexLimits: () => Limits | null
  // Codex's windows read live from its account after one of its calls, for the call's points (#91):
  // null when they cannot be read in time. Absent: no read after a call, as in every test that does
  // not name it.
  codexLive?: () => Promise<Limits | null>
  // Brings Claude's figures up to date with one small paid call when they are older than the setting
  // (claudeping.ts), signed in as the check just said. Absent: never, as in every test that does not name it.
  ping?: (signedIn: SignIn) => Promise<Ping>
  // Tells the inbox to look at the run now. Absent: the inbox finds the run by its own loop.
  post?: (runId: string) => void
  now?: () => number
}

// `continues`: the run goes on from one that ended. The tree is taken as that run left it (a
// stopped build seat leaves its work uncommitted, and the kit's own checks rule on it), and HEAD
// is not held to the args' base, which the earlier run's commits have moved past. Both are said.
export type Launch = { script: string; args: unknown; seatMap: SeatMap; cap: number; cwd: string; runDir: string; extraDirs?: string[]; seatNames: string[]; continues?: boolean
  // The folders the run will hold beside its checkout, those that are there now.
  beside?: string[]
  // The commit a branch starts from, a full sha: HEAD must be it and the tree clean, whatever
  // `continues` says, or the call it changes would find another tree than the first run's did. It
  // stands in place of the head or base the args name.
  at?: string
  // Asked as the last thing before anything is paid for or made: why this is no longer the launch that
  // was looked at (show.ts). Its reasons refuse like any other.
  confirm?: () => string[]
  // Whether the look that this start is held to said that a ping may come first. Absent: it is held to none.
  pingSaid?: boolean
  // The checks of a look: nothing is made, added to git's excludes or refreshed in its index.
  look?: boolean
  // --wait: the longest a launch with no Codex or Claude room may wait for its reset, ms. The run starts,
  // and its first call on that vendor waits at the room check as any call does (#55, #101). Absent:
  // such a launch is refused.
  waitMs?: number }

export type Checked = {
  reasons: string[]
  // Said and not refused: what a run that continues another found changed.
  notes: string[]
  top: string | null // the worked repo's top folder
  head: string | null
  branch: string | null
  seatMap: SeatMap // as settled for the whole run
  codex: Room | null // null when no rule gives Codex a seat
  claude: Room | null // null when, once Codex's seats are settled, no rule gives Claude one
  // The vendors whose window refused the launch, with the reset when it is known: one of `reasons` each.
  roomRefused?: Array<{ vendor: Vendor; until: number | null }>
  fallback: boolean // a vendor's seats went to the named fallback
  fell: Vendor[] // and whose they were
  unready: Vendor[] // may get seats later in the run, and no call could be made there now
  sameVendor: boolean // after settling, every seat is one vendor's
  marks: string[] // folders whose added files are marked at the run's end, relative to the top
}

// `repoOutputs`: outputs that must also land inside the worked repo, as a branch review's artifact.
type Paths = { inputs: string[]; outputs: string[]; makes: string[]; repoOutputs: string[] }

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0
const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

// The kit's names: a task's args, a wave's with a list of tasks, and a branch review's. Every
// file the kit reads is an input: a task's brief, the requirements, the ledger, the plan, the
// spec, the context excerpt, a wave's nested task script, a branch review's focus and slice files,
// and the report of a task already built (review only), which its reviewers read and no one
// writes. A wave's tasks are taken as the wave hands them to sdd-task, its defaults included.
// The requirements doc is the args' own, else the profile's, merged as the kit merges it: the
// args' profile over `stamped`, the profile stamped in the script that reads it (for a wave, its
// task script), where null removes a key. `name`: which kit workflow the script is, if one: a
// branch review's artifact is the profile's when the args name none.
export function pathsOf(args: unknown, stamped: unknown = null, name: string | null = null): Paths {
  const a = obj(args)
  const p: Paths = { inputs: [], outputs: [], makes: [], repoOutputs: [] }
  const each = Array.isArray(a.tasks) ? a.tasks.map((t) => waveChildArgs(a, t)) : [a]
  for (const t of each) {
    if (str(t.briefPath)) p.inputs.push(t.briefPath)
    const built = t.implemented !== undefined && t.implemented !== null
    if (str(t.reportPath)) (built ? p.inputs : p.outputs).push(t.reportPath)
  }
  for (const k of ['ledgerPath', 'planPath', 'specPath', 'contextPath', 'sddTaskPath']) if (str(a[k])) p.inputs.push(a[k] as string)
  const profile = kitMerge(stamped, a.profile)
  const doc = obj(profile.requirements).doc
  const req = str(a.requirementsDoc) ? a.requirementsDoc : str(doc) ? doc : null
  if (req) p.inputs.push(req)
  if (Array.isArray(a.focusFiles)) for (const f of a.focusFiles) if (str(f)) p.inputs.push(f)
  if (Array.isArray(a.slices)) for (const s of a.slices) if (Array.isArray(obj(s).files)) for (const f of obj(s).files as unknown[]) if (str(f)) p.inputs.push(f)
  // A branch review's artifact: the args' own, else <profile.review.artifactDir>/<branch>.md.
  const dir = obj(profile.review).artifactDir
  if (str(a.artifactPath)) p.repoOutputs.push(a.artifactPath)
  else if (name === 'branch-review' && str(dir) && str(a.branch)) p.repoOutputs.push(`${dir.replace(/\\/g, '/').replace(/\/+$/, '')}/${a.branch.split('/').join('-')}.md`)
  for (const k of ['workDir', 'scratchRoot']) if (str(a[k])) p.makes.push(a[k] as string)
  return p
}

// Inside the worked repo where it lands, through any link or junction on the way.
const landsWithin = (top: string, p: string): boolean => within(realOf(top), landing(p))
// Where a path lands, relative to the worked repo's top folder, both resolved: a short (8.3) name
// and git's full one compare as the same folder.
const landsAt = (top: string, p: string): string => path.relative(realOf(top), landing(p))

// Two names for one folder: the same once resolved, through links, and without regard to case
// on Windows.
function sameFolder(a: string, b: string): boolean {
  const [x, y] = [realOf(a), realOf(b)]
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

// Named inside the worked repo, before a link or junction on the way is followed: a folder on the
// way down to it is the top folder, however the two are spelled (a short (8.3) name or git's full
// one).
function namedWithin(top: string, p: string): boolean {
  if (within(top, p)) return true
  for (let at = path.resolve(p); ; at = path.dirname(at)) {
    if (fs.existsSync(at) && sameFolder(at, top)) return true
    if (path.dirname(at) === at) return false
  }
}

const creatable = (dir: string): boolean => {
  const n = nearest(dir)
  return n !== null && fs.statSync(n).isDirectory()
}

// Every rule of a map with its name: the default, each label's, and each changed call's, whose key is
// cut to its first eight characters.
export const rulesOf = (map: SeatMap): Array<[string, SeatRule]> => [
  ['default', map.default ?? { seat: DEFAULT_VENDOR }], ...Object.entries(map.rules ?? {}),
  ...Object.entries(map.calls ?? {}).map(([k, r]): [string, SeatRule] => [`the changed call ${k.slice(0, 8)}`, r]),
]
// The vendors that a map gives a seat.
export const vendorsIn = (map: SeatMap): Vendor[] => VENDOR_NAMES.filter((v) => rulesOf(map).some(([, r]) => r.seat === v))
// Where a vendor's seats go when it has no room, as the map names it.
export const fallbackOf = (map: SeatMap, vendor: Vendor): Fallback | undefined => map[vendor]?.fallback
// A map that would send a vendor's seats, or some of them, back to that vendor.
export const ownFallback = (map: SeatMap, vendor: Vendor): boolean => {
  const to = fallbackOf(map, vendor)
  return to !== undefined && [to, ...Object.values(to.rules ?? {})].some((r) => r.seat === vendor)
}
// The vendor whose seats came to this one, so that its own have nowhere to go. `was`: the map the run was given.
export const cameFrom = (was: SeatMap, now: SeatMap, vendor: Vendor): Vendor | undefined => {
  const sits = (map: SeatMap, v: Vendor): boolean => vendorsIn({ ...map, calls: {} }).includes(v)
  return VENDOR_NAMES.find((v) => v !== vendor && fallbackOf(was, v)?.seat === vendor && sits(was, v) && !sits(now, v))
}
// A vendor with no room, and when its window resets: null where that is not known.
export type Closed = { vendor: Vendor; until: number | null }
export const opensAt = ({ vendor, until }: Closed, now: number): string =>
  until === null ? `when ${VENDORS[vendor].name}'s window opens is not known` : `${VENDORS[vendor].name}'s window ${until > now ? 'opens' : 'opened'} at ${new Date(until).toISOString()}`
// When to go on where the seats of `first` went to `last`, and that one has no room either. A run that goes on
// begins with the seats its map names (`was`), so it is after the earlier of the two; but after the last one's
// where that has seats of its own with no fallback. `go`: what is to be done then.
export function goOnAfter(was: SeatMap, first: Closed, last: Closed, go: string, now: number): string {
  const own = vendorsIn(was).includes(last.vendor) && !fallbackOf(was, last.vendor)
  const all = own ? [last] : [first, last]
  const known = all.flatMap((c) => c.until ?? [])
  const at = Math.min(...known)
  const when = !known.length ? `once ${own ? VENDORS[last.vendor].name : 'one of them'} has room`
    : at <= now ? 'now' : `after ${own ? `${VENDORS[last.vendor].name}'s, ` : known.length > 1 ? 'the earlier of the two, ' : ''}${new Date(at).toISOString()}`
  // The inbox's row has room for 200 characters of it, and when to go on is the last of them.
  const second = (first.until ?? 0) > now && (last.until ?? 0) > now ? `${VENDORS[last.vendor].name}'s at ${new Date(last.until as number).toISOString()}` : opensAt(last, now)
  return `${opensAt(first, now)}, and ${second}. ${go} ${when}`
}
// What is wrong with the tier a rule names, or null.
export function tierReason(r: SeatRule): string | null {
  if (r.tier === undefined) return null
  if (r.model !== undefined) return `names a model ("${r.model}") and a tier ("${r.tier}"): name one of them`
  if (r.tier !== 'role' && !isModelTier(r.tier)) return `names a tier that does not exist: "${String(r.tier)}". It is ${MODEL_TIERS.slice(0, -1).join(', ')} or ${MODEL_TIERS.at(-1)}, or role for the role's own`
  return rowOf(r.seat) ? null : `names a tier, and "${r.seat}" is no vendor that has models for one`
}
// Every rule of a map and its fallbacks too, which a run may come to only in its middle.
export const everyRule = (map: SeatMap): Array<[string, SeatRule]> => [...rulesOf(map), ...VENDOR_NAMES.flatMap((v): Array<[string, SeatRule]> => {
  const to = fallbackOf(map, v)
  return to ? [[`${v}.fallback`, to], ...Object.entries(to.rules ?? {}).map(([k, r]): [string, SeatRule] => [`${v}.fallback.${k}`, r])] : []
})]
// What of a map's fallbacks an engine before #102 kept and never went by: Claude's, and the rules inside Codex's.
// A yes from before is to none of it, so it is in the digest by name (runtime.ts, modelsOf), and is left out of a
// map that such an engine kept (main.ts, asAgreed).
export const onceIgnored = ({ claude, codex }: SeatMap): Record<string, unknown> => ({
  ...(claude?.fallback ? { 'claude.fallback': claude.fallback } : {}), ...(codex?.fallback?.rules ? { 'codex.fallback.rules': codex.fallback.rules } : {}),
})
export function withoutIgnored(map: SeatMap): SeatMap {
  const out = { ...map }
  if (map.claude?.fallback) {
    const { fallback: _not, ...claude } = map.claude
    out.claude = claude
  }
  if (map.codex?.fallback?.rules) {
    const { rules: _nor, ...fallback } = map.codex.fallback
    out.codex = { ...map.codex, fallback }
  }
  return out
}
export function tierReasons(map: SeatMap): string[] {
  return everyRule(map).flatMap(([name, r]) => {
    const why = tierReason(r)
    return why ? [`the seat map's rule "${name}" ${why}`] : []
  })
}
// A changed call on a vendor: its answer must come from there, so nothing sends it to the fallback.
export const changedOn = (map: SeatMap, vendor: Vendor): boolean => Object.values(map.calls ?? {}).some((r) => r.seat === vendor)

// The map with every seat of a vendor given to the fallback, for the rest of the run. A changed call (`calls`)
// stays where it is: its answer must come from the vendor asked for. Where the fallback has rules of its own,
// each label gets the one that fits it best, so a label that was the default's may get a rule here. Whoever
// would have sent its seats to this vendor can no longer: seats go to another once, and never back.
export function swapSeats(map: SeatMap, from: Vendor, { rules, ...rest }: Fallback): SeatMap {
  const to = (label: string): SeatRule => ruleFor({ default: rest, rules: rules ?? {} }, label)
  const all = map.default ?? { seat: DEFAULT_VENDOR }
  const had = Object.entries(map.rules ?? {}).map(([k, r]) => [k, r.seat === from ? to(k) : r] as const)
  const more = Object.keys(rules ?? {}).filter((k) => !map.rules?.[k] && ruleFor(map, k).seat === from).map((k) => [k, to(k)] as const)
  const out: SeatMap = { ...map, default: all.seat === from ? rest : map.default, rules: Object.fromEntries([...had, ...more]) }
  for (const v of VENDOR_NAMES) {
    if (v === from || fallbackOf(map, v)?.seat !== from) continue
    const { fallback: _gone, ...kept } = map[v] ?? {}
    Object.assign(out, { [v]: kept })
  }
  return out
}

// The launch kept in the run folder (decision 16).
export const KEPT_ARGS = 'args.json'
export const KEPT_SEATS = 'seats.json'
// Beside them for a wave that is reviewed after: the plan as it was at the launch, which that review reads.
export const KEPT_PLAN = 'review-plan.md'
// Held by one launch from before it looks in the run folder until its journal is made.
export const CLAIM_FILE = 'launch.claim'

// Why a place cannot be resolved to where it lands: the nearest folder that exists on its way
// cannot be resolved (a link that loops, a folder that cannot be read). Null when it can. Where it
// lands is not guessed from how it is spelled.
function unresolved(p: string): string | null {
  const n = nearest(p)
  if (n === null) return 'no folder on its way exists'
  try {
    fs.realpathSync.native(n)
    return null
  } catch (e) {
    return `${n} cannot be resolved: ${message(e)}`
  }
}

// What to do about a folder refused as outside the repo, or not ignored. The folders come from the
// args (workDir, scratchRoot), --add-dir and --run-dir; the kit's args builder sets workDir.
const FIX_INSIDE = "the work folder is the args' workDir (sdd-args.mjs build --work-dir <a folder inside the repo>), the run folder is --run-dir, and any other is --add-dir; all must be inside the worked repo and git-ignored (sandbox/ is the usual place)"
const FIX_IGNORED = 'git-ignore it, for example /sandbox/ in .gitignore or .git/info/exclude; that one rule covers the run folders (sandbox/engine/<run id>) and a work folder under sandbox/ (sandbox/sdd/...)'

// Only the run folder and a link in a step's folder (bring.ts) get a local rule. Git shares info/exclude
// across linked worktrees. A link's rule has no slash at its end: git takes a symlink for a file.
export function excludeRun(top: string, relative: string, kind: 'folder' | 'link' = 'folder', env?: NodeJS.ProcessEnv): string | null {
  const common = git(top, ['rev-parse', '--git-common-dir'], env)
  if (!common.ok || !common.out) throw new Error(common.out || 'git did not name its common folder')
  const info = path.resolve(top, common.out, 'info')
  const file = path.join(info, 'exclude')
  fs.mkdirSync(info, { recursive: true })
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (fs.lstatSync(info).isSymbolicLink() || (stat && (!stat.isFile() || stat.nlink !== 1))) throw new Error(`refusing to write through a link at ${file}`)
  // A folder name is literal, even when it contains git pattern characters.
  const entry = `/${relative.replace(/[\\*?\[]/g, '\\$&')}${kind === 'folder' ? '/' : ''}`
  const before = stat ? fs.readFileSync(file, 'utf8') : ''
  if (before.split(/\r?\n/).includes(entry)) return null
  const eol = before.includes('\r\n') ? '\r\n' : '\n'
  const separator = before && !before.endsWith('\n') ? eol : ''
  fs.appendFileSync(file, separator + entry + eol)
  return entry
}

// Only the check before claiming the run folder may add an exclusion. Preflight checks it again.
// It returns true when a look only says that the start would add it.
function folderReasons(top: string, d: string, exclude?: (relative: string) => boolean | void): string[] {
  const lost = unresolved(d)
  if (lost) return [`a folder the run writes to cannot be resolved to where it lands, so it is refused: ${d} (${lost})`]
  if (!landsWithin(top, d)) {
    return [namedWithin(top, d) ? `a folder the run writes to leads outside the worked repo through a link or junction: ${d} lands at ${landing(d)}` : `a folder the run writes to is outside the worked repo: ${d}; ${FIX_INSIDE}`]
  }
  if (!creatable(d)) return [`a folder the run writes to cannot be made: ${d}`]
  const relative = landsAt(top, d).split(path.sep).join('/')
  const refused = [`a folder the run writes to is not ignored by git: ${d}; ${FIX_IGNORED}`]
  if (!relative || /[\r\n]/.test(relative) || /^\.git(\/|$)/i.test(relative)) return refused
  // The slash lets git match a directory-only rule before the folder exists.
  const ignored = () => git(top, ['check-ignore', '-q', '--', relative + '/']).ok
  if (ignored()) return []
  if (!exclude) return refused
  try {
    if (exclude(relative)) return []
  } catch (e) {
    return [`the run folder could not be added to git's info/exclude: ${d} (${message(e)})`]
  }
  return ignored() ? [] : refused
}

// Where the run folder is, checked before anything is made or written there: inside the worked
// repo where it lands, ignored by git, makeable, and named by no lock or marker. A folder a record
// names is that run's, live or dead: what it left is `clear`'s to show, so no launch writes there.
// `top`: the worked repo's top folder, when the worked folder is a checkout.
export function runFolder(cwd: string, runDir: string, data: string | null = null, launch?: { runId: string; say: (line: string) => void }): { reasons: string[]; top: string | null } {
  const found = git(cwd, ['rev-parse', '--show-toplevel'])
  if (!found.ok || !found.out) return { reasons: [`the worked folder is not a git checkout: ${cwd}`], top: null }
  const top = path.resolve(found.out)
  const exclude = launch && ((relative: string) => {
    // Share one rule only for the default location, even when cwd is below the repo top.
    const usual = path.join(realOf(cwd), 'sandbox', 'engine', launch.runId)
    const entry = excludeRun(top, landing(runDir) === usual ? path.posix.dirname(relative) : relative)
    if (entry) launch.say(`added ${entry} to git's info/exclude`)
  })
  const reasons = folderReasons(top, runDir, exclude)
  if (reasons.length || data === null) return { reasons, top }
  return { reasons: namedReasons(data, top, runDir), top }
}

// That a lock or a marker names the run folder, or a folder it is in.
function namedReasons(data: string, top: string, runDir: string): string[] {
  for (const n of namedRunDirs(data, top)) {
    if (within(landing(n.runDir), landing(runDir))) {
      return [`the run folder is run ${n.runId}'s, named by the ${n.what}: ${runDir}. No launch writes in a folder a lock or marker names: see what it left with "npm run engine -- clear ${n.runId}", or name a new folder`]
    }
  }
  return []
}

export type Claim = { file: string; drop: () => void }

// The run folder, claimed for one launch by a file only one can make, before anything in it is
// looked at or moved. The folder is made if it is not there. Dropped once the launch's journal is
// made, or the launch is refused.
export function claimFolder(runDir: string, runId: string): Claim | { refused: string } {
  const file = path.join(runDir, CLAIM_FILE)
  try {
    fs.mkdirSync(runDir, { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ runId, pid: process.pid, at: new Date().toISOString() }), { flag: 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return { refused: `the run folder could not be claimed: ${message(e)} (${file})` }
    let who = 'another launch'
    try {
      const c = JSON.parse(fs.readFileSync(file, 'utf8')) as { runId?: unknown; pid?: unknown }
      who = `launch ${String(c.runId)} (process ${String(c.pid)})`
    } catch {
      // Being written, or damaged: another launch all the same.
    }
    return { refused: `the run folder is claimed by ${who}: ${runDir}. Two launches do not share a folder: name a new one, or, if no launch is starting there, remove ${file}` }
  }
  return {
    file,
    drop: () => {
      try {
        fs.rmSync(file, { force: true })
      } catch {
        // Left: the next launch that names the folder is told whose it was.
      }
    },
  }
}

// What the run folder holds, looked at under the claim: no run, and no kept launch without its
// journal. A folder whose last launch was refused at precondition holds no run: `refused` is that
// launch's id, and its record is set aside, not in the way.
export function folderHolds(runDir: string): { reasons: string[]; refused: string | null } {
  const journal = path.join(runDir, JOURNAL_FILE)
  if (fs.existsSync(journal)) {
    let lines: Line[] = []
    try {
      lines = readJournal(fs.readFileSync(journal, 'utf8'))
    } catch {
      // Not read: it is not known to be only a refusal, so it is not set aside.
    }
    const refusedOnly = lines.some((l) => l.type === 'run_end' && l.how === 'precondition') && !lines.some((l) => l.type === 'preflight_ok')
    if (!refusedOnly) return { reasons: [`the run folder already holds a run: ${runDir}. A run is not resumed: name a new folder.`], refused: null }
    const id = lines.find((l) => l.type === 'run_start')?.runId
    return { reasons: [], refused: typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id) ? id : 'unknown' }
  }
  const reasons: string[] = []
  for (const f of [KEPT_ARGS, KEPT_SEATS, KEPT_PLAN]) {
    if (fs.existsSync(path.join(runDir, f))) reasons.push(`the run folder already holds a kept launch with no journal (${f}): ${runDir}. Name a new folder.`)
  }
  return { reasons, refused: null }
}

// An input the kit reads: a file that is there and can be read. Null when it is.
function inputReason(f: string): string | null {
  try {
    if (!fs.statSync(f).isFile()) return `an input is not a file: ${f}`
    fs.accessSync(f, fs.constants.R_OK)
    return null
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? `an input does not exist: ${f}` : `an input cannot be read: ${f} (${message(e)})`
  }
}

// The paths that make a tree not clean. For a kit that judges by content (tare 1.7.2 on) they are
// the kit's own: a stat refresh first (a line-ending restat that changes no content is then not a
// change; its failure is ignored), then what differs from HEAD, what is staged, what is unmerged
// and what is untracked and not ignored. Otherwise `git status --porcelain`, as an older kit's
// implementer reads it. Empty output is the answer in every case, so no exit code is read.
// `look`: the refresh is left out, since it takes the index's lock. The two diffs then compare by content
// themselves (diff.autoRefreshIndex, git's default).
function dirtyPaths(top: string, byContent: boolean, look = false): { ok: true; paths: string[] } | { ok: false; out: string } {
  if (!byContent) {
    const status = git(top, ['status', '--porcelain'])
    if (!status.ok) return { ok: false, out: status.out }
    return { ok: true, paths: status.out ? status.out.split('\n').map((l) => l.trim()) : [] }
  }
  if (!look) git(top, ['update-index', '-q', '--refresh'])
  const found = new Set<string>()
  for (const args of [['diff', '--name-only', '--ignore-submodules=none', 'HEAD'], ['diff', '--cached', '--name-only', '--ignore-submodules=none'], ['ls-files', '-u'], ['ls-files', '--others', '--exclude-standard']]) {
    const got = git(top, args)
    if (!got.ok) return { ok: false, out: got.out }
    // `ls-files -u` is "<mode> <object> <stage>\t<path>"; the others are a path to a line.
    for (const line of got.out.split('\n')) if (line.trim()) found.add(args[0] === 'ls-files' && args[1] === '-u' ? (line.split('\t')[1] ?? line).trim() : line.trim())
  }
  return { ok: true, paths: [...found] }
}
// The same as the script's own kit judges it: what is clean for a run is clean for the push after it (review.ts).
export type Tree = ReturnType<typeof dirtyPaths>
export const treeOf = (top: string, script: string, look?: boolean): Tree => dirtyPaths(top, kitName(script) !== null && hasContentClean(script), look)

// A vendor with no room at launch, as one line in one shape for both (#101): with --wait and its reset
// within the longest wait, the note that the run starts and its first call waits (`waits`); else the
// reason it is refused, naming the knob, the longest wait when it was past it, and --wait when the
// window resets. `fallback`: what is said of the vendor's fallback, for a refusal. `either`: when to start, where
// another's seats came to this one and that has no room either.
function noRoom(who: string, room: Room, waitMs: number | undefined, now: number, fallback: string, either?: string): { waits: boolean; line: string } {
  const until = room.until
  const at = until === undefined ? '' : new Date(until).toISOString()
  if (waitMs !== undefined && until !== undefined && until - now <= waitMs) return { waits: true, line: `${room.plain ?? room.why}: --wait, so the run starts and its first ${who} call waits for the reset at ${at}` }
  const past = waitMs !== undefined && until !== undefined ? `, and the reset at ${at} is past the longest wait (${Math.round(waitMs / 60_000)} min; --hold-max-min sets it)` : ''
  const hint = either ? `. ${either}${waitMs === undefined ? ', or add --wait: it starts now and its first call waits, where one of them opens within the longest wait (--hold-max-min)' : ''}` : waitMs === undefined && until !== undefined ? `. It resets at ${at}: add --wait to start now and let the first ${who} call wait for it` : ''
  return { waits: false, line: `${room.plain ?? room.why}${past}, and ${fallback}${room.fix ? ` ${room.fix}` : ''}${hint}` }
}

// Whether a seat's program is there and signed in: why not, or how it is. A seat that is no vendor's has no
// sign-in to ask for.
export async function canRun(seat: string, cwd: string, g: Guard): Promise<{ why: string | null; state?: SignIn }> {
  const missing = `the "${seat}" command-line program was not found on PATH`
  let bin: string | null
  try {
    bin = g.cli(seat)
  } catch (e) {
    return { why: e instanceof NotStartable ? `${missing}. ${e.message}` : missing }
  }
  if (!bin) return { why: missing }
  if (!isVendor(seat)) return { why: null }
  const state = await signIn(seat, bin, cwd, g.signIn)
  g.onSignIn?.(seat, state)
  return isSignedIn(state) ? { why: null, state } : { why: signInRefusal(seat, state) }
}

// Whether a vendor has room for a launch with this map now: by its own limits, which are the default, then
// limits.json, then what the map names.
export function roomNow(vendor: Vendor, limits: Limits | null, map: SeatMap, data: string, now: number): Room {
  const s: NonNullable<SeatMap['codex']> = map[vendor] ?? {}
  const f = inForce(readLimits(limitsFile(data))[vendor], s)
  const origin = { vendor, from: f.from }
  return isLive(vendor) ? codexRoom(limits, now, { fiveHourMax: f.budget.fiveHourMax, weeklyMax: f.budget.weeklyMax, maxAgeHours: s.maxAgeHours ?? ROOM_DEFAULTS.maxAgeHours }, origin) : claudeRoom(limits, now, f.budget, origin)
}

// The same for one call of that launch, which the run asks before each: what a call is allowed is left too. Else it
// would start and then wait. The calls that are out now are not counted, since they come back. Where the reset is
// further off than a run waits, a vendor's seats go to the fallback that the map names, so that is no reason where the
// other one has room for it. It has none where it cannot be called (`unready`).
export function roomForCall(vendor: Vendor, figures: (v: Vendor) => Limits | null, map: SeatMap, data: string, now: number, longest: number, unready: Vendor[] = []): Room {
  const limits = figures(vendor)
  const room = roomNow(vendor, limits, map, data, now)
  if (!room.ok) return room
  const f = inForce(readLimits(limitsFile(data))[vendor], map[vendor])
  const a = admit(VENDORS[vendor].name, limits, 0, now, f.budget, { vendor, from: f.from })
  if (a.ok) return room
  const to = a.until !== null && a.until - now > longest && !changedOn(map, vendor) ? fallbackOf(map, vendor) : undefined
  if (to && isVendor(to.seat) && !unready.includes(to.seat) && roomForCall(to.seat, figures, swapSeats(map, vendor, to), data, now, longest).ok) return room
  return { ...room, ok: false, why: a.why, plain: a.plain, fix: a.fix, ...(a.until === null ? {} : { until: a.until }) }
}

export async function preflight(o: Launch, g: Guard): Promise<Checked> {
  const now = (g.now ?? Date.now)()
  const reasons: string[] = []
  const notes: string[] = []
  const a = obj(o.args)

  if (!fs.existsSync(o.script)) reasons.push(`the script does not exist: ${o.script}`)
  if (!Number.isInteger(o.cap) || o.cap < 1) reasons.push('the cap on paid attempts must be a whole number of 1 or more')

  // ---------- seats, settled once for the whole run ----------
  let seatMap = o.seatMap
  const rooms: Partial<Record<Vendor, Room>> = {}
  const windows: Record<Vendor, () => Limits | null> = { claude: () => readClaudeLimits(g.data), codex: () => g.codexLimits() }
  const roomRefused: NonNullable<Checked['roomRefused']> = []
  const fell: Vendor[] = []
  // A vendor named as its own fallback would be left in its seats with no room.
  for (const v of VENDOR_NAMES.filter((x) => ownFallback(o.seatMap, x))) reasons.push(`the seat map names ${VENDORS[v].name} as ${VENDORS[v].name}'s own fallback: a fallback is for when ${VENDORS[v].name} has no room, so it must give the seats to another`)
  // One vendor's room, and with none, where its seats go: to the fallback that the map names, or nowhere, and
  // then the launch waits or is refused.
  const settle = (vendor: Vendor): void => {
    const { name } = VENDORS[vendor]
    const live = isLive(vendor)
    const room = roomNow(vendor, windows[vendor](), seatMap, g.data, now)
    rooms[vendor] = room
    if (room.ok || ownFallback(o.seatMap, vendor)) return
    const to = fallbackOf(seatMap, vendor)
    const stays = changedOn(seatMap, vendor) && (live || to !== undefined)
    const other = cameFrom(o.seatMap, seatMap, vendor)
    const said = noRoom(name, room, o.waitMs, now, other ? `${VENDORS[other].name}'s seats came to it, since ${VENDORS[other].name} has no room either (${rooms[other]?.plain ?? rooms[other]?.why})`
      : stays ? `the call this run changes is on ${name}, which never goes to a fallback` : live ? `the seat map names no fallback for ${name}'s seats` : `${name}'s seats have no fallback`,
      other && goOnAfter(o.seatMap, { vendor: other, until: rooms[other]?.until ?? null }, { vendor, until: room.until ?? null }, 'Start it again', now))
    // The developer chose to wait for it: its seats stay, a fallback named or not.
    if (said.waits) notes.push(said.line)
    else if (to && !stays) {
      fell.push(vendor)
      seatMap = swapSeats(seatMap, vendor, to)
    } else {
      reasons.push(said.line)
      roomRefused.push({ vendor, until: room.until ?? null })
    }
  }
  // Beside what keeps a vendor that got another's seats from being called: when the window of that other one opens.
  const beside = (seat: string): string => {
    const other = isVendor(seat) ? cameFrom(o.seatMap, seatMap, seat) : undefined
    return other ? `. ${VENDORS[other].name}'s seats came to it, since ${VENDORS[other].name} has no room: ${opensAt({ vendor: other, until: rooms[other]?.until ?? null }, now)}` : ''
  }
  // One whose account is asked live comes first: where its seats go settles who else has one.
  for (const vendor of vendorsIn(seatMap).filter(isLive)) settle(vendor)
  reasons.push(...tierReasons(o.seatMap))
  const rules = rulesOf(seatMap)
  for (const [name, r] of everyRule(seatMap)) {
    if (!o.seatNames.includes(r.seat)) continue
    // A script written for Claude names a Claude model and effort for each call, and a Claude rule
    // may leave them to it. Any other seat ignores the script's model, so its rule must name one or a tier, or
    // the seat would run on whatever that vendor's own settings default to. The effort may be left to
    // the script: the kit asks one for each role (#90), and the runtime takes it when a rule names none.
    if (!rowOf(r.seat)?.scriptModel && !str(r.model) && r.tier === undefined) reasons.push(`the seat map's rule "${name}" gives a seat to "${r.seat}" without naming a model`)
  }
  // In every rule of the map as it was given: a seat may go to any of them, now or in the middle of the run.
  for (const [name, r] of everyRule(o.seatMap)) if (!o.seatNames.includes(r.seat)) reasons.push(`the seat map's rule "${name}" names a seat that does not exist: "${r.seat}"`)
  const seats = new Set(rules.map(([, r]) => r.seat))
  let claudeIn: SignIn | null = null // how, when Claude has a seat in this run and is signed in
  for (const seat of seats) {
    if (!o.seatNames.includes(seat)) continue
    const { why, state } = await canRun(seat, o.cwd, g)
    if (why) reasons.push(`${why}${beside(seat)}`)
    else if (state && rowOf(seat)?.models.ping) claudeIn = state
  }

  // ---------- the checkout ----------
  const found = git(o.cwd, ['rev-parse', '--show-toplevel'])
  const top = found.ok && found.out ? path.resolve(found.out) : null
  let head: string | null = null
  let branch: string | null = null
  if (!top) reasons.push(`the worked folder is not a git checkout: ${o.cwd}`)
  // The run holds the checkout it works in, and the kit sends its agents to repoDir: one folder,
  // named the same to both. A relative repoDir would be read from wherever each agent stands.
  if (str(a.repoDir) && !path.isAbsolute(a.repoDir)) reasons.push(`the args' repoDir is relative: ${a.repoDir}. The kit's agents would read it from the folder they work in; the launch makes it absolute once`)
  else if (str(a.repoDir) && !sameFolder(a.repoDir, o.cwd)) reasons.push(`the worked folder ${o.cwd} and the args' repoDir ${a.repoDir} are not the same folder: the run would hold one checkout and the kit's agents work in the other`)
  const tasks = Array.isArray(a.tasks) ? a.tasks.map(obj) : null
  if (top) {
    const held = await heldReason(g.data, top)
    if (held) reasons.push(held)
    for (const folder of o.beside ?? []) {
      const why = await heldReason(g.data, folder)
      if (why) reasons.push(`${folder}: ${why}`)
    }
    const tree = treeOf(top, o.script, o.look)
    if (!tree.ok) reasons.push(`git status failed: ${tree.out}`)
    else if (tree.paths.length) {
      const dirty = `the tree is not clean: ${tree.paths.length} path(s) changed or untracked, the first "${tree.paths[0]}"`
      if (o.continues && o.at === undefined) notes.push(`${dirty}. It is taken as the run before left it`)
      else reasons.push(dirty)
    }
    const h = git(top, ['rev-parse', 'HEAD'])
    head = h.ok ? h.out : null
    const b = git(top, ['branch', '--show-current'])
    branch = b.ok ? b.out : null
    if (str(a.branch) && a.branch !== branch) reasons.push(`the args expect branch "${a.branch}" and the checkout is on "${branch ?? 'no branch'}"`)
    // The HEAD the workflow checks first. A task already built by hand names the head it left; a
    // wave hands its first task the same, so the wave's first task's built head counts. A branch
    // review names the branch's head, which is checked out, and its base, the merge base under it.
    // Otherwise the run starts at its base.
    const built = tasks ? obj(tasks[0]?.implemented).head : obj(a.implemented).head
    const expected = str(built) ? built : !tasks && str(a.head) ? a.head : str(a.base) ? a.base : null
    // A head a task was built at is read as the kit reads it (sdd-task's verifyHead): trimmed and
    // lowercased, at least seven characters, a prefix of git's HEAD. A shorter one the kit refuses
    // only after a paid head check, so it is refused here.
    if (o.at !== undefined) {
      if (head !== o.at) reasons.push(`the branch starts at commit ${o.at} and the checkout is at ${head ?? 'no commit that can be read'}`)
    } else if (o.continues) {
      if (expected && head && !head.startsWith(expected) && !expected.startsWith(head)) notes.push(`HEAD is ${head.slice(0, 12)}, past the args' ${expected.slice(0, 12)}: the run before, or the controller, committed since`)
    } else if (str(built)) {
      const named = built.trim().toLowerCase()
      if (head && !(named.length >= 7 && head.startsWith(named))) reasons.push(`the args expect HEAD ${built.slice(0, 12)} and the checkout is at ${head.slice(0, 12)}${named.length < 7 ? ': the kit takes a head of at least 7 characters' : ''}`)
    } else if (expected && head && !head.startsWith(expected) && !expected.startsWith(head)) reasons.push(`the args expect HEAD ${expected.slice(0, 12)} and the checkout is at ${head.slice(0, 12)}`)
    if (!tasks && !str(built) && str(a.head) && str(a.base) && !git(top, ['merge-base', '--is-ancestor', a.base, a.head]).ok) {
      reasons.push(`the args' base ${a.base.slice(0, 12)} is not an ancestor of their head ${a.head.slice(0, 12)}: a review of base..head needs the base under the head`)
    }
  }

  // ---------- paths ----------
  // A wave runs each task with its own task script, its sddTaskPath or the one in the kit it was
  // stamped from: that script is an input, and its stamped profile names the requirements.
  let reader = o.script
  if (tasks) {
    const child = waveTaskScript(o.script, o.args)
    if (child.relative) reasons.push(`the args' sddTaskPath is relative: ${String(a.sddTaskPath)}. The kit needs it absolute`)
    if (child.path) reader = child.path
  }
  const p = pathsOf(o.args, stampedProfile(reader), kitName(o.script))
  if (reader !== o.script && !p.inputs.includes(reader)) p.inputs.push(reader)
  // An input named relative is the repo's: the kit's agents work there.
  for (const f of new Set(p.inputs.map((x) => path.resolve(o.cwd, x)))) {
    const why = inputReason(f)
    if (why) reasons.push(why)
  }
  for (const f of p.outputs) if (!creatable(path.dirname(f))) reasons.push(`an output's folder cannot be made: ${path.dirname(f)}`)
  // The kit writes a repo output relative to the args' repoDir (branch-review: join(repoDir, artifact)),
  // which may be a folder inside the checkout: it is checked where the kit writes it.
  const repoBase = str(a.repoDir) ? path.resolve(o.cwd, a.repoDir) : o.cwd
  for (const f of p.repoOutputs) {
    const at = path.resolve(repoBase, f)
    const lost = unresolved(at)
    if (lost) reasons.push(`an output the run writes in the worked repo cannot be resolved to where it lands, so it is refused: ${at} (${lost})`)
    else if (top && !landsWithin(top, at)) reasons.push(`an output the run writes in the worked repo lands outside it: ${at}`)
    else if (!creatable(path.dirname(at))) reasons.push(`an output's folder cannot be made: ${path.dirname(at)}`)
  }
  if (top) {
    // Seats also get external inputs and a linked worktree's git folder. Only check extras in the checkout.
    const extras = (o.extraDirs ?? []).filter((d) => namedWithin(top, d))
    const said = (): boolean => {
      notes.push("git does not ignore the run folder yet: the start adds the run folder to git's info/exclude")
      return true
    }
    for (const d of new Set([...p.makes, o.runDir, ...extras])) reasons.push(...folderReasons(top, d, o.look && d === o.runDir ? said : undefined))
    // A folder named with --run-dir may be there already: what a start would find in it.
    if (o.look && fs.existsSync(o.runDir)) reasons.push(...namedReasons(g.data, top, o.runDir), ...folderHolds(o.runDir).reasons)
  }
  reasons.push(...(o.confirm?.() ?? []))
  if (!reasons.length && !o.look) for (const d of p.makes) fs.mkdirSync(d, { recursive: true })

  const marks = top ? [...new Set([...p.makes, o.runDir].filter((d) => landsWithin(top, d)).map((d) => landsAt(top, d).replace(/\\/g, '/')))] : []
  // Claude's figures, brought up to date when they are old: only for a launch nothing else refused, so
  // a refused one pays for nothing. A failed ping is said; the old figures stand and the run goes on.
  if (!reasons.length && claudeIn && g.ping) {
    const had = readClaudeLimits(g.data)
    const after = readLimits(limitsFile(g.data)).claude.budget.pingAfterMin
    const age = had ? Math.max(0, Math.round((now - had.at) / 60_000)) : null
    if (!wantsPing(had, now, after)) {
      // They will do.
    } else if (o.pingSaid === false) {
      reasons.push(`${age === null ? "nothing is known of Claude's windows" : `Claude's figures are ${age} min old`}, so this start would first make one small paid ${pingName()} call, and the digest given does not name one. Nothing was started. Look again with --show`)
    } else notes.push(pingLine(await g.ping(claudeIn), age))
  }
  // Claude's room, as Codex's is, on the figures as the ping left them (#101). It counts Codex's seats the
  // fallback gave to Claude.
  for (const vendor of vendorsIn(seatMap).filter((v) => !isLive(v))) settle(vendor)
  // A vendor that had no seat until Claude's went to it is checked as the others were.
  for (const vendor of vendorsIn(seatMap).filter((v) => !rooms[v])) {
    const { why } = o.seatNames.includes(vendor) ? await canRun(vendor, o.cwd, g) : { why: null }
    if (why) reasons.push(`${why}${beside(vendor)}`)
    settle(vendor)
  }
  // One that may get seats later in the run is looked at now, and what is wrong is said: it is asked again when
  // it gets them (runtime.ts). A Claude seat asks by itself as its call is made (main.ts).
  const unready: Vendor[] = []
  for (const vendor of VENDOR_NAMES.filter((v) => isLive(v) && !rooms[v] && vendorsIn(seatMap).some((x) => fallbackOf(seatMap, x)?.seat === v))) {
    const { why } = await canRun(vendor, o.cwd, g)
    if (!why) continue
    unready.push(vendor)
    notes.push(`the fallback goes to ${VENDORS[vendor].name}, and no call could be made there now: ${why}`)
  }
  const sameVendor = new Set(rulesOf(seatMap).map(([, r]) => r.seat)).size === 1
  return { reasons, notes, top, head, branch, seatMap, codex: rooms.codex ?? null, claude: rooms.claude ?? null, fallback: fell.length > 0, fell, unready, sameVendor, marks, roomRefused }
}

export type Added = { path: string; mark: 'work' | 'scripts' | null }

// Every file the run's commits added, with a mark on any under a work folder or under scripts/.
// Each commit is looked at, with renames off: a file one commit added and a later one deleted is
// listed, and so is one moved in (decision 18), and so is one a merge made that neither side had,
// as when a conflict is resolved (merges are shown against all their parents). Paths are read
// NUL-delimited and as they are, spaces included. It reports and does not rule. Null when git
// could not say.
export function addedFiles(top: string, from: string, marks: string[]): { to: string; files: Added[] } | null {
  const to = git(top, ['rev-parse', 'HEAD'])
  if (!to.ok) return null
  if (to.out === from) return { to: to.out, files: [] }
  const log = git(top, ['log', '--no-renames', '--diff-merges=combined', '--diff-filter=A', '--name-only', '--format=', '-z', `${from}..${to.out}`])
  if (!log.ok) return null
  const files = [...new Set(log.out.split('\0').filter((f) => f.length > 0))].map((f): Added => ({
    path: f,
    mark: marks.some((m) => f === m || f.startsWith(`${m}/`)) ? 'work' : f.startsWith('scripts/') ? 'scripts' : null,
  }))
  return { to: to.out, files }
}
