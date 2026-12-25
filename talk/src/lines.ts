// What is kept of a conversation: one object a line, and what the lines come to. Pure. The page gets
// these very lines, each with its number, so what it sees is what is on the disk.
//
// `take` is the one place that says which line may follow which. A line is held to it before it is
// written, and every line again when a file is read, so a file whose lines do not go together is seen.
//
// The contract's events (`atlas/src/canvas/events.ts`) are lines of kind `event`, whole and as they
// are. What only the transport knows is in the other kinds, never inside an event.

import { readEvent } from '../../atlas/src/canvas/events.ts'
import type { CanvasEvent } from '../../atlas/src/canvas/events.ts'
import { isOther, isScope, isSignIn, withMore } from './scope.ts'

/** The name of one who answers, to compare and nothing else: never a command, a path or a right. */
export type ProviderId = string
const PROVIDER = /^[a-z][a-z0-9-]{0,39}$/
/** Whether this can be the id of one who answers. `none` is what is said where nobody does. */
export const isProvider = (v: unknown): v is ProviderId => typeof v === 'string' && v !== 'none' && PROVIDER.test(v)

/** Why an answer did not come, or stopped. Each has words of its own in `words.ts`. */
export const PROBLEMS = [
  'not signed in', 'no room', 'other version', 'not found', 'closed', 'child died', 'no answer', 'turn failed', 'interrupted',
  'thread gone', 'thread archived', 'thread busy', 'thread moved on', 'other tool', 'limits not taken', 'past its limits',
  'part missing', 'too long', 'account not known', 'place changed', 'restarted', 'shut down', 'script',
] as const
export type Problem = (typeof PROBLEMS)[number]

/** A thread of the provider's own, as it was when we last had it. `tool` is the version of the tool it was born with. */
export type Thread = { id: string; createdAt: number; tool: number }

export const NOTES = ['refused a proposal', 'refused a request', 'late', 'another model', 'loaded instructions', 'text differs', 'hold lost', 'old figures'] as const
export type Note = (typeof NOTES)[number]

/**
 * done        The answer is whole.
 * failed      The provider said it gives up, or was never asked.
 * cancelled   The person stopped it. `confirmed` is false when the provider never said it had stopped.
 * broken off  The answer stopped with nobody saying it was over.
 */
export type End =
  | { how: 'done' }
  | { how: 'failed' | 'broken off'; problem: Problem; words: string }
  | { how: 'cancelled'; confirmed: boolean; words: string }

/** What a try was told of the turns before it: those its thread did not have, which of them went along, and the whole text. */
export type Told = { unseen: string[]; included: string[]; shared: string }

export type Body =
  /** Always line 1. */
  | { kind: 'conversation'; v: 1; conversation: string; project: string; subject: string; label: string }
  /**
   * What the person typed, and `shared`, the exact text the provider is given for it. It begins attempt 0.
   * `unseen` is there when its thread did not have every turn before: those, oldest first, and `included`
   * says which of them are in `shared`. `model` is the one that was asked for, where there is one. `scope` is
   * where it was to go (`goesTo`), and only a model has one. Lines from before say none of these.
   */
  | { kind: 'message'; turn: string; message: string; subject: string; label: string; base: number; text: string; shared: string; unseen?: string[]; included?: string[]; model?: string; scope?: string }
  /** The same turn again. It has a text of its own only where that is not what the try before it was given. */
  | ({ kind: 'retry'; turn: string; attempt: number } & Partial<Told>)
  /** Which thread answers, and whether it was made now or gone on with. `scope` is where it is, as in a message, and `account` what was said of the sign-in it is on (`scope.ts`). */
  | { kind: 'thread'; turn: string; attempt: number; how: 'new' | 'resumed'; thread: Thread; model: string; effort: string; version: string; scope?: string; account?: string }
  /** The provider has the message, as its own turn `id`. */
  | { kind: 'taken'; turn: string; attempt: number; id: string }
  | { kind: 'event'; event: CanvasEvent }
  /** Something about the attempt that a person may want to know. It changes nothing. */
  | { kind: 'note'; turn: string; attempt: number; what: Note; words: string }
  /** The person asked for a stop. Nothing more of the answer is let in. */
  | { kind: 'stopping'; turn: string; attempt: number }
  | ({ kind: 'ended'; turn: string; attempt: number } & End)
  /** The person asked for a new thread of this provider: its next message starts one. */
  | { kind: 'new thread' }
  /** Line `of` was cut short by a crash and says nothing. With `from`, so was every line from that one on. */
  | { kind: 'cut'; of: number; from?: number }

