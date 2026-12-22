// A message points at files by version: what each was when the message was written (size, and the
// first 12 hex digits of its SHA-256), and what it is when the message is read. A message is never
// held up by a file: one stat says whether it is worth opening, only a regular file of 2 MB or less
// is read, one call reads 8 at most, and a network or device path is not asked about at all (it can
// take a long time to answer, and asking signs in to whoever it names). Nothing here throws.

import crypto from 'node:crypto'
import fs from 'node:fs'
import type { FileRef } from './log.ts'

export const MAX_FILE = 2 * 1024 * 1024
export const MAX_FILES = 8

// `unlooked`: this call had read its 8 already.
export type Look = 'same' | 'changed' | 'gone' | 'unread' | 'unlooked'

type Why = 'missing' | 'not a file' | 'over 2 MB' | 'unreadable'
type Read = { ok: true; bytes: number; hash: string } | { ok: false; why: Why }

// What one call may still read, and what it has read: a file named twice is read once.
export type Reads = { left: number; seen: Map<string, Read> }
export const reads = (): Reads => ({ left: MAX_FILES, seen: new Map() })

const NETWORK = /^[\\/]{2}/
const failed = (e: unknown): Why => (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException)?.code ?? '') ? 'missing' : 'unreadable')

function sizeOf(file: string): { ok: true; size: number } | { ok: false; why: Why } {
  try {
    const s = fs.statSync(file)
    if (!s.isFile()) return { ok: false, why: 'not a file' }
    return s.size > MAX_FILE ? { ok: false, why: 'over 2 MB' } : { ok: true, size: s.size }
  } catch (e) {
    return { ok: false, why: failed(e) }
  }
}

// Never more than one byte past the limit, whatever the size said. Non-blocking, so a pipe put where
// the file was cannot hold the call.
function digest(file: string): Read {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0))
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

// Null when this call has no read left.
function once(file: string, r: Reads): Read | null {
  let found = r.seen.get(file)
  if (found) return found
  if (r.left <= 0) return null
  r.left--
  r.seen.set(file, (found = digest(file)))
  return found
}

/** What to record for a file, by its full path, as it is now. */
export function refOf(file: string, r: Reads): FileRef {
  if (NETWORK.test(file)) return { path: file, why: 'a network or device path is not read' }
  const size = sizeOf(file)
  if (!size.ok) return { path: file, why: size.why }
  const read = once(file, r)
  if (!read) return { path: file, why: `this call had read ${MAX_FILES} files already` }
  return read.ok ? { path: file, bytes: read.bytes, hash: read.hash } : { path: file, why: read.why }
}

/** The file now, against what was recorded. A size that differs needs no read. */
export function lookAt(ref: { path: string; bytes: number; hash: string }, r: Reads): Look {
  if (NETWORK.test(ref.path)) return 'unlooked'
  const size = sizeOf(ref.path)
  if (!size.ok) return size.why === 'over 2 MB' ? 'changed' : size.why === 'unreadable' ? 'unread' : 'gone'
  if (size.size !== ref.bytes) return 'changed'
  const read = once(ref.path, r)
  if (!read) return 'unlooked'
  if (!read.ok) return read.why === 'missing' ? 'gone' : read.why === 'over 2 MB' ? 'changed' : 'unread'
  return read.hash === ref.hash ? 'same' : 'changed'
}
