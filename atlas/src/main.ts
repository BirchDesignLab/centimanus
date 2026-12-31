// The atlas's command line: `npm run atlas -- <command>`. It reads and prints; it writes nothing.
//
//   programs                every current program in the records
//   work <program>          where each step stands, who says they have it, and whether it may be started
//   evidence <owner/repo>   what GitHub Actions has about one change at one commit; it alone asks for that
//   since                   what changed between two readings that were kept, and the way back
//
// Exit codes, as the conductor's: 0 done, 2 refused or wrong usage (the reason on stderr).

import path from 'node:path'
import { ghRunner } from '../../conductor/src/facts.ts'
import { processAlive } from '../../conductor/src/runs.ts'
import { parseArgs } from '../../records/src/main.ts'
import { ROOT, dataDir, dataFolder, recordsFile } from '../../records/src/where.ts'
import { evidence } from './evidence/command.ts'
import { since } from './since/command.ts'
import { programs } from './work/programs.ts'
import { work } from './work/command.ts'
import type { Io } from './work/command.ts'

const USAGE = `atlas: what is known of one piece of work. It starts nothing and writes nothing.

  programs [--project <p>] [--db <file>] [--json]
  work <program> [--project <p>] [--db <file>] [--json]
  evidence <owner/repo> --project <p> --change <c> --revision <full sha>
           [--run <id> [--attempt <n>] [--job <id>]] [--recorded <file>] [--json]
  since --before <file> --after <file> [--nav <file>] [--json]

programs lists what the records keep: each program's project, name, repo, steps and when it was
written. It starts no process.

work reads the program, the assignments, the pull requests and the engine's runs, and says of each
step whether a start is clear or withheld, and why. The records file is the machine's, or --db <file>.

evidence asks GitHub, and only when it is run: which runs a commit has, and what their jobs came to.
since sets two readings side by side. It asks nobody. <command> --help says more of these two.`

const TAKES = new Set(['project', 'db', 'json', 'help'])

/** Runs one command line. Returns the exit code. */
export function run(argv: string[], io: Io): number {
  const refuse = (text: string): number => {
    io.err(`${text}\n`)
    return 2
  }
  // These two read their own options: the records' reader does not know them.
  if (argv[0] === 'evidence') return evidence(io, argv.slice(1))
  if (argv[0] === 'since') return since(io, argv.slice(1))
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
  if (p.command === 'programs') return programs(io, p)
  return p.command === 'work' ? work(io, p) : refuse(`unknown command ${p.command}. Commands: programs, work, evidence, since`)
}

if (import.meta.main) {
  process.exitCode = run(process.argv.slice(2), {
    cwd: process.cwd(),
    now: Date.now,
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    // The usual file is what holds with none of our variables set: a terminal has not what the server was told.
    env: { records: recordsFile(), usual: path.join(dataFolder(ROOT, {}).dir, 'records.db'), data: dataDir(), gh: ghRunner, alive: processAlive },
  })
}
