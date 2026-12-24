// What the reader asks for, how much of it, and what it says when it does not get it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Runner } from '../../../conductor/src/facts.ts'
import { MAX_CALLS } from '../../src/evidence/ask.ts'
import type { Evidence } from '../../src/evidence/shape.ts'
import { HEAD } from './example.ts'
import { API, CHANGE, PULLS, RUNS, ask, example, fail, jobRow, jobs, jobsOf, jobsPath, read, runOf, runRow, runs, runsOf } from './github.ts'
import type { Answers, Row } from './github.ts'

const why = (k: { known: true } | { known: false; why: string }): string => (k.known ? assert.fail('it is known') : k.why)
const more = (over: Answers): Answers => ({ ...example, ...over })
const jobPages = (total: number, ...pages: Row[][]): Answers => more(Object.fromEntries(pages.map((p, i) => [jobsPath(700, 2, i + 1), { total_count: total, jobs: p }])))
const many = (from: number, n: number): Row[] => Array.from({ length: n }, (_, i) => jobRow(from + i))
const jobsRead = (answers: Answers) => jobsOf(runOf(read(answers)))

// Every run there is, each with more jobs than a page holds: the most a command can want.
const endless: Runner = (args) => {
  const url = new URL(args.at(-1) as string, 'https://example.test/')
  const page = Number(url.searchParams.get('page') ?? 1)
  if (url.pathname.endsWith('/pulls')) return { ok: true, out: '[]' }
  const job = /runs\/(\d+)\/attempts\/2\/jobs$/.exec(url.pathname)
  const rows = job ? Array.from({ length: 50 }, (_, i) => jobRow(page * 1000 + i, { run_id: Number(job[1]) })) : Array.from({ length: 30 }, (_, i) => runRow({ id: page * 1000 + i }))
  return { ok: true, out: JSON.stringify({ total_count: 5000, [job ? 'jobs' : 'workflow_runs']: rows }) }
}

test('one command makes a bounded number of calls, and what it did not get to is not known', () => {
  const got = ask({}, [...CHANGE, '--json'], { gh: endless })
  assert.equal(got.code, 0)
  assert.equal(got.calls.length, MAX_CALLS)
  const e = JSON.parse(got.out) as Evidence
  assert.equal(e.pulls.known, true)
  const { complete, why: short, runs: read } = runsOf(e)
  assert.equal(complete, false)
  assert.match(short ?? '', /GitHub counts 5000 and 90 came: 3 pages of 30 is the most/)
  assert.equal(read.length, 90)
  assert.match(jobsOf(read[0]!).why ?? '', /GitHub counts 5000 and 300 came: 6 pages of 50 is the most/)
  assert.match(why(read[89]!.jobs), /not asked: one command makes at most 30 calls/)
})

test('every call is a GET of one path of the repository, and nothing else is given to gh', () => {
  const answers = more({ [`${API}/actions/jobs/7012`]: jobRow(7012) })
  const calls = [[], ['--run', '700'], ['--run', '700', '--attempt', '1'], ['--run', '700', '--job', '7012']].flatMap((a) => ask(answers, [...CHANGE, ...a]).calls)
  for (const c of [...calls, ...ask({}, CHANGE, { gh: endless }).calls]) {
    assert.deepEqual(c.slice(0, 3), ['api', '--method', 'GET'])
    assert.equal(c.length, 4)
    assert.match(c[3] as string, /^repos\/example\/lab\/(?:actions\/(?:runs|jobs)|commits)[/?a-z0-9_=&]*$/)
    assert.doesNotMatch(c[3] as string, /logs|artifacts|rerun|cancel|dispatch/)
  }
  assert.deepEqual(ask(answers, CHANGE).calls.map((c) => c[3]), [RUNS, PULLS, jobsPath(700, 2)])
})

test('jobs on several pages are all read, and only then is the list complete', () => {
  const got = jobsRead(jobPages(120, many(1, 50), many(51, 50), many(101, 20)))
  assert.deepEqual([got.complete, got.why, got.total, got.jobs.length], [true, null, 120, 120])
})

test('a page that fails after a good one leaves what came, and the list is not complete', () => {
  const got = jobsRead({ ...jobPages(60, many(1, 50)), [jobsPath(700, 2, 2)]: fail('gh exited 1: gh: Server Error (HTTP 502)') })
  assert.deepEqual([got.complete, got.total, got.jobs.length], [false, 60, 50])
  assert.match(got.why ?? '', /page 2 could not be read: .*502/)
})

