// What the checks of a pull request come to, and the one call that asks for them. The fixtures are what
// GitHub answered on 12-31-26 (fixtures/checks): 197 with its checks running and 196 with all of them good,
// as `gh pr view --json` prints them, and the checks of commit 3c07a47, two of them failed, as its graphql
// gives them (no `workflowName`). The older kind of status is from GitHub's documentation, not captured.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { tmp } from '../../records/test/helpers.ts'
import { CHECKS_MOST, actionsOf, checksOf, isRed, repositoryOf, standingOf, standingText } from '../src/checks.ts'
import type { Checks, Standing } from '../src/checks.ts'
import { ghRunner, standings } from '../src/facts.ts'
import type { Runner } from '../src/facts.ts'

const fixture = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'checks', name), 'utf8'))
const RUNNING = fixture('running-197.json')
const PASSED = fixture('passed-196.json')
const FAILED = fixture('failed-3c07a47.json')
const JOB = (n: number): string => `https://github.com/o/r/actions/runs/1/job/${n}`
const check = (name: string, conclusion: string, over: Record<string, unknown> = {}) => ({ __typename: 'CheckRun', name, workflowName: 'CI', status: 'COMPLETED', conclusion, detailsUrl: JOB(1), startedAt: '2026-12-31T10:00:00Z', ...over })
const old = (context: string, state: string) => ({ __typename: 'StatusContext', context, state, targetUrl: 'https://ci.example.test/1', startedAt: '2026-12-31T10:00:00Z' })

test('the captured answers: all good, some running, two failed and one skipped', () => {
  assert.deepEqual(standingOf(PASSED), { number: 196, standing: { head: '3e71255166cb6cb54d1c3b313ce27eb48fbe4f15', checks: { is: 'passed' }, conflicts: 'not known' } })
  assert.deepEqual(standingOf(RUNNING), { number: 197, standing: { head: 'e25eea20f9fc5b4acf8cd23f3134bc00b795b957', checks: { is: 'running' }, conflicts: 'no' } })
  assert.deepEqual(checksOf(FAILED), {
    is: 'failed',
    running: false,
    failed: [
      { name: 'Tests (TEMP on a short name, shard 4)', url: 'https://github.com/BirchDesignLab/centimanus/actions/runs/53022330094/job/164178312905' },
      { name: 'Gate (Windows, Node 24)', url: 'https://github.com/BirchDesignLab/centimanus/actions/runs/53022330094/job/164180854546' },
    ],
  })
})

