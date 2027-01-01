// A pair from its contract to a built branch (pair.ts, pairsteps.ts, workflows/pair.js). Real git and real
// `node --test`, stand-ins for both vendors. Its stops and rounds are in pairrounds.test.ts, and what comes of the
// faults in pairfaults.test.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { checksProblem, cover, leftOut, placeBeside } from '../src/pair.ts'
import { realOf } from '../src/paths.ts'
import { FAULTS, READING, TEST, builds, headIn, keptClean, labels, pair, world } from './pair-rig.ts'
import { sh } from './helpers.ts'

const NAMES = { check: 'Codex', build: 'Claude' }
const reading = (...lines: Array<[string, string]>) => ({ lines: lines.map(([says, example]) => ({ says, example })), asks: [] as string[] })

// ---------- arithmetic ----------
test('two readings that say the same, with the same examples but for spaces and case, ask nothing', () => {
  const got = cover({ check: reading(['a', 'In  GIVES out']), build: reading(['b', 'in gives\nOut']), sorted: { demands: [{ says: 'a', from: ['C1', 'B1'] }], differ: [] }, answers: [], names: NAMES })
  assert.deepEqual([got.questions, got.problem, got.demands.map((d) => d.id)], [[], null, ['D1']])
})

test('a line of a reading counts once, where it is named first, and what another demand then lacks is a question', () => {
  const two = { check: reading(['a', 'x'], ['b', 'y']), build: reading(['a', 'x'], ['b', 'y']), answers: [], names: NAMES }
  // B1 is given to both demands, so that the second one seems to be in both readings. B2 is left out.
  const got = cover({ ...two, sorted: { demands: [{ says: 'a', from: ['C1', 'C1', 'B1'] }, { says: 'b', from: ['C2', 'B1'] }], differ: [] } })
  assert.deepEqual(got.demands.map((d) => [d.id, d.check.length, d.build.length]), [['D1', 1, 1], ['D2', 1, 0], ['D3', 0, 1]])
  assert.deepEqual(got.questions, [
    'D2: only Codex took the contract to ask for this: b (example: y). Is it asked for?',
    'D3: only Claude took the contract to ask for this: b (example: y). Is it asked for?',
  ])
  // One that a demand has is not had again by a question, which is asked all the same.
  const differ = cover({ ...two, sorted: { demands: [{ says: 'a', from: ['C1', 'B1'] }, { says: 'b', from: ['C2', 'B2'] }], differ: [{ question: 'x or y?', from: ['C1', 'B2'] }] } })
  assert.deepEqual([differ.questions, differ.demands.at(-1)], [['D3: x or y?'], { id: 'D3', says: 'x or y?', check: [], build: [] }])
})

test('whatever only one reader has is a question, whether the comparing seat says so, hides it or makes it up', () => {
  const two = { check: reading(['a', 'x'], ['only Codex', 'y']), build: reading(['a', 'x'], ['only Claude', 'z']), answers: [], names: NAMES }
  const got = cover({ ...two, sorted: { demands: [{ says: 'a', from: ['C1', 'B1'] }, { says: 'made up', from: [] }, { says: 'only Codex', from: ['C2'] }], differ: [] } })
  assert.deepEqual(got.questions, [
    'D2: neither reading has this, and it came up as they were compared: made up. Is it asked for?',
    'D3: only Codex took the contract to ask for this: only Codex (example: y). Is it asked for?',
    'D4: only Claude took the contract to ask for this: only Claude (example: z). Is it asked for?',
  ])
  assert.match(got.problem ?? '', /leave out D3/)
})

test('other examples of one demand, a difference, and what a reader asks are questions', () => {
  const got = cover({
    check: { ...reading(['a', 'x'], ['b', 'p']), asks: ['how long?'] }, build: reading(['a', 'other'], ['b', 'q']),
    sorted: { demands: [{ says: 'a', from: ['C1', 'B1'] }], differ: [{ question: 'p or q?', from: ['C2', 'B2'] }] }, answers: [], names: NAMES,
  })
  assert.deepEqual(got.questions, ['D1: a. The two give other examples of it. Codex: x. Claude: other. Does each hold?', 'D2: p or q?', 'Codex asks: how long?'])
})

