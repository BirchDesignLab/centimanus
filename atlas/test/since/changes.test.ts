// What was seen to change, and what cannot be said of it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known, notKnown } from '../../../conductor/src/known.ts'
import { keyOf } from '../../src/ids.ts'
import type { Evidence, RunFacts } from '../../src/evidence/shape.ts'
import { compare } from '../../src/since/compare.ts'
import type { Since } from '../../src/since/compare.ts'
import type { Observation } from '../../src/since/observation.ts'
import { listingOf } from '../../src/work/view.ts'
import { AT, HEAD, HELD, LATER, NEXT, TAKEN, after, alone, away, before, changeKey, engineRun, evidence, first, hold, jobIn, merged, onNext, pr, readingOf, runAt, second, sinceOf, slow, work } from './example.ts'
import type { Facts } from './example.ts'

const at = (when: number, view: Facts | null, readings: Evidence[] = []): Observation => ({ at: when, work: view === null ? notKnown('no such program') : known(work({ ...view, at: when })), evidence: readings })
const lines = (xs: { kind: string; text: string }[]): string[] => xs.map((x) => `${x.kind}: ${x.text}`)
const kinds = (s: Since): string[] => s.changes.map((c) => c.kind).sort()
const has = (xs: { kind: string; text: string }[], pattern: RegExp): void => assert.ok(lines(xs).some((l) => pattern.test(l)), `${pattern} in\n${lines(xs).join('\n')}`)
const hasNot = (xs: { kind: string; text: string }[], pattern: RegExp): void => assert.deepEqual(lines(xs).filter((l) => pattern.test(l)), [])

test('the afternoon: a session accepted some work, the jobs were run again and the branch advanced', () => {
  const s = sinceOf(before, after)
  assert.equal(s.quiet, false)
  assert.deepEqual(kinds(s), ['accepted', 'dispatch', 'head moved', 'new attempt', 'new run'])
  const accepted = s.changes.find((c) => c.kind === 'accepted')
  assert.deepEqual([accepted?.records, accepted?.refs, accepted?.between], [[4], [changeKey('receipt')], { from: AT, to: LATER }])
  const head = s.changes.find((c) => c.kind === 'head moved')
  assert.deepEqual(head?.refs, [changeKey('writers'), `${changeKey('writers')}@${HEAD}`, `${changeKey('writers')}@${NEXT}`])
  assert.deepEqual(head?.urls, ['https://example.test/example/lab/pull/2'])
})

test('two readings that differ only in their times are quiet, and say how far that goes', () => {
  // More than a day later every statement is marked old. That is the clock's doing.
  const week = AT + 7 * 24 * 60 * 60 * 1000
  const view: Facts = { said: [...HELD, ['docs', 'lead', 'offer d-1; to: lane two']] }
  const s = sinceOf(at(AT, view, [evidence([second])]), at(week, view, [evidence([second], { at: week })]))
  assert.deepEqual(s.changes, [])
  assert.equal(s.quiet, true)
  assert.match(s.extent, /^Nothing was seen to change\. What was read in both is the engine runs, pull requests and records of 6 steps, every run of 1 commit and the pull requests of 1 commit\. A change that was undone in between/)
})

test('quiet with nothing read in both does not say that nothing changed', () => {
  const s = sinceOf(at(AT, null), at(LATER, {}))
  assert.equal(s.quiet, true)
  assert.match(s.extent, /^Nothing was read anew in both, so nothing can be said to have changed or not/)
  has(s.unknowns, /^known again: the work is known now, and was not read before: "no such program"/)
})

test('the same observation twice says so, and that this proves nothing', () => {
  const s = sinceOf(after, after, away())
  assert.deepEqual([s.same, s.changes], [true, []])
  assert.match(s.extent, /one observation, given twice\. That says nothing/)
  hasNot(s.unknowns, /^not read again/)
})

