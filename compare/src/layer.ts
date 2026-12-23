// Layers: packages installed once, outside every cell, and copied into each. A layer is found by a
// key made of what the install was given. The key says nothing of the bytes: those have a digest,
// taken after the install and again before a run uses the layer. One that is not as it was digested
// is removed and installed again.
//
// The install runs in a folder of the run's work folder that holds the recipe's manifests and nothing
// else of the project, so it can read no file of the project the recipe does not name, and finds no
// package in a folder above. What it made is then put into the layer, so an install that failed or was
// killed leaves nothing there.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { textOf } from './capture.ts'
import { command, environment, lastLine, npmOf, resolved } from './command.ts'
import type { Exit } from './command.ts'
import { contentsOf, digestOf, sha256 } from './digest.ts'
import type { Row } from './digest.ts'
import { bring, kindAt, removed, removeFolder, Unsupported } from './folder.ts'
import type { Store } from './git.ts'
import type { Recipe } from './recipe.ts'
import { inStore } from './record.ts'
import type { Log, Package } from './record.ts'
import { listTree, readBlobs } from './units.ts'
import { writeJson } from './where.ts'
import type { Env } from './where.ts'

const FORMAT = 1
const KEPT_OUTPUT = 64 * 1024

/** `rows`: what is in each of `packages`, in their order. `install`: the id of the install that made them. */
export type Layer = { key: string; install: string; tree: string; packages: Package[]; rows: Row[][] }
/** `said`: what the developer should know of it. */
// `key` and `install` of a failure: the layer that was not had, and the install that was to make it.
export type Prepared = { layer: Layer; said: string | null } | { failed: string; key: string; install: string }

type Kept = { format: number; key: string; install: string; packages: Package[] }

// The recipe's install with the manifests of one tree. Everything the key is made of is in here.
function inputsOf(recipe: Recipe, manifests: [path: string, blob: string | null][], run: string): unknown[] {
  const install = recipe.install as string[]
  const [program] = install as [string]
  const installer = program === 'node' ? ['node', process.version] : program === 'npm' ? ['npm', npmOf().version] : ['other', program]
  // An install that reads the environment, or is another program, has inputs no key can hold: its layer
  // is this run's alone.
  const scope = recipe.env.length || installer[0] === 'other' ? run : null
  return ['centimanus-layer', FORMAT, install, installer, manifests, recipe.packages, recipe.env, process.version, process.platform, process.arch, scope]
}

export const keyOf = (inputs: unknown[]): string => sha256(JSON.stringify(inputs))

function folders(tree: string, names: string[]): void {
  for (const name of names) {
    const kind = kindAt(tree, name)
    if (kind === 'link') throw new Unsupported(`unsupported link ${name}`)
    if (kind !== 'folder') throw new Unsupported(`it did not make the folder ${name}`)
  }
}

// The packages as they are on disk now, or an `Unsupported` that says why they cannot be told.
function look(tree: string, names: string[]): { packages: Package[]; rows: Row[][] } {
  folders(tree, names)
  const found = names.map((name) => contentsOf(tree, path.join(tree, name)))
  return { packages: found.map((c, i) => ({ path: names[i] as string, ...digestOf(c) })), rows: found.map((c) => c.rows) }
}

