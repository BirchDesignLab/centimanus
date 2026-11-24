// The section: a run at a moment as ground, in pixels, for a picture drawn at the size it is shown.
// Pure: it draws nothing and measures no text; widths are estimated as the line estimates them.
//
// A column per task, as wide as its tokens so far, so the width is always filled with what has
// been spent and nothing is sized from a final figure. Inside a column, bands from the bottom:
// building, unnamed work, checking, then rework. Inside a band, one plot per agent, its area its
// tokens. Beside it the run's own column of the same bands, the measure, and under it the clock
// strip with each task tied to its hours.
//
// Ported from shape, at and draw in the run-cost proposal. What changed: there is no frame of the
// whole run ahead of the moment, an agent's tokens are what was billed by then and not its final
// figure spread over its time, a fix before review is building set apart, a pip is a ring only for
// a task that is clean, and no text is rotated.

import { endOf, ranOn, taskOf, tokensOf, type Agent, type Ending, type Kind, type Moment } from './model.ts'
import { boxOf, NARROW_PX, OPEN_SHARE, widthOf, type Box, type Ink } from './line.ts'
import { pct } from './say.ts'
import { duration, tokenCount } from '../words.ts'

// Building, unnamed work, checking, and rework: fixing and checking again in one band.
export type BandKind = 'build' | 'other' | 'check' | 'again'

// The run's own column, and the room it and its words take at the right.
const GUTTER = 176
const OWN_W = 18
// Between columns, and between bands.
const GAP = 7
const BAND = 2
// The top of the section, under each column's name and figure.
const TOP = 58
// From the section's foot to the clock strip, where the ties run.
const TIES = 56
const LANE = 12
// Under the strip, for its hours.
const FOOT = 26
const MIN_HEIGHT = 80
// The measure's largest square, and its block on a phone, words included.
const MEASURE_MAX = 32
const MEASURE_BLOCK = 50
// One line of the run's own shares on a phone.
const SHARE_ROW = 24
// A band of more agents than this has no order worth reading, so it is ordered by size.
const MANY = 16
const STEPS_S = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 28800, 57600]

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Plot extends Rect {
  agentId: string
  // Its index in columns.
  column: number
  band: BandKind
  kind: Kind
  // A fix before review: building, set apart at the top of the building band.
  pre: boolean
  // Checking again, drawn hatched.
  hatched: boolean
  live: boolean
  tokens: number
  // The size of the clay corner of a check that returned a no; null for every other plot.
  corner: number | null
}

export interface Band {
  column: number
  kind: BandKind
  x: number
  w: number
  y0: number
  y1: number
  // In the building band, the part of it that was fixed before review.
  pre: { y0: number; y1: number } | null
}

export interface Pip {
  kind: 'ring' | 'square'
  // The top left of its square.
  x: number
  y: number
  size: number
}

export interface Column {
  // The chapter it shows, or -1 for the agents in no chapter or for the whole run.
  chapter: number
  title: string
  // What it is called in words, its ending included where the pips cannot say it.
  name: string
  isTask: boolean
  x: number
  w: number
  tokens: number
  open: boolean
  lane: number
  ending: Ending | null
  pips: Pip[]
  // From the column's foot (x0 to x1, at y0) to its hours on the clock (a to b, at y1).
  tie: { x0: number; x1: number; y0: number; a: number; b: number; y1: number } | null
}

export interface StripMark {
  agentId: string
  lane: number
  kind: Kind
  pre: boolean
  x0: number
  x1: number
  y: number
  h: number
}

export interface Strip {
  x0: number
  x1: number
  y0: number
  lanes: number
  lane: number
  // The time across it, in ms since the epoch: the run's start to the moment.
  from: number
  to: number
  ticks: Array<{ at: number; x: number }>
  marks: StripMark[]
}

export type OwnKind = 'build' | 'other' | 'check' | 'fix' | 'recheck'

export interface Own extends Rect {
  // Laid left to right on a phone, bottom up otherwise.
  horizontal: boolean
  parts: Array<Rect & { kind: OwnKind; tokens: number }>
}

export interface Measure {
  x: number
  y: number
  side: number
  tokens: number
  figure: string
}

export type SectionTextKind =
  | 'name'
  | 'ending'
  | 'figure'
  | 'plot'
  | 'plot-figure'
  | 'plot-line'
  | 'tie'
  | 'tick'
  | 'clock'
  | 'own'
  | 'own-figure'
  | 'share'
  | 'share-word'
  | 'measure'
  | 'measure-note'
  | 'opened'
  | 'opened-note'

