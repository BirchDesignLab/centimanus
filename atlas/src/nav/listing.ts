// What a source can show now, held beside a place. It is only ever read: a place that is missing stays
// where it is, and when the thing is listed again there is nothing to mend.

import { isRevision, keyOf, parseKey } from '../ids.ts'
import type { Ref } from '../ids.ts'
import { above, areaTo } from './place.ts'
import type { Place } from './place.ts'

/**
 * `at`: when it was read. `complete`: false when a source could not be read or was cut. `keys`: keyOf
 * of every ref it can show now. `heads`: from the key of a change without a revision to the full
 * commit id that is its head now.
 */
export type Listing = { at: number; complete: boolean; keys: string[]; heads: Record<string, string> }

export type Standing = {
  ref: Ref
  /** `unknown`: there is no listing, or an incomplete one without it. */
  is: 'there' | 'missing' | 'unknown'
  /** Of a missing ref, the deepest thing above it that is there. To offer, never to go to. */
  nearest: Ref | null
  /** The head of its change now, and whether that is another revision than the ref's. Null when not known, or when it has no change. */
  head: { now: string; moved: boolean } | null
}

function isListing(value: unknown): value is Listing {
  if (typeof value !== 'object' || value === null) return false
  const { at, complete, keys, heads } = value as Record<string, unknown>
  return Number.isFinite(at) && typeof complete === 'boolean' && Array.isArray(keys) && typeof heads === 'object' && heads !== null && !Array.isArray(heads)
}

function headOf(ref: Ref, { heads }: Listing): Standing['head'] {
  if (ref.kind === 'project' || ref.kind === 'area') return null
  const key = keyOf({ kind: 'change', project: ref.project, change: ref.change })
  const now: unknown = Object.hasOwn(heads, key) ? heads[key] : undefined
  if (typeof now !== 'string' || !isRevision(now)) return null
  return { now, moved: ref.revision !== undefined && ref.revision !== now }
}

function standingOf(ref: Ref, area: string | null, listing: Listing | null): Standing {
  if (listing === null) return { ref, is: 'unknown', nearest: null, head: null }
  const listed = (r: Ref): boolean => listing.keys.includes(keyOf(r))
  const head = headOf(ref, listing)
  if (listed(ref)) return { ref, is: 'there', nearest: null, head }
  if (!listing.complete) return { ref, is: 'unknown', nearest: null, head }
  let up = above(ref, area)
  while (up !== undefined && !listed(up)) up = above(up, area)
  return { ref, is: 'missing', nearest: up ?? null, head }
}

/** How the ref in focus and the selection stand in a listing, each on its own. */
export function standing(place: Place, listing: Listing | null): { focus: Standing; selection: Standing | null } {
  const { ref, area, selection } = place
  const heard = isListing(listing) ? listing : null
  return {
    focus: standingOf(ref, area, heard),
    selection: selection === null ? null : standingOf(selection, areaTo(place, selection), heard),
  }
}

const keysIn = (l: Listing): string[] => [...new Set(l.keys.filter((k) => typeof k === 'string' && parseKey(k) !== undefined))].sort()
const headsIn = (l: Listing): string[] => Object.entries(l.heads).filter(([, now]) => typeof now === 'string').map(([key, now]) => `${key} ${now}`).sort()
const textOf = (l: Listing): string => JSON.stringify([keysIn(l), headsIn(l)])

/**
 * Which of two listings to hold: the later one. Of two from one moment the complete one, then the one
 * that shows more, then the one whose text sorts last: no better, but the same one whichever came
 * first. What is not a listing is let go.
 */
export function latest(held: Listing | null, came: unknown): Listing | null {
  if (!isListing(came)) return held
  if (!isListing(held)) return came
  if (came.at !== held.at) return came.at > held.at ? came : held
  if (came.complete !== held.complete) return came.complete ? came : held
  const more = keysIn(came).length - keysIn(held).length
  if (more !== 0) return more > 0 ? came : held
  return textOf(came) > textOf(held) ? came : held
}
