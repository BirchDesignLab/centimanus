// An engine run on the page: its agents grouped by task, its seats named by vendor, its refusals,
// its ending in the engine's own words, and its books.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildEngineRun, engineBooks } from '../src/engine-run.ts'
import { summary } from '../src/runs.ts'
import { sayBooks } from '../../web/src/run/books.ts'
import { at, prepare } from '../../web/src/run/model.ts'
import { needs, readout, sayNow, toLookAt } from '../../web/src/run/say.ts'
import { clock } from '../../web/src/time.ts'
import { asStoodAt, journalOf, s, waveRun } from './engine-runs-fixture.ts'

const wave = (end = true, tasks?: [number, number], gone: number | null = null) => buildEngineRun(asStoodAt(waveRun(end, tasks), s(200), gone))
const momentOf = (run: ReturnType<typeof wave>, t = run.asOf) => at(prepare(run), t)

test('an engine run groups its agents by task first: two tasks with the same seats and phases stay two', () => {
  for (const tasks of [
    [3, 5],
    [3, 3],
  ] as Array<[number, number]>) {
    const m = momentOf(wave(true, tasks))
    assert.deepEqual(
      m.chapters.map((c) => [c.title, c.agents.map((a) => `${a.label} ${a.phase}`)]),
      [
        [`Task ${tasks[0]}`, ['implementer Implement', 'review Review']],
        [`Task ${tasks[1]}`, ['implementer Implement', 'review Review']],
      ],
      `tasks ${tasks.join(' and ')}`,
    )
    assert.equal(m.taskRun, true)
    // The seat outside both tasks is in neither.
    assert.deepEqual(
      m.agents.filter((a) => a.chapter < 0).map((a) => a.label),
      ['preflight', 'preflight'],
    )
  }
})

test('a seat is named by its vendor, model and effort; a retry and refusals are said', () => {
  const m = momentOf(wave())
  const impl = m.agents.find((a) => a.label === 'implementer' && a.task === '3')!
  const parts = readout(m, impl)!.parts
  assert.equal(parts[0], 'task 3')
  assert.equal(parts[1], 'claude sonnet medium')
  assert.ok(parts.includes('refused two commands'), parts.join(' | '))
  const retry = m.agents.find((a) => a.label === 'preflight' && a.attempt === 2)!
  assert.deepEqual(readout(m, retry)!.parts.slice(0, 2), ['claude haiku', 'try two'])
  const review = m.agents.find((a) => a.label === 'review' && a.task === '3')!
  assert.equal(readout(m, review)!.parts[1], 'codex gpt-6.2-astra high')
})

test('a refused command is something to look at, counted alike on the page and the list line', () => {
  const run = wave()
  const look = toLookAt(momentOf(run))
  assert.ok(look.items.includes('The implementer of task 3 was refused two commands.'), look.items.join(' | '))
  assert.equal(summary(run).toLookAt, look.count)
})

test("the engine's own way of ending is said, and a run whose owner died says not running", () => {
  const ended = momentOf(wave())
  assert.deepEqual(sayNow(ended), ['The run was ended by you.'])
  assert.deepEqual(
    needs(ended).map((w) => w.text),
    ['The run was ended by you.'],
  )
  const gone = momentOf(wave(false, undefined, s(150)))
  assert.deepEqual(sayNow(gone), [`Not running since ${clock(s(150))}: the engine stopped without ending this run.`, 'Its seats may still be running.'])
})

test('the books in words: usage not reported is never zero, and a price is the vendor\'s or "not reported"', () => {
  const said = sayBooks(engineBooks(journalOf(waveRun(true))))
  assert.equal(said.head, 'Six paid attempts, three with usage not reported.')
  assert.match(said.totals, /^28k tokens, and 26k tokens of cache reads apart\. /)
  assert.match(said.totals, /\$0\.0033 as the vendors priced it, leaving out one attempt whose vendor reports none\. Two commands were refused\.$/)
  assert.deepEqual(
    said.rows.map((r) => [r.seat, r.ran, r.task, r.state, r.tokens, r.price, r.refused]),
    [
      ['preflight', 'claude haiku', '', 'never started', 'not reported', '', ''],
      ['preflight, try two', 'claude haiku', '', 'finished', '114 tokens', '$0.0010', ''],
      ['implementer', 'claude sonnet medium', 'Task 3', 'finished', said.rows[2]!.tokens, '$0.0023', 'two'],
      ['review', 'codex gpt-6.2-astra high', 'Task 3', 'finished', said.rows[3]!.tokens, 'not reported', ''],
      ['implementer', 'claude sonnet medium', 'Task 5', 'failed', 'not reported', '', ''],
      ['review', 'codex gpt-6.2-astra high', 'Task 5', 'may have run', 'not reported', '', ''],
    ],
  )
})
