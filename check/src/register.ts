// What a registration says, worked out from the folder and the recipe in it. It only reads.

import fs from 'node:fs'
import path from 'node:path'
import { resolved } from '../../compare/src/command.ts'
import { contentsOf, fileDigest } from '../../compare/src/digest.ts'
import { fromTop, kindAt } from '../../compare/src/folder.ts'
import { readRecipe } from '../../compare/src/recipe.ts'
import type { Recipe } from '../../compare/src/recipe.ts'
import { inside, realPath } from '../../compare/src/where.ts'
import type { Approval, Limits, Sha } from './journal.ts'
import { Refusal } from './store.ts'

export const LIMITS = { captureMs: 30_000, totalMs: 15 * 60_000 }
const CHECK_MS = 60_000

const unsupported = (why: string): never => {
  throw new Refusal('recipe-unsupported', why)
}

// The files at a pinned path, as the disk spells them. No link is gone through.
function filesAt(root: string, pin: string): Sha[] {
  const kind = kindAt(root, pin)
  if (kind === 'missing') return unsupported(`it pins ${pin}, which is not there`)
  if (kind === 'link' || kind === 'other') return unsupported(`it pins ${pin}, which is ${kind === 'link' ? 'a link, or behind one' : 'no file'}`)
  const at = fs.realpathSync.native(path.join(root, pin))
  if (kind === 'file') return [{ path: fromTop(root, at), sha256: fileDigest(at).sha256 }]
  try {
    const { rows } = contentsOf(at, at)
    const link = rows.find((row) => row[1] === 'link')
    if (link) return unsupported(`it pins ${pin}, which holds a link: ${link[0]}`)
    const files = rows.flatMap((row) => (row[1] === 'file' ? [{ path: `${fromTop(root, at)}/${row[0]}`, sha256: row[2] as string }] : []))
    return files.length ? files : unsupported(`it pins ${pin}, which holds no file`)
  } catch (e) {
    return unsupported(e instanceof Refusal ? e.message : `it pins ${pin}, which cannot be read: ${(e as Error).message}`)
  }
}

const byPath = (a: Sha, b: Sha): number => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8'))

// Holds a recipe to the one form there is: one Node judge that is pinned, and nothing made before it.
function hold(recipe: Recipe, judge: Sha[]): void {
  const made = Object.entries({ install: recipe.install !== null, packages: recipe.packages.length > 0, build: recipe.build !== null, artifacts: recipe.artifacts.length > 0 }).find(([, there]) => there)
  if (made) unsupported(`it has "${made[0]}", and that is left out of this version: only a check with no install and no build can be registered`)
  const [program, ...args] = recipe.check
  if (program !== 'node') unsupported(`its check starts "${program}", and the check is one Node judge: "node", then its script`)
  const at = args.findIndex((a) => !a.startsWith('-'))
  const option = args.slice(0, at < 0 ? args.length : at).find((a) => !/^--disable-warning=./.test(a))
  if (option !== undefined) unsupported(`its check gives Node "${option}", and before the script only --disable-warning=<name> is allowed`)
  if (at < 0) unsupported('its check names no script')
  const script = (args[at] as string).replace(/^\.\//, '')
  if (!judge.some((f) => f.path === script)) unsupported(`its script "${script}" is not a pinned file, spelled from the top of the folder as the folder spells it`)
  const reaching = recipe.env.find((name) => ['NODE_OPTIONS', 'NODE_PATH'].includes(name.toUpperCase()))
  if (reaching !== undefined) unsupported(`it hands the judge ${reaching}, which changes what Node runs`)
  if (!Number.isInteger(recipe.timeoutMs) || recipe.timeoutMs > CHECK_MS) unsupported(`its "timeoutMs" is ${recipe.timeoutMs}, and it is a whole number, ${CHECK_MS} at the most`)
}

// A path of `--leave`: exact, from the top, with slashes.
function leaving(given: string): string {
  const p = path.posix.normalize(given.replaceAll('\\', '/')).replace(/\/$/, '')
  if (['', '.', '..'].includes(p) || p.startsWith('../') || path.isAbsolute(given) || p.startsWith('/')) throw new Refusal('usage', `--leave takes a path from the top of the folder, not "${given}"`)
  return p
}

/** What would be approved as the folder is now, and the recipe as it was read for it. */
export function approvalFor(ask: { root: string; name: string; recipe: string; leave: string[]; limits: Partial<Limits> }): { would: Approval; recipe: Recipe } {
  const { root, name } = ask
  const at = realPath(path.resolve(root, ask.recipe))
  if (!inside(root, at)) unsupported(`the recipe ${at} is not inside ${root}`)
  const rel = fromTop(root, at)
  if (kindAt(root, rel) !== 'file') unsupported(`the recipe ${at} is no file`)
  let recipe: Recipe
  try {
    recipe = readRecipe(at)
  } catch (e) {
    return unsupported((e as Error).message)
  }
  if (!recipe.pinned.length) unsupported('the recipe pins no file: name the judge under "pinned"')
  const files = new Map(recipe.pinned.flatMap((pin) => filesAt(root, pin)).map((f) => [f.path, f]))
  const judge = [...files.values()].sort(byPath)
  hold(recipe, judge)
  const would: Approval = {
    root,
    name,
    recipe: { path: rel, sha256: recipe.sha256 },
    judge,
    policy: { exclude: recipe.exclude, leave: [...new Set(ask.leave.map(leaving))].sort() },
    limits: { captureMs: ask.limits.captureMs ?? LIMITS.captureMs, totalMs: ask.limits.totalMs ?? LIMITS.totalMs, checkMs: recipe.timeoutMs },
    argv: resolved(recipe.check),
    env: recipe.env,
  }
  return { would, recipe }
}
