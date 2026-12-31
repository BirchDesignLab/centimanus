// `conduct plan`: the table under the heading Steps in an approved plan becomes the program in the
// records (planfile.ts reads it). It keeps the plan's words (a record of kind `plan`, named after
// the program), then writes the program over the version it read. A program that is there is not made
// anew, and no step of it is ever dropped. It starts nothing, asks nobody and pays for nothing.
// Every write goes through the records' own `put`.
//
// The whole new program is held to parseProgram, and what goes into a printed command to the checks
// `add` has (make.ts). Every problem is said at once, with its line in the plan, and then nothing is
// written.

import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { open } from '../../records/src/db.ts'
import { put } from '../../records/src/records.ts'
import type { Written } from '../../records/src/records.ts'
import { projectOf } from '../../records/src/where.ts'
import { PROGRAM_NAME, breaks, findFlags, fullFolder, headsOf, keptIn, metaOf, newProgram, numberOr, placeProblems, readArgs, readWords, reading, splitRefusal, stepWordProblems, unfit } from './make.ts'
import type { Args, Options } from './make.ts'
import { PROGRAM_KIND, oneLine, projectFor, quote } from './main.ts'
import type { Io } from './main.ts'
import { draftSteps, fenceFaults, planTasks, rowSteps, stepsTable, taskFaults } from './planfile.ts'
import type { Fault, Task, Written as Row } from './planfile.ts'
import { ENGINE_OPTIONS, parseProgram } from './program.ts'
import type { Problem, Program, StepKind } from './program.ts'

export const PLAN_KIND = 'plan'

export const PLAN_USAGE = `usage: conduct plan <program> <plan.md> [--repo <dir>] [--base <branch>] [--at-once <n>]
                   [--project <p>] [--who <text>] [--db <file>] [--show | --draft]`

const OWN_VALUES = ['repo', 'base', 'at-once', 'project', 'who', 'db']
const OWN_FLAGS = ['show', 'draft', 'help']

type Obj = Record<string, unknown>

// ---------- the program that is there ----------

type Kept = { project: string | undefined; heads: ReturnType<typeof headsOf> }

// The project the program is in, or would be made in. A program kept elsewhere than the repository
// --repo is in may be that one moved, or another of the name: that is the person's to say.
function findKept(db: DatabaseSync, name: string, asked: string | undefined, mine: string | undefined): Kept | { why: string } {
  let at = asked
  if (at === undefined) {
    const found = keptIn(db, name)
    if (mine !== undefined && found.length > 0 && !found.includes(mine)) return { why: `a program ${name} is kept in ${found.join(' and ')}, and --repo is in ${mine}: say which with --project (the one it is kept in changes that one, ${mine} makes a new one)` }
    if (mine === undefined && found.length > 1) return { why: `a program ${name} is kept in ${found.join(' and ')}: say which with --project` }
    at = mine ?? found[0]
  }
  return { project: at, heads: at === undefined ? [] : headsOf(db, at, PROGRAM_KIND, name) }
}

// ---------- the whole new program ----------

type Made = {
  name: string
  project: string
  program: Program
  // The program as it was, when there was one.
  was: Obj | undefined
  next: Obj
  // The steps the plan's rows say, and the kept ones no row names.
  rows: Row[]
  kept: Obj[]
  tasks: Task[]
  words: string
  // The versions the program is written over: none for one that was never there.
  over: number[]
}

// The path from the repository when the plan is inside it, else the full one.
function planPath(file: string, repo: string): string {
  const from = path.relative(repo, file)
  const inside = from !== '' && from !== '..' && !from.startsWith(`..${path.sep}`) && !path.isAbsolute(from)
  return (inside ? from : file).replace(/\\/g, '/')
}

// A session's Brief is read from the repository and written as its full path, as `add` writes it:
// the printed command may be run from any folder.
function readBriefs(rows: Row[], repo: string, faults: Fault[]): void {
  for (const { line, raw } of rows) {
    if (raw.kind !== 'session' || typeof raw.brief !== 'string') continue
    const full = path.resolve(repo, raw.brief)
    const words = readWords(full, raw.brief)
    if (!words.ok) faults.push({ line, text: words.why })
    raw.brief = full.replace(/\\/g, '/')
  }
}

