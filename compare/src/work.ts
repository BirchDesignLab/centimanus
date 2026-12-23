// Where a run makes its cells and runs its installs: its work folder. Node looks for a package in the
// `node_modules` of every folder above the file that asks, so a cell below someone's checkout could
// find a module it does not hold, and nothing would record what it gave. The work folder is the store
// folder when nothing is above that, else a folder for this worktree under the system's temporary one,
// else the store all the same, with a warning. Or it is the one the developer names.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { kindAt, removed } from './folder.ts'
import { Refused } from './git.ts'
import { takeLock } from './lock.ts'
import { inside, realPath } from './where.ts'

/** What a run asks of the machine to find its work folder. A test gives its own, so it does not hang on what this machine has above its temporary folder. */
export type Places = { temp: string; above: (folder: string) => string[] }
export const PLACES: Places = { temp: os.tmpdir(), above: modulesAbove }

/** `above`: every `node_modules` folder in it and above it, the nearest first. */
export type Work = { dir: string; above: string[]; release: () => void }

/** Every `node_modules` folder in a folder and in those above it, the nearest first. */
export function modulesAbove(folder: string): string[] {
  const found: string[] = []
  for (let at = folder; ; at = path.dirname(at)) {
    const modules = path.join(at, 'node_modules')
    try {
      if (fs.statSync(modules).isDirectory()) found.push(modules)
    } catch {
      // none, or none that can be looked at
    }
    if (path.dirname(at) === at) return found
  }
}

// What an earlier run left where a run makes its folders: it was killed, or a program it started held
// one. Nothing else of a work folder is looked at. A link in the place of either is not gone through.
function leftIn(work: string): string[] {
  return ['cells', 'installing'].flatMap((part) => (kindAt(work, part) === 'folder' ? fs.readdirSync(path.join(work, part)).map((name) => path.join(work, part, name)) : []))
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
 * could have been. The caller has `running` of the store. A work folder elsewhere has a `running` of
 * its own: two stores can be of one worktree (a watch's and the developer's), and would share it.
 * `closed` are the folders compare only reads.
 */
export function takeWork(ask: { store: string; key: string; closed: string[]; named?: string; places: Places; say: (line: string) => void }): Work {
  const { store, closed, places, say } = ask
  const real = realPath(store)
  const placeIn = (folder: string): string => {
    const place = realPath(path.join(folder, ask.key))
    return place === real ? store : place
  }
  const within = (place: string): string | undefined => closed.find((folder) => inside(folder, place))

  const named = ask.named === undefined ? null : placeIn(ask.named)
  const wrong = named === null ? undefined : within(named)
  if (wrong !== undefined) throw new Refused(`the work folder ${named} is inside ${wrong}: compare would write where it must only read. Set CENTIMANUS_WORK (or --work) to a folder outside it`)
  const temp = placeIn(path.join(places.temp, 'centimanus-work'))
  // Someone can compare a folder that holds the temporary one.
  const own = [store, ...(within(temp) === undefined ? [temp] : [])]
  const dir = named ?? own.find((place) => !places.above(place).length) ?? store

  const locks: (() => void)[] = []
  const release = (): void => {
    for (const undo of locks.splice(0)) undo()
  }
  try {
    if (dir !== store) {
      fs.mkdirSync(dir, { recursive: true })
      locks.push(takeLock(dir, 'run', say, 'running'))
    }
    const swept = [store, ...(dir === store ? [] : [dir])]
    const passing: (() => void)[] = []
    for (const place of own) {
      if (swept.includes(place) || !leftIn(place).length) continue
      try {
        passing.push(takeLock(place, 'run', say, 'running'))
        swept.push(place)
      } catch (e) {
        // A run of another store is at work there: nothing in it is an earlier run's.
        if (!(e instanceof Refused)) throw e
      }
    }
    try {
      sweep(swept, say)
    } finally {
      for (const undo of passing) undo()
    }
    return { dir, above: places.above(dir), release }
  } catch (e) {
    release()
    throw e
  }
}
