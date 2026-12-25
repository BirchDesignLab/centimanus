// The canvas's page code that is pure: where things go, what is said, and the offline example.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import {
  add, ask, begin, brief, canKeep, choices, choose, COLUMNS, discard, hear, HIGHEST, keep, load, pin, redo, remove, retry, ROWS, save, see, set, standing, told, undo,
} from '../../atlas/src/canvas/index.ts'
import type { Brief, CanvasEvent, Design } from '../../atlas/src/canvas/index.ts'
import { answer, LABEL, PROJECT, questions, SUBJECT } from '../../web/src/atlas/canvas/fixture.ts'
import { beside, cellFor, moved, over, resized, reveal, roomFor, SMALLEST } from '../../web/src/atlas/canvas/place.ts'
import { alone, askOf, cutNotes, discardLabel, keepLabel, keepOff, marksOf, nameOf, news, notes, spoken, stateLine, summary } from '../../web/src/atlas/canvas/words.ts'

const none = begin(PROJECT, 'talk')
const events = (which: number, base = 0, turn = 't' + (which + 1), attempt = 0, design?: Brief) =>
  answer(which, { project: PROJECT, conversation: 'talk', turn, attempt, subject: SUBJECT, base, ...(design ? { design } : {}) })
const all = (d: Design, list: CanvasEvent[]) => list.reduce((d, e) => hear(d, e).design, d)
const piece = (d: Design, id: string) => see(d).find((p) => p.id === id)
const spot = { x: 0, y: 14, w: 7, h: 2 }

test('a cell is as large as the room allows, and never too small to read in', () => {
  assert.equal(cellFor(1000, 720), 41)
  assert.equal(cellFor(5000, 5000), 56)
  for (const [w, h] of [[390, 500], [320, 200], [450, 210], [844, 200]] as const) assert.ok(cellFor(w, h) >= SMALLEST)
  assert.ok(24 * cellFor(844, 200) <= 844, 'where it must be scrolled down it is not scrolled across too')
})

test('a bar that takes room is reckoned with: no scroll one way for the bar of the other', () => {
  for (const bar of [0, 10, 15, 17]) for (let w = 200; w < 1500; w += 1) for (const h of [200, 300, 440, 458, 459, 465, 476, 600, 900]) {
    const cell = cellFor(w, h, bar), down = 17 * cell > h, across = 24 * cell > w, what = `${w}x${h}, a bar of ${bar}: ${cell}`
    if (w >= 24 * SMALLEST) assert.ok(24 * cell <= w - (down ? bar : 0), what)
    if (h >= 17 * SMALLEST) assert.ok(17 * cell <= h - (across ? bar : 0), what)
    assert.ok(cell >= SMALLEST - 1 && cell <= cellFor(w, h), what)
  }
  assert.equal(cellFor(748, 420, 10), 30)
  assert.equal(cellFor(1000, 720, 17), 41, 'where the frame fits there is no bar')
})

test('moving and resizing stop at the edge of the frame', () => {
  const b = { x: 2, y: 3, w: 6, h: 2 }
  assert.deepEqual([moved(b, 1.4, -.6), moved(b, 99, 99), moved(b, -99, -99)], [{ ...b, x: 3, y: 2 }, { ...b, x: COLUMNS - 6, y: ROWS - 2 }, { ...b, x: 0, y: 0 }])
  assert.deepEqual([resized(b, 99, 99), resized(b, -99, -99)], [{ ...b, w: COLUMNS - 2, h: ROWS - 3 }, { ...b, w: 3, h: 1 }])
  assert.equal(resized({ ...b, w: 1 }, 0, 1).w, 1, 'a piece that came small is not made larger by a touch')
})

test('a new piece goes to the free place that is nearest', () => {
  assert.deepEqual(roomFor({ w: 4, h: 2 }, [], { x: 12, y: 8 }), { x: 10, y: 7, w: 4, h: 2 })
  const taken = { x: 0, y: 0, w: 24, h: 12 }
  assert.equal(over(taken, roomFor({ w: 4, h: 2 }, [taken], { x: 12, y: 2 })), 0)
  assert.ok(roomFor({ w: 4, h: 2 }, [{ x: 0, y: 0, w: 24, h: 16 }], { x: 0, y: 0 }))
})

test('a card stands beside its piece where it covers least, and in the frame', () => {
  const size = { w: 7, h: 3 }, title = { x: 1, y: 1, w: 14, h: 3 }, below = { x: 1, y: 4, w: 14, h: 7 }
  assert.deepEqual(beside(title, size, [], false), { x: 1, y: 4.3 })
  assert.equal(beside(title, size, [below], false).x, 15.3, 'the empty side is better than over what is below')
  assert.equal(beside(title, size, [below], true).y, 4.3, 'but not where that is out of the view')
  const all = beside({ x: 0, y: 0, w: 24, h: 16 }, size, [], false)
  assert.ok(all.y + size.h <= ROWS && all.x + size.w <= COLUMNS)
})

