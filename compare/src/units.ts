// The units between two captures, and the tree of any choice of them laid on the start.
//
// A unit is one zero-context hunk of one file. A file that was added, deleted, is binary, is too
// large to split or changed its mode is one unit whole, mode and content; one file deleted and one added with the same
// content are one unit, "moved". Git says which files and which line ranges changed. A cell's file
// is put together here from the two files' own lines: the start's, with each chosen range replaced
// by the finish's lines for it. A cell is a tree id, made in a scratch index with no working folder.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { clash, nulList, rawOf, textOf } from './capture.ts'
import { git, gitInto, gitLine, Refused, withFolder } from './git.ts'
import type { Store } from './git.ts'

export type Kind = 'hunk' | 'added' | 'deleted' | 'binary' | 'large' | 'mode' | 'moved'

/** Which lines of the start's file give way to which lines of the finish's. Counted from 0. */
export type Range = { oldAt: number; oldCount: number; newAt: number; newCount: number }

// One path's two ends. A side that has no file has no mode and no id.
export type Entry = { path: string; fromMode: string | null; fromOid: string | null; mode: string | null; oid: string | null }

export type Unit = {
  // Its place in one list. The next list may give the number to another unit.
  id: number
  // Made of what the unit is, so a name from one list never means another unit in the next.
  name: string
  path: string
  // Where a moved file was.
  from: string | null
  kind: Kind
  line: number
  removed: number
  added: number
  hint: string
  files: Entry[]
  range: Range | null
}

const HINT = 72

/** In bytes: no hint is read from a file that came, went or moved over the one, and no changed file over the other is split. */
export type Limits = { hint: number; split: number }
const LIMITS: Limits = { hint: 1024 * 1024, split: 64 * 1024 * 1024 }

// A file's lines, split after each LF; a CR stays in its line. Kept as where each line starts, one
// number a line and the end after the last, so a file may have any number of them.
export type Lines = { bytes: Buffer; at: Uint32Array; count: number }

export function linesOf(bytes: Buffer): Lines {
  let count = bytes.length && bytes[bytes.length - 1] !== 10 ? 1 : 0
  for (let lf = bytes.indexOf(10); lf >= 0; lf = bytes.indexOf(10, lf + 1)) count++
  const at = new Uint32Array(count + 1)
  for (let line = 1; line < count; line++) at[line] = bytes.indexOf(10, at[line - 1]) + 1
  at[count] = bytes.length
  return { bytes, at, count }
}

export const slice = (f: Lines, from: number, to: number): Buffer => f.bytes.subarray(f.at[from], f.at[to])

// The start's lines with these ranges, in the file's order, replaced by the finish's.
function splice(start: Lines, finish: Lines, ranges: Range[]): Buffer {
  const out: Buffer[] = []
  let at = 0
  for (const r of ranges) {
    out.push(slice(start, at, r.oldAt), slice(finish, r.newAt, r.newAt + r.newCount))
    at = r.oldAt + r.oldCount
  }
  out.push(slice(start, at, start.count))
  return Buffer.concat(out)
}

/** Refuses ranges that are out of order, overlap or leave the file, or do not give each end back exactly. */
export function checkRanges(file: string, start: Buffer, finish: Buffer, ranges: Range[]): void {
  const wrong = (what: string): never => {
    throw new Refused(`${file}: its changed ranges ${what}, so no version of it can be trusted`)
  }
  const from = linesOf(start)
  const to = linesOf(finish)
  let oldEnd = 0
  let newEnd = 0
  for (const r of ranges) {
    if (r.oldAt < oldEnd || r.newAt < newEnd) wrong('are out of order or overlap')
    oldEnd = r.oldAt + r.oldCount
    newEnd = r.newAt + r.newCount
    if (oldEnd > from.count || newEnd > to.count) wrong('end past the last line')
  }
  if (!splice(from, to, ranges).equals(finish)) wrong('do not give the finish back')
  if (!splice(from, to, []).equals(start)) wrong('do not give the start back')
}

