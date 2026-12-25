// One design: what the conversation offers, what the person did by hand, and that neither is lost to the other.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Box, CanvasEvent, Kind, Op } from '../src/canvas/events.ts'
import {
  add, ask, begin, brief, canDiscard, canKeep, canRedo, canUndo, choices, choose, clean, discard, fit, grab, hear, hidden, hold, keep, letGo, MOST_PIECES,
  MOST_STEPS, pin, redo, remove, retry, see, set, standing, told, undo, yoursIn,
} from '../src/canvas/design.ts'
import type { Design, Field, Seen } from '../src/canvas/design.ts'
import { leftOut, load, LONGEST_SAVE, save } from '../src/canvas/saved.ts'
import { done, failed, numbers, open, PROJECT, propose, say, shuffle, TALK } from './canvas-help.ts'

const none = begin(PROJECT, TALK)
const box = (x: number, y = 0, w = 4, h = 2): Box => ({ x, y, w, h })
const head = (text = 'Welcome back', at = box(0)): Op => ({ op: 'put', id: 'title', kind: 'heading', box: at, texts: { text } })
const back = (at = box(10)): Op => ({ op: 'put', id: 'way-back', kind: 'action', box: at, texts: { text: 'Whole project', leads: 'whole project' } })
const result = (id = 'last', covers = 'r1', at = box(0, 4)): Op => ({ op: 'put', id, kind: 'result', box: at, ref: 'p/trial/' + covers, texts: { label: 'Result', text: 'It held', covers } })
const all = (d: Design, ...events: CanvasEvent[]): Design => events.reduce((d, e) => hear(d, e).design, d)
const piece = (d: Design, id: string, before = false) => see(d, before).find((p) => p.id === id)
const ids = (d: Design, before = false) => see(d, before).map((p) => p.id)
const two = { turn: 't2' }
/** One whole turn that brought a heading, a control and a result. */
const first = all(none, open(), propose(1, [head(), back()]), propose(2, [result()]), done(3))
/** The same, kept as revision 1. */
const kept = keep(first)
/** What a person sees and what is said of it, without the counts of what came late. */
const shown = (d: Design) => ({ see: see(d), before: see(d, true), choices: choices(d), brief: brief(d) })

test('pieces are there as they arrive, and nothing is kept by arriving', () => {
  const d = all(none, open(), propose(1, [head()]))
  assert.deepEqual(ids(d), ['title'])
  assert.equal(piece(d, 'title')?.fresh, true)
  assert.deepEqual([d.mine.kept, ids(d, true), canKeep(d)], [{ n: 0, pieces: [] }, [], null])
})

test('keep makes one revision, and one undo takes it back', () => {
  assert.equal(canKeep(first), 'whole')
  assert.deepEqual([kept.mine.kept.n, ids(kept), ids(kept, true), canKeep(kept)], [1, ['title', 'way-back', 'last'], ['title', 'way-back', 'last'], null])
  assert.ok(see(kept).every((p) => !p.fresh))
  const u = undo(kept)
  assert.deepEqual(shown(u), shown(first), 'what was offered is offered again')
  assert.equal(canKeep(u), 'whole')
  assert.deepEqual(shown(redo(u)), shown(kept))
  const other = keep(set(u, 'title', 'text', 'Hello'))
  assert.equal(other.mine.kept.n, 2, 'a number is never used for another revision')
})

test('discard and Before change only what was offered; hand edits to kept pieces stay', () => {
  let d = set(kept, 'title', 'text', 'My words')
  d = all(d, open(1, two), propose(1, [{ op: 'set', id: 'way-back', box: box(3, 9) }, result('newer', 'r2', box(8, 4))], two), done(2, two))
  assert.deepEqual(piece(d, 'way-back')?.changed, ['box'])
  assert.equal(piece(d, 'title', true)?.texts.text, 'My words')
  assert.deepEqual(piece(d, 'way-back', true)?.box, box(10))
  d = set(d, 'newer', 'box', box(12, 4))
  const gone = discard(d)
  assert.deepEqual([ids(gone), piece(gone, 'title')?.texts.text, piece(gone, 'way-back')?.box], [['title', 'way-back', 'last'], 'My words', box(10)])
  assert.equal(canDiscard(gone), false)
  assert.deepEqual(piece(undo(gone), 'newer')?.box, box(12, 4), 'a hand edit to an offered piece comes back')
  assert.equal(gone.mine.kept.n, 1)
})

test('what the person set stays, and what the turn wanted is an open choice', () => {
  let d = all(none, open(), propose(1, [head(), back()]))
  d = set(set(d, 'way-back', 'box', box(0, 14)), 'title', 'text', 'Mine')
  assert.deepEqual(choices(d), [])
  d = all(d, propose(2, [head('Theirs', box(1)), { op: 'set', id: 'way-back', box: box(5), texts: { text: 'All of it' } }]))
  assert.deepEqual([piece(d, 'way-back')?.box, piece(d, 'title')?.texts.text], [box(0, 14), 'Mine'])
  assert.deepEqual([piece(d, 'title')?.box, piece(d, 'way-back')?.texts.text], [box(1), 'All of it'], 'the other fields still arrive')
  assert.deepEqual(choices(d).map((c) => [c.id, c.field, c.mine, c.theirs]), [['title', 'text', 'Mine', 'Theirs'], ['way-back', 'box', box(0, 14), box(5)]])

  const later = all(d, propose(3, [{ op: 'set', id: 'title', texts: { text: 'Theirs again' } }]))
  assert.deepEqual(choices(later).filter((c) => c.id === 'title').map((c) => c.theirs), ['Theirs again'], 'one choice, with the newest wish')

  const mine = choose(d, 'title', 'text', 'mine'), theirs = choose(d, 'title', 'text', 'theirs')
  assert.deepEqual([piece(mine, 'title')?.texts.text, piece(theirs, 'title')?.texts.text], ['Mine', 'Theirs'])
  for (const c of [mine, theirs]) {
    assert.deepEqual(choices(c).map((c) => c.id), ['way-back'])
    assert.deepEqual(shown(undo(c)), shown(d))
  }
})

test('a turn that asks for exactly what is there leaves no choice', () => {
  let d = set(all(none, open(), propose(1, [head()])), 'title', 'text', 'Mine')
  d = all(d, propose(2, [head('Theirs')]))
  assert.equal(choices(d).length, 1)
  d = all(d, propose(3, [head('Mine')]))
  assert.deepEqual(choices(d), [])
})

test('moving a piece again while a choice is open leaves the choice open', () => {
  let d = set(all(none, open(), propose(1, [head()])), 'title', 'box', box(5))
  d = all(d, propose(2, [head('Welcome back', box(9))]))
  d = set(d, 'title', 'box', box(6))
  assert.deepEqual(choices(d).map((c) => [c.mine, c.theirs]), [[box(6), box(9)]])
  assert.deepEqual(choices(set(d, 'title', 'box', box(9))), [])
})

test('a change is judged by what it ends as, not by what it passes through', () => {
  const asked = all(set(first, 'title', 'text', 'Hello'), open(0, two), propose(1, [head('You left off')], two))
  const type = (d: Design, ...texts: string[]) => letGo(texts.reduce(hold, grab(d, 'title', 'text')), texts.at(-1))
  const wants = (d: Design) => choices(d).map((c) => [c.mine, c.theirs])
  assert.deepEqual(wants(type(asked, 'You left of', 'You left off', 'You left off at')), [['You left off at', 'You left off']])
  assert.deepEqual(wants(type(asked, 'You', 'You left off')), [], 'ending on the same words is no choice')
  const mid = load(save(hold(hold(grab(asked, 'title', 'text'), 'You left off'), 'You left off at')), PROJECT)
  assert.ok(mid.ok)
  assert.deepEqual(wants(mid.design), [['You left off at', 'You left off']], 'also when it was saved on the way')
  // The answer agreed with what was there, so there is nothing to ask when the person goes on from it.
  const agreed = all(set(first, 'title', 'text', 'Hello'), open(0, two), propose(1, [head('Hello')], two))
  assert.deepEqual(wants(type(agreed, 'Hello t', 'Hello there')), [])
  // It came while they were writing, and wants something else than what they ended with.
  const during = all(hold(grab(all(first, open(0, two)), 'title', 'text'), 'M'), propose(1, [head('Theirs')], two))
  assert.deepEqual(wants(letGo(hold(during, 'Mine'), 'Mine')), [['Mine', 'Theirs']])
  // A run of arrow keys goes through the place the answer wants.
  const moved = all(set(first, 'way-back', 'box', box(4)), open(0, two), propose(1, [back(box(6))], two))
  const run = [5, 6, 7].reduce((d, x, i) => set(d, 'way-back', 'box', box(x), i > 0), moved)
  assert.deepEqual(wants(run), [[box(7), box(6)]])
  assert.deepEqual(wants(set(moved, 'way-back', 'box', box(6))), [])
  assert.deepEqual(shown(undo(run)), shown(moved), 'and is one step')
})

