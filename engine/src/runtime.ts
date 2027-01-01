// Runs a workflow script outside any vendor's app. The script is handed the functions Claude
// Code's Workflow tool gives it (agent, parallel, pipeline, phase, log, workflow) and `args`, and
// each agent() call is one headless run of a seat. Everything that happens goes into the run's
// journal. Call keys use the script's prompt before the engine adds its instructions.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { callsOut, keepClaudeLimits, markOut, readClaudeLimits } from './budget.ts'
import { TOUCH_MS, keep, release, take, touch } from './checkout.ts'
import type { Holding, Lock } from './checkout.ts'
import { JOURNAL_FILE, Journal, hashOf, keyOf } from './journal.ts'
import { keepRun } from './keep.ts'
import { modelTierOf } from './kit.ts'
import type { Ask, Dispatched } from './kit.ts'
import { loadWorkflow } from './load.ts'
import { Meter, usedLines } from './points.ts'
import type { Flight, Points, Used } from './points.ts'
import { refusedDir, runsDir, stopFile } from './paths.ts'
import { spaced } from './post.ts'
import { KEPT_ARGS, KEPT_PLAN, KEPT_SEATS, addedFiles, cameFrom, canRun, claimFolder, everyRule, fallbackOf, folderHolds, goOnAfter, onceIgnored, opensAt, preflight, runFolder, swapSeats, tierReasons, vendorsIn } from './preflight.ts'
import type { Checked, Claim, Closed, Guard, Launch } from './preflight.ts'
import { isPairScript } from './pair.ts'
import { ACCOUNT_FILE, REVIEW, pairEnd, readPair, readResult, reviewEnd } from './reader.ts'
import { MESSAGE_FILE, READ_ONLY_NOTE, commitForSeat, commitModeOf, engineCommits, engineNote, headOf, isBriefScript, keepLeft, readOnlyCall, reportCommit, treeAt, webCall, worktreeNote } from './seatcommit.ts'
import type { Finish } from './seatcommit.ts'
import { beatLine } from './seats/heartbeat.ts'
import type { Beat } from './seats/heartbeat.ts'
import { admit, inForce, isUsageWall, limitsFile, readLimits, refusal, wallNamed, wallUntil } from './seats/room.ts'
import type { Budget, Limits, RoomSettings } from './seats/room.ts'
import { isModelTier } from './seats/tiers.ts'
import type { ModelTier } from './seats/tiers.ts'
import type { Seat, SeatResult } from './seats/types.ts'
import { DEFAULT_VENDOR, VENDORS, VENDOR_NAMES, isLive, isVendor, rowOf } from './seats/vendors.ts'
import type { Vendor } from './seats/vendors.ts'
import { CONTEXT_SAID, feedbackWriter } from './signals.ts'
import type { Writer } from './signals.ts'

// Which seat runs an agent, chosen by the label the script gives it: an exact label first, then
// the longest `prefix*` that fits, then the default. A rule may also replace the model or effort
// the script asked for; a seat that is not Claude ignores the script's Claude model. In place of a
// model it may name a tier (seats/tiers.ts), or `role`: the tier the call's own ask comes to (kit.ts,
// modelTierOf). Never both (preflight.ts, tierReasons).
export type SeatRule = { seat: string; model?: string; tier?: ModelTier | 'role'; effort?: string }
// Where a vendor's seats go for the rest of the run when it has no room: one rule, and over it a rule for each label
// that needs its own, looked up as a map's are (preflight.ts, swapSeats).
export type Fallback = SeatRule & { rules?: Record<string, SeatRule> }
// `codex`: what counts as room for Codex. `fallback`, under either vendor: where its seats go when it has none.
// `claude`, and the same names under `codex`: how far each vendor's windows may be filled and what
// one call is allowed (seats/room.ts, Budget).
// `calls`: the rule for one call, by its key (journal.ts, keyOf), looked at before any label. A
// branch changes one call this way (`engine branch`), and as it is part of the map it is in the kept
// `seats.json`, so a run that continues the branch still carries it. `prompt` is sent in place of the
// script's own; the key is still made from the script's. Such a call never falls back, and one refused
// for usage that cannot be made again ends the run.
export type CallRule = SeatRule & { prompt?: string }
export type SeatMap = { default?: SeatRule; rules?: Record<string, SeatRule>; calls?: Record<string, CallRule>; codex?: Partial<RoomSettings> & Partial<Budget> & { fallback?: Fallback }; claude?: Partial<Budget> & { fallback?: Fallback } }

export type AgentOpts = { label?: string; model?: string; effort?: string; tier?: string; schema?: unknown; phase?: string; [k: string]: unknown }

// The first call of a script that the run before does not answer, as a walk is handed it. `key` and
// `label` are null for a call with no label, which is never matched.
export type Walked = { key: string | null; trail: string; label: string | null; prompt: string }

// What a branch changed of the run it follows, kept in its first line as it is given. `n`: the call's
// number in that run. `commit`: where the branch starts, a full sha; `how`: worked out from that run's
// journal, or named by the developer. `was` and `now`: the call's seat before and after. `prompt`:
// whether its prompt was changed; the words are in the seat map (`calls`).
export type Branch = { n: number; label: string; key: string; commit: string; how: 'journal' | 'named'; was: SeatRule; now: SeatRule; prompt: boolean }

// What a script of the engine's own is given beside agents (pair.ts): free steps, which the engine does by itself
// and the journal keeps as it keeps calls, and a folder of its own for each call. Only the top script gets it.
export type Own = {
  step: (name: string, input: unknown, c: StepContext) => Promise<StepEnd>
  // Of a call, by its label and what the script gave with it, asked right before it is made and never for one that is
  // answered from the run before; or of a step, with no `opts`.
  place: (name: string, opts?: AgentOpts) => Place
  // Asked once however the run ends, when nothing it started can still be at work, and before the checkout is
  // given back. What it says is noted, and what it hands to `keep` is in the journal as the end of a step of that
  // name, for the run that goes on.
  end: (keep: (name: string, output: unknown) => void) => string[]
  // The folders it works in beside the run's checkout, those that are there now: held from the run's start as that is.
  beside?: () => string[]
}
// `known`: false when what it came to cannot be told. It is then done again by a run that goes on from this one,
// and is counted with the calls that failed. `anew`: known, and done again there all the same. `unended`: it left
// a process that the engine could not end.
export type StepEnd = { output: unknown; known: boolean; anew?: boolean; unended?: boolean }
// `claim`: takes a folder that the step made for this run, as its checkout was taken. It throws where it cannot be had.
export type StepContext = { signal: AbortSignal; started: (pid: number, command: string, cwd: string) => void; log: (line: string) => void; claim: (folder: string) => Promise<void> }
// `aside`: what the seat is given to write its answer to, and its raw output, lie outside the run's folder while it
// works, so that no path into that is told to it. They are in the run's folder once it is back.
// `noSession`: as a seat is asked it (seats/types.ts).
export type Place = { cwd: string; writable: boolean; aside?: boolean; noSession?: boolean }

export type RunSpec = {
  runId: string
  script: string
  args: unknown
  argsFile: string | null
  seats: Record<string, Seat>
  seatMap: SeatMap
  // The most paid attempts this run may make. Reached, the run ends; the script is told nothing.
  cap: number
  runDir: string
  cwd: string
  extraDirs: string[]
  // The worked folder is a linked worktree, where a Codex seat cannot commit (seatcommit.ts): its
  // build calls are told not to, and the engine commits for them when they return. Only for the
  // kit's own commit modes: in a brief's `engine` mode the engine commits for any build seat, in
  // any folder, whatever this says.
  seatCommits?: boolean
  own?: Own
  timeoutMs: number
  say: (line: string) => void
  // The most agents at once. Four, until a real wave says otherwise.
  maxAtOnce?: number
  // Ends the run in the ordinary way: the seats it started are ended and their calls come back failed.
  signal?: AbortSignal
  // With a guard the run is checked before anything is paid for, owns its checkout while it runs,
  // and is made known to the inbox. Without one (tests of the runtime alone) only the launch
  // itself is checked.
  guard?: Guard
  // Keep the launch in the run folder: the args as `args.json` and the seat map as `seats.json`,
  // written once the folder is checked. `run_start` then names `args.json` as its `argsFile`,
  // relative: the file beside the journal, wherever the two are moved together.
  keep?: boolean
  // The plan that a review after this run will read, as the launch read it: kept in the run folder before
  // anything is paid for (KEPT_PLAN). One that cannot be kept refuses the launch.
  plan?: Buffer
  // How often the checkout's lock is touched. TOUCH_MS unless a test says otherwise.
  touchMs?: number
  // Handed the run's way of noting a promise nothing waited for, once the run has its journal.
  // Only a process that runs one run sets it (main.ts), with one catch of its own for the
  // process: a run installs none, so one run never notes another's.
  strays?: (note: (e: unknown) => void) => void
  // The run goes on from one that ended (`engine continue`); `follows` names it.
  follows?: string
  // What that run's calls returned, by key. A call whose key is here is answered from it and not
  // paid for, until the first call that is not, as the vendor's own resume does. From then on
  // every call runs: what comes after a call that ran again cannot be taken from before it.
  replay?: Map<string, unknown>
  // The run follows another and takes nothing from it (a fresh review): it is checked as a first launch
  // is, the tree clean and HEAD the one its args name.
  fresh?: boolean
  // The run is a branch of the one `follows` names, from one of its calls (`branch.key`). The first
  // call it must pay for has to be that one, and the seat map has to name its seat (`calls`): any
  // other ends the run before anything is reserved. A checked branch starts exactly at `branch.commit`.
  branch?: Branch
  // A free walk to the first call `replay` does not answer: it is handed over and the run ends,
  // interrupted, before a slot, a room check or a reservation. No seat is called. Without `replay`
  // that is the first call. It takes no guard, as a checked launch may ping and registers its run.
  walk?: (call: Walked) => void
  // What the launch was given beyond its args and seats, kept in the run's first line, so a run
  // that continues this one is started the same way.
  launch?: Record<string, unknown>
  // The run's own name for the inbox's row, kept in the run's first line: a brief's, for one. Without
  // it the row is named by the script.
  name?: string
  // The longest a call waits for a window to reset when the vendor refuses it for usage and the seat map
  // names no fallback for that vendor (#101). Past it, or with no reset known, the call fails as any other.
  holdMaxMs?: number
  // --wait: a launch with no Codex or Claude room starts when the reset is within holdMaxMs, and its
  // first call on that vendor waits for it (#55, #101).
  wait?: boolean
  // Why this is not the launch that was looked at (show.ts, --expect), asked before anything is paid for
  // and once more when the run has its checkout, from where nobody else's run can change it. A reason
  // refuses the launch.
  confirm?: () => string[]
  pingSaid?: boolean // preflight.ts
  // Told that the run is registered, before its first call (--run-id-file). One that throws ends the run
  // there: whoever started it could not know which run it became.
  registered?: { file: string; write: () => void }
  // How long past the reset a held call waits. A minute unless a test says otherwise.
  holdSpareMs?: number
  // How often a call that may not start yet looks at the windows again. LOOK_MS unless a test says otherwise.
  lookMs?: number
  // How often a running call says it is alive (#112). BEAT_MS unless a test says otherwise.
  beatMs?: number
}

