// An engine run on the page: its agents grouped by task, its seats named by vendor, its refusals,
// its ending in the engine's own words, and its books.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildEngineRun, engineBooks } from '../src/engine-run.ts'
import { summary } from '../src/runs.ts'
import { sayBooks } from '../../web/src/run/books.ts'
import { at, modelRank, modelTones, prepare, replayEnd, taskOf } from '../../web/src/run/model.ts'
import { lineMarks } from '../../web/src/run/line.ts'
import { sectionMarks } from '../../web/src/run/section.ts'
import { needs, readout, sayCost, sayNow, toLookAt } from '../../web/src/run/say.ts'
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
  assert.ok(parts.includes('refused two tool uses'), parts.join(' | '))
  const retry = m.agents.find((a) => a.label === 'preflight' && a.attempt === 2)!
  assert.deepEqual(readout(m, retry)!.parts.slice(0, 2), ['claude haiku', 'try two'])
  const review = m.agents.find((a) => a.label === 'review' && a.task === '3')!
  assert.equal(readout(m, review)!.parts[1], 'codex gpt-6.2-astra high')
})

test('a refused tool use is something to look at, counted alike on the page and the list line', () => {
  const run = wave()
  const look = toLookAt(momentOf(run))
  assert.ok(look.items.includes('The implementer of task 3 was refused two tool uses.'), look.items.join(' | '))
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
  assert.equal(said.head, 'Six attempts, three with usage not reported.')
  assert.match(said.totals, /^28k tokens, and 26k tokens of cache reads apart\. /)
  assert.match(said.totals, /\$0\.0033 as the vendors priced it, leaving out one attempt whose vendor reports none\. Two tool uses were refused\. Codex does not report refused tool uses\.$/)
  assert.deepEqual(
    said.rows.map((r) => [r.seat, r.ran, r.task, r.state, r.tokens, r.price, r.refused]),
    [
      ['preflight', 'claude haiku', '', 'never started', 'not reported', '', ''],
      ['preflight, try two', 'claude haiku', '', 'finished', '114 tokens', '$0.0010', ''],
      ['implementer', 'claude sonnet medium', 'Task 3', 'finished', said.rows[2]!.tokens, '$0.0023', 'two'],
      // #106: Codex marks no refusal, so an ended Codex attempt's are not reported, not none.
      ['review', 'codex gpt-6.2-astra high', 'Task 3', 'finished', said.rows[3]!.tokens, 'not reported', 'not reported'],
      ['implementer', 'claude sonnet medium', 'Task 5', 'failed', 'not reported', '', ''],
      ['review', 'codex gpt-6.2-astra high', 'Task 5', 'may have run', 'not reported', '', ''],
    ],
  )
})

test('a price is shown even if every attempt lacks usage', () => {
  const lines = waveRun(true).map((l) => l.type === 'agent_end' ? { ...l, usageKnown: false, usage: null } : l)
  assert.match(sayBooks(engineBooks(journalOf(lines))).totals, /No usage reported\. \$0\.0033/)
})

test('a report of zero beside an unknown attempt does not settle the whole bill', () => {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const lines = waveRun(true).filter((l) => l.at <= s(6)).map((l) => l.usageKnown ? { ...l, usage } : l)
  const m = momentOf(buildEngineRun(asStoodAt(lines, s(20), null)))
  assert.equal(readout(m, m.agents[0]!)!.tokens, null)
  assert.equal(readout(m, m.agents[1]!)!.tokens![0]!.value, '0 tokens')
  assert.match(sayCost(m).line, /one agent not recorded/)
})

test('the model key distinguishes two vendors with the same model name', () => {
  const run = wave()
  const agents = run.agents.map((a) => ({ ...a, model: 'shared' }))
  const m = momentOf({ ...run, agents })
  assert.deepEqual([...modelRank(m)], [['codex shared', 0], ['claude shared', 1]])
  assert.deepEqual([...modelTones(m).values()], [1, 1, 1, 0, 1, 0])
})

