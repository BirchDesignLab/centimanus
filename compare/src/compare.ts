// The four operations: pin the start, take the finish and list the units, run the four versions,
// show the last run. Everything written goes under <data>/compare/<key>/, one folder per worktree.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { capture, nulList, scan, textOf } from './capture.ts'
import type { Between, Left, Machine } from './capture.ts'
import { runCell } from './cell.ts'
import type { Outcome, Ran } from './cell.ts'
import { git, openStore, Refused } from './git.ts'
import type { Store } from './git.ts'
import { takeLock } from './lock.ts'
import { readRecipe } from './recipe.ts'
import { build, readBlobs, units } from './units.ts'
import type { Kind, Unit } from './units.ts'
import { gitFolders, inside, realPath, worktreeKey } from './where.ts'
import type { Env } from './where.ts'

export type { Outcome, Unit }
export { Refused }

// `say` is told what the developer should know of beside the result.
// `machine` is for a test: what it says a capture may not list, look at or open.
export type Where = { root: string; data: string; between?: Between; machine?: Machine; say?: (line: string) => void }
// A unit as the developer names it: its number in the last `now`, or its name.
export type Pick = number | string
export type RunAsk = Where & {
  a: Pick[]
  b: Pick[]
  recipe: string
  twice?: boolean
  env?: Env
  // Called after each cell, so a test can save a file while cells run.
  during?: (cell: string) => void
}

export type Point = { commit: string; tree: string; at: string }
export type Cell = { name: string; tree: string | null; outcome: Outcome; summary: string | null; note: string | null; trace: string | null }
export type Held = { id: number; name: string; path: string; from: string | null; line: number; kind: Kind; removed: number; added: number; hint: string }
// What judged a run. A pinned file has the bytes the cells have it with; null: no cell has it.
export type Judge = { recipe: { path: string; sha256: string }; pinned: { path: string; sha256: string | null }[] }
export type RunRecord = {
  id: string
  at: string
  root: string
  start: Point
  finish: Point
  a: number[]
  b: number[]
  held: number
  units: Held[]
  // What the recipe left out of the captures, so `show` looks the same way.
  exclude: string[]
  twice: boolean
  judge: Judge
  cells: Cell[]
  // Where the run stopped short and why; null: all four cells are here.
  stopped: string | null
  dir: string
  ms: { build: number; run: number }
}

type State = { root: string; pin: Point & { exclude: string[] }; finish: Point | null; last: string | null }
type Desk = { root: string; dir: string; store: Store; release: () => void }

// A change to one of these means other installed packages, which no cell has.
const MANIFESTS = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.(toml|lock)|go\.(mod|sum)|pyproject\.toml|poetry\.lock|uv\.lock|requirements[^/]*\.txt|Gemfile(\.lock)?)$/

// Where a command works, and the lock on it: whoever asks for one releases it.
function desk(w: Where, command: string): Desk {
  const root = realPath(w.root)
  const folders = gitFolders(root)
  if (!folders) throw new Refused(`${w.root} is not the top of a git worktree (it has no .git)`)
  const data = realPath(w.data)
  // A linked worktree's git folders are outside it, in the repository it was made from.
  const within = [root, realPath(folders.own), realPath(folders.common)].find((folder) => inside(folder, data))
  if (within !== undefined) {
    throw new Refused(`the data folder ${data} is inside ${within === root ? 'the worktree' : 'the git folder'} ${within}: compare would write where it must only read. Set CENTIMANUS_DATA to a folder outside it`)
  }
  const dir = path.join(data, 'compare', worktreeKey(root))
  fs.mkdirSync(dir, { recursive: true })
  const release = takeLock(dir, command, w.say ?? (() => {}))
  try {
    return { root, dir, store: openStore(dir), release }
  } catch (e) {
    release()
    throw e
  }
}

const stateFile = (d: Desk): string => path.join(d.dir, 'state.json')

function readState(d: Desk): State {
  try {
    return JSON.parse(fs.readFileSync(stateFile(d), 'utf8')) as State
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Refused(`no start for ${d.root}: pin first`)
    throw e
  }
}