// How often a running call prints its heartbeat: elapsed time, tools so far, the last one's name.
export const BEAT_MS = 60_000

// How often a call that may not start yet looks again.
const LOOK_MS = 20_000
// A room check takes the vendor's last reading instead of reading again while it is this fresh: the
// read at a Codex call's end is the one the next call's check would make (#91).
export const REUSE_MS = 30_000

// How often a run looks whether it was asked to end (stop.ts).
const STOP_LOOK_MS = 1000

// Five and a half hours: Codex's short window, and a little.
export const HOLD_MAX_MS = 5.5 * 3_600_000

const GO_ON = 'Go on from this run'

// Waits, unless the run is ended first.
const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    if (signal.aborted) return done()
    const stop = (): void => {
      clearTimeout(t)
      done()
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      done()
    }, ms)
    signal.addEventListener('abort', stop, { once: true })
  })

export const MAX_AT_ONCE = 4

// `threw`: the script threw. `unkept`: the script returned something that cannot be kept (a
// BigInt, an object that holds itself, a function, a symbol). `broke`: the engine itself failed.
// What the script did is in its own `workflow_end` either way. `interrupted` has a reason when the
// engine ended the run on its own account, not the developer's.
export type RunEnd =
  | { how: 'returned'; result: unknown; finish?: Finish } // `finish`: only a brief has one (seatcommit.ts)
  | { how: 'threw'; error: string }
  | { how: 'unkept'; error: string }
  | { how: 'broke'; error: string }
  | { how: 'precondition'; reasons: string[] }
  | { how: 'capped' }
  | { how: 'interrupted'; reason?: string }

export function ruleFor(map: SeatMap, label: string, key?: string): SeatRule {
  const call = key === undefined ? undefined : map.calls?.[key]
  if (call) return call
  const rules = map.rules ?? {}
  const exact = rules[label]
  if (exact) return exact
  const prefix = Object.keys(rules)
    .filter((k) => k.endsWith('*') && label.startsWith(k.slice(0, -1)))
    .sort((a, b) => b.length - a.length)[0]
  return (prefix ? rules[prefix] : undefined) ?? map.default ?? { seat: DEFAULT_VENDOR }
}

// The model and effort a call is sent with: the one place a rule and what the call asks for meet, for
// the run and for all that is shown before it. A tier's own effort counts only where neither names one.
export function sentOf(rule: SeatRule, ask: Ask): { model?: string; effort?: string } {
  const row = rowOf(rule.seat)
  // A Claude seat with no model of its own goes by the script; one asked in tiers alone is sent its tier.
  const own = row?.scriptModel && !rule.model && !ask.model ? ask.tier : undefined
  const tier = rule.tier === 'role' ? modelTierOf(ask) : (rule.tier ?? own)
  const fills = isModelTier(tier) ? row?.tiers[tier] : undefined
  return { model: fills?.model ?? rule.model ?? (row?.scriptModel ? ask.model : undefined), effort: rule.effort ?? ask.effort ?? fills?.effort }
}

// The models a launch would really send, for its digest (show.ts): each call the kit says it makes, for
// each rule that names a tier what fills it now, since a map that names one keeps no model, and for one that
// leaves the model to the script what a tier asked there would get. And the ping that may come first. And what an
// older engine would not have gone by, so that no look of one holds a start that does.
export const modelsOf = (map: SeatMap, dispatched: Dispatched | null): unknown => ({
  calls: (dispatched ?? []).flatMap((p) => p.roles.flatMap((d) => d.labels.map((label) => [label, sentOf(ruleFor(map, label), d)]))),
  tiers: everyRule(map).flatMap(([name, r]) => {
    const row = rowOf(r.seat)
    if (r.tier === undefined) return row?.scriptModel && !r.model ? [[name, row.tiers]] : []
    return [[name, r.tier === 'role' ? row?.tiers : row?.tiers[r.tier]]]
  }),
  pings: [...new Set(everyRule(map).map(([, r]) => rowOf(r.seat)?.models.ping ?? null))],
  ...(Object.keys(onceIgnored(map)).length ? { fallbacks: onceIgnored(map) } : {}),
})

// What is wrong with a launch itself, when no guard checks the rest.
export function launchReasons(o: Pick<RunSpec, 'seats' | 'seatMap' | 'cap' | 'script'>): string[] {
  const reasons: string[] = []
  if (!fs.existsSync(o.script)) reasons.push(`the script does not exist: ${o.script}`)
  if (!Number.isInteger(o.cap) || o.cap < 1) reasons.push('the cap on paid attempts must be a whole number of 1 or more')
  for (const [name, rule] of everyRule(o.seatMap)) if (!o.seats[rule.seat]) reasons.push(`the seat map's rule "${name}" names a seat that does not exist: "${rule.seat}"`)
  return [...reasons, ...tierReasons(o.seatMap)]
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 40)
// What a thrown value says. Some cannot be made text at all (an object with no prototype has no
// way to be a string): that is said, instead of a second throw from the saying.
export const message = (e: unknown): string => {
  try {
    return e instanceof Error ? e.message : String(e)
  } catch {
    return 'a value that cannot be shown as text'
  }
}
// The same, with where it was thrown when it says.
const described = (e: unknown): string => {
  try {
    return e instanceof Error ? (e.stack ?? e.message) : String(e)
  } catch {
    return message(e)
  }
}
// A call the engine will not make, or whose run is being ended, is never answered: the script is
// not handed a null it would read as an agent's failure.
const hang = () => new Promise<never>(() => {})

type State = {
  o: RunSpec
  seatMap: SeatMap // as settled at the start, and then as it is once seats went to a fallback
  away: Map<Vendor, number | null> // those whose seats went to a fallback, and when their window opens, where that is known
  // The reset each vendor named as it refused a call for usage: no call is made there before it, whatever its figures
  // say. Kept only where the map given names a fallback: with none, each call finds out for itself, as it always did.
  shut: Map<Vendor, number>
  asked: Set<Vendor> // those whose program and sign-in were looked at: every one with a seat at the start
  journal: Journal
  reserved: number // paid attempts written down, against the cap
  calls: number // agent calls, for folder names and default labels
  ending: 'capped' | 'interrupted' | 'broke' | null // the engine is ending the run; no new call is made
  reason: string | null // why the engine ended it, when it was not the developer
  error: string | null // what broke, when the engine itself failed while the run was going
  fail: (e: unknown) => void // the engine itself failed: the run ends broke, and the script is told nothing
  closing: boolean // the run's end is being written: no call and no child workflow is admitted
  stop: AbortController // ends the seats that are running
  pending: number // calls and child workflows the script started that have not come back, a call waiting for a slot included
  flying: number // calls reserved and not yet ended
  active: number // slots in use
  waiting: Array<() => void>
  idle: Array<() => void>
  ended: () => void
  root: string // the top script's own name
  unended: number // seat processes the engine gave up on ending: they may still be running
  kept: number // slots held by those processes: they count against the limit while they may run
  replay: Map<string, unknown> | null // the run before's results, until the first call that is not among them
  interrupt: (reason: string) => void // the engine ends the run on its own account
  finish: Finish // what a brief's calls came to in the tree; empty for every other run
  meter: Meter // each vendor's readings of its windows and its calls, for each call's points and the run's totals (#91)
  signals: Writer | null // the run's feedback signals (signals.ts): a checked run's only
  treeUnread: boolean // a call's tree could not be read, and that has been said
  claim: StepContext['claim']
}

// A call or a child workflow is over as far as the run's count goes.
function settle(st: State): void {
  st.pending -= 1
  if (st.pending === 0) for (const done of st.idle.splice(0)) done()
}

// Runs the script, and once the run is over, however it ended, keeps a copy of its folder under
// the data folder (keep.ts), so a worktree removed later takes nothing of its record with it.
export async function run(o: RunSpec): Promise<RunEnd> {
  if (o.walk && o.guard) throw new Error('a walk takes no guard: a checked launch may ping, which is paid, and registers its run')
  try {
    return await runOnce(o)
  } finally {
    if (o.guard) keepAtEnd(o.guard.data, o)
  }
}

// The one place the engine's own process sees a run's end, whichever way it ended. A copy that
// fails loses only itself: it is said, and the run ends as it would have. A run that wrote nothing
// of its own in its folder (refused before its journal was made) has nothing kept, and nothing said.
function keepAtEnd(data: string, o: RunSpec): void {
  try {
    const k = keepRun(data, o.runId, o.runDir)
    if ('failed' in k) o.say(`the run's record could not be kept in the data folder: ${k.failed}; it is still in ${o.runDir}`)
  } catch (e) {
    o.say(`the run's record could not be kept in the data folder: ${message(e)}; it is still in ${o.runDir}`)
  }
}

// A request to end, taken away. One that cannot be removed (held open for a moment) changes nothing for the run.
function removeRequest(file: string): void {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    // Left: it is tried again as the run ends.
  }
}

