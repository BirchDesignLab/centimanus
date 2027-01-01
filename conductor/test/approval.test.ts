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

// A run's id has the time it was made in it.
const idAt = (ms: number): string => `en_${ms.toString(36).padStart(8, '0')}aaaaaaaa`
const [SHA, OTHER] = ['1'.repeat(40), '2'.repeat(40)] as [string, string]
const APPROVES = { verdict: 'approve', reviewedSha: SHA, artifactPath: null, artifactWritten: false, findings: [], residual: [] }
const COMPLETE = { what: 'complete', questions: 0, escalated: 0, parked: 0, head: SHA, residual: 0, residualBlocking: 0 }

// One review that returned: what its journal says of it, its kept result (a text is written as it is) and its args.
function reviewed(o: { outcome?: object; result?: unknown; args?: object; launch?: object; repo?: string; at?: number; follows?: string } = {}) {
  const ID = idAt(o.at ?? Date.now())
  const root = tmp('conductor-approval')
  const [data, dir, repo] = [path.join(root, 'data'), path.join(root, 'run'), o.repo ?? path.join(root, 'app')]
  for (const d of [path.join(data, 'engine-runs'), dir]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(data, 'engine-runs', `${ID}.json`), JSON.stringify({ runId: ID, runDir: dir, repo }))
  const lines = [{ type: 'run_start', runId: ID, script: 'branch-review.js', cwd: repo, cap: 8, pid: 1, ...(o.launch ? { launch: o.launch } : {}), ...(o.follows ? { follows: o.follows } : {}) }, { type: 'preflight_ok' }, { type: 'run_end', how: 'returned', next: 'nothing', outcome: o.outcome ?? COMPLETE }]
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
  // Origin's main set to another commit there, and that seen here by a fetch.
  const setBack = (to: string): void => {
    at(path.join(root, 'origin.git'))('update-ref', 'refs/heads/main', to)
    git('fetch', '-q', 'origin')
  }
  return { repo: path.join(root, 'mine'), git, main, setBack, commit: (file: string) => made('mine', file), tip: () => git('rev-parse', 'HEAD') }
}

test('whether a review read the whole branch or a part of it: never whole where the engine says a part, and not known where the files of git do not show it', () => {
  const r = repository()
  // The first move of origin's main that is in a log here: a clone writes none.
  const fork = r.main('before.txt')
  r.git('reset', '-q', '--hard', 'origin/main')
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
  const none = coverOf(path.join(r.repo, 'nowhere'), 'site/a', 'main', { sha: SHA, base: fork, sliced: false, held: false, began: null })
  assert.match(none.known ? '' : none.why, unknown)
})

// The branch has origin's main as it was a moment ago, and a commit over it. `look`: what is said here of a review from
// `base` on that the engine held to the whole branch as it began, and what the engine says of it now.
function held() {
  const r = repository()
  const [first, later] = [r.main('a.txt'), r.main('b.txt')]
  for (const to of [first, later]) r.git('merge', '-q', '--ff-only', to)
  const head = r.commit('one.txt')
  const at = Date.now()
  const look = (o: { base?: string; slices?: unknown; at?: number; follows?: string } = {}): { here: string; engine: string | null } => {
    const args = { base: o.base ?? later, head, ...(o.slices ? { slices: o.slices } : {}) }
    const { run } = reviewed({ repo: r.repo, result: { ...APPROVES, reviewedSha: head }, outcome: { ...COMPLETE, head }, args, launch: { goesOn: true }, at: o.at ?? at, ...(o.follows ? { follows: o.follows } : {}) })
    const got = coverOf(r.repo, 'site/a', 'main', run.approval ?? assert.fail())
    return { here: got.known ? got.value : got.why, engine: partOf(r.repo, 'main', args, head) }
  }
  // A second later by the clock of git's logs, which has no less.
  const wait = (): Promise<unknown> => new Promise((go) => setTimeout(go, at - (at % 1000) + 1050 - Date.now()))
  return { ...r, look, wait, first, later, log: path.join(r.repo, '.git', 'logs', 'refs', 'remotes', 'origin', 'main') }
}
const SINCE = /^whether it read all that a pull request into main would hold is not known: .*since the review began/

