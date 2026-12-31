// The demo's long program, and GitHub away in the demo, as the build page would be given them.

import assert from 'node:assert/strict'
import { test } from 'node:test'
// @ts-expect-error a script, with no types
import { createDemoWork } from '../../scripts/demo-work.mjs'
import { depthsOf } from '../../web/src/build/plan.ts'
import type { WorkProgramAnswer, WorkView } from '../src/types.ts'

const viewOf = async (away: boolean, project: string, name: string): Promise<WorkView> => {
  const got = (await createDemoWork({ away }).program(project, name)) as WorkProgramAnswer
  return got.known ? got.view : assert.fail(got.reason)
}

test('the demo has a program of the long shape: 22 steps, 11 deep', async () => {
  const view = await viewOf(false, 'field-kit', 'long-plan')
  const depths = depthsOf(view.steps.map((s) => ({ id: s.step, needs: s.needs, done: false })))
  assert.deepEqual([view.steps.length, Math.max(...depths.values()) + 1], [22, 11])
})

test('with GitHub away in the demo nothing is clear to start, and what is not known is said', async () => {
  for (const [project, name] of [['harbor-site', 'checkout'], ['field-kit', 'long-plan']] as const) {
    const view = await viewOf(true, project, name)
    assert.equal(view.sources.find((s) => s.source === 'pull requests')?.known, false)
    assert.ok(view.steps.every((s) => s.dispatch.answer === 'withheld'))
    assert.ok(view.waiting.unsure.length > 0)
  }
})
