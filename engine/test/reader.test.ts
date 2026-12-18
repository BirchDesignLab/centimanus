import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { briefLeft, briefStop, readResult } from '../src/reader.ts'

// The shapes are the kit's scripts' own returns.

test('a task: complete wants nothing, parked wants a ruling, stopped wants an answer at its stop point', () => {
  assert.deepEqual(readResult('sdd-task', { status: 'complete', head: 'abc', questions: [], parked: [] }), {
    outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0, head: 'abc' }, next: 'nothing',
  })
  const parked = readResult('sdd-task', { status: 'parked', head: 'abc', parked: [{ id: 'Q1' }, { id: 'Q2' }] })
  assert.equal(parked?.next, 'rule')
  assert.equal(parked?.outcome.parked, 2)
  const stopped = readResult('sdd-task', { status: 'stopped', stopped: 'implementer', questions: ['implementer returned no result'], head: 'abc' })
  assert.deepEqual(stopped, { outcome: { what: 'stopped', stopPoint: 'implementer', problem: undefined, questions: 1, escalated: 0, parked: 0, head: 'abc' }, next: 'answer' })
  // The stop point proper wins over the stage name; any of questions, escalated or problem may be the only one.
  const pre = readResult('sdd-task', { status: 'stopped', stopped: 'precondition', stopPoint: 'precondition:verifyHead', problem: 'no such sha' })
  assert.equal(pre?.outcome.stopPoint, 'precondition:verifyHead')
  assert.equal(pre?.outcome.problem, 'no such sha')
  const esc = readResult('sdd-task', { status: 'stopped', stopped: 'ruler-review', escalated: [{}, {}, {}] })
  assert.equal(esc?.outcome.escalated, 3)
})

test('a wave: which task it stopped at, and whether it is answered or begun again', () => {
  assert.equal(readResult('sdd-wave', { status: 'complete', head: 'h', tasks: [] })?.next, 'nothing')
  // A task's own stop is answered, under that task.
  const answer = readResult('sdd-wave', { status: 'stopped', stoppedTask: 4, head: 'h', stop: { task: 4, status: 'stopped', stopped: 'ruler-review', escalated: [{}], questions: [], parked: [] }, tasks: [{ task: 3, status: 'complete' }, { task: 4, status: 'stopped' }] })
  assert.equal(answer?.next, 'answer')
  assert.deepEqual([answer?.outcome.task, answer?.outcome.stopPoint, answer?.outcome.escalated], [4, 'ruler-review', 1])
  // A parked task is ruled on and the rest goes as a new wave.
  const parked = readResult('sdd-wave', { status: 'parked', head: 'h', stop: { task: 4, status: 'parked', parked: [{}], questions: [], escalated: [] }, tasks: [] })
  assert.deepEqual([parked?.outcome.what, parked?.outcome.parked, parked?.next], ['parked', 1, 'new-wave'])
  // A child that threw has no stop point to answer.
  const threw = readResult('sdd-wave', { status: 'stopped', head: 'h', stop: { task: 4, status: 'stopped', problem: 'sdd-task threw: bad args' }, tasks: [] })
  assert.deepEqual([threw?.next, threw?.outcome.problem, threw?.outcome.stopPoint], ['new-wave', 'sdd-task threw: bad args', undefined])
  // The wave's own head check, after a task that was itself complete.
  const own = readResult('sdd-wave', { status: 'stopped', head: 'h', stop: { task: 3, status: 'stopped', stopped: 'precondition', stopPoint: 'precondition:verifyHead', problem: 'p' }, tasks: [{ task: 3, status: 'complete' }] })
  assert.equal(own?.next, 'new-wave')
  // The same stop point from inside a task is that task's to answer.
  const inner = readResult('sdd-wave', { status: 'stopped', head: 'h', stop: { task: 3, status: 'stopped', stopped: 'precondition', stopPoint: 'precondition:verifyHead', problem: 'p' }, tasks: [{ task: 3, status: 'stopped' }] })
  assert.equal(inner?.next, 'answer')
})

