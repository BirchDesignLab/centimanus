// `conduct add`: a brief file becomes a session step at the end of a program. It keeps the words
// (a record of kind `brief`, named `<program>/<step>`), then writes the program over the version it
// read. It starts nothing, asks gh nothing and pays for nothing: the engine command it prints is
// for the developer or a session to run. Every write goes through the records' own `put`.
//
// The step is held to parseProgram with the rest of the program, and what goes into the printed
// command must have a form both shells read (shellForm in main.ts). Every problem is said at once, and
// then nothing is written.

import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { open } from '../../records/src/db.ts'
import { cleanName, put } from '../../records/src/records.ts'
import type { Row, Written } from '../../records/src/records.ts'
import { projectOf } from '../../records/src/where.ts'
import { breaks, findFlags, headsOf, keptIn, metaOf, newProgram, numberOr, readArgs, readWords, reading, splitRefusal, stepWordProblems, unfit } from './make.ts'
import type { Args, Options } from './make.ts'
import { PROGRAM_KIND, commandFor, projectFor, quote, stepFolder } from './main.ts'
import type { Io } from './main.ts'
import { ENGINE_OPTIONS, parseProgram } from './program.ts'
import type { Program, Step } from './program.ts'

export const BRIEF_KIND = 'brief'

export const ADD_USAGE = `usage: conduct add <program> <brief file> --id <step> --branch <branch>
                  [--needs merged:A,done:B,ruled:x] [--what <text>] [--on claude|codex] [--cap <n>]
                  [${ENGINE_OPTIONS.filter((o) => o.kinds.includes('session')).map((o) => (o.shape === 'flag' ? o.flag : `${o.flag} <v>`)).join('] [')}]
                  [--new --repo <dir> [--base <branch>] [--at-once <n>]] [--project <p>] [--who <text>] [--db <file>] [--show]`

// ---------- the arguments ----------

const OWN_VALUES = ['id', 'branch', 'needs', 'what', 'on', 'cap', 'repo', 'base', 'at-once', 'project', 'who', 'db']
const OWN_FLAGS = ['new', 'show', 'help']
const ONLY_NEW = ['repo', 'base', 'at-once']

// Every engine option is known here, a wave's too, so that one can be refused by name.
function read(argv: string[]): Args | string {
  const options: Options = {}
  for (const k of OWN_VALUES) options[k] = { type: 'string' }
  for (const k of OWN_FLAGS) options[k] = { type: 'boolean' }
  for (const o of ENGINE_OPTIONS) options[o.flag.slice(2)] = { type: o.shape === 'flag' ? 'boolean' : 'string' }
  return readArgs(argv, options)
}

// The step as it is written into the program, keys in the order a person reads them.
function stepOf(a: Args, brief: string): Record<string, unknown> {
  const step: Record<string, unknown> = {}
  const set = (key: string, v: unknown): void => {
    if (v !== undefined) step[key] = v
  }
  set('id', a.value.get('id'))
  step.kind = 'session'
  set('what', a.value.get('what'))
  set('branch', a.value.get('branch'))
  step.brief = brief
  set('on', a.value.get('on'))
  const cap = a.value.get('cap')
  if (cap !== undefined) step.cap = numberOr(cap)
  set('needs', a.value.get('needs')?.split(','))
  for (const o of ENGINE_OPTIONS) {
    if (!o.kinds.includes('session')) continue
    const name = o.flag.slice(2)
    const v = a.value.get(name)
    if (a.flag.has(name)) step[o.key] = true
    else if (v !== undefined) step[o.key] = o.shape === 'minutes' ? numberOr(v) : v
  }
  return step
}

// ---------- the program that is there ----------

// The program as kept: the project it is in (the one asked for when there is none), and its current
// versions. A new one is looked for in the one project it would be made in.
type Kept = { project: string | undefined; heads: Row[] }

function findKept(db: DatabaseSync, name: string, project: string | undefined, isNew: boolean): Kept | { why: string } {
  let at = project
  if (!isNew) {
    const found = keptIn(db, name).filter((p) => project === undefined || p === project)
    if (found.length > 1) return { why: `a program ${name} is kept in ${found.join(' and ')}: say which with --project` }
    at = found[0]
  }
  return { project: at, heads: at === undefined ? [] : headsOf(db, at, PROGRAM_KIND, name) }
}

