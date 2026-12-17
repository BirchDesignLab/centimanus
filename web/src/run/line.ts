// The line: a run at a moment as marks in pixels, for a picture drawn at the size it is shown.
// Pure: it draws nothing and measures no text. A text's width is estimated from the widths the
// typefaces were measured to set, rounded up, so that boxes said not to overlap do not.
//
// One horizon. Making rises above it, checking hangs below it, and a seat on no side rises above
// it with the rest. Height is tokens a minute, from when each reply was billed, so area is tokens
// and the line goes flat where nothing was billed. Nothing is drawn ahead of the pen except where a
// seat now at work has usually ended, earlier in this same run.
//
// Ported from draw and terrain in the run-fresh proposal. What changed: a seat between steps is
// drawn like any other, a slice's tokens are spread over the part of it the agent was alive for,
// and the smoothing keeps every token inside the agent's own span, so area stays tokens.

import { endOf, pictureEnd, taskOf, tokensOf, type Agent, type Moment, type Side } from './model.ts'
import { usual } from './say.ts'
import { duration, spell, tokenCount } from '../words.ts'

// The least time the width shows, so a first ridge crosses the page while it is watched.
export const MIN_WINDOW_MS = 120_000
// Below this width only task numerals and the pen's label are kept.
export const NARROW_PX = 700
// The share of the width an opened task takes.
export const OPEN_SHARE = 2 / 3
// The height that is never taller than the room above the horizon, in tokens a minute, so a
// first slow minute is drawn low and not stretched to the top. Just under the lowest peak of seven
// real runs with cache reads left out (375k to 716k a minute, 11-23-26).
const FLOOR_PER_MINUTE = 350_000
const REFS = [5e3, 1e4, 2.5e4, 5e4, 1e5, 2.5e5, 5e5, 1e6, 2e6, 5e6, 1e7, 2e7, 5e7]
const STEPS_S = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 57600]

export type Tone = 'plain' | 'live' | 'no' | 'yes'
export type Ink = 'ink' | 'soft' | 'muted' | 'warm' | 'clay' | 'heading'

export interface Point {
  x: number
  y: number
}

export interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface Ridge {
  agentId: string
  side: Side
  // Below the horizon.
  down: boolean
  tone: Tone
  chapter: number
  tokens: number
  // Its outline and what it stands on, at the same x positions, left to right. Empty when nothing
  // of it has been billed.
  top: Point[]
  base: Point[]
  // A hairline to the pen for an agent at work, or to the moment a seat was lost.
  tail: Point[]
}

export type TextKind =
  | 'pen'
  | 'pen-seat'
  | 'pen-time'
  | 'side'
  | 'ref'
  | 'tick'
  | 'heading'
  | 'heading-figure'
  | 'heading-time'
  | 'heading-rounds'
  | 'usual'
  | 'label'
  | 'label-figure'

export interface Text {
  kind: TextKind
  text: string
  x: number
  // The baseline.
  y: number
  size: number
  anchor: 'start' | 'middle' | 'end'
  // Engraved capitals (the display face, set in capitals); otherwise the reading face.
  caps: boolean
  italic: boolean
  ink: Ink
  box: Box
  agentId?: string
  chapter?: number
}

export interface Piece {
  t0: number
  t1: number
  x0: number
  x1: number
}

export interface LineMarks {
  width: number
  height: number
  plot: { left: number; right: number; top: number; bottom: number }
  // The span of time across the width, in ms since the epoch, and how it maps to x.
  window: { from: number; to: number }
  scale: Piece[]
  // Pixels for one token a minute.
  perMinute: number
  named: boolean
  horizon: { y: number; x0: number; x1: number }
  refs: Array<{ value: number; y: number; x0: number; x1: number }>
  ridges: Ridge[]
  rules: Array<{ chapter: number; x: number; y0: number; y1: number }>
  ticks: Array<{ at: number; x: number; y0: number; y1: number }>
  texts: Text[]
  pen: { at: number; x: number; y: number; y0: number; y1: number } | null
  // A run whose end was not reported: the stretch after its last word, ruled.
  gap: { x0: number; x1: number; y: number } | null
  usualEnds: Array<{ agentId: string; at: number; x: number; down: boolean; from: number; y: number }>
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v))

