// One workflow run from what it left behind: its journal, each agent's transcript, the hook times
// of its agents, the wake that ended it. An engine run is built from its own journal by
// engine-run.ts, from the same parts, and cut by the same cutRun. Pure: it takes text and values and reads no file.
// Nothing here throws; anything unexpected is "nothing known".

import type { Fold } from './tail.ts'
import type { BookLine, Books, Run, RunAgent, RunList, RunOutcome, RunStop, VendorBooks } from './types.ts'

// Engine records carried through replay. A task ends when its own workflow returns or throws.
export type RunPicture = Run & { taskEnds?: Record<string, number>; books?: Books | null }

// The width of one slice of billing. The same for every run, so a cut and a whole read agree.
export const RUN_SLICE_MS = 10_000
// With no word from a run for this long, its end is unconfirmed. An agent on a long command can
// write nothing for most of an hour, so this is not an alarm, only a fact with a duration.
export const RUN_STALE_MS = 60 * 60 * 1000
// How long after an agent's hook stop its result line may still come before it reads as lost.
// Two runs followed live, 11-22-26, 25 agents: the result line was seen 14 ms to 2.6 s after the
// stop, median about 0.1 s. Ten seconds leaves room for a slower machine.
export const RESULT_GRACE_MS = 10_000

export interface Journal {
  launched: boolean
  started: Array<{ agentId: string; label: string; phase: string }>
  results: Map<string, unknown>
  failed: Set<string>
}

