// The units between two captures, and the tree of any choice of them laid on the start.
//
// A unit is one zero-context hunk. A file that was added, deleted, is binary, changed its mode or
// has no lines to show is one unit whole. Git does the differing and the patching; a cell is a tree
// id, made in a scratch index with no working folder.

import path from 'node:path'
import { git, gitLine, withScratch } from './git.ts'
import type { Store } from './git.ts'
import { nulList, textOf } from './capture.ts'

export type Kind = 'hunk' | 'added' | 'deleted' | 'binary' | 'mode'

// `at`: how many lines of the start's file come before the change.
export type Hunk = { at: number; removed: number; added: number; body: string }

export type Unit = {
  id: number
  path: string
  kind: Kind
  line: number
  removed: number
  added: number
  hint: string
  // What git needs to lay it on the start.
  raw: string
  mode: string
  oid: string
  header: string
  hunk: Hunk | null
}

const DIFF = ['diff-tree', '-r', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color']
const HINT = 72

// A hunk's `@@ -a,b +c,d @@`, the lines under it, and where it starts in the start's file.
function hunks(section: string): { header: string; hunks: Hunk[] } {
  const parts = section.split(/^(?=@@ )/m)
  const header = parts.shift() as string
  return {
    header,
    hunks: parts.map((part) => {
      const end = part.indexOf('\n')
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(part) as RegExpExecArray
      const removed = m[2] === undefined ? 1 : Number(m[2])
      const added = m[4] === undefined ? 1 : Number(m[4])
      return { at: removed ? Number(m[1]) - 1 : Number(m[1]), removed, added, body: part.slice(end + 1) }
    }),
  }
}

const clipped = (s: string): string => {
  const line = textOf(s).trim().replace(/\s+/g, ' ')
  return line.length > HINT ? `${line.slice(0, HINT - 3)}...` : line
}

// The first line a change brought, or the first it took away.
function hintOf(body: string): string {
  const lines = body.split('\n')
  const line = lines.find((l) => l.startsWith('+')) ?? lines.find((l) => l.startsWith('-'))
  return line ? clipped(line.slice(1)) : ''
}

export function units(store: Store, start: string, finish: string): Unit[] {
  const raw = nulList(git(store, [...DIFF, '-z', '--raw', '--no-abbrev', start, finish]))
  if (!raw.length) return []
  const patch = git(store, [...DIFF, '-p', '-U0', '--inter-hunk-context=0', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', start, finish]).toString('latin1')
  const sections = patch.split(/^(?=diff --git )/m)
  if (sections.length !== raw.length / 2) throw new Error(`the diff has ${sections.length} parts for ${raw.length / 2} files`)

  const out: Unit[] = []
  for (let i = 0; i < raw.length; i += 2) {
    const [from, to, , oid, status] = (raw[i] as string).slice(1).split(' ') as [string, string, string, string, string]
    const name = raw[i + 1] as string
    const section = sections[i / 2] as string
    const split = hunks(section)
    const base = { path: textOf(name), raw: name, mode: to, oid, header: split.header }
    const add = (u: Omit<Unit, 'id' | 'path' | 'raw' | 'mode' | 'oid' | 'header'>): void => void out.push({ id: out.length + 1, ...base, ...u })
    const sum = (key: 'added' | 'removed'): number => split.hunks.reduce((n, h) => n + h[key], 0)
    const binary = /^Binary files /m.test(split.header)
    const whole: Kind | null = status === 'A' ? 'added' : status === 'D' ? 'deleted' : from !== to ? 'mode' : binary ? 'binary' : split.hunks.length ? null : 'mode'
    if (whole) {
      add({ kind: whole, line: 1, removed: sum('removed'), added: sum('added'), hint: hintOf(split.hunks[0]?.body ?? ''), hunk: null })
      continue
    }
    let delta = 0
    for (const hunk of split.hunks) {
      const now = hunk.at + delta
      add({ kind: 'hunk', line: hunk.added ? now + 1 : Math.max(now, 1), removed: hunk.removed, added: hunk.added, hint: hintOf(hunk.body), hunk })
      delta += hunk.added - hunk.removed
    }
  }
  return out
}

// The patch of some of one file's hunks, in the file's order. With no context lines `git apply`
// places a hunk by its new line number, and the diff's own number counts every hunk before it: left
// as it was, a hunk whose neighbour is left out lands on the wrong line, with no error. So each new
// number is counted again from the hunks that are really here.
function patchOf(chosen: Unit[]): string {
  let out = (chosen[0] as Unit).header
  let delta = 0
  for (const { hunk } of chosen as (Unit & { hunk: Hunk })[]) {
    const from = hunk.removed ? hunk.at + 1 : hunk.at
    const to = hunk.added ? hunk.at + delta + 1 : hunk.at + delta
    out += `@@ -${from},${hunk.removed} +${to},${hunk.added} @@\n${hunk.body}`
    delta += hunk.added - hunk.removed
  }
  return out
}

export type Built = { tree: string } | { cannot: string }

/** The start with these units laid on it, as a tree; or why that cannot be. Nothing is forced. */
export function build(store: Store, start: string, chosen: Unit[]): Built {
  return withScratch(store, (index): Built => {
    const ask = { index }
    // update-index insists on a work tree though it reads nothing from it here: the empty scratch folder.
    const bare = { index, workTree: path.dirname(index) }
    git(store, ['read-tree', start], ask)
    try {
      // Removals first: a file may have to go before a folder of its name can come.
      for (const u of chosen) if (u.kind === 'deleted') git(store, ['update-index', '--force-remove', '--', u.path], bare)
      for (const u of chosen) if (!u.hunk && u.kind !== 'deleted') git(store, ['update-index', '--add', '--cacheinfo', `${u.mode},${u.oid},${u.path}`], bare)
      const files = new Map<string, Unit[]>()
      for (const u of chosen) if (u.hunk) files.set(u.raw, [...(files.get(u.raw) ?? []), u])
      if (files.size) {
        const patch = [...files.values()].map(patchOf).join('')
        git(store, ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-'], { ...ask, input: Buffer.from(patch, 'latin1') })
      }
      return { tree: gitLine(store, ['write-tree'], ask) }
    } catch (e) {
      return { cannot: (e as Error).message.split('\n')[0] as string }
    }
  })
}
