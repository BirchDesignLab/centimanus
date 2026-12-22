import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { JOURNAL_FILE, keyOf, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { ruleFor, run } from '../src/runtime.ts'
import type { RunEnd, RunSpec, SeatMap } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import type { Seat, SeatRequest } from '../src/seats/types.ts'
import { guard, repo, sh } from './helpers.ts'
import type { Repo } from './helpers.ts'

const FIXTURES = path.join(import.meta.dirname, 'fixtures')
const fixture = (name: string) => path.join(FIXTURES, name)

type Ran = { end: RunEnd; lines: Line[]; dir: string; of: (type: string) => Line[]; logs: string[] }

async function go(script: string, o: Partial<RunSpec> & { reply?: (req: SeatRequest, nth: number) => FakeReply } = {}): Promise<Ran> {
  const dir = o.runDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'engine-run-'))
  const seats: Record<string, Seat> = o.seats ?? { claude: fakeSeat('claude', o.reply ?? (() => ({ output: 'ok' }))) }
  const end = await run({
    runId: 'en_test', script: fixture(script), args: {}, argsFile: null, seats, seatMap: {}, cap: 50, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: () => {},
    ...o,
  })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const of = (type: string) => lines.filter((l) => l.type === type)
  return { end, lines, dir, of, logs: of('log').map((l) => String(l.message)) }
}

test('a run is written down from its start to its end, each paid call reserved before it starts', async () => {
  const r = await go('labels.js', { args: { labels: ['a'] }, reply: () => ({ output: 'ok', session: 's-1' }) })
  assert.deepEqual(r.end, { how: 'returned', result: ['ok', 'ok'] })
  assert.deepEqual(r.lines.map((l) => l.seq), r.lines.map((_, i) => i + 1))
  assert.deepEqual(r.lines.map((l) => l.type), [
    'run_start', 'workflow_start',
    'agent_reserved', 'agent_start', 'agent_session', 'agent_end',
    'agent_reserved', 'agent_start', 'agent_session', 'agent_end',
    'workflow_end', 'run_end',
  ])
  const start = r.lines[0] as Line
  assert.equal(start.runId, 'en_test')
  assert.equal(start.cap, 50)
  assert.equal(start.pid, process.pid)
  assert.match(String(start.scriptHash), /^[0-9a-f]{16}$/)
  const reserved = r.of('agent_reserved')[0] as Line
  assert.equal(reserved.label, 'a')
  assert.equal(reserved.phase, 'Ask')
  assert.equal(reserved.seat, 'claude')
  assert.equal(reserved.model, 'opus')
  assert.equal(reserved.effort, 'high')
  assert.equal(reserved.attempt, 1)
  assert.ok(String(reserved.outDir).startsWith(r.dir))
  assert.equal(r.of('agent_reserved')[1]?.label, 'agent-2', 'a call with no label is named by its place')
  const ended = r.of('agent_end')[0] as Line
  assert.equal(ended.key, reserved.key)
  assert.equal(ended.ok, true)
  assert.equal(ended.usageKnown, true)
  assert.equal(ended.output, 'ok')
  assert.equal(r.of('agent_session')[0]?.session, 's-1')
  assert.equal(r.lines.at(-1)?.how, 'returned')
  // The result is kept whole, and it was there before the last line was written.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.dir, 'result.json'), 'utf8')), ['ok', 'ok'])
})

test('a seat map picks by label, then by the longest prefix, then the default', async () => {
  const map: SeatMap = { default: { seat: 'claude' }, rules: { review: { seat: 'codex', effort: 'medium' }, 're-*': { seat: 'claude', model: 'haiku' }, 're-review*': { seat: 'codex', model: 'gpt-x' } } }
  assert.deepEqual(ruleFor(map, 'review'), { seat: 'codex', effort: 'medium' })
  assert.deepEqual(ruleFor(map, 're-review-r1'), { seat: 'codex', model: 'gpt-x' })
  assert.deepEqual(ruleFor(map, 're-run'), { seat: 'claude', model: 'haiku' })
  assert.deepEqual(ruleFor(map, 'reviewer'), { seat: 'claude' })
  assert.deepEqual(ruleFor({}, 'anything'), { seat: 'claude' })

  const claude = fakeSeat('claude', () => ({ output: 'c' }))
  const codex = fakeSeat('codex', () => ({ output: 'x' }))
  const r = await go('labels.js', { args: { labels: ['review', 're-review-r1', 're-run', 'gate'] }, seats: { claude, codex }, seatMap: map })
  assert.deepEqual(r.end, { how: 'returned', result: ['x', 'x', 'c', 'c', 'c'] })
  const picked = r.of('agent_reserved').map((l) => [l.label, l.seat, l.model, l.effort])
  assert.deepEqual(picked, [
    // A seat that is not Claude does not take the script's Claude model; a rule's effort wins.
    ['review', 'codex', undefined, 'medium'],
    ['re-review-r1', 'codex', 'gpt-x', 'high'],
    ['re-run', 'claude', 'haiku', 'high'],
    ['gate', 'claude', 'opus', 'high'],
    ['agent-5', 'claude', undefined, undefined],
  ])
  assert.deepEqual(codex.calls.map((c) => c.label), ['review', 're-review-r1'])
})

