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
// not seen go along is the person's to say, by name, and what they say yes to is one exact text for one of them.
//
// WHERE IT GOES. One who answers can come to be at another place under the same name: another account, or a
// folder with another sign-in. `goesTo` (`scope.ts`) says where that is, the page gives it back with what it
// asks, and a thread that was made elsewhere is not gone on with. Whose account it is there not everybody can
// tell. So a thread from before this program began is gone on with only once the person has said so.

import crypto from 'node:crypto'
import { readEvent } from '../../atlas/src/canvas/events.ts'
import type { CanvasEvent } from '../../atlas/src/canvas/events.ts'
import { begin, open, write } from './book.ts'
import type { Book, Reader } from './book.ts'
import { Damaged, isConversation, isPart, isProvider, runningOf, sinceFresh, sinceIn, standing, threadIn, toldIn } from './lines.ts'
import type { Attempt, End, ProviderId, State, Turn } from './lines.ts'
import type { Ask, Provider, Run, Taken, Tell } from './provider.ts'
import { digestOf, goesTo, isScope, isWhole } from './scope.ts'
import { earlierOf, LONGEST_SHARED, readDesign, retold, sharedOf } from './shared.ts'
import { accountUnknown, called, gaveUp, hasMoved, interrupted, movedSince, oldPage, wentTo, WORDS } from './words.ts'

/** How long a stop may take before our side closes the answer. */
export const CANCEL_MS = 8_000
/** The longest message a person can send, in characters. */
export const LONGEST_TEXT = 8_000
/** The most a conversation may come to on the disk. No answer begins past the first, and one under way is stopped at the second. */
export const MOST_BYTES = { begin: 3 * 1024 * 1024, stop: 4 * 1024 * 1024 }
/** Events that may wait for one before them. */
const MOST_WAITING = 200

/** Why a request is refused: `code` for the page, the words for the person. */
export type Code = 'bad request' | 'no conversation' | 'damaged' | 'nobody' | 'other provider' | 'unseen turns' | 'other text' | 'account not known' | 'under way' | 'over' | 'too long' | 'too much' | 'not written' | 'failed'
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