test('another thing under the name of a piece they hold on to is said, and never comes up or is kept unasked', () => {
  const one = { turn: 't1', attempt: 1 }, other = { ...result('note', 'r2'), texts: { label: 'Other', text: 'Another' } } as Op
  // They moved a note. The answer broke off, and started over without it. They discard, see another thing under its name, and undo.
  const moved = set(all(none, open(), propose(1, [result('note', 'r1')]), failed(2)), 'note', 'box', box(9, 9))
  const later = all(discard(all(retry(moved, 't1'), open(0, one), done(1, one))), open(0, two), propose(1, [other], two), done(2, two))
  assert.deepEqual([see(later).map((p) => p.ref), hidden(later)], [['p/trial/r2'], []])
  const held = undo(later)
  assert.deepEqual([see(held).map((p) => [p.ref, p.box]), hidden(held).map((p) => p.ref)], [[['p/trial/r1', box(9, 9)]], ['p/trial/r2']])
  assert.deepEqual(see(keep(held)).map((p) => p.ref), ['p/trial/r1'])

  const off = remove(held, 'note')
  assert.deepEqual([ids(off), choices(off).map((c) => [c.id, c.field, c.mine, c.theirs, c.piece.ref])], [[], [['note', 'piece', 'gone', 'here', 'p/trial/r2']]])
  assert.deepEqual(shown(undo(off)), shown(held))
  assert.deepEqual(shown(redo(undo(off))), shown(off))
  const again = load(save(off), PROJECT)
  assert.ok(again.ok)
  assert.deepEqual(shown(again.design), shown(off))
  // With something else to keep, it stays out of that too, and stays a choice.
  const more = keep(add(off, 'text', box(0, 12), { text: 'Mine' }))
  assert.deepEqual([see(more).map((p) => p.kind), choices(more).map((c) => c.piece.ref)], [['text'], ['p/trial/r2']])
  assert.deepEqual(see(choose(off, 'note', 'piece', 'theirs')).map((p) => p.ref), ['p/trial/r2'])
  assert.deepEqual([ids(choose(off, 'note', 'piece', 'mine')), choices(choose(off, 'note', 'piece', 'mine'))], [[], []])
})

test('nothing of a pinned piece moves, and unpinning loses no choice', () => {
  let d = pin(all(none, open(), propose(1, [head(), result()])), 'last', true)
  assert.deepEqual([piece(d, 'last')?.pinned, piece(d, 'last')?.set], [true, []])
  d = all(d, propose(2, [{ op: 'set', id: 'last', box: box(9, 9), texts: { covers: 'r9' } }]))
  assert.deepEqual([piece(d, 'last')?.box, piece(d, 'last')?.texts.covers], [box(0, 4), 'r1'])
  assert.deepEqual(choices(d).map((c) => c.field), ['box', 'covers'])
  const off = pin(d, 'last', false)
  assert.deepEqual([piece(off, 'last')?.pinned, piece(off, 'last')?.box, choices(off).length], [false, box(0, 4), 2])
  const free = pin(pin(d, 'title', true), 'title', false)
  assert.deepEqual(piece(free, 'title'), piece(d, 'title'), 'a piece only pinned is the conversation\'s again')
})

test('a piece the person touched is not removed, and one they removed does not come back unasked', () => {
  let d = set(all(none, open(), propose(1, [head(), back(), result()])), 'title', 'text', 'Mine')
  d = remove(d, 'way-back')
  d = all(d, propose(2, [{ op: 'remove', id: 'title' }, { op: 'remove', id: 'last' }, back(box(1, 1))]))
  assert.deepEqual(ids(d), ['title'], 'an untouched piece goes')
  assert.deepEqual(choices(d).map((c) => [c.id, c.field, c.mine, c.theirs]), [['title', 'piece', 'here', 'gone'], ['way-back', 'piece', 'gone', 'here']])
  assert.deepEqual(ids(choose(d, 'title', 'piece', 'theirs')), [])
  assert.deepEqual(choices(choose(d, 'title', 'piece', 'mine')).map((c) => c.id), ['way-back'])
  const again = choose(d, 'way-back', 'piece', 'theirs')
  assert.deepEqual(piece(again, 'way-back')?.box, box(1, 1))
  assert.deepEqual(choices(choose(d, 'way-back', 'piece', 'mine')).map((c) => c.id), ['title'])
})

test('a removal by hand holds through keep, also against a later turn', () => {
  let d = keep(remove(first, 'last'))
  assert.deepEqual(ids(d), ['title', 'way-back'])
  d = all(d, open(1, two), propose(1, [result()], two), done(2, two))
  assert.deepEqual([ids(d), choices(d).map((c) => [c.id, c.mine])], [['title', 'way-back'], [['last', 'gone']]])
  const next = keep(set(d, 'title', 'text', 'x'))
  assert.deepEqual(choices(next).map((c) => c.id), ['last'], 'and the open choice stays open')
  assert.deepEqual(ids(choose(next, 'last', 'piece', 'theirs')), ['title', 'way-back', 'last'])
})

test('a removal that was kept is remembered through a discard', () => {
  let d = keep(remove(first, 'last'))
  d = discard(all(d, open(1, two), propose(1, [head('Other')], two), done(2, two)))
  d = all(d, open(1, { turn: 't3' }), propose(1, [result()], { turn: 't3' }))
  assert.deepEqual(choices(d).map((c) => [c.id, c.mine]), [['last', 'gone']])
})

test('choices that are open at keep stay open, and mine stands', () => {
  let d = set(all(none, open(), propose(1, [head()])), 'title', 'text', 'Mine')
  d = keep(all(d, propose(2, [head('Theirs')]), done(3)))
  assert.equal(d.mine.kept.pieces[0]?.texts.text, 'Mine')
  assert.deepEqual(choices(d).map((c) => [c.mine, c.theirs]), [['Mine', 'Theirs']])
  assert.equal(piece(choose(d, 'title', 'text', 'theirs'), 'title')?.texts.text, 'Theirs')
  assert.deepEqual(choices(choose(d, 'title', 'text', 'mine')), [])
  const later = all(d, open(1, two), propose(1, [head('Third')], two))
  assert.deepEqual(choices(later).map((c) => c.theirs), ['Third'], 'what the person set is theirs in the next turn too')
})

test('a field in the hand is the person\'s from its start, and given back when nothing changed', () => {
  const d = all(none, open(), propose(1, [head()]))
  const held = all(grab(d, 'title', 'box'), propose(2, [head('New words', box(9))]))
  assert.deepEqual([piece(held, 'title')?.box, piece(held, 'title')?.texts.text], [box(0), 'New words'])
  const same = letGo(held)
  assert.deepEqual([piece(same, 'title')?.box, choices(same), canUndo(same)], [box(9), [], false])
  assert.deepEqual(shown(letGo(held, box(0))), shown(same), 'put down where it was taken up')
  const moved = letGo(held, box(3))
  assert.deepEqual([piece(moved, 'title')?.box, choices(moved).map((c) => c.theirs)], [box(3), [box(9)]])
  assert.deepEqual(piece(undo(moved), 'title')?.box, box(9), 'the undone move uncovers what arrived')
  assert.deepEqual(choices(redo(undo(moved))).map((c) => c.theirs), [box(9)])
})

test('a held piece that the turn takes away or starts over is still there', () => {
  const held = grab(all(none, open(), propose(1, [head()])), 'title', 'box')
  assert.deepEqual(ids(all(held, propose(2, [{ op: 'remove', id: 'title' }]))), ['title'])
  const over = letGo(all(held, open(0, { attempt: 1 })), box(7))
  assert.deepEqual(piece(over, 'title')?.box, box(7))
})

test('an event that cannot be applied is left out whole, said, and what follows counts', () => {
  const bad: [string, Op[]][] = [
    ['another kind', [{ op: 'put', id: 'title', kind: 'text', box: box(0), texts: { text: 'x' } }]],
    ['another ref', [{ op: 'put', id: 'last', kind: 'result', box: box(0), ref: 'p/trial/other', texts: { label: 'x' } }]],
    ['a text it does not have', [{ op: 'set', id: 'title', texts: { covers: 'r' } }]],
    ['an unknown piece set', [{ op: 'set', id: 'nobody', box: box(0) }]],
    ['an unknown piece removed', [{ op: 'remove', id: 'nobody' }]],
    ['a name that is kept for the person', [{ op: 'put', id: 'by-hand-1', kind: 'text', box: box(0), texts: { text: 'x' } }]],
  ]
  for (const [what, ops] of bad) {
    const d = all(none, open(), propose(1, [head(), result()]))
    const h = hear(d, propose(2, [{ op: 'set', id: 'title', texts: { text: 'half' } }, ...ops]))
    assert.ok(h.why, what)
    assert.deepEqual(see(h.design), see(d), what)
    assert.equal(standing(h.design).refused.length, 1, what)
    assert.equal(piece(all(h.design, propose(3, [head('After')])), 'title')?.texts.text, 'After', what)
  }
})

test('a put on an id that is there sets what it names, so nothing is there twice', () => {
  const d = all(first, open(0, two), propose(1, [head('One'), head('Two', box(2))], two))
  assert.deepEqual([ids(d), piece(d, 'title')?.box, piece(d, 'title')?.texts.text], [['title', 'way-back', 'last'], box(2), 'Two'])
  const k = all(kept, open(1, two), propose(1, [{ op: 'put', id: 'last', kind: 'result', box: box(1, 4), texts: { label: 'Only this' } }], two))
  assert.deepEqual([ids(k).length, piece(k, 'last')?.texts], [3, { label: 'Only this', text: 'It held', covers: 'r1' }])
})

