// The brief command's parts: a free-form brief read from a file or stdin, run as one call on either
// vendor. What main.ts needs of it: the options parsed from the command line, the seat map and the
// args built from them. Nothing here starts a seat or touches a repo.

import path from 'node:path'
import type { SeatMap } from './runtime.ts'
import { BRIEF_SCRIPT } from './seatcommit.ts'
import type { Finish } from './seatcommit.ts'
import { noGate, takeGate, wholeGate } from './show.ts'
import type { Gate } from './show.ts'
import { CLAUDE_FALLBACK, MODEL_TIERS, isModelTier } from './seats/tiers.ts'
import { VENDORS, VENDOR_NAMES, isVendor } from './seats/vendors.ts'
import type { Vendor } from './seats/vendors.ts'
import { FLAGS_ALONE } from './wave.ts'
import type { Then } from './wave.ts'

export type BriefOptions = {
  text: string // the brief
  on: Vendor
  repo: string
  cap: number
  model: string
  effort: string
  name: string
  readOnly: boolean
  web: boolean // a reader seat reads the web first (Claude's WebFetch and WebSearch, Codex's live web search), with no shell and no writes; the writer after it has no web (#113)
  then: Then | null
  gate: Gate // --show, --expect, --run-id-file (show.ts)
  rest: string[] // run's own options, passed on as they are
}

// Where the brief comes from, injected so a test reads nothing of this machine.
export type BriefIO = { readFile: (file: string) => string; readStdin: () => string }

export const BRIEF_USAGE = 'usage: npm run engine -- brief <file | -> --on claude|codex --repo <dir> --cap <n> [--model <m> | --tier <probe|small|build|top>] [--effort <e>] [--name <text>] [--read-only] [--web] [--then push|pr] [--fallback] [--show [--seats-only] | --expect <digest>] [--run-id-file <file>] [run\'s options]'

// The most characters of a brief's first heading or line taken as its name.
const NAME_MAX = 80

