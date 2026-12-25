// The conversations of one data folder: what a page may ask, one answer at a time for each, and what
// of an answer is let in. It knows nothing of who answers (`provider.ts`) or of the page (`main.ts`).
//
// WHAT IS LET IN. An event is held to the contract, to the attempt under way and to its number. One
// told twice counts once. One that comes too early waits for those before it. Once the person has
// asked for a stop, or the attempt has ended, nothing more is let in. Every line is written before it
// is told, and `take` in `lines.ts` has the last word on it.
//
// SEVERAL MAY ANSWER. A request names who it is for, and that is held to the list this was made with. Each
// has a thread of its own and knows only the turns that thread has. A message to one that has not seen all
// of the conversation goes only when the request says so, and its text says it too. Which of the turns it has
// not seen go along is the person's to say, by name, and what they say yes to is one exact text.

import crypto from 'node:crypto'
import { readEvent } from '../../atlas/src/canvas/events.ts'
import type { CanvasEvent } from '../../atlas/src/canvas/events.ts'
import { begin, open, write } from './book.ts'
import type { Book, Reader } from './book.ts'
import { Damaged, isConversation, isPart, isProvider, runningOf, sinceFresh, standing, toldIn } from './lines.ts'
import type { Attempt, End, ProviderId, State, Turn } from './lines.ts'
import type { Ask, Provider, Run, Taken, Tell } from './provider.ts'
import { digestOf, earlierOf, LONGEST_SHARED, readDesign, retold, sharedOf } from './shared.ts'
import { called, gaveUp, interrupted, WORDS } from './words.ts'

/** How long a stop may take before our side closes the answer. */
export const CANCEL_MS = 8_000
/** The longest message a person can send, in characters. */
export const LONGEST_TEXT = 8_000
/** The most a conversation may come to on the disk. No answer begins past the first, and one under way is stopped at the second. */
export const MOST_BYTES = { begin: 3 * 1024 * 1024, stop: 4 * 1024 * 1024 }
/** Events that may wait for one before them. */
const MOST_WAITING = 200

/** Why a request is refused: `code` for the page, the words for the person. */
export type Code = 'bad request' | 'no conversation' | 'damaged' | 'nobody' | 'other provider' | 'unseen turns' | 'other text' | 'under way' | 'over' | 'too long' | 'too much' | 'not written' | 'failed'
export class Refusal extends Error {
  code: Code
  /** What a preview would say now, for a request that was made on something else. */
  now: Record<string, unknown> | undefined
  constructor(code: Code, words: string, now?: Record<string, unknown>) {
    super(words)
    this.code = code
    this.now = now
  }
}
const refuse = (code: Code, words: string, now?: Record<string, unknown>): never => { throw new Refusal(code, words, now) }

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

