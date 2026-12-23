// What is pinned, looked at in a cell: the same files with the same bytes as the cell's tree has, or
// the first path where it is not. A build can write another check than the one on record, so this is
// read just before the check starts and again when it ends. No link is ever followed to look.

import fs from 'node:fs'
import path from 'node:path'
import { textOf } from './capture.ts'
import { fileDigest, sha256 } from './digest.ts'
import type { Store } from './git.ts'
import { listTree, readBlobs } from './units.ts'

/** Is this file the pinned one, or in the pinned folder? Letter case is not told apart. */
export const under = (pin: string, file: string): boolean => `${file.toLowerCase()}/`.startsWith(`${pin.toLowerCase()}/`)

/** The files a tree has at or under the pinned paths, each with its digest. */
export function pinnedIn(store: Store, tree: string, pins: string[]): Map<string, string> {
  const files = [...listTree(store, tree)].map(([name, { oid }]) => ({ path: textOf(name), oid })).filter((f) => pins.some((p) => under(p, f.path)))
  const held = new Map<string, string>()
  readBlobs(store, files.map((f) => f.oid), (bytes, i) => held.set((files[i] as { path: string }).path, sha256(bytes)))
  return held
}

// What stands at or under one pinned path of a cell, by the names the disk has: each file with its
// digest, and null for a link, anything else that is no file, and what cannot be read. A link on the
// way to the path is told too, and not gone through.
function standing(folder: string, pin: string, inTree: boolean, found: Map<string, string | null>): void {
  const parts = pin.toLowerCase().split('/')
  const digest = (file: string): string | null => {
    try {
      return fileDigest(file).sha256
    } catch {
      return null
    }
  }
  const list = (dir: string, name: string): fs.Dirent[] => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      found.set(name, null)
      return []
    }
  }
  let any = false
  const whole = (at: string, name: string, kind: fs.Dirent): void => {
    if (kind.isDirectory()) {
      for (const d of list(at, name)) whole(path.join(at, d.name), `${name}/${d.name}`, d)
      return
    }
    any = true
    found.set(name, kind.isFile() ? digest(at) : null)
  }
  const down = (dir: string, before: string, i: number): void => {
    for (const d of list(dir, before.slice(0, -1) || pin)) {
      if (d.name.toLowerCase() !== parts[i]) continue
      const [at, name] = [path.join(dir, d.name), `${before}${d.name}`]
      if (i === parts.length - 1) {
        any = false
        whole(at, name, d)
        // Where the tree has nothing, a folder with nothing in it is something there all the same.
        if (!any && !inTree) found.set(name, null)
      } else if (d.isDirectory()) down(at, `${name}/`, i + 1)
      else if (d.isSymbolicLink()) found.set(name, null)
    }
  }
  down(folder, '', 0)
}

const byBytes = (a: string, b: string): number => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))

/** The first path, by its bytes, where a cell does not have under the pinned paths what its tree has. null: it has just that. */
export function pinnedChange(folder: string, pins: string[], held: Map<string, string>): string | null {
  // A cell that is no folder of its own any more has nothing that can be looked at.
  if (!fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return [...pins].sort(byBytes)[0] ?? null
  const found = new Map<string, string | null>()
  for (const pin of pins) standing(folder, pin, [...held.keys()].some((f) => under(pin, f)), found)
  const other = [...[...held].filter(([file, digest]) => found.get(file) !== digest).map(([file]) => file), ...[...found.keys()].filter((file) => !held.has(file))]
  return other.sort(byBytes)[0] ?? null
}
