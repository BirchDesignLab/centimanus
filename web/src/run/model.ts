// A run made ready to be said and drawn, and what of it is known at a moment. Pure: no file, no
// network, no clock. Every reading of a run at a time goes through at(), which cuts the run by
// cutRun's rules first, so nothing here can know what came after the moment.
//
// What is data and what is read into it:
//   data      when each agent started and ended, what it was billed and when, what it returned
//   inferred  which side a seat is on and what kind of work it did (from its label and phase), and
//             that a fix round follows a no (from its label alone; nothing records which agent fed which)

import { cutRun, RUN_STALE_MS, type RunPicture } from '../../../server/src/run.ts'
import type { Run, RunAgent, RunStop } from '../../../server/src/types.ts'

export type Side = 'make' | 'check' | 'unknown'
// build: building, a fix before review included. other: a seat with no label. check: checking.
// fix: a fixer in a numbered round. recheck: any other seat in a numbered round.
export type Kind = 'build' | 'other' | 'check' | 'fix' | 'recheck'

export interface Agent extends RunAgent {
  // The label without its round, -pre, -impl or task suffix; "agent" when there is no label.
  seat: string
  round: number | 'pre'
  side: Side
  kind: Kind
  // Its chapter's index in chapters, or -1.
  chapter: number
}

export interface Chapter {
  k: number
  phase: string
  title: string
  isTask: boolean
  start: number
  // The latest end of its agents, an agent still running counting to the moment.
  end: number
  // When the next chapter began, or null when none has.
  next: number | null
  agents: Agent[]
}

export interface Shape {
  agents: Agent[]
  chapters: Chapter[]
  // Chapters, and every one of them a task.
  taskRun: boolean
  // Some seat is on a side.
  named: boolean
}

export interface Prepared extends Shape {
  run: RunPicture
}

// What is known at t: the run as cut at t, shaped.
export interface Moment extends Prepared {
  t: number
  stops: RunStop[]
}

const RE_MARK = /^verify-head/
const RE_CHECK = /review|critic|critique|verif|gate|check|rule|refut|tiebreak|progress|audit|consisten|judge/i
const RE_MAKE = /implement|fix|find|synth|revis|dedup|build|research|draft|writ|inventory|understand|brief|plan/i

export function sideOf(label: string, phase: string): Side {
  if (RE_MARK.test(label) || phase === 'Wave') return 'check'
  if (RE_CHECK.test(label)) return 'check'
  if (RE_MAKE.test(label)) return 'make'
  if (RE_CHECK.test(phase)) return 'check'
  if (RE_MAKE.test(phase)) return 'make'
  return 'unknown'
}

export function seatOf(label: string): { seat: string; round: number | 'pre' } {
  let seat = label
  let round: number | 'pre' = 0
  const m = /-r(\d+)$/.exec(seat)
  if (m) {
    round = Number(m[1])
    seat = seat.slice(0, m.index)
  } else if (seat.endsWith('-pre')) {
    round = 'pre'
    seat = seat.slice(0, -4)
  }
  return { seat: seat.replace(/-(impl|t?\d+)$/, '') || 'agent', round }
}

function kindOf(label: string, seat: string, round: number | 'pre', side: Side): Kind {
  if (!label) return 'other'
  if (round === 'pre') return 'build'
  if (round > 0) return seat.startsWith('fixer') ? 'fix' : 'recheck'
  if (seat === 'implementer') return 'build'
  return side === 'check' ? 'check' : 'build'
}

// Whose CLI ran a seat and on what model: "codex gpt-6.2-astra" for an engine run, where seats
// differ by vendor; the model alone for a workflow run, all of whose agents are Claude's.
export const ranOn = (run: Run, a: RunAgent): string | null => (run.source === 'engine' ? [a.vendor, a.model].filter((x): x is string => Boolean(x)).join(' ') || null : a.model)

// An agent's figure: input, output and cache write. Cache reads are left out: every reply reads the
// whole cache again, so adding them counts one context many times over (4 to 16 times a workflow's
// own figure on seven real runs, scripts/probes/wake-usage.mjs). The readout gives them apart.
export const tokensOf = (a: RunAgent): number => a.tokens.input + a.tokens.output + a.tokens.cacheWrite

// The model that billed the most is the darkest. A fourth and later share the lightest.
export function modelRank(m: Moment): Map<string, number> {
  const totals = new Map<string, number>()
  for (const a of m.agents) {
    const key = ranOn(m.run, a) ?? ''
    totals.set(key, (totals.get(key) ?? 0) + tokensOf(a))
  }
  return new Map([...totals].sort((a, b) => b[1] - a[1]).map(([model], i) => [model, Math.min(i, 3)]))
}

// Both the section and the fold use the same key as the legend.
export function modelTones(m: Moment): Map<string, number> {
  const rank = modelRank(m)
  return new Map(m.agents.map((a) => [a.id, rank.get(ranOn(m.run, a) ?? '')!]))
}

// Stop where the final state became known. Cutting at the last word alone can leave a live pen.
export function replayEnd(run: Run): number {
  if (run.endedAt !== null) return run.endedAt
  if (run.unconfirmedWhy === 'session ended' && run.sessionEndedAt !== null) return Math.max(run.sessionEndedAt, run.lastWordAt ?? run.sessionEndedAt)
  if (run.unconfirmedWhy === 'no word' && run.lastWordAt !== null) return run.lastWordAt + RUN_STALE_MS
  return run.lastWordAt ?? run.asOf
}

