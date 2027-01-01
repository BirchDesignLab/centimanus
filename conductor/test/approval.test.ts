// When a review's approval is enough to push by: its own kept result says so, of the very commit its journal names,
// and it read all of what the pull request would hold. Each is held to the engine, on the same runs and the same
// repositories: where the conductor says yes the engine's own rules (`approvedBy` and `partOf`) say yes too. The
// runs are made up in the form the engine writes; the repositories are made by the real git.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { readPrior } from '../../engine/src/continue.ts'
import { readResult } from '../../engine/src/reader.ts'
import { approvedBy, partOf } from '../../engine/src/review.ts'
import { tmp } from '../../records/test/helpers.ts'
import { approvedIn, runsFor } from '../src/runs.ts'
import type { Run } from '../src/runs.ts'
import { coverOf } from '../src/tip.ts'

const ID = 'en_aaaaaaaaaaaaaaaa'
const [SHA, OTHER] = ['1'.repeat(40), '2'.repeat(40)] as [string, string]
const APPROVES = { verdict: 'approve', reviewedSha: SHA, artifactPath: null, artifactWritten: false, findings: [], residual: [] }
const COMPLETE = { what: 'complete', questions: 0, escalated: 0, parked: 0, head: SHA, residual: 0, residualBlocking: 0 }

// One review that returned: what its journal says of it, its kept result (a text is written as it is) and its args.
function reviewed(o: { outcome?: object; result?: unknown; args?: object; launch?: object; repo?: string } = {}) {
  const root = tmp('conductor-approval')
  const [data, dir, repo] = [path.join(root, 'data'), path.join(root, 'run'), o.repo ?? path.join(root, 'app')]
  for (const d of [path.join(data, 'engine-runs'), dir]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(data, 'engine-runs', `${ID}.json`), JSON.stringify({ runId: ID, runDir: dir, repo }))
  const lines = [{ type: 'run_start', runId: ID, script: 'branch-review.js', cwd: repo, cap: 8, pid: 1, ...(o.launch ? { launch: o.launch } : {}) }, { type: 'preflight_ok' }, { type: 'run_end', how: 'returned', next: 'nothing', outcome: o.outcome ?? COMPLETE }]
  fs.writeFileSync(path.join(dir, 'journal.jsonl'), lines.map((l, i) => `${JSON.stringify({ seq: i + 1, ...l })}\n`).join(''))
  if (o.result !== undefined) fs.writeFileSync(path.join(dir, 'result.json'), typeof o.result === 'string' ? o.result : JSON.stringify(o.result))
  fs.writeFileSync(path.join(dir, 'args.json'), JSON.stringify(o.args ?? { head: SHA }))
  const runs = runsFor(repo, { data, isAlive: () => false })
  return { run: runs.known ? (runs.value[0] as Run) : assert.fail(runs.why), engine: approvedBy(readPrior(data, ID)) }
}

const minor = { id: 'F1', severity: 'minor' }
const RESULTS: [string, unknown][] = [
  ['it approves', APPROVES],
  ['in capitals', { ...APPROVES, reviewedSha: 'AB'.repeat(20) }],
  ['with minors left', { ...APPROVES, findings: [minor], residual: [minor] }],
  ['after its fix pass', { ...APPROVES, findings: [{ id: 'F1', severity: 'critical' }], fixCommits: [] }],
  ['with its artifact', { ...APPROVES, artifactPath: 'docs/r.md', artifactWritten: true }],
  ['with empty lists of a stop', { ...APPROVES, escalated: [], questions: [] }],
  ['it wants fixes', { ...APPROVES, verdict: 'fixes', residual: [{ id: 'F1', severity: 'critical' }] }],
  ['a critical one left', { ...APPROVES, residual: [{ id: 'F1', severity: 'critical' }] }],
  ['one with no severity left', { ...APPROVES, residual: [{ id: 'F1' }] }],
  ['a critical one found and no fix pass', { ...APPROVES, findings: [{ id: 'F1', severity: 'important' }] }],
  ['its artifact was not written', { ...APPROVES, artifactPath: 'docs/r.md' }],
  ['an artifact with no name', { ...APPROVES, artifactWritten: true }],
  ['a stray artifact', { ...APPROVES, strayArtifact: 'docs/r.md' }],
  ['it stopped', { ...APPROVES, stopped: 'reviewer' }],
  ['a stop with no name', { ...APPROVES, stopped: null }],
  ['a question beside it', { ...APPROVES, questions: ['which?'] }],
  ['a problem beside it', { ...APPROVES, problem: 'x' }],
  ['a stop point beside it', { ...APPROVES, stopPoint: 'x' }],
  ['fix commits that are no list', { ...APPROVES, fixCommits: 1 }],
  ...['reviewedSha', 'artifactPath', 'artifactWritten', 'findings', 'residual', 'verdict'].map((k): [string, unknown] => [`no ${k}`, { ...APPROVES, [k]: undefined }]),
  ['a short commit', { ...APPROVES, reviewedSha: 'abc' }],
  ['a path of blanks', { ...APPROVES, artifactPath: ' ', artifactWritten: true }],
]
const plain = (r: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(r)) as Record<string, unknown>

test('what a kept result approves is what the engine reads in it, for each way a result can be', () => {
  for (const [name, r] of RESULTS) {
    const its = readResult('branch-review', plain(r))?.outcome
    assert.equal(approvedIn(plain(r)), its?.what === 'complete' ? String(its.head).toLowerCase() : null, name)
  }
  assert.equal(RESULTS.filter(([, r]) => approvedIn(plain(r)) !== null).length, 6, 'the first six')
})

