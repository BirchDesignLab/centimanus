// The operations: pin the start, take the finish and list the units since, run the versions, show the
// last run, list the captures. Everything written goes under <data>/compare-2/<key>/, one folder per worktree.
// What older code wrote is under <data>/compare/<key>/, and is only ever read: that code knows other locks.

import fs from 'node:fs'
import path from 'node:path'
import { capture, HEAD, headOf, scan, textOf } from './capture.ts'
import type { Between, Left, Machine } from './capture.ts'
import { attempts } from './attempt.ts'
import type { Cell, Job } from './attempt.ts'
import type { Outcome } from './cell.ts'
import { captures, chainOf, edgesOf, edgesWritten } from './chain.ts'
import type { Captured, Chain, Listed } from './chain.ts'
import { choose } from './choice.ts'
import type { Ask, Choice, Pick, Side } from './choice.ts'
import { resolved } from './command.ts'
import { gitLine, makeStore, openStore, Refused, storeIn } from './git.ts'
import type { Store } from './git.ts'
import { keepRecipe } from './kept.ts'
import { layersFor } from './layer.ts'
import type { Prepared } from './layer.ts'
import type { Match } from './lineage.ts'
import { awaitLock, holderOf, named, noOlderLock, takeLock } from './lock.ts'
import type { Holder } from './lock.ts'
import { pinnedIn, under } from './pinned.ts'
import { readRecipe } from './recipe.ts'
import type { Recipe } from './recipe.ts'
import { interrupted, openLog } from './record.ts'
import { argument, quote, SHELL } from './shell.ts'
import { listTree, units } from './units.ts'
import type { Kind, Range, Unit } from './units.ts'
import { gitFolders, inside, olderPlace, realPath, storePlace, worktreeKey, writeJson } from './where.ts'
import type { Env } from './where.ts'
import { PLACES, takeWork } from './work.ts'
import type { Places, Work } from './work.ts'

export type { Captured, Cell, Listed, Outcome, Pick, Unit }
export { Refused }

// `say` is told what the developer should know of beside the result.
// `machine` is for a test: what it says a capture may not list, look at or open.
export type Where = { root: string; data: string; between?: Between; machine?: Machine; say?: (line: string) => void }
export type RunAsk = Where & Ask & {
  recipe: string
  twice?: boolean
  env?: Env
  // The folder the run's work folder is in, when the developer names one.
  work?: string
  // For a test: where the system's temporary folder is, and what is above a folder.
  places?: Places
  // Called after each cell, so a test can save a file while cells run.
  during?: (cell: string) => void
  // For a test: how long a run waits for the store's lock, at its start and at its end.
  waitMs?: number
}

export type Point = { commit: string; tree: string; at: string }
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
  // The folder the cells were made in and the installs ran in: the store folder, or one elsewhere.
  work: string
  // Every `node_modules` folder and `package.json` file in it and above it, the nearest first.
  above: string[]
  cells: Cell[]
  // Where the run stopped short and why; null: every cell is here.
  stopped: string | null
  dir: string
  ms: { build: number; run: number }
}

type State = { root: string; pin: Point & { exclude: string[] }; finish: Point | null; last: string | null }
// `closed`: the folders compare only reads, the worktree first, all the stores of older code last.
// `older`: the store older code made of this worktree, or null.
type Place = { root: string; dir: string; key: string; closed: string[]; older: string | null }
// `readOnly`: it is the older store, and nothing is written in it.
type Desk = Place & { store: Store; readOnly: boolean; release: () => void }

// How long a run waits for a capture to let the store go.
const WAIT_MS = 60_000

// A change to one of these means other installed packages. With no install in the recipe no cell has any.
const MANIFESTS = /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.(toml|lock)|go\.(mod|sum)|pyproject\.toml|poetry\.lock|uv\.lock|requirements[^/]*\.txt|Gemfile(\.lock)?)$/

const telling = (w: Where): ((line: string) => void) => w.say ?? (() => {})

