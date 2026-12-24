// The order of one conversation's events: what counts, what waits, what is late, and how much is held.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HIGHEST } from '../src/canvas/events.ts'
import type { CanvasEvent } from '../src/canvas/events.ts'
import { ask, find, hear, LIMITS, mayRetry, reply, retry, settle, start, stateOf, told } from '../src/canvas/turns.ts'
import type { News, Turn, Turns } from '../src/canvas/turns.ts'
import { cancelled, done, event, failed, numbers, open, PROJECT, say, shuffle, TALK } from './canvas-help.ts'

const none = start(PROJECT, TALK)
const all = (t: Turns, ...events: CanvasEvent[]): Turns => events.reduce((t, e) => hear(t, e).turns, t)
const turn = (t: Turns, id = 't1'): Turn => find(t, id) as Turn
const state = (t: Turns, id = 't1') => stateOf(turn(t, id))
const seqs = (t: Turns, id = 't1') => turn(t, id).events.map((e) => e.seq)
const news = (t: Turns, what: News['what'], attempt = 0) => told(t, { turn: 't1', attempt, what })

test('events count in the order of their numbers, and one after a gap waits', () => {
  let t = all(none, open())
  assert.equal(state(t), 'arriving')
  const held = hear(t, say(2, 'c'))
  assert.equal(held.how, 'held')
  assert.deepEqual(held.events, [])
  t = held.turns
  assert.deepEqual([state(t), seqs(t)], ['waiting', [0]])
  const more = hear(t, say(1, 'b'))
  assert.equal(more.how, 'counted')
  assert.deepEqual(more.events.map((e) => e.seq), [1, 2], 'the one that waited comes with the missing one')
  assert.deepEqual([state(more.turns), reply(turn(more.turns))], ['arriving', 'bc'])
  t = all(more.turns, done(3))
  assert.equal(state(t), 'whole')
})

test('a second copy counts once, whatever order its fields are in, and also after its turn has ended', () => {
  const t = all(none, open(), say(2, 'c'))
  for (const copy of [open(), say(2, 'c')]) {
    const again = hear(t, copy)
    assert.equal(again.how, 'copy')
    assert.equal(again.turns, t)
  }
  const put = (texts: object) => event(1, { type: 'propose', ops: [{ op: 'put', id: 'a', kind: 'result', box: { x: 0, y: 0, w: 2, h: 2 }, texts }] })
  const one = all(none, open(), put({ label: 'L', text: 'T' }))
  assert.equal(hear(one, put({ text: 'T', label: 'L' })).how, 'copy')
  const whole = all(none, open(), done(1))
  assert.equal(hear(whole, done(1)).how, 'copy')
})

test('two different events under one number: it is said, and the first stands', () => {
  let t = all(none, open(), say(1, 'first'), say(3, 'held'))
  for (const [other, seq] of [[say(1, 'second'), 1], [say(3, 'other'), 3]] as const) {
    const h = hear(t, other)
    assert.equal(h.how, 'fault')
    assert.match(h.why ?? '', new RegExp(`number ${seq}`))
    t = h.turns
  }
  assert.equal(turn(t).faults.length, 2)
  assert.equal(reply(turn(all(t, say(2, ' ')))), 'first held')
})

test('a higher attempt starts the turn over, and events of a lower one are late', () => {
  let t = all(none, open(), say(1, 'old'), open(0, { attempt: 1 }))
  assert.deepEqual([seqs(t), turn(t).attempt], [[0], 1])
  const h = hear(t, say(2, 'more'))
  assert.equal(h.how, 'late')
  assert.equal(turn(h.turns).late, 1)
  t = all(none, open(), failed(1, 'No room'))
  assert.deepEqual([state(t), turn(t).why], ['failed', 'No room'])
  assert.equal(state(all(t, open(0, { attempt: 1 }))), 'arriving')
})

test('a settled turn hears nothing more: late events are counted and change nothing', () => {
  const cases: [string, Turns, string][] = [
    ['done', all(none, open(), done(1)), 'whole'],
    ['cancelled by the provider', all(none, open(), cancelled(1)), 'cancelled'],
    ['cancelled by the person', news(all(none, open()), 'cancelled'), 'cancelled'],
    ['settled by the person', settle(all(none, open()), 't1'), 'cancelled'],
    ['settled when it had failed', settle(all(none, open(), failed(1)), 't1'), 'failed'],
    ['settled when it was lost', settle(news(all(none, open()), 'lost'), 't1'), 'lost'],
  ]
  for (const [what, t, was] of cases) for (const late of [say(5, 'x'), open(0, { attempt: 1 }), done(7)]) {
    const h = hear(t, late)
    assert.equal(h.how, 'late', what)
    assert.deepEqual(h.events, [], what)
    assert.equal(state(h.turns), was, what)
    assert.deepEqual({ ...turn(h.turns), late: 0 }, { ...turn(t), late: 0 }, what)
    assert.equal(turn(h.turns).late, turn(t).late + 1, what)
  }
})

