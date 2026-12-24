// The way back: the very place that was left, with what is newer beside it and never in its stead.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known, notKnown } from '../../../conductor/src/known.ts'
import { keyOf } from '../../src/ids.ts'
import type { Evidence, RunFacts } from '../../src/evidence/shape.ts'
import { go, here, load, look, overview, readLink, resume, save, start } from '../../src/nav/index.ts'
import type { Nav } from '../../src/nav/index.ts'
import type { Back, Subject } from '../../src/since/back.ts'
import type { Observation } from '../../src/since/observation.ts'
import { AT, HEAD, LATER, NEXT, after, alone, away, before, evidence, first, jobIn, onNext, readingOf, runAt, second, sinceOf, slow, work } from './example.ts'

const of = (at: number, evidence: Evidence[]): Observation => ({ at, work: notKnown('not asked'), evidence })
const backOf = (b: Observation, a: Observation, nav: Nav = away()): Back => sinceOf(b, a, nav).back ?? assert.fail('no way back')
const only = (b: Back): Subject => (b.subjects.length === 1 ? (b.subjects[0] as Subject) : assert.fail(`${b.subjects.length} subjects`))
const at = (runs: RunFacts[], when = LATER, over: Partial<Evidence> = {}): Observation => of(when, [evidence(runs, { at: when, ...over })])

test('the place is the one that was left, to its view and its time, whatever is newer', () => {
  const nav = away()
  const left = here(resume(nav))
  for (const a of [after, before, of(LATER, []), { ...after, work: notKnown('x') }]) {
    const back = backOf(before, a, nav)
    const place = readLink(back.link)
    assert.ok(place.ok)
    assert.deepEqual(place.value, left)
    assert.deepEqual(back.place, { ref: keyOf(slow), area: 'storage', selection: keyOf(slow), viewport: { x: 12, y: -3, zoom: 5 }, time: 1484 })
    assert.equal(back.from, 'a detour')
  }
})

test('a restart in between changes nothing', () => {
  const again = load(save(away()))
  assert.ok(again.ok)
  assert.deepEqual(sinceOf(before, after, again.value), sinceOf(before, after, away()))
})

test('what is newer is offered with what it covers: the same revision or another, which attempt, whether the job ran', () => {
  const back = backOf(before, after)
  const s = only(back)
  assert.deepEqual([s.is, s.then?.conclusion, s.now], ['unknown', 'failure', null])
  assert.match(s.text, /it was failure, read .* and is not in the later observation, which does not say that it is gone/)
  assert.deepEqual(s.newer.map((n) => [n.revision, n.attempt, n.covers, n.head, n.job?.ran, n.job?.by, n.job?.conclusion]), [
    [NEXT, 1, 'another revision', 'yes', 'in this attempt', 'name', null],
    [HEAD, 2, 'the same revision', 'no', 'in this attempt', 'name', 'success'],
  ])
  assert.equal(s.newer[1]?.job?.ref, keyOf(jobIn(second, 'slow').ref))
  assert.match(s.newer[0]?.text ?? '', /it was started there and has no result yet/)
  assert.ok(s.newer.every((n) => n.cannotTell.some((c) => /which commits this run and the one left worked on/.test(c))))
  assert.deepEqual(back.head, { now: NEXT, moved: true, read: LATER })
})

test('a job that was carried over is offered as what it is: not run again', () => {
  const quick = jobIn(first, 'quick').ref
  const n = only(backOf(before, at([second]), away(quick))).newer[0]
  assert.equal(n?.job?.ran, 'in an earlier attempt')
  assert.match(n?.text ?? '', /Looked for by its name alone: the job of that name is success; it was not run again there/)
})

test('a job that never started is not offered as a newer result', () => {
  const skipped = runAt(HEAD, '700', 2, '2026-12-10T13:00:00Z', [['slow', 'skipped', 'not started']], { createdAt: first.createdAt })
  const n = only(backOf(before, at([skipped]))).newer[0]
  assert.equal(n?.job, null)
  assert.match(n?.text ?? '', /the job of that name did not start in that attempt \(skipped, read 2026-12-10T15:00:00Z\), so there is no result of it there/)
})

