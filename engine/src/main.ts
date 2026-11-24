// Runs a workflow script over the command-line agents installed on this machine.
//
//   npm run engine -- run <script.js> --cap <n> [--args <file>] [--seats <file>] [--cwd <dir>]
//                         [--run-dir <dir>] [--add-dir <dir>]... [--timeout-min <n>]
//                         [--permission-mode <mode>] [--default-context]
//
// --cap: the most paid attempts the run may make. There is no default: every paid run is asked
//   for with its cap.
// --seats: a JSON file { "default": { "seat": "claude" }, "rules": { "<label or prefix*>": { "seat": "codex", "effort": "medium" } } }
// --run-dir: where the journal, the kept launch, the result and each agent's raw output go. By
//   default sandbox/engine/<run id> in the worked repo. A folder that already holds a journal is
//   refused: a run is not resumed or taken over.
// --default-context: let the Claude seat load everything an interactive session would. The
//   default is lean, which also means the seat sends the inbox nothing of its own.

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { JOURNAL_FILE } from './journal.ts'
import { run } from './runtime.ts'
import type { SeatMap } from './runtime.ts'
import { claudeSeat } from './seats/claude.ts'
import { codexSeat } from './seats/codex.ts'
import type { Seat } from './seats/types.ts'

const USAGE = 'usage: npm run engine -- run <script.js> --cap <n> [--args <file>] [--seats <file>] [--cwd <dir>] [--run-dir <dir>]'

type Options = { script?: string; args?: string; seats?: string; cwd?: string; runDir?: string; cap?: number; addDirs: string[]; timeoutMin: number; lean: boolean; permissionMode?: string }

function parse(argv: string[]): Options {
  const o: Options = { addDirs: [], timeoutMin: 30, lean: true }
  if (argv[0] !== 'run') throw new Error(USAGE)
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i] as string
    const next = () => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '--args') o.args = next()
    else if (a === '--seats') o.seats = next()
    else if (a === '--cwd') o.cwd = next()
    else if (a === '--run-dir') o.runDir = next()
    else if (a === '--cap') o.cap = Number(next())
    else if (a === '--add-dir') o.addDirs.push(next())
    else if (a === '--timeout-min') o.timeoutMin = Number(next())
    else if (a === '--permission-mode') o.permissionMode = next()
    else if (a === '--default-context') o.lean = false
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`)
    else if (!o.script) o.script = a
    else throw new Error(`unexpected argument ${a}`)
  }
  if (!o.script) throw new Error(USAGE)
  if (o.cap === undefined) throw new Error('--cap <n> is needed: the most paid attempts this run may make')
  return o
}

// A run id sorts by when it was made.
const newRunId = () => `en_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`

async function main(): Promise<number> {
  const o = parse(process.argv.slice(2))
  const script = path.resolve(o.script as string)
  const argsFile = o.args ? path.resolve(o.args) : null
  const args = argsFile ? JSON.parse(fs.readFileSync(argsFile, 'utf8')) : {}
  const seatMap: SeatMap = o.seats ? JSON.parse(fs.readFileSync(path.resolve(o.seats), 'utf8')) : {}
  const cwd = path.resolve(o.cwd ?? args.repoDir ?? process.cwd())
  const runId = newRunId()
  const runDir = path.resolve(o.runDir ?? path.join(cwd, 'sandbox', 'engine', runId))
  if (fs.existsSync(path.join(runDir, JOURNAL_FILE))) throw new Error(`${runDir} already holds a run. A run is not resumed: name a new folder.`)

  // The launch is kept: what the run was given, as it was given.
  fs.mkdirSync(runDir, { recursive: true })
  const keptArgs = path.join(runDir, 'args.json')
  fs.writeFileSync(keptArgs, JSON.stringify(args, null, 2))
  fs.writeFileSync(path.join(runDir, 'seats.json'), JSON.stringify(seatMap, null, 2))

  // The folders a workflow's agents write to outside the repo, when its args name them.
  const extraDirs = [...new Set([...o.addDirs, args.workDir, args.scratchRoot].filter((d): d is string => typeof d === 'string' && d.length > 0).map((d) => path.resolve(d)))]
  for (const d of extraDirs) fs.mkdirSync(d, { recursive: true })

  // A seat is made only when the map uses it, so a run with no Codex seat does not need Codex.
  const used = new Set([seatMap.default?.seat ?? 'claude', ...Object.values(seatMap.rules ?? {}).map((r) => r.seat)])
  const seats: Record<string, Seat> = {}
  if (used.has('claude')) seats.claude = claudeSeat({ lean: o.lean, permissionMode: o.permissionMode })
  if (used.has('codex')) seats.codex = codexSeat()

  const say = (line: string) => console.log(line)
  say(`run ${runId}`)
  say(`run folder: ${runDir}`)
  say(`repo: ${cwd}`)
  const end = await run({ runId, script, args, argsFile: keptArgs, seats, seatMap, cap: o.cap as number, runDir, cwd, extraDirs, timeoutMs: o.timeoutMin * 60_000, say })

  say('')
  if (end.how === 'returned') {
    // Returned is not passed: what the result means is for a reader that knows the script.
    say(`the script returned: ${(JSON.stringify(end.result) ?? 'undefined').slice(0, 400)}`)
    say(`full result: ${path.join(runDir, 'result.json')}`)
    return 0
  }
  if (end.how === 'threw') console.error(`the script threw:\n${end.error}`)
  else if (end.how === 'capped') console.error(`the run ended at its cap of ${o.cap} paid attempt(s)`)
  else console.error(`stopped at precondition:\n${end.reasons.map((r) => `- ${r}`).join('\n')}`)
  return 1
}

try {
  process.exitCode = await main()
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exitCode = 2
}
