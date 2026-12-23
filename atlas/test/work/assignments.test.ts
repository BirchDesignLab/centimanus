// Reading a statement, and what a set of them comes to. Pure: no file and no clock.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settle, statementOf } from '../../src/work/assignments.ts'
import type { Ownership, Statement } from '../../src/work/assignments.ts'

const REV = 'a'.repeat(40)
const T = Date.parse('2026-12-01T10:00:00Z')

// A record as `records add --who <who> --text <body>` leaves it.
const said = (id: number, who: string | null, body: string, meta: Record<string, unknown> = {}): Statement =>
  statementOf({ id, at: T + id * 1000, name: 'site/A', how: 'add', body, meta: { ...(who === null ? {} : { who }), cwd: 'x', worktree: 'where-the-writer-stood', branch: 'the-writers-own', ...meta } })

const holders = (o: Ownership): string[] => o.holders.map((h) => `${h.who} ${h.request}`)
const trouble = (o: Ownership): string => o.trouble.map((t) => t.text).join('\n')
const free = (o: Ownership): boolean => o.holders.length === 0 && o.offers.length === 0 && o.trouble.length === 0

function* permutations<T>(xs: T[]): Generator<T[]> {
  if (xs.length < 2) yield xs
  for (const [i, x] of xs.entries()) for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) if (xs.length > 1) yield [x, ...rest]
}

test('a statement is read from the first line of the body, or from meta.assignment, and the two say the same', () => {
  const line = said(1, 'lead', `offer r-1; to: lane  two; branch: site-a; worktree: wt/a; revision: ${REV}\nPlease take this one.`)
  assert.deepEqual(line.said, { says: 'offer', request: 'r-1', to: 'lane two', branch: 'site-a', worktree: 'wt/a', revision: REV })
  assert.equal(line.words, 'Please take this one.')
  const meta = said(1, 'lead', 'Please take this one.', { assignment: { says: 'offer', request: 'r-1', to: 'lane two', branch: 'site-a', worktree: 'wt/a', revision: REV } })
  assert.deepEqual(meta.said, line.said)
  assert.equal(meta.words, 'Please take this one.')
  assert.deepEqual(said(2, 'lane two', 'accept r-1').said, { says: 'accept', request: 'r-1', branch: null, worktree: null, revision: null }, "the writer's own branch and worktree are not the work's")
  assert.deepEqual(said(3, 'lead', 'void 2').said, { says: 'void', record: 2 })
})

test('what cannot be read is a statement that says why, and it withholds', () => {
  const bad: [Statement, RegExp][] = [
    [said(1, 'x', 'I have this one'), /first line/],
    [said(1, 'x', ''), /first line/],
    [said(1, 'x', 'take r-1'), /none of offer/],
    [said(1, 'x', 'constructor r-1'), /none of offer/],
    [said(1, 'x', 'accept r-1; revison: abc'), /takes no "revison"/],
    [said(1, 'x', 'accept r-1; to: y'), /takes no "to"/],
    [said(1, 'x', 'accept r-1; branch'), /not one new/],
    [said(1, 'x', 'accept r-1; branch: a; branch: b'), /not one new/],
    [said(1, 'x', 'accept r-1; __proto__: b'), /takes no/],
    [said(1, 'x', 'accept r-1; branch:'), /branch is not a text/],
    [said(1, 'x', 'accept r-1; revision: main'), /full id of a commit/],
    [said(1, 'x', 'offer r-1'), /who it is offered to/],
    [said(1, 'x', 'void r-1'), /id of a record/],
    [said(1, null, 'accept r-1'), /who says it/],
    [said(1, 'x', 'accept r-1', { assignment: 'accept' }), /not an object/],
    [said(1, 'x', 'accept r-1', { assignment: { says: 'accept' } }), /no request id/],
    [said(1, 'x', 'accept r-1', { assignment: { says: 'accept', request: 7 } }), /no request id/],
    [statementOf({ id: 1, at: T, name: 'site/A', how: 'put', body: 'accept r-1', meta: { who: 'x' } }), /written with put/],
  ]
  for (const [s, why] of bad) {
    assert.ok(s.said.says === 'unreadable', JSON.stringify(s.said))
    assert.match(s.said.why, why, s.words)
    assert.match(trouble(settle([s])), /cannot be read/)
  }
})

test('an offer is not ownership; accepted, it is; released, it is over', () => {
  const offer = said(1, 'lead', 'offer r-1; to: lane two; branch: site-a')
  const accept = said(2, 'lane two', 'accept r-1; worktree: wt/a')
  const release = said(3, 'lane two', 'release r-1')
  assert.deepEqual(settle([]), { holders: [], offers: [], trouble: [], requests: [], released: [], voided: [], notes: [] })
  const offered = settle([offer])
  assert.deepEqual(holders(offered), [])
  assert.deepEqual(offered.offers.map((o) => [o.to, o.by, o.request]), [['lane two', 'lead', 'r-1']])
  const held = settle([offer, accept])
  assert.deepEqual(held.offers, [])
  assert.deepEqual(held.trouble, [])
  assert.deepEqual(held.holders.map((h) => [h.who, h.branch, h.worktree, h.records]), [['lane two', 'site-a', 'wt/a', [2]]])
  const over = settle([offer, accept, release])
  assert.ok(free(over))
  assert.deepEqual(over.released, ['r-1'])
})

