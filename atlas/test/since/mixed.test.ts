// One observation made of readings from different moments: the work and the runs are read one after the
// other, a run can be read twice, and one reading can be from a recording. Nothing old is told as new.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Evidence, PullFacts, RunFacts } from '../../src/evidence/shape.ts'
import { keyOf } from '../../src/ids.ts'
import type { Since } from '../../src/since/compare.ts'
import type { Observation } from '../../src/since/observation.ts'
import { sinceText } from '../../src/since/text.ts'
import { AT, HEAD, HELD, LATER, NEXT, alone, asked, away, before, engineRun, evidence, hold, jobIn, pr, readingOf, runAt, second, sinceOf, work } from './example.ts'
import type { Facts } from './example.ts'

const HOUR = 60 * 60 * 1000
const THIRD = '6'.repeat(40)
const pull = (over: Partial<PullFacts> = {}): PullFacts => ({ number: 2, url: 'https://example.test/example/lab/pull/2', state: 'open', head: NEXT, mergedAs: null, ...over })
const at = (when: number, view: Facts | null, readings: Evidence[] = [], read = when): Observation => ({ at: when, work: view === null ? notKnown('not asked') : known(work({ ...view, at: read })), evidence: readings })
const lines = (xs: { kind: string; text: string }[]): string => xs.map((x) => `${x.kind}: ${x.text}`).join('\n')
const orders = <T>(xs: T[]): T[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders(xs.filter((_, j) => j !== i)).map((r) => [x, ...r])))
const pass = runAt(NEXT, '701', 1, '2026-12-10T14:00:00Z', [['slow', 'success']])
const onNext = [hold, pr(2, 'writers', NEXT)]

// ---------- the head ----------

