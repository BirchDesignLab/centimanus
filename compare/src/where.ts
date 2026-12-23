// Where compare keeps what it writes. The data folder is `CENTIMANUS_DATA`, else `data/` in the
// main checkout of this code, so every worktree of it shares one. This is a small copy of the rule
// in records/src/where.ts (compare imports nothing from the other parts), the old ONETOOL_DATA
// name included. The main checkout is found by reading files only, never by running git.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

export type Env = Record<string, string | undefined>

/** What a folder's own `.git` entry points at: its git folder and the one shared by its worktrees. */
export function gitFolders(root: string): { own: string; common: string } | null {
  try {
    const entry = path.join(root, '.git')
    const stat = fs.statSync(entry)
    if (stat.isDirectory()) return { own: entry, common: entry }
    const said = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(entry, 'utf8'))
    if (!said) return null
    const own = path.resolve(root, said[1] as string)
    try {
      return { own, common: path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim()) }
    } catch {
      return { own, common: own } // a submodule: a checkout of its own
    }
  } catch {
    return null
  }
}

export function dataFolder(env: Env = process.env, root: string = ROOT): string {
  let set = env.CENTIMANUS_DATA
  if (set === undefined && env.ONETOOL_DATA !== undefined) {
    process.stderr.write('ONETOOL_DATA is read for now; set CENTIMANUS_DATA instead\n')
    set = env.ONETOOL_DATA
  }
  if (set) return path.resolve(set)
  const git = gitFolders(root)
  const main = git && git.own !== git.common && path.basename(git.common) === '.git' ? path.dirname(git.common) : root
  return path.join(main, 'data')
}

// The name on disk, links and letter case resolved, for as much of the path as exists.
export function realPath(p: string): string {
  const full = path.resolve(p)
  try {
    return fs.realpathSync.native(full)
  } catch {
    const up = path.dirname(full)
    return up === full ? full : path.join(realPath(up), path.basename(full))
  }
}

export function inside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child)
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

/** One folder per worktree, named by a hash of its real path. */
export function worktreeKey(realRoot: string): string {
  const name = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot
  return crypto.createHash('sha256').update(name).digest('hex').slice(0, 16)
}

/** Where the store of a worktree is. Nothing else works it out: the probes ask here too. */
export const storePlace = (data: string, root: string): string => path.join(realPath(data), 'compare-2', worktreeKey(realPath(root)))

/** Where older code keeps its store of the same worktree. It knows other locks, so what is there is only ever read. */
export const olderPlace = (data: string, root: string): string => path.join(realPath(data), 'compare', worktreeKey(realPath(root)))

/** Written aside, down to the disk, and renamed, so no reader and no crash leaves half of it. Gives the text. */
export function writeJson(file: string, value: unknown): string {
  const aside = `${file}.${process.pid}.tmp`
  const text = `${JSON.stringify(value, null, 2)}\n`
  fs.writeFileSync(aside, text, { flush: true })
  fs.renameSync(aside, file)
  return text
}
