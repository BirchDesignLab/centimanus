// The build page's layout: from steps to columns, rows and threads. Pure, and the same program always
// gives the same drawing. One column width and one size of label, which the stylesheet keeps its words
// inside (two lines of name, two of state, then cut), so no two labels overlap whatever the words are.
// A drawing wider than its box scrolls in it.
//
// COLUMNS are the depth in the needs. ROWS: a step takes the row of the first step it needs, or the
// next free one below, so a chain keeps one row. A THREAD runs along the row it starts on when no third
// step is there, else between that row and the next. Threads may cross.

export type PlanNeed = { kind: 'merged' | 'done' | 'ruled'; name: string }
export type PlanStep = { id: string; needs: PlanNeed[]; done: boolean }

export type Box = { x: number; y: number; w: number; h: number }
// `x`, `y`: the middle of its mark. `box`: the mark and its words.
export type PlanNode = { id: string; col: number; row: number; x: number; y: number; box: Box }
// `from`: a step, or null for a need that no step stands for, such as a ruling. `need`: `kind:name`.
export type Thread = { from: string | null; to: string; need: string; solid: boolean; d: string; points: [number, number][] }
export type Plan = { width: number; height: number; nodes: PlanNode[]; threads: Thread[] }

export const COLUMN = 216
export const BOX = { w: 172, h: 88 }
const ROW = 104
// Room left of the first column, where a thread into it goes up.
const INSET = 24
const TOP = 16

type Pt = [number, number]

/** The column of each step: how long the longest chain of needs before it is. A circle of needs stops. */
export function depthsOf(steps: readonly PlanStep[]): Map<string, number> {
  const byId = new Map(steps.map((s) => [s.id, s]))
  const depth = new Map<string, number>()
  const on = new Set<string>()
  const of = (s: PlanStep): number => {
    const had = depth.get(s.id)
    if (had !== undefined) return had
    on.add(s.id)
    let d = 0
    for (const n of s.needs) {
      const from = n.kind === 'ruled' ? undefined : byId.get(n.name)
      if (from && !on.has(from.id)) d = Math.max(d, of(from) + 1)
    }
    on.delete(s.id)
    depth.set(s.id, d)
    return d
  }
  for (const s of steps) of(s)
  return depth
}

// Column by column, in the program's order within one.
function rowsOf(steps: readonly PlanStep[], depth: Map<string, number>): Map<string, number> {
  const rows = new Map<string, number>()
  const taken = new Set<string>()
  const inOrder = [...steps].sort((a, b) => (depth.get(a.id) as number) - (depth.get(b.id) as number))
  for (const s of inOrder) {
    const col = depth.get(s.id) as number
    let row = 0
    for (const n of s.needs) {
      const had = n.kind === 'ruled' ? undefined : rows.get(n.name)
      if (had !== undefined) {
        row = had
        break
      }
    }
    while (taken.has(`${col}:${row}`)) row++
    taken.add(`${col}:${row}`)
    rows.set(s.id, row)
  }
  return rows
}

const at = (p: Pt): string => `${p[0]} ${p[1]}`
const path = (points: Pt[]): { d: string; points: Pt[] } => ({ d: `M${points.map(at).join('L')}`, points })

export function lay(steps: readonly PlanStep[]): Plan {
  const depth = depthsOf(steps)
  const rows = rowsOf(steps, depth)
  const nodes: PlanNode[] = steps.map((s) => {
    const col = depth.get(s.id) as number
    const row = rows.get(s.id) as number
    const x = INSET + 9 + col * COLUMN
    const y = TOP + row * ROW
    return { id: s.id, col, row, x, y, box: { x: x - 9, y: y - 12, ...BOX } }
  })
  const node = new Map(nodes.map((n) => [n.id, n]))
  const done = new Set(steps.filter((s) => s.done).map((s) => s.id))

  // Where a thread goes up or down: left of a column, clear of the words of the column before.
  const lane = (col: number): number => INSET + 9 + col * COLUMN - 22
  function between(a: PlanNode, b: PlanNode): { d: string; points: Pt[] } {
    const start: Pt = [a.x + 12, a.y]
    const end: Pt = [b.x - 12, b.y]
    if (!nodes.some((n) => n.row === a.row && n.col > a.col && n.col < b.col)) return path(a.row === b.row ? [start, end] : [start, [lane(b.col), a.y], [lane(b.col), b.y], end])
    const under = a.y + ROW - 19
    return path([start, [lane(a.col + 1), a.y], [lane(a.col + 1), under], [lane(b.col), under], [lane(b.col), b.y], end])
  }

  const threads: Thread[] = []
  for (const s of steps) {
    const b = node.get(s.id) as PlanNode
    for (const n of s.needs) {
      const a = n.kind === 'ruled' ? undefined : node.get(n.name)
      const need = `${n.kind}:${n.name}`
      // With no step to come from it is a short end that comes into the mark.
      if (a) threads.push({ from: a.id, to: s.id, need, solid: done.has(a.id), ...between(a, b) })
      else threads.push({ from: null, to: s.id, need, solid: s.done, ...path([[b.x - 20, b.y + 14], [b.x - 20, b.y], [b.x - 12, b.y]]) })
    }
  }

  const width = Math.max(0, ...nodes.map((n) => n.box.x + n.box.w)) + 4
  const height = Math.max(0, ...nodes.map((n) => n.box.y + n.box.h)) + 4
  return { width, height, nodes, threads }
}
