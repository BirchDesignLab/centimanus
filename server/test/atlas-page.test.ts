// The same navigation and saved report the terminal uses, read by the page without a browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { go, here, overview, resume } from '../../atlas/src/nav/index.ts'
import { arrange, fit, frame, glance, move, screen, slip, under } from '../../web/src/atlas/geometry.ts'
import { project } from '../../web/src/atlas/relief.ts'
import { areaRef, decode, encode, initial, keep, link, propose, removeNote, result, thoughts } from '../../web/src/atlas/workspace.ts'

test('the atlas page restores a detour on the exact result with the original viewport', () => {
  const db = initial(), w = db.workspaces[0]!
  const original = go(w.nav, result, { viewport: { x: -40.5, y: 16, zoom: 2.1 }, area: 'records' })
  w.nav = go(overview(original), areaRef('compare'))
  const saved = decode(encode(db))!
  assert.deepEqual(here(resume(saved.workspaces[0]!.nav)), here(original))
  assert.deepEqual(saved, db)
})

test('invalid or mismatched saves cannot shadow a landmark or point outside a board', () => {
  const db = initial(), w = db.workspaces[0]!
  w.board.notes.push({ id: 'records', text: 'hi', x: 0, y: 0 })
  assert.equal(decode(encode(db)), null)
  w.board.notes[0]!.id = 'mine'
  w.board.links.push(['mine', 'missing'])
  assert.equal(decode(encode(db)), null)
  w.board.links.length = 0
  w.nav = go(w.nav, { ...result, revision: '0'.repeat(40) })
  assert.equal(decode(encode(db)), null)
  assert.equal(decode('[]'), null)
})

test('previewing and moving proposed notes leaves hand edits alone and connects only explicit arrows', () => {
  const board = initial().workspaces[0]!.board
  const msg = { ...board.entries[0]!, text: 'Sketch → Try -> Decide\n- Independent' }
  board.entries.push({ ...msg, id: 'new' })
  board.notes.push({ x: 78, y: 36, text: 'mine', id: 'mine' })
  const prior = structuredClone(board)
  let i = 0
  const points = Array.from({length:4}, (_, x) => ({ x, y: 8 }))
  const trial = propose(msg, points, () => 'n' + i++)
  assert.deepEqual(trial.links, [['n0', 'n1'], ['n1', 'n2']])
  assert.deepEqual(trial.notes.map(n => n.text), ['Sketch', 'Try', 'Decide', 'Independent'])
  trial.notes[0]!.x += 15
  assert.deepEqual(board, prior)
  const saved = keep(board, trial)
  assert.equal(saved.notes[1]!.x, 15)
  assert.deepEqual(saved.notes[0], prior.notes[0])
  assert.equal(link(saved, 'n1', 'n0').links.length, 1)
  assert.equal(removeNote(saved, 'n1').links.length, 0)
  const long = 'line\n'.repeat(15).trim()
  assert.deepEqual(thoughts(long), [[long]])
})

for (const [width, height] of [[390, 844], [1112, 800]] as const) {
  for (const flat of [true, false]) {
    test(`screen and ground are inverses and zoom follows the gesture at ${width}px, flat ${flat}`, () => {
      const f = frame(width, height, flat)
      const v = { x: 42, y: -187, zoom: 3.13 }
      const a = { x: 41, y: 90 }, b = { x: 81, y: 252 }
      const position = under(a, v, f)
      const next = move(v, f, a, b, 12)
      assert.equal(next.zoom, 5)
      const p = screen(project(position, f), next, f)
      assert.ok(Math.hypot(p.x - b.x, p.y - b.y) < .000001)
      const set = arrange([], false, 8, v, f)
      const extra = arrange(set, false, 3, v, f)
      const pts = [...set, ...extra].map(p => screen(project(p, f), v, f))
      assert.equal(pts.length, 11)
      for (const [i, x] of pts.entries()) {
        for (const y of pts.slice(i + 1)) assert.ok(Math.abs(x.x - y.x) > 184 || Math.abs(x.y - y.y) > 120)
      }
    })
  }
}

test('the personal map can frame work placed beyond its first screen', () => {
  const f = frame(1100, 760, false)
  const points = [{ x: 2800, y: -385 }, { x: 1400, y: 625 }]
  const v = fit(points, f)
  for (const p of points) {
    const shown = screen(project(p, f), v, f)
    assert.ok(shown.x >= 92 && shown.x <= f.w - 92 && shown.y >= 55 && shown.y <= f.h - 55)
  }
})

test('at a glance the first markers of a report are in sight and none lies on another, however small the map', () => {
  for (const [w, h, tall, least, head] of [[816, 738, false, 5, 0], [1211, 738, false, 5, 42], [375, 306, true, 2, 0], [320, 230, true, 1, 0], [375, 690, true, 3, 42]] as const) {
    const f = frame(w, h, false, tall), points = arrange([], false, 5, { x: 0, y: 0, zoom: 1 }, f)
    const v = glance(points, [], f, head), size = slip(w, v.zoom)
    const at = points.map(p => screen(project(p, f), v, f))
    const seen = at.map(p => p.x - size.w / 2 >= 0 && p.x + size.w / 2 <= w && p.y - size.h / 2 >= head && p.y + size.h / 2 <= h - 76)
    assert.ok(seen[0], 'the place left at ' + w)
    assert.ok(seen.filter(Boolean).length >= least, seen.join() + ' at ' + w)
    for (const [i, a] of at.entries()) for (const b of at.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= size.w - 1 || Math.abs(a.y - b.y) >= size.h - 1, 'they cover each other at ' + w)
  }
})

test('at a glance a map with drawings and no marker is framed whole', () => {
  const f = frame(816, 738, false), drawn = [{ x: -1800, y: -900 }, { x: 1700, y: 1100 }]
  assert.deepEqual(glance([], drawn, f), fit(drawn, f))
})