test('two that cannot be set side by side are refused with the reason', () => {
  const why = (b: Observation, a: Observation): string => {
    const got = compare(b, a, null, listingOf)
    return got.ok ? 'compared' : got.why
  }
  assert.match(why(after, before), /wrong order: the one given as before is of 2026-12-10T15:00:00Z/)
  assert.match(why(before, at(LATER, { project: 'shop' })), /two projects, lab and shop/)
  assert.match(why(at(AT, null, [evidence([])]), at(LATER, { project: 'shop' })), /two projects, lab and shop/)
  assert.match(why(before, at(LATER, { name: 'second' })), /two programs, first and second/)
  assert.match(why(before, { ...before, evidence: [] }), /differ, so which came later cannot be told/)
  assert.match(why({ ...before, at: LATER }, { ...at(AT - 5, {}), at: LATER + 1 }), /older reading of the work/)
  const mixed = work({ at: LATER })
  mixed.sources = mixed.sources.map((s) => (s.source === 'pull requests' ? { ...s, at: AT - 5 } : s))
  assert.match(why(before, { at: LATER, work: known(mixed), evidence: [] }), /older reading of the work \(its pull requests are of 2026-12-10T11:59:59Z\)/)
  assert.match(why(before, { ...at(AT, {}), at: LATER }), /two different readings of the work/)
})

test('a reading of the work kept over is no news, and is said not to have been read again', () => {
  const s = sinceOf(before, { ...before, at: LATER })
  assert.equal(s.quiet, true)
  has(s.unknowns, /^not read again: the work was not read again/)
  has(s.unknowns, /^not read again: the runs of first\/writers at 1111111111/)
})

// ---------- statements ----------

test('an offer, an acceptance and a release are each seen, with their records', () => {
  const offered = at(AT + 1, { said: [['docs', 'lead', 'offer d-1; to: lane two']] })
  const accepted = at(AT + 2, { said: [['docs', 'lead', 'offer d-1; to: lane two'], ['docs', 'lane two', 'accept d-1']] })
  const released = at(AT + 3, { said: [['docs', 'lead', 'offer d-1; to: lane two'], ['docs', 'lane two', 'accept d-1'], ['docs', 'lane two', 'release d-1']] })
  const none = at(AT, {})
  has(sinceOf(none, offered).changes, /^offered: first\/docs: "lead" offered it to "lane two" \(request d-1\)/)
  const took = sinceOf(offered, accepted).changes
  assert.deepEqual(took.map((c) => [c.kind, c.records]), [['accepted', [2]]])
  has(sinceOf(accepted, released).changes, /^released: first\/docs: "lane two" gave it back \(request d-1\)/)
  has(sinceOf(none, released).changes, /^released: first\/docs: it was accepted and given back in between \(request d-1\)/)
})

test('an offer voided, a hold voided and a word that changes nobody\'s hold are each said', () => {
  const offer: Facts['said'] = [['docs', 'lead', 'offer d-1; to: lane two']]
  has(sinceOf(at(AT, { said: offer }), at(LATER, { said: [...offer, ['docs', 'lead', 'void 1']] })).changes, /^offer closed: .*lane two/)
  const held: Facts['said'] = [...offer, ['docs', 'lane two', 'accept d-1']]
  has(sinceOf(at(AT, { said: held }), at(LATER, { said: [...held, ['docs', 'lane two', 'void 2']] })).changes, /^no longer held: .*lane two.*voided/)
  const more = sinceOf(at(AT, { said: held }), at(LATER, { said: [...held, ['docs', 'lane two', `accept d-1; revision: ${HEAD}`]] })).changes
  assert.deepEqual(more.map((c) => [c.kind, c.records]), [['accepted again', [3]]])
})