// What the checks before the first paid call are asked.
const checksOf = (o: RunSpec): Launch => ({
  script: o.script, args: o.args, seatMap: o.seatMap, cap: o.cap, cwd: o.cwd, runDir: o.runDir, extraDirs: o.extraDirs, seatNames: Object.keys(o.seats), continues: Boolean(o.follows) && !o.branch && !o.fresh,
  ...(o.own?.beside ? { beside: o.own.beside() } : {}), ...(o.branch ? { at: o.branch.commit } : {}), ...(o.confirm ? { confirm: o.confirm } : {}), ...(o.pingSaid === undefined ? {} : { pingSaid: o.pingSaid }), ...(o.wait ? { waitMs: o.holdMaxMs ?? HOLD_MAX_MS } : {}),
})

// The checks of a run and nothing of the run: no ping, no post, no run folder, no lock and no record.
export async function look(o: RunSpec & { guard: Guard }): Promise<Checked> {
  const { ping: _ping, post: _post, ...free } = o.guard
  return preflight({ ...checksOf(o), look: true }, free)
}

async function runOnce(o: RunSpec): Promise<RunEnd> {
  const g = o.guard
  const scriptHash = fs.existsSync(o.script) ? hashOf(fs.readFileSync(o.script)) : null
  // The run folder is checked before anything is written to it, or it is made: a folder outside
  // the worked repo where it lands, not ignored, or named by a lock or marker is refused with
  // nothing made or written in it. Then it is claimed, so no other launch looks in it or writes
  // there until this one's journal is made; then what it holds is looked at. A folder holding a
  // run is refused. What a launch refused there before left is set aside under its own id, so it
  // is not in the way. A launch refused for its folder is recorded under the inbox's data folder.
  let claim: Claim | null = null
  if (g) {
    const refuse = (reasons: string[], top: string | null): RunEnd => {
      for (const r of reasons) o.say(`stopped at precondition: ${r}`)
      const at = recordRefusal(g.data, o, scriptHash, reasons, top)
      if (at) o.say(`the refused launch is recorded for the inbox in ${at}`)
      return { how: 'precondition', reasons }
    }
    const where = runFolder(o.cwd, o.runDir, g.data, o)
    if (where.reasons.length) return refuse(where.reasons, where.top)
    const got = claimFolder(o.runDir, o.runId)
    if ('refused' in got) return refuse([got.refused], where.top)
    claim = got
    const holds = folderHolds(o.runDir)
    if (holds.reasons.length) {
      claim.drop()
      return refuse(holds.reasons, where.top)
    }
    if (holds.refused) {
      try {
        const aside = setAside(o.runDir, holds.refused)
        o.say(`the run folder held a launch that was refused (${holds.refused}); what it left is set aside in ${aside}`)
      } catch (e) {
        claim.drop()
        return refuse([`what a refused launch (${holds.refused}) left in the run folder could not all be set aside: ${message(e)}. Its journal is moved last, so naming the folder again finishes the move`], where.top)
      }
    }
    if (o.plan) {
      try {
        fs.writeFileSync(path.join(o.runDir, KEPT_PLAN), o.plan, { flag: 'wx' })
      } catch (e) {
        claim.drop()
        return refuse([`the plan could not be kept in the run folder for the review: ${message(e)}`], where.top)
      }
    }
  }
  // The launch is kept (decision 16): what the run was given, as it was given. The claim is held
  // until the journal has its first line.
  const argsFile = o.keep ? KEPT_ARGS : o.argsFile
  // A checked run writes its feedback signals as its journal takes each line, from the first, so a
  // run that dies leaves what it had (signals.ts). A run with no guard has no data folder, and writes none.
  const signals = g ? feedbackWriter({ data: g.data, runId: o.runId, cwd: o.cwd, say: o.say }) : null
  const journal = ((): Journal => {
    try {
      if (o.keep) {
        fs.mkdirSync(o.runDir, { recursive: true })
        fs.writeFileSync(path.join(o.runDir, KEPT_ARGS), JSON.stringify(o.args ?? null, null, 2))
        fs.writeFileSync(path.join(o.runDir, KEPT_SEATS), JSON.stringify(o.seatMap, null, 2))
      }
      const j = new Journal(o.runDir)
      if (signals) j.onWrite = (line) => signals.line(line)
      j.write('run_start', { runId: o.runId, script: o.script, scriptHash, cwd: o.cwd, argsFile, seatMap: o.seatMap, cap: o.cap, pid: process.pid, ...(o.follows ? { follows: o.follows } : {}), ...(o.branch ? { branch: o.branch } : {}), ...(o.launch ? { launch: o.launch } : {}), ...(o.name ? { name: o.name } : {}) })
      return j
    } finally {
      claim?.drop()
    }
  })()
  const now = g?.now ?? Date.now

  // A launch the checks refused is made known to the inbox, with no lock (decisions d7 and d17, RC-2):
  // its row is under "Needs you" with the reasons. Seen 12-17: launches Codex's room refused were
  // never seen there. A registration that cannot be written is said; the refusal stands either way.
  const stop = (reasons: string[], top: string | null = null): RunEnd => {
    journal.write('preflight_failed', { reasons })
    journal.write('run_end', { how: 'precondition' })
    for (const r of reasons) o.say(`stopped at precondition: ${r}`)
    if (g) {
      try {
        register(g.data, o.runId, o.runDir, top ?? o.cwd, null)
      } catch (e) {
        o.say(`the refused launch could not be made known to the inbox: ${message(e)}`)
      }
    }
    return { how: 'precondition', reasons }
  }

  // Every reading of a vendor's windows the run takes goes through the meter, the check at the
  // run's start included: that one is the run's first, when Codex is read live.
  const meter = new Meter(now)
  let checked: Checked | null = null
  let holding: Holding | null = null
  // What the run holds besides, by the same lock.
  const beside: Holding[] = []
  let hold: StepContext['claim'] = async () => {}
  if (g) {
    const seen: Guard = { ...g, codexLimits: () => {
      const l = g.codexLimits()
      meter.look('codex', l)
      return l
    } }
    checked = await preflight(checksOf(o), seen)
    if (checked.reasons.length) {
      // A vendor's window that refused the launch is signalled before the refusal's own lines.
      const at = now()
      for (const h of checked.roomRefused ?? []) signals?.held({ at: new Date(at).toISOString(), vendor: h.vendor, minutes: h.until === null ? null : (h.until - at) / 60_000, refused: true })
      return stop(checked.reasons, checked.top)
    }
    const lock: Lock = { runId: o.runId, repo: checked.top as string, runDir: o.runDir, pid: process.pid, startedAt: new Date(now() - process.uptime() * 1000).toISOString(), touchedAt: new Date(now()).toISOString() }
    // Another run can have taken the checkout since it was looked at. Listening on its pipe settles it.
    const got = await take(g.data, lock)
    if ('refused' in got) return stop([got.refused])
    hold = async (folder) => {
      const h = await take(g.data, { ...lock, repo: folder, touchedAt: new Date(now()).toISOString(), beside: lock.repo })
      if ('refused' in h) throw new Error(`${folder}: ${h.refused}`)
      beside.push(h)
    }
    const moved: string[] = []
    for (const folder of o.own?.beside?.() ?? []) await hold(folder).catch((e: unknown) => moved.push(message(e)))
    // The last look at what was seen, now that no other run can work here.
    if (!moved.length) moved.push(...(o.confirm?.() ?? []))
    if (moved.length) {
      for (const h of [...beside, got]) {
        const back = await release(h)
        if (back.how === 'failed') moved.push(`the checkout is not given back: ${back.error}. See it with "npm run engine -- clear ${o.runId}"`)
      }
      return stop(moved, checked.top)
    }
    holding = got
  } else {
    const reasons = launchReasons(o)
    if (reasons.length) return stop(reasons)
  }

  // From here the run owns its checkout. Whatever goes wrong, the run's last line is written, the
  // touching stops, and the checkout's pipe is let go. Its lock is removed as well, unless a seat
  // may still be running or the lock is no longer this run's.
  const held = holding
  let beat: NodeJS.Timeout | null = null
  let asked: NodeJS.Timeout | null = null
  const lost = new Set<Holding>()
  const nameOf = (h: Holding): string => (h === held ? 'the checkout' : `the second folder ${h.lock.repo}`)
  let ended!: () => void
  const engineEnd = new Promise<void>((done) => (ended = done))
  const st: State = {
    o, seatMap: checked?.seatMap ?? o.seatMap, away: new Map(checked?.fell.map((v) => [v, checked?.[v]?.until ?? null])), shut: new Map(), asked: new Set(vendorsIn(checked?.seatMap ?? o.seatMap)), journal, reserved: 0, calls: 0, ending: null, reason: null, error: null, fail: () => {}, closing: false, stop: new AbortController(),
    pending: 0, flying: 0, active: 0, waiting: [], idle: [], ended, root: '', unended: 0, kept: 0, replay: o.replay ?? (o.walk || o.branch ? new Map() : null), interrupt: () => {}, finish: { commits: [], left: [] }, meter, signals, treeUnread: false, claim: hold,
  }
  // The seats running are ended, and no new call is made. By the developer, or with a reason when
  // the engine does it on its own account. A run already at its cap and ended by the developer
  // stays capped. A checkout found taken keeps its reason, whatever ending began first, except
  // the engine's own failure.
  const interrupt = (reason: string | null): void => {
    st.stop.abort()
    if (st.ending === 'broke') return
    if (reason ? st.reason !== null : st.ending !== null) return
    st.ending = 'interrupted'
    if (reason) st.reason = reason
    o.say(`${reason ?? 'the run is being ended'}: the seats it started are ended first`)
    if (st.flying === 0) setImmediate(st.ended)
  }
  // The engine itself failed while the run was going: its journal would not take a line. The
  // seats running are ended, nothing new is made, and the run ends broke once they are back. The
  // script is not told: nothing is thrown into it and no call is answered.
  st.fail = (e: unknown): void => {
    st.stop.abort()
    if (st.ending === 'broke') return
    st.ending = 'broke'
    st.error = `the engine broke: ${described(e)}`
    o.say(`the engine broke: ${message(e)}. The seats it started are ended first`)
    if (st.flying === 0) setImmediate(st.ended)
  }
  st.interrupt = (reason) => interrupt(reason)
  const onSignal = (): void => interrupt(null)

  // Stops the touching and gives the checkout back, once, before the run's last line: so a
  // checkout that cannot be given back is said in the journal as well as on the console. The
  // pipe is let go on every way out. The records are not removed while a seat may still be
  // working in the checkout (one the engine could not end, or one still out when the engine
  // broke): the marker is left saying why, so a take is refused though the lock file was lost
  // too. A lock that is no longer this run's is not removed: a record that no process owns is
  // not taken over. `clear` lists those calls, and releases the checkout on the developer's word.
  let giving: Promise<void> | null = null
  const giveBack = (): Promise<void> => (giving ??= givingBack())
  const givingBack = async (): Promise<void> => {
    if (beat) clearInterval(beat)
    const noted = (line: string): void => {
      try {
        if (!journal.closed) journal.write('log', { trail: st.root, message: line })
      } catch {
        // Nothing more can be written; it is still said.
      }
      o.say(line)
    }
    if (o.own && st.unended === 0 && st.flying === 0) {
      try {
        for (const line of o.own.end((name, output) => void journal.write('step_end', { key: name, name, ms: 0, output, known: true, anew: true }))) noted(line)
      } catch (e) {
        noted(`what the run left in its folders could not be looked at: ${message(e)}`)
      }
    }
    if (!held) return
    const clear = `See it with "npm run engine -- clear ${o.runId}${lost.has(held) ? ` --cwd "${held.lock.repo}"` : ''}", then release it with --release`
    const mayRun = st.unended > 0
      ? `${st.unended} ${o.own ? '' : 'seat '}process(es) the engine could not end may still be running`
      : st.flying > 0 ? `${st.flying} call(s) were still out when the engine broke, and their processes may still be running` : null
    // The checkout last: a run that has let go of it holds nothing any more.
    for (const h of [...beside, held]) {
      let m: string | null = null
      if (mayRun) {
        const unwritten = await keep(h, mayRun)
        const marker = unwritten ? ` Its marker could not be rewritten (${unwritten}); the one written when the run began is left.` : ''
        m = lost.has(h)
          ? `${nameOf(h)} is not given back: ${mayRun}, and its lock file was lost (deleted or replaced by hand). The marker in the checkout's git folder is left, so the checkout is not taken until it is cleared.${marker} ${clear}`
          : `${nameOf(h)} is not given back: ${mayRun}.${marker} ${clear}`
      } else {
        const r = await release(h)
        if (r.how === 'failed') m = `${nameOf(h)} is not given back: ${r.error}. ${clear}`
        else if (r.how === 'not held' && !lost.has(h)) m = `${nameOf(h)}'s lock was not this run's at its end (${r.why}; changed by hand), so nothing was removed`
      }
      if (m !== null) noted(m)
    }
  }

  try {
    // A promise nothing waited for, as the process's one catch hands it here: noted, and the run
    // goes on.
    o.strays?.((e) => {
      const m = `a promise nothing waited for failed: ${message(e)}`
      o.say(m)
      try {
        if (!journal.closed) journal.write('log', { trail: st.root, message: m })
      } catch (e2) {
        // The journal would not take it: the engine is failing, and the run ends broke.
        st.fail(e2)
      }
    })

    if (held && checked && g) {
      register(g.data, o.runId, o.runDir, held.lock.repo, held.file)
      try {
        o.registered?.write()
      } catch (e) {
        interrupt(`the run's id could not be written to ${o.registered?.file} (${message(e)}), so the run is ended before its first call`)
      }
      // `stop` can find the run from here: its request is taken away, and the run ends as by Ctrl+C.
      const request = stopFile(g.data, o.runId)
      asked = setInterval(() => {
        // One that comes as the run ends by itself is its launch's to take, when that goes on after it.
        if (!fs.existsSync(request) || (st.closing && o.launch?.goesOn)) return
        clearInterval(asked as NodeJS.Timeout)
        removeRequest(request)
        interrupt(null)
      }, STOP_LOOK_MS)
      // From here the inbox can find the run. Each line after this asks it to look, a burst as one.
      const post = g.post
      if (post) {
        const say = spaced(() => post(o.runId))
        journal.onWrite = (line) => {
          signals?.line(line)
          if (line.type === 'run_end') say.now()
          else say.soon()
        }
      }
      // A touch that finds the lock is no longer this run's ends the run. While this run lives no
      // other can take its checkout, so only a hand can have deleted or replaced the lock: the run
      // stops all the same. A touch that only failed to write is said, and is not counted as a touch.
      let failing = false
      beat = setInterval(() => {
        let failed = false
        for (const h of [held, ...beside]) {
          const t = touch(h, now())
          if (t === 'lost') {
            if (beat) clearInterval(beat)
            lost.add(h)
            interrupt(`${nameOf(h)} was taken: its lock is no longer this run's (deleted or replaced by hand), and it is not touched from here`)
            return
          }
          failed ||= t === 'failed'
        }
        if (failed && !failing) o.say("the checkout's lock could not be touched; it is tried again at each touch. While it fails, the lock's last touch grows old")
        if (!failed && failing) o.say("the checkout's lock is touched again")
        failing = failed
      }, o.touchMs ?? TOUCH_MS)
      journal.write('preflight_ok', {
        repo: held.lock.repo, head: checked.head, branch: checked.branch, seatMap: checked.seatMap,
        codex: checked.codex, claude: checked.claude, fallback: checked.fallback, sameVendor: checked.sameVendor,
      })
      for (const n of checked.notes) {
        journal.write('log', { trail: '', message: n })
        o.say(n)
      }
      for (const v of checked.fell) o.say(`${VENDORS[v].name} has no room (${checked[v]?.why}): its seats go to the fallback for the whole run${checked.sameVendor ? ', so the checks are same-vendor' : ''}`)
    }

    if (o.signal?.aborted) interrupt(null)
    else o.signal?.addEventListener('abort', onSignal, { once: true })

    const script: Promise<RunEnd> = runWorkflow(st, o.script, o.args, 0, '', 0).then(
      (result) => ({ how: 'returned', result }),
      (e: unknown) => ({ how: 'threw', error: described(e) }),
    )
    let end = await Promise.race([script, engineEnd.then((): RunEnd => ({ how: 'capped' }))])
    // Calls and child workflows the script did not wait for are still part of the run: their
    // ends go in before the run's. One that ends can start another, so the count is looked at
    // again after every wake. Once nothing is left, the run waits one turn of the event loop: a
    // promise the script, or the last thing to end, left failing is handed over then, so it is
    // noted before the run's last line. Whatever that turn started is waited for in its turn.
    for (;;) {
      while (!st.ending && st.pending > 0) await Promise.race([new Promise<void>((done) => st.idle.push(done)), engineEnd])
      await new Promise((done) => setImmediate(done))
      if (st.ending || st.pending === 0) break
    }
    // From here nothing new is admitted: a call or child started now is refused, and said.
    st.closing = true
    if (st.ending) {
      // The seats still out are back, or said they could not be ended, before the run's last line.
      if (st.flying > 0) await engineEnd
      if (st.ending === 'capped') end = { how: 'capped' }
      else if (st.ending === 'broke') end = { how: 'broke', error: st.error as string }
      else end = { how: 'interrupted', ...(st.reason ? { reason: st.reason } : {}) }
    }

    // The result is kept whole, and before the run's last line. One that JSON cannot hold as it is
    // (a BigInt, an object that holds itself, or anywhere in it a function, a symbol, undefined in
    // an array, a number that is not finite, a Map or a Set) is not kept: the run ends unkept, saying where,
    // and the script's own end still says it returned.
    if (end.how === 'returned') {
      let text: string | undefined
      let why = end.result === undefined ? null : unjsonable(end.result)
      if (why === null) {
        try {
          text = JSON.stringify(end.result ?? null, null, 2)
        } catch (e) {
          why = message(e)
        }
      }
      if (text === undefined) end = { how: 'unkept', error: `the script's result could not be kept: ${why ?? 'it has no JSON'}` }
      else fs.writeFileSync(path.join(o.runDir, 'result.json'), text)
    }
    if (end.how === 'threw' || end.how === 'unkept') fs.writeFileSync(path.join(o.runDir, 'result.json'), JSON.stringify({ error: end.error }, null, 2))
    // Then it is read, if a reader knows it.
    const pair = isPairScript(o.script)
    const read = end.how !== 'returned' ? null : pair ? readPair(end.result) : readResult(st.root, end.result)
    // A review is held to the commit checked out now, while the run still has the checkout.
    // A pair is held to its account.
    const account = path.join(o.runDir, ACCOUNT_FILE)
    const reading = end.how !== 'returned' ? null : st.root === REVIEW ? reviewEnd(read, headOf(o.cwd)) : pair ? pairEnd(read, end.result, fs.existsSync(account) ? fs.readFileSync(account, 'utf8') : null) : read
    // What a brief's calls came to in the tree, when it has anything to say.
    const finish = st.finish.commits.length || st.finish.left.length || st.finish.moved?.length ? st.finish : null
    if (end.how === 'returned' && finish) end = { ...end, finish }

    // Every file the run's commits added. Reported, not ruled on.
    if (checked?.top && checked.head) {
      const added = addedFiles(checked.top, checked.head, checked.marks)
      journal.write('files_added', added ? { from: checked.head, to: added.to, files: added.files } : { from: checked.head, to: null, files: null })
      for (const f of added?.files.filter((x) => x.mark) ?? []) o.say(`added by a commit, to look at: ${f.path} (${f.mark === 'work' ? 'under a work folder' : 'under scripts/'})`)
    }

    await giveBack()
    // What each vendor was used for: said, and kept in the run's last line for a reader to quote.
    const used = st.meter.totals()
    for (const line of usedLines(used)) o.say(line)
    journal.write('run_end', {
      how: end.how,
      ...('error' in end ? { error: end.error } : {}),
      ...(end.how === 'interrupted' && end.reason ? { reason: end.reason } : {}),
      ...(reading ? { outcome: reading.outcome, next: reading.next } : {}),
      ...(finish ? { finish } : {}),
      ...(Object.keys(used).length ? { used } : {}),
    })
    return end
  } catch (e) {
    // The engine itself broke. The run still gets its last line, as one the engine broke; what the
    // script did, if it ran, is in its own end. A failure already met while the run was going is
    // the one said.
    st.closing = true
    st.stop.abort()
    const error = st.error ?? `the engine broke: ${described(e)}`
    await giveBack()
    let used: Used = {}
    try {
      used = st.meter.totals()
      for (const line of usedLines(used)) o.say(line)
    } catch {
      // Not said; the run's end still is.
    }
    try {
      if (!journal.closed) journal.write('run_end', { how: 'broke', error, ...(Object.keys(used).length ? { used } : {}) })
    } catch {
      // Nothing more can be written.
    }
    return { how: 'broke', error }
  } finally {
    st.closing = true
    o.signal?.removeEventListener('abort', onSignal)
    if (asked && g) {
      clearInterval(asked)
      // One that came as the run ended by itself: nobody will look for it any more, but for a launch that goes on.
      if (!o.launch?.goesOn) removeRequest(stopFile(g.data, o.runId))
    }
    await giveBack()
  }
}

