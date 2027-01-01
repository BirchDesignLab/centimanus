// The engine's runs for one folder, read only: which runs are registered for it (newest first), and
// for each whether it ended, how, what it came to, what it asks, and whether its owner process is
// alive. Nothing is written, no process is started; whether a process is alive is asked of an
// injected function (processAlive is the real one, a test passes its own).
//
// Whatever cannot be read is "not known" (known.ts), field by field: a run whose folder is gone is
// still listed, with every field it needs the folder for not known. It is never guessed as ended or
// as running.
//
// What the shapes are copied from, and how each was checked (probe scripts/probes/run-ends.mjs, see
// scripts/probes/README.md):
//   registration  data/engine-runs/<run id>.json = { runId, runDir, repo, lock? }: written by
//                 register() in engine/src/runtime.ts. `repo` is the worked repo's top folder (git's
//                 top level, else the launch's cwd), which for a worktree is the worktree's own folder.
//   journal       <runDir>/journal.jsonl, readJournal / readJournalChecked of engine/src/journal.ts,
//                 and the rule that a journal is a run's own only if its run_start names the run
//                 (engine/src/checkout.ts, clearReport).
//   run_end       { how, outcome?, next?, error?, reason? }: how is returned, capped, broke,
//                 interrupted, unkept, threw or precondition; outcome is from engine/src/reader.ts.
//   a review      a branch-review's next is fresh-review or adjudicate when it is not approved; its
//                 outcome's problem, residual, residualBlocking, strayArtifact, head and checkedOut, and the
//                 result's fixCommits, are read as engine/src/continue.ts branchMoved and engine/src/wave.ts
//                 whatNow read them. args.json is the run's kept args (KEPT_ARGS, engine/src/preflight.ts).
//                 One that its journal calls complete is held to its kept result as againOf there does, and
//                 approves only by that (approvedBy, engine/src/review.ts). conductor/test/approval.test.ts holds
//                 both to the engine.
//   result.json   a stopped or parked wave keeps its questions in `stop.questions`, a task's in
//                 `questions`: engine/src/continue.ts, whatNow.
//   lock          engine-locks/<hash>.json = { runId, repo, runDir, pid, startedAt, touchedAt }:
//                 engine/src/checkout.ts.
//   run id        en_<Date.now() in base 36, 8 characters><8 hex>: newRunId in engine/src/main.ts.
//   kept copy     data/engine-runs/<run id>/: the run folder's files, copied when the run ends (or at
//                 clear of a run that died) by keepRun in engine/src/keep.ts. Read in place of the run
//                 folder once that has no journal (runFolderNow there); the registration still names
//                 the run folder.
// The conductor never imports engine/: these are copied, and if the engine's change, change these.
//
// Which runs belong to a folder: the registration's `repo` and the folder are the same place, by the
// engine's own comparison (checkout.ts `same` and paths.ts `landing`: resolved through links and
// short names, compared without regard to case). A run in a worktree is registered under the
// worktree, so a program's folder must be the folder the wave was run in.

import fs from 'node:fs'
import path from 'node:path'
import { known, message, notKnown } from './known.ts'
import type { Known } from './known.ts'

// A review that is not approved: `why` in the engine's words, and what a `continue` of it takes. `args`:
// `same`, bare, the branch is at the head the run's args name; `new`, --args only, since the branch is
// past it (`head`, where that is known) or no args were kept; `either`, it cannot be told.
export type Review = { why: string; args: 'same' | 'new' | 'either'; head: string | null }
// The two nexts of a run that say a review is not approved. Each is a reason and asks no question.
export const notApproved = (next: string | null): boolean => next === 'fresh-review' || next === 'adjudicate'

export type Run = {
  runId: string
  // The run's journal has its last line (run_end). False: it has not ended yet, or died.
  ended: Known<boolean>
  // run_end's `how` when it ended; null while it has not.
  how: Known<string | null>
  // run_end's `reason`: why the engine itself ended it, which says when to go on where that was a window. Left
  // out where it gives none.
  why?: string
  // What the run came to as the kit's reader worded it (outcome.what: complete, parked or stopped);
  // null when it has not ended or its script has no reader.
  what: Known<string | null>
  // The questions a stopped or parked run asks of the developer; empty for any other, and for a review
  // that is not approved, whose words are in `review`.
  asks: Known<string[]>
  // Whether the process that owns the run is alive. A run that ended has no owner: false.
  ownerAlive: Known<boolean>
  // run_end's `next` (what the script's reader said to do next: answer, new-wave, rule, nothing,
  // fresh-review, adjudicate); null when it has none or the run has not ended.
  next: Known<string | null>
  // run_end's outcome.stopPoint: where a stopped run stopped; null when it names none.
  stopPoint: Known<string | null>
  // There for a review that is not approved, and for no other run.
  review?: Review
  // The command that has the run's branch reviewed, there for a wave whose launch was to do that next. Left
  // out for any other.
  toReview?: string
  // There for a branch review whose journal could be read, however it ended. Left out, the run is no review
  // or is not known to be one.
  isReview?: true
  // There for a run of a wave whose journal could be read, however it ended.
  isWave?: true
  // There for a branch review that ended. `head`: the commit its result is about. `all`: every one it is known to
  // have had, with the one it was given and the one it ended at.
  commits?: { head: string | null; all: string[] }
  // There for a branch review that came to complete.
  approval?: Approval
}

