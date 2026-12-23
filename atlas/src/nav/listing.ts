// What a source can show now, held beside a place. It is only ever read: a place that is missing stays
// where it is, and when the thing is listed again there is nothing to mend.

import { isRevision, keyOf } from '../ids.ts'
import type { Ref } from '../ids.ts'
import { above, areaTo } from './place.ts'
import type { Place } from './place.ts'

/**
 * `at`: when it was read. `complete`: every area, change, revision, run and result there is of the
 * projects it lists is in it, so what is not in it is gone; false when a source is of less than that,
 * could not be read or was cut. `keys`: keyOf of every ref it can show now. `heads`: from the key of a change without a revision to the full
 * commit id that is its head now.
 */
export type Listing = { at: number; complete: boolean; keys: string[]; heads: Record<string, string> }

export type Standing = {
  ref: Ref
  /** The head of its change now, and whether that is another revision than the ref's. Null when not known, or when it has no change. */
  head: { now: string; moved: boolean } | null
} & (
  /** `unknown`: it is not listed, and there is no complete listing of its project to say it is gone. */
  | { is: 'there' | 'unknown'; nearest: null }
  /** `nearest`: the deepest thing above it that is there. To offer, never to go to. */
  | { is: 'missing'; nearest: Ref }
)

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
  // A listing without the project is of something else, and says nothing about this.
  const project: Ref = { kind: 'project', project: ref.project }
  if (!listing.complete || !listed(project)) return { ref, is: 'unknown', nearest: null, head }
  let nearest = above(ref, area) ?? project
  while (!listed(nearest)) nearest = above(nearest, area) ?? project
  return { ref, is: 'missing', nearest, head }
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

/**
 * Which of two listings to hold: the later one. Of two from one moment a complete one wins over an
 * incomplete one, and else the one held stays. What is not a listing is let go.
 */
export function latest(held: Listing | null, came: unknown): Listing | null {
  if (!isListing(came)) return held
  if (!isListing(held)) return came
  if (came.at !== held.at) return came.at > held.at ? came : held
  return came.complete && !held.complete ? came : held
}
