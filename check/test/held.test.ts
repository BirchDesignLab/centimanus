// The store held by another for longer than a run may wait for it.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { takeLock } from '../../compare/src/lock.ts'
import { approve, approveWith, asked, drive, ends, held, judging, kindsOf, linesOf, open, refused, storeOf, test, world } from './helpers.ts'

describe('the store held by another', { concurrency: 2 }, () => {
  test('held as it is bound: it is waited for inside the time of a capture, and the id is left with no end for the next', async () => {
    const w = world()
    await approveWith(w, { captureMs: 300 }, 'short')
    await approve(w)
    const one = drive(w, { hold: 'admitted' }, ['run', 'short', '--id', 'one'])
    await one.held
    const release = takeLock(storeOf(w), 'the test', () => {})
    one.tell('go')
    const s = await one.done
    const r = held(s, 3)
    assert.deepEqual([r.status, kindsOf(w, 'one')], ['interrupted', ['admit']])
    assert.match(s.err, /waiting for `the test`, process \d+/)
    release()
    await ends(w, 0, 'run', 'judge')
    assert.deepEqual(kindsOf(w, 'one'), ['admit', 'interrupted'])
  })

  test('held as its check ends: the end is not written, so the next cannot know what is left, and the folder stays', async () => {
    const w = world()
    await approveWith(w, { captureMs: 10_000 }, 'short')
    await approve(w)
    const one = drive(w, {}, ['run', 'short', '--id', 'one'], { env: { CHECK_GATE: w.gate } })
    await judging(w, 'pass', one)
    const release = takeLock(storeOf(w), 'the test', () => {})
    open(w)
    const s = await one.done
    const r = held(s, 3)
    assert.deepEqual([r.status, r.outcome, kindsOf(w, 'one')], ['interrupted', null, ['admit', 'request', 'stage-start', 'stage-child']])
    assert.match(s.err, /one is left with no end: the store was held by `the test`/)
    release()
    const cells = (): string[] => fs.readdirSync(path.join(storeOf(w), 'cells'))
    assert.equal(cells().length, 1)
    await refused(w, 'child-unknown', 'run', 'judge')
    assert.deepEqual(linesOf(w).slice(-1).map((l) => l.kind === 'interrupted' && [l.during, l.child]), [['stage', 'unknown']])
    held(await asked(w, ['resolve', 'one', '--gone']), 0)
    await ends(w, 0, 'run', 'judge')
    assert.deepEqual(cells(), [])
  })
})
