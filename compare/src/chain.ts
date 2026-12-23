// The captures between a start and a finish, and the units between each two that differ.
//
// Every capture is a commit whose parent is the capture before it. Two in a row that hold the same
// are one point: there is no edge between them. What git says of an edge is asked once (edges.ts).

import crypto from 'node:crypto'
import { rawOf } from './capture.ts'
import { recordsOf, writtenOf } from './edges.ts'
import { gitLine, Refused } from './git.ts'
import type { Store } from './git.ts'
import { lineage } from './lineage.ts'
import type { ChainUnit, Lineage } from './lineage.ts'
import { listTree, treeOf, withContents } from './units.ts'
import type { Content, Listing, Unit } from './units.ts'

/** A capture of a chain. The first, 0, is the start. `edge` is the one that ends here, from 1; null: it holds what the capture before it held. */
export type Captured = { number: number; commit: string; tree: string; at: string; edge: number | null }

/** The captures from one to a later one, oldest first. */
export function captures(store: Store, start: string, finish: string): Captured[] {
  const all = gitLine(store, ['log', '--first-parent', '--format=%H %T %cI', finish, '--']).split('\n')
  const first = all.findIndex((line) => line.startsWith(`${start} `))
  if (first < 0) throw new Refused('the captures do not lead from the start to the finish: pin again')
  const out: Captured[] = []
  let edges = 0
  for (const line of all.slice(0, first + 1).reverse()) {
    const [commit, tree, at] = line.split(' ') as [string, string, string]
    const last = out[out.length - 1]
    out.push({ number: out.length, commit, tree, at: new Date(at).toISOString(), edge: last && last.tree !== tree ? ++edges : null })
  }
  return out
}

const pairsOf = (list: Captured[]): [from: string, to: string][] => list.filter((c) => c.edge !== null).map((c) => [list[c.number - 1]?.tree as string, c.tree])

/** The units on each edge, as they were first told. */
export const edgesOf = (store: Store, list: Captured[]): Unit[][] => recordsOf(store, pairsOf(list))

/** The same in a store that is only read; null: they were never told. */
export const edgesWritten = (store: Store, list: Captured[]): (Unit[] | null)[] => writtenOf(store, pairsOf(list))

/** A unit with the number of the capture it came with. */
export type Listed = ChainUnit & { capture: number }

export type Chain = {
  captures: Captured[]
  units: Listed[]
  lineage: Lineage
  /** The version these units make, laid on the start, and the files that differ from the start's in it; or why there is none. Nothing is added to them. */
  build: (ids: number[]) => { tree: string; changed: string[] } | { cannot: string }
}

// Whether this is the content the store knows by that name.
function isBlob(bytes: Buffer, oid: string): boolean {
  const hash = crypto.createHash(oid.length === 64 ? 'sha256' : 'sha1')
  return hash.update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === oid
}

/** What a version that lacks something is said to be, in these words. */
export const NOT_RUN = 'This version was not run. A required edit is missing. The result is unknown.'
/** And one that has all it requires and still does not find its places. */
export const NOT_EXACT = 'This version was not run. The selected edits could not be replayed exactly. The result is unknown.'

export function chainOf(store: Store, start: string, finish: string): Chain {
  const list = captures(store, start, finish)
  const edges = edgesOf(store, list)
  const all = listTree(store, (list[0] as Captured).tree)
  const base: Listing = new Map()
  const contents: string[] = []
  for (const u of edges.flat()) {
    for (const f of u.files) {
      const had = all.get(rawOf(f.path))
      if (had) base.set(f.path, had)
      if (u.range) contents.push(f.fromOid as string, f.oid as string)
    }
  }
  const plan = withContents(store, contents, (read) => lineage(base, edges, read))
  const numbers = list.filter((c) => c.edge !== null).map((c) => c.number)
  return {
    captures: list,
    units: plan.units.map((u) => ({ ...u, capture: numbers[u.edge - 1] as number })),
    lineage: plan,
    build: (ids) => {
      const made = plan.replay(ids)
      if (!made.ok) return { cannot: made.reason === 'requires' ? NOT_RUN : NOT_EXACT }
      const files = new Map<string, Content>(all)
      for (const name of base.keys()) files.delete(rawOf(name))
      for (const [name, content] of made.files) files.set(rawOf(name), content)
      const same = (name: string): boolean => {
        const [was, is] = [base.get(name), made.files.get(name)]
        return was?.mode === is?.mode && (!was || !is || ('oid' in is ? is.oid === was.oid : isBlob(is.bytes, was.oid)))
      }
      const built = treeOf(store, files)
      return 'tree' in built ? { ...built, changed: [...new Set([...base.keys(), ...made.files.keys()])].filter((name) => !same(name)) } : built
    },
  }
}
