// The conversations of one data folder: what a page may ask, one answer at a time for each, and what
// of an answer is let in. It knows nothing of who answers (`provider.ts`) or of the page (`main.ts`).
//
// WHAT IS LET IN. An event is held to the contract, to the attempt under way and to its number. One
// told twice counts once. One that comes too early waits for those before it. Once the person has
// asked for a stop, or the attempt has ended, nothing more is let in. Every line is written before it
// is told, and `take` in `lines.ts` has the last word on it.

import crypto from 'node:crypto'
import { readEvent } from '../../atlas/src/canvas/events.ts'
import type { CanvasEvent } from '../../atlas/src/canvas/events.ts'
import { begin, open, write } from './book.ts'
import type { Book, Reader } from './book.ts'
import { Damaged, isConversation, runningOf } from './lines.ts'
import type { Attempt, End, ProviderName, Turn } from './lines.ts'
import type { Ask, Provider, Run, Taken, Tell } from './provider.ts'
import { readDesign, sharedOf } from './shared.ts'
import { WORDS } from './words.ts'

/** How long a stop may take before our side closes the answer. */
export const CANCEL_MS = 8_000
/** The longest message a person can send, in characters. */
export const LONGEST_TEXT = 8_000
/** The most a conversation may come to on the disk. No answer begins past the first, and one under way is stopped at the second. */
export const MOST_BYTES = { begin: 3 * 1024 * 1024, stop: 4 * 1024 * 1024 }
/** Events that may wait for one before them. */
const MOST_WAITING = 200

/** Why a request is refused: `code` for the page, the words for the person. */
export type Code = 'bad request' | 'no conversation' | 'damaged' | 'nobody' | 'other provider' | 'under way' | 'over' | 'too long' | 'not written' | 'failed'
export class Refusal extends Error {
  code: Code
  constructor(code: Code, words: string) {
    super(words)
    this.code = code
  }
}
const refuse = (code: Code, words: string): never => { throw new Refusal(code, words) }

type Asked = Record<string, unknown>

/** Text with something in it. Line ends and tabs are text; other control characters and halves of a character are not. */
function words(v: unknown, what: string, most: number): string {
  if (typeof v !== 'string' || !v.trim()) return refuse('bad request', `${what} is missing`)
  if (v.length > most) refuse('bad request', `${what} is longer than ${most} characters`)
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v) || !v.isWellFormed()) refuse('bad request', `${what} has a character that is not text`)
  return v
}
const whole = (v: unknown, what: string): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : refuse('bad request', `${what} is not a whole number from 0`))

type Going = { run: Run | null; over: boolean; cancel: () => void }

export type Talk = {
  /** Answers a request, or throws a `Refusal`. */
  ask(asked: Asked): Record<string, unknown>
  /** Tells a reader every line after `after`, then each new one. Returns how to stop. */
  follow(asked: Asked, reader: Reader): () => void
  close(): Promise<void>
}

