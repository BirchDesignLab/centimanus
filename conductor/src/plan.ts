// `conduct plan`: the table under the heading Steps in an approved plan becomes the program in the
// records (planfile.ts reads it). It keeps the plan's words (a record of kind `plan`, named after
// the program), then writes the program over the version it read. A program that is there is not made
// anew, and no step of it is ever dropped. It starts nothing, asks nobody and pays for nothing.
// Every write goes through the records' own `put`.
//
// The whole new program is held to parseProgram, and what goes into a printed command to the checks
// `add` has (make.ts). Every problem is said at once, with its line in the plan, and then nothing is
// written.
//
// `--json` says the same as one object, for a program that asks. With `--show` that has a digest of the
// plan's bytes, the versions of the program and of the kept words it is written over, the options and the
// whole new program.
// `--expect <digest>` writes only what has that digest still: it is worked out again while this process
// holds the file's write lock, and both records are written under it or neither.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { BUSY_MS, open } from '../../records/src/db.ts'
import { put, transaction } from '../../records/src/records.ts'
import { projectOf } from '../../records/src/where.ts'
import { PROGRAM_NAME, breaks, findFlags, fullFolder, headsOf, keptIn, metaOf, newProgram, numberOr, placeProblems, readArgs, readWords, reading, splitRefusal, stepWordProblems, unfit } from './make.ts'
import type { Args, Options } from './make.ts'
import { PROGRAM_KIND, oneLine, projectFor, quote } from './main.ts'
import type { Io } from './main.ts'
import { draftSteps, fenceFaults, planTasks, rowSteps, stepsTable, taskFaults } from './planfile.ts'
import type { Fault, Table, Task, Written as Row } from './planfile.ts'
import { ENGINE_OPTIONS, parseProgram } from './program.ts'
import type { Problem, Program, StepKind } from './program.ts'

export const PLAN_KIND = 'plan'

export const PLAN_USAGE = `usage: conduct plan <program> <plan.md> [--repo <dir>] [--base <branch>] [--at-once <n>]
                   [--project <p>] [--who <text>] [--db <file>] [--show | --draft]
                   [--json] [--expect <digest>]`

const OWN_VALUES = ['repo', 'base', 'at-once', 'project', 'who', 'db', 'expect']
const OWN_FLAGS = ['show', 'draft', 'json', 'help']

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
  // The plan's file, as a full path.
  file: string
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

// What a digest covers, in the order of its parts, as a refusal names them.
const PARTS = ['the words of the plan changed', 'the program that is there changed', 'the kept words of the plan changed', 'the options are not the same', 'the program it makes is another one']
const DIGEST = /^[0-9a-f]{32}(\.[0-9a-f]{32}){4}$/
const sha = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 32)

// Two are of one thing when all of their parts are the same.
function digestOf(a: Args, m: Made, kept: Words, records: string): string {
  const options = [...a.value].filter(([k]) => k !== 'expect' && k !== 'db').sort(([x], [y]) => (x < y ? -1 : 1))
  return [m.words, JSON.stringify(m.over), JSON.stringify(kept.over), JSON.stringify([m.name, m.project, m.file, records, options]), JSON.stringify(m.next)].map(sha).join('.')
}

// Why this is not what was looked at, or null. Where something before it differs, that says why the program does.
function notThat(expect: string | undefined, digest: string): string | null {
  if (expect === undefined || expect === digest) return null
  const [want, got] = [expect.split('.'), digest.split('.')]
  const other = PARTS.filter((_, i) => want[i] !== got[i])
  return `not what was looked at, nothing was written: ${(other.length > 1 ? other.filter((p) => p !== PARTS.at(-1)) : other).join('; ')}. Look at it again with --show`
}

const said = (faults: Fault[]): string[] => [...faults].sort((a, b) => (a.line ?? 0) - (b.line ?? 0)).map((f) => (f.line === null ? f.text : `line ${f.line}: ${f.text}`))

type NotMade = { problems: string[]; lacks: Table['lacks'] }