/** `providers` are those who can be sent to, and the first is whom a new conversation starts with. `live`: those of them whose messages leave this machine. `why`: the words for why there is none. */
export function createTalk(o: { dir: string; providers: readonly Provider[]; live?: readonly ProviderId[]; why?: string; now?: () => number; cancelMs?: number }): Talk {
  const now = o.now ?? (() => Date.now())
  const books = new Map<string, Book>()
  const going = new Map<string, Going>()
  const listed = new Map<ProviderId, Provider>()
  for (const p of o.providers) {
    if (!isProvider(p.id) || listed.has(p.id)) throw new Error(`"${p.id}" is no id for one who answers, or is there twice`)
    listed.set(p.id, p)
  }
  // By conversation, provider and place, until this program ends: where the person said to go on with a thread
  // whose account is not known, and where one was begun since the start.
  const goneOn = new Set<string>()
  const begunHere = new Set<string>()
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
  const scopeIn = (a: Asked): string | null => (a.scope === undefined ? null : isScope(a.scope) ? a.scope : refuse('bad request', '"scope" is not one of those that the state names'))
  /**
   * Whether the page that asks knows where a message to this one goes now. One that does not say is of before
   * there was anything to say: that is taken for what sends nothing, and for one whose messages stay here.
   */
  const meant = (a: Asked, p: Provider, sends = false): Provider => {
    const scope = scopeIn(a)
    if (scope === null) return sends && o.live?.includes(p.id) ? refuse('other provider', oldPage(called(p))) : p
    return scope === goesTo(p) ? p : refuse('other provider', hasMoved(called(p)))
  }
  /** Where the threads of one are, or null for a script that says nothing of it: it has no account and no place but this one. */
  const placeOf = (p: Provider): string | null => (p.kind === 'script' && p.scope === undefined ? null : goesTo(p))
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
  /** What the person was shown, by its digest, or null where the request does not say. */
  const shownIn = (v: unknown): string | null => (v === undefined ? null : typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : refuse('bad request', '"digest" is not one that a preview gives'))
  /** A text that is not too long to go out. What to leave out is the person's to choose, so nothing is cut. */
  const fit = (shared: string, instead: string): string => (shared.length <= LONGEST_SHARED ? shared
    : refuse('too much', `With all that goes along this is ${shared.length} characters, and ${LONGEST_SHARED} is the most. ${instead} Nothing was sent.`))
  const less = (along: number): string => (along ? 'Let fewer earlier turns go along.' : 'The design has too much text in it.')
  const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((t, i) => t === b[i])
  const stands = (b: Book | null, p: Provider) => (b ? standing(b.state, p.id, p.can.resume === true, placeOf(p)) : { thread: 'new' as const, unseen: [] })

  const placed = (b: Book, p: Provider): string => JSON.stringify([b.state.conversation, p.id, placeOf(p)])
  /**
   * Whether the person has to say first that this thread is gone on with, since nobody can tell whose account it is
   * on. Not of a script, which has none. The last answer may have ended for just that, whatever the thread's line says.
   */
  const asksAccount = (b: Book, p: Provider, thread: 'new' | 'resumed'): boolean => {
    if (thread === 'new' || p.kind === 'script' || goneOn.has(placed(b, p))) return false
    const end = b.state.turns.findLast((t) => t.provider === p.id)?.attempts.at(-1)?.end
    if (end && 'problem' in end && end.problem === 'account not known') return true
    return !begunHere.has(placed(b, p)) && !(p.can.account === true && isWhole(threadIn(b.state, p.id, placeOf(p))?.account))
  }
  const NOT_KNOWN = { account: 'not known' } as const
  /** The person's word to go on all the same. */
  const goesOn = (a: Asked): boolean => (a.goOn === undefined || typeof a.goOn === 'boolean' ? a.goOn === true : refuse('bad request', '"goOn" is not yes or no'))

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
    const place = placeOf(provider)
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
      // It was for a sign-in that could not be told, and not for whatever comes after this.
      if ('problem' in e && (e.problem === 'thread moved on' || e.problem === 'account not known')) goneOn.delete(placed(b, provider))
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
        // From here on it can be checked again, so the person's word is not gone by any more.
        if (isWhole(by.account)) goneOn.delete(placed(b, provider))
        if (!me.over) put({ kind: 'thread', ...at, how, thread, ...by, ...(place === null ? {} : { scope: place }) })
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
    // What this one was asked before at the place it is at now, and nothing of what another was.
    const resumes = provider.can.resume === true, since = resumes ? sinceIn(b.state, provider.id, place) : []
    const { scope: _, ...thread } = (resumes ? threadIn(b.state, provider.id, place) : null) ?? { id: null }
    const ask: Ask = {
      name: names(turn, attempt), subject: turn.subject, text: turn.text, shared: toldIn(turn, attempt).shared, thread: thread.id === null ? null : thread, goOn: goneOn.has(placed(b, provider)),
      unsure: since.flatMap((t) => t.attempts.filter((a) => a !== attempt && a.taken === null).map((a) => names(t.turn, a))),
      before: since.filter((t) => t.turn !== turn && t.attempts.some((a) => a.end?.how === 'done' && a.thread === thread.id)).map((t) => t.turn.text),
    }
    // Whatever thread comes of it is one of this program's own.
    if (!ask.thread) begunHere.add(placed(b, provider))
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
        return { id, name, kind, at, model, goes, scope: goesTo(p), can: { propose: can.propose === true, stop: can.stop === true, resume: can.resume === true, account: can.account === true }, ...p.ready() }
      })
      const [first] = providers
      // `provider`, `ready` and `why` are those of the first, for a page that knows of one.
      if (!first) return { providers, first: null, provider: 'none', ready: false, why: NOBODY }
      return { providers, first: first.id, provider: first.id, ready: first.ready, ...(first.ready ? {} : { why: first.why }) }
    },
    start(a) {
      const p = able(meant(a, inList(named(a)), true))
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
      const p = meant(a, inList(named(a))), project = words(a.project, 'the project', 200), include = turnsIn(a.include, 'include')
      const b = a.conversation === undefined ? null : bookOf(a), has = stands(b, p)
      const wanted = among(include, b), included = has.unseen.filter((t) => wanted.includes(t))
      const shared = typeof a.text === 'string' && !a.text.trim() ? null : fit(composed(a, project, b?.state ?? null, has.unseen, included).shared, less(included.length))
      const now = { provider: p.id, shared, digest: shared === null ? null : digestOf(p, shared), ...has, ...(b && asksAccount(b, p, has.thread) ? NOT_KNOWN : {}), included: shared === null ? [] : included }
      return included.length < wanted.length ? otherTurns(p, has.unseen, true, now) : now
    },
    send(a) {
      const b = bookOf(a), to = named(a), include = turnsIn(a.include, 'include'), told = turnsIn(a.unseen, 'unseen'), shown = shownIn(a.digest), yes = goesOn(a)
      writable(b)
      scopeIn(a)
      const message = words(a.message, 'the message id', 200)
      // One that is there is told of before anything else is held to the present: nothing is sent for it, wherever
      // messages go by now, and to say that it was not sent would be false.
      // The design is kept in what was shared and nowhere else, so that text says whether this is the same message.
      const kept = b.state.turns.find((t) => t.message === message)
      if (kept) {
        if (to !== kept.provider) refuse('other provider', wentTo(theirName(kept.provider)))
        // What was unseen then, and what of it went along, is what its text says, whatever was seen since.
        const went = kept.included ?? [], { m, shared } = composed(a, b.state.project, b.state, kept.unseen ?? [], went)
        if (!same(include ?? went, went) || kept.shared !== shared || (Object.keys(m) as (keyof typeof m)[]).some((k) => kept[k] !== m[k])) refuse('bad request', 'Another message was sent under this id.')
        return { provider: kept.provider, turn: kept.turn, attempt: 0, again: true }
      }
      const p = meant(a, inList(to), true), has = stands(b, p), { unseen } = has, asks = asksAccount(b, p, has.thread)
      const wanted = among(include, b), included = unseen.filter((t) => wanted.includes(t))
      const { m, shared } = composed(a, b.state.project, b.state, unseen, included), now = { provider: to, shared: fit(shared, less(included.length)), digest: digestOf(p, shared), ...has, ...(asks ? NOT_KNOWN : {}), included }
      able(p)
      idle(b)
      // First whether it is this thread at all: a new one has not seen the same turns.
      if (asks && !yes) refuse('account not known', accountUnknown(called(p)), now)
      // A yes is to the very turns it names, to the very text that was shown and to the one it was shown for, and to no others.
      const fewer = included.length < wanted.length
      if (fewer || !same(include && told ? told : [], unseen) || unseen.length && shown === null) otherTurns(p, unseen, fewer, now)
      if (shown !== null && shown !== now.digest) refuse('other text', 'What would go out now, or where it would go, is not what was shown. Nothing was sent.', now)
      const turn = `t${b.state.turns.length + 1}`, scope = placeOf(p)
      written(b, () => write(b, to, { kind: 'message', turn, message, ...m, shared, ...(unseen.length ? { unseen, included } : {}), ...(p.model === null ? {} : { model: p.model }), ...(scope === null ? {} : { scope }) }))
      if (asks) goneOn.add(placed(b, p))
      const begun = runningOf(b.state)!
      answer(b, p, begun.turn, begun.attempt)
      return { provider: to, turn, attempt: 0 }
    },
    retry(a) {
      const b = bookOf(a), to = named(a)
      const attempt = whole(a.attempt, 'the attempt'), yes = goesOn(a)
      writable(b)
      scopeIn(a)
      const turn = b.state.turns.find((t) => t.turn === a.turn)
      if (!turn) return refuse('over', 'Only the last message can be tried again.')
      if (to !== turn.provider) refuse('other provider', wentTo(theirName(turn.provider)))
      // The same as with a message that is there.
      if (attempt > 0 && attempt < turn.attempts.length) return { provider: turn.provider, turn: turn.turn, attempt, again: true }
      if (turn !== b.state.turns.at(-1)) refuse('over', 'Only the last message can be tried again.')
      const p = able(meant(a, inList(to), true)), place = placeOf(p)
      idle(b)
      // It was typed for one place, and so was what the person let go along.
      if (place !== null && turn.scope !== place) refuse('other provider', movedSince(called(p)))
      if (turn.attempts.at(-1)?.end?.how === 'done') refuse('over', 'This message has its whole answer.')
      if (attempt !== turn.attempts.length) refuse('bad request', `The next attempt is number ${turn.attempts.length}.`)
      // Its thread may be another one by now, or have what went along. What the person let go along goes along
      // again where it is not there, and nothing else does: the rest is only said to be missing.
      const { thread, unseen: all } = stands(b, p), unseen = all.filter((t) => t !== turn.turn), included = unseen.filter((t) => turn.included?.includes(t))
      // Said only where the try before was given something else, so that many of them do not fill the conversation.
      const last = toldIn(turn, turn.attempts.at(-1)!), instead = `Send it as a new message${included.length ? ' and let fewer earlier turns go along' : ', with less in its design'}.`
      const as = same(unseen, last.unseen) ? {}
        : { unseen, included, shared: fit(retold(turn.shared, earlierOf(b.state, unseen, included)), instead) }
      const asks = asksAccount(b, p, thread), { shared } = { ...last, ...as }
      if (asks && !yes) refuse('account not known', accountUnknown(called(p)), { provider: to, shared, digest: digestOf(p, shared), thread, unseen, ...NOT_KNOWN, included })
      written(b, () => write(b, to, { kind: 'retry', turn: turn.turn, attempt, ...as }))
      if (asks) goneOn.add(placed(b, p))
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
      const b = bookOf(a), p = able(meant(a, inList(named(a))))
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