// What an approval stands on. `sha`: the commit that the review's kept result approves, the one its journal names,
// or null where that result is not there. The rest is of what it read: from which commit its args have it read on,
// whether they cut it into slices, and whether the engine itself saw to it that it reads all of what a pull request
// into origin's default branch would hold: it starts no review that it is to push after on anything less (`partOf`,
// engine/src/review.ts), and says so in the launch (`goesOn`). `began`: when the run was made (ms), which is before the
// engine looked at that for the last time. Null where it goes on from another, by itself too: it keeps that one's args, and
// they were held to the branch as it was then.
export type Approval = { sha: string | null; base: string | null; sliced: boolean; held: boolean; began: number | null }

export type RunsFrom = {
  // The inbox's data folder (the engine's `dataDir()`): its engine-runs folder holds the registrations.
  data: string
  // Whether a process with this pid is alive. Defaults to processAlive.
  isAlive?: (pid: number) => boolean
}

// Copy of `alive` in engine/src/budget.ts. A pid can be reused by another process after the owner
// died, so a run whose owner died long ago may read as alive; the answer is as good as a pid is.
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: it is there, and not ours to signal.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// ---------- the same folder ----------

// Copies of realOf, nearest and landing in engine/src/paths.ts and `same` in engine/src/checkout.ts.
const realOf = (p: string): string => {
  try {
    return fs.realpathSync.native(p)
  } catch {
    return path.resolve(p)
  }
}
function nearest(p: string): string | null {
  let at = path.resolve(p)
  for (;;) {
    if (fs.existsSync(at)) return at
    const up = path.dirname(at)
    if (up === at) return null
    at = up
  }
}
function landing(p: string): string {
  const abs = path.resolve(p)
  const n = nearest(abs)
  return n ? path.join(realOf(n), path.relative(n, abs)) : abs
}
export const sameFolder = (p: string): string => landing(p).replace(/\\/g, '/').toLowerCase()

// ---------- reading ----------

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

type Line = { seq: number; type: string; [k: string]: unknown }

// Copy of readJournalChecked in engine/src/journal.ts: the whole lines (text after the last newline
// is a write in progress), how many cannot be read, and how many line numbers are missing.
function readJournal(text: string): { lines: Line[]; damaged: number; missing: number } {
  const parts = text.split('\n')
  const lines: Line[] = []
  for (const line of parts.slice(0, -1)) {
    if (!line.trim()) continue
    try {
      const v: unknown = JSON.parse(line)
      if (v !== null && typeof v === 'object' && Number.isInteger((v as Line).seq)) lines.push(v as Line)
    } catch {
      // torn or damaged: not a line
    }
  }
  const written = parts.slice(0, -1).filter((l) => l.trim()).length + (parts.at(-1)?.trim() ? 1 : 0)
  const seqs = new Set(lines.map((l) => l.seq))
  const top = lines.reduce((m, l) => Math.max(m, l.seq), 0)
  let missing = 0
  for (let n = 1; n <= top; n++) if (!seqs.has(n)) missing += 1
  return { lines, damaged: written - lines.length, missing }
}

// left: the commit that was checked out as the run ended (`files_added`, engine/src/runtime.ts).
type Seen = { start: Line; end: Line | undefined; root: string; left: string | null }

