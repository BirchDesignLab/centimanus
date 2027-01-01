// What a launch is given on its command line, the seat map it runs with, and how that map is
// shown before anything is paid for. main.ts runs these; they write nothing and start nothing.

import path from 'node:path'
import type { Ask, Dispatched } from './kit.ts'
import { git, realOf, within } from './paths.ts'
import { changedOn, fallbackOf, ownFallback, swapSeats, tierReason, vendorsIn } from './preflight.ts'
import { MAX_AT_ONCE, ruleFor, sentOf } from './runtime.ts'
import type { SeatMap, SeatRule } from './runtime.ts'
import { READER_TOOLS, READ_TOOLS } from './seats/claude.ts'
import { COMMITTER_LABEL, READER_LABEL } from './seatcommit.ts'
import { BUILDS, DEFAULT_BUILDS, kitSeats } from './seats/defaults.ts'
import type { Builds } from './seats/defaults.ts'
import { takesEffort } from './seats/effort.ts'
import { ROOM_DEFAULTS, figuresText, inForce, noLimits } from './seats/room.ts'
import type { LimitsRead } from './seats/room.ts'
import { DEFAULT_VENDOR, VENDORS, isLive, isVendor, rowOf, tiersText } from './seats/vendors.ts'
import type { Vendor } from './seats/vendors.ts'

export const USAGE = 'usage: npm run engine -- run <script.js> --cap <n> [--args <file>] [--seats <file>] [--fallback] [--builds claude|codex|codex-only] [--wait] [--hold-max-min <n>] [--cwd <dir>] [--run-dir <dir>]\n       npm run engine -- continue <run id> [--answer <text>]... [--decide <item>=<fix|stands|verified>:<reason>]... [--args <file>] [--cap <n>] [--then push|pr] [--review claude|codex|none] [--review-cap <n>] [--plan <plan.md>] [--show | --expect <digest>] [--run-id-file <file>]\n       npm run engine -- review --repo <dir> --plan <plan.md> --cap <n> [--on claude|codex] [--then push|pr] [--show | --expect <digest>] [--run-id-file <file>]\n       npm run engine -- branch <run id> [--at <n | label> --cap <n> [--on claude|codex] [--model <m>] [--effort <e>] [--prompt <file>] [--go]]\n       npm run engine -- seats <script.js> --cap <n> [--args <file>] [--seats <file>] [--fallback] [--builds claude|claude-only|codex|codex-only] [--permission-mode <mode>]\n       npm run engine -- room [--set <claude|codex>.<five-hour|weekly|reserve|weekly-reserve>=<n | default>]\n       npm run engine -- clear <run id> [--cwd <dir>] [--release]\n       npm run engine -- clear --cwd <dir> [--release]\n       npm run engine -- wait <run id> [--timeout-min <n>]\n       npm run engine -- stop <run id>\n       npm run engine -- folder --repo <dir> --branch <b> --base <b> --at <folder>\n       npm run engine -- outgoing [--add <text> [--except owner/repo]... | --drop <text> | --private owner/repo | --not-private owner/repo | --folder-ok owner/repo | --not-folder-ok owner/repo | --repo <dir>]'

// The longest a Node timer waits: past it, a timer fires at once.
export const MAX_TIMER_MS = 2 ** 31 - 1

export type RunOptions = {
  script?: string; args?: string; seats?: string; cwd?: string; runDir?: string; cap?: number; addDirs: string[]
  timeoutMin: number; atOnce: number; lean: boolean; permissionMode?: string; fallback: boolean; builds: Builds
  holdMaxMin?: number
  wait: boolean
}