export interface ReplyLine {
  at: number
  id: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface AgentFacts {
  first: number | null
  last: number | null
  lines: ReplyLine[]
  usageKnown: boolean
}

export interface Outcome {
  outcome: RunOutcome
  fails: number | null
  of: number | null
  what: RunList | null
  asks: number
  wants: number
  held: 'blocked' | 'needs context' | null
}

export interface RunWake {
  at: number
  status: string
  name: string | null
}

export interface RunInput {
  id: string
  journal: string
  agents: Record<string, { model: string | null; facts: AgentFacts | null }>
  hooks: Record<string, { start?: number; stop?: number }>
  stops: RunStop[]
  wake: RunWake | null
  sessionEndedAt: number | null
  now: number
}

type Counts = [input: number, output: number, cacheRead: number, cacheWrite: number]
export type Slice = RunAgent['burn'][number]

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const count = (v: unknown): number => num(v) ?? 0
export const text = (v: unknown): string => (typeof v === 'string' ? v : '')
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const lower = (v: unknown): string | null => (typeof v === 'string' ? v.toLowerCase() : null)
const own = (record: unknown, key: string): unknown => (isObject(record) && Object.hasOwn(record, key) ? record[key] : undefined)
export const latest = (values: Array<number | null>): number | null => values.reduce<number | null>((m, v) => (v === null ? m : m === null ? v : Math.max(m, v)), null)
export const earliest = (values: Array<number | null>): number | null => values.reduce<number | null>((m, v) => (v === null ? m : m === null ? v : Math.min(m, v)), null)

function jsonLines(source: unknown): unknown[] {
  const out: unknown[] = []
  if (typeof source !== 'string') return out
  for (const raw of source.split('\n')) {
    if (!raw.trim()) continue
    try {
      out.push(JSON.parse(raw))
    } catch {
      // Not JSON, or a last line still being written.
    }
  }
  return out
}

// What follows a colon can be task text, so a label or phase keeps only what comes before it.
export const short = (v: unknown): string => Array.from(text(v).split(':')[0] ?? '').slice(0, 32).join('')

export function readJournal(source: string): Journal {
  const out: Journal = { launched: false, started: [], results: new Map(), failed: new Set() }
  for (const line of jsonLines(source)) {
    if (!isObject(line)) continue
    if (line.type === 'launched') {
      out.launched = true
      continue
    }
    if (typeof line.agentId !== 'string') continue
    if (line.type === 'started') out.started.push({ agentId: line.agentId, label: short(line.label), phase: short(line.phase) })
    else if (line.type === 'result') out.results.set(line.agentId, line.result)
    else if (line.type === 'failed') out.failed.add(line.agentId)
  }
  return out
}

export const stamp = (v: unknown): number | null => (typeof v === 'string' ? num(Date.parse(v)) : num(v))

// first and last are the earliest and latest timestamps. A transcript is written in time order
// to within a millisecond, so these are its first and last lines, and they stay put when the
// lines are cut at a moment.
interface Replies {
  first: number | null
  last: number | null
  lines: ReplyLine[]
}

// The same facts as readReplies, a line at a time, for a file read as it grows.
export const repliesFold: Fold<Replies, AgentFacts> = {
  start: () => ({ first: null, last: null, lines: [] }),
  line(s, raw) {
    if (!raw.trim()) return
    let line: unknown
    try {
      line = JSON.parse(raw)
    } catch {
      // Not JSON.
      return
    }
    if (!isObject(line)) return
    const at = stamp(line.timestamp)
    if (at === null) return
    s.first = earliest([s.first, at])
    s.last = latest([s.last, at])
    const message = line.message
    if (line.type !== 'assistant' || !isObject(message) || typeof message.id !== 'string' || !isObject(message.usage)) return
    const u = message.usage
    s.lines.push({
      at,
      id: message.id,
      input: count(u.input_tokens),
      output: count(u.output_tokens),
      cacheRead: count(u.cache_read_input_tokens),
      cacheWrite: count(u.cache_creation_input_tokens),
    })
  },
  // A copy, so what was handed out does not move as more lines are folded.
  result: (s) => ({ first: s.first, last: s.last, lines: s.lines.slice(), usageKnown: s.lines.length > 0 }),
}

export function readReplies(source: string): AgentFacts {
  const s = repliesFold.start()
  if (typeof source === 'string') for (const raw of source.split('\n')) repliesFold.line(s, raw)
  return repliesFold.result(s)
}

// A Codex seat's replies as it kept them beside its output (#100): one line each, its time and its own
// `last_token_usage` from the call's rollout (shape from scripts/probes/codex-token-count.mjs, CLI
// 0.177.4). Codex's input_tokens holds the cached part, so a line's input is net of it, as the seat's
// own total counts it. Each line is a reply of its own.
export const codexRepliesFold: Fold<Replies, AgentFacts> = {
  start: repliesFold.start,
  line(s, raw) {
    if (!raw.trim()) return
    let line: unknown
    try {
      line = JSON.parse(raw)
    } catch {
      return
    }
    if (!isObject(line) || !isObject(line.last_token_usage)) return
    const at = stamp(line.timestamp)
    if (at === null) return
    s.first = earliest([s.first, at])
    s.last = latest([s.last, at])
    const u = line.last_token_usage
    const cached = count(u.cached_input_tokens)
    s.lines.push({
      at,
      id: `codex reply ${s.lines.length}`,
      input: Math.max(0, count(u.input_tokens) - cached),
      output: count(u.output_tokens),
      cacheRead: cached,
      cacheWrite: count(u.cache_write_input_tokens),
    })
  },
  result: repliesFold.result,
}

export function readCodexReplies(source: string): AgentFacts {
  const s = codexRepliesFold.start()
  if (typeof source === 'string') for (const raw of source.split('\n')) codexRepliesFold.line(s, raw)
  return codexRepliesFold.result(s)
}

const ASK_LISTS = ['questions', 'founder_questions', 'open_for_founder', 'openQuestions']
const NO_VERDICTS = new Set(['fail', 'block', 'fixes', 'issues-found'])
const YES_VERDICTS = new Set(['pass', 'approve', 'clean'])
// The lists of verdicts, the field each item says no in, the word for no, and what the list reads as.
const NO_LISTS: Array<[key: string, field: string, no: string, what: RunList]> = [
  ['cases', 'result', 'fail', 'cases'],
  ['checks', 'verdict', 'fail', 'checks'],
  ['verdicts', 'verdict', 'not addressed', 'findings'],
  ['results', 'result', 'failed', 'results'],
]

const word = (item: unknown, field: string): string | null => (isObject(item) ? lower(item[field]) : null)

// First match wins, so a no beats a yes when a result holds both. A word not named here is
// neither: confirmed, PARTIAL, inconclusive, not-run, CANT_VERIFY and needsJudgment were all seen.
export function outcomeOf(result: unknown): Outcome {
  const out: Outcome = { outcome: 'done', fails: null, of: null, what: null, asks: 0, wants: 0, held: null }
  if (!isObject(result)) return out
  for (const key of ASK_LISTS) out.asks += list(result[key]).length
  out.wants =
    list(result.declined).filter((d) => word(d, 'kind') === 'needsdeveloper').length + list(result.rulings).filter((r) => word(r, 'decision') === 'escalate').length

  const status = lower(result.status)
  const verdict = lower(result.verdict)
  if (status === 'blocked') return { ...out, outcome: 'blocked', held: 'blocked' }
  if (status === 'needs_context') return { ...out, outcome: 'blocked', held: 'needs context' }

  if ((verdict !== null && NO_VERDICTS.has(verdict)) || result.ok === false) return { ...out, outcome: 'fail' }
  for (const [key, field, no, what] of NO_LISTS) {
    const items = list(result[key])
    const fails = items.filter((item) => word(item, field) === no).length
    if (fails > 0) return { ...out, outcome: 'fail', fails, of: items.length, what }
  }
  if (list(result.mustFix).length > 0 || list(result.regressions).length > 0) return { ...out, outcome: 'fail' }

  if ((verdict !== null && YES_VERDICTS.has(verdict)) || result.ok === true) return { ...out, outcome: 'pass' }
  const cases = list(result.cases)
  if (cases.length > 0 && cases.every((c) => word(c, 'result') === 'pass')) return { ...out, outcome: 'pass' }

  if (status === 'done_with_concerns') return { ...out, outcome: 'concerns' }
  return out
}

function cleanFacts(v: unknown): AgentFacts | null {
  if (!isObject(v)) return null
  const lines: ReplyLine[] = []
  for (const l of list(v.lines)) {
    if (!isObject(l)) continue
    const at = num(l.at)
    if (at === null || typeof l.id !== 'string') continue
    lines.push({ at, id: l.id, input: count(l.input), output: count(l.output), cacheRead: count(l.cacheRead), cacheWrite: count(l.cacheWrite) })
  }
  return { first: num(v.first), last: num(v.last), lines, usageKnown: lines.length > 0 }
}

const sliceEnd = (startedAt: number, k: number): number => startedAt + (k + 1) * RUN_SLICE_MS

// A slice k holds what the agent's replies had reached by its end less what they had reached by its
// start, a reply's count at a moment being the count on its latest line at or before that moment.
// So a line at time t lands in the slice whose span (start, end] holds t, and adds what it grew by.
// A seat's end closes its last slice. Keep a first report of zero so a cut can tell it from silence.
export function burnOf(lines: ReplyLine[], startedAt: number, now: number, end: number | null = null): Slice[] {
  const order = lines
    .map((line, i) => ({ line, i }))
    .sort((a, b) => a.line.at - b.line.at || a.i - b.i)
    .map((x) => x.line)
  const reached = new Map<string, Counts>()
  const slices = new Map<number, Counts>()
  for (const line of order) {
    const k = Math.ceil((line.at - startedAt) / RUN_SLICE_MS) - 1
    if (line.at > now || Math.min(sliceEnd(startedAt, k), end ?? Infinity) > now) break
    const was = reached.get(line.id) ?? [0, 0, 0, 0]
    const is: Counts = [line.input, line.output, line.cacheRead, line.cacheWrite]
    reached.set(line.id, is)
    const slice = slices.get(k) ?? [0, 0, 0, 0]
    for (let j = 0; j < 4; j++) slice[j] = (slice[j] ?? 0) + is[j]! - was[j]!
    slices.set(k, slice)
  }
  return [...slices.entries()]
    .filter(([, c], i) => i === 0 || c.some((n) => n !== 0))
    .sort((a, b) => a[0] - b[0])
    .map(([k, [i, o, r, w]]): Slice => [k, i, o, r, w])
}

export const tokensOf = (burn: Slice[]): RunAgent['tokens'] => {
  const t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const [, i, o, r, w] of burn) {
    t.input += i
    t.output += o
    t.cacheRead += r
    t.cacheWrite += w
  }
  return t
}