test('there are never more than so many pieces', () => {
  const many = (n: number, from = 0): Op[] => Array.from({ length: n }, (_, i) => ({ op: 'put', id: 'p' + (from + i), kind: 'text', box: box(0), texts: { text: 'x' } }))
  let d = all(none, open(), propose(1, many(MOST_PIECES - 1)))
  assert.ok(hear(d, propose(2, many(2, 100))).why)
  d = add(d, 'text', box(0), { text: 'mine' })
  assert.equal(ids(d).length, MOST_PIECES)
  assert.equal(add(d, 'text', box(0), { text: 'one more' }), d)
  assert.ok(hear(d, propose(2, many(1, 100))).why)
  const full = all(undo(d), propose(2, many(1, 100)))
  assert.deepEqual([ids(full).length, canRedo(full), redo(full)], [MOST_PIECES, false, full], 'a redo does not push past it either')
})

test('an undo may bring back more pieces than there is room for: nothing is lost, and what adds none still counts', () => {
  const many = Array.from({ length: MOST_PIECES - 1 }, (_, i): Op => ({ op: 'put', id: 'p' + i, kind: 'text', box: box(0), texts: { text: 'x' } }))
  let d = set(all(none, open(), propose(1, [head(), ...many])), 'title', 'text', 'Mine')
  d = choose(all(d, propose(2, [{ op: 'remove', id: 'title' }])), 'title', 'piece', 'theirs')
  d = undo(all(d, propose(3, [back()])))
  assert.equal(ids(d).length, MOST_PIECES + 1)
  d = all(d, propose(4, [{ op: 'set', id: 'p0', texts: { text: 'new' } }]), done(5))
  assert.deepEqual([piece(d, 'p0')?.texts.text, canKeep(d), canKeep(remove(d, 'p1'))], ['new', null, 'whole'])
})

test('a piece made by hand has a name no turn can take, and a turn may offer to change it', () => {
  let d = add(kept, 'text', box(2, 8), { text: 'My note' })
  const id = ids(d).at(-1) as string
  assert.equal(id, 'by-hand-1')
  assert.deepEqual(ids(d, true), ids(d), 'it is there under Before too')
  d = all(d, open(1, two), propose(1, [{ op: 'set', id, box: box(3, 8), texts: { text: 'Better' } }], two), done(2, two))
  assert.deepEqual([piece(d, id)?.texts.text, choices(d).map((c) => c.field)], ['My note', ['box', 'text']])
  assert.equal(piece(discard(d), id)?.texts.text, 'My note', 'and a discard leaves it')
  assert.equal(piece(choose(d, id, 'text', 'theirs'), id)?.texts.text, 'Better')
  assert.deepEqual(ids(remove(d, id)), ['title', 'way-back', 'last'])
  assert.equal(ids(add(undo(add(kept, 'text', box(0), { text: 'a' })), 'text', box(0), { text: 'b' })).at(-1), 'by-hand-2', 'a name is not used twice')
})

test('a turn written against another revision is stale, and the live offer stays', () => {
  const d = all(kept, open(1, two), propose(1, [result('newer', 'r2')], two))
  const h = hear(d, open(0, { turn: 'old' }))
  assert.equal(h.how, 'stale')
  const after = all(h.design, propose(1, [{ op: 'remove', id: 'title' }], { turn: 'old' }))
  assert.deepEqual(see(after), see(d))
  assert.deepEqual([standing(after).turn?.turn, standing(after).stale], ['t2', true])
  assert.equal(standing(hear(kept, open(0, two)).design).state, 'stale')
})

const move = (id: string, at: Box): Op => ({ op: 'set', id, box: at })
/** A second answer with no keep before it, that only moves one piece. */
const second = (d: Design, attempt = 0) => all(d, open(0, { ...two, attempt }), propose(1, [move('last', box(8, 8))], { ...two, attempt }), done(2, { ...two, attempt }))

test('a follow-up builds on what is in sight, though nothing was kept', () => {
  const d = second(first)
  assert.deepEqual([ids(d), piece(d, 'last')?.box, piece(d, 'title')?.box], [['title', 'way-back', 'last'], box(8, 8), box(0)])
  assert.deepEqual([d.mine.kept.n, ids(d, true), standing(d).refused, standing(d).answers], [0, [], [], 2])
  assert.deepEqual(brief(d).pieces.map((p) => p.offered), [true, true, true])
  const k = keep(d)
  assert.deepEqual([k.mine.kept.n, ids(k), piece(k, 'last')?.box], [1, ['title', 'way-back', 'last'], box(8, 8)], 'one keep, one revision')
  assert.deepEqual(shown(undo(k)), shown(d))
  const gone = discard(d)
  assert.deepEqual([ids(gone), shown(undo(gone))], [[], shown(d)], 'one discard puts away both, and one undo brings both back')
})

test('what the newest answer did is told apart from what an answer before it brought', () => {
  const by = (d: Design) => see(d).map((p) => [p.id, p.latest])
  assert.deepEqual(by(first), [['title', 'new'], ['way-back', 'new'], ['last', 'new']])
  assert.deepEqual(by(second(first)), [['title', null], ['way-back', null], ['last', 'changed']])
  assert.deepEqual(by(set(second(first), 'last', 'box', box(1, 1))), [['title', null], ['way-back', null], ['last', null]], 'what the person then changed is theirs')
  assert.deepEqual([by(kept), see(second(first), true)], [[['title', null], ['way-back', null], ['last', null]], []])
  assert.deepEqual(by(all(kept, open(1, two), propose(1, [result('newer', 'r2')], two))).at(-1), ['newer', 'new'])
})

test('a follow-up builds on an answer that broke off or was replaced, and on what it had taken away', () => {
  const some = all(none, open(), propose(1, [head(), back(), result()]), propose(2, [{ op: 'remove', id: 'way-back' }]))
  for (const [what, d] of [
    ['still arriving', some], ['failed', all(some, failed(3))], ['lost', told(some, { turn: 't1', attempt: 0, what: 'lost' })],
    ['cancelled', told(some, { turn: 't1', attempt: 0, what: 'cancelled' })],
  ] as const) assert.deepEqual(ids(second(d)), ['title', 'last'], what)
  assert.equal(standing(second(all(none, open(), say(1, 'Only words'), done(2)))).answers, 0, 'an answer that changed nothing is none to put away')
})

test('hand edits and open choices go on into the follow-up', () => {
  let d = set(all(none, open(), propose(1, [head(), result()])), 'title', 'text', 'Mine')
  d = set(all(d, propose(2, [head('Theirs')]), done(3)), 'last', 'box', box(2, 2))
  d = second(d)
  assert.deepEqual([piece(d, 'title')?.texts.text, piece(d, 'last')?.box], ['Mine', box(2, 2)])
  assert.deepEqual(choices(d).map((c) => [c.id, c.theirs]), [['title', 'Theirs'], ['last', box(8, 8)]])
})

test('a retry of a follow-up starts from what that turn had started from, not from its own half', () => {
  let d = all(first, open(0, two), propose(1, [head('Half'), result('half', 'r9', box(9, 9))], two), failed(2, 'Busy', two))
  assert.deepEqual(ids(d), ['title', 'way-back', 'last', 'half'])
  d = second(retry(d, 't2'), 1)
  assert.deepEqual([ids(d), piece(d, 'title')?.texts.text, piece(d, 'last')?.box, standing(d).answers], [['title', 'way-back', 'last'], 'Welcome back', box(8, 8), 2])
  d = all(d, open(0, { turn: 't3' }), propose(1, [head('Third')], { turn: 't3' }))
  assert.deepEqual([piece(d, 'title')?.texts.text, piece(d, 'last')?.box], ['Third', box(8, 8)])
})

test('after a discard between ask and open the follow-up starts from what is kept, and undo brings both', () => {
  const d = all(discard(ask(first, 't2')), open(0, two), propose(1, [head('Anew')], two))
  assert.deepEqual([ids(d), standing(d).answers], [['title'], 1])
  const u = undo(d)
  assert.deepEqual([ids(u), piece(u, 'title')?.texts.text], [['title', 'way-back', 'last'], 'Anew'], 'the first answer is back, with the second on it')
  const more = all(u, propose(2, [move('last', box(8, 8))], two), done(3, two))
  assert.deepEqual([piece(more, 'last')?.box, standing(more).refused], [box(8, 8), []])
  const r = redo(all(u, propose(2, [back(box(1, 1))], two), done(3, two)))
  assert.deepEqual([ids(r), piece(r, 'way-back')?.box, canKeep(r)], [['title', 'way-back'], box(1, 1), 'whole'], 'and redo has all of the second alone')
  assert.deepEqual(ids(discard(more)), [])
  const other = hear(d, propose(2, [{ op: 'put', id: 'last', kind: 'text', box: box(0), texts: { text: 'x' } }], two))
  assert.deepEqual([other.why, standing(other.design).refused, standing(undo(other.design)).refused.length], [undefined, [], 1], 'what cannot be used is said where it is so')
  const again = second(retry(told(u, { ...two, attempt: 0, what: 'lost' }), 't2'), 1)
  assert.deepEqual([piece(again, 'title')?.texts.text, piece(again, 'last')?.box, ids(redo(again))], ['Welcome back', box(8, 8), []], 'a retry too, on either')
})

test('a follow-up goes through save and load, and what undo can reach goes with it', () => {
  const live = all(discard(ask(set(first, 'title', 'box', box(3)), 't2')), open(0, two), propose(1, [head('Anew')], two))
  for (const d of [second(first), undo(live), live, second(retry(told(second(first).turns.turns.length ? all(first, open(0, two), propose(1, [head('Half')], two)) : first, { ...two, attempt: 0, what: 'lost' }), 't2'), 1)]) {
    const l = load(save(d), PROJECT)
    assert.ok(l.ok, l.ok ? '' : l.why)
    assert.deepEqual([shown(l.design), standing(l.design).answers], [shown(d), standing(d).answers])
    assert.deepEqual(shown(undo(l.design)), shown(undo(d)))
    const goes = (x: Design) => shown(all(x, propose(2, [head('Later')], two), done(3, two)))
    assert.deepEqual(goes(l.design), goes(d), 'and goes on the same')
  }
})

