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
  try {
    if (!transcriptPath) return null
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
    if (!ready || !main.value) return null
    const total = addUsage(main.value, agents)
    const dollars = dollarsFor(total, prices)
    return { main: main.value, agents, total, tokens: totalTokens(total), dollars, pricedAsOf: dollars === null ? null : PRICES_AS_OF }
  } catch {
    return null
  }
}
