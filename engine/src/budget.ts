// One budget for every run on the machine: what each vendor's usage windows stand at, how many
// paid calls are out on each vendor across all runs, and whether one more may start.
//
// Kept as small files under the inbox's data folder, so runs started from different checkouts
// share them:
//   engine-room/claude-limits.json   Claude's windows as the last Claude seat's stream gave them
//   engine-room/claude-talk-limits.json  the same of the canvas's conversations (hold.ts). They have a
//                                    sign-in of their own, which may be another account: no run and no
//                                    ping goes by it
//   engine-room/<vendor>/<run>.<n>   one file per paid call that is out, removed when it is back; one
//                                    let through for somebody who is not a run is there too (hold.ts)
// Codex writes its own windows to its own files (seats/room.ts). Everything here is read as
// "nothing known" when it cannot be read, and nothing known lets a call start.

import fs from 'node:fs'
import path from 'node:path'
import { canBe, carryOn } from './seats/room.ts'
import type { Limits } from './seats/room.ts'

export type Vendor = 'claude' | 'codex'
export const isVendor = (seat: string): seat is Vendor => seat === 'claude' || seat === 'codex'

export const roomDir = (data: string): string => path.join(data, 'engine-room')
// Whose calls to Claude showed the figures.
export type Whose = 'runs' | 'conversations'
const limitsFile = (data: string, whose: Whose): string => path.join(roomDir(data), whose === 'runs' ? 'claude-limits.json' : 'claude-talk-limits.json')

// A call that is out for longer than this is not counted: its run died without taking its file.
const OUT_MAX_MS = 6 * 3_600_000

// Figures from further ahead of the clock than this are not known: the clock was wrong as they were kept.
const AHEAD_MS = 5 * 60_000

// Claude's windows as last heard, by whichever call heard them. The newest are kept, and with them a window
// that they do not have and the ones before did (`carryOn`).
export function keepClaudeLimits(data: string, limits: Limits, whose: Whose = 'runs'): void {
  try {
    const had = readClaudeLimits(data, whose)
    if (had && had.at >= limits.at) return
    fs.mkdirSync(roomDir(data), { recursive: true })
    const file = limitsFile(data, whose)
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(carryOn(had, limits)))
    fs.renameSync(`${file}.${process.pid}.tmp`, file)
  } catch {
    // Not kept: the next call's figures will be.
  }
}

export function readClaudeLimits(data: string, whose: Whose = 'runs'): Limits | null {
  try {
    const v = JSON.parse(fs.readFileSync(limitsFile(data, whose), 'utf8')) as Limits
    if (typeof v?.at !== 'number' || v.at > Date.now() + AHEAD_MS) return null
    const windows = v.windows.filter((w) => canBe(w, w.at ?? v.at))
    // Kept from the last call of theirs: Claude used anywhere else since is not seen (#73).
    return windows.length ? { at: v.at, windows, source: 'last call' } : null
  } catch {
    return null
  }
}

// One paid call marked as out on a vendor. `name` is its file's. `renew` says that it is still out, for
// a call that may be out for longer than a mark is counted. Neither of the two ever throws.
export type Mark = { name: string; renew: (now: number) => void; release: () => void }

// The mark, or null when it could not be written.
export function tryMark(data: string, vendor: Vendor, runId: string, n: number, now: number): Mark | null {
  const name = `${runId}.${n}`
  const file = path.join(roomDir(data), vendor, name)
  const says = (at: number): string => JSON.stringify({ pid: process.pid, at })
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, says(now))
  } catch {
    return null
  }
  return {
    name,
    renew(at) {
      // Made beside the vendor's folder and moved in whole: it is counted once at every moment.
      const next = path.join(roomDir(data), `${name}.tmp`)
      try {
        fs.writeFileSync(next, says(at))
        fs.renameSync(next, file)
      } catch {
        // Not renewed this time.
      }
    },
    release() {
      try {
        fs.unlinkSync(file)
      } catch {
        // Gone already.
      }
    },
  }
}

// Marks one paid call as out on a vendor. Returns what takes the mark away, which never throws.
export function markOut(data: string, vendor: Vendor, runId: string, n: number, now: number): () => void {
  return tryMark(data, vendor, runId, n, now)?.release ?? (() => {})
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
// that is older than a call can be, is not counted; nothing is removed here. `but`: a mark to leave out.
export function callsOut(data: string, vendor: Vendor, now: number, isAlive: (pid: number) => boolean = alive, but?: string): number {
  let names: string[]
  try {
    names = fs.readdirSync(path.join(roomDir(data), vendor))
  } catch {
    return 0
  }
  let n = 0
  for (const name of names) {
    if (name === but) continue
    try {
      const v = JSON.parse(fs.readFileSync(path.join(roomDir(data), vendor, name), 'utf8')) as { pid?: unknown; at?: unknown }
      if (typeof v.pid === 'number' && typeof v.at === 'number' && now - v.at < OUT_MAX_MS && isAlive(v.pid)) n += 1
    } catch {
      // Half written or gone: not counted.
    }
  }
  return n
}
