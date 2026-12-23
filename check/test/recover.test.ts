// What a kill comes to. Real processes, ended the way nothing can catch, at a moment they were stopped at.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { picture } from '../../compare/test/helpers.ts'
import { approve, cells, cli, drive, ends, grandchild, held, interruptedAs, isThere, journalOf, judging, kill, kindsOf, lineOf, linesOf, open, refused, start, storeOf, test, until, world, write } from './helpers.ts'

describe('recovery', { concurrency: 2 }, () => {
  test('killed before its check starts: `status` says so and writes nothing, the next command writes it, and nothing waits on it', async () => {
    const w = world()
    await approve(w)
    const one = drive(w, { hold: 'ready' }, ['run', 'judge', '--id', 'one'])
    await one.held
    assert.equal((await ends(w, 4, 'status', 'one')).status, 'waiting')
    await kill(one)
    const before = picture(storeOf(w))
    const r = await ends(w, 3, 'status', 'one')
    assert.deepEqual([r.status, r.outcome, r.evidence], ['interrupted', null, 'complete'])
    const all = (await cli(w, 'status')).json as { unfinished: { id: string; status: string }[]; blocked: unknown[]; last: { id: string; exit: number }[] }
    assert.deepEqual([all.unfinished.map((u) => [u.id, u.status]), all.blocked, all.last.map((l) => [l.id, l.exit])], [[['one', 'interrupted']], [], [['one', 3]]])
    assert.deepEqual(picture(storeOf(w)), before)
    // Its cell was made, and no line names it. What is not a cell of an id stays, and what git left of a move it was killed in does not matter.
    assert.equal(cells(w).length, 1)
    write(storeOf(w), 'cells/mine/x.txt', 'x')
    write(storeOf(w), 'store.git/refs/captures/head.lock', '')
    await ends(w, 0, 'run', 'judge', '--id', 'two')
    assert.deepEqual(cells(w), ['mine'])
    assert.deepEqual([kindsOf(w, 'one'), interruptedAs(w, 'one')], [['admit', 'request', 'interrupted'], ['before-start', 'none']])
    assert.deepEqual(await refused(w, 'nothing-to-resolve', 'resolve', 'one', '--gone'), 'one left nothing that is not known')
    // It is what it is: the same id again starts nothing.
    await ends(w, 3, 'run', 'judge', '--id', 'one')
    assert.deepEqual(kindsOf(w, 'one'), ['admit', 'request', 'interrupted'])
  })

  test('killed between its start on the disk and its child: nothing new starts until it is resolved, by whom it is said', async () => {
    const w = world()
    await approve(w)
    await ends(w, 0, 'run', 'judge', '--id', 'first')
    const one = drive(w, { hold: 'stage-start' }, ['run', 'judge', '--id', 'one'])
    await one.held
    assert.deepEqual(kindsOf(w, 'one'), ['admit', 'request', 'stage-start'], 'the start is on the disk before the launch')
    const waits = start(w, ['run', 'judge', '--id', 'ONE'])
    await until('the one that waits for it', () => waits.said().includes('waiting for its end'), waits)
    await kill(one)
    assert.equal(held(await waits.done, 3).status, 'interrupted', 'whoever waits finds that it is dead')
    const why = await refused(w, 'child-unknown', 'run', 'judge', '--id', 'two')
    assert.match(why, /^one was interrupted.* resolve one --gone --root /)
    assert.deepEqual([kindsOf(w, 'two'), interruptedAs(w, 'one')], [[], ['stage', 'unknown']])
    // What is known already is still told.
    assert.equal((await ends(w, 0, 'run', 'judge', '--id', 'FIRST')).id, 'first')
    await ends(w, 3, 'run', 'judge', '--id', 'one')
    const blocked = (await cli(w, 'status')).json.blocked as { id: string }[]
    assert.deepEqual(blocked.map((b) => b.id), ['one'])
    assert.equal(cells(w).length, 1, 'its cell stays while a child may be in it')
    const r = await cli(w, 'resolve', 'one', '--gone')
    assert.deepEqual(r.json, { v: 1, exit: 0, resolved: 'one' })
    assert.equal(cells(w).length, 1, 'it writes its word and nothing else')
    // A folder the journal names that is no cell of this code's is not touched.
    write(w.gate, 'mine/x.txt', 'x')
    const { cell } = lineOf(w, 'one', 'stage-start') as { cell: string }
    fs.writeFileSync(journalOf(w), fs.readFileSync(journalOf(w), 'utf8').replace(JSON.stringify(cell), JSON.stringify(path.join(w.gate, 'mine'))))
    await ends(w, 0, 'run', 'judge', '--id', 'two')
    assert.ok(fs.existsSync(path.join(w.gate, 'mine/x.txt')))
    assert.deepEqual(cells(w), [])
    assert.equal((await ends(w, 3, 'status', 'one')).status, 'interrupted')
    await refused(w, 'nothing-to-resolve', 'resolve', 'one', '--gone')
    await refused(w, 'unknown-id', 'resolve', 'none', '--gone')
  })

  test('killed while its check runs: one that waits is refused as it gets its turn, and what the check had started runs on', async () => {
    const w = world({ files: { 'a.txt': 'parent' } })
    await approve(w)
    const env = { CHECK_GATE: w.gate }
    const one = start(w, ['run', 'judge', '--id', 'one'], { env })
    const judge = await judging(w, 'parent', one)
    // On Windows the judge goes with whoever started it, and what the judge started apart does not.
    const left = grandchild(w)
    assert.equal(lineOf(w, 'one', 'stage-child')?.pid, judge)
    assert.match(await refused(w, 'still-running', 'resolve', 'one', '--gone'), /still there/)
    const two = start(w, ['run', 'judge', '--id', 'two'], { env })
    const three = start(w, ['run', 'judge', '--id', 'three'], { env })
    for (const [id, going] of [['two', two], ['three', three]] as const) await until(`the binding of ${id}`, () => kindsOf(w, id).includes('request'), going)
    await kill(one)
    const r = held(await two.done, 2)
    assert.deepEqual([r.status, r.refused], ['refused', 'child-unknown'])
    assert.match(r.why ?? '', /resolve one --gone/)
    assert.ok(isThere(left), 'no one ended it')
    assert.equal(held(await three.done, 2).refused, 'child-unknown')
    assert.deepEqual(cells(w).map((cell) => fs.existsSync(path.join(storeOf(w), 'cells', cell, 'check/judge.mjs'))), [true], 'none of them takes away what it may be at work in')
    assert.deepEqual(linesOf(w).slice(-3).map((l) => l.kind), ['interrupted', 'refused', 'refused'])
    open(w)
    process.kill(left, 'SIGKILL')
    await until('the end of both', () => !isThere(judge) && !isThere(left))
    write(w.root, 'a.txt', 'pass')
    held(await cli(w, 'resolve', 'one', '--gone'), 0)
    assert.deepEqual(kindsOf(w, 'one').slice(-3), ['stage-child', 'interrupted', 'resolved'])
    await ends(w, 0, 'run', 'judge')
  })

  test('killed after its check ended: the verdict is told and is not a pass, and nothing waits on it', async () => {
    const w = world()
    await approve(w)
    const one = drive(w, { hold: 'stage-end' }, ['run', 'judge', '--id', 'one'])
    await one.held
    await kill(one)
    const r = await ends(w, 3, 'status', 'one')
    assert.deepEqual([r.status, r.outcome, r.freshness, r.evidence], ['interrupted', 'pass', 'unknown', 'complete'])
    assert.match(r.why ?? '', /the folder was not looked at again/)
    await ends(w, 0, 'run', 'judge')
    assert.deepEqual(interruptedAs(w, 'one'), ['after', 'gone'])
  })

  test('`resolve` first: it writes that the check was interrupted, then the word', async () => {
    const w = world()
    await approve(w)
    const one = drive(w, { hold: 'stage-start' }, ['run', 'judge', '--id', 'one'])
    await one.held
    // A fault nothing catches is no verdict.
    one.tell('throw')
    const fault = await one.done
    assert.deepEqual([fault.code, fault.json.refused], [3, 'failed'])
    held(await cli(w, 'resolve', 'ONE', '--gone'), 0)
    assert.deepEqual(kindsOf(w, 'one'), ['admit', 'request', 'stage-start', 'interrupted', 'resolved'])
  })
})
