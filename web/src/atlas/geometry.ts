import { areas, ground, project, summit } from './relief.ts'
import type { Area, Point, Projection } from './relief.ts'
import type { Viewport } from '../../../atlas/src/nav/index.ts'

export type Frame = Projection & { w: number; h: number; unit: number }
// `tall` lays the map on its side. A panel must not do that: with one open the whole stage says it,
// and what the panel leaves only says how large the map is.
export const upright = (w: number, h: number) => w < h * .94
export function frame(w: number, h: number, flat: boolean, tall = upright(w, h)): Frame {
  const unit = tall ? Math.min(w / 786, h / (flat ? 1310 : 1110)) : Math.min(w / 1160, h / (flat ? 940 : 737))
  return { w, h, flat, tall, unit }
}

export function screen(point: Point, view: Viewport, f: Frame): Point {
  const origin = project(view, f), k = f.unit * view.zoom
  return { x: f.w * .5 + (point.x - origin.x) * k, y: f.h * .54 + (point.y - origin.y) * k }
}
export function under(point: Point, view: Viewport, f: Frame): Point {
  const origin = project(view, f), k = f.unit * view.zoom
  return ground({ x: (point.x - f.w * .5) / k + origin.x, y: (point.y - f.h * .54) / k + origin.y }, f)
}

// Keep the point initially under the cursor or pinch centre under it for the whole gesture.
export function move(view: Viewport, f: Frame, from: Point, to: Point, zoom: number): Viewport {
  const scale = Math.max(.38, Math.min(5, zoom))
  const a = under(from, view, f), b = under(to, { ...view, zoom: scale }, f)
  return { x: view.x + a.x - b.x, y: view.y + a.y - b.y, zoom: scale }
}

// How wide a piece is drawn and the tallest it gets, by the width of the map and the zoom.
export type Box = Point & { w: number; h: number }
export function slip(width: number, zoom: number) {
  const far = zoom < .8, small = width < 606
  return { w: far || small ? 122 : 184, h: far ? 55 : small ? 72 : 115 }
}

// The view that shows all these places clear of the edges and of what covers the map, nearest to
// the one given. It pans first and zooms out only when no pan is enough, never so far that pieces
// come to lie on each other. When that is not enough either it shows as many as it can, the first
// ones first. Nothing here is saved: the view given is still the person's own.
export function sight(points: Point[], view: Viewport, f: Frame, covers: Box[]): Viewport {
  if (!points.length) return view
  const at = (zoom: number) => points.map(p => screen(project(p, f), { ...view, zoom }, f))
  const go = (zoom: number, by: Point) => by.x || by.y || zoom !== view.zoom
    ? { ...under({ x: f.w * .5 - by.x, y: f.h * .54 - by.y }, { ...view, zoom }, f), zoom } : view
  const start = hidden(at(view.zoom), slip(f.w, view.zoom))
  let last = view.zoom
  for (let zoom = view.zoom; ; zoom = Math.max(.38, zoom / 1.04)) {
    const now = at(zoom), size = slip(f.w, zoom)
    // A pair that starts out on top of each other cannot be read anyway, so it stops nothing.
    if (hidden(now, size).every((part, i) => part <= start[i]! + .001 || start[i]! >= .5)) {
      const by = shift(now, size, f, covers, false)
      if (by) return go(zoom, by)
      last = zoom
    }
    if (zoom <= .38) break
  }
  return go(last, shift(at(last), slip(f.w, last), f, covers, true)!)
}

// A whole map at a glance: near enough that the pieces can be read, and then as many as there is room
// for, the first ones first. The foot of the map is left to its buttons, and its head to the date
// that stands there when no panel says it.
export function glance(points: Point[], rest: Point[], f: Frame, head = 0): Viewport {
  const v = fit([...points, ...rest], f), foot = 76
  if (!points.length || f.unit <= 0) return v
  return sight(points, { ...v, zoom: Math.max(1, v.zoom) }, f, [{ x: 0, y: f.h - foot, w: f.w, h: foot }, { x: 0, y: 0, w: f.w, h: head }])
}