test("that the engine held a review to the whole branch counts only while origin's branch has only been added to since: set back, it is not known, as the engine then refuses the push", async () => {
  const r = held()
  assert.deepEqual(r.look(), { here: 'whole', engine: null })
  await r.wait()
  r.main('c.txt')
  assert.deepEqual(r.look(), { here: 'whole', engine: null }, 'main went on')
  const sliced = { slices: [{ files: ['one.txt'] }] }
  assert.deepEqual(r.look(sliced), { here: 'whole', engine: null })
  // Set back to before the commit that the review reads from: it did not read all of what would go out.
  r.setBack(r.first)
  const back = r.look()
  assert.match(back.engine ?? '', /^the review reads from \w{12} on, and the branch parts from main at \w{12}/)
  assert.match(back.here, SINCE)
  // It counts no more once main is there again: what came between is not looked through.
  r.setBack(r.later)
  assert.match(r.look(sliced).here, SINCE)
  assert.equal(r.look().here, 'whole', "by the commit alone, where main stands: no word of the engine's is needed")
  // What was before the review is no matter: the engine looked after it.
  await new Promise((go) => setTimeout(go, 1100))
  assert.equal(r.look({ ...sliced, at: Date.now() }).here, 'whole')
})

// A run that goes on from a review, by itself after a failed call too, keeps the args of the first one and is not held to them
// anew: what was before it may have come after they were made.
test('a review that went on from another began with that one: what was set back between the two is not seen by its own time, so it is not known', async () => {
  const r = held()
  await r.wait()
  r.setBack(r.first)
  await new Promise((go) => setTimeout(go, 1100))
  const retry = r.look({ at: Date.now(), follows: idAt(Date.now() - 2000) })
  assert.match(retry.engine ?? '', /^the review reads from \w{12} on, and the branch parts from main at \w{12}/)
  assert.match(retry.here, SINCE)
  // The commit alone still shows it, where both stood at it.
  r.setBack(r.later)
  assert.equal(r.look({ at: Date.now(), follows: idAt(Date.now() - 2000) }).here, 'whole')
})

test("with no log of origin's branch that goes back to before the review, with a move in it that does not say what it was, or with lines gone from it, it is not known", async () => {
  const r = held()
  const sliced = { slices: [{ files: ['one.txt'] }] }
  await r.wait()
  r.main('c.txt')
  const was = fs.readFileSync(r.log, 'utf8')
  const lines = was.trim().split('\n')
  const last = lines.at(-1) as string
  for (const [name, text] of [
    ['none', null], ['empty', ''],
    ['only from after it', `${last}\n`],
    ['a push, which git writes the same way when it is forced', was.replace(/fetch -q origin: fast-forward\n$/, 'update by push\n')],
    ['a gap', [...lines.slice(0, -1), last.replace(/^\w{40}/, OTHER)].join('\n') + '\n'],
    ['it ends before where main stands', `${lines.slice(0, -1).join('\n')}\n`],
  ] as const) {
    if (text === null) fs.rmSync(r.log)
    else fs.writeFileSync(r.log, text)
    assert.match(r.look(sliced).here, SINCE, name)
  }
  fs.writeFileSync(r.log, was)
  assert.equal(r.look(sliced).here, 'whole')
  // Another default branch of origin's than the one the engine held it to.
  r.git('update-ref', 'refs/remotes/origin/next', 'origin/main')
  r.git('remote', 'set-head', 'origin', 'next')
  r.git('remote', 'set-head', 'origin', 'main')
  assert.match(r.look(sliced).here, SINCE)
})
