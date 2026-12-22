// A Codex session, as the inbox reads it: the rollout file Codex writes for each one, read only.
// Pure: text in, facts out. No file is read here (codex-lanes.ts reads them).
//
// Codex writes `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, one JSON object
// per line, each with `timestamp`, `ordinal` (from 0), `type` and `payload`. Nothing documents it,
// so the shapes are from a capture of 59 real rollouts (scripts/probes/codex-rollouts.mjs,
// cli 0.177.4, 12-16-26). A handful of lines become facts; the rest (reasoning, tool output, the
// instructions and the account ids in the first line) are never journaled. Of a thread's token
// counts only the last total is kept, on the end of its turn.
//
// Two kinds are read, told apart by the first line. A lane is what `codex exec` started by itself:
// `session_meta.source` is "exec". A thread is one the developer opened in the desktop app (source
// "vscode"), or a helper that another session started (a `thread_spawn` with a parent); its shapes
// are from scripts/probes/codex-threads.mjs, 12-22-26. Each has its own facts. A helper is read as a
// thread whatever started it: a lane's helper is journaled and gets no row. Everything else is left
// out: Codex's own approval reviewer, a review, any other subagent, and a session in the terminal,
// whose shapes no capture holds yet.

import type { HookEvent } from './types.ts'

export interface CodexFact {
  ordinal: number
  t: string
  // A lane's: start, prompt, task_started, task_complete, tool. A thread's: the rest. Both: context.
  kind: 'start' | 'context' | 'prompt' | 'task_started' | 'task_complete' | 'tool' | 'opened' | 'turn_started' | 'said' | 'asked' | 'answered' | 'turn_ended' | 'turn_stopped' | 'ran' | 'agent'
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

// Follows one rollout, a line at a time. `skip` once the first line says it is not one to read.
export interface Reading {
  skip: boolean
  started: boolean
  prompted: boolean
  thread: boolean
  // A forked helper thread starts with a copy of its parent's history: lines before this ordinal
  // are the copy.
  from: number
  // The thread's tokens at the last count heard, or null when none was.
  tokens: number | null
  facts: CodexFact[]
}

export const freshReading = (): Reading => ({ skip: false, started: false, prompted: false, thread: false, from: 0, tokens: null, facts: [] })

// The most facts one rollout keeps waiting to be journaled. Tool lines past it are dropped; the
// last lines (the end) are always kept by dropping the oldest tool line first.
export const MAX_WAITING = 2000

type Add = (kind: CodexFact['kind'], data?: Record<string, unknown>) => void

// The first line says which kind of session the rollout is, if it is one to read at all.
function firstLineOf(r: Reading, p: Record<string, unknown>, fact: Add): void {
  const git = bag(p.git)
  const where = { cwd: str(p.cwd) || null, branch: str(git.branch) || null, repo: repoFromRoots(p.runtime_workspace_roots), cli: str(p.cli_version) || null }
  const parent = str(p.parent_thread_id)
  // A lane is what `codex exec` started by itself; a subagent's source is an object.
  if (p.source === 'exec' && !parent) return fact('start', where)
  const spawn = bag(bag(p.source).subagent).thread_spawn
  const spawned = !!parent && spawn !== null && typeof spawn === 'object'
  if (!spawned && !(p.source === 'vscode' && !parent)) {
    r.skip = true
    r.facts = []
    return
  }
  r.thread = true
  if (spawned && Number.isInteger(p.subagent_history_start_ordinal)) r.from = p.subagent_history_start_ordinal as number
  fact('opened', { ...where, parent: parent || null, name: spawned ? agentName(str(p.agent_path) || str(bag(spawn).agent_path)) : null })
}

// A helper's name is the last part of its path: "/root/parser_check" is "parser_check".
const agentName = (agentPath: string): string | null => agentPath.split('/').filter(Boolean).pop() ?? null

// What is kept of an error object with no message. Nothing else of it is: any other field may name
// an account or hold what a model was sent.
const ERROR_KEYS = ['kind', 'type', 'code', 'codex_error_info']

// An error as words: an object's message, else the few of its keys that say what kind it was.
function errorText(error: unknown): string {
  if (error === undefined || error === null) return ''
  if (typeof error === 'string') return error
  if (typeof error !== 'object') return JSON.stringify(error)
  const o = bag(error)
  const kept = ERROR_KEYS.filter((k) => typeof o[k] === 'string' || typeof o[k] === 'number').map((k) => [k, o[k]])
  return str(o.message) || (kept.length ? JSON.stringify(Object.fromEntries(kept)) : 'an error with no message')
}

// What a turn's end says.
function completed(p: Record<string, unknown>): Record<string, unknown> {
  const raw = errorText(p.error)
  return { message: str(p.last_agent_message) || null, error: raw || null, durationMs: typeof p.duration_ms === 'number' ? p.duration_ms : null }
}

// One line of a thread. Only Codex's events and its finished items are read: what a model was sent
// and sent back (`response_item`) is never taken.
function readThreadLine(r: Reading, type: string, p: Record<string, unknown>, fact: Add): void {
  if (type === 'turn_context') return fact('context', { model: str(p.model) || null, effort: str(p.effort) || null, cwd: str(p.cwd) || null, mode: str(p.approval_policy) || null })
  if (type !== 'event_msg') return
  if (p.type === 'task_started') return fact('turn_started')
  if (p.type === 'task_complete') return fact('turn_ended', { ...completed(p), tokens: r.tokens })
  if (p.type === 'turn_aborted') return fact('turn_stopped', { reason: str(p.reason) || null, tokens: r.tokens })
  if (p.type === 'token_count') {
    // The total so far, input (cached included) and output, as a Claude row counts them.
    const total = bag(bag(p.info).total_token_usage).total_tokens
    if (typeof total === 'number') r.tokens = total
    return
  }
  if (p.type === 'item_completed') readItem(bag(p.item), fact)
}

// One finished item. No path, no output and no reasoning is taken from any.
function readItem(item: Record<string, unknown>, fact: Add): void {
  switch (item.type) {
    case 'UserMessage': {
      const parts = Array.isArray(item.content) ? item.content : []
      const said = parts.map((c) => str(bag(c).text)).join('\n').trim()
      return said.startsWith(REPLY_OPEN) ? fact('answered', reply(said)) : fact('said', { prompt: said })
    }
    case 'AgentMessage': {
      // A question put to the developer. Codex does not stop for it.
      const id = str(item.id)
      const questions = Array.isArray(item.questions) ? item.questions.map(bag) : []
      if (!id || questions.length === 0) return
      return fact('asked', { id, questions: questions.map((q) => ({ title: str(q.title), options: Array.isArray(q.options) ? q.options.filter((o) => typeof o === 'string') : null })) })
    }
    case 'CommandExecution':
      return fact('ran', { tool: oneLine(str(bag(Array.isArray(item.parsed_cmd) ? item.parsed_cmd[0] : null).cmd)) || 'a command' })
    case 'FileChange':
      return fact('ran', { tool: 'edited files' })
    case 'McpToolCall':
      return fact('ran', { tool: oneLine(`${str(item.server)} ${str(item.tool)}`) || 'a tool' })
    case 'Extension':
      return fact('ran', { tool: oneLine(str(item.kind)) || 'a tool' })
    case 'ImageView':
      return fact('ran', { tool: 'looked at an image' })
    case 'SubAgentActivity':
      if (item.kind === 'started' || item.kind === 'completed') fact('agent', { what: item.kind, name: agentName(str(item.agent_path)) })
  }
}

// The developer's answer to a question arrives as a message of its own, a JSON array in these tags.
const REPLY_OPEN = '<send_user_message_question_reply>'
const REPLY_CLOSE = '</send_user_message_question_reply>'

// The item a reply's `questionItemId` names. In the capture it is not the id itself but a JSON array
// in a string: the question tool's name, the item's id, the question's place in it.
function repliedTo(id: string): string {
  try {
    const v: unknown = JSON.parse(id)
    if (Array.isArray(v)) return str(v[1])
  } catch {
    // the item's id itself
  }
  return id
}

// Which items a reply answers, and with what. A damaged one answers nothing.
function reply(said: string): { ids: string[]; answer: string | null } {
  const end = said.lastIndexOf(REPLY_CLOSE)
  let list: unknown = null
  try {
    list = JSON.parse(said.slice(REPLY_OPEN.length, end < 0 ? undefined : end))
  } catch {
    // damaged
  }
  const answers = Array.isArray(list) ? list.map(bag) : []
  return { ids: answers.map((a) => repliedTo(str(a.questionItemId))).filter(Boolean), answer: answers.map((a) => str(a.answer)).filter(Boolean).join('; ') || null }
}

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
      const i = r.facts.findIndex((f) => f.kind === 'tool' || f.kind === 'ran')
      if (i < 0) return
      r.facts.splice(i, 1)
    }
    r.facts.push({ ordinal: ordinal as number, t, kind, ...data })
  }

  if (type === 'session_meta') {
    if (r.started) return
    r.started = true
    return firstLineOf(r, p, fact)
  }
  // Nothing is taken from a rollout whose first line was not seen.
  if (!r.started || (ordinal as number) < r.from) return
  if (r.thread) return readThreadLine(r, type, p, fact)

  if (type === 'turn_context') return fact('context', { model: str(p.model) || null, effort: str(p.effort) || null })
  if (type === 'event_msg') {
    if (p.type === 'task_started') return fact('task_started')
    if (p.type === 'task_complete') {
      return fact('task_complete', completed(p))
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