test('a count that disagrees, or changes from page to page, is never complete', () => {
  const said = (a: Answers): string => {
    const got = jobsRead(a)
    assert.equal(got.complete, false)
    return got.why ?? ''
  }
  assert.match(said(jobPages(3, many(1, 2))), /counts 3 and 2 came/)
  assert.match(said(jobPages(1, many(1, 2))), /counts 1 and 2 came/)
  assert.match(said({ ...jobPages(51, many(1, 50)), [jobsPath(700, 2, 2)]: { total_count: 52, jobs: many(51, 2) } }), /count changed from 51 to 52/)
})

test('an id that comes twice is kept once, and the list is not complete', () => {
  const got = jobsRead(jobPages(51, many(1, 50), many(50, 1)))
  assert.deepEqual([got.complete, got.jobs.length], [false, 50])
  assert.match(got.why ?? '', /50 came twice/)
  const twice = runsOf(read(more({ [RUNS]: runs(runRow(), runRow()) })))
  assert.deepEqual([twice.complete, twice.runs.length], [false, 1])
})

test('an answer larger than the runner takes is not known, or on a later page not complete', () => {
  const large = fail('gh could not be run: spawnSync gh ENOBUFS')
  const first = why(runOf(read(more({ [jobsPath(700, 2)]: large }))).jobs)
  assert.match(first, /larger than the reader takes from gh/)
  assert.match(why(read(more({ [RUNS]: large })).runs), /larger than the reader takes/)
  const later = jobsRead({ ...jobPages(60, many(1, 50)), [jobsPath(700, 2, 2)]: large })
  assert.deepEqual([later.complete, later.jobs.length], [false, 50])
  assert.match(later.why ?? '', /page 2 could not be read: the answer was larger/)
})

test('a 404 is told as what it is: no proof that the thing is not there', () => {
  for (const args of [['--run', '9'], ['--run', '700', '--job', '9']]) {
    const e = read(example, ...args)
    const said = why(args.length === 2 ? e.runs : runOf(e).jobs)
    assert.match(said, /HTTP 404.*not there and of one this account may not see, so it proves neither/)
  }
})

test('a source that cannot be read is a reading with its reasons, and exit code 0', () => {
  const broken: [Runner, RegExp][] = [
    [() => ({ ok: false, why: 'gh exited 4: not signed in' }), /not signed in/],
    [() => { throw new Error('no such program') }, /gh could not be run: no such program/],
    [() => ({ ok: true, out: '' }), /printed nothing/],
    [() => ({ ok: true, out: '<html>' }), /did not print JSON/],
    [() => ({ ok: true, out: 'null' }), /not a list/],
  ]
  for (const [gh, said] of broken) {
    const got = ask({}, [...CHANGE, '--json'], { gh })
    assert.equal(got.code, 0)
    const e = JSON.parse(got.out) as Evidence
    assert.match(why(e.runs), said)
    assert.match(why(e.pulls), said)
    assert.equal(e.asked.revision, HEAD)
    assert.match(ask({}, CHANGE, { gh }).out, /runs: not known: /)
  }
})

test('a run or a job with a field missing is not read by halves, and a field that is null is not missing', () => {
  for (const field of ['id', 'run_attempt', 'head_sha', 'event', 'status', 'conclusion', 'html_url', 'created_at', 'head_branch', 'repository']) {
    const got = runsOf(read(more({ [RUNS]: runs(runRow({ [field]: undefined })) })))
    assert.deepEqual([got.complete, got.runs], [false, []], field)
    assert.match(got.why ?? '', new RegExp(`without a ${field}`))
  }
  for (const field of ['id', 'run_id', 'run_attempt', 'head_sha', 'name', 'status', 'conclusion', 'started_at', 'completed_at', 'html_url']) {
    const got = jobsRead(more({ [jobsPath(700, 2)]: jobs(jobRow(1), jobRow(2, { [field]: undefined })) }))
    assert.deepEqual([got.complete, got.jobs.length], [false, 1], field)
    assert.match(got.why ?? '', new RegExp(`without a ${field}`))
  }
  const r = runOf(read(more({ [RUNS]: runs(runRow({ conclusion: null, head_branch: null, name: null, run_started_at: null })) })))
  assert.deepEqual([r.conclusion, r.branch, r.workflow.name, r.startedAt], [null, null, '.github/workflows/ci.yml', null])
})

test('an address, a time or a repository name that holds anything else is not read', () => {
  const odd: Row[] = [
    { html_url: 'javascript:alert(1)' }, { html_url: 'https://example.test/  completed, success' }, { html_url: 'https://example.test/\u202e' },
    { created_at: '2026-12-10T10:00:00Z (completed, success)' }, { created_at: '2026-02-31T10:00:00Z' }, { run_started_at: 'yesterday' },
    { repository: { full_name: 'example/lab: completed, success' } },
  ]
  for (const over of odd) assert.match(runsOf(read(more({ [RUNS]: runs(runRow(over)) }))).why ?? '', /a run came without a \w+ that can be read/, JSON.stringify(over))
})