/**
 * `line` is its place in the file, from 1. `provider` is whose line it is: who the message of the turn went
 * to, whose thread is let go, and on `conversation` and `cut` who the conversation began with.
 */
export type Line = { line: number; at: number; provider: ProviderId } & Body

/** `next` is the number the next event has, and `said` what the answer says so far. `closed` is the contract's own last event, once it is there. `thread` is the id of the one it was given to, once that is known. `told` is there where it, or a try before it, was told something else than the message says. */
export type Attempt = { attempt: number; next: number; said: string; thread: string | null; closed: 'done' | 'failed' | 'cancelled' | null; stopping: boolean; taken: string | null; end: End | null; told?: Told }
export type Turn = { turn: string; provider: ProviderId; unseen?: string[]; included?: string[]; model?: string; scope?: string; message: string; subject: string; label: string; base: number; text: string; shared: string; attempts: Attempt[] }
/** A thread as the last line of it says, and the last turn of it that we kept. */
export type Kept = Thread & { last: string | null; scope?: string; account?: string }
export type State = {
  lines: number
  conversation: string
  project: string
  /** Who it began with. */
  provider: ProviderId
  turns: Turn[]
  /** For each who answered, the newest thread. None is there where the person asked for a new one. Whether the next message goes on with it hangs on where that goes (`threadIn`). */
  threads: Map<ProviderId, Kept>
  /**
   * For each, how far the conversation was as the person last asked for a new thread of it: how many turns there
   * were, and how many attempts the last of them had. None is there where they never did.
   */
  fresh: Map<ProviderId, { turns: number; attempts: number }>
}

export class Damaged extends Error {}
const wrong = (why: string): never => { throw new Damaged(why) }

const CONVERSATION = /^c-[0-9a-f]{32}$/
/** Our own id of a conversation. It names a folder, so nothing else is ever joined to a path. */
export const isConversation = (v: unknown): v is string => typeof v === 'string' && CONVERSATION.test(v)

const text = (v: unknown, what: string): string => (typeof v === 'string' ? v : wrong(`${what} is not a text`))
const whole = (v: unknown, what: string): number => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : wrong(`${what} is not a whole number`))
const known = (list: readonly unknown[], v: unknown): boolean => list.includes(v)

export const runningOf = (s: State): { turn: Turn; attempt: Attempt } | null => {
  const turn = s.turns.at(-1)
  const attempt = turn?.attempts.at(-1)
  return turn && attempt && !attempt.end ? { turn, attempt } : null
}

/**
 * What went to this one since the person last asked for a new thread of it: each turn, with its attempts since
 * then. A turn of before that was tried again after it is there with the later attempts alone.
 */
export function sinceFresh(s: State, provider: ProviderId): { turn: Turn; attempts: Attempt[] }[] {
  const { turns, attempts } = s.fresh.get(provider) ?? { turns: 0, attempts: 0 }
  return s.turns.slice(Math.max(turns - 1, 0)).filter((t) => t.provider === provider)
    .map((turn) => ({ turn, attempts: turn === s.turns[turns - 1] ? turn.attempts.slice(attempts) : turn.attempts })).filter((t) => t.attempts.length > 0)
}

// Whether the provider is known to have had it: it said so, or something of an answer came.
const had = (a: Attempt): boolean => a.taken !== null || a.closed === 'done' || a.next - (a.closed ? 1 : 0) > 1

/** What this try of a turn was told. */
export const toldIn = (t: Turn, a: Attempt): Told => a.told ?? { unseen: t.unseen ?? [], included: t.included ?? [], shared: t.shared }

/**
 * The thread that the next message of one goes on with, where it goes to `scope`. A thread that was made
 * elsewhere, or of which that is not known, is none. `scope` is null for one that has none to say.
 */
