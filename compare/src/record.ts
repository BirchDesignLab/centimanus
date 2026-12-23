// What ran, written down: `executions.jsonl` in the store folder, one JSON object per line, only ever
// appended to. A line that says something starts is there before it does, so a run that was killed
// leaves a start with no end. Another program reads these lines: their keys and shapes are fixed.
// Every path in one is from the store folder, with slashes. No value of an environment variable is
// ever in one, only names.

import fs from 'node:fs'
import path from 'node:path'
import type { Store } from './git.ts'

export type Package = { path: string; sha256: string; files: number; bytes: number }

export type InstallStart = { kind: 'install-start'; id: string; run: string; layer: string; at: string }
export type Install = {
  kind: 'install'
  id: string
  run: string
  layer: string
  start: string
  end: string
  ms: number
  argv: string[]
  exit: number | null
  timedOut: boolean
  keyInputs: unknown[]
  // null: the install failed.
  packages: Package[] | null
  out: string
  err: string
}

/** The four versions, as a line names them. */
export type CellName = 'neither' | 'a' | 'b' | 'both'

/** A command as it was started. `exit`: null when it was ended or could not start. */
export type Step = { argv: string[]; exit: number | null; ms: number; timedOut: boolean }

/**
 * What a build made. `missing`: it is not there, or it is nothing that can be kept. `link`: the path
 * is a link, or goes through one. `afterCheck`: null when no check ran. `refused`: there only when a
 * link kept it from being kept; a folder then has no digest, and its files and bytes are those of the
 * files in it.
 */
export type Artifact = {
  path: string
  kind: 'file' | 'folder' | 'link' | 'missing'
  sha256: string | null
  files: number
  bytes: number
  kept: string | null
  afterCheck: 'same' | 'changed' | 'gone' | null
  refused?: string
}

/** What became of a cell's packages. `first`: the first that was changed or is gone; when there is none, the first new one. */
export type After = { new: number; changed: number; gone: number; first: string | null }

/** Whether the cell held what is pinned as its tree has it: just before the check, and right after it. `afterCheck`: null when no check ran. `first`: the first path that differed. */
export type PinnedSeen = { beforeCheck: 'same' | 'changed'; afterCheck: 'same' | 'changed' | null; first: string | null }

export type AttemptStart = { kind: 'attempt-start'; id: string; run: string; cell: CellName; attempt: number; tree: string; at: string }
export type Attempt = {
  kind: 'attempt'
  id: string
  run: string
  cell: CellName
  attempt: number
  start: string
  end: string
  tree: string
  recipe: { sha256: string; kept: string }
  pinned: { path: string; sha256: string | null }[]
  // null: the attempt did not come to the point before the check.
  pinnedSeen: PinnedSeen | null
  toolchain: { node: string; platform: string; arch: string; npm: string | null }
  // null: the recipe names no install. `packages`: null when the install failed. `copyMs` and `after`:
  // null when the cell was not given them. `refused`: there only when the copy into the cell was not made.
  layer: { key: string; install: string; packages: { path: string; sha256: string }[] | null; copyMs: number | null; after: After | null; refused?: string } | null
  build: Step | null
  artifacts: Artifact[]
  check: (Step & { verdict: 'pass' | 'fail' | null }) | null
  outcome: string
  // null: the check said nothing that could be kept.
  trace: string | null
}

export type Line = InstallStart | Install | AttemptStart | Attempt

const fileOf = (store: Store): string => path.join(store.dir, 'executions.jsonl')

/** A path as a line has it. */
export const inStore = (store: Store, file: string): string => path.relative(store.dir, file).split(path.sep).join('/')

// Whether the file ends in the middle of a line: something was killed as it wrote one.
function torn(file: string): boolean {
  let fd: number
  try {
    fd = fs.openSync(file, 'r')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw e
  }
  try {
    const { size } = fs.fstatSync(fd)
    const last = Buffer.alloc(1)
    return size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 10
  } finally {
    fs.closeSync(fd)
  }
}

/** The starts with no end after them, oldest first: what was running when its run was killed or stopped. */
export function interrupted(store: Store): { id: string; at: string }[] {
  let text: string
  try {
    text = fs.readFileSync(fileOf(store), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
  const open = new Map<string, string>()
  for (const raw of text.split('\n')) {
    let line: Line
    try {
      line = JSON.parse(raw) as Line
    } catch {
      continue // half a line
    }
    if (line.kind === 'install-start' || line.kind === 'attempt-start') open.set(line.id, line.at)
    else open.delete(line.id)
  }
  return [...open].map(([id, at]) => ({ id, at }))
}

export type Log = (line: Line) => void

/** What adds lines, each down to the disk before it returns. Half a line another run left stays, on a line of its own. */
export function openLog(store: Store): Log {
  const file = fileOf(store)
  let before = torn(file) ? '\n' : ''
  return (line) => {
    fs.appendFileSync(file, `${before}${JSON.stringify(line)}\n`, { flush: true })
    before = ''
  }
}
