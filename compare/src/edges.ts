// What git said of each edge, written down once.
//
// Git may line two files up in another way one day, or a file on the disk may go bad: the units of a
// chain, their names and what they require would then be others than the developer was shown. So the
// first time two trees are compared the answer goes into a record of its own, `edges/<tree>-<tree>.json`
// beside the store, and a digest of that record goes into one listing, `edges.json`. From then on the
// record is read and never made again. One that is gone, or is not byte for byte what was listed, is
// refused. Two ways of lining equal lines up can both be right, so nothing worked out afresh could
// tell which of them was shown.
//
// A digest finds damage. It does not stop someone who writes both files anew.
//
// Whatever its digest, a record is held to the two trees as well: which paths, modes and contents
// changed, each unit's name, and every field that follows from another.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Refused } from './git.ts'
import type { Store } from './git.ts'
import { deltasOf, slotsOf, unitOf, units } from './units.ts'
import type { Entry, Range, Unit } from './units.ts'
import { writeJson } from './where.ts'

// How a record and the listing are laid out. Another number is another layout, and is refused.
const LAYOUT = 1
type Kept = { layout: number; from: string; to: string; units: Unit[] }
type Listing = { layout: number; edges: Record<string, string> }

// The number says how the digest is made, so another way of making one is never taken for this one.
const digestOf = (record: Buffer | string): string => `1:${crypto.createHash('sha256').update(record).digest('hex')}`

function readIfThere(file: string): Buffer | null {
  try {
    return fs.readFileSync(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

function parsed(text: Buffer): unknown {
  try {
    return JSON.parse(text.toString('utf8'))
  } catch {
    return null
  }
}

// The digest of each record, by its two trees. null: nothing was ever written down here.
function readListing(file: string, dir: string): Map<string, string> | null {
  const text = readIfThere(file)
  const wrong = (what: string): Refused => new Refused(`${file} lists the ranges that units already shown are made of, and ${what}. Put it back as it was: without it a damaged record under ${dir} could not be told from a good one`)
  if (text === null) {
    // It is there before the first record is, so records without it mean it was lost.
    if (fs.existsSync(dir) && fs.readdirSync(dir).some((name) => name.endsWith('.json'))) throw wrong('it is gone')
    return null
  }
  const said = parsed(text) as Partial<Listing> | null
  const edges = said?.edges
  if (said?.layout !== LAYOUT || typeof edges !== 'object' || edges === null || Array.isArray(edges)) throw wrong('it is damaged')
  const all = Object.entries(edges)
  if (!all.every(([key, digest]) => /^[0-9a-f]+-[0-9a-f]+$/.test(key) && typeof digest === 'string' && /^1:[0-9a-f]{64}$/.test(digest))) throw wrong('it is damaged')
  return new Map(all)
}

// A range of its own with the four fields one has, so that anything beside them is seen; null: it is none.
function rangeIn(r: Partial<Range> | null | undefined): Range | null {
  const { oldAt, oldCount, newAt, newCount } = r ?? {}
  return [oldAt, oldCount, newAt, newCount].every((n) => Number.isSafeInteger(n) && (n as number) >= 0) ? ({ oldAt, oldCount, newAt, newCount } as Range) : null
}

/**
 * Whether these are units of the edge between two trees that differ so: every change of a path is
 * there, in the order units are listed, and each field is what the others make it. Only a hint is
 * taken as it stands, and which hunks a changed file has: that they give its bytes is for lineage.ts.
 */
function fits(from: string, to: string, entries: Entry[], given: unknown): given is Unit[] {
  if (!Array.isArray(given)) return false
  const list = given as (Partial<Unit> | null)[]
  let at = 0
  for (const slot of slotsOf(entries)) {
    const first = list[at]
    do {
      const u = list[at]
      const kind = slot.kind ?? u?.kind
      if (!u || !kind || typeof u.hint !== 'string') return false
      if (slot.kind === null && kind !== 'hunk' && kind !== 'binary' && kind !== 'large') return false
      // A hunk has a range, and nothing else has one.
      const range = kind === 'hunk' ? rangeIn(u.range) : null
      if (kind === 'hunk' && !range) return false
      if (!isDeepStrictEqual(u, unitOf(from, to, ++at, slot, kind, range, u.hint))) return false
      // A changed file has as many hunks as follow each other. Nothing else is more than one unit.
    } while (first?.kind === 'hunk' && list[at]?.kind === 'hunk' && list[at]?.path === slot.path)
  }
  return at === list.length
}

type Pair = [from: string, to: string]

/** The units between each two of these trees, as git first told them. `derive` is for a test: a git that answers otherwise. */
export const recordsOf = (store: Store, pairs: Pair[], derive: typeof units = units): Unit[][] => looked(store, pairs, derive) as Unit[][]

/** The same with nothing worked out and nothing written: null where nothing was ever written down. */
export const writtenOf = (store: Store, pairs: Pair[]): (Unit[] | null)[] => looked(store, pairs, null)

function looked(store: Store, pairs: Pair[], derive: typeof units | null): (Unit[] | null)[] {
  if (!pairs.length) return []
  const dir = path.join(store.dir, 'edges')
  const listing = path.join(store.dir, 'edges.json')
  const listed = readListing(listing, dir)
  const digests = listed ?? new Map<string, string>()
  const list = (): void => void writeJson(listing, { layout: LAYOUT, edges: Object.fromEntries(digests) } satisfies Listing)
  if (!listed && derive) list()

  // Two captures can follow each other more than once.
  const wanted = [...new Map(pairs.map((p) => [p.join('-'), p]))]
  const deltas = deltasOf(store, wanted.map(([, p]) => p))
  const found = new Map<string, Unit[] | null>()
  let added = false
  for (const [i, [key, [from, to]]] of wanted.entries()) {
    const entries = deltas[i] as Entry[]
    const file = path.join(dir, `${key}.json`)
    const refused = (what: string): Refused => new Refused(`${file} holds the ranges that units already shown are made of, and ${what}. They are never worked out again: the same names could then mean other lines. Put the file back as it was, or pin again: a new chain needs it only if the same two captures follow each other again`)
    const digest = digests.get(key)
    let text: Buffer | string | null = readIfThere(file)
    let units: unknown
    if (text !== null) {
      if (digest !== undefined && digestOf(text) !== digest) throw refused('it is not as it was written')
      const record = parsed(text) as Partial<Kept> | null
      if (record?.layout !== LAYOUT || record.from !== from || record.to !== to) throw refused('it is not the record of these two captures')
      units = record.units
      if (!fits(from, to, entries, units)) throw refused('it does not say what differs between these two captures')
    } else {
      if (digest !== undefined) throw refused('it is gone')
      if (!derive) {
        found.set(key, null)
        continue
      }
      units = derive(store, from, to)
      if (!fits(from, to, entries, units)) throw new Error(`what was worked out between ${from} and ${to} is not what differs between them, so nothing was written down`)
      fs.mkdirSync(dir, { recursive: true })
      text = writeJson(file, { layout: LAYOUT, from, to, units } satisfies Kept)
    }
    if (digest === undefined) {
      // Made just now, or by a command that ended before it listed it: no unit is shown before that.
      digests.set(key, digestOf(text))
      added = true
    }
    found.set(key, units)
  }
  if (added && derive) list()
  return pairs.map((p) => found.get(p.join('-')) as Unit[] | null)
}

export const edgeUnits = (store: Store, from: string, to: string, derive?: typeof units): Unit[] => recordsOf(store, [[from, to]], derive)[0] as Unit[]
