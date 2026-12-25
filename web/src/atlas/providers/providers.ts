// Who can answer, as the server lists them, and the person's choice among them. Pure.
//
// THE PAGE KNOWS NO VENDOR. Names, places and what each can do come from the list. An id is only ever compared.
//
// NOTHING CROSSES UNSEEN. Each provider has a thread of its own and knows only what is in that. Before the next
// message goes to one that has not seen all of this conversation, the person sees the exact text and says yes to
// that text. Whatever changes meanwhile makes it an old one, and an old one cannot be sent.

export type Provider = {
  id: string; name: string
  /** Where it goes, in a word or two, and in full. */
  at: string; goes: string
  kind: 'script' | 'model'
  model: string | null
  can: { propose: boolean; stop: boolean; resume: boolean }
  ready: boolean; why: string
}
export type Providers = { all: readonly Provider[]; first: string | null }

type Fields = Record<string, unknown>
const fields = (v: unknown): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Fields : {})
const text = (v: unknown, most = 4000): v is string => typeof v === 'string' && v.length <= most
const ID = /^[a-z][a-z0-9-]{0,39}$/

function readOne(v: unknown): Provider | null {
  const p = fields(v), can = fields(p.can), { id, name, at = '', goes, kind, model = null, why = '' } = p
  if (typeof id !== 'string' || !ID.test(id) || !text(name, 60) || !name.trim() || !text(at, 60) || !text(goes) || !text(why)) return null
  if ((kind !== 'script' && kind !== 'model') || !(model === null || text(model, 100))) return null
  // What is not said to be there is not there.
  return { id, name, at, goes, kind, model, why, ready: p.ready === true, can: { propose: can.propose === true, stop: can.stop === true, resume: can.resume === true } }
}
/** The server's list, or null when it is not one: part of a list would leave somebody out without a word. */
export function readProviders(v: unknown): Providers | null {
  const { providers, first } = fields(v)
  if (!Array.isArray(providers) || providers.length > 40) return null
  const all = providers.map(readOne)
  if (!all.every((p) => p !== null) || new Set(all.map((p) => p.id)).size !== all.length) return null
  return { all, first: all.find((p) => p.id === first)?.id ?? null }
}

/** What would go out, as the server says it. There is no text and no digest without a message. Turns are the oldest first. */
export type Shown = { shared: string | null; digest: string | null; thread: 'new' | 'resumed'; unseen: readonly string[]; included: readonly string[] }
export function readShown(v: unknown, to: string): Shown | null {
  const { provider, shared, digest, thread, unseen, included = [] } = fields(v)
  const turns = (v: unknown): v is string[] => Array.isArray(v) && v.every((t) => text(t, 200)) && new Set(v).size === v.length
  if (provider !== to || (thread !== 'new' && thread !== 'resumed') || !turns(unseen) || !turns(included)) return null
  // In the order of the conversation, and none that was not named as unseen.
  if (unseen.filter((t) => included.includes(t)).join('\n') !== included.join('\n')) return null
  if (shared === null && digest === null) return { shared, digest, thread, unseen, included }
  return text(shared, 1_000_000) && typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest) ? { shared, digest, thread, unseen, included } : null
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
/** The person looks at what would cross. The text is to be asked for, under the number in `asked`. */
export const open = (c: Choice): Choice => (c.to === null ? c : ask(c, { ticks: [], shown: null, asked: null, why: '' }))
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
  // A turn that has been seen meanwhile needs no tick. Any other difference is another text than was asked for.
  const ticks = x.ticks.filter((t) => shown.unseen.includes(t))
  if (ticks.join('\n') !== shown.included.join('\n')) return not('The text is not the one that was asked for.')
  return { ...c, crossing: { ticks, shown, asked: null, why: '' } }
}
/** What a yes to the text in sight sends along with the message, or null while there is no such text. */
export function yes(c: Choice): { provider: string; include: readonly string[]; digest: string } | null {
  const x = c.crossing, digest = x?.shown?.digest
  return c.to !== null && x?.shown && digest && x.asked === null && !x.why ? { provider: c.to, include: x.shown.included, digest } : null
}