export function parseRun(argv: string[]): RunOptions {
  const o: RunOptions = { addDirs: [], timeoutMin: 30, atOnce: MAX_AT_ONCE, lean: true, fallback: false, builds: DEFAULT_BUILDS, wait: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const next = () => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '--args') o.args = next()
    else if (a === '--seats') o.seats = next()
    else if (a === '--cwd') o.cwd = next()
    else if (a === '--run-dir') o.runDir = next()
    else if (a === '--cap') o.cap = Number(next())
    else if (a === '--add-dir') o.addDirs.push(next())
    else if (a === '--timeout-min') {
      // A blank, "30m" or a number that is not finite would end every seat at once, or never. One
      // timer holds at most MAX_TIMER_MS: a longer wait would fire at once, so it is refused.
      const v = next()
      o.timeoutMin = v.trim() === '' ? Number.NaN : Number(v)
      if (!Number.isFinite(o.timeoutMin) || o.timeoutMin <= 0) throw new Error(`--timeout-min must be a number of minutes above 0, not "${v}"`)
      if (o.timeoutMin * 60_000 > MAX_TIMER_MS) throw new Error(`--timeout-min must be at most ${Math.floor(MAX_TIMER_MS / 60_000)} minutes, the longest one timer can wait, not "${v}"`)
    } else if (a === '--at-once') o.atOnce = Number(next())
    else if (a === '--hold-max-min') {
      const v = next()
      o.holdMaxMin = v.trim() === '' ? Number.NaN : Number(v)
      if (!Number.isFinite(o.holdMaxMin) || o.holdMaxMin < 0 || o.holdMaxMin * 60_000 > MAX_TIMER_MS) throw new Error(`--hold-max-min must be a number of minutes from 0 to ${Math.floor(MAX_TIMER_MS / 60_000)}, not "${v}"`)
    }
    else if (a === '--permission-mode') o.permissionMode = next()
    else if (a === '--default-context') o.lean = false
    else if (a === '--fallback') o.fallback = true
    else if (a === '--wait') o.wait = true
    else if (a === '--builds') {
      const v = next()
      const named = BUILDS.find((b) => b === v)
      if (!named) throw new Error(`--builds must be ${BUILDS.slice(0, -1).join(', ')} or ${BUILDS.at(-1)}, not "${v}"`)
      o.builds = named
    }
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`)
    else if (!o.script) o.script = a
    else throw new Error(`unexpected argument ${a}`)
  }
  if (!o.script) throw new Error(USAGE)
  if (o.cap === undefined) throw new Error('--cap <n> is needed: the most paid attempts this run may make')
  if (!Number.isInteger(o.atOnce) || o.atOnce < 1) throw new Error('--at-once must be a whole number of 1 or more')
  return o
}

// The args as the run is given them, and the folder it works in. A relative repoDir is made
// absolute once, from the launcher's own folder, and that one path is the worked folder unless
// --cwd names another (which preflight then refuses) and the repoDir the kit's agents are sent to.
export function launchArgs(args: unknown, cwd: string | undefined, from = process.cwd()): { args: unknown; cwd: string } {
  const a = args !== null && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : null
  const repoDir = a && typeof a.repoDir === 'string' && a.repoDir.length > 0 ? path.resolve(from, a.repoDir) : null
  const out = a && repoDir ? { ...a, repoDir } : args
  return { args: out, cwd: path.resolve(from, cwd ?? repoDir ?? from) }
}

// The folder a linked worktree's git writes in, which is the main checkout's .git: a commit there
// takes index.lock under <main>/.git/worktrees/<name>, outside the worktree, so a seat limited to
// the worktree cannot commit. Null when the folder is not a linked worktree, or git cannot say.
export function worktreeGitDir(cwd: string): string | null {
  const got = git(cwd, ['rev-parse', '--git-dir', '--git-common-dir'])
  const [own, common] = got.ok ? got.out.split('\n') : []
  if (!own || !common) return null
  const [a, b] = [realOf(path.resolve(cwd, own)), realOf(path.resolve(cwd, common))]
  const same = process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  return same ? null : b
}

// The folders of the files the run reads that lie outside the worked repo and under no folder the
// seats are given, as a plan in the main checkout's private/ is for a run in a worktree. Said, not
// refused: a seat may still read them. `inputs`: pathsOf's, relative ones the repo's.
export function readsOutside(cwd: string, inputs: string[], extraDirs: string[]): string[] {
  const top = git(cwd, ['rev-parse', '--show-toplevel'])
  const root = realOf(top.ok && top.out ? top.out : cwd)
  const dirs = new Set<string>()
  for (const f of inputs) {
    const at = realOf(path.dirname(path.resolve(cwd, f)))
    if (!within(root, at) && !extraDirs.some((d) => within(realOf(d), at))) dirs.add(at)
  }
  return [...dirs]
}

export type SeatsFrom = 'file' | 'kit default' | 'none' | 'brief' | 'branch' | 'pair'

// The seat map a run is given: the --seats file as it is, else the kit's default for a kit
// script, else none (every seat Claude, with the script's own models). `--fallback` names where
// each vendor's seats go when it has no room, and `--builds codex` puts the build and fix seats on
// Codex, in the kit's default only: a file names its own.
export function seatsFor(scriptName: string | null, file: SeatMap | null, fallback: boolean, builds: Builds = DEFAULT_BUILDS): { map: SeatMap; from: SeatsFrom } {
  if (fallback && (file || !kitSeats(scriptName))) throw new Error("--fallback is for the kit's default seat map, used with a kit script and no --seats; a seat map file names its own fallback")
  if (builds !== DEFAULT_BUILDS && (file || !kitSeats(scriptName))) throw new Error("--builds is for the kit's default seat map, used with a kit script and no --seats; a seat map file names its own builders")
  if (file) return { map: file, from: 'file' }
  const kit = kitSeats(scriptName, { fallback, builds })
  return kit ? { map: kit, from: 'kit default' } : { map: {}, from: 'none' }
}

const CLAUDE_TOOLS = 'Bash,Read,Edit,Write,Glob,Grep'
// `readOnly`: the run is a read-only brief, whose seat is not writable.
// `web`: the run is a web brief. Its `reader` is shown on a line of its own: the web, read-only, no
// shell (Claude: READER_TOOLS; Codex: live web search, read-only sandbox). Every other label has no web.
// `labels`: the label of each changed call, by its key, when they are known (a branch's ask).
// `reads`: the labels whose calls may change nothing, where the run's others may (a pair's readings).
type Shown = { lean: boolean; permissionMode?: string; readOnly?: boolean; web?: boolean; from?: SeatsFrom; labels?: Record<string, string>; reads?: string[] }

// One launch option sets both vendors' context (seats/claude.ts, seats/codex.ts).
const context = (o: Shown): string => (o.lean ? 'lean context' : 'default context')

// One seat as it would run: who, on what, and with which permissions. `kit`: the model and effort
// the kit hands the call, when known; unknown, the script's choice is all that can be said.
const SEAT_TEXT: Record<Vendor, (r: SeatRule, o: Shown, kit?: Ask) => string> = {
  claude(r, o, kit) {
    const sent = kit ? sentOf(r, kit) : named(r)
    const { model } = sent
    // The effort the adapter will send for this model, not the one named: Haiku is sent none.
    const effort = VENDORS.claude.effort(model, sent.effort)
    const on = kit
      ? `claude ${model ?? '(no model)'}${effort ? `/${effort}` : ', no effort'}`
      : model
        ? `claude ${model}${effort ? `/${effort}` : takesEffort(model) ? `, the effort the script asks for${ownEffort(r)}` : ', no effort'}`
        : r.tier ? `claude, ${roleTier(r)}, ${effort ? `effort ${effort}` : `the effort the script asks for${ownEffort(r)}`}`
          : effort ? `claude, the model the script asks for, effort ${effort}` : 'claude, the model and effort the script asks for'
    return `${on}, permission mode ${o.permissionMode ?? 'auto'}, tools ${o.web ? READER_TOOLS : o.readOnly ? READ_TOOLS : CLAUDE_TOOLS}, ${context(o)}${o.readOnly && !o.web && !o.lean ? ', but no MCP servers' : ''}`
  },
  // It ignores the script's Claude model, but for the tier that comes to; the effort is the rule's, else
  // the call's, else the tier's own.
  codex(r, o, kit) {
    const sent = kit ? sentOf(r, kit) : named(r)
    const effort = VENDORS.codex.effort(sent.model, sent.effort)
    const sandbox = `sandbox ${o.readOnly || o.web ? 'read-only' : 'workspace-write'}, ${o.web ? 'live web search' : 'no web search'}, ${context(o)}`
    const byRole = !sent.model && r.tier !== undefined
    const on = byRole ? `codex, ${roleTier(r)}` : `codex ${sent.model ?? '(no model)'}`
    // A rule that names an effort pins it; one that names none leaves it to the call: the kit's for
    // its role, when the role is known, else said as what it is. A known role's tier has given its own
    // effort by now, if it has one.
    if (effort) return `${on}${byRole ? ', effort ' : '/'}${effort}${!r.effort && kit?.effort ? " (the kit's effort for the role)" : ''}, ${sandbox}`
    return `${on}, ${o.from === 'kit default' ? "the kit's effort per role" : 'the effort the script asks for'}${kit ? '' : ownEffort(r)}, ${sandbox}`
  },
}
// What a rule says by itself, with no ask known: its model, or its tier's, and only the effort it names.
const named = (r: SeatRule): { model?: string; effort?: string } => ({ model: r.tier === 'role' ? undefined : sentOf(r, {}).model, effort: r.effort })
// A rule that goes by the role's tier, where no role is known: every model it may come to.
const roleTier = (r: SeatRule): string => `the model of the tier the call asks for (${tiersText(VENDORS[r.seat as Vendor], 'model')})`
// What a call that names no effort gets from the tier, when it may get one.
function ownEffort(r: SeatRule): string {
  const row = rowOf(r.seat)
  if (!row || r.tier === undefined) return ''
  const own = r.tier === 'role' ? tiersText(row, 'effort') : row.tiers[r.tier].effort
  if (!own) return ''
  return r.tier === 'role' ? `, else the tier's own (${own})` : `, else ${own}`
}
function seatText(r: SeatRule, o: Shown, kit?: Ask): string {
  const wrong = tierReason(r)
  if (wrong) return `${r.seat}, refused: it ${wrong}`
  if (isVendor(r.seat)) return SEAT_TEXT[r.seat](r, o, kit)
  const effort = r.effort ?? kit?.effort
  return `${r.seat}${r.model ? ` ${r.model}` : ''}${effort ? `/${effort}` : ''}`
}

