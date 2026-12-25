// What somebody who answers has to be, and what it says of itself. The page draws from that alone, and
// `settings.ts` has the list of them, so another one needs an adapter and an entry there.
//
// A provider says things through `Tell` and never writes, numbers a turn, or decides that a late event
// counts. All of that is in `talk.ts`, so the rules are the same whoever answers.

import type { Op } from '../../atlas/src/canvas/events.ts'
import type { End, Note, ProviderId, Thread } from './lines.ts'

export type Ask = {
  /** Ours, and in no other attempt: the provider is given it as the name of the message. */
  name: string
  subject: string
  /** The words as typed, for the script to read. */
  text: string
  /** The whole of what is shared for this message. */
  shared: string
  /** The thread to go on with, or null to start one. `last` is the last turn of it that was kept, or null when none was. */
  thread: (Thread & { last: string | null; account?: string }) | null
  /** The person said to go on with that thread though nobody can tell whose account it is on. Not where it is known to be another's. */
  goOn: boolean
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
  /** `account` is what the provider says of the sign-in it is on, with a hash for each id (`signInOf` in `scope.ts`), where it says anything. */
  thread(how: 'new' | 'resumed', thread: Thread, by: { model: string; effort: string; version: string; account?: string }): void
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

/** What it can. What is not said is a no. */
export type Can = {
  /** Change the design. One that cannot gives text, and a proposal of it is refused. */
  propose: boolean
  /** Stop an answer when it is asked to. */
  stop: boolean
  /** Go on with its thread, so that it knows the turns it answered. One that cannot has seen none of them. */
  resume: boolean
  /**
   * See by itself, before it goes on with a thread whose line says enough of the sign-in, that this one is there
   * still. A model that cannot is gone on with after a start only when the person says so, and so is a thread of
   * which too little is known.
   */
  account: boolean
}
export type About = {
  id: ProviderId
  /** As a person reads it. */
  name: string
  kind: 'script' | 'model'
  /** Where the text goes, in a word or two. */
  at: string
  /** The model that is asked for, or null. */
  model: string | null
  /** Who gets the text and where it stays, in the adapter's own sentences. */
  goes: string
  can: Partial<Can>
  /**
   * What sets apart the places that its text can go to and its threads can be in, where `at` does not say it: a
   * string with nothing secret in it. It is only compared, and never shown or given out as it is (`scope.ts`).
   */
  scope?: string
}

export type Provider = About & {
  /** Whether a message could be sent now, as far as is known without asking anybody. It is free. */
  ready(): { ready: true } | { ready: false; why: string }
  send(ask: Ask, tell: Tell): Run
  /** Ends everything at work. */
  close(): Promise<void>
  /** Only the offline script has this: hold it, let it go, or tell it to go wrong. */
  direct?(asked: Record<string, unknown>): Taken
}
