// What each change needs. Captures follow each other; the units between two of them are an edge, and
// a unit on a later edge may be made on lines an earlier one wrote. Every line that ever existed is
// told apart from every other, whatever its text, so a unit requires the units that produced the
// lines it takes away or stands beside, and those that put two lines side by side by taking out what
// lay between. A choice of units is valid when it holds all that its units require. It is then
// replayed from the first capture, each unit where it was made: by its lines, never by their text.
//
// Nothing here reads a store or lines two files up: the caller gives the units of each edge, their
// ranges with them, and a way to read a content. The rule is Codex's; compare/test/ref/ has its
// reference and the verifier this file is held to.
//
// A file is kept as runs, each some lines in a row of one source: a content the store has, or what
// one unit wrote. A file no unit splits is never read.

import { Refused } from './git.ts'
import { checkRanges, linesOf, slice } from './units.ts'
import type { Content, Entry, Lines, Range, Unit } from './units.ts'

// The first and the last, counted from 0.
type Span = [first: number, last: number]

/**
 * Where else a hunk could sit with every other hunk of its edge where it is: anywhere from `up` lines
 * above its place to `down` lines below it, each giving the same two files. `lines` are the lines that
 * stayed and that one of those places would have made its own, or told apart otherwise; `joins` are
 * the places between lines it could have been at, each named by the line below it. Both are counted
 * in the file as the edge left it.
 */
export type Match = { up: number; down: number; lines: Span[]; joins: Span }

/** A unit of a chain. `id` is its place in the chain, from 1, and so is its edge's. */
export type ChainUnit = Unit & {
  edge: number
  // The units it reads, each of an earlier edge. What those require comes with them.
  requires: number[]
  // It could sit elsewhere, and that was seen. null: it could not, with the other hunks as they are.
  match: Match | null
  // The units with a match that this one goes by: it requires them, itself or through others, or it
  // reads a line that stayed and that another place of theirs would have touched.
  depends: number[]
  // The wider suspicion: one of its lines, or one it reads, had an equal somewhere in the file, near
  // or not. It marks many that could sit nowhere else, so it is kept and not printed.
  inferred: boolean
}

export type Refusal =
  // `chain` leads from a chosen unit to the earliest one missing, each requiring the next.
  | { ok: false; reason: 'requires'; outcome: 'unknown'; missing: number[]; chain: number[] }
  | { ok: false; reason: 'preimage'; outcome: 'unknown'; edge: number }

export type Lineage = {
  units: ChainUnit[]
  /** These units and all they require. */
  closure: (ids: Iterable<number>) => number[]
  /** Whether these hold all they require. Nothing is added. */
  check: (ids: Iterable<number>, held?: Iterable<number>) => { ok: true } | Refusal
  /** Every file of the version these make, or why there is none. Never part of one. */
  replay: (ids: Iterable<number>, held?: Iterable<number>) => { ok: true; files: Map<string, Content> } | Refusal
  /** The units of that version as their places come, from each file's top. One whose lines have all gone again is not there. */
  places: (ids: Iterable<number>) => number[]
}

// `weak`: the lines an equal was seen for. `near`: the lines another place of some unit would have
// touched, with those units.
type Source = { producer: number | null; oid: string | null; lines: Lines | null; weak: Set<number>; near: Map<number, number[]> }
type Run = { of: Source; from: number; to: number }
type Row = { of: Source; line: number }
// `owner` is the unit that made the file whole, null for one of the first capture. A file is `whole`
// until a unit splits it. `joins[k]` lies before run k: the units that took out what was there.
type Whole = { owner: number | null; mode: string; whole: Source }
type Split = { owner: number | null; mode: string; runs: Run[]; joins: number[][] }
type File = Whole | Split
type Files = Map<string, File>

type Hunk = { unit: ChainUnit; owner: number | null; old: Run[]; oldCount: number; put: Run | null; left: Row | null; right: Row | null; last: boolean }
type Swap = { unit: ChainUnit; before: File | null; after: File | null }
type Op = Hunk | Swap