test('what the person touched stays in sight when a retry has not brought it yet', () => {
  const d = set(first, 'title', 'text', 'Mine')
  const next = all(retry(told(all(d, open(0, two), propose(1, [result('newer', 'r2')], two)), { ...two, attempt: 0, what: 'lost' }), 't2'))
  const held = set(next, 'newer', 'box', box(8)), over = all(held, open(0, { ...two, attempt: 1 }))
  assert.deepEqual([ids(over), piece(over, 'newer')?.box, piece(over, 'title')?.texts.text], [['title', 'way-back', 'last', 'newer'], box(8), 'Mine'])
  assert.deepEqual(ids(discard(over)), [])
  assert.equal(piece(undo(discard(over)), 'title')?.texts.text, 'Mine')
})

test('a retry starts over on what is kept, nothing is there twice, and hand edits hold', () => {
  let d = set(all(none, open(), propose(1, [head(), back()])), 'title', 'box', box(6))
  d = told(d, { turn: 't1', attempt: 0, what: 'lost' })
  assert.deepEqual([standing(d).state, canKeep(d)], ['lost', 'arrived'])
  d = retry(d, 't1')
  assert.deepEqual([ids(d), canKeep(d), standing(d).state], [['title', 'way-back'], null, 'arriving'], 'what had arrived stays until the new answer opens')
  d = all(d, open(0, { attempt: 1 }), propose(1, [head(), back()], { attempt: 1 }), done(2, { attempt: 1 }), propose(2, [result()]))
  assert.deepEqual([ids(d).sort(), piece(d, 'title')?.box], [['title', 'way-back'], box(6)])
})

test('a turn that broke off: what arrived may be kept or put away, and what comes late changes nothing', () => {
  const some = all(none, open(), propose(1, [head()]))
  for (const [what, d] of [
    ['lost', told(some, { turn: 't1', attempt: 0, what: 'lost' })], ['cancelled', told(some, { turn: 't1', attempt: 0, what: 'cancelled' })],
    ['failed', all(some, failed(2))],
  ] as const) {
    assert.deepEqual([standing(d).state, canKeep(d), canDiscard(d)], [what, 'arrived', true])
    for (const settled of [keep(d), discard(d)]) {
      const late = hear(settled, propose(3, [back()]))
      assert.equal(late.how, 'late')
      assert.deepEqual(shown(late.design), shown(settled))
      assert.equal(standing(settled).state, 'settled')
      assert.equal(standing(undo(settled)).state, what)
    }
  }
  const early = discard(some)
  assert.deepEqual([ids(early), standing(undo(early)).state], [[], 'cancelled'], 'a discard while it arrives stops it')
})

test('an answer that was written for a keep that is undone waits, and comes back with redo', () => {
  let d = undo(all(kept, open(1, two), propose(1, [result('newer', 'r2')], two)))
  assert.deepEqual([ids(d), standing(d).state], [['title', 'way-back', 'last'], 'aside'])
  d = all(d, propose(2, [head('Later')], two), done(3, two))
  assert.equal(piece(d, 'title')?.texts.text, 'Welcome back')
  assert.deepEqual([ids(redo(d)), piece(redo(d), 'title')?.texts.text], [['title', 'way-back', 'last', 'newer'], 'Later'])
})

test('of an answer that is out of sight it is said what leads to it: redo, undo, or nothing any more', () => {
  let d = undo(all(kept, open(1, two), propose(1, [result('newer', 'r2')], two), done(2, two)))
  assert.deepEqual([standing(d).state, standing(d).back], ['aside', { by: 'redo', steps: 1 }])
  d = set(d, 'title', 'box', box(0, 9))
  assert.deepEqual([standing(d).state, standing(d).back, canRedo(d)], ['aside', null, false], 'something else was done instead')
  assert.deepEqual([standing(keep(d)).state, standing(keep(d)).back], ['aside', null])

  d = all(ask(undo(kept), 't2'), open(0, two), propose(1, [result('newer', 'r2')], two), done(2, two))
  d = redo(d)
  assert.deepEqual([standing(d).state, standing(d).back], ['aside', { by: 'undo', steps: 1 }])
  assert.ok(ids(undo(d)).includes('newer'))
  d = set(d, 'title', 'box', box(0, 9))
  assert.deepEqual(standing(d).back, { by: 'undo', steps: 2 })
  assert.equal(standing(first).back, null, 'an answer in sight is not looked for')
})

test('an answer that broke off and that nothing leads to any more can be asked for again', () => {
  let d = undo(all(kept, open(1, two), propose(1, [result('newer', 'r2')], two), failed(2, 'It gave up', two)))
  assert.equal(standing(d).canRetry, false, 'redo brings it back')
  d = set(d, 'title', 'box', box(0, 9))
  assert.equal(standing(d).canRetry, true)
  d = all(retry(d, 't2'), open(0, { ...two, attempt: 1 }), propose(1, [result('newer', 'r2')], { ...two, attempt: 1 }))
  assert.deepEqual([standing(d).state, ids(d).includes('newer')], ['arriving', true])
})

test('a question that was cancelled before its answer began does not hide one that is still arriving', () => {
  let d = ask(all(ask(none, 't1'), open(), propose(1, [head()])), 't2')
  d = told(d, { turn: 't2', attempt: 0, what: 'cancelled' })
  let s = standing(d)
  assert.deepEqual([s.turn?.turn, s.state, s.canCancel, s.unbegun], ['t1', 'arriving', true, true])
  d = all(d, propose(2, [back()]), done(3))
  s = standing(d)
  assert.deepEqual([s.turn?.turn, s.state, s.unbegun, canKeep(d)], ['t1', 'whole', true, 'whole'], 'nor when that one is whole')
  const l = load(save(d), PROJECT)
  assert.ok(l.ok && standing(l.design).turn?.turn === 't1')
  assert.deepEqual([standing(keep(d)).state, standing(ask(d, 't3')).unbegun], ['settled', false])

  d = told(ask(first, 't2'), { turn: 't2', attempt: 0, what: 'cancelled' })
  s = standing(d)
  assert.deepEqual([s.turn?.turn, s.state, s.canRetry, s.unbegun], ['t2', 'cancelled', true, false], 'where nothing else was on its way it is the one to ask for again')
  d = ask(all(ask(none, 't1'), open(), propose(1, [head()])), 't2')
  for (let i = 1; i < 30; i++) d = all(d, say(i, 'x'.repeat(19_000), two))
  assert.deepEqual([d.turns.turns.at(-1)?.end, standing(d).turn?.turn, standing(d).canCancel], ['failed', 't1', true], 'nor does one that failed before it began')

  d = told(ask(ask(none, 't1'), 't2'), { turn: 't2', attempt: 0, what: 'cancelled' })
  assert.equal(standing(d).turn?.turn, 't1', 'an answer that has not begun is on its way too')
  d = told(d, { turn: 't1', attempt: 0, what: 'cancelled' })
  assert.deepEqual([standing(d).turn?.turn, standing(d).state, standing(d).canRetry], ['t1', 'cancelled', true])
})

test('an answer may break off while the connection is well: why is said, kept, and gone with the next event', () => {
  const at = { turn: 't1', attempt: 0 }, half = all(ask(none, 't1'), open(), propose(1, [head()]))
  const why = (d: Design) => standing(d).turn?.why
  let d = told(half, { ...at, what: 'lost', why: 'It stopped after two parts.' })
  assert.deepEqual([standing(d).state, why(d), standing(d).canRetry, canKeep(d), d.mine === half.mine], ['lost', 'It stopped after two parts.', true, 'arrived', true])
  assert.equal(told(d, { ...at, what: 'lost', why: 'It stopped after two parts.' }), d, 'the same news again changes nothing')
  const l = load(save(d), PROJECT)
  assert.ok(l.ok && why(l.design) === 'It stopped after two parts.')
  assert.equal(save(l.design), save(d))
  assert.equal(load(save(d).replace('It stopped after two parts.', '\\u0007'), PROJECT).ok, false)
  assert.ok(load(save(told(half, { ...at, what: 'lost' })), PROJECT).ok)

  assert.deepEqual([why(told(d, { ...at, what: 'lost' })), standing(told(d, { ...at, what: 'lost' })).state], [null, 'lost'], 'the last news counts')
  assert.deepEqual([why(told(d, { ...at, what: 'back' })), standing(told(d, { ...at, what: 'back' })).state], [null, 'arriving'])
  assert.deepEqual([why(all(d, propose(2, [back()]))), standing(all(d, propose(2, [back()]))).state], [null, 'arriving'], 'it settles nothing')
  assert.deepEqual([why(all(d, say(3, 'x'))), standing(all(d, say(3, 'x'))).state], [null, 'waiting'])
  for (const x of [told(d, { ...at, what: 'cancelled' }), all(d, propose(2, [back()]), done(3)), all(d, open(0, two)), all(d, failed(2, 'Other', {}))]) assert.ok(load(save(x), PROJECT).ok)
  const kept = keep(d)
  assert.ok(load(save(kept), PROJECT).ok && load(save(undo(kept)), PROJECT).ok)

  // From outside, so it is held to what a failed event may say.
  d = told(half, { ...at, what: 'lost', why: 'a\u0007b' + '\u{1f600}'.repeat(400) })
  assert.ok(why(d)!.startsWith('ab\u{1f600}') && why(d)!.length <= 600 && load(save(d), PROJECT).ok)
  assert.equal(why(told(half, { ...at, what: 'lost', why: ' \u0000 ' })), 'No reason was given.')
})