// How a file is moved. A test may replace it to make a move fail.
export const folderOps = { rename: (from: string, to: string): void => fs.renameSync(from, to) }

// What a refused launch left in a run folder (its kept launch and its journal), moved under
// `refused-<its id>`. Returns where. The journal goes last: a move cut short leaves it where it
// was, so the next launch that names the folder finds the refused launch again, and finishes the
// move into the same place (one with no journal yet). The journal names its kept args as the file
// beside it, which moves with it.
function setAside(runDir: string, id: string): string {
  const base = path.join(runDir, `refused-${id}`)
  let to = base
  for (let n = 2; fs.existsSync(path.join(to, JOURNAL_FILE)); n++) to = `${base}-${n}`
  fs.mkdirSync(to, { recursive: true })
  for (const f of [KEPT_ARGS, KEPT_SEATS, KEPT_PLAN, JOURNAL_FILE]) {
    const from = path.join(runDir, f)
    if (!fs.existsSync(from)) continue
    if (fs.existsSync(path.join(to, f))) throw new Error(`${f} is both in the run folder and in ${to}`)
    folderOps.rename(from, path.join(to, f))
  }
  return to
}

// A launch refused for its run folder writes nothing there. It is recorded under the inbox's own
// data folder instead, as a run the inbox lists: a journal in engine-refused/<run id> (its start,
// the reasons, and its end at precondition) and the run's registration naming that folder.
// Returns where, or null when it was not recorded (an id that cannot name a folder, one recorded
// already, or a disk that said no, which is said).
function recordRefusal(data: string, o: RunSpec, scriptHash: string | null, reasons: string[], top: string | null): string | null {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(o.runId)) return null
  const dir = path.join(refusedDir(data), o.runId)
  try {
    if (fs.existsSync(path.join(dir, JOURNAL_FILE))) return null
    const j = new Journal(dir)
    j.write('run_start', { runId: o.runId, script: o.script, scriptHash, cwd: o.cwd, argsFile: o.argsFile, seatMap: o.seatMap, cap: o.cap, pid: process.pid, runDir: o.runDir, ...(o.follows ? { follows: o.follows } : {}), ...(o.branch ? { branch: o.branch } : {}) })
    j.write('preflight_failed', { reasons })
    j.write('run_end', { how: 'precondition', reasons })
    register(data, o.runId, dir, top ?? o.cwd, null)
    return dir
  } catch (e) {
    o.say(`the refused launch could not be recorded for the inbox: ${message(e)}`)
    return null
  }
}

