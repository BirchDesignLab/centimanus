// What the build page asks for before a look, what its confirm says, and what it says came of a start.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known } from '../../conductor/src/known.ts'
import { answerAsked, busyWords, capOf, decisionsAsked, fillOf, goWords, isLive, laterOf, leftOf, leftWords, lookRows, mendAsked, notStarted, offers, onAsked, reviewAsked, stepAsked, stopOf, thenAsked } from '../../web/src/build/goWords.ts'
import type { Typed } from '../../web/src/build/goWords.ts'
import { lookInput, runWaits } from '../src/go.ts'
import type { GoLook, GoRun, RowEngine, WorkStep } from '../src/types.ts'
import { toRow } from '../src/view.ts'
import { ENDINGS, MIN, NOW, ranTo, run, step, viewWith } from './build-fixtures.ts'
import type { With } from './build-fixtures.ts'

const EMPTY: Typed = { text: '', on: '', cap: '', push: null, decisions: {} }
const only = (w: With): WorkStep => viewWith(w).steps[0] ?? assert.fail()
const HOUR = 3_600_000
const at = { project: 'example', program: 'site', id: 'a' }
const LOOK: GoLook = { title: 'Say hello', repo: 'C:/work/x', branch: 'b', head: 'c'.repeat(40), cap: 3, follows: null, then: null, wait: false, seats: ['one', 'two'], problems: [], notes: [], notChecked: [], room: [], folder: null }
const engine = (over: Partial<RowEngine>): RowEngine => ({ script: 'brief.js', how: 'returned', next: 'answer', what: 'stopped', stopPoint: 'implementer', followed: false, notRunning: false, task: null, seats: [], attempts: 1, cap: 3, then: null, ...over })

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
  assert.deepEqual(stepAsked(at, { on: false, cap: false, push: false, not: null }, { text: 'x', on: 'codex', cap: '9', push: true, decisions: {} }), { what: { step: at } })
  assert.deepEqual([capOf(''), capOf('3'), capOf('x')], [null, 3, 'not one'])
})

test('an answer is sent as it was typed, with a cap only when one was', () => {
  assert.deepEqual(answerAsked('en_x', { ...EMPTY, text: ' keep it\n' }), { what: { run: 'en_x', answer: ' keep it\n' } })
  assert.deepEqual(answerAsked('en_x', { ...EMPTY, text: 'a', cap: '4' }), { what: { run: 'en_x', answer: 'a', cap: 4 } })
  for (const t of [{ text: ' \n' }, { text: 'x'.repeat(8001) }, { text: 'a', cap: '0' }]) assert.ok('not' in answerAsked('en_x', { ...EMPTY, ...t }))
})

test('for every end of a run the page offers the one way on that the server takes, and says which end it was', () => {
  const RUN = 'en_x'
  const asks: Record<string, GoRun> = { 'as it is': { run: RUN, cap: 3 }, answer: { run: RUN, answer: 'x' }, decisions: { run: RUN, decisions: [{ item: 'spec:S1', decision: 'fix', reason: 'r' }] } }
  for (const { name, script, end, left, way, says } of ENDINGS) {
    const s = ranTo(RUN, script, end)
    const row = toRow(s, { now: NOW + HOUR, desktop: () => null, desktopKnown: true, engineTouch: () => NOW - 5 * MIN })
    const stop = stopOf(RUN, row?.engine) ?? assert.fail(name)
    assert.match(stop.says, says, name)
    const mine = !offers(stop, left ?? null) ? null : stop.kind === 'gone' ? 'see' : stop.kind === 'answer' ? 'answer' : stop.kind === 'decide' ? 'decisions' : 'as it is'
    assert.equal(mine, way, name)
    // The server takes no other way, and refuses this one only for what the run left (left.ts; a wave's, the engine).
    for (const [w, what] of Object.entries(asks)) if (w !== way && !(stop.kind === 'on' && left?.known === false && w === 'as it is') && !(stop.kind === 'decide' && w === 'decisions') && !(stop.kind === 'review' && w === 'as it is')) assert.notEqual(runWaits([s], what), null, `${name}: ${w}`)
    if (way !== null && way !== 'see') assert.equal(runWaits([s], asks[way] as GoRun), null, name)
    // Which of the two it was is not known here, so no words claim it.
    if (name === 'broke' || name === 'unkept' || name === 'threw') assert.doesNotMatch(stop.says, /threw|broke|fail/i)
    assert.equal(stop.show, left !== undefined, name)
  }
  assert.equal(stopOf(RUN, toRow(ranTo(RUN, 'sdd-task.js', { how: 'returned', next: 'nothing', outcome: { what: 'complete' } }), { now: NOW, desktop: () => null, desktopKnown: true, engineTouch: () => NOW - 5 * MIN })?.engine), null)
  assert.equal(stopOf(RUN, engine({ how: null })), null, 'at work')
  assert.equal(stopOf(RUN, null), null)
  assert.equal(stopOf(RUN, engine({ followed: true })), null, 'a later run went on')
  assert.deepEqual([isLive(engine({ how: null })), isLive(engine({ how: null, notRunning: true })), isLive(engine({})), isLive(null)], [true, false, false, false])
})

