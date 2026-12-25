// Not Codex and not the engine: a stand-in for the two commands a look runs, `codex --version` (or
// `claude --version`) and the engine's `room --json`. It reads no account. It is given a folder, and in it:
//   look.json    what each of the two does, written by the test (`LookPlan` in look.test.ts)
//   look.jsonl   when each was started, and how

import fs from 'node:fs'
import path from 'node:path'

const [dir, ...args] = process.argv.slice(2)
const which = args[0] === '--version' ? 'version' : 'room'
const plan = JSON.parse(fs.readFileSync(path.join(dir, 'look.json'), 'utf8'))[which] ?? {}
fs.appendFileSync(path.join(dir, 'look.jsonl'), `${JSON.stringify({ which, args, pid: process.pid, cwd: process.cwd(), data: process.env.CENTIMANUS_DATA, home: process.env.CLAUDE_CONFIG_DIR, names: Object.keys(process.env) })}\n`)

// Its test is given up after a minute. One that was told to stay does not outlive that by much.
setTimeout(() => process.exit(9), 90_000).unref()
process.exitCode = plan.code ?? 0
if (plan.says !== undefined) process.stdout.write(plan.says)
if (plan.flood) {
  const more = () => process.stdout.write('x'.repeat(64 * 1024), more)
  more()
}
if (plan.stays) setInterval(() => {}, 60_000)
