// The command line of `atlas evidence`, its recordings and its text.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { tmp } from '../../../records/test/helpers.ts'
import type { Evidence } from '../../src/evidence/shape.ts'
import { AT, HEAD, asked } from './example.ts'
import { CHANGE, PULLS, RUNS, ask, example, jobRow, jobs, jobsPath, merged, read, runRow, runs } from './github.ts'
import type { Answers } from './github.ts'

const without = (flag: string): string[] => CHANGE.filter((_, i) => i !== CHANGE.indexOf(flag) && i !== CHANGE.indexOf(flag) + 1)
const swap = (flag: string, to: string): string[] => CHANGE.map((a, i) => (CHANGE[i - 1] === flag ? to : a))

test('a command line that is not exact is refused with exit code 2, and GitHub is not asked', () => {
  const cases: [string[], RegExp][] = [
    [[], /usage:/],
    [[...CHANGE, 'more'], /usage:/],
    ...['lab', 'example/lab/x', '../lab', 'example/..', 'example/.', 'example/', '/lab', 'exa mple/lab', 'example/lab?x=1', 'example/lab#', '{owner}/{repo}', 'https://example.test/a/b'].map((r): [string[], RegExp] => [[r, ...CHANGE.slice(1)], /not a repository|usage:/]),
    ...['--project', '--change', '--revision'].map((f): [string[], RegExp] => [without(f), new RegExp(`${f} is needed`)]),
    ...[HEAD.slice(0, 7), 'main', 'A'.repeat(40), `${HEAD}1`, ''].map((r): [string[], RegExp] => [swap('--revision', r), /not the full id of a commit/]),
    [swap('--project', '..'), /not a project id/],
    [swap('--change', ''), /not a change id/],
    ...['0', '-1', '1.5', '1e3', '007', 'x', '7/attempts/1', '9999999999999999', '99999999999999999'].flatMap((n): [string[], RegExp][] => [[[...CHANGE, `--run=${n}`], /--run takes a number/], [[...CHANGE, '--run=700', `--attempt=${n}`], /--attempt takes a number/], [[...CHANGE, '--run=700', `--job=${n}`], /--job takes a number/]]),
    [[...CHANGE, '--attempt', '1'], /give --run too/],
    [[...CHANGE, '--job', '1'], /give --run too/],
    [[...CHANGE, '--revision', HEAD], /--revision was given twice/],
    [[...CHANGE, '--method', 'POST'], /--method/],
    [[...CHANGE, '--run'], /--run/],
  ]
  for (const [args, said] of cases) {
    const got = ask(example, args)
    assert.equal(got.code, 2, args.join(' '))
    assert.match(got.err, said, args.join(' '))
    assert.equal(got.out, '')
    assert.deepEqual(got.calls, [])
  }
})

test('help says how it is used', () => {
  const got = ask(example, ['--help'])
  assert.deepEqual([got.code, got.calls], [0, []])
  assert.match(got.out, /--revision <full sha>/)
})

test('atlas work has no way to the evidence reader', () => {
  const src = path.resolve(import.meta.dirname, '..', '..', 'src', 'work')
  for (const f of fs.readdirSync(src)) assert.doesNotMatch(fs.readFileSync(path.join(src, f), 'utf8'), /from '[^']*evidence/, f)
})

// ---------- recordings ----------

const BEGUN = '2026-12-09T08:00:00Z'
const answersOf = (a: Answers) => Object.fromEntries(Object.entries(a).map(([k, body]) => [k, { ok: true, body }]))
function file(v: unknown): string {
  const f = path.join(tmp('atlas-evidence'), 'recording.json')
  fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v))
  return f
}
const recording = (answers: Record<string, unknown> = answersOf(example), over = {}) => ({ v: 1, source: 'github actions', begun: BEGUN, answers, ...over })

test('a recording is read as GitHub would be, says when it was begun, and gh is never started', () => {
  const got = ask({}, [...CHANGE, '--json', '--recorded', file(recording())])
  assert.deepEqual([got.code, got.calls], [0, []])
  const e = JSON.parse(got.out) as Evidence
  assert.deepEqual(e, { ...read(example), recorded: true, at: Date.parse(BEGUN) })
  const text = ask({}, [...CHANGE, '--recorded', file(recording())]).out
  assert.match(text, /NOT LIVE: read from a recording begun 2026-12-09T08:00:00Z/)
  assert.doesNotMatch(ask(example, CHANGE).out, /NOT LIVE/)
})

