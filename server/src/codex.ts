// A Codex lane, as the inbox reads it: the rollout file Codex writes for every `codex exec`, read
// only. Pure: text in, facts out. No file is read here (codex-lanes.ts reads them).
//
// Codex writes `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, one JSON object
// per line, each with `timestamp`, `ordinal` (from 0), `type` and `payload`. Nothing documents it,
// so the shapes are from a capture of 59 real rollouts (scripts/probes/codex-rollouts.mjs,
// cli 0.177.4, 12-16-26). A handful of lines become facts; the rest (reasoning, tool output,
// token counts, the instructions and the account ids in the first line) are never journaled.
//
// Only a lane started by `codex exec` is read: `session_meta.source` is "exec". A review or other
// subagent of a lane has a source that is an object and is left out, and so is an interactive
// session, whose shapes no capture holds yet.

import type { HookEvent } from './types.ts'

export interface CodexFact {
  ordinal: number
  t: string
  kind: 'start' | 'context' | 'prompt' | 'task_started' | 'task_complete' | 'tool'
  [key: string]: unknown
}

// A thread id as Codex makes them, taken from the end of the rollout's file name.
export const CODEX_THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ROLLOUT_NAME = /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/

// The thread id a rollout's file name carries, or null when the name is not a rollout's.
export function threadOf(fileName: string): string | null {
  return ROLLOUT_NAME.exec(fileName)?.[1] ?? null
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const bag = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

// What Codex puts in the first user messages of every lane by itself: the repository's AGENTS.md
// and the environment. The lane's brief is the first user message that is neither.
const PREAMBLE = /^(# AGENTS\.md instructions|<environment_context>|<user_instructions>)/

// The repository a lane works in, from the workspace roots Codex was given: a root that is a
// repository's own `.git` folder names it. A worktree beside the main checkout gives its main
// checkout's `.git` here, which is what places it under its repository once the worktree is gone.
export function repoFromRoots(roots: unknown): string | null {
  if (!Array.isArray(roots)) return null
  for (const r of roots) {
    const m = /^(.*)[\\/]\.git[\\/]?$/.exec(str(r))
    if (m && m[1]) return m[1].split(/[\\/]/).filter(Boolean).pop() ?? null
  }
  return null
}

// One short line for the tool a lane last ran. Codex's own tool is a script that calls
// `tools.exec_command({cmd: "..."})`; the command is what a person wants to see.
export function toolLine(name: string, input: string): string {
  const cmd = /\bcmd\s*:\s*("(?:[^"\\]|\\.)*")/.exec(input)?.[1]
  if (cmd) {
    try {
      return oneLine(JSON.parse(cmd) as string)
    } catch {
      // not a JSON string after all
    }
  }
  try {
    const args = bag(JSON.parse(input))
    const c = args.cmd ?? args.command
    if (typeof c === 'string') return oneLine(c)
    if (Array.isArray(c)) return oneLine(c.filter((x) => typeof x === 'string').join(' '))
  } catch {
    // not JSON
  }
  return name || 'a tool'
}

const oneLine = (s: string): string => {
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat
}

// Follows one rollout, a line at a time. `skip` once the first line says it is not a lane.
export interface Reading {
  skip: boolean
  started: boolean
  prompted: boolean
  facts: CodexFact[]
}

export const freshReading = (): Reading => ({ skip: false, started: false, prompted: false, facts: [] })

// The most facts one rollout keeps waiting to be journaled. Tool lines past it are dropped; the
// last lines (the end) are always kept by dropping the oldest tool line first.
export const MAX_WAITING = 2000

// One whole line of a rollout into the reading. Anything it does not know is passed over.
export function readLine(r: Reading, raw: string): void {
  if (r.skip || !raw.trim()) return
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return
  }
  const line = bag(v)
  const ordinal = line.ordinal
  const t = str(line.timestamp)
  const type = str(line.type)
  const p = bag(line.payload)
  if (!Number.isInteger(ordinal) || (ordinal as number) < 0 || !t || !type) return
  const fact = (kind: CodexFact['kind'], data: Record<string, unknown> = {}): void => {
    if (r.facts.length >= MAX_WAITING) {
      const i = r.facts.findIndex((f) => f.kind === 'tool')
      if (i < 0) return
      r.facts.splice(i, 1)
    }
    r.facts.push({ ordinal: ordinal as number, t, kind, ...data })
  }

  if (type === 'session_meta') {
    if (r.started) return
    r.started = true
    // A lane is what `codex exec` started by itself; a subagent's source is an object.
    if (p.source !== 'exec' || str(p.parent_thread_id)) {
      r.skip = true
      r.facts = []
      return
    }
    const git = bag(p.git)
    fact('start', { cwd: str(p.cwd) || null, branch: str(git.branch) || null, repo: repoFromRoots(p.runtime_workspace_roots), cli: str(p.cli_version) || null })
    return
  }
  // Nothing is taken from a rollout whose first line was not seen to be a lane's.
  if (!r.started) return

  if (type === 'turn_context') return fact('context', { model: str(p.model) || null, effort: str(p.effort) || null })
  if (type === 'event_msg') {
    if (p.type === 'task_started') return fact('task_started')
    if (p.type === 'task_complete') {
      const error = p.error === undefined || p.error === null ? null : typeof p.error === 'string' ? p.error : JSON.stringify(p.error)
      return fact('task_complete', { message: str(p.last_agent_message) || null, error: error || null, durationMs: typeof p.duration_ms === 'number' ? p.duration_ms : null })
    }
    return
  }
  if (type === 'response_item') {
    if (p.type === 'message' && p.role === 'user' && !r.prompted) {
      const parts = Array.isArray(p.content) ? p.content : []
      const said = parts.map((c) => str(bag(c).text)).join('\n').trim()
      if (!said || PREAMBLE.test(said)) return
      r.prompted = true
      return fact('prompt', { prompt: said })
    }
    if (p.type === 'custom_tool_call') return fact('tool', { tool: toolLine(str(p.name), str(p.input)) })
    if (p.type === 'function_call') return fact('tool', { tool: toolLine(str(p.name), str(p.arguments)) })
  }
}

// A fact as a journal event: the thread id is the session id, and the name begins `Codex.`. The
// hook address refuses such a name, so only the inbox's own reading of a rollout can journal one.
export function codexEvent(threadId: string, f: CodexFact): HookEvent {
  return { ...f, hook_event_name: `Codex.${f.kind}`, session_id: threadId }
}

export function codexTime(f: CodexFact): number | null {
  const at = Date.parse(f.t)
  return Number.isNaN(at) ? null : at
}