// Makes a run known to the inbox: one small file, written whole and then moved into place. `lock`:
// its checkout's lock file, when it took one.
function register(data: string, runId: string, runDir: string, repo: string, lock: string | null): void {
  const dir = runsDir(data)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${runId}.json`)
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ runId, runDir, repo, ...(lock ? { lock } : {}) }, null, 2))
  fs.renameSync(`${file}.tmp`, file)
}

// Runs one workflow script. The functions it is handed are the whole runtime.
async function runWorkflow(st: State, scriptPath: string, args: unknown, depth: number, parent: string, ordinal: number): Promise<unknown> {
  const { o, journal } = st
  const own = depth === 0 ? o.own : undefined
  // The engine's own lines. One the journal will not take is the engine failing, not the script:
  // the run ends broke, and the script is not thrown into. False when the line was not written.
  const write = (type: string, data: Record<string, unknown>): boolean => {
    try {
      journal.write(type, data)
      return true
    } catch (e) {
      st.fail(e)
      return false
    }
  }
  let wf: Awaited<ReturnType<typeof loadWorkflow>>
  try {
    wf = await loadWorkflow(scriptPath, own !== undefined)
  } catch (e) {
    // It never started, so it has no lines of its own: the failure goes in under where it was asked for.
    const m = `the workflow ${scriptPath} could not be loaded: ${message(e)}`
    write('log', { trail: parent || path.basename(scriptPath), message: m })
    o.say(`${'  '.repeat(depth)}  ${m}`)
    throw e
  }
  const name = wf.meta?.name ?? path.basename(scriptPath)
  const here = parent ? `${parent}/${name}#${ordinal}` : name
  if (!parent) st.root = name
  const pad = '  '.repeat(depth)
  const seen = new Map<string, number>()
  let children = 0
  const task = args !== null && typeof args === 'object' ? (args as { task?: unknown }).task : undefined
  const named = typeof task === 'number' || typeof task === 'string' ? { task } : {}
  // A workflow whose start cannot be written does not run: the engine is failing.
  if (!write('workflow_start', { trail: here, script: scriptPath, scriptHash: wf.hash, ...named })) return hang()

  const log = (m: unknown): void => {
    write('log', { trail: here, message: String(m) })
    o.say(`${pad}  ${String(m)}`)
  }
  const phase = (title: unknown): void => {
    write('phase', { trail: here, title: String(title) })
    o.say(`${pad}# ${String(title)}`)
  }
  // Asked for once the run's end was being written: not made, and said. Its journal may already
  // be closed, so it is said whether or not it can still be written down.
  const refuse = (what: string): void => {
    const m = `${what} was refused: the run is ending`
    try {
      journal.write('log', { trail: here, message: m })
    } catch {
      // Nothing more can be written; it is still said.
    }
    o.say(`${pad}  ${m}`)
  }

  const nowAt = (): number => (o.guard?.now ?? Date.now)()
  // Each vendor's windows as they are known now, and as the room checks read them: handed to the meter.
  const windows: Record<Vendor, () => Limits | null> = { claude: () => (o.guard ? readClaudeLimits(o.guard.data) : null), codex: () => o.guard?.codexLimits() ?? null }
  const see = (vendor: Vendor): Limits | null => {
    const l = windows[vendor]()
    st.meter.look(vendor, l)
    return l
  }
  // Codex's windows read live after one of its calls, for the call's points. Nothing when the guard
  // cannot read them, the read fails, or it is not back within its own timeout; it never throws.
  const codexAfter = async (): Promise<Limits | null> => {
    try {
      return (await o.guard?.codexLive?.()) ?? null
    } catch {
      return null
    }
  }

  // Whether a vendor refused a call of this run and its reset is still to come.
  const shut = (vendor: Vendor): boolean => (st.shut.get(vendor) ?? 0) > nowAt()

  const max = o.maxAtOnce ?? MAX_AT_ONCE
  const free = (): void => {
    const next = st.waiting.shift()
    if (next) next()
    else st.active -= 1
  }
  const cap = (): void => {
    if (!st.ending) {
      st.ending = 'capped'
      write('capped', { cap: o.cap })
      o.say(`the cap of ${o.cap} paid attempt(s) is reached: the run ends once the calls already started are back`)
    }
    // Let whatever a returning call wakes in the script run before the run is ended.
    if (st.flying === 0) setImmediate(st.ended)
  }

  const agent = async (prompt: string, opts: AgentOpts = {}): Promise<unknown> => {
    if (st.closing) {
      refuse(`the call "${String(opts.label ?? 'agent')}"`)
      return hang()
    }
    // A call the run before made, with the same label and prompt in the same place, is answered
    // from that run and costs nothing. The first call that is not ends it for the whole run.
    if (st.replay && !st.ending) {
      const label = opts.label === undefined ? null : String(opts.label)
      const same = `${label}\u0000${prompt}`
      const nth = seen.get(same) ?? 0
      const key = label === null ? null : keyOf(here, label, String(prompt), nth)
      if (key !== null && st.replay.has(key)) {
        if (!write('agent_replayed', { key, trail: here, label, phase: opts.phase, from: o.follows, output: st.replay.get(key) })) return hang()
        seen.set(same, nth + 1)
        o.say(`${pad}= ${label}  as run ${o.follows} had it`)
        return st.replay.get(key)
      }
      st.replay = null
      // The run is ended first, so nothing the walk's own function does can let a call be made.
      if (o.walk) {
        st.interrupt('the walk is at the first call that is not answered, and nothing was paid for')
        try {
          o.walk({ key, trail: here, label, prompt: String(prompt) })
        } catch (e) {
          st.fail(e)
        }
        return hang()
      }
      const b = o.branch
      if (b) {
        const at = `this run branches at "${b.label}", call ${b.n} of run ${o.follows}`
        const wrong = key !== b.key
          ? `${at}, and the first call it would pay for is ${label === null ? 'one with no label' : `"${label}"${label === b.label ? ', asked in other words or in another place' : ''}`}`
          : st.seatMap.calls?.[b.key] ? null : `${at}, and the seat map names no seat for that call`
        if (wrong) {
          st.interrupt(`${wrong}: it is ended, and nothing was paid for`)
          return hang()
        }
      }
      const m = b
        ? `branched at "${b.label}", call ${b.n} of run ${o.follows}: from here on every call runs, and is paid for`
        : `from "${label ?? 'a call with no label'}" on, every call runs: run ${o.follows} did not make this call, or it failed there`
      write('log', { trail: here, message: m })
      o.say(`${pad}  ${m}`)
    }
    // A run that is ending, or at its cap, makes no call: looked at before the call waits for a
    // slot, as a slot held by a seat given up on may never come free.
    if (st.ending || st.reserved >= o.cap) {
      cap()
      return hang()
    }
    st.pending += 1
    // What this call holds, given back in `finally` whatever happens in it, a throw included: the
    // run never waits on a call that is no longer there.
    let slot = false
    let flew = false
    let kept = false
    let release = null as (() => void) | null // takes away this call's mark as one that is out
    let flight: Flight | null = null // this attempt, out on its vendor, for the meter
    let aside: string | null = null // where its output lies while it works, when that is not its own folder
    try {
      // A slot first, so a call that is only waiting its turn has no reservation that "may have run".
      if (st.active < max) st.active += 1
      else await new Promise<void>((go) => st.waiting.push(go))
      slot = true
      // No await between the check and the count: two branches cannot both take the last attempt.
      if (st.ending || st.reserved >= o.cap) {
        cap()
        return hang()
      }
      st.reserved += 1
      st.flying += 1
      flew = true
      const n = ++st.calls
      const label = String(opts.label ?? `agent-${n}`)
      const same = `${label}\u0000${prompt}`
      const nth = seen.get(same) ?? 0
      seen.set(same, nth + 1)
      const key = keyOf(here, label, String(prompt), nth)
      // The rule for this call alone, when a branch changed it. It never goes to the fallback, at either
      // place below: the room loop would swap and ask again for ever, and its answer must come from
      // the vendor asked for.
      const changed = st.seatMap.calls?.[key]
      const seated = () => {
        const rule = ruleFor(st.seatMap, label, key)
        const seat = o.seats[rule.seat] as Seat // the launch check saw every rule's seat
        const { model, effort } = sentOf(rule, opts)
        return { seat, model, effort }
      }
      let { seat, model, effort } = seated()
      // A vendor with no room: its seats go to the fallback the map names, this call's among them. Null
      // when there is none to go to, else the seat it goes to in words. `until`: when its window opens.
      const falls = (vendor: Vendor, until: () => number | null): string | null => {
        const to = changed ? undefined : fallbackOf(st.seatMap, vendor)
        if (!to || to.seat === vendor || !o.seats[to.seat]) return null
        st.seatMap = swapSeats(st.seatMap, vendor, to)
        st.away.set(vendor, until() ?? st.away.get(vendor) ?? null)
        ;({ seat, model, effort } = seated())
        // One that goes by the role or the script may give the next call another model.
        const alone = to.rules !== undefined || to.tier === 'role' || !(to.tier ?? to.model)
        return `(${alone ? 'this call on ' : ''}${seat.name}${model ? ` ${model}` : ''}${effort ? `/${effort}` : ''}) for the rest of the run, so its checks may be same-vendor from here`
      }
      // The one whose seats came to this vendor, which then has nowhere to send them, and how that is said.
      const gave = (vendor: Vendor): Closed | null => {
        const other = changed ? undefined : cameFrom(o.seatMap, st.seatMap, vendor)
        return other ? { vendor: other, until: st.away.get(other) ?? null } : null
      }
      const either = (vendor: Vendor): string => {
        const other = gave(vendor)
        return other ? ` (${VENDORS[other.vendor].name} has no room either, and its seats came here: ${opensAt(other, nowAt())})` : ''
      }
      // Beside what kept a call from starting at a vendor that got another's seats.
      const beside = (): string => {
        const other = isVendor(seat.name) ? gave(seat.name) : null
        return other ? `. ${VENDORS[other.vendor].name}'s seats had come to ${VENDORS[seat.name as Vendor].name}: ${opensAt(other, nowAt())}` : ''
      }
      let holds = 0
      let atOnce = false // whether it was already made again at once, its named reset having passed
      // When this call began to wait on a vendor's window, and which: said as room:held when the wait ends.
      let heldFrom: { at: number; vendor: Vendor } | null = null
      const heldEnds = (at: number): void => {
        if (heldFrom) st.signals?.held({ at: new Date(at).toISOString(), vendor: heldFrom.vendor, minutes: (at - heldFrom.at) / 60_000, refused: false })
        heldFrom = null
      }
      // The vendor's windows are looked at before every paid call, with every call out on that
      // vendor across all runs. A call that may not start waits: for calls to come back, or for the
      // window to reset when that is within the longest wait. Past it, the vendor's seats go to the
      // fallback when one is named; else the run is ended, to be gone on from after the reset. Asked again
      // of the vendor a refused call went to, so none is paid for to find it full.
      // True: it may start. False: the run is ending. Else what is to be waited for before it is asked
      // once more (`again`). Whoever asks goes on at once from a yes, so nothing comes between that and the
      // reservation: a run that was ended starts nothing, and with nothing to wait for the journal keeps its order.
      const data = o.guard?.data
      let said = false
      const mayStart = (again = false): boolean | Promise<void> => {
        release?.()
        release = null
        // Another call may have sent this vendor's seats away while this one waited.
        const was = seat.name
        ;({ seat, model, effort } = seated())
        if (!again || seat.name !== was) said = false
        // The first look may take the last reading of a vendor asked live when it is fresh; a call that waits reads again.
        for (let first = !again; data && isVendor(seat.name); first = false) {
          const at = (o.guard?.now ?? Date.now)()
          if (st.ending) {
            heldEnds(at)
            return false
          }
          const vendor = seat.name
          // One that had no seat until now. A Claude seat asks for its sign-in by itself (main.ts).
          if (o.guard && isLive(vendor) && !st.asked.has(vendor)) {
            return canRun(vendor, o.cwd, o.guard).then(({ why }) => {
              const other = gave(vendor)
              if (why) st.interrupt(`${VENDORS[vendor].name} got seats by the fallback, and no call can be made there. Go on from this run once that is mended${other ? `, or once ${VENDORS[other.vendor].name} has room: ${opensAt(other, nowAt())}` : ''}. Nothing more is started. What is wrong: ${why}`)
              else st.asked.add(vendor)
            })
          }
          const limits = (first && isLive(vendor) ? st.meter.fresh(vendor, REUSE_MS) : null) ?? see(vendor)
          // The limits are the default, then limits.json (read again before every call, so one the
          // developer changes while a run waits is taken up), then this run's own seat map.
          const f = inForce(readLimits(limitsFile(data))[vendor], st.seatMap[vendor])
          const by = admit(VENDORS[vendor].name, limits, callsOut(data, vendor, at), at, f.budget, { vendor, from: f.from })
          // Nothing starts before the reset that a refusal named, nor in the spare time a held call waits after it.
          const until = st.shut.get(vendor) ?? 0
          const a = until + (o.holdSpareMs ?? 60_000) > at && (by.ok || (by.until ?? 0) < until) ? { ok: false as const, plain: `${VENDORS[vendor].name} refused a call for usage`, fix: '', until } : by
          if (a.ok) {
            heldEnds(at)
            release = markOut(data, vendor, o.runId, n, at)
            break
          }
          const far = a.until !== null && a.until - at > (o.holdMaxMs ?? HOLD_MAX_MS)
          if (far) {
            heldEnds(at)
            st.signals?.held({ at: new Date(at).toISOString(), vendor, minutes: ((a.until as number) - at) / 60_000, refused: true })
          }
          const fell = far ? falls(vendor, () => a.until) : null
          if (fell) {
            const m = `${a.plain}: ${VENDORS[vendor].name}'s seats go to the fallback ${fell}`
            write('log', { trail: here, message: m })
            o.say(`${pad}  ${m}`)
            said = false
            continue
          }
          if (far) {
            const other = gave(vendor)
            st.interrupt(other
              ? `No room on either vendor: ${goOnAfter(o.seatMap, other, { vendor, until: a.until }, GO_ON, at)}. Nothing more is started. ${a.plain}, and ${VENDORS[other.vendor].name}'s seats had come to it${a.fix ? ` ${a.fix}` : ''}`
              : `${a.plain}, until ${new Date(a.until as number).toISOString()}: nothing more is started. ${GO_ON} after that${a.fix ? ` ${a.fix}` : ''}`)
            return false
          }
          heldFrom ??= { at, vendor }
          if (!said) {
            const m = `"${label}" waits: ${refusal(a)}${either(vendor)}`
            write('log', { trail: here, message: m })
            o.say(`${pad}  ${m}`)
            said = true
          }
          return sleep(o.lookMs ?? LOOK_MS, st.stop.signal)
        }
        return true
      }
      let may = mayStart()
      for (; typeof may !== 'boolean'; may = mayStart(true)) await may
      if (!may) return hang()
      const outDir = path.join(o.runDir, 'agents', `${String(n).padStart(2, '0')}-${safe(label)}`)
      const at = own?.place(label, opts)
      const cwd = at?.cwd ?? o.cwd
      if (at?.aside) aside = fs.mkdtempSync(path.join(os.tmpdir(), 'centimanus-call-'))
      o.say(`${pad}> ${label}  [${seat.name}${model ? ` ${model}` : ''}${effort ? `/${effort}` : ''}]`)

      // A Codex build seat in a linked worktree leaves its changes uncommitted, with its message in a
      // file; so does any build seat of a brief (`engine` mode), in any folder.
      // The engine's own modes (a commit by the engine, a read-only seat) are the brief script's alone:
      // any other script that names them in its args is run as the kit's default.
      const brief = isBriefScript(scriptPath)
      const readOnly = readOnlyCall(args, brief, label)
      const web = webCall(args, brief, label)
      const messageFile = path.join(outDir, MESSAGE_FILE)
      const instructions = 'If a check refuses something, leave it out and report it; never encode, split or disguise a value to pass a check.'
      // What hangs on whose seat it is, worked out again when the call goes to another vendor: who commits, from
      // which HEAD, and what the seat is told.
      const asSeated = () => {
        const commitsFor = engineCommits({ seatCommits: Boolean(o.seatCommits), vendor: seat.name, label, args, brief })
        const engineMode = commitsFor && commitModeOf(args, brief) === 'engine'
        const sent = [changed?.prompt ?? String(prompt), instructions]
        if (commitsFor) sent.push((engineMode ? engineNote(messageFile) : worktreeNote(messageFile, label)))
        if (readOnly && !web && rowOf(seat.name)?.readOnlyRuns === false) sent.push(READ_ONLY_NOTE)
        if (commitsFor) fs.mkdirSync(outDir, { recursive: true })
        return { commitsFor, engineMode, sent, headBefore: commitsFor ? headOf(cwd) : null }
      }
      let { commitsFor, engineMode, sent, headBefore } = asSeated()
      // A read-only seat's HEAD is taken too: it must not have moved.
      const readOnlyHead = readOnly ? headOf(cwd) : null
      let res: SeatResult
      for (let attempt = 1; ; attempt++) {
        // Each reservation of a checked run says where the tree stood as that attempt began
        // (seatcommit.ts, treeAt): an attempt made after a hold may find another tree than the first
        // did. A read that fails is null and holds nothing up.
        const tree = o.guard ? treeAt(cwd) : undefined
        if (tree === null && !st.treeUnread) {
          st.treeUnread = true
          const m = `the tree could not be read before "${label}": its journal line has tree: null, as will any other call's that cannot be read. This is said once`
          if (!write('log', { trail: here, message: m })) return hang()
          o.say(`${pad}  ${m}`)
        }
        // A paid call is written down before it is started; one that cannot be is not started.
        if (!write('agent_reserved', { key, trail: here, label, phase: opts.phase, seat: seat.name, model, effort, attempt, outDir, ...(at ? { cwd } : {}), ...(aside ? { aside } : {}), ...(web ? { web: true } : {}), ...(tree === undefined ? {} : { tree }) })) return hang()
        flight = isVendor(seat.name) ? st.meter.begin(seat.name) : null
        // From the terminal a working seat must not look like a hung one (#112).
        const t0 = Date.now()
        let beat: Beat | null = null
        const ticker = setInterval(() => o.say(`${pad}  ${beatLine(label, Date.now() - t0, beat)}`), o.beatMs ?? BEAT_MS)
        ticker.unref?.()
        try {
          res = await seat.run({
            label,
            prompt: sent.join('\n'),
            schema: opts.schema,
            cwd,
            model,
            effort,
            // Only a read-only brief, a web brief's reader, and a call whose place says so have no pen; every other call, the kit's included, is writable.
            writable: at ? at.writable : !readOnly,
            ...(web ? { web: true } : {}),
            ...(at?.noSession ? { noSession: true } : {}),
            extraDirs: at ? [] : o.extraDirs,
            outDir: aside ?? outDir,
            timeoutMs: o.timeoutMs,
            signal: st.stop.signal,
            // Called from the process's own events: a failed write ends the run, and is not thrown there.
            onStart: (pid) => void write('agent_start', { key, attempt, pid, startedAt: new Date().toISOString() }),
            onSession: (session) => void write('agent_session', { key, session }),
            onBeat: (b) => {
              beat = b
            },
          })
        } catch (e) {
          // A seat that breaks is a failed call. The engine does not throw into the script.
          res = { ok: false, output: null, session: null, usage: null, costUsd: null, ms: 0, denials: null, started: true, error: `the seat broke: ${message(e)}` }
        } finally {
          clearInterval(ticker)
        }
        if (aside) fs.cpSync(aside, outDir, { recursive: true })
        // The vendor refused the call for usage. Its reset is kept before anything is waited for, so that no other
        // call starts there meanwhile.
        const walled = !res.ok && isVendor(seat.name) && isUsageWall(seat.name, res) ? seat.name : null
        if (walled && VENDOR_NAMES.some((v) => fallbackOf(o.seatMap, v))) st.shut.set(walled, Math.max(wallNamed(walled, res, res.limits ?? windows[walled](), nowAt()) ?? 0, st.shut.get(walled) ?? 0))
        if (res.unended && !kept) {
          // Given up on: it may still be working, so it keeps its slot. Counted before anything
          // else is written, so nothing that fails after can lose it.
          kept = true
          st.unended += 1
          st.kept += 1
        }
        const live = isVendor(seat.name) && isLive(seat.name)
        if (data && res.limits && isVendor(seat.name) && !live) keepClaudeLimits(data, res.limits)
        // A Codex call's windows come from its own rollout, as a Claude call's stream gives them (#100);
        // when it gave none, they are read live from the account once it is back, if it started. Its
        // points are what its windows moved since the reading before it.
        const limits = res.limits ?? (live && res.started && st.ending !== 'broke' ? await codexAfter() : null)
        let points: Points | null = null
        if (flight) {
          points = st.meter.finish(flight, res, limits)
          flight = null
        }
        write('agent_end', {
          key, attempt, ok: res.ok, usageKnown: res.usage !== null, usage: res.usage, costUsd: res.costUsd, ms: res.ms, denials: res.denials,
          error: res.error, output: res.ok ? res.output : null,
          ...(limits ? { limits } : {}),
          ...(points ? { points } : {}),
          ...(res.context ? { context: res.context } : {}),
          ...(res.results ? { results: res.results } : {}),
          // Given up on: the call is over for the script, but its process may still be running.
          ...(res.unended ? { unended: true } : {}),
          // The kind of failure, from the seat (seats/types.ts, Failure), and a usage wall: for the feedback signals.
          ...(!res.ok && res.failure ? { failure: res.failure } : {}),
          ...(walled ? { wall: true } : {}),
        })
        // The run's sign-in is gone: it ends as at a window too long to wait for. No second try, and no later
        // call, on either vendor, is reserved.
        if (res.signInLost && !st.ending) {
          st.interrupt(`${res.error}${beside()}`)
          return hang()
        }
        // The vendor refused the call for usage, so nothing ran. Its seats go to the fallback the seat map
        // names, for the rest of the run; with none, the call waits for the window to reset. Either way
        // the call is made again, as one more paid attempt. Twice at most for one call.
        const who = walled && VENDORS[walled].name
        // A branch exists for its one changed call: refused for usage and not to be made again, it ends
        // the run, on either vendor, before anything after it is reserved.
        const gone = (why: string): void => st.interrupt(`"${label}", the call this run changes, was refused for usage by ${who}${why}: nothing more is started. Go on from this run once there is room`)
        if (walled && changed && !st.ending && holds >= 2) gone(` each of the ${holds + 1} times it was made`)
        // Whether the vendor it goes to now is to be asked for room: another one, or one that refused a call meanwhile.
        let asks = false
        if (walled && !st.ending && st.reserved < o.cap && holds < 2) {
          const fell = falls(walled, () => wallUntil(walled, res, limits ?? windows[walled](), nowAt(), 0))
          let m: string
          if (fell) {
            asks = true
            m = `${who} refused "${label}" for usage: its seats go to the fallback ${fell}`
            write('log', { trail: here, message: m })
            o.say(`${pad}  ${m}`)
          } else {
            const at = (o.guard?.now ?? Date.now)()
            // Claude's windows as its refusal's own stream gave them, else as last kept.
            const figures = isLive(walled) ? see(walled) : (limits ?? windows[walled]())
            // A reset the refusal named that has passed by now, with no window full until later: it
            // is made again at once, this one time. Passed again, and the call has failed.
            const named = VENDORS[walled].wall.reset(res)
            const passed = named !== null && named <= at && !figures?.windows.some((w) => w.usedPercent >= 99 && w.resetsAt > at)
            const until = !passed ? wallUntil(walled, res, figures, at, o.holdSpareMs) : atOnce ? null : at
            const other = gave(walled)
            if (until === null || until - at > (o.holdMaxMs ?? HOLD_MAX_MS)) {
              if (changed) gone(until === null ? ', and when its window resets is not known' : `, and its reset at ${new Date(until).toISOString()} is past the longest wait`)
              else if (other) {
                m = `${who} refused "${label}" for usage${either(walled)}: it is not made again. ${goOnAfter(o.seatMap, other, { vendor: walled, until }, GO_ON, at)}`
                write('log', { trail: here, message: m })
                o.say(`${pad}  ${m}`)
              }
              break
            }
            m = passed
              ? `${who} refused "${label}" for usage, and the reset it named has passed: it is made again at once`
              : `${who} refused "${label}" for usage${either(walled)}: the call is held until ${new Date(until).toISOString()}, then made again`
            write('log', { trail: here, message: m })
            o.say(`${pad}  ${m}`)
            if (passed) atOnce = true
            else await sleep(until - at, st.stop.signal)
            if (st.ending && st.ending !== 'capped') break
            // It waited for the reset it knew of. Another call may have been refused meanwhile, until later.
            asks = (st.shut.get(walled) ?? 0) > until
          }
          holds += 1
        } else {
          // One more try, and only for a process that could not be started at all: nothing ran, so
          // nothing is repeated. Anything else is a failed call, and the script decides.
          if (res.started || attempt > 1 || st.ending || st.reserved >= o.cap) break
          asks = isVendor(seat.name) && shut(seat.name)
          o.say(`${pad}  ${label} could not be started; trying once more`)
        }
        if (asks) {
          for (may = mayStart(); typeof may !== 'boolean'; may = mayStart(true)) await may
          if (!may) return hang()
        }
        // Others may have been reserved while it waited: past the cap it is not made again, and
        // ends as any call at the cap does. No await from here to the count.
        if (st.reserved >= o.cap) {
          cap()
          return hang()
        }
        if (asks) ({ commitsFor, engineMode, sent, headBefore } = asSeated())
        st.reserved += 1
      }
      if (!res.ok && !res.started && beside()) {
        const m = `"${label}" could not be started${beside()}`
        write('log', { trail: here, message: m })
        o.say(`${pad}  ${m}`)
      }
      // A call that failed in a checked run: what it left in the tree is kept beside its output.
      let failedLeft: ReturnType<typeof keepLeft> = null
      if (!res.ok && res.started && o.guard) {
        failedLeft = keepLeft(cwd, outDir)
        if (failedLeft) {
          const m = `"${label}" failed, and the tree has ${failedLeft.paths} changed path(s) after it: the diff as it stood is kept in ${failedLeft.file}`
          write('log', { trail: here, message: m })
          o.say(`${pad}  ${m}`)
        }
      }
      // A read-only brief commits nothing and cleans nothing; what it left changed is kept beside its
      // output and reported in the run's result. (A failed call's leavings are said above, once.)
      if (readOnly && res.started) {
        const now = headOf(cwd)
        if (readOnlyHead && now && now !== readOnlyHead) {
          // It was told not to write, and committed.
          ;(st.finish.moved ??= []).push({ label, from: readOnlyHead, to: now })
          const m = `${label}: a read-only brief's seat committed all the same: HEAD moved from ${readOnlyHead.slice(0, 12)} to ${now.slice(0, 12)}`
          write('log', { trail: here, message: m })
          o.say(`${pad}  ${m}`)
        }
        const left = failedLeft ?? keepLeft(cwd, outDir)
        if (left) {
          st.finish.left.push({ label, paths: left.paths, file: left.file })
          if (res.ok || !failedLeft) {
            const m = `${label}: a read-only brief left ${left.paths} changed path(s) in the tree, uncommitted and not cleaned: the diff as it stood is kept in ${left.file}`
            write('log', { trail: here, message: m })
            o.say(`${pad}  ${m}`)
          }
        }
      }
      if (commitsFor && res.ok) {
        const trailer = o.args !== null && typeof o.args === 'object' ? (o.args as Record<string, unknown>).trailer : undefined
        const made = commitForSeat(cwd, { before: headBefore, label, messageFile, vendor: seat.name, ...(typeof trailer === 'string' && trailer.trim() ? { trailer } : {}) })
        // A kit task's reply names the commit the engine made for it; the journal keeps that reply,
        // and a continue replays it (continue.ts resultsOf).
        // A committer's reply also says when the engine's commit failed, so the kit stops on it.
        const told = engineMode ? res.output : reportCommit(res.output, made)
        const changed = told !== res.output
        if (changed) res = { ...res, output: told }
        write('seat_commit', { key, label, ...(made.committed ? { ok: true, head: made.head, files: made.files } : { ok: false, why: made.why }), ...(changed ? { output: told } : {}) })
        if (engineMode) {
          st.finish.commits.push(made.committed ? { label, ok: true, head: made.head, files: made.files } : { label, ok: false, why: made.why, ...(made.file ? { file: made.file } : {}) })
          // The seat committed its own work and left some of it: kept as a diff, and said in the end.
          if (!made.committed && made.left) {
            st.finish.left.push({ label, paths: made.left.paths, file: made.left.file, afterCommit: true })
            const m = `${label}: the seat committed its own work and left ${made.left.paths} changed path(s) in the tree, uncommitted: the diff as it stood is kept in ${made.left.file}`
            write('log', { trail: here, message: m })
            o.say(`${pad}  ${m}`)
          }
        }
        o.say(`${pad}  ${label}: ${made.committed ? `committed ${made.head.slice(0, 7)} for the seat (${made.files.length} file${made.files.length === 1 ? '' : 's'})` : `no commit made for the seat: ${made.why}`}`)
      }
      const u = res.usage
      const used = u ? `in ${u.input} / cache write ${u.cacheWrite} / out ${u.output} (cache read ${u.cacheRead})` : 'usage not reported'
      o.say(`${pad}< ${label}  ${res.ok ? 'ok' : `FAILED: ${res.error}`}  ${Math.round(res.ms / 1000)}s  ${used}${res.denials ? `  ${res.denials} refused` : ''}${res.results ? `  ${res.results} answers, kept in order` : ''}`)
      if (res.context?.window && res.context.peak / res.context.window >= CONTEXT_SAID) {
        const m = `"${label}" filled ${Math.round((100 * res.context.peak) / res.context.window)} percent of its context window (${res.context.peak} of ${res.context.window} tokens): the task is near too big for one seat`
        write('log', { trail: here, message: m })
        o.say(`${pad}  ${m}`)
      }
      if (kept) o.say(`${pad}  ${label}'s process may still be running, so it keeps its slot: ${Math.max(0, max - st.kept)} of ${max} left for calls at once`)
      // A call the engine itself ended, or one out when the engine broke, tells the script nothing.
      if (st.ending === 'interrupted' || st.ending === 'broke') return hang()
      // A failed agent returns nothing; the script decides what that means.
      return res.ok ? res.output : null
    } finally {
      if (flight) st.meter.leave(flight)
      release?.()
      if (flew) st.flying -= 1
      if (slot && !kept) free()
      settle(st)
      // The run is ending: once the last call out is in the books, it can be.
      if (flew && st.ending && st.flying === 0) setImmediate(st.ended)
      try {
        if (aside && !kept) fs.rmSync(aside, { recursive: true, force: true, maxRetries: 3 })
      } catch {
        // Held or refused: a copy of what is kept, left for the system to clear.
      }
    }
  }

  // One free step. It is out as a call is, so the run does not end over it, and it is answered from the run before
  // as a call is. One that broke gives the script `{ failed }`.
  const step = async (name: string, input: unknown = null): Promise<unknown> => {
    const { step: act, place } = own as Own
    if (st.closing) refuse(`the step "${name}"`)
    if (st.closing || st.ending) return hang()
    const asked = JSON.stringify(input)
    const same = `step ${name}\u0000${asked}`
    const nth = seen.get(same) ?? 0
    seen.set(same, nth + 1)
    const key = keyOf(here, `step ${name}`, asked, nth)
    if (st.replay?.has(key)) {
      const output = st.replay.get(key)
      if (!write('step_replayed', { key, trail: here, name, from: o.follows, output })) return hang()
      o.say(`${pad}= ${name}  as run ${o.follows} had it`)
      return output
    }
    if (st.replay) {
      st.replay = null
      log(`from the step "${name}" on, every call runs: run ${o.follows} did not do it, or what it came to there is not known`)
    }
    st.pending += 1
    st.flying += 1
    try {
      const t0 = Date.now()
      if (!write('step_start', { key, trail: here, name, cwd: place(name).cwd })) return hang()
      let got: StepEnd & { error?: string }
      try {
        got = await act(name, input, { signal: st.stop.signal, started: (pid, command, cwd) => void write('step_process', { key, pid, command, cwd }), log, claim: st.claim })
      } catch (e) {
        got = { output: { failed: message(e) }, known: false, error: message(e) }
      }
      if (got.unended) st.unended += 1
      if (!write('step_end', { key, name, ms: Date.now() - t0, ...got })) return hang()
      o.say(`${pad}. ${name}${got.known ? '' : `  not known${got.error ? `: ${got.error}` : ''}`}`)
      return st.ending ? hang() : got.output
    } finally {
      st.flying -= 1
      settle(st)
      if (st.ending && st.flying === 0) setImmediate(st.ended)
    }
  }

  // A branch the script itself makes throw becomes a null and does not take the others down.
  const parallel = (thunks: Array<() => Promise<unknown>>): Promise<unknown[]> =>
    Promise.all(thunks.map((t) => Promise.resolve().then(t).catch((e: unknown) => {
      log(`a parallel branch threw: ${message(e)}`)
      return null
    })))

  // Each item goes through the stages in order; items run side by side.
  const pipeline = (items: unknown[], ...stages: Array<(x: unknown, item: unknown, i: number) => Promise<unknown>>): Promise<unknown[]> =>
    Promise.all(items.map(async (item, i) => {
      let x: unknown = item
      try {
        for (const stage of stages) x = await stage(x, item, i)
        return x
      } catch (e) {
        log(`pipeline item ${i} threw: ${message(e)}`)
        return null
      }
    }))

  const workflow = (ref: { scriptPath?: string }, a: unknown): Promise<unknown> => {
    if (!ref?.scriptPath) throw new Error('workflow(): only { scriptPath } is supported')
    if (st.closing) {
      refuse(`the child workflow ${ref.scriptPath}`)
      return hang()
    }
    // A child counts as pending, as a call does, whether the script waits for it or not: the run
    // does not end while one is still going or about to call a seat.
    st.pending += 1
    const child = runWorkflow(st, ref.scriptPath, a, depth + 1, here, ++children)
    // Its throw is in the journal and reaches a script that waits for it; one nothing waits for
    // is handled here, so it is no stray.
    child.then(() => settle(st), () => settle(st))
    return child
  }

  let result: unknown
  try {
    result = await wf.run(agent, parallel, phase, log, args, workflow, pipeline, ...(own ? [step] : []))
  } catch (e) {
    write('workflow_end', { trail: here, script: scriptPath, scriptHash: wf.hash, ...named, how: 'threw', error: message(e) })
    throw e
  }
  write('workflow_end', { trail: here, script: scriptPath, scriptHash: wf.hash, ...named, how: 'returned' })
  return result
}