test('going on as it is needs a cap only after a capped run, and every decision needs its word and its reason', () => {
  assert.deepEqual(onAsked('en_x', EMPTY, false), { what: { run: 'en_x' } })
  assert.match((onAsked('en_x', EMPTY, true) as { not: string }).not, /how many paid calls/)
  assert.deepEqual(onAsked('en_x', { ...EMPTY, cap: '4' }, true), { what: { run: 'en_x', cap: 4 } })
  assert.ok('not' in onAsked('en_x', { ...EMPTY, cap: 'x' }, false))
  const d = (over: Typed['decisions']): ReturnType<typeof decisionsAsked> => decisionsAsked('en_x', ['A', 'B'], { ...EMPTY, decisions: { A: { decision: 'fix', reason: ' a ' }, ...over } })
  assert.match((d({}) as { not: string }).not, /Decide on B/)
  assert.match((d({ B: { decision: 'stands', reason: ' ' } }) as { not: string }).not, /reason for B/)
  assert.match((d({ B: { decision: 'stands', reason: 'x'.repeat(8000) } }) as { not: string }).not, /at most 8,000/)
  // One that the run did not leave is not sent.
  const got = d({ B: { decision: 'verified', reason: 'b' }, C: { decision: 'fix', reason: 'c' } })
  assert.deepEqual(got, { what: { run: 'en_x', decisions: [{ item: 'A', decision: 'fix', reason: ' a ' }, { item: 'B', decision: 'verified', reason: 'b' }] } })
  assert.ok('input' in lookInput({ key: 'k', what: { ...(got as { what: object }).what, run: 'en_abcdefgh00000001' } }))
})

test('a step that is started again names the run that died', () => {
  const s = only({ steps: [step('a', [], { brief: 'a.md', on: 'codex', cap: 2 })], runs: { a: [run('en_dead0001', { ownerAlive: known(false) })] } })
  const fill = fillOf(s)
  assert.deepEqual(fill, { on: false, cap: false, push: true, not: null })
  assert.deepEqual(stepAsked(at, fill as NonNullable<typeof fill>, EMPTY, 'en_dead0001'), { what: { step: at, after: 'en_dead0001' } })
})

test('what is left of the cap', () => {
  assert.deepEqual([leftOf(engine({})), leftOf(engine({ attempts: 5 })), leftOf(engine({ cap: null })), leftOf(undefined)], [2, 0, null, null])
  assert.match(leftWords(2), /2 paid calls/)
  assert.match(leftWords(1), /1 paid call\./)
  assert.match(leftWords(0), /needs a new one/)
  assert.doesNotMatch(leftWords(null), /\d/)
})

test('the button names the act and the most it may pay for', () => {
  assert.equal(goWords(LOOK, 'Start'), 'Start, at most 3 paid calls')
  assert.equal(goWords({ ...LOOK, cap: 1 }, 'Answer and go on'), 'Answer and go on, at most 1 paid call')
})

test('the confirm shows the folder, branch and commit, every seat line, the cap, what follows and what was not checked', () => {
  const rows = Object.fromEntries(lookRows({ ...LOOK, then: 'pr', dest: { base: 'main', into: 'main', pull: null }, wait: true, notes: ['n'], notChecked: ['a ping'], follows: { run: 'en_x', answered: 1 }, folder: { made: true, from: 'origin/main' } }))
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

test('what is asked for a mending, a review and a going on with what comes after', () => {
  assert.deepEqual(mendAsked(at, false, { ...EMPTY, on: 'claude' }), { what: { step: at, mend: true } }, 'who does it is not sent where the build says it')
  assert.ok('not' in mendAsked(at, true, EMPTY))
  assert.deepEqual(mendAsked(at, true, { ...EMPTY, on: 'claude' }), { what: { step: at, mend: true, on: 'claude' } })
  assert.deepEqual(reviewAsked(at, false, { ...EMPTY, on: 'claude' }), { what: { step: at, review: true } }, 'nor is who reviews, before it is asked')
  assert.deepEqual(reviewAsked(at, true, EMPTY), { not: 'Say who reviews it first.' })
  assert.deepEqual(reviewAsked(at, true, { ...EMPTY, on: 'claude' }), { what: { step: at, review: true, on: 'claude' } })
  assert.deepEqual(thenAsked({ what: { run: 'en_x' } }, true), { what: { run: 'en_x', push: true } })
  assert.deepEqual(thenAsked({ what: { run: 'en_x' } }, false), { what: { run: 'en_x' } })
  assert.deepEqual(thenAsked({ not: 'x' }, true), { not: 'x' })
})

test('the page asks about a pull request for the very runs of which the server takes it', () => {
  for (const script of ['sdd-wave.js', 'branch-review.js', 'sdd-task.js', 'brief.js', 'mine.js']) {
    const s = ranTo('en_x', script, { how: 'capped' })
    assert.equal(laterOf(s.engine).asks, runWaits([s], { run: 'en_x', cap: 3, push: true }) === null, script)
    assert.equal(runWaits([s], { run: 'en_x', cap: 3 }), null, script)
    assert.equal(laterOf(s.engine).ticked, false, `${script}: what it was to do is not known`)
  }
})
