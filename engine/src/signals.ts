// Feedback signals: what went wrong in a run, written for tare's digest in the shared format (v1,
// https://github.com/BirchDesignLab/tare/blob/master/docs/feedback-format.md). Neither tool imports
// the other; that page is the whole contract.
//
// The mapper is pure: a journal line in, zero or more drafts out, from structured fields only (a
// call's kind of failure, its refused tools, its context, the kit's own labels and the gate's `ok`).
// No free text read from a line is ever written: `text` is one of the sentences below with numbers
// and enums put in, and `detail` holds numbers, booleans and enums from this file's own lists.
//
// The writer appends each record to the run's own file as it happens, so a run that dies leaves what
// it had: `<data>/feedback/<YYYY-MM>/centimanus-engine-<run id>.jsonl`, the month being the UTC month
// the file was opened. The engine process running the run is its only writer; `clear` adds run:died
// once that process is gone. A write that fails loses only itself and is said once; nothing here
// throws into the run.

import fs from 'node:fs'
import path from 'node:path'
import type { Line } from './journal.ts'
import { ROOT, git } from './paths.ts'
import type { Vendor } from './seats/vendors.ts'

export const SOURCE = 'centimanus/engine'
export const EMITTER = SOURCE.replace(/\//g, '-')
export const FEEDBACK_DIR = 'feedback'
// A call that filled this much of its context is said on the terminal (runtime.ts), and signalled.
export const CONTEXT_SAID = 0.8

export type Tool = 'centimanus' | 'kit'
export type Detail = Record<string, string | number | boolean>
export type Draft = { at: string; signature: string; tool?: Tool; vendor?: Vendor; count?: number; text?: string; detail?: Detail; ref?: string }
export type FeedbackRecord = { v: 1; id: string; at: string; source: string; version: string; run: string; signature: string; project: string | null; tool?: Tool; vendor?: Vendor; count?: number; text?: string; detail?: Detail; ref?: string }
// A call or a launch held by the window check: waited `minutes`, or refused (`minutes` until the
// reset, when it is known).
export type Held = { at: string; vendor: Vendor; minutes: number | null; refused: boolean; ref?: string }

const SIGNATURE = /^[a-z0-9:-]+$/
const RUN_ID = /^[A-Za-z0-9_-]{1,80}$/
const TEXT_MAX = 200

// The codes seat:failed carries (the format's list). A call the engine ended is not a failed seat.
const CODES = new Set(['exit', 'timeout', 'unread', 'refused-start'])
// Where a kit run stopped, as one of this file's own words: never the stop point's own text.
const STOP_AT: Array<[RegExp, string]> = [
  [/^STOP$/, 'brief-stop'], [/^LEFT$/, 'brief-left'], [/^minorsOnly$/, 'minors-only'], [/^precondition(:|$)/, 'precondition'], [/^budget$/, 'budget'],
  [/^gate-/, 'gate'], [/^verify-?head/i, 'verify-head'], [/^implementer/, 'implementer'], [/^review$/, 'review'], [/^re-review/, 're-review'],
  [/^ruler/, 'ruler'], [/^fixer/, 'fixer'], [/^checker/, 'checker'], [/^progress/, 'progress'],
]
// The kit's own scripts, by the name in their meta, and its labels (kit.ts, taskDispatch).
const KIT_SCRIPTS = new Set(['sdd-task', 'sdd-wave', 'branch-review'])
const GATE_LABEL = /^gate-(0|r([1-9]\d*))(-retry)?$/
const FIXER_ROUND = /^fixer-r([1-9]\d*)$/

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const vendorOf = (seat: unknown): Vendor | undefined => (seat === 'claude' || seat === 'codex' ? seat : undefined)
const Who = (v: Vendor): string => (v === 'claude' ? 'Claude' : 'Codex')
// The workflow a trail ends in, by its meta name: `sdd-wave/sdd-task#2` is sdd-task.
const workflowOf = (trail: unknown): string => (typeof trail === 'string' ? (trail.split('/').at(-1) ?? '').replace(/#\d+$/, '') : '')

export type Mapper = { line(l: Line): Draft[]; held(h: Held): Draft[] }

// One run's mapper. It remembers only what later lines need: each call's seat and label by key,
// the rounds each kit task's fixers ran, and the run's top script.
export function signalMapper(runId: string): Mapper {
  const calls = new Map<string, { seat: unknown; label: string; trail: string }>()
  const rounds = new Map<string, number>()
  let root = ''
  const ref = (l: Line): string => `${runId}:${l.seq}`

  const line = (l: Line): Draft[] => {
    const at = l.t
    const out: Draft[] = []
    const add = (d: Omit<Draft, 'at' | 'ref'>): void => void out.push({ at, ...d, ref: ref(l) })
    if (l.type === 'run_start') {
      const retry = num(obj(l.launch)?.retry)
      if (retry !== null && retry >= 1) add({ signature: 'task:retry', text: `A wave went on by itself from a run whose calls failed (attempt ${retry + 1}).`, detail: { attempt: retry + 1 } })
    } else if (l.type === 'workflow_start') {
      if (!root && typeof l.trail === 'string' && !l.trail.includes('/')) root = workflowOf(l.trail)
    } else if (l.type === 'agent_reserved') {
      const label = typeof l.label === 'string' ? l.label : ''
      const trail = typeof l.trail === 'string' ? l.trail : ''
      calls.set(String(l.key), { seat: l.seat, label, trail })
      const m = FIXER_ROUND.exec(label)
      if (m && workflowOf(trail) === 'sdd-task') rounds.set(trail, Math.max(rounds.get(trail) ?? 0, Number(m[1])))
    } else if (l.type === 'agent_end') {
      const c = calls.get(String(l.key))
      const vendor = vendorOf(c?.seat)
      const v = vendor ? { vendor } : {}
      if (l.ok !== true) {
        if (l.wall === true && vendor) add({ signature: 'usage:wall', vendor, text: `${Who(vendor)}'s usage limit refused a call.` })
        else if (l.failure !== 'ended') {
          const code = typeof l.failure === 'string' && CODES.has(l.failure) ? l.failure : null
          add({ signature: 'seat:failed', ...v, text: code ? `A paid call failed (${code}).` : 'A paid call failed.', ...(code ? { detail: { code } } : {}) })
        }
      }
      const denials = num(l.denials)
      if (vendor === 'claude' && denials !== null && denials > 0) add({ signature: 'seat:refused-tool', vendor, count: denials, text: `Claude refused ${denials} tool use(s) in one call.` })
      const ctx = obj(l.context)
      const peak = num(ctx?.peak)
      const window = num(ctx?.window)
      if (peak !== null && window !== null && window > 0 && peak / window >= CONTEXT_SAID) {
        const pct = Math.round((100 * peak) / window)
        add({ signature: 'context:peak', ...v, text: `A call filled ${pct} percent of its context window.`, detail: { pct } })
      }
      // The kit's gate and review, read from their structured answers only.
      const output = obj(l.output)
      if (l.ok === true && c && output && workflowOf(c.trail) === 'sdd-task') {
        const g = GATE_LABEL.exec(c.label)
        if (g) {
          const problems = Array.isArray(output.problems) ? output.problems.length : 0
          const guardHits = Array.isArray(output.guardHits) ? output.guardHits.length : 0
          if (output.ok === false || guardHits > 0) add({ signature: 'gate:red', tool: 'kit', text: "The kit's gate was red.", detail: { round: g[2] ? Number(g[2]) : 0, problems: output.ok === false ? problems : 0, guardHits } })
        } else if (c.label === 'review' && output.verdict === 'fail') {
          add({ signature: 'gate:red', tool: 'kit', text: "The kit's review asked for fixes.", detail: { gate: 'review' } })
        }
      }
    } else if (l.type === 'workflow_end') {
      const trail = typeof l.trail === 'string' ? l.trail : ''
      const n = rounds.get(trail) ?? 0
      if (n > 1) add({ signature: 'review:fix-rounds', tool: 'kit', text: `A task took ${n} fix rounds.`, detail: { rounds: n } })
      rounds.delete(trail)
    } else if (l.type === 'run_end') {
      const how = typeof l.how === 'string' ? l.how : ''
      const outcome = obj(l.outcome)
      let why: string | null = null
      let stopAt: string | null = null
      if (how === 'returned' && (outcome?.what === 'stopped' || outcome?.what === 'parked')) {
        why = outcome.what
        if (typeof outcome.stopPoint === 'string') stopAt = STOP_AT.find(([re]) => re.test(outcome.stopPoint as string))?.[1] ?? 'other'
      } else if (['precondition', 'capped', 'threw', 'unkept', 'broke'].includes(how)) why = how
      // Interrupted with a reason is the engine's own doing; without one, the developer ended it.
      else if (how === 'interrupted' && typeof l.reason === 'string' && l.reason) why = 'interrupted'
      if (why) {
        const tool: Tool | undefined = how === 'broke' ? 'centimanus' : how === 'returned' && KIT_SCRIPTS.has(root) ? 'kit' : undefined
        add({ signature: 'run:stopped', ...(tool ? { tool } : {}), text: `The run stopped for the developer (${why}).`, detail: { why, ...(stopAt ? { at: stopAt } : {}) } })
      }
    }
    return out
  }

  const held = (h: Held): Draft[] => {
    const minutes = h.minutes === null ? null : Math.max(0, Math.round(h.minutes))
    const text = h.refused
      ? `The window check refused ${Who(h.vendor)}${minutes === null ? '' : `, ${minutes} min before its reset`}.`
      : `A call waited ${minutes ?? 0} min on ${Who(h.vendor)}'s window check.`
    return [{ at: h.at, signature: 'room:held', vendor: h.vendor, text, detail: { refused: h.refused, ...(minutes === null ? {} : { minutes }) }, ref: h.ref ?? runId }]
  }

  return { line, held }
}

// A draft as a record of the format. Null when its signature is not one the format takes.
export function toRecord(d: Draft, o: { id: string; run: string; version: string; project: string | null }): FeedbackRecord | null {
  if (!SIGNATURE.test(d.signature)) return null
  return {
    v: 1, id: o.id, at: d.at, source: SOURCE, version: o.version, run: o.run, signature: d.signature, project: o.project,
    ...(d.tool ? { tool: d.tool } : {}),
    ...(d.vendor ? { vendor: d.vendor } : {}),
    ...(d.count !== undefined && Number.isInteger(d.count) && d.count >= 1 ? { count: d.count } : {}),
    ...(d.text ? { text: d.text.slice(0, TEXT_MAX) } : {}),
    ...(d.detail && Object.keys(d.detail).length ? { detail: d.detail } : {}),
    ...(d.ref ? { ref: d.ref } : {}),
  }
}

export const monthOf = (at: Date): string => at.toISOString().slice(0, 7)
export const fileName = (runId: string): string => `${EMITTER}-${runId}.jsonl`
export const feedbackFile = (data: string, runId: string, at: Date): string => path.join(data, FEEDBACK_DIR, monthOf(at), fileName(runId))

// The run's file when it has one already, in whatever month it was opened.
export function existingFile(data: string, runId: string): string | null {
  const top = path.join(data, FEEDBACK_DIR)
  try {
    for (const month of fs.readdirSync(top).sort().reverse()) {
      const f = path.join(top, month, fileName(runId))
      if (fs.existsSync(f)) return f
    }
  } catch {
    // No folder: no file.
  }
  return null
}

// The owner/name of a remote's address: the last two parts of its path, with no user, password or
// host. Null for anything that is not a host's address (a folder used as a remote, for one).
export function projectFromRemote(url: string): string | null {
  const u = url.trim()
  const m = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(u) ?? /^[^@/\\\s]+@[^:/\\\s]+:(.+)$/.exec(u)
  if (!m) return null
  const parts = (m[1] as string).replace(/\/+$/, '').replace(/\.git$/, '').split('/').filter(Boolean)
  if (parts.length < 2) return null
  const [owner, name] = parts.slice(-2) as [string, string]
  return /^[A-Za-z0-9_.-]+$/.test(owner) && /^[A-Za-z0-9_.-]+$/.test(name) ? `${owner}/${name}` : null
}

// Where a run worked: its origin remote's owner/name, else its repo's top folder name, else null.
export function projectOf(cwd: string): string | null {
  const remote = git(cwd, ['remote', 'get-url', 'origin'])
  const named = remote.ok ? projectFromRemote(remote.out) : null
  if (named) return named
  const top = git(cwd, ['rev-parse', '--show-toplevel'])
  return top.ok && top.out ? path.basename(top.out) || null : null
}

// This engine's build: the package version and the short commit of the checkout it runs from, read
// once a process. The package version alone when git cannot say.
let version: string | null = null
export function versionOf(): string {
  if (version !== null) return version
  let pkg = '0.0.0'
  try {
    const v = (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version?: unknown }).version
    if (typeof v === 'string' && v) pkg = v
  } catch {
    // The default stands.
  }
  const sha = git(ROOT, ['rev-parse', '--short', 'HEAD'])
  version = sha.ok && /^[0-9a-f]{4,40}$/.test(sha.out) ? `${pkg}+${sha.out}` : pkg
  return version
}

// How a record reaches its file. A test may replace it to make a write fail.
export const feedbackOps = { append: (file: string, text: string): void => fs.appendFileSync(file, text) }

export type Writer = { line(l: Line): void; held(h: Held): void }

// One run's writer. `version` and `project` are worked out when the writer is made (the run's start),
// not at its first record: that record is often a failed call, and git's time there would delay what
// the runtime does next (a usage wall's hold reads the clock against the reset).
export function feedbackWriter(o: { data: string; runId: string; cwd: string; say: (line: string) => void; version?: string; project?: string | null; now?: () => Date }): Writer {
  const mapper = signalMapper(o.runId)
  let file: string | null = null
  let n = 0
  let said = false
  let who: { version: string; project: string | null } | null = null
  try {
    who = { version: o.version ?? versionOf(), project: o.project !== undefined ? o.project : projectOf(o.cwd) }
  } catch {
    // Worked out again at the first record.
  }
  const write = (drafts: Draft[]): void => {
    if (!drafts.length || !RUN_ID.test(o.runId)) return
    try {
      who ??= { version: o.version ?? versionOf(), project: o.project !== undefined ? o.project : projectOf(o.cwd) }
      if (file === null) {
        const found = existingFile(o.data, o.runId)
        file = found ?? feedbackFile(o.data, o.runId, (o.now ?? (() => new Date()))())
        if (found) n = fs.readFileSync(found, 'utf8').split('\n').filter(Boolean).length
      }
      const at = file
      for (const d of drafts) {
        const r = toRecord(d, { id: `${o.runId}:${n + 1}`, run: o.runId, version: who.version, project: who.project })
        if (!r) continue
        try {
          fs.mkdirSync(path.dirname(at), { recursive: true })
          feedbackOps.append(at, `${JSON.stringify(r)}\n`)
          n += 1
        } catch (e) {
          fail(e)
        }
      }
    } catch (e) {
      fail(e)
    }
  }
  const fail = (e: unknown): void => {
    if (said) return
    said = true
    try {
      o.say(`feedback signals could not be written: ${e instanceof Error ? e.message : String(e)}; the run goes on without them`)
    } catch {
      // Not said either.
    }
  }
  return {
    line: (l) => {
      try {
        write(mapper.line(l))
      } catch (e) {
        fail(e)
      }
    },
    held: (h) => {
      try {
        write(mapper.held(h))
      } catch (e) {
        fail(e)
      }
    },
  }
}

// `clear` found a run dead: its process is gone and its journal has no end. run:died goes into the
// run's own file, once: a second clear finds it there and adds nothing. Never throws.
export function writeDied(data: string, runId: string, repo: string, o: { version?: string; project?: string | null; now?: Date } = {}): 'written' | 'already' | 'failed' {
  if (!RUN_ID.test(runId)) return 'failed'
  try {
    const now = o.now ?? new Date()
    const found = existingFile(data, runId)
    const lines = found ? fs.readFileSync(found, 'utf8').split('\n').filter(Boolean) : []
    if (lines.some((l) => /"signature":"run:died"/.test(l))) return 'already'
    const file = found ?? feedbackFile(data, runId, now)
    const r = toRecord({ at: now.toISOString(), signature: 'run:died', tool: 'centimanus', text: 'A run was found dead and cleared.', ref: runId }, {
      id: `${runId}:died`, run: runId, version: o.version ?? versionOf(), project: o.project !== undefined ? o.project : projectOf(repo),
    }) as FeedbackRecord
    fs.mkdirSync(path.dirname(file), { recursive: true })
    feedbackOps.append(file, `${JSON.stringify(r)}\n`)
    return 'written'
  } catch {
    return 'failed'
  }
}
