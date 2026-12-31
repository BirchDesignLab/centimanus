// The review of a wave's whole branch before its pull request: who reviews, on what, how the runs tell who
// built, which run approves, and the push of that commit and no other. Nothing here starts a seat; the runs
// themselves are in wavereview.test.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { JOURNAL_FILE } from '../src/journal.ts'
import { pushArgs } from '../src/outgoing.ts'
import { runsDir } from '../src/paths.ts'
import { REVIEW_CAP, approvedBy, builderTold, buildersOf, nothingAsked, ownWork, parseReview, partOf, placeOf, pushApproved, reviewArgs, reviewSeats, takeReview, whoReviews } from '../src/review.ts'
import type { Tree } from '../src/preflight.ts'
import type { Runs } from '../src/review.ts'
import { ruleFor } from '../src/runtime.ts'
import { KIT_SEATS, KIT_SEATS_CLAUDE_ONLY, KIT_SEATS_CODEX_BUILDS, KIT_SEATS_CODEX_ONLY } from '../src/seats/defaults.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import { FLAGS_ALONE, parseWave, whatNow } from '../src/wave.ts'
import { sh } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { R1, approved, lane, left, unwritten } from './review-shape.ts'

// ---------- what is asked for ----------
test('--review names a vendor or none, --review-cap a whole number of one or more; not named, neither is guessed', () => {
  const wave = (...more: string[]) => parseWave(['--plan', 'p.md', '--task', '1', '--repo', 'r', '--cap', '9', ...more], {}).review
  assert.deepEqual(wave(), nothingAsked())
  assert.deepEqual(wave('--review', 'claude', '--review-cap', '3'), { by: 'claude', cap: 3 })
  assert.deepEqual(wave('--review', 'none'), { by: 'none', cap: null })
  assert.throws(() => wave('--review', 'both'), /--review must be claude, codex or none, not "both"/)
  for (const bad of ['0', '-1', '1.5', '', 'x']) assert.throws(() => wave('--review-cap', bad), /--review-cap must be a whole number of 1 or more/, bad)
  assert.equal(takeReview(nothingAsked(), '--retries', () => ''), false)
})

test('the cap holds the seven calls one review can make, and one made again', () => {
  assert.equal(REVIEW_CAP, 8)
})

test('review takes its repo, plan and vendor, and none of the options that would name other seats or args', () => {
  const o = parseReview(['--repo', 'r', '--plan', 'p.md', '--on', 'codex', '--then', 'pr', '--cap', '8', '--wait', '--at-once', '2'], FLAGS_ALONE)
  assert.deepEqual([o.repo, o.plan, o.on, o.then, o.rest], [path.resolve('r'), path.resolve('p.md'), 'codex', 'pr', ['--cap', '8', '--wait', '--at-once', '2']])
  assert.throws(() => parseReview(['--repo', 'r'], FLAGS_ALONE), /usage: npm run engine -- review/)
  assert.throws(() => parseReview(['--repo', 'r', '--plan', 'p', '--on', 'none'], FLAGS_ALONE), /--on must be claude or codex/)
  for (const no of ['--cwd', '--args', '--seats', '--builds', '--fallback']) assert.throws(() => parseReview(['--repo', 'r', '--plan', 'p', no, 'x'], FLAGS_ALONE), new RegExp(`${no} is not taken`))
})

