// The person's choice among those who can answer, and their yes to what goes along. Pure. Who can answer is the
// server's list (`talk/who.ts`): names, places and what each can do come from there, and an id is only ever compared.
//
// NOTHING CROSSES UNSEEN. Each provider has a thread of its own and knows only what is in that. Before the next
// message goes to one that has not seen all of this conversation, the person sees the exact text and says yes to
// that text. Whatever changes meanwhile makes it an old one, and an old one cannot be sent.

import type { Answerer } from '../talk/who.ts'

export type Provider = Answerer

type Fields = Record<string, unknown>
const fields = (v: unknown): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Fields : {})
const text = (v: unknown, most: number): v is string => typeof v === 'string' && v.length <= most

/** What would go out, as the server says it. There is no text and no digest without a message. Turns are the oldest first. */
export type Shown = { shared: string | null; digest: string | null; thread: 'new' | 'resumed'; unseen: readonly string[]; included: readonly string[]
  /** It would go on in a thread of which nobody can say that it is of the account that is signed in now. */
  doubt?: true
}
export function readShown(v: unknown, to: string): Shown | null {
  const { provider, shared, digest, thread, unseen, included = [], account } = fields(v), doubt = account === 'not known' && thread === 'resumed' ? { doubt: true as const } : {}
  const turns = (v: unknown): v is string[] => Array.isArray(v) && v.every((t) => text(t, 200)) && new Set(v).size === v.length
  if (provider !== to || (thread !== 'new' && thread !== 'resumed') || !turns(unseen) || !turns(included)) return null
  // In the order of the conversation, and none that was not named as unseen.
  if (unseen.filter((t) => included.includes(t)).join('\n') !== included.join('\n')) return null
  if (shared === null && digest === null) return { shared, digest, thread, unseen, included, ...doubt }
  return text(shared, 1_000_000) && typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest) ? { shared, digest, thread, unseen, included, ...doubt } : null
}

export type Crossing = {
  /** Turns the person ticked to go along. None is ever ticked for them. */
  ticks: readonly string[]
  /** The last text that was shown. It counts only while nothing is being asked and nothing went wrong. */
  shown: Shown | null
  /** The number of the question that is out, or null. */
  asked: number | null
  why: string
}
export type Choice = {
  /** Who gets the next message. An answer under way stays with who writes it. */
  to: string | null
  crossing: Crossing | null
  asks: number
}
export const start = (to: string | null): Choice => ({ to, crossing: null, asks: 0 })
const ask = (c: Choice, crossing: Crossing): Choice => ({ ...c, asks: c.asks + 1, crossing: { ...crossing, asked: c.asks + 1, why: '' } })

/** Another one for the next message. What was ticked was for the one before, and goes with it. */
export const choose = (c: Choice, to: string): Choice => (to === c.to ? c : { ...c, to, crossing: null })
/** The person looks at what would cross. The text is to be asked for, under the number in `asked`. `ticks`: what they ticked for this very message, where only another question came up. */
export const open = (c: Choice, ticks: readonly string[] = []): Choice => (c.to === null ? c : ask(c, { ticks, shown: null, asked: null, why: '' }))
export const leave = (c: Choice): Choice => (c.crossing ? { ...c, crossing: null } : c)
/** The words, the design or anything else that goes along is not what it was. */
export const changed = (c: Choice): Choice => (c.crossing ? ask(c, c.crossing) : c)
export function tick(c: Choice, turn: string, on: boolean): Choice {
  const x = c.crossing, unseen = x?.shown?.unseen ?? []
  if (!x || !unseen.includes(turn) || x.ticks.includes(turn) === on) return c
  return ask(c, { ...x, ticks: unseen.filter((t) => (t === turn ? on : x.ticks.includes(t))) })
}
/** The answer to the question with this number. One to an earlier question changes nothing. */
export function answered(c: Choice, asked: number, reply: unknown, why = ''): Choice {
  const x = c.crossing
  if (!x || x.asked !== asked || c.to === null) return c
  const shown = readShown(reply, c.to), not = (why: string): Choice => ({ ...c, crossing: { ...x, asked: null, why } })
  if (!shown) return not(why || 'The text could not be had.')
  const ticks = x.ticks.filter((t) => shown.unseen.includes(t))
  // Without a message there is no text yet, and nothing in it. What was ticked waits for it.
  if (shown.shared === null) return { ...c, crossing: { ticks, shown, asked: null, why: '' } }
  // A turn that has been seen meanwhile needs no tick. Any other difference is another text than was asked for.
  if (ticks.join('\n') !== shown.included.join('\n')) return not('The text is not the one that was asked for.')
  return { ...c, crossing: { ticks, shown, asked: null, why: '' } }
}
/** Some of what was ticked has been seen by now, so the text is to be asked for with the rest. The same choice where that is not so. */
export function fewer(c: Choice, asked: number, unseen: readonly string[]): Choice {
  const x = c.crossing, ticks = x?.ticks.filter((t) => unseen.includes(t)) ?? []
  return x?.asked === asked && ticks.length < x.ticks.length ? ask(c, { ...x, ticks }) : c
}
/** A yes, as a message carries it: which turns go along, of which the person was told, and the very text. `goOn`: also in a thread whose account nobody can check. */
export type Along = { include: readonly string[]; unseen: readonly string[]; digest: string; goOn?: true }
/** The yes to the text in sight, and whom it is for, or null while there is no such text. */
export function yes(c: Choice): { provider: string; along: Along } | null {
  const x = c.crossing, digest = x?.shown?.digest
  return c.to !== null && x?.shown && digest && x.asked === null && !x.why ? { provider: c.to, along: { include: x.shown.included, unseen: x.shown.unseen, digest, ...(x.shown.doubt ? { goOn: true as const } : {}) } } : null
}