test('a view moves no further than it must to have a piece in it', () => {
  assert.equal(reveal(100, 200, 50, 300), 50)
  assert.equal(reveal(20, 120, 50, 300), 8)
  assert.equal(reveal(400, 500, 50, 300), 212)
  assert.equal(reveal(400, 900, 50, 300), 388)
})

test('the first answer comes to a return view with nothing over anything', () => {
  const d = all(none, events(0))
  assert.deepEqual([standing(d).state, choices(d), standing(d).refused], ['whole', [], []])
  assert.deepEqual(see(d).map((p) => p.kind).sort(), ['action', 'action', 'evidence', 'heading', 'result', 'text'])
  assert.deepEqual([piece(d, 'last')?.texts.covers, piece(d, 'last-evidence')?.texts.covers], ['4f1c9a7', '4f1c9a7'])
  for (const [i, a] of see(d).entries()) for (const b of see(d).slice(i + 1)) assert.equal(over(a.box, b.box), 0, `${a.id} lies over ${b.id}`)
})

test('what the person moved and wrote while it was arriving stays, also in the second answer, with a keep between or without', () => {
  const list = events(0), half = all(none, list.slice(0, 5))
  const d = all(set(set(half, 'way-back', 'box', spot), 'title', 'text', 'Back where I was'), list.slice(5))
  assert.deepEqual([piece(d, 'way-back')?.box, piece(d, 'title')?.texts.text], [spot, 'Back where I was'])
  assert.deepEqual(choices(d).map((c) => [c.id, c.field]), [['title', 'text'], ['way-back', 'box']])
  assert.ok(piece(d, 'last') && piece(d, 'lead'), 'the rest arrived')
  for (const from of [d, keep(d)]) {
    const next = all(from, events(1, from.mine.kept.n, 't2', 0, brief(from)))
    assert.deepEqual(piece(next, 'way-back')?.box, spot)
    assert.deepEqual([piece(next, 'last')?.texts.covers, piece(next, 'newer')?.texts.covers], ['4f1c9a7', 'b82e03d'])
    assert.notEqual(piece(next, 'last')?.ref, piece(next, 'newer')?.ref)
    assert.deepEqual([standing(next).refused, choices(next).map((c) => [c.id, c.field])], [[], [['title', 'text']]], 'it was told where the control is, and asks nothing of it')
    for (const a of ['last', 'last-evidence', 'newer', 'newer-evidence']) for (const b of see(next)) if (a !== b.id) assert.equal(over(piece(next, a)!.box, b.box), 0, `${a} and ${b.id}`)
    assert.deepEqual([discardLabel(next), see(discard(next)).length], from === d ? ['Discard 2 answers with my changes', 0] : ['Discard', 6])
    assert.equal(stateLine(next), 'The answer is whole: 2 new, 3 changed.' + (from === d ? ' The one before it is not kept yet either.' : ''))
  }
})

test('an example that is told of a design without the control, or of none, says nothing of it', () => {
  const d = remove(all(none, events(0)), 'way-back')
  for (const design of [brief(d), undefined]) assert.ok(!JSON.stringify(events(1, 0, 't2', 0, design)).includes('way-back'))
  assert.deepEqual(choices(all(d, events(1, 0, 't2', 0, brief(d)))), [])
})

test('the example says what it is, and names nothing real', () => {
  assert.match(LABEL, /Offline example.*no model is called/)
  assert.equal(questions.length, 2)
  assert.ok(events(0).every((e) => e.project === 'offline-example'))
})