test('a pass on a commit the branch has left is not called the head, though the work read earlier says so', () => {
  const s = sinceOf(before, at(LATER, { said: HELD, prs: onNext }, [readingOf(NEXT, [pass], LATER, { pulls: known([pull({ head: THIRD })]) })], LATER - 600_000), away())
  assert.deepEqual(s.back?.head, { now: THIRD, moved: true, read: LATER })
  const newer = s.back?.subjects[0]?.newer[0]
  assert.equal(newer?.head, 'no')
  assert.match(newer?.text ?? '', /on another revision, 2222222222, which is not the head as read 2026-12-10T15:00:00Z/)
  assert.match(lines(s.changes), /^head moved: first\/writers: its head is 6666666666 \(pull request #2\), and was 1111111111$/m)
  assert.equal(s.changes.filter((c) => c.kind === 'head moved').length, 1)
  assert.match(lines(s.unknowns), /older reading: pull request #2: a reading of 2026-12-10T14:50:00Z has its head as 2222222222, and the later one of 2026-12-10T15:00:00Z as 6666666666/)
})

test('a head the runs\' source read later than the work counts for the holder\'s word and for the place left', () => {
  const s = sinceOf(before, at(LATER, { said: HELD }, [readingOf(NEXT, [pass])], AT + 1000), away())
  assert.match(lines(s.next), /"lane two" says they hold it \(request w-1, said of another commit than its head, 2222222222 as read 2026-12-10T15:00:00Z/)
  assert.deepEqual(s.back?.head, { now: NEXT, moved: true, read: LATER })
  assert.equal(s.back?.subjects[0]?.newer[0]?.head, 'yes')
  assert.doesNotMatch(sinceText(s), /the head now|head of its change still/)
})

test('a head read earlier than the work\'s takes nothing from it', () => {
  const s = sinceOf(before, at(LATER, { said: HELD, prs: onNext }, [readingOf(HEAD, [second], LATER - HOUR, { pulls: known([pull({ head: HEAD })]) })]), away())
  assert.deepEqual(s.back?.head, { now: NEXT, moved: true, read: LATER })
})

test('two heads that cannot be put in order leave the head not known, and no move is told', () => {
  // Of one moment, or from a recording: when its answers were given is not said, only when it was begun.
  const readings = [readingOf(HEAD, [], LATER, { pulls: known([pull({ head: THIRD })]) }), readingOf(HEAD, [], LATER - HOUR, { recorded: true, pulls: known([pull({ head: THIRD })]) })]
  for (const reading of readings) {
    const s = sinceOf(before, at(LATER, { said: HELD, prs: onNext }, [reading, readingOf(NEXT, [pass], LATER - 2 * HOUR)]), away())
    assert.equal(s.back?.head, null)
    assert.equal(s.back?.subjects[0]?.newer[0]?.head, 'not known')
    assert.deepEqual(s.changes.filter((c) => c.kind === 'head moved'), [])
    assert.match(lines(s.unknowns), /not known: pull request #2: its head is .*2222222222 \(read 2026-12-10T15:00:00Z\).*, and which came later cannot be told/)
    assert.match(lines(s.next), /said of 1111111111, and whether that is its head is not known/)
  }
})

test('a pull request of another repository is another pull request', () => {
  const other = pull({ url: 'https://example.test/someone/lab/pull/2', head: THIRD, state: 'closed' })
  const s = sinceOf(before, at(LATER, { prs: onNext }, [readingOf(NEXT, [], LATER, { asked: { ...asked, revision: NEXT, repo: 'someone/lab' }, pulls: known([other]) })], LATER - HOUR), away())
  assert.equal(s.back?.head?.now, NEXT)
})

test('an older head inside a later observation is no move of the branch', () => {
  const b = at(AT, { prs: [hold, pr(2, 'writers', HEAD)] }, [readingOf(NEXT, [], AT)], AT - HOUR)
  const s = sinceOf(b, at(LATER, { prs: [hold, pr(2, 'writers', HEAD)] }, [], AT - HOUR / 2))
  assert.deepEqual(s.changes, [])
  assert.match(lines(s.unknowns), /older reading: first\/writers: the later observation has its head as 1111111111, read 2026-12-10T11:30:00Z, and the earlier one as 2222222222, read 2026-12-10T12:00:00Z/)
})

const nine = (over: Partial<PullFacts> = {}): PullFacts => pull({ number: 9, url: 'https://example.test/example/lab/pull/9', ...over })
const noHead = (s: Since, why: RegExp): void => {
  assert.equal(s.back?.head, null)
  assert.ok(s.back?.subjects[0]?.newer.every((n) => n.head === 'not known'))
  assert.deepEqual(s.changes.filter((c) => c.kind === 'head moved'), [])
  assert.match(lines(s.unknowns), why)
  assert.doesNotMatch(sinceText(s), /which is (not )?the head|is the head of its change/)
}

test('the head is not known once an open pull request of the change was read that the work does not have', () => {
  const read = (when: number, over: Partial<Evidence> = {}): Since => sinceOf(before, at(LATER, { said: HELD }, [readingOf(NEXT, [pass], when, { pulls: known([nine()]), ...over })], LATER - 600_000), away())
  noHead(read(LATER), /known before, not now: first\/writers: its head is not known: the work, read 2026-12-10T14:50:00Z, has it from pull request #2, but pull request #9 is open, read 2026-12-10T15:00:00Z/)
  assert.match(lines(read(LATER).next), /whether that is its head is not known/)
  // Of the same moment, or from a recording, it may be the later one.
  noHead(read(LATER - 600_000), /its head is not known: .* pull request #9 is open/)
  noHead(read(LATER - HOUR, { recorded: true }), /its head is not known: .* pull request #9 is open, from a recording begun 2026-12-10T14:00:00Z/)
  // Read before the work, which does not have it: nothing against the work.
  assert.equal(read(LATER - HOUR).back?.head?.now, HEAD)
  assert.equal(read(LATER, { pulls: known([nine({ state: 'closed' })]) }).back?.head?.now, HEAD)
  assert.equal(read(LATER, { pulls: known([nine({ state: 'closed', mergedAs: known(THIRD) })]) }).back?.head?.now, HEAD)
  // Open and closed, both read at one moment: it may be open.
  const both = [nine(), nine({ state: 'closed' })].map((p) => readingOf(NEXT, [pass], LATER, { pulls: known([p]) }))
  noHead(sinceOf(before, at(LATER, { said: HELD }, both, LATER - 600_000), away()), /but pull request #9 is in a state that is not known, read 2026-12-10T15:00:00Z/)
})

test('the head is not known once the pull request the work has it from was read as closed without a merge', () => {
  const read = (over: Partial<PullFacts>, prs = [hold, pr(2, 'writers', HEAD)]): Since => sinceOf(before, at(LATER, { said: HELD, prs }, [readingOf(HEAD, [second], LATER, { pulls: known([pull({ head: HEAD, ...over })]) })], LATER - 600_000), away())
  noHead(read({ state: 'closed' }), /its head is not known: the work, read 2026-12-10T14:50:00Z, has it from pull request #2, but pull request #2 is closed, read 2026-12-10T15:00:00Z/)
  assert.equal(read({ state: 'closed', mergedAs: known(THIRD) }).back?.head?.now, HEAD, 'a merged one stays where it was')
  assert.equal(read({ state: 'closed' }, [hold, pr(2, 'writers', HEAD, { state: 'CLOSED' })]).back?.head?.now, HEAD, 'the work knew that it is closed')
  const reopened = readingOf(HEAD, [second], LATER - HOUR, { recorded: true, pulls: known([pull({ head: HEAD })]) })
  assert.equal(sinceOf(before, at(LATER, { said: HELD, prs: [hold, pr(2, 'writers', HEAD, { state: 'CLOSED' })] }, [reopened]), away()).back?.head?.now, HEAD, 'open or closed, the work has the head from it')
})

// ---------- readings of the earlier observation that cannot be put in order ----------

const recording = (over: Partial<PullFacts>): Evidence => evidence([], { at: AT - HOUR, recorded: true, pulls: known([pull({ head: HEAD, ...over })]) })
const clashing = at(AT, { said: HELD }, [recording({ head: THIRD })])

test('a head that is none of those the earlier observation has is a change, told with all of them', () => {
  const s = sinceOf(clashing, at(LATER, { said: HELD, prs: onNext }))
  assert.equal(s.quiet, false)
  assert.match(lines(s.changes), /^head moved: the head of pull request #2 is 2222222222, and was 6666666666 \(from a recording begun 2026-12-10T11:00:00Z\) or 1111111111 \(read 2026-12-10T12:00:00Z\)$/m)
  assert.deepEqual(s.changes.find((c) => c.kind === 'head moved')?.between, { from: AT, to: LATER })
})

test('a head that is one of those the earlier observation has is no change, and the earlier clash is said', () => {
  const said = /not known: the head of pull request #2: the earlier observation has it as 6666666666 \(from a recording begun 2026-12-10T11:00:00Z\) and 1111111111 \(read 2026-12-10T12:00:00Z\), and which of them held cannot be told\./
  for (const head of [HEAD, THIRD]) {
    const s = sinceOf(clashing, at(LATER, { said: HELD, prs: [hold, pr(2, 'writers', head)] }))
    assert.deepEqual(s.changes, [])
    assert.match(lines(s.unknowns), said)
    assert.match(lines(s.unknowns), new RegExp(`The later one has it as ${head.slice(0, 10)}, read 2026-12-10T15:00:00Z\\. So whether it changed cannot be told`))
  }
  // An older reading, another clash, or nothing read of it: the earlier clash is still said.
  const older = sinceOf(clashing, at(LATER, null, [readingOf(NEXT, [], AT - HOUR / 2)]))
  assert.deepEqual(older.changes, [])
  assert.match(lines(older.unknowns), said)
  assert.match(lines(sinceOf(clashing, at(LATER, { said: HELD, prs: onNext }, [readingOf(HEAD, [], LATER, { pulls: known([pull({ head: '7'.repeat(40) })]) })])).unknowns), said)
  assert.match(lines(sinceOf(clashing, at(LATER, null)).unknowns), said)
  // What the later one holds itself is said once.
  assert.equal(sinceOf(clashing, clashing).unknowns.filter((u) => /6666666666/.test(u.text)).length, 1)
})

test('a state that is none of those the earlier observation has is a change, and one of them is not', () => {
  const b = at(AT, { prs: [hold, pr(2, 'writers', HEAD, { state: 'CLOSED' })] }, [recording({})])
  const later = (over: Parameters<typeof pr>[3]): Since => sinceOf(b, at(LATER, { prs: [hold, pr(2, 'writers', HEAD, over)] }))
  assert.match(lines(later({ state: 'MERGED', mergedAt: '2026-12-10T14:00:00Z' }).changes), /^pull request merged: pull request #2 is merged, and was open \(from a recording begun 2026-12-10T11:00:00Z\) or closed \(read 2026-12-10T12:00:00Z\)$/m)
  for (const state of ['CLOSED', 'OPEN'] as const) {
    const s = later({ state })
    assert.deepEqual(s.changes.filter((c) => c.kind.startsWith('pull request')), [])
    assert.match(lines(s.unknowns), new RegExp(`not known: pull request #2: the earlier observation has it as open .* and closed .*, and which of them held cannot be told\\. The later one has it as ${state.toLowerCase()}`))
  }
})

test('after a head that was not known, since another pull request stood against it, only another than all is a change', () => {
  const b = at(AT, { said: HELD }, [readingOf(NEXT, [], AT, { pulls: known([nine()]) })], AT - HOUR)
  const later = (head: string, number = 9): Since => sinceOf(b, at(LATER, { said: HELD, prs: [hold, pr(number, 'writers', head)] }))
  const moved = (s: Since): string[] => s.changes.filter((c) => c.kind === 'head moved').map((c) => c.text)
  for (const number of [2, 9]) assert.deepEqual(moved(later(THIRD, number)), ['first/writers: its head is 6666666666, and was 1111111111 (pull request #2, read 2026-12-10T11:00:00Z) or 2222222222 (pull request #9, read 2026-12-10T12:00:00Z)'])
  assert.deepEqual(moved(later(NEXT)), [])
  // Its own pull request has two heads besides: one move, told once.
  const twice = { ...b, evidence: [...b.evidence, readingOf(HEAD, [], AT - HOUR, { pulls: known([pull({ head: '7'.repeat(40) })]) })] }
  const once = moved(sinceOf(twice, at(LATER, { said: HELD, prs: [hold, pr(2, 'writers', THIRD)] })))
  assert.equal(once.length, 1)
  assert.match(once[0] ?? '', /and was .*7777777777 .* or 2222222222/)
  assert.match(lines(later(NEXT).unknowns), /not known: first\/writers: its head: the earlier observation has it as 1111111111 .* and 2222222222 .*The later one has it as 2222222222, read 2026-12-10T15:00:00Z/)
  assert.match(lines(sinceOf(b, at(LATER, null)).unknowns), /first\/writers: its head: the earlier observation has it as 1111111111/)
  // The change came to stand at the other's commit, and what its own pull request did is still told.
  assert.deepEqual(moved(later(NEXT, 2)), ['the head of pull request #2 is 2222222222, and was 1111111111'])
})

// ---------- what may go on, and whose move is next ----------

const docs = { ...asked, change: 'first/docs', revision: '5'.repeat(40) }
const docsPull = (over: Partial<PullFacts> = {}): Evidence => evidence([], { at: LATER, asked: docs, pulls: known([pull({ number: 9, url: 'https://example.test/example/lab/pull/9', head: docs.revision, ...over })]) })

test('what is clear and whose move is next say when the work was read, by the oldest of its sources', () => {
  const view = work({ at: LATER - HOUR })
  view.sources = view.sources.map((s) => (s.source === 'records' ? { ...s, at: LATER - 2 * HOUR } : s))
  const s = sinceOf({ ...before, evidence: [] }, { at: LATER, work: known(view), evidence: [] })
  assert.equal(s.independent.read, LATER - 2 * HOUR)
  assert.ok(s.next.every((n) => n.read === LATER - 2 * HOUR) && s.decisions.every((d) => d.read === LATER - 2 * HOUR))
  const text = sinceText(s)
  for (const head of ['Next move', 'May go on independently', 'Waits on a decision']) assert.match(text, new RegExp(`^${head}, as the work was read 2026-12-10T13:00:00Z`, 'm'))
  assert.match(text, /first\/docs: clear as the work was read 2026-12-10T13:00:00Z/)
})

test('a clear that an open or a merged pull request stands against is not listed as clear, and is said', () => {
  for (const [over, state] of [[{}, 'open'], [{ state: 'closed', mergedAs: known(THIRD) }, 'merged']] as const) {
    const s = sinceOf(before, at(LATER, {}, [docsPull(over)], AT + 1000))
    assert.ok(!s.independent.clear.some((c) => c.change === 'first/docs'), state)
    assert.ok(s.independent.clear.some((c) => c.change === 'first/receipt'), 'the others stay')
    assert.match(lines(s.unknowns), new RegExp(`not as the work has it: first/docs: the work, read 2026-12-10T12:00:01Z, has a start of it clear, but pull request #9 is ${state}, read 2026-12-10T15:00:00Z\\. So whether a start is clear is not known`))
    const next = s.next.find((n) => n.change === 'first/docs')
    assert.equal(next?.move, 'cannot be told')
    assert.match(next?.text ?? '', new RegExp(`pull request #9 is ${state}, read 2026-12-10T15:00:00Z, which is not as the work has it`))
  }
  const closed = sinceOf(before, at(LATER, {}, [docsPull({ state: 'closed' })], AT + 1000))
  assert.ok(closed.independent.clear.some((c) => c.change === 'first/docs'), 'a closed one stands against nothing')
})

test('nothing else in the observation makes a step clear', () => {
  // The work has it open; a later reading has it closed.
  const s = sinceOf(before, at(LATER, {}, [readingOf(HEAD, [], LATER, { pulls: known([pull({ head: HEAD, state: 'closed' })]) })], AT + 1000))
  assert.ok(!s.independent.clear.some((c) => c.change === 'first/writers'))
  assert.match(lines(s.next), /first\/writers: nobody says they hold it, and pull request #2 is closed, read 2026-12-10T15:00:00Z, which is not as the work has it/)
})

test('a pull request still to be opened is no decision outstanding once one was read', () => {
  const done = engineRun('20261210-a', { ended: known(true), how: known('returned'), what: known('complete') })
  const s = sinceOf(before, at(LATER, { runs: { docs: known([done]) } }, [docsPull()], AT + 1000))
  assert.ok(!s.decisions.some((d) => d.change === 'first/docs'))
  assert.match(lines(s.unknowns), /has its pull request still to be opened, but pull request #9 is open/)
})

// ---------- jobs of one name ----------

const oneJob = (r: RunFacts, i: number): RunFacts => {
  const jobs = r.jobs.known ? r.jobs.value.jobs : []
  return { ...r, jobs: known({ complete: false, why: `only job ${jobs[i]?.job} was asked for`, total: null, jobs: jobs.slice(i, i + 1) }) }
}
const twins: [string, string][] = [['test', 'failure'], ['test', 'success']]

test('a name either observation has twice is there twice, whichever of the two was read last', () => {
  const left = runAt(HEAD, '700', 1, '2026-12-10T10:00:00Z', twins)
  const again = runAt(HEAD, '700', 2, '2026-12-10T13:00:00Z', twins, { createdAt: left.createdAt })
  let s = sinceOf(at(AT, null, [evidence([left])]), at(LATER, null, [readingOf(HEAD, [oneJob(left, 0)], LATER - 1), readingOf(HEAD, [oneJob(again, 1)])]), away(jobIn(left, 'test').ref))
  assert.equal(s.back?.subjects[0]?.newer[0]?.job, null)
  assert.match(s.back?.subjects[0]?.newer[0]?.text ?? '', /the run left has more than one job of that name/)

  const one = runAt(HEAD, '700', 1, '2026-12-10T10:00:00Z', [['test', 'failure']])
  const other = runAt(NEXT, '701', 1, '2026-12-10T11:00:00Z', twins)
  s = sinceOf(at(AT, null, [evidence([one]), readingOf(NEXT, [other], AT)]), at(LATER, null, [readingOf(HEAD, [one]), readingOf(NEXT, [oneJob(other, 1)])]), away(jobIn(one, 'test').ref))
  assert.equal(s.back?.subjects[0]?.newer[0]?.job, null)
  assert.match(s.back?.subjects[0]?.newer[0]?.text ?? '', /it has more than one job of that name/)
})

test('a job read before its run was read again says so, and is not called without a result yet', () => {
  const going = runAt(NEXT, '701', 1, '2026-12-10T13:30:00Z', [['slow', null], ['quick', 'success']], { status: 'in_progress', conclusion: null })
  const ended = runAt(NEXT, '701', 1, '2026-12-10T13:30:00Z', [['slow', 'failure'], ['quick', 'success']])
  for (const later of [oneJob(ended, 1), { ...ended, jobs: notKnown('no network') }]) {
    const s = sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [readingOf(NEXT, [going], LATER - HOUR), readingOf(NEXT, [later])]), away())
    const n = s.back?.subjects[0]?.newer[0]
    assert.deepEqual([n?.outcome.conclusion, n?.read, n?.job?.conclusion, n?.job?.read], ['failure', LATER, null, LATER - HOUR])
    assert.match(n?.text ?? '', /the job of that name was in_progress, with no conclusion yet when it was read 2026-12-10T14:00:00Z, and was not read again with the run; it was started there$/)
    assert.ok(n?.cannotTell.includes('what became of that job since 2026-12-10T14:00:00Z'))
    assert.match(lines(s.changes), /in_progress "slow", read 2026-12-10T14:00:00Z and not again with the run/)
  }
})

test('of two readings of a job the later one is offered, though the older is in the later observation', () => {
  const going = runAt(NEXT, '701', 1, '2026-12-10T11:00:00Z', [['slow', null]], { status: 'in_progress', conclusion: null })
  const ended = runAt(NEXT, '701', 1, '2026-12-10T11:00:00Z', [['slow', 'failure']])
  const s = sinceOf(at(AT, null, [evidence([alone]), readingOf(NEXT, [ended], AT)]), at(LATER, null, [readingOf(NEXT, [going], AT - HOUR / 2, { recorded: true }), readingOf(NEXT, [{ ...ended, jobs: notKnown('no network') }])]), away())
  assert.deepEqual([s.back?.subjects[0]?.newer[0]?.job?.conclusion, s.back?.subjects[0]?.newer[0]?.job?.read], ['failure', AT])
})

// ---------- what counts as newer ----------

test('a later attempt of a run that was made first is newer, and says when it began', () => {
  const older = runAt(HEAD, '699', 2, '2026-12-10T14:30:00Z', [['slow', 'success']], { createdAt: '2026-12-10T09:59:00Z' })
  const s = sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [readingOf(HEAD, [alone, older])]), away()).back?.subjects[0]
  assert.deepEqual(s?.newer.map((n) => [n.run, n.began]), [[keyOf(older.ref), Date.parse('2026-12-10T14:30:00Z')]])
  assert.match(s?.newer[0]?.text ?? '', /it began 2026-12-10T14:30:00Z\./)
})

test('a run made later that began before the one left says so', () => {
  const left = runAt(HEAD, '700', 3, '2026-12-10T13:00:00Z', [['slow', 'failure']], { createdAt: '2026-12-10T10:00:00Z' })
  const s = sinceOf(at(LATER - HOUR, null, [readingOf(HEAD, [left], LATER - HOUR)]), at(LATER, null, [readingOf(NEXT, [runAt(NEXT, '701', 1, '2026-12-10T12:00:00Z', [['slow', 'success']])])]), away(jobIn(left, 'slow').ref))
  assert.match(s.back?.subjects[0]?.newer[0]?.text ?? '', /it began 2026-12-10T12:00:00Z, before the run left did/)
})

test('a run is said to have begun before the one left only when both times are known and it did', () => {
  const text = (newer: RunFacts, left = alone): string => sinceOf(at(AT, null, [evidence([left])]), at(LATER, null, [readingOf(HEAD, [newer])]), away(jobIn(left, 'slow').ref)).back?.subjects[0]?.newer[0]?.text ?? ''
  const same = runAt(HEAD, '702', 1, alone.startedAt as string, [['slow', 'success']], { createdAt: '2026-12-10T10:30:00Z' })
  const mute = { ...second, startedAt: null }
  assert.match(text(same), /it began 2026-12-10T10:00:\d\dZ, in the same second as the run left/)
  assert.match(text(mute), /when it began is not said, only that the run was made 2026-12-10T10:00:00Z/)
  assert.match(text(same, { ...alone, startedAt: null }), /it began 2026-12-10T10:00:\d\dZ, and when the run left began is not said/)
  for (const t of [text(same), text(mute), text(same, { ...alone, startedAt: null })]) assert.doesNotMatch(t, /before the run left/)
  assert.equal(sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [readingOf(HEAD, [mute])]), away()).back?.subjects[0]?.newer[0]?.began, null)
})

test('newer is of the same change and the same repository, and made or begun strictly later', () => {
  const same = runAt(HEAD, '702', 1, alone.createdAt, [['slow', 'success']])
  const later = runAt(HEAD, '703', 1, '2026-12-10T13:00:00Z', [['slow', 'success']])
  const moved = { ...later, ref: { ...later.ref, change: 'first/readers' }, jobs: notKnown('not asked') }
  const newer = (reading: Evidence): number | undefined => sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [reading]), away()).back?.subjects[0]?.newer.length
  assert.equal(newer(readingOf(HEAD, [later])), 1)
  assert.equal(newer(readingOf(HEAD, [same])), 0)
  assert.equal(newer(readingOf(HEAD, [moved], LATER, { asked: { ...asked, change: 'first/readers' } })), 0)
  assert.equal(newer(readingOf(HEAD, [later], LATER, { asked: { ...asked, repo: 'someone/lab' } })), 0)
})

test('the doubt about a name holds when only the run left was read in part', () => {
  const left = { ...oneJob(alone, 0), newestAttempt: known(1) }
  const n = sinceOf(at(AT, null, [evidence([left])]), at(LATER, null, [readingOf(HEAD, [second])]), away()).back?.subjects[0]?.newer[0]
  assert.equal(n?.job?.conclusion, 'success')
  assert.ok(n?.cannotTell.includes('whether there is only one job of that name, since not every job was read'))
})

// ---------- runs of another repository, and readings of one commit ----------

const early = runAt(HEAD, '650', 1, '2026-12-10T08:00:00Z', [['slow', 'success']])
const fork = { ...asked, repo: 'someone/lab' }

test('a whole reading of one repository makes nothing new in another, in any order', () => {
  const s = sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [readingOf(HEAD, [early], LATER, { asked: fork })]))
  assert.deepEqual(s.changes.filter((c) => /run/.test(c.kind)), [])
  assert.match(lines(s.unknowns), /first seen: run 650 attempt 1/)
  const part = evidence([], { asked: fork, runs: known({ complete: false, why: 'cut', runs: [] }) })
  for (const readings of orders([evidence([alone]), part])) assert.deepEqual(sinceOf(at(AT, null, readings), at(LATER, null, [readingOf(HEAD, [early], LATER, { asked: fork })])).changes.filter((c) => /run/.test(c.kind)), [])
})

test('the readings of one commit give one answer in any order, and a whole one is not undone by a later narrow one', () => {
  const narrow = (when: number, run: string): Evidence => evidence([], { at: when, asked: { ...asked, run }, runs: known({ complete: false, why: `only run ${run} was asked for`, runs: [] }) })
  const answers = (readings: Evidence[]): Since[] => orders(readings).map((r) => sinceOf(at(AT, null, r), at(LATER, null, [readingOf(HEAD, [alone, early])])))
  const whole = answers([evidence([alone], { at: AT - 2000 }), evidence([alone], { at: AT - 1000 }), narrow(AT, '700')])
  for (const s of whole) assert.deepEqual(s, whole[0])
  const found = whole[0]?.changes.find((c) => c.kind === 'new run')
  assert.match(found?.text ?? '', /run 650 .*the earlier reading had every run of that commit/)
  assert.equal(found?.between.from, AT - 1000)
  const parts = answers([narrow(AT - 2000, '700'), narrow(AT - 1000, '701'), evidence([], { runs: notKnown('no network') })])
  for (const s of parts) assert.deepEqual(s, parts[0])
})

test('a repository named in another case is the same one', () => {
  const upper = { ...asked, repo: asked.repo.toUpperCase() }
  assert.notEqual(upper.repo, asked.repo)
  const later = runAt(HEAD, '650', 1, '2026-12-10T11:00:00Z', [['slow', 'success']])
  const s = (name: Evidence['asked']): Since => sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [readingOf(HEAD, [second, later], LATER, { asked: name })]), away())
  assert.deepEqual(s(upper), s(asked))
  assert.equal(s(upper).back?.subjects[0]?.newer.length, 2)
  assert.match(lines(s(upper).changes), /new run: run 650 .*the earlier reading had every run of that commit/)
  assert.match(lines(s(upper).changes), /new attempt: run 700 attempt 2 .*It is new: the newest attempt was 1/)
  const one = (repo: string, when: number): Evidence => evidence([alone], { at: when, asked: { ...asked, repo, run: '700' }, runs: known({ complete: false, why: 'only run 700 was asked for', runs: [alone] }) })
  const other = evidence([], { at: LATER, asked: { ...asked, run: '701' }, runs: known({ complete: false, why: 'only run 701 was asked for', runs: [] }) })
  for (const readings of [[one(upper.repo, LATER)], [one(upper.repo, LATER - 1000), other], [one(upper.repo, LATER - 1000), one(asked.repo, LATER)], [one(asked.repo, LATER - 1000), one(upper.repo, LATER)]]) {
    assert.match(sinceOf(at(AT, null, [one(asked.repo, AT)]), at(LATER, null, readings)).extent, /1 run of commits whose runs/)
  }
})

test('a run of one id in two repositories is two runs', () => {
  const s = sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [readingOf(HEAD, [second], LATER, { asked: fork })]))
  assert.deepEqual(s.changes.filter((c) => /run|attempt/.test(c.kind)), [])
  assert.match(lines(s.unknowns), /first seen: run 700 attempt 2/)
})