function commandFaults(rows: Row[], repo: unknown): Fault[] {
  return rows.flatMap(({ line, raw }) => {
    const options: [string, string][] = []
    for (const o of ENGINE_OPTIONS) {
      const v = raw[o.key]
      if (o.shape === 'text' && (o.kinds as readonly unknown[]).includes(raw.kind) && typeof v === 'string') options.push([o.key, v])
    }
    const words = stepWordProblems({ brief: raw.kind === 'session' && typeof raw.brief === 'string' ? raw.brief : undefined, branch: typeof raw.branch === 'string' ? raw.branch : undefined, branchLabel: 'the branch', options, needs: Array.isArray(raw.needs) ? (raw.needs as string[]) : [], repo })
    return words.map((text) => ({ line, text }))
  })
}

// parseProgram says where in the program; a person looks in the plan.
function inThePlan(problem: Problem, rows: Row[], steps: Obj[]): Fault {
  const at = /^steps\[(\d+)\]/.exec(problem.where)
  if (at) {
    const i = Number(at[1])
    const row = rows[i]
    return row ? { line: row.line, text: problem.message } : { line: null, text: `kept step ${String(steps[i]?.id)}: ${problem.message}` }
  }
  if (problem.steps) {
    const lines = rows.filter((r) => problem.steps?.includes(r.raw.id as string)).map((r) => r.line)
    return { line: lines[0] ?? null, text: lines.length > 1 ? `${problem.message} (lines ${lines.join(', ')})` : problem.message }
  }
  return { line: null, text: `${problem.where}: ${problem.message}` }
}

const said = (faults: Fault[]): string[] => [...faults].sort((a, b) => (a.line ?? 0) - (b.line ?? 0)).map((f) => (f.line === null ? f.text : `line ${f.line}: ${f.text}`))

// Reads the plan and the program and makes the whole new program, or says every problem.
function make(a: Args, name: string, given: string, records: string, cwd: string): Made | string[] {
  const faults: Fault[] = []
  const plain: string[] = []
  const wrong = (text: string): void => void faults.push({ line: null, text })
  const stop = (): string[] => [...plain, ...said(faults)]

  const file = path.resolve(cwd, given)
  const words = readWords(file, given)
  if (!words.ok) return [words.why]
  const table = stepsTable(words.text)
  faults.push(...table.faults)

  const repo = a.value.get('repo')
  const there = repo !== undefined && fs.statSync(path.resolve(cwd, repo), { throwIfNoEntry: false })?.isDirectory()
  const mine = there ? projectFor({ repo: path.resolve(cwd, repo) } as Program) : undefined
  const asked = a.value.get('project')
  const kept = reading<Kept | { why: string }>(records, { project: asked ?? mine, heads: [] }, (db) => findKept(db, name, asked, mine))
  if ('why' in kept) {
    wrong(kept.why)
    return stop()
  }
  if (kept.heads.length > 1) {
    plain.push(splitRefusal(name, kept.project as string, kept.heads))
    return stop()
  }
  const live = kept.heads.find((h) => h.how !== 'drop')

  let was: Obj | undefined
  let base: Obj
  const places: string[] = []
  if (live) {
    const parsed = parseProgram(live.body)
    if (!parsed.ok) {
      wrong(`program ${name} in ${kept.project} does not pass its check:`)
      for (const p of parsed.problems) wrong(`  ${p.where}: ${p.message}`)
      return stop()
    }
    was = JSON.parse(live.body) as Obj
    if (breaks(name)) places.push(unfit('the program name', name))
    const newBase = a.value.get('base')
    const atOnce = a.value.get('at-once')
    places.push(...placeProblems(repo, newBase, cwd))
    base = { ...was, ...(repo === undefined ? {} : { repo: fullFolder(repo, cwd) }), ...(newBase === undefined ? {} : { base: newBase }), ...(atOnce === undefined ? {} : { atOnce: numberOr(atOnce) }) }
  } else {
    base = newProgram(a, name, cwd, places, 'a new program needs --repo <dir>: the repository the program drives')
  }
  for (const text of places) wrong(text)

  const repoFull = path.resolve(cwd, String(base.repo))
  const known = base.repo !== ''
  const next: Obj = {
    version: 1,
    name,
    repo: base.repo,
    base: base.base,
    plan: known ? planPath(file, repoFull) : given,
    ...(base.atOnce === undefined ? {} : { atOnce: base.atOnce }),
  }

  const before = (was?.steps ?? []) as Obj[]
  const named = new Set(table.rows.map((r) => r.cells.step))
  const unnamed = before.filter((s) => !named.has(s.id as string))
  const { steps: rows, faults: rowFaults } = rowSteps(table, unnamed as { id: string; kind: StepKind }[])
  faults.push(...rowFaults)
  const tasks = planTasks(words.text)
  faults.push(...taskFaults(rows, tasks))
  // A table that could not be read at all has said why, and no program is made of it.
  if (rows.length === 0) {
    if (table.faults.length === 0) faults.push({ line: table.at, text: 'the table under Steps has no row: one for each step' })
    return stop()
  }
  if (known) readBriefs(rows, repoFull, faults)
  const steps = [...rows.map((r) => r.raw), ...unnamed]
  next.steps = steps
  const parsed = parseProgram(JSON.stringify(next))
  if (!parsed.ok) {
    // A new program with no --repo, or a bad one, has said so already.
    faults.push(...parsed.problems.filter((p) => !(p.where === 'repo' && places.length > 0)).map((p) => inThePlan(p, rows, steps)))
  }
  faults.push(...commandFaults(rows, known ? base.repo : undefined))
  if (known && steps.some((s) => s.kind === 'wave') && breaks(file.replace(/\\/g, '/'))) wrong(unfit('the plan path', file.replace(/\\/g, '/')))

  if (faults.length > 0 || !parsed.ok) return stop()
  return { name, project: kept.project ?? projectFor(parsed.program), program: parsed.program, was, next, rows, kept: unnamed, tasks, words: words.text, over: kept.heads.map((h) => h.id) }
}