test('every state has its words, and none is only that something is being waited for', () => {
  const list = events(0), half = all(none, list.slice(0, 4)), at = { turn: 't1', attempt: 0 }, kept = keep(all(none, list))
  const lost = told(half, { ...at, what: 'lost' })
  const states: [string, Design, RegExp][] = [
    ['none', none, /Nothing here yet/], ['arriving', half, /arriving: 2 new so far/], ['waiting', all(half, list.slice(5, 6)), /missing/],
    ['lost', lost, /Connection lost.*2 new/], ['cancelled', told(half, { ...at, what: 'cancelled' }), /Cancelled.*2 new/],
    ['cancelled', told(none, { ...at, what: 'cancelled' }), /Cancelled. Nothing had arrived/],
    ['failed', all(half, [{ ...list[4]!, type: 'failed', why: 'The provider is busy.' } as CanvasEvent]), /broke off: \u2068The provider is busy/],
    ['whole', all(none, list), /whole: 6 new/], ['settled', kept, /Revision 1 is kept/], ['settled', discard(all(none, list)), /Put away.*Nothing is kept yet/],
    ['stale', all(kept, events(1, 0)), /for revision 0, and revision 1 is kept/], ['aside', undo(all(kept, events(1, 1).slice(0, 4))), /Redo/],
    ['arriving', retry(lost, 't1'), /has not begun/],
    ['whole', all(kept, [events(1, 1)[0]!, { ...events(1, 1).at(-1)!, seq: 1 }]), /changes nothing here/],
  ]
  for (const [state, d, words] of states) {
    assert.equal(standing(d).state, state)
    assert.match(stateLine(d), words)
  }
  assert.deepEqual([half, all(none, list), lost, set(kept, 'title', 'text', 'x'), kept].map(keepLabel), [null, 'Keep', 'Keep what arrived', 'Keep my changes', null])
})

test('what came too late or could not be used is said, with that it changed nothing', () => {
  const whole = all(none, events(0)), late = hear(whole, { ...events(0)[1]!, seq: 40 }).design
  assert.deepEqual([notes(late), notes(whole)], [['1 late part changed nothing.'], []])
  const kept = keep(whole), live = all(kept, events(1, 1).slice(0, 3))
  assert.match(notes(all(live, events(1, 0, 'old')))[0]!, /another revision/)
})

/** Without the marks that hold outside text apart. */
const bare = (s: string) => s.replace(/[\u2066-\u2069]/g, '')

test('text from outside keeps its direction to itself, whatever marks are in it', () => {
  for (const bad of ['\u202egnorw', '\u2069\u202egnorw', '\u2067\u2069\u2069\u202e', '\u2066\u2066a']) {
    const own = alone(bad)
    let depth = 0
    for (const [i, c] of [...own].entries()) {
      if ('\u2066\u2067\u2068'.includes(c)) depth++
      if (c === '\u2069') depth--
      if (i < own.length - 1) assert.ok(depth > 0, 'nothing in it closes what holds it')
    }
    assert.equal(depth, 0)
  }
  const list = events(0), d = all(none, [...list.slice(0, 4), { ...list[4]!, type: 'failed', why: '\u202egnorw tnew ti' } as CanvasEvent])
  assert.match(stateLine(d), /\u2068\u202egnorw tnew ti\u2069 Still here: 2 new\.$/)
  const title = { ...piece(d, 'title')!, texts: { text: '\u202eabc' } }
  assert.ok(nameOf(title).startsWith('\u2068') && spoken(title).startsWith('Heading: \u2068\u202eabc\u2069, column'))
  assert.doesNotThrow(() => encodeURIComponent(nameOf({ ...title, texts: { text: 'a'.repeat(42) + '\u{1f600}\u{1f600}' } })), 'a name is not cut inside a character')
})

test('a discard says that it takes the person\'s own changes, and after it that undo brings all back', () => {
  const first = all(none, events(0)), mine = set(first, 'title', 'text', 'Two hours of words')
  assert.deepEqual([discardLabel(first), discardLabel(mine)], ['Discard', 'Discard with my changes'])
  assert.equal(discardLabel(all(mine, events(1))), 'Discard 2 answers with my changes')
  assert.equal(stateLine(discard(mine)), 'Put away. Undo brings it back. Nothing is kept yet.')
  assert.equal(stateLine(set(discard(all(keep(mine), events(1, 1))), 'title', 'text', 'On')), 'Put away. Undo, 2 steps back, brings it back. Revision 1 is kept.')
  assert.equal(stateLine(keep(mine)), 'Revision 1 is kept.')
})

test('an answer that is out of sight says what leads to it, and nothing that is not so', () => {
  const kept = keep(all(none, events(0))), away = undo(all(kept, events(1, 1)))
  assert.match(stateLine(away), /you took back\. Redo brings both back\.$/)
  assert.match(stateLine(set(away, 'title', 'text', 'x')), /not used\. You can ask again\.$/)
  assert.match(stateLine(redo(all(undo(kept), events(1)))), /for revision 0\. Undo brings it back\.$/)
})

