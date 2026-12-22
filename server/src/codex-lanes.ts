// The inbox reads Codex's lanes and threads from the rollouts Codex writes, by a loop of its own: at
// start and every 15 seconds. A `codex exec` that a session started by hand (a lane outside the
// engine), and a thread the developer opened in the desktop app, report through no hook, so this is
// the only way the inbox hears of them.
//
// Read only and optional. Only rollouts opened within the days the journal keeps and touched within
// QUIET_WINDOW are followed; a missing or damaged folder or file is "nothing known", never an error.
// A lane the engine started is journaled too, and shown under its run (view.ts, claimedBy).
//
// The server answers hooks on the same thread, so what a turn of the loop reads is bounded over all
// the files together: the files it opens, the bytes it reads and the facts it journals. What is left
// is taken on the turns right after. Listing the day folders and asking each rollout when it was
// touched is not bounded.
//
// Until a rollout has been read to its end once since the start, what is known of it is old or half
// of it, and the view is told to leave it out (unread).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { envVar } from './env.ts'
import { CODEX_THREAD_ID, freshReading, readLine, threadOf } from './codex.ts'
import type { Reading } from './codex.ts'
import type { Store } from './store.ts'
import { STEP_BYTES, createTail } from './tail.ts'
import type { Fold, Tail } from './tail.ts'
import { QUIET_WINDOW_MS, codexGone } from './view.ts'

export const CODEX_PERIOD_MS = 15_000
// The day folders looked in: today and the thirty before it, by the local date Codex names them by.
// A thread is filed under the day it was opened, not the day it was last used.
export const CODEX_DAYS = 31
// The most read in one turn, over all rollouts. No step of the tail starts past it, and a step is at
// most a megabyte.
export const CODEX_BYTES = 4 * STEP_BYTES
// The most files opened in one turn: many small rollouts hardly spend the bytes.
export const CODEX_OPENS = 50
// The most facts journaled in one turn, over all rollouts.
export const CODEX_FACTS = 500

// Where Codex keeps its rollouts, or null when the reading is turned off. CENTIMANUS_CODEX_DIR names
// the sessions folder itself (empty: off); else CODEX_HOME's, else ~/.codex's.
export function defaultCodexDir(): string | null {
  const set = envVar('CENTIMANUS_CODEX_DIR')
  if (set !== undefined) return set || null
  return path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions')
}

export interface CodexLanes {
  // Reads what is new of every recent rollout. True when something changed, a lane going quiet included.
  tick(): boolean
  // The thread ids of the rollouts not yet read to their end since the start.
  unread(): ReadonlySet<string>
  // The loop on its timer. Returns a stop.
  start(): () => void
}

export interface CodexLanesOptions {
  store: Store
  // Codex's sessions folder. Null: nothing is read.
  dir: string | null
  now?: () => number
  onChange?: () => void
  // When a rollout was last written to, or null when that cannot be asked.
  touchedAt?: (file: string) => number | null
  // What follows the files: given by a test, to count what is read.
  tail?: Tail
}

const reading: Fold<Reading, Reading> = {
  start: freshReading,
  line: readLine,
  result: (r) => r,
}

// The later of the modified and the change time. On Windows a rollout's modified time is often when
// the file was made, hours behind its last line (scripts/probes/codex-threads.mjs, 12-22-26).
function touched(file: string): number | null {
  try {
    const stat = fs.statSync(file)
    return Math.max(stat.mtimeMs, stat.ctimeMs)
  } catch {
    return null
  }
}

interface Rollout {
  file: string
  id: string
}

// What one turn of the loop has left: where its reading stops, and the facts it may still journal.
interface Turn {
  until: number
  opens: number
  facts: number
}

const pad = (n: number): string => String(n).padStart(2, '0')