// Where a command works.
function placeOf(w: Where): Place {
  const root = realPath(w.root)
  const folders = gitFolders(root)
  if (!folders) throw new Refused(`${w.root} is not the top of a git worktree (it has no .git)`)
  const data = realPath(w.data)
  const older = olderPlace(data, root)
  // A linked worktree's git folders are outside it, in the repository it was made from.
  const closed = [root, realPath(folders.own), realPath(folders.common)]
  const within = closed.find((folder) => inside(folder, data))
  if (within !== undefined) {
    throw new Refused(`the data folder ${data} is inside ${within === root ? 'the worktree' : 'the git folder'} ${within}: compare would write where it must only read. Set CENTIMANUS_DATA to a folder outside it`)
  }
  return { root, dir: storePlace(data, root), key: worktreeKey(root), closed: [...closed, realPath(path.dirname(older))], older: fs.existsSync(older) ? older : null }
}

// Only `pin` makes a store, and a watch. A start older code took is not gone on from: that code could be
// at work there, and neither would keep the other out.
function started(at: Place): Place {
  if (fs.existsSync(at.dir)) return at
  if (at.older === null || !fs.existsSync(path.join(at.older, 'state.json'))) throw new Refused(`no start for ${at.root}: pin first`)
  throw new Refused(`the start of ${at.root} was taken by older compare code, in ${at.older}, and this code only reads what is there: \`pin\` again. \`show\` and \`chain\` still read it, unless a lock of that code stands there`)
}

// The store there, under a lock that is already held: whoever asks for one releases it.
function openDesk(at: Place, release: () => void): Desk {
  try {
    return { ...at, store: openStore(at.dir), readOnly: false, release }
  } catch (e) {
    release()
    throw e
  }
}

function deskAt(at: Place, w: Where, command: string): Desk {
  // One laid out another way is refused before a lock is made in it.
  makeStore(at.dir)
  return openDesk(at, takeLock(at.dir, command, telling(w)))
}

const desk = (w: Where, command: string): Desk => deskAt(started(placeOf(w)), w, command)

