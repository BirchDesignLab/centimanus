// What Codex last wrote about the account's limits, read from its own session files.
// Read only. Prints figures and times, no prompt or reply text.
//
//   node scripts/probes/codex-room.mjs
//
// Why: the engine gives Codex a seat only when it has room, and decides that once at a run's start.
// This is the read that decision rests on: which fields, and how old they are.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions')

function newest(dir, n) {
  const out = []
  const walk = (d) => {
    let names
    try {
      names = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of names) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) out.push({ p, m: fs.statSync(p).mtimeMs })
    }
  }
  walk(dir)
  return out.sort((a, b) => b.m - a.m).slice(0, n)
}

const files = newest(root, 5)
if (!files.length) {
  console.log('nothing known: no session files under', root)
  process.exit(0)
}

const now = Date.now()
for (const f of files) {
  let last = null
  let count = 0
  for (const line of fs.readFileSync(f.p, 'utf8').split('\n')) {
    if (!line.includes('rate_limits')) continue
    let j
    try {
      j = JSON.parse(line)
    } catch {
      continue
    }
    const limits = j?.payload?.rate_limits ?? j?.payload?.info?.rate_limits ?? j?.rate_limits
    if (!limits) continue
    count += 1
    last = { at: j.timestamp ?? null, limits, keys: Object.keys(j.payload ?? {}) }
  }
  const age = Math.round((now - f.m) / 60000)
  console.log(`\n${path.basename(f.p).slice(0, 36)}...  written ${age} min ago, ${count} line(s) with limits`)
  if (!last) continue
  console.log('  at', last.at, ' payload keys:', last.keys.join(','))
  for (const [k, v] of Object.entries(last.limits)) {
    if (v && typeof v === 'object') {
      const resets = typeof v.resets_at === 'number' ? new Date(v.resets_at * (v.resets_at < 1e12 ? 1000 : 1)).toISOString() : v.resets_at
      console.log(`  ${k}:`, JSON.stringify({ ...v, resets_at: resets }))
    } else console.log(`  ${k}:`, JSON.stringify(v))
  }
}
