// The fold: what stands, what a hand has not heard, what the developer is asked. Pure, so the rows
// are written out here and liveness is a list.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fold } from '../src/log.ts'
import type { Event, LogRow } from '../src/log.ts'
import { A, B, C, T0 } from './helpers.ts'

const rows = (...events: (Event | string)[]): LogRow[] => events.map((e, i) => ({ id: i + 1, at: T0 + i, body: typeof e === 'string' ? e : JSON.stringify(e) }))
const claim = (hand: string, thing: string, extra: { why?: string; until?: number } = {}): Event => ({ t: 'claim', hand, thing, show: thing, ...extra })
const live =
  (...hands: string[]) =>
  (hand: string): boolean =>
    hands.includes(hand)
const standing = (r: LogRow[], alive: (h: string) => boolean, now = T0 + 100) => fold(r, alive, now).claims.map((c) => `${c.id} ${c.thing}`)

test('a claim stands while its holder is live, or until its time', () => {
  const r = rows(claim(A, 'gpu'), claim(B, 'port:1', { until: T0 + 1000 }))
  assert.deepEqual(standing(r, live(A, B)), ['1 gpu', '2 port:1'])
  assert.deepEqual(standing(r, live()), ['2 port:1'])
  assert.deepEqual(standing(r, live(), T0 + 1000), [], 'its time is over at `until`')
  assert.deepEqual(standing(r, live(B), T0 + 5000), ['2 port:1'], 'a live holder outlasts its time')
  assert.deepEqual(fold(r, live(), T0 + 100).lapsed.map((c) => c.thing), ['gpu'])
})

test('a release takes the thing, or all the hand holds, and nothing of another hand', () => {
  const held = [claim(A, 'gpu'), claim(A, 'port:1'), claim(B, 'port:2')]
  const all = live(A, B)
  assert.deepEqual(standing(rows(...held, { t: 'release', hand: A, thing: 'gpu' }), all), ['2 port:1', '3 port:2'])
  assert.deepEqual(standing(rows(...held, { t: 'release', hand: A, all: true }), all), ['3 port:2'])
  assert.deepEqual(standing(rows(...held, { t: 'release', hand: B, thing: 'gpu' }), all), ['1 gpu', '2 port:1', '3 port:2'])
  assert.deepEqual(standing(rows(...held, { t: 'release', hand: A, all: true }, claim(A, 'gpu')), all), ['3 port:2', '5 gpu'], 'a claim after a release is a new one')
})

test('a hand claiming what it has keeps one claim and its first id; one that had run out is new', () => {
  const [kept] = fold(rows(claim(A, 'gpu', { why: 'train' }), claim(A, 'gpu', { until: T0 + 50 }), claim(A, 'gpu', { until: T0 + 20 })), live(A), T0).claims
  assert.deepEqual([kept?.id, kept?.why, kept?.until], [1, 'train', T0 + 50])
  const again = fold(rows(claim(A, 'gpu', { until: T0 }), claim(A, 'gpu', { until: T0 + 50 })), live(), T0 + 10).claims
  assert.deepEqual(again.map((c) => c.id), [2])
})

test('a row that is not an event is skipped', () => {
  const r = rows('not json', '7', 'null', '{"t":"nonsense"}', '{"t":"claim","hand":"x"}', '{"t":"say","from":"a","to":"b","said":"b","text":"hi"}', '{"t":"release","hand":"x"}', claim(A, 'gpu'))
  const s = fold(r, live(A), T0)
  assert.deepEqual(s.claims.map((c) => c.id), [8])
  assert.deepEqual([s.unheard, s.asks, s.answered], [{}, [], []])
})

test('mail is what was said to a hand, and answers to its asks, above the last it heard', () => {
  const said: Event[] = [
    { t: 'say', from: B, to: [A], said: A, text: 'one' },
    { t: 'ask', hand: A, text: 'which?', options: ['x', 'y'] },
    { t: 'answer', ask: 2, text: 'x', who: 'human:you' },
    { t: 'say', from: B, to: [A], said: 'all', text: 'two' },
  ]
  const s = fold(rows(...said), live(A), T0)
  assert.deepEqual(s.unheard[A]?.map((m) => [m.kind, m.id, m.text]), [['say', 1, 'one'], ['answer', 3, 'x'], ['say', 4, 'two']])
  assert.equal(s.unheard[B], undefined)
  const heard = fold(rows(...said, { t: 'heard', hand: A, upto: 3 }), live(A), T0)
  assert.deepEqual(heard.unheard[A]?.map((m) => m.text), ['two'])
})

test('an ask is open until it is answered, and an answer to no ask is nothing', () => {
  const open = fold(rows({ t: 'ask', hand: A, text: 'which?' }, { t: 'ask', hand: B, text: 'when?' }, { t: 'answer', ask: 2, text: 'now' }, { t: 'answer', ask: 99, text: 'lost' }), live(), T0)
  assert.deepEqual(open.asks.map((a) => [a.id, a.text, a.options]), [[1, 'which?', []]])
  assert.deepEqual(open.answered.map((a) => [a.id, a.answer.text, a.answer.who]), [[2, 'now', null]])
  assert.deepEqual(Object.keys(open.unheard), [B])
})

