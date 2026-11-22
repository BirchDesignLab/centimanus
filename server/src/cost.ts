import fs from 'node:fs'
import path from 'node:path'
import { dollarsFor, PRICES, PRICES_AS_OF } from './prices.ts'
import type { PriceTable } from './prices.ts'
import { addUsage, readUsage, totalTokens } from './usage.ts'
import type { Usage } from './usage.ts'

export interface SessionCost {
  main: Usage
  agents: Usage
  total: Usage
  tokens: number
  dollars: number | null
  pricedAsOf: string | null
}

// A file is read again only when its size or modified time changed.
const cache = new Map<string, { size: number; mtimeMs: number; usage: Usage }>()
let reads = 0

// For tests: how many files were actually read, and a way to start clean.
export const costReads = (): number => reads
export const clearCostCache = (): void => {
  cache.clear()
  reads = 0
}

function usageOf(file: string): Usage | null {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return null
    const hit = cache.get(file)
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit.usage
    reads += 1
    const usage = readUsage(fs.readFileSync(file, 'utf8'))
    cache.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, usage })
    return usage
  } catch {
    return null
  }
}

// The names in a folder, in order; nothing when it is missing or is not a folder.
function list(folder: string): string[] {
  try {
    return fs.readdirSync(folder).sort()
  } catch {
    return []
  }
}

const EMPTY = (): Usage => ({ replies: 0, models: Object.create(null) as Usage['models'] })

// Read only and optional: no path, or a transcript that cannot be read, is "nothing known".
export function sessionCost(transcriptPath: string | null, prices: PriceTable = PRICES): SessionCost | null {
  try {
    if (!transcriptPath) return null
    const main = usageOf(transcriptPath)
    if (!main) return null
    let agents = EMPTY()
    // Subagents write beside the session: <session>/subagents/agent-*.jsonl. A workflow's agents
    // sit one folder deeper, one folder per run: <session>/subagents/workflows/<run>/agent-*.jsonl.
    // Both layouts seen in real session folders, 11-22-26.
    const dir = path.join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents')
    const folders = [dir, ...list(path.join(dir, 'workflows')).map((run) => path.join(dir, 'workflows', run))]
    for (const folder of folders) {
      for (const name of list(folder)) {
        if (!/^agent-.*\.jsonl$/.test(name)) continue
        const u = usageOf(path.join(folder, name))
        if (u) agents = addUsage(agents, u)
      }
    }
    const total = addUsage(main, agents)
    const dollars = dollarsFor(total, prices)
    return { main, agents, total, tokens: totalTokens(total), dollars, pricedAsOf: dollars === null ? null : PRICES_AS_OF }
  } catch {
    return null
  }
}
