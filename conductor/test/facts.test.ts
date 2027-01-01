// The facts from outside the program: pull requests through a runner that is passed in, and the
// developer's rulings and "done"s from a temp records file written here through the records' own API.
// `gh` is never run: the stand-in runner is the only runner. The fixture for a pull request is the
// JSON `gh pr list --json number,state,headRefName,baseRefName,mergedAt,url,headRefOid,isCrossRepository` documents (the same
// kind of list scripts/probes/merge-waits.mjs read with number, mergedAt and baseRefName on
// 12-14-26); the run-ends probe has nothing to say of it. Proofs for the conductor area of
// scripts/ci/sensitive.json once task 4 wires it.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { add, drop, put } from '../../records/src/records.ts'
import { fresh, tmp } from '../../records/test/helpers.ts'
import { DONE_KIND, PR_FIELDS, PR_LIMIT, RULING_KIND, completeBranches, doneName, ghRunner, mergedInto, openRecords, pullRequests, rulings, saidDone, within } from '../src/facts.ts'
import type { PullRequest, Runner } from '../src/facts.ts'
import { known, notKnown } from '../src/known.ts'
import type { Known } from '../src/known.ts'
import { parseProgram } from '../src/program.ts'
import type { Program } from '../src/program.ts'

const ok = <T>(k: Known<T>): T => (k.known ? k.value : assert.fail(`not known: ${k.why}`))
const why = (k: Known<unknown>): string => (k.known ? assert.fail(`known: ${JSON.stringify(k.value)}`) : k.why)

const pr = (number: number, head: string, over: Partial<PullRequest> = {}): PullRequest => ({
  number,
  state: 'OPEN',
  headRefName: head,
  baseRefName: 'main',
  mergedAt: null,
  url: `https://github.com/BirchDesignLab/mardiGras/pull/${number}`,
  ...over,
})

// A runner that answers with this text and keeps its calls.
function runner(out: string): { run: Runner; calls: { args: string[]; cwd: string }[] } {
  const calls: { args: string[]; cwd: string }[] = []
  return { calls, run: (args, cwd) => (calls.push({ args, cwd }), { ok: true, out }) }
}
const answering = (list: unknown) => runner(JSON.stringify(list))

// ---------- pull requests ----------

test('one gh call, exactly the one asked for, in the repository folder', () => {
  const r = answering([])
  pullRequests('C:/git/mardiGras', r.run)
  assert.deepEqual(r.calls, [{ args: ['pr', 'list', '--state', 'all', '--limit', '300', '--json', 'number,state,headRefName,baseRefName,mergedAt,url,headRefOid,isCrossRepository'], cwd: 'C:/git/mardiGras' }])
  assert.equal(PR_LIMIT, 300)
  assert.equal(PR_FIELDS, 'number,state,headRefName,baseRefName,mergedAt,url,headRefOid,isCrossRepository')
})

test('pull requests come back by branch', () => {
  const list = [pr(12, 'sweep-a', { state: 'MERGED', mergedAt: '2026-12-14T16:00:00Z' }), pr(13, 'sweep-b')]
  const got = ok(pullRequests('r', answering(list).run))
  assert.deepEqual([...got.byBranch.keys()].sort(), ['sweep-a', 'sweep-b'])
  assert.deepEqual(got.byBranch.get('sweep-a'), [list[0]])
  assert.equal(got.truncated, false)
})

