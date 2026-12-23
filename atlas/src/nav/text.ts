// A place as a link, and the whole state as a text for a restart. Both hold refs by their keys.
// Reading never throws and never mends: it gives the whole thing or the reason it did not.

import { keyOf, parseKey, sameRef } from '../ids.ts'
import type { Ref } from '../ids.ts'
import { go } from './history.ts'
import type { Left, Nav } from './history.ts'
import { placeOf } from './place.ts'
import type { Given, Place, Viewport } from './place.ts'

export type Read<T> = { ok: true; value: T } | { ok: false; why: string }

const VERSION = 1

function reading<T>(read: () => T): Read<T> {
  try {
    return { ok: true, value: read() }
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) }
  }
}

function refuse(why: string): never {
  throw new TypeError(why)
}

/**
 * The link to a place, with everything the place holds:
 *   <key>?[area=<id>&][sel=<key>&]view=<x>,<y>,<zoom>[&at=<ms>]&v=1
 * The version comes last on purpose: a link that was cut short has none, and is not read as a link to
 * something with a shorter name.
 */
export function linkOf(place: Place): string {
  const { ref, area, selection, viewport, time } = place
  const parts = [`view=${viewport.x},${viewport.y},${viewport.zoom}`, `v=${VERSION}`]
  if (time !== null) parts.splice(1, 0, `at=${time}`)
  if (selection !== null) parts.unshift(`sel=${keyOf(selection)}`)
  if (area !== null) parts.unshift(`area=${encodeURIComponent(area)}`)
  return `${keyOf(ref)}?${parts.join('&')}`
}

function numberIn(text: string): number {
  const n = Number(text)
  return Number.isFinite(n) && String(n) === text ? n : refuse(`${JSON.stringify(text)} in the link is not a number as a link writes one`)
}

function areaIn(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return refuse('the area in the link cannot be read')
  }
}

function viewIn(text: string | undefined): Viewport {
  const parts = text?.split(',') ?? []
  if (parts.length !== 3) refuse('the link has no view of three numbers')
  const [x, y, zoom] = parts.map(numberIn) as [number, number, number]
  return { x, y, zoom }
}

function placeIn(link: string): Place {
  if (typeof link !== 'string') refuse('the link is not a text')
  const cut = link.indexOf('?')
  const parts = cut < 0 ? [] : link.slice(cut + 1).split('&')
  const version = parts.pop()
  if (version === undefined || !/^v=./.test(version)) refuse('the link is cut short, or is not a link to a place')
  if (version !== `v=${VERSION}`) refuse('the link was written by another version')
  const ref = parseKey(link.slice(0, cut)) ?? refuse('the link names nothing that can be looked at')
  const has = new Map<string, string>()
  for (const part of parts) {
    const [name = '', ...value] = part.split('=')
    if (!['area', 'sel', 'view', 'at'].includes(name)) refuse(`the link has a part this version does not know: ${JSON.stringify(name)}`)
    if (has.has(name)) refuse(`the link says ${name} twice`)
    has.set(name, value.join('='))
  }
  const [area, sel, at] = ['area', 'sel', 'at'].map((name) => has.get(name))
  const place = placeOf(ref, {
    area: area === undefined ? null : areaIn(area),
    selection: sel === undefined ? null : (parseKey(sel) ?? refuse('the selection in the link is not a ref')),
    viewport: viewIn(has.get('view')),
    time: at === undefined ? null : numberIn(at),
  })
  // One place has one link, as one ref has one key.
  return linkOf(place) === link ? place : refuse('the link is not as a link is written')
}

/** The place a link names, whole, or why it is refused. */
export const readLink = (link: string): Read<Place> => reading(() => placeIn(link))

/** Goes to the place a link names: one place more, and none for what is above it. */
export function openLink(nav: Nav, link: string): Read<Nav> {
  const read = readLink(link)
  return read.ok ? { ok: true, value: go(nav, read.value.ref, read.value) } : read
}

const written = (place: Place) => ({ ...place, ref: keyOf(place.ref), selection: place.selection === null ? null : keyOf(place.selection) })

/** The state as JSON, for `load`. */
export const save = (nav: Nav): string => JSON.stringify({ version: VERSION, places: nav.places.map(written), at: nav.at, left: nav.left === null ? null : { place: written(nav.left.place), at: nav.left.at } })

// An object with these fields, all of them and no others.
function fields(value: unknown, names: string[], what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) refuse(`${what} is not an object`)
  const has = Object.keys(value)
  const odd = names.find((n) => !has.includes(n)) ?? has.find((n) => !names.includes(n))
  if (odd !== undefined) refuse(`${what} ${names.includes(odd) ? 'lacks the' : 'has an unknown'} field ${JSON.stringify(odd)}`)
  return value as Record<string, unknown>
}

function savedPlace(value: unknown, what: string): Place {
  const raw = fields(value, ['ref', 'area', 'selection', 'viewport', 'time'], what)
  const refIn = (key: unknown, name: string): Ref => (typeof key === 'string' ? parseKey(key) : undefined) ?? refuse(`${what}: its ${name} is not the key of a ref`)
  const viewport = fields(raw.viewport, ['x', 'y', 'zoom'], `${what}: its view`)
  const ref = refIn(raw.ref, 'ref')
  const selection = raw.selection === null ? null : refIn(raw.selection, 'selection')
  // The area, the numbers and the time are checked where every place is made.
  const place = reading(() => placeOf(ref, { area: raw.area, selection, viewport, time: raw.time } as Given))
  return place.ok ? place.value : refuse(`${what}: ${place.why}`)
}

const isIndex = (n: unknown, length: number): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < length

function savedLeft(value: unknown, places: Place[]): Left {
  const what = 'the place left'
  const { place: raw, at } = fields(value, ['place', 'at'], what)
  const place = savedPlace(raw, what)
  if (place.ref.kind === 'project') refuse(`${what} is the project, which is never left for the overview`)
  if (at === null) return { place, at }
  if (!isIndex(at, places.length)) return refuse(`${what} has a position outside the history`)
  const there = places[at] as Place
  if (!sameRef(there.ref, place.ref) || there.area !== place.area) refuse(`${what} is not what the history has at its position`)
  return { place, at }
}

function navIn(text: string): Nav {
  if (typeof text !== 'string') refuse('the saved state is not a text')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    refuse('the saved state is not whole JSON')
  }
  // Before the fields: another version may have others.
  const version = typeof raw === 'object' && raw !== null && 'version' in raw ? raw.version : undefined
  if (version !== VERSION) refuse(version === undefined ? 'the saved state has no version' : `the saved state is of version ${JSON.stringify(version)}, and this reads version ${VERSION}`)
  const state = fields(raw, ['version', 'places', 'at', 'left'], 'the saved state')
  if (!Array.isArray(state.places) || state.places.length === 0) return refuse('the saved state has no list of places')
  const places = state.places.map((p, i) => savedPlace(p, `place ${i}`))
  if (!isIndex(state.at, places.length)) return refuse('the position is outside the history')
  return { places, at: state.at, left: state.left === null ? null : savedLeft(state.left, places) }
}

/** The state a text holds, whole, or why it is refused. */
export const load = (text: string): Read<Nav> => reading(() => navIn(text))
