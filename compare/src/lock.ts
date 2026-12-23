// Two locks in the worktree's own store folder. `lock` is the store's: whoever writes the store or its
// state holds it, for as long as a capture takes. `running` is a run's, for as long as its cells take,
// so the captures of a watch land meanwhile. Each is a folder with a file in it naming the command, its
// process and when it started. It is made aside and renamed into place, so it never stands there
// without saying whose it is. No lock is ever put in the worktree: the sessions working there do not
// see it.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { removeFolder } from './folder.ts'
import { Refused } from './git.ts'

export type Lock = 'lock' | 'running'
export type Holder = { command: string; pid: number; at: string }

const HELD: Record<Lock, string> = { lock: 'another compare command is at work on this worktree', running: 'a run of this worktree is on, and there is one at a time' }

const TRIES = 20
const WAIT_MS = 25
const AGAIN_MS = 50

// Locks this very process holds: a lock with its pid that is not one of these is an older process's.
const mine = new Set<string>()

const pause = (): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS)
export const named = (h: Holder): string => `\`${h.command}\`, process ${h.pid}, started ${h.at}`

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

/** Who has a lock of the folder `dir` now; null: no one, or a process that is gone. */
export function holderOf(dir: string, name: Lock): Holder | null {
  const lock = path.join(dir, name)
  const holder = holderIn(lock)
  return holder && alive(holder, lock) ? holder : null
}

/** Takes a lock of the store folder `dir`, or refuses and names who has it. Gives back its release. */
export function takeLock(dir: string, command: string, say: (line: string) => void, name: Lock = 'lock'): () => void {
  const lock = path.join(dir, name)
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
          removeFolder(aside)
        }
      }
      const holder = holderIn(lock)
      if (holder && alive(holder, lock)) {
        throw new Refused(`${HELD[name]}: ${named(holder)}. Wait for it to end. If that process is something else by now, delete ${lock}`)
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
        removeFolder(gone)
      } else moved(gone, lock)
    }
    throw new Refused(`cannot take the lock ${lock}, and it does not say who has it. If no other compare command is running, delete it`)
  } catch (e) {
    removeFolder(aside)
    throw e
  }
}

/** Takes the store's lock as `takeLock` does, and asks again for `ms` while another command has it. It says once whom it waits for. */
export async function awaitLock(dir: string, command: string, say: (line: string) => void, ms: number): Promise<() => void> {
  let said = false
  for (const until = Date.now() + ms; ; ) {
    try {
      return takeLock(dir, command, say)
    } catch (e) {
      if (!(e instanceof Refused) || Date.now() >= until) throw e
    }
    // None to name: it was let go since, or the lock does not say whose it is.
    const holder = said ? null : holderOf(dir, 'lock')
    if (holder) {
      say(`the store is held by ${named(holder)}: waiting for it`)
      said = true
    }
    await sleep(AGAIN_MS)
  }
}