// The newest of every agent's start, hook stop, and the end of its last slice given.
export function lastWordOf(agents: RunAgent[], startedAt: number | null, engine = false): number | null {
  const words: Array<number | null> = []
  for (const a of agents) {
    words.push(a.start, a.hook.stop)
    const last = a.burn[a.burn.length - 1]
    if (last && startedAt !== null && !(engine && a.hook.stop !== null)) words.push(sliceEnd(startedAt, last[0]))
  }
  return latest(words)
}

// The same, with a slice's start in place of its end: the earliest its last reply line can have
// been. The Run keeps a reply only as the slice it was billed in, so a cut cannot know the line's own
// time; a session that ended after a slice began counts as ended after what was said in it.
export function saidSinceOf(agents: RunAgent[], startedAt: number | null): number | null {
  const words: Array<number | null> = []
  for (const a of agents) {
    words.push(a.start, a.hook.stop)
    const last = a.burn[a.burn.length - 1]
    if (last && startedAt !== null) words.push(sliceEnd(startedAt, last[0]) - RUN_SLICE_MS)
  }
  return latest(words)
}

export function timesFromOf(agents: RunAgent[]): Run['timesFrom'] {
  const timed = agents.filter((a) => a.start !== null)
  const hooked = timed.filter((a) => a.hook.start !== null).length
  if (hooked === timed.length) return 'hooks'
  return hooked === 0 ? 'files' : 'both'
}