test("each of GitHub's words", () => {
  for (const w of ['SUCCESS', 'NEUTRAL', 'SKIPPED']) assert.equal(checksOf([check('a', w)]).is, 'passed', w)
  for (const w of ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']) assert.equal(checksOf([check('a', w)]).is, 'failed', w)
  for (const w of ['QUEUED', 'IN_PROGRESS', 'WAITING', 'PENDING', 'REQUESTED']) assert.equal(checksOf([check('a', '', { status: w })]).is, 'running', w)
  for (const [w, is] of [['SUCCESS', 'passed'], ['FAILURE', 'failed'], ['ERROR', 'failed'], ['PENDING', 'running'], ['EXPECTED', 'running']] as const) assert.equal(checksOf([old('ci/old', w)]).is, is, w)
  assert.deepEqual(checksOf([old('ci/old', 'ERROR')]), { is: 'failed', running: false, failed: [{ name: 'ci/old', url: 'https://ci.example.test/1' }] })
})

test('one that failed makes it failed while others still run, and that they run is kept', () => {
  assert.deepEqual(checksOf([check('a', 'FAILURE'), check('b', '', { status: 'QUEUED' }), check('c', 'WHAT')]), { is: 'failed', running: true, failed: [{ name: 'a', url: JOB(1) }] })
})

test('a word nobody knows is not known, never passed; so are a check with no name and a full page of them', () => {
  for (const list of [[check('a', 'SUCCESS'), check('b', 'GLORIOUS')], [check('b', 'constructor')], [check('b', '')], [check('b', '', { status: 'DREAMING' })]]) {
    const got = checksOf(list)
    assert.match(got.is === 'not known' ? got.why : got.is, /of b, is not a word this reader knows/)
  }
  for (const v of [{}, null, 'x', 4]) assert.equal(checksOf([check('a', 'SUCCESS'), v]).is, 'not known')
  const many = Array.from({ length: CHECKS_MOST }, (_, i) => check(`c${i}`, 'SUCCESS'))
  assert.equal(checksOf(many).is, 'not known')
  assert.equal(checksOf(many.slice(1)).is, 'passed')
})

test('none is said only where gh says that there are none', () => {
  assert.deepEqual(checksOf(null), { is: 'none' })
  assert.deepEqual(checksOf([]), { is: 'none' })
  for (const v of [undefined, {}, 'none', 0]) assert.equal(checksOf(v).is, 'not known')
})

test('a check that ran more than once counts by its newest, in whatever order they come', () => {
  const first = check('a', 'FAILURE')
  const second = check('a', 'SUCCESS', { startedAt: '2026-12-31T11:00:00Z' })
  const queued = check('a', '', { status: 'QUEUED', startedAt: '0001-01-01T00:00:00Z' })
  const sameMoment = check('a', 'SUCCESS', { detailsUrl: JOB(2) })
  for (const [list, is] of [[[first, second], 'passed'], [[first, queued], 'running'], [[first, sameMoment], 'passed']] as const) {
    assert.equal(checksOf(list).is, is)
    assert.equal(checksOf([...list].reverse()).is, is)
  }
  // The same name in another workflow is another check.
  assert.equal(checksOf([first, { ...second, workflowName: 'Nightly' }]).is, 'failed')
})

test('conflicts are said, and what GitHub is still working out is not known', () => {
  const of = (mergeable: unknown) => standingOf({ number: 1, mergeable, statusCheckRollup: null })?.standing.conflicts
  assert.deepEqual(['CONFLICTING', 'MERGEABLE', 'UNKNOWN', undefined, 'x'].map(of), ['yes', 'no', 'not known', 'not known', 'not known'])
})

test('what is said, and what is red', () => {
  const s = (checks: Checks, conflicts: Standing['conflicts'] = 'no'): Standing => ({ head: null, checks, conflicts })
  const failed: Checks = { is: 'failed', running: true, failed: [{ name: 'a', url: '' }, { name: 'b', url: '' }] }
  const all = [undefined, s({ is: 'passed' }), s({ is: 'running' }), s({ is: 'none' }), s({ is: 'not known', why: 'w' }, 'not known'), s({ is: 'passed' }, 'not known'), s(failed, 'yes'), s({ is: 'passed' }, 'yes')]
  assert.deepEqual(all.map((x) => [isRed(x), standingText(x, 'main')]), [
    [false, ''],
    [false, ''],
    [false, '; its checks still run'],
    [false, '; it has no checks'],
    [false, '; whether its checks passed is not known: w'],
    [false, '; whether it has conflicts is not known'],
    [true, '; its checks failed: a, b, and others still run; it has conflicts with main'],
    [true, '; it has conflicts with main'],
  ])
})

test("a run's id and a job's are digits, out of an address of the pull request's own repository", () => {
  const pull = 'https://github.com/BirchDesignLab/centimanus/pull/12'
  const runs = 'https://github.com/BirchDesignLab/centimanus/actions/runs'
  assert.deepEqual(actionsOf(`${runs}/53/job/16`, pull), { run: '53', job: '16' })
  assert.deepEqual(actionsOf(`${runs}/53/attempts/2/job/16?pr=12`, pull), { run: '53', job: '16' })
  assert.deepEqual(actionsOf(`${runs}/53`, pull), { run: '53', job: null })
  const others = ['https://github.com/other/centimanus/actions/runs/53', 'https://github.com/BirchDesignLab/centimanus-two/actions/runs/53', `http${runs.slice(5)}/53`]
  for (const bad of ['', `${runs}/53;rm`, `${runs}/53/job/16$(x)`, `${runs}/5x`, `${runs}/53\n`, `x${runs}/53`, ...others]) assert.equal(actionsOf(bad, pull), null, bad)
  assert.equal(actionsOf(`${runs}/53`, 'https://github.com/BirchDesignLab/centimanus'), null)
  assert.equal(actionsOf('/actions/runs/53', 'x'), null)
  assert.equal(repositoryOf(pull), 'BirchDesignLab/centimanus')
  assert.equal(repositoryOf('https://git.example.test/o/r/pull/1'), 'git.example.test/o/r')
  assert.equal(repositoryOf('https://github.com/o/r r/pull/1'), null)
})

// ---------- the call ----------

const asked = (out: string | null): { run: Runner; calls: string[][] } => {
  const calls: string[][] = []
  return { calls, run: (args) => (calls.push(args), out === null ? { ok: false, why: 'gh exited 1: boom' } : { ok: true, out }) }
}

test('one call for all of them, and none where there is none to ask for', () => {
  const none = asked('[]')
  assert.equal(standings('r', 'main', [], none.run).size, 0)
  assert.deepEqual(none.calls, [])
  const r = asked(JSON.stringify([PASSED, RUNNING]))
  const got = standings('r', 'main', [196, 197], r.run)
  assert.deepEqual(r.calls, [['pr', 'list', '--state', 'open', '--base', 'main', '--limit', '100', '--json', 'number,headRefOid,mergeable,statusCheckRollup']])
  assert.deepEqual([...got].map(([n, s]) => [n, s.checks.is]), [[196, 'passed'], [197, 'running']])
})

test('what cannot be read is not known for each that was asked for, never a throw and never none', () => {
  const thrown: Runner = () => {
    throw new Error('no gh')
  }
  for (const run of [asked(null).run, asked('').run, asked('no json').run, asked('{}').run, asked('[]').run, asked('[{"number":"x"},null]').run, thrown]) {
    const got = standings('r', 'main', [5, 6], run)
    assert.deepEqual([...got.keys()], [5, 6])
    for (const s of got.values()) assert.deepEqual([s.head, s.checks.is, s.conflicts], [null, 'not known', 'not known'])
  }
  assert.equal(standingText(standings('r', 'main', [5], asked(null).run).get(5), 'main'), '; whether its checks passed is not known: gh exited 1: boom')
})

// Checks of a hundred pull requests, and a failed job's log, are more than the megabyte node keeps by itself.
test('a long answer of gh is read whole', () => {
  const dir = tmp('conductor-gh')
  const exe = path.join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh')
  try {
    fs.linkSync(process.execPath, exe)
  } catch {
    fs.copyFileSync(process.execPath, exe)
  }
  const was = process.env.PATH
  process.env.PATH = `${dir}${path.delimiter}${was}`
  try {
    const got = ghRunner(['-e', 'process.stdout.write("x".repeat(3e6))'], dir)
    assert.equal(got.ok ? got.out.length : got.why, 3e6)
  } finally {
    process.env.PATH = was
  }
})
