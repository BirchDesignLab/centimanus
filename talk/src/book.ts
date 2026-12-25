// One conversation on the disk and in hand. The file is only ever added to, and a line is on the disk
// before anybody is told of it. A write that fails closes the book: what is in the file is then not
// known, and it is read again when the process next starts.

import fs from 'node:fs'
import path from 'node:path'
import { Damaged, readLines, nothing, take } from './lines.ts'
import type { Body, Line, ProviderId, State } from './lines.ts'

export type Reader = { line(text: string): void; gone(why: string): void }

export type Book = {
  state: State
  /** Every line as it is in the file, without its end, or null for one that was cut short. */
  lines: (string | null)[]
  /** The size of the file, in bytes. */
  size: number
  closed: string | null
  readers: Set<Reader>
  file: string
  now: () => number
}

const fileOf = (dir: string, conversation: string): string => path.join(dir, conversation, 'journal.jsonl')

// What a person waits on, or pays for, is on the disk itself and not only on its way there.
const FLUSHED: readonly Body['kind'][] = ['conversation', 'message', 'retry', 'thread', 'taken', 'ended', 'new thread']

// Nothing more is written, and what was kept can still be read.
const close = (b: Book, e: unknown): string =>
  b.closed = `This conversation could not be written to the disk (${(e as NodeJS.ErrnoException).code ?? 'no reason given'}). Nothing more is taken until the inbox is started again.`

/** Adds one line of `provider`. Throws when it does not go with those before it, and then nothing is written. */
export function write(b: Book, provider: ProviderId, body: Body): Line {
  if (b.closed) throw new Error(b.closed)
  const line = { line: b.state.lines + 1, at: b.now(), provider, ...body } as Line
  const text = JSON.stringify(line)
  take(b.state, JSON.parse(text))
  try {
    fs.appendFileSync(b.file, `${text}\n`, { flush: FLUSHED.includes(body.kind) })
  } catch (e) {
    const why = close(b, e)
    for (const r of [...b.readers]) r.gone(why)
    throw new Error(why)
  }
  b.lines.push(text)
  b.size += Buffer.byteLength(text) + 1
  for (const r of [...b.readers]) r.line(text)
  return line
}

/** A new conversation. The folder is its own: an id that is there already is refused by the file system. */
export function begin(dir: string, now: () => number, provider: ProviderId, head: Extract<Body, { kind: 'conversation' }>): Book {
  const file = fileOf(dir, head.conversation)
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.dirname(file))
  const b: Book = { state: nothing(), lines: [], size: 0, closed: null, readers: new Set(), file, now }
  write(b, provider, head)
  return b
}

/** A conversation as it was kept, or null when there is none. It comes closed when it cannot be written to. Throws `Damaged` with the reason when it cannot be trusted. `conversation` was checked. */
export function open(dir: string, now: () => number, conversation: string): Book | null {
  const file = fileOf(dir, conversation)
  let raw: Buffer
  try {
    raw = fs.readFileSync(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Damaged('its file cannot be read')
  }
  const read = readLines(raw)
  if (read.state.conversation !== conversation) throw new Damaged('it is in the folder of another')
  const b: Book = { state: read.state, lines: read.lines, size: raw.length, closed: null, readers: new Set(), file, now }
  try {
    if (read.open) {
      fs.appendFileSync(file, '\n')
      b.size++
    }
    if (read.cut) write(b, b.state.provider, { kind: 'cut', of: b.state.lines, ...(read.cut < b.state.lines ? { from: read.cut } : {}) })
  } catch (e) {
    if (!b.closed) close(b, e)
  }
  return b
}