/** `providers` are those who can be sent to, and the first is whom a new conversation starts with. `why`: the words for why there is none. */
export function createTalk(o: { dir: string; providers: readonly Provider[]; why?: string; now?: () => number; cancelMs?: number }): Talk {
  const now = o.now ?? (() => Date.now())
  const books = new Map<string, Book>()
  const going = new Map<string, Going>()
  const listed = new Map<ProviderId, Provider>()
  for (const p of o.providers) {
    if (!isProvider(p.id) || listed.has(p.id)) throw new Error(`"${p.id}" is no id for one who answers, or is there twice`)
    listed.set(p.id, p)
  }
  const NOBODY = o.why ?? 'Nobody answers here.'

  /** Whom a request names: the one the page showed as the person pressed. It is for them and for nobody else. */
  const named = (a: Asked): ProviderId => {
    if (!listed.size) return refuse('nobody', NOBODY)
    return isProvider(a.provider) ? a.provider : refuse('bad request', 'who the page showed is missing')
  }
  const inList = (id: ProviderId): Provider => {
    const now = [...listed.values()].map((p) => called(p))
    return listed.get(id) ?? refuse('other provider', `The page showed "${id}", and now ${now.join(' and ')} ${now.length > 1 ? 'answer' : 'answers'}. Nothing was sent.`)
  }
  const able = (p: Provider): Provider => {
    const is = p.ready()
    return is.ready ? p : refuse('nobody', is.why)
  }
  /** One of a line, as a sentence begins with it. Of one who is not here any more there is the id. */
  const theirName = (id: ProviderId): string => {
    const p = listed.get(id)
    return p ? called(p, true) : `"${id}"`
  }

  /**
   * What a person sends, read field by field, and the one text that is made of it. The same for a message and for
   * who wants to see that text before, so the two cannot differ.
   */
  const composed = (a: Asked, project: string, s: State | null, unseen: readonly string[], included: readonly string[]) => {
    const m = {
      subject: words(a.subject, 'the subject', 2000), label: words(a.label, "the subject's label", 600),
      base: whole(a.base, 'the revision'), text: words(a.text, 'the message', LONGEST_TEXT),
    }
    const read = a.design === undefined ? null : readDesign(a.design, project, m.base)
    if (read && !read.ok) return refuse('bad request', `The design was not taken: ${read.why}.`)
    return { m, shared: sharedOf(m, read?.design, earlierOf(s, unseen, included)) }
  }
  /** A list of turns that a request names, or null where it names none. */
  const turnsIn = (v: unknown, what: string): string[] | null =>
    (v === undefined ? null : Array.isArray(v) && v.every((t) => typeof t === 'string') ? v : refuse('bad request', `"${what}" is a list of turns`))
  /** What is to go along: only turns of the conversation, each once and in their order. Whether each is still unseen is another matter. */
  const among = (include: string[] | null, b: Book | null): string[] =>
    (isPart(include ?? [], b?.state.turns.map((t) => t.turn) ?? []) ? include ?? [] : refuse('bad request', '"include" names something else than turns of this conversation, each once and in their order'))
  /** The list is another one than the request was made on. `now` is what a preview would say, with what can still go along. */
  const otherTurns = (p: Provider, unseen: readonly string[], fewer: boolean, now: Record<string, unknown>): never => {
    const many = unseen.length === 1 ? '1 earlier message' : `${unseen.length} earlier messages`
    const says = !unseen.length ? 'has seen all of this conversation by now' : fewer ? 'has seen some of what was to go along by now' : `may not have seen ${many} of this conversation`
    return refuse('unseen turns', `${called(p, true)} ${says}. Nothing was sent.`, now)
  }
  /** The text that the person was shown, by its digest, or null where the request does not say. */
  const shownIn = (v: unknown): string | null => (v === undefined ? null : typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : refuse('bad request', '"digest" is not the sha-256 of a text'))
  /** A text that is not too long to go out. What to leave out is the person's to choose, so nothing is cut. */
  const fit = (shared: string, instead: string): string => (shared.length <= LONGEST_SHARED ? shared
    : refuse('too much', `With all that goes along this is ${shared.length} characters, and ${LONGEST_SHARED} is the most. ${instead} Nothing was sent.`))
  const less = (along: number): string => (along ? 'Let fewer earlier turns go along.' : 'The design has too much text in it.')
  const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((t, i) => t === b[i])
  const stands = (b: Book | null, p: Provider) => (b ? standing(b.state, p.id, p.can.resume === true) : { thread: 'new' as const, unseen: [] })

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
      : left.attempt.closed === 'failed' ? { how: 'failed', problem: 'turn failed', words: gaveUp(theirName(left.turn.provider)) }
        : left.attempt.closed === 'cancelled' || left.attempt.stopping ? { how: 'cancelled', confirmed: left.attempt.closed === 'cancelled', words: left.attempt.closed ? 'Stopped.' : 'Stopped. The inbox was closed before it was known whether the answer had stopped too.' }
          : { how: 'broken off', problem: 'restarted', words: WORDS.restarted }
    // With no way to write it, what was kept is still there to read.
    try {
      write(b, left.turn.provider, { kind: 'ended', ...at, ...end })
    } catch (e) {
      if (!b.closed) throw e
    }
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
    const failed = { problem: 'turn failed', words: gaveUp(called(provider, true)) } as const
    const me: Going = { run: null, over: false, cancel: () => {} }
    going.set(b.state.conversation, me)

    // What cannot be written is over: the book has closed and has told its readers. A line that does not
    // go with those before it is a provider that said something out of turn, and its answer is over too.
    const put = (body: Parameters<typeof write>[2]): boolean => {
      try {
        write(b, provider.id, body)
        return true
      } catch {
        if (!b.closed && body.kind !== 'ended') end(attempt.stopping ? { how: 'cancelled', confirmed: false, words: failed.words } : { how: 'broken off', ...failed })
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
        const heard = type === 'propose' && provider.can.propose !== true ? { ok: false as const, why: 'one that only gives text does not propose' }
          : type === 'say' || type === 'propose' ? readEvent({ ...(said as object), ...head, seq }) : { ok: false as const, why: 'an answer only says and proposes' }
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
        } else if (e.how === 'cancelled') end({ how: 'broken off', problem: 'interrupted', words: interrupted(called(provider, true)) })
        else end(e)
      },
    }

    me.cancel = () => {
      if (me.over || attempt.stopping || !put({ kind: 'stopping', ...at })) return
      timer = setTimeout(() => {
        end({ how: 'cancelled', confirmed: false, words: `Stopped here. ${called(provider, true)} never confirmed that it had stopped.` })
        me.run?.abandon()
      }, o.cancelMs ?? CANCEL_MS)
      me.run?.cancel()
    }

    if (!put({ kind: 'event', event: event({ type: 'open', subject: turn.subject, base: turn.base }) })) return
    const names = (t: Turn, a: Attempt): string => `${b.state.conversation}:${t.turn}:${a.attempt}`
    // What this one was asked before, and nothing of what another was.
    const resumes = provider.can.resume === true, since = resumes ? sinceFresh(b.state, provider.id) : [], thread = resumes ? b.state.threads.get(provider.id) : undefined
    const ask: Ask = {
      name: names(turn, attempt), subject: turn.subject, text: turn.text, shared: toldIn(turn, attempt).shared, thread: thread ? { ...thread } : null,
      unsure: since.flatMap((t) => t.attempts.filter((a) => a !== attempt && a.taken === null).map((a) => names(t.turn, a))),
      before: since.filter((t) => t.turn !== turn && t.attempts.some((a) => a.end?.how === 'done')).map((t) => t.turn.text),
    }
    try {
      me.run = provider.send(ask, tell)
    } catch {
      end({ how: 'failed', ...failed })
    }
  }

  const doing: Record<string, (a: Asked) => Record<string, unknown>> = {
    state() {
      const providers = [...listed.values()].map((p) => {
        const { id, name, kind, at, model, goes, can } = p
        return { id, name, kind, at, model, goes, can: { propose: can.propose === true, stop: can.stop === true, resume: can.resume === true }, ...p.ready() }
      })
      const [first] = providers
      // `provider`, `ready` and `why` are those of the first, for a page that knows of one.
      if (!first) return { providers, first: null, provider: 'none', ready: false, why: NOBODY }
      return { providers, first: first.id, provider: first.id, ready: first.ready, ...(first.ready ? {} : { why: first.why }) }
    },
    start(a) {
      const p = able(inList(named(a)))
      const conversation = `c-${crypto.randomBytes(16).toString('hex')}`
      const project = words(a.project, 'the project', 200)
      const subject = words(a.subject, 'the subject', 2000)
      const label = words(a.label, "the subject's label", 600)
      let book: Book
      try {
        book = begin(o.dir, now, p.id, { kind: 'conversation', v: 1, conversation, project, subject, label })
      } catch {
        return refuse('not written', 'The conversation could not be written to the disk.')
      }
      books.set(conversation, book)
      return { provider: p.id, conversation }
    },
    // What would be shared, for who is shown, and what their thread does not have. It needs no conversation, adds
    // nothing to one and asks nobody. Whoever is named need not be ready: a person may want to read it before they
    // say yes. With nothing typed there is no text yet, and the rest is said all the same.
    preview(a) {
      const p = inList(named(a)), project = words(a.project, 'the project', 200), include = turnsIn(a.include, 'include')
      const b = a.conversation === undefined ? null : bookOf(a), has = stands(b, p)
      const wanted = among(include, b), included = has.unseen.filter((t) => wanted.includes(t))
      const shared = typeof a.text === 'string' && !a.text.trim() ? null : fit(composed(a, project, b?.state ?? null, has.unseen, included).shared, less(included.length))
      const now = { provider: p.id, shared, digest: shared === null ? null : digestOf(shared), ...has, included: shared === null ? [] : included }
      return included.length < wanted.length ? otherTurns(p, has.unseen, true, now) : now
    },
    send(a) {
      const b = bookOf(a), to = named(a), include = turnsIn(a.include, 'include'), told = turnsIn(a.unseen, 'unseen'), shown = shownIn(a.digest)
      writable(b)
      const p = inList(to), message = words(a.message, 'the message id', 200)
      // The design is kept in what was shared and nowhere else, so that text says whether this is the same message.
      const kept = b.state.turns.find((t) => t.message === message)
      if (kept) {
        if (to !== kept.provider) refuse('other provider', `This message went to ${theirName(kept.provider)}. For another it is a new message. Nothing was sent.`)
        // What was unseen then, and what of it went along, is what its text says, whatever was seen since.
        const went = kept.included ?? [], { m, shared } = composed(a, b.state.project, b.state, kept.unseen ?? [], went)
        if (!same(include ?? went, went) || kept.shared !== shared || (Object.keys(m) as (keyof typeof m)[]).some((k) => kept[k] !== m[k])) refuse('bad request', 'Another message was sent under this id.')
        return { provider: kept.provider, turn: kept.turn, attempt: 0, again: true }
      }
      const has = stands(b, p), { unseen } = has
      const wanted = among(include, b), included = unseen.filter((t) => wanted.includes(t))
      const { m, shared } = composed(a, b.state.project, b.state, unseen, included), now = { provider: to, shared: fit(shared, less(included.length)), digest: digestOf(shared), ...has, included }
      able(p)
      idle(b)
      // A yes is to the very turns it names and to the very text that was shown, and to no others.
      const fewer = included.length < wanted.length
      if (fewer || !same(include && told ? told : [], unseen) || unseen.length && shown === null) otherTurns(p, unseen, fewer, now)
      if (shown !== null && shown !== now.digest) refuse('other text', 'What would go out now is not the text that was shown. Nothing was sent.', now)
      const turn = `t${b.state.turns.length + 1}`
      written(b, () => write(b, to, { kind: 'message', turn, message, ...m, shared, ...(unseen.length ? { unseen, included } : {}), ...(p.model === null ? {} : { model: p.model }) }))
      const begun = runningOf(b.state)!
      answer(b, p, begun.turn, begun.attempt)
      return { provider: to, turn, attempt: 0 }
    },
    retry(a) {
      const b = bookOf(a), to = named(a)
      const attempt = whole(a.attempt, 'the attempt')
      writable(b)
      const turn = b.state.turns.at(-1)
      if (!turn || turn.turn !== a.turn) return refuse('over', 'Only the last message can be tried again.')
      if (attempt > 0 && attempt < turn.attempts.length) return { provider: turn.provider, turn: turn.turn, attempt, again: true }
      if (to !== turn.provider) refuse('other provider', `This message went to ${theirName(turn.provider)}. For another it is a new message. Nothing was sent.`)
      const p = able(inList(to))
      idle(b)
      if (turn.attempts.at(-1)?.end?.how === 'done') refuse('over', 'This message has its whole answer.')
      if (attempt !== turn.attempts.length) refuse('bad request', `The next attempt is number ${turn.attempts.length}.`)
      // Its thread may be another one by now, or have what went along. What the person let go along goes along
      // again where it is not there, and nothing else does: the rest is only said to be missing.
      const unseen = stands(b, p).unseen.filter((t) => t !== turn.turn), included = unseen.filter((t) => turn.included?.includes(t))
      // Said only where the try before was given something else, so that many of them do not fill the conversation.
      const last = toldIn(turn, turn.attempts.at(-1)!), instead = `Send it as a new message${included.length ? ' and let fewer earlier turns go along' : ', with less in its design'}.`
      const as = same(unseen, last.unseen) ? {}
        : { unseen, included, shared: fit(retold(turn.shared, earlierOf(b.state, unseen, included)), instead) }
      written(b, () => write(b, to, { kind: 'retry', turn: turn.turn, attempt, ...as }))
      answer(b, p, turn, turn.attempts.at(-1)!)
      return { provider: to, turn: turn.turn, attempt }
    },
    cancel(a) {
      const b = bookOf(a)
      const turn = b.state.turns.find((t) => t.turn === a.turn), attempt = turn?.attempts[whole(a.attempt, 'the attempt')]
      if (!turn || !attempt) return refuse('bad request', 'There is no such answer.')
      if (!attempt.end) going.get(b.state.conversation)?.cancel()
      return { provider: turn.provider, over: attempt.end !== null }
    },
    'new thread'(a) {
      const b = bookOf(a), p = able(inList(named(a)))
      idle(b)
      // Asked twice with nothing in between, it is one wish.
      if (b.state.threads.has(p.id) || sinceFresh(b.state, p.id).length) written(b, () => write(b, p.id, { kind: 'new thread' }))
      return { provider: p.id }
    },
    kept(a) {
      const b = bookOf(a)
      return { provider: b.state.provider, conversation: b.state.conversation, lines: b.lines.filter((l) => l !== null).map((l) => JSON.parse(l) as unknown), ...(b.closed ? { closed: b.closed } : {}) }
    },
    direct(a) {
      if (!listed.size) return refuse('nobody', NOBODY)
      const p = a.provider === undefined ? [...listed.values()].find((p) => p.direct) : inList(named(a))
      if (!p?.direct) return refuse('bad request', 'Only a script can be directed.')
      const { do: _, provider: __, ...asked } = a
      const taken = p.direct(asked)
      return taken.ok ? { provider: p.id } : refuse('bad request', taken.why)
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
      return doing[name]!(a)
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
          write(b, left.turn.provider, { kind: 'ended', ...at, ...(left.attempt.stopping ? { how: 'cancelled', confirmed: false, words: `Stopped. ${WORDS['shut down']}` } : { how: 'broken off', problem: 'shut down', words: WORDS['shut down'] }) } as Parameters<typeof write>[2])
        } catch {
          // It is said when the conversation is next read.
        }
      }
      going.clear()
      await Promise.all(o.providers.map((p) => p.close()))
    },
  }
}