// Where a time lands on the width, the plot's left edge included.
export function xAt(marks: Pick<LineMarks, 'scale' | 'plot'>, t: number): number {
  return marks.plot.left + mapX(marks.scale, t)
}

function mapX(pieces: Piece[], t: number): number {
  for (const p of pieces) if (t <= p.t1) return p.x0 + ((t - p.t0) / (p.t1 - p.t0)) * (p.x1 - p.x0)
  const last = pieces[pieces.length - 1]!
  return last.x1 + ((t - last.t1) / (last.t1 - last.t0)) * (last.x1 - last.x0)
}

// Time to pixels, with one stretch of time allowed to open to about two thirds of the width.
function scaleOf(from: number, to: number, W: number, focus: { a: number; b: number } | null): Piece[] {
  if (!focus) return [{ t0: from, t1: to, x0: 0, x1: W }]
  const a = clamp(focus.a, from, to)
  const b = clamp(focus.b, Math.min(a + 1, to), to)
  const span = to - from
  const w0 = (b - a) / span
  const w = Math.max(w0, OPEN_SHARE)
  const rest = span - (b - a)
  const xa = rest > 0 ? ((a - from) / rest) * (1 - w) * W : 0
  const xb = rest > 0 ? xa + w * W : W
  return [
    { t0: from, t1: a, x0: 0, x1: xa },
    { t0: a, t1: b, x0: xa, x1: xb },
    { t0: b, t1: to, x0: xb, x1: W },
  ].filter((p) => p.t1 - p.t0 > 1e-6)
}

// A box blur that keeps every token: what would spill past either end is folded back in.
function blur(a: Float64Array, r: number, passes: number): Float64Array {
  const n = a.length
  if (n < 2 || r < 1) return a
  const reflect = (j: number): number => {
    while (j < 0 || j >= n) j = j < 0 ? -1 - j : 2 * n - 1 - j
    return j
  }
  let cur = a
  for (let p = 0; p < passes; p++) {
    const out = new Float64Array(n)
    const share = 1 / (2 * r + 1)
    for (let i = 0; i < n; i++) {
      const v = cur[i]!
      if (!v) continue
      for (let d = -r; d <= r; d++) out[reflect(i + d)]! += v * share
    }
    cur = out
  }
  return cur
}

function toneOf(a: Agent): Tone {
  if (a.state === 'running') return 'live'
  if (a.state !== 'returned') return 'plain'
  if (a.outcome === 'fail' || a.held === 'blocked') return 'no'
  if (a.side === 'check' && a.outcome === 'pass') return 'yes'
  return 'plain'
}

const figure = (n: number): string => tokenCount(n).split(' ')[0]!
const seatWords = (seat: string): string => seat.replace(/-/g, ' ')

// Estimated widths, in em: the most any character of a group sets in the faces the page bundles,
// rounded up (measured by scripts/probes/type-widths.mjs; server/test/fixtures/type-widths.json
// holds the measures, and a test holds every box against them). A character in no group takes a
// width wider than any measured. The display face is set in capitals with up to CAPS_TRACK of
// letterspacing; each character also carries the most a pair was seen to kern apart.
const DISPLAY_EM: Array<[string, number]> = [
  ['MW@', 1.02],
  ['%OQ0&GNH', 0.87],
  ['DUXACVKZYTR24689#+<=>~', 0.72],
  ['BP3E75FL$S^_`|', 0.57],
  ['/\\-?*"', 0.44],
  ["[]{}() 1IJ!:;,.'·", 0.32],
]
const READING_EM: Array<[string, number]> = [
  ['WMm', 0.99],
  ['@HUOQ', 0.82],
  ['NDGw%AVXCKY&', 0.8],
  ['TRBEZPLF', 0.68],
  ['hnpubdkqgoSaexzvyc0123456789#$+<=>^_~?', 0.59],
  ['s"', 0.46],
  ['rtfIJ*-\\', 0.4],
  ['jil`/', 0.32],
  [" !'(),.:;[]{}|·", 0.26],
]
const UNKNOWN_EM = 1.05
const CAPS_TRACK = 0.16
const emOf = (groups: Array<[string, number]>, c: string): number => groups.find(([cs]) => cs.includes(c))?.[1] ?? UNKNOWN_EM