test('a name that is there twice, on either side, or not at all, offers no job', () => {
  const newer = (jobs: [string, string][]): RunFacts => runAt(HEAD, '702', 1, '2026-12-10T13:00:00Z', jobs)
  const text = (b: Observation, a: Observation, nav?: Nav): string => {
    const n = only(backOf(b, a, nav)).newer[0]
    assert.equal(n?.job, null)
    return n?.text ?? ''
  }
  assert.match(text(before, at([newer([['slow', 'success'], ['slow', 'failure']])])), /it has more than one job of that name, so which one/)
  assert.match(text(before, at([newer([['quick', 'success']])])), /it has no job of that name/)
  const twins = runAt(HEAD, '690', 1, '2026-12-10T09:00:00Z', [['slow', 'failure'], ['slow', 'success']])
  assert.match(text(at([twins], AT), at([newer([['slow', 'success']])]), away(jobIn(twins, 'slow').ref)), /the run left has more than one job of that name/)
  assert.match(text(before, at([{ ...newer([]), jobs: notKnown('no network') }])), /its jobs were not read, so there is none to look at: "no network"/)
})

test('among jobs that were not all read, a match is offered with that doubt', () => {
  const run = runAt(HEAD, '702', 1, '2026-12-10T13:00:00Z', [['slow', 'success']])
  const part: RunFacts = { ...run, jobs: known({ complete: false, why: 'the list is cut', total: 9, jobs: run.jobs.known ? run.jobs.value.jobs : [] }) }
  const n = only(backOf(before, at([part]))).newer[0]
  assert.equal(n?.job?.name, 'slow')
  assert.ok(n?.cannotTell.some((c) => /whether there is only one job of that name/.test(c)))
})

test('a job is not said to be missing from a run that goes on, nor to be the only one of its name', () => {
  const going = runAt(HEAD, '702', 1, '2026-12-10T13:00:00Z', [['quick', 'success']], { status: 'in_progress', conclusion: null })
  assert.match(only(backOf(before, at([going]))).newer[0]?.text ?? '', /no job of that name is among the jobs read, which are not all: "the run has not ended, and more jobs may come"/)
  const n = only(backOf(before, at([going]), away(jobIn(first, 'quick').ref))).newer[0]
  assert.ok(n?.cannotTell.some((c) => /only one job of that name/.test(c)))
})

test('a run of another workflow, an older one and an older attempt are not newer', () => {
  const other = runAt(HEAD, '702', 1, '2026-12-10T13:00:00Z', [['slow', 'success']], { workflow: { id: '6', path: 'x.yml', name: 'Nightly' } })
  const old = runAt(HEAD, '690', 1, '2026-12-10T09:00:00Z', [['slow', 'success']])
  assert.deepEqual(only(backOf(before, at([other, old, alone]))).newer, [])
  const s = only(backOf(at([second], AT), at([first, second]), away(jobIn(second, 'slow').ref)))
  assert.deepEqual([s.is, s.newer], ['there', []])
  assert.match(s.why ?? '', /no later attempt of it was read, and no run of its workflow that was made or began later\. That does not say there is none/)
})

test('one revision worked on as two commits is said, and so is a run started by something else', () => {
  const left: RunFacts = { ...alone, checkedOut: known('8'.repeat(40)) }
  const run = runAt(HEAD, '702', 1, '2026-12-10T13:00:00Z', [['slow', 'success']], { checkedOut: known('9'.repeat(40)), event: 'push' })
  const n = only(backOf(at([left], AT), at([run]))).newer[0]
  assert.match(n?.text ?? '', /Its jobs worked on another commit than those of the run left/)
  assert.deepEqual(n?.cannotTell, ['whether it did the same work: it was started by push, and the run left by pull_request', 'whether its revision is the head now'])
})

