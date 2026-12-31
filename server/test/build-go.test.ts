// What the build page asks for before a look, what its confirm says, and what it says came of a start.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerAsked, busyWords, capOf, fillOf, goWords, isLive, leftOf, leftWords, lookRows, notStarted, stepAsked, takesText, waitsForText } from '../../web/src/build/goWords.ts'
import type { Typed } from '../../web/src/build/goWords.ts'
import type { GoLook, RowEngine, WorkEligibility, WorkStep } from '../src/types.ts'
import { asking, step, viewWith } from './build-fixtures.ts'
import type { With } from './build-fixtures.ts'

const EMPTY: Typed = { text: '', on: '', cap: '', push: false }
const only = (w: With): WorkStep => viewWith(w).steps[0] ?? assert.fail()
const at = { project: 'example', program: 'site', id: 'a' }
const LOOK: GoLook = { title: 'Say hello', repo: 'C:/work/x', branch: 'b', head: 'c'.repeat(40), cap: 3, follows: null, then: null, wait: false, seats: ['one', 'two'], problems: [], notes: [], notChecked: [], folder: null }
const engine = (over: Partial<RowEngine>): RowEngine => ({ script: 'brief.js', how: 'returned', next: 'answer', what: 'stopped', stopPoint: 'implementer', notRunning: false, task: null, seats: [], attempts: 1, cap: 3, ...over })

test('the page asks for what the step leaves out, and for nothing it names', () => {
  assert.equal(fillOf(only({ steps: [step('a')], held: { a: 'ann' } })), null, 'and for nothing where a start is not clear')
  assert.deepEqual(fillOf(only({ steps: [step('a', [], { brief: 'a.md' })] })), { on: true, cap: true, push: true, not: null })
  assert.deepEqual(fillOf(only({ steps: [step('a', [], { brief: 'a.md', on: 'codex', cap: 2, then: 'pr' })] })), { on: false, cap: false, push: false, not: null })
  const none = fillOf(only({ steps: [step('a', [], { on: 'codex', cap: 2 })] }))
  assert.match(none?.not ?? '', /leaves out brief file, so this step is not started from here/)
  assert.ok(none && 'not' in stepAsked(at, none, EMPTY))
})

test('a look is asked for only when it can be made out, and says only what the page may name', () => {
  const all = { on: true, cap: true, push: true, not: null }
  assert.deepEqual(stepAsked(at, all, EMPTY), { not: 'Say who works on it first.' })
  assert.match((stepAsked(at, all, { ...EMPTY, on: 'codex' }) as { not: string }).not, /how many paid calls/)
  for (const cap of ['0', '1.5', '-2', 'three', '1e3']) assert.match((stepAsked(at, all, { ...EMPTY, on: 'codex', cap }) as { not: string }).not, /whole number/, cap)
  assert.deepEqual(stepAsked(at, all, { ...EMPTY, on: 'codex', cap: ' 2 ', push: true }), { what: { step: at, on: 'codex', cap: 2, push: true } })
  // What was typed before the step named its own is not sent.
  assert.deepEqual(stepAsked(at, { on: false, cap: false, push: false, not: null }, { text: 'x', on: 'codex', cap: '9', push: true }), { what: { step: at } })
  assert.deepEqual([capOf(''), capOf('3'), capOf('x')], [null, 3, 'not one'])
})

test('an answer is sent as it was typed, with a cap only when one was', () => {
  assert.deepEqual(answerAsked('en_x', { ...EMPTY, text: ' keep it\n' }), { what: { run: 'en_x', answer: ' keep it\n' } })
  assert.deepEqual(answerAsked('en_x', { ...EMPTY, text: 'a', cap: '4' }), { what: { run: 'en_x', answer: 'a', cap: 4 } })
  for (const t of [{ text: ' \n' }, { text: 'x'.repeat(8001) }, { text: 'a', cap: '0' }]) assert.ok('not' in answerAsked('en_x', { ...EMPTY, ...t }))
})

test('which runs take text: one that stopped at a point an answer goes to', () => {
  const e = only({ steps: [step('a')], runs: { a: [asking('en_x', 'Which?')] } }).eligibility
  assert.ok(e.kind === 'stopped' && takesText(e))
  for (const over of [{ died: true }, { returned: false }, { next: 'rule' }, { stopPoint: null }, { stopPoint: 'fixer-r2' }, { isReview: true as const }]) assert.equal(takesText({ ...e, ...over }), false, JSON.stringify(over))
  assert.equal(takesText({ kind: 'done', by: 'said', step: 'a', reason: '' } as WorkEligibility), false)
  assert.deepEqual([waitsForText(engine({})), waitsForText(engine({ next: 'rule' })), waitsForText(engine({ how: 'capped' })), waitsForText(null)], [true, false, false, false])
  assert.deepEqual([isLive(engine({ how: null })), isLive(engine({ how: null, notRunning: true })), isLive(engine({})), isLive(null)], [true, false, false, false])
})

test('what is left of the cap', () => {
  assert.deepEqual([leftOf(engine({})), leftOf(engine({ attempts: 5 })), leftOf(engine({ cap: null })), leftOf(undefined)], [2, 0, null, null])
  assert.match(leftWords(2), /2 paid calls/)
  assert.match(leftWords(1), /1 paid call\./)
  assert.match(leftWords(0), /needs a new one/)
  assert.doesNotMatch(leftWords(null), /\d/)
})

test('the button names the act and the most it may pay for', () => {
  assert.equal(goWords(LOOK, false), 'Start, at most 3 paid calls')
  assert.equal(goWords({ ...LOOK, cap: 1 }, true), 'Answer and go on, at most 1 paid call')
})

test('the confirm shows the folder, branch and commit, every seat line, the cap, what follows and what was not checked', () => {
  const rows = Object.fromEntries(lookRows({ ...LOOK, then: 'pr', wait: true, notes: ['n'], notChecked: ['a ping'], follows: { run: 'en_x', answered: 1 }, folder: { made: true, from: 'origin/main' } }))
  assert.deepEqual(Object.keys(rows), ['Folder', 'Branch', 'Seats', 'At most', 'Goes on from', 'Then', 'Waits', 'Notes', 'Not checked yet'])
  assert.deepEqual([rows.Folder, rows.Branch, rows.Seats], [['C:/work/x', 'Made now, from origin/main. It stays if you do not start.'], ['b at cccccccccccc'], ['one', 'two']])
  assert.match(rows.Then?.[0] ?? '', /pushed and a pull request is opened/)
  assert.match(Object.fromEntries(lookRows(LOOK)).Then?.[0] ?? '', /Nothing is pushed/)
})

test('a start that gave no run says what is known, and never that nothing was paid', () => {
  const of = (began: 'no' | 'ended' | 'not known') => notStarted({ ok: false, key: false, began, error: 'its words' })
  assert.deepEqual([of('no').lead, of('ended').lead, of('not known').lead], ['The engine was not started.', 'The engine ended before it named a run. What it said:', 'Whether it runs is not known.'])
  for (const b of ['no', 'ended', 'not known'] as const) {
    assert.equal(of(b).words, 'its words')
    assert.doesNotMatch(of(b).lead, /paid|free|cost/i)
  }
  assert.match(busyWords('look', true), /folder/)
  assert.doesNotMatch(busyWords('look', false), /folder/)
})