// Written aside and renamed, so a reader never sees half of it.
function writeJson(file: string, value: unknown): void {
  const aside = `${file}.${process.pid}.tmp`
  fs.writeFileSync(aside, `${JSON.stringify(value, null, 2)}\n`)
  fs.renameSync(aside, file)
}

const point = (c: { commit: string; tree: string }): Point => ({ commit: c.commit, tree: c.tree, at: new Date().toISOString() })

export type Pinned = { start: Point; left: Left[] }

export function pin(w: Where & { recipe?: string }): Pinned {
  const d = desk(w, 'pin')
  try {
    const exclude = w.recipe === undefined ? [] : readRecipe(path.resolve(d.root, w.recipe)).exclude
    const taken = capture(d.store, d.root, exclude, w.between, w.machine)
    const start = point(taken)
    writeJson(stateFile(d), { root: d.root, pin: { ...start, exclude }, finish: null, last: lastRun(d) } satisfies State)
    return { start, left: taken.left }
  } finally {
    d.release()
  }
}

function lastRun(d: Desk): string | null {
  try {
    return readState(d).last
  } catch {
    return null
  }
}

export type Listed = { start: Point; finish: Point; units: Unit[]; left: Left[] }

export function now(w: Where): Listed {
  const d = desk(w, 'now')
  try {
    const state = readState(d)
    const taken = capture(d.store, d.root, state.pin.exclude, w.between, w.machine)
    const finish = point(taken)
    const found = units(d.store, state.pin.tree, finish.tree)
    writeJson(stateFile(d), { ...state, finish } satisfies State)
    return { start: state.pin, finish, units: found, left: taken.left }
  } finally {
    d.release()
  }
}

function choose(found: Unit[], a: Pick[], b: Pick[]): { a: Unit[]; b: Unit[]; held: Unit[] } {
  const one = (pick: Pick): Unit => {
    const [u, ...more] = found.filter((u) => (typeof pick === 'number' ? u.id : u.name) === pick)
    if (more.length) throw new Refused(`${more.length + 1} units are named ${pick}: use their numbers`)
    if (u) return u
    throw new Refused(typeof pick === 'number' ? `there is no unit ${pick}: \`now\` lists ${found.length}` : `there is no unit named ${pick} in the last \`now\`: a name holds for one start and one finish, so list again and choose from that`)
  }
  const take = (picks: Pick[], name: string): Unit[] => {
    if (!picks.length) throw new Refused(`${name} names no unit`)
    return [...new Set(picks.map(one))]
  }
  const inA = take(a, 'A')
  const inB = take(b, 'B')
  const named = new Set([...inA, ...inB])
  for (const u of inA) if (inB.includes(u)) throw new Refused(`unit ${u.id} is in both A and B`)
  return { a: inA, b: inB, held: found.filter((u) => !named.has(u)) }
}

// Is this file the pinned one, or in the pinned folder? Letter case is not told apart.
const under = (pin: string, file: string): boolean => `${file.toLowerCase()}/`.startsWith(`${pin.toLowerCase()}/`)

// The pinned files with a hash of each. No unit of A or B touches one, so every cell has them as the
// finish does.
function judged(d: Desk, finish: string, pinned: string[]): Judge['pinned'] {
  const files = nulList(git(d.store, ['ls-tree', '-r', '-z', '--full-tree', finish]))
    .map((line) => ({ oid: line.slice(0, line.indexOf('\t')).split(' ')[2] as string, path: textOf(line.slice(line.indexOf('\t') + 1)) }))
    .filter((f) => pinned.some((p) => under(p, f.path)))
  const found: Judge['pinned'] = pinned.filter((p) => !files.some((f) => under(p, f.path))).map((p) => ({ path: p, sha256: null }))
  readBlobs(d.store, files.map((f) => f.oid), (bytes, i) => {
    found.push({ path: files[i]?.path as string, sha256: crypto.createHash('sha256').update(bytes).digest('hex') })
  })
  return found.sort((a, b) => (a.path < b.path ? -1 : 1))
}

