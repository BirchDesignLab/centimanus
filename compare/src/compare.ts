// The operations: pin the start, take the finish and list the units since, run the versions, show the
// last run, list the captures. Everything written goes under <data>/compare/<key>/, one folder per worktree.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { capture, HEAD, headOf, nulList, scan, textOf } from './capture.ts'
import type { Between, Left, Machine } from './capture.ts'
import { runCell } from './cell.ts'
import type { Outcome, Ran } from './cell.ts'
import { captures, chainOf, edgesOf } from './chain.ts'
import type { Captured, Listed } from './chain.ts'
import { choose } from './choice.ts'
import type { Ask, Pick, Side } from './choice.ts'
import { resolved } from './command.ts'
import { git, gitLine, openStore, Refused } from './git.ts'
import type { Store } from './git.ts'
import { layersFor } from './layer.ts'
import type { Layer } from './layer.ts'
import type { Match } from './lineage.ts'
import { takeLock } from './lock.ts'
import { readRecipe } from './recipe.ts'
import { openLog } from './record.ts'
import { argument, quote, SHELL } from './shell.ts'
import { listTree, readBlobs, units } from './units.ts'
import type { Kind, Range, Unit } from './units.ts'
import { gitFolders, inside, realPath, worktreeKey, writeJson } from './where.ts'
import type { Env } from './where.ts'

export type { Captured, Listed, Outcome, Pick, Unit }
export { Refused }

// `say` is told what the developer should know of beside the result.
// `machine` is for a test: what it says a capture may not list, look at or open.
export type Where = { root: string; data: string; between?: Between; machine?: Machine; say?: (line: string) => void }
export type RunAsk = Where & Ask & {
  recipe: string
  twice?: boolean
  env?: Env
  // Called after each cell, so a test can save a file while cells run.
  during?: (cell: string) => void
}

export type Point = { commit: string; tree: string; at: string }
export type Cell = { name: string; tree: string | null; outcome: Outcome; summary: string | null; note: string | null; trace: string | null }
export type Held = { id: number; name: string; path: string; from: string | null; line: number; kind: Kind; removed: number; added: number; hint: string; range: Range | null; capture: number; requires: number[]; match: Match | null; depends: number[]; inferred: boolean; place: number | null }
// What judged a run. A pinned file has the bytes the cells have it with; null: no cell has it.
export type Judge = { recipe: { path: string; sha256: string }; pinned: { path: string; sha256: string | null }[] }
export type RunRecord = {
  id: string
  at: string
  root: string
  start: Point
  finish: Point
  // How many captures the chain has, the start's among them.
  captures: number
  a: number[]
  b: number[]
  // What is on in every version beside, and what is off in all.
  s: number[]
  off: number[]
  held: number
  // The side made on top of the other: only the other alone and both are run. null: all four are.
  top: Side | null
  // All that each side requires outside itself.
  requires: { a: number[]; b: number[] }
  // The units of A, B and S under the wider suspicion: an equal line somewhere in the file. Not printed.
  inferred: number[]
  units: Held[]
  // What the recipe left out of the captures, so `show` looks the same way.
  exclude: string[]
  twice: boolean
  judge: Judge
  cells: Cell[]
  // Where the run stopped short and why; null: every cell is here.
  stopped: string | null
  dir: string
  ms: { build: number; run: number }
}

type State = { root: string; pin: Point & { exclude: string[] }; finish: Point | null; last: string | null }
type Desk = { root: string; dir: string; store: Store; release: () => void }

// A change to one of these means other installed packages. With no install in the recipe no cell has any.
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

const stateFile = (store: Store): string => path.join(store.dir, 'state.json')
const watchFile = (store: Store): string => path.join(store.dir, 'watch.json')

// A store a watch uses is the watch's, and this says so, with the patterns every capture in it leaves
// out. A capture that leaves out other things shows files as added or deleted that nobody touched.
type Watch = { exclude: string[]; at: string }