test('what was held when a turn ends is late', () => {
  const t = all(none, open(), say(4, 'x'), say(3, 'y'), done(1))
  assert.deepEqual([state(t), turn(t).held.length, turn(t).late], ['whole', 0, 2])
  const c = news(all(none, open(), say(4, 'x')), 'cancelled')
  assert.deepEqual([state(c), turn(c).held.length, turn(c).late], ['cancelled', 0, 1])
})

test('a newer turn takes the place of the one before, once it opens', () => {
  const second = { turn: 't2' }
  let t = all(none, open(), say(1, 'a'), say(1, 'b', second))
  assert.deepEqual([state(t), state(t, 't2')], ['arriving', 'waiting'])
  t = all(t, open(0, second))
  assert.deepEqual([state(t), state(t, 't2')], ['replaced', 'arriving'])
  assert.equal(hear(t, say(2, 'more')).how, 'late')
  const f = all(none, open(), failed(1), open(0, second))
  assert.equal(state(f), 'failed')
  assert.equal(hear(f, open(0, { attempt: 1 })).how, 'late', 'a failed turn is not started over behind a newer one')
})

test('a question that was asked has its place in the order, whichever answer comes first', () => {
  const t = all(ask(ask(none, 't1'), 't2'), open(0, { turn: 't2' }), open())
  assert.deepEqual([state(t), state(t, 't2')], ['replaced', 'arriving'])
  const once = ask(none, 't1')
  assert.equal(state(once), 'arriving')
  assert.equal(ask(once, 't1'), once)
})

test('a turn written against another revision is stale, and takes nobody\'s place', () => {
  const t = all(none, open(3))
  const h = hear(t, open(1, { turn: 'old' }), 3)
  assert.equal(h.how, 'stale')
  assert.deepEqual(h.events, [])
  assert.deepEqual([state(h.turns), state(h.turns, 'old')], ['arriving', 'stale'])
  assert.equal(hear(h.turns, say(1, 'x', { turn: 'old' }), 3).how, 'late')
  assert.equal(hear(h.turns, say(1, 'x'), 3).how, 'counted')
})

test('another project or conversation is refused and changes nothing', () => {
  const t = all(none, open())
  for (const other of [{ project: 'other' }, { conversation: 'other' }]) {
    const h = hear(t, say(1, 'x', other))
    assert.equal(h.how, 'refused')
    assert.equal(h.turns, t)
    assert.ok(h.why)
  }
})

test('a lost connection does not settle a turn: what comes after it still counts', () => {
  const lost = news(all(none, open()), 'lost')
  assert.equal(state(lost), 'lost')
  assert.equal(state(news(lost, 'back')), 'arriving')
  assert.equal(state(all(lost, say(1, 'a'))), 'arriving')
  assert.equal(state(all(lost, say(2, 'a'))), 'waiting')
  assert.equal(state(all(lost, open(0, { attempt: 1 }))), 'arriving', 'and a retry is a higher attempt')
  assert.equal(state(news(lost, 'cancelled')), 'cancelled')
})

test('news of a turn that ended, or of an attempt that is over, changes nothing', () => {
  const whole = all(none, open(), done(1)), second = all(none, open(), open(0, { attempt: 1 }))
  for (const what of ['lost', 'back', 'cancelled'] as const) {
    assert.equal(news(whole, what), whole)
    assert.equal(news(second, what), second)
  }
})

test('a cancel holds for a turn nothing was heard of, and for an attempt that has not begun', () => {
  const t = news(none, 'cancelled')
  assert.equal(state(t), 'cancelled')
  assert.equal(hear(t, open()).how, 'late')
  const c = news(all(none, open(), failed(1)), 'cancelled', 1)
  assert.deepEqual([state(c), turn(c).attempt], ['cancelled', 1])
  assert.equal(hear(c, open(0, { attempt: 1 })).how, 'late')
})

test('the person\'s retry opens a turn again, and after a cancel only theirs does', () => {
  const t = news(all(none, open(), say(1, 'a')), 'cancelled'), again = retry(t, 't1')
  assert.deepEqual([state(again), turn(again).attempt, seqs(again)], ['arriving', 1, []])
  assert.equal(hear(again, say(2, 'late')).how, 'late')
  assert.equal(state(all(again, open(0, { attempt: 1 }), done(1, { attempt: 1 }))), 'whole')
  const whole = all(none, open(), done(1)), live = all(none, open())
  assert.equal(retry(whole, 't1'), whole, 'a whole answer is not asked for again')
  assert.equal(retry(live, 't1'), live)
})

