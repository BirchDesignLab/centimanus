// A capture: the worktree's working bytes as a tree in the private store. The worktree and its
// repository are only read. It holds everything the repository tracks that is on disk, and
// everything untracked that the ignore rules let through. The list is worked out here, so what the
// store happens to remember never decides what is in.
//
// Paths are handled as git gives them, byte for byte (a latin1 string holds each byte as one
// character), and turned into text only to be shown or to be asked of the file system.

import fs from 'node:fs'
import path from 'node:path'
import { git, gitLine, Refused, trackedPaths, withScratch } from './git.ts'
import type { Store } from './git.ts'
import { gitFolders } from './where.ts'

export type Left = { path: string; why: string }
export type Scan = { tree: string; left: Left[] }
export type Capture = Scan & { commit: string }
export type Between = (attempt: number) => void

const TRIES = 3
const HEAD = 'refs/captures/head'

export const textOf = (raw: string): string => Buffer.from(raw, 'latin1').toString('utf8')
const rawOf = (text: string): string => Buffer.from(text, 'utf8').toString('latin1')
export const nulList = (out: Buffer): string[] => out.toString('latin1').split('\0').filter(Boolean)
const nul = (items: string[]): Buffer => Buffer.from(items.map((i) => `${i}\0`).join(''), 'latin1')

type At = 'file' | 'folder' | 'link' | 'gone'

// What one capture has read of the folders, so each is read once.
type Seen = { kinds: Map<string, At>; names: Map<string, string[]> }

function lookAt(file: string): At {
  try {
    const stat = fs.lstatSync(file)
    return stat.isSymbolicLink() ? 'link' : stat.isFile() ? 'file' : stat.isDirectory() ? 'folder' : 'gone'
  } catch {
    return 'gone'
  }
}

// A name as the folder spells it. The repository may still hold an older spelling where the file
// system takes no notice of letter case.
function spelled(folder: string, name: string, seen: Seen): string {
  let names = seen.names.get(folder)
  if (!names) {
    try {
      names = fs.readdirSync(folder)
    } catch {
      names = []
    }
    seen.names.set(folder, names)
  }
  if (names.includes(name)) return name
  const lower = name.toLowerCase()
  return names.find((n) => n.toLowerCase() === lower) ?? name
}

// The path as the folders spell it, when it is a plain file reached through plain folders; else
// null. A link or a junction on the way is named in `left`.
function plain(root: string, raw: string, seen: Seen, left: Map<string, string>): string | null {
  const parts = textOf(raw).split('/')
  let shown = ''
  let at: At = 'gone'
  let respelled = false
  for (const part of parts) {
    const parent = shown ? path.join(root, shown) : root
    let name = part
    const asked = shown ? `${shown}/${part}` : part
    at = seen.kinds.get(asked) ?? lookAt(path.join(root, asked))
    seen.kinds.set(asked, at)
    if (at === 'gone') return null
    name = spelled(parent, part, seen)
    respelled ||= name !== part
    shown = shown ? `${shown}/${name}` : name
    if (at === 'link') {
      left.set(shown, 'a link')
      return null
    }
  }
  if (at !== 'file') return null
  // Unchanged names keep git's own bytes.
  return respelled ? rawOf(shown) : raw
}

/** Refuses a list holding two paths that differ only by letter case: no cell on Windows can hold both. */
export function oneSpelling(files: string[]): void {
  const seen = new Map<string, string>()
  for (const file of files) {
    const lower = textOf(file).toLowerCase()
    const other = seen.get(lower)
    if (other !== undefined && other !== file) throw new Refused(`two paths differ only by letter case: ${textOf(other)} and ${textOf(file)}`)
    seen.set(lower, file)
  }
}