function watchOf(store: Store): Watch | null {
  try {
    return JSON.parse(fs.readFileSync(watchFile(store), 'utf8')) as Watch
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

// The same patterns, in whatever order.
const samePatterns = (a: string[], b: string[]): boolean => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort())
const patternList = (patterns: string[]): string => JSON.stringify([...new Set(patterns)])

/**
 * Says a store is a watch's, and what that watch leaves out. A program that takes captures of its own
 * calls it under the worktree's lock before its first capture in a store; calling it again does
 * nothing. A store that already has a start, or a watch with other patterns, is refused.
 */
export function keepWatch(store: Store, exclude: string[]): void {
  const held = watchOf(store)
  if (held) {
    if (samePatterns(held.exclude, exclude)) return
    throw new Refused(`the watch that keeps this store leaves out ${patternList(held.exclude)}, and this one leaves out ${patternList(exclude)}: give it a new output folder`)
  }
  if (fs.existsSync(stateFile(store)) || headOf(store).commit !== null) throw new Refused("this store has a start that is not a watch's, and a watch needs a data folder of its own")
  writeJson(watchFile(store), { exclude, at: new Date().toISOString() } satisfies Watch)
}

function readState(d: { root: string; store: Store }): State {
  try {
    return JSON.parse(fs.readFileSync(stateFile(d.store), 'utf8')) as State
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    // `pin` is refused in a watch's store, so it is not what to ask for there.
    if (!watchOf(d.store)) throw new Refused(`no start for ${d.root}: pin first`)
    if (headOf(d.store).commit === null) throw new Refused(`the watch of ${d.root} has taken no capture yet`)
    throw new Refused(`the watch of ${d.root} has not written its start yet: it does with its next capture that lands`)
  }
}

const point = (c: { commit: string; tree: string }): Point => ({ commit: c.commit, tree: c.tree, at: new Date().toISOString() })

export type Pinned = { start: Point; left: Left[] }

export function pin(w: Where & { recipe?: string }): Pinned {
  const d = desk(w, 'pin')
  try {
    // Before anything is read: a capture that leaves out other things would break the watch's chain.
    const watch = watchOf(d.store)
    if (watch) {
      throw new Refused(`a watch keeps the start in this store and leaves out ${patternList(watch.exclude)}. \`now\`, \`chain\` and \`run\` work on it. To pin by hand, set CENTIMANUS_DATA to another folder`)
    }
    const exclude = w.recipe === undefined ? [] : readRecipe(path.resolve(d.root, w.recipe)).exclude
    const taken = capture(d.store, d.root, exclude, w.between, w.machine)
    const start = point(taken)
    writeJson(stateFile(d.store), { root: d.root, pin: { ...start, exclude }, finish: null, last: lastRun(d) } satisfies State)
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

const committed = (store: Store, ...which: string[]): Point => {
  const [commit, tree, at] = gitLine(store, ['log', '--format=%H %T %cI', ...which, '--']).split(' ') as [string, string, string]
  return { commit, tree, at: new Date(at).toISOString() }
}

/**
 * The state `pin` and `now` write, for captures another program took into this store with
 * `capture`, under the worktree's lock: the watch probe. `latest` is the newest of them. The start is
 * the chain's first capture, and one already kept stays; the finish is `latest` once it is a later one.
 * The patterns are those `keepWatch` wrote, and `exclude` has to be them.
 */
export function keepState(store: Store, root: string, exclude: string[], latest: string): void {
  const watch = watchOf(store)
  if (!watch) throw new Refused('no watch keeps this store: `keepWatch` comes before its first capture')
  if (!samePatterns(watch.exclude, exclude)) throw new Refused(`the watch that keeps this store leaves out ${patternList(watch.exclude)}, and these captures were said to leave out ${patternList(exclude)}`)
  let held: State | null = null
  try {
    held = readState({ root, store })
  } catch (e) {
    // None yet. A file that is there and cannot be read is not written over.
    if (!(e instanceof Refused)) throw e
  }
  if (held && !samePatterns(held.pin.exclude, watch.exclude)) throw new Refused('the start kept in this store leaves out other patterns than its watch does, so it is not written over')
  const start = held?.pin ?? { ...committed(store, '--max-parents=0', latest), exclude: watch.exclude }
  const finish = latest === start.commit ? null : committed(store, '-1', latest)
  writeJson(stateFile(store), { root, pin: start, finish, last: held?.last ?? null } satisfies State)
}

export type Now<U = Listed> = { start: Point; finish: Point; captures: Captured[]; units: U[]; left: Left[] }

function finishWith<U>(w: Where, list: (d: Desk, start: Point, finish: Point) => { captures: Captured[]; units: U[] }): Now<U> {
  const d = desk(w, 'now')
  try {
    const state = readState(d)
    const taken = capture(d.store, d.root, state.pin.exclude, w.between, w.machine)
    const finish = point(taken)
    const { captures, units } = list(d, state.pin, finish)
    writeJson(stateFile(d.store), { ...state, finish } satisfies State)
    return { start: state.pin, finish, captures, units, left: taken.left }
  } finally {
    d.release()
  }
}

/** The finish: a capture, and the units of the chain since the pin. */
export const now = (w: Where): Now => finishWith(w, (d, start, finish) => chainOf(d.store, start.commit, finish.commit))

/**
 * The same capture, and the units from the pin to it as one diff, whatever lay between. A chain of one
 * edge is that diff, and `run` takes its units: it is given as `now` gives it, `listed`. Otherwise
 * these are no units of the chain.
 */
export const flat = (w: Where): Now<Unit> & { listed: Listed[] | null } => {
  let listed: Listed[] | null = null
  const found = finishWith<Unit>(w, (d, start, finish) => {
    const list = captures(d.store, start.commit, finish.commit)
    if (list.filter((c) => c.edge !== null).length !== 1) return { captures: list, units: units(d.store, start.tree, finish.tree) }
    const since = chainOf(d.store, start.commit, finish.commit)
    listed = since.units
    return since
  })
  return { ...found, listed }
}

/** A capture since the pin with what came with it; null: its units were never listed. */
export type Step = Captured & { came: { units: number; files: string[] } | null }

/**
 * The captures since the pin, and which of them is the finish `run` takes; null: none yet. It takes
 * none. A capture can be later than that finish, when a `now` kept it and then could not list its units.
 */
export function chain(w: Where): { steps: Step[]; finish: number | null } {
  const d = desk(w, 'chain')
  try {
    const state = readState(d)
    const list = captures(d.store, state.pin.commit, HEAD)
    const finish = state.finish && (list.find((c) => c.commit === state.finish?.commit)?.number ?? null)
    const last = finish ?? 0
    const edges = edgesOf(d.store, list.slice(0, last + 1))
    const steps = list.map((c): Step => {
      if (c.number > last) return { ...c, came: null }
      const found = c.edge === null ? [] : (edges[c.edge - 1] as Unit[])
      return { ...c, came: { units: found.length, files: [...new Set(found.flatMap((u) => u.files.map((f) => f.path)))] } }
    })
    return { steps, finish }
  } finally {
    d.release()
  }
}

// Is this file the pinned one, or in the pinned folder? Letter case is not told apart.
const under = (pin: string, file: string): boolean => `${file.toLowerCase()}/`.startsWith(`${pin.toLowerCase()}/`)

// The pinned files with a hash of each. Every unit that touches one is on in every cell, so every cell
// has them as the finish does.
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

// Two attempts are the same when they came to the same outcome and said the same.
const verdictOf = (r: Ran): string => JSON.stringify([r.outcome, r.said?.verdict, r.said?.summary])
const shown = (r: Ran, more: boolean): string => (more && typeof r.said?.summary === 'string' ? `${r.outcome} (${r.said.summary})` : r.outcome)

// What the attempts at one cell come to, their output kept beside the run.
function told(dir: string, name: string, tree: string, first: Ran, second: Ran | null, beside: string[]): Cell {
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
  const notes = [why, ...new Set([...beside, ...first.beside, ...(second?.beside ?? [])])].filter((n) => n !== null)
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
    return await cellsOf(d, ask)
  } finally {
    d.release()
  }
}

const slashes = (file: string): string => file.split(path.sep).join('/')

function commandFor(d: Desk, ask: RunAsk): Parameters<typeof choose>[2]['command'] {
  return ({ a, b, hold, off, onTop }) => {
    // Quoted always: PowerShell reads a bare list as an array, and a bare # begins a comment.
    const units = (flag: string, names: string[]): string[] => [flag, quote(names.length ? names.join(',') : 'none')]
    return [
      'npm run compare -- run',
      '--root', argument(slashes(d.root)),
      ...units('--a', a),
      ...units('--b', b),
      ...(onTop ? ['--on-top'] : []),
      ...(hold ? units('--hold', hold) : []),
      ...(off ? units('--off', off) : []),
      '--recipe', argument(slashes(ask.recipe)),
      ...(ask.twice ? ['--twice'] : []),
    ].join(' ')
  }
}

async function cellsOf(d: Desk, ask: RunAsk): Promise<RunRecord> {
  const state = readState(d)
  if (!state.finish) throw new Refused('no finish since the pin: run `now` first, and name units from its list')
  const finish = state.finish
  const recipeFile = path.resolve(d.root, ask.recipe)
  const recipe = readRecipe(recipeFile)
  if (!samePatterns(recipe.exclude, state.pin.exclude)) {
    // A watch's store cannot be pinned again, so there the recipe is what has to change.
    throw new Refused(
      watchOf(d.store)
        ? `this store is a watch's: the recipe's \`capture.exclude\` must hold exactly the watch's patterns, ${patternList(state.pin.exclude)}`
        : 'this recipe captures other files than the pin did: pin again with it (`pin --recipe`)',
    )
  }
  // A program that is not there is refused before any cell, not met in each.
  for (const argv of [recipe.install, recipe.build, recipe.check]) if (argv) resolved(argv)
  const own = realPath(recipeFile)
  const ownName = inside(d.root, own) ? path.relative(d.root, own).split(path.sep).join('/') : null
  const pinned = [...recipe.pinned, ...(ownName === null ? [] : [ownName])]
  const since = chainOf(d.store, state.pin.commit, finish.commit)
  const found = since.units
  const touched = (u: Unit): string | null => u.files.map((f) => f.path).find((f) => pinned.some((p) => under(p, f))) ?? null
  const chosen = choose(since.lineage, ask, { pinned: touched, shell: SHELL, command: commandFor(d, ask) })

  // A version holds files of the start and of the units, and no others.
  const files = [...[...listTree(d.store, state.pin.tree).keys()].map(textOf), ...found.flatMap((u) => u.files.map((f) => f.path))]
  for (const folder of recipe.packages) {
    const kept = files.find((f) => under(folder, f) || under(f, folder))
    if (kept !== undefined) throw new Refused(`"packages" names ${folder}, and a capture holds ${kept}: the install makes that folder, so nothing captured can stand there`)
  }

  const judge: Judge = { recipe: { path: ownName ?? own, sha256: recipe.sha256 }, pinned: judged(d, finish.tree, pinned) }

  // Every unit gives the finish and none the start, or no version between them can be trusted.
  for (const [ids, tree, what] of [[found.map((u) => u.id), finish.tree, `all ${found.length} units laid on the start do not give the finish tree`], [[], state.pin.tree, 'the start with no unit laid on it does not give its own tree']] as const) {
    const made = since.build([...ids])
    if (!('tree' in made) || made.tree !== tree) throw new Refused(`${what}, so no version can be trusted (${'cannot' in made ? made.cannot : `${made.tree} for ${tree}`})`)
  }

  const id = `${new Date().toISOString().replace(/[-:.]/g, '')}-${process.pid}`
  const dir = path.join(d.dir, 'runs', id)
  fs.mkdirSync(dir, { recursive: true })
  const cells: Cell[] = []
  const ms = { build: 0, run: 0 }
  const cellsOfRun = path.join(d.dir, 'cells', id)
  const env = ask.env ?? process.env
  const layerFor = recipe.install && layersFor({ store: d.store, recipe, env, run: id, dir, log: openLog(d.store) })
  const cell = async (name: string, ids: number[]): Promise<Cell> => {
    const none = { name, tree: null, summary: null, trace: null }
    const started = Date.now()
    const made = since.build(ids)
    ms.build += Date.now() - started
    if ('cannot' in made) return { ...none, outcome: 'cannot be built', note: made.cannot }
    const changed = made.changed.filter((file) => MANIFESTS.test(file))
    const [manifest] = changed
    if (!layerFor && manifest !== undefined) return { ...none, tree: made.tree, outcome: 'not available', note: `${manifest} changed, and no cell has other installed packages` }
    const beside: string[] = []
    let layer: Layer | null = null
    const ran = Date.now()
    if (layerFor) {
      const unread = changed.filter((file) => !recipe.manifests.includes(file))
      if (unread.length) beside.push(`${unread.join(', ')} changed, and the recipe does not list ${unread.length > 1 ? 'them' : 'it'} in its manifests: the install did not read ${unread.length > 1 ? 'them' : 'it'}`)
      const prepared = await layerFor(made.tree)
      if ('failed' in prepared) {
        ms.run += Date.now() - ran
        return { ...none, tree: made.tree, outcome: 'does not install', note: [prepared.failed, ...beside].join('; ') }
      }
      layer = prepared.layer
      if (prepared.said !== null) beside.push(prepared.said)
    }
    // Every attempt has a folder of its own, so nothing one leaves can reach another.
    const attempt = (n: number): Promise<Ran> => runCell(d.store, made.tree, path.join(cellsOfRun, `${name}-${n}`), recipe, env, layer)
    const first = await attempt(1)
    const second = ask.twice ? await attempt(2) : null
    ms.run += Date.now() - ran
    return told(dir, name, made.tree, first, second, beside)
  }
  // Trouble that is no outcome of a cell ends the run there. The cells before it stand.
  let stopped: string | null = null
  for (const { name, ids } of chosen.versions) {
    try {
      cells.push(await cell(name, ids))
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

  const numbers = (list: { id: number }[]): number[] => list.map((u) => u.id).sort((x, y) => x - y)
  const outside = (side: { id: number }[]): number[] => since.lineage.closure(numbers(side)).filter((x) => !side.some((u) => u.id === x))
  const on = new Set(numbers([...chosen.a, ...chosen.b, ...chosen.s]))
  const places = new Map(since.lineage.places(on).map((x, i) => [x, i]))
  const record: RunRecord = {
    id,
    at: new Date().toISOString(),
    root: d.root,
    start: { commit: state.pin.commit, tree: state.pin.tree, at: state.pin.at },
    finish,
    captures: since.captures.length,
    a: chosen.a.map((u) => u.id),
    b: chosen.b.map((u) => u.id),
    s: numbers(chosen.s),
    off: numbers(chosen.off),
    held: chosen.s.length,
    top: chosen.top,
    requires: { a: outside(chosen.a), b: outside(chosen.b) },
    inferred: found.filter((u) => u.inferred && on.has(u.id)).map((u) => u.id),
    units: found.map(({ files, edge, ...u }) => ({ ...u, place: places.get(u.id) ?? null })),
    exclude: state.pin.exclude,
    twice: ask.twice === true,
    judge,
    cells,
    stopped,
    dir,
    ms,
  }
  writeJson(path.join(dir, 'run.json'), record)
  writeJson(stateFile(d.store), { ...readState(d), last: id } satisfies State)
  if (stopped !== null) throw new Error(`the run stopped ${stopped}. The ${cells.length} cells before it are kept in ${dir}`)
  return record
}

/**
 * The sides with a unit between two units of the other side, in one file. Such a side alone may run
 * where it was not written to: a line changed inside a function the other side put around it. A side
 * that is never on alone is not among them.
 */
export function inner(r: { units: Held[]; a: number[]; b: number[]; top?: Side | null }): { side: Side; path: string }[] {
  const of = (ids: number[]): Map<string, number[]> => {
    const files = new Map<string, number[]>()
    for (const u of r.units) if (ids.includes(u.id) && u.place !== null) files.set(u.path, [...(files.get(u.path) ?? []), u.place])
    return files
  }
  const [a, b] = [of(r.a), of(r.b)]
  const between = (side: Side, mine: Map<string, number[]>, other: Map<string, number[]>): { side: Side; path: string }[] =>
    r.top === side ? [] : [...mine].filter(([file, at]) => at.some((x) => other.get(file)?.some((o) => o < x) && other.get(file)?.some((o) => o > x))).map(([file]) => ({ side, path: file }))
  return [...between('A', a, b), ...between('B', b, a)]
}

// A run of the first step, which knew no chain: its units are one diff, numbered from each file's top.
type Older = Omit<RunRecord, 'units'> & { units: (Omit<Held, 'range' | 'capture' | 'requires' | 'match' | 'depends' | 'inferred' | 'place'> & Partial<Held>)[] }

function readRun(file: string): RunRecord {
  const r = JSON.parse(fs.readFileSync(file, 'utf8')) as RunRecord | Older
  if (r.s) return r as RunRecord
  const s = r.units.map((u) => u.id).filter((x) => !r.a.includes(x) && !r.b.includes(x))
  return { ...r, captures: 2, s, off: [], top: null, requires: { a: [], b: [] }, inferred: [], units: r.units.map((u) => ({ range: null, capture: 1, requires: [], match: null, depends: [], inferred: false, place: u.id, ...u })) }
}

/** The last run, and whether the worktree still holds what that run was made for. */
export function show(w: Where): { record: RunRecord; moved: boolean } {
  const d = desk(w, 'show')
  try {
    const state = readState(d)
    if (!state.last) throw new Refused('no run yet for this worktree')
    const record = readRun(path.join(d.dir, 'runs', state.last, 'run.json'))
    return { record, moved: scan(d.store, d.root, record.exclude, w.machine).tree !== record.finish.tree }
  } finally {
    d.release()
  }
}
