// What the browser keeps of an atlas's conversations, as text. Pure. `keeper.ts` writes and reads it.
//
// Each thing that changes on its own has a key of its own: the list, what is typed, a message on its way,
// and each conversation. So a letter typed does not write a design, and a design that is large or cannot be
// read costs nobody the others.
//
// A design, the number of the last line it has heard and the picked piece are written together, always.
// So the journal's lines after that number, and no others, are what a page that comes back still has to hear.
import type { Brief } from '../../../../atlas/src/canvas/index.ts'
import type { Along } from '../providers/providers.ts'
import type { ProviderId } from './lines.ts'
import { isId } from './who.ts'

const PLACE = 'centimanus.atlas.talk.v2.'
export const keysOf = (atlas: string) => ({
  list: PLACE + 'list.' + atlas, draft: PLACE + 'draft.' + atlas, to: PLACE + 'to.' + atlas, sending: PLACE + 'sending.' + atlas,
  talk: (conversation: string): string => `${PLACE}talk.${atlas}.${conversation}`,
  /** Where one that cannot be read is put. */
  aside: (key: string, at: number): string => `centimanus.atlas.talk.aside.${at}.${key.slice(PLACE.length)}`,
  /** One record for everything, as a build that nobody has kept wrote it. */
  old: 'centimanus.atlas.talk.v1.' + atlas,
})

export type View = 'map' | 'design'
/** A conversation in the list: what it began with, and when. */
export type Named = { conversation: string; about: string; at: number }
export type Listed = { v: 2; project: string; current: string | null; talks: readonly Named[] }
export type Talked = Named & {
  v: 2
  /** Another word each time a person's change is in it. Lines alone leave it, since the journal has them. */
  hand: string
  /** The last line that is in the design. */
  line: number
  project: string
  /** `save` of the design. */
  design: string; picked: string | null
  view: View
  /** The page has turned to the design by itself, or the person chose before it could. It does so once. */
  shown: boolean
}
/** A message as it was sent, whole, so that the same one can be sent again. */
export type Sending = {
  /** Whom it is for, and nobody else ever gets it. Null in one that a page of before kept: that did not say. */
  provider: ProviderId | null
  message: string; text: string; subject: string; label: string; base: number
  design: { brief: Brief; picked: string | null } | null
  conversation: string | null
  /** The place it was for, where the server said one: see `Answerer`. */
  scope?: string
  /** The person's yes to what goes along, where whom it is for had not seen all of the conversation. */
  along?: Along
}
/** Whom the person chose for the next message, and of which conversation. Null is one that is not begun. */
export type Chosen = { conversation: string | null; to: ProviderId }

const text = (v: unknown): v is string => typeof v === 'string'
const whole = (v: unknown): boolean => Number.isSafeInteger(v) && (v as number) >= 0
const maybe = (v: unknown): boolean => v === null || text(v)
const isNamed = (t: Named): boolean => text(t.conversation) && text(t.about) && whole(t.at)
/** What a text says, or null when it is not what it should be. */
function decode<T>(raw: string, is: (v: T) => boolean): T | null {
  try {
    const v = JSON.parse(raw) as T
    return is(v) ? v : null
  } catch { return null }
}

export const encodeList = (l: Omit<Listed, 'v'>): string => JSON.stringify({ v: 2, project: l.project, current: l.current, talks: l.talks } satisfies Listed)
export const decodeList = (raw: string, project: string): Listed | null => decode<Listed>(raw, (l) =>
  l.v === 2 && l.project === project && maybe(l.current) && l.talks.every(isNamed) && new Set(l.talks.map((t) => t.conversation)).size === l.talks.length)

export const encodeTalk = ({ hand, line, ...t }: Omit<Talked, 'v'>): string => JSON.stringify({ v: 2, hand, line, ...t } satisfies Talked)
/** The design in it is read by `load`. */
export const decodeTalk = (raw: string, project: string): Talked | null => decode<Talked>(raw, (t) =>
  t.v === 2 && t.project === project && isNamed(t) && text(t.hand) && whole(t.line) && text(t.design) && maybe(t.picked) && (t.view === 'map' || t.view === 'design') && typeof t.shown === 'boolean')
/** Whose change a record has and how far it goes, without reading the design in it. */
export function markOf(raw: string | null): { hand: string; line: number } | null {
  const [, hand, line] = /^\{"v":2,"hand":"([^"\\]*)","line":(\d+),/.exec(raw?.slice(0, 300) ?? '') ?? []
  return hand === undefined ? null : { hand, line: Number(line) }
}

export const encodeChosen = ({ conversation, to }: Chosen): string => JSON.stringify({ conversation, to })
export const decodeChosen = (raw: string): Chosen | null => decode<Chosen>(raw, (c) => maybe(c.conversation) && isId(c.to))

const isAlong = (a: Along): boolean => [a.include, a.unseen].every((l) => Array.isArray(l) && l.every(text)) && text(a.digest)
/** A yes to go on in a thread that cannot be checked is for this page alone, and is not kept. */
export const encodeSending = (s: Sending): string => JSON.stringify(s.along ? { ...s, along: { include: s.along.include, unseen: s.along.unseen, digest: s.along.digest } } : s)
export function decodeSending(raw: string): Sending | null {
  const kept = decode<Omit<Sending, 'provider'> & { provider?: ProviderId | null }>(raw, (s) => (s.provider == null || isId(s.provider))
    && [s.message, s.text, s.subject, s.label].every(text) && whole(s.base) && maybe(s.conversation) && (s.design === null || (typeof s.design === 'object' && typeof s.design.brief === 'object' && maybe(s.design.picked)))
    && (s.scope === undefined || text(s.scope)) && (s.along === undefined || isAlong(s.along)))
  return kept && { ...kept, provider: kept.provider ?? null }
}