export function createTalk(o: { dir: string; provider: Provider | null; why?: string; now?: () => number; cancelMs?: number }): Talk {
  const now = o.now ?? (() => Date.now())
  const books = new Map<string, Book>()
  const going = new Map<string, Going>()
  const nobody = (why: string): never => refuse('nobody', why)

  const answerer = (): Provider => {
    if (!o.provider) return nobody(o.why ?? 'Nobody answers here.')
    const is = o.provider.ready()
    return is.ready ? o.provider : nobody(is.why)
  }

  /**
   * What a person sends, read field by field, and the one text that is made of it. The same for a message and for
   * who wants to see that text before, so the two cannot differ.
   */
  const composed = (a: Asked, project: string) => {
    const m = {
      subject: words(a.subject, 'the subject', 2000), label: words(a.label, "the subject's label", 600),
      base: whole(a.base, 'the revision'), text: words(a.text, 'the message', LONGEST_TEXT),
    }
    const read = a.design === undefined ? null : readDesign(a.design, project, m.base)
    if (read && !read.ok) return refuse('bad request', `The design was not taken: ${read.why}.`)
    return { m, shared: sharedOf(m, read?.design) }
  }

  /** The conversation a request names, in the project it names. One of another project is not told apart from none. */
  const bookOf = (a: Asked): Book => {
    const project = words(a.project, 'the project', 200)
    if (!isConversation(a.conversation)) return refuse('no conversation', 'There is no such conversation in this project.')
    let book = books.get(a.conversation)
    if (!book) {
      try {
        book = open(o.dir, now, a.conversation) ?? undefined
      } catch (e) {
        return refuse('damaged', e instanceof Damaged ? `This conversation is damaged and is not read: ${e.message}.` : 'This conversation could not be read.')
      }
      if (book) {
        books.set(a.conversation, book)
        closeLeft(book)
      }
    }
    if (book?.state.project !== project) return refuse('no conversation', 'There is no such conversation in this project.')
    return book
  }

  // An answer that was under way when the process before this one stopped: nobody is at work on it now.
  const closeLeft = (b: Book): void => {
    const left = runningOf(b.state)
    if (!left) return
    const at = { turn: left.turn.turn, attempt: left.attempt.attempt }
    const end: End = left.attempt.closed === 'done' ? { how: 'done' }
      : left.attempt.closed === 'failed' ? { how: 'failed', problem: 'turn failed', words: WORDS['turn failed'] }
        : left.attempt.closed === 'cancelled' || left.attempt.stopping ? { how: 'cancelled', confirmed: left.attempt.closed === 'cancelled', words: left.attempt.closed ? 'Stopped.' : 'Stopped. The inbox was closed before it was known whether the answer had stopped too.' }
          : { how: 'broken off', problem: 'restarted', words: WORDS.restarted }
    // With no way to write it, what was kept is still there to read.
    try {
      write(b, { kind: 'ended', ...at, ...end })
    } catch (e) {
      if (!b.closed) throw e
    }
  }

  // Whoever answers now is who this conversation is with.
  const same = (b: Book): Provider => {
    const p = answerer()
    return p.name === b.state.provider ? p : refuse('other provider', `This conversation is with ${nameOf(b.state.provider)}, and now ${nameOf(p.name)} answers. Start another.`)
  }

  // The page says who it showed as the person pressed. A message is for them and for nobody else.
  const shown = (a: Asked): ProviderName => (a.provider === 'offline' || a.provider === 'codex' ? a.provider : refuse('bad request', 'who the page showed is missing'))
  const as = (p: Provider, page: ProviderName): void => {
    if (p.name !== page) refuse('other provider', `The page showed ${nameOf(page)}, and now ${nameOf(p.name)} answers. Nothing was sent.`)
  }

  // Looked at before anything else of a book: once a write has failed, what is in hand is not what was kept.
  const writable = (b: Book): void => {
    if (b.closed) refuse('not written', b.closed)
  }
  const idle = (b: Book): void => {
    writable(b)
    if (runningOf(b.state)) refuse('under way', 'An answer is still being written. Wait for it, or stop it.')
    if (b.size > MOST_BYTES.begin) refuse('too long', WORDS['too long'])
  }

  function answer(b: Book, provider: Provider, turn: Turn, attempt: Attempt): void {
    const at = { turn: turn.turn, attempt: attempt.attempt }
    const head = { v: 1 as const, project: b.state.project, conversation: b.state.conversation, ...at }
    const waiting = new Map<number, unknown>()
    let timer: NodeJS.Timeout | null = null
    let late = false
    const me: Going = { run: null, over: false, cancel: () => {} }
    going.set(b.state.conversation, me)

    // What cannot be written is over: the book has closed and has told its readers. A line that does not
    // go with those before it is a provider that said something out of turn, and its answer is over too.
    const put = (body: Parameters<typeof write>[1]): boolean => {
      try {
        write(b, body)
        return true
      } catch {
        if (!b.closed && body.kind !== 'ended') end(attempt.stopping ? { how: 'cancelled', confirmed: false, words: WORDS['turn failed'] } : { how: 'broken off', problem: 'turn failed', words: WORDS['turn failed'] })
        finish()
        me.run?.abandon()
        return false
      }
    }
    // A book that is full takes no more of an answer.
    const full = (): void => {
      if (me.over || b.size <= MOST_BYTES.stop) return
      end(attempt.stopping ? { how: 'cancelled', confirmed: false, words: WORDS['too long'] } : { how: 'broken off', problem: 'too long', words: WORDS['too long'] })
      me.run?.abandon()
    }
    const finish = (): void => {
      me.over = true
      if (timer) clearTimeout(timer)
      if (going.get(b.state.conversation) === me) going.delete(b.state.conversation)
    }
    const event = (said: object): CanvasEvent => ({ ...said, ...head, seq: attempt.next }) as CanvasEvent
    const end = (e: End): void => {
      if (me.over) return
      const last = e.how === 'done' ? { type: 'done' } : e.how === 'failed' ? { type: 'failed', why: e.words } : e.how === 'cancelled' && e.confirmed ? { type: 'cancelled' } : null
      if (last && !put({ kind: 'event', event: event(last) })) return
      if (put({ kind: 'ended', ...at, ...e })) finish()
    }
    // Said once for an attempt that is still open: a flood of them must not fill the book.
    const tooLate = (): Taken => {
      if (!me.over && !late) {
        late = true
        put({ kind: 'note', ...at, what: 'late', words: 'More of the answer came after the stop, and it was left out.' })
      }
      return { ok: false, why: 'the turn is over' }
    }

    const tell: Tell = {
      event(seq, said) {
        if (me.over || attempt.stopping) return tooLate()
        const type = (said as { type?: unknown } | null)?.type
        const heard = type === 'say' || type === 'propose' ? readEvent({ ...(said as object), ...head, seq }) : { ok: false as const, why: 'an answer only says and proposes' }
        if (!heard.ok) {
          put({ kind: 'note', ...at, what: 'refused a proposal', words: heard.why })
          full()
          return heard
        }
        // Told already, or waiting: the first one counts.
        if (seq < attempt.next || waiting.has(seq)) return { ok: true }
        if (waiting.size >= MOST_WAITING) return { ok: false, why: 'too many events are waiting for one that did not come' }
        waiting.set(seq, heard.event)
        for (let e = waiting.get(attempt.next); e !== undefined; e = waiting.get(attempt.next)) {
          waiting.delete(attempt.next)
          if (!put({ kind: 'event', event: e as CanvasEvent })) return { ok: false, why: 'it could not be kept' }
        }
        full()
        return { ok: true }
      },
      thread(how, thread, by) {
        if (!me.over) put({ kind: 'thread', ...at, how, thread, ...by })
      },
      taken(id) {
        if (!me.over) put({ kind: 'taken', ...at, id })
      },
      note(what, said) {
        if (!me.over) put({ kind: 'note', ...at, what, words: said })
        full()
      },
      ended(e) {
        if (me.over) return
        if (attempt.stopping) {
          // It is over, whatever the provider calls it. Only a break leaves open whether it had stopped.
          // One that was ended for what it did then had not stopped, and what that was is said.
          const past = e.how === 'failed' && e.problem === 'past its limits'
          const confirmed = e.how !== 'broken off' && !past
          end({ how: 'cancelled', confirmed, words: e.how === 'cancelled' ? 'Stopped.' : e.how === 'broken off' || past ? `Stopped. ${e.words}` : 'Stopped. The answer had just ended by itself; what came after the stop was left out.' })
        } else if (e.how === 'done') {
          const whole = waiting.size === 0 && e.last === attempt.next - 1
          end(whole ? { how: 'done' } : { how: 'broken off', problem: 'part missing', words: WORDS['part missing'] })
        } else if (e.how === 'cancelled') end({ how: 'broken off', problem: 'interrupted', words: WORDS.interrupted })
        else end(e)
      },
    }

    me.cancel = () => {
      if (me.over || attempt.stopping || !put({ kind: 'stopping', ...at })) return
      timer = setTimeout(() => {
        end({ how: 'cancelled', confirmed: false, words: `Stopped here. ${nameOf(provider.name, true)} never confirmed that it had stopped.` })
        me.run?.abandon()
      }, o.cancelMs ?? CANCEL_MS)
      me.run?.cancel()
    }

    if (!put({ kind: 'event', event: event({ type: 'open', subject: turn.subject, base: turn.base }) })) return
    const names = (t: Turn, a: Attempt): string => `${b.state.conversation}:${t.turn}:${a.attempt}`
    const since = b.state.turns.slice(b.state.fresh)
    const ask: Ask = {
      name: names(turn, attempt), subject: turn.subject, text: turn.text, shared: turn.shared, thread: b.state.thread && { ...b.state.thread },
      unsure: since.flatMap((t) => t.attempts.filter((a) => a !== attempt && a.taken === null).map((a) => names(t, a))),
      before: since.filter((t) => t !== turn && t.attempts.some((a) => a.end?.how === 'done')).map((t) => t.text),
    }
    try {
      me.run = provider.send(ask, tell)
    } catch {
      end({ how: 'failed', problem: 'turn failed', words: WORDS['turn failed'] })
    }
  }

  const doing: Record<string, (a: Asked) => Record<string, unknown>> = {
    state() {
      if (!o.provider) return { provider: 'none', ready: false, why: o.why ?? 'Nobody answers here.' }
      return { provider: o.provider.name, ...o.provider.ready() }
    },
    start(a) {
      const p = answerer()
      as(p, shown(a))
      const conversation = `c-${crypto.randomBytes(16).toString('hex')}`
      const project = words(a.project, 'the project', 200)
      const subject = words(a.subject, 'the subject', 2000)
      const label = words(a.label, "the subject's label", 600)
      let book: Book
      try {
        book = begin(o.dir, now, p.name, { kind: 'conversation', v: 1, conversation, project, subject, label })
      } catch {
        return refuse('not written', 'The conversation could not be written to the disk.')
      }
      books.set(conversation, book)
      return { conversation }
    },
    // What would be shared, for who is shown. It needs no conversation and looks at none, writes nothing and asks
    // nobody. Whoever is named need not be ready: a person may want to read it before they say yes.
    preview(a) {
      const page = shown(a)
      as(o.provider ?? nobody(o.why ?? 'Nobody answers here.'), page)
      return { shared: composed(a, words(a.project, 'the project', 200)).shared }
    },
    send(a) {
      const b = bookOf(a), page = shown(a)
      writable(b)
      const message = words(a.message, 'the message id', 200)
      // The design is kept in what was shared and nowhere else, so that text says whether this is the same message.
      const { m: said, shared } = composed(a, b.state.project), m = { message, ...said }
      const kept = b.state.turns.find((t) => t.message === m.message)
      if (kept) {
        if (kept.shared !== shared || (Object.keys(m) as (keyof typeof m)[]).some((k) => kept[k] !== m[k])) refuse('bad request', 'Another message was sent under this id.')
        return { turn: kept.turn, attempt: 0, again: true }
      }
      const p = same(b)
      as(p, page)
      idle(b)
      const turn = `t${b.state.turns.length + 1}`
      written(b, () => write(b, { kind: 'message', turn, ...m, shared }))
      const now = runningOf(b.state)!
      answer(b, p, now.turn, now.attempt)
      return { turn, attempt: 0 }
    },
    retry(a) {
      const b = bookOf(a)
      const attempt = whole(a.attempt, 'the attempt')
      writable(b)
      const turn = b.state.turns.at(-1)
      if (!turn || turn.turn !== a.turn) return refuse('over', 'Only the last message can be tried again.')
      if (attempt > 0 && attempt < turn.attempts.length) return { turn: turn.turn, attempt, again: true }
      const p = same(b)
      idle(b)
      if (turn.attempts.at(-1)?.end?.how === 'done') refuse('over', 'This message has its whole answer.')
      if (attempt !== turn.attempts.length) refuse('bad request', `The next attempt is number ${turn.attempts.length}.`)
      written(b, () => write(b, { kind: 'retry', turn: turn.turn, attempt }))
      answer(b, p, turn, turn.attempts.at(-1)!)
      return { turn: turn.turn, attempt }
    },
    cancel(a) {
      const b = bookOf(a)
      const attempt = b.state.turns.find((t) => t.turn === a.turn)?.attempts[whole(a.attempt, 'the attempt')]
      if (!attempt) return refuse('bad request', 'There is no such answer.')
      if (attempt.end) return { over: true }
      going.get(b.state.conversation)?.cancel()
      return { over: attempt.end !== null }
    },
    'new thread'(a) {
      const b = bookOf(a)
      same(b)
      idle(b)
      // Asked twice with nothing in between, it is one wish.
      if (b.state.thread || b.state.fresh !== b.state.turns.length) written(b, () => write(b, { kind: 'new thread' }))
      return {}
    },
    kept(a) {
      const b = bookOf(a)
      return { conversation: b.state.conversation, lines: b.lines.filter((l) => l !== null).map((l) => JSON.parse(l) as unknown), ...(b.closed ? { closed: b.closed } : {}) }
    },
    direct(a) {
      const p = answerer()
      if (!p.direct) return refuse('bad request', 'Only the offline script can be directed.')
      const { do: _, ...asked } = a
      const taken = p.direct(asked)
      return taken.ok ? {} : refuse('bad request', taken.why)
    },
  }

  const written = (b: Book, make: () => unknown): void => {
    try {
      make()
    } catch (e) {
      refuse('not written', b.closed ?? (e as Error).message)
    }
  }

  return {
    ask(a) {
      const name = a.do
      if (typeof name !== 'string' || !Object.hasOwn(doing, name)) return refuse('bad request', 'There is nothing of that name to do.')
      const said = doing[name]!(a)
      return o.provider && name !== 'state' ? { provider: o.provider.name satisfies ProviderName, ...said } : said
    },
    follow(a, reader) {
      const b = bookOf(a)
      const after = whole(a.after ?? 0, 'the line')
      if (after > b.state.lines) refuse('bad request', 'The page has more lines than were kept. Load the conversation again.')
      if (b.closed) refuse('not written', b.closed)
      for (const line of b.lines.slice(after)) if (line !== null) reader.line(line)
      b.readers.add(reader)
      return () => void b.readers.delete(reader)
    },
    async close() {
      for (const [id, g] of [...going]) {
        const b = books.get(id)
        const left = b && runningOf(b.state)
        g.over = true
        g.run?.abandon()
        if (!left) continue
        const at = { turn: left.turn.turn, attempt: left.attempt.attempt }
        try {
          write(b, { kind: 'ended', ...at, ...(left.attempt.stopping ? { how: 'cancelled', confirmed: false, words: `Stopped. ${WORDS['shut down']}` } : { how: 'broken off', problem: 'shut down', words: WORDS['shut down'] }) } as Parameters<typeof write>[1])
        } catch {
          // It is said when the conversation is next read.
        }
      }
      going.clear()
      await o.provider?.close()
    },
  }
}

export const nameOf = (p: ProviderName, first = false): string => (p === 'codex' ? 'Codex' : first ? 'The offline script' : 'the offline script')