// ---------- what changes ----------

const shown = (v: unknown): string => {
  if (v === undefined || (Array.isArray(v) && v.length === 0)) return '(none)'
  if (Array.isArray(v)) return v.join(', ')
  return typeof v === 'string' && /^\S+$/.test(v) ? v : JSON.stringify(v)
}

const TOP = ['repo', 'base', 'plan', 'atOnce']

// Two values as the program holds them; no needs and an empty list of them are one.
const differs = (a: unknown, b: unknown): boolean => {
  const held = (v: unknown): string => JSON.stringify(Array.isArray(v) && v.length === 0 ? undefined : v) ?? ''
  return held(a) !== held(b)
}

type Changes = { program: boolean; lines: string[]; notes: string[] }

// The one danger of a change: a step that is under way or done. The conductor finds its pull request
// and its runs by its branch, and a you step's word by its name.
function danger(id: string, was: Obj, now: Obj): string | null {
  if (was.kind === 'you' && now.kind === 'you' && differs(was.what, now.what)) return `step ${id}: its what changed: if you said it is done, that still counts`
  const changed = ['kind', 'branch', 'tasks', 'brief'].filter((k) => differs(was[k], now[k]))
  if (changed.length === 0) return null
  const note = `step ${id}: `
  if (was.branch !== undefined && was.branch !== now.branch) return `${note}its branch changed, so what the conductor knows of the old branch ${String(was.branch)} no longer counts for it`
  if (was.branch === undefined) return `${note}its kind changed, so a done said for it no longer counts`
  const what = changed.length === 1 ? changed[0] : `${changed.slice(0, -1).join(', ')} and ${changed[changed.length - 1]}`
  return `${note}its ${what} changed and its branch did not: a pull request or a run on ${String(was.branch)} still counts for it`
}

// What the plan's rows and the kept steps have to say to each other, and the tasks left out.
function notesOf(m: Made): string[] {
  const notes: string[] = []
  const tasksOf = (s: Obj): string[] => (s.kind === 'wave' && typeof s.tasks === 'string' ? s.tasks.split(',') : [])
  const inPlan = new Set(m.tasks.map((t) => t.name))
  for (const s of m.kept) {
    for (const t of tasksOf(s)) {
      const row = m.rows.find((r) => tasksOf(r.raw).includes(t))
      if (row) notes.push(`task ${t} is named by step ${String(row.raw.id)} and by the kept step ${String(s.id)}`)
    }
  }
  if (m.was !== undefined && m.was.plan !== m.next.plan) {
    for (const s of m.kept.filter((k) => k.kind === 'wave')) {
      const gone = tasksOf(s).filter((t) => !inPlan.has(t))
      notes.push(`the kept step ${String(s.id)} is a wave: its tasks are now read from ${String(m.next.plan)}${gone.length > 0 ? `, which has no heading for task ${gone.join(', ')}` : ''}`)
    }
  }
  const taken = new Set([...m.rows.map((r) => r.raw), ...m.kept].flatMap(tasksOf))
  const left = [...new Set(m.tasks.filter((t) => !t.hidden).map((t) => t.name))].filter((t) => !taken.has(t))
  if (left.length > 0) notes.push(`no step names task ${left.join(', ')}`)
  return notes
}