test('what a recording does not hold is not known, and a refusal it holds is read as one', () => {
  const { [jobsPath(700, 2)]: _, ...rest } = answersOf(example)
  const e = JSON.parse(ask({}, [...CHANGE, '--json', '--recorded', file(recording({ ...rest, [PULLS]: { ok: false, why: 'gh exited 1: gh: Not Found (HTTP 404)' } }))]).out)
  assert.match(e.runs.value.runs[0].jobs.why, /the recording holds no answer to repos\/example\/lab\/actions\/runs\/700\/attempts\/2\/jobs/)
  assert.match(e.pulls.why, /404.*proves neither/)
  const bare = JSON.parse(ask({}, [...CHANGE, '--json', '--recorded', file(recording({}))]).out)
  assert.deepEqual([bare.runs.known, bare.pulls.known], [false, false])
})

test('a file that is no recording is refused with exit code 2', () => {
  const cases: [unknown, RegExp][] = [
    ['{', /not JSON/],
    [[], /not a recording/],
    [recording({}, { v: 2 }), /not a recording/],
    [recording({}, { begun: '2026-12-09' }), /when it was begun/],
    [recording({}, { begun: undefined }), /when it was begun/],
    [recording({}, { begun: new Date(AT + 1).toISOString() }), /after now/],
    [recording({}, { answers: [] }), /holds no answers/],
    [recording({ x: { ok: true } }), /neither a body nor a reason/],
    [recording({ x: { ok: false } }), /neither a body nor a reason/],
  ]
  for (const [v, said] of cases) {
    const got = ask(example, [...CHANGE, '--recorded', file(v)])
    assert.deepEqual([got.code, got.out, got.calls], [2, '', []])
    assert.match(got.err, said)
  }
  assert.equal(ask(example, [...CHANGE, '--recorded', path.join(tmp('atlas-evidence'), 'none.json')]).code, 2)
  assert.equal(ask({}, [...CHANGE, '--recorded', file(`\uFEFF${JSON.stringify(recording())}`)]).code, 0)
})

// ---------- text ----------

test('the text says what is read, what is not all, what is not known and what is not covered', () => {
  const all = ask(example, CHANGE).out
  assert.match(all, /for change first\/writers of project lab, by the caller's word/)
  assert.match(all, /runs filed under this commit: 1, all GitHub lists/)
  assert.match(all, /run 700 attempt 2 \(the newest\) {2}"CI" {2}completed, success/)
  assert.match(all, /checkout {2}not known: a pull request run works by default on a merge/)
  assert.match(all, /jobs {6}all 3/)
  assert.match(all, /7012 {2}"quick" {2}completed, success {2}\(not run again: this is what an earlier attempt came to\)/)
  assert.match(all, /#2 open; its head now is this commit; not merged/)
  assert.match(all, /not covered: logs, artifacts/)
  const one = ask({ ...example, [PULLS]: [merged] }, [...CHANGE, '--run', '700', '--attempt', '1']).out
  assert.match(one, /1 read, not all: only run 700 was asked for/)
  assert.match(one, /NOT the newest: attempt 2 is there/)
  assert.match(one, /#2 closed; its head now is this commit; merged as 9{40}/)
  const away = ask({ ...example, [`repos/${asked.repo}/actions/runs/700`]: runRow({ head_sha: 'a'.repeat(40) }) }, [...CHANGE, '--run', '700']).out
  assert.match(away, /run 700 attempt 2 is filed under another commit, a{40}: it is no evidence about this one/)
  const short = ask({ ...example, [jobsPath(700, 2)]: { total_count: 9, jobs: [jobRow(1)] } }, CHANGE).out
  assert.match(short, /1 read of the 9 GitHub counts, not all: GitHub counts 9 and 1 came/)
})

test('a name somebody chose cannot start a line or speak to the terminal', () => {
  const name = 'a\nrun 1 attempt 1\u001b[2J\u009b1m\u202e\u2028z'
  const out = ask({ ...example, [RUNS]: runs(runRow({ head_branch: name })), [jobsPath(700, 2)]: jobs(jobRow(1, { name })) }, CHANGE).out
  assert.doesNotMatch(out, /[\u001b\u009b\u202e\u2028]|^run 1/m)
  assert.match(out, /"a run 1 attempt 1\[2J1m z"/)
})
