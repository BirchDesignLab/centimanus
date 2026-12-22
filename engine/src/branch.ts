// A branch: a finished run paid for again from one of its calls, with that one call changed
// (another vendor, model, effort or prompt). The calls before it are answered from the run's
// journal and cost nothing, and it works in a new git worktree at the commit that call found.
// This is what the command (main.ts, branchCommand) is made of: its options, the journal's calls,
// the commit, the refusals and the ask. Pure, except for `walk` and `makeWorktree`.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resultsOf } from './continue.ts'
import { JOURNAL_FILE, readJournal } from './journal.ts'
import type { Line } from './journal.ts'
import { git } from './paths.ts'
import { rulesOf, runFolder } from './preflight.ts'
import { run } from './runtime.ts'
import type { RunEnd, SeatMap, SeatRule, Walked } from './runtime.ts'
import type { Seat } from './seats/types.ts'
import { catchStrays } from './strays.ts'

// The first line of a call in a journal: reserved and paid for, or replayed from the run before.
const firstOf = (l: Line, key: string): boolean => (l.type === 'agent_reserved' || l.type === 'agent_replayed') && l.key === key

// What the calls before the changed one returned, by key: the replay of a branch. Only calls whose
// first line comes before the changed call's are in it. One that failed and had ended by then is
// null, which is what the script was given; the changed call and everything after it are left out.
export function replayUpTo(lines: Line[], key: string): Map<string, unknown> {
  const cut = lines.findIndex((l) => firstOf(l, key))
  const out = new Map<string, unknown>()
  if (cut < 0) return out
  const { results, bad } = resultsOf(lines)
  for (const l of lines.slice(0, cut)) {
    if (!(l.type === 'agent_reserved' || l.type === 'agent_replayed') || typeof l.key !== 'string') continue
    const k = l.key
    if (results.has(k)) out.set(k, results.get(k))
    else if (bad.has(k) && lines.findLastIndex((x) => x.type === 'agent_end' && x.key === k) < cut) out.set(k, null)
  }
  return out
}

// ---------- the commit ----------
// The commit a call found: `commit` when the journal can vouch for it, `unknown` when it cannot say
// (the developer may name one, --from-commit), `never` when no commit holds what the call saw.
export type Commit = { commit: string } | { unknown: string } | { never: string }

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const sha = (v: unknown): v is string => typeof v === 'string' && FULL_SHA.test(v)
const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

// A call's number, as its folder is named (`agents/03-review`), from a reservation of it.
const numberOf = (l: Line | undefined): number | null => {
  const found = /(?:^|[\\/])(\d+)-[^\\/]*$/.exec(typeof l?.outDir === 'string' ? l.outDir : '')
  return found ? Number(found[1]) : null
}

// The call's FIRST reservation is read: a later attempt, made after a hold, may have found another
// tree than the call began on.
export function commitAt(lines: Line[], key: string): Commit {
  const cut = lines.findIndex((l) => l.type === 'agent_reserved' && l.key === key)
  if (cut < 0) return { unknown: 'the call was never reserved in this run' }
  const at = lines[cut] as Line
  const call = `call ${numberOf(at) ?? '(unnumbered)'}`
  if (at.tree !== undefined) {
    const tree = obj(at.tree)
    if (!tree || !sha(tree.head) || typeof tree.changed !== 'number') return { unknown: `the tree could not be read as ${call} began` }
    if (tree.changed !== 0) return { never: `${call} began on work that was never committed, so no commit holds what it saw` }
    return { commit: tree.head }
  }
  // A run made before each call's tree was kept: only what is certain. A run that follows no other
  // was checked clean at its start, and from there only the engine's own commits move it on.
  const old = 'the journal keeps no tree for it (the run was made before it did)'
  const follows = lines.find((l) => l.type === 'run_start')?.follows
  if (follows !== undefined) return { unknown: `${old}, and the run follows run ${String(follows)}, so it did not begin clean` }
  const began = lines.find((l) => l.type === 'preflight_ok')?.head
  if (!sha(began)) return { unknown: `${old}, and no HEAD from the run's start` }
  let head: string = began
  const open = new Map<string, string>()
  for (const l of lines.slice(0, cut)) {
    if (typeof l.key !== 'string') continue
    if (l.type === 'agent_reserved') open.set(l.key, String(l.label))
    else if (l.type === 'seat_commit') {
      if (l.ok === true && sha(l.head)) head = l.head
      else if (l.why !== 'nothing was changed' && l.why !== 'nothing was left to stage') continue
      open.delete(l.key)
    }
  }
  const [left] = open.values()
  if (left !== undefined) return { unknown: `${old}, and a call before ${call} ("${left}") did not end with a commit the engine made or with nothing changed` }
  return { commit: head }
}

// ---------- the calls of a journal ----------
export type Call = {
  key: string
  n: number | null // its number, as its folder is named; null for one the run only replayed
  label: string
  trail: string
  was: SeatRule | null // the seat it really ran on, from its last reservation
  ended: 'ok' | 'failed' | 'never ended' | 'replayed'
  from: string | null // the run a replayed one was answered from
}