test('a new acceptance is told whatever else was said at the time, and an offer made again is too', () => {
  const later: Facts['said'] = [...HELD, ['writers', 'lane two', `accept w-1; revision: ${NEXT}`], ['writers', 'lead', 'offer w-2; to: lane three']]
  const s = sinceOf(at(AT, { said: HELD }), at(LATER, { said: later }))
  has(s.changes, /^accepted again: first\/writers: "lane two" said again that they hold it \(request w-1\), now at commit 2222222222$/)
  has(s.changes, /^offered: first\/writers: "lead" offered it to "lane three" \(request w-2\)$/)
  const offer: Facts['said'] = [['docs', 'lead', 'offer d-1; to: lane two']]
  const twice = sinceOf(at(AT, { said: offer }), at(LATER, { said: [...offer, ['docs', 'lead', 'offer d-1; to: lane two']] })).changes
  assert.deepEqual(twice.map((c) => [c.kind, c.records]), [['offered again', [2]]])
})

test('an offer and its acceptance that came together are one change, with the records of both', () => {
  const s = sinceOf(at(AT, {}), at(LATER, { said: [['docs', 'lead', 'offer d-1; to: lane two; branch: docs-old'], ['docs', 'lane two', 'accept d-1']] }))
  assert.deepEqual(s.changes.filter((c) => c.kind !== 'dispatch').map((c) => [c.kind, c.records]), [['accepted', [1, 2]]])
})

test('a record that no told change names is told by itself, though something else changed too', () => {
  const was: Facts['said'] = [['docs', 'lane two', 'accept d-1'], ['docs', 'lane two', 'release d-1']]
  const s = sinceOf(at(AT, { said: was }), at(LATER, { said: [...was, ['docs', 'lane two', 'release d-1; branch: docs-old'], ['docs', 'lead', 'offer d-2; to: lane three']] }))
  assert.deepEqual(s.changes.filter((c) => c.kind === 'offered' || c.kind === 'statement').map((c) => [c.kind, c.records]).sort(), [['offered', [4]], ['statement', [3]]])
})

test('statements that come to conflict are a change, and so is their end', () => {
  const one: Facts['said'] = [['docs', 'lane two', 'accept d-1']]
  const two: Facts['said'] = [...one, ['docs', 'lane three', 'accept d-2']]
  const s = sinceOf(at(AT, { said: one }), at(LATER, { said: two }))
  has(s.changes, /^does not add up: first\/docs: what was said does not add up: "2 say they hold it at once: lane three and lane two"/)
  has(sinceOf(at(AT, { said: two }), at(LATER, { said: [...two, ['docs', 'lane three', 'release d-2']] })).changes, /^adds up again: .*2 say they hold it at once/)
})

// ---------- pull requests ----------