test('what a later reading of the same commit knows of a merge is not said to be unknown', () => {
  const merge = (mergedAs: PullFacts['mergedAs'], when: number): Evidence => readingOf(HEAD, [], when, { pulls: known([pull({ state: 'closed', mergedAs })]) })
  const s = sinceOf(before, at(LATER, null, [merge(notKnown('not said yet'), LATER - HOUR), merge(known(THIRD), LATER)]))
  assert.doesNotMatch(lines(s.unknowns), /which commit the merge/)
})

test('a run is new against a whole list only when it was read after that list', () => {
  const s = sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [readingOf(HEAD, [alone, early], AT - HOUR, { recorded: true })]))
  assert.deepEqual(s.changes.filter((c) => /run/.test(c.kind)), [])
  assert.match(lines(s.unknowns), /first seen: run 650/)
})

test('of attempts that name the same newest one, the answer does not hang on their order', () => {
  const runs = [1, 2].map((n) => runAt(HEAD, '700', n, '2026-12-10T10:00:00Z', [['slow', 'failure']], { newestAttempt: known(3) }))
  const [one, other] = orders(runs).map((r) => sinceOf(at(AT, null, [evidence([alone])]), at(LATER, null, [readingOf(HEAD, r)])))
  assert.deepEqual(one, other)
  assert.match(lines(one?.changes ?? []), /has an attempt 3 now, and nothing of it was read/)
})

