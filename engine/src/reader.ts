// What a script's result means, for the scripts whose conventions are known: the kit's. The
// result itself is kept whole in result.json; this reads it and changes nothing. A script with no
// reader only "returned", which is never worded or drawn as passed. Pure.
//
// The shapes are from the kit's scripts as installed here (sdd-task, sdd-wave, branch-review),
// read 11-24-26.

export type Next =
  | 'nothing'
  | 'answer' // run again with the same args and every answer so far, this one added
  | 'rule' // rule on what is parked
  | 'new-wave' // start a new wave from the returned head and carried lines
  | 'fresh-review' // run a fresh review

export type Outcome = {
  what: 'complete' | 'parked' | 'stopped'
  task?: number | string // for a wave, the task it stopped at
  stopPoint?: string
  questions: number
  escalated: number
  parked: number
  problem?: string
  head?: string
}

export type Reading = { outcome: Outcome; next: Next }

const count = (v: unknown) => (Array.isArray(v) ? v.length : 0)
const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

function task(r: Record<string, unknown>): Reading | null {
  const head = text(r.head)
  const base = { questions: count(r.questions), escalated: count(r.escalated), parked: count(r.parked), head }
  if (r.status === 'complete') return { outcome: { what: 'complete', ...base }, next: 'nothing' }
  if (r.status === 'parked') return { outcome: { what: 'parked', ...base }, next: 'rule' }
  if (r.status === 'stopped') return { outcome: { what: 'stopped', stopPoint: text(r.stopPoint) ?? text(r.stopped), problem: text(r.problem), ...base }, next: 'answer' }
  return null
}

function wave(r: Record<string, unknown>): Reading | null {
  const head = text(r.head)
  if (r.status === 'complete') return { outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0, head }, next: 'nothing' }
  const stop = obj(r.stop)
  if (!stop || (r.status !== 'parked' && r.status !== 'stopped')) return null
  const at = stop.task as number | string | undefined
  const base = { task: at, questions: count(stop.questions), escalated: count(stop.escalated), parked: count(stop.parked), problem: text(stop.problem), head }
  // A parked task is ruled on, and the rest goes as a new wave.
  if (r.status === 'parked') return { outcome: { what: 'parked', ...base }, next: 'new-wave' }
  const stopPoint = text(stop.stopPoint) ?? text(stop.stopped)
  const outcome: Outcome = { what: 'stopped', stopPoint, ...base }
  // A child that threw or gave no result has no stop point to answer.
  if (!stopPoint) return { outcome, next: 'new-wave' }
  // The wave's own head check, after a task that was itself complete, is not answered either.
  const tasks = Array.isArray(r.tasks) ? r.tasks : []
  const own = tasks.map(obj).find((t) => t && t.task === at)
  if (stopPoint === 'precondition:verifyHead' && own?.status === 'complete') return { outcome, next: 'new-wave' }
  return { outcome, next: 'answer' }
}

function review(r: Record<string, unknown>): Reading | null {
  const head = text(r.reviewedSha)
  const base = { questions: count(r.questions), escalated: count(r.escalated), parked: 0, head }
  const stopped = text(r.stopped)
  if (r.verdict === 'approve' && !stopped) return { outcome: { what: 'complete', ...base }, next: 'nothing' }
  if (r.verdict !== 'fixes' && r.verdict !== 'approve') return null
  // A review with only minors is not answered: it wants a fresh review.
  if (stopped === 'minorsOnly') return { outcome: { what: 'stopped', stopPoint: stopped, ...base }, next: 'fresh-review' }
  if (stopped) return { outcome: { what: 'stopped', stopPoint: text(r.stopPoint) ?? stopped, problem: text(r.problem), ...base }, next: 'answer' }
  return null
}

const READERS: Record<string, (r: Record<string, unknown>) => Reading | null> = { 'sdd-task': task, 'sdd-wave': wave, 'branch-review': review }

// The stop point a brief's seat stops at: the line it wrote, as it wrote it.
export const BRIEF_STOP = 'STOP'

// A brief's seat asks by making the last line of its answer `STOP: <question>` (engine/workflows/brief.js
// tells it so). Markdown around the word is let through (`**STOP:**`, `> STOP:`); a STOP anywhere but
// the last line that is not blank is not a stop. A brief that returned text with no such line is said
// only to have returned, as before: its end is judged by its calls and commits (brief.ts).
export function briefStop(result: unknown): string | null {
  if (typeof result !== 'string') return null
  const last = result.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l !== '').at(-1)
  const m = last === undefined ? null : /^[>*_`\s]*STOP[*_`]*:[*_`]*\s*(.*?)[*_`\s]*$/.exec(last)
  if (!m) return null
  return m[1] || 'no question was given'
}

// The stop point of a brief whose seat returned with part of the brief not done (#110).
export const BRIEF_LEFT = 'LEFT'

// What a brief's seat says it left undone: its line `LEFT: <what>` (engine/workflows/brief.js asks for
// it), the last such line when there are several, with markdown around the word let through as for
// STOP. '' when it says it left nothing ("nothing", "none", "n/a", a dash), null when it has no such
// line, so what it left is not said. Only the seat's own word: nothing here judges the work.
export function briefLeft(result: unknown): string | null {
  if (typeof result !== 'string') return null
  const lines = result.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim())
  let found: string | null = null
  for (const l of lines) {
    const m = /^[>*_`\s-]*LEFT[*_`]*:[*_`]*\s*(.*?)[*_`\s]*$/.exec(l)
    if (m) found = m[1] ?? ''
  }
  if (found === null) return null
  return /^(nothing|none|n\/?a|-+|\u2014)?[.!]?$/i.test(found.trim()) ? '' : found.trim()
}

// A brief comes to: stopped at STOP when its last line asks; stopped at LEFT when it says it left part
// of the brief undone, so the run is not taken for finished and `continue --answer` goes on with it;
// complete when it says it left nothing; and only returned (null) when it says neither.
function brief(result: unknown): Reading | null {
  const none = { questions: 0, escalated: 0, parked: 0 }
  const question = briefStop(result)
  if (question !== null) return { outcome: { what: 'stopped', stopPoint: BRIEF_STOP, problem: question, ...none }, next: 'answer' }
  const left = briefLeft(result)
  if (left === null) return null
  if (left === '') return { outcome: { what: 'complete', ...none }, next: 'nothing' }
  return { outcome: { what: 'stopped', stopPoint: BRIEF_LEFT, problem: left, ...none }, next: 'answer' }
}

// `script` is the name in the script's own meta. Null when no reader knows the script, or the
// result is not a shape its reader knows.
export function readResult(script: string, result: unknown): Reading | null {
  if (script === 'brief') return brief(result)
  const reader = READERS[script]
  const r = obj(result)
  if (!reader || !r) return null
  try {
    return reader(r)
  } catch {
    return null
  }
}
