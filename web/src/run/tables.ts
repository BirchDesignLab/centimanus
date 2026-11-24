// What a run cost, as tables, at a moment: by kind of work, by seat and by model, each row with
// its agents, its tokens and its share. Pure. A task's number scopes them to that task. An agent
// whose tokens are not recorded is counted as an agent and never said as zero tokens.

import { duration, tokenCount } from '../words.ts'
import { endOf, ranOn, tokensOf, type Agent, type Kind, type Moment } from './model.ts'
import { pct, readout } from './say.ts'

export interface TableRow {
  key: string
  label: string
  agents: number
  // "1.2M tokens", or "not recorded" when none of the row's agents has any billing known.
  tokens: string
  // The row's share of the tokens in scope, "34%", or "" when there is none to share.
  share: string
  // The same share as a number from 0 to 1, for a bar.
  part: number
}

export interface Tables {
  // What they cover: "The run", or a task's title.
  scope: string
  agents: number
  kinds: TableRow[]
  seats: TableRow[]
  models: TableRow[]
  // Every agent in the order it started, one line each, as the readout says it, named by its seat
  // and its round as the tables name seats.
  every: Array<{ agentId: string; title: string; line: string }>
}

const KIND_WORD: Record<Kind, string> = { build: 'Building', other: 'Unnamed work', check: 'Checking', fix: 'Fixing', recheck: 'Checking the fix' }
const KIND_ORDER: Kind[] = ['build', 'other', 'check', 'fix', 'recheck']

function rows(agents: Agent[], keyOf: (a: Agent) => string, labelOf: (key: string) => string, order: ((a: string, b: string) => number) | null): TableRow[] {
  const total = agents.reduce((n, a) => n + tokensOf(a), 0)
  const groups = new Map<string, Agent[]>()
  for (const a of agents) groups.set(keyOf(a), [...(groups.get(keyOf(a)) ?? []), a])
  const out = [...groups].map(([key, g]) => {
    const tokens = g.reduce((n, a) => n + tokensOf(a), 0)
    const known = g.some((a) => a.usageKnown)
    return { key, label: labelOf(key), agents: g.length, tokens: known ? tokenCount(tokens) : 'not recorded', share: known && total > 0 ? pct(tokens / total) : '', part: total > 0 ? tokens / total : 0 }
  })
  // By the order given, or the largest first, a name settling a tie.
  return out.sort((a, b) => (order ? order(a.key, b.key) : b.part - a.part || a.label.localeCompare(b.label)))
}

export function tables(m: Moment, chapter: number | null): Tables {
  const c = chapter === null ? undefined : m.chapters[chapter]
  const agents = c ? c.agents : m.agents
  const started = [...agents].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity))
  return {
    scope: c ? c.title : 'The run',
    agents: agents.length,
    kinds: rows(agents, (a) => a.kind, (k) => KIND_WORD[k as Kind], (a, b) => KIND_ORDER.indexOf(a as Kind) - KIND_ORDER.indexOf(b as Kind)),
    seats: rows(agents, (a) => a.seat, (s) => (s === 'agent' ? 'unnamed' : s.replace(/-/g, ' ')), null),
    models: rows(agents, (a) => ranOn(m.run, a) ?? '', (k) => k || 'model not recorded', null),
    every: started.map((a) => {
      const r = readout(m, a)
      const end = endOf(a, m.t)
      const seat = a.seat === 'agent' ? 'unnamed' : a.seat.replace(/-/g, ' ')
      const title = a.round === 'pre' ? `${seat}, before review` : a.round > 0 ? `${seat}, round ${a.round}` : seat
      return { agentId: a.id, title, line: r ? r.parts.join(' · ') : a.start !== null && end !== null ? duration(end - a.start) : '' }
    }),
  }
}