test('a pull request that opened, merged or closed is seen, once, though two sources tell of it', () => {
  const none = at(AT, { prs: [hold] }, [evidence([], { pulls: known([]) })])
  const open = at(LATER, { prs: [hold, pr(2, 'writers', HEAD)] }, [evidence([], { at: LATER })])
  const opened = sinceOf(none, open).changes.filter((c) => c.kind.startsWith('pull request'))
  assert.deepEqual(opened.map((c) => [c.kind, c.urls]), [['pull request opened', ['https://example.test/example/lab/pull/2']]])
  const done = at(LATER + 1, { prs: [hold, pr(2, 'writers', HEAD, merged)] }, [evidence([], { at: LATER + 1, pulls: known([{ number: 2, url: 'https://example.test/example/lab/pull/2', state: 'closed', head: HEAD, mergedAs: notKnown('it is not said') }]) })])
  const s = sinceOf(open, done)
  assert.deepEqual(s.changes.filter((c) => c.kind.startsWith('pull request')).map((c) => c.text), ['pull request #2 is merged, and was open'])
  has(s.unknowns, /which commit the merge of pull request #2 made is not known: "it is not said"/)
  const closed = at(LATER + 1, { prs: [hold, pr(2, 'writers', HEAD, { state: 'CLOSED' })] })
  has(sinceOf(at(LATER, { prs: [hold, pr(2, 'writers', HEAD)] }), closed).changes, /^pull request closed: pull request #2 is closed, and was open/)
})

test('a pull request that is opened again is a change', () => {
  const closed = at(AT, { prs: [hold, pr(2, 'writers', HEAD, { state: 'CLOSED' })] })
  has(sinceOf(closed, at(LATER, {})).changes, /^pull request opened again: pull request #2 is open, and was closed$/)
})

test('a merge outlives any later word that it is open', () => {
  const open = readingOf(HEAD, [], LATER, { pulls: known([{ number: 2, url: 'https://example.test/example/lab/pull/2', state: 'open', head: HEAD, mergedAs: null }]) })
  const s = sinceOf(at(AT, {}), at(LATER, { prs: [hold, pr(2, 'writers', HEAD, merged)] }, [open]))
  has(s.changes, /^pull request merged: pull request #2 is merged, and was open$/)
})

test('open and closed at one moment is a state that is not known, and no change', () => {
  const shut = readingOf(HEAD, [], LATER, { pulls: known([{ number: 2, url: 'https://example.test/example/lab/pull/2', state: 'closed', head: HEAD, mergedAs: null }]) })
  const s = sinceOf(at(AT, {}), at(LATER, {}, [shut]))
  hasNot(s.changes, /pull request/)
  has(s.unknowns, /^not known: pull request #2: it is (open|closed) \(read .*\) and (open|closed) \(read .*\), and which came later cannot be told/)
})

test('a pull request the earlier observation could not have shown is first seen, and not new', () => {
  const s = sinceOf(at(AT, { prs: null }), at(LATER, {}))
  hasNot(s.changes, /pull request/)
  has(s.unknowns, /^first seen: pull request #2 is open; the earlier observation could not have shown it/)
})

test('a pull request that is not listed any more is not called gone', () => {
  const s = sinceOf(at(AT, {}), at(LATER, { prs: [hold] }))
  has(s.unknowns, /^not seen: pull request #2 was open and is not in the later reading, which does not say that it is gone/)
  hasNot(s.changes, /pull request #2/)
})

test('a pull request that goes into another branch than before is a change', () => {
  const s = sinceOf(at(AT, {}), at(LATER, { prs: [hold, pr(2, 'writers', HEAD, { baseRefName: 'next' })] }))
  has(s.changes, /^base moved: first\/writers: pull request #2 goes into next, and went into main/)
})

// ---------- a source that goes and comes back ----------

test('a source that goes offline is known before and not now, and is no change', () => {
  const s = sinceOf(before, { ...at(LATER, { said: HELD, prs: null }), evidence: [evidence([], { at: LATER, runs: notKnown('no network'), pulls: notKnown('no network') })] })
  assert.deepEqual(s.changes, [])
  has(s.unknowns, /^known before, not now: the pull requests were not read: "gh is not signed in"/)
  has(s.unknowns, /^known before, not now: the runs of first\/writers at 1111111111 were not read: "no network"/)
  hasNot(s.unknowns, /^not seen/)
  assert.deepEqual(s.independent.clear, [])
})

test('a source that comes back is known again, and nothing it shows is called new', () => {
  const off = { ...at(AT, { prs: null, said: null }), evidence: [evidence([], { runs: notKnown('no network'), pulls: notKnown('no network') })] }
  const s = sinceOf(off, at(LATER, { said: HELD }, [readingOf(HEAD, [second])]))
  assert.deepEqual(s.changes, [])
  for (const what of ['the pull requests are', 'the records are', 'the runs of first/writers at 1111111111 are', 'the pull requests of first/writers at 1111111111 are']) has(s.unknowns, new RegExp(`^known again: ${what} known now`))
  has(s.unknowns, /^first seen: run 700 attempt 2/)
})

test('work that could not be read leaves nothing outstanding, nothing clear and nobody named, and says why', () => {
  const s = sinceOf(before, at(LATER, null), away())
  assert.deepEqual([s.changes, s.decisions, s.next, s.independent], [[], [], [], { read: null, room: null, clear: [] }])
  has(s.unknowns, /^known before, not now: the work was not read: "no such program"/)
  assert.equal(s.program, 'first')
})

test('a branch the cut list does not answer for is not known, of that step alone', () => {
  const s = sinceOf(at(AT, {}), at(LATER, { cut: true, prs: [hold] }))
  has(s.unknowns, /^read in part: the list of pull requests is cut/)
  has(s.unknowns, /^known before, not now: first\/writers: its pull requests are not known/)
  hasNot(s.unknowns, /first\/hold/)
})

test('a start withheld over a folder that could not be read is known again once it is read, and is no change', () => {
  const said: Facts['said'] = [['docs', 'lead', 'offer d-1; to: x; worktree: ../elsewhere'], ['docs', 'x', 'accept d-1'], ['docs', 'x', 'release d-1']]
  const unread: Facts = { said, runs: { '/elsewhere': notKnown('EPERM') } }
  const back = sinceOf(at(AT, unread), at(LATER, { said }))
  assert.deepEqual(back.changes, [])
  has(back.unknowns, /^known again: first\/docs: a start of it was withheld, since something was not read: ".*EPERM.*"\. That is not so any more, and what of it is new cannot be told/)
  const gone = sinceOf(at(AT, { said }), at(LATER, unread))
  assert.deepEqual(gone.changes, [])
  has(gone.unknowns, /^known before, not now: first\/docs: something that bears on a start of it was not read: ".*EPERM.*"/)
  // Another step that waited only for room is in the same case.
  const steps = [{ id: 'docs', kind: 'session', branch: 'docs' }, { id: 'more', kind: 'session', branch: 'more' }]
  hasNot(sinceOf(at(AT, { ...unread, steps, atOnce: 1 }), at(LATER, { said, steps, atOnce: 1 })).changes, /./)
  // Where all was read, a start that came to be clear is a change.
  has(sinceOf(at(AT, { said: said.slice(0, 2) }), at(LATER, { said })).changes, /^dispatch: first\/docs: a start is clear now, and was withheld/)
})

// ---------- runs, attempts, jobs ----------

const runsOf = (runs: RunFacts[], when: number, over: Partial<Evidence> = {}): Observation => ({ at: when, work: notKnown('not asked'), evidence: [evidence(runs, { at: when, ...over })] })
const some = (runs: RunFacts[], why: string): Evidence['runs'] => known({ complete: false, why, runs })

test('a second attempt says which jobs ran in it and which were only listed again', () => {
  const s = sinceOf(runsOf([alone], AT), runsOf([second], LATER))
  assert.deepEqual(kinds(s), ['new attempt'])
  assert.match(s.changes[0]?.text ?? '', /^run 700 attempt 2 at 1111111111: success; ran in this attempt: success "gate", success "slow"; listed again and not run again: success "quick"; the workflow is "CI"\. It is new: the newest attempt was 1$/)
  assert.ok(s.changes[0]?.refs.includes(keyOf(jobIn(second, 'quick').ref)))
  // The first attempt was there and is not in this reading. It is not gone.
  has(s.unknowns, /^not seen: run 700 attempt 1 was failure and is not in the later reading, which read attempt 2 of it\. That does not say it is gone/)
})

test('an attempt that was known to be there before is not called new', () => {
  const s = sinceOf(runsOf([first], AT), runsOf([second], LATER))
  assert.deepEqual(s.changes, [])
  has(s.unknowns, /^first seen: run 700 attempt 2/)
})

test('an attempt that is known to be there and was not read is said', () => {
  const s = sinceOf(runsOf([alone], AT), runsOf([first], LATER))
  has(s.changes, /^new attempt: run 700 at 1111111111 has an attempt 2 now, and nothing of it was read/)
  has(s.unknowns, /^read in part: run 700 has an attempt 2, and nothing of it was read/)
})

test('a run is new when the earlier reading had every run, or when the source says it began later', () => {
  const later = runAt(HEAD, '702', 1, '2026-12-10T13:00:00Z', [['slow', 'success']])
  const early = runAt(HEAD, '690', 1, '2026-12-10T09:00:00Z', [['slow', 'success']])
  has(sinceOf(runsOf([alone], AT), runsOf([alone, early], LATER)).changes, /^new run: run 690 .* the earlier reading had every run of that commit/)
  const part = runsOf([alone], AT, { runs: some([alone], 'the list is cut') })
  const s = sinceOf(part, runsOf([alone, early, later], LATER))
  assert.deepEqual(kinds(s), ['new run'])
  has(s.changes, /^new run: run 702 .* by the source's own time it began at 2026-12-10T13:00:00Z/)
  // With no time of its beginning, only when it was made is known, and is said as that.
  has(sinceOf(part, runsOf([alone, { ...later, startedAt: null, createdAt: '2026-12-10T12:30:00Z' }], LATER)).changes, /^new run: run 702 .* by the source's own time it was made at 2026-12-10T12:30:00Z, after the earlier observation/)
  has(s.unknowns, /^first seen: run 690/)
})

test('a run missing from a list that is not whole may be there all the same', () => {
  const s = sinceOf(runsOf([alone], AT), runsOf([], LATER, { runs: some([], 'only the first page was read') }))
  assert.deepEqual(s.changes, [])
  has(s.unknowns, /^not seen: run 700 attempt 1 .*which has not every run \("only the first page was read"\)\. That does not say it is gone/)
  has(s.unknowns, /^read in part: not every run of first\/writers at 1111111111 was read: "only the first page was read"/)
})

test('a conclusion that came is a change of the run and of the job, and of no other job', () => {
  const going = runAt(HEAD, '702', 1, '2026-12-10T11:00:00Z', [['slow', null], ['quick', 'success']], { status: 'in_progress', conclusion: null })
  const done = runAt(HEAD, '702', 1, '2026-12-10T11:00:00Z', [['slow', 'failure'], ['quick', 'success'], ['gate', 'failure']])
  const s = sinceOf(runsOf([going], AT), runsOf([done], LATER))
  assert.deepEqual(lines(s.changes).sort(), ['conclusion: job 70211 of run 702 attempt 1 came to failure: "slow"', 'conclusion: run 702 attempt 1 came to failure'])
})

test('a conclusion that is another now is a change, of a run and of a job', () => {
  const flipped: RunFacts = { ...alone, conclusion: 'success', jobs: known({ complete: true, why: null, total: 3, jobs: (alone.jobs.known ? alone.jobs.value.jobs : []).map((j) => (j.name === 'slow' ? { ...j, conclusion: 'success' } : j)) }) }
  assert.deepEqual(lines(sinceOf(runsOf([alone], AT), runsOf([flipped], LATER)).changes).sort(), ['conclusion: job 7001 of run 700 attempt 1 is success, and was failure: "slow"', 'conclusion: run 700 attempt 1 is success, and was failure'])
})

test('while a run goes on its list of jobs is open, though the reading calls it complete', () => {
  const going = runAt(HEAD, '702', 1, '2026-12-10T11:00:00Z', [['quick', 'success']], { status: 'in_progress', conclusion: null })
  const more = (began: string): RunFacts => {
    const run = runAt(HEAD, '702', 1, '2026-12-10T11:00:00Z', [['quick', 'success'], ['gate', 'success']])
    const jobs = run.jobs.known ? run.jobs.value.jobs.map((j) => (j.name === 'gate' ? { ...j, startedAt: began } : j)) : []
    return { ...run, jobs: known({ complete: true, why: null, total: 2, jobs }) }
  }
  has(sinceOf(runsOf([going], AT), runsOf([going], LATER)).unknowns, /^read in part: not every job of run 702 attempt 1 was read: "the run has not ended, and more jobs may come"/)
  has(sinceOf(runsOf([going], AT), runsOf([more('2026-12-10T13:00:00Z')], LATER)).changes, /^new job: job 70212 of run 702 attempt 1 is new, and is success: "gate"/)
  // Began before the earlier observation and not listed in it: that list was open, so nothing is made of it.
  has(sinceOf(runsOf([going], AT), runsOf([more('2026-12-10T11:30:00Z')], LATER)).unknowns, /^first seen: job 70212/)
})

test('jobs that could not be read are not gone, and are said once', () => {
  const s = sinceOf(runsOf([alone], AT), runsOf([{ ...alone, jobs: notKnown('the source answered 502') }], LATER))
  assert.deepEqual(s.changes, [])
  has(s.unknowns, /^known before, not now: the jobs of run 700 attempt 1 were not read: "the source answered 502"/)
  hasNot(s.unknowns, /^not seen/)
})

test('a revision nobody read again is known before and not now', () => {
  const s = sinceOf(before, { ...after, evidence: [readingOf(NEXT, [onNext])] })
  has(s.unknowns, /^known before, not now: the runs of first\/writers at 1111111111 are not in the later observation/)
  hasNot(s.unknowns, /^not seen: run 700/)
})

test('a run asked for and filed under another commit says nothing about this one', () => {
  const s = sinceOf(runsOf([alone], AT), runsOf([alone], LATER, { elsewhere: [{ run: '650', attempt: 1, filedUnder: NEXT, url: 'https://example.test/650' }] }))
  assert.deepEqual(s.changes, [])
  has(s.unknowns, /^of another commit: run 650 attempt 1 was asked for and is filed under 2222222222: it says nothing about first\/writers at 1111111111/)
})

test('a recording is said to be one, and an older reading inside a later observation is no news', () => {
  const s = sinceOf(runsOf([second], AT), { ...runsOf([{ ...second, status: 'in_progress', conclusion: null }], AT - 60_000, { recorded: true }), at: LATER })
  assert.deepEqual(s.changes, [])
  has(s.unknowns, /^from a recording: the later observation has the runs of first\/writers at 1111111111 from a recording begun 2026-12-10T11:59:00Z, and not from the source\. No answer in it is older/)
  has(s.unknowns, /^older reading: run 700 attempt 2: the later observation has it from a recording begun 2026-12-10T11:59:00Z, and the earlier one read it 2026-12-10T12:00:00Z, so which of the two came later cannot be told/)
})

test('of two readings in one observation the later is heard, and of two from one moment always the same one', () => {
  const going = runAt(HEAD, '702', 1, '2026-12-10T11:00:00Z', [['slow', null]], { status: 'in_progress', conclusion: null })
  const ended = (how: string): RunFacts => runAt(HEAD, '702', 1, '2026-12-10T11:00:00Z', [['slow', how]])
  const was = runsOf([going], AT)
  const both = (x: Evidence, y: Evidence): Since[] => [[x, y], [y, x]].map((evidence) => sinceOf(was, { at: LATER, work: notKnown('not asked'), evidence }))
  for (const s of both(evidence([going], { at: LATER - 5 }), evidence([ended('failure')], { at: LATER }))) has(s.changes, /^conclusion: run 702 attempt 1 came to failure/)
  const [one, other] = both(evidence([ended('failure')], { at: LATER }), evidence([ended('success')], { at: LATER }))
  assert.deepEqual(one, other)
})

test('a merge that only the runs\' source tells of is a merge', () => {
  const pull = { number: 2, url: 'https://example.test/example/lab/pull/2', state: 'closed', head: HEAD, mergedAs: known(NEXT) }
  has(sinceOf(runsOf([alone], AT), runsOf([alone], LATER, { pulls: known([pull]) })).changes, /^pull request merged: pull request #2 is merged, and was open/)
  has(sinceOf(runsOf([alone], AT), runsOf([alone], LATER, { pulls: known([{ ...pull, mergedAs: null }]) })).changes, /^pull request closed: pull request #2 is closed, and was open/)
})

// ---------- engine runs and the program ----------

test('engine runs that cannot be read are said of their step, once', () => {
  const s = sinceOf(at(AT, {}), at(LATER, { runs: { docs: notKnown('the folder is gone') } }))
  assert.equal(s.unknowns.filter((u) => /the folder is gone/.test(u.text)).length, 1)
  has(s.unknowns, /^known before, not now: first\/docs: whether anything runs for it is not known/)
  hasNot(s.changes, /./)
})

test('an engine run that is new and one that ended are seen, and one in a folder nobody looked in is not new', () => {
  const live = sinceOf(at(AT, {}), at(LATER, { runs: { docs: known([engineRun('20261210-a')]) } }))
  has(live.changes, /^engine run: first\/docs: engine run 20261210-a is new: live/)
  has(live.changes, /^state: first\/docs: it is running by the conductor's rules: "run 20261210-a is running"\. Before, it was ready/)
  const ended = engineRun('20261210-a', { ended: known(true), how: known('returned'), what: known('complete') })
  has(sinceOf(at(AT, { runs: { docs: known([engineRun('20261210-a')]) } }), at(LATER, { runs: { docs: known([ended]) } })).changes, /engine run 20261210-a is ended \(returned\), reported complete, and was live/)
  const s = sinceOf(at(AT, {}), at(LATER, { said: [['receipt', 'lane two', 'accept r-1; worktree: ../elsewhere']], runs: { '/elsewhere': known([engineRun('20261210-b')]) } }))
  hasNot(s.changes, /^engine run/)
  has(s.unknowns, /^first seen: first\/receipt: engine run 20261210-b is live in a folder the earlier observation did not look in/)
})

test('a program that changed is a change of its own', () => {
  const steps = [{ id: 'docs', kind: 'session', branch: 'docs-2' }, { id: 'more', kind: 'session', branch: 'more' }]
  const s = sinceOf(at(AT, { steps: [{ id: 'docs', kind: 'session', branch: 'docs' }, { id: 'less', kind: 'session', branch: 'less' }] }), at(LATER, { steps, atOnce: 2 }))
  for (const p of [/first\/docs: the program has it as session on docs-2 now/, /first\/more: the program has this step now/, /first\/less: .*has it no more/, /runs 2 at once, and ran 4/]) has(s.changes, p)
})

// ---------- the order things are given in ----------

test('shuffled input gives the same answer, to the letter', () => {
  let seed = 7
  const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
  // Every list but the questions of a run, which are asked in an order.
  const shuffle = <T>(v: T, key = ''): T => {
    if (Array.isArray(v)) {
      const xs = v.map((x) => shuffle(x))
      if (key !== 'asks') for (let i = xs.length - 1; i > 0; i--) {
        const j = random(i + 1)
        ;[xs[i], xs[j]] = [xs[j], xs[i]]
      }
      return xs as T
    }
    if (typeof v !== 'object' || v === null) return v
    return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, shuffle(x, k)])) as T
  }
  const said: Facts['said'] = [...HELD, ...TAKEN, ['docs', 'lane two', 'accept d-1'], ['docs', 'lane three', 'accept d-2'], ['nowhere', 'lead', 'offer n-1; to: x']]
  const stopped = engineRun('20261210-c', { ended: known(true), how: known('returned'), what: known('stopped'), asks: known(['which one?', 'and then?']) })
  const busy: Observation = { ...after, work: known(work({ at: LATER, said, prs: [hold, pr(2, 'writers', NEXT)], runs: { format: known([stopped]) } })), evidence: [...after.evidence, readingOf(HEAD, [first, second], LATER - 5), readingOf(NEXT, [], LATER, { runs: notKnown('no network') })] }
  for (const [b, a] of [[before, after], [before, busy], [busy, { ...busy, at: LATER + 1 }]] as const) {
    const want = sinceOf(b, a, away())
    for (let i = 0; i < 25; i++) assert.deepEqual(sinceOf(shuffle(b), shuffle(a), away()), want)
  }
})

test('nothing that is given is changed', () => {
  const [b, a, nav] = [structuredClone(before), structuredClone(after), away()]
  const held = structuredClone(nav)
  sinceOf(b, a, nav)
  assert.deepEqual([b, a, nav], [before, after, held])
  assert.equal(slow.revision, HEAD)
})
