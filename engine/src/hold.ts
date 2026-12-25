// One paid call let through for somebody who is not a run: `room --hold <codex|claude>` (main.ts). The
// rules are a run's own, and nothing of them is said again here: the launch rule (`codexRoom`,
// `claudeRoom`), then `admit` with every call that is out; for Claude the two are in `claudeHold`. What is
// let through is marked as one call out until it is let go.
//
// COUNTING AND MARKING. Those who ask here do it one at a time: an open `begin immediate` of a file of
// its own, which the system lets go when the process ends, however it ends. A run takes no such turn: it
// counts and then marks, with nothing in between. So here the mark comes first, then a short wait, then
// the count is taken again. A run that counted before our mark has made its own by then and is seen; one
// that counts later sees ours. What is left: a run that is stopped for longer than that wait exactly
// between its count and its mark.
//
// Codex's figures are read as it is asked for, so those that are not known are a no: a person asks here, and
// nothing waits. Claude's are what the last call left, and there is no free way to newer ones: old ones and
// none are let through, and the answer says so (`oldFigures`, seats/room.ts). It never pings.
//
// CLAUDE HAS TWO SETS OF FIGURES. The conversations that ask here have a sign-in of their own, and it may be
// of another account than the runs'. What a call that is let through shows of the windows is handed back
// (`heard`) and kept in a file of its own (budget.ts), which no run and no ping goes by. Both sets are asked.

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { callsOut, keepClaudeLimits, roomDir, tryMark } from './budget.ts'
import type { Mark } from './budget.ts'
import { ROOM_DEFAULTS, admit, carryOn, claudeHold, claudeLimits, codexRoom, inForce, limitsFile, readLimits } from './seats/room.ts'
import type { Limits, Origin, Vendor } from './seats/room.ts'

export const LOCK = 'hold.lock'
const LOCK_MS = 10_000
const LOOK_MS = 25
const SETTLE_MS = 250
// Well within the time a mark is counted for (budget.ts).
const RENEW_MS = 3_600_000
const LONGEST_LINE = 64 * 1024

export type HoldAnswer =
  | { ok: true; vendor: 'codex'; fiveHour: number | null; weekly: number | null; out: number }
  // The figures and their age are those of the conversations' own. `ageMinutes` is null when nothing is known;
  // `old` is a sentence for a person, or null when they are new.
  | { ok: true; vendor: 'claude'; fiveHour: number | null; weekly: number | null; out: number; ageMinutes: number | null; old: string | null }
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

// `limits`: the vendor's windows, as just read, for Claude those that the runs go by; `own`: for Claude, what
// the conversations' own calls showed. Null when `signal` came first: then nothing is marked.
export async function holdOne(o: { vendor: Vendor; data: string; limits: Limits | null; own?: Limits | null; signal: AbortSignal; now?: () => number; lockMs?: number; settle?: () => Promise<void> }): Promise<Held | null> {
  const { vendor, limits } = o
  const now = o.now ?? Date.now
  const nothing = (answer: HoldAnswer): Held => ({ answer, release: () => {} })
  // `but`: our own mark, which is not a call beside ours.
  const look = (but?: string): HoldAnswer => {
    const at = now()
    const f = inForce(readLimits(limitsFile(o.data))[vendor], undefined)
    const out = callsOut(o.data, vendor, at, undefined, but)
    if (vendor === 'claude') {
      const c = claudeHold(o.own ?? null, limits, out, at, f)
      return c.ok ? { ok: true, vendor, fiveHour: c.fiveHour, weekly: c.weekly, out, ageMinutes: c.ageMinutes, old: c.old } : no(c.plain, c.fix, c.until)
    }
    const origin: Origin = { vendor, from: f.from }
    const room = codexRoom(limits, at, { ...ROOM_DEFAULTS, fiveHourMax: f.budget.fiveHourMax, weeklyMax: f.budget.weeklyMax }, origin)
    if (!room.ok) return no(room.plain ?? room.why, room.fix, room.until ?? null)
    const a = admit('Codex', limits, out, at, f.budget, origin)
    return a.ok ? { ok: true, vendor, fiveHour: a.fiveHour, weekly: a.weekly, out } : no(a.plain, a.fix, a.until)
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
    mark = tryMark(o.data, vendor, `hold_${process.pid}_${randomBytes(4).toString('hex')}`, 1, now())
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

// What the program that was let through hands back of its Claude call, in lines of JSON as Claude's own stream
// has them: the windows of a `rate_limit_event` are kept as the figures of the conversations. Any other line is
// dropped, and so is one that is too long. Of what comes at once only the last is written, so that many lines
// do not hold up the end.
export function heard(data: string, now: () => number = Date.now): (chunk: Buffer) => void {
  const decoder = new TextDecoder()
  let rest = ''
  // The rest of a line whose beginning was too long.
  let within = false
  const limitsIn = (row: string, at: number): Limits | null => {
    try {
      const v = JSON.parse(row) as { type?: unknown } | null
      return v?.type === 'rate_limit_event' ? claudeLimits(v, at) : null
    } catch {
      return null // not such a line
    }
  }
  return (chunk) => {
    const rows = (rest + decoder.decode(chunk, { stream: true })).split('\n')
    rest = rows.pop() ?? ''
    const at = now()
    let last: Limits | null = null
    for (const row of rows) {
      const limits = !within && row.length <= LONGEST_LINE ? limitsIn(row, at) : null
      if (limits) last = carryOn(last, limits)
      within = false
    }
    if (last) keepClaudeLimits(data, last, 'conversations')
    if (rest.length > LONGEST_LINE) {
      within = true
      rest = ''
    }
  }
}
