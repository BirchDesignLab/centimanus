// A look at a build is no single moment: the runs are read first and GitHub is asked after it, while a run ends, its
// pull request is opened and its engine goes. Here the atlas's own read is driven through every order of those. The
// records, the registrations and the journals are files; `gh` and the engine are made up (ahead-rig.ts).

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { readWork } from '../../atlas/src/work/command.ts'
import type { PullRequest } from '../../conductor/src/facts.ts'
import { open as openRecords } from '../../records/src/db.ts'
import { put } from '../../records/src/records.ts'
import type { WorkProgramAnswer } from '../src/types.ts'
import { rig } from './ahead-rig.ts'
import { merged, NOW, open, step } from './build-fixtures.ts'

// Where in a read something happens: before it, once the runs are read, once `gh` has answered, after it was judged.
const POINTS = [0, 1, 2, 3] as const

// `steps` as the program has them. `at` is told of each point of each read, counted on from one read to the next.
function world(t: TestContext, steps: Record<string, unknown>[], atOnce: number) {
  const r = rig(t, { steps, atOnce })
  const records = path.join(r.data, 'records.db')
  const keep = (kind: string, name: string, body: string): void => {
    const db = openRecords(records)
    assert.ok(put(db, { project: 'example', kind, name, body, now: NOW }).ok)
    db.close()
  }
  keep('program', 'site', JSON.stringify({ version: 1, name: 'site', repo: 'C:/work/example', base: 'main', atOnce, steps: r.steps }))
  const prs: PullRequest[] = []
  const at = { read: 0, is: (_point: number): void => {} }
  r.world.anew = async (): Promise<WorkProgramAnswer> => {
    const first = at.read++ * POINTS.length
    at.is(first)
    const gh = (): { ok: true; out: string } => {
      at.is(first + 1)
      return { ok: true, out: JSON.stringify(prs) }
    }
    const env = { records, data: r.data, gh, alive: () => true, usual: r.data }
    const view = readWork('site', 'example', env, r.clock)
    at.is(first + 2)
    // What an engine's end leads to is there before the answer is, as from a process that takes its time.
    await new Promise((go) => setTimeout(go, 5))
    return typeof view === 'string' ? assert.fail(view) : { known: true, at: r.clock(), view, failed: null }
  }
  return { r, prs, at, keep }
}

// The three things at the end of a run in the order that a launch has them, each at every point of one read. And with
// the last two the other way round: GitHub shows the pull request only once its engine has gone.
const orders = POINTS.flatMap((x) => POINTS.filter((y) => y >= x).flatMap((y) => POINTS.filter((z) => z >= y).map((z) => [x, y, z] as const)))

// The first is the look of a minute. The two after it are those of the start of c, which became clear meanwhile.
for (const [name, read] of [['the look of a minute', 0], ['the look at another step', 1], ['the go of another step', 2]] as const)
  for (const slow of [false, true]) test(`${slow ? 'with GitHub late, ' : ''}a run that ends, opens its pull request and goes, at every point of ${name}: it waits for the merge, and goes on after it`, async (t) => {
    assert.equal(orders.length, 20)
    for (const order of orders) {
      const { r, prs, at, keep } = world(t, [step('a'), step('b', ['a']), step('c', ['ruled:colours'])], 2)
      await r.yes()
      assert.deepEqual(r.started(), ['a'], JSON.stringify(r.state()))
      keep('ruling', 'colours', 'blue')
      const out = r.outs[0] ?? assert.fail()
      const things = [
        () => r.put(out.run, { type: 'agent_reserved', label: 'x' }, { type: 'run_end', how: 'returned', next: 'nothing', outcome: { what: 'complete' } }),
        () => void prs.push(open(7, 'b-a')),
        () => out.exit(0),
      ]
      if (slow) things.push(...things.splice(1, 1))
      const left = things.map((go, i) => ({ go, point: read * POINTS.length + (order[i] as number) }))
      at.read = 0
      at.is = (point) => {
        while (left[0] && left[0].point <= point) left.shift()?.go()
      }
      await r.minute()
      const said = `${order.join()}: ${JSON.stringify(r.state(), null, 1)}`
      at.is(Infinity)
      await r.until(said, () => r.state().started[0]?.out === false)
      await r.settled()
      assert.deepEqual([r.state().live, r.started()], [true, ['a', 'c']], said)
      if (/its pull request is not seen yet/.test(r.state().waits.join())) await r.next()
      assert.match(r.state().waits[0] as string, /^a: pull request #7 is open/, said)
      prs.splice(0, 1, merged(7, 'b-a'))
      await r.minute()
      assert.deepEqual([r.state().live, r.started()], [true, ['a', 'c', 'b']], said)
    }
  })