export function widthOf(text: string, size: number, caps: boolean): number {
  let em = 0
  if (caps) for (const c of text.toUpperCase()) em += emOf(DISPLAY_EM, c) + CAPS_TRACK + 0.01
  else for (const c of text) em += emOf(READING_EM, c) + 0.04
  return em * size
}

export function boxOf(x: number, y: number, w: number, size: number, anchor: Text['anchor']): Box {
  const x0 = anchor === 'start' ? x : anchor === 'middle' ? x - w / 2 : x - w
  return { x0, y0: y - size * 0.8, x1: x0 + w, y1: y + size * 0.25 }
}

const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

interface Layer {
  a: Agent
  down: boolean
  lo: number
  // Rates in tokens a minute and what each stands on, from lo, one per column.
  v: Float64Array
  base: Float64Array
  // The first and last column it was billed in, or null when nothing was.
  c0: number
  c1: number
  billed: boolean
  // An agent at work: where its hairline runs to the pen, and the height it runs at, each as it
  // stood when this layer was stacked. Empty otherwise.
  tail: Array<[x: number, rate: number]>
  // What it stands on and its own outline at the pen's column, when there is a pen.
  atPen: [base: number, top: number]
}

export function lineMarks(m: Moment, box: { width: number; height: number }, open: number | null): LineMarks {
  const run = m.run
  const wide = box.width >= NARROW_PX
  const left = wide ? 92 : 0
  const W = Math.max(1, Math.floor(box.width - left - (wide ? 10 : 0)))
  const top = wide ? 58 : 30
  const bottom = Math.max(top + 20, box.height - 24)

  // The window: what has happened and a tenth more, never under the least; all of an ended run.
  const origin = run.startedAt ?? m.t
  const edgeT = Math.max(origin, pictureEnd(m))
  const elapsed = edgeT - origin
  const to = origin + (run.state === 'ended' ? Math.max(elapsed, 1) : Math.max(MIN_WINDOW_MS, elapsed * 1.1))

  const c = open === null ? undefined : m.chapters[open]
  const focus = c && c.start < edgeT ? { a: c.start, b: Math.min(Math.max(c.next ?? c.end, c.end, c.start + 1), edgeT) } : null
  const pieces = scaleOf(origin, to, W, focus)
  const X = (t: number): number => mapX(pieces, t)
  const edgeX = Math.min(W, X(edgeT))
  const msPerPx = new Float64Array(W)
  for (let i = 0; i < W; i++) {
    const p = pieces.find((q) => i + 0.5 <= q.x1) ?? pieces[pieces.length - 1]!
    msPerPx[i] = (p.t1 - p.t0) / Math.max(p.x1 - p.x0, 1e-6)
  }
  const col = (px: number, lo: number, hi: number): number => clamp(Math.floor(px), lo, hi)
  const running = run.state === 'running'
  const penX = running ? X(m.t) : null
  const penCol = col(penX ?? 0, 0, W - 1)

  // The terrain: each agent's burn as a ridge, stacked on its side of the horizon.
  const above = new Float64Array(W)
  const below = new Float64Array(W)
  const layers: Layer[] = []
  for (const a of m.agents) {
    if (a.start === null || a.start > edgeT || run.startedAt === null) continue
    const a0 = a.start
    const live = a.state === 'running'
    const spanEnd = clamp(endOf(a, m.t) ?? a0, a0, edgeT)
    let burnEnd = a0
    const spans: Array<[number, number, number]> = []
    // Cache reads are left out, as in tokensOf.
    for (const [k, i, o, , w] of a.usageKnown ? a.burn : []) {
      const s0 = run.startedAt + k * run.slice
      const u0 = clamp(s0, a0, spanEnd)
      const u1 = clamp(s0 + run.slice, a0, spanEnd)
      spans.push([u0, u1, i + o + w])
      burnEnd = Math.max(burnEnd, u1)
    }
    const domainEnd = live ? burnEnd : spanEnd
    const c0 = col(X(a0), 0, W - 1)
    const c1 = clamp(Math.ceil(X(domainEnd)) - 1, c0, W - 1)
    const n = c1 - c0 + 1
    const mass = new Float64Array(n)
    const put = (px: number, tk: number): void => {
      mass[col(px, c0, c1) - c0]! += tk
    }
    const spread = (p0: number, p1: number, tk: number): void => {
      if (p1 - p0 < 1e-9) return put(p0, tk)
      for (let j = Math.floor(p0); j <= Math.floor(p1); j++) {
        const share = Math.min(p1, j + 1) - Math.max(p0, j)
        if (share > 0) put(j, (tk * share) / (p1 - p0))
      }
    }
    for (const [u0, u1, tk] of spans) {
      if (!tk) continue
      if (u1 - u0 <= 0) {
        put(X(u0), tk)
        continue
      }
      for (const p of pieces) {
        const v0 = Math.max(u0, p.t0)
        const v1 = Math.min(u1, p.t1)
        if (v1 > v0) spread(X(v0), X(v1), (tk * (v1 - v0)) / (u1 - u0))
      }
    }
    const slices = (domainEnd - a0) / run.slice
    const radius = slices > 0 ? clamp(Math.round(((X(domainEnd) - X(a0)) / slices) * 0.5), 1, 40) : 1
    const smooth = blur(mass, radius, 3)
    const lo = Math.max(0, c0 - 1)
    const hi = Math.min(W - 1, c1 + 1)
    const v = new Float64Array(hi - lo + 1)
    const base = new Float64Array(hi - lo + 1)
    const down = a.side === 'check'
    const side = down ? below : above
    let billed = false
    for (let k = 0; k < n; k++) {
      const rate = (smooth[k]! * 60_000) / msPerPx[c0 + k]!
      v[c0 + k - lo] = rate
      if (rate > 0) billed = true
    }
    const under = side[penCol]!
    for (let j = lo; j <= hi; j++) {
      base[j - lo] = side[j]!
      side[j]! += v[j - lo]!
    }
    // Between its last billed slice and the pen it is a hairline: it adds nothing there, so the
    // hairline runs along what it stands on.
    const tail: Layer['tail'] = []
    if (live || (a.state === 'lost' && run.source === 'engine')) {
      const until = live ? edgeX : X(spanEnd)
      const from = Math.min(billed ? c1 + 1.5 : X(a0), until)
      tail.push([from, side[col(from, 0, W - 1)]!])
      for (let j = Math.ceil(from - 0.5); j + 0.5 < until; j++) if (j + 0.5 > from) tail.push([j + 0.5, side[j]!])
      tail.push([until, side[col(until, 0, W - 1)]!])
    }
    layers.push({ a, down, lo, v, base, c0, c1, billed, tail, atPen: [under, side[penCol]!] })
  }

  let pa = 0
  let pb = 0
  for (let i = 0; i < W; i++) {
    pa = Math.max(pa, above[i]!)
    pb = Math.max(pb, below[i]!)
  }
  const drawn = layers.map((l) => l.a)
  const named = !drawn.length || drawn.some((a) => a.side !== 'unknown')
  const hf = !named ? 0.9 : pb > 0 ? clamp(pa / (pa + pb), 0.34, 0.7) : 0.62
  const H0 = Math.round(top + (bottom - top) * hf) + 0.5
  const ppr = Math.min(((H0 - top) * 0.94) / Math.max(pa, FLOOR_PER_MINUTE), pb > 0 ? ((bottom - H0) * 0.92) / pb : Infinity)
  const Y = (down: boolean, rate: number): number => H0 + (down ? 1 : -1) * rate * ppr

  const ridges: Ridge[] = layers.map((l) => {
    const top: Point[] = []
    const base: Point[] = []
    const at = (x: number, k: number): void => {
      top.push({ x: left + x, y: Y(l.down, l.base[k]! + l.v[k]!) })
      base.push({ x: left + x, y: Y(l.down, l.base[k]!) })
    }
    if (l.billed) {
      // A foot on each side, so a ridge meets what it stands on as a slope; the frame's edge stands
      // in for a foot that would fall outside it. At the pen it is cut where it stands: a slope
      // there would claim to know it is winding down.
      if (l.c0 === 0) at(0, 0)
      let cut = false
      for (let k = 0; k < l.v.length && !cut; k++) {
        cut = l.lo + k + 0.5 >= edgeX
        if (cut) at(edgeX, clamp(Math.floor(edgeX) - l.lo, 0, l.v.length - 1))
        else at(l.lo + k + 0.5, k)
      }
      if (!cut && l.c1 === W - 1) at(Math.min(W, edgeX), l.v.length - 1)
    }
    const tail = l.tail.map(([x, rate]) => ({ x: left + x, y: Y(l.down, rate) }))
    return { agentId: l.a.id, side: l.a.side, down: l.down, tone: toneOf(l.a), chapter: l.a.chapter, tokens: tokensOf(l.a), top, base, tail }
  })

  // Everything with words goes through one placer, most needed first, and is dropped where it
  // would overlap what is already placed or leave the frame.
  const texts: Text[] = []
  const fits = (b: Box): boolean => b.x0 >= 0 && b.x1 <= box.width && b.y0 >= 0 && b.y1 <= box.height && texts.every((o) => !overlaps(b, o.box))
  const text = (t: Omit<Text, 'box'>): Text => ({ ...t, box: boxOf(t.x, t.y, widthOf(t.text, t.size, t.caps), t.size, t.anchor) })
  const place = (...ts: Array<Omit<Text, 'box'>>): boolean => {
    const boxed = ts.map(text)
    if (!boxed.every((b) => fits(b.box))) return false
    texts.push(...boxed)
    return true
  }
  const body = { caps: false, italic: false }
  const capitals = { caps: true, italic: false }

  // The pen, and the time it is at.
  const pen = penX === null ? null : { at: m.t, x: left + penX, y: H0, y0: top - 8, y1: bottom }
  if (pen) {
    // Ending at the pen, so nothing of it lies ahead; dropped in the first seconds, when it would
    // leave the frame.
    place({ kind: 'pen', text: duration(m.t - origin), x: pen.x - 4, y: bottom + 17, size: 12.5, anchor: 'end', ink: 'ink', ...body })
  }

  // Chapter rules and headings.
  const rules: LineMarks['rules'] = []
  const shown = m.chapters.filter((ch) => ch.start <= edgeT)
  for (const ch of shown) {
    const x = X(ch.start)
    if (ch.k > 0 || ch.start > origin) rules.push({ chapter: ch.k, x: left + x, y0: 8, y1: bottom })
  }
  for (const ch of shown) {
    const x = left + X(ch.start)
    const xe = left + (ch.next !== null && ch.next <= edgeT ? X(ch.next) : edgeX)
    const room = xe - x - 12
    if (room < 14) continue
    const numeral = ch.isTask ? ch.title.replace(/^Task /, '') : ch.title.slice(0, 3)
    if (!wide) {
      if (ch.isTask) place({ kind: 'heading', text: numeral, x: x + 7, y: 20, size: 11, anchor: 'start', ink: 'heading', chapter: ch.k, ...capitals })
      continue
    }
    const title = widthOf(ch.title, 11, true) <= room ? ch.title : numeral
    place({ kind: 'heading', text: title, x: x + 7, y: 20, size: 11, anchor: 'start', ink: 'heading', chapter: ch.k, ...capitals })
    if (room >= 58 && ch.agents.some((a) => a.usageKnown)) {
      const sofar = figure(ch.agents.reduce((s, a) => s + tokensOf(a), 0))
      // No leading space in the time: a picture may drop it. The gap is in where it starts.
      const spent = `· ${duration(Math.min(Math.max(ch.next ?? ch.end, ch.end), edgeT) - ch.start)}`
      const w1 = widthOf(sofar, 12.5, false) + 4
      place({ kind: 'heading-figure', text: sofar, x: x + 7, y: 37, size: 12.5, anchor: 'start', ink: 'ink', chapter: ch.k, ...body })
      if (w1 + widthOf(spent, 12.5, false) <= room) place({ kind: 'heading-time', text: spent, x: x + 7 + w1, y: 37, size: 12.5, anchor: 'start', ink: 'muted', chapter: ch.k, ...body })
    }
    if (room >= 92 && ch.isTask) {
      const acc = taskOf(m, ch.k)
      const r = acc.rounds.length
      const said = r ? `${spell(r)} fix ${r === 1 ? 'round' : 'rounds'}` : acc.clean ? 'no fix needed' : ''
      if (said) place({ kind: 'heading-rounds', text: said, x: x + 7, y: 52, size: 12, anchor: 'start', ink: r ? 'clay' : 'muted', chapter: ch.k, caps: false, italic: true })
    }
  }

  // The two words on the horizon, and one height of reference.
  if (wide) {
    place({ kind: 'side', text: named ? 'Making' : 'Agents', x: left - 12, y: H0 - 8, size: 11, anchor: 'end', ink: 'muted', ...capitals })
    if (named) place({ kind: 'side', text: 'Checking', x: left - 12, y: H0 + 16, size: 11, anchor: 'end', ink: 'muted', ...capitals })
  }
  const refs: LineMarks['refs'] = []
  let ref = 0
  for (const v of REFS) if (v * ppr <= (H0 - top) * 0.8) ref = v
  if (ref) {
    const dy = ref * ppr
    refs.push({ value: ref, y: H0 - dy, x0: left, x1: left + edgeX })
    if (pb > 0 && H0 + dy < bottom) refs.push({ value: ref, y: H0 + dy, x0: left, x1: left + edgeX })
    if (wide) place({ kind: 'ref', text: `${figure(ref)} a minute`, x: left - 8, y: H0 - dy + 4, size: 11, anchor: 'end', ink: 'muted', caps: false, italic: true })
  }

  // The hours.
  const sppMin = Math.min(...pieces.map((p) => (p.t1 - p.t0) / Math.max(p.x1 - p.x0, 1e-6)))
  const step = (STEPS_S.find((s) => (s * 1000) / sppMin >= 76) ?? STEPS_S[STEPS_S.length - 1]!) * 1000
  const ticks: LineMarks['ticks'] = []
  let lastLabel = -Infinity
  for (let s = step; origin + s <= edgeT && origin + s < to; s += step) {
    const x = left + X(origin + s)
    ticks.push({ at: origin + s, x, y0: H0, y1: H0 + 3 })
    if (!wide || x - lastLabel < 52 || (pen && pen.x - x < 44)) continue
    const said = step < 60_000 ? `${Math.floor(s / 60_000)}:${String((s / 1000) % 60).padStart(2, '0')}` : duration(s)
    if (place({ kind: 'tick', text: said, x, y: bottom + 17, size: 11.5, anchor: 'middle', ink: 'muted', ...body })) lastLabel = x
  }

  // Who holds the pen, each side's seats at work in order.
  if (pen && wide) {
    for (const down of [false, true]) {
      const ls = layers.filter((l) => l.a.state === 'running' && l.down === down)
      // As many lines as the side has room for, the last saying how many more when they do not fit.
      const LINE = 15
      const near = down ? H0 + 14 : H0 - 10
      const far = down ? bottom - 4 : top + 6
      const room = down ? far - near : near - far
      const shown = room < 0 ? 0 : Math.min(ls.length, 7, Math.floor(room / LINE) + 1)
      let edge = near + (down ? -LINE : LINE)
      ls.slice(0, shown).forEach((l, n) => {
        const mid = ((l.atPen[0] + l.atPen[1]) / 2) * ppr
        const after = shown - 1 - n
        const y = down
          ? Math.min(Math.max(H0 + mid + 4, edge + LINE), far - after * LINE)
          : Math.max(Math.min(H0 - mid + 4, edge - LINE), far + after * LINE)
        edge = y
        const more = n === shown - 1 && ls.length > shown
        const name = more ? `and ${ls.length - n} more` : seatWords(l.a.seat)
        const time = more ? '' : duration(m.t - l.a.start!)
        const wn = widthOf(name, 11, true)
        const wt = time ? 4 + widthOf(time, 11.5, false) : 0
        // Just left of the pen: nothing but where a seat usually ends lies ahead of it.
        const x = pen.x - 9 - wn - wt
        const seat = { kind: 'pen-seat', text: name, x, y, size: 11, anchor: 'start', ink: 'ink', agentId: l.a.id, ...capitals } as const
        if (time) place(seat, { kind: 'pen-time', text: time, x: x + wn + 4, y, size: 11.5, anchor: 'start', ink: 'muted', agentId: l.a.id, ...body })
        else place(seat)
      })
    }
  }

  // Where each seat now at work would end if it took as long as the same seat has so far in this
  // run: the only thing drawn ahead of the pen.
  const usualEnds: LineMarks['usualEnds'] = []
  if (pen) {
    usual(m).forEach((u, n) => {
      const a = m.agents.find((x) => x.id === u.agentId)
      const x = X(u.at)
      if (!a || x > W - 2 || left + x < pen.x + 6) return
      const down = a.side === 'check'
      usualEnds.push({ agentId: a.id, at: u.at, x: left + x, down, from: pen.x, y: H0 })
      if (!wide) return
      // Its words go beside its tick, and only in the room right of the pen.
      const y = H0 + (down ? 26 : -18)
      for (const said of n ? ['usual end', 'usual'] : [`usual ${seatWords(a.seat)} end`, 'usual end', 'usual']) {
        const w = widthOf(said, 11.5, false)
        const cx = Math.min(left + x, left + W - w / 2)
        if (cx - w / 2 < pen.x + 4) continue
        if (place({ kind: 'usual', text: said, x: cx, y, size: 11.5, anchor: 'middle', ink: 'muted', agentId: a.id, caps: false, italic: true })) break
      }
    })
  }

  // Names on the ridges that have room for one, the largest first, one to an agent.
  if (wide) {
    const totals = (down: boolean): Float64Array => (down ? below : above)
    const cands = layers
      .map((l, i) => ({ l, r: ridges[i]! }))
      .filter(({ l, r }) => r.tone !== 'live' && r.tokens > 0 && l.billed && l.c1 - l.c0 + 1 >= 26 && l.a.seat !== 'agent' && (focus === null || l.a.chapter === open))
      .sort((p, q) => q.r.tokens - p.r.tokens)
    const said = new Set<string>()
    for (const { l, r } of cands.slice(0, Math.max(6, Math.floor(W / 46)))) {
      const key = `${l.a.chapter}|${l.a.seat}|${l.a.round}`
      if (said.has(key)) continue
      let peak = 0
      for (let k = 1; k < l.v.length; k++) if (l.v[k]! > l.v[peak]!) peak = k
      const px = l.lo + peak
      const env = totals(l.down)[px]! * ppr
      const name = seatWords(l.a.seat)
      const fig = figure(r.tokens)
      const wn = widthOf(name, 11, true)
      const w = wn + 6 + widthOf(fig, 11.5, false)
      const cx = clamp(left + px + 0.5, left + w / 2 + 8, left + edgeX - w / 2 - 2)
      if (cx + w / 2 > left + edgeX) continue
      const y = l.down ? Math.min(H0 + env + 15, bottom - 3) : Math.max(H0 - env - 7, top + 10)
      const placed = place(
        { kind: 'label', text: name, x: cx - w / 2, y, size: 11, anchor: 'start', ink: r.tone === 'no' ? 'clay' : 'soft', agentId: l.a.id, ...capitals },
        { kind: 'label-figure', text: fig, x: cx - w / 2 + wn + 6, y, size: 11.5, anchor: 'start', ink: 'ink', agentId: l.a.id, ...body },
      )
      if (placed) said.add(key)
    }
  }

  const gap = run.state === 'unconfirmed' ? { x0: left + edgeX, x1: left + W, y: H0 } : null
  return {
    width: box.width,
    height: box.height,
    plot: { left, right: left + W, top, bottom },
    window: { from: origin, to },
    scale: pieces,
    perMinute: ppr,
    named,
    horizon: { y: H0, x0: left, x1: left + W },
    refs,
    ridges,
    rules,
    ticks,
    texts,
    pen,
    gap,
    usualEnds,
  }
}
