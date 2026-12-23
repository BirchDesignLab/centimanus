// `atlas work <program>`: reads each source once and prints the view. Everything outside the process
// is passed in, as the conductor's `run` takes it, so a test calls it with stand-ins. It writes
// nothing, and the one process it can start is `gh pr list`, through the runner it is given.

import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { rulings, saidDone } from '../../../conductor/src/facts.ts'
import { known, message, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { PROGRAM_KIND, Usage, findProgram, gather } from '../../../conductor/src/main.ts'
import type { Env as ConductorEnv } from '../../../conductor/src/main.ts'
import type { Parsed } from '../../../records/src/main.ts'
import { get, history, list } from '../../../records/src/records.ts'
import { ASSIGNMENT_KIND, statementOf } from './assignments.ts'
import type { Statement } from './assignments.ts'
import { readRecords } from './readonly.ts'
import { workText } from './text.ts'
import { viewOf } from './view.ts'
import type { Input, View } from './view.ts'

export type Env = Pick<ConductorEnv, 'records' | 'data' | 'gh' | 'alive'>
export type Io = { cwd: string; now: () => number; out: (text: string) => void; err: (text: string) => void; env: Env }

// Every statement of the project, whichever program it names. A name written with put is read too, as
// statements that cannot be read, unless it was dropped: `list` leaves those out.
function statementsIn(db: DatabaseSync, project: string): Known<Statement[]> {
  try {
    return known(list(db, { project, kind: ASSIGNMENT_KIND }).flatMap((l) => history(db, { project, kind: ASSIGNMENT_KIND, name: l.name }).map(statementOf)))
  } catch (e) {
    return notKnown(`the assignment records of ${project} could not be read: ${message(e)}`)
  }
}

type Kept = Pick<Input, 'project' | 'program' | 'split' | 'statements'> & Pick<Input['facts'], 'rulings' | 'done'>

// All that is wanted of the records file, in one short read, or the refusal.
function keptIn(file: string, name: string, only: string | undefined): Kept | string {
  const got = readRecords(file, (db): Kept | string => {
    try {
      const { project, program } = findProgram(db, name, only)
      const kept = get(db, { project, kind: PROGRAM_KIND, name })
      return { project, program, split: kept?.form === 'versioned' && kept.split, statements: statementsIn(db, project), rulings: rulings(known(db), project), done: saidDone(known(db), project, program) }
    } catch (e) {
      if (e instanceof Usage) return e.message
      throw e
    }
  })
  return got.known ? got.value : got.why
}

/** The view of one program, or why there is none. */
export function readWork(name: string, only: string | undefined, env: Env, now: () => number): View | string {
  const records = now()
  const kept = keptIn(env.records, name, only)
  if (typeof kept === 'string') return kept
  const runs = now()
  let pulls = runs
  const gh: Env['gh'] = (args, cwd) => {
    pulls = now()
    return env.gh(args, cwd)
  }
  // The records are closed by now: gather is given none, and what was read of them takes its place.
  const facts = { ...gather(kept.program, kept.project, notKnown('read before'), { data: env.data, gh, alive: env.alive }), rulings: kept.rulings, done: kept.done }
  return viewOf({ project: kept.project, program: kept.program, split: kept.split, facts, statements: kept.statements, read: { records, runs, pulls }, at: now() })
}

/** Runs `work`. Returns the exit code: 0 it was read, 2 refused, wrong usage, or no program could be read. */
export function work(io: Io, p: Parsed): number {
  const [name] = p.pos
  if (name === undefined || p.pos.length !== 1) {
    io.err('usage: atlas work <program> [--project <p>] [--db <file>] [--json]\n')
    return 2
  }
  const env = p.value.db === undefined ? io.env : { ...io.env, records: path.resolve(io.cwd, p.value.db) }
  const view = readWork(name, p.value.project, env, io.now)
  if (typeof view === 'string') {
    io.err(`${view}\n`)
    return 2
  }
  io.out(p.flag.has('json') ? `${JSON.stringify(view, null, 2)}\n` : workText(view))
  return 0
}
