// A script of the engine's own (runtime.ts, Own): free steps beside its calls, and a folder of its own for each
// call. The seats and the steps are stand-ins, and nothing is paid for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { clearReport, journalSays, openSteps } from '../src/checkout.ts'
import { resultsOf } from '../src/continue.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { wrapScript } from '../src/load.ts'
import { run } from '../src/runtime.ts'
import type { Own, RunEnd, RunSpec, StepContext, StepEnd } from '../src/runtime.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { guard, repo, tmp } from './helpers.ts'

const scriptOf = (body: string): string => {
  const file = path.join(tmp('engine-script-'), 's.js')
  fs.writeFileSync(file, `export const meta = {\n  name: 's',\n}\n${body}\n`)
  return file
}
type Act = (name: string, input: unknown, c: StepContext) => StepEnd | Promise<StepEnd>
type Ran = { end: RunEnd; lines: Line[]; of: (type: string) => Line[]; logs: string; seat: FakeSeat; did: string[]; ends: number; data: string; elsewhere: string }
let nth = 0
async function go(body: string, act: Act, o: { reply?: (req: SeatRequest, n: number) => FakeReply; own?: boolean; over?: Partial<RunSpec>; aside?: boolean; end?: () => string[] } = {}): Promise<Ran> {
  const r = repo()
  const runId = `en_s${++nth}`
  const dir = path.join(r.dir, 'sandbox', 'engine', runId)
  const elsewhere = repo().dir
  const seat = fakeSeat('claude', o.reply ?? (() => ({ output: 'ok' })))
  const did: string[] = []
  let ends = 0
  const own: Own = {
    step: async (name, input, c) => {
      did.push(name)
      return act(name, input, c)
    },
    place: (name) => ({ cwd: name.startsWith('away') ? elsewhere : r.dir, writable: !name.includes('read'), ...(o.aside ? { aside: true } : {}) }),
    end: () => {
      ends += 1
      return o.end?.() ?? []
    },
  }
  const end = await run({
    runId, script: scriptOf(body), args: {}, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 5, runDir: dir, cwd: r.dir, extraDirs: [r.data], timeoutMs: 5000, say: () => {},
    guard: guard(r.data), ...(o.own === false ? {} : { own }), ...o.over,
  })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const of = (type: string) => lines.filter((l) => l.type === type)
  return { end, lines, of, logs: of('log').map((l) => String(l.message)).join('\n'), seat, did, ends, data: r.data, elsewhere }
}
const known = (output: unknown): StepEnd => ({ output, known: true })

test('every other script is wrapped as it always was, and is handed no step', async () => {
  const src = "export const meta = {\n  name: 's',\n}\nreturn 1\n"
  assert.equal(wrapScript(src), "export const meta = {\n  name: 's',\n}\nexport default async function __wf__(agent, parallel, phase, log, args, workflow, pipeline) {\nreturn 1\n\n}\n")
  assert.match(wrapScript(src, true), /\(agent, parallel, phase, log, args, workflow, pipeline, step\)/)
  const plain = await go("return [typeof step, await agent('p', { label: 'away' })]", () => known(1), { own: false })
  assert.deepEqual(plain.end, { how: 'returned', result: ['undefined', 'ok'] })
  assert.deepEqual([plain.seat.calls[0]?.extraDirs, 'cwd' in (plain.of('agent_reserved')[0] as Line), plain.ends], [[plain.data], false, 0])
  // Nor is a script that one of the engine's own starts.
  const inner = await go(`return [typeof step, await workflow({ scriptPath: ${JSON.stringify(scriptOf('return typeof step'))} })]`, () => known(1))
  assert.deepEqual(inner.end, { how: 'returned', result: ['function', 'undefined'] })
})

test('a step is free, is in the journal from its start to its end, and is asked what it was given', async () => {
  const given: unknown[] = []
  const r = await go("return [await step('one', { a: 1 }), await step('away two')]", (name, input, c) => {
    given.push(input)
    c.started(77, 'npm test', 'there')
    c.log(`${name} says`)
    return known(name)
  }, { over: { cap: 1 } })
  assert.deepEqual(r.end, { how: 'returned', result: ['one', 'away two'] })
  assert.deepEqual(given, [{ a: 1 }, null])
  assert.equal(r.of('agent_reserved').length, 0)
  assert.equal(r.logs, 'one says\naway two says')
  const [start, second] = r.of('step_start')
  assert.deepEqual([start?.name, second?.cwd], ['one', r.elsewhere])
  const ran = r.of('step_process')[0]
  assert.deepEqual([ran?.pid, ran?.command, ran?.cwd, ran?.key === start?.key], [77, 'npm test', 'there', true])
  assert.deepEqual([r.of('step_end')[0]?.known, r.of('step_end')[0]?.output], [true, 'one'])
  assert.deepEqual(openSteps(r.lines), [])
})

test('each call has the folder and the pen its place says, and no other folder is told to it', async () => {
  const r = await go("await agent('p', { label: 'away' })\nawait agent('q', { label: 'read' })\nreturn 1", () => known(1))
  assert.deepEqual(r.seat.calls.map((c) => [c.cwd === r.elsewhere, c.writable, c.extraDirs]), [[true, true, []], [false, false, []]])
  assert.equal(r.of('agent_reserved')[0]?.cwd, r.elsewhere)
})