test('the commit a pull request stands at is kept when gh says it; left out, or of another type, the list is still read', () => {
  const head = 'a'.repeat(40)
  const list = [{ ...pr(3, 'a'), headRefOid: head }, pr(2, 'b'), { ...pr(1, 'c'), headRefOid: 7 }]
  const got = ok(pullRequests('r', answering(list).run))
  assert.equal(got.byBranch.get('a')?.[0]?.headRefOid, head)
  // Whether its branch is another repository's is kept as gh says it, and left out where it does not.
  const from = ok(pullRequests('r', answering([{ ...pr(3, 'a'), isCrossRepository: true }, { ...pr(2, 'b'), isCrossRepository: false }, { ...pr(1, 'c'), isCrossRepository: 'no' }]).run))
  assert.deepEqual(['a', 'b', 'c'].map((b) => from.byBranch.get(b)?.[0]?.isCrossRepository), [true, false, undefined])
  assert.deepEqual(got.byBranch.get('b'), [pr(2, 'b')])
  assert.deepEqual(got.byBranch.get('c'), [pr(1, 'c')])
})

test('a branch with several pull requests keeps all of them, newest (highest number) first, however gh ordered them', () => {
  const list = [pr(5, 'sweep-a', { state: 'CLOSED' }), pr(9, 'sweep-a', { state: 'MERGED', mergedAt: '2026-12-14T16:00:00Z' }), pr(7, 'sweep-a', { state: 'CLOSED' }), pr(8, 'other')]
  const got = ok(pullRequests('r', answering(list).run))
  assert.deepEqual(got.byBranch.get('sweep-a')?.map((p) => p.number), [9, 7, 5])
})

test('mergedInto: the newest pull request merged into the base; a closed one, or one merged elsewhere, is not it', () => {
  const merged = pr(9, 'b', { state: 'MERGED', mergedAt: '2026-12-14T16:00:00Z' })
  assert.equal(mergedInto([pr(10, 'b'), merged, pr(5, 'b', { state: 'CLOSED' })], 'main')?.number, 9)
  assert.equal(mergedInto([pr(10, 'b', { state: 'CLOSED' })], 'main'), undefined)
  assert.equal(mergedInto([pr(9, 'b', { state: 'MERGED', mergedAt: '2026-12-14T16:00:00Z', baseRefName: 'sweep-a' })], 'main'), undefined)
  assert.equal(mergedInto([pr(9, 'b', { state: 'MERGED', mergedAt: null })], 'main'), undefined, 'merged with no time is not trusted')
  assert.equal(mergedInto(undefined, 'main'), undefined)
})

test('an empty list is known: there are no pull requests', () => {
  const got = ok(pullRequests('r', answering([]).run))
  assert.equal(got.byBranch.size, 0)
  assert.equal(got.truncated, false)
})

test('a list that came back at the limit says it may be cut short', () => {
  const list = Array.from({ length: PR_LIMIT }, (_, i) => pr(i + 1, `b${i}`))
  assert.equal(ok(pullRequests('r', answering(list).run)).truncated, true)
  assert.equal(ok(pullRequests('r', answering(list.slice(1)).run)).truncated, false)
})

test('gh failing is not known, with what it said, and no throw', () => {
  const failing: Runner = () => ({ ok: false, why: 'gh exited 4: gh auth login' })
  assert.equal(why(pullRequests('r', failing)), 'gh exited 4: gh auth login')
})

test('a runner that throws is not known too', () => {
  const throwing: Runner = () => {
    throw new Error('spawn gh ENOENT')
  }
  assert.match(why(pullRequests('r', throwing)), /gh could not be run: spawn gh ENOENT/)
})

test('gh printing nothing, or only blanks, is not known', () => {
  assert.equal(why(pullRequests('r', runner('').run)), 'gh printed nothing')
  assert.equal(why(pullRequests('r', runner(' \n\r\n').run)), 'gh printed nothing')
})

test('gh printing something that is not JSON is not known', () => {
  assert.equal(why(pullRequests('r', runner('error: network is unreachable').run)), 'gh did not print JSON')
  assert.equal(why(pullRequests('r', runner('[{"number": 1').run)), 'gh did not print JSON')
})

