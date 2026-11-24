#!/usr/bin/env node
// Slice 0, probe 5 of docs/plans/2026-11-24-engine.md: does a seat outlive its engine?
//
//   node scripts/probes/engine-orphans.mjs
//
// Starts the spike with one Claude seat (Haiku) told to run one long, harmless command (sleep),
// waits until that command is running, then ends the engine process alone, the way a crash or a
// closed terminal would. It lists which of the engine's descendants are still alive, then ends the
// seat by its process id with a tree kill and lists again. Windows only. One short Haiku call.
//
// Prints process names and ids. No prompt or reply text.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') {
  console.log('Windows only')
  process.exit(0)
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const spike = path.resolve(root, '..', 'onetool-spike')
const out = path.join(root, 'sandbox', 'engine-plan', 'orphans')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })

const wf = path.join(out, 'sleeper.js')
fs.writeFileSync(
  wf,
  `export const meta = {
  name: 'sleeper',
  description: 'One agent runs one long harmless command',
}
const r = await agent('Run exactly this one shell command with your Bash tool, wait for it to finish, then reply with the single word done. The command: sleep 150', { label: 'sleeper', model: 'haiku' })
return { r }
`,
)

// Every process on the machine as { pid, ppid, name }.
function processes() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'], { encoding: 'utf8', windowsHide: true })
  return (r.stdout ?? '')
    .split(/\r?\n/)
    .map((l) => /^(\d+) (\d+) (.+)$/.exec(l.trim()))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), name: m[3] }))
}
function descendants(all, top) {
  const out = []
  const walk = (pid, depth) => {
    for (const p of all) {
      if (p.ppid === pid && p.pid !== pid) {
        out.push({ ...p, depth })
        walk(p.pid, depth + 1)
      }
    }
  }
  walk(top, 1)
  return out
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const show = (list) => list.map((p) => `${'  '.repeat(p.depth)}${p.name} ${p.pid}`).join('\n')

const engine = spawn(process.execPath, ['src/run.ts', wf, '--run-dir', path.join(out, 'run'), '--timeout-min', '5'], { cwd: spike, stdio: 'ignore', windowsHide: true })
console.log(`engine ${engine.pid} started`)

let tree = []
let sleeping = false
for (let i = 0; i < 45 && !sleeping; i++) {
  await wait(2000)
  tree = descendants(processes(), engine.pid)
  sleeping = tree.some((p) => /^sleep/i.test(p.name))
}
console.log(`\nwhile the seat ${sleeping ? 'runs its command' : 'had NOT started its command after 90 s'}:\n${show(tree)}`)
const seat = tree.find((p) => p.depth === 1)

process.kill(engine.pid)
await wait(4000)
const after = processes()
const alive = tree.filter((p) => after.some((q) => q.pid === p.pid && q.name === p.name))
console.log(`\nengine ended alone. Still alive 4 s later: ${alive.length} of ${tree.length}\n${show(alive)}`)

if (seat && alive.some((p) => p.pid === seat.pid)) {
  spawnSync('taskkill', ['/PID', String(seat.pid), '/T', '/F'], { windowsHide: true })
  await wait(3000)
  const then = processes()
  const left = tree.filter((p) => then.some((q) => q.pid === p.pid && q.name === p.name))
  console.log(`\ntree kill on the seat's id ${seat.pid}. Still alive 3 s later: ${left.length} of ${tree.length}\n${show(left)}`)
  for (const p of left) spawnSync('taskkill', ['/PID', String(p.pid), '/F'], { windowsHide: true })
  if (left.length) console.log('ended what was left, one id at a time')
} else if (alive.length) {
  console.log('\nthe seat itself is gone but some of its children are not; ending them one id at a time')
  for (const p of alive) spawnSync('taskkill', ['/PID', String(p.pid), '/F'], { windowsHide: true })
}
await wait(1500)
const last = processes()
console.log(`\nleft running at the end: ${tree.filter((p) => last.some((q) => q.pid === p.pid && q.name === p.name)).length}`)
