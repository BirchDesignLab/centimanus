// A capture: the worktree's working bytes as a tree in the private store. The worktree and its
// repository are only read. The list of files is worked out here, so that what the store happens
// to remember never decides what is in: every file the worktree's own ignore rules let through,
// and every file its repository tracks.
//
// Paths are handled as git gives them, byte for byte (a latin1 string holds each byte as one
// character), and turned into text only to be shown or to be asked of the file system.

import fs from 'node:fs'
import path from 'node:path'
import { git, gitLine, Refused, withScratch } from './git.ts'
import type { Store } from './git.ts'
import { gitFolders } from './where.ts'

export type Left = { path: string; why: string }
export type Scan = { tree: string; left: Left[] }
export type Capture = Scan & { commit: string }
export type Between = (attempt: number) => void

const TRIES = 3
const HEAD = 'refs/captures/head'

export const textOf = (raw: string): string => Buffer.from(raw, 'latin1').toString('utf8')
const bytes = (s: string): Buffer => Buffer.from(s, 'latin1')
export const nulList = (out: Buffer): string[] => out.toString('latin1').split('\0').filter(Boolean)
const nul = (items: string[]): Buffer => bytes(items.map((i) => `${i}\0`).join(''))

// The files the compared repository tracks, from a copy of its index: paths only, never its objects.
function tracked(store: Store, root: string, scratch: string, exclude: string[], left: Map<string, string>): string[] {
  const folders = gitFolders(root)
  if (!folders) return []
  const real = path.join(folders.own, 'index')
  if (!fs.existsSync(real)) return []
  fs.writeFileSync(scratch, fs.readFileSync(real))
  const found = new Set<string>()
  for (const entry of nulList(git(store, ['ls-files', '-z', '-s'], { workTree: root, index: scratch }))) {
    const tab = entry.indexOf('\t')
    const name = entry.slice(tab + 1)
    if (entry.startsWith('160000 ')) left.set(textOf(name), 'a repository of its own')
    else if (entry.startsWith('120000 ')) left.set(textOf(name), 'a link')
    else found.add(name)
  }
  if (exclude.length) {
    const args = ['ls-files', '-z', '-c', '-i', ...exclude.map((p) => `--exclude=${p}`)]
    for (const name of nulList(git(store, args, { workTree: root, index: scratch }))) found.delete(name)
  }
  return [...found]
}

type At = 'file' | 'folder' | 'link' | 'gone'

function lookAt(file: string): At {
  try {
    const stat = fs.lstatSync(file)
    return stat.isSymbolicLink() ? 'link' : stat.isFile() ? 'file' : stat.isDirectory() ? 'folder' : 'gone'
  } catch {
    return 'gone'
  }
}

// Whether a path is a plain file reached through plain folders. A link or a junction on the way
// is named in `left`.
function plain(root: string, name: string, seen: Map<string, At>, left: Map<string, string>): boolean {
  let shown = ''
  let at: At = 'gone'
  for (const part of textOf(name).split('/')) {
    shown = shown ? `${shown}/${part}` : part
    at = seen.get(shown) ?? lookAt(path.join(root, shown))
    seen.set(shown, at)
    if (at === 'link') left.set(shown, 'a link')
    if (at === 'link' || at === 'gone') return false
  }
  return at === 'file'
}

// Where the file system takes no notice of letter case, two spellings are one file.
const spelled = (name: string): string => (process.platform === 'linux' ? name : textOf(name).toLowerCase())

// Everything that goes into the next tree, and what is left out.
function listing(store: Store, root: string, exclude: string[]): { files: string[]; left: Left[] } {
  const left = new Map<string, string>()
  const names = withScratch(store, (scratch) => {
    const all = new Map<string, string>()
    // Against an empty index every file the ignore rules let through is "others".
    const args = ['ls-files', '-z', '-o', '--exclude-standard', ...exclude.map((p) => `--exclude=${p}`)]
    for (const name of nulList(git(store, args, { workTree: root, index: scratch }))) {
      if (name.endsWith('/')) left.set(textOf(name.slice(0, -1)), 'a repository of its own')
      else all.set(spelled(name), name)
    }
    // A tracked file the list above passed over is one the ignore rules name. The name on disk wins.
    for (const name of tracked(store, root, scratch, exclude, left)) if (!all.has(spelled(name))) all.set(spelled(name), name)
    return [...all.values()]
  })
  const seen = new Map<string, At>()
  const files = names.filter((name) => plain(root, name, seen, left))
  return { files, left: [...left].map(([p, why]) => ({ path: p, why })).sort((a, b) => a.path.localeCompare(b.path)) }
}

function refuseFilters(store: Store, root: string, files: string[]): void {
  if (!files.length) return
  const said = nulList(git(store, ['check-attr', '-z', '--stdin', 'filter'], { workTree: root, input: nul(files) }))
  for (let i = 0; i + 2 < said.length; i += 3) {
    const value = said[i + 2] as string
    if (value !== 'unspecified' && value !== 'unset') {
      throw new Refused(`this tree has a filter attribute (filter=${value}) on ${textOf(said[i] as string)}: compare cannot take a tree whose bytes a filter changes`)
    }
  }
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
  refuseFilters(store, root, files)
  const kept = path.join(store.git, 'capture.index')
  return withScratch(store, (index) => {
    seed(kept, index)
    const ask = { workTree: root, index }
    const wanted = new Set(files)
    const gone = nulList(git(store, ['ls-files', '-z'], ask)).filter((name) => !wanted.has(name))
    if (gone.length) git(store, ['update-index', '--force-remove', '-z', '--stdin'], { ...ask, input: nul(gone) })
    if (files.length) git(store, ['update-index', '--add', '--remove', '-z', '--stdin'], { ...ask, input: nul(files) })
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