/**
 * Reads these contents from the store with one git process and gives the job a way to ask for each,
 * in any order. They lie in a scratch file meanwhile, so only what is asked for is in memory.
 */
export function withContents<T>(store: Store, oids: string[], job: (read: (oid: string) => Buffer) => T): T {
  const all = [...new Set(oids)]
  const places = new Map<string, { at: number; size: number }>()
  const find = (oid: string): { at: number; size: number } => {
    const place = places.get(oid)
    if (!place) throw new Error(`the content ${oid} was not asked of the store`)
    return place
  }
  if (!all.length) return job((oid) => Buffer.alloc(find(oid).size))
  return withFolder(store, (dir) => {
    const file = path.join(dir, 'contents')
    gitInto(store, ['cat-file', '--batch'], file, { input: all.map((o) => `${o}\n`).join('') })
    const fd = fs.openSync(file, 'r')
    try {
      const read = (at: number, length: number): Buffer => {
        const into = Buffer.alloc(length)
        let got = 0
        for (let n = 1; n > 0 && got < length; got += n) n = fs.readSync(fd, into, got, length - got, at + got)
        return into.subarray(0, got)
      }
      let at = 0
      for (const oid of all) {
        // Each is a line, "<oid> blob <size>", then the bytes, then LF.
        const head = read(at, 256)
        const lf = head.indexOf(10)
        const said = head.subarray(0, Math.max(lf, 0)).toString('latin1')
        const size = /^[0-9a-f]+ blob (\d+)$/.exec(said)?.[1]
        if (size === undefined) throw new Error(`the store cannot give the content ${oid}: ${said || 'nothing was said'}`)
        places.set(oid, { at: at + lf + 1, size: Number(size) })
        at += lf + 1 + Number(size) + 1
      }
      return job((oid) => {
        const { at: from, size } = find(oid)
        const bytes = read(from, size)
        if (bytes.length !== size) throw new Error(`the store gave only part of the content ${oid}`)
        return bytes
      })
    } finally {
      fs.closeSync(fd)
    }
  })
}

// Reads these contents from the store and hands each over, in this order.
export const readBlobs = (store: Store, oids: string[], take: (bytes: Buffer, i: number) => void): void => withContents(store, oids, (read) => oids.forEach((oid, i) => take(read(oid), i)))

// How many bytes each of these contents has.
function sizesOf(store: Store, oids: string[]): Map<string, number> {
  const all = [...new Set(oids)]
  if (!all.length) return new Map()
  const said = gitLine(store, ['cat-file', '--batch-check'], { input: all.map((o) => `${o}\n`).join('') }).split('\n')
  return new Map(
    all.map((oid, i) => {
      const size = /^[0-9a-f]+ blob (\d+)$/.exec(said[i] ?? '')?.[1]
      if (size === undefined) throw new Error(`the store cannot give the content ${oid}: ${said[i] ?? 'nothing was said'}`)
      return [oid, Number(size)]
    }),
  )
}

const HEAD_BYTES = 256

// The first bytes of each line of a file. A line ends at LF and nowhere else.
function eachLine(file: string, take: (head: string) => void): void {
  const fd = fs.openSync(file, 'r')
  try {
    const chunk = Buffer.alloc(1024 * 1024)
    let head = ''
    for (let n = fs.readSync(fd, chunk); n > 0; n = fs.readSync(fd, chunk)) {
      for (let at = 0; at < n; ) {
        const found = chunk.subarray(0, n).indexOf(10, at)
        const end = found < 0 ? n : found
        if (head.length < HEAD_BYTES) head += chunk.toString('latin1', at, Math.min(end, at + HEAD_BYTES))
        if (found >= 0) {
          take(head)
          head = ''
        }
        at = end + 1
      }
    }
    if (head) take(head)
  } finally {
    fs.closeSync(fd)
  }
}

const pairOf = (from: string | null, to: string | null): string => `${from}..${to}`

