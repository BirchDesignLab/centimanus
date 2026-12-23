// Where a run makes its cells and runs its installs: its work folder. Node looks for a package in the
// `node_modules` of every folder above the file that asks, and takes a file's `type` and `imports` from
// the nearest `package.json` above it, and npm works in the nearest folder with either. So a cell below
// someone's checkout could run on what it does not hold, and nothing would record what that gave. The
// work folder is the store folder when neither is above that, else a folder for this worktree under the
// system's temporary one, else the store all the same, with a warning. Or it is the one the developer
// names.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { kindAt, removed } from './folder.ts'
import { Refused } from './git.ts'
import { takeLock } from './lock.ts'
import { inside, realPath } from './where.ts'

const TRIES = 5
const WAIT_MS = 20

/** What a run asks of the machine to find its work folder. A test gives its own, so it does not hang on what this machine has above its temporary folder. */
export type Places = { temp: string; above: (folder: string) => string[] }
export const PLACES: Places = { temp: os.tmpdir(), above: packagesAbove }

/** `above`: every `node_modules` folder and `package.json` file in it and above it, the nearest first. */
export type Work = { dir: string; above: string[]; release: () => void }

/** Every `node_modules` folder and `package.json` file in a folder and in those above it, the nearest first. */
export function packagesAbove(folder: string): string[] {
  const found: string[] = []
  for (let at = folder; ; at = path.dirname(at)) {
    for (const [name, isFolder] of [['node_modules', true], ['package.json', false]] as const) {
      const file = path.join(at, name)
      try {
        const stat = fs.statSync(file)
        if (isFolder ? stat.isDirectory() : stat.isFile()) found.push(file)
      } catch {
        // none, or none that can be looked at
      }
    }
    if (path.dirname(at) === at) return found
  }
}

const codeOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? ''

// What an earlier run left where a run makes its folders: it was killed, or a program it started held
// one. Nothing else of a work folder is looked at. A link in the place of either is not gone through.
function leftIn(work: string): string[] {
  return ['cells', 'installing'].flatMap((part) => {
    if (kindAt(work, part) !== 'folder') return []
    try {
      return fs.readdirSync(path.join(work, part)).map((name) => path.join(work, part, name))
    } catch (e) {
      // The end of a run removed it, empty, since the look.
      if (codeOf(e) === 'ENOENT') return []
      throw e
    }
  })
}

// Removes a folder that holds nothing, and no other: by `rmdir`, which takes nothing with it.
function removeEmpty(folder: string): void {
  try {
    fs.rmdirSync(folder)
  } catch {
    // It holds something, was never made, or a program is in it.
  }
}

// What a run leaves of a folder it has taken, once nothing is in it: nothing, but for the store itself.
function tidy(work: string, store: string, release: () => void): void {
  for (const part of ['cells', 'installing']) if (kindAt(work, part) === 'folder') removeEmpty(path.join(work, part))
  release()
  // Never the folder above it.
  if (work !== store) removeEmpty(work)
}

// Makes a work folder elsewhere and takes it. Another run removes such a folder when it is empty, as it
// ends or as it starts, which can be between the two here: then it is made again. Windows can say EPERM
// of a folder that is on its way out.
function madeAndTaken(folder: string, say: (line: string) => void): () => void {
  for (let left = TRIES; ; left--) {
    try {
      fs.mkdirSync(folder, { recursive: true })
      return takeLock(folder, 'run', say, 'running')
    } catch (e) {
      if (left <= 1 || !['ENOENT', 'EPERM'].includes(codeOf(e))) throw e
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS)
  }
}

function sweep(works: string[], say: (line: string) => void): void {
  const [gone, held]: [string[], string[]] = [[], []]
  for (const folder of works.flatMap(leftIn)) (removed(folder) ? gone : held).push(folder)
  const from = [...new Set(gone.map((folder) => path.dirname(folder)))].join(' and ')
  const said = [...(gone.length ? [`removed what an earlier run had left in ${from}: ${gone.length} ${gone.length > 1 ? 'folders' : 'folder'}`] : []), ...(held.length ? [`could not remove what an earlier run had left: ${held.join(', ')}`] : [])]
  if (said.length) say(said.join('; '))
}