const endsOpen = (f: Lines): boolean => f.bytes.length > 0 && f.bytes[f.bytes.length - 1] !== 10
const textAt = (f: Lines, line: number): string => f.bytes.toString('latin1', f.at[line], f.at[line + 1])
const size = (runs: Run[]): number => runs.reduce((n, r) => n + r.to - r.from, 0)
const bytesOf = (f: Split): Buffer => Buffer.concat(f.runs.map((r) => slice(r.of.lines as Lines, r.from, r.to)))
const rangeOf = (u: Unit): Range => u.range as Range

function split(file: File): Split {
  if (!('whole' in file)) return file
  const count = (file.whole.lines as Lines).count
  return { owner: file.owner, mode: file.mode, runs: count ? [{ of: file.whole, from: 0, to: count }] : [], joins: count ? [[], []] : [[]] }
}

// The file with a boundary between two runs at this line, and which boundary it is.
function cut(file: Split, line: number): { file: Split; at: number } {
  let start = 0
  for (const [k, r] of file.runs.entries()) {
    if (start === line) return { file, at: k }
    const end = start + r.to - r.from
    if (line < end) {
      const middle = r.from + line - start
      const runs = [...file.runs.slice(0, k), { ...r, to: middle }, { ...r, from: middle }, ...file.runs.slice(k + 1)]
      return { file: { ...file, runs, joins: [...file.joins.slice(0, k + 1), [], ...file.joins.slice(k + 1)] }, at: k + 1 }
    }
    start = end
  }
  if (start !== line) throw new Error('a line past the end of its file')
  return { file, at: file.runs.length }
}

function runsIn(file: Split, from: number, to: number): Run[] {
  const top = cut(file, from)
  const end = cut(top.file, to)
  return end.file.runs.slice(top.at, end.at)
}

function rowAt(file: Split, line: number): Row | null {
  let start = 0
  for (const r of file.runs) {
    const end = start + r.to - r.from
    if (line >= start && line < end) return { of: r.of, line: r.from + line - start }
    start = end
  }
  return null
}

// Where one line of a source is in the file, or -1. No line is ever in a file twice.
function find(file: Split, row: Row): number {
  let start = 0
  for (const r of file.runs) {
    if (r.of === row.of && row.line >= r.from && row.line < r.to) return start + row.line - r.from
    start += r.to - r.from
  }
  return -1
}

// The units at the joins from above one line to above another.
function joinsIn(file: Split, from: number, to: number): number[] {
  const found: number[] = []
  let at = 0
  file.joins.forEach((ids, k) => {
    if (at >= from && at <= to) found.push(...ids)
    const r = file.runs[k]
    if (r) at += r.to - r.from
  })
  return found
}

// The same lines of the same sources, however they are cut into runs.
function sameRuns(a: Run[], b: Run[]): boolean {
  const joined = (runs: Run[]): Run[] => {
    const out: Run[] = []
    for (const r of runs) {
      const last = out[out.length - 1]
      if (last && last.of === r.of && last.to === r.from) out[out.length - 1] = { ...last, to: r.to }
      else out.push(r)
    }
    return out
  }
  const [x, y] = [joined(a), joined(b)]
  return x.length === y.length && x.every((r, k) => r.of === y[k]?.of && r.from === y[k]?.from && r.to === y[k]?.to)
}

function sameFile(a: File, b: File): boolean {
  if (a.owner !== b.owner || a.mode !== b.mode) return false
  return 'whole' in a && 'whole' in b ? a.whole === b.whole : sameRuns(split(a).runs, split(b).runs)
}

// Where a hunk's own lines are in this file, in one piece, or its two neighbours side by side. -1:
// they are not.
function locate(file: Split, op: Hunk): number {
  const [first] = op.old
  if (!first) {
    const at = op.left ? find(file, op.left) + 1 : 0
    if (op.left && !at) return -1
    const next = rowAt(file, at)
    return next?.of === op.right?.of && next?.line === op.right?.line ? at : -1
  }
  const at = find(file, { of: first.of, line: first.from })
  const end = at + op.oldCount
  if (at < 0 || end > size(file.runs) || !sameRuns(runsIn(file, at, end), op.old)) return -1
  // A last line without its LF would run into whatever came after it.
  return op.last && end !== size(file.runs) ? -1 : at
}

