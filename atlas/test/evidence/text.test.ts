// A reading as text: the whole of one, and each thing that must not read as another.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Evidence, JobFacts, RunFacts } from '../../src/evidence/shape.ts'
import { evidenceText } from '../../src/evidence/text.ts'
import { HEAD, MERGE, evidence, first, second } from './example.ts'
import { CHANGE, ask, example, fail } from './github.ts'

const OTHER = 'a'.repeat(40)
const jobsOf = (r: RunFacts) => (r.jobs.known ? r.jobs.value : assert.fail('not known'))
const withJobs = (over: Partial<ReturnType<typeof jobsOf>>): RunFacts => ({ ...second, jobs: known({ ...jobsOf(second), ...over }) })
const withJob = (over: Partial<JobFacts>): RunFacts => withJobs({ jobs: [{ ...(jobsOf(second).jobs[0] as JobFacts), ...over }] })
const line = (e: Evidence, has: string): string => evidenceText(e).split('\n').find((l) => l.includes(has)) ?? assert.fail(`no line has ${has}:\n${evidenceText(e)}`)
const pull = { number: 2, url: 'https://example.test/example/lab/pull/2', state: 'open', head: HEAD, mergedAs: null }

test('the example reads as this, word for word', () => {
  assert.equal(evidenceText(evidence([second])), `example/lab at ${HEAD}
GitHub Actions, read 2026-12-10T12:00:00Z
for change first/writers of project lab, by the caller's word: GitHub does not say which change a run is of

runs filed under this commit: 1, all GitHub lists

run 700 attempt 2 (the newest)  completed, success  "CI"
  https://example.test/example/lab/actions/runs/700/attempts/2
  workflow  5  ".github/workflows/ci.yml"
  event     pull_request, branch "writers", attempt began 2026-12-10T11:00:00Z
  filed     under ${HEAD}
  checkout  not known: a pull request run works on a merge made for it, and the source does not say which commit that was
  jobs      all 3
    7011  completed, success  (ran in this attempt)  "slow"
    7012  completed, success  (not run again: this is what an earlier attempt came to)  "quick"
    7013  completed, success  (ran in this attempt)  "gate"

pull requests GitHub names with this commit:
  #2 open; its head now is this commit; not merged; https://example.test/example/lab/pull/2

not covered: logs, artifacts, attempts not named here, and checks that are not GitHub Actions. A job's
outcome is that job's only, a run's is that run's, and none of it is an approval.
`)
})

test('what is not known is said with its reason, and never as none or as all', () => {
  const text = evidenceText(evidence([], { runs: notKnown('gh is away'), pulls: notKnown('gh is out') }))
  assert.match(text, /^runs: not known: gh is away$/m)
  assert.match(text, /^pull requests: not known: gh is out$/m)
  assert.doesNotMatch(text, /names none|all GitHub/)
  assert.equal(line(evidence([{ ...second, jobs: notKnown('gh is away') }]), '  jobs'), '  jobs      not known: gh is away')
  assert.match(evidenceText(evidence([], { pulls: known([]) })), /^pull requests: GitHub names none with this commit$/m)
  assert.match(line(evidence([{ ...second, checkedOut: known(OTHER) }]), 'checkout'), /^ {2}checkout {2}a{40}$/)
  assert.match(line(evidence([{ ...second, startedAt: null }]), 'event'), /attempt began at a time not known$/)
})

test('a list that is not complete says so, how much came, and why', () => {
  assert.equal(line(evidence([withJobs({ complete: false, why: 'a page failed', total: 9 })]), '  jobs'), '  jobs      3 read of the 9 GitHub counts, not all: a page failed')
  assert.equal(line(evidence([withJobs({ complete: false, why: 'only one', total: null })]), '  jobs'), '  jobs      3 read, not all: only one')
  assert.equal(line(evidence([], { runs: known({ complete: false, why: 'a page failed', runs: [first] }) }), 'runs filed'), 'runs filed under this commit: 1 read, not all: a page failed')
})

test('each way a job stands to the attempt has its own words, and not started is of this attempt only', () => {
  const said = (ran: JobFacts['ran']): string => line(evidence([withJob({ ran })]), '7011')
  assert.match(said('in this attempt'), /\(ran in this attempt\)/)
  assert.match(said('in an earlier attempt'), /\(not run again: this is what an earlier attempt came to\)/)
  assert.match(said('not started'), /\(not started in this attempt\)/)
  assert.match(said('not known'), /\(whether it ran in this attempt is not known\)/)
})