// ---------- who ----------
test('the vendor that did not build reviews, told from the seats and not from the name of --builds', () => {
  const who = (map: Parameters<typeof whoReviews>[0], named: Parameters<typeof whoReviews>[1] = null) => {
    const w = whoReviews(map, named)
    return 'problem' in w ? w.problem : [w.by, w.builder, w.why]
  }
  assert.deepEqual(who(KIT_SEATS), ['codex', 'claude', 'Codex reviews, since Claude builds here'])
  assert.deepEqual(who(KIT_SEATS_CLAUDE_ONLY), ['codex', 'claude', 'Codex reviews, since Claude builds here'])
  for (const map of [KIT_SEATS_CODEX_BUILDS, KIT_SEATS_CODEX_ONLY]) assert.deepEqual(who(map), ['claude', 'codex', 'Claude reviews, since Codex builds here'])
  // A map of the developer's own: the implementer's vendor does not review, also where the other one fixes.
  const both = { default: { seat: 'claude' }, rules: { implementer: { seat: 'codex', model: 'm' }, 'fixer*': { seat: 'claude' } } }
  assert.deepEqual(who(both), ['claude', 'codex', 'Claude reviews: both vendors build here, and Codex takes the implementer'])
  assert.deepEqual(who(KIT_SEATS, 'claude'), ['claude', 'claude', 'Claude reviews, as --review says, and builds here too, so the review is not independent'])
  assert.match(String(who({ default: { seat: 'robot' } })), /cannot be told from the seat map, whose implementer is "robot": say who reviews with --review claude\|codex, or --review none/)
  assert.deepEqual(who({ default: { seat: 'robot' } }, 'codex'), ['codex', 'claude', 'Codex reviews, as --review says'])
})

test("the reviewer's vendor takes the reviews, the builder's the fix, and the rest is Claude on the kit's own choice", () => {
  for (const [by, builder] of [['codex', 'claude'], ['claude', 'codex']] as const) {
    const map = reviewSeats(by, builder)
    for (const l of ['reviewer', 'reviewer-retry', 'reviewer-gate', 're-reviewer']) assert.deepEqual(ruleFor(map, l), VENDORS[by].models.review, l)
    for (const l of ['fixer', 'fixer-retry']) assert.deepEqual(ruleFor(map, l), VENDORS[builder].models.build, l)
    for (const l of ['ruler', 'progress', 'verify-head-review', 'verify-head-fix']) assert.deepEqual(ruleFor(map, l), { seat: 'claude' }, l)
  }
})

// ---------- on what ----------
const problem = (dir: string): string => (placeOf(dir) as { problem: string }).problem

test('a review is of the branch from where it parts with the one a pull request goes into', () => {
  const r = lane()
  assert.deepEqual(placeOf(r.dir), { branch: 'lane', onto: 'main', base: r.base })
  // origin's main went on since: the base is still the commit the two share.
  sh(r.dir, 'checkout', '-q', 'main')
  sh(r.dir, 'commit', '-q', '--allow-empty', '-m', 'theirs')
  sh(r.dir, 'push', '-q', 'origin', 'main')
  assert.match(problem(r.dir), /^main is checked out, which is the branch a pull request would go into/)
  sh(r.dir, 'checkout', '-q', 'lane')
  assert.equal((placeOf(r.dir) as { base: string }).base, r.base)
  sh(r.dir, 'checkout', '-q', '--detach')
  assert.match(problem(r.dir), /^no branch is checked out/)
})

test('slices read the whole branch only when each changed file is in one: a folder holds what is under it, and a renamed file is both its names', () => {
  const r = lane()
  const part = (...slices: string[][]) => partOf(r.dir, 'main', { base: r.base, head: 'HEAD', slices: slices.map((files) => ({ tier: 't', files })) })
  fs.mkdirSync(path.join(r.dir, 'src'))
  sh(r.dir, 'mv', 'README.md', 'src/read.md')
  sh(r.dir, 'commit', '-q', '-m', 'moved')
  assert.equal(part(['src'], ['README.md']), null)
  assert.match(part(['src']) ?? '', /1 file\(s\) .* the first README\.md/)
  assert.match(part([]) ?? '', /2 file\(s\)/)
  assert.equal(partOf(r.dir, 'main', { base: r.base, head: 'HEAD', slices: null }), null)
})