// Where in a result JSON would drop or change a value, or null when JSON keeps it as it is (a
// property that is undefined is left out and is not counted as a change; see below). An
// object that holds itself, and a BigInt, are left to JSON itself, which says so. An object with
// its own toJSON is looked at as that gives it, as JSON would.
function unjsonable(v: unknown, at = 'result', inside: object[] = []): string | null {
  const would = (what: string): string => `${at} is ${what}, which JSON would drop or change`
  if (typeof v === 'function') return would('a function')
  if (typeof v === 'symbol') return would('a symbol')
  if (v === undefined) return would('undefined')
  if (typeof v === 'number' && !Number.isFinite(v)) return would(String(v))
  if (v === null || typeof v !== 'object' || inside.includes(v)) return null
  const within = [...inside, v]
  const toJSON = (v as { toJSON?: unknown }).toJSON
  if (typeof toJSON === 'function') {
    try {
      return unjsonable(toJSON.call(v), at, within)
    } catch {
      return null
    }
  }
  if (v instanceof Map) return would('a Map')
  if (v instanceof Set) return would('a Set')
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const w = unjsonable(v[i], `${at}[${i}]`, within)
      if (w) return w
    }
    return null
  }
  if (Object.getOwnPropertySymbols(v).length) return `${at} has a property named by a symbol, which JSON would drop`
  for (const [k, x] of Object.entries(v)) {
    // A property that is undefined is left out by JSON, and reads as undefined whether it is there
    // or not, so nothing is lost: a wave that stops early returns a stop with no stopPoint this way.
    // In an array, undefined becomes null, which is a change, so it is still said.
    if (x === undefined) continue
    const w = unjsonable(x, /^[A-Za-z_$][\w$]*$/.test(k) ? `${at}.${k}` : `${at}[${JSON.stringify(k)}]`, within)
    if (w) return w
  }
  return null
}