test('a choice about a removed piece of one\'s own is still open after a keep', () => {
  let d = remove(keep(add(none, 'text', box(1, 1), { text: 'Mine' })), 'by-hand-1')
  d = all(d, open(1, two), propose(1, [{ op: 'put', id: 'by-hand-1', kind: 'text', box: box(3, 3), texts: { text: 'Back' } }, head()], two), done(2, two))
  assert.deepEqual(choices(d).map((c) => [c.id, c.mine, c.theirs]), [['by-hand-1', 'gone', 'here']])
  d = keep(d)
  assert.deepEqual(choices(d).map((c) => [c.id, c.mine, c.theirs]), [['by-hand-1', 'gone', 'here']])
  assert.equal(piece(choose(d, 'by-hand-1', 'piece', 'theirs'), 'by-hand-1')?.texts.text, 'Mine', 'it comes back with the words the person gave it')
  d = keep(set(choose(d, 'by-hand-1', 'piece', 'mine'), 'title', 'text', 'On'))
  assert.deepEqual([choices(d), [...d.mine.hand.keys()]], [[], ['title']], 'once it is settled nothing of it is carried on')
})

test('theirs taken on a piece of one\'s own, and then discarded: the person\'s last words are there', () => {
  let d = set(set(add(none, 'text', box(1, 1), { text: 'Some words' }), 'by-hand-1', 'text', 'My sentence'), 'by-hand-1', 'box', box(6, 6))
  d = all(d, open(), propose(1, [{ op: 'set', id: 'by-hand-1', box: box(0, 0), texts: { text: 'Theirs' } }]), done(2))
  d = choose(choose(d, 'by-hand-1', 'text', 'theirs'), 'by-hand-1', 'box', 'theirs')
  assert.deepEqual([piece(d, 'by-hand-1')?.texts.text, piece(d, 'by-hand-1')?.box], ['Theirs', box(0, 0)])
  const away = discard(d)
  assert.deepEqual([piece(away, 'by-hand-1')?.texts.text, piece(away, 'by-hand-1')?.box], ['My sentence', box(6, 6)])
  assert.equal(piece(undo(away), 'by-hand-1')?.texts.text, 'Theirs')
})

test('it is known how many offered pieces a discard would take with the person\'s own changes to them', () => {
  assert.equal(yoursIn(first), 0)
  assert.equal(yoursIn(pin(first, 'title', true)), 0, 'a pin alone is no words lost')
  assert.equal(yoursIn(set(set(first, 'title', 'text', 'Two hours of words'), 'last', 'box', box(9, 9))), 2)
  assert.equal(yoursIn(set(add(kept, 'text', box(1, 1), { text: 'x' }), 'title', 'text', 'Mine')), 0, 'what is kept or one\'s own stays')
  const second = all(kept, open(1, two), propose(1, [result('newer', 'r2')], two))
  assert.deepEqual([yoursIn(set(second, 'title', 'text', 'Mine')), yoursIn(set(second, 'newer', 'text', 'Mine'))], [0, 1])
})

test('what is no text is taken out by the contract\'s own rule, and all else stays', () => {
  assert.equal(clean('a\u000bb\u001bc\u007fd\ud83de'), 'abcde')
  assert.equal(clean('line\n\ttwo \u{1f600} \u202e'), 'line\n\ttwo \u{1f600} \u202e')
  for (let c = 0; c < 0x3000; c++) assert.ok(fit('text', 'text', 'a' + clean(String.fromCharCode(c))).ok, `character ${c}`)
  assert.equal(clean(''), '')
})

test('a value that is refused is not let go: it is still in the hand', () => {
  const d = grab(first, 'title', 'text'), long = letGo(d, 'x'.repeat(601))
  assert.equal(long, d)
  assert.equal(piece(letGo(long, 'Shorter'), 'title')?.texts.text, 'Shorter')
  assert.deepEqual(letGo(long).mine, first.mine)
})

test('words being written are in the hand as they come: a save has them as one step, and calling it off has none', () => {
  let d = grab(first, 'title', 'text')
  for (const text of ['H', 'He', 'Hello']) d = hold(d, text)
  assert.deepEqual([piece(d, 'title')?.texts.text, d.past.length, piece(letGo(d), 'title')?.texts.text], ['Hello', 0, 'Welcome back'])
  assert.equal(hold(d, 'x'.repeat(601)), d, 'what is refused does not come into the hand')
  const l = load(save(d), PROJECT)
  assert.ok(l.ok)
  assert.deepEqual([piece(l.design, 'title')?.texts.text, l.design.past.length, piece(undo(l.design), 'title')?.texts.text], ['Hello', 1, 'Welcome back'])
  assert.equal(save(hold(d, 'Welcome back')), save(first))

  // An answer in the meantime is a choice, as at the end of any writing.
  d = hold(all(hold(grab(all(none, open(), propose(1, [head()])), 'title', 'text'), 'Mine'), propose(2, [head('Theirs')])), 'Mine too')
  assert.deepEqual(choices(letGo(d, 'Mine too')).map((c) => [c.mine, c.theirs]), [['Mine too', 'Theirs']])

  // Let go and gone on with, it is still one step, until something else is done.
  d = set(letGo(d, 'Mine too'), 'title', 'text', 'Mine too, and more', true)
  assert.equal(d.past.length, 1)
  assert.equal(set(set(d, 'title', 'box', box(2)), 'title', 'text', 'On', true).past.length, 3)
  assert.equal(hold(first, 'x'), first)
})

test('there is no Keep from the moment a question is asked, and it is there again if nothing comes of it', () => {
  assert.deepEqual([canKeep(first), canKeep(ask(first, 't9'))], ['whole', null])
  assert.notEqual(canKeep(told(ask(first, 't9'), { turn: 't9', attempt: 0, what: 'cancelled' })), null)
})

test('undo never takes back what arrived', () => {
  let d = set(all(none, open(), propose(1, [head()])), 'title', 'text', 'Mine')
  d = undo(all(d, propose(2, [back(), head('Theirs')])))
  assert.deepEqual([ids(d), piece(d, 'title')?.texts.text, choices(d)], [['title', 'way-back'], 'Theirs', []])
  assert.deepEqual(choices(redo(d)).map((c) => [c.mine, c.theirs]), [['Mine', 'Theirs']])
})

test('one run of keys is one step, and the steps are bounded', () => {
  let d = kept
  for (let i = 1; i < 6; i++) d = set(d, 'title', 'box', box(i), i > 1)
  assert.deepEqual([piece(d, 'title')?.box, piece(undo(d), 'title')?.box], [box(5), box(0)])
  d = set(d, 'title', 'text', 'x', true)
  assert.deepEqual(piece(undo(d), 'title')?.box, box(5), 'another field is another run')
  for (let i = 0; i < MOST_STEPS + 20; i++) d = set(d, 'title', 'text', 'x' + i)
  assert.equal(d.past.length, MOST_STEPS)
})

test('an act that changes nothing, or is not possible, is no step', () => {
  for (const act of [
    (d: Design) => set(d, 'title', 'text', 'Welcome back'), (d: Design) => set(d, 'title', 'text', '  '), (d: Design) => set(d, 'nobody', 'box', box(0)),
    (d: Design) => set(d, 'title', 'covers', 'r'), (d: Design) => set(d, 'title', 'box', box(23)), (d: Design) => pin(d, 'title', false),
    (d: Design) => remove(d, 'nobody'), (d: Design) => choose(d, 'title', 'text', 'mine'), keep, discard, redo, letGo,
    (d: Design) => add(d, 'heading', box(0), {}), (d: Design) => set(d, 'way-back', 'leads', 'elsewhere'),
  ]) assert.equal(act(kept), kept, String(act))
  assert.equal(piece(set(kept, 'last', 'text', ''), 'last')?.texts.text, undefined, 'a text a piece can be without may be emptied')
})

test('another project\'s event changes nothing', () => {
  const h = hear(kept, open(1, { project: 'other', turn: 't2' }))
  assert.deepEqual([h.how, h.design], ['refused', kept])
})

test('a name every object has is a name like any other', () => {
  const d = all(none, open(), propose(1, [{ op: 'put', id: 'constructor', kind: 'text', box: box(0), texts: { text: 'x' } }]))
  assert.deepEqual([ids(d), choices(d), piece(set(d, 'constructor', 'text', 'y'), 'constructor')?.texts.text], [['constructor'], [], 'y'])
})

test('what is told to a model: every piece as it is seen, what the person set, and what is open', () => {
  let d = pin(set(kept, 'title', 'text', 'Mine'), 'last', true)
  d = all(d, open(1, two), propose(1, [head('Theirs')], two))
  const b = brief(d)
  assert.equal(b.revision, 1)
  assert.deepEqual(b.pieces[0], { id: 'title', kind: 'heading', box: box(0), texts: { text: 'Mine' }, set: ['text'], pinned: false, offered: false })
  assert.deepEqual([b.pieces[2]?.pinned, b.pieces[2]?.ref], [true, 'p/trial/r1'])
  assert.deepEqual(b.choices, [{ id: 'title', field: 'text', mine: 'Mine', theirs: 'Theirs' }])
  assert.deepEqual(JSON.parse(JSON.stringify(b)), b)
})