test('a flood is bounded: held events, turns, and the length of one answer', () => {
  let t = all(none, open())
  for (let i = 0; i < LIMITS.held + 50; i++) t = hear(t, say(i + 2, 'x')).turns
  assert.equal(turn(t).held.length, LIMITS.held)
  assert.equal(turn(t).faults.length, LIMITS.said)
  assert.equal(hear(t, say(1, 'the missing one')).events.length, LIMITS.held + 1, 'the missing one always has room')

  t = all(none, open())
  for (let i = 0; i < LIMITS.turns + LIMITS.past + 50; i++) t = hear(t, say(1, 'x', { turn: 'n' + i })).turns
  assert.ok(t.turns.length <= LIMITS.turns)
  assert.equal(state(t), 'arriving', 'the live turn is not pushed out by turns that never opened')
  t = none
  for (let i = 0; i < LIMITS.turns + LIMITS.past + 50; i++) t = all(t, open(0, { turn: 'n' + i }), done(1, { turn: 'n' + i }))
  assert.deepEqual([t.turns.length, t.past.length], [LIMITS.turns, LIMITS.past])
  assert.equal(hear(t, open(0, { turn: 'n' + (LIMITS.past - 1) })).how, 'late', 'a turn that is not kept any more is still known')

  t = all(none, open())
  for (let i = 1; state(t) === 'arriving' && i < 1000; i++) t = hear(t, say(i, 'x'.repeat(20_000))).turns
  assert.equal(state(t), 'failed')
  assert.ok(turn(t).size <= LIMITS.size && turn(t).why)
})

test('the last attempt there can be is not asked for again', () => {
  const t = all(none, open(0, { attempt: HIGHEST }), failed(1, 'It gave up', { attempt: HIGHEST }))
  assert.equal(mayRetry(turn(t)), false)
  assert.equal(retry(t, 't1'), t)
  assert.equal(turn(retry(all(none, open(0, { attempt: HIGHEST - 1 }), failed(1, 'x', { attempt: HIGHEST - 1 })), 't1')).attempt, HIGHEST)
})

/** One whole answer of about so many characters. */
const long = (id: string, size: number): CanvasEvent[] => {
  const parts = Math.ceil(size / 19_000)
  return [open(0, { turn: id }), ...Array.from({ length: parts }, (_, i) => say(i + 1, 'x'.repeat(19_000), { turn: id })), done(parts + 1, { turn: id })]
}
const sum = (t: Turns) => t.turns.reduce((n, x) => n + x.size, 0)

test('all turns together are bounded: the oldest that ended goes, never a live one nor the one that is spared', () => {
  let t = none
  for (let i = 0; i < 12; i++) { t = all(t, ...long('n' + i, 300_000)); assert.ok(sum(t) <= LIMITS.all) }
  assert.deepEqual([t.turns.map((x) => x.turn), t.past.length], [['n9', 'n10', 'n11'], 9])
  assert.equal(hear(t, open(0, { turn: 'n0' })).how, 'late', 'one that went is still known')

  t = none
  for (let i = 0; i < 12; i++) for (const e of long('n' + i, 300_000)) t = hear(t, e, undefined, 'n0').turns
  assert.deepEqual(t.turns.map((x) => x.turn), ['n0', 'n10', 'n11'], 'what is spared stays, however old it is')

  t = all(none, open(0, { turn: 'n' }), done(1, { turn: 'n' }))
  for (let i = 0; i < LIMITS.turns + 20; i++) t = told(ask(t, 'n' + i, 'n'), { turn: 'n' + i, attempt: 0, what: 'cancelled' })
  assert.deepEqual([t.turns.length, t.turns[0]?.turn], [LIMITS.turns, 'n'])
})

test('where only live turns are left, a part that waits is left out, and an answer that goes past the bound has failed', () => {
  let t = none
  for (const id of ['a', 'b', 'c', 'd']) {
    t = ask(t, id)
    for (let i = 0; i < 18; i++) t = hear(t, say(i + 1, 'x'.repeat(19_000), { turn: id })).turns
  }
  assert.ok(sum(t) <= LIMITS.all)
  assert.deepEqual(t.turns.map(stateOf), ['waiting', 'waiting', 'waiting', 'arriving'])
  assert.ok(turn(t, 'd').faults.length > 0, 'it says that parts were left out')
  t = hear(ask(t, 'e'), open(0, { turn: 'e' })).turns
  assert.deepEqual([stateOf(turn(t, 'a')), turn(t, 'a').size], ['replaced', 0], 'what it held is not counted any more')
  for (let i = 1; stateOf(turn(t, 'e')) === 'arriving' && i < 100; i++) t = hear(t, say(i, 'x'.repeat(19_000), { turn: 'e' })).turns
  assert.ok(sum(t) <= LIMITS.all)
  assert.equal(turn(t, 'e').events.length > 10, true, 'questions before it that never got an answer make room')
})

test('any order and any duplication of a turn gives the same turn', () => {
  const events = [open(), ...Array.from({ length: 10 }, (_, i) => say(i + 1, 'w' + i + ' ')), done(11)]
  const plain = all(none, ...events)
  for (let seed = 1; seed <= 200; seed++) {
    const next = numbers(seed), mixed = shuffle([...events, ...events.filter(() => next() < .5)], next)
    assert.deepEqual(all(none, ...mixed), plain, `seed ${seed}`)
  }
})