// ---------- the whole new program ----------

type Plan = {
  name: string
  project: string
  program: Program
  step: Step
  // The step's own object, as it goes into the program.
  raw: Record<string, unknown>
  body: string
  brief: string
  // The versions the program is written over: none for one that was never there.
  over: number[]
}

// The problems of the words that go into the command, whatever else is wrong.
function commandProblems(a: Args, name: string, brief: string, repo: unknown): string[] {
  const options: [string, string][] = []
  for (const o of ENGINE_OPTIONS) {
    const v = o.shape === 'text' && o.kinds.includes('session') ? a.value.get(o.flag.slice(2)) : undefined
    if (v !== undefined) options.push([o.flag, v])
  }
  const words = stepWordProblems({ brief, branch: a.value.get('branch'), branchLabel: '--branch', options, needs: a.value.get('needs')?.split(',') ?? [], repo })
  return [...(breaks(name) ? [unfit('the program name', name)] : []), ...words]
}

// Reads the brief and the program and makes the whole new program, or says every problem.
function plan(a: Args, name: string, given: string, records: string, cwd: string): Plan | string[] {
  const problems: string[] = []
  const isNew = a.flag.has('new')
  for (const o of ENGINE_OPTIONS) {
    const flag = o.flag.slice(2)
    if (!o.kinds.includes('session') && (a.value.has(flag) || a.flag.has(flag))) problems.push(`${o.flag} is not taken by a session step`)
  }
  if (!isNew) for (const k of ONLY_NEW) if (a.value.has(k)) problems.push(`--${k} goes with --new: a program that is kept has its own`)

  const file = path.resolve(cwd, given)
  const brief = file.replace(/\\/g, '/')
  const words = readWords(file, given)
  if (!words.ok) problems.push(words.why)

  const asked = a.value.get('project')
  const repo = a.value.get('repo')
  const looked = asked ?? (isNew && repo !== undefined ? projectFor({ repo: path.resolve(cwd, repo) } as Program) : undefined)
  const kept = reading<Kept | { why: string }>(records, { project: looked, heads: [] }, (db) => findKept(db, name, looked, isNew))
  if ('why' in kept) return [...problems, kept.why]
  if (kept.heads.length > 1) return [...problems, splitRefusal(name, kept.project as string, kept.heads)]
  const live = kept.heads.find((h) => h.how !== 'drop')

  let raw: Record<string, unknown>
  if (isNew) {
    if (live) return [...problems, `a program ${name} is kept in ${kept.project} already: leave --new out to add a step to it`]
    raw = newProgram(a, name, cwd, problems, '--new needs --repo <dir>: the repository the program drives')
  } else {
    if (!live) return [...problems, `no program ${name}${asked === undefined ? '' : ` in ${asked}`}. Make it with this as its first step: conduct add ... --new --repo <dir>`]
    const was = parseProgram(live.body)
    if (!was.ok) return [...problems, `program ${name} in ${kept.project} does not pass its check:`, ...was.problems.map((p) => `  ${p.where}: ${p.message}`)]
    raw = JSON.parse(live.body) as Record<string, unknown>
  }

  const step = stepOf(a, brief)
  const body = `${JSON.stringify({ ...raw, steps: [...(raw.steps as unknown[]), step] }, null, 2)}\n`
  const parsed = parseProgram(body)
  if (!parsed.ok) problems.push(...parsed.problems.map((p) => `${p.where}: ${p.message}`))
  problems.push(...commandProblems(a, name, brief, raw.repo))
  const id = a.value.get('id')
  const record = id === undefined ? undefined : cleanName(`${name}/${id}`)
  if (record && !record.ok) problems.push(`the brief cannot be kept as ${name}/${id}: ${record.refused}`)

  if (problems.length > 0 || !words.ok || !parsed.ok) return problems
  const program = parsed.program
  return {
    name,
    project: kept.project ?? projectFor(program),
    program,
    step: program.steps[program.steps.length - 1] as Step,
    raw: step,
    body,
    brief: words.text,
    over: kept.heads.map((h) => h.id),
  }
}

// ---------- the writes ----------

