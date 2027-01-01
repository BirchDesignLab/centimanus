// What a script's result means, for the scripts whose conventions are known: the kit's. The
// result itself is kept whole in result.json; this reads it and changes nothing. A script with no
// reader only "returned", which is never worded or drawn as passed. Pure.
//
// The shapes are from the kit's scripts as installed here (sdd-task, sdd-wave, branch-review),
// read 11-24-26; branch-review's again 12-23-26, from kit 0.2.0 to tare 1.7.26.

export type Next =
  | 'nothing'
  | 'answer' // run again with the same args and every answer so far, this one added
  | 'rule' // rule on what is parked
  | 'new-wave' // start a new wave from the returned head and carried lines
  | 'fresh-review' // run a fresh review
  | 'adjudicate' // rule on the findings a review's one fix pass left: it is not approved

export type Outcome = {
  what: 'complete' | 'parked' | 'stopped'
  task?: number | string // for a wave, the task it stopped at
  stopPoint?: string
  questions: number
  escalated: number
  parked: number
  problem?: string
  head?: string
  // A review's, when it says them. Findings it left, and how many of them are critical or important
  // (not said when a severity cannot be read). The file it reports as stray: written, and vouching for
  // no approval.
  residual?: number
  residualBlocking?: number
  strayArtifact?: string
  // The commit that was checked out when the run ended, when it is not the one the review approves.
  checkedOut?: string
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

// A review's findings by what they weigh. The kit's own rule: critical and important block.
const severity = (f: unknown) => obj(f)?.severity
const blocks = (f: unknown) => severity(f) === 'critical' || severity(f) === 'important'
const minor = (f: unknown) => severity(f) === 'minor'

// The fields a review's end is read from. The kit returns all of them on every ending, and has since
// 0.2.0, so a result without one, or with one of another type, is broken and not old. (`concerns`,
// which came with 1.7.7, is the one that an old result lacks; nothing here is read from it.) A review
// that ended without a stop has a sha, which the kit takes from git and never from a reviewer.
const REVIEW_FIELDS: Record<string, (v: unknown) => boolean> = {
  reviewedSha: (v) => typeof v === 'string' && /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(v),
  artifactPath: (v) => v === null || (typeof v === 'string' && v.trim() !== ''),
  artifactWritten: (v) => typeof v === 'boolean',
  findings: Array.isArray,
  residual: Array.isArray,
}

// The kit's branch review, by the name in its script's meta.
export const REVIEW = 'branch-review'

// Why an approve is not one, or null when all of it holds. In words that say what the result
// reports: nothing here opened a file.
function doubt(r: Record<string, unknown>): string | null {
  const bad = Object.entries(REVIEW_FIELDS).filter(([k, ok]) => !ok(r[k])).map(([k]) => k)
  for (const k of ['stopped', 'strayArtifact']) if (r[k] !== undefined && !text(r[k])) bad.push(k)
  // Returned by a review that got past its first look, and by no other.
  if (r.fixCommits !== undefined && !Array.isArray(r.fixCommits)) bad.push('fixCommits')
  if (bad.length) return `the review says approve, and its result is missing or cannot be read at: ${bad.join(', ')}`
  // What only a stop returns. An empty list says nothing.
  const against = [...['escalated', 'questions'].filter((k) => r[k] !== undefined && !(Array.isArray(r[k]) && r[k].length === 0)), ...['problem', 'stopPoint'].filter((k) => r[k] !== undefined)]
  if (against.length) return `the review says approve, and beside it: ${against.join(', ')}`
  const path = r.artifactPath as string | null
  // Set when the reviewer's own sha was not git's, so the file names another head, or when the file is
  // from before the fix pass. The kit never says written beside it.
  if (r.strayArtifact !== undefined) return `the review reports that the artifact there is stray and stands for no approval: ${String(r.strayArtifact)}`
  if (path === null && r.artifactWritten) return 'the review reports an artifact as written and names none'
  if (path !== null && !r.artifactWritten) return `the review reports that its artifact was not written: ${path}`
  if (!(r.residual as unknown[]).every(minor)) return 'the review says approve, and a finding it leaves is not known to be minor'
  // The first look approves only with minor findings. After a re-review `findings` still holds what the
  // first look found, and nothing in the result shows each one settled: a ruling is listed, a fix is not,
  // and `fixCommits` is empty too when a finding was seen to be gone with nothing committed. So a blocking
  // finding beside `fixCommits` is let through, and what the re-review left of it is in `residual`.
  if (r.fixCommits === undefined && !(r.findings as unknown[]).every(minor)) return 'the review says approve, and a finding is not known to be minor, with no re-review to settle it'
  return null
}

function review(r: Record<string, unknown>): Reading | null {
  if (r.verdict !== 'fixes' && r.verdict !== 'approve') return null
  const left = Array.isArray(r.residual) ? r.residual : null
  const known = left !== null && left.every((f) => blocks(f) || minor(f))
  const residual = left === null ? {} : { residual: left.length, ...(known ? { residualBlocking: left.filter(blocks).length } : {}) }
  const stray = text(r.strayArtifact)
  const base = { questions: count(r.questions), escalated: count(r.escalated), parked: 0, head: text(r.reviewedSha), ...(stray ? { strayArtifact: stray } : {}) }
  const stopped = text(r.stopped)
  // A review with only minors is not answered: it wants a fresh review.
  if (stopped === 'minorsOnly') return { outcome: { what: 'stopped', stopPoint: stopped, ...base, ...residual }, next: 'fresh-review' }
  if (stopped) return { outcome: { what: 'stopped', stopPoint: text(r.stopPoint) ?? stopped, problem: text(r.problem), ...base }, next: 'answer' }
  // An approve is complete only when everything it stands on is there. The minors it leaves are told
  // and stop nothing.
  if (r.verdict === 'approve') {
    const problem = doubt(r)
    if (problem !== null) return { outcome: { what: 'stopped', problem, ...base, ...residual }, next: 'fresh-review' }
    return { outcome: { what: 'complete', ...base, ...residual }, next: 'nothing' }
  }
  // A `fixes` with no stop is the ordinary end of a review that was not approved: its one fix pass
  // left findings. It is told from a malformed one by the same fields, all there and of their type.
  if (r.stopped !== undefined || !Object.entries(REVIEW_FIELDS).every(([k, ok]) => ok(r[k]))) return null
  const none = left?.length === 0 ? { problem: 'the review did not approve, and names no finding that is left' } : {}
  return { outcome: { what: 'stopped', ...none, ...base, ...residual }, next: 'adjudicate' }
}

// How a review's run ends, from what its reader made of the result and the commit checked out at that
// moment (null when it could not be read). An approval is of one commit: with another one checked out it is
// not complete, whether the review answered was an old one or somebody committed meanwhile. A result the
// reader does not know is no approval, and is said so in the run's end, which is all the inbox reads. Pure.
export function reviewEnd(reading: Reading | null, head: string | null): Reading {
  if (!reading) return { outcome: { what: 'stopped', problem: 'the review returned a result that cannot be read, so it is not an approval', questions: 0, escalated: 0, parked: 0 }, next: 'fresh-review' }
  const of = reading.outcome.head
  if (reading.outcome.what !== 'complete' || (of && head && of.toLowerCase() === head.toLowerCase())) return reading
  const approves = `the review approves ${of?.slice(0, 12)}, and `
  const problem = head ? `${approves}${head.slice(0, 12)} was checked out when the run ended` : `${approves}the commit checked out when the run ended could not be read`
  return { outcome: { ...reading.outcome, what: 'stopped', problem, ...(head ? { checkedOut: head } : {}) }, next: 'fresh-review' }
}

// The engine's own pair. Which run is one is known by its script alone (pair.ts, isPairScript): a workflow of somebody
// else's may have this name too, and no reader knows that one. Its result has the form of a kit's task, and beside it
// the account that a person reads (pairaccount.ts), which is in the run's folder too.
export const PAIR = 'pair'
export const ACCOUNT_FILE = 'account.md'
// How the account says the word it comes to.
export const pairWord = (status: string): string => `**${status}**`

export function readPair(result: unknown): Reading | null {
  const r = obj(result)
  const read = r && task(r)
  const problem = text(r?.problem)
  return read && problem ? { ...read, outcome: { ...read.outcome, problem } } : read
}

// How a pair's run ends. What it came to is only known where its account is there, is the one in the result and
// says the same word. `account`: the file's text, null when there is none. Pure.
export function pairEnd(reading: Reading | null, result: unknown, account: string | null): Reading {
  const r = obj(result)
  const word = reading?.outcome.what
  if (reading && (word === 'stopped' || (account !== null && account === r?.account && account.includes(`\n${pairWord(String(word))}:`)))) return reading
  return { outcome: { what: 'stopped', problem: 'what the pair came to is not known: its account is not there, or does not say what its result says', questions: 0, escalated: 0, parked: 0 }, next: 'rule' }
}

const READERS: Record<string, (r: Record<string, unknown>) => Reading | null> = { 'sdd-task': task, 'sdd-wave': wave, [REVIEW]: review }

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