function replace(file: Split, line: number, op: Hunk): Split {
  const { file: opened, at: i } = cut(file, line)
  const { file: f, at: j } = cut(opened, line + op.oldCount)
  // Taking lines out puts two others side by side: whoever reads that place later needs this unit,
  // and those whose lines went from there before. Lines put in keep the joins at their two ends.
  let between: number[][] = [[], []]
  if (!op.put) between = [[...new Set([op.unit.id, ...f.joins.slice(i, j + 1).flat()])]]
  else if (op.oldCount) between = [f.joins[i] as number[], f.joins[j] as number[]]
  return { ...f, runs: [...f.runs.slice(0, i), ...(op.put ? [op.put] : []), ...f.runs.slice(j)], joins: [...f.joins.slice(0, i), ...between, ...f.joins.slice(j + 1)] }
}

// Lays some units of one edge on the files. No two units of an edge touch one path, but for the
// hunks of one file: those are all found in the file as it came and go in from the bottom up, since
// lines never change places. False when one does not find its own: the files are then no version of
// anything. With all that is required there, each finds it.
function lay(files: Files, ops: Op[]): boolean {
  const hunks = new Map<string, Hunk[]>()
  for (const op of ops) {
    const { path, from } = op.unit
    if ('old' in op) {
      hunks.set(path, [...(hunks.get(path) ?? []), op])
      continue
    }
    if (op.before) {
      const here = files.get(from ?? path)
      if (!here || !sameFile(here, op.before)) return false
      files.delete(from ?? path)
    }
    if (op.after) {
      if (files.has(path)) return false
      files.set(path, op.after)
    }
  }
  for (const [path, list] of hunks) {
    const file = files.get(path)
    if (!file || list.some((op) => op.owner !== file.owner)) return false
    const given = split(file)
    let made = given
    for (const op of list.reverse()) {
      const at = locate(given, op)
      if (at < 0) return false
      made = replace(made, at, op)
    }
    files.set(path, made)
  }
  return true
}

// Ranges lie apart, keep as many lines between them on one side as on the other, and each changes
// something. That they give both files back is for checkRanges.
function checkApart(path: string, before: Lines, after: Lines, ranges: Range[]): void {
  let oldEnd = 0
  let newEnd = 0
  ranges.forEach((r, k) => {
    const counts = [r.oldAt, r.oldCount, r.newAt, r.newCount].every((n) => Number.isSafeInteger(n) && n >= 0)
    if (!counts || r.oldAt - oldEnd !== r.newAt - newEnd || r.oldAt - oldEnd < (k ? 1 : 0)) throw new Refused(`${path}: its changed ranges do not keep the lines between them, so no version of it can be trusted`)
    oldEnd = r.oldAt + r.oldCount
    newEnd = r.newAt + r.newCount
    if (slice(before, r.oldAt, oldEnd).equals(slice(after, r.newAt, newEnd))) throw new Refused(`${path}: one of its changed ranges changes nothing, so no version of it can be trusted`)
  })
}

// The texts of changed lines that the other side has too: they could have been matched otherwise.
// Those lines are marked where they stand, the ones that stayed among them.
function alike(file: Split, before: Lines, after: Lines, ranges: Range[]): Set<string> {
  const gone = new Set<string>()
  const came = new Set<string>()
  for (const r of ranges) {
    for (let i = 0; i < r.oldCount; i++) gone.add(textAt(before, r.oldAt + i))
    for (let i = 0; i < r.newCount; i++) came.add(textAt(after, r.newAt + i))
  }
  const both = new Set<string>()
  const meet = (f: Lines, changed: Set<string>): void => {
    for (let i = 0; changed.size && i < f.count; i++) {
      const text = textAt(f, i)
      if (changed.has(text)) both.add(text)
    }
  }
  meet(after, gone)
  meet(before, came)
  let line = 0
  if (both.size) for (const r of file.runs) for (let i = r.from; i < r.to; i++) if (both.has(textAt(before, line++))) r.of.weak.add(i)
  return both
}

