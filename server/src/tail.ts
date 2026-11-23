// Follows JSONL files as they grow, a bounded step at a time, and hands each finished line to
// folds. Read only: any failure is "nothing known", never an error.
//
// Per path it keeps the size and modified time last seen, how far it has read, a half-written last
// line, and the file's first bytes. A file whose size and modified time are unchanged is not
// opened. A file that grew is read from where the last read ended. A file that shrank, or whose
// first bytes no longer match, was replaced: it is read again from the start and what was folded
// from it is thrown away.

import fs from 'node:fs'

// A fold over the lines of one file: a state to start from, a line at a time into it, and what it
// comes to. A line is handed over once, whole, without its newline; blank lines may be handed too.
export interface Fold<S, R> {
  start(): S
  line(state: S, line: string): void
  result(state: S): R
}

// What is known of one file under one fold. `value` is what has been folded so far: null before
// the first read, and when the file is missing or cannot be read. `settled` is true once the file
// has been read to its end since it was last started over, or was found missing or unreadable.
export interface Answer<R> {
  value: R | null
  settled: boolean
}

export interface Step {
  // There is more to read now.
  more: boolean
  // What some fold holds changed: lines were folded, the file was started over, or it went.
  changed: boolean
}

export interface Tail {
  // Start following a path with a fold. A fold that joins a file already read starts the file over,
  // so it is given every line. True when the path needs a read: new, or started over.
  follow<S, R>(path: string, fold: Fold<S, R>): boolean
  // One step on a path: a look at its size, and a read of at most STEP_BYTES. Never throws.
  step(path: string): Step
  answer<S, R>(path: string, fold: Fold<S, R>): Answer<R>
  // For tests and probes: how many times a file was opened, and how many bytes were read past
  // the first-bytes check.
  reads(): number
  bytes(): number
}

export const STEP_BYTES = 1024 * 1024
// How much of the start of a file is kept to tell that it was replaced.
export const HEAD_BYTES = 256

const NEWLINE = 0x0a

// The fold's state and, once asked for, what it came to at that version.
interface Folding {
  state: unknown
  result: unknown
  at: number
}

interface Followed {
  size: number
  mtimeMs: number
  offset: number
  carry: Buffer[]
  head: Buffer
  known: boolean
  settled: boolean
  version: number
  // Keyed by the fold itself, so one read feeds every fold that follows the file.
  folds: Map<Fold<unknown, unknown>, Folding>
}

const NOTHING: Step = { more: false, changed: false }

export function createTail(): Tail {
  const files = new Map<string, Followed>()
  let opened = 0
  let read = 0

  const startOver = (f: Followed): void => {
    f.offset = 0
    f.carry = []
    f.head = Buffer.alloc(0)
    f.settled = false
    f.version += 1
    for (const [fold, folding] of f.folds) {
      folding.state = fold.start()
      folding.at = -1
    }
  }

  // Missing or unreadable: nothing known, and the next look starts from the beginning.
  const gone = (f: Followed): Step => {
    const changed = f.known || !f.settled
    startOver(f)
    f.known = false
    f.settled = true
    f.size = -1
    f.mtimeMs = -1
    return { more: false, changed }
  }

  const feed = (f: Followed, bytes: Buffer): boolean => {
    const end = bytes.lastIndexOf(NEWLINE)
    if (end < 0) {
      if (bytes.length > 0) f.carry.push(bytes)
      return false
    }
    const whole = Buffer.concat([...f.carry, bytes.subarray(0, end)])
    f.carry = end + 1 < bytes.length ? [Buffer.from(bytes.subarray(end + 1))] : []
    for (const line of whole.toString('utf8').split('\n')) {
      for (const [fold, folding] of f.folds) {
        try {
          fold.line(folding.state, line)
        } catch {
          // A fold that cannot take a line skips it.
        }
      }
    }
    return true
  }

  const readAt = (fd: number, length: number, position: number): Buffer => {
    const buf = Buffer.alloc(length)
    let got = 0
    while (got < length) {
      const n = fs.readSync(fd, buf, got, length - got, position + got)
      if (n === 0) break
      got += n
    }
    return got === length ? buf : buf.subarray(0, got)
  }

  function step(path: string): Step {
    const f = files.get(path)
    if (!f) return NOTHING
    let fd: number | null = null
    try {
      const stat = fs.statSync(path, { throwIfNoEntry: false })
      if (!stat || !stat.isFile()) return gone(f)
      if (f.known && stat.size === f.size && stat.mtimeMs === f.mtimeMs && f.offset >= stat.size) {
        if (f.settled) return NOTHING
        f.settled = true
        f.version += 1
        return { more: false, changed: true }
      }
      let changed = false
      if (f.known && (stat.size < f.size || stat.size < f.offset)) {
        startOver(f)
        changed = true
      }
      fd = fs.openSync(path, 'r')
      opened += 1
      if (f.head.length > 0 && !readAt(fd, f.head.length, 0).equals(f.head)) {
        startOver(f)
        changed = true
      }
      const length = Math.min(STEP_BYTES, Math.max(0, stat.size - f.offset))
      const bytes = length > 0 ? readAt(fd, length, f.offset) : Buffer.alloc(0)
      read += bytes.length
      f.offset += bytes.length
      if (f.head.length < HEAD_BYTES && f.offset > f.head.length) f.head = readAt(fd, Math.min(HEAD_BYTES, f.offset), 0)
      if (feed(f, bytes)) changed = true
      const wasKnown = f.known
      f.known = true
      f.size = stat.size
      f.mtimeMs = stat.mtimeMs
      const more = f.offset < stat.size
      if (!more && !f.settled) {
        f.settled = true
        changed = true
      }
      if (!wasKnown) changed = true
      if (changed) f.version += 1
      return { more, changed }
    } catch {
      return gone(f)
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd)
        } catch {
          // Nothing to do: the read is over either way.
        }
      }
    }
  }

  return {
    follow<S, R>(path: string, fold: Fold<S, R>): boolean {
      const loose = fold as Fold<unknown, unknown>
      let f = files.get(path)
      if (!f) {
        f = { size: -1, mtimeMs: -1, offset: 0, carry: [], head: Buffer.alloc(0), known: false, settled: false, version: 0, folds: new Map() }
        files.set(path, f)
        f.folds.set(loose, { state: fold.start(), result: null, at: -1 })
        return true
      }
      if (f.folds.has(loose)) return false
      f.folds.set(loose, { state: fold.start(), result: null, at: -1 })
      startOver(f)
      return true
    },
    step,
    answer<S, R>(path: string, fold: Fold<S, R>): Answer<R> {
      const f = files.get(path)
      const folding = f?.folds.get(fold as Fold<unknown, unknown>)
      if (!f || !folding) return { value: null, settled: false }
      if (!f.known) return { value: null, settled: f.settled }
      if (folding.at !== f.version) {
        try {
          folding.result = fold.result(folding.state as S)
        } catch {
          folding.result = null
        }
        folding.at = f.version
      }
      return { value: folding.result as R | null, settled: f.settled }
    },
    reads: () => opened,
    bytes: () => read,
  }
}