test('a seat map that names a seat that does not exist stops at precondition, and nothing is reserved', async () => {
  const claude = fakeSeat('claude', () => ({ output: 'c' }))
  const r = await go('labels.js', { args: { labels: ['review'] }, seats: { claude }, seatMap: { rules: { review: { seat: 'codex' } } } })
  assert.equal(r.end.how, 'precondition')
  assert.deepEqual(r.lines.map((l) => l.type), ['run_start', 'preflight_failed', 'run_end'])
  assert.match(String((r.of('preflight_failed')[0]?.reasons as string[])[0]), /"review".*"codex"/)
  assert.equal(r.lines.at(-1)?.how, 'precondition')
  assert.equal(claude.calls.length, 0)
})

test('the cap reached inside parallel: the run ends capped, no branch is handed a null, nothing starts past the cap', async () => {
  const seat = fakeSeat('claude', (req) => ({ output: `${req.label} done`, afterMs: 20 }))
  const r = await go('cap-race.js', { seats: { claude: seat }, cap: 2 })
  assert.deepEqual(r.end, { how: 'capped' })
  // Two branches competed for the last attempt: one got it, and only two calls were ever made.
  assert.deepEqual(seat.calls.map((c) => c.label), ['first', 'left'])
  assert.equal(r.of('agent_reserved').length, 2)
  assert.equal(r.of('agent_end').length, 2, 'the call already started came back and is in the books')
  // The branch that got its call heard its real answer. The other heard nothing: not a null.
  assert.deepEqual(r.logs, ['first got "first done"', 'left got "left done"'])
  assert.deepEqual(r.of('capped').map((l) => l.cap), [2])
  const types = r.lines.map((l) => l.type)
  assert.ok(types.indexOf('capped') < types.lastIndexOf('agent_end'), 'the cap was written when it was met, not at the end')
  assert.equal(r.lines.at(-1)?.type, 'run_end')
  assert.equal(r.lines.at(-1)?.how, 'capped')
  assert.equal(fs.existsSync(path.join(r.dir, 'result.json')), false, 'a capped run has no result')
})

test('a cap met with nothing in flight still ends the run', async () => {
  const r = await go('labels.js', { args: { labels: ['a', 'b', 'c'] }, cap: 2 })
  assert.deepEqual(r.end, { how: 'capped' })
  assert.equal(r.of('agent_reserved').length, 2)
  assert.equal(r.lines.at(-1)?.how, 'capped')
})

test('a branch of parallel that the script makes throw becomes a null and does not take the others down', async () => {
  const r = await go('branch-throws.js', { reply: (req) => ({ output: req.label, afterMs: 10 }) })
  assert.deepEqual(r.end, { how: 'returned', result: ['a', null, 'b'] })
  assert.deepEqual(r.logs, ['a parallel branch threw: the script threw this'])
  assert.equal(r.of('agent_end').length, 2)
})

test('a failed agent returns nothing to the script, and its error is in the journal', async () => {
  const r = await go('labels.js', { args: { labels: ['a'] }, reply: (req) => (req.label === 'a' ? { fail: 'it broke', usage: null } : { output: 'ok' }) })
  assert.deepEqual(r.end, { how: 'returned', result: [null, 'ok'] })
  const ended = r.of('agent_end')[0] as Line
  assert.equal(ended.ok, false)
  assert.equal(ended.error, 'it broke')
  assert.equal(ended.output, null)
  // Unknown usage is unknown, not zero.
  assert.equal(ended.usageKnown, false)
  assert.equal(ended.usage, null)
})

test('a seat that breaks is a failed call, not a throw into the script', async () => {
  const broken: Seat = { name: 'claude', run: () => Promise.reject(new Error('no such program')) }
  const r = await go('labels.js', { args: { labels: [] }, seats: { claude: broken } })
  assert.deepEqual(r.end, { how: 'returned', result: [null] })
  assert.match(String(r.of('agent_end')[0]?.error), /the seat broke: no such program/)
})

test('a seat that reports denials ends with them counted', async () => {
  const r = await go('labels.js', { args: { labels: ['a'] }, reply: (req) => ({ output: 'ok', denials: req.label === 'a' ? 2 : 0 }) })
  assert.deepEqual(r.of('agent_end').map((l) => [l.ok, l.denials]), [[true, 2], [true, 0]])
})