test('a saved design loads as it was, and one that was arriving as connection lost', () => {
  const live = all(set(kept, 'title', 'text', 'Mine'), open(1, two), propose(1, [head('Theirs'), result('newer', 'r2')], two), say(3, 'held', two))
  for (const d of [none, first, kept, undo(kept), undo(undo(live)), discard(live), ask(kept, 't9')]) {
    const l = load(save(d), PROJECT)
    assert.ok(l.ok, l.ok ? '' : l.why)
    assert.deepEqual(shown(l.design), shown(d))
    if (canUndo(d)) assert.deepEqual(shown(undo(l.design)), shown(undo(d)))
    if (canRedo(d)) assert.deepEqual(shown(redo(l.design)), shown(redo(d)))
  }
  const l = load(save(live), PROJECT)
  assert.ok(l.ok)
  assert.deepEqual([standing(live).state, standing(l.design).state], ['waiting', 'lost'])
  assert.deepEqual(ids(all(l.design, propose(2, [{ op: 'remove', id: 'last' }], two))), ['title', 'way-back', 'newer'], 'and goes on if the rest comes')
  assert.equal(save(l.design), save(load(save(l.design), PROJECT).ok ? l.design : none))
})

test('a text that is not wholly a saved design is refused, with why', () => {
  const live = all(set(kept, 'title', 'text', 'Mine'), open(1, two), propose(1, [head('Theirs')], two)), good = save(live)
  assert.ok(load(good, PROJECT).ok)
  const refused = (text: string, what: string, project = PROJECT) => {
    const l = load(text, project)
    assert.equal(l.ok, false, what)
    assert.ok(!l.ok && l.why, what)
  }
  refused(good, 'of another project', 'other')
  refused('{', 'not JSON')
  refused('null', 'nothing')
  refused('[]', 'a list')
  // Every value in the text, one at a time, turned into something else.
  const at = (v: unknown, path: (string | number)[] = []): (string | number)[][] =>
    typeof v !== 'object' || v === null ? [path] : [path, ...Object.entries(v).flatMap(([k, x]) => at(x, [...path, Array.isArray(v) ? Number(k) : k]))]
  for (const path of at(JSON.parse(good)).slice(1)) for (const other of [{ odd: 1 }, -1]) {
    const copy = JSON.parse(good), last = path.at(-1) as string
    const into = path.slice(0, -1).reduce((v, k) => v[k], copy)
    into[last] = other
    refused(JSON.stringify(copy), path.join('.') + ' as ' + JSON.stringify(other))
  }
  const more = JSON.parse(good)
  more.extra = 1
  refused(JSON.stringify(more), 'a field nobody knows')
})

// The same truths over many made-up afternoons.
const words = ['one', 'two', 'three', 'four']
function ops(next: () => number): Op[] {
  const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T
  const spot = () => box(Math.floor(next() * 20), Math.floor(next() * 14))
  return Array.from({ length: 1 + Math.floor(next() * 3) }, (): Op => {
    const id = pick(['a', 'b', 'c', 'd', 'by-hand-1']), n = next()
    if (n < .55) return { op: 'put', id, kind: 'text', box: spot(), texts: { text: pick(words) } }
    if (n < .85) return { op: 'set', id, ...(next() < .6 ? { box: spot() } : {}), texts: { text: pick(words) } }
    return { op: 'remove', id }
  })
}
const answer = (next: () => number, base: number, head: { turn?: string; attempt?: number } = {}): CanvasEvent[] =>
  [open(base, head), ...Array.from({ length: 6 }, (_, i) => propose(i + 1, ops(next), head)), done(7, head)]
/** One act by hand, and what must be seen for it afterwards: a piece's field with its value. */
function act(d: Design, next: () => number): { d: Design; id?: string; field?: Field; value?: unknown } {
  const list = see(d), p = list[Math.floor(next() * list.length)], n = next()
  if (!p || n < .1) return { d: add(d, 'text', box(1, 1), { text: 'mine' }) }
  if (n < .5) { const value = box(Math.floor(next() * 20), Math.floor(next() * 14)); return { d: set(d, p.id, 'box', value), id: p.id, field: 'box', value } }
  if (n < .8) { const value = 'hand ' + Math.floor(next() * 1000); return { d: set(d, p.id, 'text', value), id: p.id, field: 'text', value } }
  return { d: n < .9 ? pin(d, p.id, !p.pinned) : remove(d, p.id) }
}

/** Every state that undo and redo lead to, with what is seen in it. */
const everywhere = (d: Design) => {
  let first = d
  while (canUndo(first)) first = undo(first)
  const out = [first]
  while (canRedo(out.at(-1) as Design)) out.push(redo(out.at(-1) as Design))
  return out.map((x) => see(x).map((p) => ({ id: p.id, kind: p.kind, ref: p.ref, box: p.box, texts: p.texts, set: p.set })))
}
const put = (kind: 'heading' | 'result' | 'text', texts: Record<string, string>, at = box(0), ref?: string): Op => ({ op: 'put', id: 'b', kind, box: at, texts, ...(ref ? { ref } : {}) })

test('an edit lies on the piece it was made on, and not on one of an answer put away that had its name', () => {
  // Another kind. The answer that was put away is done with, but undo still leads to it.
  let d = discard(all(ask(none, 't1'), open(), propose(1, [put('heading', { text: 'First' })]), done(2)))
  d = set(all(ask(d, 't2'), open(0, two), propose(1, [put('result', { label: 'Theirs' })], two)), 'b', 'label', 'An hour of my words')
  const again = { ...two, attempt: 1 }
  d = all(retry(told(d, { ...two, attempt: 0, what: 'lost' }), 't2'), open(0, again))
  const mine = (d: Design) => [piece(d, 'b')?.kind, piece(d, 'b')?.texts]
  assert.deepEqual(mine(d), ['result', { label: 'An hour of my words' }], 'as the new attempt opens')
  const put_ = hear(d, propose(1, [put('result', { label: 'Theirs again', text: 'More' })], again))
  assert.equal(put_.why, undefined, 'the answer may put its own piece again')
  for (const x of [put_.design, redo(undo(put_.design))]) {
    assert.deepEqual(mine(x), ['result', { label: 'An hour of my words', text: 'More' }])
    assert.deepEqual(choices(x).map((c) => [c.id, c.field, c.theirs]), [['b', 'label', 'Theirs again']])
  }
  const l = load(save(put_.design), PROJECT)
  assert.ok(l.ok)
  assert.deepEqual(everywhere(l.design), everywhere(put_.design))
  assert.deepEqual(see(undo(undo(put_.design))).map((p) => [p.id, p.kind, p.texts.text ?? p.texts.label]), [['b', 'heading', 'First']], 'and undo of the discard has the first one')

  // The same kind, with a text that only the first had.
  d = discard(all(ask(none, 't1'), open(), propose(1, [put('result', { label: 'Last', covers: 'r1' })]), done(2)))
  d = set(all(ask(d, 't2'), open(0, two), propose(1, [put('result', { label: 'Newer' }, box(9, 9))], two), failed(2, 'It broke off', two)), 'b', 'box', box(12, 3))
  d = told(all(retry(d, 't2'), open(0, again)), { ...again, what: 'lost' })
  assert.deepEqual([piece(d, 'b')?.texts, piece(d, 'b')?.box], [{ label: 'Newer' }, box(12, 3)])
  assert.deepEqual(piece(keep(d), 'b')?.texts, { label: 'Newer' }, 'nothing of the first is kept')
})

test('a name that means another thing in a state of its own: each state has its own piece', () => {
  let d = set(all(ask(none, 't1'), open(), propose(1, [put('result', { label: 'Theirs' }, box(0), 'r1')]), failed(2)), 'b', 'label', 'Mine')
  // The person steps back before the edit, and the new attempt has another thing under the name.
  const again = { attempt: 1 }
  d = all(retry(undo(d), 't1'), open(0, again), propose(1, [put('heading', { text: 'Other' })], again), done(2, again))
  assert.deepEqual([piece(d, 'b')?.kind, piece(d, 'b')?.texts.text], ['heading', 'Other'])
  const on = redo(d)
  assert.deepEqual([ids(on), piece(on, 'b')?.kind, piece(on, 'b')?.ref, piece(on, 'b')?.texts.label, piece(on, 'b')?.latest], [['b'], 'result', 'r1', 'Mine', null])
  const l = load(save(on), PROJECT)
  assert.ok(l.ok)
  assert.deepEqual(everywhere(l.design), everywhere(on))
  assert.deepEqual(piece(keep(on), 'b')?.texts.label, 'Mine')

  // A removal is of the piece too, and takes nothing else away that has its name.
  d = remove(all(ask(none, 't1'), open(), propose(1, [put('result', { label: 'Theirs' }), back()]), failed(2)), 'b')
  d = all(retry(d, 't1'), open(0, again), propose(1, [back()], again))
  const same = hear(d, propose(2, [put('result', { label: 'Again' })], again)), other = hear(d, propose(2, [put('heading', { text: 'Other' })], again))
  assert.deepEqual([ids(same.design), choices(same.design).map((c) => c.mine)], [['way-back'], ['gone']])
  assert.deepEqual([other.why, ids(other.design), choices(other.design), brief(other.design).removed], [undefined, ['way-back', 'b'], [], []])
  assert.ok(load(save(other.design), PROJECT).ok)
  const kept_ = keep(all(d, done(2, again))), later = all(kept_, open(1, two), propose(1, [put('heading', { text: 'Other' })], two), done(2, two))
  assert.deepEqual([ids(later), ids(keep(later)), choices(keep(later))], [['way-back', 'b'], ['way-back', 'b'], []], 'also after a keep')
  assert.deepEqual(choices(all(kept_, open(1, two), propose(1, [put('result', { label: 'Again' })], two))).map((c) => c.mine), ['gone'])
})