test('the same rows, answers and time give the same state, and the rows are left as they were', () => {
  const r = rows(claim(A, 'gpu', { until: T0 + 5 }), { t: 'say', from: A, to: [B], said: B, text: 'hi' }, { t: 'ask', hand: B, text: '?' })
  const before = JSON.stringify(r)
  assert.deepEqual(fold(r, live(A), T0), fold(r, live(A), T0))
  assert.deepEqual(fold([...r].reverse(), live(A), T0), fold(r, live(A), T0), 'the ids are the order')
  assert.equal(JSON.stringify(r), before)
})

// Rows as the wire wrote them before messages had a state, and the state the fold of that day gave
// for them (printed by that code, then pasted here).
test('old rows fold to the same state as before', () => {
  const old: Event[] = [
    claim(A, 'gpu', { why: 'train', until: T0 + 100000 }),
    claim(B, 'port:1'),
    claim(C, 'port:2'),
    claim(B, 'port:3'),
    { t: 'release', hand: B, thing: 'port:3' },
    claim(B, 'port:4'),
    { t: 'release', hand: B, all: true, by: 'developer' },
    { t: 'refused', hand: B, thing: 'gpu', show: 'gpu', by: A },
    { t: 'say', from: B, to: [A, C], said: 'all', text: 'one' },
    { t: 'ask', hand: A, text: 'which?', options: ['x', 'y'] },
    { t: 'ask', hand: C, text: 'when?' },
    { t: 'answer', ask: 10, text: 'x', who: 'human:you' },
    { t: 'heard', hand: C, upto: 9 },
    { t: 'say', from: A, to: [B], said: B, text: 'two' },
  ]
  const s = fold(rows(...old), live(A), T0 + 50)
  assert.deepStrictEqual(
    { claims: s.claims, lapsed: s.lapsed, unheard: s.unheard, asks: s.asks, answered: s.answered },
    {
      claims: [{ id: 1, at: T0, hand: A, thing: 'gpu', show: 'gpu', why: 'train', until: T0 + 100000 }],
      lapsed: [{ id: 3, at: T0 + 2, hand: C, thing: 'port:2', show: 'port:2', why: null, until: null }],
      unheard: {
        [A]: [
          { kind: 'say', id: 9, at: T0 + 8, from: B, said: 'all', text: 'one' },
          { kind: 'answer', id: 12, at: T0 + 11, ask: 10, question: 'which?', text: 'x', who: 'human:you' },
        ],
        [B]: [{ kind: 'say', id: 14, at: T0 + 13, from: A, said: B, text: 'two' }],
      },
      asks: [{ id: 11, at: T0 + 10, hand: C, text: 'when?', options: [] }],
      answered: [{ id: 10, at: T0 + 9, hand: A, text: 'which?', options: ['x', 'y'], answer: { id: 12, at: T0 + 11, text: 'x', who: 'human:you' } }],
    },
  )
})

test('a new field in a wrong shape skips the row, and the right shapes are taken', () => {
  const say = (extra: object): string => JSON.stringify({ t: 'say', from: B, to: [A], said: A, text: 'x', ...extra })
  const wrong = [
    { noTerminal: false },
    { re: '1' },
    { state: 'ok' },
    { blocking: 'yes' },
    { blocking: false },
    { files: 'a' },
    { files: [{}] },
    { files: [{ path: 'a', bytes: '1', hash: 'ab' }] },
    { files: [{ path: 'a' }] },
  ].map(say)
  const right = [{ re: 1, state: 'done' }, { re: 1, state: 'refused' }, { blocking: true }, { files: [{ path: 'a', bytes: 1, hash: 'ab' }, { path: 'b', why: 'missing' }] }].map(say)
  const s = fold(rows(...wrong, ...right, JSON.stringify({ t: 'heard', hand: A, upto: 0, ids: 'all' })), live(A), T0)
  assert.deepEqual(s.unheard[A]?.map((m) => m.id), [10, 11, 12, 13])
})

test('ids heard above `upto` are heard, and the others still wait', () => {
  const said: Event[] = ['one', 'two', 'three'].map((text) => ({ t: 'say', from: B, to: [A], said: A, text }))
  const s = fold(rows(...said, { t: 'heard', hand: A, upto: 0, ids: [3] }, { t: 'heard', hand: A, upto: 1 }), live(A), T0)
  assert.deepEqual(s.unheard[A]?.map((m) => m.text), ['two'])
})

test('whether a receiver is still here is asked only when its state is read', () => {
  const asked: string[] = []
  const s = fold(rows({ t: 'say', from: A, to: [B, C], said: 'all', text: 'x' }), (hand) => (asked.push(hand), false), T0)
  assert.deepEqual(asked, [])
  assert.deepEqual(s.sent[0]?.to.map((t) => t.state), ['gone', 'gone'])
  assert.deepEqual(asked, [B, C])
})