export function pictureEnd(m: Moment): number {
  const r = m.run
  if (r.state === 'running') return m.t
  if (r.state === 'unconfirmed' && r.source === 'engine' && r.sessionEndedAt !== null) return r.sessionEndedAt
  return r.endedAt ?? r.lastWordAt ?? m.t
}

// When an agent stopped, or the moment for one still running. Null for an agent with no time.
export const endOf = (a: RunAgent, t: number): number | null => (a.start === null ? null : a.state === 'running' ? Math.max(a.start, t) : (a.end ?? a.start))

function shape(run: Run, t: number): Shape {
  const agents: Agent[] = run.agents.map((a) => {
    const { seat, round } = seatOf(a.label)
    const side = sideOf(a.label, a.phase)
    return { ...a, seat, round, side, kind: kindOf(a.label, seat, round, side), chapter: -1 }
  })
  // An engine run says which kit task each agent belongs to: its agents are grouped by task first,
  // by the trail of the workflow that ran it, so two runs of one task, or two tasks with the same
  // seats and phases, stay apart. Inside a task they keep the order they were reserved in, which is
  // the order of its phases.
  // An agent outside any task, and any agent of a workflow run, is grouped by its phase.
  const byTask = agents.some((a) => a.group !== null)
  const byPhase = new Map<string, { phase: string; task: string | null; start: number | null; end: number | null; agents: Agent[] }>()
  for (const a of agents) {
    const key = a.group !== null ? `task ${a.group}` : a.phase && a.phase !== 'Wave' ? `phase ${a.phase}` : null
    if (key === null) continue
    const c = byPhase.get(key) ?? { phase: a.group !== null ? '' : a.phase, task: a.task, start: null, end: null, agents: [] }
    const end = endOf(a, t)
    if (a.start !== null) c.start = c.start === null ? a.start : Math.min(c.start, a.start)
    if (end !== null) c.end = c.end === null ? end : Math.max(c.end, end)
    c.agents.push(a)
    byPhase.set(key, c)
  }
  // A phase whose agents have no time at all sits at the run's last word.
  const fallback = run.lastWordAt ?? t
  let found = [...byPhase.values()]
    .map((c) => ({ ...c, start: c.start ?? fallback, end: c.end ?? c.start ?? fallback }))
    .sort((a, b) => a.start - b.start)
  // Phases are chapters only when they follow one another. Where they interleave they name a kind
  // of work, not a stretch of time. A task the record names is a chapter whenever it ran.
  const inOrder = byTask || found.every((c, k) => {
    const prev = found[k - 1]
    return !prev || prev.end - c.start < 0.5 * Math.min(c.end - c.start, prev.end - prev.start)
  })
  if (!inOrder) found = []
  const chapters: Chapter[] = found.map((c, k) => {
    const m = c.task !== null ? [c.task, c.task] : /task(?:\s*#(\d+))?/i.exec(c.phase)
    for (const a of c.agents) a.chapter = k
    return {
      k,
      phase: c.phase,
      title: m ? `Task ${m[1] ?? 1}` : c.phase.replace(/^[^A-Za-z0-9]+/, ''),
      isTask: Boolean(m),
      start: c.start,
      end: c.end,
      next: found[k + 1]?.start ?? null,
      agents: c.agents,
    }
  })
  return { agents, chapters, taskRun: chapters.length > 0 && chapters.every((c) => c.isTask), named: agents.some((a) => a.side !== 'unknown') }
}

export function prepare(run: RunPicture): Prepared {
  return { run, ...shape(run, run.asOf) }
}

export function at(p: Prepared, t: number): Moment {
  const run = cutRun(p.run, t)
  return { run, ...shape(run, t), t, stops: run.stops }
}

// How one task went, by the moment's records.
//   ended:  the task's workflow ended, or the run ended. For phases the next chapter marks the end.
//   rounds: the distinct fix rounds seen in it, in order, not the largest number on a label.
//   clean:  ended, no fix round, at least one check said yes, and nothing said no, stopped, failed or was lost.
export type Ending = 'clean' | 'fixed' | 'no' | 'stopped' | 'no verdict' | 'under way'

export interface TaskAccount {
  ended: boolean
  rounds: number[]
  pre: boolean
  clean: boolean
  ending: Ending
}

export function taskOf(m: Moment, k: number): TaskAccount {
  const c = m.chapters[k]
  const agents = c?.agents ?? []
  const group = agents[0]?.group
  const closed = group != null && m.run.taskEnds ? Object.hasOwn(m.run.taskEnds, group) : c?.next != null
  const ended = c !== undefined && (m.run.state === 'ended' || (closed && !agents.some((a) => a.state === 'running')))
  const rounds = [...new Set(agents.map((a) => a.round).filter((r): r is number => typeof r === 'number' && r > 0))].sort((a, b) => a - b)
  const pre = agents.some((a) => a.round === 'pre')
  const no = agents.some((a) => a.outcome === 'fail')
  const stopped = agents.some((a) => a.held !== null || a.outcome === 'blocked' || a.state === 'failed' || a.state === 'lost')
  const yes = agents.some((a) => a.side === 'check' && a.outcome === 'pass')
  const clean = ended && rounds.length === 0 && yes && !no && !stopped
  const ending: Ending = !ended ? 'under way' : rounds.length ? 'fixed' : clean ? 'clean' : no ? 'no' : stopped ? 'stopped' : 'no verdict'
  return { ended, rounds, pre, clean, ending }
}