// The check is the same in every cell, or a cell's verdict says nothing about the change. A unit that
// touches one of the check's own files can only be held.
function keepCheck(side: Unit[], name: string, pinned: string[]): void {
  for (const u of side) {
    const file = u.files.map((f) => f.path).find((f) => pinned.some((p) => under(p, f)))
    if (file !== undefined) throw new Refused(`unit ${u.id} in ${name} touches ${file}, which is pinned: the check must be the same in every cell. Leave the unit out of A and B, and every cell has it`)
  }
}

// Two attempts are the same when they came to the same outcome and said the same.
const verdictOf = (r: Ran): string => JSON.stringify([r.outcome, r.said?.verdict, r.said?.summary])
const shown = (r: Ran, more: boolean): string => (more && typeof r.said?.summary === 'string' ? `${r.outcome} (${r.said.summary})` : r.outcome)

// What the attempts at one cell come to, their output kept beside the run.
function told(dir: string, name: string, tree: string, first: Ran, second: Ran | null): Cell {
  const keep = (r: Ran, label: string): string | null => {
    fs.writeFileSync(path.join(dir, `${label}.stdout`), r.stdout)
    fs.writeFileSync(path.join(dir, `${label}.stderr`), r.stderr)
    if (!r.said) return null
    const file = path.join(dir, `${label}.trace.json`)
    writeJson(file, r.said)
    return file
  }
  const trace = keep(first, name)
  if (second) keep(second, `${name}-2`)
  const differs = second !== null && verdictOf(first) !== verdictOf(second)
  const why = differs ? `${shown(first, first.outcome === second.outcome)}, then ${shown(second, first.outcome === second.outcome)}` : first.note
  const notes = [why, ...new Set([...first.beside, ...(second?.beside ?? [])])].filter((n) => n !== null)
  return {
    name,
    tree,
    outcome: differs ? 'differs between runs' : first.outcome,
    // Only a verdict that stood is quoted: anything else says why in its note.
    summary: !differs && first.note === null && typeof first.said?.summary === 'string' ? first.said.summary : null,
    note: notes.length ? notes.join('; ') : null,
    trace,
  }
}

export async function run(ask: RunAsk): Promise<RunRecord> {
  const d = desk(ask, 'run')
  try {
    return await fourCells(d, ask)
  } finally {
    d.release()
  }
}

