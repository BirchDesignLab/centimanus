// The wire on the page. The wire's own command says what is on it (`wire state --page`); this file
// runs that as a child process and keeps the answer. It copies none of the wire's rules and imports
// nothing of it, so a slow or broken read cannot hold the address the hooks post to.
//
// WHEN IT READS. `tick` is called while a page is open. With no hands folder the wire is not in use
// and nothing is started. Else it looks at the size and modified time of the records file and its
// log, and the names in the hands folder: a look that differs from the one taken before the last
// read brings a read, and so does a last read 30 seconds old (a hand going quiet writes nothing the
// look sees). Never two at once, never sooner after a read than ten times what that read took, and
// after one that failed not for 30 seconds.
//
// The child is `process.execPath` with the wire's entry, started with `execFile` (never a shell) and
// a timeout. A read that fails keeps the last good answer and its time; with none, the answer is
// "not known" and why. Nothing here throws.
//
// AN ANSWER from the page goes to `wire answer --page`, the key and the words on standard input and
// in no argument, one at a time, with at most 20 more waiting. This file holds no secret and decides nothing about the key: it
// passes on what the wire said, and only what the wire said. A child that says nothing readable is
// refused in this file's words, since its standard error could hold what it was given. A KEY for an act
// that is not the wire's (go.ts) is checked the same way, by `wire key --page`, in a queue of its own.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT } from './config.ts'
import { envVar } from './env.ts'
import type { KeyCheck, Wire, WireAnswer, WireAnswerInput, WireAnswerResult } from './types.ts'

// What running the wire came to. `error`: the first line it said on standard error.
export type WireRun = { ok: boolean; stdout: string; error: string; timedOut: boolean }
export type WireRunner = (args: string[], input?: string) => Promise<WireRun>

export const WIRE_TIMEOUT_MS = 10_000
export const WIRE_STALE_MS = 30_000
export const WIRE_MAX_OUTPUT = 4 * 1024 * 1024
// Answers that may wait behind the one that is out: each is a child of its own when its turn comes,
// and the developer's waits behind all of them.
export const WIRE_MAX_WAITING = 20
const SHORTEST_KEY = 20
// A read holds off the next for this many times what it took.
const PACE = 10

const WIRE_ENTRY = path.join(ROOT, 'wire', 'src', 'main.ts')
const OVER = "the wire's answer is over 4 MB"

const firstLine = (text: string): string => (text.split(/\r?\n/).find((l) => l.trim()) ?? '').trim().slice(0, 400)
const notRun: WireRun = { ok: false, stdout: '', error: 'the wire could not be started', timedOut: false }

/** Runs the wire's command with these arguments, `input` on its standard input. Never throws. */
export function wireChild(timeoutMs = WIRE_TIMEOUT_MS): WireRunner {
  return (args, input) =>
    new Promise((resolve) => {
      let done = false
      const finish = (r: WireRun): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(r)
      }
      let child: ReturnType<typeof execFile> | null = null
      // The child's own timeout ends it; this one answers even if something holds its pipes open.
      const timer = setTimeout(() => {
        child?.kill()
        finish({ ok: false, stdout: '', error: '', timedOut: true })
      }, timeoutMs + 1000)
      timer.unref()
      try {
        child = execFile(
          process.execPath,
          ['--disable-warning=ExperimentalWarning', WIRE_ENTRY, ...args],
          { cwd: ROOT, timeout: timeoutMs, maxBuffer: WIRE_MAX_OUTPUT, windowsHide: true, encoding: 'utf8' },
          (err, stdout, stderr) => {
            if (!err) return finish({ ok: true, stdout, error: '', timedOut: false })
            const over = (err as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            finish({ ok: false, stdout: over ? '' : stdout, error: over ? OVER : firstLine(stderr), timedOut: !over && (err as { killed?: boolean }).killed === true })
          },
        )
        // A child that ends before it has read its input is its exit's to report.
        child.stdin?.on('error', () => {})
        child.stdin?.end(input ?? '')
      } catch {
        finish(notRun)
      }
    })
}

