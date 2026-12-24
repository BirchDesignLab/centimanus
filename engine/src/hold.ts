// One paid Codex call let through for somebody who is not a run: `room --hold codex` (main.ts). The
// rules are a run's own, and nothing of them is said again here: the launch rule (`codexRoom`), then
// `admit` with every call that is out. What is let through is marked as one call out until it is let go.
//
// COUNTING AND MARKING. Those who ask here do it one at a time: an open `begin immediate` of a file of
// its own, which the system lets go when the process ends, however it ends. A run takes no such turn: it
// counts and then marks, with nothing in between. So here the mark comes first, then a short wait, then
// the count is taken again. A run that counted before our mark has made its own by then and is seen; one
// that counts later sees ours. What is left: a run that is stopped for longer than that wait exactly
// between its count and its mark.
//
// Figures that are not known are a no: a person asks here, and nothing waits.

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { callsOut, roomDir, tryMark } from './budget.ts'
import type { Mark } from './budget.ts'
import { ROOM_DEFAULTS, admit, codexRoom, inForce, limitsFile, readLimits } from './seats/room.ts'
import type { Limits, Origin } from './seats/room.ts'

export const LOCK = 'hold.lock'
const LOCK_MS = 10_000
const LOOK_MS = 25
const SETTLE_MS = 250
// Well within the time a mark is counted for (budget.ts).
const RENEW_MS = 3_600_000

export type HoldAnswer =
  | { ok: true; vendor: 'codex'; fiveHour: number | null; weekly: number | null; out: number }
  // `plain` says why, `fix` names the setting that would change it (empty when none would), `why` is the
  // two together, `until` is when the window in the way resets, in ms.
  | { ok: false; why: string; plain: string; fix: string; until: number | null }
export type Held = { answer: HoldAnswer; release: () => void }

const no = (plain: string, fix = '', until: number | null = null): HoldAnswer => ({ ok: false, why: fix ? `${plain} ${fix}` : plain, plain, fix, until })
const NOT_MARKED = 'The call could not be marked as out in the data folder, so it is not let through'

// Our turn, or null when it did not come in time or is not wanted any more. Throws when there can be none.
async function turn(data: string, ms: number, signal: AbortSignal): Promise<DatabaseSync | null> {
  fs.mkdirSync(roomDir(data), { recursive: true })
  const db = new DatabaseSync(path.join(roomDir(data), LOCK), { timeout: 0 })
  try {
    for (const until = Date.now() + ms; !signal.aborted; await sleep(LOOK_MS)) {
      try {
        db.exec('begin immediate')
        return db
      } catch (e) {
        if ((e as { errcode?: number }).errcode !== 5) throw e // 5: somebody has it
        if (Date.now() >= until) break
      }
    }
  } catch (e) {
    db.close()
    throw e
  }
  db.close()
  return null
}

// `limits`: Codex's windows as just read. Null when `signal` came first: then nothing is marked.
export async function holdOne(o: { data: string; limits: Limits | null; signal: AbortSignal; now?: () => number; lockMs?: number; settle?: () => Promise<void> }): Promise<Held | null> {
  const now = o.now ?? Date.now
  const nothing = (answer: HoldAnswer): Held => ({ answer, release: () => {} })
  // `but`: our own mark, which is not a call beside ours.
  const look = (but?: string): HoldAnswer => {
    const at = now()
    const f = inForce(readLimits(limitsFile(o.data)).codex, undefined)
    const origin: Origin = { vendor: 'codex', from: f.from }
    const room = codexRoom(o.limits, at, { ...ROOM_DEFAULTS, fiveHourMax: f.budget.fiveHourMax, weeklyMax: f.budget.weeklyMax }, origin)
    if (!room.ok) return no(room.plain ?? room.why, room.fix, room.until ?? null)
    const out = callsOut(o.data, 'codex', at, undefined, but)
    const a = admit('Codex', o.limits, out, at, f.budget, origin)
    return a.ok ? { ok: true, vendor: 'codex', fiveHour: a.fiveHour, weekly: a.weekly, out } : no(a.plain, a.fix, a.until)
  }

  let mine: DatabaseSync | null
  try {
    mine = await turn(o.data, o.lockMs ?? LOCK_MS, o.signal)
  } catch {
    return nothing(no(NOT_MARKED))
  }
  if (!mine) return o.signal.aborted ? null : nothing(no('Whether one more call may start was not settled in time: another one was being looked at'))
  let mark: Mark | null = null
  let kept = false
  try {
    const first = look()
    if (!first.ok) return nothing(first)
    mark = tryMark(o.data, 'codex', `hold_${process.pid}_${randomBytes(4).toString('hex')}`, 1, now())
    if (!mark) return nothing(no(NOT_MARKED))
    await (o.settle ?? (() => sleep(SETTLE_MS, undefined, { signal: o.signal }).catch(() => {})))()
    if (o.signal.aborted) return null
    const answer = look(mark.name)
    if (!answer.ok) return nothing(answer)
    kept = true
    const m = mark
    const renew = setInterval(() => m.renew(now()), RENEW_MS)
    renew.unref?.()
    return { answer, release: () => { clearInterval(renew); m.release() } }
  } finally {
    if (!kept) mark?.release()
    mine.close()
  }
}
