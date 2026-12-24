import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { briefLeft, briefStop, readResult } from '../src/reader.ts'
import { ART, R1, finding, reviewOf } from './review-shape.ts'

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
  assert.equal(readResult('branch-review', reviewOf({ verdict: 'approve' }))?.next, 'nothing')
  const minors = readResult('branch-review', { verdict: 'fixes', stopped: 'minorsOnly', reviewedSha: 'h' })
  assert.deepEqual([minors?.outcome.what, minors?.next], ['stopped', 'fresh-review'])
  const ruler = readResult('branch-review', { verdict: 'fixes', stopped: 'ruler', escalated: [{}, {}], reviewedSha: 'h' })
  assert.deepEqual([ruler?.next, ruler?.outcome.escalated, ruler?.outcome.stopPoint], ['answer', 2, 'ruler'])
})

// An approve that is not believed: stopped, a fresh review, and the reason in words.
function freshBecause(result: unknown, why: RegExp): void {
  const got = readResult('branch-review', result)
  assert.deepEqual([got?.outcome.what, got?.next, got?.outcome.stopPoint], ['stopped', 'fresh-review', undefined], JSON.stringify(result))
  assert.match(String(got?.outcome.problem), why)
}

test('a review whose one fix pass left findings is not approved: they are counted, with how many block, and adjudicated', () => {
  const left = [finding('F1', 'critical'), finding('F2', 'important'), finding('F3', 'minor')]
  assert.deepEqual(readResult('branch-review', reviewOf({ findings: left, residual: left, fixCommits: [] })), {
    outcome: { what: 'stopped', questions: 0, escalated: 0, parked: 0, head: R1, residual: 3, residualBlocking: 2 }, next: 'adjudicate',
  })
  // The re-reviewer may say fixes and name nothing that is left. It is no approval, and says so.
  const none = readResult('branch-review', reviewOf({ residual: [] }))
  assert.deepEqual([none?.outcome.what, none?.next, none?.outcome.residual], ['stopped', 'adjudicate', 0])
  assert.match(String(none?.outcome.problem), /names no finding/)
  // A severity that cannot be read is not counted as harmless: how many block is then not said.
  const odd = readResult('branch-review', reviewOf({ residual: [finding('F1', 'critical'), { id: 'F2' }] }))
  assert.deepEqual([odd?.next, odd?.outcome.residual, 'residualBlocking' in (odd?.outcome ?? {})], ['adjudicate', 2, false])
  // Minors alone never started a fix pass: they are counted too, to be filed.
  assert.equal(readResult('branch-review', reviewOf({ stopped: 'minorsOnly', residual: [finding('F1', 'minor')] }))?.outcome.residual, 1)
})

test('a fixes result without the fields every review returns is not read', () => {
  assert.equal(readResult('branch-review', { verdict: 'fixes' }), null)
  for (const k of ['reviewedSha', 'artifactPath', 'artifactWritten', 'findings', 'residual']) {
    assert.equal(readResult('branch-review', reviewOf({ [k]: undefined })), null, `${k} missing`)
    assert.equal(readResult('branch-review', reviewOf({ [k]: 7 })), null, `${k} of the wrong type`)
  }
  assert.equal(readResult('branch-review', reviewOf({ stopped: 7 })), null, 'a stop that does not say where')
  assert.equal(readResult('branch-review', reviewOf({ stopped: '' })), null)
})

test('an approval whose configured artifact is reported not written wants a fresh review, and says who reports it', () => {
  const result = reviewOf({ verdict: 'approve', artifactPath: ART, artifactWritten: false })
  assert.deepEqual(readResult('branch-review', result), {
    outcome: { what: 'stopped', problem: `the review reports that its artifact was not written: ${ART}`, questions: 0, escalated: 0, parked: 0, head: R1, residual: 0, residualBlocking: 0 }, next: 'fresh-review',
  })
})