// The line ranges git sees in each changed file, by the pair of contents. null: binary. Only the
// headers are read. In a diff each line of a file has +, - or a backslash before it, so a line that
// starts with a header's word is a header.
function rangesOf(store: Store, start: string, finish: string, limits: Limits): Map<string, Range[] | null> {
  const found = new Map<string, Range[] | null>()
  // Git calls a file over the threshold binary, unread.
  const args = ['-c', `core.bigFileThreshold=${limits.split}`, 'diff-tree', '-r', '-p', '-U0', '--diff-filter=M', '--full-index', '--inter-hunk-context=0', '--diff-algorithm=myers', '--indent-heuristic', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '-O/dev/null', start, finish]
  withFolder(store, (dir) => {
    const file = path.join(dir, 'diff')
    gitInto(store, args, file)
    let pair = ''
    let ranges: Range[] = []
    eachLine(file, (line) => {
      const index = /^index ([0-9a-f]+)\.\.([0-9a-f]+)/.exec(line)
      if (index) {
        pair = pairOf(index[1] as string, index[2] as string)
        ranges = []
        found.set(pair, ranges)
        return
      }
      if (line.startsWith('Binary files ')) found.set(pair, null)
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (!m) return
      const oldCount = m[2] === undefined ? 1 : Number(m[2])
      const newCount = m[4] === undefined ? 1 : Number(m[4])
      // With no lines on one side, the number is the line the other side's lines follow.
      ranges.push({ oldAt: oldCount ? Number(m[1]) - 1 : Number(m[1]), oldCount, newAt: newCount ? Number(m[3]) - 1 : Number(m[3]), newCount })
    })
  })
  return found
}

function clipped(line: Buffer): string {
  const text = line.subarray(0, 16 * HINT).toString('utf8').trim().replace(/\s+/g, ' ')
  return text.length > HINT ? `${text.slice(0, HINT - 3)}...` : text
}

const hintOfFile = (bytes: Buffer): string => {
  const lf = bytes.indexOf(10)
  return bytes.includes(0) ? '' : clipped(lf < 0 ? bytes : bytes.subarray(0, lf))
}

