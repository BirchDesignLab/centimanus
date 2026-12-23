// Running one cell: its tree checked out into a fresh folder of its own, then the recipe's build
// and check, each a new process with that folder to work in, a timeout, and only the environment
// the recipe names. A check says its verdict: its last line of standard output is a JSON object
// with "verdict": "pass" or "fail", and the exit code agrees (0 or 1). Anything else is "crashed",
// since Node exits 1 on an error nobody caught.

import fs from 'node:fs'
import path from 'node:path'
import { command, environment, lastLine, MAX_OUTPUT_MB, resolved } from './command.ts'
import type { Exit } from './command.ts'
import { removeFolder } from './folder.ts'
import { git, withScratch } from './git.ts'
import type { Store } from './git.ts'
import type { Recipe } from './recipe.ts'
import type { Env } from './where.ts'

export type Outcome = 'pass' | 'fail' | 'does not build' | 'timed out' | 'crashed' | 'differs between runs' | 'cannot be built' | 'not available' | 'does not install'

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

// Whether the folder is gone. A program the check left behind can hold a file in it.
function removed(folder: string): boolean {
  try {
    removeFolder(folder)
    return true
  } catch {
    return false
  }
}

export async function runCell(store: Store, tree: string, folder: string, recipe: Recipe, env: Env): Promise<Ran> {
  const given = environment(recipe.env, env, folder)
  let ran: Ran
  try {
    checkout(store, tree, folder)
    ran = await attempt(folder, recipe, given)
  } catch (e) {
    removed(folder)
    throw e
  }
  return removed(folder) ? ran : { ...ran, beside: [...ran.beside, `its folder could not be removed: ${folder}`] }
}