test('release, then a new holder by a new request; the old request cannot be taken up again', () => {
  const set = [said(1, 'lead', 'offer r-1; to: ann'), said(2, 'ann', 'accept r-1'), said(3, 'ann', 'release r-1'), said(4, 'lead', 'offer r-2; to: ben'), said(5, 'ben', 'accept r-2')]
  const o = settle(set)
  assert.deepEqual(holders(o), ['ben r-2'])
  assert.deepEqual(o.trouble, [])
  assert.deepEqual(o.released, ['r-1'])
  assert.deepEqual(holders(settle([...set, said(6, 'ann', 'accept r-1')])), ['ben r-2'])
})

test('what does not add up is said, and leaves the step not free', () => {
  const offer = said(1, 'lead', 'offer r-1; to: ann')
  const cases: [string, Statement[], RegExp, string[]][] = [
    ['accepted by somebody it was not offered to', [offer, said(2, 'ben', 'accept r-1')], /ben accepted request r-1, which was offered to ann/, ['ben r-1']],
    ['accepted with no offer', [said(2, 'ben', 'accept r-1')], /no offer of it is on record/, ['ben r-1']],
    ['released with no accept', [said(2, 'ann', 'release r-1')], /ann released request r-1 and never accepted it/, []],
    ['released by somebody else', [offer, said(2, 'ann', 'accept r-1'), said(3, 'lead', 'release r-1')], /lead released request r-1 and never accepted it/, ['ann r-1']],
    ['two holders on two requests', [offer, said(2, 'ann', 'accept r-1'), said(3, 'lead', 'offer r-2; to: ben'), said(4, 'ben', 'accept r-2')], /2 say they hold it at once: ann and ben/, ['ann r-1', 'ben r-2']],
    ['two holders on one request', [offer, said(2, 'ann', 'accept r-1'), said(3, 'ben', 'accept r-1')], /2 say they hold it at once/, ['ann r-1', 'ben r-1']],
    ['one id offered twice, to two', [offer, said(2, 'lead', 'offer r-1; to: ben')], /r-1 is used for two things: 2 different offers/, []],
    ['one id on two branches', [said(1, 'lead', 'offer r-1; to: ann; branch: a'), said(2, 'ann', 'accept r-1; branch: b')], /two things: branches a and b/, ['ann r-1']],
    ['one id for two things, both given back', [said(1, 'lead', 'offer r-1; to: ann; branch: a'), said(2, 'lead', 'offer r-1; to: ann; branch: b'), said(3, 'ann', 'accept r-1'), said(4, 'ann', 'release r-1')], /two things/, []],
  ]
  for (const [name, set, why, held] of cases) {
    const o = settle(set)
    assert.match(trouble(o), why, name)
    assert.deepEqual(holders(o), held, name)
  }
})

test('an accept by the wrong one, given back, leaves the offer open', () => {
  const o = settle([said(1, 'lead', 'offer r-1; to: ann'), said(2, 'ben', 'accept r-1'), said(3, 'ben', 'release r-1')])
  assert.deepEqual(o.offers.map((f) => f.to), ['ann'])
  assert.deepEqual(o.holders, [])
})

test('a void takes back its own sayer\'s statement or one that cannot be read, and nobody else\'s', () => {
  const offer = said(1, 'lead', 'offer r-1; to: ann')
  assert.ok(free(settle([offer, said(2, 'lead', 'void 1')])), 'an offer is withdrawn')
  assert.ok(free(settle([said(1, null, 'hello'), said(2, 'lead', 'void 1')])))
  const other = settle([offer, said(2, 'ann', 'accept r-1'), said(3, 'lead', 'void 2')])
  assert.deepEqual(holders(other), ['ann r-1'])
  assert.match(other.notes.join(), /which only ann may void: it counts for nothing/)
  const chain = settle([offer, said(2, 'lead', 'void 1'), said(3, 'lead', 'void 2'), said(4, 'lead', 'void 99')])
  assert.ok(free(chain), 'a void is not itself taken back')
  assert.equal(chain.notes.length, 2)
})

test('the order does not count, and neither does saying a thing twice', () => {
  const sets: Statement[][] = [
    [said(1, 'lead', 'offer r-1; to: ann'), said(2, 'ann', 'accept r-1'), said(3, 'ann', 'release r-1'), said(4, 'lead', 'offer r-2; to: ben'), said(5, 'ben', 'accept r-2')],
    [said(1, 'lead', 'offer r-1; to: ann; branch: a'), said(2, 'ben', 'accept r-1; branch: b'), said(3, 'cy', 'release r-1'), said(4, 'lead', 'void 1'), said(5, 'x', 'nonsense')],
    [said(1, 'lead', 'offer r-1; to: ann'), said(2, 'lead', 'offer r-1; to: ben'), said(3, 'ann', 'accept r-1'), said(4, 'ann', `accept r-1; revision: ${REV}`), said(5, 'ben', 'accept r-1')],
  ]
  for (const set of sets) {
    const want = settle(set)
    let n = 0
    for (const p of permutations(set)) {
      assert.deepEqual(settle(p), want)
      assert.deepEqual(settle([...p, ...p.slice(0, 2)]), want)
      n += 1
    }
    assert.equal(n, 120)
  }
  // Written again, as records of their own: the ids and times grow, and the answer is the same one.
  for (const set of [sets[0], sets[2]] as Statement[][]) {
    const want = settle(set)
    const again = settle([...set, ...set.map((s) => ({ ...s, record: s.record + 10, at: s.at + 10_000 }))])
    assert.deepEqual([holders(again), again.offers.map((o) => o.to), trouble(again), again.released], [holders(want), want.offers.map((o) => o.to), trouble(want), want.released])
  }
})