// Reads the plan and the program and makes the whole new program, or says every problem.
function make(a: Args, name: string, given: string, records: string, cwd: string): Made | NotMade {
  const faults: Fault[] = []
  const plain: string[] = []
  const wrong = (text: string): void => void faults.push({ line: null, text })

  const file = path.resolve(cwd, given)
  const words = readWords(file, given)
  if (!words.ok) return { problems: [words.why], lacks: null }
  const table = stepsTable(words.text)
  const stop = (): NotMade => ({ problems: [...plain, ...said(faults)], lacks: table.lacks })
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
  return { name, project: kept.project ?? projectFor(parsed.program), program: parsed.program, was, next, rows, kept: unnamed, tasks, words: words.text, file, over: kept.heads.map((h) => h.id) }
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

// The fields of a step that are not as they were.
const fieldsOf = (was: Obj, now: Obj): string[] => [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => differs(was[k], now[k]))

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
    for (const k of fieldsOf(was, raw)) lines.push(`changed ${id}: ${k} ${shown(was[k])} -> ${shown(raw[k])}`)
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

type Words = { same: boolean; over: number[] }

// Whether the plan's words are kept as they are, and the versions they go over.
function wordsIn(db: DatabaseSync, m: Made): Words {
  const heads = headsOf(db, m.project, PLAN_KIND, m.name)
  return { same: heads.length === 1 && heads[0]?.how === 'put' && heads[0].body === m.words, over: heads.map((h) => h.id) }
}

// The versions that were written. `why`: the program was not, and why; `plan` may have been then.
type Wrote = { plan: number | null; program: number | null; splits: [what: string, ids: number[]][]; why: string | null }

// The words first, then the program, each only when it is new.
function puts(db: DatabaseSync, m: Made, a: Args, program: boolean, words: Words, cwd: string, now: () => number): Wrote {
  const at = { project: m.project, root: projectOf(m.program.repo)?.root ?? null, name: m.name }
  const meta = metaOf(a, cwd)
  const done: Wrote = { plan: null, program: null, splits: [], why: null }
  const one = (kind: 'plan' | 'program', body: string, over: number[]): boolean => {
    const got = put(db, { ...at, kind, body, ...(over.length > 0 ? { over } : {}), meta, now: now() })
    if (!got.ok) {
      done.why = got.refused
      return false
    }
    done[kind] = got.id
    if (got.split) done.splits.push([`${kind} ${m.name}`, got.split])
    return true
  }
  if (!words.same && !one(PLAN_KIND, m.words, words.over)) return done
  if (!program) return done
  try {
    one(PROGRAM_KIND, `${JSON.stringify(m.next, null, 2)}\n`, m.over)
  } catch (e) {
    // The file was held by another writer for too long, or the disk said no.
    done.why = e instanceof Error ? e.message : String(e)
  }
  return done
}

function openToWrite(records: string): DatabaseSync {
  fs.mkdirSync(path.dirname(records), { recursive: true })
  return open(records)
}

class Not extends Error {}

// What was looked at and nothing else: all of it is read and made again under the write lock, and what does
// not go through whole is taken back whole. Returns why nothing was written, else what was.
function writeHeld(again: () => Made | NotMade, expect: string, a: Args, records: string, io: Io): Wrote | string {
  const now = io.now()
  try {
    const db = openToWrite(records)
    try {
      return transaction(db, BUSY_MS, () => {
        const m = again()
        if ('problems' in m) throw new Not(`not what was looked at, nothing was written: ${m.problems.join('; ')}`)
        const words = wordsIn(db, m)
        const other = notThat(expect, digestOf(a, m, words, records))
        if (other !== null) throw new Not(other)
        const done = puts(db, m, a, changesOf(m).program, words, io.cwd, () => now)
        if (done.why !== null) throw new Not(`Nothing was written: ${done.why}`)
        return done
      })
    } finally {
      db.close()
    }
  } catch (e) {
    return e instanceof Not ? e.message : `Nothing was written: ${e instanceof Error ? e.message : String(e)}`
  }
}

function write(m: Made, a: Args, program: boolean, words: Words, records: string, io: Io): Wrote {
  const db = openToWrite(records)
  try {
    return puts(db, m, a, program, words, io.cwd, io.now)
  } finally {
    db.close()
  }
}

// ---------- the answer ----------

// A step as the look shows it.
const stepOf = (m: Made, s: Obj): Obj => {
  const was = ((m.was?.steps ?? []) as Obj[]).find((x) => x.id === s.id)
  const is = m.kept.includes(s) ? 'kept' : was === undefined ? 'new' : fieldsOf(was, s).length > 0 ? 'changed' : 'same'
  return { id: s.id, kind: s.kind, is, needs: s.needs ?? [], branch: s.branch ?? null, on: s.on ?? null, cap: s.cap ?? null, then: s.then ?? null, what: s.kind === 'you' && typeof s.what === 'string' ? oneLine(s.what) : null }
}

// The two commands that come next.
function next(m: Made, a: Args, records: string, io: Io): void {
  const after = `${quote(m.name, 'the program name')}${findFlags(a, m.name, m.project, records)}`
  io.out(`\nnext\n  npm run conduct -- status ${after}\n  npm run conduct -- dry ${after}\n`)
}

const splitWords = ([what, ids]: [string, number[]]): string => `${what} is now split: two writers wrote over the same version. Current versions: ${ids.join(', ')}.`

function keep(m: Made, again: () => Made | NotMade, a: Args, records: string, io: Io): number {
  const json = a.flag.has('json')
  const show = a.flag.has('show')
  const expect = a.value.get('expect')
  const say = (text: string): void => (json ? undefined : io.out(text))
  const object = (o: object): void => (json ? io.out(`${JSON.stringify(o)}\n`) : undefined)
  const refuse = (why: string): number => {
    if (json) object({ ok: false, problems: [why], draft: null })
    else io.err(`${why}\n`)
    return 2
  }

  const words = reading<Words | { why: string }>(records, { same: false, over: [] }, (db) => wordsIn(db, m))
  if ('why' in words) return refuse(words.why)
  const c = changesOf(m)
  const ids = [...words.over].sort((x, y) => x - y)
  const over = ids.length === 0 ? '' : `, over version${ids.length > 1 ? 's' : ''} ${ids.join(' and ')}`
  const goIn = `the words of the plan go in as ${PLAN_KIND} ${m.name}${over}`
  const digest = digestOf(a, m, words, records)
  const other = notThat(expect, digest)
  if (other !== null) return refuse(other)
  if (show && json) {
    const { repo, base, atOnce } = m.program
    object({ ok: true, name: m.name, project: m.project, repo, base, atOnce, plan: m.next.plan, writes: { program: c.program, plan: !words.same }, steps: (m.next.steps as Obj[]).map((s) => stepOf(m, s)), changes: [...(!words.same && over ? [goIn] : []), ...c.lines].map(oneLine), notes: c.notes.map(oneLine), digest })
    return 0
  }
  const wrote = (w: Pick<Wrote, 'plan' | 'program' | 'splits'>): void => object({ ok: true, name: m.name, project: m.project, wrote: { program: w.program, plan: w.plan }, split: w.splits.map(splitWords) })
  if (!c.program && words.same) {
    say(`no change: program ${m.name} and the plan's words are as they are kept. Nothing was written.\n${changeText(c)}`)
    if (!show && !json) next(m, a, records, io)
    wrote({ plan: null, program: null, splits: [] })
    return 0
  }

  const before = (): void => {
    if (show) say(`--show: nothing was written. This is what would be written to program ${m.name} (project ${m.project}).\n`)
    if (!c.program) say(`the program is as it is kept; the plan's words are new${over}\n`)
    else if (!words.same) say(`${goIn}\n`)
    say(changeText(c))
    if (c.program) say(`${JSON.stringify(m.next, null, 2)}\n`)
  }
  // With a digest nothing is said of a write before it is known to be of what was looked at.
  if (expect === undefined) before()
  if (show) return 0

  const done = expect === undefined ? write(m, a, c.program, words, records, io) : writeHeld(again, expect, a, records, io)
  if (typeof done === 'string') return refuse(done)
  if (expect !== undefined) before()
  if (done.plan !== null) say(`${PLAN_KIND} ${m.name}: version ${done.plan} (project ${m.project})\n`)
  if (done.why !== null) {
    if (done.plan !== null) return refuse(`The plan's words were kept as ${PLAN_KIND} ${m.name} (version ${done.plan}). The program was not changed: ${done.why}`)
    return refuse(words.same ? `Nothing was written: the program was not changed: ${done.why}` : `${done.why}\nNothing was written: the program was not changed.`)
  }
  if (done.program !== null) say(`program ${m.name}: version ${done.program} (project ${m.project})\n`)
  say('written\n')
  if (json) wrote(done)
  else {
    for (const split of done.splits) io.err(`${splitWords(split)}\n`)
    next(m, a, records, io)
  }
  return done.splits.length > 0 ? 3 : 0
}

// ---------- the draft ----------

// A Steps section to start from, for a person to put into the plan, and what is to be looked at in it. It is
// the one place that supposes something.
function draftOf(name: string, given: string, cwd: string): { says: string[]; table: string } | { faults: string[] } {
  if (!PROGRAM_NAME.test(name)) return { faults: [`the program name ${JSON.stringify(name)} must be letters, digits, dots, dashes and underscores, starting with a letter or digit`] }
  const words = readWords(path.resolve(cwd, given), given)
  if (!words.ok) return { faults: [words.why] }
  const apart = fenceFaults(words.text)
  if (apart.length > 0) return { faults: said(apart) }
  const tasks = planTasks(words.text)
  const got = draftSteps(tasks, name)
  if ('faults' in got) return { faults: said(got.faults) }
  const from = got.read.map((r) => `${r.step} (line${r.lines.length > 1 ? 's' : ''} ${r.lines.join(', ')})`)
  const hidden = tasks.filter((t) => t.hidden).map((t) => `${t.name} (line ${t.line})`)
  return {
    says: [
      ...(from.length > 0 ? [`from a line of its section: ${from.join(', ')}`] : []),
      ...(got.supposed.length > 0 ? [`no need read from a line, so the step before it: ${got.supposed.join(', ')}`] : []),
      ...(got.unread.length > 0 ? [`not understood, so look at each: ${got.unread.map((l) => `line ${l.n} (${JSON.stringify(l.text)})`).join(', ')}`] : []),
      ...(hidden.length > 0 ? [`left out, inside an HTML comment: ${hidden.join(', ')}`] : []),
    ],
    table: got.table,
  }
}

const HEADING = '## Steps\n\n'

// It writes nothing.
function draft(name: string, given: string, io: Io): number {
  const got = draftOf(name, given, io.cwd)
  if ('faults' in got) {
    io.err(`no draft:\n${got.faults.map((w) => `  ${w}`).join('\n')}\n`)
    return 2
  }
  io.out('A draft. Nothing was written. The needs are read from the text of the plan: look at them before you use the table.\n')
  for (const line of got.says) io.out(`  ${line}\n`)
  io.out(`Put this into the plan, above its first task, fill in Cap, and look at it with --show.\n\n${HEADING}${got.table}`)
  return 0
}

// What was not made, as one object: with no table in the plan, the draft of one goes with it, or why there is none.
function notMade({ problems, lacks }: NotMade, name: string, given: string, io: Io): void {
  const got = lacks === null ? null : draftOf(name, given, io.cwd)
  const all = got !== null && 'faults' in got ? [...problems, ...got.faults.filter((f) => !problems.includes(f))] : problems
  const mine = got !== null && 'table' in got ? { says: got.says, text: `${lacks === 'section' ? HEADING : ''}${got.table}` } : null
  io.out(`${JSON.stringify({ ok: false, problems: all, draft: mine })}\n`)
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
  if (a.flag.has('json') && a.flag.has('draft')) return wrong('--json is not for --draft: --show --json has the draft when the plan has no table')
  const expect = a.value.get('expect')
  if (expect !== undefined && (a.flag.has('show') || a.flag.has('draft'))) return wrong('--expect is for a write')
  if (expect !== undefined && !DIGEST.test(expect)) return wrong('--expect takes the digest that --show --json gives')
  if (a.flag.has('draft')) return draft(name, file, io)
  const db = a.value.get('db')
  const records = db === undefined ? io.env.records : path.resolve(io.cwd, db)

  const again = (): Made | NotMade => make(a, name, file, records, io.cwd)
  const got = again()
  if ('problems' in got) {
    if (a.flag.has('json')) notMade(got, name, file, io)
    else io.err(`not made, nothing was written:\n${got.problems.map((g) => `  ${g}`).join('\n')}\n`)
    return 2
  }
  return keep(got, again, a, records, io)
}