// For a command that only reads: the older store, as long as there is no start in a new one. No lock is
// taken there. Older code could be at work in it, so where one of its locks stands, before all is read
// or after, the command is refused. There are two looks since either alone can miss one: a command that
// ends as all is read is seen by the first, and one that starts then by the second. The tests find one
// that stands all along, so they see only both of them gone.
function readingDesk(w: Where, command: string): Desk {
  const at = placeOf(w)
  const { older } = at
  if (older === null || ['state.json', 'watch.json'].some((name) => fs.existsSync(path.join(at.dir, name)))) return deskAt(started(at), w, command)
  const release = (): void => noOlderLock(older)
  release()
  telling(w)(`${older} is a store of older compare code: it is read, and nothing is written in it. \`pin\` makes a new one`)
  return { ...at, dir: older, store: storeIn(older), readOnly: true, release }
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
  const d = deskAt(placeOf(w), w, 'pin')
  try {
    if (d.older !== null && !fs.existsSync(stateFile(d.store))) telling(w)(`the store older compare code made stays as it is in ${d.older}, and that code can still read it`)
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
 * `readOnly`: it is the chain of an older store, whose units are known only where they were written down.
 */
export function chain(w: Where): { steps: Step[]; finish: number | null; readOnly: boolean } {
  const d = readingDesk(w, 'chain')
  try {
    const state = readState(d)
    const list = captures(d.store, state.pin.commit, HEAD)
    const finish = state.finish && (list.find((c) => c.commit === state.finish?.commit)?.number ?? null)
    const last = finish ?? 0
    const edges = (d.readOnly ? edgesWritten : edgesOf)(d.store, list.slice(0, last + 1))
    const steps = list.map((c): Step => {
      const found = c.number > last ? null : c.edge === null ? [] : (edges[c.edge - 1] ?? null)
      if (!found) return { ...c, came: null }
      return { ...c, came: { units: found.length, files: [...new Set(found.flatMap((u) => u.files.map((f) => f.path)))] } }
    })
    return { steps, finish, readOnly: d.readOnly }
  } finally {
    d.release()
  }
}

// The pinned files with a hash of each. Every unit that touches one is on in every cell, so every cell
// has them as the finish does.
function judged(d: Desk, finish: string, pinned: string[]): Judge['pinned'] {
  const files = [...pinnedIn(d.store, finish, pinned)]
  const found: Judge['pinned'] = pinned.filter((p) => !files.some(([f]) => under(p, f))).map((p) => ({ path: p, sha256: null }))
  for (const [file, sha256] of files) found.push({ path: file, sha256 })
  return found.sort((a, b) => (a.path < b.path ? -1 : 1))
}

/**
 * Runs the versions of a choice. The store's lock is held while what an earlier run left is removed and all
 * is read, chosen and built, and again for the moment the run becomes the last one. While installs and
 * cells run only `running` is held, so captures land. Then a run writes under `runs/`, `layers/`,
 * `artifacts/` and `recipes/`, adds lines to `executions.jsonl`, and works in its work folder: none of
 * it is anything a capture reads or writes.
 */
export async function run(ask: RunAsk): Promise<RunRecord> {
  const at = started(placeOf(ask))
  makeStore(at.dir)
  const release = takeLock(at.dir, 'run', telling(ask), 'running')
  let work: Work | null = null
  try {
    // A capture has the store for a moment, and beside a watch a run can well start in one.
    const d = openDesk(at, await awaitLock(at.dir, 'run', telling(ask), ask.waitMs ?? WAIT_MS))
    let plan: Plan
    try {
      // Only now is anything swept: a run that gives up waiting for the store has removed nothing.
      work = takeWork({ store: at.dir, key: at.key, closed: at.closed, named: ask.work, places: ask.places ?? PLACES, say: telling(ask) })
      plan = planned(d, ask)
    } finally {
      d.release()
    }
    const record = await cellsOf(d, plan, work, ask)
    writeJson(path.join(plan.dir, 'run.json'), record)
    await land(d, plan, ask)
    if (record.stopped !== null) throw new Error(`the run stopped ${record.stopped}. The ${record.cells.length} cells before it are kept in ${plan.dir}`)
    return record
  } finally {
    work?.release()
    release()
  }
}

// Makes a run the last one, in the state as it is by now: a finish or a pin that came meanwhile stays.
async function land(d: Desk, { id, dir }: Plan, ask: RunAsk): Promise<void> {
  try {
    const release = await awaitLock(d.dir, 'run', telling(ask), ask.waitMs ?? WAIT_MS)
    try {
      writeJson(stateFile(d.store), { ...readState(d), last: id } satisfies State)
    } finally {
      release()
    }
  } catch (e) {
    throw new Error(`the run came to its end and is kept in ${dir}, but could not be made the last run, so \`show\` does not have it: ${(e as Error).message}`)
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
      ...(ask.work === undefined ? [] : ['--work', argument(slashes(ask.work))]),
      ...(ask.twice ? ['--twice'] : []),
    ].join(' ')
  }
}

// All a run is, before anything of it runs. No cell needs the store's lock after this: every version is
// a tree in the store, and nothing there is ever changed or removed.
type Plan = {
  id: string
  dir: string
  start: State['pin']
  finish: Point
  recipe: Recipe
  since: Chain
  chosen: Choice
  pins: string[]
  judge: Judge
  versions: { name: string; made: ReturnType<Chain['build']> }[]
  // How long the versions took to build.
  ms: number
}

// Under the store's lock: every refusal is made here.
function planned(d: Desk, ask: RunAsk): Plan {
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

  // A version holds files of the start and of the units, and no others. So does every capture: each is
  // the one before it with its units on.
  const files = [...[...listTree(d.store, state.pin.tree).keys()].map(textOf), ...found.flatMap((u) => u.files.map((f) => f.path))]
  for (const folder of recipe.packages) {
    const kept = files.find((f) => under(folder, f) || under(f, folder))
    if (kept !== undefined) throw new Refused(`"packages" names ${folder}, and a capture holds ${kept}: the install makes that folder, so nothing captured can stand there`)
  }
  // Nor where the build is to make something: a captured file would be kept as what the build made.
  const holds = (artifact: string, held: string[]): string | undefined => held.find((f) => under(artifact, f) || under(f, artifact))
  for (const artifact of recipe.artifacts) {
    if (holds(artifact, files) === undefined) continue
    // Only a refusal lists the captures, to name the first that holds it: each tree once.
    const listed = new Set<string>()
    for (const { number, tree } of since.captures) {
      if (listed.has(tree)) continue
      listed.add(tree)
      const kept = holds(artifact, [...listTree(d.store, tree).keys()].map(textOf))
      if (kept !== undefined) throw new Refused(`"artifacts" names ${artifact}, and a capture holds ${kept} (capture ${number}): the build makes that, so nothing captured can stand there. Leave the path out of the repository (ignore it), or do not name it as an artifact`)
    }
  }

  const judge: Judge = { recipe: { path: ownName ?? own, sha256: recipe.sha256 }, pinned: judged(d, finish.tree, pinned) }

  // Every unit gives the finish and none the start, or no version between them can be trusted.
  for (const [ids, tree, what] of [[found.map((u) => u.id), finish.tree, `all ${found.length} units laid on the start do not give the finish tree`], [[], state.pin.tree, 'the start with no unit laid on it does not give its own tree']] as const) {
    const made = since.build([...ids])
    if (!('tree' in made) || made.tree !== tree) throw new Refused(`${what}, so no version can be trusted (${'cannot' in made ? made.cannot : `${made.tree} for ${tree}`})`)
  }

  const started = Date.now()
  const versions = chosen.versions.map(({ name, ids }) => ({ name, made: since.build(ids) }))
  const ms = Date.now() - started

  const id = `${new Date().toISOString().replace(/[-:.]/g, '')}-${process.pid}`
  const dir = path.join(d.dir, 'runs', id)
  fs.mkdirSync(dir, { recursive: true })
  return { id, dir, start: state.pin, finish, recipe, since, chosen, pins: pinned, judge, versions, ms }
}

async function cellsOf(d: Desk, plan: Plan, work: Work, ask: RunAsk): Promise<RunRecord> {
  const { id, dir, start, finish, recipe, since, chosen, judge } = plan
  const cells: Cell[] = []
  const ms = { build: plan.ms, run: 0 }
  const cellsOfRun = path.join(work.dir, 'cells', id)
  fs.mkdirSync(cellsOfRun, { recursive: true })
  const store: Store = { ...d.store, scratch: cellsOfRun }
  const log = openLog(store)
  const job: Job = { store, recipe, env: ask.env ?? process.env, run: id, work: work.dir, above: work.above, cells: cellsOfRun, dir, kept: keepRecipe(store, recipe), pins: plan.pins, pinned: judge.pinned, log }
  const layerFor = recipe.install && layersFor(job)
  const cell = async ({ name, made }: Plan['versions'][number]): Promise<Cell> => {
    const none = { name, tree: null, summary: null, trace: null, attempts: [] }
    if ('cannot' in made) return { ...none, outcome: 'cannot be built', note: made.cannot }
    const changed = made.changed.filter((file) => MANIFESTS.test(file))
    const [manifest] = changed
    if (!layerFor && manifest !== undefined) return { ...none, tree: made.tree, outcome: 'not available', note: `${manifest} changed, and no cell has other installed packages` }
    const beside: string[] = []
    let prepared: Prepared | null = null
    const ran = Date.now()
    if (layerFor) {
      const unread = changed.filter((file) => !recipe.manifests.includes(file))
      if (unread.length) beside.push(`${unread.join(', ')} changed, and the recipe does not list ${unread.length > 1 ? 'them' : 'it'} in its manifests: the install did not read ${unread.length > 1 ? 'them' : 'it'}`)
      prepared = await layerFor(made.tree)
      if ('layer' in prepared && prepared.said !== null) beside.push(prepared.said)
    }
    const row = await attempts(job, name, made.tree, prepared, ask.twice === true, beside)
    ms.run += Date.now() - ran
    return row
  }
  // Trouble that is no outcome of a cell ends the run there. The cells before it stand.
  let stopped: string | null = null
  for (const version of plan.versions) {
    try {
      cells.push(await cell(version))
    } catch (e) {
      stopped = `at ${version.name}: ${(e as Error).message}`
      break
    }
    ask.during?.(version.name)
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
  return {
    id,
    at: new Date().toISOString(),
    root: d.root,
    start: { commit: start.commit, tree: start.tree, at: start.at },
    finish,
    captures: since.captures.length,
    a: chosen.a.map((u) => u.id),
    b: chosen.b.map((u) => u.id),
    s: numbers(chosen.s),
    off: numbers(chosen.off),
    held: chosen.s.length,
    top: chosen.top,
    requires: { a: outside(chosen.a), b: outside(chosen.b) },
    inferred: since.units.filter((u) => u.inferred && on.has(u.id)).map((u) => u.id),
    units: since.units.map(({ files, edge, ...u }) => ({ ...u, place: places.get(u.id) ?? null })),
    exclude: start.exclude,
    twice: ask.twice === true,
    judge,
    work: work.dir,
    above: work.above,
    cells,
    stopped,
    dir,
    ms,
  }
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

/** The store folder of a run: its cells were made there when its work folder is this one. */
export const storeOf = (r: { dir: string }): string => path.dirname(path.dirname(r.dir))

// A run of the first step, which knew no chain: its units are one diff, numbered from each file's top.
type Older = Omit<RunRecord, 'units'> & { units: (Omit<Held, 'range' | 'capture' | 'requires' | 'match' | 'depends' | 'inferred' | 'place'> & Partial<Held>)[] }

function readRun(file: string): RunRecord {
  const r = JSON.parse(fs.readFileSync(file, 'utf8')) as RunRecord | Older
  // A run from before what ran was written down, or what was above its cells, or where they were made.
  for (const c of r.cells) c.attempts ??= []
  r.above ??= []
  r.work ??= storeOf(r)
  if (r.s) return r as RunRecord
  const s = r.units.map((u) => u.id).filter((x) => !r.a.includes(x) && !r.b.includes(x))
  return { ...r, captures: 2, s, off: [], top: null, requires: { a: [], b: [] }, inferred: [], units: r.units.map((u) => ({ range: null, capture: 1, requires: [], match: null, depends: [], inferred: false, place: u.id, ...u })) }
}

/** Something that started in any run of this worktree and has no end. */
export type Interrupted = { id: string; at: string }

export const interruptedLine = (i: Interrupted): string => `interrupted: ${i.id}, started ${i.at}, has no end`

export const onLine = (on: Holder): string => `a run is on now: ${named(on)}`

// What has no end, and who has a run on. What that one started is under way, not interrupted: it is the
// only run there is, so all that began since it took its lock is its own. The lock is looked at before
// the lines are read and after, since a run can begin or end meanwhile.
function underWay(d: Desk): { cut: Interrupted[]; on: Holder | null } {
  const before = holderOf(d.dir, 'running')
  const open = interrupted(d.store)
  const on = holderOf(d.dir, 'running')
  const since = before ?? on
  return { cut: open.filter((i) => since === null || i.at < since.at), on }
}

/**
 * The last run on record, whether the worktree still holds what it was made for, all that was
 * interrupted, and who has a run on now. `moved` null: not known, for a look would write in an older store.
 */
export function show(w: Where): { record: RunRecord; moved: boolean | null; interrupted: Interrupted[]; on: Holder | null } {
  const d = readingDesk(w, 'show')
  try {
    const state = readState(d)
    const { cut, on } = underWay(d)
    if (!state.last) throw new Refused([cut.length ? 'no run of this worktree came to its end' : 'no run yet for this worktree', ...cut.map(interruptedLine), ...(on ? [onLine(on)] : [])].join('. '))
    const record = readRun(path.join(d.dir, 'runs', state.last, 'run.json'))
    return { record, moved: d.readOnly ? null : scan(d.store, d.root, record.exclude, w.machine).tree !== record.finish.tree, interrupted: cut, on }
  } finally {
    d.release()
  }
}