function mapLines(map: SeatMap, o: Shown): string[] {
  // A web brief: the reader alone has the web, read-only; every other label is shown without it.
  const reader = o.web ? [`  ${READER_LABEL} (reads the web, first): ${seatText(ruleFor(map, READER_LABEL), { ...o, readOnly: true })}`] : []
  const rest: Shown = { ...o, web: false }
  const rules = Object.entries(map.rules ?? {}).filter(([label]) => !(o.web && label === READER_LABEL))
  const lines = rules.map(([label, r]) => `  ${label}: ${seatText(r, o.reads?.includes(label) ? { ...rest, readOnly: true } : rest)}`)
  lines.push(`  ${rules.length || reader.length || Object.keys(map.calls ?? {}).length ? 'every other label' : 'every label'}: ${seatText(map.default ?? { seat: DEFAULT_VENDOR }, rest)}`)
  return [...reader, ...lines]
}

// Each changed call (`calls`), with its own seat. The map holds its key and not its label: unless the
// label is given, a web brief's, which may be its reader, is not said to be the writer.
function callLines(map: SeatMap, o: Shown): string[] {
  return Object.entries(map.calls ?? {}).map(([key, r]) => {
    const label = o.labels?.[key]
    const reads = o.web === true && label === READER_LABEL
    return `  the changed call ${key.slice(0, 8)}: ${seatText(r, { ...o, web: reads, readOnly: reads || o.readOnly === true })}${o.web && label === undefined ? ' (if it is the reader, the web and read-only instead)' : ''}${r.prompt === undefined ? '' : ', with a prompt of its own'}; it never goes to a fallback`
  })
}