test('JSON of the wrong shape is not known: not a list, or any one pull request wrong', () => {
  assert.match(why(pullRequests('r', answering({ message: 'Bad credentials' }).run)), /not a list/)
  assert.match(why(pullRequests('r', answering('[]').run)), /not a list/)
  assert.match(why(pullRequests('r', answering(null).run)), /not a list/)
  const good = pr(1, 'a')
  const wrong: Record<string, unknown>[] = [
    { ...good, number: '1' },
    { ...good, number: 1.5 },
    { ...good, state: 'merged' },
    { ...good, state: 'DRAFT' },
    { ...good, headRefName: '' },
    { ...good, headRefName: 3 },
    { ...good, baseRefName: null },
    { ...good, mergedAt: 17 },
    { ...good, url: undefined },
    { number: 1 },
  ]
  for (const bad of wrong) assert.match(why(pullRequests('r', answering([good, bad]).run)), /not of the shape asked for/, JSON.stringify(bad))
  assert.match(why(pullRequests('r', answering([good, 'x', null]).run)), /not of the shape asked for/)
})

// ---------- the records ----------

const program = (): Program => {
  const r = parseProgram(
    JSON.stringify({
      version: 1,
      name: 'sweep',
      repo: 'C:/git/mardiGras',
      base: 'main',
      steps: [
        { id: 'SW-A', kind: 'wave', tasks: 'SW1', branch: 'sweep-a', cap: 40, needs: [] },
        { id: 'drill', kind: 'you', needs: ['merged:SW-A'] },
        { id: 'SW-B', kind: 'wave', tasks: 'SW2', branch: 'sweep-b', cap: 30, needs: ['done:drill'] },
      ],
    }),
  )
  return r.ok ? r.program : assert.fail(JSON.stringify(r.problems))
}
const P = 'C:/git/mardiGras'
let now = Date.parse('2026-12-16T10:00:00Z')
const at = () => now++

test('the kinds and names read here are the ones task 4 writes', () => {
  assert.equal(RULING_KIND, 'ruling')
  assert.equal(DONE_KIND, 'done')
  assert.equal(doneName({ name: 'sweep' }, 'drill'), 'sweep/drill')
})

test('rulings: the names of the ruling records in the project, and no other kind, no other project', () => {
  const { db } = fresh()
  put(db, { project: P, kind: 'ruling', name: 'D-7', body: 'use the second option', meta: { who: 'ann' }, now: at() })
  put(db, { project: P, kind: 'ruling', name: 'D-9', body: 'later', now: at() })
  put(db, { project: P, kind: 'plan', name: 'D-8', body: 'not a ruling', now: at() })
  put(db, { project: 'other', kind: 'ruling', name: 'D-1', body: 'another project', now: at() })
  assert.deepEqual(ok(rulings(known(db), P)).sort(), ['D-7', 'D-9'])
  assert.deepEqual(ok(rulings(known(db), 'nobody')), [])
})

test('a ruling written as a list entry counts, a ruling worded again is one name, a dropped one is gone', () => {
  const { db } = fresh()
  add(db, { project: P, kind: 'ruling', name: 'D-1', body: 'a', now: at() })
  const first = put(db, { project: P, kind: 'ruling', name: 'D-2', body: 'a', now: at() })
  const second = put(db, { project: P, kind: 'ruling', name: 'D-2', body: 'b', over: [first.ok ? first.id : 0], now: at() })
  put(db, { project: P, kind: 'ruling', name: 'D-3', body: 'c', now: at() })
  const d3 = db.prepare("select id from records where name = 'D-3'").get() as { id: number }
  drop(db, { project: P, kind: 'ruling', name: 'D-3', over: [d3.id], now: at() })
  assert.ok(second.ok)
  assert.deepEqual(ok(rulings(known(db), P)).sort(), ['D-1', 'D-2'])
})

test('saidDone: the steps of the program with a done record, in the program order', () => {
  const { db } = fresh()
  put(db, { project: P, kind: 'done', name: 'sweep/SW-B', body: '', now: at() })
  put(db, { project: P, kind: 'done', name: 'sweep/drill', body: 'did it on the phone', meta: { who: 'ann' }, now: at() })
  assert.deepEqual(ok(saidDone(known(db), P, program())), ['drill', 'SW-B'])
})

