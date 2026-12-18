// What an engine run leaves behind that a reader needs to say how it ended: its registration under
// data/engine-runs, its result.json, and the last lines of its journal. Written before conductor/src/runs.ts,
// whose fixtures are cut from what this prints.
//
// Usage: node scripts/probes/run-ends.mjs [<data folder>] [--also <folder>]...
// The data folder is the argument, else $CENTIMANUS_DATA, else <repo>/data. Each --also folder is searched
// (to six levels, node_modules, .git and agents skipped) for run folders that hold a journal.jsonl: the registered run
// folders of a real machine are often gone (a worktree removed after its wave), and these give the
// result.json and journal shapes the registrations cannot.
// Read only: nothing is written, nothing is run. Raw output goes under sandbox/ by redirecting it.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const also = []
let dataArg = null
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--also') also.push(path.resolve(args[++i] ?? ''))
  else dataArg = args[i]
}
const data = path.resolve(dataArg ?? process.env.CENTIMANUS_DATA ?? path.join(root, 'data'))

const kind = (v) => (v === null ? 'null' : Array.isArray(v) ? `array<${[...new Set(v.map(kind))].sort().join('|') || 'empty'}>` : typeof v)
const readJson = (file) => {
  try {
    return { v: JSON.parse(fs.readFileSync(file, 'utf8')) }
  } catch (e) {
    return { error: e.code === 'ENOENT' ? 'missing' : e instanceof SyntaxError ? 'not JSON' : String(e.code ?? e.message) }
  }
}

// key set (sorted, with value kinds) -> how many
function tally() {
  const m = new Map()
  return {
    add(o) {
      const sig = o !== null && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().map((k) => `${k}:${kind(o[k])}`).join(' ') : `(${kind(o)})`
      m.set(sig, (m.get(sig) ?? 0) + 1)
    },
    print(indent = '  ') {
      if (!m.size) console.log(`${indent}(none)`)
      for (const [sig, n] of [...m].sort((a, b) => b[1] - a[1])) console.log(`${indent}${n} x ${sig}`)
    },
  }
}

console.log(`data folder: ${data}`)
for (const a of also) console.log(`also searched: ${a}`)

// ---------- registrations ----------
const regDir = path.join(data, 'engine-runs')
let names = []
try {
  names = fs.readdirSync(regDir).filter((n) => n.endsWith('.json'))
} catch (e) {
  console.log(`\nno ${regDir}: ${e.code}`)
}
console.log(`\n== registrations (${names.length}) in ${regDir}`)
const regShapes = tally()
const runDirs = new Map() // folder -> how it was found
let gone = 0
const repos = new Map()
const idShapes = new Map()
for (const n of names) {
  const r = readJson(path.join(regDir, n))
  if (r.error) {
    console.log(`  ${n}: ${r.error}`)
    continue
  }
  regShapes.add(r.v)
  repos.set(r.v.repo, (repos.get(r.v.repo) ?? 0) + 1)
  const id = String(r.v.runId)
  const shape = /^en_[0-9a-z]{8}[0-9a-f]{8}$/.test(id) ? 'en_<8 base36 = Date.now()><8 hex>' : 'other'
  idShapes.set(shape, (idShapes.get(shape) ?? 0) + 1)
  if (`${id}.json` !== n) console.log(`  ${n}: its runId is ${id}, not the file's name`)
  if (typeof r.v.runDir !== 'string') continue
  if (fs.existsSync(r.v.runDir)) runDirs.set(r.v.runDir, 'registered')
  else gone += 1
}
console.log('shapes (key:value kind):')
regShapes.print()
console.log('run id shapes:')
for (const [s, n] of idShapes) console.log(`  ${n} x ${s}`)
console.log(`repos: ${[...repos].map(([r, n]) => `${n} x ${r}`).join('; ') || '(none)'}`)
console.log(`run folders gone: ${gone} of ${names.length}; present: ${runDirs.size}`)
const locks = names.map((n) => readJson(path.join(regDir, n)).v?.lock).filter((l) => typeof l === 'string')
console.log(`registrations naming a lock file: ${locks.length}; of those the lock file is still there: ${locks.filter((l) => fs.existsSync(l)).length}`)
const locksDir = path.join(data, 'engine-locks')
let lockFiles = []
try {
  lockFiles = fs.readdirSync(locksDir)
} catch {
  // none
}
console.log(`engine-locks now: ${lockFiles.length} file(s)`)
const lockShapes = tally()
for (const f of lockFiles.filter((f) => f.endsWith('.json'))) {
  const r = readJson(path.join(locksDir, f))
  lockShapes.add(r.error ? { error: r.error } : r.v)
}
if (lockFiles.length) lockShapes.print()