// The run's own journal, or why it tells nothing.
function journalOf(runDir: string, runId: string): Known<Seen> {
  let text: string
  try {
    text = fs.readFileSync(path.join(runDir, 'journal.jsonl'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return notKnown(fs.existsSync(runDir) ? `its journal is not in its run folder ${runDir}` : `its run folder is gone: ${runDir}`)
    return notKnown(`its journal could not be read: ${message(e)}`)
  }
  const read = readJournal(text)
  const start = read.lines.find((l) => l.type === 'run_start')
  if (!start) return notKnown('its journal has no start line that can be read')
  if (start.runId !== runId) return notKnown(`the journal in its folder is run ${String(start.runId)}'s, not run ${runId}'s: another launch wrote there`)
  const end = read.lines.find((l) => l.type === 'run_end')
  // Without its last line a damaged or gapped journal may have lost it: not known to have no end.
  if (!end && (read.damaged > 0 || read.missing > 0)) return notKnown(`its journal is incomplete (${read.damaged} line(s) cannot be read, ${read.missing} line number(s) are missing), so it is not known whether it ended`)
  // The script's own name, as the run wrote it, or its file's when it wrote none: as readPrior of
  // engine/src/continue.ts has it.
  const trail = read.lines.find((l) => l.type === 'workflow_start')?.trail
  const root = typeof trail === 'string' ? trail : String(start.script ?? '').split(/[\\/]/).at(-1)?.replace(/\.js$/, '') ?? ''
  const to = read.lines.findLast((l) => l.type === 'files_added')?.to
  return known({ start, end, root, left: typeof to === 'string' ? to : null })
}

function pidFromLock(lock: unknown, runId: string): number | null {
  if (typeof lock !== 'string') return null
  try {
    const v = obj(JSON.parse(fs.readFileSync(lock, 'utf8')))
    return v && v.runId === runId && typeof v.pid === 'number' ? v.pid : null
  } catch {
    return null
  }
}

function resultOf(runDir: string): Known<Obj> {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(runDir, 'result.json'), 'utf8'))
    // A brief's result is its seat's text: it has no questions list, and what it asks is the outcome's.
    if (typeof raw === 'string') return known({})
    const v = obj(raw)
    return v ? known(v) : notKnown('its result.json is not an object')
  } catch (e) {
    return notKnown(`its result.json could not be read: ${(e as NodeJS.ErrnoException).code === 'ENOENT' ? 'it is not there' : message(e)}`)
  }
}

// Copy of runFolderNow in engine/src/keep.ts: the run folder while its journal is there, else the
// copy kept under engine-runs when that has one, else the run folder. `fileId` is the registration's
// own file name without .json, which RUN_FILE has checked: never a path read from a file.
function folderNow(data: string, fileId: string, runDir: string): string {
  if (fs.existsSync(path.join(runDir, 'journal.jsonl'))) return runDir
  const kept = path.join(data, 'engine-runs', fileId)
  return fs.existsSync(path.join(kept, 'journal.jsonl')) ? kept : runDir
}

const shaOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : null)

// A run's kept args, or null where they are not there or cannot be read.
function argsOf(runDir: string): Obj | null {
  try {
    return obj(JSON.parse(fs.readFileSync(path.join(runDir, 'args.json'), 'utf8')))
  } catch {
    return null
  }
}
// The commit that a review's kept args name, or null where they name none.
const givenTo = (runDir: string): string | null => shaOf(argsOf(runDir)?.head)

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const isMinor = (f: unknown): boolean => obj(f)?.severity === 'minor'
/**
 * The commit that a review's kept result approves, or null where it approves none. Copy of `review` and `doubt` in
 * engine/src/reader.ts, as far as an approval goes: an approve is one only with everything it stands on.
 */
export function approvedIn(r: Obj): string | null {
  const { artifactPath: at, artifactWritten: written, findings, residual } = r
  const whole = (at === null || (typeof at === 'string' && at.trim() !== '')) && typeof written === 'boolean' && Array.isArray(findings) && Array.isArray(residual)
  const stopped = ['stopped', 'strayArtifact', 'problem', 'stopPoint'].some((k) => r[k] !== undefined) || ['escalated', 'questions'].some((k) => r[k] !== undefined && !(Array.isArray(r[k]) && r[k].length === 0))
  if (r.verdict !== 'approve' || !whole || stopped || (at !== null) !== written || !residual.every(isMinor)) return null
  if (r.fixCommits === undefined ? !findings.every(isMinor) : !Array.isArray(r.fixCommits)) return null
  const sha = shaOf(r.reviewedSha)
  return sha !== null && SHA.test(sha) ? sha : null
}