test('an answer that broke off says why, a lost connection says that, and where nobody answers it is said', () => {
  const at = { turn: 't1', attempt: 0 }, half = all(none, events(0).slice(0, 4)), over = told(half, { ...at, what: 'lost', why: '\u202etnew ti' })
  assert.equal(stateLine(over), 'The answer broke off: \u2068\u202etnew ti\u2069 Still here: 2 new.')
  assert.equal(stateLine(told(half, { ...at, what: 'lost' })), 'Connection lost. Still here: 2 new.')
  assert.match(news(told(half, { ...at, what: 'lost' }), over), /broke off/)
  assert.equal(stateLine(over, true), stateLine(over) + ' Nobody answers here any more.')
  assert.equal(stateLine(half, true), 'Nobody answers here any more. Still here: 2 new.', 'what nobody sends is not said to arrive')
  assert.equal(stateLine(ask(none, 't1'), true), 'Nobody answers here any more. Nothing had arrived.')
  assert.equal(stateLine(all(half, events(0).slice(5, 6)), true), 'Nobody answers here any more. Still here: 2 new.')
  assert.equal(stateLine(none, true), 'Nothing here yet. You can add a piece. Nobody answers here any more.')
  const away = set(undo(all(keep(all(none, events(0))), events(1, 1))), 'title', 'text', 'x')
  assert.match(stateLine(away, true), /it is not used\. Nobody answers here any more\.$/)
})

test('Keep, where it is off, says what is true', () => {
  const list = events(0), whole = all(none, list), kept = keep(whole), at = { turn: 't1', attempt: 0 }
  const off = (...of: Parameters<typeof keepOff>) => { const o = keepOff(...of); return o && [o.short, o.why] }
  assert.deepEqual([off(all(none, list.slice(0, 4))), off(whole), off(kept)], [['after the answer', 'The answer is still to come.'], null, ['nothing new', 'There is nothing to keep.']])
  assert.deepEqual(off(whole, false, true), ['once it is sent', 'A message is on its way.'])
  assert.deepEqual(off(all(none, list.slice(0, 4)), true), ['no whole answer', 'The answer has not come to its end.'])
  assert.equal(keepOff(told(all(none, list.slice(0, 4)), { ...at, what: 'lost' })), null)
  assert.equal(off(told(ask(all(none, list.slice(0, 4)), 't2'), { turn: 't2', attempt: 0, what: 'lost' }))?.[1], 'The answer is still to come.', 'the one before a lost question')
  // The answer wants the title elsewhere, and all else is as it is kept.
  const own = keep(set(kept, 'title', 'box', { x: 2, y: 1, w: 14, h: 3 })), base = own.mine.kept.n
  const asks = all(own, [{ ...list[0]!, turn: 'x', base } as CanvasEvent, { ...list[2]!, turn: 'x', seq: 1, type: 'propose', ops: [{ op: 'set', id: 'title', box: { x: 9, y: 9, w: 14, h: 3 } }] } as CanvasEvent, { ...list.at(-1)!, turn: 'x', seq: 2 }])
  assert.deepEqual([standing(asks).state, choices(asks).length, off(asks)], ['whole', 1, ['choose first', 'There is nothing to keep but a choice to make.']])
})

test('an answer that broke off with words alone is not said to have brought nothing', () => {
  const at = { turn: 't1', attempt: 0 }, begun = all(none, events(0).slice(0, 1)), said = all(none, events(0).slice(0, 2))
  assert.equal(said.turns.turns[0]!.events[1]!.type, 'say')
  const nothing = 'The answer had changed nothing here.'
  assert.equal(stateLine(told(said, { ...at, what: 'lost', why: 'It stopped.' })), 'The answer broke off: \u2068It stopped.\u2069 ' + nothing)
  assert.equal(stateLine(told(said, { ...at, what: 'lost' })), 'Connection lost. ' + nothing)
  assert.equal(stateLine(told(said, { ...at, what: 'cancelled' })), 'Cancelled. ' + nothing)
  assert.equal(stateLine(said, true), 'Nobody answers here any more. ' + nothing)
  // A part that waits for one before it did arrive, though nothing of it counts yet.
  assert.equal(stateLine(told(all(begun, events(0).slice(2, 3)), { ...at, what: 'lost' })), 'Connection lost. ' + nothing)
  // Only opened, or with no words in what was said, it had brought nothing.
  assert.equal(stateLine(told(begun, { ...at, what: 'lost' })), 'Connection lost. Nothing had arrived.')
  assert.equal(stateLine(told(all(begun, [{ ...events(0)[1]!, type: 'say', text: ' ' } as CanvasEvent]), { ...at, what: 'lost' })), 'Connection lost. Nothing had arrived.')
})

