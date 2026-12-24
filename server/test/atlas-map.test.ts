// What the map shows when its space changes: arithmetic only, no browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Viewport } from '../../atlas/src/nav/index.ts'
import { arrange, frame, screen, sight, slip, upright } from '../../web/src/atlas/geometry.ts'
import type { Box, Frame } from '../../web/src/atlas/geometry.ts'
import { project } from '../../web/src/atlas/relief.ts'
import type { Point } from '../../web/src/atlas/relief.ts'
import { decode, encode, initial, keep, propose } from '../../web/src/atlas/workspace.ts'
import type { Board } from '../../web/src/atlas/workspace.ts'

const home: Viewport = { x: 0, y: 0, zoom: 1 }
const clear = (p: Point, v: Viewport, f: Frame, covers: Box[]) => {
  const { x, y } = screen(project(p, f), v, f), { w, h } = slip(f.w, v.zoom)
  const l = x - w / 2, r = x + w / 2, t = y - h / 2, b = y + h / 2
  return l >= 0 && r <= f.w && t >= 0 && b <= f.h && !covers.some(c => l < c.x + c.w && r > c.x && t < c.y + c.h && b > c.y)
}
const row = (n: number, gap: number, y = 0): Point[] => Array.from({ length: n }, (_, i) => ({ x: (i - (n - 1) / 2) * gap, y }))

test('a view that already shows every piece is given back as it is', () => {
  const f = frame(1000, 700, false)
  assert.equal(sight(row(3, 220), home, f, [{ x: 800, y: 640, w: 180, h: 40 }]), home)
  assert.equal(sight([], home, f, []), home)
})

test('a pan is enough: the zoom stays and the map moves no further than it must', () => {
  const f = frame(1000, 700, false)
  const v = sight([{ x: 640, y: 0 }], home, f, [])
  assert.equal(v.zoom, 1)
  assert.ok(clear({ x: 640, y: 0 }, v, f, []))
  const at = screen(project({ x: 640, y: 0 }, f), v, f), was = screen(project({ x: 640, y: 0 }, f), home, f)
  assert.ok(Math.abs(at.x + slip(f.w, 1).w / 2 - (f.w - 8)) < .1, 'the piece stands at the edge it came in by')
  assert.ok(Math.abs(at.y - was.y) < .001, 'and the map did not move up or down')
})

test('a control over a piece is stepped around', () => {
  for (const [w, h] of [[1000, 700], [390, 600]] as const) {
    const f = frame(w, h, false), at = screen({ x: 0, y: 0 }, home, f)
    const bar = { x: at.x - 90, y: at.y - 20, w: 180, h: 40 }
    assert.ok(!clear({ x: 0, y: 0 }, home, f, [bar]))
    const v = sight([{ x: 0, y: 0 }], home, f, [bar])
    assert.equal(v.zoom, 1)
    assert.ok(clear({ x: 0, y: 0 }, v, f, [bar]))
  }
})

test('zooms out only when no pan shows them all, and only as far as it must', () => {
  const f = frame(700, 640, false), set = row(4, 420)
  const v = sight(set, home, f, [{ x: 500, y: 600, w: 180, h: 40 }])
  assert.ok(v.zoom < 1 && v.zoom > .38)
  for (const p of set) assert.ok(clear(p, v, f, []))
  // One step nearer they no longer fit side by side.
  const xs = set.map(p => screen(project(p, f), { ...v, zoom: v.zoom * 1.05 }, f).x)
  assert.ok(Math.max(...xs) - Math.min(...xs) + slip(f.w, v.zoom * 1.05).w + 16 > f.w)
})

test('never goes past the smallest zoom, and then shows as many as it can', () => {
  const f = frame(390, 320, false), set = row(12, 1100)
  const v = sight(set, { x: 5000, y: 900, zoom: 2 }, f, [])
  assert.equal(v.zoom, .38)
  assert.equal(set.filter(p => clear(p, v, f, [])).length, 2)
})

// For each pair, how much of a piece the other hides.
const lie = (set: Point[], v: Viewport, f: Frame) => {
  const { w, h } = slip(f.w, v.zoom), at = set.map(p => screen(project(p, f), v, f))
  return at.flatMap((a, i) => at.slice(i + 1).map(b => Math.max(0, w - Math.abs(a.x - b.x)) * Math.max(0, h - Math.abs(a.y - b.y)) / (w * h)))
}

test('stops zooming out before pieces lie on each other, and shows the first ones', () => {
  const f = frame(390, 320, false), set = row(12, 700), v = sight(set, home, f, [])
  assert.ok(v.zoom > .38 && v.zoom < 1)
  assert.ok(lie(set, v, f).every(part => part <= .001))
  const seen = set.map(p => clear(p, v, f, [])), n = seen.filter(Boolean).length
  assert.ok(n > 1 && n < 12)
  assert.deepEqual(seen, set.map((_, i) => i < n))
})

