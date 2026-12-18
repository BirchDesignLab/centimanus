#!/usr/bin/env node
// An engine run seen through a real inbox, end to end, with nothing paid: the engine's own
// runtime over a seat that starts nothing, and an inbox on a spare port with its own data folder
// under sandbox/. Never 7717 or 7718, never the real data folder, no vendor's CLI.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/engine-inbox.mjs [--skip-dead]
//
// 1. A run with the inbox up: what the row said at each moment, start to end.
// 2. The same run made with the inbox off, then the inbox started: is it there, with the same times?
// 3. The engine ended halfway (its process killed): how long until the row says "not running",
//    whether a second run on that checkout is refused, and whether `clear --release` frees it.
//    This part waits out the minute a dead run is given, so it takes about 80 seconds.
// 4. How long a hook post waits to be answered while a large run's journal is being read.
//
// Raw output: sandbox/engine-inbox/<time>.json

import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DesktopIndex } from '../../server/src/desktop.ts'
import { createEngineRuns } from '../../server/src/engine-runs.ts'
import { createApp } from '../../server/src/http.ts'
import { createReads } from '../../server/src/reads.ts'
import { Store } from '../../server/src/store.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const base = path.join(root, 'sandbox', 'engine-inbox', stamp)
const data = path.join(base, 'data')
const TOKEN = 'engine-inbox-probe-token-0123456789'
const child = path.join(root, 'scripts', 'probes', 'engine-inbox-child.mjs')
const skipDead = process.argv.includes('--skip-dead')
const out = { stamp }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

fs.mkdirSync(data, { recursive: true })
fs.writeFileSync(path.join(data, 'token'), `${TOKEN}\n`)

function makeRepo(name) {
  const dir = path.join(base, name)
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main', '.')
  fs.writeFileSync(path.join(dir, '.gitignore'), 'sandbox/\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

async function inboxUp(port = 0) {
  const store = new Store(path.join(data, 'journal.db'))
  const reads = createReads({ recheckMs: 0 })
  let app
  const engine = createEngineRuns({ store, dir: data, onChange: () => app.notify() })
  app = createApp({ store, desktop: new DesktopIndex(null), token: TOKEN, webRoot: path.join(root, 'web', 'dist'), reads, engine })
  await new Promise((done) => app.server.listen(port, '127.0.0.1', done))
  const stop = engine.start()
  return { port: app.server.address().port, store, close: async () => { stop(); await app.close(); reads.close(); store.close() } }
}

const get = (port, p) =>
  new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve(JSON.parse(body)))
    }).on('error', reject)
  })
const rowOf = async (port, id) => (await get(port, '/api/inbox')).rows.find((r) => r.id === id) ?? null

function engineRun(id, repo, port, pace, labels) {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', child, id, repo, data, String(port), pace, labels], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CENTIMANUS_DATA: data } })
  let said = ''
  p.stdout.on('data', (d) => (said += d))
  p.stderr.on('data', (d) => (said += d))
  return { p, done: new Promise((resolve) => p.on('close', (code) => resolve({ code, said: said.trim() }))) }
}

// What the row said, each time it changed.
async function watch(port, id, until) {
  const seen = []
  const t0 = Date.now()
  let last = ''
  for (;;) {
    const row = await rowOf(port, id)
    const now = row ? `${row.group} | ${row.headline}` : '(no row)'
    if (now !== last) seen.push({ ms: Date.now() - t0, row: now })
    last = now
    if (until(row, Date.now() - t0)) return seen
    await sleep(50)
  }
}

// ---------- 1. a run with the inbox up ----------
let inbox = await inboxUp()
const repoA = makeRepo('repo-a')
{
  const r = engineRun('en_probe0a', repoA, inbox.port, '400', 'builder,checker')
  const seen = await watch(inbox.port, 'en_probe0a', (row, ms) => row?.ended === true || ms > 20_000)
  const end = await r.done
  out.up = { end, seen, row: await rowOf(inbox.port, 'en_probe0a') }
  console.log('1. inbox up. The row, each time it changed:')
  for (const s of seen) console.log(`   ${String(s.ms).padStart(5)} ms  ${s.row}`)
  console.log(`   the engine said: ${end.said}`)
}