test("where origin's default branch is not known it is not guessed: the command that sets it is named", () => {
  const r = lane()
  sh(r.dir, 'remote', 'set-head', 'origin', '--delete')
  assert.match(problem(r.dir), /cannot be told.*git -C ".*" remote set-head origin --auto$/)
})

test("a review's args: its own folder beside the wave's, the wave's plan and profile, and no file of it in the repo", () => {
  const like = { trailer: 'T', budget: 'strict', tasks: [{ task: 1 }, { task: '2b' }], answers: { 1: [] }, profile: { verify: { all: 'x' }, review: { artifactDir: 'docs/reviews', fastPathMaxLines: 5 } } }
  const a = reviewArgs({ repo: 'R', plan: 'P', branch: 'lane', onto: 'main', base: 'b', head: R1, folder: path.join('sandbox', 'w1'), like })
  const work = path.join('sandbox', 'w1-review-11111111')
  assert.deepEqual(a, {
    trailer: 'T', budget: 'strict', base: 'b', head: R1, repoDir: 'R', branch: 'lane', workDir: work, scratchRoot: path.join(work, 'scratch'), runLabel: 'review-11111111', planPath: 'P',
    questions: ["The wave before this review ran task 1, 2b of the plan: is all they ask for in this range? What the plan's other tasks ask for is no missing work, and no finding."],
    profile: { verify: { all: 'x' }, review: { artifactDir: null, fastPathMaxLines: 5 } },
  })
  assert.deepEqual(reviewArgs({ repo: 'R', plan: 'P', branch: 'lane', onto: 'main', base: 'b', head: R1, folder: 'f' }).profile, { review: { artifactDir: null } })
})

// ---------- who built ----------
// A run as it leaves itself: its commits, and the calls it paid for as [label, seat].
function ran(r: Repo, id: string, from: string, to: string, calls: Array<[string, string]>): void {
  const runDir = path.join(r.data, 'runs', id)
  fs.mkdirSync(runDir, { recursive: true })
  fs.mkdirSync(runsDir(r.data), { recursive: true })
  fs.writeFileSync(path.join(runsDir(r.data), `${id}.json`), JSON.stringify({ runId: id, runDir, repo: r.dir }))
  const lines = [{ type: 'run_start', script: 'sdd-wave.js' }, ...calls.map(([label, seat]) => ({ type: 'agent_reserved', label, seat })), { type: 'files_added', from, to, files: [] }, { type: 'run_end', how: 'returned' }]
  fs.writeFileSync(path.join(runDir, JOURNAL_FILE), lines.map((l, i) => JSON.stringify({ seq: i + 1, t: 'T', ...l })).join('\n') + '\n')
}

test('who built a branch is told by its runs only when they made every commit of it on one vendor', () => {
  const r = lane()
  const told = () => {
    const b = builderTold(buildersOf(r.data, r.dir, r.base, sh(r.dir, 'rev-parse', 'HEAD')))
    return 'problem' in b ? b.problem : b.says
  }
  assert.match(told(), /cannot be told \(no run kept here made its commits\): say who reviews it with --on claude\|codex/)
  // Seats that write no code do not count, and neither does a run of other commits.
  ran(r, 'en_a', r.base, r.head, [['implementer', 'codex'], ['review', 'claude'], ['verify-head-impl', 'claude']])
  ran(r, 'en_other', R1, '2'.repeat(40), [['implementer', 'claude']])
  assert.equal(told(), 'Codex built every commit of it, by what run en_a left')
  sh(r.dir, 'commit', '-q', '--allow-empty', '-m', 'by hand')
  const hand = sh(r.dir, 'rev-parse', 'HEAD')
  assert.match(told(), /\(not every commit of it is of a run kept here\)/)
  ran(r, 'en_b', r.head, hand, [['fixer-r1', 'claude']])
  assert.match(told(), /\(more than one built it: codex, claude\)/)
})

