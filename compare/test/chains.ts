// Chains made straight in a store, with no worktree, and what every choice of their units holds.

import path from 'node:path'
import { chainOf } from '../src/chain.ts'
import type { Chain } from '../src/chain.ts'
import { edgeUnits } from '../src/edges.ts'
import { git, openStore } from '../src/git.ts'
import type { Store } from '../src/git.ts'
import type { units } from '../src/units.ts'
import { capturesIn, tmp } from './helpers.ts'
import type { Files } from './helpers.ts'

export type World = { store: Store; made: { commit: string; tree: string }[]; chain: Chain }

/** The chain of these captures. `derive`: a git that lines files up its own way. */
export function chained(all: Files[], derive?: typeof units): World {
  const store = openStore(path.join(tmp('compare-store'), 'store'))
  const made = capturesIn(store, ...all)
  if (derive) for (let k = 1; k < made.length; k++) edgeUnits(store, made[k - 1]?.tree as string, made[k]?.tree as string, derive)
  return { store, made, chain: again({ store, made }) }
}

/** The same chain, read anew. */
export const again = (w: Pick<World, 'store' | 'made'>): Chain => chainOf(w.store, w.made[0]?.commit as string, w.made[w.made.length - 1]?.commit as string)

/** What a tree holds: each file as "mode content". */
export const holds = (store: Store, tree: string): Record<string, string> =>
  Object.fromEntries(
    git(store, ['ls-tree', '-r', '-z', tree])
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .map((e) => [e.slice(e.indexOf('\t') + 1), `${e.slice(0, 6)} ${git(store, ['cat-file', 'blob', e.split(/[ \t]/)[2] as string]).toString('utf8')}`]),
  )

/** Every choice of units, named by the units in it: what its tree holds, or why there is none. */
export function everyChoice(w: World): Record<string, Record<string, string> | string> {
  const out: Record<string, Record<string, string> | string> = {}
  for (let mask = 0; mask < 1 << w.chain.units.length; mask++) {
    const ids = w.chain.units.map((u) => u.id).filter((id) => mask & (1 << (id - 1)))
    const r = w.chain.build(ids)
    out[ids.join('+')] = 'cannot' in r ? r.cannot : holds(w.store, r.tree)
  }
  return out
}