const TERMINAL = new Set(['completed', 'failed', 'killed'])

export type RunState = Pick<Run, 'state' | 'status' | 'unconfirmedWhy' | 'endedAt'>

// A run is ended only on the vendor's word. A session ending, or an hour with no word, leaves its
// end unconfirmed, and a run that writes again after either is running again. The session's end is
// held against saidSince, not lastWordAt: a slice ends up to 10 s after its last line, and a session
// closed inside that span would otherwise read running for the hour.
export function stateOf(wake: RunWake | null, sessionEndedAt: number | null, lastWordAt: number | null, saidSince: number | null, now: number): RunState {
  if (wake && TERMINAL.has(wake.status)) {
    return { state: 'ended', status: wake.status as Run['status'], unconfirmedWhy: null, endedAt: wake.at }
  }
  if (sessionEndedAt !== null && (saidSince === null || sessionEndedAt >= saidSince)) {
    return { state: 'unconfirmed', status: null, unconfirmedWhy: 'session ended', endedAt: null }
  }
  if (lastWordAt !== null && now - lastWordAt >= RUN_STALE_MS) {
    return { state: 'unconfirmed', status: null, unconfirmedWhy: 'no word', endedAt: null }
  }
  return { state: 'running', status: null, unconfirmedWhy: null, endedAt: null }
}

// What an agent has not yet said: its result and, for an engine seat, its refusals.
export const NOTHING_BACK = { outcome: null, fails: null, of: null, what: null, asks: 0, wants: 0, held: null, denials: null, unended: false } as const

function cleanStops(v: unknown): RunStop[] {
  const out: RunStop[] = []
  for (const s of list(v)) {
    if (!isObject(s)) continue
    const at = num(s.at)
    if (at === null || typeof s.kind !== 'string' || typeof s.agentId !== 'string') continue
    out.push({ at, until: num(s.until), kind: s.kind as RunStop['kind'], agentId: s.agentId })
  }
  return out.sort((a, b) => a.at - b.at)
}

function cleanWake(v: unknown): RunWake | null {
  if (!isObject(v)) return null
  const at = num(v.at)
  if (at === null) return null
  return { at, status: text(v.status), name: typeof v.name === 'string' ? v.name : null }
}

