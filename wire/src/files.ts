// A message points at files by version: what each was when the message was written (size, and the
// first 12 hex digits of its SHA-256), and what it is when the message is read. A message is never
// held up by a file: one stat says whether it is worth opening, only a regular file of 2 MB or less
// is read, a link is not followed (it can lead to anything, a network path too), and a network or
// device path is not asked about at all (it can take a long time to answer, and asking signs in to
// whoever it names). One call looks at 8 paths at most, a stat being a look, and remembers what it
// saw, so a path named many times costs one. Nothing here throws.
//
// A claim looks too, to say that a bare name may have been meant as a folder or a file: by the same
// rules, with 8 looks of its own, and nothing is opened.

import crypto from 'node:crypto'
import fs from 'node:fs'
import type { FileRef } from './log.ts'

export const MAX_FILE = 2 * 1024 * 1024
export const MAX_FILES = 8

// `unlooked`: this call had looked at its 8 already.
export type Look = 'same' | 'changed' | 'gone' | 'unread' | 'unlooked'

type Why = 'missing' | 'not a file' | 'a link is not followed' | 'over 2 MB' | 'unreadable'
type Read = { ok: true; bytes: number; hash: string } | { ok: false; why: Why }

type Size = { ok: true; size: number } | { ok: false; why: Why }
// What one call has seen of a path: its stat, and its bytes when they were wanted.
type Seen = { size: Size; read?: Read }

// How many paths this call may still look at, and what it saw of those it did.
export type Reads = { left: number; seen: Map<string, Seen> }
export const reads = (): Reads => ({ left: MAX_FILES, seen: new Map() })

const NETWORK = /^[\\/]{2}/
const failed = (e: unknown): Why => (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '') ? 'missing' : 'unreadable')

function sizeOf(file: string): Size {
  try {
    const s = fs.lstatSync(file)
    if (s.isSymbolicLink()) return { ok: false, why: 'a link is not followed' }
    if (!s.isFile()) return { ok: false, why: 'not a file' }
    return s.size > MAX_FILE ? { ok: false, why: 'over 2 MB' } : { ok: true, size: s.size }
  } catch (e) {
    return { ok: false, why: failed(e) }
  }
}

// Never more than one byte past the limit, whatever the size said. Non-blocking, so a pipe put where
// the file was cannot hold the call; no following, where the system has it, so a link cannot be.
function digest(file: string): Read {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0))
    const buffer = Buffer.allocUnsafe(MAX_FILE + 1)
    let bytes = 0
    for (;;) {
      const n = fs.readSync(fd, buffer, bytes, buffer.length - bytes, bytes)
      bytes += n
      if (bytes > MAX_FILE) return { ok: false, why: 'over 2 MB' }
      if (n === 0) return { ok: true, bytes, hash: crypto.createHash('sha256').update(buffer.subarray(0, bytes)).digest('hex').slice(0, 12) }
    }
  } catch (e) {
    return { ok: false, why: failed(e) }
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

// Null when this call has no look left.
function seenOf(file: string, r: Reads): Seen | null {
  let found = r.seen.get(file)
  if (found) return found
  if (r.left <= 0) return null
  r.left--
  r.seen.set(file, (found = { size: sizeOf(file) }))
  return found
}

/** Whether a file or a folder is at a full path. Null for anything else, a link among them, and when this call has no look left. */
export function standsAt(file: string, r: Reads): 'file' | 'folder' | null {
  if (NETWORK.test(file) || r.left <= 0) return null
  r.left--
  try {
    const s = fs.lstatSync(file)
    return s.isDirectory() ? 'folder' : s.isFile() ? 'file' : null
  } catch {
    return null
  }
}

/** What to record for a file, by its full path, as it is now. */
export function refOf(file: string, r: Reads): FileRef {
  if (NETWORK.test(file)) return { path: file, why: 'a network or device path is not read' }
  const seen = seenOf(file, r)
  if (!seen) return { path: file, why: `this call had looked at ${MAX_FILES} files already` }
  if (!seen.size.ok) return { path: file, why: seen.size.why }
  const read = (seen.read ??= digest(file))
  return read.ok ? { path: file, bytes: read.bytes, hash: read.hash } : { path: file, why: read.why }
}

/** The file now, against what was recorded. A size that differs needs no read. */
export function lookAt(ref: { path: string; bytes: number; hash: string }, r: Reads): Look {
  if (NETWORK.test(ref.path)) return 'unlooked'
  const seen = seenOf(ref.path, r)
  if (!seen) return 'unlooked'
  const { size } = seen
  if (!size.ok) return size.why === 'over 2 MB' || size.why === 'a link is not followed' ? 'changed' : size.why === 'unreadable' ? 'unread' : 'gone'
  if (size.size !== ref.bytes) return 'changed'
  const read = (seen.read ??= digest(ref.path))
  if (!read.ok) return read.why === 'missing' ? 'gone' : read.why === 'over 2 MB' ? 'changed' : 'unread'
  return read.hash === ref.hash ? 'same' : 'changed'
}
