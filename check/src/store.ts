// The store folder of a worktree and who may write in it. The journal is written only by a `Book`, which
// is only there while `lock` is held. An id has a hold of its own, `jobs/<key>/`, for as long as its
// process lives, so whether that is there is asked of the system and never of a pid.

import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Refused } from '../../compare/src/git.ts'
import { holderOf, named, takeLock } from '../../compare/src/lock.ts'
import type { Lock } from '../../compare/src/lock.ts'
import { gitFolders, inside, realPath, worktreeKey } from '../../compare/src/where.ts'
import { childOf, duringOf, parse } from './journal.ts'
import type { Entry, Interrupted, Journal, Line, Torn } from './journal.ts'

/** Something is not done, with the word the interface has for why. */
export class Refusal extends Error {
  readonly code: string
  constructor(code: string, why: string) {
    super(why)
    this.code = code
  }
}
/** The developer stopped it, or the time for it is over. */
export class Ended extends Error {}

export type Say = (line: string) => void
/** `closed`: the folders that are only read, the worktree first. `dir`: the store's, there or not. */
export type Place = { root: string; key: string; dir: string; closed: string[] }

/** The worktree a command is for: the folder given, or the nearest one at or above the current with a `.git`. */
export function rootOf(cwd: string, given: string | undefined): string {
  if (given !== undefined) {
    const root = realPath(path.resolve(cwd, given))
    if (gitFolders(root)) return root
    throw new Refusal('not-a-worktree', `${root} is not the top of a git worktree: it has no .git`)
  }
  for (let at = realPath(cwd); ; at = path.dirname(at)) {
    if (gitFolders(at)) return at
    if (path.dirname(at) === at) throw new Refusal('not-a-worktree', `no folder at or above ${cwd} is a git worktree: name one with --root`)
  }
}

export function placeOf(root: string, dataGiven: string): Place {
  const data = realPath(dataGiven)
  const folders = gitFolders(root)
  const closed = [root, ...(folders ? [realPath(folders.own), realPath(folders.common)] : [])]
  const within = closed.find((folder) => inside(folder, data))
  if (within !== undefined) throw new Refusal('data-inside', `the data folder ${data} is inside ${within}, which is only read. Set CENTIMANUS_DATA to a folder outside it`)
  const key = worktreeKey(root)
  return { root, key, dir: path.join(data, 'check-1', key), closed }
}

const journalFile = (dir: string): string => path.join(dir, 'journal.jsonl')

function bytesOf(dir: string): Buffer {
  try {
    return fs.readFileSync(journalFile(dir))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return Buffer.alloc(0)
    throw e
  }
}

export const readJournal = (dir: string): Journal => parse(bytesOf(dir))
export const now = (): string => new Date().toISOString()

export const interruption = (e: Entry): Interrupted => ({ v: 1, kind: 'interrupted', id: e.id, during: duringOf(e), child: childOf(e), at: now() })

const textOf = (lines: Line[]): string => lines.map((l) => `${JSON.stringify(l)}\n`).join('')

/** The journal, to be written. Whoever has one holds `lock`. */
export class Book {
  journal: Journal
  readonly dir: string

  constructor(dir: string) {
    this.dir = dir
    this.journal = readJournal(dir)
    const { half, damage } = this.journal
    if (!half || damage !== null) return
    // Half a line stays as it is, on a line of its own that the next one speaks of. What it was to say is
    // not known, so every id that had no end there is interrupted, whoever is at work on it.
    const torn: Torn = { v: 1, kind: 'torn', ...half, at: now() }
    const open = parse(Buffer.concat([bytesOf(dir), Buffer.from(`\n${textOf([torn])}`)]))
    this.#write(`\n${textOf([torn, ...[...open.ids.values()].filter((e) => !e.over).map(interruption)])}`)
  }

  #write(text: string): void {
    fs.appendFileSync(journalFile(this.dir), text, { flush: true })
    this.journal = readJournal(this.dir)
  }

  /** Adds lines, down to the disk before it returns. Lines that would not go with those before them are never written. */
  add(...lines: Line[]): void {
    const text = textOf(lines)
    const before = this.journal
    const after = parse(Buffer.concat([bytesOf(this.dir), Buffer.from(text)]))
    const wrong = before.damage ?? after.damage ?? [...after.ids].find(([id, e]) => e.damage !== null && (before.ids.get(id)?.damage ?? null) === null)?.[1].damage ?? null
    if (wrong !== null) throw new Error(`nothing was written: ${wrong}`)
    this.#write(text)
  }
}

const TROUBLE = 'cannot take the lock'
const AGAIN_MS = 50

/** Takes a lock of a folder, or null: another process has it. */
export function tryHold(dir: string, name: Lock, command: string): (() => void) | null {
  try {
    return takeLock(dir, command, () => {}, name)
  } catch (e) {
    // Trouble with its file is no word on who has it.
    if (e instanceof Refused && !e.message.startsWith(TROUBLE)) return null
    throw e
  }
}

/** Takes a lock of the store, and asks again until this time while another has it. It says once whom it waits for. */
export async function awaitHold(dir: string, name: Lock, command: string, until: number, say: Say, stop?: AbortSignal): Promise<() => void> {
  for (let said = false; ; ) {
    if (stop?.aborted) throw new Ended('stopped')
    const release = tryHold(dir, name, command)
    if (release) return release
    const holder = holderOf(dir, name)
    if (Date.now() >= until) throw new Ended(`${name === 'lock' ? 'the store' : 'the place where checks run'} was held${holder ? ` by ${named(holder)}` : ''} until the time was over`)
    if (holder && !said) {
      say(`waiting for ${named(holder)}, which has ${name === 'lock' ? 'the store' : 'the one check that runs at a time'}`)
      said = true
    }
    await sleep(AGAIN_MS)
  }
}

/** Runs a job with `lock` held and the journal open to be written. */
export async function underLock<T>(dir: string, command: string, until: number, say: Say, job: (book: Book) => T | Promise<T>, stop?: AbortSignal): Promise<T> {
  const release = await awaitHold(dir, 'lock', command, until, say, stop)
  try {
    return await job(new Book(dir))
  } finally {
    release()
  }
}

const jobOf = (dir: string, key: string): string => path.join(dir, 'jobs', key)

/** Takes the hold of an id, or null: a process has it. */
export function holdId(dir: string, key: string, command: string): (() => void) | null {
  fs.mkdirSync(jobOf(dir, key), { recursive: true })
  return tryHold(jobOf(dir, key), 'running', command)
}

/** Whether the process of an id is there, by a look that writes nothing. */
export const isAlive = (dir: string, key: string): boolean => holderOf(jobOf(dir, key), 'running') !== null

/** Writes the end of every id that has none and whose process is gone, or that a lost line has ended. */
export function recover(book: Book, but?: string): void {
  for (const e of [...book.journal.ids.values()]) {
    if (e.over || e.key === but) continue
    const release = holdId(book.dir, e.key, 'recover')
    if (!release && !e.lost) continue
    try {
      book.add(interruption(e))
    } finally {
      release?.()
    }
  }
}
