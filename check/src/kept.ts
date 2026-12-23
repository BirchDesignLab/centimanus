// What is kept beside the journal, looked at as it is now. It only reads: no lock, no scratch folder, and
// no git command that writes. Git gives an object without holding it to its name, so each is hashed here.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { nulList, textOf } from '../../compare/src/capture.ts'
import { sha256 } from '../../compare/src/digest.ts'
import { git, storeIn } from '../../compare/src/git.ts'
import type { Kept } from './receipt.ts'

// How much one git process is asked to hand over at once. A file larger than this goes by itself.
const BATCH = 64 * 1024 * 1024

type Found = { oid: string; type: string; bytes: Buffer }

// The objects git gives for these names, up to the first it cannot give, each held to its name.
function objects(dir: string, oids: string[], take: (o: Found) => void): string | null {
  const out = git(storeIn(dir), ['cat-file', '--batch'], { input: oids.map((o) => `${o}\n`).join('') })
  let at = 0
  for (const oid of oids) {
    const lf = out.indexOf(10, at)
    const said = /^([0-9a-f]+) (blob|tree|commit) (\d+)$/.exec(out.subarray(at, Math.max(lf, at)).toString('latin1'))
    if (!said || said[1] !== oid) return `${oid} is gone`
    const [type, size] = [said[2] as string, Number(said[3])]
    const bytes = out.subarray(lf + 1, lf + 1 + size)
    const hash = crypto.createHash(oid.length === 64 ? 'sha256' : 'sha1').update(`${type} ${size}\0`).update(bytes).digest('hex')
    if (hash !== oid) return `${oid} is not what its name says`
    take({ oid, type, bytes })
    at = lf + 1 + size + 1
  }
  return null
}

function treeIn(dir: string, commit: string): string | null {
  let tree: string | null = null
  const wrong = objects(dir, [commit], (o) => {
    if (o.type === 'commit') tree = /^tree ([0-9a-f]+)\n/.exec(o.bytes.toString('latin1'))?.[1] ?? null
  })
  return wrong === null ? tree : null
}

// Every tree and file under a tree, with sizes. A listing read from a damaged tree is found out when
// that tree is hashed.
function under(dir: string, tree: string): { oid: string; size: number }[] {
  const all = new Map<string, number>([[tree, 0]])
  for (const line of nulList(git(storeIn(dir), ['ls-tree', '-r', '-t', '-l', '-z', '--full-tree', tree]))) {
    const [, , oid, size] = line.slice(0, line.indexOf('\t')).split(/ +/) as [string, string, string, string]
    all.set(oid, Number(size) || 0)
  }
  return [...all].map(([oid, size]) => ({ oid, size }))
}

function whole(dir: string, tree: string): string | null {
  let batch: string[] = []
  let size = 0
  const batches: string[][] = []
  for (const o of under(dir, tree)) {
    if (batch.length && size + o.size > BATCH) {
      batches.push(batch)
      ;[batch, size] = [[], 0]
    }
    batch.push(o.oid)
    size += o.size
  }
  for (const b of [...batches, batch]) {
    const wrong = objects(dir, b, () => {})
    if (wrong !== null) return wrong
  }
  return null
}

// One question asked twice of one state has one answer, and `status` asks it for ten receipts.
function once<T>(ask: (a: string, b: string) => T): (a: string, b: string) => T {
  const known = new Map<string, T>()
  return (a, b) => {
    const key = `${a} ${b}`
    if (!known.has(key)) known.set(key, ask(a, b))
    return known.get(key) as T
  }
}

/** What a store folder keeps. Make a new one for each look at it. */
export function keptIn(dir: string): Kept {
  const treeOf = once((commit: string) => {
    try {
      return treeIn(dir, commit)
    } catch {
      return null
    }
  })
  return {
    file: (name, digest) => {
      try {
        const bytes = fs.readFileSync(path.join(dir, name))
        return sha256(bytes) === digest ? bytes : null
      } catch {
        return null
      }
    },
    has: (commit, tree) => treeOf(commit, '') === tree,
    spoiled: once((commit, tree) => {
      if (treeOf(commit, '') !== tree) return `the commit ${commit} is gone or does not have the tree ${tree}`
      try {
        return whole(dir, tree)
      } catch (e) {
        return (e as Error).message
      }
    }),
    differ: once((from, to) => {
      try {
        return nulList(git(storeIn(dir), ['diff-tree', '-r', '-z', '--name-only', '--no-renames', from, to])).map(textOf)
      } catch {
        return null
      }
    }),
  }
}