// Each role the kit will dispatch, under each label, as this map seats it: labels one role sends
// to the same seat on the same model are one line.
function dispatchLines(map: SeatMap, dispatched: Dispatched, o: Shown): string[] {
  const lines: string[] = []
  for (const part of dispatched) {
    if (part.unknown) {
      lines.push(`  ${part.who}: its seats and costs are not known: ${part.unknown}`)
      continue
    }
    if (dispatched.length > 1) lines.push(`  ${part.who}:`)
    const pad = dispatched.length > 1 ? '    ' : '  '
    for (const d of part.roles) {
      const by = new Map<string, string[]>()
      for (const label of d.labels) {
        const rule = ruleFor(map, label)
        const commit = rowOf(rule.seat)?.commitsInWorktree === false && COMMITTER_LABEL.test(label) ? ', the engine commits in a linked worktree' : ''
        const text = seatText(rule, o, d) + commit
        by.set(text, [...(by.get(text) ?? []), label])
      }
      for (const [text, labels] of by) lines.push(`${pad}${d.role} (${labels.join(', ')}): ${text}`)
    }
  }
  if (dispatched.some((p) => p.unknown)) lines.push('  the map by label, for the calls whose seats are not known:', ...mapLines(map, o).map((l) => `  ${l}`))
  else lines.push(`  any other label: ${seatText(map.default ?? { seat: DEFAULT_VENDOR }, o)}`)
  return lines
}

