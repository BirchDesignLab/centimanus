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

export type Line = InstallStart | Install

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