test('with a place aside no path of the run is told to the seat, and what it wrote is in the run all the same', async () => {
  const r = await go("await agent('p', { label: 'away' })\nreturn 1", () => known(1), { aside: true, reply: (q) => ({ output: 'ok', write: { file: path.join(q.outDir, 'last.json'), text: 'its answer' } }) })
  const { aside, outDir } = r.of('agent_reserved')[0] as { aside?: string; outDir?: string } & Line
  assert.equal(r.seat.calls[0]?.outDir, aside)
  assert.ok(!JSON.stringify(r.seat.calls[0]).includes('en_s'), 'neither the run nor its folder')
  assert.equal(fs.readFileSync(path.join(String(outDir), 'last.json'), 'utf8'), 'its answer')
  assert.match(fs.readFileSync(path.join(String(outDir), 'events.jsonl'), 'utf8'), /result/)
  assert.equal(fs.existsSync(String(aside)), false)
})

const MIXED = "const a = await step('a')\nconst b = await agent('p', { label: 'b' })\nconst c = await step('c', { a, b })\nconst d = await agent('q', { label: 'd' })\nreturn [a, b, c, d]"
test('a run that goes on is answered steps and calls alike, up to the first that is not known', async () => {
  const first = await go(MIXED, (name) => (name === 'c' ? { output: 'half', known: false } : known(name)))
  const had = resultsOf(first.lines)
  assert.deepEqual([had.results.size, had.bad.size], [3, 1], 'what is not known is no answer, and is counted')
  const next = await go(MIXED, (name) => known(`${name} again`), { over: { follows: 'en_s', replay: new Map(had.results) } })
  assert.deepEqual(next.did, ['c'])
  assert.deepEqual(next.end, { how: 'returned', result: ['a', 'ok', 'c again', 'ok'] })
  assert.equal(next.seat.calls.length, 1, 'the call after it is paid for again')
  assert.match(next.logs, /from the step "c" on, every call runs/)
  // And the run after that has all of it.
  const all = await go(MIXED, () => known('no'), { over: { follows: 'en_s', replay: resultsOf(next.lines).results } })
  assert.deepEqual([all.did, all.seat.calls.length, all.end], [[], 0, next.end])
})

test('a step asked with other input is done, and one to be done anew is neither answered nor failed', async () => {
  const r = await go("return [await step('a', 1), await step('a', 1), await step('b')]", (name) => ({ output: name, known: true, ...(name === 'b' ? { anew: true } : {}) }))
  const had = resultsOf(r.lines)
  assert.deepEqual([had.results.size, had.bad.size, new Set(r.of('step_end').map((l) => l.key)).size], [2, 0, 3])
  const other = await go("return await step('a', 2)", () => known('new'), { over: { follows: 'en_s', replay: had.results } })
  assert.deepEqual(other.end, { how: 'returned', result: 'new' })
})

test('a step that throws is not known, and the script is told', async () => {
  const r = await go("return await step('a')", () => {
    throw new Error('git would not')
  })
  assert.deepEqual(r.end, { how: 'returned', result: { failed: 'git would not' } })
  assert.deepEqual([r.of('step_end')[0]?.known, r.of('step_end')[0]?.error], [false, 'git would not'])
})

test('a run that is stopped in a step waits for it, keeps what it came to, and tells the script nothing', async () => {
  const stop = new AbortController()
  let after = false
  const r = await go("await step('a')\nawait step('b')\nreturn 1", async (_name, _input, c) => {
    setTimeout(() => stop.abort(), 20)
    await new Promise((done) => c.signal.addEventListener('abort', done))
    await new Promise((done) => setTimeout(done, 30))
    after = true
    return { output: 'cut', known: false }
  }, { over: { signal: stop.signal }, end: () => (after ? ['all is back'] : ['too early']) })
  assert.equal(r.end.how, 'interrupted')
  assert.deepEqual([r.did, r.ends, r.of('step_end')[0]?.output], [['a'], 1, 'cut'])
  assert.match(r.logs, /all is back/)
  assert.equal(r.lines.at(-1)?.type, 'run_end')
})

test('the end is asked for however the run ends, and one that fails is said', async () => {
  for (const [body, how] of [['return 1', 'returned'], ["throw new Error('x')", 'threw'], ["await agent('a', { label: 'a' })\nawait agent('b', { label: 'b' })\nreturn 1", 'capped']] as const) {
    const r = await go(body, () => known(1), { over: { cap: 1 }, end: () => {
      throw new Error('no git')
    } })
    assert.deepEqual([r.end.how, r.ends], [how, 1])
    assert.match(r.logs, /could not be looked at: no git/)
  }
})

test('a process that a step could not end keeps the checkout, and clear names it', async () => {
  const r = await go("return await step('a')", (_n, _i, c) => {
    c.started(4242, 'npm test', 'the folder')
    return { output: null, known: false, unended: true }
  })
  assert.equal(r.ends, 0, 'nothing is put away under a process that may still be at work')
  assert.match(r.logs, /the checkout is not given back: 1 process\(es\) the engine could not end/)
  const left = await clearReport(r.data, `en_s${nth}`)
  assert.ok(left && !('failed' in left))
  assert.deepEqual(left.steps, [{ name: 'a', cwd: 'the folder', pid: 4242, command: 'npm test', unended: true }])
  assert.equal(journalSays(left), null, 'it does not say that nothing was left')
})