const isWeak = (r: Run): boolean => {
  if (r.of.weak.size) for (let i = r.from; i < r.to; i++) if (r.of.weak.has(i)) return true
  return false
}

const nearIn = (r: Run): number[] => [...r.of.near].flatMap(([line, ids]) => (line >= r.from && line < r.to ? ids : []))

// Where else one of these ranges could lie, the others staying. It moves up a line when the line
// above it is one that stayed and the last line it takes is, byte for byte, the last one it gives:
// for a range that only puts lines in or only takes them out that is the line above itself. It moves
// down likewise. A line that stayed must be left between it and the next range.
function matchOf(before: Lines, after: Lines, ranges: Range[], k: number): Match | null {
  const { oldAt, oldCount, newAt, newCount } = ranges[k] as Range
  const [prev, next] = [ranges[k - 1], ranges[k + 1]]
  const top = prev ? prev.oldAt + prev.oldCount + 1 : 0
  const end = next ? next.oldAt - 1 : before.count
  const same = (a: number, b: number): boolean => slice(before, a, a + 1).equals(slice(after, b, b + 1))
  let [up, down] = [0, 0]
  while (oldAt - up > top && same(oldAt + oldCount - 1 - up, newAt + newCount - 1 - up)) up++
  while (oldAt + oldCount + down < end && same(oldAt + down, newAt + down)) down++
  if (!up && !down) return null
  const below = newAt + newCount
  const lines: Span[] = [...(up ? [[newAt - up, newAt - 1] satisfies Span] : []), ...(down ? [[below, below + down - 1] satisfies Span] : [])]
  return { up, down, lines, joins: [newAt - up, below + down] }
}

/**
 * The lineage of a chain. `base` is the first capture: every file a unit touches, at the least; the
 * others are the caller's. `edges` are the units of each edge as units.ts lists them. `read` gives a
 * content the store has: it is asked only for the ends of files that are split.
 */
