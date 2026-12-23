// What a stop, a time that is over and a second command with the same id come to. Real processes.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { approve, asked, cells, drive, ends, grandchild, held, interruptedAs, isThere, judging, kindsOf, lineOf, open, refused, start, storeOf, test, undo, until, world, write } from './helpers.ts'

describe('stopping and attaching', { concurrency: 2 }, () => {
  test('Ctrl+C while a check runs that has started another: both are ended, it is written, and nothing waits', async () => {
    const w = world({ files: { 'a.txt': 'parent' } })
    await approve(w)
    const one = drive(w, {}, ['run', 'judge', '--id', 'one'], { env: { CHECK_GATE: w.gate } })
    const judge = await judging(w, 'parent', one)
    const second = grandchild(w)
    assert.ok(isThere(judge) && isThere(second))
    one.tell('SIGINT')
    const r = held(await one.done, 3)
    assert.deepEqual([r.status, r.outcome], ['interrupted', 'crashed'])
    assert.deepEqual([isThere(judge), isThere(second)], [false, false])
    assert.deepEqual([kindsOf(w, 'one').slice(-2), interruptedAs(w, 'one')], [['stage-end', 'interrupted'], ['stage', 'gone']])
    assert.deepEqual([lineOf(w, 'one', 'stage-end')?.exit, lineOf(w, 'one', 'stage-end')?.verdict], [null, null])
    assert.deepEqual(cells(w), [])
    write(w.root, 'a.txt', 'pass')
    await ends(w, 0, 'run', 'judge')
  })

  test('ended by its time or by Ctrl+C, with something of it still at work: nothing new starts and its folder stays, until it is resolved', async () => {
    const ending = async (stopped: boolean): Promise<void> => {
      const w = world({ files: { 'a.txt': 'orphan' }, recipe: stopped ? {} : { timeoutMs: 10_000 } })
      await approve(w)
      const one = drive(w, {}, ['run', 'judge', '--id', 'one'], { env: { CHECK_GATE: w.gate } })
      const left = await until('what the check started', () => grandchild(w), one)
      undo(() => isThere(left) && process.kill(left, 'SIGKILL'))
      if (stopped) one.tell('SIGINT')
      const r = held(await one.done, 3)
      assert.ok(isThere(left))
      assert.deepEqual([r.status, r.outcome, r.evidence], ['interrupted', null, 'complete'])
      assert.deepEqual([kindsOf(w, 'one').slice(-2), interruptedAs(w, 'one')], [['stage-child', 'interrupted'], ['stage', 'unknown']])
      write(w.root, 'a.txt', 'pass')
      await refused(w, 'child-unknown', 'run', 'judge')
      assert.equal(cells(w).length, 1)
      process.kill(left, 'SIGKILL')
      await until('its end', () => !isThere(left))
      held(await asked(w, ['resolve', 'one', '--gone']), 0)
      await ends(w, 0, 'run', 'judge')
      assert.deepEqual(cells(w), [])
    }
    await Promise.all([ending(true), ending(false)])
  })

  test('stopped before it is bound, as it waits, and as it looks again', async () => {
    const w = world()
    await approve(w)
    const early = drive(w, { hold: 'admitted' }, ['run', 'judge', '--id', 'early'])
    await early.held
    early.tell('SIGTERM')
    early.tell('go')
    assert.deepEqual([held(await early.done, 2).status, lineOf(w, 'early', 'expired')?.code], ['expired', 'stopped'])

    const env = { CHECK_GATE: w.gate }
    const one = start(w, ['run', 'judge', '--id', 'one'], { env })
    await judging(w, 'pass', one)
    const two = drive(w, {}, ['run', 'judge', '--id', 'two'], { env })
    await until('the binding of two', () => kindsOf(w, 'two').includes('request'), two)
    two.tell('SIGINT')
    const r = held(await two.done, 2)
    assert.deepEqual([r.status, r.refused], ['expired', 'stopped'])
    open(w)
    held(await one.done, 0)

    const late = drive(w, { hold: 'stage-end' }, ['run', 'judge', '--id', 'late'])
    await late.held
    late.tell('SIGINT')
    late.tell('go')
    assert.equal(held(await late.done, 3).outcome, 'pass')
    assert.deepEqual(interruptedAs(w, 'late'), ['after', 'gone'])
  })

  test('one id is one check: at once, once it is over, after an edit, in other letters, and never for another name', async () => {
    const w = world()
    await approve(w)
    await approve(w, 'other')
    const env = { CHECK_GATE: w.gate }
    const both = [start(w, ['run', 'judge', '--id', 'One'], { env }), start(w, ['run', 'JUDGE', '--id', 'one'], { env })]
    await judging(w, 'pass')
    const waits = drive(w, {}, ['run', 'judge', '--id', 'one'], { env })
    await new Promise<void>((resolve) => waits.child.stderr?.on('data', (d: string) => void (d.includes('waiting for its end') && resolve())))
    write(w.root, 'a.txt', 'fail')
    waits.tell('SIGINT')
    assert.equal(held(await waits.done, 4).status, 'running', 'only the waiting is stopped')
    open(w)
    const [a, b] = await Promise.all(both.map(async (g) => held(await g.done, 5)))
    assert.deepEqual(a, b)
    const lines = fs.readFileSync(path.join(storeOf(w), 'journal.jsonl'))
    assert.deepEqual(kindsOf(w, a?.id as string), ['admit', 'request', 'stage-start', 'stage-child', 'stage-end', 'observed', 'done'])
    const again = await ends(w, 5, 'run', 'judge', '--id', 'ONE')
    assert.deepEqual([again.id, again.summary], [a?.id, 'a.txt says pass'])
    assert.match(await refused(w, 'id-taken', 'run', 'other', '--id', 'one'), /one of judge, not of other/)
    assert.deepEqual(fs.readFileSync(path.join(storeOf(w), 'journal.jsonl')), lines, 'nothing was looked at and nothing ran')
  })
})