test('undo steps that a save has no room for are said, before a reload and after it', () => {
  const whole = all(none, events(0)), nothing = { undo: 0, redo: 0 }
  assert.deepEqual(cutNotes(whole, nothing), [])
  assert.deepEqual(cutNotes(whole, { undo: 25, redo: 0 }), ['25 older undo steps will be gone after a reload: this is too large to save with all its steps. The design itself fits.'])
  assert.deepEqual(cutNotes({ ...whole, cut: { undo: 1, redo: 2 } }, nothing), ['1 older undo step and 2 later redo steps did not fit when this was saved. The design itself is all here.'])
  assert.deepEqual(cutNotes({ ...whole, cut: { undo: 0, redo: 1 } }, { undo: 0, redo: 3 }).map((s) => s.slice(0, 18)), ['1 later redo step ', '3 later redo steps'])
})

test('what is off, or passed over, says why', () => {
  const two = told(ask(all(none, events(0).slice(0, 3)), 't2'), { turn: 't2', attempt: 0, what: 'cancelled' })
  assert.match(stateLine(two), /arriving/)
  assert.deepEqual(notes(two), ['A newer question was cancelled before its answer began.'])

  const last = all(none, events(0, 0, 't1', HIGHEST).slice(0, 3))
  assert.match(notes(told(last, { turn: 't1', attempt: HIGHEST, what: 'cancelled' }))[0]!, /as often as it can be/)

  const box = { x: 0, y: 0, w: 2, h: 2 }, at = { v: 1, project: PROJECT, conversation: 'talk', turn: 't1', attempt: 0 } as const
  const full = all(undo(add(none, 'text', box, { text: 'Mine' })), [
    { ...at, seq: 0, type: 'open', subject: 's', base: 0 },
    { ...at, seq: 1, type: 'propose', ops: Array.from({ length: 40 }, (_, i) => ({ op: 'put', id: 'p' + i, kind: 'text', box, texts: { text: 'x' } } as const)) },
  ])
  assert.match(notes(full)[0]!, /Redo is off: .*40 pieces/)
})

test('a choice says what the answer wants, and what each way out does', () => {
  const list = events(0), half = all(none, list.slice(0, 4))
  const d = all(set(set(half, 'way-back', 'box', spot), 'title', 'text', 'Mine'), list.slice(4))
  const [words, place] = choices(d).map(askOf)
  assert.deepEqual([words?.says, words?.theirs], ['The answer has other words.', 'You left off here'])
  assert.deepEqual([place?.says, place?.theirs], ['The answer wants this somewhere else.', 'column 2, row 14, 9 by 2'])
  assert.equal(askOf(choices(all(remove(half, 'way-back'), list.slice(4)))[0]!).take, 'Bring it back')
  assert.equal(choices(choose(d, 'title', 'text', 'mine')).length, 1)
})

test('what stands at a piece has a word, and is read out with it', () => {
  const kept = keep(all(none, events(0))), d = all(pin(set(kept, 'title', 'text', 'Mine'), 'last', true), events(1, 1))
  const marks = (id: string) => marksOf(piece(d, id)!).map((m) => m.name)
  assert.deepEqual([marks('title'), marks('last'), marks('newer'), marks('last-evidence'), marks('go-on')], [['yours'], ['choice', 'pinned'], ['new'], ['changed'], []])
  assert.equal(bare(spoken(piece(d, 'newer')!)), 'Result: The newer result. Writer 2 finished 47 of 50 writes, covers b82e03d, column 13, row 7, 11 by 4, new')
  assert.equal(summary(d), '2 new, 2 changed', 'a pinned piece is not changed')
})

test('an arrival is told once for all of it', () => {
  const list = events(0), one = all(none, list.slice(0, 2)), later = all(one, list.slice(2, 7))
  assert.equal(news(one, later), '4 pieces arrived.')
  assert.equal(news(one, one), '')
  assert.match(news(later, all(later, list.slice(7))), /The answer is whole/)
})

test('the canvas draws text as text only, and has no link, address or request in it', () => {
  const dir = path.resolve(import.meta.dirname, '../../web/src/atlas/canvas'), files = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f))
  assert.ok(files.length >= 6)
  for (const f of files) {
    const found = /dangerouslySetInnerHTML|innerHTML|<a\b|\bhref\b|\bfetch\b|https?:|XMLHttpRequest|WebSocket|EventSource|sendBeacon|window\.open|\beval\b|localStorage/.exec(fs.readFileSync(path.join(dir, f), 'utf8'))
    assert.equal(found?.[0], undefined, f)
  }
})

test('the example is saved and comes back as it was, and only in its own project', () => {
  const d = all(none, events(0)), l = load(save(d), PROJECT)
  assert.ok(l.ok)
  assert.deepEqual([see(l.design), canKeep(l.design)], [see(d), 'whole'])
  assert.equal(load(save(d), 'another').ok, false)
})
