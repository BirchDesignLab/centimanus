// Running one cell: its tree checked out into a fresh folder of its own, a copy of the installed
// packages put in when the recipe names an install, then the recipe's build and check, each a new process with that folder to work in, a timeout, and only the environment
// the recipe names. A check says its verdict: its last line of standard output is a JSON object
// with "verdict": "pass" or "fail", and the exit code agrees (0 or 1). Anything else is "crashed",
// since Node exits 1 on an error nobody caught.

import fs from 'node:fs'
import path from 'node:path'
import { command, environment, lastLine, MAX_OUTPUT_MB, resolved } from './command.ts'
import type { Exit } from './command.ts'
import { contentsOf, since } from './digest.ts'
import type { Row, Since } from './digest.ts'
import { copyFolder, fromTop, kindAt, linkInside, removeFolder, targetIn, Unsupported } from './folder.ts'
import { git, withScratch } from './git.ts'
import type { Store } from './git.ts'
import { artifactSince, keepArtifact, missing } from './kept.ts'
import type { Layer } from './layer.ts'
import { pinnedChange, pinnedIn } from './pinned.ts'
import type { Recipe } from './recipe.ts'
import type { After, Artifact, Attempt, PinnedSeen, Step } from './record.ts'
import type { Env } from './where.ts'

export type Outcome = 'pass' | 'fail' | 'does not build' | 'timed out' | 'crashed' | 'differs between runs' | 'cannot be built' | 'not available' | 'does not install' | 'no artifact' | 'indeterminate'

// `note` is why there is no verdict. `beside` is what else the developer should know of the attempt.
// `packages` is null when the cell was given none and says `refused` when their copy could not be made.
// `build` and `check` are null when they were not started.
export type Ran = {
  outcome: Outcome
  note: string | null
  beside: string[]
  said: (Record<string, unknown> & { verdict: 'pass' | 'fail' }) | null
  stdout: string
  stderr: string
  packages: { copyMs: number; after: After } | { refused: string } | null
  build: Step | null
  artifacts: Artifact[]
  check: Attempt['check']
  pinnedSeen: PinnedSeen | null
}

/** An attempt that came to its outcome before anything of it ran. */
export const unrun = (outcome: Outcome, note: string | null): Ran => ({ outcome, note, beside: [], said: null, stdout: '', stderr: '', packages: null, build: null, artifacts: [], check: null, pinnedSeen: null })

const stepOf = (argv: string[], ran: Exit): Step => ({ argv, exit: ran.code, ms: ran.ms, timedOut: ran.timedOut })

/** Writes a tree's files into a folder that does not exist yet. */
export function checkout(store: Store, tree: string, folder: string): void {
  fs.mkdirSync(path.dirname(folder), { recursive: true })
  fs.mkdirSync(folder)
  withScratch(store, (index) => {
    const ask = { index, workTree: folder }
    git(store, ['read-tree', tree], ask)
    git(store, ['checkout-index', '-a', '-f', `--prefix=${folder.split(path.sep).join('/')}/`], ask)
  })
}

// The object on the last line, when it gives a verdict.
function saidBy(stdout: string): Ran['said'] {
  try {
    const value = JSON.parse(stdout.trimEnd().split('\n').at(-1) ?? '') as Record<string, unknown> | null
    return value && (value.verdict === 'pass' || value.verdict === 'fail') ? (value as Ran['said']) : null
  } catch {
    return null
  }
}

function judged(argv: string[], checked: Exit): Ran {
  const said = saidBy(checked.stdout)
  const ran = (outcome: Outcome, note: string | null): Ran => ({
    ...unrun(outcome, note),
    beside: checked.cut.map((name) => `its ${name} was over ${MAX_OUTPUT_MB} MB and only its end was kept`),
    said,
    stdout: checked.stdout,
    stderr: checked.stderr,
    check: { ...stepOf(argv, checked), verdict: said?.verdict ?? null },
  })
  if (checked.timedOut) return ran('timed out', 'the check')
  if (checked.code === 0 && said?.verdict === 'pass') return ran('pass', null)
  if (checked.code === 1 && said?.verdict === 'fail') return ran('fail', null)
  if (checked.code === null) return ran('crashed', checked.error ?? 'the check was ended')
  const error = lastLine(checked.stderr)
  return ran('crashed', `exit ${checked.code}${said ? ` with the verdict "${said.verdict}"` : ' and no verdict line'}${error ? `: ${error}` : ''}`)
}