// Why a review is not approved, and what a `continue` of it takes, from the run's end, its kept args and
// its result.
function reviewOf(runDir: string, next: string, outcome: Obj): Review {
  const left = typeof outcome.residual === 'number' ? outcome.residual : null
  const said = typeof outcome.problem === 'string' && outcome.problem ? outcome.problem : null
  const words = next === 'adjudicate'
    ? [`${left === null ? '' : `${left} `}finding(s) left${typeof outcome.residualBlocking === 'number' ? `, ${outcome.residualBlocking} of them critical or important` : ''}`, ...(said ? [said] : [])]
    : [said ?? (outcome.stopPoint === 'minorsOnly' ? 'only minor findings, and no fix pass ran' : 'a fresh review is needed')]
  if (typeof outcome.strayArtifact === 'string') words.push(`it reports a stray artifact: ${outcome.strayArtifact}`)
  const why = words.join('; ')

  const result = resultOf(runDir)
  const commits = result.known && Array.isArray(result.value.fixCommits) ? result.value.fixCommits : []
  const lastFix = obj(commits.at(-1))?.sha
  const at = typeof outcome.head === 'string' ? outcome.head : null
  const out = typeof outcome.checkedOut === 'string' ? outcome.checkedOut : null
  const past = out ?? at ?? (typeof lastFix === 'string' ? lastFix : null)
  // With none the engine takes only new args.
  const named = givenTo(runDir)
  if (named === null || out !== null || commits.length > 0 || (at !== null && !at.toLowerCase().startsWith(named))) return { why, args: 'new', head: past }
  // At the head its args name, or it names none: then only a result with no fix commit can tell.
  return { why, args: at !== null || result.known ? 'same' : 'either', head: null }
}

function readRun(reg: Obj, runId: string, isAlive: (pid: number) => boolean, data: string, fileId: string): Run {
  const runDir = typeof reg.runDir === 'string' ? folderNow(data, fileId, reg.runDir) : reg.runDir
  if (typeof runDir !== 'string') {
    const why = 'its registration names no run folder'
    return { runId, ended: notKnown(why), how: notKnown(why), what: notKnown(why), asks: notKnown(why), ownerAlive: notKnown(why), next: notKnown(why), stopPoint: notKnown(why) }
  }
  const seen = journalOf(runDir, runId)
  const alive = (pid: number | null, none: string): Known<boolean> => (pid === null ? notKnown(none) : known(isAlive(pid)))
  if (!seen.known) {
    // Nothing is known of the end. Its owner may still be asked of by its lock, if that is there.
    return { runId, ended: seen, how: seen, what: seen, asks: seen, ownerAlive: alive(pidFromLock(reg.lock, runId), seen.why), next: seen, stopPoint: seen }
  }
  const { start, end, root, left } = seen.value
  const script = root === 'branch-review' ? { isReview: true as const } : root === 'sdd-wave' ? { isWave: true as const } : {}
  if (!end) {
    const pid = typeof start.pid === 'number' ? start.pid : pidFromLock(reg.lock, runId)
    return { runId, ended: known(false), how: known(null), what: known(null), asks: known([]), next: known(null), stopPoint: known(null), ownerAlive: alive(pid, 'no pid is kept for it: its start names none and its lock is not there'), ...script }
  }
  const how: Known<string | null> = typeof end.how === 'string' ? known(end.how) : notKnown('its last line names no way it ended')
  const outcome = obj(end.outcome)
  let what: Known<string | null> = known(typeof outcome?.what === 'string' ? outcome.what : null)
  // An engine before 12-23-26 called an approval complete with its artifact reported unwritten. One since
  // counts what is left (`residual`) in every review it calls complete, so without the count the word is
  // the old engine's.
  if (root === 'branch-review' && what.known && what.value === 'complete' && typeof outcome?.residual !== 'number') what = notKnown('it is a review called complete by an engine that could not tell an approval whose artifact was not written: the engine\'s wait command reads its result again')
  let approval: Approval | undefined
  if (root === 'branch-review' && end.how === 'returned' && what.known && what.value === 'complete') {
    const result = resultOf(runDir)
    const sha = result.known ? approvedIn(result.value) : null
    if ((sha === null || sha !== shaOf(outcome?.head)) && fs.existsSync(path.join(runDir, 'result.json'))) what = notKnown('its journal calls the review approved, and its kept result does not say the same')
    else {
      const args = argsOf(runDir)
      approval = { sha: end.next === 'nothing' ? sha : null, base: shaOf(args?.base), sliced: (args?.slices ?? null) !== null, held: obj(start.launch)?.goesOn === true, began: typeof start.follows === 'string' ? null : madeAt(runId) }
    }
  }
  const review = end.how === 'returned' && outcome && typeof end.next === 'string' && notApproved(end.next) ? reviewOf(runDir, end.next, outcome) : undefined
  let asks: Known<string[]> = known([])
  if (!review && what.known && (what.value === 'stopped' || what.value === 'parked')) {
    const result = resultOf(runDir)
    if (!result.known) asks = result
    else {
      const stop = obj(result.value.stop)
      const questions = strings((stop && Object.keys(stop).length ? stop : result.value).questions)
      // A brief has no questions list: what it asks, or what it left (#110), is the outcome's problem.
      asks = known(questions.length || typeof outcome?.problem !== 'string' ? questions : [outcome.problem])
    }
  }
  // Copy of the reading in readPrior of engine/src/continue.ts: next is end.next when a string, the
  // stop point is outcome.stopPoint when a string.
  const next: Known<string | null> = known(typeof end.next === 'string' ? end.next : null)
  const stopPoint: Known<string | null> = known(typeof outcome?.stopPoint === 'string' ? outcome.stopPoint : null)
  // `launch.review` as main.ts of engine/src writes it.
  const toReview = obj(start.launch)?.review
  const head = shaOf(outcome?.head)
  const commits = root === 'branch-review' ? { commits: { head, all: [...new Set([givenTo(runDir), head, shaOf(outcome?.checkedOut), shaOf(left)].filter((c) => c !== null))] } } : {}
  return { runId, ended: known(true), how, ...(typeof end.reason === 'string' && end.reason ? { why: end.reason } : {}), what, asks, ownerAlive: known(false), next, stopPoint, ...(typeof toReview === 'string' ? { toReview } : {}), ...script, ...commits, ...(approval ? { approval } : {}), ...(review ? { review } : {}) }
}