export function buildRun(input: RunInput): Run {
  const src: Record<string, unknown> = isObject(input) ? input : {}
  const now = num(src.now) ?? 0
  const journal = readJournal(text(src.journal))
  const wake = cleanWake(src.wake)
  const sessionEndedAt = num(src.sessionEndedAt)

  // First what each agent's records say on their own: times, and billing by slice.
  const timed = journal.started.map((s) => {
    const given = own(src.agents, s.agentId)
    const facts = cleanFacts(own(given, 'facts'))
    const model = own(given, 'model')
    const h = own(src.hooks, s.agentId)
    const hook = { start: num(own(h, 'start')), stop: num(own(h, 'stop')) }
    return { s, facts, model: typeof model === 'string' ? model : null, hook, start: hook.start ?? facts?.first ?? null }
  })
  const startedAt = earliest(timed.map((t) => t.start))
  const endedAt = wake && TERMINAL.has(wake.status) ? wake.at : null
  const drafts: RunAgent[] = timed.map(({ s, facts, model, hook, start }) => {
    const burn = startedAt !== null && facts ? burnOf(facts.lines, startedAt, now, endedAt) : []
    return {
      id: s.agentId,
      label: s.label,
      phase: s.phase,
      model,
      start,
      end: null,
      state: 'running',
      seenAt: null,
      ...NOTHING_BACK,
      usageKnown: burn.length > 0,
      tokens: tokensOf(burn),
      burn,
      hook,
      // A workflow run inside Claude Code: its agents are Claude's, with no effort or try recorded.
      vendor: 'claude',
      effort: null,
      attempt: 1,
      task: null,
      group: null,
    }
  })
  const lastWordAt = lastWordOf(drafts, startedAt)
  const run = stateOf(wake, sessionEndedAt, lastWordAt, saidSinceOf(drafts, startedAt), now)

  // Then what each agent's state is, which a run that ended can settle.
  const agents = drafts.map((a, i): RunAgent => {
    const last = timed[i]?.facts?.last ?? null
    const end = a.hook.stop ?? last ?? a.start
    if (journal.results.has(a.id)) return { ...a, state: 'returned', seenAt: end, end, ...outcomeOf(journal.results.get(a.id)) }
    if (journal.failed.has(a.id)) return { ...a, state: 'failed', seenAt: end, end }
    // Lost from whichever came first: the grace running out after its stop, or the run's end.
    const lostAt = earliest([a.hook.stop !== null && now - a.hook.stop >= RESULT_GRACE_MS ? a.hook.stop + RESULT_GRACE_MS : null, run.endedAt])
    if (lostAt !== null) return { ...a, state: 'lost', seenAt: lostAt, end }
    return a
  })

  return {
    id: text(src.id),
    source: 'workflow',
    openedAt: null,
    how: null,
    endedWhy: null,
    name: wake?.name ?? null,
    nameAt: wake?.at ?? null,
    ...run,
    startedAt,
    lastWordAt,
    asOf: now,
    slice: RUN_SLICE_MS,
    timesFrom: timesFromOf(agents),
    sessionEndedAt,
    stops: cleanStops(src.stops),
    agents,
  }
}

// What a run's end said each vendor's windows moved (#91), and when it was written.
export type RunUsed = { at: number; vendors: Record<string, VendorBooks['run']> }

const tenth = (n: number): number => Math.round(n * 10) / 10

// Each vendor's lines added up, with what the run's end said of its windows when there is one.
function vendorBooks(lines: BookLine[], used: RunUsed | null): VendorBooks[] {
  const by = new Map<string, VendorBooks & { measured: number; started: number }>()
  for (const l of lines) {
    const v = by.get(l.vendor) ?? { vendor: l.vendor, attempts: 0, known: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, fiveHour: null, weekly: null, approximate: false, run: used?.vendors[l.vendor] ?? null, measured: 0, started: 0 }
    by.set(l.vendor, v)
    v.attempts += 1
    if (l.state === 'finished' || l.state === 'failed') v.started += 1
    if (l.usage) {
      v.known += 1
      v.input += l.usage.input
      v.cacheWrite += l.usage.cacheWrite
      v.cacheRead += l.usage.cacheRead
      v.output += l.usage.output
    }
    const p = l.points
    if (!p) continue
    v.measured += 1
    if (p.overlapped > 0 || p.fiveHour === null || p.weekly === null) v.approximate = true
    if (p.fiveHour !== null) v.fiveHour = tenth((v.fiveHour ?? 0) + p.fiveHour)
    if (p.weekly !== null) v.weekly = tenth((v.weekly ?? 0) + p.weekly)
  }
  return [...by.values()].map(({ measured, started, ...v }) => ({ ...v, approximate: v.approximate || (measured > 0 && measured < started) }))
}

// Sum the same rows on a full read and in replay. A price can arrive without token counts.
export function totalBooks(lines: BookLine[], used: RunUsed | null = null): Books {
  let tokens = 0
  let cacheRead = 0
  let cost: number | null = null
  let unpriced = 0
  let denials = 0
  let known = 0
  for (const l of lines) {
    denials += l.denials ?? 0
    if (l.costUsd !== null) cost = (cost ?? 0) + l.costUsd
    if (!l.usage) continue
    known++
    tokens += l.usage.input + l.usage.output + l.usage.cacheWrite
    cacheRead += l.usage.cacheRead
    if (l.costUsd === null) unpriced += 1
  }
  return { lines, attempts: lines.length, known, unknown: lines.length - known, tokens, cacheRead, costUsd: cost, unpriced, denials, vendors: vendorBooks(lines, used), usedAt: used?.at ?? null }
}

// What the books held of a run's end, read back from them.
function usedOf(books: Books): RunUsed | null {
  const at = num(books.usedAt)
  if (at === null) return null
  const vendors: RunUsed['vendors'] = {}
  for (const v of Array.isArray(books.vendors) ? books.vendors : []) if (isObject(v) && typeof v.vendor === 'string') vendors[v.vendor] = v.run ?? null
  return { at, vendors }
}