// Both maps a run may settle on, with each seat's permissions and the cap: shown before the
// paid-run ask (decision 22), and again at launch before anything is paid for. For a kit script,
// `dispatched` is every role the kit will call, with the model and effort it resolves from its
// profile, budget, tier and the args: each is shown as each map seats it.
export function describeSeats(map: SeatMap, o: Shown & { cap: number; from: SeatsFrom; dispatched?: Dispatched | null; limits?: LimitsRead }): string[] {
  const whose = o.from === 'branch' ? "that run's seat map, with the one call changed" : o.from === 'brief' ? "the brief's own seat map" : o.from === 'pair' ? "the pair's own seat map, one vendor to each side" : o.from === 'file' ? 'the seat map given with --seats' : o.from === 'kit default' ? "the kit's default seat map" : 'no seat map: every seat is Claude'
  const out = [`seats: ${whose}; cap: ${o.cap} paid attempts`]
  // One whose account is asked live is held to its room before the run, and its seats may go to a fallback.
  const live = vendorsIn(map).find(isLive)
  // The limits in force: the default, then limits.json, then this seat map. Said before the run so a
  // developer who wants other limits finds how to set them before a window is what refuses a call.
  const read = o.limits ?? noLimits()
  const limits = (v: Vendor): string => `${VENDORS[v].name} ${figuresText(inForce(read[v], map[v]))}`
  const goTo = vendorsIn(map).map((v) => fallbackOf(map, v)?.seat).filter(isVendor)
  out.push(`limits in force: ${[...new Set([DEFAULT_VENDOR, ...(live ? [live] : []), ...goTo])].map(limits).join('; ')}; change one: npm run engine -- room --set <claude|codex>.<five-hour|weekly>=<n>`)
  const lines = (m: SeatMap): string[] => [...callLines(m, o), ...(o.dispatched ? dispatchLines(m, o.dispatched, o) : mapLines(m, o))]
  // Where a vendor's seats go with its fallback. `none`: when it has no room, in words. `when`: when they go at the
  // start. Later a near reset is waited for first (runtime.ts, mayStart).
  const falls = (v: Vendor, none: string, when: string): string[] | null => {
    const { name } = VENDORS[v]
    const to = fallbackOf(map, v)
    if (!to) return null
    if (ownFallback(map, v)) return [`the seat map names ${name} as ${name}'s own fallback: such a run stops at precondition`]
    const then = swapSeats(map, v, to)
    if (changedOn(map, v)) return [`the changed call is on ${name}: a run where ${none} stops at precondition`, `if ${name} has no room later in the run, the other calls go to the fallback, so its checks may be same-vendor from there`, ...lines(then)]
    return [`with the fallback, when ${when} at the start, or later has none until past the longest wait or refuses a call for usage${vendorsIn(then).length > 1 ? '' : ': same-vendor checks'}`, ...lines(then)]
  }
  // Those of a vendor that is not asked live. Without a fallback nothing is said of it here.
  const more = vendorsIn(map).filter((v) => !isLive(v)).flatMap((v) => falls(v, `${VENDORS[v].name} has no room`, `${VENDORS[v].name} has no room`) ?? [])
  if (!live) return [...out, ...lines(map), ...more]
  const { name } = VENDORS[live]
  const { fiveHourMax: five, weeklyMax: week } = inForce(read[live], map[live]).budget
  const age = map[live]?.maxAgeHours ?? ROOM_DEFAULTS.maxAgeHours
  out.push(`with ${name}, when it has room (five-hour window at or below ${five} percent, weekly at or below ${week} percent, figures at most ${age} hours old):`, ...lines(map))
  const none = `${name} has no room, or figures too old,`
  out.push(...(falls(live, none, `${name} has no room or its figures are too old`) ?? [`no fallback is named: a run where ${name} has no room, or figures too old, stops at precondition${o.from === 'kit default' || o.from === 'brief' ? ' (--fallback names Claude Opus high)' : ''}`]))
  return [...out, ...more]
}
