// What waits on a decision, whose move is next and what is clear: only what a source shows.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Next } from '../../src/since/moves.ts'
import type { Since } from '../../src/since/compare.ts'
import type { Observation } from '../../src/since/observation.ts'
import { AT, HEAD, HELD, LATER, NEXT, engineRun, evidence, hold, pr, second, sinceOf, work } from './example.ts'
import type { Facts } from './example.ts'

const at = (when: number, view: Facts): Observation => ({ at: when, work: known(work({ ...view, at: when })), evidence: [] })
const read = (view: Facts, was: Facts = {}): Since => sinceOf(at(AT, was), at(LATER, view))
const next = (s: Since, step: string): Next => s.next.find((n) => n.change === `first/${step}`) ?? assert.fail(`nothing of ${step}`)
const open = (head = HEAD): Facts['prs'] => [hold, pr(2, 'writers', head)]

test('somebody holds the work while its pull request is open: they are named, and whose move is next cannot be told', () => {
  const s = read({ said: HELD, prs: open() })
  const n = next(s, 'writers')
  assert.deepEqual([n.move, n.who, n.records], ['cannot be told', ['lane two'], [2]])
  assert.match(n.text, /"lane two" says they hold it \(request w-1\), and a pull request is open\. Nothing read says who reviews it, or whether anybody approved it/)
})

