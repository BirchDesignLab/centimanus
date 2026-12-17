// What Codex writes to its rollout files, read only. For the inbox's reading of `codex exec` lanes
// (server/src/codex.ts): which line kinds occur, and which payload keys the lifecycle lines carry.
// Account ids and instructions are never printed: only key names, counts, and a few short values
// (originator, source, cli_version, model, effort, last message length).
//
//   node scripts/probes/codex-rollouts.mjs [--days <n>] [--out <dir>]
//
// Writes `summary.json` under sandbox/codex-rollouts/ (or --out).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : fallback
}
const days = Number(arg('--days', '45'))
const out = arg('--out', path.join(import.meta.dirname, '..', '..', 'sandbox', 'codex-rollouts'))
const home = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
const root = path.join(home, 'sessions')
const since = Date.now() - days * 86400_000

const files = []
const walk = (dir) => {
  let list = []
  try {
    list = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of list) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p)
    else if (/^rollout-.*\.jsonl$/.test(e.name) && fs.statSync(p).mtimeMs >= since) files.push(p)
  }
}
walk(root)

const kinds = {}
const keys = {}
const perFile = []
const LIFECYCLE = new Set(['session_meta', 'turn_context', 'event_msg'])
const addKeys = (k, obj) => {
  keys[k] ??= {}
  for (const key of Object.keys(obj ?? {})) keys[k][key] = (keys[k][key] ?? 0) + 1
}

for (const f of files) {
  const text = fs.readFileSync(f, 'utf8')
  const lines = text.split('\n').filter(Boolean)
  const row = { file: path.basename(f), lines: lines.length, originator: null, source: null, cli: null, model: null, effort: null, first: null, last: null, kinds: [] }
  let bad = 0
  for (const raw of lines) {
    let j
    try {
      j = JSON.parse(raw)
    } catch {
      bad++
      continue
    }
    const k = `${j.type}/${j.payload?.type ?? ''}`
    kinds[k] = (kinds[k] ?? 0) + 1
    if (j.type === 'event_msg' && !['token_count', 'item_completed'].includes(j.payload?.type)) row.kinds.push(j.payload?.type)
    if (LIFECYCLE.has(j.type) && j.payload?.type !== 'token_count' && j.payload?.type !== 'item_completed') addKeys(k, j.payload)
    addKeys(`top:${j.type}`, j)
    if (j.type === 'session_meta') {
      row.originator = j.payload?.originator ?? null
      row.source = typeof j.payload?.source === 'string' ? j.payload.source : JSON.stringify(j.payload?.source)
      row.cli = j.payload?.cli_version ?? null
    }
    if (j.type === 'turn_context') {
      row.model = j.payload?.model ?? null
      row.effort = j.payload?.effort ?? j.payload?.reasoning_effort ?? null
    }
    if (j.type === 'event_msg' && j.payload?.type === 'task_complete') row.lastMessageChars = (j.payload?.last_agent_message ?? '').length
    row.first ??= j.timestamp
    row.last = j.timestamp
  }
  row.bad = bad
  perFile.push(row)
}

fs.mkdirSync(out, { recursive: true })
const summary = { home: '<CODEX_HOME>', days, files: files.length, kinds, keys, perFile }
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2))
console.log(JSON.stringify({ files: files.length, kinds }, null, 2))
console.log(`wrote ${path.join(out, 'summary.json')}`)