// The brief first, then the program. Returns the exit code; 2 says that the program was not changed.
function write(p: Plan, a: Args, records: string, io: Io): 0 | 2 | 3 {
  fs.mkdirSync(path.dirname(records), { recursive: true })
  const db = open(records)
  try {
    const at = { project: p.project, root: projectOf(p.program.repo)?.root ?? null }
    const record = `${p.name}/${p.step.id}`
    const meta = metaOf(a, io.cwd)
    const before = headsOf(db, p.project, BRIEF_KIND, record).map((h) => h.id)
    const kept = put(db, { ...at, kind: BRIEF_KIND, name: record, body: p.brief, ...(before.length > 0 ? { over: before } : {}), meta, now: io.now() })
    if (!kept.ok) {
      io.err(`${kept.refused}\nNothing was written: the program was not changed.\n`)
      return 2
    }
    io.out(`brief ${record}: version ${kept.id} (project ${p.project})\n`)

    const unchanged = `The brief was kept as brief ${record} (version ${kept.id}). The program was not changed`
    let wrote: Written
    try {
      wrote = put(db, { ...at, kind: PROGRAM_KIND, name: p.name, body: p.body, ...(p.over.length > 0 ? { over: p.over } : {}), meta, now: io.now() })
    } catch (e) {
      // The file was held by another writer for too long, or the disk said no.
      io.err(`${unchanged}: ${e instanceof Error ? e.message : String(e)}\n`)
      return 2
    }
    if (!wrote.ok) {
      io.err(`${unchanged}: ${wrote.refused}\n`)
      return 2
    }
    io.out(`program ${p.name}: version ${wrote.id} (project ${p.project})\n`)
    const split = [[`brief ${record}`, kept.split], [`program ${p.name}`, wrote.split]] as const
    for (const [what, ids] of split) if (ids) io.err(`${what} is now split: two writers wrote over the same version. Current versions: ${ids.join(', ')}.\n`)
    return kept.split || wrote.split ? 3 : 0
  } finally {
    db.close()
  }
}

// ---------- what is said ----------

// The step, the command it takes, what is to be made first, and where to look next.
function say(p: Plan, a: Args, records: string, io: Io): void {
  io.out(`\nstep ${p.step.id}, as it stands in the program\n${JSON.stringify(p.raw, null, 2).replace(/^/gm, '  ')}\n`)
  io.out(`\nto run it\n  ${commandFor(p.step, p.program)}\n`)
  const gaps = [p.step.on === undefined ? '--on' : '', p.step.cap === undefined ? '--cap' : ''].filter((x) => x !== '')
  if (gaps.length > 0) io.out(`  the command has a gap to fill in: ${gaps.join(', ')}\n`)
  const folder = stepFolder(p.step, p.program)
  if (!io.env.exists(folder)) io.out(`  first: make the worktree ${folder} on branch ${p.step.branch}\n`)
  io.out(`\nwhere it stands\n  npm run conduct -- status ${quote(p.name, 'the program name')}${findFlags(a, p.name, p.project, records)}\n`)
}

/** Runs `conduct add`. Returns the exit code: 0 done, 2 refused or wrong usage, 3 landed and split. */
export function add(argv: string[], io: Io): number {
  const wrong = (why: string): number => {
    io.err(`${why}\n${ADD_USAGE}\n`)
    return 2
  }
  const a = read(argv)
  if (typeof a === 'string') return wrong(a)
  if (a.flag.has('help')) {
    io.out(`${ADD_USAGE}\n`)
    return 0
  }
  const [name, file] = a.pos
  if (a.pos.length !== 2 || !name || !file) return wrong('add takes a program and a brief file')
  const db = a.value.get('db')
  const records = db === undefined ? io.env.records : path.resolve(io.cwd, db)

  const got = plan(a, name, file, records, io.cwd)
  if (Array.isArray(got)) {
    io.err(`not added, nothing was written:\n${got.map((g) => `  ${g}`).join('\n')}\n`)
    return 2
  }
  if (a.flag.has('show')) {
    io.out(`--show: nothing was written. This is what would be added to program ${got.name} (project ${got.project}).\n`)
    say(got, a, records, io)
    return 0
  }
  const code = write(got, a, records, io)
  if (code !== 2) say(got, a, records, io)
  return code
}