test('a word that says that there is no example is none, and none is a question that shows what each reader took from it', () => {
  const ask = (a: string, b: string): string[] => cover({ check: reading(['it is refused', a]), build: reading(['it gives nothing', b]), sorted: { demands: [{ says: 'an empty text', from: ['C1', 'B1'] }], differ: [] }, answers: [], names: NAMES }).questions
  for (const none of ['', 'none', 'None.', 'n/a', 'N/A', '-', '\u2014', '`none`', '"none"', 'no example', 'No example given', 'No example is given in the contract.', '(not applicable)']) {
    assert.deepEqual(ask(none, none), ['D1: an empty text. Not every line of it has an example, so whether the two mean the same cannot be told. Codex: it is refused (example: none). Claude: it gives nothing (example: none). Does each hold?'], none)
  }
  assert.match(ask('a b gives a-b', 'none').join(), /Codex: it is refused \(example: a b gives a-b\)\. Claude: it gives nothing \(example: none\)/)
  // What only has such a word in it is an example.
  assert.deepEqual(ask('none of the words is kept', 'None of the words is kept'), [])
})

test('marks around an example, or around a part of it, make it no other one, and quotes that say what it is stay', () => {
  const same = (a: string, b: string): boolean => !cover({ check: reading(['a', a]), build: reading(['a', b]), sorted: { demands: [{ says: 'a', from: ['C1', 'B1'] }], differ: [] }, answers: [], names: NAMES }).questions.length
  for (const other of ['`Hello World` gives `hello-world`', '"Hello World" gives "hello-world"', "'Hello World' gives 'hello-world'", '"Hello World gives hello-world"', '\u201cHello World\u201d gives hello-world']) assert.ok(same('Hello World gives hello-world', other), other)
  assert.ok(same("it's gives its", "`it's` gives its"))
  for (const [a, b] of [['"1" gives 1', '1 gives 1'], ['"" is refused', 'is refused'], ["'null' is kept", 'null is kept'], ['a gives b', 'a gives c'], ["it's", 'its']] as const) assert.ok(!same(a, b), a)
})

test('an answer settles the questions and may leave demands out, and more than twelve are never gone on with', () => {
  const lines = Array.from({ length: 13 }, (_, i): [string, string] => [`n${i}`, `e${i}`])
  const all = { check: reading(...lines), build: reading(...lines), sorted: { demands: lines.map(([says], i) => ({ says, from: [`C${i + 1}`, `B${i + 1}`] })), differ: [] }, names: NAMES }
  assert.match(cover({ ...all, answers: [] }).problem ?? '', /13 demands, and 12 are the most/)
  const got = cover({ ...all, answers: ['All good.\nLeave out D2 and d13.\n'] })
  assert.deepEqual([got.problem, got.left.map((d) => d.id), got.demands.length, got.demands[1]?.id], [null, ['D2', 'D13'], 11, 'D3'])
  assert.deepEqual([leftOut('do not leave out D4'), leftOut('leave out the D4 thing'), leftOut('leave out D1, D2')], [[], [], ['D1', 'D2']])
  assert.match(cover({ ...all, sorted: { demands: [], differ: [] }, check: reading(), build: reading(), answers: [] }).problem ?? '', /nothing is asked for/)
})

test('each demand has a check, and each check an id of its own', () => {
  const c = (id: string) => ({ id, file: 'a' })
  assert.deepEqual(checksProblem([c('D1.1'), c('D1.1'), c('one'), c('D9.1')], ['D1', 'D2']), ['"one" is no id of a check, as D1.1 is', 'D1.1 is in the list twice', 'D9.1 is for a demand that is not there', 'D2 has no check'])
  assert.deepEqual(checksProblem([c('D1.1'), c('D2.1')], ['D1', 'D2']), [])
})

test('the second folder has the same name for a look and its start, and another once that one is there', () => {
  const w = world(true)
  const first = placeBeside({ repo: w.dir, contract: 'a' })
  assert.deepEqual(placeBeside({ repo: w.dir, contract: 'a' }), first)
  assert.equal(path.dirname(first.folder), path.dirname(realOf(w.main)))
  assert.match(path.basename(first.folder), /^slugs-build-[0-9a-f]{8}$/)
  sh(w.dir, 'branch', first.made)
  assert.notEqual(placeBeside({ repo: w.dir, contract: 'a' }).folder, first.folder)
  fs.mkdirSync(path.join(w.dir, 'sub'))
  assert.throws(() => placeBeside({ repo: path.join(w.dir, 'sub'), contract: 'a' }), /not the top of its checkout/)
  sh(w.dir, 'checkout', '-q', '--detach')
  assert.throws(() => placeBeside({ repo: w.dir, contract: 'a' }), /no branch is checked out/)
})

