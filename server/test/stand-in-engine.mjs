// The engine's place in the tests of go: it starts nothing and pays for nothing. It writes down the
// arguments it was given and does what `plan.json`, in the data folder it was told, says.
//
//   { "<command>": { code, stdout, stderr, ms } }   for folder, stop, clear and a look (--show: "show")
//   { "start": { id, idAfter, code, stderr, ms } }  for a start: `id` goes to --run-id-file

import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const data = process.env.CENTIMANUS_DATA
const plan = JSON.parse(fs.readFileSync(path.join(data, 'plan.json'), 'utf8'))
fs.appendFileSync(path.join(data, 'calls.jsonl'), `${JSON.stringify({ args, cwd: process.cwd(), pid: process.pid })}\n`)

const kind = ['folder', 'stop', 'clear'].includes(args[0]) ? args[0] : args.includes('--show') ? 'show' : 'start'
const p = plan[kind] ?? { code: 9, stderr: `the plan has no ${kind}` }
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms ?? 0))

if (kind === 'start' && p.id) {
  await wait(p.idAfter)
  fs.writeFileSync(args[args.lastIndexOf('--run-id-file') + 1], `${p.id}\n`, { flag: 'wx' })
}
await wait(p.ms)
if (p.stdout) process.stdout.write(typeof p.stdout === 'string' ? p.stdout : JSON.stringify(p.stdout))
if (p.stderr) process.stderr.write(p.stderr)
if (kind === 'start') fs.appendFileSync(path.join(data, 'ended.txt'), `${process.pid}\n`)
process.exitCode = p.code ?? 0
