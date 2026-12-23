// compare/src/lineage.ts behind the contract of the reference in ref/, so its verifier can drive it.
// The production code counts units from 1 and takes the units of an edge as git gives them; the
// reference counts from 0 and takes captures as lists of lines. Where the verifier gives no ranges
// they are the reference's own: lining files up is the one thing production never does.

import crypto from 'node:crypto'
import { lineage } from '../src/lineage.ts'
import type { Lineage, Refusal } from '../src/lineage.ts'
import type { Entry, Kind, Unit } from '../src/units.ts'

export type Rows = Record<string, Uint8Array[]>
export type Hint = [number, number, number, number]
type Hints = Record<string, Hint[]>
type Reference = {
  lines: (bytes: Uint8Array) => Uint8Array[]
  lineage: (captures: Rows[], hints?: Hints[]) => {
    units: { edge: number; kind: string; path: string; from?: string; range: Hint; requires: number[]; inferred: boolean }[]
    replay: (ids: Iterable<number>) => { ok: true; files: Rows } | { ok: false }
  }
}
type Verifier = { verify: (port: unknown) => Record<string, number | string> }

// By a path worked out here: the house rule on imports is for the TypeScript that is written.
const ref = async (name: string): Promise<unknown> => import(new URL(`./ref/${name}.mjs`, import.meta.url).href)
export const reference = (await ref('lineage-ref')) as Reference
export const { verify } = (await ref('lineage-verify')) as Verifier

export const KINDS: Partial<Record<Kind, string>> = { hunk: 'edit', added: 'create', deleted: 'delete', moved: 'move', binary: 'whole' }

function whole(rows: Uint8Array[]): Buffer {
  rows.forEach((r, i) => {
    const lf = r.indexOf(10)
    if (!r.length || (lf < 0 ? i !== rows.length - 1 : lf !== r.length - 1)) throw new TypeError('not a file in lines')
  })
  return Buffer.concat(rows)
}

/** The production lineage of these captures, its units counted from 1, and a way to read a content. */
export function planOf(captures: Rows[], hints: Hints[] = []): { plan: Lineage; read: (oid: string) => Buffer } {
  if (!captures.length || hints.length >= captures.length) throw new TypeError('captures and ranges do not go together')
  const contents = new Map<string, Buffer>()
  const kept = captures.map(
    (c) =>
      new Map(
        Object.entries(c).map(([path, rows]) => {
          const bytes = whole(rows)
          const oid = crypto.createHash('sha1').update(bytes).digest('hex')
          contents.set(oid, bytes)
          return [path, oid]
        }),
      ),
  )
  const read = (oid: string): Buffer => contents.get(oid) as Buffer
  let aligned: ReturnType<Reference['lineage']>['units'] | null = null
  const used = new Set<string>()
  const rangesOf = (edge: number, path: string): Hint[] => {
    const given = hints[edge - 1]?.[path]
    if (given) {
      if (given.some((r) => r.length !== 4)) throw new TypeError(`a range of ${path} is not four numbers`)
      used.add(`${edge} ${path}`)
      return given
    }
    aligned ??= reference.lineage(captures).units
    return aligned.filter((u) => u.edge === edge && u.path === path).map((u) => u.range)
  }

  const edges = kept.slice(1).map((after, k): Unit[] => {
    const before = kept[k] as Map<string, string>
    const mode = '100644'
    const entry = (path: string): Entry => {
      const [from, to] = [before.get(path) ?? null, after.get(path) ?? null]
      return { path, fromOid: from, fromMode: from && mode, oid: to, mode: to && mode }
    }
    const paths = [...new Set([...before.keys(), ...after.keys()])].sort()
    const only = (a: Map<string, string>, b: Map<string, string>, oid: string): string[] => paths.filter((p) => a.get(p) === oid && !b.has(p) && read(oid).length)
    const list: Unit[] = []
    const add = (kind: Kind, path: string, files: Entry[], from: string | null = null, range: Unit['range'] = null): void =>
      void list.push({ id: list.length + 1, name: '', path, from, kind, line: 1, removed: 0, added: 0, hint: '', files, range })
    for (const path of paths) {
      const e = entry(path)
      if (e.fromOid === e.oid) continue
      const oid = e.fromOid && e.oid ? null : ((e.fromOid ?? e.oid) as string)
      if (oid !== null) {
        const [went, came] = [only(before, after, oid), only(after, before, oid)]
        const moved = went.length === 1 && came.length === 1
        if (moved && e.oid) add('moved', path, [entry(went[0] as string), e], went[0])
        else if (!moved) add(e.oid ? 'added' : 'deleted', path, [e])
      } else if (read(e.fromOid as string).includes(0) || read(e.oid as string).includes(0)) add('binary', path, [e])
      else {
        const ranges = rangesOf(k + 1, path)
        // No range at all is still a change someone must answer for.
        if (!ranges.length) throw new Error(`${path} changed and has no range`)
        for (const [oldAt, oldCount, newAt, newCount] of ranges) add('hunk', path, [e], null, { oldAt, oldCount, newAt, newCount })
      }
    }
    for (const path of Object.keys(hints[k] ?? {})) if (!used.has(`${k + 1} ${path}`)) throw new Error(`ranges for ${path}, which edge ${k + 1} does not edit`)
    return list
  })

  const base = new Map([...(kept[0] as Map<string, string>)].map(([path, oid]) => [path, { mode: '100644', oid }]))
  return { plan: lineage(base, edges, read), read }
}

export function port(captures: Rows[], hints?: Hints[]) {
  const { plan, read } = planOf(captures, hints)
  const up = (ids: Iterable<number>): number[] => [...ids].map((id) => id + 1)
  const down = (ids: number[]): number[] => ids.map((id) => id - 1)
  const refused = (r: Refusal) => (r.reason === 'requires' ? { ...r, missing: down(r.missing), chain: down(r.chain) } : r)
  return {
    units: plan.units.map((u) => ({
      id: u.id - 1,
      edge: u.edge,
      kind: KINDS[u.kind],
      path: u.path,
      ...(u.from === null ? {} : { from: u.from }),
      range: u.range ? [u.range.oldAt, u.range.oldCount, u.range.newAt, u.range.newCount] : null,
      requires: down(u.requires),
      inferred: u.inferred,
    })),
    closure: (ids: Iterable<number>, held: Iterable<number> = []) => down(plan.closure(up([...ids, ...held]))),
    check: (ids: Iterable<number>, held: Iterable<number> = []) => {
      const r = plan.check(up(ids), up(held))
      return r.ok ? r : refused(r)
    },
    replay: (ids: Iterable<number>, held: Iterable<number> = []) => {
      const r = plan.replay(up(ids), up(held))
      if (!r.ok) return refused(r)
      const files = [...r.files].map(([path, c]) => [path, reference.lines(new Uint8Array('oid' in c ? read(c.oid) : c.bytes))])
      return { ok: true, files: Object.fromEntries(files) as Rows }
    },
  }
}
