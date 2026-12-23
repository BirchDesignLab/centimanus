// The atlas's command line: `npm run atlas -- <command>`. It reads and prints; it writes nothing.
//
//   work <program>   where each step stands, who says they have it, and whether it may be started
//
// Exit codes, as the conductor's: 0 done, 2 refused or wrong usage (the reason on stderr).

import { ghRunner } from '../../conductor/src/facts.ts'
import { processAlive } from '../../conductor/src/runs.ts'
import { parseArgs } from '../../records/src/main.ts'
import { dataDir, recordsFile } from '../../records/src/where.ts'
import { work } from './work/command.ts'
import type { Io } from './work/command.ts'

const USAGE = `atlas: what is known of one piece of work. It starts nothing and writes nothing.

  work <program> [--project <p>] [--db <file>] [--json]

work reads the program, the assignments, the pull requests and the engine's runs, and says of each
step whether a start is clear or withheld, and why. The records file is the machine's, or --db <file>.`

const TAKES = new Set(['project', 'db', 'json', 'help'])

/** Runs one command line. Returns the exit code. */
export function run(argv: string[], io: Io): number {
  const refuse = (text: string): number => {
    io.err(`${text}\n`)
    return 2
  }
  const parsed = parseArgs(argv)
  if (!parsed.ok) return refuse(parsed.error)
  const p = parsed.parsed
  if (p.flag.has('help')) {
    io.out(`${USAGE}\n`)
    return 0
  }
  if (p.command === null) return refuse(USAGE)
  const odd = [...Object.keys(p.value), ...p.flag].find((k) => !TAKES.has(k))
  if (odd !== undefined) return refuse(`atlas takes no --${odd}`)
  return p.command === 'work' ? work(io, p) : refuse(`unknown command ${p.command}. Commands: work`)
}

if (import.meta.main) {
  process.exitCode = run(process.argv.slice(2), {
    cwd: process.cwd(),
    now: Date.now,
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    env: { records: recordsFile(), data: dataDir(), gh: ghRunner, alive: processAlive },
  })
}