/**
 * Finds the work folder of a run and takes it, and removes what earlier runs left in each place one
 * could have been. A place it swept and does not use is left no empty folder. The caller has `running`
 * and `lock` of the store. A work folder elsewhere has a `running` of its own: two stores can be of one
 * worktree (a watch's and the developer's), and would share it.
 * `closed` are the folders compare only reads.
 */
export function takeWork(ask: { store: string; key: string; closed: string[]; named?: string; places: Places; say: (line: string) => void }): Work {
  const { store, closed, places, say } = ask
  // The folder above a key folder is resolved, and the key folder is not: a link in its place is not
  // gone through, for what it points at can be anyone's, and a sweep would empty what is in there.
  const placeOf = (folder: string): string => path.join(realPath(folder), ask.key)
  const storeAt = placeOf(path.dirname(store))
  const tempAt = placeOf(path.join(places.temp, 'centimanus-work'))
  const linked = (place: string): boolean => place !== storeAt && fs.lstatSync(place, { throwIfNoEntry: false })?.isSymbolicLink() === true
  const within = (place: string): string | undefined => closed.find((folder) => inside(folder, place))

  let named: string | null = null
  if (ask.named !== undefined) {
    const place = placeOf(ask.named)
    if (linked(place)) throw new Refused(`the work folder ${place} is a link, and compare does not go through one. Set CENTIMANUS_WORK (or --work) to another folder`)
    named = place === storeAt ? store : place
    const wrong = within(named)
    if (wrong !== undefined) throw new Refused(`the work folder ${named} is inside ${wrong}: compare would write where it must only read. Set CENTIMANUS_WORK (or --work) to a folder outside it`)
    // What a run sweeps: a work folder in there would go with it, its lock and its cells.
    const emptied = [realPath(store), tempAt].flatMap((candidate) => ['cells', 'installing'].map((part) => path.join(candidate, part))).find((folder) => inside(folder, place))
    if (emptied !== undefined) throw new Refused(`the work folder ${named} is inside ${emptied}, which a run empties. Set CENTIMANUS_WORK (or --work) to a folder outside it`)
  }
  const temp = tempAt === storeAt ? store : tempAt
  // Someone can compare a folder that holds the temporary one.
  const own = [store, ...(linked(temp) || within(temp) !== undefined ? [] : [temp])]
  const dir = named ?? own.find((place) => !places.above(place).length) ?? store
  // Before anything is made: cells and installs would be made through it, into whatever it points at.
  const through = ['cells', 'installing'].find((part) => kindAt(dir, part) === 'link')
  if (through !== undefined) throw new Refused(`${path.join(dir, through)} is a link, and compare makes nothing through one. Set CENTIMANUS_WORK (or --work) to another folder, or remove the link`)

  const release = dir === store ? (): void => {} : madeAndTaken(dir, say)
  const mine = [store, ...(dir === store ? [] : [dir])]
  const passing: (() => void)[] = []
  try {
    for (const place of own) {
      if (mine.includes(place) || !leftIn(place).length) continue
      try {
        const taken = takeLock(place, 'run', say, 'running')
        passing.push(() => tidy(place, store, taken))
        mine.push(place)
      } catch (e) {
        // A run of another store is at work there: nothing in it is an earlier run's. Or one has just
        // ended and removed the folder, and then there is nothing in it at all.
        if (!(e instanceof Refused) && codeOf(e) !== 'ENOENT') throw e
      }
    }
    sweep(mine, say)
    return { dir, above: places.above(dir), release: () => tidy(dir, store, release) }
  } catch (e) {
    tidy(dir, store, release)
    throw e
  } finally {
    for (const undo of passing) undo()
  }
}