// For each pair of pieces, how much of one the other hides, from 0 to 1.
function hidden(at: Point[], { w, h }: { w: number; h: number }) {
  return at.flatMap((a, i) => at.slice(i + 1).map(b =>
    Math.max(0, 1 - Math.abs(a.x - b.x) / w) * Math.max(0, 1 - Math.abs(a.y - b.y) / h)))
}

// The shortest pan that clears every piece. It ends at rest, or where a piece touches an edge or a
// cover, so only those places are tried: each way across, nearest first, and there the stretches up
// and down that are open to each piece. `some`: the pan that clears the most, when none clears all.
function shift(at: Point[], size: { w: number; h: number }, f: Frame, covers: Box[], some: boolean): Point | null {
  const dx = size.w / 2 + 8, dy = size.h / 2 + 8, e = .001
  const xs = at.map(p => p.x), ys = at.map(p => p.y)
  const lo = dx - Math.min(...xs), hi = f.w - dx - Math.max(...xs)
  if (!some && (lo > hi + e || Math.max(...ys) - Math.min(...ys) > f.h - 2 * dy + e)) return null
  const ends = [0, ...xs.flatMap(x => [dx - x, f.w - dx - x, ...covers.flatMap(c => [c.x - dx - x, c.x + c.w + dx - x])])]
    .filter(x => some || x >= lo - e && x <= hi + e).sort((a, b) => Math.abs(a) - Math.abs(b))
  const open = (p: Point, x: number) => {
    if (p.x + x < dx - e || p.x + x > f.w - dx + e) return []
    let free = [{ a: dy - p.y, b: f.h - dy - p.y }]
    for (const c of covers) {
      if (p.x + x <= c.x - dx + e || p.x + x >= c.x + c.w + dx - e) continue
      const a = c.y - dy - p.y, b = c.y + c.h + dy - p.y
      free = free.flatMap(s => [{ a: s.a, b: Math.min(s.b, a) }, { a: Math.max(s.a, b), b: s.b }])
    }
    return free.filter(s => s.a <= s.b + e)
  }
  // One more piece is worth more than any choice of which, and an earlier one more than all after it.
  const worth = at.map((_, i) => 2 ** at.length + 2 ** (at.length - 1 - i)), whole = worth.reduce((a, b) => a + b)
  let best: Point | null = null, most = some ? 1 : whole, far = Infinity
  for (const x of ends) {
    // What is left could at best come to this. Below what is found, or as much and further off, it is passed over.
    let left = whole
    const free: { a: number; b: number; worth: number }[] = []
    for (let i = 0; i < at.length && left >= most; i++) {
      const mine = open(at[i]!, x)
      if (!mine.length) left -= worth[i]!
      for (const s of mine) free.push({ ...s, worth: worth[i]! })
    }
    if (left < most || (left === most && Math.abs(x) >= far)) continue
    const seen = new Set<number>()
    for (const y of [0, ...free.flatMap(s => [s.a, s.b])]) {
      const d = Math.hypot(x, y)
      if (seen.has(y) || (left === most && d >= far)) continue
      seen.add(y)
      let sum = 0
      for (const s of free) if (y >= s.a - e && y <= s.b + e) sum += s.worth
      if (sum > most || (sum === most && d < far)) { best = { x, y }; most = sum; far = d }
    }
  }
  // Not even one fits: the first of them in the middle.
  return best ?? (some ? { x: f.w / 2 - at[0]!.x, y: f.h / 2 - at[0]!.y } : null)
}

export function focusOn(area: Area, f: Frame, detail = false): Viewport {
  const goal = ground(summit(area, f), f)
  // Leave context around a region. Centre the instrument on a single test.
  const weight = detail ? 1 : area === 'records' ? .53 : .78
  return { x: goal.x * weight, y: goal.y * weight, zoom: detail ? 2.45 : 1.32 }
}

