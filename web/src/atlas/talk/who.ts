// Who can answer, as the server lists them, and what a thread says of them. Pure.
//
// The page knows nobody by name. What it shows and offers comes from the list: the name, where the text goes,
// and what that one can. So one more there needs nothing here. An id that is not in the list is somebody
// who answered once: it is shown as it is and cannot be sent to.
import type { Heard, ProviderId } from './lines.ts'
import type { Notice } from './words.ts'

export type Answerer = {
  id: ProviderId; name: string; kind: 'script' | 'model'
  /** Where the text goes, in a word or two, and the adapter's own sentences on who gets it and where it stays. */
  at: string; goes: string
  model: string | null
  /** One word for where that is and whose, as the server has it: another word is another place, under whatever id. Empty where it is not said. */
  scope: string
  can: { propose: boolean; stop: boolean; resume: boolean }
  ready: boolean; why: string
}
/** `first` is whom a new conversation starts with. `why` says why there is nobody. */
export type Listed = { all: readonly Answerer[]; first: ProviderId | null; why: string }
/** Who gets the next message. */
export type Who = { provider: ProviderId | null; ready: boolean; why: string }

const text = (v: unknown): v is string => typeof v === 'string'
/** Whether this can be somebody's id. The server says `none` where there is nobody. */
export const isId = (v: unknown): v is ProviderId => text(v) && v !== 'none' && /^[a-z][a-z0-9-]{0,39}$/.test(v)

function answerer(v: unknown): Answerer[] {
  const { id, name, kind, at, model, goes, scope, can, ready, why } = (v ?? {}) as Record<string, unknown>
  if (!isId(id) || !text(name) || !name || (kind !== 'script' && kind !== 'model') || !text(at) || !text(goes) || !(model === null || text(model)) || typeof can !== 'object' || !can) return []
  // What is not said is a no.
  const may = can as Record<string, unknown>
  return [{ id, name, kind, at, model, goes, scope: text(scope) ? scope : '', can: { propose: may.propose === true, stop: may.stop === true, resume: may.resume === true }, ready: ready === true, why: text(why) ? why : '' }]
}
/** The server's answer as a list. One that cannot be read is left out, since nobody could say who gets the message. */
export function readListed(v: Record<string, unknown>): Listed {
  const said = Array.isArray(v.providers) ? v.providers as unknown[] : null, all = said?.flatMap(answerer) ?? []
  const first = all.find((a) => a.id === v.first)?.id ?? null
  return { all, first, why: first !== null ? '' : text(v.why) && said ? v.why : 'What the server said of who answers cannot be read.' }
}

export const one = (list: Listed | null, id: ProviderId | null): Answerer | undefined => list?.all.find((a) => a.id === id)

/**
 * Who gets the next message of a conversation that is with `mine`: they, while they are there. A new one is with nobody
 * yet, and starts with the first. Nobody takes the place of one that has gone but whom the person chooses.
 */
export function whoFor(list: Listed, mine: ProviderId | null): Who {
  if (mine !== null && list.all.length && !one(list, mine)) return { provider: mine, ready: false, why: `${mine} is not here any more.` }
  const is = one(list, mine) ?? one(list, list.first)
  return is ? { provider: is.id, ready: is.ready, why: is.why } : { provider: null, ready: false, why: list.why }
}
/** The list with one of them out for now, by what a refusal said. */
export const without = (list: Listed | null, id: ProviderId | null, why: string): Listed =>
  (list && one(list, id) ? { ...list, all: list.all.map((a) => (a.id === id ? { ...a, ready: false, why } : a)) } : { all: [], first: null, why })

/** Whom a request is for, and at which place, so that the server refuses it where that is another by now. */
export const toOne = (provider: ProviderId, scope: string | undefined): { provider: ProviderId; scope?: string } => (scope ? { provider, scope } : { provider })

export const nameOf = (list: Listed | null, id: ProviderId): string => one(list, id)?.name ?? id
/** How one is called in the middle of a sentence. A script is a thing, and has a "the". */
const called = (a: Answerer): string => (a.kind === 'script' ? `the ${a.name[0]!.toLowerCase()}${a.name.slice(1)}` : a.name)

/** Who it is, always in the head of the thread. Of a model, whether its thread is new, by its own line and nothing else. */
export function whoIs(list: Listed | null, id: ProviderId, thread: Heard['thread']): string {
  const name = nameOf(list, id)
  if (one(list, id)?.kind === 'script') return `${name}, no model is called`
  return thread ? `${name}, ${thread.how === 'new' ? 'a new thread' : 'the same thread, resumed'}` : name
}

/** Who had the last message is not here any more, and others are: the person says who goes on, or begins another conversation. */
export function strangers(mine: ProviderId | null, list: Listed | null): Notice | null {
  if (!mine || !list?.all.length || one(list, mine)) return null
  const now = list.all.map(called), last = now.pop()!
  return { says: `This conversation is with ${mine}, and now ${now.length ? `${now.join(', ')} and ${last} answer` : `${last} answers`}. Choose who goes on with it.`, way: 'another' }
}
