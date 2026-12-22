// A cold start of the inbox against the real Codex rollouts, with a throwaway journal.
//
//   node scripts/probes/codex-threads-start.mjs [seconds] [port]
//
// It answers two things a test cannot: how long the hook address takes to answer while every
// rollout is read for the first time, and whether rows for Codex threads appear. It reads the
// rollouts through the server and writes nothing to Codex's folder. It prints counts and times
// only: never a title, a text, a path, a name or an id. The journal it fills is removed at the end.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const seconds = Number(process.argv[2] ?? 30)
const port = Number(process.argv[3] ?? 7761)
const work = path.join(ROOT, 'sandbox', 'codex-threads-start')
fs.rmSync(work, { recursive: true, force: true })
fs.mkdirSync(path.join(work, 'data'), { recursive: true })
fs.mkdirSync(path.join(work, 'no-desktop'), { recursive: true })

const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server', 'src', 'main.ts')], {
  cwd: ROOT,
  env: { ...process.env, CENTIMANUS_DATA: path.join(work, 'data'), CENTIMANUS_PORT: String(port), CENTIMANUS_DESKTOP_DIR: path.join(work, 'no-desktop') },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let up = false
child.stdout.on('data', (d) => {
  if (String(d).includes('inbox ')) up = true
})
child.stderr.on('data', () => {})

const base = `http://127.0.0.1:${port}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const began = Date.now()
while (!up && Date.now() - began < 10_000) await sleep(20)
if (!up) {
  child.kill()
  console.log('the server did not start')
  process.exit(1)
}

const started = Date.now()
const hook = []
const seen = []
let last = ''
const end = started + seconds * 1000
const hooks = (async () => {
  while (Date.now() < end) {
    const t = performance.now()
    try {
      const r = await fetch(`${base}/hook/none`, { method: 'POST', body: '{}' })
      await r.arrayBuffer()
      hook.push(performance.now() - t)
    } catch {
      hook.push(-1)
    }
    await sleep(20)
  }
})()
const looks = (async () => {
  while (Date.now() < end) {
    try {
      const r = await fetch(`${base}/api/inbox`)
      const inbox = await r.json()
      const rows = Array.isArray(inbox.rows) ? inbox.rows.filter((x) => x.codex) : []
      const by = {}
      for (const x of rows) by[x.group] = (by[x.group] ?? 0) + 1
      const line = JSON.stringify({ codexRows: rows.length, withAgents: rows.filter((x) => x.subagents > 0).length, ...by })
      if (line !== last) {
        seen.push(`${((Date.now() - started) / 1000).toFixed(1)}s ${line}`)
        last = line
      }
    } catch {
      seen.push(`${((Date.now() - started) / 1000).toFixed(1)}s the inbox did not answer`)
    }
    await sleep(500)
  }
})()
await Promise.all([hooks, looks])
child.kill()
await sleep(300)
fs.rmSync(work, { recursive: true, force: true })

const ok = hook.filter((n) => n >= 0).sort((a, b) => a - b)
const at = (q) => (ok.length ? ok[Math.min(ok.length - 1, Math.floor(q * ok.length))].toFixed(1) : 'none')
console.log(`hook address, ${ok.length} posts over ${seconds} s: median ${at(0.5)} ms, 99th ${at(0.99)} ms, worst ${ok.length ? ok[ok.length - 1].toFixed(1) : 'none'} ms, failed ${hook.length - ok.length}`)
console.log('Codex rows as they changed:')
for (const line of seen) console.log(`  ${line}`)
