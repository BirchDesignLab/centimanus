import { areas, ground, project, summit } from './relief.ts'
import type { Area, Point, Projection } from './relief.ts'
import type { Viewport } from '../../../atlas/src/nav/index.ts'

export type Frame = Projection & { w: number; h: number; unit: number }
export function frame(w: number, h: number, flat: boolean): Frame {
  const tall = w < h * .94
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
