// One queue for every transcript the server reads, for cost and for runs.
//
// A request never reads. It asks, and is answered at once from what the queue has already folded:
// null before a first read. The queue works one bounded step at a time and yields to the event
// loop between steps, so a hook post that arrives mid-read is answered before the next step.
// When a read changes an answer the queue says so, and the app tells open pages.
//
// A path is kept up to date while something asked for it in the last KEEP_MS, re-checked every
// RECHECK_MS. Nothing is watched that nobody is looking at.

import fs from 'node:fs'
import { createTail } from './tail.ts'
import type { Answer, Fold } from './tail.ts'

export type { Answer, Fold } from './tail.ts'

export const RECHECK_MS = 5000
export const KEEP_MS = 30_000

export interface ReadsOptions {
  now?: () => number
  // How often asked-for paths are re-checked. 0 turns the timer off; recheck() still works.
  recheckMs?: number
}

export interface Reads {
  // What has been folded from a file so far. Asks for it; never reads.
  file<S, R>(path: string, fold: Fold<S, R>): Answer<R>
  // A folder's names, sorted: null before a first listing, and when it is missing or not a folder.
  folder(path: string): Answer<string[]>
  // Called when a read changed an answer. Returns a way to stop.
  onChange(listener: () => void): () => void
  // Queue every path asked for in the last KEEP_MS. The timer calls this.
  recheck(): void
  // Nothing queued.
  idle(): boolean
  // Resolves when the queue is empty.
  drain(): Promise<void>
  // For tests and probes: transcripts opened, bytes read from them, folders listed.
  reads(): number
  bytes(): number
  listings(): number
  close(): void
}

interface Listing {
  names: string[] | null
  settled: boolean
}

type Job = { kind: 'file'; path: string } | { kind: 'folder'; path: string }

const same = (a: string[] | null, b: string[] | null): boolean => (a === null || b === null ? a === b : a.length === b.length && a.every((n, i) => n === b[i]))

export function createReads(o: ReadsOptions = {}): Reads {
  const now = o.now ?? (() => Date.now())
  const recheckMs = o.recheckMs ?? RECHECK_MS
  const tail = createTail()
  const folders = new Map<string, Listing>()
  // Last asked for, by job key. A key not here is not re-checked.
  const asked = new Map<string, number>()
  const queue: Job[] = []
  const queued = new Set<string>()
  const listeners = new Set<() => void>()
  let waiting: Array<() => void> = []
  let scheduled = false
  let listed = 0
  let timer: NodeJS.Timeout | null = null
  let closed = false

  const keyOf = (job: Job): string => `${job.kind}\0${job.path}`

  const tell = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch {
        // A listener's trouble is its own.
      }
    }
  }

  const settle = (): void => {
    const done = waiting
    waiting = []
    for (const resolve of done) resolve()
  }

  const schedule = (): void => {
    if (scheduled || closed || queue.length === 0) return
    scheduled = true
    setImmediate(pump)
  }

  const enqueue = (job: Job): void => {
    const key = keyOf(job)
    if (queued.has(key)) return
    queued.add(key)
    queue.push(job)
    schedule()
  }

  const list = (path: string): boolean => {
    const was = folders.get(path)
    let names: string[] | null
    try {
      names = fs.readdirSync(path).sort()
    } catch {
      names = null
    }
    listed += 1
    folders.set(path, { names, settled: true })
    return !was || !was.settled || !same(was.names, names)
  }

  // One step of the job at the front. A file with more to read goes to the back, so files share.
  function pump(): void {
    scheduled = false
    const job = queue.shift()
    if (job) {
      let changed = false
      let more = false
      try {
        if (job.kind === 'file') {
          const s = tail.step(job.path)
          changed = s.changed
          more = s.more
        } else {
          changed = list(job.path)
        }
      } catch {
        // Neither throws; nothing to do if one did.
      }
      if (more && !closed) queue.push(job)
      else queued.delete(keyOf(job))
      if (changed) tell()
    }
    if (queue.length === 0 || closed) settle()
    else schedule()
  }

  const ask = (job: Job, fresh: boolean): void => {
    asked.set(keyOf(job), now())
    if (fresh) enqueue(job)
    if (!timer && recheckMs > 0 && !closed) {
      timer = setInterval(recheck, recheckMs)
      timer.unref()
    }
  }

  function recheck(): void {
    const at = now()
    for (const [key, when] of asked) {
      if (at - when > KEEP_MS) {
        asked.delete(key)
        continue
      }
      const cut = key.indexOf('\0')
      const kind = key.slice(0, cut) === 'file' ? 'file' : 'folder'
      enqueue({ kind, path: key.slice(cut + 1) })
    }
  }

  return {
    file<S, R>(path: string, fold: Fold<S, R>): Answer<R> {
      try {
        ask({ kind: 'file', path }, tail.follow(path, fold))
        return tail.answer(path, fold)
      } catch {
        return { value: null, settled: false }
      }
    },
    folder(path: string): Answer<string[]> {
      const known = folders.get(path)
      ask({ kind: 'folder', path }, !known)
      if (!known) folders.set(path, { names: null, settled: false })
      return { value: known?.names ?? null, settled: known?.settled ?? false }
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    recheck,
    idle: () => queue.length === 0,
    drain: () => (queue.length === 0 ? Promise.resolve() : new Promise<void>((resolve) => waiting.push(resolve))),
    reads: () => tail.reads(),
    bytes: () => tail.bytes(),
    listings: () => listed,
    close() {
      closed = true
      if (timer) clearInterval(timer)
      timer = null
      queue.length = 0
      queued.clear()
      settle()
    },
  }
}

// The server's one queue.
export const transcripts: Reads = createReads()