// Only the new slips move. Work in screen pixels so a saved position, rotation or zoom
// can't make the next note land directly on top of the one you just placed.
export function arrange(notes: Point[], sample: boolean, count: number, v: Viewport, f: Frame, start?: Point) {
  const center = start ? screen(project(start, f), v, f) : { x: f.w / 2, y: f.h / 2 }
  const occupied = notes.map(p => screen(project(p, f), v, f))
  const peaks = sample ? areas.map(a => screen(summit(a, f), v, f)) : []
  const fits = ({x,y}: Point) =>
    !occupied.some(p => Math.abs(x - p.x) < 197 && Math.abs(y - p.y) < 130) &&
    !peaks.some(p => Math.abs(x - p.x) < 154 && y > p.y - 132 && y < p.y + 76)
  const inside = (p: Point) => p.x >= 98 && p.x <= f.w - 98 && p.y >= 64 && p.y <= f.h - 106
    && (p.y >= 195 || p.x <= f.w - 226 || f.w < 605)
  const choices: Point[] = []
  const cols = Math.max(1, Math.min(count, Math.floor((f.w - 14) / 208)))
  const rows = Math.ceil(count / cols)
  // Prefer a complete row in reading order over fitting notes between landmarks.
  if (rows === 1) {
    const ys = [center.y]
    for (let dy = 70; dy < f.h / 2; dy += 70) ys.push(center.y + dy, center.y - dy)
    ys.push(72, f.h - 110)
    const half = (count - 1) * 104
    for (const y of ys) {
      for (const x of count > 1 ? [center.x - half, 102, f.w - 102 - 2 * half] : [center.x]) {
        const row = Array.from({ length: count }, (_, i) => ({ x: x + i * 208, y }))
        if (row.every(p => inside(p) && fits(p))) return row.map(p => under(p, v, f))
      }
    }
  }
  const placed: Point[] = []
  // Fill the centre first, then expand outwards in a grid even if a report
  // extends outside the current view. No existing item changes position.
  for (let ring = 0; placed.length < count; ring++) {
    for (let row = -ring; row < rows + ring; row++) {
      for (let col = -ring; col < cols + ring; col++) {
        if (ring && row > -ring && row < rows + ring - 1 && col > -ring && col < cols + ring - 1) continue
        const x = center.x + (col - (cols - 1) / 2) * 208
        const y = center.y + (row - (Math.min(3, rows) - 1) / 2) * 140
        if (fits({x, y})) choices.push({ x, y })
      }
    }
    const cost = (p: Point) => Math.hypot(p.x - center.x, (p.y - center.y) * 1.5)
      + (inside(p) ? 0 : 5000)
    choices.sort((a, b) => cost(a) - cost(b))
    // If a nearby item is hidden under a control, try one wider ring first.
    if (ring > 0 || (choices.length >= count && cost(choices[count - 1]!) < 5000)) {
      for (const p of choices.splice(0, count - placed.length)) placed.push(under(p, v, f))
    }
  }
  return placed.sort((a,b) => {
    const l = project(a,f), r = project(b,f)
    return l.y - r.y || l.x - r.x
  })
}

// Frame all marks on a personal map, including a drawing made outside the original view.
export function fit(points: Point[], f: Frame): Viewport {
  if (!points.length) return { x: 0, y: 0, zoom: 1 }
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const p of points) {
    const { x, y } = project(p, f)
    x0 = Math.min(x0, x); x1 = Math.max(x1, x)
    y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  const zoom = Math.max(.38, Math.min(1.6, (f.w - 204) / Math.max(1, (x1-x0) * f.unit),
    (f.h - 186) / Math.max(1, (y1-y0) * f.unit)))
  return { ...ground({ x: (x0+x1) / 2, y: (y0+y1) / 2 }, f), zoom }
}