// The run's name when none is given: the brief's first markdown heading, else its first line.
export function nameOf(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const heading = lines.map((l) => /^ {0,3}#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(l)?.[1]?.trim()).find((h) => h)
  const first = lines.map((l) => l.trim()).find((l) => l !== '')
  return (heading ?? first ?? '').replace(/\s+/g, ' ').slice(0, NAME_MAX).trim()
}

const NOT_TAKEN = ['--cwd', '--args', '--seats']

export function parseBrief(argv: string[], io: BriefIO): BriefOptions {
  const o: { file?: string; on?: string; repo?: string; cap?: string; model?: string; tier?: string; effort?: string; name?: string; readOnly: boolean; web: boolean; then: Then | null; rest: string[] } = { readOnly: false, web: false, then: null, rest: [] }
  const gate = noGate()
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const next = (): string => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '--on') o.on = next()
    else if (a === '--repo') o.repo = next()
    else if (a === '--cap') o.cap = next()
    else if (a === '--model') o.model = next()
    else if (a === '--tier') o.tier = next()
    else if (a === '--effort') o.effort = next()
    else if (a === '--name') o.name = next()
    else if (a === '--read-only') o.readOnly = true
    else if (a === '--web') o.web = true
    else if (a === '--then') {
      const v = next()
      if (v !== 'push' && v !== 'pr') throw new Error(`--then must be push or pr, not "${v}"`)
      o.then = v
    } else if (a === '--seats-only') gate.seatsOnly = true
    else if (takeGate(gate, a, next)) continue
    else if (NOT_TAKEN.includes(a)) throw new Error(`${a} is not taken: a brief works in --repo, on the args and seats it builds from its flags`)
    else if (a.startsWith('--')) {
      o.rest.push(a)
      if (!FLAGS_ALONE.has(a) && i + 1 < argv.length) o.rest.push(argv[++i] as string)
    } else if (a === '-' || !a.startsWith('-')) {
      if (o.file !== undefined) throw new Error(`unexpected argument ${a}: the brief is one file, or - for stdin`)
      o.file = a
    } else throw new Error(`unexpected argument ${a}`)
  }
  if (o.file === undefined) throw new Error(BRIEF_USAGE)
  if (o.on === undefined) throw new Error(`--on is needed: ${VENDOR_NAMES.join(' or ')}, the vendor the brief runs on`)
  if (!isVendor(o.on)) throw new Error(`--on must be ${VENDOR_NAMES.join(' or ')}, not "${o.on}"`)
  if (o.repo === undefined) throw new Error('--repo is needed: the checkout the brief works in')
  if (o.cap === undefined) throw new Error('--cap is needed: the most paid attempts this run may make')
  const cap = o.cap.trim() === '' ? Number.NaN : Number(o.cap)
  if (!Number.isInteger(cap) || cap < 1) throw new Error(`--cap must be a whole number of 1 or more, not "${o.cap}"`)
  if (o.web && !o.readOnly && cap < 2) throw new Error('--cap must be 2 or more with --web: a writable web brief makes two calls, a reader with the web and then a writer without it')
  if (o.then && o.readOnly) throw new Error('--then cannot go with --read-only: a read-only brief commits nothing, so there is nothing to push')
  if (o.name !== undefined && o.name.trim() === '') throw new Error('--name is empty')
  if (o.tier !== undefined && o.model !== undefined) throw new Error('--tier and --model both name the model: give one of them')
  if (o.tier !== undefined && !isModelTier(o.tier)) throw new Error(`--tier must be ${MODEL_TIERS.slice(0, -1).join(', ')} or ${MODEL_TIERS.at(-1)}, not "${o.tier}"`)
  const text = o.file === '-' ? io.readStdin() : io.readFile(o.file)
  if (text.trim() === '') throw new Error(`the brief is empty: ${o.file === '-' ? 'nothing came on stdin' : o.file}`)
  // A tier is its model from here on, so the kept seat map, and what goes on from the run, name that one.
  const { tiers, models: { brief: dflt } } = VENDORS[o.on]
  const tier = o.tier === undefined ? undefined : tiers[o.tier]
  return {
    text, on: o.on, repo: path.resolve(o.repo), cap,
    model: tier?.model ?? o.model ?? dflt.model, effort: o.effort ?? tier?.effort ?? dflt.effort,
    name: o.name?.trim() ?? nameOf(text), readOnly: o.readOnly, web: o.web, then: o.then, gate: wholeGate(gate), rest: o.rest,
  }
}

// The bundled workflow's own file: a brief runs it as run would run any script.
export { BRIEF_SCRIPT }

// run's options as a brief passes them on, and whether --fallback was one: it is not run's here, it is
// folded into the seat map (briefSeatMap) and never reaches run's parser, which would refuse it for a
// seat map it was not given. It is Codex's fallback, so it is refused for a Claude brief.
export function runOptions(o: Pick<BriefOptions, 'on' | 'rest'>): { rest: string[]; fallback: boolean } {
  const fallback = o.rest.includes('--fallback')
  if (fallback && !VENDORS[o.on].models.fallback) throw new Error('--fallback is for --on codex: it names Claude Opus high as the seat Codex goes to when it has no room')
  return { rest: o.rest.filter((a) => a !== '--fallback'), fallback }
}

// One rule for every call the brief makes: its one seat, model and effort. With `fallback`, the Codex
// seat goes to Claude Opus high for the whole run when Codex has no room, in the shape the kit's default
// seat map uses (seats/defaults.ts); without it such a run stops at precondition.
export const briefSeatMap = (o: Pick<BriefOptions, 'on' | 'model' | 'effort'>, fallback = false): SeatMap => ({
  default: { seat: o.on, model: o.model, effort: o.effort },
  ...(fallback ? { codex: { fallback: CLAUDE_FALLBACK } } : {}),
})

