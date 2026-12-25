// Not the engine: a stand-in for `room --hold <codex|claude>`. It reads no account. It is given the folder of the
// Codex stand-in (`fake-app-server.ts`), and in it:
//   hold.json    what it does, written by the test (`HoldPlan` in bench.ts). With none it says yes and stays
//   drop         made by the test: it ends at once, as if it had crashed
//   hold.jsonl   when it was asked, with how it was started and what Codex had been asked by then, and
//                when it was let go, with whether Codex had gone by then, and every line it was handed

import fs from 'node:fs'
import path from 'node:path'
import { linesIn } from './whole.ts'

const dir = process.argv[2]
const at = (name) => path.join(dir, name)
const plan = fs.existsSync(at('hold.json')) ? JSON.parse(fs.readFileSync(at('hold.json'), 'utf8')) : {}
const note = (v) => fs.appendFileSync(at('hold.jsonl'), `${JSON.stringify(v)}\n`)
const heard = () => linesIn(at('heard.jsonl'))
const lives = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

note({ asked: { pid: process.pid, args: process.argv.slice(3), cwd: process.cwd(), data: process.env.CENTIMANUS_DATA, names: Object.keys(process.env), before: heard().flatMap((h) => h.method ?? []) } })
if (plan.die) process.exit(3)
if (plan.says !== undefined) process.stdout.write(plan.says)
else if (!plan.silent) process.stdout.write('{"ok":true}\n')

// Its test is given up after a minute. One that was told to stay does not outlive that by much.
setTimeout(() => process.exit(9), 90_000).unref()
setInterval(() => { if (fs.existsSync(at('drop'))) process.exit(3) }, 5)
let part = ''
process.stdin.setEncoding('utf8').on('data', (d) => {
  const rows = (part + d).split('\n')
  part = rows.pop()
  for (const row of rows) note({ told: row })
})
process.stdin.on('end', () => {
  const codex = heard().findLast((h) => h.started)?.started.pid
  note({ letGo: { codexGone: codex === undefined || !lives(codex) } })
  if (!plan.stays) process.exit(0)
}).resume()
