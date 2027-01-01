// Where a pair stops between its checks and its build, and how it goes on from there. Real git and real
// `node --test`, stand-ins for both vendors.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { GOOD, TEST, WORK, builds, checksText, headIn, keptClean, labels, opened, pair, put, writes } from './pair-rig.ts'
import { sh } from './helpers.ts'

test('checks that cannot be used are put right once, then it stops; an answer is one more call to who writes them', async () => {
  const broken = writes("throw new Error('this file does not load')\n")
  const first = await pair({ plays: { checks: broken } })
  assert.equal(first.result.stopPoint, 'checks')
  assert.match(String(first.result.problem), /^the checks cannot be used: D1\.1 did not run/)
  assert.deepEqual(labels(first).slice(-2), ['checks', 'checks-2'])
  // The second was told why, and found its files where it left them.
  const again = first.calls.at(-1)
  assert.match(again?.prompt ?? '', /D1\.1 did not run on the folder as it is/)
  keptClean(first)
  let found = ''
  const next = await pair({ after: first, answers: [{ at: 'checks', text: 'Load it inside the test.' }], plays: { checks: (req, n) => {
    found = fs.readFileSync(path.join(req.cwd, TEST), 'utf8')
    return writes()(req, n)
  }, implementer: () => ({ fail: 'enough' }) } })
  assert.match(found, /does not load/)
  assert.deepEqual(labels(next).slice(0, 2), ['checks-3', 'implementer'])
  assert.match(next.calls[0]?.prompt ?? '', /Load it inside the test\./)
  assert.equal(next.result.problem, 'the call "implementer" failed')
  keptClean(next)
})

test('a check that was put into git ends the pair, since who builds could find it there', async () => {
  const r = await pair({ plays: { checks: (req, n) => {
    const got = writes()(req, n)
    sh(req.cwd, 'add', '.')
    return got
  } } })
  assert.equal(r.result.stopPoint, 'checks')
  assert.match(String(r.result.problem), /added a check to git.*start a new pair/)
  assert.deepEqual([r.result.answer, labels(r).at(-1)], [undefined, 'checks'])
  keptClean(r)
})

test('a build that does not hold is put right twice by what the checks said, then it stops, and an answer is one more round', async () => {
  const wrong = GOOD.replace("join('-')", "join('+')")
  const first = await pair({ plays: { implementer: builds(wrong), fixer: (req, n) => builds(`${wrong}// ${req.label}\n`)(req, n) } })
  assert.deepEqual([first.result.stopPoint, labels(first).slice(-3)], ['build', ['implementer', 'fixer-r1', 'fixer-r2']])
  assert.match(String(first.result.problem), /does not pass \(1 of 2 checks\): D1\.1 /)
  const told = first.calls.at(-1)?.prompt ?? ''
  assert.match(told, /D1\.1 D1\.1: "Hello World" gives hello-world; got "hello\+world"/)
  assert.ok(!told.includes('slug.pair') && !told.includes(first.w.dir))
  assert.equal(headIn(first.w.dir), headIn(first.args.folder))
  keptClean(first)
  const next = await pair({ after: first, answers: [{ at: 'build', text: 'A dash is the minus sign.' }], plays: { fixer: builds() } })
  assert.equal(next.result.status, 'complete', JSON.stringify(next.result))
  assert.deepEqual(labels(next), ['fixer-r3', 'faults'])
  assert.match(next.calls[0]?.prompt ?? '', /A dash is the minus sign\./)
  assert.match(String(next.result.account), /after `implementer` \([0-9a-f]{12}\) these did not pass: D1\.1/)
  keptClean(next)
})

test('a file of the build in the place of a check is not written over: the builder is told of the name', async () => {
  const r = await pair({ plays: {
    implementer: (req, n) => {
      put(req.cwd, TEST, 'mine\n')
      return builds()(req, n)
    },
    fixer: () => ({ output: { ...WORK, asks: ['why not?'] } }),
  } })
  assert.match(r.calls.at(-1)?.prompt ?? '', /no file with `pair` in its name may be made/)
  assert.deepEqual([r.result.stopPoint, r.result.questions], ['build', ['why not?']])
  assert.equal(fs.readFileSync(path.join(r.w.dir, TEST), 'utf8'), 'mine\n')
  keptClean(r)
})

test('what the builder leaves when its call fails is kept in the run, and both folders are as git knows them', async () => {
  const r = await pair({ plays: { implementer: (req) => {
    put(req.cwd, 'src/half.mjs', 'half')
    put(req.cwd, 'README.md', 'changed')
    return { fail: 'broke off', events: [opened('x')] }
  } } })
  assert.equal(r.result.problem, 'the call "implementer" failed')
  assert.match(r.logs, /the second folder .* had changes that are in no commit\. They are in .*left-1 now/)
  assert.equal(fs.readFileSync(path.join(r.runDir, 'left-1', 'src', 'half.mjs'), 'utf8'), 'half')
  keptClean(r)
})

test('the checks are written and sealed before the builder is called, and the text of one is never in the journal of a call to it', async () => {
  const r = await pair({ build: 'none', plays: { checks: writes(checksText('// a mark of its own\n')) } })
  const at = (type: string, name: string): number => r.lines.findIndex((l) => l.type === type && (l.name === name || l.label === name))
  assert.ok(at('step_end', 'judge the base') < at('agent_reserved', 'implementer'))
  assert.ok(!r.calls.some((c) => c.label === 'implementer' && c.prompt.includes('a mark of its own')))
})
