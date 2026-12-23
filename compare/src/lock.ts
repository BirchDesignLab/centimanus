// Two locks in the worktree's own store folder. `lock` is the store's: whoever writes the store or its
// state holds it, for as long as a capture takes. `running` is a run's, for as long as its cells take,
// so the captures of a watch land meanwhile. No lock is ever put in the worktree: the sessions working
// there do not see it.
//
// A lock is a hold the system lets go of when its process dies: an open SQLite transaction on a file
// of its own, `<lock>.hold`. So none is ever judged dead or taken over. That file stays empty, and no
// one removes, renames or replaces it, since a hold on a file that is gone holds nothing. Nor does
// anything else open it: on Linux and macOS closing another handle on it could let the hold go.
//
// `<lock>.json` says who holds it. It is for messages, and a killed holder leaves it behind. So there is
// a second hold, `<lock>.shown`, taken once the name is written: while it is held the name is true. A
// look touches that one alone, so it can keep a taker waiting for a moment and never has one refused.
// Trouble with either of the two is no trouble with the lock: its holder then has no name.

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { Refused } from './git.ts'

export type Lock = 'lock' | 'running'
export type Holder = { command: string; pid: number; at: string }

const HELD: Record<Lock, string> = { lock: 'another compare command is at work on this worktree', running: 'a run of this worktree is on, and there is one at a time' }

const AGAIN_MS = 50
// How long a holder waits for looks to end before it goes on unshown. A look asks once more: on Windows
// another look can be in its way for an instant.
const SHOWN_MS = 5000
const LOOK_MS = 1
const SQLITE_BUSY = 5

// The releases not yet called. It also keeps their transactions from being collected, which would let
// the holds go.
const held = new Set<() => void>()

export const named = (h: Holder): string => `\`${h.command}\`, process ${h.pid}, started ${h.at}`

// Opens a hold's file and runs this on it; null: the system says another has it. Any other trouble is
// no other command's doing, and no wait mends it.
function opened(file: string, sql: string, timeout: number, readOnly = false): DatabaseSync | null {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file, { timeout, readOnly })
    // No journal beside it either.
    db.exec('pragma journal_mode = memory')
    db.exec(sql)
    return db
  } catch (e) {
    db?.close()
    // The low byte is the kind of error, the rest says more of it.
    if (((e as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY) return null
    throw new Refused(`cannot take the lock ${file}: ${(e as Error).message}`)
  }
}

function nameIn(file: string): Holder | null {
  try {
    const h = JSON.parse(fs.readFileSync(file, 'utf8')) as Holder
    return typeof h.command === 'string' && Number.isInteger(h.pid) && typeof h.at === 'string' ? h : null
  } catch {
    return null
  }
}

/** Who has a lock of the folder `dir` now; null: no one, or one that has not said its name, or could not. */
export function holderOf(dir: string, name: Lock): Holder | null {
  const at = path.join(dir, name)
  if (!fs.existsSync(`${at}.shown`)) return null
  try {
    const free = opened(`${at}.shown`, 'select count(*) from sqlite_schema', LOOK_MS, true)
    free?.close()
    return free ? null : nameIn(`${at}.json`)
  } catch {
    return null
  }
}

// Takes a lock and gives back its release; null: another has it.
function take(dir: string, command: string, name: Lock): (() => void) | null {
  const at = path.join(dir, name)
  // Of any number that ask at one instant one gets it. `exclusive` had rounds in which no one did.
  const hold = opened(`${at}.hold`, 'begin immediate', 0)
  if (!hold) return null
  let shown: DatabaseSync | null = null
  const release = (): void => {
    if (!held.delete(release)) return
    try {
      fs.rmSync(`${at}.json`, { force: true })
    } catch {
      // A name that stays says nothing once the holds are gone.
    } finally {
      // Closing ends the transaction.
      shown?.close()
      hold.close()
    }
  }
  held.add(release)
  try {
    fs.writeFileSync(`${at}.json`, JSON.stringify({ command, pid: process.pid, at: new Date().toISOString() } satisfies Holder))
    // Only now: a name that could not be written leaves the one a killed holder left, which is not true.
    shown = opened(`${at}.shown`, 'begin exclusive', SHOWN_MS)
  } catch {
    // It goes on without a name.
  }
  return release
}

function refusal(dir: string, name: Lock): Refused {
  const holder = holderOf(dir, name)
  return new Refused(`${HELD[name]}: ${holder ? named(holder) : 'a command holds it that has not said its name'}. Wait for it to end`)
}

/** Takes a lock of the store folder `dir`, or refuses and names who has it. Gives back its release, which does nothing a second time. A take has nothing to say. */
export function takeLock(dir: string, command: string, _say: (line: string) => void, name: Lock = 'lock'): () => void {
  const release = take(dir, command, name)
  if (!release) throw refusal(dir, name)
  return release
}

/** Takes the store's lock as `takeLock` does, and asks again for `ms` while another command has it. It says once whom it waits for. */
export async function awaitLock(dir: string, command: string, say: (line: string) => void, ms: number): Promise<() => void> {
  let said = false
  for (const until = Date.now() + ms; ; ) {
    const release = take(dir, command, 'lock')
    if (release) return release
    if (Date.now() >= until) throw refusal(dir, 'lock')
    // None to name: it was let go since, or has not said its name.
    const holder = said ? null : holderOf(dir, 'lock')
    if (holder) {
      say(`the store is held by ${named(holder)}: waiting for it`)
      said = true
    }
    await sleep(AGAIN_MS)
  }
}

/**
 * Refuses where a lock of older compare code stands in a folder: each was a folder of its own, moved
 * aside and back as it was taken, let go or taken over. Whether its process is at work is never judged.
 */
export function noOlderLock(dir: string): void {
  const found = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).find((d) => d.isDirectory() && /^(lock|running)(-|$)/.test(d.name)) : undefined
  if (found) throw new Refused(`${path.join(dir, found.name)} is a lock of older compare code: that may be at work there, or it was killed, and nothing says which. When no older compare command is running, delete it`)
}