// ---------- whole runs ----------
for (const [who, other, linked] of [['claude', 'codex', false], ['codex', 'claude', true]] as const) {
  test(`${who} builds and ${other} checks: complete, and nothing that the builder is told says where the checks are`, async () => {
    // What was true when each call began: where it stood, and whether a check was in git or in its folder.
    const seen: Record<string, unknown> = {}
    const look = (label: string, play: ReturnType<typeof builds>): ReturnType<typeof builds> => (req, n) => {
      const all = sh(req.cwd, 'cat-file', '--batch-all-objects', '--batch-check')
      const blobs = all.split('\n').filter((l) => l.includes(' blob ')).map((l) => sh(req.cwd, 'cat-file', 'blob', l.split(' ')[0] as string))
      seen[label] = { here: fs.existsSync(path.join(req.cwd, TEST)), inGit: blobs.some((b) => b.includes('joinedWithADash')) }
      return play(req, n)
    }
    const r = await pair({ w: world(linked), builds: who, plays: { implementer: look('implementer', builds()), faults: look('faults', () => ({ output: FAULTS })) } })
    assert.equal(r.result.status, 'complete', JSON.stringify(r.result))
    assert.deepEqual(seen, { implementer: { here: false, inGit: false }, faults: { here: false, inGit: false } })
    assert.deepEqual(r.calls.map((c) => [c.label, c.vendor, c.cwd === r.w.dir ? 'step' : c.cwd === r.args.folder ? 'build' : c.cwd, c.writable, c.noSession ?? false]), [
      ['reading-check', other, 'step', false, true],
      ['reading-build', who, 'build', false, false],
      ['compare', who, 'step', false, false],
      ['checks', other, 'step', true, true],
      ['implementer', who, 'build', true, false],
      ['faults', who, 'build', false, false],
    ])
    for (const c of r.calls.filter((c) => c.cwd === r.args.folder)) {
      for (const secret of [r.w.dir, r.runDir, r.runId, TEST, path.basename(TEST), 'D1.1']) assert.ok(!c.prompt.includes(secret), `${c.label} is told ${secret}`)
      assert.ok(!c.outDir.startsWith(r.w.dir), `${c.label} gives back into ${c.outDir}`)
      assert.deepEqual(c.extraDirs, [])
    }
    // Who writes the checks lets an error through, and who names the faults names wrong results.
    const asked = (label: string): string => r.calls.find((c) => c.label === label)?.prompt ?? ''
    assert.match(asked('checks'), /Any other error that the demand does not ask for goes through/)
    assert.match(asked('faults'), /a wrong result and not an error, unless the demand is that something is refused/)
    // The build is one commit and the checks are one over it, and the branch is at that.
    assert.deepEqual(sh(r.w.dir, 'log', '--format=%s', `${r.w.head}..HEAD`).split('\n'), ['Checks for: Slugs', 'feat: slugs'])
    assert.deepEqual(sh(r.w.dir, 'diff', '--name-only', r.w.head, 'HEAD').split('\n'), ['src/slug.mjs', TEST])
    assert.equal(r.result.head, headIn(r.w.dir))
    keptClean(r)
  })
}

test('a question ends it at the readings; the answer goes into every call after, and nothing is paid for twice', async () => {
  const first = await pair({ plays: { 'reading-build': () => ({ output: { ...READING, asks: ['are digits kept?'] } }) } })
  assert.deepEqual([first.result.stopPoint, first.result.questions, labels(first)], ['readings', ['Claude asks: are digits kept?'], ['reading-check', 'reading-build', 'compare']])
  keptClean(first)
  const next = await pair({ after: first, answers: [{ at: 'readings', text: 'Yes, digits are kept.' }] })
  assert.equal(next.result.status, 'complete', JSON.stringify(next.result))
  assert.deepEqual(labels(next), ['checks', 'implementer', 'faults'])
  for (const c of next.calls) assert.ok(c.prompt.includes('Yes, digits are kept.'), c.label)
  assert.match(String(next.result.account), /at readings: Yes, digits are kept\./)
  keptClean(next)
})
