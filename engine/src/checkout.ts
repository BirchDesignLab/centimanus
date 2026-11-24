// A checkout has one owner. A run takes a lock for the worked repo's top folder before its first
// paid call and touches it every ten seconds. A lock whose owner is gone is not taken over: it
// stays until the developer clears it, and going again is a new run from the checkout as it is.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { JOURNAL_FILE, readJournal } from './journal.ts'
import type { Line } from './journal.ts'
import { locksDir } from './paths.ts'

export type Lock = {
  runId: string
  repo: string // the worked repo's top folder
  runDir: string
  pid: number
  startedAt: string // when the owning process started
  touchedAt: string // rewritten every TOUCH_MS while the owner lives
}

export const TOUCH_MS = 10_000
// A touch older than this and the owner is taken to be gone, whatever its process id now names.
export const GONE_MS = 60_000

const same = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase()

export const lockFile = (data: string, repo: string): string =>
  path.join(locksDir(data), `${createHash('sha256').update(same(repo)).digest('hex').slice(0, 20)}.json`)

// What a lock file holds. Missing is null; damaged is a lock nobody can vouch for, which still
// holds the checkout.
export function readLock(file: string): Lock | 'damaged' | null {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  try {
    const v = JSON.parse(text) as Lock
    if (typeof v.runId === 'string' && typeof v.pid === 'number' && typeof v.touchedAt === 'string') return v
  } catch {
    // falls through
  }
  return 'damaged'
}

function pidLives(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM: it exists and is not ours to signal.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function ownerAlive(lock: Lock, now: number, lives: (pid: number) => boolean = pidLives): boolean {
  return now - Date.parse(lock.touchedAt) < GONE_MS && lives(lock.pid)
}

// Why the checkout cannot be had, or null when it is free.
export function heldReason(data: string, repo: string, now: number, lives?: (pid: number) => boolean): string | null {
  const lock = readLock(lockFile(data, repo))
  if (lock === null) return null
  if (lock === 'damaged') return `the checkout's lock cannot be read: ${lockFile(data, repo)}. Look at it, then delete it by hand`
  if (ownerAlive(lock, now, lives)) return `the checkout is owned by run ${lock.runId}, which is running (process ${lock.pid})`
  return `the checkout is still held by run ${lock.runId}, which is not running. It is not taken over: see what it left with "npm run engine -- clear ${lock.runId}", then release it with --release`
}

// Takes the lock, or says no. Creating the file is the taking: two runs cannot both create it.
export function take(data: string, lock: Lock): boolean {
  const file = lockFile(data, lock.repo)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  try {
    fs.writeFileSync(file, JSON.stringify(lock, null, 2), { flag: 'wx' })
    return true
  } catch {
    return false
  }
}

// Rewrites the lock with the time now: whole, then moved into place, so a reader never sees half.
export function touch(data: string, lock: Lock, now: number): void {
  const file = lockFile(data, lock.repo)
  const next: Lock = { ...lock, touchedAt: new Date(now).toISOString() }
  try {
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2))
    fs.renameSync(tmp, file)
  } catch {
    // A reader had it open. The next touch is ten seconds away.
  }
}

// Gives the checkout back. Only the run named in the lock can.
export function release(data: string, repo: string, runId: string): boolean {
  const file = lockFile(data, repo)
  const lock = readLock(file)
  if (lock === null || lock === 'damaged' || lock.runId !== runId) return false
  fs.rmSync(file, { force: true })
  return true
}

export function findLock(data: string, runId: string): Lock | null {
  let names: string[]
  try {
    names = fs.readdirSync(locksDir(data))
  } catch {
    return null
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const lock = readLock(path.join(locksDir(data), name))
    if (lock && lock !== 'damaged' && lock.runId === runId) return lock
  }
  return null
}

export type OpenCall = { label: string; seat: string; attempt: number; pid: number | null; session: string | null }

// The calls a journal says were reserved and never ended. With a process id, it was started and
// may still be running; without one, it may have run.
export function openCalls(lines: Line[]): OpenCall[] {
  const open = new Map<string, OpenCall>()
  const id = (l: Line) => `${String(l.key)}#${String(l.attempt ?? 1)}`
  const latest = new Map<string, string>()
  for (const l of lines) {
    if (l.type === 'agent_reserved') {
      open.set(id(l), { label: String(l.label), seat: String(l.seat), attempt: Number(l.attempt ?? 1), pid: null, session: null })
      latest.set(String(l.key), id(l))
    } else if (l.type === 'agent_start') {
      const c = open.get(id(l))
      if (c && typeof l.pid === 'number') c.pid = l.pid
    } else if (l.type === 'agent_session') {
      const c = open.get(latest.get(String(l.key)) ?? '')
      if (c && typeof l.session === 'string') c.session = l.session
    } else if (l.type === 'agent_end') open.delete(id(l))
  }
  return [...open.values()]
}

export type ClearReport = { lock: Lock; alive: boolean; ended: boolean; open: OpenCall[] }

// What a run left, for the developer to look at. It lists and ends nothing.
export function clearReport(data: string, runId: string, now: number): ClearReport | null {
  const lock = findLock(data, runId)
  if (!lock) return null
  let lines: Line[] = []
  try {
    lines = readJournal(fs.readFileSync(path.join(lock.runDir, JOURNAL_FILE), 'utf8'))
  } catch {
    // Nothing known of the journal: the lock is still reported.
  }
  return { lock, alive: ownerAlive(lock, now), ended: lines.some((l) => l.type === 'run_end'), open: openCalls(lines) }
}