// Every call of a run, in the order of its first line.
export function callsOf(lines: Line[]): Call[] {
  const calls = new Map<string, Call>()
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
  for (const l of lines) {
    if (typeof l.key !== 'string') continue
    const base = { key: l.key, label: String(l.label), trail: String(l.trail), from: null }
    if (l.type === 'agent_reserved') {
      const model = str(l.model)
      const effort = str(l.effort)
      const was: SeatRule = { seat: String(l.seat), ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
      const had = calls.get(l.key)
      if (had) had.was = was
      else calls.set(l.key, { ...base, n: numberOf(l), was, ended: 'never ended' })
    } else if (l.type === 'agent_replayed' && !calls.has(l.key)) calls.set(l.key, { ...base, n: null, was: null, ended: 'replayed', from: str(l.from) ?? null })
    else if (l.type === 'agent_end') {
      const c = calls.get(l.key)
      if (c) c.ended = l.ok === true ? 'ok' : 'failed'
    }
  }
  return [...calls.values()]
}

// The call named with --at: a number, or a label only one call has. One the run only replayed is
// not its own to branch.
export function findCall(calls: Call[], at: string): Call | { refused: string } {
  const numbered = /^\d+$/.test(at) ? calls.find((c) => c.n === Number(at)) : undefined
  const found = numbered ? [numbered] : calls.filter((c) => c.label === at)
  const [one, more] = found
  if (!one) return { refused: `no call ${/^\d+$/.test(at) ? at : `"${at}"`} in that run: list its calls with branch <run id>` }
  if (more) return { refused: `${found.length} calls are labelled "${at}": name one by its number (${found.map((c) => c.n ?? 'replayed').join(', ')})` }
  if (one.ended === 'replayed') return { refused: `that run only replayed "${one.label}", from run ${one.from}: branch from that one` }
  return one
}

// ---------- the walk ----------
// `answered`: the calls the walk was answered from the replay. `reserved` is 0 by the runtime's own
// rule; it is read back from the walk's journal so a test can say so.
export type Walk = { at: Walked | null; answered: Array<{ key: string; trail: string; label: string }>; reserved: number; end: RunEnd }

// Runs the script, free, up to the first call the replay does not answer (runtime.ts, RunSpec.walk):
// no guard, so nothing is pinged, registered or claimed; seats that throw if called; and a temporary
// folder for the journal, removed when it is done. It needs a seat under every name of the map.
export async function walk(o: { runId: string; script: string; args: unknown; cwd: string; seatMap: SeatMap; replay: Map<string, unknown> }): Promise<Walk> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `centimanus-walk-${o.runId}-`))
  const seats: Record<string, Seat> = {}
  for (const name of ['claude', ...rulesOf(o.seatMap).map(([, r]) => r.seat)]) {
    seats[name] = { name, run: () => { throw new Error('a walk calls no seat') } }
  }
  const stray = catchStrays()
  let at: Walked | null = null
  try {
    const end = await run({
      runId: o.runId, script: o.script, args: o.args, argsFile: null, seats, seatMap: o.seatMap, cap: 1, runDir: dir, cwd: o.cwd, extraDirs: [], timeoutMs: 1_000,
      say: () => {}, strays: stray.strays, follows: o.runId, replay: o.replay, walk: (c) => { at = c },
    })
    const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
    const answered = lines.filter((l) => l.type === 'agent_replayed').map((l) => ({ key: String(l.key), trail: String(l.trail), label: String(l.label) }))
    return { at, answered, reserved: lines.filter((l) => l.type === 'agent_reserved').length, end }
  } finally {
    stray.done()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// Whether the walk arrived at the call asked for: null, or why not. The same key; or, with new args,
// the same trail and label, once every call of that trail and label that came before it in the run
// has been answered: else the args changed a call before the one named.
export function arrives(w: Walk, target: Call, lines: Line[], newArgs: boolean): string | null {
  const not = `the replay does not arrive at call ${target.n} ("${target.label}")`
  const at = w.at
  if (!at) {
    const how = w.end.how === 'threw' ? 'threw' : w.end.how === 'returned' || w.end.how === 'unkept' ? 'returned' : 'ended'
    const why = w.end.how === 'threw' ? `: ${w.end.error.split('\n')[0]}` : w.end.how === 'precondition' ? `: ${w.end.reasons.join('; ')}` : ''
    return `${not}: the script ${how} before it${why}`
  }
  if (at.key === null || at.label === null) return `${not}: it stops at a call with no label, which is never matched`
  if (at.key === target.key) return null
  if (newArgs && at.trail === target.trail && at.label === target.label) {
    const alike = (c: { trail: string; label: string }) => c.trail === target.trail && c.label === target.label
    const calls = callsOf(lines)
    const before = calls.slice(0, calls.findIndex((c) => c.key === target.key)).filter(alike).length
    if (w.answered.filter(alike).length === before) return null
  }
  return `${not}: it stops at "${at.label}", which that run's journal does not answer`
}

// ---------- the first checkout is not to be named ----------
const WIN = process.platform === 'win32'
const spelled = (s: string, win: boolean): string => {
  const t = s.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  return win ? t.toLowerCase() : t
}
const NAME_CHAR = /[\p{L}\p{N}_\-~]/u
// The string, when it names one of the folders `tops` at a path boundary: either slash, and on
// Windows any case and the /c/ spelling a shell there uses. Else null. Pure.
export function namesCheckout(text: string, tops: string[], win = WIN): string | null {
  const s = spelled(text, win)
  for (const top of tops) {
    const t = spelled(top, win).replace(/\/$/, '')
    if (!t) continue
    const drive = win ? /^([a-z]):(\/.*)?$/.exec(t) : null
    for (const form of drive ? [t, `/${drive[1]}${drive[2] ?? ''}`, `/mnt/${drive[1]}${drive[2] ?? ''}`] : [t]) {
      for (let i = s.indexOf(form); i >= 0; i = s.indexOf(form, i + 1)) {
        const before = s[i - 1] ?? ''
        const after = s[i + form.length] ?? ''
        const goesOn = NAME_CHAR.test(after) || (after === '.' && NAME_CHAR.test(s[i + form.length + 1] ?? ''))
        if (!/[\p{L}\p{N}_]/u.test(before) && !goesOn) return text
      }
    }
  }
  return null
}

const KIT_ARGS = ". This is one of the kit's scripts: it writes the checkout's path, branch and work folder into its prompts, which differ in another worktree, so it cannot be branched yet (that is slice 2)"
const cut = (s: string): string => (s.length > 100 ? `${s.slice(0, 100)}...` : s)

// Why these args cannot be run in another worktree, or null: a string or a key that names the first
// checkout, or a `branch` or `repoDir` key, at any depth. Pure.
export function argsReason(args: unknown, tops: string[], kit: boolean, win = WIN): string | null {
  const stack: unknown[] = [args]
  const seen = new Set<unknown>()
  let why: string | null = null
  const look = (s: string): void => {
    const found = namesCheckout(s, tops, win)
    if (found !== null) why ??= `the args name the first checkout (${JSON.stringify(cut(found))}), so a seat would work in the wrong tree`
  }
  while (stack.length && why === null) {
    const v = stack.pop()
    if (typeof v === 'string') look(v)
    if (v === null || typeof v !== 'object' || seen.has(v)) continue
    seen.add(v)
    for (const [k, x] of Object.entries(v)) {
      if (k === 'branch' || k === 'repoDir') why ??= `the args have a "${k}" key, which names a checkout or its branch, and a branch of a run works in another`
      look(k)
      stack.push(x)
    }
  }
  return why === null ? null : `${why}${kit ? KIT_ARGS : ''}`
}

// ---------- the worktree ----------
export const branchName = (runId: string): string => `centimanus/${runId}`
export const branchesDir = (top: string): string => path.join(top, 'sandbox', 'engine', 'branches')

// The commit this checkout holds under that sha, full, or null. Holding it is what shows a checkout
// named with --repo is the same repository.
export function commitIn(top: string, given: string): string | null {
  if (!/^[0-9a-fA-F]{4,64}$/.test(given)) return null
  const got = git(top, ['rev-parse', '--verify', '--quiet', `${given}^{commit}`])
  return got.ok && FULL_SHA.test(got.out) ? got.out : null
}
// Whether the commit has the folder, given from the top with forward slashes ('' is the top).
export const folderIn = (top: string, commit: string, sub: string): boolean => !sub || git(top, ['cat-file', '-t', `${commit}:${sub}`]).out === 'tree'

// Why the worktree cannot be made where it goes: it must be inside the checkout where it lands,
// ignored by git, and named by no lock or marker. Nothing is written, an exclude rule included.
export function placeReasons(top: string, runId: string, data: string): string[] {
  const place = path.join(branchesDir(top), runId)
  if (fs.existsSync(place)) return [`the branch's folder is already there: ${place}`]
  return runFolder(top, place, data).reasons
}

// A new worktree at the commit, on a new branch of its own. The first checkout's HEAD, branch and
// tree are not touched. The engine never removes either. `made`: git failed and left the folder.
export function makeWorktree(o: { top: string; runId: string; commit: string; data: string }): { dir: string } | { refused: string; made: boolean } {
  const reasons = placeReasons(o.top, o.runId, o.data)
  if (reasons.length) return { refused: reasons.join('; '), made: false }
  const dir = path.join(branchesDir(o.top), o.runId)
  const added = git(o.top, ['worktree', 'add', '--quiet', '-b', branchName(o.runId), dir, o.commit])
  return added.ok ? { dir } : { refused: `git worktree add failed: ${added.out}`, made: fs.existsSync(dir) }
}
