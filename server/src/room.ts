// The room on the page: what the engine says of each vendor's sign-in, windows, limits and reserves.
// The engine computes all of it; this file only runs it as a child process and keeps the answer a
// short while. It copies none of the engine's rules: a value outside the fixed list is refused here
// so nothing unchecked reaches a child, and the engine says no to the rest.
//
// The child is `process.execPath` with the engine's entry, started with `execFile` (never a shell), a
// timeout, and the server's own environment as it is: no token or secret is put in its arguments or
// environment here. It is read (`room --json`) and changed (`room --set <spec>`) the same way.

import { execFile } from 'node:child_process'
import path from 'node:path'
import { ROOT } from './config.ts'
import type { RoomAnswer, RoomReport, RoomSetAnswer } from './types.ts'

// What running the engine came to. `timedOut`: it was ended for taking too long.
export type RoomRun = { ok: true; stdout: string } | { ok: false; error: string; timedOut: boolean }
export type RoomRunner = (args: string[]) => Promise<RoomRun>

// Sign-in checks take seconds (each up to ten), and the two vendors are checked side by side.
export const ROOM_TIMEOUT_MS = 30_000
// How long an answer is kept, so a page that polls does not start a process each time.
export const ROOM_CACHE_MS = 30_000
// An answer that was not known is kept only briefly, so a stampede does not start a child each, and a fix shows soon.
export const ROOM_UNKNOWN_MS = 5_000

// The fixed lists a change may name.
export const ROOM_VENDORS = ['claude', 'codex'] as const
export const ROOM_KEYS = ['five-hour', 'weekly', 'reserve', 'weekly-reserve'] as const

const ENGINE_ENTRY = path.join(ROOT, 'engine', 'src', 'main.ts')
const MAX_OUTPUT = 1024 * 1024

// Runs the engine's `room` with these arguments. Never throws.
export function engineRoom(timeoutMs = ROOM_TIMEOUT_MS): RoomRunner {
  return (args) =>
    new Promise((resolve) => {
      let done = false
      const finish = (r: RoomRun): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(r)
      }
      let child: ReturnType<typeof execFile> | null = null
      // The child's own timeout ends it; this one answers even if something it started holds its pipes open.
      const timer = setTimeout(() => {
        child?.kill()
        finish({ ok: false, error: 'the engine did not answer in time', timedOut: true })
      }, timeoutMs + 1000)
      timer.unref()
      try {
        child = execFile(
          process.execPath,
          ['--disable-warning=ExperimentalWarning', ENGINE_ENTRY, 'room', ...args],
          { cwd: ROOT, timeout: timeoutMs, maxBuffer: MAX_OUTPUT, windowsHide: true, encoding: 'utf8' },
          (err, stdout, stderr) => {
            if (!err) return finish({ ok: true, stdout })
            const killed = (err as { killed?: boolean }).killed === true
            finish({ ok: false, error: killed ? 'the engine did not answer in time' : firstLine(stderr) || 'the engine failed', timedOut: killed })
          },
        )
      } catch {
        finish({ ok: false, error: 'the engine could not be started', timedOut: false })
      }
    })
}

const firstLine = (text: string): string => (text.split(/\r?\n/).find((l) => l.trim()) ?? '').trim().slice(0, 400)

// The spec `room --set` takes, from a body the page posted, or why the body is refused. Each part is
// checked against a fixed list; the spec is built here from the checked parts, never from the body's text.
// `key` is the limit's name, so the browser's key is `pairing`. The caller checks it before the spec is used.
export function setInput(body: unknown): { input: { pairing: string; spec: string } } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>
  if (typeof b.pairing !== 'string' || !b.pairing || Object.keys(b).some((k) => !['pairing', 'vendor', 'key', 'value'].includes(k))) return { error: 'the body is { "pairing", "vendor", "key", "value" }' }
  const vendor = ROOM_VENDORS.find((v) => v === b.vendor)
  if (!vendor) return { error: `"vendor" is claude or codex` }
  const key = ROOM_KEYS.find((k) => k === b.key)
  if (!key) return { error: `"key" is five-hour, weekly, reserve or weekly-reserve` }
  const v = b.value
  if (v !== 'default' && !(typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100)) return { error: `"value" is a whole number from 0 to 100, or "default"` }
  return { input: { pairing: b.pairing, spec: `${vendor}.${key}=${v}` } }
}

export interface Room {
  read(): Promise<RoomAnswer>
  set(spec: string): Promise<RoomSetAnswer>
}

export function createRoom(o: { run: RoomRunner; now: () => number }): Room {
  let kept: { answer: RoomAnswer; until: number } | null = null
  let reading: Promise<RoomAnswer> | null = null
  // A read that began before a change must not put its answer in the cache after it.
  let generation = 0
  // Changes go one at a time: each reads the file and writes it back.
  let queue: Promise<unknown> = Promise.resolve()

  const parse = (run: RoomRun): RoomAnswer => {
    if (!run.ok) return { known: false, reason: run.timedOut ? 'the engine did not answer in time' : 'the engine could not say' }
    try {
      const j = JSON.parse(run.stdout) as Partial<RoomReport> | null
      const v = j?.vendors
      if (j && typeof j === 'object' && v && typeof v === 'object' && typeof v.claude === 'object' && v.claude && typeof v.codex === 'object' && v.codex) return { known: true, room: j as RoomReport }
    } catch {
      // not JSON
    }
    return { known: false, reason: "the engine's answer could not be read" }
  }

  return {
    read() {
      const at = o.now()
      if (kept && at < kept.until) return Promise.resolve(kept.answer)
      if (reading) return reading
      const g = generation
      const p: Promise<RoomAnswer> = o
        .run(['--json'])
        .catch((): RoomRun => ({ ok: false, error: 'the engine could not be started', timedOut: false }))
        .then((run) => {
          const answer = parse(run)
          if (g === generation) kept = { answer, until: o.now() + (answer.known ? ROOM_CACHE_MS : ROOM_UNKNOWN_MS) }
          return answer
        })
        .finally(() => {
          if (reading === p) reading = null
        })
      reading = p
      return p
    },
    set(spec) {
      const next = queue.then(async (): Promise<RoomSetAnswer> => {
        // What was kept is no longer true, whatever the engine answers.
        generation += 1
        kept = null
        reading = null
        const run = await o.run(['--set', spec]).catch((): RoomRun => ({ ok: false, error: 'the engine could not be started', timedOut: false }))
        generation += 1
        kept = null
        if (!run.ok) return { ok: false, error: run.error, key: false }
        return { ok: true, line: firstLine(run.stdout) || 'set' }
      })
      queue = next.catch(() => {})
      return next
    },
  }
}
