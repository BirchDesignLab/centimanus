// What a file or a folder holds, as one SHA-256. The form is fixed and written down in the README:
// another program computes the same from the same bytes. A folder's is that of the JSON of its rows,
// one per entry at any depth, sorted by path as bytes. A link is a row of its own and is never
// followed. No mode and no time is in it.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fromTop, targetIn, Unsupported } from './folder.ts'

// null: an entry that has no digest. Only `past` gives one.
export type Row = [path: string, kind: 'file', sha256: string | null] | [path: string, kind: 'link', target: string | null] | [path: string, kind: 'dir'] | [path: string, kind: 'other']
export type Contents = { rows: Row[]; files: number; bytes: number }
export type Digest = { sha256: string; files: number; bytes: number }

const CHUNK = 1024 * 1024

export const sha256 = (bytes: Buffer | string): string => crypto.createHash('sha256').update(bytes).digest('hex')

export function fileDigest(file: string): Digest {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    let bytes = 0
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK, fs.fstatSync(fd).size + 1))
    for (let read = fs.readSync(fd, chunk); read > 0; read = fs.readSync(fd, chunk)) {
      hash.update(chunk.subarray(0, read))
      bytes += read
    }
    return { sha256: hash.digest('hex'), files: 1, bytes }
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * The rows of a folder. `root` is the top of the project it is in: a link is told by where in the
 * project it points, so a copy of the folder in another project has the same rows. A link out of the
 * project throws. With `past` it goes on instead, and the row has no target: a look at what a build
 * left, where anything can be.
 */
export function contentsOf(root: string, folder: string, past = false): Contents {
  const rows: Row[] = []
  let [files, bytes] = [0, 0]
  const file = (name: string, at: string): Row => {
    try {
      const found = fileDigest(at)
      files++
      bytes += found.bytes
      return [name, 'file', found.sha256]
    } catch (e) {
      if (past) return [name, 'file', null]
      throw e
    }
  }
  const link = (name: string, at: string): Row => {
    const to = targetIn(root, at)
    if (to === null && !past) throw new Unsupported(`unsupported link ${fromTop(root, at)}: it points outside`)
    return [name, 'link', to === null ? null : `root:${to}`]
  }
  const walk = (dir: string, before: string): void => {
    let list: fs.Dirent[]
    try {
      list = fs.readdirSync(dir, { withFileTypes: true })
    } catch (e) {
      if (!past) throw e
      if (before) rows.push([before.slice(0, -1), 'other'])
      return
    }
    if (!list.length && before) rows.push([before.slice(0, -1), 'dir'])
    for (const d of list) {
      const [name, at] = [`${before}${d.name}`, path.join(dir, d.name)]
      if (d.isSymbolicLink()) rows.push(link(name, at))
      else if (d.isDirectory()) walk(at, `${name}/`)
      else if (d.isFile()) rows.push(file(name, at))
      else if (past) rows.push([name, 'other'])
      else throw new Unsupported(`unsupported file ${fromTop(root, at)}`)
    }
  }
  walk(folder, '')
  const keyed = rows.map((row) => ({ row, key: Buffer.from(row[0], 'utf8') })).sort((a, b) => Buffer.compare(a.key, b.key))
  return { rows: keyed.map((k) => k.row), files, bytes }
}

export const digestOf = ({ rows, files, bytes }: Contents): Digest => ({ sha256: sha256(JSON.stringify(rows)), files, bytes })

/** What became of a folder's entries: how many are new, are not what they were, and are gone, and the first of each. */
export type Since = { new: string[]; changed: string[]; gone: string[] }

// Every folder that has something in it. Such a folder has no row, and is there all the same.
function foldersIn(rows: Row[]): Set<string> {
  const found = new Set<string>()
  for (const [name] of rows) for (let at = name.lastIndexOf('/'); at > 0; at = name.lastIndexOf('/', at - 1)) found.add(name.slice(0, at))
  return found
}

export function since(was: Row[], is: Row[]): Since {
  const [before, now] = [new Map(was.map((r) => [r[0], r])), new Map(is.map((r) => [r[0], r]))]
  const [hadIn, hasIn] = [foldersIn(was), foldersIn(is)]
  const out: Since = { new: [], changed: [], gone: [] }
  for (const row of was) {
    const found = now.get(row[0])
    if (found) {
      if (JSON.stringify(found) !== JSON.stringify(row)) out.changed.push(row[0])
    } else if (!hasIn.has(row[0])) out.gone.push(row[0])
    // An empty folder that something was put in is the same folder. A file that became a folder is not.
    else if (row[1] !== 'dir') out.changed.push(row[0])
  }
  for (const [name, kind] of is) if (!before.has(name) && !(kind === 'dir' && hadIn.has(name))) out.new.push(name)
  return out
}