function changesOf(m: Made): Changes {
  const lines: string[] = []
  const notes: string[] = []
  const before = (m.was?.steps ?? []) as Obj[]
  const old = new Map(before.map((s) => [s.id as string, s]))
  if (m.was !== undefined) for (const k of TOP) if (differs(m.was[k], m.next[k])) lines.push(`changed ${k}: ${shown(m.was[k])} -> ${shown(m.next[k])}`)
  const fresh = m.rows.filter((r) => !old.has(r.raw.id as string))
  if (fresh.length > 0) lines.push(`new: ${fresh.map((r) => `${String(r.raw.id)} (${String(r.raw.kind)})`).join(', ')}`)
  for (const { raw } of m.rows) {
    const id = raw.id as string
    const was = old.get(id)
    if (!was) continue
    for (const k of new Set([...Object.keys(was), ...Object.keys(raw)])) if (differs(was[k], raw[k])) lines.push(`changed ${id}: ${k} ${shown(was[k])} -> ${shown(raw[k])}`)
    const at = danger(id, was, raw)
    if (at !== null) notes.push(at)
  }
  const now = (m.next.steps as Obj[]).map((s) => s.id as string).filter((id) => old.has(id))
  const ids = before.map((s) => s.id as string)
  if (ids.join() !== now.join()) lines.push(`changed order: ${ids.join(', ')} -> ${(m.next.steps as Obj[]).map((s) => String(s.id)).join(', ')}`)
  const program = m.was === undefined || lines.length > 0
  if (m.kept.length > 0) lines.push(`kept, no row names them: ${m.kept.map((s) => String(s.id)).join(', ')}`)
  return { program, lines, notes: [...notes, ...notesOf(m)] }
}

const changeText = (c: Changes): string => [...c.lines, ...c.notes.map((n) => `note: ${n}`)].map((l) => `${oneLine(l)}\n`).join('')

// ---------- the writes ----------

// The words first, then the program, each only when it is new. Returns the exit code; 2 says that the
// program was not changed.
function write(m: Made, a: Args, c: Changes, words: { same: boolean; over: number[] }, records: string, io: Io): 0 | 2 | 3 {
  fs.mkdirSync(path.dirname(records), { recursive: true })
  const db = open(records)
  try {
    const at = { project: m.project, root: projectOf(m.program.repo)?.root ?? null }
    const meta = metaOf(a, io.cwd)
    const splits: [string, number[]][] = []
    let unchanged = 'Nothing was written: the program was not changed'
    if (!words.same) {
      const kept = put(db, { ...at, kind: PLAN_KIND, name: m.name, body: m.words, ...(words.over.length > 0 ? { over: words.over } : {}), meta, now: io.now() })
      if (!kept.ok) {
        io.err(`${kept.refused}\n${unchanged}.\n`)
        return 2
      }
      io.out(`${PLAN_KIND} ${m.name}: version ${kept.id} (project ${m.project})\n`)
      if (kept.split) splits.push([`${PLAN_KIND} ${m.name}`, kept.split])
      unchanged = `The plan's words were kept as ${PLAN_KIND} ${m.name} (version ${kept.id}). The program was not changed`
    }
    if (c.program) {
      let wrote: Written
      try {
        wrote = put(db, { ...at, kind: PROGRAM_KIND, name: m.name, body: `${JSON.stringify(m.next, null, 2)}\n`, ...(m.over.length > 0 ? { over: m.over } : {}), meta, now: io.now() })
      } catch (e) {
        // The file was held by another writer for too long, or the disk said no.
        io.err(`${unchanged}: ${e instanceof Error ? e.message : String(e)}\n`)
        return 2
      }
      if (!wrote.ok) {
        io.err(`${unchanged}: ${wrote.refused}\n`)
        return 2
      }
      io.out(`program ${m.name}: version ${wrote.id} (project ${m.project})\n`)
      if (wrote.split) splits.push([`program ${m.name}`, wrote.split])
    }
    io.out('written\n')
    for (const [what, ids] of splits) io.err(`${what} is now split: two writers wrote over the same version. Current versions: ${ids.join(', ')}.\n`)
    return splits.length > 0 ? 3 : 0
  } finally {
    db.close()
  }
}

// The two commands that come next.
function next(m: Made, a: Args, records: string, io: Io): void {
  const after = `${quote(m.name, 'the program name')}${findFlags(a, m.name, m.project, records)}`
  io.out(`\nnext\n  npm run conduct -- status ${after}\n  npm run conduct -- dry ${after}\n`)
}