test('nobody is said to review, nobody to have approved, and an open pull request is no decision of the developer\'s', () => {
  const s = read({ prs: open() })
  const n = next(s, 'writers')
  assert.deepEqual([n.move, n.who], ['cannot be told', []])
  assert.deepEqual(s.decisions.filter((d) => d.change === 'first/writers'), [])
  assert.ok(s.unknowns.some((u) => u.kind === 'no source' && /no reviews are read, so who reviews #2, and whether anybody approved it at any commit, is not known/.test(u.text)))
  assert.doesNotMatch(JSON.stringify({ d: s.decisions, n: s.next, i: s.independent }), /is approved|was approved|waits on the developer/)
})

test('a green run is no approval and moves nobody', () => {
  const b = at(AT, { said: HELD, prs: open() })
  const a = at(LATER, { said: HELD, prs: open() })
  const green = sinceOf(b, { ...a, evidence: [evidence([second], { at: LATER })] })
  const none = sinceOf(b, a)
  assert.deepEqual([green.next, green.decisions, green.independent], [none.next, none.decisions, none.independent])
})

test('a word said of an earlier head is no word about this one', () => {
  const n = next(read({ said: HELD, prs: open(NEXT) }), 'writers')
  assert.match(n.text, /said of another commit than its head, 2222222222 as read 2026-12-10T15:00:00Z, and so no word about that one/)
  assert.doesNotMatch(next(read({ said: HELD, prs: open(HEAD) }), 'writers').text, /another commit/)
})

test('work given back with a run still live there: who goes on cannot be told, and it is not clear', () => {
  const said: Facts['said'] = [['docs', 'lane two', 'accept d-1; worktree: ../elsewhere'], ['docs', 'lead', 'offer d-1; to: lane two'], ['docs', 'lane two', 'release d-1']]
  const s = read({ said, runs: { '/elsewhere': known([engineRun('20261210-a')]) } })
  const n = next(s, 'docs')
  assert.deepEqual([n.move, n.who], ['cannot be told', []])
  assert.match(n.text, /it was given back \(request d-1\), and yet something may be at it: "engine run 20261210-a is live"/)
  assert.ok(!s.independent.clear.some((c) => c.change === 'first/docs'))
})

test('conflicting statements name everybody who says they hold it, and give the move to none', () => {
  const s = read({ said: [['docs', 'lane two', 'accept d-1'], ['docs', 'lane three', 'accept d-2']] })
  const n = next(s, 'docs')
  assert.deepEqual([n.move, n.who, n.records], ['cannot be told', ['lane three', 'lane two'], [1, 2]])
  assert.match(n.text, /does not add up: "2 say they hold it at once/)
})

test('a statement that may be about any step leaves every step in doubt', () => {
  const s = read({ said: [['nowhere', 'lead', 'offer n-1; to: x']] })
  assert.ok(s.next.every((n) => n.move === 'cannot be told'), JSON.stringify(s.next.map((n) => n.move)))
  assert.deepEqual(s.independent.clear, [])
})

test('one holder has the move, one offered has it to accept, and an engine run has its own', () => {
  const said: Facts['said'] = [['docs', 'lead', 'offer d-1; to: lane two'], ['receipt', 'lead', 'offer r-1; to: lane three'], ['receipt', 'lane three', 'accept r-1']]
  const s = read({ said, prs: [hold], runs: { writers: known([engineRun('20261210-a')]) } })
  assert.deepEqual([next(s, 'receipt').move, next(s, 'receipt').who], ['holder', ['lane three']])
  assert.deepEqual([next(s, 'docs').move, next(s, 'docs').who], ['offered', ['lane two']])
  assert.deepEqual([next(s, 'writers').move, next(s, 'writers').who], ['run', []])
  assert.equal(s.next.some((n) => n.change === 'first/hold'), false, 'a step that is done has no next move')
})

test('with the statements not read nobody holds and nobody does not hold', () => {
  const s = read({ said: null, prs: [hold] })
  assert.ok(s.next.every((n) => n.move === 'cannot be told' && n.who.length === 0 && /who holds it is not known/.test(n.text)))
  assert.deepEqual(s.independent.clear, [])
})

test('a decision is outstanding only where a source shows it, and says whether it waited before', () => {
  const asks = engineRun('20261210-a', { ended: known(true), how: known('returned'), what: known('stopped'), asks: known(['Which of the two?']) })
  const s = read({ runs: { docs: known([asks]) } })
  assert.deepEqual(s.decisions.map((d) => [d.kind, d.change, d.before]).sort(), [['question', 'first/docs', 'no'], ['ruling', 'first/format', 'yes'], ['to do', 'first/release', 'yes']])
  assert.match(s.decisions.find((d) => d.kind === 'question')?.text ?? '', /engine run 20261210-a stopped and asks: "Which of the two\?"/)
  const ruled = read({ rulings: ['one-format'] })
  assert.equal(ruled.decisions.some((d) => d.kind === 'ruling'), false)
})

test('a finished run with no pull request leaves one to open, and a run that died asks nothing', () => {
  const done = engineRun('20261210-a', { ended: known(true), how: known('returned'), what: known('complete') })
  const died = engineRun('20261210-b', { ownerAlive: known(false) })
  const s = read({ runs: { docs: known([done]), receipt: known([died]) } })
  assert.deepEqual(s.decisions.filter((d) => d.change === 'first/docs').map((d) => d.kind), ['pull request to open'])
  assert.deepEqual(s.decisions.filter((d) => d.change === 'first/receipt'), [])
  assert.match(next(s, 'receipt').text, /Nothing says who goes on with it/)
})

test('whether a decision waited before is not known where its step was not', () => {
  const s = sinceOf(at(AT, { prs: null }), at(LATER, {}))
  assert.equal(s.decisions.find((d) => d.kind === 'to do')?.before, 'not known')
  assert.equal(sinceOf({ at: AT, work: notKnown('x'), evidence: [] }, at(LATER, {})).decisions[0]?.before, 'not known')
})

test('what is clear is what the view says is clear, with its room and with no command', () => {
  const view: Facts = { atOnce: 2, said: HELD, prs: open() }
  const s = read(view)
  const clear = work({ ...view, at: LATER }).steps.filter((x) => x.dispatch.answer === 'clear')
  assert.deepEqual(s.independent.clear.map((c) => c.change), clear.map((x) => x.change.change).sort())
  assert.equal(s.independent.clear.length, 2)
  assert.equal(s.independent.room, 1, 'one of the two places is taken')
  for (const x of clear) assert.ok(x.dispatch.answer === 'clear' && !JSON.stringify(s).includes(JSON.stringify(x.dispatch.command).slice(1, -1)))
  // Held as many as may run at once: nothing is clear, though nobody holds the others.
  assert.deepEqual(read({ ...view, atOnce: 1 }).independent.clear, [])
})