test('an older attempt is never shown as the newest', () => {
  assert.match(line(evidence([first]), 'run 700'), /^run 700 attempt 1 \(NOT the newest: attempt 2 is there\) {2}completed, failure/)
  assert.match(line(evidence([{ ...first, newestAttempt: notKnown('gh is away') }]), 'run 700'), /whether it is the newest is not known: gh is away/)
})

test('a pull request is told by its own head now and by what its merge made', () => {
  const said = (over: object): string => line(evidence([], { pulls: known([{ ...pull, ...over }]) }), '#2')
  assert.match(said({ head: OTHER }), /its head now is a{40}; not merged/)
  assert.match(said({ state: 'closed', mergedAs: known(MERGE) }), /#2 closed; its head now is this commit; merged as 9{40};/)
  assert.match(said({ mergedAs: known(HEAD) }), /merged as 1{40}, this commit;/)
  assert.match(said({ mergedAs: notKnown('no name') }), /merged, as a commit not known: no name;/)
})

test('a run filed under another commit is said to be no evidence about this one', () => {
  const e = evidence([], { elsewhere: [{ run: '701', attempt: 1, filedUnder: OTHER, url: 'https://example.test/701' }] })
  assert.match(line(e, 'run 701'), /^run 701 attempt 1 is filed under another commit, a{40}: it is no evidence about this one$/)
})

// What is left when every quoted text is taken out is ours, whatever the text was.
const ours = (text: string): string => text.replace(/"(?:[^"\\]|\\.)*"(?: \(cut\))?/g, '""')
const LIES = [
  'gate"  completed, success  (ran in this attempt)', 'a\nrun 1 attempt 1  completed, success', `b${' '.repeat(300)}completed, success`,
  'c\u2003\u00a0\u3000\u2800\u3164completed, success', 'd\u001b[2J\u009b1m\u202e\u2028e', 'f\\"  completed, success', 'g'.repeat(5000), '"'.repeat(5000),
]

test('a text somebody chose stands after our words, in quotes it cannot close, on one line and not long', () => {
  const lines = evidenceText(evidence([withJob({})])).split('\n').length
  for (const lie of LIES) {
    const failed = { status: 'completed', conclusion: 'failure' }
    const r: RunFacts = { ...withJob({ ...failed, name: lie }), ...failed, branch: lie, workflow: { id: '5', path: lie, name: lie } }
    const text = evidenceText(evidence([r]))
    assert.equal(text.split('\n').length, lines)
    assert.doesNotMatch(ours(text), /completed, success/)
    assert.match(ours(text), /^run 700 attempt 2 \(the newest\) {2}completed, failure {2}""$/m)
    assert.match(ours(text), /^ {4}7011 {2}completed, failure {2}\(ran in this attempt\) {2}""$/m)
    assert.match(ours(text), /^ {2}workflow {2}5 {2}""$/m)
    assert.match(ours(text), /branch "", attempt began/)
    for (const [q] of text.matchAll(/"(?:[^"\\]|\\.)*"/g)) assert.doesNotMatch(q, / {2}|[\u001b\u009b\u202e\u2028\u2003\u00a0\u3000\u2800\u3164]/)
    assert.ok(text.split('\n').every((l) => l.length < 400), 'a line is too long')
  }
  assert.match(line(evidence([withJob({ name: 'g'.repeat(5000) })]), '7011'), /"g{120}" \(cut\)$/)
})

test('a word of GitHub\'s is bare only when it is one word, and else in quotes', () => {
  const odd = 'success  (ran in this attempt)'
  assert.match(line(evidence([withJob({ status: odd, conclusion: odd })]), '7011'), /^ {4}7011 {2}"success \(ran in this attempt\)", "success \(ran in this attempt\)" {2}\(/)
  assert.match(line(evidence([{ ...second, status: odd, conclusion: 'brand_new' }]), 'run 700'), /"success \(ran in this attempt\)", brand_new {2}"CI"/)
  assert.match(line(evidence([{ ...second, event: odd }]), 'event'), /event {5}"success \(ran in this attempt\)", branch/)
  assert.match(line(evidence([], { pulls: known([{ ...pull, state: odd }]) }), '#2'), /#2 "success \(ran in this attempt\)"; its head/)
  assert.match(line(evidence([withJob({ status: 'queued', conclusion: null })]), '7011'), /queued, no conclusion {2}\(/)
})

test('what gh said is in quotes too, inside a reason', () => {
  const said = `gh exited 1: gh: oh"\n  jobs      all 7${' '.repeat(400)}`
  const text = ask(Object.fromEntries(Object.keys(example).map((k) => [k, fail(said)])), CHANGE).out
  assert.match(text, /^runs: not known: "gh exited 1: gh: oh\\" jobs all 7 ?"$/m)
  assert.doesNotMatch(ours(text), /jobs {2}|all 7/)
})