test('saidDone leaves out another program, a step the program does not have, another kind, another project, a dropped done', () => {
  const { db } = fresh()
  put(db, { project: P, kind: 'done', name: 'tour/drill', body: '', now: at() })
  put(db, { project: P, kind: 'done', name: 'sweep/ghost', body: '', now: at() })
  put(db, { project: P, kind: 'note', name: 'sweep/drill', body: '', now: at() })
  put(db, { project: 'other', kind: 'done', name: 'sweep/drill', body: '', now: at() })
  put(db, { project: P, kind: 'done', name: 'sweep/SW-A', body: '', now: at() })
  const id = (db.prepare("select id from records where name = 'sweep/SW-A'").get() as { id: number }).id
  drop(db, { project: P, kind: 'done', name: 'sweep/SW-A', over: [id], now: at() })
  assert.deepEqual(ok(saidDone(known(db), P, program())), [])
})

test('a done said as a list entry counts too', () => {
  const { db } = fresh()
  add(db, { project: P, kind: 'done', name: 'sweep/drill', body: '', now: at() })
  assert.deepEqual(ok(saidDone(known(db), P, program())), ['drill'])
})

test('a records file that is not known gives rulings and dones that are not known, with its reason', () => {
  const nope = notKnown('there is no records file at x')
  assert.equal(why(rulings(nope, P)), 'there is no records file at x')
  assert.equal(why(saidDone(nope, P, program())), 'there is no records file at x')
})

test('a database that cannot be read gives not known, not a throw', () => {
  const closed = new DatabaseSync(':memory:')
  closed.close()
  assert.match(why(rulings(known(closed), P)), /ruling records of .* could not be read/)
  const empty = new DatabaseSync(':memory:')
  assert.match(why(saidDone(known(empty), P, program())), /done records of .* could not be read/)
  empty.close()
})

test('openRecords: a file that is not there is not known and is not made', () => {
  const dir = tmp('conductor-facts')
  const file = path.join(dir, 'nested', 'records.db')
  assert.match(why(openRecords(file)), /no records file at/)
  assert.equal(fs.existsSync(path.dirname(file)), false, 'nothing was made')
})

test('openRecords: a file that is not a database is not known', () => {
  const dir = tmp('conductor-facts')
  const file = path.join(dir, 'records.db')
  fs.writeFileSync(file, 'this is not a database, and it is more than a hundred bytes long. '.repeat(4))
  assert.match(why(openRecords(file)), /could not be opened/)
})

test('openRecords: a records file made by the records package opens and reads', () => {
  const { db, file } = fresh()
  put(db, { project: P, kind: 'ruling', name: 'D-7', body: 'x', now: at() })
  const opened = openRecords(file)
  try {
    assert.deepEqual(ok(rulings(opened, P)), ['D-7'])
  } finally {
    if (opened.known) opened.value.close()
  }
})

// ---------- a list cut at its limit ----------

const cutList = Array.from({ length: PR_LIMIT }, (_, i) => pr(i + 1000, `old${i}`))

// A runner: the main call gives the cut list; a call with --head gives what `heads` says for that branch.
function cutRunner(heads: Record<string, PullRequest[] | 'fails'>): { run: Runner; calls: string[][] } {
  const calls: string[][] = []
  return {
    calls,
    run: (args) => {
      calls.push(args)
      const at = args.indexOf('--head')
      if (at < 0) return { ok: true, out: JSON.stringify(cutList) }
      const got = heads[args[at + 1] as string]
      return got === 'fails' || got === undefined ? { ok: false, why: 'gh exited 1: boom' } : { ok: true, out: JSON.stringify(got) }
    },
  }
}

