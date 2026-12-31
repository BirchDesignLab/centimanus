// A build on the page. The atlas's own commands say what the records keep and where each step of a
// program stands (`atlas programs`, `atlas work`); this file runs them as a child process and keeps
// the answer. It copies none of their rules and imports nothing of them, so a slow or broken read
// cannot hold the address the hooks post to.
//
// WHEN IT READS. Only when a page asks: `work` asks GitHub through gh, which takes seconds and counts
// against a limit. One read at a time for the list and for each program, and a second ask joins it.
// An answer is kept 60 seconds from the end of its read, one that did not work too, and `fresh` reads
// again no sooner than 5 seconds after that end. At most two children run at once, at most 8 reads
// wait for a turn, and past that an ask is answered without one. At most 100 answers are kept.
// `anew` is for a start (go.ts): it never takes what is kept, nor a read that began before it was asked.
// `forget`: something was started or recorded, so what is kept is read again when a page next asks.
//
// The child is `process.execPath` with the atlas's entry, started with `execFile` (never a shell), a
// timeout and a bound on what it may print, and told this server's data folder. A read that fails
// keeps the last good answer beside why; with none, the answer is "not known" and why. Nothing here
// throws.

import { execFile } from 'node:child_process'
import path from 'node:path'
import { ROOT } from './config.ts'
import type { Work, WorkFailed, WorkProgramAnswer, WorkProgramsAnswer } from './types.ts'

// What running the atlas came to. `error`: what it said on standard error, as one line.
export type AtlasRun = { ok: boolean; stdout: string; error: string; timedOut: boolean }
export type AtlasRunner = (args: string[]) => Promise<AtlasRun>

// Longer than the atlas gives gh for all its questions together (75 s from the first: GH_TOGETHER_MS,
// conductor/src/facts.ts), so that a slow GitHub is the atlas's to say, beside all else that it read.
export const WORK_TIMEOUT_MS = 90_000
export const WORK_KEPT_MS = 60_000
export const WORK_FRESH_MS = 5_000
export const WORK_MAX_OUTPUT = 4 * 1024 * 1024
export const WORK_MAX_CHILDREN = 2
export const WORK_MAX_WAITING = 8
export const WORK_MAX_KEPT = 100
export const WORK_MAX_NAME = 200

const ATLAS_ENTRY = path.join(ROOT, 'atlas', 'src', 'main.ts')
const OVER = "the atlas's answer is over 4 MB"
const UNREAD = "the atlas's answer could not be read"
const notRun: AtlasRun = { ok: false, stdout: '', error: 'the atlas could not be started', timedOut: false }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 400)

/**
 * A project's or a program's name as a page may give it, or null. It goes to a child process as an
 * argument: never one a command could take for an option, and no control characters.
 */
export function workName(value: unknown): string | null {
  // eslint-disable-next-line no-control-regex
  const odd = /[\u0000-\u001f\u007f-\u009f]/
  return typeof value === 'string' && value !== '' && value.length <= WORK_MAX_NAME && !value.startsWith('-') && !odd.test(value) ? value : null
}

/** Runs the atlas's command with these arguments, on this data folder. Never throws. */
export function atlasChild(data: string, timeoutMs = WORK_TIMEOUT_MS): AtlasRunner {
  return (args) =>
    new Promise((resolve) => {
      let done = false
      const finish = (r: AtlasRun): void => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(r)
      }
      let child: ReturnType<typeof execFile> | null = null
      // The child's own timeout ends it; this one answers even if something it started holds its pipes open.
      const timer = setTimeout(() => {
        child?.kill()
        finish({ ok: false, stdout: '', error: '', timedOut: true })
      }, timeoutMs + 1000)
      timer.unref()
      try {
        child = execFile(
          process.execPath,
          ['--disable-warning=ExperimentalWarning', ATLAS_ENTRY, ...args],
          { cwd: ROOT, env: { ...process.env, CENTIMANUS_DATA: data }, timeout: timeoutMs, maxBuffer: WORK_MAX_OUTPUT, windowsHide: true, encoding: 'utf8' },
          (err, stdout, stderr) => {
            if (!err) return finish({ ok: true, stdout, error: '', timedOut: false })
            const over = (err as { code?: unknown }).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            finish({ ok: false, stdout: '', error: over ? OVER : oneLine(stderr), timedOut: !over && (err as { killed?: boolean }).killed === true })
          },
        )
      } catch {
        finish(notRun)
      }
    })
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v)

// What the child printed as what was asked for, or why it is not that. `shape` gives the part of an
// answer that is passed on, or null.
function readOf<V>(run: AtlasRun, shape: (j: Json) => V | null): { value: V } | { reason: string } {
  if (run.timedOut) return { reason: 'the atlas did not answer in time' }
  if (Buffer.byteLength(run.stdout) > WORK_MAX_OUTPUT) return { reason: OVER }
  if (!run.ok) return { reason: run.error || 'the atlas failed' }
  try {
    const j: unknown = JSON.parse(run.stdout)
    const value = isObject(j) ? shape(j) : null
    return value === null ? { reason: UNREAD } : { value }
  } catch {
    return { reason: UNREAD }
  }
}