// `en_` and eight base-36 characters of Date.now(): when the run was made. Null for an id of any
// other shape, which then sorts as oldest.
// Copy of newRunId in engine/src/main.ts: `en_`, Date.now() in base 36 (8 characters), 4 random bytes
// as hex. A .json file in engine-runs of any other name is not a registration.
export const RUN_FILE = /^en_[0-9a-z]{8}[0-9a-f]{8}\.json$/

export const madeAt = (runId: string): number | null => {
  const m = /^en_([0-9a-z]{8})/.exec(runId)
  const t = m ? parseInt(m[1] as string, 36) : NaN
  return Number.isFinite(t) ? t : null
}

// The runs registered for a folder, newest first (by the time in the run's id, then by id). Not
// known as a whole when the registrations cannot be listed, or when any one cannot be read: it might
// be this folder's, and a run that cannot be seen is never taken for no run. A data folder that has
// no engine-runs folder yet is a machine on which no run was ever registered: none.
//
// Two kinds of file in engine-runs are not read. A name that is not a run id's (RUN_FILE) is not a
// registration. A registration whose run folder is gone and whose lock file is gone too is a run that
// cannot be running (the engine removes the lock when it gives the checkout back) and has nothing to
// continue: it is skipped, unless the engine kept a copy of its folder (keep.ts), which is read in its
// place. A folder gone with the lock still there is kept, owner and end not known.
export function runsFor(folder: string, o: RunsFrom): Known<Run[]> {
  const dir = path.join(o.data, 'engine-runs')
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fs.existsSync(o.data) ? known([]) : notKnown(`the data folder ${o.data} is not there`)
    return notKnown(`the registered runs could not be listed in ${dir}: ${message(e)}`)
  }
  const want = sameFolder(folder)
  const mine: { runId: string; reg: Obj; fileId: string }[] = []
  for (const n of names.filter((x) => RUN_FILE.test(x)).sort()) {
    let reg: Obj | null
    try {
      reg = obj(JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')))
    } catch (e) {
      return notKnown(`the registration ${n} could not be read: ${message(e)}`)
    }
    if (!reg || typeof reg.runId !== 'string' || typeof reg.repo !== 'string') return notKnown(`the registration ${n} is not { runId, repo, ... }`)
    const fileId = n.slice(0, -'.json'.length)
    const kept = fs.existsSync(path.join(dir, fileId, 'journal.jsonl'))
    if (typeof reg.runDir === 'string' && !fs.existsSync(reg.runDir) && !kept && (typeof reg.lock !== 'string' || !fs.existsSync(reg.lock))) continue
    if (sameFolder(reg.repo) === want) mine.push({ runId: reg.runId, reg, fileId })
  }
  mine.sort((a, b) => (madeAt(b.runId) ?? -1) - (madeAt(a.runId) ?? -1) || (a.runId < b.runId ? 1 : a.runId > b.runId ? -1 : 0))
  return known(mine.map((m) => readRun(m.reg, m.runId, o.isAlive ?? processAlive, o.data, m.fileId)))
}
