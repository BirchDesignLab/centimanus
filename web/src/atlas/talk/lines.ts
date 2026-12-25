// What the lines of a conversation come to: the text of the thread, and the next design. Pure.
//
// The thread is made from the journal's lines and from nothing else, so it reads the same after a reload.
// The design takes the same lines, but only those after the last one that was saved with it (`session.ts`).
import { ask, find, hear, readEvent, retry, told } from '../../../../atlas/src/canvas/index.ts'
import type { Design, Turns } from '../../../../atlas/src/canvas/index.ts'
import type { Line, ProviderId } from '../../../../talk/src/lines.ts'

export type { Line, ProviderId }

/** `stopping`: a stop was asked for, and nothing more is let in. `broken off`: it stopped with nobody saying it was over. */
export type AnswerState = 'arriving' | 'stopping' | 'done' | 'failed' | 'cancelled' | 'broken off'
export type Answer = {
  attempt: number; text: string; state: AnswerState
  /** Why it did not come whole, in words, and the transport's short name for it. */
  why: string; problem: string | null
  /** Proposals that came with it. */
  proposals: number
  notes: string[]
  /** What this try was given, where its line says so. Where it does not, that is what the try before it was given. */
  shared?: string
}
/** One message, with its answers: the last is the one that counts, those before it were tried again. */
export type Said = { turn: string; provider: ProviderId; message: string; label: string; text: string; shared: string; answers: Answer[]
  /** The place it went to, where the line says so: see `Answerer`. */
  scope?: string
}
/** The exact texts that went out for a message, each with the tries it was for, from 1. One text for tries that follow each other. */
export function givenTo(s: Said): { from: number; to: number; shared: string }[] {
  const all = [{ from: 1, to: 1, shared: s.shared }]
  for (const [i, a] of s.answers.entries()) {
    const last = all.at(-1)!
    if (a.shared === undefined || a.shared === last.shared) last.to = i + 1
    else all.push({ from: i + 1, to: i + 1, shared: a.shared })
  }
  return all
}
export type Heard = {
  /** The last line that was read. */
  line: number
  /** Who the conversation is with: who had its last message, or who it began with. */
  provider: ProviderId | null
  turns: Said[]
  /** What the last thread line of that one said, and nothing worked out from anything else. */
  thread: { how: 'new' | 'resumed'; model: string } | null
}
export const nothing: Heard = { line: 0, provider: null, turns: [], thread: null }

/** A line from the server, or null for what is none. `take` in talk/src has held it to those before it. */
export function readLine(v: unknown): Line | null {
  try {
    const l = typeof v === 'string' ? JSON.parse(v) as unknown : v
    if (typeof l !== 'object' || l === null) return null
    const { line, kind } = l as { line?: unknown; kind?: unknown }
    return Number.isSafeInteger(line) && (line as number) > 0 && typeof kind === 'string' ? l as Line : null
  } catch { return null }
}

const answer = (attempt: number): Answer => ({ attempt, text: '', state: 'arriving', why: '', problem: null, proposals: 0, notes: [] })

/** The conversation with one more line. A line that was read already changes nothing. */
export function read(h: Heard, l: Line): Heard {
  if (l.line <= h.line) return h
  const next: Heard = { ...h, line: l.line }
  /** The answer a line is about, changed. */
  const on = (turn: string, attempt: number, to: (a: Answer) => Partial<Answer>): Heard => ({
    ...next, turns: next.turns.map((t) => (t.turn !== turn ? t : { ...t, answers: t.answers.map((a) => (a.attempt !== attempt ? a : { ...a, ...to(a) })) })),
  })
  switch (l.kind) {
    case 'conversation': return { ...next, provider: l.provider }
    case 'message': {
      const { turn, provider, message, label, text, shared, scope } = l
      return { ...next, provider, thread: provider === h.provider ? h.thread : null, turns: [...h.turns, { turn, provider, message, label, text, shared, answers: [answer(0)], ...(scope === undefined ? {} : { scope }) }] }
    }
    case 'retry': return { ...next, turns: h.turns.map((t) => (t.turn === l.turn ? { ...t, answers: [...t.answers, { ...answer(l.attempt), ...(l.shared === undefined ? {} : { shared: l.shared }) }] } : t)) }
    case 'thread': return { ...next, thread: { how: l.how, model: l.model } }
    case 'new thread': return l.provider === h.provider ? { ...next, thread: null } : next
    case 'event': {
      const e = l.event
      // An answer that is over, or was asked for to stop, says no more. The journal holds to that too.
      if (h.turns.find((t) => t.turn === e.turn)?.answers.find((a) => a.attempt === e.attempt)?.state !== 'arriving') return next
      return e.type === 'say' ? on(e.turn, e.attempt, (a) => ({ text: a.text + e.text })) : e.type === 'propose' ? on(e.turn, e.attempt, (a) => ({ proposals: a.proposals + 1 })) : next
    }
    case 'note': return on(l.turn, l.attempt, (a) => ({ notes: [...a.notes, l.words] }))
    case 'stopping': return on(l.turn, l.attempt, () => ({ state: 'stopping' }))
    case 'ended': return on(l.turn, l.attempt, () => ({ state: l.how, why: l.how === 'done' ? '' : l.words, problem: 'problem' in l ? l.problem : null }))
    default: return next
  }
}

