// The five answers of a check that was run, each by the command as a process of its own on a repository
// of its own, and what a pass is worth once the folder has moved on.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { picture } from '../../compare/test/helpers.ts'
import { approve, cli, ends, git, held, judging, kindsOf, linesOf, open, start, storeOf, test, until, world, write } from './helpers.ts'
import type { Going } from './helpers.ts'

const WHOLE = ['admit', 'request', 'stage-start', 'stage-child', 'stage-end', 'observed', 'done']

describe('the answers', { concurrency: 2 }, () => {
  test('a pass: exit 0, one receipt, and the same words from `status`; then the folder moves on and back', async () => {
    const w = world()
    await approve(w)
    const before = picture(w.root)
    const r = await ends(w, 0, 'run', 'judge', '--id', 'one')
    assert.deepEqual([r.id, r.check, r.status, r.outcome, r.freshness, r.evidence, r.changed, r.why], ['one', 'judge', 'complete', 'pass', 'matches', 'complete', null, null])
    assert.equal(r.summary, 'a.txt says pass')
    assert.deepEqual([r.observed?.tree, r.registration?.revision, r.caller], [r.tree, 1, { source: 'terminal', verified: false }])
    assert.deepEqual(kindsOf(w, 'one'), WHOLE)
    assert.deepEqual(fs.readdirSync(path.join(storeOf(w), 'cells')), [], 'the version is gone')
    assert.deepEqual(picture(w.root), before, 'the folder and its git are as they were')
    assert.deepEqual((await cli(w, 'status', 'one')).json, r)

    // An edit no one has looked at since is not known, and no `status` goes to see.
    write(w.root, 'a.txt', 'fail\n')
    assert.deepEqual(await ends(w, 0, 'status', 'one'), r)
    const f = await ends(w, 1, 'run', 'judge', '--id', 'two')
    assert.deepEqual([f.status, f.outcome, f.freshness, f.summary], ['complete', 'fail', 'matches', 'a.txt says fail'])
    // Another's look says so, and the pass is of old bytes.
    const old = await ends(w, 5, 'status', 'one')
    assert.deepEqual([old.outcome, old.freshness, old.changed, old.tree, old.observed?.tree], ['pass', 'changed', { count: 1, first: ['a.txt'] }, r.tree, f.tree])

    write(w.root, 'a.txt', 'pass\n')
    await ends(w, 0, 'run', 'judge', '--id', 'three')
    assert.equal((await ends(w, 0, 'status', 'one')).freshness, 'matches-again')
    // A fail is a fail, stale or not.
    assert.deepEqual((await ends(w, 1, 'status', 'two')).freshness, 'changed')
  })

  test('three saves while a check runs are all kept, and the bytes that ran are the bound ones', async () => {
    const w = world({ files: { 'b.txt': '0\n' } })
    await approve(w)
    const env = { CHECK_GATE: w.gate }
    const one = start(w, ['run', 'judge', '--id', 'one'], { env })
    await judging(w, 'pass', one)
    const later: Going[] = []
    for (const n of [1, 2, 3]) {
      write(w.root, 'b.txt', `${n}\n`)
      const going = start(w, ['run', 'judge', '--id', `more-${n}`], { env })
      // Bound at once, though the first check is still on.
      await until(`the binding of more-${n}`, () => kindsOf(w, `more-${n}`).includes('request'), going)
      later.push(going)
    }
    const four = await ends(w, 4, 'status', 'more-1')
    assert.deepEqual([four.status, four.outcome, four.freshness], ['waiting', null, 'unknown'])
    assert.equal((await ends(w, 4, 'status', 'one')).status, 'running')
    for (const id of ['one', 'more-1', 'more-2', 'more-3']) assert.ok(!kindsOf(w, id).includes('stage-end') && kindsOf(w, id).includes('stage-start') === (id === 'one'), id)
    write(w.root, 'b.txt', '4\n')
    open(w)
    const all = [held(await one.done, 5), ...(await Promise.all(later.map((g) => g.done))).map((s) => held(s, 5))]
    assert.deepEqual(all.map((r) => r.summary), [0, 1, 2, 3].map((n) => `a.txt says pass, b.txt ${n}`))
    assert.equal(new Set(all.map((r) => r.tree)).size, 4)
    assert.deepEqual(all.map((r) => r.changed), all.map(() => ({ count: 1, first: ['b.txt'] })))
    // One check at a time.
    const stages = linesOf(w).filter((l) => l.kind === 'stage-start' || l.kind === 'stage-end').map((l) => l.kind)
    assert.deepEqual(stages, [1, 2, 3, 4].flatMap(() => ['stage-start', 'stage-end']))
  })

  test('no verdict is exit 3 and never 1: a crash, and a verdict its exit does not bear out', async () => {
    const w = world()
    await approve(w)
    for (const [word, outcome, why] of [
      ['crash', 'crashed', /exit 1 and no verdict line: /],
      ['liar', 'crashed', /exit 1 with the verdict "pass"/],
    ] as const) {
      write(w.root, 'a.txt', word)
      const r = await ends(w, 3, 'run', 'judge', '--id', word)
      assert.deepEqual([r.status, r.outcome, r.evidence, r.summary], ['complete', outcome, 'complete', null], word)
      assert.match(r.why ?? '', why)
    }
  })

  test('no verdict either when what judges it was changed, or something came to stand above it', async () => {
    const w = world()
    await approve(w)
    for (const [word, outcome, why] of [
      ['rewrites', 'indeterminate', /the check changed what judges it: check\/judge\.mjs; otherwise pass/],
      ['litters', 'indeterminate', /something above the cell once the check had ended: .*package\.json; otherwise pass/],
    ] as const) {
      write(w.root, 'a.txt', word)
      const r = await ends(w, 3, 'run', 'judge', '--id', word)
      assert.deepEqual([r.status, r.outcome, r.evidence, r.summary], ['complete', outcome, 'complete', null], word)
      assert.match(r.why ?? '', why)
    }
    // What the last one left above the cells keeps the store from being used; the other place is clean.
    write(w.root, 'a.txt', 'pass')
    await ends(w, 0, 'run', 'judge', '--id', 'elsewhere')
    const start = linesOf(w).filter((l) => l.kind === 'stage-start').at(-1)
    assert.ok(start?.cell.startsWith(path.join(fs.realpathSync.native(w.temp), 'centimanus-check-1')), String(start?.cell))
  })

  test('a check that outlasts its time is ended and has no verdict, whatever it had said', async () => {
    const w = world({ files: { 'a.txt': 'hang' }, recipe: { timeoutMs: 1500 } })
    await approve(w)
    const r = await ends(w, 3, 'run', 'judge', '--id', 'one')
    assert.deepEqual([r.status, r.outcome, r.evidence, r.summary, r.freshness], ['complete', 'timed out', 'complete', null, 'matches'])
    assert.match(r.why ?? '', /not done after \d+ ms/)
  })

  test('the run is over before the folder can be looked at again: the pass stands, and is 5', async () => {
    const w = world()
    await approve(w)
    const one = start(w, ['run', 'judge', '--id', 'one'], { env: { CHECK_GATE: w.gate } })
    await judging(w, 'pass', one)
    // A file no look can take: a repository of its own.
    write(w.root, 'inner/x.txt', 'x')
    git(path.join(w.root, 'inner'), 'init', '-q')
    open(w)
    const r = held(await one.done, 5)
    assert.deepEqual([r.outcome, r.freshness, r.evidence, r.observed], ['pass', 'unknown', 'complete', null])
    assert.match(r.why ?? '', /could not be had: left out, and not allowed to be: inner \(a repository of its own\)/)
    assert.deepEqual(kindsOf(w, 'one').slice(-2), ['observation-unavailable', 'done'])
    // The next complete look says again how it stands.
    fs.rmSync(path.join(w.root, 'inner'), { recursive: true })
    await ends(w, 0, 'run', 'judge')
    assert.equal((await ends(w, 0, 'status', 'one')).freshness, 'matches')
  })
})