test('replay reaches the moment the owner was found gone, including the last lost seat', () => {
  const run = wave(false, undefined, s(150))
  const to = replayEnd(run)
  assert.equal(to, s(150))
  assert.equal(momentOf(run, to - 1).run.state, 'running')
  assert.deepEqual(sayNow(momentOf(run, to)), sayNow(momentOf(run)))
  assert.equal(momentOf(run, to).agents.at(-1)?.state, 'lost')
})

test('lost seats span the time from reservation to loss on both faces, without inventing usage', () => {
  for (const run of [wave(), wave(false, undefined, s(150))]) {
    const m = momentOf(run)
    const seat = m.agents.at(-1)!
    assert.equal(seat.end, seat.seenAt)
    const box = { width: 1200, height: 440 }
    const section = sectionMarks(m, box, null)
    const mark = section.strip.marks.find((x) => x.agentId === seat.id)!
    assert.ok(mark.x1 > mark.x0)
    assert.equal(section.strip.to, seat.seenAt)
    const line = lineMarks(m, box, null)
    const ridge = line.ridges.find((x) => x.agentId === seat.id)!
    assert.ok(ridge.tail.at(-1)!.x > ridge.tail[0]!.x)
    assert.equal(ridge.tokens, 0)
    assert.equal(readout(m, seat)?.tokens, null)
    assert.ok(!line.texts.some((x) => x.chapter === seat.chapter && x.kind === 'heading-figure'))
  }
})

test('parallel lets the second workflow finish before the first makes its next call', () => {
  // parallel schedules both thunks in order. Each enters workflow and calls its
  // implementer before awaiting it. The second returns while the first is still building.
  const lines = waveRun(true).filter((l) => l.key !== 'r2').map((l) => {
    if (l.type === 'workflow_start' && l.task === 5) return { ...l, at: s(9) }
    if (l.key === 'i2') return { ...l, at: s(l.type === 'agent_end' ? 30 : 10) }
    return l
  })
  lines.push({ type: 'workflow_end', at: s(31), trail: 'sdd-wave/sdd-task#2', task: 5, how: 'returned' })
  lines.sort((a, b) => a.at - b.at)
  const run = buildEngineRun(asStoodAt(lines, s(200), null))
  const both = momentOf(run, s(20))
  assert.deepEqual([taskOf(both, 0).ended, taskOf(both, 1).ended], [false, false])
  assert.match(sayNow(both)[0]!, /Task 3.*Task 5/)
  assert.equal(taskOf(momentOf(run, s(30)), 1).ended, false)
  const one = momentOf(run, s(31))
  assert.deepEqual([taskOf(one, 0).ended, taskOf(one, 1).ended], [false, true])
  assert.equal(sayNow(one)[0], 'Task 3 is being built.')
  assert.equal(taskOf(momentOf(run, s(44)), 0).ended, false)
  assert.match(sayNow(momentOf(run, s(50)))[0]!, /^Task 3 is built\./)
  assert.equal(taskOf(momentOf(run, s(72)), 0).clean, true)
  const repeated = lines.map((l) => l.task === 5 ? { ...l, task: 3 } : l)
  const twice = buildEngineRun(asStoodAt(repeated, s(200), null))
  assert.equal(sayNow(momentOf(twice, s(20)))[0], 'Two runs of Task 3 are under way.')
  assert.equal(taskOf(momentOf(twice, s(31)), 0).ended, false)
  assert.equal(taskOf(momentOf(twice, s(31)), 1).ended, true)
})

test('an unknown total leaves no area on either face, even after a partial Claude stream', () => {
  const lines = waveRun(true).map((l) => l.type === 'agent_end' && l.key === 'i' ? { ...l, usageKnown: false, usage: null } : l)
  const m = momentOf(buildEngineRun(asStoodAt(lines, s(200), null)))
  const box = { width: 1000, height: 440 }
  assert.deepEqual(lineMarks(m, box, null).ridges.find((r) => r.agentId === 'i.1')!.top, [])
  assert.ok(!sectionMarks(m, box, null).plots.some((p) => p.agentId === 'i.1'))
})

