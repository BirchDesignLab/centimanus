// Who is here. A hand is one session of either vendor. Each has one small file under
// <data>/wire/hands/, rewritten whole (a temp file, then a rename) by the process that serves it.
// This is not a record: it changes every few seconds and only its latest state means anything. A
// file that is missing, half written or not JSON is "not here", never an error. One that is there
// and cannot be opened is "could not read", which is not "gone": its hand keeps its claims. No
// hand's file is ever deleted.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { projectOf } from '../../records/src/where.ts'

export const TOUCH_MS = 10_000
export const LIVE_MS = 30_000
export const IDLE_MIN_DEFAULT = 120
export const MAX_LINE = 200
const TRIES = 5

export type Vendor = 'claude' | 'codex' | 'human' | 'other'

// Who is calling. `hand` is `claude:<session id>`, `codex:<thread id>`, `human:<name>` or
// `other:<client name>:<pid>`. `terminal`: for `human`, whether the command had one on standard input
// and standard output. Unsaid is no. `helper`: the call is from a thread the hand's session spawned,
// which acts for the hand and is shown none of its mail.
export type Caller = { hand: string; vendor: Vendor; session: string; pid: number; cwd: string; doing?: string; terminal?: boolean; helper?: boolean }

export type Hand = {
  hand: string
  vendor: Vendor
  session: string
  pid: number
  cwd: string
  project: string | null
  worktree: string | null
  doing: string | null
  startedAt: number
  touchedAt: number
  calledAt: number
}

/** Text kept on one line and short: what a hand says about itself is printed into another's. */
export function oneLine(text: string, max = MAX_LINE): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, max)
}

export const handsDir = (data: string): string => path.join(data, 'wire', 'hands')
export const handFile = (data: string, hand: string): string => path.join(handsDir(data), `${crypto.createHash('sha256').update(hand).digest('hex').slice(0, 20)}.json`)

export const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
// What Windows answers for a moment while a file is being renamed over.
export const passing = (e: unknown): boolean => ['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException)?.code ?? '')

function isHand(v: unknown): v is Hand {
  const h = v as Partial<Hand> | null
  return !!h && typeof h.hand === 'string' && typeof h.vendor === 'string' && typeof h.cwd === 'string' && Number.isFinite(h.startedAt) && Number.isFinite(h.touchedAt) && Number.isFinite(h.calledAt)
}

const UNREAD = 'unread'

// The hand in a file; null when there is none (no file, half written, not a hand); UNREAD when the
// file is there and was not let be opened. A hand read as gone loses its claims to whoever asks, so
// a passing refusal is tried again.
function read(file: string): Hand | null | typeof UNREAD {
  for (let i = 0; i < TRIES; i++) {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
      return isHand(v) ? v : null
    } catch (e) {
      if (!passing(e)) return null
      pause(2 + i * 3)
    }
  }
  return UNREAD
}

export function readHand(data: string, hand: string): Hand | null {
  const found = read(handFile(data, hand))
  return found !== UNREAD && found?.hand === hand ? found : null
}

/** Every hand that has a file, live or not. */
export function readHands(data: string): Hand[] {
  let names: string[]
  try {
    names = fs.readdirSync(handsDir(data))
  } catch {
    return []
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .map((n) => read(path.join(handsDir(data), n)))
    .filter((h): h is Hand => h !== null && h !== UNREAD)
}

/** False when the file could not be written. */
export function writeHand(data: string, hand: Hand): boolean {
  const file = handFile(data, hand.hand)
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(temp, JSON.stringify(hand))
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(temp, file)
        return true
      } catch (e) {
        if (i >= TRIES * 4 || !passing(e)) throw e
        pause(2 + i)
      }
    }
  } catch {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // our own temp file; nothing reads it
    }
    return false
  }
}

/**
 * The hand's file after a wire call: made on the first one, and `doing` kept until another is said.
 * A helper's call on a hand that has a file says it is still here and changes nothing else in it.
 */
export function called(data: string, caller: Caller, now: number): boolean {
  const old = readHand(data, caller.hand)
  if (caller.helper && old) return writeHand(data, { ...old, touchedAt: now, calledAt: now })
  const place = projectOf(caller.cwd)
  return writeHand(data, {
    hand: caller.hand,
    vendor: caller.vendor,
    session: caller.session,
    pid: caller.pid,
    cwd: caller.cwd,
    project: place?.project ?? null,
    worktree: place?.worktree ?? null,
    doing: caller.doing === undefined ? (old?.doing ?? null) : oneLine(caller.doing) || null,
    startedAt: old?.startedAt ?? now,
    touchedAt: now,
    calledAt: now,
  })
}

/** CENTIMANUS_WIRE_IDLE_MIN from the environment given, else 120. */
export function idleMinutes(env: Record<string, string | undefined>): number {
  const n = Number(env.CENTIMANUS_WIRE_IDLE_MIN)
  return Number.isFinite(n) && n > 0 ? n : IDLE_MIN_DEFAULT
}

/**
 * The serving process's timer (every TOUCH_MS): says the hand is still here. Codex shares one MCP
 * process across threads, so a Codex hand that has made no wire call for `idleMin` minutes is left
 * to go quiet. False when nothing was written.
 */
export function touch(data: string, hand: string, now: number, idleMin: number = IDLE_MIN_DEFAULT): boolean {
  const old = readHand(data, hand)
  if (!old) return false
  if (old.vendor === 'codex' && now - old.calledAt > idleMin * 60_000) return false
  return writeHand(data, { ...old, touchedAt: now })
}

export const isLive = (hand: Hand | null, now: number): boolean => hand !== null && now - hand.touchedAt <= LIVE_MS

/** Whether a hand's claims stand by its being here: it is live, or its file could not be read. */
export function keepsClaims(data: string, hand: string, now: number): boolean {
  const found = read(handFile(data, hand))
  return found === UNREAD || isLive(found?.hand === hand ? found : null, now)
}
