// The rules of a pair that hold a person's word or work and that a run which goes well never meets (pairsteps.ts,
// workflows/pair.js). Real git and real `node --test`, stand-ins for both vendors.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { pairSteps } from '../src/pairsteps.ts'
import { CHECKS, GOOD, builds, checksText, faults, headIn, keptClean, labels, opened, pair, plants, put, world, writes } from './pair-rig.ts'
import type { Play } from './pair-rig.ts'
import { sh, tmp } from './helpers.ts'

test('a build that does not pass any more once the faults are out again ends it: none of them counts', async () => {
  const count = path.join(tmp('engine-count-'), 'n')
  process.env.PAIR_TEST_COUNT = count
  try {
    // It fails from its sixth run on: on what was there first, on the build, before the faults, with each of the two, and then.
    const tires = checksText().replace("  const joinedWithADash", "  fs.appendFileSync(process.env.PAIR_TEST_COUNT, '.')\n  assert.ok(fs.statSync(process.env.PAIR_TEST_COUNT).size < 6, 'D1.1: it is not tired; got tired')\n  const joinedWithADash")
    const r = await pair({ plays: { checks: writes(`import fs from 'node:fs'\n${tires}`) } })
    assert.deepEqual(plants(r).map((p) => p.split(':')[1]), [' caught', ' caught'])
    assert.equal(r.result.stopPoint, 'faults', JSON.stringify(r.result))
    assert.match(String(r.result.problem), /did not pass any more once the faults were out again, so none of them counts: D1\.1 failed/)
    keptClean(r)
  } finally {
    delete process.env.PAIR_TEST_COUNT
  }
})

test('one line of a check in what the builder opened could be chance, and that parks the pair', async () => {
  const line = checksText().split('\n').find((l) => l.includes('const joinedWithADash')) as string
  const r = await pair({ build: 'none', plays: { implementer: (q, n) => {
    const got = builds()(q, n)
    return { ...got, events: [...(got.events ?? []), opened(line)] }
  } } })
  assert.deepEqual([r.result.status, (r.result.parked as string[]).at(-1)], ['parked', 'the builder may have come across the checks'])
  assert.match(String(r.result.account), /there is this, which could be chance: `implementer` has line \d+ of test\/slug\.pair\.test\.mjs/)
})

test('a call whose raw output is gone is not passed over, and a fault in a test, or whose text is there twice, is not put in', async () => {
  const w = world()
  const named = faults({ file: 'test/own.test.mjs', find: 'true', replace: 'false' }, { find: 'text', replace: 'txt' })
  const r = await pair({ w, plays: {
    implementer: (q, n) => {
      put(q.cwd, 'test/own.test.mjs', "import test from 'node:test'\ntest('mine', () => true)\n")
      return builds()(q, n)
    },
    faults: () => {
      const [agents] = fs.globSync('sandbox/engine/*/agents/*-implementer/events.jsonl', { cwd: w.dir })
      fs.rmSync(path.join(w.dir, agents as string))
      return named.faults()
    },
  } })
  assert.deepEqual(plants(r), ['plant F1: not counted: it was not put in: test/own.test.mjs is a test', 'plant F2: not counted: it could not be put in: what it changes is in src/slug.mjs 3 times'])
  assert.equal((r.result.parked as string[]).at(-1), 'whether the builder came across the checks is not known')
  assert.match(String(r.result.account), /What its calls opened could not be looked through: the raw output of the call "implementer" is gone/)
})

test('a build that could not be committed is left where it is, and is committed by the run that goes on', async () => {
  const w = world()
  put(w.dir, '.git/hooks/pre-commit', '#!/bin/sh\necho "no commits today"; exit 1\n')
  const r = await pair({ w })
  assert.equal(r.result.stopPoint, 'build')
  assert.match(String(r.result.problem), /what was built is in \S+ and was not committed: .*no commits today/)
  assert.equal(fs.readFileSync(path.join(r.args.folder, 'src', 'slug.mjs'), 'utf8'), GOOD)
  fs.rmSync(path.join(w.dir, '.git', 'hooks', 'pre-commit'))
  const next = await pair({ after: r })
  assert.deepEqual([next.result.status, labels(next)], ['complete', ['faults']], JSON.stringify(next.result))
})

test("a commit of somebody else's on the step's branch is not built over, and no check is run on it", async () => {
  const w = world()
  const r = await pair({ w, plays: { implementer: (q, n) => {
    sh(w.dir, 'commit', '-q', '--allow-empty', '-m', 'mine')
    return builds()(q, n)
  } } })
  assert.equal(r.result.stopPoint, 'build')
  assert.match(String(r.result.problem), /^the step's branch is at [0-9a-f]{12} and not at [0-9a-f]{12}: somebody else committed there$/)
  assert.equal(sh(w.dir, 'log', '-1', '--format=%s'), 'mine')
  // The same where it comes between the two steps.
  const { seal } = r.of('step_end', 'seal')[0]?.output as { seal: unknown }
  const own = pairSteps({ args: r.args, cwd: w.dir, runDir: r.runDir, runId: r.runId, data: w.data })
  const started: string[] = []
  const judging = own.step('judge the build', { seal, checks: CHECKS.checks, head: headIn(r.args.folder) }, { signal: new AbortController().signal, started: (_, command) => void started.push(command), log: () => {}, claim: async () => {} })
  await assert.rejects(judging, /the step's branch is not at [0-9a-f]{12} any more/)
  assert.deepEqual(started, [])
})

test("a check that breaks off with its own file's name in its error tells the builder neither the name nor the place", async () => {
  const names: Play = writes(checksText().replace('  assert.equal(joinedWithADash,', "  if (joinedWithADash === 'hello+world') throw new Error(`lost in ${import.meta.url} and ${import.meta.filename}`)\n  assert.equal(joinedWithADash,"))
  // With a space in the folder's name, which an address of a file has in another form.
  const r = await pair({ w: world(false, 'engine pair '), plays: { checks: names, implementer: builds(GOOD.replace("join('-')", "join('+')")), fixer: () => ({ fail: 'enough' }) } })
  const told = r.calls.at(-1)?.prompt ?? ''
  assert.match(told, /- D1\.1 broke off before its own assertion\. .*lost in the check and the check/)
  for (const secret of ['slug.pair', path.basename(r.w.dir) + path.sep, r.w.dir]) assert.ok(!told.includes(secret), `${secret} in ${told.slice(-400)}`)
})
