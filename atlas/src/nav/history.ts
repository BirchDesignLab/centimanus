// The places somebody was, where in them they are, and the place they left for the overview. Every
// move takes a state and gives the next one; one that changes nothing gives back the state it got.

import { sameRef } from '../ids.ts'
import type { Ref } from '../ids.ts'
import { above, areaTo, placeOf, samePlace } from './place.ts'
import type { Given, Place } from './place.ts'

/** The place left for the overview, as it was last seen, and where in the history it is: null once it was dropped from there. */
export type Left = { readonly place: Place; readonly at: number | null }

export type Nav = {
  readonly places: readonly Place[]
  readonly at: number
  readonly left: Left | null
}

export const start = (ref: Ref, given?: Given): Nav => ({ places: [placeOf(ref, given)], at: 0, left: null })

export const here = (nav: Nav): Place => nav.places[nav.at] as Place

// What was ahead is dropped. Going on from the very place that was left means its person is back on
// it, so that detour is over; if the place itself was ahead, only the memory of it is kept.
function enter(nav: Nav, place: Place): Nav {
  let { left } = nav
  if (left !== null && left.at !== null) {
    if (left.at === nav.at) left = null
    else if (left.at > nav.at) left = { place: left.place, at: null }
  }
  return { places: [...nav.places.slice(0, nav.at + 1), place], at: nav.at + 1, left }
}

/**
 * Goes to a ref. What is not given: the area is the one it is come to through from here, the time
 * stays, the view is a new one and nothing is selected. Going to the same ref through the same area
 * keeps all of that, so it adds nothing unless something else was given.
 */
export function go(nav: Nav, ref: Ref, given: Given = {}): Nav {
  const from = here(nav)
  const { area = areaTo(from, ref), time = from.time } = given
  const same = sameRef(ref, from.ref) && area === from.area
  const { selection = same ? from.selection : null, viewport = same ? from.viewport : undefined } = given
  const to = placeOf(ref, { area, selection, viewport, time })
  return samePlace(from, to) ? nav : enter(nav, to)
}

/**
 * Moves the view, selects or sets the time: the place one is on is edited, and no history added. On
 * the place left for the overview, what is remembered of it is edited too.
 */
export function look(nav: Nav, to: Partial<Pick<Place, 'selection' | 'viewport' | 'time'>>): Nav {
  const from = here(nav)
  const { selection = from.selection, viewport = from.viewport, time = from.time } = to
  const place = placeOf(from.ref, { area: from.area, selection, viewport, time })
  if (samePlace(from, place)) return nav
  return { places: nav.places.with(nav.at, place), at: nav.at, left: nav.left?.at === nav.at ? { place, at: nav.at } : nav.left }
}

export const back = (nav: Nav): Nav => (nav.at === 0 ? nav : { ...nav, at: nav.at - 1 })

export const forward = (nav: Nav): Nav => (nav.at === nav.places.length - 1 ? nav : { ...nav, at: nav.at + 1 })

/** Goes up: result, run, change at that revision, the area come through if any, project. */
export function parent(nav: Nav): Nav {
  const { ref, area } = here(nav)
  const up = above(ref, area)
  return up === undefined ? nav : go(nav, up)
}

/** Goes to the project and remembers the place left, unless one left before is still waiting. */
export function overview(nav: Nav): Nav {
  const place = here(nav)
  if (place.ref.kind === 'project') return nav
  const to = go(nav, { kind: 'project', project: place.ref.project })
  return { ...to, left: to.left ?? { place, at: nav.at } }
}

/**
 * Goes back to the place left for the overview, as it was last seen: a new place, with the detour
 * behind it. On it already, this only ends the detour.
 */
export function resume(nav: Nav): Nav {
  if (nav.left === null) return nav
  const { place } = nav.left
  return { ...(samePlace(here(nav), place) ? nav : enter(nav, place)), left: null }
}

/** Gives up the way back: what was a detour is the work now. */
export const settle = (nav: Nav): Nav => (nav.left === null ? nav : { ...nav, left: null })