test('a review: approved, minors only, or stopped', () => {
  assert.equal(readResult('branch-review', { verdict: 'approve', reviewedSha: 'h', findings: [] })?.next, 'nothing')
  const minors = readResult('branch-review', { verdict: 'fixes', stopped: 'minorsOnly', reviewedSha: 'h' })
  assert.deepEqual([minors?.outcome.what, minors?.next], ['stopped', 'fresh-review'])
  const ruler = readResult('branch-review', { verdict: 'fixes', stopped: 'ruler', escalated: [{}, {}], reviewedSha: 'h' })
  assert.deepEqual([ruler?.next, ruler?.outcome.escalated, ruler?.outcome.stopPoint], ['answer', 2, 'ruler'])
})

test('a script with no reader, or a result its reader does not know, is not read', () => {
  assert.equal(readResult('pair-smoke', { agree: true }), null)
  assert.equal(readResult('sdd-task', { status: 'something else' }), null)
  assert.equal(readResult('sdd-task', null), null)
  assert.equal(readResult('sdd-task', 'complete'), null)
  assert.equal(readResult('sdd-wave', { status: 'stopped' }), null)
  assert.equal(readResult('branch-review', { verdict: 'fixes' }), null)
})

test('a brief whose last line is STOP: <question> is stopped at STOP, its question kept; any other brief is only returned', () => {
  const said = 'Drew the routes for 12 parades.\n\nFour need a map recut, which is a download and a release.\n\nSTOP: Recut the maps and publish a release?\n'
  assert.deepEqual(readResult('brief', said), { outcome: { what: 'stopped', stopPoint: 'STOP', problem: 'Recut the maps and publish a release?', questions: 0, escalated: 0, parked: 0 }, next: 'answer' })
  assert.equal(briefStop('done\r\n**STOP:** go on?  \r\n'), 'go on?')
  assert.equal(briefStop('> STOP: which one?'), 'which one?')
  assert.equal(briefStop('STOP:'), 'no question was given')
  // Not a stop: a STOP that is not the last line, a word that only begins with it, text that is not a string.
  assert.equal(readResult('brief', 'STOP: should I?\nNo, I went on and did it.'), null)
  assert.equal(briefStop('STOPPED: nothing'), null)
  assert.equal(briefStop('stop: lower case is prose'), null)
  assert.equal(readResult('brief', null), null)
  assert.equal(readResult('brief', { status: 'stopped' }), null)
})

// A real brief's answer: run en_mxselyma1900f8e6, 12-18-26, Claude Haiku, a brief told to stop and ask.
test('a real brief that stopped to ask reads as stopped at STOP, with its question', () => {
  const said = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'brief', 'stop-result.json'), 'utf8'))
  const got = readResult('brief', said)
  assert.equal(got?.outcome.stopPoint, 'STOP')
  assert.equal(got?.outcome.problem, 'Should I also create `bye.txt`, and if so, what should it contain?')
  assert.equal(got?.next, 'answer')
})

// #110: a brief that left part of its brief is not taken for finished.
test('a brief that says LEFT: <what> is stopped at LEFT with what it left; LEFT: nothing is complete; neither is only returned', () => {
  const none = { questions: 0, escalated: 0, parked: 0 }
  const partial = 'Entered 11 notices.\n\nLEFT: the small towns in la-bayou and la-north, not searched: time ran short\n'
  assert.deepEqual(readResult('brief', partial), { outcome: { what: 'stopped', stopPoint: 'LEFT', problem: 'the small towns in la-bayou and la-north, not searched: time ran short', ...none }, next: 'answer' })
  assert.deepEqual(readResult('brief', 'All done.\nLEFT: nothing'), { outcome: { what: 'complete', ...none }, next: 'nothing' })
  for (const said of ['LEFT: none', 'LEFT: Nothing.', '**LEFT:** n/a', '- LEFT: -', 'LEFT:']) assert.equal(briefLeft(said), '', said)
  assert.equal(briefLeft('> **LEFT:** two towns  '), 'two towns', 'markdown around the word is let through')
  assert.equal(briefLeft('LEFT: a\nmore\nLEFT: b'), 'b', 'the last LEFT line counts')
  assert.equal(briefLeft('LEFTOVER: x'), null)
  assert.equal(briefLeft('left: lower case is prose'), null)
  assert.equal(briefLeft(null), null)
  assert.equal(readResult('brief', 'Did it.'), null, 'a brief that says neither is only returned')
  // A STOP wins: it is the last line, and what was left rides with the question in the answer.
  assert.equal(readResult('brief', 'LEFT: two towns\nSTOP: search them in January?')?.outcome.stopPoint, 'STOP')
})
