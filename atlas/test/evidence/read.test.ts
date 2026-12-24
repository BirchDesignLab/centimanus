// What the reader makes of GitHub's answers, through the command and with a stand-in `gh`.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyOf } from '../../src/ids.ts'
import { HEAD, MERGE, evidence, first, second } from './example.ts'
import { API, CHANGE, PULLS, RUNS, ask, example, fail, jobOf, jobRow, jobs, jobsOf, jobsPath, merged, pullRow, read, runOf, runRow, runs, runsOf } from './github.ts'
import type { Answers, Row } from './github.ts'

const why = (k: { known: true } | { known: false; why: string }): string => (k.known ? assert.fail('it is known') : k.why)
const more = (over: Answers): Answers => ({ ...example, ...over })
const OTHER = 'a'.repeat(40)
const run700 = `${API}/actions/runs/700`

test('GitHub\'s answers for the example come out as the example both halves share', () => {
  const same = (got: ReturnType<typeof read>, want: ReturnType<typeof evidence>) => {
    // The reasons are words, and each side has its own.
    const { checkedOut: a, ...run } = runOf(got)
    const { checkedOut: b, ...expected } = runOf(want)
    assert.deepEqual([a.known, b.known], [false, false])
    assert.deepEqual(run, expected)
    assert.deepEqual({ ...got, runs: null, asked: null }, { ...want, runs: null, asked: null })
  }
  const all = read(example)
  same(all, evidence([second]))
  assert.deepEqual(all.asked, evidence([]).asked)
  assert.deepEqual({ ...runsOf(all), runs: 0 }, { complete: true, why: null, runs: 0 })
  same(read(example, '--run', '700', '--attempt', '1'), evidence([first]))
})

test('a run read by its attempt keeps the time the run was created', () => {
  assert.equal(runOf(read(example, '--run', '700', '--attempt', '1')).createdAt, '2026-12-10T10:00:00Z')
})

test('a run asked for with no attempt is read at the newest, and an older one says which is the newest', () => {
  const now = runOf(read(example, '--run', '700'))
  assert.equal(now.attempt, 2)
  const then = runOf(read(example, '--run', '700', '--attempt', '1'))
  assert.deepEqual([then.attempt, then.newestAttempt, then.conclusion], [1, { known: true, value: 2 }, 'failure'])
  assert.notEqual(keyOf(now.ref), keyOf(then.ref))
})

test('an attempt newer than the newest is not known, and nothing is asked of it', () => {
  const got = ask(example, [...CHANGE, '--run', '700', '--attempt', '3', '--json'])
  assert.match(why(JSON.parse(got.out).runs), /attempt 3 was asked for, and the newest GitHub has of run 700 is 2/)
  assert.deepEqual(got.calls.map((c) => c[3]), [PULLS, run700])
})

test('a run GitHub files under another commit gets no ref, and its jobs are not read', () => {
  const answers = more({ [run700]: runRow({ head_sha: OTHER }), [`${run700}/attempts/1`]: runRow({ head_sha: OTHER, run_attempt: 1 }) })
  for (const [args, attempt] of [[[], 2], [['--attempt', '1'], 1]] as const) {
    const got = ask(answers, [...CHANGE, '--run', '700', ...args, '--json'])
    const e = JSON.parse(got.out)
    assert.deepEqual(e.runs.value.runs, [])
    assert.equal(e.runs.value.complete, false)
    assert.deepEqual(e.elsewhere.map((r: Row) => [r.run, r.attempt, r.filedUnder]), [['700', attempt, OTHER]])
    assert.ok(!got.calls.some((c) => c[3]?.includes('/jobs')))
  }
})

test('a run of another commit in the list is set apart, and the list is not called complete', () => {
  const e = read(more({ [RUNS]: runs(runRow(), runRow({ id: 701, head_sha: OTHER })) }))
  assert.deepEqual(runsOf(e).runs.map((r) => r.run), ['700'])
  assert.equal(runsOf(e).complete, false)
  assert.deepEqual(e.elsewhere.map((r) => r.run), ['701'])
})

