// The inbox reads Codex lanes from the rollouts Codex writes, by a loop of its own: at start and
// every 15 seconds. A `codex exec` that a session started by hand (a lane outside the engine)
// reports through no hook, so this is the only way the inbox hears of it.
//
// Read only and optional. Only rollouts in the day folders of the last few days, touched within
// QUIET_WINDOW, are followed; a missing or damaged folder or file is "nothing known", never an
// error. A lane the engine started is journaled too, and shown under its run (view.ts, claimedBy).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { envVar } from './env.ts'
import { CODEX_THREAD_ID, freshReading, readLine, threadOf } from './codex.ts'
import type { Reading } from './codex.ts'
import type { Store } from './store.ts'
import { createTail } from './tail.ts'
import type { Fold } from './tail.ts'
import { CODEX_GONE_MS, QUIET_WINDOW_MS } from './view.ts'

export const CODEX_PERIOD_MS = 15_000
// The day folders looked in: today and the two before it, by the local date Codex names them by.
export const CODEX_DAYS = 3
// The most of one rollout read in one turn: this many steps of the tail, each at most a megabyte.
export const CODEX_STEPS = 4
// The most facts journaled for one lane in one turn.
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
  // The loop on its timer. Returns a stop.
  start(): () => void
}

export interface CodexLanesOptions {
  store: Store
  // Codex's sessions folder. Null: nothing is read.
  dir: string | null
  now?: () => number
  onChange?: () => void
}

const reading: Fold<Reading, Reading> = {
  start: freshReading,
  line: readLine,
  result: (r) => r,
}

const pad = (n: number): string => String(n).padStart(2, '0')

export function createCodexLanes(o: CodexLanesOptions): CodexLanes {
  const now = o.now ?? (() => Date.now())
  const tail = createTail()
  const heldAt = new Map<string, number>()
  const quiet = new Map<string, boolean>()
  const more = new Set<string>()
  let again: NodeJS.Immediate | null = null

  // The rollouts touched within the quiet window, by path, with their thread ids.
  const list = (): Array<{ file: string; id: string }> => {
    if (!o.dir) return []
    const out: Array<{ file: string; id: string }> = []
    const t = now()
    for (let d = 0; d < CODEX_DAYS; d++) {
      const day = new Date(t - d * 86400_000)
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
        try {
          if (t - fs.statSync(file).mtimeMs > QUIET_WINDOW_MS) continue
        } catch {
          continue
        }
        out.push({ file, id })
      }
    }
    return out
  }

  const read = (file: string, id: string): boolean => {
    tail.follow(file, reading)
    let left = false
    for (let i = 0; i < CODEX_STEPS; i++) {
      left = tail.step(file).more
      if (!left) break
    }
    const r = tail.answer(file, reading).value
    if (!r || r.skip) {
      more.delete(file)
      return false
    }
    const held = heldAt.get(id) ?? o.store.codexOrdinal(id)
    // What is already held is not kept waiting: the file was read again from its start.
    while (r.facts.length && (r.facts[0]?.ordinal ?? 0) <= held) r.facts.shift()
    const batch = r.facts.slice(0, CODEX_FACTS)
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
    }
    heldAt.set(id, at)
    if (left || r.facts.length) more.add(file)
    else more.delete(file)
    return changed
  }

  const carryOn = (): void => {
    if (again || more.size === 0) return
    again = setImmediate(() => {
      again = null
      let changed = false
      for (const { file, id } of list()) if (more.has(file) && read(file, id)) changed = true
      if (changed) o.onChange?.()
      carryOn()
    })
    again.unref()
  }

  const tick = (): boolean => {
    let changed = false
    for (const { file, id } of list()) {
      if (read(file, id)) changed = true
      // A lane that never said it was complete and has gone still: the page hears once, when it does.
      const s = o.store.get(id)
      if (!s?.codex) continue
      const isQuiet = !s.ended && now() - s.lastEventAt >= CODEX_GONE_MS
      if (isQuiet !== (quiet.get(id) ?? false)) changed = true
      quiet.set(id, isQuiet)
    }
    if (changed) o.onChange?.()
    carryOn()
    return changed
  }

  return {
    tick,
    start(): () => void {
      tick()
      const timer = setInterval(tick, CODEX_PERIOD_MS)
      timer.unref()
      return () => clearInterval(timer)
    },
  }
}
