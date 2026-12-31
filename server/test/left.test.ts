// What a run left to be ruled on, from its own result: held to the engine's rule of what its stop takes
// decisions on, bounded, and said to be not known where it cannot be read.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { runsFor } from '../../conductor/src/runs.ts'
import { decidable } from '../../engine/src/continue.ts'
import { LEFT_BYTES, LEFT_MOST, leftFor, leftIn, readLeft } from '../src/left.ts'
import type { EngineRun, GoRun, RunLeft } from '../src/types.ts'

type Run = Pick<EngineRun, 'script' | 'how' | 'next' | 'what' | 'stopPoint' | 'stoppedTask'>
const run = (over: Partial<Run> = {}): EngineRun => ({ script: 'sdd-task.js', how: 'returned', next: 'answer', what: 'stopped', stopPoint: 'ruler-review', stoppedTask: null, ...over }) as EngineRun
const known = (l: RunLeft): Extract<RunLeft, { known: true }> => (l.known ? l : assert.fail(l.why))

// In the forms the kit's scripts leave them (scripts/probes/kit-decide.mjs runs them).
const stopped = 'ruler-review'
const parked = [
  { id: 'spec:S1', severity: 'critical', file: 'a.ts', line: 4, summary: 'no test', fix: 'write one' },
  { id: 'gate-0-1', text: 'the gate failed' },
]
const escalated = [{ item: '[IC1]', text: 'which folder?', reason: 'the plan does not say' }, { item: 'spec:S2', text: 'two ways', severity: 'important' }, { item: '', text: 'no name' }]

test('what is decided on is what the engine takes a decision on, at every stop of every script', () => {
  let some = 0
  for (const name of ['sdd-task', 'sdd-wave', 'branch-review', 'brief'])
    for (const how of ['returned', 'capped', 'threw'] as const)
      for (const next of ['answer', 'new-wave', 'rule', null] as const)
        for (const stopPoint of ['implementer', 'ruler-concerns', 'ruler-review', 'fixer-r1', 'fixer-r2', 'fixer-pre', 'ruler', 'fixer', null])
          for (const left of [{ parked, escalated }, { parked: [], escalated: [] }, {}, { parked: 'x', escalated: [7] }]) {
            const stop = { ...left, ...(stopPoint === null ? {} : { stopped: stopPoint }) }
            const result = name === 'sdd-wave' ? { stop } : stop
            const engine = decidable(name, { how, next, outcome: { stopPoint }, result } as unknown as Parameters<typeof decidable>[1])
            const here = known(leftIn(run({ script: `${name}.js`, how, next, stopPoint }), result, null)).decide.map((d) => d.id)
            assert.deepEqual(here, engine ?? [], JSON.stringify([name, how, next, stopPoint, left]))
            if (here.length) some++
          }
  assert.equal(some, 4)
})

test('a finding is said in its own words, with where it is, its fix, what the ruler said, and its severity when there is one', () => {
  const l = known(leftIn(run(), { stopped, escalated, parked, problem: 'no way on' }, null))
  assert.deepEqual(l.decide, [{ id: 'IC1', text: 'which folder?\nThe ruler: the plan does not say', severity: null }, { id: 'spec:S2', text: 'two ways', severity: 'important' }])
  assert.deepEqual(l.others, [{ id: 'spec:S1', text: 'a.ts:4 no test\nFix: write one', severity: 'critical' }, { id: 'gate-0-1', text: 'the gate failed', severity: null }])
  assert.deepEqual([l.problem, l.more, l.asIs], ['no way on', 0, null])
})

test('what a wave parked, and what a fixer round left mixed, are only shown', () => {
  const wave = known(leftIn(run({ script: 'sdd-wave.js', next: 'new-wave', what: 'parked', stopPoint: null }), { status: 'parked', stop: { status: 'parked', parked } }, null))
  assert.deepEqual([wave.decide, wave.others.length], [[], 2])
  const fixer = known(leftIn(run({ stopPoint: 'fixer-r1' }), { status: 'stopped', stopped: 'fixer-r1', parked }, null))
  assert.deepEqual([fixer.decide, fixer.others.length], [[], 2])
})

test('a result that says another end than the journal is not gone by', () => {
  for (const [r, result] of [
    [run(), { stopped: 'ruler-concerns', escalated }],
    [run(), { escalated }],
    [run({ stopPoint: null }), { stopped, escalated }],
    [run(), { status: 'parked', stopped, escalated }],
    [run(), { status: 'complete', stopped, escalated }],
    [run({ script: 'sdd-wave.js' }), { status: 'stopped', stop: { stopped: 'implementer' } }],
    [run({ script: 'sdd-wave.js', stoppedTask: '3' }), { status: 'stopped', stop: { task: 4, stopped, escalated } }],
    [run({ script: 'sdd-wave.js', stoppedTask: '3' }), { status: 'stopped', stop: { stopped, escalated } }],
    [run({ script: 'sdd-wave.js', next: 'new-wave', what: 'parked', stopPoint: null, stoppedTask: '3' }), { status: 'parked', stop: { task: 4, status: 'parked', parked } }],
    [run({ script: 'sdd-wave.js', next: 'new-wave', what: 'parked', stopPoint: null }), { status: 'stopped', stop: {} }],
  ] as [EngineRun, object][]) {
    const l = leftIn(r, result, null)
    assert.match(l.known ? 'known' : l.why, /does not say the end/, JSON.stringify(result))
  }
})