/** The records file, as the wire's command finds it for this data folder. */
export function recordsFile(data: string, env: Record<string, string | undefined> = process.env): string {
  const named = envVar('CENTIMANUS_RECORDS', env)
  return named ? path.resolve(named) : path.join(data, 'records.db')
}

/**
 * What can be told of the wire without reading it, or null when nothing has joined it. The log's
 * side file is written over from its start, so the modified time is what shows a write, not the size.
 */
export function wireLook(data: string, db: string): string | null {
  let hands: string
  try {
    hands = fs
      .readdirSync(path.join(data, 'wire', 'hands'))
      .filter((n) => n.endsWith('.json'))
      .sort()
      .join(',')
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    hands = '?'
  }
  const of = (file: string): string => {
    try {
      const s = fs.statSync(file)
      return `${s.size}:${s.mtimeMs}`
    } catch {
      return '-'
    }
  }
  return `${of(db)} ${of(`${db}-wal`)} ${hands}`
}

type Read = Omit<Extract<WireAnswer, { known: true }>, 'known' | 'used' | 'at'>

const unused = (at: number): WireAnswer => ({ known: true, used: false, at, hands: [], claims: [], refusals: [], asks: [], answered: [], messages: [], more: { messages: 0, refusals: 0, asks: 0, answered: 0 } })

// What the number is counted from: the answer without its times of day.
const mark = (a: WireAnswer): string => JSON.stringify(a.known ? { ...a, at: 0 } : a, (key, value: unknown) => (key === 'now' || key === 'seen' || key === 'calledAt' ? undefined : value))

