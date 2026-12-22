// Which Codex thread is at the root of a thread. A subagent of Codex runs as a thread of its own,
// and the wire takes it for the thread at the root, so that a session and its subagents are one hand
// with either vendor.
//
// The rollout a thread writes is <sessions>/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl, in the
// folder of the day it was opened. Its first line is `session_meta`, whose payload has `id` and, for
// a spawned thread, `parent_thread_id` (real rollouts of Codex Desktop, Codex desktop rollouts of 12-21-26; the desktop app's cli was 0.179.0).
//
// Read only and optional. The last parent that was named is the root: the walk goes on up only while
// each parent's rollout is found and names another. A thread whose own rollout is missing, longer than
// the cap or not JSON is its own. Only the three newest day folders are looked in, the rule
// server/src/codex-lanes.ts has; this is its own small copy, since the wire never imports server/.

import fs from 'node:fs'
import path from 'node:path'
import { envVar } from '../../records/src/env.ts'

export const THREAD_DAYS = 3
export const THREAD_DEPTH = 5
export const META_BYTES = 1024 * 1024

const PARENT = /^[A-Za-z0-9-]{1,200}$/

/** Where Codex keeps its rollouts, or null when CENTIMANUS_CODEX_DIR is set and empty. */
export function codexSessions(env: Record<string, string | undefined>, home: string): string | null {
  const set = envVar('CENTIMANUS_CODEX_DIR', env)
  if (set !== undefined) return set || null
  return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions')
}

// The first line of a file; null when it is longer than META_BYTES or cannot be read.
function firstLine(file: string): string | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const chunk = Buffer.alloc(64 * 1024)
    const parts: Buffer[] = []
    let size = 0
    for (;;) {
      const read = fs.readSync(fd, chunk, 0, chunk.length, size)
      const end = chunk.subarray(0, read).indexOf('\n')
      const part = Buffer.from(chunk.subarray(0, end < 0 ? read : end))
      parts.push(part)
      size += part.length
      if (size > META_BYTES) return null
      if (end >= 0 || read === 0) return Buffer.concat(parts).toString('utf8')
    }
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

// The payload of a thread's `session_meta`, or null.
function metaOf(sessions: string, thread: string, now: number): Record<string, unknown> | null {
  const two = (n: number): string => String(n).padStart(2, '0')
  for (let d = 0; d < THREAD_DAYS; d++) {
    const day = new Date(now - d * 86_400_000)
    const folder = path.join(sessions, String(day.getFullYear()), two(day.getMonth() + 1), two(day.getDate()))
    try {
      const name = fs.readdirSync(folder).find((n) => n.startsWith('rollout-') && n.endsWith(`-${thread}.jsonl`))
      if (!name) continue
      const line = JSON.parse(firstLine(path.join(folder, name)) ?? '') as { type?: unknown; payload?: Record<string, unknown> }
      return line?.type === 'session_meta' && line.payload?.id === thread ? line.payload : null
    } catch {
      // no folder for that day, or a line that is not JSON: nothing known from it
    }
  }
  return null
}

export type Looked = { root: string; read: boolean }

/**
 * The thread at the root of `thread`'s line of parents, five levels up at most: the last parent named,
 * or `thread` itself when none is. `read` is false when the walk stopped at a rollout it could not
 * read, the thread's own or a parent's, so a later look may answer otherwise.
 */
export function lookRoot(sessions: string | null, thread: string, now: number): Looked {
  let at = thread
  if (!sessions) return { root: at, read: true }
  for (let level = 0; level < THREAD_DEPTH; level++) {
    const meta = metaOf(sessions, at, now)
    if (!meta) return { root: at, read: false }
    const parent = meta.parent_thread_id
    if (typeof parent !== 'string' || !PARENT.test(parent)) break
    at = parent
  }
  return { root: at, read: true }
}

export const rootThread = (sessions: string | null, thread: string, now: number): string => lookRoot(sessions, thread, now).root

export const LOOK_MS = 1000
export const LOOK_FOR_MS = 30_000

/**
 * A thread's root, looked for until it has been read and then remembered. Until then a call gets what
 * the last look said, with one look a second at most for a thread. The first call 30 seconds or more
 * after the first look takes one last look, and that answer is remembered as it is.
 */
export function rootCache(look: (thread: string, now: number) => Looked, clock: () => number): (thread: string) => string {
  const known = new Map<string, string>()
  const waiting = new Map<string, { root: string; first: number; last: number }>()
  return (thread) => {
    const kept = known.get(thread)
    if (kept !== undefined) return kept
    const now = clock()
    const old = waiting.get(thread)
    if (old && now - old.first < LOOK_FOR_MS && now - old.last < LOOK_MS) return old.root
    // Past the limit there is one last look, and what it says is kept whether it was read or not.
    const last = old !== undefined && now - old.first >= LOOK_FOR_MS
    const found = last ? { root: look(thread, now).root, read: true } : look(thread, now)
    if (found.read) {
      known.set(thread, found.root)
      waiting.delete(thread)
    } else waiting.set(thread, { root: found.root, first: old?.first ?? now, last: now })
    return found.root
  }
}
