// One compare command at a time on a worktree. The lock is a folder in the worktree's own store
// folder, with a file in it naming the command, its process and when it started. It is made aside and
// renamed into place, so it never stands there without saying whose it is. No lock is ever put in
// the worktree: the sessions working there do not see it.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Refused } from './git.ts'

type Holder = { command: string; pid: number; at: string }

const TRIES = 20
const WAIT_MS = 25

// Locks this very process holds: a lock with its pid that is not one of these is an older process's.
const mine = new Set<string>()

const pause = (): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS)
const named = (h: Holder): string => `\`${h.command}\`, process ${h.pid}, started ${h.at}`

function holderIn(lock: string): Holder | null {
  try {
    const h = JSON.parse(fs.readFileSync(path.join(lock, 'holder.json'), 'utf8')) as Holder
    return typeof h.command === 'string' && Number.isInteger(h.pid) && h.pid > 0 && typeof h.at === 'string' ? h : null
  } catch {
    return null
  }
}

function alive(h: Holder, lock: string): boolean {
  if (h.pid === process.pid) return mine.has(lock)
  try {
    process.kill(h.pid, 0)
    return true
  } catch (e) {
    // There, and not ours to signal.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// False when something is there already, or the system would not move it just now.
function moved(from: string, to: string): boolean {
  try {
    fs.renameSync(from, to)
    return true
  } catch {
    return false
  }
}

const remove = (folder: string): void => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })

/** Takes the lock of the store folder `dir`, or refuses and names who has it. Gives back its release. */
export function takeLock(dir: string, command: string, say: (line: string) => void): () => void {
  const lock = path.join(dir, 'lock')
  // A name no other take has had. Threads share a process id, and one that was killed leaves its folder.
  const aside = `${lock}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  fs.mkdirSync(aside)
  try {
    fs.writeFileSync(path.join(aside, 'holder.json'), JSON.stringify({ command, pid: process.pid, at: new Date().toISOString() } satisfies Holder))
    for (let i = 0; i < TRIES; i++) {
      if (moved(aside, lock)) {
        mine.add(lock)
        return () => {
          mine.delete(lock)
          // Out of the way in one step, then removed. A reader can hold it for a moment.
          for (let n = 0; n < TRIES && !moved(lock, aside); n++) pause()
          remove(aside)
        }
      }
      const holder = holderIn(lock)
      if (holder && alive(holder, lock)) {
        throw new Refused(`another compare command is at work on this worktree: ${named(holder)}. Wait for it to end. If that process is something else by now, delete ${lock}`)
      }
      if (!holder) {
        pause()
        continue
      }
      // Its process is gone. What was moved away must be the lock that was read: another command may
      // have taken it over in between, and then it goes back.
      const gone = `${aside}-gone`
      if (!moved(lock, gone)) continue
      const was = holderIn(gone)
      if (was && was.pid === holder.pid && was.at === holder.at) {
        say(`took over the lock of ${named(holder)}: that process is gone`)
        remove(gone)
      } else moved(gone, lock)
    }
    throw new Refused(`cannot take the lock ${lock}, and it does not say who has it. If no other compare command is running, delete it`)
  } catch (e) {
    remove(aside)
    throw e
  }
}