test('the piece an edit lies on is as it was when the person last did something to it, and is no more than that', () => {
  const again = { attempt: 1 }, b = (texts: Record<string, string>) => put('result', texts)
  let d = set(all(ask(none, 't1'), open(), propose(1, [b({ label: 'One', covers: 'r1' })])), 'b', 'box', box(3))
  assert.deepEqual([ids(d), ids(d, true)], [['b'], []], 'Before has nothing of the answer, touched or not')
  d = set(all(d, propose(2, [{ op: 'set', id: 'b', texts: { label: 'Two' } }])), 'b', 'box', box(5))
  d = all(retry(told(d, { turn: 't1', attempt: 0, what: 'lost' }), 't1'), open(0, again))
  assert.deepEqual(piece(d, 'b')?.texts, { label: 'Two', covers: 'r1' })
  d = all(d, propose(1, [b({ label: 'Three' })], again))
  assert.deepEqual([piece(d, 'b')?.texts, piece(d, 'b')?.box], [{ label: 'Three' }, box(5)], 'put again it starts anew, but for what is theirs')

  // Removed, and another thing kept under the name: there is nothing left to remember of the first.
  d = remove(all(ask(none, 't1'), open(), propose(1, [b({ label: 'One' })]), failed(2)), 'b')
  d = keep(all(retry(d, 't1'), open(0, again), propose(1, [put('heading', { text: 'Other' })], again), done(2, again)))
  assert.deepEqual([ids(d), d.mine.hand.size, load(save(d), PROJECT).ok], [['b'], 0, true])

  // In a saved text, an edit of a kept piece has no other piece of its own.
  const text = JSON.parse(save(set(kept, 'title', 'box', box(7))))
  text.touches.at(-1).piece = kept.mine.kept.pieces.find((p) => p.id === 'title')
  const l = load(JSON.stringify(text), PROJECT)
  assert.ok(!l.ok && /does not fit its piece/.test(l.why), l.ok ? 'taken' : l.why)
})

/** What an edit was made on, and what it set, as a person saw it right after. */
type Done = Map<string, { kind: string; ref: string | undefined; values: [Field, unknown][] }>
const seenNow = (d: Design): Done => new Map(see(d).filter((p) => p.set.length || p.byHand).map((p) =>
  [p.id, { kind: p.kind, ref: p.ref, values: p.set.map((f): [Field, unknown] => [f, f === 'box' ? p.box : p.texts[f] ?? null]) }]))

test('names used again for other things, by answers put away, broken off and asked for again: every edit stays on its piece, wherever undo and redo lead', () => {
  let edits = 0, others = 0
  for (let seed = 1; seed <= 250; seed++) {
    const next = numbers(seed * 104_729), pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T
    const made = new Map<Design['mine'], Done>(), kindOf = new Map<string, string>()
    let d = none, turn = 0, attempt = 0, seq = 0
    const head = () => ({ turn: 't' + turn, attempt })
    // A name mostly keeps its meaning in one answer. Another answer, or attempt, has its own.
    const meaning = (id: string) => { const key = `${turn} ${next() < .8 ? 0 : attempt} ${id}`; kindOf.set(key, kindOf.get(key) ?? pick(['heading', 'result', 'result r1', 'result r2', 'text'])); return kindOf.get(key) as string }
    const op = (): Op => {
      const id = pick(['a', 'b', 'c']), [kind, ref] = meaning(id).split(' ') as [Kind, string?], at = box(Math.floor(next() * 20), Math.floor(next() * 14)), word = pick(['one', 'two', 'three'])
      if (next() < .15) return { op: 'remove', id }
      if (next() < .25) return { op: 'set', id, box: at }
      return { op: 'put', id, kind, box: at, ...(ref ? { ref } : {}), texts: kind === 'result' ? { label: word, ...(next() < .5 ? { covers: 'r' + turn } : {}) } : { text: word } }
    }
    for (let i = 0; i < 70; i++) {
      const n = next(), was = d.mine, list = see(d), p = list.length ? pick(list) : undefined
      if (n < .1 || !turn) { turn++; attempt = 0; seq = 0; d = all(ask(d, 't' + turn), open(d.mine.kept.n, head())) }
      else if (n < .42) d = hear(d, propose(++seq, [op(), ...(next() < .5 ? [op()] : [])], head())).design
      else if (n < .46) d = hear(d, next() < .5 ? done(++seq, head()) : failed(++seq, 'no', head())).design
      else if (n < .55) {
        const on = retry(next() < .5 ? told(d, { ...head(), what: 'lost' }) : d, 't' + turn)
        if (on.turns !== d.turns && on.turns.turns.at(-1)?.attempt === attempt + 1) { attempt++; seq = 0; d = all(on, open(d.mine.kept.n, head())) }
      } else if (n < .72 && p) {
        const field = pick(['box', ...(p.kind === 'result' ? ['label', 'covers'] : ['text'])] as Field[])
        d = set(d, p.id, field, field === 'box' ? box(Math.floor(next() * 20), Math.floor(next() * 14)) : 'mine ' + i)
      } else if (n < .75 && p) d = remove(d, p.id)
      else if (n < .77) d = add(d, 'text', box(1, 1), { text: 'own' })
      else if (n < .82) { const c = choices(d)[0]; if (c) d = choose(d, c.id, c.field, next() < .5 ? 'mine' : 'theirs') }
      else if (n < .87) d = discard(d)
      else if (n < .89) d = keep(d)
      else if (n < .95) d = undo(d)
      else d = redo(d)
      if (d.mine !== was && !made.has(d.mine)) made.set(d.mine, seenNow(d))
      if (i % 10 === 9) {
        const l = load(save(d), PROJECT)
        assert.ok(l.ok, `seed ${seed}, act ${i}: ${l.ok ? '' : l.why}`)
        assert.deepEqual(everywhere(l.design), everywhere(d), `seed ${seed}, act ${i}: a save changed something`)
      }
      for (const mine of [d.mine, ...d.past, ...d.next]) for (const [id, was] of made.get(mine) ?? []) {
        const now = see({ ...d, mine }).filter((p) => p.id === id)
        assert.equal(now.length, 1, `seed ${seed}, act ${i}: ${id} is there ${now.length} times`)
        const p = now[0] as Seen
        assert.deepEqual([p.kind, p.ref, was.values.map(([f]) => [f, f === 'box' ? p.box : p.texts[f] ?? null])], [was.kind, was.ref, was.values], `seed ${seed}, act ${i}: an edit of ${id} is not where it was made`)
        edits++
        if (d.offers.some((o) => o.pieces.some((q) => q.id === id && q.kind !== was.kind))) others++
      }
    }
  }
  assert.ok(edits > 10_000 && others > 1_000, `too little was tried: ${edits}, ${others}`)
})

const X = 'x'.repeat(590)
/** Forty pieces with all the text there may be in them, in one answer. */
function full(d: Design, turn: string, n: number): Design {
  const ops = Array.from({ length: 40 }, (_, i): Op => ({ op: 'put', id: 'p' + i, kind: 'result', box: box(i % 20, i % 14), ref: 'r' + i, texts: { label: `${n} ${i} ${X}`, text: `${n} ${i} ${X}`, covers: `${n} ${X}` } }))
  return all(ask(d, turn), open(d.mine.kept.n, { turn }), propose(1, ops.slice(0, 20), { turn }), propose(2, ops.slice(20), { turn }), done(3, { turn }))
}

test('a piece an answer took away is not carried on, unless the person or an undo step still has to do with it', () => {
  let d = none
  for (let i = 0; i < 30; i++) {
    const turn = 'n' + i, ops: Op[] = [{ op: 'put', id: 'p' + i, kind: 'text', box: box(0), texts: { text: 'x' } }, ...(i ? [{ op: 'remove', id: 'p' + (i - 1) } as const] : [])]
    d = all(d, open(0, { turn }), propose(1, ops, { turn }), done(2, { turn }))
  }
  assert.deepEqual(d.offers.at(-1)?.from.map((p) => p.id), ['p28'])
  d = all(set(d, 'p29', 'text', 'Mine'), open(0, two), propose(1, [{ op: 'remove', id: 'p29' }], two), done(2, two))
  d = all(undo(d), open(0, { turn: 't3' }))
  assert.deepEqual([ids(d), ids(redo(d)), piece(redo(d), 'p29')?.texts.text], [[], ['p29'], 'Mine'])
  // The person had to do with it, so whether it goes is still theirs to say.
  d = all(set(first, 'title', 'text', 'Mine'), open(0, two), propose(1, [{ op: 'remove', id: 'title' }], two), done(2, two), open(0, { turn: 't3' }))
  assert.deepEqual(choices(d).map((c) => [c.id, c.mine, c.theirs]), [['title', 'here', 'gone']])
  // What is kept is still what it was: its name cannot come to mean another thing.
  d = all(kept, open(1, two), propose(1, [{ op: 'remove', id: 'title' }], two), done(2, two), open(1, { turn: 't3' }))
  assert.match(hear(d, propose(1, [{ op: 'put', id: 'title', kind: 'text', box: box(0), texts: { text: 'x' } }], { turn: 't3' })).why ?? '', /another thing/)
})