test('a seat that could read the web says so in the books; one that could not, and an old journal, say nothing', () => {
  const lines = waveRun(true).map((l) => (l.type === 'agent_reserved' && l.key === 'i' ? { ...l, web: true } : l))
  const books = engineBooks(journalOf(lines))
  assert.equal(books.lines.filter((b) => b.web === true).length, 1)
  assert.equal(books.lines.find((b) => b.web)?.label, 'implementer')
  assert.equal(sayBooks(books).rows.filter((r) => r.ran.endsWith(', with the web')).length, 1)
  assert.equal(sayBooks(engineBooks(journalOf(waveRun(true)))).rows.some((r) => r.ran.includes('web')), false)
})

test("the books in words: each call's window points, and each vendor's totals with the run's own figure", () => {
  const lines = waveRun(true).map((l) => {
    if (l.type === 'agent_end' && l.key === 'i') return { ...l, points: { fiveHour: 1.5, weekly: 0.2, overlapped: 0 } }
    if (l.type === 'agent_end' && l.key === 'r') return { ...l, points: { fiveHour: 4, weekly: null, overlapped: 2 } }
    if (l.type === 'run_end') return { ...l, used: { codex: { calls: 1, readings: 3, fiveHour: 7, weekly: 1, reset: { fiveHour: false, weekly: false } } } }
    return l
  })
  const said = sayBooks(engineBooks(journalOf(lines)))
  assert.deepEqual(said.rows.map((r) => r.points), ['', '', '1.5 five-hour, 0.2 weekly', '4 five-hour, reset weekly; shared with two other calls at once', '', ''])
  assert.deepEqual(
    said.vendors.map((v) => [v.vendor, v.attempts, v.fresh, v.cacheRead, v.output, v.fiveHour, v.weekly]),
    [
      ['claude', '4', said.vendors[0]!.fresh, said.vendors[0]!.cacheRead, said.vendors[0]!.output, 'about 1.5', 'about 0.2'],
      ['codex', '2', said.vendors[1]!.fresh, said.vendors[1]!.cacheRead, said.vendors[1]!.output, '7', '1'],
    ],
  )
  assert.match(said.pointsNote, /^Points are what a vendor's usage windows moved/)
  // A journal from before: no points anywhere, and no note.
  const old = sayBooks(engineBooks(journalOf(waveRun(true))))
  assert.ok(old.rows.every((r) => r.points === ''))
  assert.deepEqual(old.vendors.map((v) => [v.fiveHour, v.weekly]), [['not known', 'not known'], ['not known', 'not known']])
  assert.equal(old.pointsNote, '')
})

// A run as the engine ended it, with the words it gave.
const endedAs = (how: string | null, endedWhy: string | null) => {
  const run = wave()
  return { ...run, how, endedWhy } as typeof run
}

test('every way the engine says a run ended has its own words, with and without a reason', () => {
  const said = (how: string | null, why: string | null = null) => sayNow(momentOf(endedAs(how, why)))[0]
  assert.equal(said('returned'), 'The run ended.')
  assert.equal(said('threw'), 'The script threw.')
  assert.equal(said('precondition'), 'The run stopped at precondition.')
  assert.equal(said('capped'), 'The run reached its cap on attempts.')
  assert.equal(said('broke'), 'The engine broke.')
  assert.equal(said('broke', 'the journal could not be written'), 'The engine broke.')
  assert.equal(said('unkept'), 'The script returned, but its result could not be kept.')
  assert.equal(said('interrupted'), 'The run was ended by you.')
  assert.equal(said('interrupted', 'the machine went to sleep'), 'The engine ended the run: the machine went to sleep.')
  assert.equal(said('interrupted', 'it stopped.'), 'The engine ended the run: it stopped.')
  assert.equal(said('interrupted', 'first line\nsecond line'), 'The engine ended the run: first line.')
  assert.equal(said('interrupted', '\nsecond line'), 'The engine ended the run.')
  assert.equal(said(null), 'The run ended in a way this inbox does not know.')
  assert.equal(said('somethingnew'), 'The run ended in a way this inbox does not know.')
  // A reason belongs to the engine's own end of a run. Beside any other way it changes nothing.
  for (const how of ['returned', 'threw', 'precondition', 'capped', 'broke', 'unkept', 'somethingnew']) assert.equal(said(how, 'some reason'), said(how), how)
})

test('a long reason is cut at 200 characters with one full stop', () => {
  const line = sayNow(momentOf(endedAs('interrupted', 'x'.repeat(500))))[0]!
  assert.equal(line, `The engine ended the run: ${'x'.repeat(200)}.`)
})

const withUnended = (n: number, failed = false) => {
  const run = wave()
  const agents = run.agents.map((a) => ({ ...a }))
  const done = agents.filter((a) => a.state === 'returned').slice(0, n)
  for (const a of done) {
    a.unended = true
    if (failed) a.state = 'failed'
  }
  assert.equal(done.length, n)
  return { ...run, agents }
}

test('agents that left a process running are one line to look at, counted alike on the page and the list line', () => {
  for (const [n, text] of [
    [1, 'One agent left a process that may still be running.'],
    [2, 'Two agents left processes that may still be running.'],
  ] as const) {
    const run = withUnended(n)
    const base = toLookAt(momentOf(wave()))
    const look = toLookAt(momentOf(run))
    assert.ok(look.items.includes(text), look.items.join(' | '))
    assert.equal(look.count, base.count + n)
    assert.equal(summary(run).toLookAt, look.count)
  }
})

test('one agent that failed and left a process is two things to look at, on the page and on the list line', () => {
  const run = withUnended(1, true)
  const look = toLookAt(momentOf(run))
  const base = toLookAt(momentOf(wave()))
  assert.equal(look.count, base.count + 2)
  assert.ok(look.items.includes('One agent left a process that may still be running.'), look.items.join(' | '))
  assert.equal(summary(run).toLookAt, look.count)
})

test('the readout of an agent that left a process says so, after what it was refused', () => {
  const m = momentOf(withUnended(2))
  const impl = m.agents.find((a) => a.label === 'implementer' && a.task === '3')!
  assert.equal(impl.unended, true)
  const parts = readout(m, impl)!.parts
  assert.equal(parts[parts.indexOf('refused two tool uses') + 1], 'its process may still be running', parts.join(' | '))
  const other = m.agents.find((a) => !a.unended && a.state === 'returned')
  if (other) assert.ok(!readout(m, other)!.parts.includes('its process may still be running'))
})

test('a name that an object inherits is not a way the engine said a run ended', () => {
  const said = (how: string) => sayNow(momentOf(endedAs(how, null)))[0]
  for (const how of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) assert.equal(said(how), 'The run ended in a way this inbox does not know.', how)
})

test('a reason is its first physical line, across CR, LF and CRLF; one that is only dots stays the engine\'s', () => {
  const said = (why: string) => sayNow(momentOf(endedAs('interrupted', why)))[0]
  assert.equal(said('first\rsecond'), 'The engine ended the run: first.')
  assert.equal(said('first\r\nsecond'), 'The engine ended the run: first.')
  assert.equal(said('...'), 'The engine ended the run.')
  assert.equal(said('   '), 'The engine ended the run.')
  assert.equal(said('\nsecond line'), 'The engine ended the run.')
})

test('the readout of each agent that left a process says so, with or without refusals, and not for the rest', () => {
  for (const n of [1, 2]) {
    const m = momentOf(withUnended(n))
    const marked = m.agents.filter((a) => a.unended)
    assert.equal(marked.length, n)
    for (const a of marked) {
      const parts = readout(m, a)!.parts
      assert.ok(parts.includes('its process may still be running'), parts.join(' | '))
      assert.equal(parts.at(-1), 'its process may still be running', parts.join(' | '))
    }
    for (const a of m.agents.filter((x) => !x.unended)) assert.ok(!(readout(m, a)?.parts ?? []).includes('its process may still be running'))
  }
  // One that was refused nothing still says it.
  const m = momentOf(withUnended(2))
  const bare = m.agents.find((a) => a.unended && !readout(m, a)!.parts.some((p) => p.startsWith('refused')))
  assert.ok(bare, 'one of the two was refused nothing')
  assert.ok(readout(m, bare)!.parts.includes('its process may still be running'))
  assert.deepEqual(toLookAt(momentOf(withUnended(2))).items.filter((i) => i.includes('process')), ['Two agents left processes that may still be running.'])
  assert.deepEqual(toLookAt(momentOf(withUnended(1))).items.filter((i) => i.includes('process')), ['One agent left a process that may still be running.'])
})