// ---------- how far quiet goes ----------

test('the common ground is only what was read on both sides', () => {
  const narrow = (r: RunFacts, when: number, over: Partial<Evidence> = {}): Evidence => evidence([r], { at: when, asked: { ...asked, run: r.run }, runs: known({ complete: false, why: `only run ${r.run} was asked for`, runs: [r] }), pulls: notKnown('no network'), ...over })
  const extent = (b: Observation, a: Observation): string => sinceOf(b, a).extent
  assert.match(extent(at(AT, null, [narrow(alone, AT)]), at(LATER, null, [narrow(early, LATER)])), /^Nothing was read anew in both, so nothing can be said to have changed or not/)
  assert.match(extent(at(AT, null, [narrow(alone, AT)]), at(LATER, null, [narrow(alone, LATER)])), /What was read in both is 1 run of commits whose runs were not all read\./)
  assert.match(extent(at(AT, { prs: null, said: null }), at(LATER, { prs: null, said: null })), /What was read in both is the engine runs of 6 steps\./)
  assert.match(extent(at(AT, {}), at(LATER, { prs: null })), /What was read in both is the engine runs and records of 6 steps\./)
  assert.match(extent(at(AT, { prs: null }), at(LATER, {})), /What was read in both is the engine runs and records of 6 steps\./)
  assert.match(extent(at(AT, {}), at(LATER, { cut: true })), /pull requests \(from a list that is cut\)/)
  assert.match(extent(before, { ...before, at: LATER }), /^Nothing was read anew in both/)
})
