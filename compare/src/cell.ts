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
import type { Layer } from './layer.ts'
import type { Recipe } from './recipe.ts'
import type { Env } from './where.ts'

export type Outcome = 'pass' | 'fail' | 'does not build' | 'timed out' | 'crashed' | 'differs between runs' | 'cannot be built' | 'not available' | 'does not install' | 'indeterminate'

// `note` is why there is no verdict. `beside` is what else the developer should know of the attempt.
export type Ran = { outcome: Outcome; note: string | null; beside: string[]; said: Record<string, unknown> | null; stdout: string; stderr: string }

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
function saidBy(stdout: string): (Record<string, unknown> & { verdict: 'pass' | 'fail' }) | null {
  try {
    const value = JSON.parse(stdout.trimEnd().split('\n').at(-1) ?? '') as Record<string, unknown> | null
    return value && (value.verdict === 'pass' || value.verdict === 'fail') ? (value as Record<string, unknown> & { verdict: 'pass' | 'fail' }) : null
  } catch {
    return null
  }
}

function judged(checked: Exit): Ran {
  const said = saidBy(checked.stdout)
  const ran = (outcome: Outcome, note: string | null): Ran => ({ outcome, note, beside: checked.cut.map((name) => `its ${name} was over ${MAX_OUTPUT_MB} MB and only its end was kept`), said, stdout: checked.stdout, stderr: checked.stderr })
  if (checked.timedOut) return ran('timed out', 'the check')
  if (checked.code === 0 && said?.verdict === 'pass') return ran('pass', null)
  if (checked.code === 1 && said?.verdict === 'fail') return ran('fail', null)
  if (checked.code === null) return ran('crashed', checked.error ?? 'the check was ended')
  const error = lastLine(checked.stderr)
  return ran('crashed', `exit ${checked.code}${said ? ` with the verdict "${said.verdict}"` : ' and no verdict line'}${error ? `: ${error}` : ''}`)
}

async function attempt(folder: string, recipe: Recipe, given: Env): Promise<Ran> {
  if (recipe.build) {
    const built = await command(resolved(recipe.build), folder, given, recipe.timeoutMs)
    const ran = (outcome: Outcome, note: string | null): Ran => ({ outcome, note, beside: [], said: null, stdout: built.stdout, stderr: built.stderr })
    if (built.timedOut) return ran('timed out', 'the build')
    if (built.code === null) return ran('crashed', `the build: ${built.error}`)
    if (built.code !== 0) return ran('does not build', lastLine(built.stderr))
  }
  return judged(await command(resolved(recipe.check), folder, given, recipe.timeoutMs))
}

/** Puts the packages of a layer into a cell: the bytes, and each link made again to the same place in the cell. */
export function copyPackages(layer: Layer, folder: string): void {
  const links: { made: string; to: string }[] = []
  for (const { path: name } of layer.packages) {
    const to = path.join(folder, name)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    copyFolder(layer.tree, path.join(layer.tree, name), to, (at, made) => {
      const target = targetIn(layer.tree, at)
      if (target === null) throw new Unsupported(`unsupported link ${fromTop(layer.tree, at)}: it points outside`)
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

async function inFolder(folder: string, recipe: Recipe, given: Env, layer: Layer | null): Promise<Ran> {
  if (!layer) return await attempt(folder, recipe, given)
  try {
    copyPackages(layer, folder)
  } catch (e) {
    if (e instanceof Unsupported) return { outcome: 'does not install', note: e.message, beside: [], said: null, stdout: '', stderr: '' }
    throw e
  }
  const ran = await attempt(folder, recipe, given)
  const after = packagesSince(layer, folder)
  return after.changed.length || after.gone.length ? indeterminate(ran, after) : ran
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

export async function runCell(store: Store, tree: string, folder: string, recipe: Recipe, env: Env, layer: Layer | null = null): Promise<Ran> {
  const given = environment(recipe.env, env, folder)
  let ran: Ran
  try {
    checkout(store, tree, folder)
    ran = await inFolder(folder, recipe, given, layer)
  } catch (e) {
    removed(folder)
    throw e
  }
  return removed(folder) ? ran : { ...ran, beside: [...ran.beside, `its folder could not be removed: ${folder}`] }
}