test('what was checked out is not known, for a pull request, a push or any other event', () => {
  for (const event of ['pull_request', 'push', 'pull_request_target', 'schedule']) {
    const r = runOf(read(more({ [RUNS]: runs(runRow({ event })) })))
    assert.equal(r.filedUnder, HEAD)
    assert.match(why(r.checkedOut), event === 'pull_request' ? /merge made for it/ : /not which one its jobs checked out/)
  }
})

test('the jobs of a run that has not ended are not complete, however many came', () => {
  // `gate` needs the others, and GitHub makes it only when they have ended.
  for (const [status, list] of [['in_progress', jobs(jobRow(1), jobRow(2))], ['queued', jobs()], ['brand_new', jobs(jobRow(1))]] as const) {
    const got = jobsOf(runOf(read(more({ [RUNS]: runs(runRow({ status, conclusion: null })), [jobsPath(700, 2)]: list }))))
    assert.deepEqual([got.complete, got.total, got.jobs.length], [false, list.total_count, list.total_count])
    assert.match(got.why ?? '', new RegExp(`the run is ${status}, not completed: GitHub makes a job that needs others only when they have ended`))
  }
  const one = more({ [run700]: runRow({ status: 'in_progress', conclusion: null }), [`${API}/actions/jobs/1`]: jobRow(1) })
  assert.equal(jobsOf(runOf(read(one, '--run', '700', '--job', '1'))).why, 'only job 1 was asked for')
  // An attempt that ended is whole while a newer one goes on.
  assert.equal(jobsOf(runOf(read(one, '--run', '700', '--attempt', '1'))).complete, true)
})

test('two jobs of one name are two results', () => {
  const r = runOf(read(more({ [jobsPath(700, 2)]: jobs(jobRow(1), jobRow(2, { conclusion: 'failure' })) })))
  const { complete, jobs: got } = jobsOf(r)
  assert.equal(complete, true)
  assert.deepEqual(got.map((j) => [j.name, j.conclusion]), [['slow', 'success'], ['slow', 'failure']])
  assert.equal(new Set(got.map((j) => keyOf(j.ref))).size, 2)
})

test('one job is read by its id, and the rest of the run is not said to be there or not', () => {
  const r = runOf(read(more({ [`${API}/actions/jobs/7012`]: jobRow(7012, { name: 'quick' }) }), '--run', '700', '--job', '7012'))
  const got = jobsOf(r)
  assert.deepEqual([got.complete, got.total, got.jobs.map((j) => j.job)], [false, null, ['7012']])
  assert.match(got.why ?? '', /only job 7012 was asked for/)
})

test('a job of another run, another attempt or another commit is said and not attached', () => {
  const cases: [Row, RegExp][] = [
    [{ run_id: 701 }, /job 9 is of run 701 attempt 2, not of run 700 attempt 2/],
    [{ run_attempt: 1 }, /job 9 is of run 700 attempt 1, not of run 700 attempt 2/],
    [{ head_sha: OTHER }, /job 9 is filed under a{40}/],
  ]
  for (const [over, said] of cases) {
    assert.match(why(runOf(read(more({ [`${API}/actions/jobs/9`]: jobRow(9, over) }), '--run', '700', '--job', '9')).jobs), said)
    const listed = jobsOf(runOf(read(more({ [jobsPath(700, 2)]: jobs(jobRow(8), jobRow(9, over)) }))))
    assert.deepEqual([listed.complete, listed.jobs.map((j) => j.job)], [false, ['8']])
    assert.match(listed.why ?? '', said)
  }
  assert.match(why(runOf(read(more({ [`${API}/actions/jobs/9`]: jobRow(8) }), '--run', '700', '--job', '9')).jobs), /answered with job 8, not with 9/)
})

test('a run other than the one asked for is not taken for it', () => {
  assert.match(why(read(more({ [run700]: runRow({ id: 701 }) }), '--run', '700').runs), /which is not what was asked for/)
  assert.match(why(read(more({ [`${run700}/attempts/1`]: runRow() }), '--run', '700', '--attempt', '1').runs), /which is not what was asked for/)
})