test('an approval with no artifact configured, or with its artifact written, is complete; minor findings left are told and stop nothing', () => {
  const bare = readResult('branch-review', reviewOf({ verdict: 'approve' }))
  assert.deepEqual(bare, { outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0, head: R1, residual: 0, residualBlocking: 0 }, next: 'nothing' })
  const minors = [finding('F1', 'minor'), finding('F2', 'minor')]
  const written = readResult('branch-review', reviewOf({ verdict: 'approve', artifactPath: ART, artifactWritten: true, findings: minors, residual: minors }))
  assert.deepEqual([written?.outcome.what, written?.next, written?.outcome.residual, written?.outcome.residualBlocking], ['complete', 'nothing', 2, 0])
  // After a re-review `findings` is still what the first review found, those it settled included. The kit
  // returns `fixCommits` then, and only then: an empty list when every finding was ruled, and also when the
  // fix pass committed nothing and the re-review found the defect gone. The result does not say which, so an
  // unruled finding beside an empty list is let through.
  const settled = { verdict: 'approve', findings: [finding('F1', 'critical')], fixCommits: [] }
  assert.equal(readResult('branch-review', reviewOf(settled))?.next, 'nothing')
  assert.equal(readResult('branch-review', reviewOf({ ...settled, fixCommits: [{ sha: R1 }] }))?.next, 'nothing')
  // A kit older than 1.7.7 returned no `concerns`: the one field of the shape that came later.
  assert.equal(readResult('branch-review', reviewOf({ verdict: 'approve', concerns: undefined }))?.next, 'nothing')
})

test('an approval is never complete on a field that is missing, of the wrong type, or against it', () => {
  const approve = (over: Record<string, unknown>) => reviewOf({ verdict: 'approve', artifactPath: ART, artifactWritten: true, ...over })
  assert.equal(readResult('branch-review', approve({}))?.next, 'nothing', 'whole, it is complete')
  for (const k of ['reviewedSha', 'artifactPath', 'artifactWritten', 'findings', 'residual']) {
    freshBecause(approve({ [k]: undefined }), new RegExp(`cannot be read.*${k}`))
    freshBecause(approve({ [k]: 7 }), new RegExp(`cannot be read.*${k}`))
  }
  freshBecause(approve({ artifactPath: '' }), /artifactPath/)
  freshBecause(approve({ artifactPath: '  ' }), /artifactPath/)
  freshBecause(approve({ artifactWritten: 'true' }), /artifactWritten/)
  freshBecause(approve({ artifactWritten: null }), /artifactWritten/)
  freshBecause(approve({ residual: { 0: 'x' } }), /residual/)
  freshBecause(approve({ reviewedSha: null }), /reviewedSha/)
  freshBecause(approve({ reviewedSha: 'HEAD' }), /reviewedSha/)
  freshBecause(approve({ stopped: null }), /stopped/)
  freshBecause(approve({ stopped: true }), /stopped/)
  freshBecause({ verdict: 'approve' }, /reviewedSha, artifactPath, artifactWritten, findings, residual/)
  // No review the kit ever returned was this thin, so it is broken and not old.
  freshBecause({ verdict: 'approve', reviewedSha: R1, findings: [] }, /artifactPath, artifactWritten, residual/)
  // No artifact is configured, and one is said to be written: the two do not go together.
  freshBecause(approve({ artifactPath: null }), /written.*names none/)
  freshBecause(approve({ residual: [finding('F1', 'important')] }), /not known to be minor/)
  freshBecause(approve({ residual: [{ id: 'F1' }] }), /not known to be minor/)
})