export function threadIn(s: State, provider: ProviderId, scope: string | null): Kept | null {
  const kept = s.threads.get(provider)
  return kept && (scope === null || kept.scope === scope) ? kept : null
}
/** What went there of what `sinceFresh` has. */
export const sinceIn = (s: State, provider: ProviderId, scope: string | null): ReturnType<typeof sinceFresh> =>
  sinceFresh(s, provider).filter(({ turn }) => scope === null || turn.scope === scope)

/**
 * How the thread of one stands: whether its next message goes on with one, and the turns of this
 * conversation that thread is not known to have, oldest first. It has those it was asked, and those that went
 * along with one of them. `resumes` is false for one that cannot go on with a thread, and so knows of none.
 * `scope` is where the message goes, or null for one that has none to say.
 */
export function standing(s: State, provider: ProviderId, resumes: boolean, scope: string | null = null): { thread: 'new' | 'resumed'; unseen: string[] } {
  const thread = resumes ? threadIn(s, provider, scope)?.id ?? null : null
  const has = resumes ? sinceIn(s, provider, scope).flatMap(({ turn, attempts }) => attempts.filter((a) => had(a) && a.thread === thread).map((a) => ({ turn, a }))) : []
  const seen = new Set(has.flatMap(({ turn, a }) => [turn.turn, ...toldIn(turn, a).included]))
  return { thread: thread !== null || seen.size ? 'resumed' : 'new', unseen: s.turns.map((t) => t.turn).filter((t) => !seen.has(t)) }
}

/** A hash that a line may have, or nothing where it has none. */
const hashIn = (v: unknown, what: string): string | undefined => (v === undefined || isScope(v) ? v : wrong(`${what} is not a hash`))

const attemptOf = (attempt: number): Attempt => ({ attempt, next: 0, said: '', thread: null, closed: null, stopping: false, taken: null, end: null })

function readEnd(l: Record<string, unknown>): End {
  if (l.how === 'done') return { how: 'done' }
  const words = text(l.words, 'the words of an end')
  if (l.how === 'cancelled') return { how: 'cancelled', confirmed: typeof l.confirmed === 'boolean' ? l.confirmed : wrong('a cancel does not say whether it was confirmed'), words }
  if (l.how !== 'failed' && l.how !== 'broken off') return wrong('an end of a kind this version does not know')
  return known(PROBLEMS, l.problem) ? { how: l.how, problem: l.problem as Problem, words } : wrong('an end for a reason this version does not know')
}

/** The state before any line. Only `take` fills it. */
export const nothing = (): State => ({ lines: 0, conversation: '', project: '', provider: '', turns: [], threads: new Map(), fresh: new Map() })

/** Whether these are some of those, each once and in their order. */
export const isPart = (some: readonly unknown[], all: readonly string[]): some is string[] => {
  const there = all.filter((t) => some.includes(t))
  return there.length === some.length && there.every((t, i) => t === some[i])
}
/** What a message says of the turns before it: those that were not seen, and which of them went along. */
function readTold(before: readonly Turn[], l: Record<string, unknown>): Pick<Turn, 'unseen' | 'included'> {
  const { unseen, included } = l
  if (unseen === undefined) return included === undefined ? {} : wrong('a message says that turns went along, and not that they were unseen')
  if (!Array.isArray(unseen) || !unseen.length || !isPart(unseen, before.map((t) => t.turn))) return wrong('a message says that turns were not seen, and they are not there')
  if (included === undefined) return { unseen }
  return Array.isArray(included) && isPart(included, unseen) ? { unseen, included } : wrong('a message says that turns went along that it did not call unseen')
}
/** The same of a try again, which says all of it, or nothing where it was told what the try before it was. By then there may be none that is unseen. */
function readRetold(before: readonly Turn[], { unseen, included, shared }: Record<string, unknown>): Pick<Attempt, 'told'> {
  if (unseen === undefined && included === undefined && shared === undefined) return {}
  if (!Array.isArray(unseen) || !isPart(unseen, before.map((t) => t.turn)) || !Array.isArray(included) || !isPart(included, unseen)) return wrong('a retry says of turns that they were not seen or went along, and they are not there')
  return { told: { unseen, included, shared: text(shared, 'what was shared') } }
}

