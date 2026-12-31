// `atlas programs`: every current program in the records. It reads the records file by readonly.ts
// and nothing else: no process is started. One that cannot be read, or is in two current versions, is
// listed all the same and says so: a program left out would read as one that is not there.

import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { PROGRAM_KIND } from '../../../conductor/src/main.ts'
import { parseProgram } from '../../../conductor/src/program.ts'
import type { Parsed } from '../../../records/src/main.ts'
import { get, list } from '../../../records/src/records.ts'
import type { Io } from './command.ts'
import { readRecords } from './readonly.ts'

// `repo` and `steps` are null when the program cannot be read. `written`: when its current version was.
export type ProgramRow = { project: string; name: string; repo: string | null; steps: number | null; written: number; trouble: { is: 'unreadable' | 'split'; why: string } | null }
export type Programs = { at: number; programs: ProgramRow[] }

export const splitText = (name: string): string => `program ${name} has more than one current version, and one of them was read: put the right one again with conduct put`

/** The row of one program. `body` is the version that would be read, or null where there is none. */
export function rowOf(o: { project: string; name: string; written: number; body: string | null; split: boolean }): ProgramRow {
  const { project, name, written } = o
  const unreadable = (why: string): ProgramRow => ({ project, name, repo: null, steps: null, written, trouble: { is: 'unreadable', why } })
  if (o.body === null) return unreadable(`program ${name} in ${project} was written with add, so it has no current version: give it another name and write it with conduct put`)
  const parsed = parseProgram(o.body)
  if (!parsed.ok) return unreadable(`program ${name} in ${project} does not pass its check: ${parsed.problems.map((p) => `${p.where}: ${p.message}`).join('; ')}`)
  return { project, name, repo: parsed.program.repo, steps: parsed.program.steps.length, written, trouble: o.split ? { is: 'split', why: splitText(name) } : null }
}

function rowsIn(db: DatabaseSync, only: string | undefined): ProgramRow[] {
  return list(db, { kind: PROGRAM_KIND, ...(only === undefined ? {} : { project: only }) }).map((l) => {
    const got = get(db, { project: l.project, kind: PROGRAM_KIND, name: l.name })
    // The version findProgram reads: the newest that is no drop.
    const head = got?.form === 'versioned' ? got.heads.find((h) => h.how !== 'drop') : undefined
    return rowOf({ project: l.project, name: l.name, written: head?.at ?? l.at, body: head?.body ?? null, split: l.split })
  })
}

/** The programs, or why they are not known. A file that is not there is not known, never an empty list. */
export function readPrograms(file: string, only: string | undefined, now: () => number): Programs | string {
  const at = now()
  const got = readRecords(file, (db) => rowsIn(db, only))
  return got.known ? { at, programs: got.value } : got.why
}

const when = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z')

function programsText({ programs }: Programs): string {
  if (programs.length === 0) return 'no program is kept in the records. Write one with: conduct put <file>\n'
  const line = (p: ProgramRow): string => [p.name, `project ${p.project}`, ...(p.steps === null ? [] : [`${p.steps} step${p.steps === 1 ? '' : 's'}`]), `written ${when(p.written)}`, ...(p.repo === null ? [] : [p.repo]), ...(p.trouble === null ? [] : [`${p.trouble.is}: ${p.trouble.why.replace(/\s+/g, ' ')}`])].join('  ')
  return `${programs.map(line).join('\n')}\n`
}

/** Runs `programs`. Returns the exit code: 0 they were read, 2 refused, wrong usage, or the records are not known. */
export function programs(io: Io, p: Parsed): number {
  if (p.pos.length !== 0) {
    io.err('usage: atlas programs [--project <p>] [--db <file>] [--json]\n')
    return 2
  }
  const file = p.value.db === undefined ? io.env.records : path.resolve(io.cwd, p.value.db)
  const got = readPrograms(file, p.value.project, io.now)
  if (typeof got === 'string') {
    io.err(`${got}\n`)
    return 2
  }
  io.out(p.flag.has('json') ? `${JSON.stringify(got, null, 2)}\n` : programsText(got))
  return 0
}