test('a finding that comes twice with other words is not clear, also past where it is cut for the page; the same one twice is one', () => {
  const long = (end: string): object => ({ item: 'S1', text: `${'x'.repeat(3000)}${end}` })
  assert.equal(known(leftIn(run(), { stopped, escalated: [long('a'), long('a')] }, null)).decide.length, 1)
  const l = leftIn(run(), { stopped, escalated: [long('a'), long('b')] }, null)
  assert.match(l.known ? 'known' : l.why, /S1 comes twice, with other words/)
  assert.equal(known(leftIn(run({ script: 'sdd-wave.js', stoppedTask: '3' }), { status: 'stopped', stop: { task: 3, stopped, escalated } }, null)).decide.length, 2)
})

test('it is bounded in number: more to rule on than that is not offered, and more to show is counted', () => {
  const many = (n: number): object[] => Array.from({ length: n }, (_, i) => ({ item: `S${i}`, id: `S${i}`, text: 'x'.repeat(3000) }))
  const l = known(leftIn(run(), { stopped, escalated: many(LEFT_MOST), parked: many(LEFT_MOST + 3) }, null))
  assert.deepEqual([l.decide.length, l.others.length, l.more], [LEFT_MOST, LEFT_MOST, 3])
  assert.match(l.decide[0]?.text ?? '', /^x{2000} \(cut here\)$/)
  const over = leftIn(run(), { stopped, escalated: many(LEFT_MOST + 1) }, null)
  assert.match(over.known ? '' : over.why, /at most 50/)
  assert.equal(leftIn(run(), { stopped, escalated: [{ item: 'a=b' }] }, null).known, false)
})

const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const minors = { verdict: 'fixes', stopped: 'minorsOnly', residual: [{ id: 'B1', severity: 'minor', summary: 'a name' }] }

function folder(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-left-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('a review may be made again as it is where the conductor says that its args are the same, and nowhere else', async (t) => {
  const data = folder(t)
  const repo = path.join(data, 'repo')
  fs.mkdirSync(path.join(data, 'engine-runs'), { recursive: true })
  fs.mkdirSync(repo)
  const said: boolean[] = []
  for (const [i, [result, args, checkedOut]] of ([
    [{ ...minors, reviewedSha: HEAD }, { head: HEAD }, null],
    [{ ...minors, reviewedSha: HEAD }, { head: HEAD.slice(0, 12) }, null],
    [minors, { head: HEAD }, null],
    [{ ...minors, reviewedSha: OTHER }, { head: HEAD }, null],
    [{ ...minors, reviewedSha: HEAD, fixCommits: [{ sha: OTHER }] }, { head: HEAD }, null],
    [{ ...minors, reviewedSha: HEAD }, {}, null],
    [{ ...minors, reviewedSha: HEAD }, null, null],
    [{ ...minors, reviewedSha: HEAD }, { head: HEAD }, OTHER],
  ] as [Record<string, unknown>, object | null, string | null][]).entries()) {
    const runId = `en_0000000${i}00000000`
    const runDir = path.join(data, `run-${i}`)
    fs.mkdirSync(runDir)
    const outcome = { what: 'stopped', stopPoint: 'minorsOnly', head: result.reviewedSha, residual: 1, ...(checkedOut ? { checkedOut } : {}) }
    const lines = [{ type: 'run_start', runId, script: 'C:/kit/branch-review.js' }, { type: 'preflight_ok' }, { type: 'run_end', how: 'returned', next: 'fresh-review', outcome }]
    fs.writeFileSync(path.join(runDir, 'journal.jsonl'), lines.map((l, n) => `${JSON.stringify({ seq: n + 1, t: '2026-12-30T12:00:00Z', ...l })}\n`).join(''))
    fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(result))
    if (args) fs.writeFileSync(path.join(runDir, 'args.json'), JSON.stringify(args))
    fs.writeFileSync(path.join(data, 'engine-runs', `${runId}.json`), JSON.stringify({ runId, repo, runDir, lock: path.join(data, 'none') }))
    const l = known(await readLeft(run({ script: 'branch-review.js', next: 'fresh-review', stopPoint: 'minorsOnly' }), runDir))
    assert.equal(l.others[0]?.text, 'a name')
    said.push(l.asIs === true)
  }
  const runs = runsFor(repo, { data, isAlive: () => false })
  assert.ok(runs.known)
  const conductor = [...runs.value].sort((a, b) => (a.runId < b.runId ? -1 : 1)).map((r) => (r as unknown as { review?: { args: string } }).review?.args === 'same')
  assert.deepEqual(said, conductor)
  assert.deepEqual(said, [true, true, true, false, false, false, false, false])
})

