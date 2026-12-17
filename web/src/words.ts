import type { DigestCounts, DigestSession, Group, NeedKind, Row, RunSummary } from '../../server/src/types.ts'
import type { SessionCost } from '../../server/src/cost.ts'
import { clock } from './time.ts'

export const GROUPS: Array<{ key: Group; label: string; blurb: string }> = [
  { key: 'needs', label: 'Needs you', blurb: 'An agent is stopped until you act: a permission, a question, a plan, an error.' },
  { key: 'move', label: 'Your move', blurb: 'A turn ended and you have not looked at it since.' },
  { key: 'working', label: 'Working', blurb: 'Mid-turn. Nothing for you to do.' },
  { key: 'runs', label: 'Background runs', blurb: 'Headless runs nobody opened by hand.' },
  { key: 'recent', label: 'Recent', blurb: 'Nothing for you to do. Active in the last six hours.' },
  { key: 'quiet', label: 'Quiet', blurb: 'Snoozed, or still for six hours or more.' },
]

const NEED: Record<NeedKind, string> = {
  permission: 'asks permission',
  question: 'asks a question',
  plan: 'plan to approve',
  failure: 'stopped on an error',
  turn_end: 'finished its turn',
}

export const SECTION: Record<NeedKind, string> = {
  permission: 'It wants to',
  question: 'It asks',
  plan: 'The plan',
  failure: 'What went wrong',
  turn_end: 'Where it stopped',
}

// The few words under a title that say what state the session is in.
export function stateOf(row: Row): string {
  const parts: string[] = []
  if (row.group === 'needs' && row.kind) {
    parts.push(NEED[row.kind])
    if (row.seen) parts.push('seen')
  } else if (row.group === 'move') {
    parts.push(row.ask || row.headline.endsWith('?') ? 'asks you something' : 'finished its turn')
  } else if (row.group === 'working' || row.group === 'runs') {
    parts.push(row.group === 'runs' ? 'headless' : 'working')
    if (row.subagents) parts.push(`${row.subagents} ${row.subagents === 1 ? 'agent' : 'agents'}`)
    if (row.background) parts.push(`${row.background} in the background`)
  } else if (row.snoozeUntil) {
    parts.push(`snoozed until ${clock(row.snoozeUntil)}`)
  } else if (row.kind === 'turn_end') {
    parts.push('seen')
  } else if (row.codex?.notRunning) {
    parts.push('not running')
  } else {
    parts.push(row.ended ? 'ended' : 'idle')
  }
  // A Codex lane says so first, with the model it runs on.
  if (row.codex) parts.unshift(['Codex', row.codex.model, row.codex.effort].filter(Boolean).join(' '))
  return parts.join(' · ')
}

export function place(row: Row): string {
  return row.branch ? `${row.project} / ${row.branch}` : row.project
}

export function tally(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

// A count the way a person would say it: 999, 1.2k, 12k, 3.1M.
function short(n: number): string {
  if (n < 1000) return String(n)
  // 999,950 would round to "1000k", so anything that near a million is said in millions.
  const [div, unit] = n < 999_500 ? [1000, 'k'] : [1_000_000, 'M']
  const v = n / div
  return `${v < 9.95 ? v.toFixed(1) : Math.round(v)}${unit}`
}

export function tokenCount(n: number): string {
  return `${short(n)} ${n === 1 ? 'token' : 'tokens'}`
}

// How long something took, said once and exactly enough: "40s", "4m 05s", "31m", "1h 10m", "3h",
// and from two days on in days: "3d 5h", "74d".
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return m < 10 && s % 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${m}m`
  const h = Math.floor(m / 60)
  if (h >= 48) return h < 240 && h % 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${Math.floor(h / 24)}d`
  const mm = m % 60
  return mm ? `${Math.floor(m / 60)}h ${String(mm).padStart(2, '0')}m` : `${Math.floor(m / 60)}h`
}

// One run as a line in a session's list: its state, when it started, its agents and its tokens.
export function runFacts(r: Pick<RunSummary, 'state' | 'status' | 'agents' | 'atWork' | 'tokens'>, when: string): string {
  const state = r.state === 'running' ? `running, ${r.atWork} at work` : r.state === 'unconfirmed' ? 'end not reported' : r.status === 'failed' ? 'failed' : r.status === 'killed' ? 'killed' : 'ended'
  return [state, when, tally(r.agents, 'agent', 'agents'), r.tokens > 0 ? tokenCount(r.tokens) : ''].filter(Boolean).join(' · ')
}

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

// A count in words up to twelve, in figures after.
export const spell = (n: number): string => NUMBERS[n] ?? String(n)

// Cache reads are left out of a total, as the server's totalTokens leaves them out.
const sum = (u: SessionCost['main']): number => Object.values(u.models).reduce((a, m) => a + m.input + m.output + m.cacheWrite, 0)

// What the detail shows about a session's cost. Dollars are worded only when there is a figure.
export function costLines(cost: SessionCost) {
  return {
    total: tokenCount(cost.tokens),
    dollars: cost.dollars === null ? null : `about $${cost.dollars.toFixed(2)} at list price${cost.pricedAsOf ? `, prices from ${cost.pricedAsOf}` : ''}`,
    parts: [
      { label: 'Session', tokens: tokenCount(sum(cost.main)) },
      { label: 'Subagents', tokens: tokenCount(sum(cost.agents)) },
    ],
    models: Object.entries(cost.total.models).map(([name, m]) => ({ name, input: short(m.input), output: short(m.output), cacheRead: short(m.cacheRead), cacheWrite: short(m.cacheWrite) })),
  }
}

export interface DigestPart {
  kind: 'error' | 'stop' | 'turn' | 'started' | 'ended' | 'projects'
  text: string
}

type Counts = Pick<DigestCounts, 'failures' | 'stops' | 'turnsEnded' | 'started' | 'ended'>

// What happened, in the order that matters: errors, stops, turns ended. Sessions started or ended
// are said only when none of those is, so a quiet stretch still says something. Zeros are left out.
export function digestParts(c: Counts): DigestPart[] {
  const parts: DigestPart[] = []
  if (c.failures) parts.push({ kind: 'error', text: tally(c.failures, 'error', 'errors') })
  if (c.stops) parts.push({ kind: 'stop', text: tally(c.stops, 'stop', 'stops') })
  if (c.turnsEnded) parts.push({ kind: 'turn', text: `${c.turnsEnded} ${c.turnsEnded === 1 ? 'turn' : 'turns'} ended` })
  if (parts.length) return parts
  if (c.started) parts.push({ kind: 'started', text: `${tally(c.started, 'session', 'sessions')} started` })
  if (c.ended) parts.push({ kind: 'ended', text: `${tally(c.ended, 'session', 'sessions')} ended` })
  return parts
}

// The closed strip: the served totals, then how many projects they came from when it is more than
// one. Empty when nothing happened.
export function digestTotals(t: Counts & { projects: number }): DigestPart[] {
  const parts = digestParts(t)
  if (parts.length && t.projects > 1) parts.push({ kind: 'projects', text: tally(t.projects, 'project', 'projects') })
  return parts
}

// One session: the same words, with "started" and "ended" said plainly.
export function digestSession(s: DigestSession): DigestPart[] {
  return digestParts({ failures: s.failures, stops: s.stops, turnsEnded: s.turnsEnded, started: s.started ? 1 : 0, ended: s.ended ? 1 : 0 }).map((p) =>
    p.kind === 'started' || p.kind === 'ended' ? { kind: p.kind, text: p.kind } : p,
  )
}

export const digestText = (parts: readonly DigestPart[]): string => parts.map((p) => p.text).join(' · ')
