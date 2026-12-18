// Where the data folder is, and which project a folder belongs to.
//
// The project is read from the folder's own `.git` entry and never by running git, so it costs a
// few file reads and cannot hang. This mirrors server/src/repo.ts (it does not import it: this
// package imports nothing from the server or the engine) without that file's cache, because the
// command line asks once and exits. It also gives the main checkout's folder, which the server's
// version does not need, and the branch, read from HEAD.
//
// The shape of a linked worktree's `.git` is git's own, documented in gitrepository-layout: a
// file holding "gitdir: <main>/.git/worktrees/<name>". Any other `.git` file (a submodule) is a
// checkout of its own. Anything that cannot be read is "nothing known": a null, never a throw.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { envVar } from './env.ts'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const UP = 12 // how many folders up a `.git` entry is looked for

export type Place = { project: string; root: string; worktree: string | null }

// The data folder: `CENTIMANUS_DATA`, else `data/` in the main checkout, so every worktree of a repo
// shares one (limits, calls out, runs, records, the hook token). The main checkout is found by reading
// files only, never by running git: a linked worktree's `.git` is a file "gitdir: <common>/worktrees/<name>",
// that folder's `commondir` names the common git folder (relative to it), and the main checkout is
// that folder's parent. Anything unreadable or unexpected is this checkout's own `data/`; it never throws.
// The same rule is kept, as a small copy of its own, in engine/src/paths.ts and server/src/config.ts
// (no package imports another); a test in each holds the three to the same cases.
export type DataWhy = 'CENTIMANUS_DATA' | 'main checkout' | 'this checkout'

function mainCheckoutOf(root: string): string | null {
  try {
    const entry = path.join(root, '.git')
    const stat = fs.statSync(entry)
    if (!stat.isFile() || stat.size > 4096) return null
    const said = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(entry, 'utf8'))
    if (!said) return null
    const gitDir = path.resolve(root, said[1] as string)
    const common = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim())
    if (path.basename(common) !== '.git' || !fs.statSync(common).isDirectory()) return null
    return path.dirname(common)
  } catch {
    return null
  }
}

/** The data folder and why it is that one. `root` and `env` are for tests. */
export function dataFolder(root: string = ROOT, env: Record<string, string | undefined> = process.env): { dir: string; why: DataWhy } {
  const set = envVar('CENTIMANUS_DATA', env)
  if (set) return { dir: path.resolve(set), why: 'CENTIMANUS_DATA' }
  const main = mainCheckoutOf(root)
  return main ? { dir: path.join(main, 'data'), why: 'main checkout' } : { dir: path.join(root, 'data'), why: 'this checkout' }
}

/** The folder the inbox, the engine and this package keep what they write in. */
export function dataDir(): string {
  return dataFolder().dir
}

/** The one records file for the machine. */
export function recordsFile(): string {
  return envVar('CENTIMANUS_RECORDS') ? path.resolve(envVar('CENTIMANUS_RECORDS') as string) : path.join(dataDir(), 'records.db')
}

type Found = Place & { gitDir: string | null }

// What one folder's own `.git` entry says, or null when it has none.
function here(dir: string): Found | null {
  const entry = path.join(dir, '.git')
  let stat: fs.Stats
  try {
    stat = fs.statSync(entry)
  } catch {
    return null
  }
  const self: Found = { project: path.basename(dir), root: dir, worktree: null, gitDir: stat.isDirectory() ? entry : null }
  if (stat.isDirectory()) return self
  if (!stat.isFile() || stat.size > 4096) return self
  let text: string
  try {
    text = fs.readFileSync(entry, 'utf8')
  } catch {
    return self
  }
  const worktree = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]([^\\/\r\n]+)[\\/]?\s*$/m.exec(text)
  if (worktree) {
    const main = path.resolve(worktree[1] as string)
    const name = worktree[2] as string
    return { project: path.basename(main), root: main, worktree: name, gitDir: path.join(main, '.git', 'worktrees', name) }
  }
  // A submodule's file points at its own git folder, relative to the file.
  const plain = /^gitdir:\s*(.+?)\s*$/m.exec(text)
  return plain ? { ...self, gitDir: path.resolve(dir, plain[1] as string) } : self
}

function find(cwd: string): Found | null {
  let dir = path.resolve(cwd)
  for (let i = 0; i < UP; i++) {
    const found = here(dir)
    if (found) return found
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
  return null
}

/** The repository a folder is in, and which of its worktrees; null when none is found. */
export function projectOf(cwd: string): Place | null {
  const found = find(cwd)
  return found ? { project: found.project, root: found.root, worktree: found.worktree } : null
}

/** The branch a folder has checked out, or null (a detached head, or nothing readable). */
export function branchOf(cwd: string): string | null {
  const found = find(cwd)
  if (!found?.gitDir) return null
  try {
    const head = fs.readFileSync(path.join(found.gitDir, 'HEAD'), 'utf8')
    const m = /^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(head)
    return m ? (m[1] as string) : null
  } catch {
    return null
  }
}
