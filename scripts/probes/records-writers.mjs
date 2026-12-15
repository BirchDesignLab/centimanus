#!/usr/bin/env node
// Asked before the records file was built: does one SQLite file in WAL mode take several writer
// processes at once, on this machine, and at what cost. Prints the SQLite version `node:sqlite`
// carries, whether FTS5 is in it, then runs 8 processes that each append 500 rows of 2,000
// characters to one file through the package's own `open` and `add`, and says how many rows
// landed, how many writes failed, and how long it took.
//
//   node scripts/probes/records-writers.mjs [--writers 8] [--rows 500] [--size 2000]
//
// The file lands under sandbox/records-writers/ (not committed), in a folder of its own per run.
// A child is this same script run with --child.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const root = path.resolve(import.meta.dirname, '..', '..')
const { open } = await import('../../records/src/db.ts')
const { add } = await import('../../records/src/records.ts')

const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? Number(args[at + 1]) : fallback
}
const WRITERS = flag('writers', 8)
const ROWS = flag('rows', 500)
const SIZE = flag('size', 2000)

if (args.includes('--child')) {
  const file = args[args.indexOf('--child') + 1]
  const who = args[args.indexOf('--who') + 1]
  const db = open(file)
  const body = 'x'.repeat(SIZE)
  let failed = 0
  for (let i = 0; i < ROWS; i++) {
    try {
      const w = add(db, { project: 'probe', kind: 'ledger', name: 'rows', body: `${who} ${i} ${body}`.slice(0, SIZE), now: Date.now() })
      if (!w.ok) failed += 1
    } catch (e) {
      failed += 1
      console.error(`write ${i} of ${who} failed: ${e instanceof Error ? e.message : e}`)
    }
  }
  db.close()
  process.stdout.write(String(failed))
  process.exit(0)
}

const mem = new DatabaseSync(':memory:')
const version = mem.prepare('select sqlite_version() as v').get().v
let fts = true
try {
  mem.exec('create virtual table t using fts5 (a)')
} catch {
  fts = false
}
mem.close()
console.log(`SQLite ${version}, FTS5 ${fts ? 'present' : 'missing'}`)

const dir = path.join(root, 'sandbox', 'records-writers', new Date().toISOString().replace(/[:.]/g, '-'))
fs.mkdirSync(dir, { recursive: true })
const file = path.join(dir, 'records.db')
open(file).close()

const started = Date.now()
const children = Array.from({ length: WRITERS }, (_, i) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', import.meta.filename, '--child', file, '--who', `w${i}`, '--rows', String(ROWS), '--size', String(SIZE)], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.on('close', (code) => resolve(code === 0 ? Number(out) : ROWS))
  }),
)
const failed = (await Promise.all(children)).reduce((a, b) => a + b, 0)
const ms = Date.now() - started

const db = open(file)
const landed = db.prepare('select count(*) as n from records').get().n
const bytes = fs.statSync(file).size
db.close()
console.log(`${WRITERS} writers x ${ROWS} rows of ${SIZE} characters: ${landed} of ${WRITERS * ROWS} rows landed, ${failed} failed writes, ${ms} ms, file ${(bytes / 1048576).toFixed(1)} MB`)
console.log(`file: ${path.relative(root, file)}`)
process.exit(landed === WRITERS * ROWS && failed === 0 ? 0 : 1)