test('a saved design stays under its size, whatever was done: the oldest steps stay behind, never what is in sight', () => {
  let long = none, keeps = none, discards = none, words = none
  for (let i = 0; i < 60; i++) {
    const turn = 'n' + i
    long = all(long, open(0, { turn }), propose(1, [head()], { turn }), ...Array.from({ length: 20 }, (_, k) => say(k + 2, 'y'.repeat(19_000), { turn })), done(22, { turn }))
    keeps = keep(full(keeps, turn, i))
    discards = discard(full(discards, turn, i))
  }
  words = full(words, 'n', 0)
  for (let i = 0; i < 100; i++) words = set(words, 'p' + i % 40, 'text', `${i} ${X}`)
  // A piece the person wrote in, and that the answer has not brought again yet.
  const shelved = all(set(all(discards, open(0, two), propose(1, [head()], two), failed(2, 'x', two)), 'title', 'text', 'Mine'), open(0, { ...two, attempt: 1 }), failed(1, 'x', { ...two, attempt: 1 }))
  assert.deepEqual([ids(shelved), piece(shelved, 'title')?.texts.text], [['title'], 'Mine'])
  let far = keeps
  for (let i = 0; i < 60; i++) far = undo(far)
  const steps = (d: Design) => [d.past.length, d.next.length]
  for (const [name, d] of Object.entries({ long, keeps, discards, words, shelved, undone: undo(keeps), far })) {
    const text = save(d), l = load(text, PROJECT)
    assert.ok(text.length <= LONGEST_SAVE, `${name}: ${text.length}`)
    assert.ok(l.ok, `${name}: ${l.ok ? '' : l.why}`)
    assert.deepEqual([shown(l.design), canKeep(l.design), canRedo(l.design)], [shown(d), canKeep(d), canRedo(d)], name)
    assert.equal(canUndo(l.design), canUndo(d), name)
    assert.deepEqual([shown(undo(l.design)), shown(undo(undo(l.design)))], [shown(undo(d)), shown(undo(undo(d)))], `${name}, undone`)
    assert.equal(save(l.design), text)
    // What stayed behind is known before the page is left, and after it is opened again.
    const left = leftOut(d)
    assert.deepEqual([l.design.cut, steps(l.design)], [left, [d.past.length - left.undo, d.next.length - left.redo]], name)
    assert.deepEqual([leftOut(l.design), d.cut], [{ undo: 0, redo: 0 }, { undo: 0, redo: 0 }], name)
  }
  assert.ok(leftOut(keeps).undo > 0 && leftOut(far).redo > 0, JSON.stringify([keeps, far].map(leftOut)))
  assert.deepEqual([words, first].map(leftOut), [{ undo: 0, redo: 0 }, { undo: 0, redo: 0 }])
  assert.ok(load(save(keeps), PROJECT).ok)
  assert.ok(save(first).length < 5_000)
})

test('undo steps that a save left out are counted on, until they would be gone anyway', () => {
  let d = none
  for (let i = 0; i < 60; i++) d = keep(full(d, 'n' + i, i))
  const reopened = (d: Design): Design => { const l = load(save(d), PROJECT); assert.ok(l.ok); return l.design }
  const once = reopened(d), { undo: gone } = once.cut
  assert.ok(gone > 0 && once.past.length + gone === d.past.length)
  // More of the same, saved again: both times count.
  let more = once
  for (let i = 60; i < 90; i++) more = keep(full(more, 'n' + i, i))
  const left = leftOut(more).undo, twice = reopened(more)
  assert.ok(left > 0)
  assert.deepEqual([more.cut.undo, twice.cut.undo, shown(twice)], [gone, gone + left, shown(more)])
  // A hundred acts on, no older step would be here in any case.
  let on = once
  for (let i = 0; on.past.length < MOST_STEPS; i++) {
    on = set(on, 'p0', 'text', 'now ' + i)
    assert.equal(on.cut.undo, Math.min(gone, MOST_STEPS - on.past.length))
  }
  assert.equal(on.cut.undo, 0)
  // Redo steps go when there are no undo steps left to go, and an act that ends redo ends the count of them.
  let back = d
  while (canUndo(back)) back = undo(back)
  const far = reopened(back)
  assert.ok(far.cut.redo > 0 && far.cut.undo === 0 && far.next.length + far.cut.redo === back.next.length)
  assert.deepEqual(set(far, 'p0', 'text', 'Mine').cut, { undo: 0, redo: 0 })
  // A design saved before this was counted has no count, and one that is not a count is refused.
  assert.ok(!save(first).includes('"cut"') && save(once).includes('"cut"'))
  for (const cut of [{ undo: 0, redo: 0 }, { undo: -1, redo: 0 }, { undo: 1 }, 1, null]) assert.equal(load(JSON.stringify({ ...JSON.parse(save(once)), cut }), PROJECT).ok, false, JSON.stringify(cut))
})

test('any order and any duplication of a turn gives the same design', () => {
  for (let seed = 1; seed <= 150; seed++) {
    const next = numbers(seed), events = answer(next, 1), plain = shown(all(kept, ...events.map((e) => ({ ...e, turn: 't2' }))))
    const mixed = shuffle([...events, ...events.filter(() => next() < .4)], next).map((e) => ({ ...e, turn: 't2' }))
    assert.deepEqual(shown(all(kept, ...mixed)), plain, `seed ${seed}`)
  }
})

test('hand edits between events are always still there, undo and redo go there and back, and a save keeps it all', () => {
  for (let seed = 1; seed <= 150; seed++) {
    const next = numbers(seed), mine = new Map<string, unknown>()
    let d = kept
    for (const e of [...answer(next, 1, { turn: 't2' }).slice(0, 4), ...answer(next, 1, { turn: 't2', attempt: 1 })]) {
      d = hear(d, e).design
      for (let i = Math.floor(next() * 3); i > 0; i--) {
        const a = act(d, next)
        for (const key of mine.keys()) if (!see(a.d).some((p) => key.startsWith(p.id + ' ')) && see(d).some((p) => key.startsWith(p.id + ' '))) mine.delete(key)
        if (a.id && a.d !== d) mine.set(a.id + ' ' + a.field, a.value)
        d = a.d
      }
      for (const [key, value] of mine) {
        const [id, field] = key.split(' ') as [string, Field], p = piece(d, id)
        assert.deepEqual(p && (field === 'box' ? p.box : p.texts[field]), value, `seed ${seed}: ${key} after number ${e.seq}`)
      }
      assert.deepEqual(new Set(ids(d)).size, ids(d).length, `seed ${seed}: a piece is there twice`)
      assert.equal(d.mine.kept.n, 1)
    }
    if (seed % 3 === 0) d = keep(d)
    if (seed % 3 === 1) d = discard(d)
    const now = shown(d), l = load(save(d), PROJECT)
    assert.ok(l.ok, `seed ${seed}: ${l.ok ? '' : l.why}`)
    assert.deepEqual(l.design, { ...d, run: null }, `seed ${seed}`)
    let u = d, steps = 0
    for (; canUndo(u); steps++) u = undo(u)
    for (; canRedo(u); steps--) u = redo(u)
    assert.equal(steps, 0)
    assert.deepEqual(shown(u), now, `seed ${seed}`)
  }
})

test('whatever is done in whatever order: arriving changes nothing of the person\'s, and what is saved loads', () => {
  for (let seed = 1; seed <= 120; seed++) {
    const next = numbers(seed * 7919)
    let d = none, turn = 0, seq = 0, attempt = 0
    for (let i = 0; i < 60; i++) {
      const n = next(), list = see(d), p = list[Math.floor(next() * list.length)], head = { turn: 't' + turn, attempt }, was = d
      if (n < .08) { turn++; seq = 0; attempt = 0; d = hear(ask(d, 't' + turn), open(next() < .85 ? d.mine.kept.n : 0, { turn: 't' + turn })).design }
      else if (n < .45) d = hear(d, seq > 5 ? done(++seq, head) : propose(++seq, ops(next), head)).design
      else if (n < .47) d = told(d, { ...head, what: next() < .5 ? 'lost' : 'cancelled' })
      else if (n < .5) { d = retry(d, 't' + turn); if (d !== was) { attempt++; seq = 0; d = hear(d, open(d.mine.kept.n, { turn: 't' + turn, attempt })).design } }
      if (n < .5) assert.equal(d.mine, was.mine, `seed ${seed}: arriving changed what is the person's`)
      else if (n < .72) d = act(d, next).d
      else if (n < .76 && p) d = letGo(hear(grab(d, p.id, 'box'), propose(++seq, ops(next), head)).design, next() < .5 ? undefined : box(2, 2))
      else if (n < .8) { const c = choices(d); if (c[0]) d = choose(d, c[0].id, c[0].field, next() < .5 ? 'mine' : 'theirs') }
      else if (n < .85) d = keep(d)
      else if (n < .88) d = discard(d)
      else if (n < .95) d = undo(d)
      else d = redo(d)
      assert.equal(new Set(ids(d)).size, ids(d).length, `seed ${seed}: a piece is there twice`)
      if (i % 6 === 0) {
        const l = load(save(d), PROJECT)
        assert.ok(l.ok, `seed ${seed}, act ${i}: ${l.ok ? '' : l.why}`)
        assert.deepEqual(shown(l.design), shown(d), `seed ${seed}, act ${i}`)
      }
    }
    const numbers_ = [d.mine, ...d.past, ...d.next].map((m) => m.kept)
    for (const a of numbers_) for (const b of numbers_) if (a.n === b.n) assert.equal(a, b, 'one number, one revision')
  }
})
