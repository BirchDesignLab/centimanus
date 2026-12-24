// `atlas evidence <owner/repo> ...`: what GitHub Actions has about one change at one commit. It is run
// on purpose, since it asks GitHub; `atlas work` never calls it. It only reads, it writes nothing, and
// the one process it can start is `gh api --method GET`, through the runner it is given.

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import type { Runner } from '../../../conductor/src/facts.ts'
import { message } from '../../../conductor/src/known.ts'
import { isId, isRevision } from '../ids.ts'
import { readEvidence } from './read.ts'
import { recorded, recordingOf } from './recording.ts'
import type { Recording } from './recording.ts'
import type { Asked } from './shape.ts'
import { evidenceText } from './text.ts'

export type Io = { cwd: string; now: () => number; out: (text: string) => void; err: (text: string) => void; env: { gh: Runner } }

export const USAGE = `atlas evidence <owner/repo> --project <p> --change <c> --revision <full sha>
               [--run <id> [--attempt <n>] [--job <id>]] [--recorded <file>] [--json]

Reads what GitHub Actions has about one commit: its runs, each at its newest attempt, and their jobs.
--run reads one run, --attempt an older attempt of it, --job one job of that attempt. --recorded reads
a recording instead of GitHub. It only reads, and reads no logs. Exit codes: 0 it was read, and what
could not be is said; 2 refused or wrong usage.`

// These go into the path that is asked for, so nothing but a name or a number gets there.
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
const REPO = /^[A-Za-z0-9._-]{1,100}$/
const NUMBER = /^[1-9][0-9]{0,15}$/
const isNumber = (s: string): boolean => NUMBER.test(s) && Number.isSafeInteger(Number(s))

const isRepo = (s: string): boolean => {
  const [owner, repo, ...more] = s.split('/')
  return owner !== undefined && repo !== undefined && more.length === 0 && OWNER.test(owner) && REPO.test(repo) && repo !== '.' && repo !== '..'
}

type Line = { asked: Asked; recorded: string | null; json: boolean }

const OPTIONS = {
  project: { type: 'string' }, change: { type: 'string' }, revision: { type: 'string' }, run: { type: 'string' }, attempt: { type: 'string' }, job: { type: 'string' },
  recorded: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' },
} as const

/** The command line, 'help', or why it is refused. */
export function lineOf(argv: string[]): Line | 'help' | { refused: string } {
  let got
  try {
    got = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, tokens: true })
  } catch (e) {
    return { refused: message(e) }
  }
  const { values: v, positionals, tokens } = got
  if (v.help === true) return 'help'
  const names = tokens.flatMap((t) => (t.kind === 'option' ? [t.name] : []))
  const twice = names.find((n, i) => names.indexOf(n) !== i)
  if (twice !== undefined) return { refused: `--${twice} was given twice` }
  const [repo] = positionals
  if (repo === undefined || positionals.length !== 1) return { refused: `usage: ${USAGE}` }
  if (!isRepo(repo)) return { refused: `not a repository, as owner/repo: ${JSON.stringify(repo)}` }
  for (const k of ['project', 'change', 'revision'] as const) if (v[k] === undefined) return { refused: `--${k} is needed` }
  const { project = '', change = '', revision = '', run = null, attempt = null, job = null } = v
  if (!isId(project)) return { refused: `not a project id: ${JSON.stringify(project)}` }
  if (!isId(change)) return { refused: `not a change id: ${JSON.stringify(change)}` }
  if (!isRevision(revision)) return { refused: `not the full id of a commit, in small letters: ${JSON.stringify(revision)}. A branch or a short id can mean another commit tomorrow` }
  for (const [k, n] of Object.entries({ run, attempt, job })) if (n !== null && !isNumber(n)) return { refused: `--${k} takes a number, not ${JSON.stringify(n)}` }
  if (run === null && attempt !== null) return { refused: '--attempt is of a run: give --run too' }
  if (run === null && job !== null) return { refused: '--job is of a run: give --run too' }
  return { asked: { repo, project, change, revision, run, attempt: attempt === null ? null : Number(attempt), job }, recorded: v.recorded ?? null, json: v.json === true }
}

function recordingIn(file: string, now: number): Recording | string {
  try {
    return recordingOf(fs.readFileSync(file, 'utf8'), now)
  } catch (e) {
    return message(e)
  }
}

/** Runs `evidence` with what comes after its name. Returns the exit code. */
export function evidence(io: Io, argv: string[]): number {
  const refuse = (text: string): number => {
    io.err(`${text}\n`)
    return 2
  }
  const line = lineOf(argv)
  if (line === 'help') {
    io.out(`${USAGE}\n`)
    return 0
  }
  if ('refused' in line) return refuse(line.refused)
  const now = io.now()
  let source = { gh: io.env.gh, at: now, recorded: false }
  if (line.recorded !== null) {
    const r = recordingIn(path.resolve(io.cwd, line.recorded), now)
    if (typeof r === 'string') return refuse(`the recording ${line.recorded} could not be read: ${r}`)
    source = { gh: recorded(r), at: r.begun, recorded: true }
  }
  const read = readEvidence(line.asked, source.gh, { cwd: io.cwd, at: source.at, recorded: source.recorded })
  io.out(line.json ? `${JSON.stringify(read, null, 2)}\n` : evidenceText(read))
  return 0
}