test('a script that throws: the run ends "threw" and the error is kept', async () => {
  const r = await go('throws.js')
  assert.equal(r.end.how, 'threw')
  assert.equal(r.of('workflow_end')[0]?.how, 'threw')
  assert.equal(r.lines.at(-1)?.how, 'threw')
  assert.match(String(r.lines.at(-1)?.error), /the script gave up/)
  assert.match(JSON.parse(fs.readFileSync(path.join(r.dir, 'result.json'), 'utf8')).error, /the script gave up/)
})

test('two runs of the same child script do not share a trail or a key', async () => {
  const r = await go('parent.js', { args: { child: fixture('child.js') } })
  assert.deepEqual(r.end, { how: 'returned', result: ['ok', 'ok'] })
  assert.deepEqual(r.of('workflow_start').map((l) => [l.trail, l.task]), [['parent', undefined], ['parent/child#1', 1], ['parent/child#2', 2]])
  assert.deepEqual(r.of('workflow_end').map((l) => [l.trail, l.how]), [['parent/child#1', 'returned'], ['parent/child#2', 'returned'], ['parent', 'returned']])
  assert.deepEqual(r.of('phase').map((l) => [l.trail, l.title]), [['parent', 'Children']])
  const keys = r.of('agent_reserved').map((l) => l.key)
  assert.equal(new Set(keys).size, 2, 'the same label and prompt, in two children, are two calls')
})

test('a call the script did not wait for is still in the books before the run ends', async () => {
  const r = await go('unawaited.js', { reply: () => ({ output: 'late', afterMs: 30 }) })
  assert.deepEqual(r.end, { how: 'returned', result: 'left early' })
  const types = r.lines.map((l) => l.type)
  assert.ok(types.indexOf('agent_end') > 0 && types.indexOf('agent_end') < types.indexOf('run_end'))
})

test('a call that never comes back leaves a reservation and a start, and no end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-run-'))
  const seat = fakeSeat('claude', () => ({ never: true }))
  const running = run({ runId: 'en_test', script: fixture('throws.js'), args: {}, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: () => {} })
  const first = await Promise.race([running.then(() => 'ended'), new Promise((done) => setTimeout(() => done('still running'), 80))])
  assert.equal(first, 'still running')
  // What the inbox would find if the engine died here.
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  assert.deepEqual(lines.map((l) => l.type), ['run_start', 'workflow_start', 'agent_reserved', 'agent_start'])
  assert.equal(typeof lines[3]?.pid, 'number')
  assert.ok(fs.existsSync(path.join(String(lines[2]?.outDir), 'events.jsonl')), "the seat's output file is there while it runs")
})

test('the fake seat can write a file, as an agent would', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-fake-'))
  const file = path.join(dir, 'made', 'report.md')
  const r = await go('labels.js', { args: { labels: [] }, reply: () => ({ output: 'ok', write: { file, text: 'done' } }) })
  assert.equal(r.end.how, 'returned')
  assert.equal(fs.readFileSync(file, 'utf8'), 'done')
})

// ---------- where the tree stood ----------
// A guarded run of labels.js in a throwaway checkout: two calls, or one more for each further label.
async function inCheckout(r: Repo, labels: string[], reply: (req: SeatRequest, nth: number) => FakeReply, o: Partial<RunSpec> = {}): Promise<Ran & { said: string[] }> {
  const said: string[] = []
  const got = await go('labels.js', { args: { labels }, reply, cwd: r.dir, runDir: r.runDir, guard: guard(r.data), say: (l) => said.push(l), ...o })
  assert.equal(got.end.how, 'returned', JSON.stringify([got.end, said]))
  return { ...got, said }
}
const trees = (r: Ran) => r.of('agent_reserved').map((l) => l.tree)

test("each call's first reservation says where the tree stood as the call began: a commit between two calls is on the second", async () => {
  const r = repo()
  let next = ''
  const got = await inCheckout(r, ['a'], (_req, nth) => {
    if (nth === 1) {
      fs.writeFileSync(path.join(r.dir, 'a.txt'), 'a\n')
      sh(r.dir, 'add', 'a.txt')
      sh(r.dir, 'commit', '-q', '-m', 'a')
      next = sh(r.dir, 'rev-parse', 'HEAD')
    }
    return { output: 'ok' }
  })
  assert.notEqual(next, r.head)
  assert.deepEqual(trees(got), [{ head: r.head, changed: 0 }, { head: next, changed: 0 }])
})

test('a changed file and an untracked one before a call are counted on its line', async () => {
  const r = repo()
  const got = await inCheckout(r, ['a', 'b'], (_req, nth) => {
    if (nth === 1) fs.writeFileSync(path.join(r.dir, 'README.md'), 'changed\n')
    if (nth === 2) fs.writeFileSync(path.join(r.dir, 'new.txt'), 'new\n')
    return { output: 'ok' }
  })
  assert.deepEqual(trees(got), [0, 1, 2].map((changed) => ({ head: r.head, changed })))
})

