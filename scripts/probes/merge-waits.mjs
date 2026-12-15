// How long a pull request waited between being opened and being merged, in a repository the
// developer merges by hand. It is what a conductor would gain by starting the next wave before the
// merge, and how many times a day the developer is the gate.
//
// Usage: node scripts/probes/merge-waits.mjs <repo folder> [<repo folder>...]
// Reads with `gh pr list` in each folder (read only, no paid call). Raw lists land under
// sandbox/merge-waits/ (not committed: they hold branch names).

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const out = path.resolve('sandbox', 'merge-waits')
fs.mkdirSync(out, { recursive: true })
const at = (sorted, f) => sorted[Math.floor((sorted.length - 1) * f)]

for (const repo of process.argv.slice(2)) {
  const got = spawnSync('gh', ['pr', 'list', '--state', 'merged', '--limit', '1000', '--json', 'number,createdAt,mergedAt,baseRefName'], { cwd: repo, encoding: 'utf8' })
  if (got.status !== 0) {
    console.log(`${repo}: gh could not list its pull requests: ${String(got.stderr).trim().split('\n')[0]}`)
    continue
  }
  fs.writeFileSync(path.join(out, `${path.basename(repo)}.json`), got.stdout)
  const prs = JSON.parse(got.stdout)
  if (!prs.length) {
    console.log(`${repo}: no merged pull request`)
    continue
  }
  const waits = prs.map((p) => (new Date(p.mergedAt) - new Date(p.createdAt)) / 60_000).sort((a, b) => a - b)
  const days = {}
  for (const p of prs) days[p.mergedAt.slice(0, 10)] = (days[p.mergedAt.slice(0, 10)] ?? 0) + 1
  const busiest = Object.entries(days).sort((a, b) => b[1] - a[1])[0]
  const dates = prs.map((p) => p.createdAt).sort()
  console.log(`${path.basename(repo)}: ${prs.length} merged, ${dates[0].slice(0, 10)} to ${dates.at(-1).slice(0, 10)}`)
  console.log(`  opened to merged, minutes: median ${at(waits, 0.5).toFixed(1)}, p75 ${at(waits, 0.75).toFixed(0)}, p90 ${at(waits, 0.9).toFixed(0)}, longest ${at(waits, 1).toFixed(0)}`)
  console.log(`  within 10 minutes: ${waits.filter((w) => w <= 10).length}; over an hour: ${waits.filter((w) => w > 60).length}`)
  console.log(`  most merged in a day: ${busiest[1]} (${busiest[0]}); on a base other than the main branch: ${prs.filter((p) => !['main', 'master'].includes(p.baseRefName)).length}`)
}