export function lineage(base: Map<string, { mode: string; oid: string }>, edges: Unit[][], read: (oid: string) => Buffer): Lineage {
  const whole = (producer: number | null, mode: string, oid: string): Whole => ({ owner: producer, mode, whole: { producer, oid, lines: null, weak: new Set(), near: new Map() } })
  const first: Files = new Map([...base].map(([path, e]) => [path, whole(null, e.mode, e.oid)]))
  const files: Files = new Map(first)
  // What each path holds by now, as the edges say it, and the unit that last emptied it.
  const holds = new Map([...base].map(([path, e]) => [path, `${e.mode} ${e.oid}`]))
  const emptied = new Map<string, number>()
  const units: ChainUnit[] = []
  const steps: Op[][] = []
  // For each unit, those with a match among all it requires.
  const matched: Set<number>[] = []

  const add = (u: Unit, edge: number, needs: Set<number | null>, reads: Run[], weak: boolean, match: Match | null): ChainUnit => {
    const requires = [...needs].filter((id) => id !== null).sort((a, b) => a - b)
    const through = new Set(requires.flatMap((id) => [...(units[id - 1]?.match ? [id] : []), ...(matched[id - 1] as Set<number>)]))
    const depends = [...new Set([...through, ...reads.flatMap(nearIn)])].sort((a, b) => a - b)
    const unit: ChainUnit = { ...u, id: units.length + 1, edge, requires, match, depends, inferred: weak || reads.some(isWeak) || requires.some((id) => units[id - 1]?.inferred) }
    units.push(unit)
    matched.push(through)
    return unit
  }

  function swap(u: Unit, edge: number): Swap {
    const before = files.get(u.from ?? u.path) ?? null
    const came = u.files.find((f) => f.oid !== null)
    const needs = new Set<number | null>()
    let reads: Run[] = []
    if (before) {
      needs.add(before.owner)
      // One never read has no line anything was seen for.
      const lines = 'whole' in before && !before.whole.lines ? null : split(before)
      reads = lines?.runs ?? []
      for (const r of reads) needs.add(r.of.producer)
      for (const id of lines?.joins.flat() ?? []) needs.add(id)
    }
    // A path that was taken once is free only since the unit that took its file away.
    if (came?.fromOid === null) needs.add(emptied.get(u.path) ?? null)
    const unit = add(u, edge, needs, reads, false, null)
    if (u.files.some((f) => f.oid === null)) emptied.set(u.from ?? u.path, unit.id)
    return { unit, before, after: came ? whole(unit.id, came.mode as string, came.oid as string) : null }
  }

  // The hunks of one file on one edge, and the bytes they must come to.
  function hunksOf(list: Unit[], edge: number): { ops: Hunk[]; path: string; bytes: Buffer } {
    const { path, files: ends } = list[0] as Unit
    const found = files.get(path) as File
    if ('whole' in found) found.whole.lines ??= linesOf(read(found.whole.oid as string))
    const file = split(found)
    const start = bytesOf(file)
    const bytes = read((ends[0] as Entry).oid as string)
    const [before, after] = [linesOf(start), linesOf(bytes)]
    const ranges = list.map(rangeOf)
    checkApart(path, before, after, ranges)
    checkRanges(path, start, bytes, ranges)
    const both = alike(file, before, after, ranges)
    const ops = list.map((u, k): Hunk => {
      const { oldAt, oldCount, newAt, newCount } = rangeOf(u)
      const end = oldAt + oldCount
      const old = runsIn(file, oldAt, end)
      const [left, right] = [rowAt(file, oldAt - 1), rowAt(file, end)]
      // Its own copy: the file it came in is not kept.
      const lines = newCount ? linesOf(Buffer.from(slice(after, newAt, newAt + newCount))) : null
      const last = lines !== null && endsOpen(lines)
      const reads = oldCount ? old : [left, right].filter((r) => r !== null).map((r): Run => ({ of: r.of, from: r.line, to: r.line + 1 }))
      // Lines put in read the place between their neighbours. Lines taken out read the places
      // between them, and the one below too when what comes has no last LF: only an end may follow.
      const joins = oldCount ? joinsIn(file, oldAt + 1, last ? end : end - 1) : joinsIn(file, oldAt, oldAt)
      let weak = false
      for (let i = 0; lines && both.size && !weak && i < lines.count; i++) weak = both.has(textAt(lines, i))
      const unit = add(u, edge, new Set([file.owner, ...reads.map((r) => r.of.producer), ...joins]), reads, weak, matchOf(before, after, ranges, k))
      return { unit, owner: file.owner, old, oldCount, put: lines && { of: { producer: unit.id, oid: null, lines, weak: new Set(), near: new Map() }, from: 0, to: lines.count }, left, right, last }
    })
    // The lines a later edge must know of. Whoever reads a place between two lines reads those lines
    // too, or requires the unit that brought them together, so the joins need no mark of their own.
    for (const { unit } of ops) {
      if (!unit.match) continue
      const { oldAt, oldCount } = rangeOf(unit)
      const end = oldAt + oldCount
      for (const r of [...runsIn(file, oldAt - unit.match.up, oldAt), ...runsIn(file, end, end + unit.match.down)]) {
        for (let line = r.from; line < r.to; line++) r.of.near.set(line, [...(r.of.near.get(line) ?? []), unit.id])
      }
    }
    return { ops, path, bytes }
  }

  edges.forEach((list, k) => {
    const edge = k + 1
    for (const f of list.flatMap((u) => u.files)) {
      if (holds.get(f.path) !== (f.fromOid === null ? undefined : `${f.fromMode} ${f.fromOid}`)) throw new Refused(`edge ${edge} of the chain does not find ${f.path} as the one before left it, so no version can be trusted`)
    }
    const step: Op[] = []
    const expected: { path: string; bytes: Buffer }[] = []
    for (let i = 0; i < list.length; ) {
      const u = list[i] as Unit
      let next = i + 1
      if (u.range) {
        while (list[next]?.range && list[next]?.path === u.path) next++
        const { ops, ...end } = hunksOf(list.slice(i, next), edge)
        step.push(...ops)
        expected.push(end)
      } else step.push(swap(u, edge))
      i = next
    }
    const laid = lay(files, step)
    for (const { path, bytes } of expected) {
      if (!laid || !bytesOf(files.get(path) as Split).equals(bytes)) throw new Refused(`${path}: its units do not give edge ${edge} of the chain back, so no version can be trusted`)
    }
    if (!laid) throw new Refused(`the units of edge ${edge} of the chain do not find their places, so no version can be trusted`)
    for (const f of list.flatMap((u) => u.files)) {
      if (f.oid === null) holds.delete(f.path)
      else holds.set(f.path, `${f.mode} ${f.oid}`)
    }
    steps.push(step)
  })

  const chosen = (ids: Iterable<number>): Set<number> => {
    const set = new Set(ids)
    for (const id of set) if (!Number.isSafeInteger(id) || !units[id - 1]) throw new RangeError(`there is no unit ${id}`)
    return set
  }
  const requiresOf = (id: number): number[] => (units[id - 1] as ChainUnit).requires

  function closure(ids: Iterable<number>): number[] {
    const needed = chosen(ids)
    // A set gives what is added to it on the way too.
    for (const id of needed) for (const need of requiresOf(id)) needed.add(need)
    return [...needed].sort((a, b) => a - b)
  }

  function check(ids: Iterable<number>, held: Iterable<number> = []): { ok: true } | Refusal {
    const have = chosen([...ids, ...held])
    const missing = closure(have).filter((id) => !have.has(id))
    const [target] = missing
    if (target === undefined) return { ok: true }
    // The way from a chosen unit to the earliest one missing. What requires a unit comes after it.
    const via = new Map<number, number | null>([[target, null]])
    for (let id = target + 1; id <= units.length; id++) {
      const next = requiresOf(id).find((need) => via.has(need))
      if (next !== undefined) via.set(id, next)
    }
    const chain: number[] = []
    for (let id = [...have].sort((a, b) => a - b).find((x) => via.has(x)) ?? null; id !== null; id = via.get(id) ?? null) chain.push(id)
    return { ok: false, reason: 'requires', outcome: 'unknown', missing, chain }
  }

  function version(ids: Iterable<number>): { ok: true; files: Files } | Refusal {
    const have = chosen(ids)
    const status = check(have)
    if (!status.ok) return status
    const made: Files = new Map(first)
    for (const [k, step] of steps.entries()) {
      if (!lay(made, step.filter((op) => have.has(op.unit.id)))) return { ok: false, reason: 'preimage', outcome: 'unknown', edge: k + 1 }
    }
    return { ok: true, files: made }
  }

  const contentOf = (f: File): Content => ('whole' in f ? { mode: f.mode, oid: f.whole.oid as string } : { mode: f.mode, bytes: bytesOf(f) })

  return {
    units,
    closure,
    check,
    replay: (ids, held = []) => {
      const v = version([...ids, ...held])
      return v.ok ? { ok: true, files: new Map([...v.files].map(([path, f]) => [path, contentOf(f)])) } : v
    },
    places: (ids) => {
      const v = version(ids)
      const found = new Set<number | null>()
      for (const f of v.ok ? v.files.values() : []) {
        if ('whole' in f) found.add(f.owner)
        else {
          f.joins.forEach((join, k) => {
            for (const id of join) found.add(id)
            found.add(f.runs[k]?.of.producer ?? null)
          })
        }
      }
      return [...found].filter((id) => id !== null)
    },
  }
}
