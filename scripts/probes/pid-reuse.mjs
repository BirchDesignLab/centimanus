// How soon does Windows give the id of a process that ended to a new one? Eight at a time for 25 s.
// 12-23-26, Windows 11: 3,850 started, 943 on an id seen before, 324 of them within 6 s of its end,
// the soonest after 3.3 s. So an id written down is not asked about, or ended, seconds later.
//   node scripts/probes/pid-reuse.mjs

import { spawn } from 'node:child_process'

const ended = new Map()
const gaps = []
let started = 0
const until = Date.now() + 25_000
const one = () =>
  new Promise((resolve) => {
    const child = spawn('git', ['--version'], { stdio: 'ignore', windowsHide: true })
    started++
    if (ended.has(child.pid)) gaps.push(Date.now() - ended.get(child.pid))
    child.on('close', () => {
      ended.set(child.pid, Date.now())
      resolve()
    })
  })
await Promise.all(Array.from({ length: 8 }, async () => {
  while (Date.now() < until) await one()
}))
gaps.sort((a, b) => a - b)
console.log(JSON.stringify({ started, reused: gaps.length, within6s: gaps.filter((ms) => ms < 6000).length, soonestMs: gaps[0] ?? null, medianMs: gaps[gaps.length >> 1] ?? null }))