/** Gives the layer for a tree, installed if it is not there. Each is looked at once in a run, and an install that failed is not tried again in it. */
export function layersFor(ask: { store: Store; recipe: Recipe; env: Env; run: string; work: string; dir: string; log: Log }): (tree: string) => Promise<Prepared> {
  const { store, recipe, log } = ask
  const done = new Map<string, Prepared>()
  let installs = 0

  // A layer that is there and holds the bytes it was digested with; or why it cannot be used.
  const held = (key: string, folder: string): Layer | { why: string } => {
    let kept: Kept
    try {
      kept = JSON.parse(fs.readFileSync(path.join(folder, 'layer.json'), 'utf8')) as Kept
    } catch (e) {
      return { why: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'an install that did not end had left them' : 'their layer.json could not be read' }
    }
    if (kept?.format !== FORMAT || kept.key !== key || typeof kept.install !== 'string' || !Array.isArray(kept.packages)) return { why: 'their layer.json is not of this layer' }
    const tree = path.join(folder, 'tree')
    try {
      const { packages, rows } = look(tree, recipe.packages)
      const other = packages.find((p, i) => p.sha256 !== kept.packages[i]?.sha256 || p.path !== kept.packages[i]?.path)
      return other ? { why: `${other.path} was not as it had been installed` } : { key, install: kept.install, tree, packages, rows }
    } catch (e) {
      if (e instanceof Unsupported) return { why: `they were not as they had been installed (${e.message})` }
      throw e
    }
  }

  // Runs the install, and gives its id, why it failed, and its folder when that is still there. `why`
  // null: the layer is there.
  const install = async (key: string, inputs: unknown[], folder: string, files: [string, Buffer][]): Promise<{ id: string; why: string | null; left: string | null }> => {
    const id = `${ask.run}/install-${++installs}`
    const from = path.join(ask.work, 'installing', `${key}-${crypto.randomBytes(6).toString('hex')}`)
    fs.mkdirSync(from, { recursive: true })
    for (const [name, bytes] of files) {
      fs.mkdirSync(path.dirname(path.join(from, name)), { recursive: true })
      fs.writeFileSync(path.join(from, name), bytes)
    }
    const argv = resolved(recipe.install as string[])
    const start = new Date().toISOString()
    log({ kind: 'install-start', id, run: ask.run, layer: key, at: start })
    const ran = await command(argv, from, environment(recipe.env, ask.env, from), recipe.timeoutMs)
    const end = new Date().toISOString()

    let made: Package[] | null = null
    let why = failure(ran)
    if (why === null) {
      try {
        const tree = path.join(folder, 'tree')
        folders(from, recipe.packages)
        bring(from, tree, recipe.packages)
        // Where they live from here on.
        made = look(tree, recipe.packages).packages
      } catch (e) {
        removeFolder(folder)
        if (!(e instanceof Unsupported)) throw e
        why = `the install: ${e.message}`
      }
    }
    const left = removed(from) ? null : from
    // What it said is kept with the run, good or failed, and no file of it is ever written again: a
    // layer installed again at one key is another install.
    const [out, err] = [path.join(ask.dir, `install-${installs}.out`), path.join(ask.dir, `install-${installs}.err`)]
    fs.writeFileSync(out, Buffer.from(ran.stdout).subarray(-KEPT_OUTPUT), { flag: 'wx' })
    fs.writeFileSync(err, Buffer.from(ran.stderr).subarray(-KEPT_OUTPUT), { flag: 'wx' })
    if (why !== null) why += `; its output: ${out} and ${path.basename(err)}`
    log({ kind: 'install', id, run: ask.run, layer: key, start, end, ms: ran.ms, argv, exit: ran.code, timedOut: ran.timedOut, keyInputs: inputs, packages: made, out: inStore(store, out), err: inStore(store, err) })
    // Last: a layer with this file is whole, and nothing writes under its tree from here on.
    if (made) writeJson(path.join(folder, 'layer.json'), { format: FORMAT, key, install: id, packages: made } satisfies Kept)
    return { id, why, left }
  }

  const prepare = async (key: string, inputs: unknown[], files: () => [string, Buffer][]): Promise<Prepared> => {
    const folder = path.join(store.dir, 'layers', key)
    let said: string | null = null
    if (fs.existsSync(folder)) {
      const had = held(key, folder)
      if (!('why' in had)) return { layer: had, said }
      said = `its packages were installed again: ${had.why}`
      removeFolder(folder)
    }
    const { id, why, left } = await install(key, inputs, folder, files())
    // Something it started may hold it. The next run removes it.
    const stays = left === null ? null : `the install's folder could not be removed: ${left}`
    if (why !== null) return { failed: stays === null ? why : `${why}; ${stays}`, key, install: id }
    const layer = held(key, folder)
    if (!('why' in layer)) return { layer, said: [said, stays].filter((s) => s !== null).join('; ') || null }
    removeFolder(folder)
    return { failed: `the install ended, and then ${layer.why}: something it started may still be writing`, key, install: id }
  }

  return async (tree) => {
    const all = listTree(store, tree)
    const blobs = new Map([...all].map(([name, { oid }]) => [textOf(name), oid]))
    const manifests = recipe.manifests.map((name): [string, string | null] => [name, blobs.get(name) ?? null])
    const inputs = inputsOf(recipe, manifests, ask.run)
    const key = keyOf(inputs)
    const found = done.get(key)
    // Said once, in the row of the first cell it was for.
    if (found) return 'layer' in found ? { layer: found.layer, said: null } : found
    const prepared = await prepare(key, inputs, () => {
      const there = manifests.filter((m): m is [string, string] => m[1] !== null)
      const files: [string, Buffer][] = []
      readBlobs(store, there.map(([, oid]) => oid), (bytes, i) => files.push([(there[i] as [string, string])[0], Buffer.from(bytes)]))
      return files
    })
    done.set(key, prepared)
    return prepared
  }
}

function failure(ran: Exit): string | null {
  if (ran.timedOut) return 'the install timed out'
  if (ran.code === null) return `the install: ${ran.error}`
  const error = lastLine(ran.stderr)
  return ran.code === 0 ? null : `the install exited ${ran.code}${error ? `: ${error}` : ''}`
}
