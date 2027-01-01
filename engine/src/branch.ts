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
import { everyRule, runFolder } from './preflight.ts'
import { run, sentOf } from './runtime.ts'
import type { RunEnd, SeatMap, SeatRule, Walked } from './runtime.ts'
import { MODEL_TIERS } from './seats/tiers.ts'
import type { Seat } from './seats/types.ts'
import { DEFAULT_VENDOR, VENDORS, VENDOR_NAMES, isVendor, rowOf, tiersText } from './seats/vendors.ts'
import type { Vendor } from './seats/vendors.ts'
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
// folder for the journal, removed when it is done. It needs a seat under every name of the map, its fallbacks' too.
// The script is given its own copy of the args and of every answer: one that changes them would
// otherwise change what the paid run after it is given.
export async function walk(o: { runId: string; script: string; args: unknown; cwd: string; seatMap: SeatMap; replay: Map<string, unknown> }): Promise<Walk> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `centimanus-walk-${o.runId}-`))
  const stray = catchStrays()
  let at: Walked | null = null
  try {
    const seats: Record<string, Seat> = {}
    for (const name of [DEFAULT_VENDOR, ...everyRule(o.seatMap).map(([, r]) => r.seat)]) {
      seats[name] = { name, run: () => { throw new Error('a walk calls no seat') } }
    }
    const end = await run({
      runId: o.runId, script: o.script, args: structuredClone(o.args), argsFile: null, seats, seatMap: o.seatMap, cap: 1, runDir: dir, cwd: o.cwd, extraDirs: [], timeoutMs: 1_000,
      say: () => {}, strays: stray.strays, follows: o.runId, replay: structuredClone(o.replay), walk: (c) => { at = c },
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
// has been answered: else the args changed a call before the one named. New args with which the script
// no longer asks for a call the replay holds changed one too.
export function arrives(w: Walk, target: Call, lines: Line[], newArgs: boolean): string | null {
  const not = `the replay does not arrive at call ${target.n} ("${target.label}")`
  const at = w.at
  if (!at) {
    const how = w.end.how === 'threw' ? 'threw' : w.end.how === 'returned' || w.end.how === 'unkept' ? 'returned' : 'ended'
    const why = w.end.how === 'threw' ? `: ${w.end.error.split('\n')[0]}` : w.end.how === 'precondition' ? `: ${w.end.reasons.join('; ')}` : ''
    return `${not}: the script ${how} before it${why}`
  }
  if (at.key === null || at.label === null) return `${not}: it stops at a call with no label, which is never matched`
  const calls = callsOf(lines)
  if (at.key !== target.key) {
    const alike = (c: { trail: string; label: string }) => c.trail === target.trail && c.label === target.label
    const before = calls.slice(0, calls.findIndex((c) => c.key === target.key)).filter(alike).length
    if (!newArgs || !alike({ trail: at.trail, label: at.label }) || w.answered.filter(alike).length !== before) return `${not}: it stops at "${at.label}", which that run's journal does not answer`
  }
  if (!newArgs) return null
  const replay = replayUpTo(lines, target.key)
  const answered = new Set(w.answered.map((c) => c.key))
  const gone = calls.filter((c) => replay.has(c.key) && !answered.has(c.key)).map((c) => `"${c.label}"`)
  return gone.length ? `with these args the script no longer asks for ${gone.join(', ')}, which came before call ${target.n} ("${target.label}"): new args may change that call and what follows, never a call before it` : null
}

// Why a run whose seat map changes calls cannot be gone on from with new args (`newArgs`), or with its
// script edited since, or null. `lines`: that run's journal. `w`: the script walked with the args it is
// now given over what that run answers. A changed call that
// run asked for must be asked for again, by the same key: under another it would go to its first seat with
// nothing said. When the walk stops at a call that run made too, only the changed calls that came before
// it there are held to this: what follows is not known before it is paid for.
export function changeLost(w: Walk, map: SeatMap, lines: Line[], newArgs = true): string | null {
  const calls = callsOf(lines)
  const seen = new Set([...w.answered.map((c) => c.key), w.at?.key])
  const stop = calls.findIndex((c) => c.key === w.at?.key)
  const lost = (stop < 0 ? calls : calls.slice(0, stop)).find((c) => map.calls?.[c.key] && !seen.has(c.key))
  if (!lost) return null
  const comes = w.at ? `it comes to ${w.at.label === null ? 'a call with no label' : `"${w.at.label}"`} ${w.at.label === lost.label ? 'in other words' : 'instead'}` : `it ${w.end.how === 'threw' ? 'throws' : 'ends'} before it`
  const asks = newArgs ? 'with these args the script no longer asks for' : 'the script has changed since that run and no longer asks for'
  return `${asks} the call this run changes ("${lost.label}"): ${comes}, so the change no longer applies: branch again${newArgs ? ', with these args' : ''}`
}

// ---------- the first checkout is not to be named ----------
const WIN = process.platform === 'win32'
const spelled = (s: string, win: boolean): string => {
  const t = s.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  return win ? t.toLowerCase() : t
}
// The letter of a JSON escape right before a path: in `"See:\nC:\\git"` the n is no part of a name.
const ESCAPE = /\\[nrt](?=[A-Za-z]:[\\/]|\/)/g
const NAME_CHAR = /[\p{L}\p{N}_\-~]/u
// The string, when it names one of the folders `tops` at a path boundary: either slash, and on
// Windows any case and the /c/ and /mnt/c/ spellings a shell there uses. A path right after an escaped
// newline or tab counts. Else null. Pure.
export function namesCheckout(text: string, tops: string[], win = WIN): string | null {
  return [text, text.replace(ESCAPE, ' ')].some((s) => names(spelled(s, win), tops, win)) ? text : null
}
function names(s: string, tops: string[], win: boolean): boolean {
  for (const top of tops) {
    const t = spelled(top, win).replace(/\/$/, '')
    if (!t) continue
    const drive = win ? /^([a-z]):(\/.*)?$/.exec(t) : null
    for (const form of drive ? [t, `/${drive[1]}${drive[2] ?? ''}`, `/mnt/${drive[1]}${drive[2] ?? ''}`] : [t]) {
      for (let i = s.indexOf(form); i >= 0; i = s.indexOf(form, i + 1)) {
        const before = s[i - 1] ?? ''
        const after = s[i + form.length] ?? ''
        const goesOn = NAME_CHAR.test(after) || (after === '.' && NAME_CHAR.test(s[i + form.length + 1] ?? ''))
        if (!/[\p{L}\p{N}_]/u.test(before) && !goesOn) return true
      }
    }
  }
  return false
}

const KIT_ARGS = ". This is one of the kit's scripts: it writes the checkout's path, branch and work folder into its prompts, which differ in another worktree, so it cannot be branched yet (that is slice 2)"
const cut = (s: string): string => (s.length > 100 ? `${s.slice(0, 100)}...` : s)

// Why these args cannot be run in another worktree, or null: a string or a key that names the first
// checkout, or a `branch` or `repoDir` key, at any depth; or a `workDir` or `scratchRoot`, the folders
// a launch makes and requires inside the worktree, that is relative (it would be read from the
// launcher's own folder) or outside the checkouts. One inside them is refused by its name. Pure.
export function argsReason(args: unknown, tops: string[], kit: boolean, win = WIN): string | null {
  const stack: unknown[] = [args]
  const seen = new Set<unknown>()
  let why: string | null = null
  for (const k of ['workDir', 'scratchRoot']) {
    const v = obj(args)?.[k]
    if (typeof v !== 'string' || !v) continue
    const not = !(win ? path.win32 : path.posix).isAbsolute(v) ? 'is relative' : namesCheckout(v, tops, win) === null ? 'names a folder outside the first checkout' : null
    if (not) why ??= `the args' ${k} ${not} (${JSON.stringify(cut(v))}), so it is no folder of the branch's own worktree`
  }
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

// ---------- the command line ----------
export const BRANCH_USAGE = 'usage: npm run engine -- branch <run id> [--at <n | label> [--show-prompt | --cap <n> [--on claude|codex] [--model <m>] [--effort <e>] [--prompt <file>] [--args <file>] [--from-commit <sha>] [--repo <dir>] [--go] [--timeout-min <n>] [--at-once <n>] [--permission-mode <mode>] [--hold-max-min <n>] [--wait]]]'

export type BranchOptions = {
  runId: string
  at: string | null // null lists the calls
  showPrompt: boolean
  cap?: number // always there when a branch is asked for
  on?: Vendor
  model?: string
  effort?: string
  prompt?: string // the file
  args?: string // the file
  fromCommit?: string
  repo?: string
  go: boolean
  rest: string[] // run's own options, named here, passed to its parser
}

// run's and continue's options that a branch does not take, and why.
const NOT_TAKEN: Record<string, string> = {
  '--then': 'no go-ahead to push is given ahead: look at the branch first',
  '--seats': "the first run's seat map is kept, and --on, --model and --effort change the one call",
  '--cwd': 'a branch works in its own worktree, and --repo names the checkout to make it in',
  '--answer': 'a branch answers no stop: continue the run, or the branch',
  '--run-dir': 'the run folder is the usual one in the new worktree',
  '--add-dir': "the first run's folders are carried, those in its checkout or holding it left out",
  '--fallback': "the changed call never falls back, and the first run's seat map is kept",
  '--builds': "the first run's seat map is kept",
}
const WITH_VALUE = ['--at', '--cap', '--on', '--model', '--effort', '--prompt', '--args', '--from-commit', '--repo', '--timeout-min', '--at-once', '--permission-mode', '--hold-max-min']
const OF_RUN = ['--timeout-min', '--at-once', '--permission-mode', '--hold-max-min']

export function parseBranch(argv: string[]): BranchOptions {
  const given = new Map<string, string>()
  const rest: string[] = []
  let runId: string | null = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (Object.hasOwn(NOT_TAKEN, a)) throw new Error(`${a} is not taken: ${NOT_TAKEN[a]}`)
    if (WITH_VALUE.includes(a)) {
      const v = argv[++i]
      if (v === undefined || !v.trim()) throw new Error(`${a} needs a value`)
      if (given.has(a)) throw new Error(`${a} is given twice`)
      given.set(a, v)
      if (OF_RUN.includes(a)) rest.push(a, v)
    } else if (a === '--go' || a === '--show-prompt') given.set(a, '')
    else if (a === '--wait') {
      given.set(a, '')
      rest.push(a)
    } else if (a.startsWith('--')) throw new Error(`unknown option ${a}; ${BRANCH_USAGE}`)
    else if (runId === null) runId = a
    else throw new Error(`unexpected argument ${a}`)
  }
  if (runId === null) throw new Error(BRANCH_USAGE)
  const at = given.get('--at') ?? null
  const showPrompt = given.has('--show-prompt')
  const only = (allowed: string[], says: string): void => {
    const other = [...given.keys()].find((k) => !allowed.includes(k))
    if (other) throw new Error(`${other} ${says}`)
  }
  if (at === null) only([], 'needs --at <n | label>: without it the calls are only listed')
  else if (showPrompt) only(['--at', '--show-prompt', '--args'], 'is not taken with --show-prompt, which only prints: it takes --at and --args')
  else if (!given.has('--cap')) throw new Error("--cap <n> is needed: a branch's cap is its own, never taken from the run it follows")
  const capped = given.get('--cap')
  const cap = capped === undefined ? undefined : Number(capped)
  if (cap !== undefined && (!Number.isInteger(cap) || cap < 1)) throw new Error(`--cap must be a whole number of 1 or more, not "${capped}"`)
  const on = given.get('--on')
  if (on !== undefined && !isVendor(on)) throw new Error(`--on must be ${VENDOR_NAMES.join(' or ')}, not "${on}"`)
  const v = (flag: string, key: 'model' | 'effort' | 'prompt' | 'args' | 'fromCommit' | 'repo') => (given.has(flag) ? { [key]: given.get(flag) as string } : {})
  return {
    runId, at, showPrompt, ...(cap === undefined ? {} : { cap }), ...(on ? { on } : {}),
    ...v('--model', 'model'), ...v('--effort', 'effort'), ...v('--prompt', 'prompt'), ...v('--args', 'args'), ...v('--from-commit', 'fromCommit'), ...v('--repo', 'repo'),
    go: given.has('--go'), rest,
  }
}

// ---------- the changed call ----------
// The changed call's seat: what is not named stays as the call really ran, except that another
// vendor without --model takes that vendor's brief default, and its effort too when the call had none.
export function changedRule(was: SeatRule, o: Pick<BranchOptions, 'on' | 'model' | 'effort'>): SeatRule {
  const seat = o.on ?? was.seat
  const moved = o.on !== undefined && o.on !== was.seat ? VENDORS[o.on].models.brief : null
  const model = o.model ?? (moved ? moved.model : was.model)
  const effort = o.effort ?? was.effort ?? moved?.effort
  return { seat, ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
}

// Whether two seats are sent the same: the effort as the vendor's program is given it, so a
// change the seat would never see is not paid for as one.
export function sameSeat(a: SeatRule, b: SeatRule): boolean {
  const sent = (r: SeatRule) => [r.seat, r.model, isVendor(r.seat) ? VENDORS[r.seat].effort(r.model, r.effort) : r.effort].join('\u0000')
  return sent(a) === sent(b)
}
// Whether two prompts are the same words: an editor's line endings and last newline aside.
export const samePrompt = (a: string, b: string): boolean => a.replace(/\r\n?/g, '\n').trimEnd() === b.replace(/\r\n?/g, '\n').trimEnd()

// A prompt file's words, or why they cannot be sent. A byte order mark is not part of them.
export function promptOf(text: string): { prompt: string } | { refused: string } {
  const prompt = text.replace(/^\uFEFF/, '')
  if (!prompt.trim()) return { refused: 'the --prompt file is empty' }
  if (/[\u0000\uFFFD]/.test(prompt)) return { refused: 'the --prompt file is not UTF-8 text (Windows PowerShell 5 writes UTF-16 with ">"): save it as UTF-8' }
  return { prompt }
}

// ---------- what is said ----------
export const seatName = (r: SeatRule): string => `${r.seat}${r.model ? ` ${r.model}` : ''}${r.effort ? `/${r.effort}` : ''}`

// The seat a later call is sent to by the kept map, and the seat it had when that was another (the
// first run's Codex seats may have gone to its fallback). A model or effort the rule leaves to the
// script is known only from a call that ran by that rule.
export function laterSeat(rule: SeatRule, was: SeatRule): string {
  const row = rowOf(rule.seat)
  // The role's own tier is not on record. The model the call ran on stands while two tiers share it; one
  // that a single tier has may have been another tier's before the table was changed.
  const byRole = rule.tier === 'role' && row !== null
  const model = byRole ? undefined : sentOf(rule, {}).model
  const same = byRole ? MODEL_TIERS.filter((t) => row.tiers[t].model === was.model).length > 1 : model === undefined || model === was.model
  if (rule.seat === was.seat && same && (rule.effort === undefined || rule.effort === was.effort)) return seatName(was)
  const left = [...(byRole ? [`model of the tier (${tiersText(row, 'model')})`] : model || !row?.scriptModel ? [] : ['model']), ...(rule.effort ? [] : ['effort'])]
  return `${seatName({ ...rule, model })}${left.length ? `, the ${left.join(' and ')} the script asks for` : ''}, was ${seatName(was)}`
}

// The calls before this one that were unfinished as it began: not ended, or with any line of theirs
// after its first, as one held at a usage window and made again, made again on the fallback, or made
// again after a start that failed. What such a call answers, and the commit it leaves, may not be what
// this one started from, so no branch is made here.
export function outAt(lines: Line[], key: string): Call[] {
  const at = lines.findIndex((l) => firstOf(l, key))
  const before = lines.slice(0, at)
  const out = new Set(before.filter((l) => l.type === 'agent_reserved').map((l) => l.key))
  for (const l of before) if (l.type === 'agent_end') out.delete(l.key)
  const had = new Set(before.map((l) => l.key))
  for (const l of lines.slice(at + 1)) if (typeof l.key === 'string' && l.key !== key && had.has(l.key)) out.add(l.key)
  return callsOf(lines).filter((c) => out.has(c.key))
}
// That a call began while others were unfinished, naming each, or null.
export function unfinishedAt(lines: Line[], key: string): string | null {
  const out = outAt(lines, key).map((c) => `"${c.label}" (${c.n === null ? 'replayed' : `call ${c.n}`})`)
  return out.length ? `began while ${out.join(', ')} ${out.length > 1 ? 'were' : 'was'} unfinished, so what it started from is not on record` : null
}

// A call the script gave no label is journaled under the engine's own, and no replay matches it.
const unlabelled = (c: Call): boolean => c.n !== null && c.label === `agent-${c.n}`

export const row = (n: number | null, label: string): string => `  ${n ?? '-'} ${label.padEnd(14)}`

// One line for each call of a run. `refused`: why the run as a whole cannot be branched.
export function listLines(lines: Line[], refused: string | null): string[] {
  let past = false
  const out = callsOf(lines).map((c) => {
    const start = `${row(c.n, c.label)} ${c.was ? seatName(c.was) : ''}`
    if (c.ended === 'replayed') return `${start}replayed from run ${c.from}: branch from that one`
    let can: string
    const commit = commitAt(lines, c.key)
    const unfinished = unfinishedAt(lines, c.key)
    if (refused) can = 'cannot be branched at'
    else if (unlabelled(c)) can = 'cannot be branched at: it has no label'
    else if (past) can = 'cannot be branched at: it comes after a call with no label'
    else if (unfinished) can = `cannot be branched at: it ${unfinished}`
    else if ('commit' in commit) can = `can be branched at, from ${commit.commit.slice(0, 12)}`
    else if ('never' in commit) can = `cannot be branched at: ${commit.never}`
    else can = `commit not known (${commit.unknown}): branch with --from-commit <sha>`
    past ||= unlabelled(c)
    return `${start}  ${c.ended}  ${can}`
  })
  return refused ? [`no call of this run can be branched at: ${refused}`, ...out] : out
}

export type AskCall = { n: number | null; label: string; seat: string }
export type Ask = {
  runId: string
  named: string // the run's name and script
  ended: string
  n: number // the changed call's number and label
  label: string
  free: AskCall[]
  was: string
  now: string
  prompt: string
  later: AskCall[]
  unasked: string[] // calls before it the script had not asked for by then
  scriptChanged: boolean
  dropped: boolean // the run's own edited prompt for this call is not sent: new args reword the call
  args: string | null // the --args file
  cap: number
  under: string // the folder the worktree is made in
  commit: string
  how: 'journal' | 'named'
  sub: string
  carried: string[] // the first run's --add-dir folders the seats are given again
  left: string[] // and those they are not: in the first checkout, or holding it
  seats: string[] // launch.ts describeSeats
  claude: boolean // a seat of the run is Claude
}

// What a branch is asked with: what is free, what is changed and paid for, the cap and the tree.
export function askLines(a: Ask): string[] {
  const calls = (n: number) => `${n} call${n === 1 ? '' : 's'}`
  const listed = (c: AskCall) => `${row(c.n, c.label)} ${c.seat}`
  const under = ' '.repeat(19)
  const where = a.how === 'journal' ? `where call ${a.n} found it (from the journal)` : `named with --from-commit: the journal does not say what call ${a.n} found`
  return [
    `branches run ${a.runId} (${a.named}, ${a.ended}) at call ${a.n}, ${a.label}`,
    `answered from its journal, free: ${calls(a.free.length)}`,
    ...a.free.map(listed),
    'changed, and paid for:',
    `${row(a.n, a.label)} was ${a.was}`,
    `${under}now ${a.now}`,
    `${under}${a.prompt}`,
    ...(a.dropped ? ['the edited prompt that run sent for this call is dropped: the new args change what the script asks here'] : []),
    ...(a.args ? [`args: the ones in ${a.args}, for that call and what follows`] : []),
    `paid for after it: every call the script then makes. That run made ${a.later.length} more; this one may make another number.`,
    ...a.later.map(listed),
    ...a.unasked.map((l) => `${l} came before it, but the script had not asked for it by then: it is paid for again`),
    ...(a.scriptChanged ? ['the script has changed since that run: it may act differently after the branch point'] : []),
    `cap: ${a.cap} paid attempts, new for this run`,
    `tree: a new worktree under ${a.under}${path.sep}, on a new branch ${branchName('<run id>')},`,
    `      from ${a.commit.slice(0, 12)}, ${where}`,
    ...(a.sub ? [`      it works in its ${a.sub} folder, as that run did`] : []),
    ...a.carried.map((d) => `      also given to the seats, as in that run: ${d}`),
    ...a.left.map((d) => `      not given to the seats, as it is in the first checkout or holds it: ${d}`),
    '      not in it: files git ignores (installed packages, builds, work folders)',
    ...a.seats,
    ...(a.claude ? ['Claude may be pinged once for its window (a paid Haiku call, outside the cap) if its figures are old'] : []),
  ]
}