test('an answer for another repository, as after a rename, is not taken for this one', () => {
  const repository = { full_name: 'example/new-name' }
  assert.match(why(read(more({ [run700]: runRow({ repository }) }), '--run', '700').runs), /answered for example\/new-name, not for example\/lab/)
  const listed = runsOf(read(more({ [RUNS]: runs(runRow({ repository })) })))
  assert.deepEqual([listed.complete, listed.runs], [false, []])
  assert.match(listed.why ?? '', /example\/new-name/)
  assert.match(why(read(more({ [PULLS]: [pullRow({ base: { repo: repository } })] })).pulls), /example\/new-name/)
  // GitHub does not tell large letters from small ones in a name.
  assert.equal(runOf(read(more({ [RUNS]: runs(runRow({ repository: { full_name: 'Example/Lab' } })) }))).run, '700')
})

const ran = (over: Row, run: Row = {}): string => {
  const row = runRow(run)
  return jobOf(read(more({ [RUNS]: runs(row), [jobsPath(700, row.run_attempt as number)]: jobs(jobRow(1, { run_attempt: row.run_attempt, ...over })) })), '1').ran
}
const EARLY = { started_at: '2026-12-10T10:00:10Z', completed_at: '2026-12-10T10:01:00Z' }
const ZERO = '0001-01-01T00:00:00Z'
const FIRST = { run_attempt: 1, run_started_at: '2026-12-10T10:00:00Z' }

test('a job listed again and not run again is told from one that ran in this attempt', () => {
  assert.equal(ran({}), 'in this attempt')
  assert.equal(ran(EARLY), 'in an earlier attempt')
  assert.equal(ran({}, FIRST), 'in this attempt')
  assert.equal(ran({ status: 'in_progress', conclusion: null, completed_at: null }), 'in this attempt')
})

test('times that do not settle in which attempt a job ran leave it not known', () => {
  const cases: [string, Row, Row?][] = [
    ['it began before the attempt and ended in it', { ...EARLY, completed_at: '2026-12-10T11:01:00Z' }],
    ['it began before the attempt and has not ended', { ...EARLY, status: 'in_progress', conclusion: null, completed_at: null }],
    ['it began before the attempt and after it was created', { ...EARLY, created_at: '2026-12-10T10:00:05Z' }],
    ['it began in the attempt and before it was created', { created_at: '2026-12-10T11:00:11Z' }],
    ['it ended before it began', { started_at: '2026-12-10T11:00:02Z', completed_at: '2026-12-10T10:01:00Z' }],
    ['it has no creation time', { created_at: undefined }],
    ['it has no start', { started_at: null, steps: [{ started_at: '2026-12-10T11:00:10Z' }] }],
    ['the attempt has no start', {}, { run_started_at: null }],
    ['its times are the year 1', { started_at: ZERO, completed_at: ZERO }],
    ['it began in the year 1, in the first attempt', { started_at: ZERO, steps: [{ started_at: '2026-12-10T10:00:10Z' }] }, FIRST],
    ['it ended in the year 1, in the first attempt', { completed_at: ZERO }, FIRST],
    ['its step began in the year 1', { steps: [{ started_at: ZERO }] }, FIRST],
    ['it was made in the year 1', { created_at: ZERO }],
    ['the attempt began in the year 1', {}, { run_started_at: ZERO }],
  ]
  for (const [name, over, run] of cases) assert.equal(ran(over, run), 'not known', name)
})

test('only a job that is skipped or waits, with no runner and no step, is said not to have started', () => {
  const idle = { runner_id: null, steps: [] }
  for (const run of [{}, FIRST]) {
    assert.equal(ran({ ...idle, conclusion: 'skipped' }, run), 'not started')
    assert.equal(ran({ ...idle, runner_id: 0, conclusion: 'skipped' }, run), 'not started')
    for (const status of ['queued', 'waiting', 'pending', 'requested']) assert.equal(ran({ ...idle, status, conclusion: null, completed_at: null }, run), 'not started')
    // Cancelled while it waited, or refused a runner: it has times, and nothing says that it ran.
    for (const conclusion of ['cancelled', 'failure', 'success']) assert.equal(ran({ ...idle, conclusion }, run), 'not known', conclusion)
    assert.equal(ran({ runner_id: 0 }, run), 'not known')
    assert.equal(ran({ steps: [{ started_at: null }] }, run), 'not known')
    assert.equal(ran({ steps: undefined }, run), 'not known')
    assert.equal(ran({ conclusion: 'skipped' }, run), 'not known')
    assert.equal(ran({ conclusion: 'skipped', runner_id: null }, run), 'not known')
    assert.equal(ran({ conclusion: 'skipped', steps: [] }, run), 'not known')
    assert.equal(ran({ ...idle, status: 'queued', conclusion: 'cancelled' }, run), 'not known')
    assert.equal(ran({ status: 'queued', conclusion: null }, run), 'not known')
    assert.equal(ran({ status: 'on_a_break', conclusion: null }, run), 'not known')
  }
})

