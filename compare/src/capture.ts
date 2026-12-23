// A capture: the worktree's working bytes as a tree in the private store. The worktree and its
// repository are only read. It holds everything the repository tracks that is on disk, and
// everything untracked that the ignore rules let through. The list is worked out here, so what the
// store happens to remember never decides what is in.
//
// Paths are handled as git gives them, byte for byte (a latin1 string holds each byte as one
// character), and turned into text only to be shown or to be asked of the file system.

import fs from 'node:fs'
import path from 'node:path'
import { git, gitLine, gitSaid, Refused, trackedPaths, withScratch } from './git.ts'
import type { GitAsk, Store } from './git.ts'
import { gitFolders } from './where.ts'

export type Left = { path: string; why: string }
export type Scan = { tree: string; left: Left[] }
export type Capture = Scan & { commit: string }
export type Between = (attempt: number) => void
/** Whether two looks show one state. A caller can ask for more than the same tree, never for less. */
export type Agree = (first: Scan, second: Scan) => boolean

/** Which look a capture is at: `retry` counts from 0, `pass` is 1 or 2. */
export type Pass = { retry: number; pass: number }
/** The ref update of a capture: the head it moves from (null: there was none), the tree and the commit. */
export type RefMove = { retry: number; parent: string | null; tree: string; candidate: string }
/**
 * What a caller may be told as a capture goes, each call at its moment and waited for. One that
 * throws ends the capture; `onRefEnd` comes after the ref may have moved. An end call that is told of
 * an error cannot hide it: what that call throws is passed over.
 */
export type Observer = {
  onParent?: (head: { commit: string | null; tree: string | null }) => void
  onScanStart?: (at: Pass) => void
  onScanEnd?: (at: Pass & { tree: string | null; error: unknown }) => void
  onRefStart?: (move: RefMove) => void
  onRefEnd?: (move: RefMove & { error: unknown }) => void
}

// What a capture asks of the machine that the machine may refuse. A test gives its own, to make a
// named path refuse to be listed, looked at or opened, whoever runs it and whatever the disk allows.
export type Machine = { lstat: (file: string) => fs.Stats; said: typeof gitSaid; tracked: typeof trackedPaths }
export const MACHINE: Machine = { lstat: (file) => fs.lstatSync(file), said: gitSaid, tracked: trackedPaths }

export const TRIES = 3
/** The newest capture. */
export const HEAD = 'refs/captures/head'

export const textOf = (raw: string): string => Buffer.from(raw, 'latin1').toString('utf8')
export const rawOf = (text: string): string => Buffer.from(text, 'utf8').toString('latin1')
export const nulList = (out: Buffer): string[] => out.toString('latin1').split('\0').filter(Boolean)
const nul = (items: string[]): Buffer => Buffer.from(items.map((i) => `${i}\0`).join(''), 'latin1')

type At = 'file' | 'folder' | 'link' | 'gone' | { error: string }

// What one capture has read of the folders, so each is read once.
type Seen = { kinds: Map<string, At>; names: Map<string, { exact: Set<string>; lower: Map<string, string> }> }

function lookAt(machine: Machine, file: string): At {
  try {
    const stat = machine.lstat(file)
    return stat.isSymbolicLink() ? 'link' : stat.isFile() ? 'file' : stat.isDirectory() ? 'folder' : 'gone'
  } catch (e) {
    // Only "no such file" is absence. A file that may not be looked at is there.
    const code = (e as NodeJS.ErrnoException).code ?? (e as Error).message
    return code === 'ENOENT' ? 'gone' : { error: code }
  }
}

const unseen = (at: { error: string }): string => `it cannot be looked at: ${at.error}`

// A name as the folder spells it. The repository may still hold an older spelling where the file
// system takes no notice of letter case.
function spelled(folder: string, name: string, seen: Seen): string {
  let names = seen.names.get(folder)
  if (!names) {
    names = { exact: new Set(), lower: new Map() }
    try {
      for (const n of fs.readdirSync(folder)) {
        names.exact.add(n)
        if (!names.lower.has(n.toLowerCase())) names.lower.set(n.toLowerCase(), n)
      }
    } catch {
      // not to be listed: the name stays as it was given
    }
    seen.names.set(folder, names)
  }
  return names.exact.has(name) ? name : (names.lower.get(name.toLowerCase()) ?? name)
}