test('a cut list: each branch named gets one targeted call, whatever the list holds for it, merged in and marked complete', () => {
  const lost = pr(7, 'old3', { state: 'MERGED', mergedAt: '2026-12-01T16:00:00Z' })
  const r = cutRunner({ new1: [pr(2000, 'new1', { state: 'MERGED', mergedAt: '2026-12-14T16:00:00Z' })], new2: [], old3: [pr(1003, 'old3'), lost] })
  const first = pullRequests('repo', r.run)
  const got = ok(completeBranches('repo', first, ['new1', 'new2', 'old3'], r.run))
  assert.deepEqual(r.calls.slice(1), [
    ['pr', 'list', '--state', 'all', '--head', 'new1', '--limit', String(PR_LIMIT), '--json', PR_FIELDS],
    ['pr', 'list', '--state', 'all', '--head', 'new2', '--limit', String(PR_LIMIT), '--json', PR_FIELDS],
    ['pr', 'list', '--state', 'all', '--head', 'old3', '--limit', String(PR_LIMIT), '--json', PR_FIELDS],
  ])
  assert.deepEqual([...got.complete].sort(), ['new1', 'new2', 'old3'])
  assert.deepEqual(got.byBranch.get('old3')?.map((p) => p.number), [1003, 7], 'the one cut away is there')
  assert.equal(got.byBranch.get('new1')?.[0]?.number, 2000)
  assert.equal(got.byBranch.has('new2'), false)
  assert.equal(got.truncated, true)
})

test('a cut list: a targeted call that fails leaves only that branch not complete', () => {
  const r = cutRunner({ new1: 'fails', new2: [] })
  const got = ok(completeBranches('repo', pullRequests('repo', r.run), ['new1', 'new2'], r.run))
  assert.deepEqual([...got.complete], ['new2'])
})

test('a cut list: a branch whose own list comes back at the limit is not complete either', () => {
  const full = Array.from({ length: PR_LIMIT }, (_, i) => pr(1000 + i, 'busy', { state: 'CLOSED' }))
  const r = answering(full)
  const got = ok(completeBranches('repo', pullRequests('repo', r.run), ['busy'], r.run))
  assert.equal(r.calls.length, 2)
  assert.equal(got.complete.has('busy'), false)
})

test('a list that is not cut, or not known, makes no targeted call', () => {
  const r = answering([pr(1, 'a')])
  const full = pullRequests('repo', r.run)
  assert.equal(completeBranches('repo', full, ['b'], r.run), full)
  assert.equal(r.calls.length, 1)
  const bad = pullRequests('repo', () => ({ ok: false, why: 'x' }))
  assert.equal(completeBranches('repo', bad, ['b'], r.run), bad)
})

// ---------- one bound over all the calls ----------

test('within: each call is given what is left of one bound, and with nothing left none is made', () => {
  let at = 1000
  const given: (number | undefined)[] = []
  const run = within((_args, _cwd, ms) => (given.push(ms), (at += 50_000), { ok: true, out: '[]' }), () => at, 75_000)
  assert.deepEqual([run([], 'r').ok, run([], 'r').ok], [true, true])
  assert.deepEqual(run([], 'r'), { ok: false, why: 'GitHub was slow' })
  assert.deepEqual(given, [75_000, 25_000])
})

test('a gh that is ended at its bound is said as a slow GitHub', () => {
  const dir = tmp('conductor-slow')
  const exe = path.join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh')
  try {
    fs.linkSync(process.execPath, exe)
  } catch {
    fs.copyFileSync(process.execPath, exe)
  }
  const was = process.env.PATH
  process.env.PATH = `${dir}${path.delimiter}${was}`
  try {
    assert.deepEqual(ghRunner(['-e', 'setTimeout(() => {}, 60000)'], dir, 300), { ok: false, why: 'GitHub was slow: gh gave no answer in 1 s' })
  } finally {
    process.env.PATH = was
  }
})