const parsed = (text: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(text)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

// With a wire in use, nothing is said of it until a read has ended.
const NOT_READ: WireAnswer = { known: false, reason: 'not read yet' }

// The page's state as the child said it, or why there is none.
function readOf(run: WireRun): { read: Read } | { reason: string } {
  if (run.timedOut) return { reason: 'the wire did not answer in time' }
  if (Buffer.byteLength(run.stdout) > WIRE_MAX_OUTPUT) return { reason: OVER }
  const j = parsed(run.stdout)
  if (!run.ok) return { reason: typeof j?.refused === 'string' ? j.refused.slice(0, 400) : run.error || 'the wire failed' }
  const lists = ['hands', 'claims', 'refusals', 'asks', 'answered', 'messages'] as const
  if (!j || j.ok !== true || !lists.every((k) => Array.isArray(j[k])) || !j.more || typeof j.more !== 'object') return { reason: "the wire's answer could not be read" }
  const { hands, claims, refusals, asks, answered, messages, more } = j as unknown as Read
  return { read: { hands, claims, refusals, asks, answered, messages, more } }
}

/** The three fields of an answer from a body the page posted, or why the body is refused. */
export function answerInput(body: unknown): { input: WireAnswerInput } | { error: string } {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return { error: 'the body is { "key", "ask", "text" }' }
  const { key, ask, text } = body as Record<string, unknown>
  if (typeof key !== 'string' || !key) return { error: '"key" is the pairing key' }
  if (typeof ask !== 'number' || !Number.isSafeInteger(ask) || ask < 1) return { error: '"ask" is the number of the ask' }
  if (typeof text !== 'string' || !text.trim()) return { error: '"text" is your answer' }
  return { input: { key, ask, text } }
}

// What `answer --page` or `key --page` said. Standard error is never passed on. The key is cut out of its words, but
// not one too short to be anybody's key, which would only garble them.
function answeredOf(result: WireRun, key: string, late = 'see whether the ask still waits before you send it again', failed = 'the wire could not answer'): WireAnswerResult {
  const no = (error: string): WireAnswerResult => ({ ok: false, error, key: false })
  if (result.timedOut) return no(`the wire did not answer in time: ${late}`)
  const j = parsed(result.stdout)
  if (result.ok && j?.ok === true) return { ok: true }
  if (j?.ok !== false || typeof j.error !== 'string') return no(failed)
  const error = key.length < SHORTEST_KEY ? j.error : j.error.split(key).join('(the key)')
  return { ok: false, error: error.slice(0, 400), key: j.key === true }
}

export function createWire(o: { data: string; db: string; run?: WireRunner; now?: () => number; onChange?: () => void }): Wire & { key: KeyCheck } {
  const run = o.run ?? wireChild()
  const now = o.now ?? (() => Date.now())
  const where = ['--data', o.data, '--db', o.db]
  let kept = unused(now())
  // Whether `kept` is an answer a child gave, which a failure does not replace.
  let good = false
  let marked = mark(kept)
  let version = 0
  let reading = false
  // An answer landed while a read was out, which may have begun before it.
  let again = false
  let queue: Promise<unknown> = Promise.resolve()
  // Answers in the queue, the one that is out included.
  let queued = 0
  let keys: Promise<unknown> = Promise.resolve()
  let keysQueued = 0
  // The last read: the look taken before it started, when it ended and how long it took.
  let last: { look: string; end: number; took: number; failed: boolean } | null = null

  const keep = (answer: WireAnswer): void => {
    kept = answer
    const next = mark(answer)
    if (next === marked) return
    marked = next
    version += 1
    try {
      o.onChange?.()
    } catch {
      // whoever listens is not this file's to mind
    }
  }

  const due = (look: string): boolean => {
    if (!last) return true
    const at = now()
    if (at < last.end + Math.max(PACE * last.took, last.failed ? WIRE_STALE_MS : 0)) return false
    return look !== last.look || at >= last.end + WIRE_STALE_MS
  }

  // `look` was taken before the child starts, so a write that lands during the read brings one more.
  const read = (look: string): void => {
    reading = true
    const start = now()
    void run(['state', '--page', ...where])
      .catch(() => notRun)
      .then((result) => {
        const end = now()
        const got = readOf(result)
        last = { look, end, took: end - start, failed: 'reason' in got }
        if ('read' in got) {
          good = true
          keep({ known: true, used: true, at: start, ...got.read })
        } else if (!good) keep({ known: false, reason: got.reason })
      })
      .finally(() => {
        reading = false
        if (!again) return
        again = false
        readNow()
      })
  }

  // After a good answer, whatever the pace says.
  const readNow = (): void => {
    if (reading) {
      again = true
      return
    }
    const look = wireLook(o.data, o.db)
    if (look !== null) read(look)
  }

  return {
    version: () => version,
    // Before a read has given an answer, the one kept that says it is known is "nothing has joined",
    // which is only so while there is no hands folder.
    view: () => (!good && kept.known && wireLook(o.data, o.db) !== null ? NOT_READ : kept),
    tick() {
      const look = wireLook(o.data, o.db)
      if (look === null) {
        good = false
        last = null
        keep(unused(now()))
      } else if (!reading && due(look)) read(look)
    },
    // With no wire in use too: a browser can be paired before anything has joined.
    key(key) {
      if (keysQueued > WIRE_MAX_WAITING) return Promise.resolve({ ok: false, error: 'too many keys are being checked: try again in a moment', key: false })
      keysQueued++
      const next = keys
        .then(async () => answeredOf(await run(['key', '--page', '--data', o.data], JSON.stringify({ key })).catch(() => notRun), key, 'nothing was started', 'the wire could not check the key: nothing was started'))
        .finally(() => void keysQueued--)
      keys = next.catch(() => {})
      return next
    },
    answer({ key, ask, text }) {
      if (queued > WIRE_MAX_WAITING) return Promise.resolve({ ok: false, error: 'too many answers are waiting: send it again in a moment', key: false })
      queued++
      const next = queue.then(async (): Promise<WireAnswerResult> => {
        if (wireLook(o.data, o.db) === null) return { ok: false, error: 'the wire is not in use', key: false }
        const result = await run(['answer', '--page', ...where], JSON.stringify({ key, ask, text })).catch(() => notRun)
        const said = answeredOf(result, key)
        if (said.ok) readNow()
        return said
      }).finally(() => void queued--)
      queue = next.catch(() => {})
      return next
    },
  }
}