async function fourCells(d: Desk, ask: RunAsk): Promise<RunRecord> {
  const state = readState(d)
  if (!state.finish) throw new Refused('no finish since the pin: run `now` first, and name units from its list')
  const finish = state.finish
  const recipeFile = path.resolve(d.root, ask.recipe)
  const recipe = readRecipe(recipeFile)
  if (JSON.stringify([...recipe.exclude].sort()) !== JSON.stringify([...state.pin.exclude].sort())) {
    throw new Refused('this recipe captures other files than the pin did: pin again with it (`pin --recipe`)')
  }
  const found = units(d.store, state.pin.tree, finish.tree)
  const chosen = choose(found, ask.a, ask.b)
  const own = realPath(recipeFile)
  const ownName = inside(d.root, own) ? path.relative(d.root, own).split(path.sep).join('/') : null
  const pinned = [...recipe.pinned, ...(ownName === null ? [] : [ownName])]
  keepCheck(chosen.a, 'A', pinned)
  keepCheck(chosen.b, 'B', pinned)

  const judge: Judge = { recipe: { path: ownName ?? own, sha256: recipe.sha256 }, pinned: judged(d, finish.tree, pinned) }

  const all = build(d.store, state.pin.tree, found)
  if (!('tree' in all) || all.tree !== finish.tree) {
    throw new Refused(`all ${found.length} units laid on the start do not give the finish tree, so no version can be trusted (${'cannot' in all ? all.cannot : `${all.tree} for ${finish.tree}`})`)
  }

  const id = `${new Date().toISOString().replace(/[-:.]/g, '')}-${process.pid}`
  const dir = path.join(d.dir, 'runs', id)
  fs.mkdirSync(dir, { recursive: true })
  const cells: Cell[] = []
  const ms = { build: 0, run: 0 }
  const four: [string, Unit[]][] = [
    ['neither', chosen.held],
    ['A', [...chosen.held, ...chosen.a]],
    ['B', [...chosen.held, ...chosen.b]],
    ['both', [...chosen.held, ...chosen.a, ...chosen.b]],
  ]
  const cellsOfRun = path.join(d.dir, 'cells', id)
  const cell = async (name: string, list: Unit[]): Promise<Cell> => {
    const none = { name, tree: null, summary: null, trace: null }
    const manifest = list.flatMap((u) => u.files).find((f) => MANIFESTS.test(f.path))
    if (manifest) return { ...none, outcome: 'not available', note: `${manifest.path} changed, and no cell has other installed packages` }
    const started = Date.now()
    const made = build(d.store, state.pin.tree, list)
    ms.build += Date.now() - started
    if ('cannot' in made) return { ...none, outcome: 'cannot be built', note: made.cannot }
    const ran = Date.now()
    // Every attempt has a folder of its own, so nothing one leaves can reach another.
    const attempt = (n: number): Promise<Ran> => runCell(d.store, made.tree, path.join(cellsOfRun, `${name}-${n}`), recipe, ask.env ?? process.env)
    const first = await attempt(1)
    const second = ask.twice ? await attempt(2) : null
    ms.run += Date.now() - ran
    return told(dir, name, made.tree, first, second)
  }
  // Trouble that is no outcome of a cell ends the run there. The cells before it stand.
  let stopped: string | null = null
  for (const [name, list] of four) {
    try {
      cells.push(await cell(name, list))
    } catch (e) {
      stopped = `at ${name}: ${(e as Error).message}`
      break
    }
    ask.during?.(name)
  }

  try {
    fs.rmdirSync(cellsOfRun)
  } catch {
    // never made, or a folder a program still holds
  }

  const record: RunRecord = {
    id,
    at: new Date().toISOString(),
    root: d.root,
    start: { commit: state.pin.commit, tree: state.pin.tree, at: state.pin.at },
    finish,
    a: chosen.a.map((u) => u.id),
    b: chosen.b.map((u) => u.id),
    held: chosen.held.length,
    units: found.map(({ id, name, path: p, from, line, kind, removed, added, hint }) => ({ id, name, path: p, from, line, kind, removed, added, hint })),
    exclude: state.pin.exclude,
    twice: ask.twice === true,
    judge,
    cells,
    stopped,
    dir,
    ms,
  }
  writeJson(path.join(dir, 'run.json'), record)
  writeJson(stateFile(d), { ...readState(d), last: id } satisfies State)
  if (stopped !== null) throw new Error(`the run stopped ${stopped}. The ${cells.length} cells before it are kept in ${dir}`)
  return record
}

/**
 * The sides with a unit between two units of the other side, in one file. Such a side alone may run
 * where it was not written to: a line changed inside a function the other side put around it.
 */
export function inner(r: { units: Held[]; a: number[]; b: number[] }): { side: 'A' | 'B'; path: string }[] {
  const of = (ids: number[]): Map<string, number[]> => {
    const files = new Map<string, number[]>()
    for (const u of r.units) if (ids.includes(u.id)) files.set(u.path, [...(files.get(u.path) ?? []), u.id])
    return files
  }
  const [a, b] = [of(r.a), of(r.b)]
  // The units of one file are numbered from its top.
  const between = (mine: Map<string, number[]>, other: Map<string, number[]>): string[] =>
    [...mine].filter(([file, ids]) => ids.some((id) => other.get(file)?.some((o) => o < id) && other.get(file)?.some((o) => o > id))).map(([file]) => file)
  return [...between(a, b).map((p) => ({ side: 'A' as const, path: p })), ...between(b, a).map((p) => ({ side: 'B' as const, path: p }))]
}

/** The last run, and whether the worktree still holds what that run was made for. */
export function show(w: Where): { record: RunRecord; moved: boolean } {
  const d = desk(w, 'show')
  try {
    const state = readState(d)
    if (!state.last) throw new Refused('no run yet for this worktree')
    const record = JSON.parse(fs.readFileSync(path.join(d.dir, 'runs', state.last, 'run.json'), 'utf8')) as RunRecord
    return { record, moved: scan(d.store, d.root, record.exclude, w.machine).tree !== record.finish.tree }
  } finally {
    d.release()
  }
}
