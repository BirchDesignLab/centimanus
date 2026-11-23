// The fold between the two faces: each agent's ridge becomes its plot, one shape to an agent, tasks
// leading from the left. Pure geometry: the page draws what foldAt returns.

import type { LineMarks, Point, Ridge } from './line.ts'
import type { Plot, SectionMarks } from './section.ts'

export const FOLD_MS = 900
// Over this many agents the faces cross-fade and nothing is tweened.
export const FOLD_MAX_AGENTS = 150
// Points along each edge of a shape that has no ridge to take its points from.
const HALF = 2
// The share of the whole fold the last task waits before it starts.
const LEAD = 0.35

export interface FoldShape {
  agentId: string
  // 0 for the first task from the left, 1 for the last.
  lead: number
  ridge: Ridge | null
  plot: Plot | null
  // The same number of points in each, in the same order: one edge left to right, the other back.
  asRidge: Point[]
  asPlot: Point[]
}

// n points evenly along a line of points, by length.
function along(pts: Point[], n: number): Point[] {
  if (pts.length === 0) return []
  if (pts.length === 1) return Array.from({ length: n }, () => pts[0]!)
  const lengths = [0]
  for (let i = 1; i < pts.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y))
  const total = lengths[lengths.length - 1]!
  const out: Point[] = []
  let k = 1
  for (let i = 0; i < n; i++) {
    const want = total * (n === 1 ? 0 : i / (n - 1))
    while (k < pts.length - 1 && lengths[k]! < want) k++
    const span = lengths[k]! - lengths[k - 1]!
    const f = span > 0 ? (want - lengths[k - 1]!) / span : 0
    out.push({ x: pts[k - 1]!.x + (pts[k]!.x - pts[k - 1]!.x) * f, y: pts[k - 1]!.y + (pts[k]!.y - pts[k - 1]!.y) * f })
  }
  return out
}

const centre = (pts: Point[]): Point => ({ x: pts.reduce((s, q) => s + q.x, 0) / pts.length, y: pts.reduce((s, q) => s + q.y, 0) / pts.length })

// A ridge's outline, then what it stands on, back again: its own points, so the fold starts and
// ends on the ridge exactly.
function ridgePoints(r: Ridge): Point[] {
  return [...r.top, ...[...r.base].reverse()]
}

// A plot's far edge left to right, then its near edge back: the far edge is the top for work above
// the line and the bottom for work that hangs below it, as a ridge's outline is.
function plotPoints(q: Plot, down: boolean, n: number, back: number): Point[] {
  const far = down ? q.y + q.h : q.y
  const near = down ? q.y : q.y + q.h
  return [...along([{ x: q.x, y: far }, { x: q.x + q.w, y: far }], n), ...along([{ x: q.x + q.w, y: near }, { x: q.x, y: near }], back)]
}

// One shape for every agent that is drawn on either face. An agent on one face only grows from, or
// shrinks to, the middle of the shape it has.
export function foldShapes(line: LineMarks, section: SectionMarks): FoldShape[] {
  const ridges = new Map(line.ridges.filter((r) => r.top.length > 0).map((r) => [r.agentId, r]))
  const plots = new Map(section.plots.map((q) => [q.agentId, q]))
  const chapterOf = (id: string): number => ridges.get(id)?.chapter ?? section.columns[plots.get(id)!.column]?.chapter ?? -1
  const ids = [...new Set([...ridges.keys(), ...plots.keys()])]
  const order = [...new Set(ids.map(chapterOf))].sort((a, b) => a - b)
  return ids.map((agentId) => {
    const ridge = ridges.get(agentId) ?? null
    const plot = plots.get(agentId) ?? null
    const asRidge = ridge ? ridgePoints(ridge) : []
    const asPlot = plot ? plotPoints(plot, ridge?.down ?? false, ridge?.top.length ?? HALF, ridge?.base.length ?? HALF) : []
    const still = (pts: Point[]): Point[] => pts.map(() => centre(pts))
    return {
      agentId,
      lead: order.length > 1 ? order.indexOf(chapterOf(agentId)) / (order.length - 1) : 0,
      ridge,
      plot,
      asRidge: ridge ? asRidge : still(asPlot),
      asPlot: plot ? asPlot : still(asRidge),
    }
  })
}

const ease = (q: number): number => (q < 0.5 ? 4 * q * q * q : 1 - (-2 * q + 2) ** 3 / 2)

// How far one shape is, 0 to 1, when the whole fold is at p: a later task starts later and every
// shape arrives by the end.
export function foldProgress(lead: number, p: number): number {
  return ease(Math.max(0, Math.min(1, (p - lead * LEAD) / (1 - LEAD))))
}

// A shape at p of the way: 0 is the ridge and 1 is the plot.
export function foldAt(s: FoldShape, q: number): Point[] {
  return s.asRidge.map((a, i) => ({ x: a.x + (s.asPlot[i]!.x - a.x) * q, y: a.y + (s.asPlot[i]!.y - a.y) * q }))
}

// The picture's height at p of the way from the line to the section.
export function foldHeight(line: LineMarks, section: SectionMarks, p: number): number {
  return line.height + (section.height - line.height) * ease(Math.max(0, Math.min(1, p)))
}