// The path as the folders spell it, when it is a plain file reached through plain folders; else
// null. A link or a junction on the way, or a place that cannot be looked at, is named in `left`.
function plain(machine: Machine, root: string, raw: string, seen: Seen, left: Map<string, string>): string | null {
  const parts = textOf(raw).split('/')
  let shown = ''
  let at: At = 'gone'
  let respelled = false
  for (const part of parts) {
    const parent = shown ? path.join(root, shown) : root
    let name = part
    const asked = shown ? `${shown}/${part}` : part
    // A file where the path needs a folder: what was tracked under that name is gone.
    if (at === 'file') return null
    at = seen.kinds.get(asked) ?? lookAt(machine, path.join(root, asked))
    seen.kinds.set(asked, at)
    if (at === 'gone') return null
    if (typeof at === 'object') {
      left.set(asked, unseen(at))
      return null
    }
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

/**
 * Why no folder on Windows can hold all of these at once, or null: two paths, or two folders on the
 * way to them, that differ only by letter case, or a file where another path needs a folder.
 */
export function clash(files: string[]): string | null {
  const seen = new Map<string, { path: string; file: boolean }>()
  for (const file of files) {
    for (let slash = file.indexOf('/'); ; slash = file.indexOf('/', slash + 1)) {
      const whole = slash < 0
      const at = whole ? file : file.slice(0, slash)
      const lower = textOf(at).toLowerCase()
      const other = seen.get(lower)
      if (!other) seen.set(lower, { path: at, file: whole })
      else if (other.path !== at) return `two paths differ only by letter case: ${textOf(other.path)} and ${textOf(at)}`
      else if (other.file !== whole) return `${textOf(at)} is a file in one of these and a folder in another`
      if (whole) break
    }
  }
  return null
}

// Everything that goes into the next tree, and what is left out.
function listing(machine: Machine, store: Store, root: string, exclude: string[]): { files: string[]; left: Left[] } {
  const left = new Map<string, string>()
  const said = withScratch(store, (empty) => {
    // Against an empty index every file the ignore rules let through is "others".
    const args = ['ls-files', '-z', '-o', '--exclude-standard', ...exclude.map((p) => `--exclude=${p}`)]
    return machine.said(store, args, { workTree: root, index: empty })
  })
  // Git goes on past a folder it may not list, and only warns.
  for (const m of said.err.toString('latin1').matchAll(/^warning: could not open directory '(.*?)\/?': /gm)) left.set(textOf(m[1] as string), 'its files cannot be listed')
  const names: string[] = []
  for (const name of nulList(said.out)) {
    if (name.endsWith('/')) left.set(textOf(name.slice(0, -1)), 'a repository of its own')
    else names.push(name)
  }
  // Tracked files are in whatever the ignore rules say, the recipe's included.
  if (gitFolders(root)) for (const name of machine.tracked(store, root)) names.push(name)
  const seen: Seen = { kinds: new Map(), names: new Map() }
  const files = new Set<string>()
  for (const name of names) {
    const file = plain(machine, root, name, seen, left)
    if (file !== null) files.add(file)
  }
  const why = clash([...files])
  if (why) throw new Refused(why)
  return { files: [...files], left: [...left].map(([p, why]) => ({ path: p, why })) }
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

// Is there a file anywhere under this folder, its own .git aside?
function holdsFiles(folder: string, top = true): boolean {
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true })
  } catch {
    // not to be listed, and named as such already
  }
  return entries.some((e) => !(top && e.name === '.git') && (e.isFile() || (e.isDirectory() && holdsFiles(path.join(folder, e.name), false))))
}

// Git writes each new content as a file of its own, which on Windows costs several milliseconds a
// file: ten seconds for a first capture of 2,000. With every file counted as big it puts all that
// one command adds into one pack instead. A store that already has many packs goes without, since
// each one is a file git has to look in.
const PACKS = 100
function asOnePack(store: Store): string[] {
  let packs = 0
  try {
    packs = fs.readdirSync(path.join(store.git, 'objects', 'pack')).filter((n) => n.endsWith('.pack')).length
  } catch {
    // none
  }
  return packs < PACKS ? ['-c', 'core.bigFileThreshold=1'] : []
}

// What git says, in the C locale, of a file it may not open.
const UNOPENED = /^error: open\("(.*)"\): (.*?)\r?$/gm

// Puts the files into the index, and gives those git may not open, each with its reason: they are
// not in the index. `update-index` stops at the first of them, so then there is one more pass,
// however many there are: `add` goes past each and names it. That pass starts from every name with
// an object that is none, so a file that was not read is one that still has it.
function stage(store: Store, machine: Machine, files: string[], ask: GitAsk & { index: string }): Map<string, string> {
  const pack = asOnePack(store)
  try {
    machine.said(store, [...pack, 'update-index', '--add', '--remove', '-z', '--stdin'], { ...ask, input: nul(files) })
    return new Map()
  } catch (e) {
    if (!(e as Error).message.includes('error: open("')) throw e
  }
  fs.rmSync(ask.index, { force: true })
  const none = 'f'.repeat(gitLine(store, ['hash-object', '--stdin']).length)
  git(store, ['update-index', '-z', '--index-info'], { ...ask, input: nul(files.map((name) => `100644 ${none} 0\t${name}`)) })
  const { err } = machine.said(store, [...pack, 'add', '-u', '--ignore-errors'], { ...ask, past: true })
  const why = new Map([...err.toString('latin1').matchAll(UNOPENED)].map((m) => [m[1] as string, m[2] as string]))
  const unread = nulList(git(store, ['ls-files', '-s', '-z'], ask))
    .filter((entry) => entry.split(' ')[1] === none)
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
  // Only what git says it may not open is left out. Anything else ends the capture.
  if (unread.some((name) => !why.has(name))) throw new Error(`git add failed: ${err.toString('utf8').trim()}`)
  if (unread.length) git(store, ['update-index', '--force-remove', '-z', '--stdin'], { ...ask, input: nul(unread) })
  return new Map(unread.map((name) => [name, why.get(name) as string]))
}

