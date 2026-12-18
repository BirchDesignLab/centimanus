// One budget for every run on the machine: what each vendor's usage windows stand at, how many
// paid calls are out on each vendor across all runs, and whether one more may start.
//
// Kept as small files under the inbox's data folder, so runs started from different checkouts
// share them:
//   engine-room/claude-limits.json   Claude's windows as the last Claude seat's stream gave them
//   engine-room/<vendor>/<run>.<n>   one file per paid call that is out, removed when it is back
// Codex writes its own windows to its own files (seats/room.ts). Everything here is read as
// "nothing known" when it cannot be read, and nothing known lets a call start.

import fs from 'node:fs'
import path from 'node:path'
import type { Limits } from './seats/room.ts'

export type Vendor = 'claude' | 'codex'
export const isVendor = (seat: string): seat is Vendor => seat === 'claude' || seat === 'codex'

export const roomDir = (data: string): string => path.join(data, 'engine-room')
const limitsFile = (data: string): string => path.join(roomDir(data), 'claude-limits.json')

// A call that is out for longer than this is not counted: its run died without taking its file.
const OUT_MAX_MS = 6 * 3_600_000

// Claude's windows as last heard, by whichever run heard them. The newest is kept.
export function keepClaudeLimits(data: string, limits: Limits): void {
  try {
    const had = readClaudeLimits(data)
    if (had && had.at >= limits.at) return
    fs.mkdirSync(roomDir(data), { recursive: true })
    const file = limitsFile(data)
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(limits))
    fs.renameSync(`${file}.${process.pid}.tmp`, file)
  } catch {
    // Not kept: the next call's figures will be.
  }
}

export function readClaudeLimits(data: string): Limits | null {
  try {
    const v = JSON.parse(fs.readFileSync(limitsFile(data), 'utf8')) as Limits
    // Kept from the last engine Claude call: Claude used anywhere else since is not seen (#73).
    return typeof v?.at === 'number' && Array.isArray(v.windows) ? { at: v.at, windows: v.windows, source: 'last call' } : null
  } catch {
    return null
  }
}

// Marks one paid call as out on a vendor. Returns what takes the mark away, which never throws.
export function markOut(data: string, vendor: Vendor, runId: string, n: number, now: number): () => void {
  const file = path.join(roomDir(data), vendor, `${runId}.${n}`)
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: now }))
  } catch {
    return () => {}
  }
  return () => {
    try {
      fs.unlinkSync(file)
    } catch {
      // Gone already.
    }
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: it is there, and not ours to signal.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// How many paid calls are out on a vendor, across every run. A mark whose process is gone, or
// that is older than a call can be, is not counted; nothing is removed here.
export function callsOut(data: string, vendor: Vendor, now: number, isAlive: (pid: number) => boolean = alive): number {
  let names: string[]
  try {
    names = fs.readdirSync(path.join(roomDir(data), vendor))
  } catch {
    return 0
  }
  let n = 0
  for (const name of names) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(roomDir(data), vendor, name), 'utf8')) as { pid?: unknown; at?: unknown }
      if (typeof v.pid === 'number' && typeof v.at === 'number' && now - v.at < OUT_MAX_MS && isAlive(v.pid)) n += 1
    } catch {
      // Half written or gone: not counted.
    }
  }
  return n
}
