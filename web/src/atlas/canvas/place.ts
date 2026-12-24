// Where things are on the frame: arithmetic only, no browser. A place is in whole cells; the screen has pixels.
import { COLUMNS, ROWS } from '../../../../atlas/src/canvas/index.ts'
import type { Box } from '../../../../atlas/src/canvas/index.ts'

export type Spot = { x: number; y: number }
/** The least a piece is made by hand, in cells, and the smallest cell that text can still be read in. */
export const LEAST = { w: 3, h: 1 }
export const SMALLEST = 27
const LARGEST = 56

/**
 * The side of a cell, in whole pixels, for the room there is. The frame is drawn whole where that leaves the text
 * readable. Where it does not, it is scrolled, and then only as many ways as it must be. One more row is its head.
 * `bar`: what a scrollbar takes. The room is the room without one, so that a bar that comes or goes changes nothing.
 */
export function cellFor(width: number, height: number, bar = 0): number {
  const across = (room: number) => Math.floor(room / COLUMNS), down = (room: number) => Math.floor(room / (ROWS + 1))
  const whole = Math.min(across(width), down(height))
  if (whole >= SMALLEST) return Math.min(LARGEST, whole)
  // The bar of the one way takes room from the other. Better a pixel less than the smallest than a scroll for the bar.
  if (across(width) >= SMALLEST) return Math.min(across(width - bar), SMALLEST + 6)
  return down(height) >= SMALLEST ? Math.min(down(height - bar), SMALLEST) : SMALLEST
}

const between = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))
/** The box moved by so many cells, as far as the frame goes. */
export const moved = (b: Box, dx: number, dy: number): Box =>
  ({ ...b, x: between(b.x + Math.round(dx), 0, COLUMNS - b.w), y: between(b.y + Math.round(dy), 0, ROWS - b.h) })
/** The box with its lower right corner moved by so many cells. One that came smaller than the least may stay so. */
export const resized = (b: Box, dx: number, dy: number): Box =>
  ({ ...b, w: between(b.w + Math.round(dx), Math.min(LEAST.w, b.w), COLUMNS - b.x), h: between(b.h + Math.round(dy), Math.min(LEAST.h, b.h), ROWS - b.y) })

/** How much of `b` lies over `a`, in cells. */
export const over = (a: Box, b: Box): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))

/** Where a new piece goes: the free place nearest to `near`, or, on a full frame, where it covers least. */
export function roomFor(size: { w: number; h: number }, taken: readonly Box[], near: Spot): Box {
  let best: Box | undefined, least = Infinity
  for (let y = 0; y + size.h <= ROWS; y++) for (let x = 0; x + size.w <= COLUMNS; x++) {
    const b = { x, y, ...size }, away = Math.hypot(x + size.w / 2 - near.x, y + size.h / 2 - near.y)
    const cost = taken.reduce((n, t) => n + over(b, t), 0) * 1000 + away
    if (cost < least) { least = cost; best = b }
  }
  return best ?? { x: 0, y: 0, ...size }
}

/**
 * Where a card of this size, in cells, stands beside a piece: below, above, or on one side of it, wherever it covers
 * the least of the others. `narrow`: the view is smaller than the frame, so a side is the last resort.
 */
export function beside(at: Box, size: { w: number; h: number }, others: readonly Box[], narrow: boolean): Spot {
  const x = between(at.x, .1, COLUMNS - size.w - .1), y = between(at.y, .1, ROWS - size.h - .1), gap = .3
  const spots = [
    { x, y: at.y + at.h + gap, side: 0 }, { x, y: at.y - size.h - gap - .3, side: 0 },
    { x: at.x + at.w + gap, y, side: 1 }, { x: at.x - size.w - gap, y, side: 1 },
  ].filter((s) => s.x >= 0 && s.y >= 0 && s.x + size.w <= COLUMNS && s.y + size.h <= ROWS)
  const cost = (s: typeof spots[number]) => others.reduce((n, o) => n + over({ ...s, ...size }, o), 0) + (narrow ? s.side * 1000 : 0)
  const best = spots.sort((a, b) => cost(a) - cost(b))[0]
  return { x: best?.x ?? x, y: best?.y ?? ROWS - size.h - .1 }
}

/**
 * How far to scroll along one way, so that a piece from `from` to `to` is in a view that begins at `at` and is `span`
 * long: not at all if it is in it, else no further than it must. Of a piece longer than the view, its start is shown.
 */
export function reveal(from: number, to: number, at: number, span: number, margin = 12): number {
  if (from >= at && to <= at + span) return at
  if (from < at || to - from + margin * 2 > span) return from - margin
  return to + margin - span
}