test('a reviewer whose vendor built part of the branch, by a fallback for one, is said at the end', () => {
  const r = lane()
  ran(r, 'en_a', r.base, r.head, [['implementer', 'claude'], ['fixer-r1', 'codex']])
  assert.equal(ownWork(buildersOf(r.data, r.dir, r.base, r.head), 'codex'), 'Codex reviewed this branch and built in it too (run en_a): the review is not independent')
  ran(r, 'en_a', r.base, r.head, [['implementer', 'claude'], ['review', 'codex']])
  assert.equal(ownWork(buildersOf(r.data, r.dir, r.base, r.head), 'codex'), null)
})

// ---------- the approval, and its push ----------
test('only a review that returned, was read and approved a whole commit approves one', () => {
  assert.deepEqual(approvedBy(approved), { sha: R1 })
  for (const [name, p] of Object.entries({
    left, unwritten, gone: { ...approved, result: undefined }, unread: { ...approved, unread: true, next: null }, capped: { ...approved, how: 'capped' }, stopped: { ...approved, how: 'interrupted' },
    short: { ...approved, outcome: { ...approved.outcome, head: R1.slice(0, 12) } }, wave: { ...approved, root: 'sdd-wave' }, none: { refused: 'it died' },
  })) assert.ok('not' in approvedBy(p), name)
})

const pushes = (over: Record<string, { status: number; out: string }> = {}): { ran: string[]; run: Runs } => {
  const all: string[] = []
  return {
    ran: all,
    run: (cmd, args) => {
      const line = [cmd, ...args].join(' ')
      all.push(line)
      const said = Object.entries(over).find(([k]) => line.startsWith(k))?.[1]
      return said ?? { status: 0, out: line.startsWith('git rev-parse') ? R1 : cmd === 'gh' ? 'Creating\nhttps://example.invalid/pull/7' : '' }
    },
  }
}
const to = { then: 'pr', branch: 'lane', onto: 'main', sha: R1, say: () => {}, tree: (): Tree => ({ ok: true, paths: [] }), held: () => null } as const
const PUSH = `git ${pushArgs(R1, 'lane').join(' ')}`
const MOVED = 'git rev-parse --verify refs/heads/lane'
const LIST = 'gh pr list --head lane --base main --state open --json url,isCrossRepository'

test('the approved commit itself is pushed, by its sha, and the pull request names its base and its head', async () => {
  const said: string[] = []
  const p = pushes()
  assert.equal(await pushApproved({ ...to, say: (l) => said.push(l), run: p.run }), null)
  assert.deepEqual(p.ran, ['git rev-parse HEAD', PUSH, 'git branch --set-upstream-to=origin/lane lane', LIST, MOVED, 'gh pr create --fill --base main --head lane'])
  assert.deepEqual(said, ['pushed lane at 111111111111, the commit the review approves', 'opened https://example.invalid/pull/7'])
  const only = pushes()
  await pushApproved({ ...to, then: 'push', run: only.run })
  assert.ok(!only.ran.some((l) => l.startsWith('gh')))
})

test('nothing is pushed when HEAD is another commit than the approved one, the tree is not clean, or either cannot be read', async () => {
  for (const [over, why] of [
    [{ head: { status: 0, out: '2'.repeat(40) } }, /approves 111111111111, and the checkout is at 222222222222/],
    [{ head: { status: 128, out: 'fatal' } }, /a commit that cannot be read/],
    [{ tree: { ok: true, paths: ['stray.txt'] } as Tree }, /holds changes that are not in it/],
    [{ tree: { ok: false, out: 'fatal' } as Tree }, /cannot be read/],
  ] as Array<[{ head?: { status: number; out: string }; tree?: Tree }, RegExp]>) {
    const p = pushes(over.head ? { 'git rev-parse': over.head } : {})
    const left = await pushApproved({ ...to, run: p.run, ...(over.tree ? { tree: () => over.tree as Tree } : {}) })
    assert.match(left?.why ?? '', why)
    assert.deepEqual([left?.pushed, left?.failed], [false, undefined])
    assert.ok(!p.ran.some((l) => /push|^gh/.test(l)), p.ran.join('\n'))
  }
  assert.deepEqual(await pushApproved({ ...to, run: pushes({ 'git push': { status: 1, out: 'rejected' } }).run }), { why: 'the review approves lane, and it was not pushed: rejected', pushed: false, failed: true })
  assert.deepEqual(await pushApproved({ ...to, run: pushes({ 'gh pr create': { status: 1, out: 'no' } }).run }), { why: 'lane is pushed, and no pull request was opened: no', pushed: true, failed: true })
})