// ---------- 2. the inbox off, then started ----------
const portWas = inbox.port
await inbox.close()
{
  const r = engineRun('en_probe0b', repoA, portWas, '200', 'builder,checker')
  const end = await r.done
  const journal = fs.readFileSync(path.join(repoA, 'sandbox', 'engine', 'en_probe0b', 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  await sleep(1500)
  inbox = await inboxUp()
  const row = await rowOf(inbox.port, 'en_probe0b')
  const state = inbox.store.get('en_probe0b')
  const same = state && state.firstEventAt === Date.parse(journal[0].t) && state.lastEventAt === Date.parse(journal.at(-1).t)
  out.off = { end, row, firstEventAt: state?.firstEventAt, lastEventAt: state?.lastEventAt, journalFirst: journal[0].t, journalLast: journal.at(-1).t, same }
  console.log(`2. inbox off, run made (${end.said}), inbox started ${Math.round((Date.now() - Date.parse(journal.at(-1).t)) / 100) / 10} s after its last line:`)
  console.log(`   the row: ${row ? `${row.group} | ${row.headline}` : '(no row)'}`)
  console.log(`   its times are the journal's own: ${same}`)
}

// ---------- 3. the engine ended halfway ----------
if (!skipDead) {
  const repoB = makeRepo('repo-b')
  const r = engineRun('en_probe0c', repoB, inbox.port, 'never', 'first,stuck')
  await watch(inbox.port, 'en_probe0c', (row, ms) => (row?.headline ?? '').includes('stuck') || ms > 20_000)
  const before = await rowOf(inbox.port, 'en_probe0c')
  r.p.kill('SIGKILL')
  const killedAt = Date.now()
  await r.done
  const seen = await watch(inbox.port, 'en_probe0c', (row, ms) => row?.engine?.notRunning === true || ms > 120_000)
  const saidAfter = Date.now() - killedAt
  const dead = await rowOf(inbox.port, 'en_probe0c')
  const detail = await get(inbox.port, '/api/sessions/en_probe0c')
  // A second run on that checkout, before and after it is cleared.
  const second = await engineRun('en_probe0d', repoB, inbox.port, '100', 'a').done
  const cli = (...args) => {
    try {
      return execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'engine', 'src', 'main.ts'), ...args], { encoding: 'utf8', env: { ...process.env, CENTIMANUS_DATA: data } }).trim()
    } catch (e) {
      return `${e.stdout ?? ''}${e.stderr ?? ''}`.trim()
    }
  }
  const listed = cli('clear', 'en_probe0c')
  const released = cli('clear', 'en_probe0c', '--release')
  const third = await engineRun('en_probe0e', repoB, inbox.port, '100', 'a').done
  out.dead = { before, saidAfterMs: saidAfter, seen, dead, need: detail.need, second, listed, released, third }
  console.log('3. the engine killed with a seat at work:')
  console.log(`   before: ${before.group} | ${before.headline}`)
  console.log(`   ${Math.round(saidAfter / 1000)} s after the kill the row said: ${dead ? `${dead.group} | ${dead.headline}` : '(no row)'}`)
  console.log(`   what it left, as the sheet says it:\n${String(detail.need?.detail).split('\n').map((l) => `     ${l}`).join('\n')}`)
  console.log(`   a second run on that checkout: ${second.said}`)
  console.log(`   clear:\n${listed.split('\n').map((l) => `     ${l}`).join('\n')}`)
  console.log(`   clear --release: ${released.split('\n').at(-1)}`)
  console.log(`   a run after the release: ${third.said}`)
}

// ---------- 4. hook answer time while a large run is read ----------
{
  const id = 'en_probe0z'
  const runDir = path.join(base, 'big-run')
  fs.mkdirSync(runDir, { recursive: true })
  fs.mkdirSync(path.join(data, 'engine-runs'), { recursive: true })
  fs.writeFileSync(path.join(data, 'engine-runs', `${id}.json`), JSON.stringify({ runId: id, runDir }))
  const file = path.join(runDir, 'journal.jsonl')
  let seq = 0
  const line = (type, more = {}) => `${JSON.stringify({ seq: ++seq, t: new Date().toISOString(), type, ...more })}\n`
  fs.writeFileSync(file, line('run_start', { runId: id, script: 'big.js', cwd: base, cap: 99999 }))
  const pad = 'x'.repeat(1500)
  const LINES = 20_000
  const POSTS = 200
  const post = (p, body) =>
    new Promise((resolve) => {
      const t0 = performance.now()
      const req = http.request({ host: '127.0.0.1', port: inbox.port, method: 'POST', path: p, headers: { 'content-type': 'application/json' } }, (res) => {
        res.resume()
        res.on('end', () => resolve(performance.now() - t0))
      })
      req.end(JSON.stringify(body))
    })
  const times = []
  // The journal grows by 100 lines for every hook post, and the inbox is told to look each time.
  for (let i = 0; i < POSTS; i++) {
    let chunk = ''
    for (let k = 0; k < LINES / POSTS; k++) chunk += line('log', { trail: 'big', message: pad })
    fs.appendFileSync(file, chunk)
    const looking = post(`/engine/${TOKEN}`, { runId: id })
    times.push(await post(`/hook/${TOKEN}`, { hook_event_name: 'PostToolBatch', session_id: 'probe-hooks', cwd: base }))
    await looking
  }
  await sleep(200)
  times.sort((a, b) => a - b)
  const held = inbox.store.engineSeq(id)
  const r1 = (n) => Math.round(n * 10) / 10
  out.latency = { posts: POSTS, journalLines: seq, journalBytes: fs.statSync(file).size, held, medianMs: r1(times[POSTS / 2]), p95Ms: r1(times[Math.floor(POSTS * 0.95)]), worstMs: r1(times.at(-1)) }
  console.log(`4. ${POSTS} hook posts while a run of ${seq} lines (${Math.round(out.latency.journalBytes / 1e6)} MB) was read as it grew:`)
  console.log(`   answered in median ${out.latency.medianMs} ms, 95th ${out.latency.p95Ms} ms, worst ${out.latency.worstMs} ms; the inbox holds ${held} of ${seq} lines`)
}

await inbox.close()
fs.writeFileSync(path.join(root, 'sandbox', 'engine-inbox', `${stamp}.json`), JSON.stringify(out, null, 2))
console.log(`raw: sandbox/engine-inbox/${stamp}.json`)
