// What a stop, a time that is over and a second command with the same id come to. Real processes.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { moved, SETTLE_MS } from '../src/stage.ts'
import { approve, asked, cells, doorOf, drive, ends, grandchild, held, interruptedAs, isThere, judging, kindsOf, lineOf, open, refused, start, storeOf, test, tmp, undo, until, world, write } from './helpers.ts'

describe('stopping and attaching', { concurrency: 2 }, () => {
  test('Ctrl+C while a check runs that has started another: both are ended, it is written, and nothing waits', async () => {
    const w = world({ files: { 'a.txt': 'parent' } })
    await approve(w)
    const door = await doorOf(w)
    const one = drive(w, {}, ['run', 'judge', '--id', 'one'], { env: { CHECK_GATE: w.gate } })
    await judging(w, 'parent', one)
    await until('the judge and what it started', () => door.came() === 2, one)
    assert.equal(door.left(), 2)
    one.tell('SIGINT')
    const r = held(await one.done, 3)
    assert.deepEqual([r.status, r.outcome], ['interrupted', 'crashed'])
    // They would be there for 50 s. The wait is for the word of their end to reach this test, not for the end.
    for (const by = Date.now() + 5000; door.left() > 0 && Date.now() < by; ) await sleep(15)
    assert.equal(door.left(), 0, `something the check started is still there, and the journal has ${JSON.stringify(lineOf(w, 'one', 'interrupted'))}`)
    assert.deepEqual([kindsOf(w, 'one').slice(-2), interruptedAs(w, 'one')], [['stage-end', 'interrupted'], ['stage', 'gone']])
    assert.deepEqual([lineOf(w, 'one', 'stage-end')?.exit, lineOf(w, 'one', 'stage-end')?.verdict], [null, null])
    assert.deepEqual(cells(w), [])
    write(w.root, 'a.txt', 'pass')
    await ends(w, 0, 'run', 'judge')
  })

  // Two signs that something is left: what it prints to is held, and, on Windows, its folder cannot be moved.
  test('something of a check is still at work, however it ended: nothing new starts and its folder stays, until it is resolved', async () => {
    const ending = async (word: string, how: 'stopped' | 'time' | 'itself'): Promise<void> => {
      const w = world({ files: { 'a.txt': word }, recipe: how === 'time' ? { timeoutMs: 10_000 } : {} })
      await approve(w)
      const one = drive(w, {}, ['run', 'judge', '--id', 'one'], { env: { CHECK_GATE: w.gate } })
      const left = await until('what the check started', () => grandchild(w), one)
      // Not once it is known to have ended: Windows gives its id to a new program within seconds.
      let over = false
      undo(() => !over && isThere(left) && process.kill(left, 'SIGKILL'))
      if (how === 'stopped') one.tell('SIGINT')
      const r = held(await one.done, how === 'itself' ? 0 : 3)
      assert.ok(isThere(left))
      if (how === 'itself') {
        // Its outcome stands, and it is said what it left.
        assert.deepEqual([r.status, r.outcome, r.freshness, r.evidence], ['complete', 'pass', 'matches', 'complete'])
        assert.match(r.why ?? '', /still at work.*nothing new starts until you say so with `resolve`/)
        assert.deepEqual([kindsOf(w, 'one').slice(-3), lineOf(w, 'one', 'stage-end')?.atWork], [['stage-end', 'observed', 'done'], true])
      } else {
        assert.deepEqual([r.status, r.outcome, r.evidence], ['interrupted', null, 'complete'])
        assert.deepEqual([kindsOf(w, 'one').slice(-2), interruptedAs(w, 'one')], [['stage-child', 'interrupted'], ['stage', 'unknown']])
      }
      write(w.root, 'a.txt', 'pass')
      assert.match(await refused(w, 'child-unknown', 'run', 'judge'), /resolve one --gone/)
      const { blocked } = (await asked(w, ['status'])).json as { blocked: { id: string }[] }
      assert.deepEqual(blocked.map((b) => b.id), ['one'])
      assert.deepEqual(cells(w).map((cell) => fs.existsSync(path.join(storeOf(w), 'cells', cell, 'check/judge.mjs'))), [true])
      process.kill(left, 'SIGKILL')
      await until('its end', () => !isThere(left))
      over = true
      held(await asked(w, ['resolve', 'one', '--gone']), 0)
      await ends(w, 0, 'run', 'judge')
      assert.deepEqual(cells(w), [])
    }
    const sits = process.platform === 'win32' ? [ending('sits hangs', 'time'), ending('sits', 'itself')] : []
    await Promise.all([ending('holds hangs', 'stopped'), ending('holds', 'itself'), ...sits])
  })

  // Only Windows keeps a folder where it is for a process that has it.
  if (process.platform === 'win32')
    test('a process the check started last of all, which has its folder only a moment later: the cell waits for that before it is asked to move', async () => {
      const [dir, gate] = [tmp('check-cells'), tmp('check-gate')]
      const cell = path.join(dir, 'one-cell')
      fs.mkdirSync(cell)
      let ended = async (): Promise<unknown> => null
      // It comes to have its folder within the wait, however long that takes here.
      const settle = async (): Promise<void> => {
        const left = spawn(process.execPath, ['-e', "require('node:fs').writeFileSync(process.argv[1], ''); setTimeout(() => {}, 100000)", path.join(gate, 'runs')], { cwd: cell, stdio: 'ignore', windowsHide: true })
        const gone = new Promise((resolve) => left.once('exit', resolve))
        undo(() => left.kill('SIGKILL'))
        await until('the process in the cell', () => fs.existsSync(path.join(gate, 'runs')))
        ended = async () => (left.kill('SIGKILL'), await gone)
      }
      assert.equal(await moved(cell, 'one', settle), null)
      assert.deepEqual(fs.readdirSync(dir), ['one-cell'], 'it keeps the name the journal has')
      await ended()
      const from = performance.now()
      const to = await moved(cell, 'one')
      assert.ok(performance.now() - from >= 245, 'without a wait of its own it takes the one of the code')
      assert.equal(SETTLE_MS, 250)
      assert.deepEqual([to === null, to === cell, fs.readdirSync(dir)], [false, false, [path.basename(to as string)]])
    })

  test('stopped before it is bound, as it waits, and as it looks again', async () => {
    const w = world()
    await approve(w)
    const early = drive(w, { hold: 'admitted' }, ['run', 'judge', '--id', 'early'])
    await early.held
    early.tell('SIGTERM')
    early.tell('go')
    assert.deepEqual([held(await early.done, 2).status, lineOf(w, 'early', 'expired')?.code], ['expired', 'stopped'])

    const ready = drive(w, { hold: 'ready' }, ['run', 'judge', '--id', 'ready'])
    await ready.held
    ready.tell('SIGINT')
    ready.tell('go')
    assert.deepEqual([held(await ready.done, 2).status, kindsOf(w, 'ready')], ['expired', ['admit', 'request', 'expired']])

    const env = { CHECK_GATE: w.gate }
    const one = start(w, ['run', 'judge', '--id', 'one'], { env })
    // No one reads what it says from here on. It has its exit and its line all the same.
    one.child.stderr?.destroy()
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
    late.child.stdout?.destroy()
    late.tell('SIGINT')
    late.tell('go')
    assert.equal((await late.done).code, 3, 'and with no one to read its line either')
    assert.equal((await ends(w, 3, 'status', 'late')).outcome, 'pass')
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
