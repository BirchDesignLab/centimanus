// What somebody who answers has to be. The offline script is one; the Codex adapter comes after it.
//
// A provider says things through `Tell` and never writes, numbers a turn, or decides that a late event
// counts. All of that is in `talk.ts`, so the rules are the same whoever answers.

import type { Op } from '../../atlas/src/canvas/events.ts'
import type { End, Note, ProviderName, Thread } from './lines.ts'

export type Ask = {
  /** Ours, and in no other attempt: the provider is given it as the name of the message. */
  name: string
  subject: string
  /** The words as typed, for the script to read. */
  text: string
  /** The whole of what is shared for this message. */
  shared: string
  /** The thread to go on with, or null to start one. `last` is the last turn of it that was kept, or null when none was. */
  thread: (Thread & { last: string | null }) | null
  /** The name of every earlier attempt that was given to the thread and never known to be taken. */
  unsure: string[]
  /** The typed messages before this one that this thread answered whole. */
  before: string[]
}

export type Said = { type: 'say'; text: string } | { type: 'propose'; ops: Op[] }
export type Taken = { ok: true } | { ok: false; why: string }

export type Tell = {
  /** One event of the answer, numbered from 1 with no gap. It may come twice or out of order. A refused one did not use its number. */
  event(seq: number, said: unknown): Taken
  thread(how: 'new' | 'resumed', thread: Thread, by: { model: string; effort: string; version: string }): void
  /** The provider has the message, as its own turn `id`. */
  taken(id: string): void
  note(what: Note, words: string): void
  /** The end. `last` is the number of the last event. Only the first end counts. */
  ended(end: Extract<End, { how: 'failed' | 'broken off' }> | { how: 'done'; last: number } | { how: 'cancelled' }): void
}

export type Run = {
  /** Asks for a stop. The provider says `ended` when it has stopped. */
  cancel(): void
  /** Nothing is listened to any more: end whatever is at work. */
  abandon(): void
}

export type Provider = {
  name: ProviderName
  /** Whether a message could be sent now, as far as is known without asking anybody. */
  ready(): { ready: true } | { ready: false; why: string }
  send(ask: Ask, tell: Tell): Run
  /** Ends everything at work. */
  close(): Promise<void>
  /** Only the offline script has this: hold it, let it go, or tell it to go wrong. */
  direct?(asked: Record<string, unknown>): Taken
}