test('what is asked goes with what was left: each finding once and no other, or a review whose args are good; and a changed finding reads as another', async (t) => {
  const dir = folder(t)
  const write = (result: object): void => fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result))
  const ask = (...items: string[]): GoRun => ({ run: 'en_x', decisions: items.map((item) => ({ item, decision: 'fix', reason: 'r' })) })
  const of = async (what: GoRun, r: EngineRun | null = run(), at: string | null = dir): Promise<string> => {
    const l = await leftFor(r, at, what)
    return 'why' in l ? `no: ${l.why}` : l.left
  }
  assert.match(await of(ask('IC1')), /^no: .*not there/)
  write({ stopped, escalated })
  const first = await of(ask('spec:S2', 'IC1'))
  assert.doesNotMatch(first, /^no/)
  for (const bad of [ask('IC1'), ask('IC1', 'spec:S2', 'S3'), ask('IC1', 'S3')]) assert.match(await of(bad), /^no: the decisions are not one for each/)
  write({ stopped, escalated: [{ ...escalated[0], text: 'which file?' }, escalated[1]] })
  const second = await of(ask('spec:S2', 'IC1'))
  assert.ok(!second.startsWith('no') && second !== first)
  // What is compared is the file, not the words as they were cut for the page.
  const long = (end: string): object => ({ stopped, escalated: [{ item: 'IC1', text: `${'x'.repeat(3000)}${end}` }] })
  write(long('a'))
  const cut = await of(ask('IC1'))
  write(long('b'))
  assert.ok(!cut.startsWith('no') && (await of(ask('IC1'))) !== cut)
  assert.match(await of(ask('IC1'), run(), null), /^no: .*not known here/)
  assert.match(await of(ask('IC1'), null), /^no/)
  const review = run({ script: 'branch-review.js', next: 'fresh-review', stopPoint: 'minorsOnly' })
  write({ ...minors, reviewedSha: HEAD })
  fs.writeFileSync(path.join(dir, 'args.json'), JSON.stringify({ head: HEAD }))
  fs.writeFileSync(path.join(dir, 'journal.jsonl'), `${JSON.stringify({ type: 'run_end', outcome: {} })}\n`)
  const same = await of({ run: 'en_x' }, review)
  write({ ...minors, reviewedSha: HEAD, concerns: ['one more'] })
  assert.ok(!same.startsWith('no') && (await of({ run: 'en_x' }, review)) !== same)
  fs.rmSync(path.join(dir, 'args.json'))
  assert.match(await of({ run: 'en_x' }, review), /^no: .*not made again with the args it has/)
  // A new wave reads its tasks and the lines it carries from there.
  const parkedWave = run({ script: 'sdd-wave.js', next: 'new-wave', what: 'parked', stopPoint: null, stoppedTask: '3' })
  const wave = (carried: string[]): object => ({ status: 'parked', stop: { task: 3, status: 'parked', parked }, tasks: [{ task: 3, status: 'parked' }], carried })
  write(wave([]))
  const none = await of({ run: 'en_x' }, parkedWave)
  write(wave(['a line']))
  const some = await of({ run: 'en_x' }, parkedWave)
  assert.ok(none !== '' && ![none, some].some((l) => l.startsWith('no')) && some !== none)
  assert.match(await of({ run: 'en_x' }, { ...parkedWave, stoppedTask: '4' }), /^no: .*does not say the end/)
  // A run whose way on is as it is, and that left no result, is read for nothing.
  assert.equal(await of({ run: 'en_x' }, run({ how: 'threw', next: null }), null), '')
})

test('a result that is not there, broken, no object, too large or a folder is said and gives nothing', async (t: TestContext) => {
  const dir = folder(t)
  const file = path.join(dir, 'result.json')
  const why = async (): Promise<string> => {
    const l = await readLeft(run(), dir)
    return l.known ? 'known' : l.why
  }
  assert.match(await why(), /not there/)
  for (const text of ['{nope', '']) {
    fs.writeFileSync(file, text)
    assert.match(await why(), /could not be read/)
  }
  for (const text of ['[]', 'null', '7']) {
    fs.writeFileSync(file, text)
    assert.match(await why(), /not in a form/)
  }
  fs.writeFileSync(file, ' '.repeat(LEFT_BYTES + 1))
  assert.match(await why(), /over 4 MB/)
  fs.writeFileSync(file, JSON.stringify({ stopped, parked }))
  assert.equal(await why(), 'known')
  fs.rmSync(file)
  fs.mkdirSync(file)
  assert.notEqual(await why(), 'known')
})
