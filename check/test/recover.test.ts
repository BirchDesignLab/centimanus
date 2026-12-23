// What a kill, a stop and a second command with the same id come to. Real processes, ended the way
// nothing can catch, at a moment they were stopped at.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { picture } from '../../compare/test/helpers.ts'
import { approve, cli, drive, ends, grandchild, held, isThere, judging, kill, kindsOf, linesOf, open, refused, start, storeOf, test, until, world, write } from './helpers.ts'
import type { World } from './helpers.ts'

const of = (w: World, id: string, kind: string): Record<string, unknown> | undefined => linesOf(w).find((l) => 'id' in l && l.id === id && l.kind === kind) as Record<string, unknown> | undefined
const interruptedAs = (w: World, id: string): unknown[] => [of(w, id, 'interrupted')?.during, of(w, id, 'interrupted')?.child]
const cells = (w: World): string[] => fs.readdirSync(path.join(storeOf(w), 'cells'))

describe('recovery', { concurrency: 2 }, () => {
  test('killed before its check starts: `status` says so and writes nothing, the next command writes it, and nothing waits on it', async () => {
    const w = world()
    await approve(w)
    const one = drive(w, { hold: 'bound' }, ['run', 'judge', '--id', 'one'])
    await one.held
    assert.equal((await ends(w, 4, 'status', 'one')).status, 'waiting')
    await kill(one)
    const before = picture(storeOf(w))
    const r = await ends(w, 3, 'status', 'one')
    assert.deepEqual([r.status, r.outcome, r.evidence], ['interrupted', null, 'complete'])
    const all = (await cli(w, 'status')).json as { unfinished: { id: string; status: string }[]; blocked: unknown[]; last: { id: string; exit: number }[] }
    assert.deepEqual([all.unfinished.map((u) => [u.id, u.status]), all.blocked, all.last.map((l) => [l.id, l.exit])], [[['one', 'interrupted']], [], [['one', 3]]])
    assert.deepEqual(picture(storeOf(w)), before)
    await ends(w, 0, 'run', 'judge', '--id', 'two')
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
    await kill(one)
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
    await ends(w, 0, 'run', 'judge', '--id', 'two')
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
    assert.equal(of(w, 'one', 'stage-child')?.pid, judge)
    assert.match(await refused(w, 'still-running', 'resolve', 'one', '--gone'), /still there/)
    const two = start(w, ['run', 'judge', '--id', 'two'], { env })
    await until('the binding of two', () => kindsOf(w, 'two').includes('request'), two)
    await kill(one)
    const r = held(await two.done, 2)
    assert.deepEqual([r.status, r.refused], ['refused', 'child-unknown'])
    assert.match(r.why ?? '', /resolve one --gone/)
    assert.ok(isThere(left), 'no one ended it')
    assert.equal(cells(w).length, 1)
    assert.deepEqual(linesOf(w).slice(-2).map((l) => l.kind), ['interrupted', 'refused'])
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
    await kill(one)
    held(await cli(w, 'resolve', 'ONE', '--gone'), 0)
    assert.deepEqual(kindsOf(w, 'one'), ['admit', 'request', 'stage-start', 'interrupted', 'resolved'])
  })
})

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
    assert.deepEqual([of(w, 'one', 'stage-end')?.exit, of(w, 'one', 'stage-end')?.verdict], [null, null])
    assert.deepEqual(cells(w), [])
    write(w.root, 'a.txt', 'pass')
    await ends(w, 0, 'run', 'judge')
  })

  test('stopped before it is bound, as it waits, and as it looks again', async () => {
    const w = world()
    await approve(w)
    const early = drive(w, { hold: 'admitted' }, ['run', 'judge', '--id', 'early'])
    await early.held
    early.tell('SIGTERM')
    early.tell('go')
    assert.deepEqual([held(await early.done, 2).status, of(w, 'early', 'expired')?.code], ['expired', 'stopped'])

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
