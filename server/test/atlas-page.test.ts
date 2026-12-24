// The same navigation and saved report the terminal uses, read by the page without a browser.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { go, here, overview, resume } from '../../atlas/src/nav/index.ts'
import { after, away, before, sinceOf } from '../../atlas/test/since/example.ts'
import { arrange, fit, frame, move, screen, under } from '../../web/src/atlas/geometry.ts'
import { project } from '../../web/src/atlas/relief.ts'
import { areaRef, decode, encode, initial, keep, link, propose, readReport, removeNote, result, thoughts } from '../../web/src/atlas/workspace.ts'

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

test('the page keeps the scope, decisions, evidence and uncertainties in a real since report', () => {
  const report = sinceOf(before, after, away())
  const lines = readReport(JSON.stringify(report))
  assert.ok(lines)
  const text = lines.join('\n')
  assert.ok(text.includes(report.extent))
  assert.ok(text.includes(report.back!.place.ref))
  for (const entry of [...report.decisions, ...report.changes, ...report.next, ...report.unknowns, ...report.independent.clear]) {
    assert.ok(text.includes(entry.text))
  }
  for (const subject of report.back!.subjects) {
    assert.ok(text.includes(subject.text))
    for (const n of subject.newer) {
      assert.ok(text.includes(n.text))
      for (const limit of n.cannotTell) assert.ok(text.includes(limit))
    }
  }
  assert.equal(readReport(JSON.stringify({ ...report, to: report.from - 1 })), null)
  assert.equal(readReport(JSON.stringify({ ...report, decisions: [{}] })), null)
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