test('a tree that cannot be read is null on each such line, the run completes, and the log says so once', async () => {
  const r = repo()
  const got = await inCheckout(r, ['a', 'b'], (_req, nth) => {
    // git status refuses an index like this; HEAD can still be read.
    if (nth === 1) fs.writeFileSync(path.join(r.dir, '.git', 'index'), 'not an index')
    return { output: 'ok' }
  })
  assert.deepEqual(got.end, { how: 'returned', result: ['ok', 'ok', 'ok'] })
  assert.deepEqual(trees(got), [{ head: r.head, changed: 0 }, null, null])
  assert.equal(got.logs.filter((m) => /tree could not be read/.test(m)).length, 1, JSON.stringify(got.logs))
  assert.equal(got.said.filter((m) => /tree could not be read/.test(m)).length, 1)
})

test('each attempt of a call says where the tree stood as it began', async () => {
  const r = repo()
  const got = await inCheckout(r, ['a'], (_req, nth) => (nth === 1 ? { unstarted: true } : { output: 'ok' }))
  assert.deepEqual(got.of('agent_reserved').map((l) => [l.label, l.attempt, 'tree' in l]), [['a', 1, true], ['a', 2, true], ['agent-2', 1, true]])
})

test('a run with no guard writes no tree', async () => {
  const r = repo()
  const got = await go('labels.js', { args: { labels: ['a'] }, cwd: r.dir, runDir: r.runDir })
  assert.equal(got.of('agent_reserved').length, 2)
  assert.ok(got.of('agent_reserved').every((l) => !('tree' in l)))
})

// ---------- one call changed (a branch) ----------
// labels.js asks the same words twice under one label: two calls, told apart by their key alone.
const keyA = (nth: number): string => keyOf('labels', 'a', 'say a', nth)

test('a rule for one call, by its key, is looked at before the labels; a call with another key, or none, is ruled by label', () => {
  const map: SeatMap = { default: { seat: 'claude' }, rules: { a: { seat: 'claude', model: 'opus' } }, calls: { k1: { seat: 'codex', model: 'gpt-x' } } }
  assert.deepEqual(ruleFor(map, 'a', 'k1'), { seat: 'codex', model: 'gpt-x' })
  assert.deepEqual(ruleFor(map, 'a', 'k2'), { seat: 'claude', model: 'opus' })
  assert.deepEqual(ruleFor(map, 'a'), { seat: 'claude', model: 'opus' })
})

test('two calls with one label: only the one whose key is named moves to the other vendor', async () => {
  const claude = fakeSeat('claude', () => ({ output: 'c' }))
  const codex = fakeSeat('codex', () => ({ output: 'x' }))
  const r = await go('labels.js', { args: { labels: ['a', 'a'] }, seats: { claude, codex }, seatMap: { calls: { [keyA(1)]: { seat: 'codex', model: 'gpt-x', effort: 'low' } } } })
  assert.deepEqual(r.end, { how: 'returned', result: ['c', 'x', 'c'] })
  assert.deepEqual(r.of('agent_reserved').map((l) => [l.label, l.seat, l.model, l.effort]).slice(0, 2), [['a', 'claude', 'opus', 'high'], ['a', 'codex', 'gpt-x', 'low']])
})

test("a prompt named for one call is what its seat is sent, with the engine's own notes after it; the journal's key stays the script's", async () => {
  const claude = fakeSeat('claude', () => ({ output: 'c' }))
  const r = await go('labels.js', { args: { labels: ['a', 'a'] }, seats: { claude }, seatMap: { calls: { [keyA(1)]: { seat: 'claude', prompt: 'say it another way' } } } })
  assert.deepEqual(claude.calls.map((c) => c.prompt.split('\n')[0]), ['say a', 'say it another way', 'no label'])
  assert.match(claude.calls[1]?.prompt ?? '', /never encode, split or disguise a value/)
  assert.deepEqual(r.of('agent_reserved').map((l) => l.key).slice(0, 2), [keyA(0), keyA(1)])
})

test('a changed call on a seat that does not exist stops at precondition though no guard looks, and nothing is reserved', async () => {
  const claude = fakeSeat('claude', () => ({ output: 'c' }))
  const r = await go('labels.js', { args: { labels: ['a'] }, seats: { claude }, seatMap: { calls: { [keyA(0)]: { seat: 'codex', model: 'gpt-x' } } } })
  assert.equal(r.end.how, 'precondition')
  assert.equal(r.of('agent_reserved').length, 0)
  assert.match(String((r.of('preflight_failed')[0]?.reasons as string[])[0]), /changed call.*"codex"/)
})
