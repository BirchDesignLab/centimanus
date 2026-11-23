import path from 'node:path'
import { dollarsFor, PRICES, PRICES_AS_OF } from './prices.ts'
import type { PriceTable } from './prices.ts'
import { transcripts } from './reads.ts'
import type { Reads } from './reads.ts'
import { addUsage, totalTokens, usageFold } from './usage.ts'
import type { Usage } from './usage.ts'

export interface SessionCost {
  main: Usage
  agents: Usage
  total: Usage
  tokens: number
  dollars: number | null
  pricedAsOf: string | null
}

const EMPTY = (): Usage => ({ replies: 0, models: Object.create(null) as Usage['models'] })

// Read only and optional: no path, or a transcript that cannot be read, is "nothing known".
// Answered at once from what the queue has read, never by reading: a session whose files are not
// all read yet is null, and then the figure.
export function sessionCost(transcriptPath: string | null, prices: PriceTable = PRICES, from: Reads = transcripts): SessionCost | null {
  return read(transcriptPath, prices, from).cost
}

// The same, holding a session's last figure while a file is still being read. A new subagent file
// appears many times in a workflow, and each time the figure would go blank until the queue has
// read it. The held figure counts every file read before; it is let go when the transcript is
// found gone or unreadable.
export function createCost(prices: PriceTable = PRICES, from: Reads = transcripts): (transcriptPath: string | null) => SessionCost | null {
  const held = new Map<string, SessionCost>()
  return (transcriptPath) => {
    if (!transcriptPath) return null
    const { cost, reading } = read(transcriptPath, prices, from)
    if (cost) held.set(transcriptPath, cost)
    else if (!reading) held.delete(transcriptPath)
    return cost ?? held.get(transcriptPath) ?? null
  }
}

// reading: some file asked for has not been read yet, so a null is "not yet" and not "nothing".
function read(transcriptPath: string | null, prices: PriceTable, from: Reads): { cost: SessionCost | null; reading: boolean } {
  try {
    if (!transcriptPath) return { cost: null, reading: false }
    const main = from.file(transcriptPath, usageFold)
    // Subagents write beside the session: <session>/subagents/agent-*.jsonl. A workflow's agents
    // sit one folder deeper, one folder per run: <session>/subagents/workflows/<run>/agent-*.jsonl.
    // Both layouts seen in real session folders, 11-22-26.
    const dir = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents')
    const runs = from.folder(path.join(dir, 'workflows'))
    let ready = main.settled && runs.settled
    let agents = EMPTY()
    // Every file is asked for even when the answer will be null, so the queue reads them together.
    for (const folder of [dir, ...(runs.value ?? []).map((run) => path.join(dir, 'workflows', run))]) {
      const names = from.folder(folder)
      ready &&= names.settled
      for (const name of names.value ?? []) {
        if (!/^agent-.*\.jsonl$/.test(name)) continue
        const u = from.file(path.join(folder, name), usageFold)
        ready &&= u.settled
        if (u.value) agents = addUsage(agents, u.value)
      }
    }
    if (!ready || !main.value) return { cost: null, reading: !ready }
    const total = addUsage(main.value, agents)
    const dollars = dollarsFor(total, prices)
    return { cost: { main: main.value, agents, total, tokens: totalTokens(total), dollars, pricedAsOf: dollars === null ? null : PRICES_AS_OF }, reading: false }
  } catch {
    return { cost: null, reading: false }
  }
}