// ---------- extra run folders ----------
function find(dir, depth, into) {
  if (depth > 6) return
  let ents
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  if (ents.some((e) => e.isFile() && e.name === 'journal.jsonl')) into.add(dir)
  for (const e of ents) if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git' && e.name !== 'agents') find(path.join(dir, e.name), depth + 1, into)
}
const found = new Set()
for (const a of also) find(a, 0, found)
for (const d of found) if (!runDirs.has(d)) runDirs.set(d, 'found by --also')
console.log(`\nrun folders found: ${runDirs.size} (${[...runDirs.values()].filter((v) => v === 'registered').length} registered, ${found.size} found by --also)`)

// An engine run's journal names its run: run_start has a runId. Other journal.jsonl files (a Claude
// workflow's, the spike's) are not read below.
const isEngineRun = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8').split('\n').some((l) => /"type":"run_start"/.test(l) && /"runId":"/.test(l))
  } catch {
    return true // a registered folder with no journal is still a run
  }
}
for (const d of [...runDirs.keys()]) if (!isEngineRun(d)) runDirs.delete(d)
console.log(`of those, an engine run's: ${runDirs.size}`)

// ---------- result.json ----------
console.log('\n== result.json')
const results = tally()
const nested = new Map()
let noResult = 0
for (const dir of runDirs.keys()) {
  const r = readJson(path.join(dir, 'result.json'))
  if (r.error) {
    noResult += 1
    continue
  }
  results.add(r.v)
  if (r.v !== null && typeof r.v === 'object') {
    for (const k of ['stop', 'outcome', 'wave']) {
      if (r.v[k] !== null && typeof r.v[k] === 'object' && !Array.isArray(r.v[k])) {
        nested.set(k, nested.get(k) ?? tally())
        nested.get(k).add(r.v[k])
      }
    }
    if ('status' in r.v) {
      const key = `status ${JSON.stringify(r.v.status)}`
      nested.set(key, nested.get(key) ?? tally())
      nested.get(key).add({})
    }
  }
}
console.log(`run folders with no readable result.json: ${noResult} of ${runDirs.size}`)
console.log('top-level shapes:')
results.print()
for (const [k, t] of nested) {
  console.log(`nested ${k}:`)
  t.print('    ')
}

// ---------- journals ----------
console.log('\n== journals')
const starts = tally()
const ends = tally()
const lastTypes = new Map()
const howValues = new Map()
const lastShapes = new Map()
let noJournal = 0
let noEnd = 0
let notEngine = 0
let torn = 0
let withSeq = 0
let total = 0
const outcomeShapes = tally()
for (const [dir] of runDirs) {
  let text
  try {
    text = fs.readFileSync(path.join(dir, 'journal.jsonl'), 'utf8')
  } catch {
    noJournal += 1
    continue
  }
  total += 1
  const parts = text.split('\n')
  if (parts.at(-1).trim()) torn += 1
  const lines = []
  for (const l of parts.slice(0, -1)) {
    if (!l.trim()) continue
    try {
      lines.push(JSON.parse(l))
    } catch {
      // skipped, as the engine's reader skips it
    }
  }
  if (lines.some((l) => Number.isInteger(l.seq))) withSeq += 1
  const start = lines.find((l) => l.type === 'run_start')
  const end = lines.find((l) => l.type === 'run_end')
  if (start && typeof start.runId === 'string') starts.add(start)
  if (!start || typeof start.runId !== 'string') {
    notEngine += 1
    continue
  }
  if (!end) noEnd += 1
  if (end) {
    ends.add(end)
    howValues.set(String(end.how ?? end.ok), (howValues.get(String(end.how ?? end.ok)) ?? 0) + 1)
    if (end.outcome) outcomeShapes.add(end.outcome)
  }
  const last = lines.at(-1)
  if (last) {
    lastTypes.set(last.type, (lastTypes.get(last.type) ?? 0) + 1)
    const sig = Object.keys(last).sort().join(',')
    const k = `${last.type}: ${sig}`
    lastShapes.set(k, (lastShapes.get(k) ?? 0) + 1)
  }
}
console.log(`journal.jsonl files read: ${total}; skipped as not an engine run's (no run_start naming a runId): ${notEngine}; of the rest, no journal: ${noJournal}; with no run_end: ${noEnd}; ending on a torn line: ${torn}; lines with a seq: ${withSeq} of ${total}`)
console.log('run_start shapes:')
starts.print()
console.log('run_end shapes:')
ends.print()
console.log('run_end how:')
for (const [h, n] of howValues) console.log(`  ${n} x ${h}`)
console.log('run_end outcome shapes:')
outcomeShapes.print()
console.log('type of the last whole line:')
for (const [t, n] of [...lastTypes].sort((a, b) => b[1] - a[1])) console.log(`  ${n} x ${t}`)
console.log('keys of the last whole line:')
for (const [s, n] of [...lastShapes].sort((a, b) => b[1] - a[1])) console.log(`  ${n} x ${s}`)
