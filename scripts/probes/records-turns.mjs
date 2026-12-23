#!/usr/bin/env node
// Do several writers of one records file take turns when each write is slow? Real processes through
// records' own code, started together, each write held open for a while, as a slow disk would. Prints,
// for each trial, how many turns the rows came in (a turn is a run of rows by one writer), the longest
// wait of each writer for the file, and who gave up. The figures in records/src/records.ts are from it.
//
//   node scripts/probes/records-turns.mjs <records/src folder> <writers> <rows> <hold ms> [trials]
//
// Name another copy of records/src to time older code. No trial starts after 45 seconds. What it makes
// goes under sandbox/records-turns/ (not committed) and is removed again.
import { fork } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const nap = (ms) => ms > 0 && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const OUT = path.resolve(import.meta.dirname, '..', '..', 'sandbox', 'records-turns')
const [src, writers, rows, hold, trials = '1', file, who] = process.argv.slice(2)
const mod = (f) => import(pathToFileURL(path.resolve(src, f)).href)
const { open } = await mod('db.ts')
const { add, transaction } = await mod('records.ts')
if (who) {
  const db = open(file)
  process.send('ready')
  await new Promise((r) => process.once('message', r))
  let longest = 0, n = 0
  const t0 = performance.now()
  try {
    for (; n < +rows; n++) {
      const t = performance.now(); let got
      transaction(db, 10_000, () => { got = performance.now(); add(db, { project: 'lab', kind: 'ledger', name: 'runs', body: `${who} ${n} ${'x'.repeat(2000)}`, meta: { who }, now: Date.now() }); nap(+hold) })
      longest = Math.max(longest, got - t)
    }
    process.send({ who, wrote: n, longest: Math.round(longest), ms: Math.round(performance.now() - t0) })
  } catch (e) { process.send({ who, wrote: n, gaveUp: e.message, longest: 10000 }) }
  process.disconnect()
} else {
  const out = []
  const began = Date.now()
  for (let trial = 0; trial < +trials; trial++) {
    if (trial && Date.now() - began > 45_000) break
    fs.mkdirSync(OUT, { recursive: true })
    const dir = fs.mkdtempSync(path.join(OUT, 'trial-')); const f = path.join(dir, 'records.db'); open(f).close()
    const kids = Array.from({ length: +writers }, (_, i) => fork(import.meta.filename, [src, writers, rows, hold, '1', f, `w${i}`], { execArgv: ['--disable-warning=ExperimentalWarning'] }))
    await Promise.all(kids.map((k) => new Promise((r) => k.once('message', r))))
    const t = Date.now()
    const done = Promise.all(kids.map((k, i) => new Promise((r) => { k.once('message', r); k.once('exit', (code, sig) => setTimeout(() => r({ who: `w${i}`, lost: `exit ${code} ${sig}`, longest: 0 }), 500)) })))
    for (const k of kids) k.send('go')
    const all = await done
    const secs = (Date.now() - t) / 1000
    await Promise.all(kids.map((k) => k.exitCode !== null ? 0 : new Promise((r) => k.once('exit', r))))
    const db = open(f); const order = db.prepare('select body from records order by id').all().map((r) => r.body.split(' ')[0]); db.close()
    let turns = order.length ? 1 : 0; for (let i = 1; i < order.length; i++) if (order[i] !== order[i - 1]) turns++
    for (const a of all) if (a.lost || a.gaveUp) console.log('  ', JSON.stringify(a))
    console.log(`   trial ${trial}: ${secs} s, turns ${turns}, rows ${order.length}, longest per writer ${all.map((a) => a.longest).join(' ')}`)
    fs.rmSync(dir, { recursive: true, force: true })
    out.push({ secs, rows: order.length, turns, longest: Math.max(...all.map((a) => a.longest)), gaveUp: all.filter((a) => a.gaveUp).length })
  }
  const max = (k) => Math.max(...out.map((o) => o[k])), min = (k) => Math.min(...out.map((o) => o[k]))
  console.log(`${writers}x${rows} hold ${hold}: ${out.length} trials, rows ${min('rows')}, turns ${min('turns')}-${max('turns')}, longest ${min('longest')}-${max('longest')} ms, gave up ${out.reduce((a, o) => a + o.gaveUp, 0)}, ${min('secs')}-${max('secs')} s`)
}