/** One more line. Throws `Damaged`, with the state as it was, when the line does not go with those before it. */
export function take(s: State, v: unknown): void {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return wrong('a line is not an object')
  const l = v as Record<string, unknown>
  if (l.line !== s.lines + 1) wrong('a line has the number of another')
  whole(l.at, 'the time of a line')
  const provider = isProvider(l.provider) ? l.provider : wrong('a line is from nobody')
  if (s.lines === 0) {
    if (l.kind !== 'conversation' || l.v !== 1) wrong('the first line is not the start of a conversation of this version')
    if (!isConversation(l.conversation)) wrong('a conversation has no usable id')
    const project = text(l.project, 'the project')
    text(l.subject, 'the subject')
    text(l.label, 'the label')
    Object.assign(s, { lines: 1, conversation: l.conversation, project, provider })
    return
  }
  const running = runningOf(s)
  const of = (whose: ProviderId): void => {
    if (provider !== whose) wrong('a line is from another provider')
  }
  // The attempt a line is about: only the one that is under way.
  const mine = (): { turn: Turn; attempt: Attempt } => {
    if (!running || running.turn.turn !== l.turn || running.attempt.attempt !== l.attempt) return wrong('a line is about an answer that is not under way')
    of(running.turn.provider)
    return running
  }
  switch (l.kind) {
    case 'message': {
      if (running) wrong('a message came while an answer was under way')
      const turn: Turn = {
        turn: text(l.turn, 'the turn'), provider, message: text(l.message, 'the message id'), subject: text(l.subject, 'the subject'), label: text(l.label, 'the label'),
        base: whole(l.base, 'the base'), text: text(l.text, 'the message'), shared: text(l.shared, 'what was shared'), attempts: [attemptOf(0)],
        ...readTold(s.turns, l), ...(l.model === undefined ? {} : { model: text(l.model, 'the model') }),
      }
      const scope = hashIn(l.scope, 'where a message goes')
      if (scope !== undefined) turn.scope = scope
      if (s.turns.some((t) => t.turn === turn.turn || t.message === turn.message)) wrong('a message is there twice')
      s.turns.push(turn)
      break
    }
    case 'retry': {
      const turn = s.turns.at(-1)
      const last = turn?.attempts.at(-1)
      if (!turn || !last?.end || turn.turn !== l.turn || l.attempt !== last.attempt + 1 || last.end.how === 'done') return wrong('a retry of what cannot be tried again')
      of(turn.provider)
      turn.attempts.push({ ...attemptOf(last.attempt + 1), ...(last.told ? { told: last.told } : {}), ...readRetold(s.turns.slice(0, -1), l) })
      break
    }
    case 'thread': {
      const { attempt } = mine(), had = s.threads.get(provider)
      const t = (l.thread ?? {}) as Record<string, unknown>
      const thread = { id: text(t.id, 'the thread'), createdAt: whole(t.createdAt, 'the time of the thread'), tool: whole(t.tool, 'the version of the tool') }
      for (const k of ['model', 'effort', 'version']) text(l[k], `the ${k}`)
      const scope = hashIn(l.scope, 'where a thread is'), account = l.account === undefined || isSignIn(l.account) ? l.account : wrong('the account of a thread is of no form that is known')
      const as = { ...thread, ...(scope === undefined ? {} : { scope }), ...(account === undefined ? {} : { account }) }
      if (l.how === 'resumed') {
        if (had?.id !== thread.id || had.createdAt !== thread.createdAt) return wrong('a thread is gone on with that was not kept')
        // The code of before the scopes says none, and goes on with a thread that has one. Where that was is not known.
        if (scope !== undefined && had.scope !== scope) return wrong('a thread is gone on with somewhere else than where it was made')
        if (account !== undefined && had.account !== undefined && isOther(had.account, account)) return wrong('a thread is gone on with on another account')
        // Less may be said this time, and what was known of it still is. Where nothing is said, it is not known from here on.
        s.threads.set(provider, { ...as, ...(account === undefined ? {} : { account: withMore(had.account, account) }), last: had.last })
      } else if (l.how === 'new') s.threads.set(provider, { ...as, last: null })
      else wrong('a thread is neither new nor gone on with')
      attempt.thread = thread.id
      break
    }
    case 'taken': {
      const { attempt } = mine(), thread = s.threads.get(provider)
      if (!thread || attempt.taken !== null) return wrong('a message was taken with no thread, or twice')
      attempt.taken = thread.last = text(l.id, "the provider's turn")
      break
    }
    case 'event': {
      const heard = readEvent(l.event)
      if (!heard.ok) return wrong(heard.why)
      const e = heard.event
      if (e.project !== s.project || e.conversation !== s.conversation) wrong('an event is of another conversation')
      if (!running || e.turn !== running.turn.turn || e.attempt !== running.attempt.attempt) return wrong('an event is about an answer that is not under way')
      of(running.turn.provider)
      const a = running.attempt
      if (e.seq !== a.next || a.closed) wrong('an event is out of its place')
      if (a.stopping && (e.type === 'say' || e.type === 'propose')) wrong('an event came after the stop')
      a.next++
      if (e.type === 'say') a.said += e.text
      if (e.type === 'done' || e.type === 'failed' || e.type === 'cancelled') a.closed = e.type
      break
    }
    case 'note':
      mine()
      if (!known(NOTES, l.what)) wrong('a note this version does not know')
      text(l.words, 'the words of a note')
      break
    case 'stopping':
      mine().attempt.stopping = true
      break
    case 'ended': {
      const { attempt } = mine()
      const end = readEnd(l)
      if (attempt.closed ? end.how !== attempt.closed : end.how === 'done') wrong('an end is not the one the last event says')
      attempt.end = end
      break
    }
    case 'new thread':
      if (running) wrong('a new thread was asked for while an answer was under way')
      s.threads.delete(provider)
      s.fresh.set(provider, { turns: s.turns.length, attempts: s.turns.at(-1)?.attempts.length ?? 0 })
      break
    case 'cut':
      of(s.provider)
      if (l.of !== s.lines) wrong('a line says that another was cut short, and it was not')
      if (l.from !== undefined && whole(l.from, 'the first line that was cut') >= s.lines) wrong('a line says that more were cut short, and does not say which')
      break
    default:
      wrong('a line of a kind this version does not know')
  }
  s.lines++
}