export interface SectionText {
  kind: SectionTextKind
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
  column?: number
}

export interface SectionMarks {
  width: number
  height: number
  named: boolean
  // The columns' ground: from x0 to x1, top to bottom, with gap between columns.
  section: { x0: number; x1: number; top: number; bottom: number }
  gap: number
  columns: Column[]
  bands: Band[]
  plots: Plot[]
  own: Own | null
  // Null while a column is opened, since its neighbours are no longer to scale.
  measure: Measure | null
  strip: Strip
  texts: SectionText[]
}

interface Group {
  chapter: number
  title: string
  isTask: boolean
  agents: Agent[]
  tokens: number
  start: number | null
  end: number | null
  lane: number
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v))
const sum = (agents: Agent[]): number => agents.reduce((n, a) => n + tokensOf(a), 0)
const figure = (n: number): string => tokenCount(n).split(' ')[0]!
const seatWords = (seat: string): string => seat.replace(/-/g, ' ')
const inside = (b: Box, o: Box): boolean => b.x0 >= o.x0 && b.x1 <= o.x1 && b.y0 >= o.y0 && b.y1 <= o.y1
const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

// The tasks, or the phases, in the order they began; the agents in none of them last.
function groupsOf(m: Moment): Group[] {
  const spanOf = (agents: Agent[]): { start: number | null; end: number | null } => {
    const starts = agents.flatMap((a) => (a.start === null ? [] : [a.start]))
    const ends = agents.flatMap((a) => {
      const e = endOf(a, m.t)
      return e === null ? [] : [e]
    })
    return { start: starts.length ? Math.min(...starts) : null, end: ends.length ? Math.max(...ends) : null }
  }
  if (!m.named || !m.chapters.length) {
    return [{ chapter: -1, title: 'The run', isTask: false, agents: m.agents, tokens: sum(m.agents), ...spanOf(m.agents), lane: 0 }]
  }
  const out: Group[] = m.chapters.map((c) => ({ chapter: c.k, title: c.title, isTask: c.isTask, agents: c.agents, tokens: sum(c.agents), start: c.start, end: c.end, lane: 0 }))
  // Tasks that ran side by side get a lane each on the clock strip.
  const ends: number[] = []
  for (const g of out) {
    let s = ends.findIndex((e) => e <= g.start! + 1000)
    if (s < 0) s = ends.push(0) - 1
    ends[s] = g.end!
    g.lane = s
  }
  const rest = m.agents.filter((a) => a.chapter < 0)
  if (rest.length) out.push({ chapter: -1, title: 'Between', isTask: false, agents: rest, tokens: sum(rest), ...spanOf(rest), lane: Math.max(1, ends.length) })
  return out
}

// Split a rectangle among agents in proportion to their tokens, along its longer side.
function slice(agents: Agent[], x: number, y: number, w: number, h: number): Array<Rect & { a: Agent }> {
  const total = sum(agents)
  if (total <= 0 || w <= 0 || h <= 0) return []
  const along = w >= h * 0.9
  let at = 0
  return agents.map((a) => {
    const part = tokensOf(a) / total
    const r = along ? { a, x: x + at * w, y, w: part * w, h } : { a, x, y: y + at * h, w, h: part * h }
    at += part
    return r
  })
}