test('a reply from a hand the message was not sent to changes nothing', () => {
  const s = fold(rows({ t: 'say', from: A, to: [B], said: B, text: 'do it' }, { t: 'say', from: C, to: [A], said: A, text: 'done', re: 1, state: 'done' }), live(A, B, C), T0)
  assert.deepEqual(s.sent[0]?.to, [{ hand: B, state: 'open', reply: null }])
})

test('a later reply with no state leaves the state a reply said', () => {
  const said: Event[] = [
    { t: 'say', from: A, to: [B], said: B, text: 'do it', blocking: true },
    { t: 'say', from: B, to: [A], said: A, text: 'done', re: 1, state: 'done' },
    { t: 'say', from: B, to: [A], said: A, text: 'also', re: 1 },
  ]
  assert.deepEqual(fold(rows(...said), live(A, B), T0).sent[0]?.to.map((t) => [t.state, t.reply]), [['done', 3]])
})

test('no hand id in a row reaches what every object has, and the fold does not throw', () => {
  const names = ['__proto__', 'constructor', 'toString', 'hasOwnProperty']
  const said: Event[] = [
    ...names.map((n): Event => ({ t: 'say', from: n, to: [n], said: n, text: n })),
    { t: 'ask', hand: 'constructor', text: 'q' },
    { t: 'answer', ask: 5, text: 'a' },
    { t: 'heard', hand: '__proto__', upto: 1 },
    claim('__proto__', 'constructor'),
  ]
  const s = fold(rows(...said), live('constructor'), T0)
  assert.equal(Object.getPrototypeOf(s.unheard), Object.prototype)
  assert.deepEqual(Object.keys(s.unheard).sort(), ['constructor', 'hasOwnProperty', 'toString'])
  assert.deepEqual(Object.keys(s.heard), ['__proto__'])
  assert.deepEqual(s.unheard['constructor']?.map((m) => m.text), ['constructor', 'a'])
  assert.deepEqual(s.sent.map((m) => m.to.map((t) => t.state)), [['heard'], ['open'], ['gone'], ['gone']])
})

test('a row that cannot be folded is skipped, and the rest are folded', () => {
  const good = rows(claim(A, 'gpu'))[0] as LogRow
  const bad = {
    id: 2,
    get at(): number {
      throw new Error('made to fail')
    },
    body: JSON.stringify(claim(A, 'port:1')),
  }
  const s = fold([good, bad, { ...good, id: 3, body: JSON.stringify(claim(A, 'port:2')) }], live(A), T0)
  assert.deepEqual(s.claims.map((c) => c.thing), ['gpu', 'port:2'])
})

test('a release row lets everything go only when `all` is exactly true', () => {
  for (const all of [false, 1, 'true', null]) {
    const r = rows(claim(A, 'gpu'), claim(A, 'port:1'), JSON.stringify({ t: 'release', hand: A, thing: 'gpu', all }))
    assert.deepEqual(standing(r, live(A)), ['2 port:1'], String(all))
  }
})

test('when a message was heard is the time of the row that first says so', () => {
  const said: Event[] = ['one', 'two', 'three'].map((text) => ({ t: 'say', from: B, to: [A], said: A, text }))
  const s = fold(rows(...said, { t: 'heard', hand: A, upto: 0, ids: [3] }, { t: 'heard', hand: A, upto: 1 }, { t: 'heard', hand: A, upto: 3, ids: [3] }), live(A), T0)
  assert.deepEqual(s.heard[A]?.map((m) => [m.text, m.heardAt - T0]), [['one', 4], ['two', 5], ['three', 3]])
})

test('the fold keeps refusals: who was turned away, from what, by whom and when', () => {
  const s = fold(
    rows(
      claim(A, 'gpu'),
      { t: 'refused', hand: B, thing: 'gpu', show: 'GPU', by: A },
      { t: 'refused', hand: C, thing: 'gpu', show: 'gpu', by: A },
      JSON.stringify({ t: 'refused', hand: C, thing: 'gpu' }),
      { t: 'refused', hand: B, thing: 'gpu', show: 'gpu', by: A },
    ),
    live(A),
    T0,
  )
  assert.deepStrictEqual(s.refusals, [
    { id: 2, at: T0 + 1, hand: B, thing: 'gpu', show: 'GPU', by: A },
    { id: 3, at: T0 + 2, hand: C, thing: 'gpu', show: 'gpu', by: A },
    { id: 5, at: T0 + 4, hand: B, thing: 'gpu', show: 'gpu', by: A },
  ])
  assert.deepEqual(s.claims.map((c) => c.id), [1], 'a refusal changes no claim')
})

test('a sent message keeps what the sender wrote as the receiver', () => {
  const s = fold(rows({ t: 'say', from: A, to: [B, C], said: 'project:lab', text: 'x' }), live(B), T0)
  assert.equal(s.sent[0]?.said, 'project:lab')
})
