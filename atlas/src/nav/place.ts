// A place: what somebody looks at, the area they came through to it, what they selected there, how
// they look at it and at what time. Plain JSON, and every place is made by `placeOf`, so no place
// ever holds what a link or a saved text could not say.

import { isId, keyOf, parseKey, sameRef } from '../ids.ts'
import type { ChangeRef, Ref, ResultRef, RunRef } from '../ids.ts'

export type Viewport = { readonly x: number; readonly y: number; readonly zoom: number }

export type Place = {
  readonly ref: Ref
  /** The area come through, by its id in the ref's project. Part of the route, not of the ref. */
  readonly area: string | null
  readonly selection: Ref | null
  readonly viewport: Viewport
  /** The time looked at, in ms. Null is no fixed time. */
  readonly time: number | null
}

/** Everything of a place but its ref. What is left out is filled in by whoever takes it. */
export type Given = Partial<Omit<Place, 'ref'>>

const inChange = (ref: Ref): ref is ChangeRef | RunRef | ResultRef => ref.kind === 'change' || ref.kind === 'run' || ref.kind === 'result'

// A copy with the ref's own fields and no others. The compare is for a caller that is not held to
// the types: keyOf writes a field that is not there as the text "undefined".
function own(ref: Ref, what: string): Ref {
  const mine = parseKey(keyOf(ref))
  if (mine === undefined || Object.entries(mine).some(([k, v]) => (ref as Record<string, unknown>)[k] !== v)) throw new TypeError(`the ${what} is not a ref`)
  return mine
}

// JSON writes -0 as 0, so a place holds 0.
function finite(n: number, what: string): number {
  if (!Number.isFinite(n)) throw new TypeError(`${what} is not a finite number`)
  return n === 0 ? 0 : n
}

/** The place, checked and copied. Throws a TypeError that says which part is not one. */
export function placeOf(ref: Ref, given: Given = {}): Place {
  const { area = null, selection = null, viewport = { x: 0, y: 0, zoom: 1 }, time = null } = given
  const mine = own(ref, 'ref')
  if (area !== null) {
    if (typeof area !== 'string' || !isId(area)) throw new TypeError('the area is not an id')
    if (!inChange(mine)) throw new TypeError(`an area is come through to a change, a run or a result, never to ${mine.kind === 'area' ? 'an area' : 'a project'}`)
  }
  const zoom = finite(viewport.zoom, 'the zoom of the view')
  if (zoom <= 0) throw new TypeError('the zoom of the view is not above zero')
  return {
    ref: mine,
    area,
    selection: selection === null ? null : own(selection, 'selection'),
    viewport: { x: finite(viewport.x, 'the x of the view'), y: finite(viewport.y, 'the y of the view'), zoom },
    time: time === null ? null : finite(time, 'the time'),
  }
}

export const samePlace = (a: Place, b: Place): boolean =>
  sameRef(a.ref, b.ref) &&
  a.area === b.area &&
  (a.selection === null || b.selection === null ? a.selection === b.selection : sameRef(a.selection, b.selection)) &&
  a.viewport.x === b.viewport.x &&
  a.viewport.y === b.viewport.y &&
  a.viewport.zoom === b.viewport.zoom &&
  a.time === b.time

/** The area a ref is come to through from a place: the one stood in, or the one its change was already come to through. */
export function areaTo(from: Place, ref: Ref): string | null {
  if (!inChange(ref) || ref.project !== from.ref.project) return null
  if (from.ref.kind === 'area') return from.ref.area
  return inChange(from.ref) && from.ref.change === ref.change ? from.area : null
}

/** One step up, at the same revision. Undefined for a project, which has nothing above it. */
export function above(ref: Ref, area: string | null): Ref | undefined {
  const { project } = ref
  if (ref.kind === 'project') return undefined
  if (ref.kind === 'result') return { kind: 'run', project, change: ref.change, revision: ref.revision, run: ref.run }
  if (ref.kind === 'run') return { kind: 'change', project, change: ref.change, revision: ref.revision }
  return ref.kind === 'change' && area !== null ? { kind: 'area', project, area } : { kind: 'project', project }
}