test('the push is said as it begins, and whether a pull request may still be opened is asked once it is over', async () => {
  for (const may of [true, false]) {
    const p = pushes()
    const left = await pushApproved({ ...to, run: p.run, steps: { stopped: async () => false, pushing: () => { p.ran.push('pushing') }, opening: async () => { p.ran.push('opening'); return may } } })
    const at = (l: string): number => p.ran.findIndex((x) => x.startsWith(l))
    assert.equal(at('pushing') + 1, at('git push'), p.ran.join('\n'))
    assert.ok(at('opening') > at('git push'))
    assert.deepEqual([at('gh pr create'), left?.pushed], may ? [at('opening') + 2, undefined] : [-1, true])
  }
})

test('a stop is asked for once HEAD, the tree and what goes out are read, and nothing comes between its answer and the push', async () => {
  for (const stop of [true, false]) {
    const p = pushes()
    let asked = false
    const steps = { stopped: async () => { p.ran.push('stopped'); return asked }, pushing: () => { p.ran.push('pushing') }, opening: async () => true }
    // It comes while the tree is being read.
    const tree = (): Tree => {
      p.ran.push('tree')
      asked = stop
      return { ok: true, paths: [] }
    }
    assert.deepEqual(await pushApproved({ ...to, run: p.run, steps, tree, held: (sha, branch) => { p.ran.push(`held ${sha} ${branch}`); return null } }), stop ? { why: 'the launch was stopped', pushed: false } : null)
    assert.deepEqual(p.ran.slice(0, 6), ['git rev-parse HEAD', 'tree', `held ${R1} lane`, 'stopped', ...(stop ? [] : ['pushing', PUSH])])
  }
})

test('what is held back is not pushed, with the places and what to do; a branch that moved on since its push gets no pull request', async () => {
  const p = pushes()
  assert.deepEqual(await pushApproved({ ...to, run: p.run, held: () => ({ why: 'a name', lines: ['here'] }) }), { why: 'a name', lines: ['here'], pushed: false })
  assert.deepEqual(p.ran, ['git rev-parse HEAD'])
  const moved = pushes({ [MOVED]: { status: 0, out: '2'.repeat(40) } })
  const left = await pushApproved({ ...to, run: moved.run })
  assert.deepEqual([left?.pushed, left?.failed], [true, undefined])
  assert.match(left?.why ?? '', /no pull request was opened: it has moved on here since/)
  assert.ok(!moved.ran.some((l) => l.startsWith('gh pr create')))
})

// ---------- the way on that is printed ----------
test('a review that left findings, or whose branch moved, is reviewed again by the review command, on the same vendor', () => {
  const args = { ...(left.args as object), repoDir: 'R', planPath: 'P' }
  const seatMap = reviewSeats('codex', 'claude')
  const line = 'npm run engine -- review --repo "R" --plan "P" --cap <n> --on codex'
  assert.ok(whatNow({ ...left, args, seatMap }).includes(`once the branch has a new head, review that one: ${line}`))
  const moved = whatNow({ ...unwritten, args, seatMap, outcome: { ...unwritten.outcome, checkedOut: '2'.repeat(40) } })
  assert.ok(moved.includes(`to run it fresh on 222222222222, checked out: ${line}`), moved.join('\n'))
})
