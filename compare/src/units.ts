// The units between two captures, and the tree of any choice of them laid on the start.
//
// A unit is one zero-context hunk of one file. A file that was added, deleted, is binary or changed
// its mode is one unit whole, mode and content; a file deleted and a file added with the same
// content are one unit, "moved". Git says which files and which line ranges changed. A cell's file
// is put together here from the two files' own lines: the start's, with each chosen range replaced
// by the finish's lines for it. A cell is a tree id, made in a scratch index with no working folder.

import path from 'node:path'
import { git, gitLine, Refused, withScratch } from './git.ts'
import type { Store } from './git.ts'
import { nulList, textOf } from './capture.ts'

export type Kind = 'hunk' | 'added' | 'deleted' | 'binary' | 'mode' | 'moved'

/** Which lines of the start's file give way to which lines of the finish's. Counted from 0. */
export type Range = { oldAt: number; oldCount: number; newAt: number; newCount: number }

// One path's two ends. A side that has no file has no mode and no id.
export type Entry = { path: string; fromMode: string | null; fromOid: string | null; mode: string | null; oid: string | null }

export type Unit = {
  id: number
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

/** The lines of a file as bytes, split after each LF. A CR stays in its line. */
function linesOf(bytes: Buffer): Buffer[] {
  const out: Buffer[] = []
  for (let at = 0; at < bytes.length; ) {
    const lf = bytes.indexOf(10, at)
    const end = lf < 0 ? bytes.length : lf + 1
    out.push(bytes.subarray(at, end))
    at = end
  }
  return out
}

// The start's lines with these ranges, in the file's order, replaced by the finish's.
function splice(start: Buffer[], finish: Buffer[], ranges: Range[]): Buffer {
  const out: Buffer[] = []
  let at = 0
  for (const r of ranges) {
    out.push(...start.slice(at, r.oldAt), ...finish.slice(r.newAt, r.newAt + r.newCount))
    at = r.oldAt + r.oldCount
  }
  out.push(...start.slice(at))
  return Buffer.concat(out)
}

/** Refuses ranges that are out of order or overlap, or do not give each end back exactly. */
export function checkRanges(file: string, start: Buffer, finish: Buffer, ranges: Range[]): void {
  const wrong = (what: string): never => {
    throw new Refused(`${file}: its changed ranges ${what}, so no version of it can be trusted`)
  }
  let oldEnd = 0
  let newEnd = 0
  for (const r of ranges) {
    if (r.oldAt < oldEnd || r.newAt < newEnd) wrong('are out of order or overlap')
    oldEnd = r.oldAt + r.oldCount
    newEnd = r.newAt + r.newCount
  }
  const from = linesOf(start)
  const to = linesOf(finish)
  if (!splice(from, to, ranges).equals(finish)) wrong('do not give the finish back')
  if (!splice(from, to, []).equals(start)) wrong('do not give the start back')
}

const blob = (store: Store, oid: string): Buffer => git(store, ['cat-file', 'blob', oid])

// The line ranges git sees between two files. Only the `@@` headers are read; null: binary.
function rangesOf(store: Store, from: string, to: string): Range[] | null {
  const out = git(store, ['diff', '-U0', '--inter-hunk-context=0', '--no-ext-diff', '--no-textconv', '--no-color', from, to]).toString('latin1')
  if (/^Binary files /m.test(out)) return null
  const ranges: Range[] = []
  for (const m of out.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const oldCount = m[2] === undefined ? 1 : Number(m[2])
    const newCount = m[4] === undefined ? 1 : Number(m[4])
    // With no lines on one side, the number is the line the other side's lines follow.
    ranges.push({ oldAt: oldCount ? Number(m[1]) - 1 : Number(m[1]), oldCount, newAt: newCount ? Number(m[3]) - 1 : Number(m[3]), newCount })
  }
  return ranges
}

const clipped = (line: Buffer | undefined): string => {
  const text = (line?.toString('utf8') ?? '').trim().replace(/\s+/g, ' ')
  return text.length > HINT ? `${text.slice(0, HINT - 3)}...` : text
}

const hintOfFile = (store: Store, oid: string): string => {
  const bytes = blob(store, oid)
  return bytes.includes(0) ? '' : clipped(linesOf(bytes)[0])
}

export function units(store: Store, start: string, finish: string): Unit[] {
  const raw = nulList(git(store, ['diff-tree', '-r', '-z', '--no-renames', '--no-abbrev', start, finish]))
  const entries: (Entry & { status: string })[] = []
  for (let i = 0; i < raw.length; i += 2) {
    const [fromMode, mode, fromOid, oid, status] = (raw[i] as string).slice(1).split(' ') as [string, string, string, string, string]
    const had = status !== 'A'
    const has = status !== 'D'
    entries.push({ path: textOf(raw[i + 1] as string), status, fromMode: had ? fromMode : null, fromOid: had ? fromOid : null, mode: has ? mode : null, oid: has ? oid : null })
  }

  // The content that left one path and came to another.
  const left = new Set(entries.filter((e) => e.status === 'D').map((e) => e.fromOid))
  const moved = new Set(entries.filter((e) => e.status === 'A' && left.has(e.oid)).map((e) => e.oid))
  const done = new Set<string>()

  const out: Unit[] = []
  const add = (u: Omit<Unit, 'id'>): void => void out.push({ id: out.length + 1, ...u })
  const whole = (kind: Kind, files: Entry[], name: string, hint: string, from: string | null = null): void =>
    add({ path: name, from, kind, line: 1, removed: 0, added: 0, hint, files, range: null })

  for (const { status, ...e } of entries) {
    const oid = status === 'D' ? e.fromOid : status === 'A' ? e.oid : null
    if (oid && moved.has(oid)) {
      if (done.has(oid)) continue
      done.add(oid)
      const all = entries.filter((o) => (o.status === 'D' && o.fromOid === oid) || (o.status === 'A' && o.oid === oid))
      const came = all.find((o) => o.status === 'A') as Entry
      const went = all.find((o) => o.status === 'D') as Entry
      whole('moved', all.map(({ status: _, ...o }) => o), came.path, hintOfFile(store, oid), went.path)
      continue
    }
    if (status === 'A') whole('added', [e], e.path, hintOfFile(store, e.oid as string))
    else if (status === 'D') whole('deleted', [e], e.path, hintOfFile(store, e.fromOid as string))
    else if (e.fromMode !== e.mode) whole('mode', [e], e.path, `${e.fromMode} to ${e.mode}`)
    else {
      const from = e.fromOid as string
      const to = e.oid as string
      const ranges = rangesOf(store, from, to)
      if (!ranges) {
        whole('binary', [e], e.path, '')
        continue
      }
      const before = blob(store, from)
      const after = blob(store, to)
      checkRanges(e.path, before, after, ranges)
      const oldLines = linesOf(before)
      const newLines = linesOf(after)
      for (const r of ranges) {
        const first = r.newCount ? newLines[r.newAt] : oldLines[r.oldAt]
        add({ path: e.path, from: null, kind: 'hunk', line: r.newCount ? r.newAt + 1 : Math.max(r.newAt, 1), removed: r.oldCount, added: r.newCount, hint: clipped(first), files: [e], range: r })
      }
    }
  }
  return out
}

export type Built = { tree: string } | { cannot: string }

/** The start with these units laid on it, as a tree; or why that cannot be. Nothing is forced. */
export function build(store: Store, start: string, chosen: Unit[]): Built {
  return withScratch(store, (index): Built => {
    // update-index insists on a work tree though it reads nothing from it here: the empty scratch folder.
    const ask = { index, workTree: path.dirname(index) }
    git(store, ['read-tree', start], ask)
    const put = (mode: string, oid: string, file: string): Buffer => git(store, ['update-index', '--add', '--cacheinfo', `${mode},${oid},${file}`], ask)
    try {
      // Removals first: a file may have to go before a folder of its name can come.
      const whole = chosen.filter((u) => !u.range).flatMap((u) => u.files)
      for (const e of whole) if (e.oid === null) git(store, ['update-index', '--force-remove', '--', e.path], ask)
      for (const e of whole) if (e.oid !== null) put(e.mode as string, e.oid, e.path)

      const files = new Map<string, { entry: Entry; ranges: Range[] }>()
      for (const u of chosen) {
        if (!u.range) continue
        const file = files.get(u.path) ?? { entry: u.files[0] as Entry, ranges: [] }
        file.ranges.push(u.range)
        files.set(u.path, file)
      }
      for (const { entry, ranges } of files.values()) {
        ranges.sort((a, b) => a.oldAt - b.oldAt)
        const bytes = splice(linesOf(blob(store, entry.fromOid as string)), linesOf(blob(store, entry.oid as string)), ranges)
        put(entry.mode as string, gitLine(store, ['hash-object', '-w', '--stdin'], { input: bytes }), entry.path)
      }
      return { tree: gitLine(store, ['write-tree'], ask) }
    } catch (e) {
      return { cannot: (e as Error).message.split('\n')[0] as string }
    }
  })
}