test('passes over a zoom at which they would lie on each other when a smaller one is clear again', () => {
  // Pieces are drawn narrower below 80%, so a row that touches at 85% is clear at 75%.
  const f = frame(900, 700, false), set = row(5, 208 / f.unit), v = sight(set, home, f, [])
  assert.ok(lie(set, { ...home, zoom: .85 }, f).some(part => part > .001))
  assert.ok(v.zoom < .8 && lie(set, v, f).every(part => part <= .001))
  assert.ok(set.every(p => clear(p, v, f, [])))
})

test('two pieces on top of each other do not stop it, two that share an edge do', () => {
  const f = frame(1000, 700, false), far = { x: 1300, y: 0 }
  const top = [{ x: 0, y: 0 }, { x: 20, y: 10 }, far], v = sight(top, home, f, [])
  assert.ok(v.zoom < 1 && top.every(p => clear(p, v, f, [])))
  const edge = [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 1800, y: 0 }], u = sight(edge, home, f, [])
  for (const [i, part] of lie(edge, u, f).entries()) assert.ok(part <= lie(edge, home, f)[i]! + .001)
  assert.ok(!edge.every(p => clear(p, u, f, [])))
})

test('a panel says how large the map is and never which way it lies', () => {
  const alone = frame(390, 726, false), open = frame(390, 319, false, upright(390, 726))
  assert.equal(frame(390, 319, false).tall, false)
  assert.ok(open.tall && alone.tall && open.unit < alone.unit)
  // What was below stays below.
  const [a, b] = [{ x: 0, y: 0 }, { x: 200, y: 0 }].map(p => screen(project(p, open), home, open))
  assert.ok(b!.y > a!.y && Math.abs(b!.x - a!.x) < .001)
  assert.deepEqual(frame(1000, 700, false, false), frame(1000, 700, false))
})

test('a note moved by hand is where the hand put it through a preview, a move of the draft, keep, undo and a reload', () => {
  const db = initial(), w = db.workspaces[0]!, hand = { id: 'mine', text: 'Mine', x: -83.25, y: 41.5 }
  w.board.notes.push(hand, { id: 'other', text: 'Other', x: 300, y: 90 })
  const f = frame(1024, 624, false), msg = { ...w.board.entries[1]!, text: 'One -> Two -> Three' }
  const held = (b: Board) => assert.deepEqual(b.notes.find(n => n.id === 'mine'), { id: 'mine', text: 'Mine', x: -83.25, y: 41.5 })
  let i = 0
  const draft = propose(msg, arrange(w.board.notes, true, 3, home, f), () => 'n' + i++)
  held(w.board)
  // Showing the draft gives a view back and touches neither the notes nor the view it was given.
  sight(draft.notes, home, frame(690, 624, false, false), [])
  assert.deepEqual(home, { x: 0, y: 0, zoom: 1 })
  held(w.board)
  const moved = { ...draft, notes: draft.notes.map(n => n.id === 'n1' ? { ...n, x: n.x + 40 } : n) }
  const kept = keep(w.board, moved)
  held(kept)
  assert.equal(kept.notes.find(n => n.id === 'n1')!.x, draft.notes[1]!.x + 40)
  // Undo is the board from before, and that is what a reload reads.
  assert.equal(w.board.notes.length, 2)
  held(w.board)
  for (const board of [kept, w.board]) held(decode(encode({ ...db, workspaces: [{ ...w, board }] }))!.workspaces[0]!.board)
})

test('a view saved from closer than the map goes itself is turned aside from rightly', () => {
  const f = frame(1000, 700, false)
  for (const set of [[{ x: 200, y: 90 }], [{ x: 200, y: 90 }, { x: 320, y: -60 }]]) {
    const v = sight(set, { x: -40, y: 25, zoom: 7.5 }, f, [{ x: 800, y: 640, w: 180, h: 40 }])
    assert.ok(set.every(p => clear(p, v, f, [])), JSON.stringify(v))
  }
})

test('a map too small for one piece still puts it in the middle', () => {
  const f = frame(320, 50, false), p = { x: 900, y: 400 }
  const at = screen(project(p, f), sight([p], home, f, []), f)
  assert.ok(Math.abs(at.x - 160) < .001 && Math.abs(at.y - 25) < .001)
})

test('a piece near a control in both shapes and pitches is shown whatever view was saved', () => {
  const covers = (f: Frame): Box[] => [{ x: f.w / 2 - 150, y: 12, w: 300, h: 46 }, { x: f.w - 150, y: f.h - 50, w: 138, h: 37 }]
  for (const [w, h] of [[1000, 690], [390, 720], [390, 320], [500, 296]] as const) for (const flat of [true, false]) {
    const f = frame(w, h, flat)
    for (const view of [home, { x: -900, y: 340, zoom: .38 }, { x: 240, y: -600, zoom: 5 }]) {
      const set = [{ x: 100, y: 60 }, { x: 260, y: -40 }]
      const v = sight(set, view, f, covers(f))
      for (const p of set) assert.ok(clear(p, v, f, covers(f)), JSON.stringify({ w, h, flat, view, v }))
      assert.ok(v.zoom >= .38 && v.zoom <= view.zoom)
    }
  }
})