function keep(m: Made, a: Args, records: string, io: Io): number {
  const heads = reading(records, [], (db) => headsOf(db, m.project, PLAN_KIND, m.name))
  if (!Array.isArray(heads)) {
    io.err(`${heads.why}\n`)
    return 2
  }
  const words = { same: heads.length === 1 && heads[0]?.how === 'put' && heads[0].body === m.words, over: heads.map((h) => h.id) }
  const c = changesOf(m)
  const show = a.flag.has('show')
  if (!c.program && words.same) {
    io.out(`no change: program ${m.name} and the plan's words are as they are kept. Nothing was written.\n${changeText(c)}`)
    if (!show) next(m, a, records, io)
    return 0
  }
  if (show) io.out(`--show: nothing was written. This is what would be written to program ${m.name} (project ${m.project}).\n`)
  const ids = [...words.over].sort((x, y) => x - y)
  const over = ids.length === 0 ? '' : `, over version${ids.length > 1 ? 's' : ''} ${ids.join(' and ')}`
  if (!c.program) io.out(`the program is as it is kept; the plan's words are new${over}\n`)
  else if (!words.same) io.out(`the words of the plan go in as ${PLAN_KIND} ${m.name}${over}\n`)
  io.out(changeText(c))
  if (c.program) io.out(`${JSON.stringify(m.next, null, 2)}\n`)
  if (show) return 0
  const code = write(m, a, c, words, records, io)
  if (code !== 2) next(m, a, records, io)
  return code
}

// ---------- the draft ----------

// A Steps section to start from, printed for a person to put into the plan. It writes nothing, and it
// is the one place that supposes something.
function draft(name: string, given: string, io: Io): number {
  const refuse = (why: string[]): number => {
    io.err(`no draft:\n${why.map((w) => `  ${w}`).join('\n')}\n`)
    return 2
  }
  if (!PROGRAM_NAME.test(name)) return refuse([`the program name ${JSON.stringify(name)} must be letters, digits, dots, dashes and underscores, starting with a letter or digit`])
  const words = readWords(path.resolve(io.cwd, given), given)
  if (!words.ok) return refuse([words.why])
  const apart = fenceFaults(words.text)
  if (apart.length > 0) return refuse(said(apart))
  const tasks = planTasks(words.text)
  const got = draftSteps(tasks, name)
  if ('faults' in got) return refuse(said(got.faults))
  const from = got.read.map((r) => `${r.step} (line${r.lines.length > 1 ? 's' : ''} ${r.lines.join(', ')})`)
  io.out('A draft. Nothing was written. The needs are read from the text of the plan: look at them before you use the table.\n')
  if (from.length > 0) io.out(`  from a line of its section: ${from.join(', ')}\n`)
  if (got.supposed.length > 0) io.out(`  no need read from a line, so the step before it: ${got.supposed.join(', ')}\n`)
  if (got.unread.length > 0) io.out(`  not understood, so look at each: ${got.unread.map((l) => `line ${l.n} (${JSON.stringify(l.text)})`).join(', ')}\n`)
  const hidden = tasks.filter((t) => t.hidden).map((t) => `${t.name} (line ${t.line})`)
  if (hidden.length > 0) io.out(`  left out, inside an HTML comment: ${hidden.join(', ')}\n`)
  io.out(`Put this into the plan, above its first task, fill in Cap, and look at it with --show.\n\n## Steps\n\n${got.table}`)
  return 0
}

/** Runs `conduct plan`. Returns the exit code: 0 done, 2 refused or wrong usage, 3 landed and split. */
export function plan(argv: string[], io: Io): number {
  const wrong = (why: string): number => {
    io.err(`${why}\n${PLAN_USAGE}\n`)
    return 2
  }
  const options: Options = {}
  for (const k of OWN_VALUES) options[k] = { type: 'string' }
  for (const k of OWN_FLAGS) options[k] = { type: 'boolean' }
  const a = readArgs(argv, options)
  if (typeof a === 'string') return wrong(a)
  if (a.flag.has('help')) {
    io.out(`${PLAN_USAGE}\n`)
    return 0
  }
  const [name, file] = a.pos
  if (a.pos.length !== 2 || !name || !file) return wrong('plan takes a program and a plan file')
  if (a.flag.has('show') && a.flag.has('draft')) return wrong('--show or --draft, not both')
  if (a.flag.has('draft')) return draft(name, file, io)
  const db = a.value.get('db')
  const records = db === undefined ? io.env.records : path.resolve(io.cwd, db)

  const got = make(a, name, file, records, io.cwd)
  if (Array.isArray(got)) {
    io.err(`not made, nothing was written:\n${got.map((g) => `  ${g}`).join('\n')}\n`)
    return 2
  }
  return keep(got, a, records, io)
}