// Everything that goes into the next tree, and what is left out.
function listing(store: Store, root: string, exclude: string[]): { files: string[]; left: Left[] } {
  const left = new Map<string, string>()
  const untracked = withScratch(store, (empty) => {
    // Against an empty index every file the ignore rules let through is "others".
    const args = ['ls-files', '-z', '-o', '--exclude-standard', ...exclude.map((p) => `--exclude=${p}`)]
    return nulList(git(store, args, { workTree: root, index: empty }))
  })
  const names: string[] = []
  for (const name of untracked) {
    if (name.endsWith('/')) left.set(textOf(name.slice(0, -1)), 'a repository of its own')
    else names.push(name)
  }
  // Tracked files are in whatever the ignore rules say, the recipe's included.
  if (gitFolders(root)) names.push(...trackedPaths(store, root))
  const seen: Seen = { kinds: new Map(), names: new Map() }
  const files = new Set<string>()
  for (const name of names) {
    const file = plain(root, name, seen, left)
    if (file !== null) files.add(file)
  }
  oneSpelling([...files])
  return { files: [...files], left: [...left].map(([p, why]) => ({ path: p, why })).sort((a, b) => a.path.localeCompare(b.path)) }
}

// The repository's own exclude file is part of its ignore rules, and the store cannot see it.
function followExcludes(store: Store, root: string): void {
  const folders = gitFolders(root)
  let body = Buffer.alloc(0)
  try {
    if (folders) body = fs.readFileSync(path.join(folders.common, 'info', 'exclude'))
  } catch {
    // none
  }
  fs.writeFileSync(path.join(store.git, 'info', 'exclude'), body)
}

// The store's index is kept between looks, so an unchanged file is not read again. Each look works
// on a copy of its own, so a command that was killed leaves no lock that stops the next. The copy
// is dated no later than what it was copied from: git reads again any file as new as its index.
function seed(kept: string, index: string): void {
  try {
    const stat = fs.statSync(kept)
    fs.copyFileSync(kept, index)
    fs.utimesSync(index, stat.atime, new Date(stat.mtimeMs - 1))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
}

/** One look at the worktree, as a tree in the store. Nothing is kept as a capture. */
export function scan(store: Store, root: string, exclude: string[]): Scan {
  followExcludes(store, root)
  const { files, left } = listing(store, root, exclude)
  const kept = path.join(store.git, 'capture.index')
  return withScratch(store, (index) => {
    seed(kept, index)
    const ask = { workTree: root, index }
    const wanted = new Set(files)
    const gone = nulList(git(store, ['ls-files', '-z'], ask)).filter((name) => !wanted.has(name))
    if (gone.length) git(store, ['update-index', '--force-remove', '-z', '--stdin'], { ...ask, input: nul(gone) })
    // Plumbing, so the ignore rules are not asked again and each name is taken as it is given.
    if (files.length) git(store, ['update-index', '--add', '--remove', '-z', '--stdin'], { ...ask, input: nul(files) })
    const held = nulList(git(store, ['ls-files', '-z'], ask))
    const stale = held.filter((name) => !wanted.has(name))
    if (stale.length) throw new Refused(`the store spells ${textOf(stale[0] as string)} other than the folder does, so nothing was captured`)
    const tree = gitLine(store, ['write-tree'], ask)
    try {
      fs.renameSync(index, kept)
    } catch {
      // It only saves reading again: without it the next look reads every file.
    }
    return { tree, left }
  })
}

/** Two looks that agree, kept as a commit whose parent is the capture before it. */
export function capture(store: Store, root: string, exclude: string[], between?: Between): Capture {
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    const first = scan(store, root, exclude)
    between?.(attempt)
    const second = scan(store, root, exclude)
    if (first.tree !== second.tree) continue
    let parent: string[] = []
    try {
      parent = ['-p', gitLine(store, ['rev-parse', '-q', '--verify', HEAD])]
    } catch {
      // the first capture
    }
    const commit = gitLine(store, ['commit-tree', second.tree, ...parent, '-m', 'capture'])
    git(store, ['update-ref', HEAD, commit])
    return { ...second, commit }
  }
  throw new Refused(`files still changing: ${TRIES} tries each saw a save between two looks, so nothing was kept`)
}
