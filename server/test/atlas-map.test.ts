// What the map shows when its space changes: arithmetic only, no browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Viewport } from '../../atlas/src/nav/index.ts'
import { frame, screen, sight, slip } from '../../web/src/atlas/geometry.ts'
import type { Box, Frame } from '../../web/src/atlas/geometry.ts'
import { project } from '../../web/src/atlas/relief.ts'
import type { Point } from '../../web/src/atlas/relief.ts'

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
  const f = frame(390, 320, false), set = row(12, 700)
  const v = sight(set, { x: 5000, y: 900, zoom: 2 }, f, [])
  assert.equal(v.zoom, .38)
  const seen = set.filter(p => clear(p, v, f, [])).length
  assert.ok(seen >= 3 && seen < 12, String(seen))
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
