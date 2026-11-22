#!/usr/bin/env node
// What Codex leaves on this machine, and what one real `codex exec --json` run emits.
// Read only, except that --run starts one small Codex run in sandbox/codex-probe.
//
//   node scripts/probes/codex-probe.mjs            shapes of the newest session files and the local databases
//   node scripts/probes/codex-probe.mjs --run      also one real run; raw events to sandbox/codex-probe/exec.jsonl
//
// It prints shapes only: event types, field names, and the values of a few status-like columns.
// No prompt, reply or credential is printed, and auth.json is never opened.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const home = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)

const keysOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [])

// One JSONL file as: how many of each kind of line, and the fields each kind carries.
function shapeOfJsonl(file, kindOf) {
  const kinds = new Map()
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    let row
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    const kind = kindOf(row)
    const k = kinds.get(kind.name) ?? { n: 0, keys: new Set() }
    k.n += 1
    for (const key of kind.keys) k.keys.add(key)
    kinds.set(kind.name, k)
  }
  return kinds
}

function printKinds(kinds) {
  for (const [name, k] of [...kinds].sort((a, b) => b[1].n - a[1].n)) console.log(`  ${String(k.n).padStart(5)}  ${name}\n         ${[...k.keys].join(', ')}`)
}

function newest(dir, n) {
  const found = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.jsonl')) found.push({ p, at: fs.statSync(p).mtimeMs })
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  return found.sort((a, b) => b.at - a.at).slice(0, n).map((f) => f.p)
}

const rolloutKind = (row) => {
  const p = row.payload
  const inner = p && typeof p === 'object' && typeof p.type === 'string' ? `/${p.type}` : ''
  return { name: `${row.type ?? '?'}${inner}`, keys: [...keysOf(row).filter((k) => k !== 'payload'), ...keysOf(p).map((k) => `payload.${k}`)] }
}

console.log(`home  ${home.replace(os.homedir(), '~')}`)
const version = path.join(home, 'version.json')
if (fs.existsSync(version)) console.log(`version.json keys  ${keysOf(JSON.parse(fs.readFileSync(version, 'utf8'))).join(', ')}`)

console.log('\n== session files (sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl), newest three ==')
for (const file of newest(path.join(home, 'sessions'), 3)) {
  console.log(`\n${path.basename(file).replace(/-[0-9a-f-]{36}\.jsonl$/, '-<id>.jsonl')}  ${fs.statSync(file).size} bytes`)
  printKinds(shapeOfJsonl(file, rolloutKind))
}

const index = path.join(home, 'session_index.jsonl')
if (fs.existsSync(index)) {
  console.log('\n== session_index.jsonl ==')
  printKinds(shapeOfJsonl(index, (row) => ({ name: 'row', keys: keysOf(row) })))
}

const STATUS_LIKE = /status|state|source|kind|type|mode|archiv|provider|model|effort|role/i
for (const name of fs.readdirSync(home).filter((f) => /\.sqlite$/.test(f))) {
  console.log(`\n== ${name} ==`)
  let db
  try {
    db = new DatabaseSync(path.join(home, name), { readOnly: true })
    for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name").all()) {
      const cols = db.prepare(`PRAGMA table_info("${t.name}")`).all().map((c) => c.name)
      const n = db.prepare(`SELECT COUNT(*) AS n FROM "${t.name}"`).get().n
      console.log(`  ${t.name} (${n} rows)\n     ${cols.join(', ')}`)
      for (const c of cols.filter((c) => STATUS_LIKE.test(c))) {
        const values = db.prepare(`SELECT DISTINCT "${c}" AS v FROM "${t.name}" LIMIT 13`).all().map((r) => r.v)
        if (values.length <= 12 && values.every((v) => v === null || typeof v === 'number' || (typeof v === 'string' && v.length < 40))) console.log(`     ${c}: ${values.map((v) => JSON.stringify(v)).join(' | ')}`)
      }
    }
  } catch (err) {
    console.log(`  could not read: ${err.message}`)
  } finally {
    db?.close()
  }
}

if (args.includes('--run')) {
  const dir = path.join(root, 'sandbox', 'codex-probe')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'note.txt'), 'birch\n')
  const prompt = 'Run one shell command that prints the contents of note.txt, then reply with the single word it contains.'
  const started = Date.now()
  // One command line through the shell, because on Windows `codex` is a shim, not an executable.
  const r = spawnSync(`codex exec --json --skip-git-repo-check -C "${dir}" ${JSON.stringify(prompt)}`, { encoding: 'utf8', shell: true, timeout: 180_000 })
  const out = path.join(dir, 'exec.jsonl')
  fs.writeFileSync(out, r.stdout ?? '')
  console.log(`\n== codex exec --json: exit ${r.status}, ${Date.now() - started} ms, ${(r.stdout ?? '').length} bytes on stdout, ${(r.stderr ?? '').length} on stderr ==`)
  printKinds(
    shapeOfJsonl(out, (row) => {
      const item = row.item
      const inner = item && typeof item.type === 'string' ? `/${item.type}` : ''
      return { name: `${row.type ?? '?'}${inner}`, keys: [...keysOf(row).filter((k) => k !== 'item'), ...keysOf(item).map((k) => `item.${k}`), ...keysOf(row.usage).map((k) => `usage.${k}`)] }
    }),
  )
  console.log(`raw events: sandbox/codex-probe/exec.jsonl`)
}