test('an approval beside a question, an escalation, a stop or a finding nothing settled contradicts itself, and wants a fresh review', () => {
  const approve = (over: Record<string, unknown>) => reviewOf({ verdict: 'approve', ...over })
  freshBecause(approve({ escalated: [{ finding: finding('F1', 'critical'), decision: 'escalate' }] }), /says approve, and beside it: escalated/)
  freshBecause(approve({ questions: ['which way?'] }), /beside it: questions/)
  freshBecause(approve({ problem: 'the tree was dirty', stopPoint: 'precondition:reviewer' }), /beside it: problem, stopPoint/)
  freshBecause(approve({ escalated: 'yes' }), /beside it: escalated/)
  // The first review approves only with no critical or important finding, and returns no fixCommits.
  freshBecause(approve({ findings: [finding('F1', 'critical')] }), /finding.*not known to be minor/)
  freshBecause(approve({ findings: [finding('F1', 'important')] }), /finding.*not known to be minor/)
  freshBecause(approve({ fixCommits: 'none' }), /cannot be read.*fixCommits/)
  assert.equal(readResult('branch-review', approve({ escalated: [], questions: [] }))?.next, 'nothing', 'empty lists say nothing against it')
})

test('a stray artifact is told on every ending that reports one, and an approval that has one wants a fresh review', () => {
  const stray = { artifactPath: ART, artifactWritten: false, strayArtifact: ART }
  const read = (over: Record<string, unknown>) => readResult('branch-review', reviewOf({ ...stray, ...over }))
  // The kit says it of an approval when the sha the reviewer reported was not git's, so the file vouches
  // for another head, or when the file is left from before the fix pass. artifactWritten is false in both.
  const approve = read({ verdict: 'approve' })
  assert.deepEqual([approve?.outcome.what, approve?.next, approve?.outcome.strayArtifact], ['stopped', 'fresh-review', ART])
  assert.match(String(approve?.outcome.problem), /stray/)
  assert.deepEqual([read({})?.next, read({})?.outcome.strayArtifact], ['adjudicate', ART])
  for (const stopped of ['minorsOnly', 'ruler', 'fixer', 're-review', 'precondition']) assert.equal(read({ stopped })?.outcome.strayArtifact, ART, stopped)
  assert.equal('strayArtifact' in (readResult('branch-review', reviewOf({ stopped: 'ruler' }))?.outcome ?? {}), false)
})

test('an approval that reports its artifact both written and stray contradicts itself, and wants a fresh review', () => {
  const both = reviewOf({ verdict: 'approve', artifactPath: ART, artifactWritten: true, strayArtifact: ART })
  freshBecause(both, /stray/)
  assert.equal(readResult('branch-review', both)?.outcome.strayArtifact, ART)
  freshBecause({ ...both, strayArtifact: true }, /strayArtifact/)
})

test('every stop of a review is read as before', () => {
  const at = (over: Record<string, unknown>) => {
    const got = readResult('branch-review', reviewOf(over))
    return [got?.outcome.what, got?.next, got?.outcome.stopPoint, got?.outcome.problem, got?.outcome.questions, got?.outcome.escalated]
  }
  const early = { reviewedSha: null, findings: [], residual: [] }
  assert.deepEqual(at({ ...early, stopped: 'reviewer' }), ['stopped', 'answer', 'reviewer', undefined, 0, 0])
  assert.deepEqual(at({ ...early, stopped: 'precondition', stopPoint: 'precondition:reviewer', problem: 'reviewer: tree dirty' }), ['stopped', 'answer', 'precondition:reviewer', 'reviewer: tree dirty', 0, 0])
  assert.deepEqual(at({ stopped: 'ruler', escalated: [{}, {}] }), ['stopped', 'answer', 'ruler', undefined, 0, 2])
  assert.deepEqual(at({ stopped: 'fixer', questions: ['which?'] }), ['stopped', 'answer', 'fixer', undefined, 1, 0])
  assert.deepEqual(at({ stopped: 're-review' }), ['stopped', 'answer', 're-review', undefined, 0, 0])
  const minors = [finding('F1', 'minor')]
  assert.deepEqual(at({ stopped: 'minorsOnly', findings: minors, residual: minors }), ['stopped', 'fresh-review', 'minorsOnly', undefined, 0, 0])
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
