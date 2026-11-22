import type { Group, NeedKind, Row } from '../../server/src/types.ts'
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