export function units(store: Store, start: string, finish: string, limits: Limits = LIMITS): Unit[] {
  const raw = nulList(git(store, ['diff-tree', '-r', '-z', '--no-renames', '--no-abbrev', start, finish]))
  const entries: (Entry & { status: string })[] = []
  for (let i = 0; i < raw.length; i += 2) {
    const [fromMode, mode, fromOid, oid, status] = (raw[i] as string).slice(1).split(' ') as [string, string, string, string, string]
    const had = status !== 'A'
    const has = status !== 'D'
    entries.push({ path: textOf(raw[i + 1] as string), status, fromMode: had ? fromMode : null, fromOid: had ? fromOid : null, mode: has ? mode : null, oid: has ? oid : null })
  }

  const sizes = sizesOf(store, entries.flatMap((e) => [e.fromOid, e.oid].filter((o) => o !== null)))
  // A content that left one path and came to one other. With more of either, which went where is a
  // guess, and empty files are all alike.
  const ends = new Map<string, { went: Entry[]; came: Entry[] }>()
  for (const { status, ...e } of entries) {
    if (status !== 'A' && status !== 'D') continue
    const oid = (e.oid ?? e.fromOid) as string
    const at = ends.get(oid) ?? { went: [], came: [] }
    ends.set(oid, at)
    if (status === 'D') at.went.push(e)
    else at.came.push(e)
  }
  const move = (oid: string): { went: Entry; came: Entry } | null => {
    const at = ends.get(oid)
    return at?.went.length === 1 && at.came.length === 1 && sizes.get(oid) !== 0 ? { went: at.went[0] as Entry, came: at.came[0] as Entry } : null
  }
  const done = new Set<string>()

  // What must be read, in one go: a file that came or went for its first line, a changed one whole,
  // both its ends one after the other.
  const over = (limit: number, ...oids: (string | null)[]): boolean => oids.some((o) => o !== null && (sizes.get(o) ?? 0) > limit)
  const tooLarge = (e: Entry): boolean => over(limits.split, e.fromOid, e.oid)
  const isHunks = (e: Entry & { status: string }): boolean => e.status !== 'A' && e.status !== 'D' && e.fromMode === e.mode && !tooLarge(e)
  const ranges = entries.some(isHunks) ? rangesOf(store, start, finish, limits) : new Map<string, Range[] | null>()
  const hints = new Map<string, string>()
  const wanted: { oid: string; take: (bytes: Buffer) => void }[] = []
  for (const e of entries) {
    if (e.status === 'A' || e.status === 'D') {
      const oid = (e.oid ?? e.fromOid) as string
      if (!over(limits.hint, oid)) wanted.push({ oid, take: (bytes) => void hints.set(oid, hintOfFile(bytes)) })
    } else if (isHunks(e)) {
      const pair = pairOf(e.fromOid, e.oid)
      const found = ranges.get(pair)
      if (found === undefined) throw new Refused(`git named ${e.path} as changed and then showed no change in it, so no version of it can be trusted`)
      if (!found) continue
      let before: Buffer = Buffer.alloc(0)
      wanted.push({ oid: e.fromOid as string, take: (bytes) => void (before = bytes) })
      wanted.push({
        oid: e.oid as string,
        take: (after) => {
          checkRanges(e.path, before, after, found)
          const oldLines = linesOf(before)
          const newLines = linesOf(after)
          found.forEach((r, i) => hints.set(`${pair} ${i}`, clipped(r.newCount ? slice(newLines, r.newAt, r.newAt + 1) : slice(oldLines, r.oldAt, r.oldAt + 1))))
          before = Buffer.alloc(0)
        },
      })
    }
  }
  readBlobs(store, wanted.map((w) => w.oid), (bytes, i) => wanted[i]?.take(bytes))

  const out: Unit[] = []
  const add = (u: Omit<Unit, 'id' | 'name'>): void => {
    const ends = u.files.map((f) => [f.path, f.fromMode, f.mode])
    const what = u.range ? [u.range.oldAt, u.range.oldCount, u.range.newAt, u.range.newCount] : u.files.map((f) => [f.fromOid, f.oid])
    const name = crypto.createHash('sha256').update(JSON.stringify([start, finish, ends, what])).digest('hex').slice(0, 6)
    out.push({ id: out.length + 1, name, ...u })
  }
  const whole = (kind: Kind, files: Entry[], name: string, hint: string, from: string | null = null): void =>
    add({ path: name, from, kind, line: 1, removed: 0, added: 0, hint, files, range: null })

  for (const { status, ...e } of entries) {
    const oid = status === 'D' ? e.fromOid : status === 'A' ? e.oid : null
    const pairOfEnds = oid === null ? null : move(oid)
    if (oid !== null && pairOfEnds) {
      if (!done.has(oid)) whole('moved', [pairOfEnds.went, pairOfEnds.came], pairOfEnds.came.path, hints.get(oid) ?? '', pairOfEnds.went.path)
      done.add(oid)
      continue
    }
    if (status === 'A') whole('added', [e], e.path, hints.get(e.oid as string) ?? '')
    else if (status === 'D') whole('deleted', [e], e.path, hints.get(e.fromOid as string) ?? '')
    else if (e.fromMode !== e.mode) whole('mode', [e], e.path, `${e.fromMode} to ${e.mode}`)
    else if (tooLarge(e)) whole('large', [e], e.path, 'too large to split')
    else {
      const pair = pairOf(e.fromOid, e.oid)
      const found = ranges.get(pair)
      if (!found) {
        whole('binary', [e], e.path, '')
        continue
      }
      found.forEach((r, i) =>
        add({ path: e.path, from: null, kind: 'hunk', line: r.newCount ? r.newAt + 1 : Math.max(r.newAt, 1), removed: r.oldCount, added: r.newCount, hint: hints.get(`${pair} ${i}`) ?? '', files: [e], range: r }),
      )
    }
  }
  return out
}

export type Built = { tree: string } | { cannot: string }

// Every file of a tree, by its path in git's own bytes.
export type Listing = Map<string, { mode: string; oid: string }>