export type At = { turn: string; attempt: number }
/** The answer that is being written, by the journal. */
export function running(h: Heard): At | null {
  const turn = h.turns.at(-1), last = turn?.answers.at(-1)
  return turn && last && (last.state === 'arriving' || last.state === 'stopping') ? { turn: turn.turn, attempt: last.attempt } : null
}
/** What a retry would be: the last message, unless its answer is whole or still being written. */
export function next(h: Heard): At | null {
  const turn = h.turns.at(-1), last = turn?.answers.at(-1)
  return turn && last && !running(h) && last.state !== 'done' ? { turn: turn.turn, attempt: last.attempt + 1 } : null
}

/** The design with a turn at this attempt, asked again as often as that takes. */
export function again(d: Design, { turn, attempt }: At): Design {
  let to = d
  for (let t = find(to.turns, turn); t && t.attempt < attempt; t = find(to.turns, turn)) {
    const more = retry(to, turn)
    if (more === to) break
    to = more
  }
  return to
}

/** The design with one more line. `ask` goes before the first event of its turn: the message's line does. */
export function onto(d: Design, l: Line): Design {
  switch (l.kind) {
    case 'message': return ask(d, l.turn)
    case 'retry': return again(d, l)
    case 'event': {
      const e = readEvent(l.event)
      return e.ok ? hear(d, e.event).design : d
    }
    // The end to go by. Done and failed have an event of the contract, which has been heard by now. The words of one
    // that broke off are the server's own sentence, never what a provider said.
    case 'ended': {
      const at = { turn: l.turn, attempt: l.attempt }
      return l.how === 'broken off' ? told(d, { ...at, what: 'lost', why: l.words }) : l.how === 'cancelled' ? told(d, { ...at, what: 'cancelled' }) : d
    }
    default: return d
  }
}

/**
 * A stop or a retry that the design knew at once and that did not hold: the design as the journal has it.
 * Both change the turns alone, and so does all that came since, which was late to them. So the turns go
 * back and the lines that came since are heard again. What the person did meanwhile is not in the turns,
 * but for one thing: a turn they kept or put away since is settled, and stays as it is.
 */
export function takeBack(d: Design, turn: string, before: Turns, since: readonly Line[]): Design {
  return find(d.turns, turn)?.settled ? d : since.reduce(onto, { ...d, turns: before })
}

/**
 * What the design took of an answer that is whole by the journal, by its own word.
 * `whole`     All of it.                      `gone`  The turn left the design long ago, with what it brought in it.
 * `stopped`   What came before a stop, or before it was kept or put away.
 * `stale`     Nothing: it was written for another revision than the kept one.
 * `long`      What came before it was longer than the design takes.
 * `part`      Not all of it, for a reason of another kind.
 */
export type Took = 'whole' | 'gone' | 'stopped' | 'stale' | 'long' | 'part'
export function took(d: Design | null, turn: string, a: Answer): Took {
  const t = d ? find(d.turns, turn) : undefined
  if (!t) return 'gone'
  if (t.attempt !== a.attempt) return 'part'
  return t.end === 'whole' || t.end === 'stale' ? t.end : t.end === 'cancelled' ? 'stopped' : t.end === 'failed' ? 'long' : 'part'
}