export function sectionMarks(m: Moment, box: { width: number; height: number }, open: number | null): SectionMarks {
  const run = m.run
  const wide = box.width >= NARROW_PX
  const SW = Math.max(1, wide ? box.width - GUTTER : box.width)
  const groups = groupsOf(m)
  const lanes = Math.max(1, ...groups.map((g) => g.lane + 1))
  const stripH = lanes * LANE
  const total = sum(m.agents)

  // What the run's own column holds, bottom up.
  const by: Record<OwnKind, number> = { build: 0, other: 0, check: 0, fix: 0, recheck: 0 }
  for (const a of m.agents) by[m.named ? a.kind : 'other'] += tokensOf(a)
  const shares: Array<{ kind: BandKind; word: string; tokens: number }> = [
    { kind: 'build' as const, word: 'Building', tokens: by.build },
    { kind: 'other' as const, word: 'Unnamed work', tokens: by.other },
    { kind: 'check' as const, word: 'Checking', tokens: by.check },
    { kind: 'again' as const, word: 'Rework', tokens: by.fix + by.recheck },
  ].filter((s) => s.tokens > 0)

  // The height: what is given, less what goes under the section; on a phone the run's own column
  // and the measure go under the strip.
  const ownBlock = wide || total <= 0 ? 0 : 32 + 12 + 26 + (shares.length - 1) * SHARE_ROW + 6 + 10 + MEASURE_BLOCK
  const MH = Math.max(MIN_HEIGHT, box.height - TOP - TIES - stripH - FOOT - ownBlock)
  const bottom = TOP + MH
  const SY = bottom + TIES
  const stripFoot = SY + stripH + FOOT
  const height = stripFoot + ownBlock

  const texts: SectionText[] = []
  const frame: Box = { x0: 0, y0: 0, x1: box.width, y1: height }
  const text = (t: Omit<SectionText, 'box'>): SectionText => ({ ...t, box: boxOf(t.x, t.y, widthOf(t.text, t.size, t.caps), t.size, t.anchor) })
  // Everything with words goes through one placer, most needed first, and is dropped where it would
  // overlap what is already placed or leave its bounds.
  const place = (bound: Box, ...ts: Array<Omit<SectionText, 'box'>>): boolean => {
    const boxed = ts.map(text)
    if (!boxed.every((b) => inside(b.box, bound) && inside(b.box, frame) && texts.every((o) => !overlaps(b.box, o.box)))) return false
    texts.push(...boxed)
    return true
  }
  const body = { caps: false, italic: false }
  const capitals = { caps: true, italic: false }
  const quiet = { caps: false, italic: true }

  // The columns, edge to edge, each as wide as its share of what has been spent. An opened one
  // widens to about two thirds, and the rest keep their proportions to each other.
  const shown = groups.filter((g) => g.tokens > 0)
  const room = SW - GAP * Math.max(0, shown.length - 1)
  const oi = open === null ? -1 : shown.findIndex((g) => g.chapter >= 0 && g.chapter === open)
  let widths = shown.map((g) => g.tokens / total)
  if (oi >= 0) {
    const s0 = widths[oi]!
    const s1 = Math.max(s0, OPEN_SHARE)
    const k = s0 < 1 ? (1 - s1) / (1 - s0) : 1
    widths = widths.map((s, i) => (i === oi ? s1 : s * k))
  }

  // The clock strip's time: the run's start to the moment, its end, or its last word.
  const origin = run.startedAt ?? m.t
  const edgeT = Math.max(
    origin,
    run.state === 'ended' ? (run.endedAt ?? run.lastWordAt ?? m.t) : run.state === 'unconfirmed' ? (run.lastWordAt ?? m.t) : m.t,
  )
  const span = Math.max(edgeT - origin, 1)
  const sx = (t: number): number => ((clamp(t, origin, edgeT) - origin) / span) * SW

  const columns: Column[] = []
  const bands: Band[] = []
  const plots: Plot[] = []
  let x = 0
  shown.forEach((g, i) => {
    const w = widths[i]! * room
    const acc = g.isTask ? taskOf(m, g.chapter) : null
    const ending = acc ? acc.ending : null
    const pips: Pip[] = []
    const tie =
      g.chapter >= 0 && g.start !== null && g.end !== null
        ? (() => {
            const a = sx(g.start)
            return { x0: x, x1: x + w, y0: bottom + 6, a, b: Math.max(a + 0.5, sx(g.end)), y1: SY + g.lane * LANE - 5 }
          })()
        : null
    columns.push({ chapter: g.chapter, title: g.title, name: ending === 'no' ? `${g.title}, ended on a no` : g.title, isTask: g.isTask, x, w, tokens: g.tokens, open: i === oi, lane: g.lane, ending, pips, tie })

    // The bands, bottom up. A run with no named seats is one band.
    const live = g.agents.filter((a) => tokensOf(a) > 0)
    const lists: Array<[BandKind, Agent[]]> = m.named
      ? [
          ['build', live.filter((a) => a.kind === 'build')],
          ['other', live.filter((a) => a.kind === 'other')],
          ['check', live.filter((a) => a.kind === 'check')],
          ['again', live.filter((a) => a.kind === 'fix' || a.kind === 'recheck')],
        ]
      : [['other', live]]
    const used = lists.filter(([, list]) => list.length)
    const usable = MH - BAND * (used.length - 1)
    let foot = bottom
    for (const [kind, list] of used) {
      const tk = sum(list)
      const h = (tk / g.tokens) * usable
      const top = foot - h
      const order = (xs: Agent[]): Agent[] => (list.length > MANY ? [...xs].sort((a, b) => tokensOf(b) - tokensOf(a)) : xs)
      const pre = kind === 'build' ? list.filter((a) => a.round === 'pre') : []
      const rest = list.filter((a) => !pre.includes(a))
      const hp = (sum(pre) / tk) * h
      const cells = [...slice(order(pre), x, top, w, hp), ...slice(order(rest), x, top + hp, w, h - hp)]
      bands.push({ column: i, kind, x, w, y0: top, y1: foot, pre: pre.length ? { y0: top, y1: top + hp } : null })
      for (const c of cells) {
        const a = c.a
        const no = a.side === 'check' && a.state === 'returned' && a.outcome === 'fail'
        plots.push({
          agentId: a.id,
          column: i,
          band: kind,
          kind: m.named ? a.kind : 'other',
          pre: m.named && a.round === 'pre',
          hatched: m.named && a.kind === 'recheck',
          live: a.state === 'running',
          tokens: tokensOf(a),
          corner: no ? Math.min(11, c.w / 2, c.h / 2) : null,
          x: c.x,
          y: c.y,
          w: c.w,
          h: c.h,
        })
      }
      foot = top - BAND
    }
    x += w + GAP
  })

  // Each column's name, pips and figure, inside its own width.
  shown.forEach((g, i) => {
    const col = columns[i]!
    const bound: Box = { x0: col.x, y0: 0, x1: col.x + col.w, y1: TOP }
    const ink: Ink = col.open ? 'ink' : 'heading'
    const numeral = g.isTask ? g.title.replace(/^Task /, '') : ''
    const names = [g.title, numeral].filter((s, k, all) => s && all.indexOf(s) === k)
    let right = col.x
    let said = false
    // A task that ended on a no says so beside its name, shortened to its numeral to make room.
    if (col.ending === 'no') {
      for (const n of names) {
        const after = col.x + widthOf(n, 11, true) + 8
        said = place(bound, { kind: 'name', text: n, x: col.x, y: 20, size: 11, anchor: 'start', ink, column: i, ...capitals }, { kind: 'ending', text: 'ended on a no', x: after, y: 20, size: 12, anchor: 'start', ink: 'clay', column: i, ...quiet })
        if (said) break
      }
    }
    if (!said) {
      for (const n of names) {
        if (place(bound, { kind: 'name', text: n, x: col.x, y: 20, size: 11, anchor: 'start', ink, column: i, ...capitals })) {
          right = col.x + widthOf(n, 11, true)
          said = true
          break
        }
      }
      // A ring only for a task that is clean; a square for each fix round seen.
      const acc = g.isTask ? taskOf(m, g.chapter) : null
      if (acc && said) {
        const kinds: Array<Pip['kind']> = acc.clean ? ['ring'] : acc.rounds.map(() => 'square')
        let px = right + 8
        for (const kind of kinds) {
          if (px + 6 > col.x + col.w) break
          col.pips.push({ kind, x: px, y: 13, size: 6 })
          px += 10
        }
      }
    }
    place(bound, { kind: 'figure', text: figure(g.tokens), x: col.x, y: 44, size: 18, anchor: 'start', ink: 'ink', column: i, ...body })
  })

  // The run's own column of the same bands, with its shares.
  let own: Own | null = null
  if (total > 0) {
    const parts: Own['parts'] = []
    const n = shares.length
    if (wide) {
      const RX = SW + 18
      const usable = MH - BAND * (n - 1)
      let foot = bottom
      const spots: Array<{ s: (typeof shares)[number]; y: number }> = []
      for (const s of shares) {
        const h = (s.tokens / total) * usable
        const top = foot - h
        if (s.kind === 'again') {
          const hf = h * (by.fix / s.tokens)
          if (by.fix > 0) parts.push({ kind: 'fix', tokens: by.fix, x: RX, y: foot - hf, w: OWN_W, h: hf })
          if (by.recheck > 0) parts.push({ kind: 'recheck', tokens: by.recheck, x: RX, y: top, w: OWN_W, h: h - hf })
        } else parts.push({ kind: s.kind, tokens: s.tokens, x: RX, y: top, w: OWN_W, h })
        spots.push({ s, y: foot - 6 })
        foot = top - BAND
      }
      own = { x: RX, y: TOP, w: OWN_W, h: MH, horizontal: false, parts }
      const gutter: Box = { x0: SW + 1, y0: 0, x1: box.width, y1: height }
      place(gutter, { kind: 'own', text: 'The run', x: RX, y: 20, size: 11, anchor: 'start', ink: 'heading', ...capitals })
      place(gutter, { kind: 'own-figure', text: figure(total), x: RX, y: 44, size: 18, anchor: 'start', ink: 'ink', ...body })
      // Each share at the foot of its band; pushed up off each other, then down off the head.
      for (let k = 1; k < spots.length; k++) spots[k]!.y = Math.min(spots[k]!.y, spots[k - 1]!.y - 38)
      for (let k = spots.length - 1; k >= 0; k--) spots[k]!.y = Math.max(spots[k]!.y, k === spots.length - 1 ? TOP + 30 : spots[k + 1]!.y + 38)
      const lx = RX + OWN_W + 10
      for (const { s, y } of spots) {
        place(
          gutter,
          { kind: 'share', text: pct(s.tokens / total), x: lx, y: y - 14, size: 20, anchor: 'start', ink: s.kind === 'again' ? 'clay' : 'ink', ...body },
          { kind: 'share-word', text: s.word, x: lx, y, size: 11, anchor: 'start', ink: 'muted', ...capitals },
        )
      }
    } else {
      const oy = stripFoot
      const barY = oy + 32
      const usable = SW - BAND * (n - 1)
      let px = 0
      for (const s of shares) {
        const w = (s.tokens / total) * usable
        if (s.kind === 'again') {
          const wf = w * (by.fix / s.tokens)
          if (by.fix > 0) parts.push({ kind: 'fix', tokens: by.fix, x: px, y: barY, w: wf, h: 12 })
          if (by.recheck > 0) parts.push({ kind: 'recheck', tokens: by.recheck, x: px + wf, y: barY, w: w - wf, h: 12 })
        } else parts.push({ kind: s.kind, tokens: s.tokens, x: px, y: barY, w, h: 12 })
        px += w + BAND
      }
      own = { x: 0, y: barY, w: SW, h: 12, horizontal: true, parts }
      place(frame, { kind: 'own', text: 'The run', x: 0, y: oy + 22, size: 11, anchor: 'start', ink: 'heading', ...capitals })
      place(frame, { kind: 'own-figure', text: figure(total), x: widthOf('The run', 11, true) + 10, y: oy + 22, size: 18, anchor: 'start', ink: 'ink', ...body })
      shares.forEach((s, k) => {
        const y = barY + 12 + 26 + k * SHARE_ROW
        const said = pct(s.tokens / total)
        place(
          frame,
          { kind: 'share', text: said, x: 0, y, size: 18, anchor: 'start', ink: s.kind === 'again' ? 'clay' : 'ink', ...body },
          { kind: 'share-word', text: s.word, x: widthOf(said, 18, false) + 8, y, size: 11, anchor: 'start', ink: 'muted', ...capitals },
        )
      })
    }
  }

  // The measure: a square of this much ground is this many tokens. Honest only while nothing is
  // opened. On a phone it goes under the run's own shares.
  const mx = wide ? SW + 18 : 0
  const my = wide ? bottom + 20 : height - MEASURE_BLOCK
  let measure: Measure | null = null
  const drawn = plots.reduce((n, p) => n + p.tokens, 0)
  if (oi < 0 && drawn > 0) {
    const per = plots.reduce((n, p) => n + p.w * p.h, 0) / drawn
    const units = Array.from({ length: 9 }, (_, e) => [1, 2.5, 5].map((f) => f * 10 ** e)).flat()
    const unit = units.filter((u) => Math.sqrt(u * per) <= MEASURE_MAX).pop()
    if (unit !== undefined) {
      const side = Math.sqrt(unit * per)
      measure = { x: mx, y: my, side, tokens: unit, figure: figure(unit) }
      place(frame, { kind: 'measure', text: `${measure.figure} tokens`, x: mx + side + 10, y: my + 11, size: 12.5, anchor: 'start', ink: 'ink', ...body })
      place(frame, { kind: 'measure-note', text: 'a square this size', x: mx + side + 10, y: my + 27, size: 11.5, anchor: 'start', ink: 'muted', ...quiet })
    }
  } else if (oi >= 0) {
    place(frame, { kind: 'opened', text: 'Opened', x: mx, y: my + 11, size: 11, anchor: 'start', ink: 'ink', ...capitals })
    place(frame, { kind: 'opened-note', text: 'the others are folded', x: mx, y: my + 27, size: 11.5, anchor: 'start', ink: 'muted', ...quiet })
    place(frame, { kind: 'opened-note', text: 'and not to scale', x: mx, y: my + 43, size: 11.5, anchor: 'start', ink: 'muted', ...quiet })
  }

  // Words inside the plots that have room for them, the largest first. Never rotated: a plot too
  // small for its name has none.
  for (const p of [...plots].sort((a, b) => b.tokens - a.tokens)) {
    if (p.w < 52 || p.h < 24) continue
    const a = m.agents.find((x) => x.id === p.agentId)!
    const bound: Box = { x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.h }
    const ink: Ink = p.kind === 'fix' ? 'ink' : 'soft'
    if (a.seat !== 'agent') {
      const round = typeof a.round === 'number' && a.round > 0 ? ` ${a.round}` : a.round === 'pre' ? ' pre' : ''
      for (const word of [seatWords(a.seat) + round, seatWords(a.seat)]) {
        if (place(bound, { kind: 'plot', text: word, x: p.x + 7, y: p.y + 15, size: 11, anchor: 'start', ink, agentId: a.id, ...capitals })) break
      }
    }
    if (p.h < 40) continue
    const big = p.w >= 150 && p.h >= 120
    place(bound, { kind: 'plot-figure', text: figure(p.tokens), x: p.x + 7, y: p.y + (big ? 46 : 32), size: big ? 30 : 14, anchor: 'start', ink: 'ink', agentId: a.id, ...body })
    if (p.h < (big ? 76 : 56)) continue
    const end = endOf(a, m.t)
    const ran = a.start === null || end === null ? null : `${duration(end - a.start)}${p.live ? ' so far' : ''}`
    const line = [ranOn(run, a), ran].filter((s): s is string => Boolean(s)).join(' · ')
    if (line) place(bound, { kind: 'plot-line', text: line, x: p.x + 7, y: p.y + (big ? 66 : 48), size: 12, anchor: 'start', ink: 'muted', agentId: a.id, ...quiet })
  }

  // The clock strip: every agent where it ran, in its task's lane, and each task tied to its hours.
  const laneOf = new Map<string, number>()
  for (const g of groups) for (const a of g.agents) laneOf.set(a.id, g.lane)
  const marks: StripMark[] = m.agents
    .filter((a) => a.start !== null && a.start <= edgeT)
    .map((a) => {
      const lane = laneOf.get(a.id) ?? 0
      return {
        agentId: a.id,
        lane,
        kind: m.named ? a.kind : 'other',
        pre: m.named && a.round === 'pre',
        x0: sx(a.start!),
        x1: sx(endOf(a, m.t) ?? a.start!),
        y: SY + lane * LANE + 1.5,
        h: LANE - 3,
      }
    })
  const stripBox: Box = { x0: 0, y0: bottom, x1: SW, y1: stripFoot }
  const sofar = run.state === 'running' ? ' so far' : run.state === 'unconfirmed' ? ' to the last word' : ''
  place(stripBox, { kind: 'clock', text: `${duration(edgeT - origin)}${sofar}`, x: SW, y: SY + stripH + 17, size: 11.5, anchor: 'end', ink: 'muted', ...body })
  columns.forEach((col, i) => {
    const g = shown[i]!
    if (col.tie && col.tie.b - col.tie.a >= 46) {
      place(stripBox, { kind: 'tie', text: duration(g.end! - g.start!), x: (col.tie.a + col.tie.b) / 2, y: col.tie.y1 - 7, size: 12, anchor: 'middle', ink: 'muted', column: i, ...quiet })
    }
  })
  const stepS = STEPS_S.find((s) => ((s * 1000) / span) * SW >= 64) ?? STEPS_S[STEPS_S.length - 1]!
  const ticks: Strip['ticks'] = []
  for (let s = 0; origin + s * 1000 <= edgeT; s += stepS) {
    const tx = sx(origin + s * 1000)
    ticks.push({ at: origin + s * 1000, x: tx })
    // None near the end, where the span is said: "10m" beside "10m" would say it twice.
    if (s && SW - tx < 64) continue
    place(stripBox, { kind: 'tick', text: s ? duration(s * 1000) : 'start', x: tx, y: SY + stripH + 17, size: 11.5, anchor: s ? 'middle' : 'start', ink: 'muted', ...body })
  }

  return {
    width: box.width,
    height,
    named: m.named,
    section: { x0: 0, x1: SW, top: TOP, bottom },
    gap: GAP,
    columns,
    bands,
    plots,
    own,
    measure,
    strip: { x0: 0, x1: SW, y0: SY, lanes, lane: LANE, from: origin, to: edgeT, ticks, marks },
    texts,
  }
}