function cutBooks(books: Books, agents: RunAgent[], t: number): Books {
  const visible = new Map(agents.map((a) => [a.id, a]))
  const lines: BookLine[] = []
  for (const l of Array.isArray(books.lines) ? books.lines : []) {
    if (!isObject(l)) continue
    const a = visible.get(l.agentId)
    if (!a) continue
    lines.push(a.state === 'running' ? { ...l, state: 'running', end: null, ms: null, usage: null, costUsd: null, denials: null, points: null } : l)
  }
  const used = usedOf(books)
  return totalBooks(lines, used !== null && used.at <= t ? used : null)
}

// The run as it would have been read at that moment: what buildRun returns from the inputs as they
// stood then, worked out from the run alone. The run given is not changed.
export function cutRun(run: RunPicture, at: number): RunPicture {
  const src: Partial<RunPicture> = isObject(run) ? run : {}
  const t = num(at) ?? num(src.asOf) ?? 0
  const startedAt = num(src.startedAt)
  const wholeLastWord = num(src.lastWordAt)
  const sessionEndedAt = num(src.sessionEndedAt)
  const nameAt = num(src.nameAt)
  const wakeKnown = nameAt !== null && nameAt <= t
  const wake: RunWake | null = wakeKnown ? { at: nameAt, status: text(src.status), name: typeof src.name === 'string' ? src.name : null } : null

  const agents = list(src.agents)
    .filter(isObject)
    .map((a) => a as unknown as RunAgent)
    // An agent with no start appears with the run's last word, since nothing says when it came.
    .filter((a) => (a.start !== null ? a.start <= t : wholeLastWord === null || t >= wholeLastWord))
    .map((a): RunAgent => {
      const final = src.source === 'engine' && a.seenAt !== null && a.seenAt <= t
      const closed = final || (src.source === 'workflow' && src.endedAt != null && src.endedAt <= t)
      const burn = startedAt === null ? [] : list(a.burn).filter((b): b is Slice => Array.isArray(b) && (closed || sliceEnd(startedAt, b[0]) <= t))
      const hook = { start: a.hook?.start ?? null, stop: a.hook?.stop != null && a.hook.stop <= t ? a.hook.stop : null }
      const usageKnown = final ? a.usageKnown : burn.length > 0
      const kept = { ...a, usageKnown, tokens: tokensOf(usageKnown ? burn : []), burn, hook }
      if (a.seenAt !== null && a.seenAt > t) return { ...kept, state: 'running', seenAt: null, end: null, ...NOTHING_BACK }
      return kept
    })

  // A run with a start of its own has it from that moment; any other starts with its first agent.
  const whole = num(src.openedAt)
  const openedAt = whole !== null && whole <= t ? whole : null
  const cutStartedAt = whole !== null ? openedAt : earliest(agents.map((a) => a.start))
  const lastWordAt = lastWordOf(agents, startedAt, src.source === 'engine')
  return {
    id: text(src.id),
    ...(src.books ? { books: cutBooks(src.books, agents, t) } : {}),
    ...(src.taskEnds ? { taskEnds: Object.fromEntries(Object.entries(src.taskEnds).filter(([, end]) => end <= t)) } : {}),
    source: src.source === 'engine' ? 'engine' : 'workflow',
    openedAt,
    how: wakeKnown && typeof src.how === 'string' ? src.how : null,
    endedWhy: wakeKnown && typeof src.endedWhy === 'string' && src.endedWhy ? src.endedWhy : null,
    name: wake?.name ?? null,
    nameAt: wake?.at ?? null,
    ...stateOf(wake, sessionEndedAt !== null && sessionEndedAt <= t ? sessionEndedAt : null, lastWordAt, saidSinceOf(agents, startedAt), t),
    startedAt: cutStartedAt,
    lastWordAt,
    asOf: t,
    slice: RUN_SLICE_MS,
    timesFrom: timesFromOf(agents),
    sessionEndedAt: sessionEndedAt !== null && sessionEndedAt <= t ? sessionEndedAt : null,
    stops: cleanStops(src.stops)
      .filter((s) => s.at <= t)
      .map((s) => ({ ...s, until: s.until !== null && s.until > t ? null : s.until })),
    agents,
  }
}