type Listed = Pick<Extract<WorkProgramsAnswer, { known: true }>, 'programs'>
type Viewed = Pick<Extract<WorkProgramAnswer, { known: true }>, 'view'>

const listedOf = (j: Json): Listed | null => (Array.isArray(j.programs) && j.programs.every(isObject) ? { programs: j.programs as unknown as Listed['programs'] } : null)

function viewedOf(j: Json): Viewed | null {
  const lists = [j.steps, j.sources, j.problems]
  const waiting = j.waiting
  if (typeof j.project !== 'string' || typeof j.program !== 'string' || !lists.every(Array.isArray)) return null
  if (!isObject(waiting) || !Array.isArray(waiting.items) || !Array.isArray(waiting.unsure)) return null
  return { view: j as unknown as Viewed['view'] }
}

type Answer<V> = ({ known: true; at: number; failed: WorkFailed | null } & V) | { known: false; at: number; reason: string }

type Entry<V> = {
  // The last answer given, and when its read ended.
  answer: Answer<V> | null
  ended: number
  good: { at: number; value: V } | null
  // The read that is out or waits for its turn. `old`: it may have begun before what is asked for now.
  out: Promise<Answer<V>> | null
  old: boolean
}

export function createWork(o: { data: string; db: string; run?: AtlasRunner; now?: () => number }): Work & { anew(project: string, name: string): Promise<WorkProgramAnswer>; forget(): void } {
  const run = o.run ?? atlasChild(o.data)
  const now = o.now ?? (() => Date.now())

  let running = 0
  const turns: (() => void)[] = []
  // A turn to start a child, or null when too many wait for one already.
  const turn = (): Promise<void> | null => {
    if (running < WORK_MAX_CHILDREN) {
      running++
      return Promise.resolve()
    }
    return turns.length >= WORK_MAX_WAITING ? null : new Promise((resolve) => turns.push(resolve))
  }
  // It passes to the next that waits, or is given back.
  const end = (): void => {
    const next = turns.shift()
    if (next) next()
    else running--
  }

  // What is kept of the list and of each program, the one read longest ago first.
  const entries = new Map<string, Entry<object>>()
  const keep = (key: string, entry: Entry<object>): void => {
    entries.delete(key)
    entries.set(key, entry)
    for (const [k, e] of entries) {
      if (entries.size <= WORK_MAX_KEPT) break
      if (e.out === null) entries.delete(k)
    }
  }

  const failedOf = <V>(e: Entry<V> | undefined, at: number, reason: string): Answer<V> => (e?.good ? { known: true, at: e.good.at, ...e.good.value, failed: { at, reason } } : { known: false, at, reason })

  function read<V extends object>(key: string, args: string[], shape: (j: Json) => V | null, fresh: boolean): Promise<Answer<V>> {
    const e = (entries.get(key) as Entry<V> | undefined) ?? { answer: null, ended: 0, good: null, out: null, old: false }
    if (e.out) return e.old ? e.out.then(() => read(key, args, shape, fresh)) : e.out
    if (e.answer && now() < e.ended + (fresh ? WORK_FRESH_MS : WORK_KEPT_MS)) return Promise.resolve(e.answer)
    const mine = turn()
    // Said to this ask alone and not kept: the next one may find room.
    if (!mine) return Promise.resolve(failedOf(e, now(), 'too many reads are waiting: ask again in a moment'))
    keep(key, e as Entry<object>)
    const out = mine.then(async (): Promise<Answer<V>> => {
      const at = now()
      try {
        const got = readOf(await run(args).catch(() => notRun), shape)
        if ('value' in got) e.good = { at, value: got.value }
        e.answer = 'value' in got ? { known: true, at, ...got.value, failed: null } : failedOf(e, at, got.reason)
        e.ended = e.old ? -Infinity : now()
        keep(key, e as Entry<object>)
        return e.answer
      } finally {
        e.out = null
        e.old = false
        end()
      }
    })
    e.out = out
    return out
  }

  const age = (e: Entry<object> | undefined): void => {
    if (!e) return
    e.ended = -Infinity
    e.old = e.out !== null
  }
  const keyOf = (project: string, name: string): string => JSON.stringify([project, name])
  const program = (project: string, name: string, fresh: boolean): Promise<WorkProgramAnswer> => read(keyOf(project, name), ['work', name, '--project', project, '--db', o.db, '--json'], viewedOf, fresh)

  return {
    programs: () => read('', ['programs', '--db', o.db, '--json'], listedOf, false),
    program,
    anew(project, name) {
      age(entries.get(keyOf(project, name)))
      return program(project, name, true)
    },
    forget: () => entries.forEach(age),
  }
}
