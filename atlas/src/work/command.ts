// `atlas work <program>`: reads the sources and prints the view. Everything outside the process
// is passed in, as the conductor's `run` takes it, so a test calls it with stand-ins. It writes
// nothing, and the one process it can start is `gh pr list`, through the runner it is given.

import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { doneName, rulings, saidDone } from '../../../conductor/src/facts.ts'
import { known, message, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { PROGRAM_KIND, Usage, findProgram, gather } from '../../../conductor/src/main.ts'
import type { Env as ConductorEnv } from '../../../conductor/src/main.ts'
import { parseProgram } from '../../../conductor/src/program.ts'
import type { Program } from '../../../conductor/src/program.ts'
import { runsFor, sameFolder } from '../../../conductor/src/runs.ts'
import { coverOf, defaultOf, tipOf } from '../../../conductor/src/tip.ts'
import type { Parsed } from '../../../records/src/main.ts'
import { get, history, list } from '../../../records/src/records.ts'
import { ASSIGNMENT_KIND, statementOf } from './assignments.ts'
import type { Statement } from './assignments.ts'
import { splitText } from './programs.ts'
import { readRecords } from './readonly.ts'
import { workText } from './text.ts'
import { viewOf } from './view.ts'
import type { Input, View } from './view.ts'

// usual: the records file that a command in a terminal finds when it is given none.
export type Env = Pick<ConductorEnv, 'records' | 'data' | 'gh' | 'alive'> & { usual: string }
export type Io = { cwd: string; now: () => number; out: (text: string) => void; err: (text: string) => void; env: Env }

// The names of the steps of every other program kept in the project: an assignment under one is that
// program's. A program that cannot be read has no steps to name.
function otherSteps(db: DatabaseSync, project: string, name: string): Set<string> {
  const others = list(db, { project, kind: PROGRAM_KIND }).filter((l) => l.name !== name)
  const heads = others.flatMap((l) => {
    const got = get(db, { project, kind: PROGRAM_KIND, name: l.name })
    return got?.form === 'versioned' ? got.heads.filter((h) => h.how !== 'drop') : []
  })
  return new Set(heads.flatMap((h) => {
    const p = parseProgram(h.body)
    return p.ok ? p.program.steps.map((s) => doneName(p.program, s.id)) : []
  }))
}

// Every statement that is this program's or may be. In its own project that is every name but the
// steps of another program kept there: a name with a slip in it is no step's, and may be about any. In
// another project it is what is filed under this program's name, unless a program of that name is
// kept there too. What was dropped is read as well: a name that was put once takes no entry again.
function statementsIn(db: DatabaseSync, project: string, program: Program): Known<Statement[]> {
  try {
    const keep = new Set(list(db, { kind: PROGRAM_KIND }).filter((l) => l.name === program.name).map((l) => l.project))
    const others = otherSteps(db, project, program.name)
    const ours = (l: { project: string; name: string }): boolean => (l.project === project ? !others.has(l.name) : l.name.startsWith(doneName(program, '')) && !keep.has(l.project))
    return known(list(db, { kind: ASSIGNMENT_KIND, all: true }).filter(ours).flatMap((l) => history(db, { project: l.project, kind: ASSIGNMENT_KIND, name: l.name }).map((r) => statementOf(r, l.dropped))))
  } catch (e) {
    return notKnown(`the assignment records could not be read: ${message(e)}`)
  }
}

type Kept = Pick<Input, 'project' | 'program' | 'version' | 'problem' | 'statements'> & Pick<Input['facts'], 'rulings' | 'done'>

// All that is wanted of the records file, in one short read, or the refusal.
function keptIn(file: string, name: string, only: string | undefined): Kept | string {
  const got = readRecords(file, (db): Kept | string => {
    try {
      const { project, program, id } = findProgram(db, name, only)
      const kept = get(db, { project, kind: PROGRAM_KIND, name })
      const split = kept?.form === 'versioned' && kept.split
      return { project, program, version: id, problem: split ? splitText(name) : null, statements: statementsIn(db, project, program), rulings: rulings(known(db), project), done: saidDone(known(db), project, program) }
    } catch (e) {
      if (e instanceof Usage) return e.message
      throw e
    }
  })
  return got.known ? got.value : got.why
}

/** The view of one program, or why there is none. */
export function readWork(name: string, only: string | undefined, env: Env, now: () => number): View | string {
  const first = keptIn(env.records, name, only)
  if (typeof first === 'string') return first
  const { program, project } = first
  const runs = now()
  let pulls = runs
  const gh: Env['gh'] = (args, cwd, ms) => {
    pulls = now()
    return env.gh(args, cwd, ms)
  }
  // The records are closed by now: gather is given none, and what was read of them takes its place.
  // The branches that statements name are asked for with it, so that one bound holds for all that is asked.
  const branches = (first.statements.known ? first.statements.value : []).flatMap((s) => ('branch' in s.said && s.said.branch !== null ? [s.said.branch] : []))
  const facts = gather(program, project, notKnown('read apart'), { data: env.data, gh, alive: env.alive, now }, branches)

  // gh takes seconds, and somebody may take the work in them: what is decided on is read after it.
  const records = now()
  const again = keptIn(env.records, name, project)
  const late = typeof again === 'string' ? { ...first, statements: notKnown(again) } : again
  const changed = JSON.stringify(late.program) !== JSON.stringify(program) ? `program ${name} was changed while it was read: read it again` : null
  return viewOf({
    project,
    program,
    version: late.version,
    problem: changed ?? late.problem,
    // The server names its file always and is told another data folder by its environment, so the two are compared.
    ...(path.relative(env.usual, env.records) === '' ? {} : { db: env.records }),
    facts: { ...facts, rulings: late.rulings, done: late.done },
    statements: late.statements,
    read: { records, runs, pulls },
    at: now(),
    runsIn: (folder) => runsFor(folder, { data: env.data, isAlive: env.alive }),
    sameFolder,
    tipOf: (branch) => tipOf(program.repo, branch),
    into: defaultOf(program.repo),
    coverOf: (branch, a) => coverOf(program.repo, branch, program.base, a),
  })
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