export function listTree(store: Store, tree: string): Listing {
  const held: Listing = new Map()
  for (const line of nulList(git(store, ['ls-tree', '-r', '-z', '--full-tree', tree]))) {
    const tab = line.indexOf('\t')
    const [mode, , oid] = line.slice(0, tab).split(' ') as [string, string, string]
    held.set(line.slice(tab + 1), { mode, oid })
  }
  return held
}

// The whole list of the tree is given to git once.
function writeTree(store: Store, dir: string, held: Listing): string {
  // update-index insists on a work tree though it reads nothing from it here: the scratch folder.
  const ask = { index: path.join(dir, 'index'), workTree: dir }
  git(store, ['update-index', '-z', '--index-info'], { ...ask, input: Buffer.from([...held].map(([name, e]) => `${e.mode} ${e.oid}\t${name}\0`).join(''), 'latin1') })
  return gitLine(store, ['write-tree'], ask)
}

// The files 0 to `count` - 1 of a scratch folder, put into the store.
const hashFiles = (store: Store, dir: string, count: number): string[] =>
  gitLine(store, ['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: Array.from({ length: count }, (_, i) => `${path.basename(dir)}/${i}\n`).join('') }).split('\n')

/** A file of a version: one the store has, or bytes it may not have yet. */
export type Content = { mode: string; oid: string } | { mode: string; bytes: Buffer }

/** A tree of these files, by path in git's own bytes; or why no folder could hold them. */
export function treeOf(store: Store, files: Map<string, Content>): Built {
  const why = clash([...files.keys()])
  if (why) return { cannot: why }
  return withFolder(store, (dir): Built => {
    const held: Listing = new Map()
    const fresh: { name: string; mode: string }[] = []
    for (const [name, c] of files) {
      if ('oid' in c) held.set(name, c)
      else {
        fs.writeFileSync(path.join(dir, String(fresh.length)), c.bytes)
        fresh.push({ name, mode: c.mode })
      }
    }
    if (fresh.length) hashFiles(store, dir, fresh.length).forEach((oid, i) => held.set(fresh[i]?.name as string, { mode: fresh[i]?.mode as string, oid }))
    return { tree: writeTree(store, dir, held) }
  })
}

/**
 * The start with these units laid on it, as a tree; or why that cannot be: the paths would clash,
 * so these units need others. Nothing is forced. Any other trouble is thrown. A run builds its
 * versions along the chain (chain.ts); this is the same for the units of one diff.
 */
export function build(store: Store, start: string, chosen: Unit[]): Built {
  const held = listTree(store, start)
  const whole = chosen.filter((u) => !u.range).flatMap((u) => u.files)
  for (const e of whole) if (e.oid === null) held.delete(rawOf(e.path))
  for (const e of whole) if (e.oid !== null) held.set(rawOf(e.path), { mode: e.mode as string, oid: e.oid })
  const why = clash([...held.keys()])
  if (why) return { cannot: why }

  const files = new Map<string, { entry: Entry; ranges: Range[] }>()
  for (const u of chosen) {
    if (!u.range) continue
    const file = files.get(u.path) ?? { entry: u.files[0] as Entry, ranges: [] }
    file.ranges.push(u.range)
    files.set(u.path, file)
  }
  return withFolder(store, (dir): Built => {
    const spliced = [...files.values()]
    if (spliced.length) {
      let before: Buffer = Buffer.alloc(0)
      readBlobs(store, spliced.flatMap((f) => [f.entry.fromOid as string, f.entry.oid as string]), (bytes, i) => {
        if (i % 2 === 0) {
          before = bytes
          return
        }
        const { ranges } = spliced[(i - 1) / 2] as { ranges: Range[] }
        ranges.sort((a, b) => a.oldAt - b.oldAt)
        fs.writeFileSync(path.join(dir, String((i - 1) / 2)), splice(linesOf(before), linesOf(bytes), ranges))
      })
      const oids = hashFiles(store, dir, spliced.length)
      spliced.forEach((f, i) => held.set(rawOf(f.entry.path), { mode: f.entry.mode as string, oid: oids[i] as string }))
    }
    return { tree: writeTree(store, dir, held) }
  })
}