test('a review that its journal calls complete approves only by its kept result: another one leaves it not known, and with none there is no approval to push by', () => {
  const ok = reviewed({ result: APPROVES })
  assert.deepEqual([ok.run.what, ok.run.approval?.sha, ok.engine], [{ known: true, value: 'complete' }, SHA, { sha: SHA }])
  const gone = reviewed()
  assert.deepEqual([gone.run.what, gone.run.approval?.sha], [{ known: true, value: 'complete' }, null], "the journal's word stands, as the engine has it")
  assert.ok('not' in gone.engine)
  for (const [name, result] of [...RESULTS.slice(6), ['of another commit', { ...APPROVES, reviewedSha: OTHER }], ['a text', '"it is fine"'], ['torn', '{"verdict":'], ['no object', [1]]] as [string, unknown][]) {
    const { run, engine } = reviewed({ result })
    assert.ok('not' in engine, name)
    assert.match(run.what.known ? 'known' : run.what.why, /its kept result does not say the same/, name)
    assert.equal(run.approval, undefined, name)
  }
  assert.equal(reviewed({ result: APPROVES, outcome: { ...COMPLETE, head: 'abc' } }).run.approval, undefined)
})

// ---------- of what ----------

// A checkout of ours and one of somebody else, of one origin.
function repository() {
  const root = tmp('conductor-cover')
  const at = (cwd: string) => (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const made = (name: string, file: string): string => (fs.writeFileSync(path.join(root, name, file), `${file}\n`), at(path.join(root, name))('add', '-A'), at(path.join(root, name))('commit', '-qm', file), at(path.join(root, name))('rev-parse', 'HEAD'))
  at(root)('init', '-q', '-b', 'main', 'first')
  made('first', 'first.txt')
  at(root)('clone', '-q', '--bare', 'first', 'origin.git')
  for (const name of ['theirs', 'mine']) at(root)('clone', '-q', 'origin.git', name)
  const git = at(path.join(root, 'mine'))
  git('checkout', '-q', '-b', 'site/a', 'origin/main')
  // A commit of theirs on main, here by a fetch.
  const main = (file: string): string => {
    const sha = made('theirs', file)
    at(path.join(root, 'theirs'))('push', '-q', 'origin', 'main')
    git('fetch', '-q', 'origin')
    return sha
  }
  return { repo: path.join(root, 'mine'), git, main, commit: (file: string) => made('mine', file), tip: () => git('rev-parse', 'HEAD') }
}

test('whether a review read the whole branch or a part of it: never whole where the engine says a part, and not known where the files of git do not show it', () => {
  const r = repository()
  const fork = r.tip()
  const first = r.commit('one.txt')
  const second = r.commit('two.txt')
  const as = (a: { base: unknown; slices?: unknown }, held = false, into = 'main'): string => {
    const head = r.tip()
    const { run } = reviewed({ repo: r.repo, result: { ...APPROVES, reviewedSha: head }, outcome: { ...COMPLETE, head }, args: { ...a, head }, launch: held ? { goesOn: true } : {} })
    const got = coverOf(r.repo, 'site/a', into, run.approval ?? assert.fail())
    const part = partOf(r.repo, 'main', { ...a, head }, head)
    if (got.known && into === 'main') assert.equal(got.value, part === null ? 'whole' : 'part', `the engine: ${part}`)
    return got.known ? got.value : got.why
  }
  const unknown = /^whether it read all that a pull request into \S+ would hold is not known/
  assert.equal(as({ base: fork }), 'whole', 'from where the branch was made')
  assert.equal(as({ base: fork }, true), 'whole')
  assert.equal(as({ base: fork, slices: [{ files: ['one.txt', 'two.txt'] }] }, true), 'whole', 'the engine looked at the slices before it started that one')
  assert.equal(as({ base: first }), 'part', 'the last commit alone')
  assert.equal(as({ base: second }), 'part', 'nothing at all')
  assert.match(as({ base: fork, slices: [] }), unknown, 'slices are not looked through here')
  for (const base of [undefined, 7, '', fork.slice(0, 9), OTHER]) assert.match(as({ base }), unknown, String(base))
  // Another base than origin's default: what the engine held the review to is of the default.
  assert.match(as({ base: fork }, true, 'develop'), unknown)
  r.git('update-ref', 'refs/remotes/origin/develop', fork)
  assert.equal(as({ base: fork }, true, 'develop'), 'whole')

  // Main went on, and was merged in: the review after that reads from there.
  const later = r.main('theirs.txt')
  assert.match(as({ base: later }), unknown, 'not in the branch yet')
  assert.equal(as({ base: fork }), 'whole', 'main moved on, and it still reads from where the two part')
  r.git('merge', '-q', '--no-edit', 'origin/main')
  assert.equal(as({ base: later }, true), 'whole')
  assert.match(as({ base: later }), unknown)
  assert.equal(as({ base: fork }), 'whole')
  // What was rewritten is no word on what the branch holds now.
  const old = r.commit('three.txt')
  r.git('commit', '-q', '--amend', '-m', 'reworded')
  assert.match(as({ base: old }), unknown)
  r.git('rebase', '-q', 'origin/main')
  assert.match(as({ base: first }), unknown)
  assert.match(as({ base: fork }), unknown)
  // No log of it, and no such repository.
  fs.rmSync(path.join(r.repo, '.git', 'logs'), { recursive: true })
  assert.match(as({ base: fork }), unknown)
  const none = coverOf(path.join(r.repo, 'nowhere'), 'site/a', 'main', { sha: SHA, base: fork, sliced: false, held: false })
  assert.match(none.known ? '' : none.why, unknown)
})