test('a cancelled run holds a failed job, and both stay as they are', () => {
  const e = read(more({ [RUNS]: runs(runRow({ conclusion: 'cancelled' })), [jobsPath(700, 2)]: jobs(jobRow(1, { conclusion: 'cancelled' }), jobRow(2, { conclusion: 'failure' })) }))
  assert.equal(runOf(e).conclusion, 'cancelled')
  assert.deepEqual(jobsOf(runOf(e)).jobs.map((j) => j.conclusion), ['cancelled', 'failure'])
})

test('every outcome is in GitHub\'s own words, one nobody has seen before too', () => {
  for (const conclusion of ['skipped', 'neutral', 'action_required', 'stale', 'timed_out', 'startup_failure', 'brand_new', null]) {
    for (const status of ['completed', 'in_progress', 'brand_new']) {
      const answers = more({ [RUNS]: runs(runRow({ status, conclusion })), [jobsPath(700, 2)]: jobs(jobRow(1, { status, conclusion })) })
      const e = read(answers)
      for (const o of [runOf(e), jobOf(e, '1')]) assert.deepEqual([o.status, o.conclusion], [status, conclusion])
      assert.equal(ask(answers, CHANGE).out.split(`${status}, ${conclusion ?? 'no conclusion'}`).length, 3)
    }
  }
})

test('pull requests: the head now, the merge that was made, and no trial merge for one', () => {
  assert.deepEqual(read(example).pulls, { known: true, value: [{ number: 2, url: 'https://example.test/example/lab/pull/2', state: 'open', head: HEAD, mergedAs: null }] })
  const closed = read(more({ [PULLS]: [pullRow({ state: 'closed' })] })).pulls
  assert.equal(closed.known && closed.value[0]?.mergedAs, null)
  const done = read(more({ [PULLS]: [{ ...merged, head: { sha: OTHER } }] })).pulls
  assert.deepEqual(done.known && [done.value[0]?.head, done.value[0]?.mergedAs], [OTHER, { known: true, value: MERGE }])
  const unnamed = read(more({ [PULLS]: [{ ...merged, merge_commit_sha: null }] })).pulls
  assert.equal(unnamed.known && unnamed.value[0]?.mergedAs?.known, false)
})

test('a list of pull requests that may be cut, repeats one or cannot be read is not known', () => {
  const pulls = (v: unknown): string => why(read(more({ [PULLS]: v })).pulls)
  assert.match(pulls(Array.from({ length: 100 }, (_, i) => pullRow({ number: i + 1 }))), /100 or more/)
  assert.match(pulls([pullRow(), pullRow()]), /came twice/)
  assert.match(pulls({}), /not a list/)
  assert.match(pulls([pullRow({ merged_at: undefined })]), /without a merged_at/)
  assert.match(pulls([pullRow({ merge_commit_sha: undefined })]), /without a merge_commit_sha/)
  assert.match(pulls([pullRow({ head: null })]), /without a head/)
  assert.match(pulls(fail('gh exited 1: gh: Server Error (HTTP 502)')), /502/)
})

test('no run under a commit is an empty list that is complete', () => {
  assert.deepEqual(read(more({ [RUNS]: runs() })).runs, { known: true, value: { complete: true, why: null, runs: [] } })
})

test('no run under a commit that could not be confirmed is not complete', () => {
  // GitHub answers so for a commit that does not exist: no runs, and a refusal for its pull requests.
  const refused = fail(`gh exited 1: gh: No commit found for SHA: ${HEAD} (HTTP 422)`)
  const none = runsOf(read(more({ [RUNS]: runs(), [PULLS]: refused })))
  assert.deepEqual([none.complete, none.runs], [false, []])
  assert.match(none.why ?? '', /no run came, and it is not confirmed that the commit is there: .*HTTP 422/)
  assert.equal(runsOf(read(more({ [PULLS]: refused }))).complete, true)
})
