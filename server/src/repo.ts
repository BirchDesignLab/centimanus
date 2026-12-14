// Which repository a folder belongs to, and which of its worktrees, read from the folder's own
// `.git` entry and never by running git. A session that works in a subfolder, or in a worktree
// beside or inside the main checkout, is then shown under its repository, and not as a project
// named after wherever it happens to stand.
//
// Read only and optional: anything that cannot be read is "nothing known", and the folder's name
// stands as before. What is read is kept for five minutes, so a page that asks for the inbox does
// not read the disk again for each row.
//
// The shape of a linked worktree's `.git` is git's own, documented in gitrepository-layout: a
// file holding "gitdir: <main>/.git/worktrees/<name>".

import fs from 'node:fs'
import path from 'node:path'

export type Repo = { project: string; worktree: string | null }

const KEEP_MS = 5 * 60_000
const UP = 12 // how many folders up a `.git` entry is looked for

// What one folder's own `.git` entry says, or null when it has none.
function here(dir: string): Repo | null {
  const entry = path.join(dir, '.git')
  let stat: fs.Stats
  try {
    stat = fs.statSync(entry)
  } catch {
    return null
  }
  const self: Repo = { project: path.basename(dir), worktree: null }
  if (stat.isDirectory()) return self
  if (!stat.isFile() || stat.size > 4096) return self
  let text: string
  try {
    text = fs.readFileSync(entry, 'utf8')
  } catch {
    return self
  }
  // A linked worktree. Anything else that is a file (a submodule) is a checkout of its own.
  const m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/][^\\/\r\n]+[\\/]?\s*$/m.exec(text)
  return m ? { project: path.basename(m[1] as string), worktree: path.basename(dir) } : self
}

// The repository a folder is in: its own `.git` entry, or the nearest one above it. Pure but for
// the reads; `repoLookup` keeps what it found.
export function repoOf(cwd: string): Repo | null {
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

// A lookup that keeps each answer for a while, a "nothing known" included.
export function repoLookup(now: () => number = Date.now, read: (cwd: string) => Repo | null = repoOf): (cwd: string) => Repo | null {
  const kept = new Map<string, { at: number; repo: Repo | null }>()
  return (cwd) => {
    const had = kept.get(cwd)
    if (had && now() - had.at < KEEP_MS) return had.repo
    let repo: Repo | null = null
    try {
      repo = read(cwd)
    } catch {
      repo = null
    }
    if (kept.size > 2000) kept.clear()
    kept.set(cwd, { at: now(), repo })
    return repo
  }
}