export function createCodexLanes(o: CodexLanesOptions): CodexLanes {
  const now = o.now ?? (() => Date.now())
  const touchedAt = o.touchedAt ?? touched
  const tail = o.tail ?? createTail()
  const heldAt = new Map<string, number>()
  const quiet = new Map<string, boolean>()
  // The rollouts with more to read or journal.
  const more = new Set<string>()
  // The rollouts whose first line says they are not to be read (Codex's own reviewer, most of them).
  // Never stepped again.
  const dropped = new Set<string>()
  // The rollouts read to their end once, and the others seen, by path, with their thread ids. One
  // that leaves the listing before its end stays among the others.
  const whole = new Set<string>()
  const behind = new Map<string, string>()
  let listing: Rollout[] = []
  let again: NodeJS.Immediate | null = null

  // The rollouts touched within the quiet window, by path, with their thread ids.
  const list = (): Rollout[] => {
    if (!o.dir) return []
    const out: Rollout[] = []
    const t = now()
    const today = new Date(t)
    for (let d = 0; d < CODEX_DAYS; d++) {
      const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - d)
      const folder = path.join(o.dir, String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()))
      let names: string[]
      try {
        names = fs.readdirSync(folder)
      } catch {
        continue
      }
      for (const name of names) {
        const id = threadOf(name)
        if (!id || !CODEX_THREAD_ID.test(id)) continue
        const file = path.join(folder, name)
        if (dropped.has(file)) continue
        const at = touchedAt(file)
        if (at === null || t - at > QUIET_WINDOW_MS) continue
        out.push({ file, id })
      }
    }
    return out
  }

  const freshTurn = (): Turn => ({ until: tail.bytes() + CODEX_BYTES, opens: tail.reads() + CODEX_OPENS, facts: CODEX_FACTS })

  const read = ({ file, id }: Rollout, turn: Turn): boolean => {
    if (!whole.has(file)) behind.set(file, id)
    tail.follow(file, reading)
    let left = true
    let r = tail.answer(file, reading).value
    // No further into a file than this turn can journal: what waits is capped, and lost past it.
    while (left && tail.bytes() < turn.until && tail.reads() < turn.opens && (r?.facts.length ?? 0) < turn.facts) {
      const had = tail.bytes()
      left = tail.step(file).more
      r = tail.answer(file, reading).value
      // Nothing read where there is said to be more: the file has had its turn.
      if (r?.skip || (left && tail.bytes() === had)) break
    }
    if (r?.skip) {
      behind.delete(file)
      dropped.add(file)
      return false
    }
    // Not yet read, the turn being spent, or gone.
    if (!r) {
      if (left) more.add(file)
      return false
    }
    const held = heldAt.get(id) ?? o.store.codexOrdinal(id)
    // What is already held is not kept waiting: the file was read again from its start.
    while (r.facts.length && (r.facts[0]?.ordinal ?? 0) <= held) r.facts.shift()
    const batch = r.facts.slice(0, turn.facts)
    let changed = false
    let at = held
    if (batch.length) {
      o.store.together(() => {
        for (const f of batch) {
          if (o.store.ingestCodex(id, f, now())) changed = true
          at = f.ordinal
        }
      })
      r.facts.splice(0, batch.length)
      turn.facts -= batch.length
    }
    heldAt.set(id, at)
    const rest = left || r.facts.length > 0
    if (rest) more.add(file)
    if (!behind.has(file)) return changed
    // Nothing is told of a rollout that is not shown. One just read whole is shown from now on.
    if (rest) return false
    behind.delete(file)
    whole.add(file)
    return o.store.get(id) !== undefined
  }

  // The turns right after one that left work, over the files of the last listing.
  const carryOn = (): void => {
    if (again || more.size === 0) return
    again = setImmediate(() => {
      again = null
      const due = listing.filter((r) => more.has(r.file))
      more.clear()
      const turn = freshTurn()
      let changed = false
      for (const rollout of due) if (read(rollout, turn)) changed = true
      if (changed) o.onChange?.()
      carryOn()
    })
    again.unref()
  }

  const tick = (): boolean => {
    let changed = false
    listing = list()
    more.clear()
    const turn = freshTurn()
    for (const rollout of listing) {
      if (read(rollout, turn)) changed = true
      // A turn that was never ended and has gone still: the page hears once, when it does.
      const s = o.store.get(rollout.id)
      if (!s?.codex || behind.has(rollout.file)) continue
      const isQuiet = codexGone(s, { now: now() })
      if (isQuiet !== (quiet.get(rollout.id) ?? false)) changed = true
      quiet.set(rollout.id, isQuiet)
    }
    if (changed) o.onChange?.()
    carryOn()
    return changed
  }

  return {
    tick,
    unread: () => new Set(behind.values()),
    start(): () => void {
      tick()
      const timer = setInterval(tick, CODEX_PERIOD_MS)
      timer.unref()
      return () => clearInterval(timer)
    },
  }
}