// What the bundled workflow (engine/workflows/brief.js) is handed. `commit` is the engine's own mode
// (seatcommit.ts): the engine commits a writable brief's work, whatever the vendor or the folder; a
// read-only brief commits nothing, and a dirty tree after it is reported. `web` is there only when
// asked for, so a brief without it keeps the args it always had; continue carries it with the rest.
export const briefArgs = (o: Pick<BriefOptions, 'readOnly' | 'name'> & { web?: boolean }, text: string): { brief: string; writable: boolean; name: string; commit: 'engine' | 'none'; web?: true } => ({ brief: text, writable: !o.readOnly, name: o.name, commit: o.readOnly ? 'none' : 'engine', ...(o.web ? { web: true as const } : {}) })

// ---------- the closing text ----------
const FILES_SHOWN = 8
const filesText = (files: string[]): string => (files.length <= FILES_SHOWN ? files.join(', ') : `${files.slice(0, FILES_SHOWN).join(', ')} and ${files.length - FILES_SHOWN} more`)

// What a brief's calls came to in the tree, as the run's end says it (RunEnd.finish): each commit the
// engine made, with its sha and files, or why none was made ("nothing was changed" as it stands), and any
// diff a read-only call left beside its output. A read-only brief that left nothing says so. Pure.
export function finishLines(f: Finish | undefined, readOnly = false, repo = 'the repo'): string[] {
  const out: string[] = []
  for (const c of f?.commits ?? []) {
    if (c.ok) out.push(`committed ${c.head.slice(0, 12)} (${c.files.length} file${c.files.length === 1 ? '' : 's'}): ${filesText(c.files)}`)
    else if (c.why === 'nothing was changed') out.push('nothing was changed')
    else if (c.why.startsWith('git commit failed')) {
      out.push(`the engine's commit failed: ${c.why.replace(/^git commit failed:\s*/, '').trim()}`)
      out.push(`the work is staged in ${repo}, not committed; continue will not commit it again (the call is answered from the journal). Commit it by hand, or fix the hook and run: git commit -F ${c.file ?? '<message file>'}`)
    } else out.push(`no commit was made: ${c.why}`)
  }
  for (const m of f?.moved ?? []) out.push(`read-only, yet the seat committed: HEAD moved from ${m.from.slice(0, 12)} to ${m.to.slice(0, 12)} (${m.from.slice(0, 12)}..${m.to.slice(0, 12)}); this outcome is not pushable`)
  for (const l of f?.left ?? []) {
    if (l.afterCommit) out.push(`the seat committed its own work and left ${l.paths} changed path(s) in the tree, not committed and not cleaned: the diff is in ${l.file}; this outcome is not pushable`)
    else out.push(`read-only, yet it left ${l.paths} changed path(s) in the tree, not committed and not cleaned: the diff is in ${l.file}`)
  }
  if (readOnly && !f?.left.length && !f?.moved?.length) out.push('read-only: nothing was changed')
  return out
}

// Whether the run can be said to have come to what was asked, and whether it left commits to push.
// Complete: the script returned, no call failed, the seat did not stop to ask (`stopped`, its last
// line was `STOP: <question>`: reader.ts), and no commit the engine tried to make failed (a seat that
// committed itself, or a tree it left unchanged, is not a failure). Pushable: complete, and a commit
// is there. Pure.
export function briefOutcome(how: string, failed: number, finish: Finish | undefined, stopped = false): { complete: boolean; pushable: boolean } {
  const commits = finish?.commits ?? []
  const benign = (why: string): boolean => /^(nothing was changed|nothing was left to stage|HEAD moved)/.test(why)
  // A read-only seat that committed, or a seat that committed and left work behind, is not a clean finish.
  const untidy = Boolean(finish?.moved?.length) || (finish?.left ?? []).some((l) => l.afterCommit)
  const complete = how === 'returned' && failed === 0 && !stopped && !untidy && commits.every((c) => c.ok || benign(c.why))
  const made = commits.some((c) => c.ok || c.why.startsWith('HEAD moved'))
  return { complete, pushable: complete && made }
}