/**
 * One look at the worktree, as a tree in the store. Nothing is kept as a capture. Every file is
 * read: each look has a new index, so there is no size or time to go by and no file is taken as
 * unchanged. A save of the same length in the same second would be missed for good otherwise.
 */
export function scan(store: Store, root: string, exclude: string[], machine: Machine = MACHINE): Scan {
  followExcludes(store, root)
  const { files, left } = listing(machine, store, root, exclude)
  return withScratch(store, (index) => {
    const ask = { workTree: root, index }
    // Plumbing, so the ignore rules are not asked again and each name is taken as it is given.
    const refused = files.length ? stage(store, machine, files, ask) : new Map<string, string>()
    const wanted = new Set(files)
    const held = new Set(nulList(git(store, ['ls-files', '-z'], ask)))
    const stale = [...held].find((name) => !wanted.has(name))
    if (stale !== undefined) throw new Refused(`the store spells ${textOf(stale)} other than the folder does, so nothing was captured`)
    // Git passes over a name it will not take, such as `nul`, and says so only as a warning.
    for (const name of files) {
      if (held.has(name)) continue
      const reason = refused.get(name)
      if (reason !== undefined) {
        left.push({ path: textOf(name), why: `it cannot be opened: ${reason}` })
        continue
      }
      const at = lookAt(machine, path.join(root, textOf(name)))
      if (at === 'file') left.push({ path: textOf(name), why: 'git will not take this name' })
      else if (typeof at === 'object') left.push({ path: textOf(name), why: unseen(at) })
    }
    if (!held.size && holdsFiles(root)) {
      throw new Refused(`${root} holds files, but none of them would be in the capture${left.length ? ` (${left.map((l) => `${l.path}: ${l.why}`).join(', ')})` : ': its ignore rules leave out every one'}`)
    }
    return { tree: gitLine(store, ['write-tree'], ask), left: left.sort((a, b) => (a.path < b.path ? -1 : 1)) }
  })
}

// The newest capture, or two nulls where there is none. A ref git cannot read it passes over with a
// warning and exit 0, which must not pass for none.
export function headOf(store: Store): { commit: string | null; tree: string | null } {
  const { out, err } = gitSaid(store, ['for-each-ref', '--format=%(objectname) %(tree)', HEAD])
  const row = out.toString('utf8').trim()
  const found = /^([0-9a-f]+) ([0-9a-f]+)$/.exec(row)
  if (found) return { commit: found[1] as string, tree: found[2] as string }
  const said = err.toString('utf8').trim()
  if (row || said.includes(HEAD)) throw new Error(`git for-each-ref failed: ${said || `${HEAD} is no capture`}`)
  return { commit: null, tree: null }
}

// The call that tells an observer of an error. That error is the one to throw, whatever the call does.
function telling(call: () => void): void {
  try {
    call()
  } catch {
    // passed over
  }
}

/**
 * Two full looks that agree, kept as a commit whose parent is the capture before it. That head is
 * read once, before the looks, and the ref moves only from it: a head someone else put there since
 * stays, and this capture fails with git's words for it.
 */
export function capture(store: Store, root: string, exclude: string[], between?: Between, machine: Machine = MACHINE, observer: Observer = {}, agree: Agree = () => true): Capture {
  const head = headOf(store)
  observer.onParent?.({ ...head })
  const look = (retry: number, pass: number): Scan => {
    observer.onScanStart?.({ retry, pass })
    let seen: Scan
    try {
      seen = scan(store, root, exclude, machine)
    } catch (error) {
      telling(() => observer.onScanEnd?.({ retry, pass, tree: null, error }))
      throw error
    }
    observer.onScanEnd?.({ retry, pass, tree: seen.tree, error: null })
    return seen
  }
  for (let retry = 0; retry < TRIES; retry++) {
    const first = look(retry, 1)
    between?.(retry + 1)
    const second = look(retry, 2)
    if (first.tree !== second.tree || !agree(first, second)) continue
    const commit = gitLine(store, ['commit-tree', second.tree, ...(head.commit === null ? [] : ['-p', head.commit]), '-m', 'capture'])
    const move: RefMove = { retry, parent: head.commit, tree: second.tree, candidate: commit }
    observer.onRefStart?.({ ...move })
    try {
      // All zeros: there must still be no ref.
      git(store, ['update-ref', HEAD, commit, head.commit ?? '0'.repeat(commit.length)])
    } catch (error) {
      telling(() => observer.onRefEnd?.({ ...move, error }))
      throw error
    }
    observer.onRefEnd?.({ ...move, error: null })
    return { ...second, commit }
  }
  throw new Refused(`files still changing: ${TRIES} tries each saw a save between two looks, so nothing was kept`)
}