test('a failed or partial read erases nothing: the place, its selection, and what was known of newer runs stay', () => {
  const seen = of(AT, [evidence([first, second])])
  for (const a of [at([], LATER, { runs: notKnown('no network') }), of(LATER, []), at([{ ...second, jobs: notKnown('no network') }], LATER)]) {
    const back = backOf(seen, a)
    const s = only(back)
    assert.equal(back.place.selection, keyOf(slow))
    assert.equal(s.is, 'unknown', 'not seen is not gone')
    assert.equal(s.then?.conclusion, 'failure')
    const n = s.newer[0]
    assert.deepEqual([n?.attempt, n?.job?.conclusion], [2, 'success'])
    assert.ok(n?.cannotTell.some((c) => /what became of/.test(c)), JSON.stringify(n?.cannotTell))
  }
})

test('what is newer is told as the later reading has it, though the later observation holds an older one', () => {
  const going = { ...second, status: 'in_progress', conclusion: null }
  const s = only(backOf(of(AT, [evidence([first, second])]), { ...at([going], AT - 60_000, { recorded: true }), at: LATER }))
  assert.deepEqual(s.newer.map((n) => [n.outcome.conclusion, n.read]), [['success', AT]])
})

test('an attempt on another commit is no later attempt of the run left', () => {
  const odd = runAt(NEXT, '700', 2, '2026-12-10T13:00:00Z', [['slow', 'success']])
  assert.deepEqual(only(backOf(before, of(LATER, [readingOf(NEXT, [odd])]))).newer, [])
})

test('the place itself and another job selected in it are each looked at', () => {
  const gate = jobIn(first, 'gate').ref
  const nav = look(start(slow), { selection: gate })
  const back = backOf(before, at([second]), nav)
  assert.equal(back.from, 'the place itself')
  assert.deepEqual(back.subjects.map((s) => [s.of, s.ref, s.newer[0]?.job?.ref]), [['place', keyOf(slow), keyOf(jobIn(second, 'slow').ref)], ['selection', keyOf(gate), keyOf(jobIn(second, 'gate').ref)]])
  assert.deepEqual(back.subjects.map((s) => s.is), ['unknown', 'unknown'])
})

test('a run that was left is offered newer runs and no job, and a change or a project nothing', () => {
  const run = only(backOf(before, after, start(first.ref)))
  assert.deepEqual(run.newer.map((n) => [n.attempt, n.job]), [[1, null], [2, null]])
  assert.equal(run.newer[0]?.run, keyOf(onNext.ref))
  const change = backOf(before, after, start({ kind: 'change', project: 'lab', change: 'first/writers', revision: HEAD }))
  assert.deepEqual([change.subjects, change.head], [[], { now: NEXT, moved: true, read: LATER }])
  assert.deepEqual(backOf(before, after, start({ kind: 'project', project: 'lab' })).subjects, [])
})

test('a place nothing was read of, and one of another project, offer nothing and are not called gone', () => {
  const s = only(backOf(of(AT, []), of(LATER, [])))
  assert.deepEqual([s.is, s.then, s.now, s.newer], ['unknown', null, null, []])
  assert.match(s.why ?? '', /neither observation read the run left/)
  const other = { ...slow, project: 'shop' }
  assert.deepEqual([only(backOf(before, after, start(other))).is, only(backOf(before, after, start(other))).newer], ['unknown', []])
})

test('looking moves nobody: the state given is the state that is left', () => {
  const nav = away()
  const text = save(nav)
  sinceOf(before, after, nav)
  assert.equal(save(nav), text)
  // And going on from there still finds the way back.
  const on = go(nav, { kind: 'change', project: 'lab', change: 'first/docs' })
  assert.equal(backOf(before, after, overview(on)).link, backOf(before, after, nav).link)
})

test('the work view\'s own listing says what is there, and the readings add runs and jobs', () => {
  const a: Observation = { at: LATER, work: known(work({ at: LATER })), evidence: [evidence([first], { at: LATER })] }
  assert.equal(only(backOf(before, a)).is, 'there')
  assert.deepEqual(backOf(before, a).head, { now: HEAD, moved: false, read: LATER })
})
