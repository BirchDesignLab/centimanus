import type { Group, NeedKind, Row } from '../../server/src/types.ts'
import type { SessionCost } from '../../server/src/cost.ts'
import { clock } from './time.ts'

export const GROUPS: Array<{ key: Group; label: string; blurb: string }> = [
  { key: 'needs', label: 'Needs you', blurb: 'An agent is stopped until you act: a permission, a question, a plan, an error.' },
  { key: 'move', label: 'Your move', blurb: 'A turn ended and you have not looked at it since.' },
  { key: 'working', label: 'Working', blurb: 'Mid-turn. Nothing for you to do.' },
  { key: 'runs', label: 'Background runs', blurb: 'Headless runs nobody opened by hand.' },
  { key: 'quiet', label: 'Quiet', blurb: 'Seen, snoozed or idle.' },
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
  } else {
    parts.push(row.ended ? 'ended' : 'idle')
  }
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

const sum = (u: SessionCost['main']): number => Object.values(u.models).reduce((a, m) => a + m.input + m.output + m.cacheRead + m.cacheWrite, 0)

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