/**
 * What a file holds. Lines that cannot be read count as cut short when they are the last ones, or when
 * the one after them says so of all of them: a crash can cut the line that says it, too. Then they are
 * passed over. Anything else that does not go is damage.
 *   `cut`: the first of the last lines that nothing has said yet, or 0.
 *   `open`: the file does not end with the end of a line.
 *   `lines`: each as it is in the file, or null for one that was cut short.
 */
export function readLines(content: Uint8Array): { state: State; lines: (string | null)[]; cut: number; open: boolean } {
  const rows: Uint8Array[] = []
  for (let at = 0, to = 0; to >= 0; at = to + 1) {
    to = content.indexOf(10, at)
    rows.push(content.subarray(at, to < 0 ? undefined : to))
  }
  // Bytes that are no text are not read as another text.
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const lines: (string | null)[] = []
  const open = rows.at(-1)!.length > 0
  if (!open) rows.pop()
  const state = nothing()
  let cut = 0
  for (const [i, bytes] of rows.entries()) {
    let row: string
    let v: unknown
    try {
      row = decoder.decode(bytes)
      v = JSON.parse(row)
    } catch {
      if (i === 0) wrong('its first line cannot be read')
      cut ||= i + 1
      state.lines++
      lines.push(null)
      continue
    }
    const l = v as { kind?: unknown; from?: unknown; of?: unknown } | null
    const says = l?.kind === 'cut'
    if (cut && (!says || (l.from ?? l.of) !== cut)) wrong(`line ${cut} cannot be read`)
    if (!cut && says) wrong(`line ${i + 1} says that a line was cut short, and it was not`)
    cut = 0
    try {
      take(state, v)
    } catch (e) {
      wrong(`line ${i + 1}: ${(e as Error).message}`)
    }
    lines.push(row)
  }
  if (!state.lines) wrong('it is empty')
  return { state, lines, cut, open }
}