// `changed` says, at the moment it is asked, the first path where the cell does not have what is
// pinned as its tree has it.
async function attempt(store: Store, folder: string, recipe: Recipe, given: Env, changed: () => string | null): Promise<Ran> {
  let built: Pick<Ran, 'build' | 'stdout' | 'stderr'> = { build: null, stdout: '', stderr: '' }
  if (recipe.build) {
    const argv = resolved(recipe.build)
    const { stdout, stderr, ...exit } = await command(argv, folder, given, recipe.timeoutMs)
    built = { build: stepOf(argv, { ...exit, stdout, stderr }), stdout, stderr }
    const ran = (outcome: Outcome, note: string | null): Ran => ({ ...unrun(outcome, note), ...built })
    if (exit.timedOut) return ran('timed out', 'the build')
    if (exit.code === null) return ran('crashed', `the build: ${exit.error}`)
    if (exit.code !== 0) return ran('does not build', lastLine(stderr))
  }
  // Kept before the check, which can change them.
  const lacks: string[] = []
  const artifacts = recipe.artifacts.map((name) => {
    try {
      const made = keepArtifact(store, folder, name)
      if (made.refused !== undefined) lacks.push(`${made.refused}: ${made.kind === 'link' ? 'a link is not followed' : 'what holds a link is not kept'}`)
      else if (made.kind === 'missing') lacks.push(`${name} is not there after the build`)
      return made
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e
      lacks.push(e.message)
      return missing(name)
    }
  })
  if (lacks.length) return { ...unrun('no artifact', lacks.join(', ')), ...built, artifacts }
  // Last before the check: a build can have put another judge where the pinned one was.
  const before = changed()
  if (before !== null) return { ...unrun('indeterminate', `the build changed what is pinned: ${before}, so the check did not run`), ...built, artifacts, pinnedSeen: { beforeCheck: 'changed', afterCheck: null, first: before } }
  const argv = resolved(recipe.check)
  const checked = await command(argv, folder, given, recipe.timeoutMs)
  const first = changed()
  const pinnedSeen: PinnedSeen = { beforeCheck: 'same', afterCheck: first === null ? 'same' : 'changed', first }
  let ran = judged(argv, checked)
  // Whatever it said: what judged is not what is on record.
  if (first !== null) ran = { ...ran, outcome: 'indeterminate', note: `the check changed what is pinned: ${first}; otherwise ${ran.outcome}${ran.note === null ? '' : ` (${ran.note})`}` }
  const after = artifacts.map((a) => ({ ...a, afterCheck: artifactSince(folder, a) }))
  const touched = after.filter((a) => a.afterCheck !== 'same').map((a) => `the check ${a.afterCheck === 'gone' ? 'removed' : 'changed'} ${a.path}, which the build had made`)
  return { ...ran, build: built.build, artifacts: after, pinnedSeen, beside: [...ran.beside, ...touched] }
}

/** Puts the packages of a layer into a cell: the bytes, and each link made again to the same place in the cell. */
export function copyPackages(layer: Layer, folder: string): void {
  const links: { made: string; to: string }[] = []
  for (const { path: name } of layer.packages) {
    const to = path.join(folder, name)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    copyFolder(layer.tree, path.join(layer.tree, name), to, (at, made) => {
      const target = targetIn(layer.tree, at)
      if (target === null) {
        const what = `unsupported link ${fromTop(layer.tree, at)}`
        throw new Unsupported(`${what}: it points outside`, what)
      }
      links.push({ made, to: target })
    })
  }
  // Last, when what they point at is there: Windows has one kind of link for a folder and one for a file.
  for (const { made, to } of links) linkInside(folder, made, path.join(folder, to), isFolder(path.join(folder, to)) ?? isFolder(path.join(layer.tree, to)) ?? true)
}

// null: nothing is there, or nothing that can be told.
function isFolder(place: string): boolean | null {
  try {
    return fs.statSync(place).isDirectory()
  } catch {
    return null
  }
}

// What became of a cell's packages, by their paths from the top of the tree.
function packagesSince(layer: Layer, folder: string): Since {
  const all: Since = { new: [], changed: [], gone: [] }
  layer.packages.forEach(({ path: name }, i) => {
    const was = layer.rows[i] as Row[]
    // Taken away, or something else in its place: all that was in it is gone.
    const found = kindAt(folder, name) === 'folder' ? since(was, contentsOf(folder, path.join(folder, name), true).rows) : { new: [], changed: [], gone: was.length ? was.map((r) => r[0]) : [''] }
    for (const what of ['new', 'changed', 'gone'] as const) for (const at of found[what]) all[what].push(at ? `${name}/${at}` : name)
  })
  return all
}

// The build or the check changed the packages it ran on: what the check saw is not what is on record.
function indeterminate(ran: Ran, { changed, gone }: Since): Ran {
  const first = changed.length ? `${changed[0]} was changed` : `${gone[0]} is gone`
  const more = changed.length + gone.length - 1
  return { ...ran, outcome: 'indeterminate', note: `the build or the check changed the packages it ran on: ${first}${more ? `, and ${more} more` : ''}; otherwise ${ran.outcome}${ran.note === null ? '' : ` (${ran.note})`}` }
}

async function inFolder(store: Store, folder: string, recipe: Recipe, given: Env, layer: Layer | null, changed: () => string | null): Promise<Ran> {
  if (!layer) return await attempt(store, folder, recipe, given, changed)
  const started = performance.now()
  try {
    copyPackages(layer, folder)
  } catch (e) {
    if (e instanceof Unsupported) return { ...unrun('does not install', e.message), packages: { refused: e.refused } }
    throw e
  }
  const copyMs = Math.round(performance.now() - started)
  const ran = await attempt(store, folder, recipe, given, changed)
  const all = packagesSince(layer, folder)
  const after: After = { new: all.new.length, changed: all.changed.length, gone: all.gone.length, first: all.changed[0] ?? all.gone[0] ?? all.new[0] ?? null }
  return { ...(after.changed || after.gone ? indeterminate(ran, all) : ran), packages: { copyMs, after } }
}

// Whether the folder is gone. A program the check left behind can hold a file in it.
function removed(folder: string): boolean {
  try {
    removeFolder(folder)
    return true
  } catch {
    return false
  }
}

/** `pins`: the paths that judge, the recipe's own among them when it is in the tree. */
export async function runCell(store: Store, tree: string, folder: string, recipe: Recipe, env: Env, layer: Layer | null, pins: string[]): Promise<Ran> {
  const given = environment(recipe.env, env, folder)
  let ran: Ran
  try {
    checkout(store, tree, folder)
    const held = pinnedIn(store, tree, pins)
    ran = await inFolder(store, folder, recipe, given, layer, () => pinnedChange(folder, pins, held))
  } catch (e) {
    removed(folder)
    throw e
  }
  return removed(folder) ? ran : { ...ran, beside: [...ran.beside, `its folder could not be removed: ${folder}`] }
}
