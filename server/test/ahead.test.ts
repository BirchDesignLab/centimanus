// "Run until it needs me": what one yes covers, what it starts, and all that ends it. The engine and the atlas are
// made up (ahead-rig.ts), and go.ts and ahead.ts are the real ones. Nothing is started, and no test waits for a clock.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { Standing } from '../../conductor/src/checks.ts'
import type { PullRequest } from '../../conductor/src/facts.ts'
import { known, notKnown } from '../../conductor/src/known.ts'
import type { Run } from '../../conductor/src/runs.ts'
import { aheadInput, paidBy, turnOf } from '../src/ahead.ts'
import { TICKET_MS } from '../src/go.ts'
import type { AheadStep } from '../src/types.ts'
import { asking, failing, merged, MIN, open, run, step, viewWith } from './build-fixtures.ts'
import { KEY, rig } from './ahead-rig.ts'
import type { End, Rig } from './ahead-rig.ts'

const HOUR = 60 * MIN
const no = (a: { ok: boolean }, why: RegExp): void => {
  assert.equal(a.ok, false, JSON.stringify(a))
  assert.match((a as { ok: boolean; error: string }).error, why)
}
const ended = (r: Rig, how: string, why: RegExp, step: string | null): void => {
  const { live, ended: e } = r.state()
  assert.deepEqual([live, e?.how, e?.step], [false, how, step], JSON.stringify(e))
  assert.match(e?.why ?? '', why)
  assert.equal(r.ticking(), false, 'it does not look any more')
}

// ---------- the whole way ----------

// Four steps, two at once: a and b, then c after a, then d after b and c. The person merges by hand between.
async function build(r: Rig, stopAt: (point: string) => Promise<boolean> | boolean = () => false): Promise<boolean> {
  const at = async (point: string): Promise<boolean> => (await stopAt(point)) === true
  await r.yes()
  assert.deepEqual(r.started(), ['a', 'b'])
  if (await at('both out')) return false
  await r.finish('a', { calls: 2 })
  assert.deepEqual(r.state().waits.map((w) => w.split(':')[0]), ['a', 'b', 'c', 'd'])
  assert.match(r.state().waits.join('\n'), /^a: pull request #\d+ is open.*\nb: its run is at work\nc: waits: a has pull request #\d+ open/)
  if (await at('a to merge')) return false
  r.merge('a')
  await r.minute()
  assert.deepEqual(r.started(), ['a', 'b', 'c'])
  if (await at('b and c out')) return false
  await r.finish('b')
  await r.finish('c')
  assert.deepEqual(r.started(), ['a', 'b', 'c'], 'd waits for two merges')
  r.merge('b')
  await r.minute()
  assert.equal(r.started().length, 3)
  if (await at('c to merge')) return false
  r.merge('c')
  await r.minute()
  assert.deepEqual(r.started(), ['a', 'b', 'c', 'd'])
  if (await at('d out')) return false
  await r.finish('d', { calls: 3 })
  assert.deepEqual([r.state().live, r.state().left], [true, ['d']])
  r.merge('d')
  await r.minute()
  return true
}

test('a build of four steps, two at once, with the merges made by hand between, to its end', async (t) => {
  const r = rig(t)
  assert.equal(await build(r), true)
  ended(r, 'done', /every step of it is done/, null)
  assert.deepEqual(r.state().left, [])
  assert.deepEqual(r.state().started.map((s) => [s.step, s.spent, s.out]), [['a', 2, false], ['b', 1, false], ['c', 1, false], ['d', 3, false]])
  // Each was started as a click starts it: the folder, a look at the step's own command, and that very launch.
  const [folder, show] = r.seen.asks.filter((a) => a.join(' ').includes('example-b-c') && !a.includes('--seats-only'))
  assert.deepEqual(folder, ['folder', '--repo', 'C:/work/example', '--branch', 'b-c', '--base', 'main', '--at', 'C:/work/example-b-c'])
  assert.deepEqual(show, ['brief', r.brief('c'), '--on', 'codex', '--repo', 'C:/work/example-b-c', '--cap', '3', '--then', 'pr', '--show'])
  assert.deepEqual(r.seen.starts[2]?.slice(0, -1), [...(show as string[]).slice(0, -1), '--expect', `${'a'.repeat(64)}.${'b'.repeat(44)}`, '--run-id-file'])
  assert.equal(r.seen.starts.length, 4)
})

const other = (id: string, over: Partial<Run> = {}): Run => run(id, { ended: known(true), how: known('returned'), ownerAlive: known(false), ...over })
const REVIEW: End = { pr: false, code: 3, is: { isReview: true, what: known('stopped'), next: known('adjudicate') } }

// Its looks until it is over or sees what it looks for, each by the seconds before it.
async function looks(r: Rig, until: () => boolean = () => false): Promise<number[]> {
  const all: number[] = []
  while (r.state().live && !until()) all.push((await r.next()).ms / 1000)
  return all
}

// Every thing of rule 9, put into that build once: where, how, what is said, and at which step.
const STOPS: [name: string, point: string, act: (r: Rig) => Promise<unknown> | unknown, why: RegExp, step: string | null][] = [
  ['a run that asks', 'both out', (r) => r.finish('b', { pr: false, code: 3, is: { what: known('stopped'), asks: known(['Which one?']), next: known('answer'), stopPoint: known('brief') } }), /^b: run en_\w+ did not come to complete$/, 'b'],
  ['a run that used its cap', 'both out', (r) => r.finish('a', { pr: false, code: 1, is: { how: known('capped') } }), /^a: run en_\w+ did not come/, 'a'],
  ['an engine that was ended from outside', 'd out', (r) => r.finish('d', { pr: false, code: null, is: { ended: known(false), how: known(null) } }), /^d: run/, 'd'],
  ['a review that did not approve', 'b and c out', (r) => r.finish('c', REVIEW), /^c: run/, 'c'],
  ['a run whose engine says it went well, and of which the atlas reads that it did not', 'both out', (r) => r.finish('b', { pr: false, is: { what: known('parked') } }), /^b: run en_\w+ ended without finishing \(parked\)/, 'b'],
  ['a finished run with no pull request', 'both out', async (r) => (await r.finish('a', { pr: false }), assert.deepEqual(await looks(r), [10, 20, 30, 30, 30])), /^a: run en_\w+ finished and branch b-a has no open or merged pull request/, 'a'],
  ['a run of which it is not known what it came to', 'both out', (r) => r.finish('a', { pr: false, is: { what: notKnown('it is torn') } }), /^a: not known: run en_\w+: what it came to/, 'a'],
  ['a run of somebody else at a named step that died', 'a to merge', (r) => (r.world.runs.c = [other('en_other00000001', { ended: known(false), how: known(null) })], r.minute()), /^c: run en_other00000001 died without finishing/, 'c'],
  ['a look with a problem, in the engine\'s own words', 'c to merge', (r) => (r.world.look = { problems: ['Codex has no room: its five-hour window is at 94 percent and resets at 18:40'] }, r.merge('c'), r.minute()), /^d: it cannot start now: Codex has no room: .* resets at 18:40$/, 'd'],
  ['a folder that cannot be made', 'c to merge', (r) => (r.world.ask = (a) => (a[0] === 'folder' ? { started: true, code: 2, stdout: '', stderr: 'b-d is checked out elsewhere\n', timedOut: false } : null), r.merge('c'), r.minute()), /^d: b-d is checked out elsewhere$/, 'd'],
  ['an engine that ends before it names a run', 'c to merge', (r) => (r.world.start = { code: 1, err: 'the checkout is held\n' }, r.merge('c'), r.minute()), /^d: the engine ended before it named a run: the checkout is held$/, 'd'],
  ['a start not known to run', 'c to merge', (r) => (r.world.start = 'silent', r.merge('c'), r.minute()), /^d: the engine was started, and which run it is at is not known$/, 'd'],
  ['an engine that cannot be started', 'c to merge', (r) => (r.world.start = { error: 'ENOENT' }, r.merge('c'), r.minute()), /^d: the engine could not be started: ENOENT$/, 'd'],
  // Rules 6 and 7, in the same build.
  ['a program written anew', 'a to merge', (r) => (r.world.version = 2, r.minute()), /^the program was written anew since your yes$/, null],
  ['a brief changed since the yes', 'c to merge', (r) => (fs.appendFileSync(r.brief('d'), 'more\n'), r.merge('c'), r.minute()), /^d: the file .*d\.md was changed since your yes$/, 'd'],
  ['other seats', 'c to merge', (r) => (r.world.look = { seats: ['every label: codex, permission mode auto', 'limits in force: 50'] }, r.merge('c'), r.minute()), /^d: who would be paid is not what your yes was to: limits in force: 50$/, 'd'],
  ['a seat more', 'c to merge', (r) => (r.world.look = { seats: ['every label: codex, permission mode auto', 'limits in force: 90', 'and a review'] }, r.merge('c'), r.minute()), /what your yes was to: and a review$/, 'd'],
  ['a seat less', 'c to merge', (r) => (r.world.look = { seats: ['every label: codex, permission mode auto'] }, r.merge('c'), r.minute()), /what your yes was to: a line of it is gone$/, 'd'],
  ['another cap', 'c to merge', (r) => (r.world.look = { cap: 4 }, r.merge('c'), r.minute()), /^d: it would now take up to 4 paid calls, and your yes was to 3$/, 'd'],
  ['two versions of the program', 'a to merge', (r) => (r.world.problem = 'the program is in two versions', r.merge('a'), r.minute()), /^c: the program is in two versions$/, 'c'],
]
for (const [name, point, act, why, at] of STOPS)
  test(`${name} ends all of it: nothing more is started, and what runs is left alone`, async (t) => {
    const r = rig(t)
    let starts = 0
    assert.equal(await build(r, async (p) => {
      if (p !== point) return false
      starts = r.seen.starts.length
      await act(r)
      return true
    }), false)
    ended(r, 'stop', why, at)
    const tried = r.seen.starts.length
    assert.ok(tried - starts <= (/engine|start/.test(name) && point === 'c to merge' ? 1 : 0), `${tried - starts} started at the stop`)
    // All is merged and well again: it does not begin again by itself, whoever's run ends.
    Object.assign(r.world, { version: 1, problem: undefined, look: {}, ask: null, start: 'run', runs: {}, prs: [merged(90, 'b-a'), merged(91, 'b-b')] })
    const [reads, asks] = [r.seen.reads, r.seen.asks.length]
    for (const x of [...r.outs]) await r.finish(x.step)
    assert.deepEqual([r.seen.reads, r.seen.asks.length, r.seen.starts.length], [reads, asks, tried])
    ended(r, 'stop', why, at)
    // A new yes to the rest is taken.
    assert.ok((await r.look({ steps: [{ id: 'c' }] })).ok)
  })

// ---------- what it does at every state a step can have ----------

const LAUNCHES = (a: string[]): boolean => a[0] === 'folder' || (['brief', 'wave'].includes(a[0] as string) && a.at(-1) === '--show')

test('over every state a step can have, it asks the engine for a folder, a look and a start, and for nothing else', async (t) => {
  const dead = run('en_dead00000001', { ownerAlive: known(false) })
  const states: [name: string, set: (r: Rig) => void, is: 'start' | 'stop' | 'wait' | 'not known' | 'done'][] = [
    ['ready', () => {}, 'start'],
    ['done', (r) => (r.world.prs = [merged(1, 'b-a')]), 'done'],
    ['in review', (r) => (r.world.prs = [open(1, 'b-a')]), 'wait'],
    ['running', (r) => (r.world.runs = { a: [run('en_live00000001')] }), 'wait'],
    ['held by somebody', (r) => (r.world.held = { a: 'lane two' }), 'wait'],
    ['died', (r) => (r.world.runs = { a: [dead] }), 'stop'],
    ['died, over finished work', (r) => (r.world.runs = { a: [dead, other('en_one000000001', { what: known('complete') })] }), 'stop'],
    ['asks', (r) => (r.world.runs = { a: [asking('en_asks00000001', 'which?')] }), 'stop'],
    ['parked', (r) => (r.world.runs = { a: [other('en_park00000001', { what: known('parked') })] }), 'stop'],
    ['capped', (r) => (r.world.runs = { a: [other('en_capp00000001', { how: known('capped') })] }), 'stop'],
    ['a review not approved', (r) => (r.world.runs = { a: [other('en_revw00000001', { isReview: true, next: known('fresh-review') })] }), 'stop'],
    ['finished, with no pull request', (r) => (r.world.runs = { a: [other('en_done00000001', { what: known('complete') })] }), 'stop'],
    ['ended, and what it came to is not known', (r) => (r.world.runs = { a: [other('en_torn00000001', { what: notKnown('torn') })] }), 'stop'],
    ['its runs not known', (r) => (r.world.runs = { a: 'the folder cannot be read' }), 'not known'],
    ['returned, and nobody reads what', (r) => (r.world.runs = { a: [other('en_none00000001')] }), 'not known'],
    ['GitHub away', (r) => (r.world.prs = 'gh did not answer'), 'not known'],
    ['no answer at all', (r) => (r.world.answer = { known: false, at: 1, reason: 'the atlas did not answer' }), 'not known'],
    ['a read that failed beside an older one', (r) => (r.world.answer = { known: true, at: 1, view: viewWith({ steps: [step('a')] }), failed: { at: 2, reason: 'gh timed out' } }), 'not known'],
  ]
  for (const [name, set, is] of states) {
    const r = rig(t, { steps: [step('a')] })
    const { ticket } = await r.looked()
    r.seen.asks.length = 0
    set(r)
    assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
    await r.settled()
    const s = r.state()
    assert.equal(r.seen.starts.length, is === 'start' ? 1 : 0, name)
    assert.ok(r.seen.asks.every(LAUNCHES), `${name}: ${JSON.stringify(r.seen.asks)}`)
    assert.equal(r.seen.asks.length, is === 'start' ? 2 : 0, name)
    assert.deepEqual([s.live, s.ended?.how ?? null, s.waits.length > 0, s.unknown !== null], { start: [true, null, true, false], stop: [false, 'stop', false, false], wait: [true, null, true, false], 'not known': [true, null, false, true], done: [false, 'done', false, false] }[is], `${name}: ${JSON.stringify(s)}`)
  }
})

test('a pull request that cannot be merged stops it, and a step that has one is refused at the look; one whose checks still run is waited for', async (t) => {
  const checks = (is: 'running' | 'passed'): Standing => ({ head: null, conflicts: 'no', checks: { is } })
  const r = rig(t)
  await r.yes()
  await r.finish('a')
  const n = (r.world.prs as PullRequest[])[0]?.number as number
  r.world.standings = { [n]: checks('running') }
  await r.minute()
  assert.equal(r.state().live, true)
  assert.match(r.state().waits.join(), /^a: /)
  r.world.standings = { [n]: failing(['server tests']) }
  await r.minute()
  ended(r, 'stop', /^pull request #\d+ for a cannot be merged: .*server tests/, 'a')
  await r.finish('b')
  assert.deepEqual(r.started(), ['a', 'b'])
  no(await r.look({ steps: [{ id: 'a' }] }), /^a: /)
})

test('what may be mended or reviewed from the page is still a stop: a go-ahead does neither, and makes no brief for it', async (t) => {
  const HEAD = 'a'.repeat(40)
  const wave = { id: 'a', kind: 'wave', tasks: '1', branch: 'b-a', cap: 9, builds: 'codex', then: 'pr' }
  const cases: [Record<string, unknown>, (r: Rig) => void, 'mend' | 'review'][] = [
    [step('a'), (r) => ((r.world.prs = [open(7, 'b-a')]), (r.world.standings = { 7: failing(['unit'], { head: HEAD }) })), 'mend'],
    [wave, (r) => (r.world.runs = { a: [other('en_wave00000001', { isWave: true, what: known('complete') })] }), 'review'],
  ]
  for (const [s, set, which] of cases) {
    const r = rig(t, { steps: [s], plan: 'yes', cap: 9 })
    const { ticket } = await r.looked({ cap: 30 })
    r.seen.asks.length = 0
    r.world.tips = { 'b-a': HEAD }
    set(r)
    assert.equal(r.view().steps[0]?.[which]?.answer, 'clear', 'it is there to be done by a click')
    assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
    await r.settled()
    // The rig's conductor fails the test when it is asked.
    assert.deepEqual([r.state().live, r.state().ended?.how, r.seen.asks, r.seen.starts], [false, 'stop', [], []], which)
  }
  for (const more of [{ mend: true }, { review: true }]) assert.ok('error' in aheadInput.look({ key: KEY, what: { project: 'example', program: 'site', steps: [{ id: 'a', ...more }], cap: 9, hours: 1 } }))
})

test('a kind of thing that waits on the person and that nobody knew when this was written stops it too', () => {
  const v = viewWith({ steps: [step('a'), step('b')], prs: [open(1, 'b-a')] })
  assert.equal(turnOf(v, ['a'], new Set()).is, 'wait')
  const [item] = v.waiting.items
  assert.ok(item)
  item.kind = 'something new' as never
  assert.deepEqual(turnOf(v, ['a'], new Set()), { is: 'stop', step: 'a', why: item.text })
  assert.deepEqual(turnOf(v, ['b'], new Set()), { is: 'start', step: 'b' }, 'at a step that was not named it is nothing to this')
  assert.equal(turnOf(v, ['a', 'b'], new Set()).is, 'stop', 'and it comes before any start')
})

test('statements that do not add up are to be settled by somebody, and are no waiting for who holds it', () => {
  const v = viewWith({ steps: [step('a')], held: { a: 'lane two' } })
  assert.equal(turnOf(v, ['a'], new Set()).is, 'wait')
  const own = v.steps[0]?.ownership
  assert.ok(own?.known)
  own.value.trouble.push({ text: 'two say they hold it', records: [1, 2] })
  assert.equal(turnOf(v, ['a'], new Set()).is, 'stop')
  own.value.trouble.length = 0
  // One that is filed under no step of the program may be about any of them.
  v.problems.push({ source: 'assignments', text: 'an assignment is filed as "site/aa", which is no step' })
  assert.equal(turnOf(v, ['a'], new Set()).is, 'stop')
})

test('who holds a step is not known: it is not started, though it reads as ready', () => {
  const v = viewWith({ steps: [step('a'), step('b')] })
  const a = v.steps[0]
  assert.ok(a)
  a.ownership = { known: false, why: 'the records are held' }
  assert.equal(a.dispatch.answer, 'clear')
  assert.deepEqual(turnOf(v, ['a', 'b'], new Set()), { is: 'not known', why: 'a: who holds it is not known: the records are held' })
})

test('an engine that began and named no run is seen to end: it is out until then, and its most counts', async (t) => {
  for (const code of [0, 1]) {
    const r = rig(t, { steps: [step('a')] })
    r.world.start = 'silent'
    await r.yes()
    ended(r, 'stop', /which run it is at is not known$/, 'a')
    assert.deepEqual(r.state().started.map((s) => [s.run, s.out, s.ended]), [[null, true, null]])
    r.silent[0]?.(code)
    await r.until('its end was not seen', () => r.state().started[0]?.out === false)
    assert.deepEqual(r.state().started.map((s) => [s.run, s.spent, s.most, s.ended]), [[null, null, 3, r.clock()]])
    ended(r, 'stop', /which run it is at is not known$/, 'a')
  }
})

test('a step it has started once is not started again, however it reads', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b', ['a'])] })
  await r.yes()
  await r.finish('a')
  // The pull request and the run's folder are gone.
  Object.assign(r.world, { runs: {}, prs: [] })
  await r.minute()
  ended(r, 'stop', /^a: it was started once by this go-ahead, and now reads as never started$/, 'a')
  assert.equal(r.seen.starts.length, 1)
})

test('somebody takes the step right as it is about to be looked at, or started: it waits for them', async (t) => {
  for (const reads of [1, 2]) {
    const r = rig(t, { steps: [step('a')] })
    const { ticket } = await r.looked()
    let n = 0
    r.world.read = () => void (++n === reads && (r.world.held = { a: 'lane two' }))
    assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
    await r.settled()
    assert.deepEqual([r.state().live, r.seen.starts.length, r.seen.asks.length], [true, 0, reads === 1 ? 1 : 3], 'one for the look at the yes')
    assert.match(r.state().waits.join(), /^a: lane two says they hold it/)
  }
})

test('a run that ends while it looks is looked at right after, and not beside that', async (t) => {
  const r = rig(t)
  await r.yes()
  const reads = r.seen.reads
  let second: Promise<unknown> | null = null
  r.world.read = async () => {
    r.world.read = null
    second = r.finish('b')
    await r.until('the end of b was not seen', () => r.state().started[1]?.out === false)
  }
  await r.finish('a')
  await second
  assert.equal(r.seen.reads, reads + 2)
  assert.deepEqual([r.state().live, r.state().started.map((s) => s.out)], [true, [false, false]])
  r.merge('a')
  await r.minute()
  assert.deepEqual(r.started(), ['a', 'b', 'c'])
})

test('a run of a go-ahead that is over ends beside a new one, and changes nothing of it', async (t) => {
  const r = rig(t)
  await r.yes({ steps: [{ id: 'a' }] })
  await r.ahead.stop({ key: KEY })
  ended(r, 'you', /./, null)
  const old = r.state()
  await r.yes({ steps: [{ id: 'b' }] })
  const now = fs.readFileSync(r.file, 'utf8')
  const [a] = r.outs
  a?.exit(1)
  await r.until('its end was not seen', () => old.started[0]?.out === false)
  assert.deepEqual([r.state().live, r.started(), fs.readFileSync(r.file, 'utf8')], [true, ['b'], now])
})

test('while a merge, a step of the person\'s own, a ruling or somebody who holds it is all there is between, it waits and says for what', async (t) => {
  const r = rig(t, { steps: [step('a', ['ruled:colours']), step('b', ['done:words']), { id: 'words', kind: 'you' }, step('c', ['a'])], atOnce: 3 })
  await r.yes({ steps: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] })
  assert.deepEqual([r.started(), r.state().waits], [[], ['a: waits: the ruling "colours" has not been made', 'b: waits: words has not been said done by the developer', 'c: waits: a has no pull request merged into main']])
  r.world.rulings = ['colours']
  r.world.held = { a: 'lane two' }
  await r.minute()
  assert.match(r.state().waits[0] as string, /^a: lane two says they hold it/)
  r.world.held = {}
  r.world.done = ['words']
  await r.minute()
  assert.deepEqual(r.started(), ['a', 'b'])
})

test('no more at once than the program runs, also between two runs of one start, where the atlas sees none', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b')], atOnce: 1 })
  await r.yes()
  assert.deepEqual(r.started(), ['a'])
  assert.match(r.state().waits.join('\n'), /b: the program runs 1 at once, and a run/)
  // Its first run is over and its engine goes on: with the review, or with what is left of the work.
  for (const is of [other('en_one000000001', { what: known('complete') }), asking('en_two000000001', 'x')]) {
    r.world.runs = { a: [is] }
    await r.minute()
    assert.deepEqual([r.state().live, r.started()], [true, ['a']])
    assert.deepEqual(r.state().waits, ['a: its run is at work', 'b: the program runs 1 at once'])
  }
  await r.finish('a')
  assert.deepEqual(r.started(), ['a', 'b'], 'its end is looked at at once')
})

test('a launch whose first run stopped, and that went on by itself and ended well while the build was read, is judged as at work', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b', ['a'])] })
  await r.yes()
  // The read has the first run alone. The second one, its end and its pull request come before the answer.
  r.world.runs.a = [other('en_first0000001', { what: known('stopped'), next: known('answer') })]
  let end: Promise<unknown> | null = null
  r.world.read = async () => {
    r.world.read = null
    end = r.finish('a')
    await r.until('the end was not seen', () => r.state().started[0]?.out === false)
  }
  await r.minute()
  await end
  assert.equal(r.state().live, true)
  assert.match(r.state().waits[0] as string, /^a: pull request #\d+ is open/)
})

// ---------- a pull request that GitHub shows late ----------

const LATE = /^a: its pull request is not seen yet$/
const wave = (id: string, more: object = {}): Record<string, unknown> => ({ id, kind: 'wave', tasks: '1', branch: `b-${id}`, cap: 4, ...more })

test('a pull request that is seen some seconds late ends nothing, where the launch was to open one; where it was not, there is none to wait for', async (t) => {
  for (const kind of ['brief', 'wave']) for (const then of ['pr', 'push', undefined]) {
    const a = kind === 'brief' ? step('a', [], { then }) : wave('a', then ? { then } : {})
    const r = rig(t, { steps: [a, step('b', ['a'])], plan: 'p' })
    await r.yes()
    await r.finish('a', { pr: false })
    const name = `${kind} ${then}: ${JSON.stringify(r.state())}`
    if (then !== 'pr') {
      ended(r, 'stop', /^a: run en_\w+ finished and branch b-a has no open or merged pull request/, 'a')
      continue
    }
    assert.equal(r.state().live, true, name)
    assert.match(r.state().waits[0] as string, LATE)
    assert.equal((await r.next()).ms, 10_000)
    assert.match(r.state().waits[0] as string, LATE)
    r.world.prs = [open(5, 'b-a')]
    assert.equal((await r.next()).ms, 20_000)
    assert.match(r.state().waits[0] as string, /^a: pull request #5 is open/)
    r.merge('a')
    await r.minute()
    assert.deepEqual(r.started(), ['a', 'b'], name)
  }
})

test('meanwhile no step that needs it is started, and another that is clear is; two minutes after the end it stops as for none', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b', ['a']), step('c', ['ruled:colours'])] })
  await r.yes()
  await r.finish('a', { pr: false })
  assert.equal(r.state().started[0]?.ended, r.clock())
  r.world.rulings = ['colours']
  await r.next()
  assert.deepEqual([r.started(), r.state().live], [['a', 'c'], true])
  assert.match(r.state().waits.join('\n'), /^a: its pull request is not seen yet\nb: waits: a has no pull request merged into main\nc: its run is at work$/)
  // Another one of them comes meanwhile, and has its own two minutes from the short looks on.
  await r.finish('c', { pr: false })
  assert.deepEqual(await looks(r), [10, 20, 30, 30, 30], 'from the end of a: 11, 21, 41, 71, 101, 131')
  ended(r, 'stop', /^a: run en_\w+ finished and branch b-a has no open or merged pull request/, 'a')
})

test('anything else against such a step stops it at once, and so does its end', async (t) => {
  const v = viewWith({ steps: [step('a')], runs: { a: [other('en_done00000001', { what: known('complete') })] } })
  assert.equal(turnOf(v, ['a'], new Set(), new Set(['a'])).is, 'wait')
  v.waiting.items.push({ ...v.waiting.items[0], kind: 'something new', text: 'and this' } as never)
  assert.deepEqual(turnOf(v, ['a'], new Set(), new Set(['a'])), { is: 'stop', step: 'a', why: 'and this' })
  const r = rig(t, { steps: [step('a'), step('b', ['a'])] })
  await r.yes()
  await r.finish('a', { pr: false })
  assert.match(r.state().waits[0] as string, LATE)
  r.world.runs.a = [asking('en_other00000001', 'which?')]
  await r.next()
  ended(r, 'stop', /^a: run en_other00000001 ended without finishing/, 'a')

  const late = rig(t, { steps: [step('a'), step('b', ['a'])] })
  await late.yes({ hours: 1 })
  late.later(HOUR - 1500)
  await late.finish('a', { pr: false })
  assert.equal(late.state().live, true)
  await late.next()
  ended(late, 'time', /its time is over/, null)
})

// ---------- a pull request with something left open beside it ----------

test('a pull request whose newest review did not approve or finish, or whose newest run asks, stops it: that is no merge to wait for', async (t) => {
  const left: [string, Run, RegExp][] = [
    ['a review that did not approve', other('en_revw00000001', { isReview: true, what: known('stopped'), next: known('adjudicate') }), /^a: pull request #9 is open, and its newest review is not approved: it left findings to rule on$/],
    ['a review that did not finish', other('en_revw00000001', { isReview: true, how: known('capped') }), /and its newest review did not finish \(capped\)$/],
    ['a run that asks', asking('en_asks00000001', 'which?'), /and its newest run en_asks00000001 ended without finishing \(stopped\), and asks: which\?$/],
  ]
  for (const [name, is, why] of left) {
    const r = rig(t, { steps: [step('a'), step('b')] })
    const { ticket } = await r.looked()
    Object.assign(r.world, { prs: [open(9, 'b-a')], runs: { a: [is] } })
    assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
    await r.settled()
    ended(r, 'stop', why, 'a')
    assert.equal(r.seen.starts.length, 0, `${name}: nothing else is started either`)
  }
})

test('where it is not known what the review beside a pull request came to, or the newest run, nothing starts until it is, and since when is said', async (t) => {
  for (const over of [{ isReview: true as const }, {}]) {
    const r = rig(t, { steps: [step('a'), step('b')] })
    const { ticket } = await r.looked()
    const is = (what: Run['what']): void => void (r.world.runs = { a: [other('en_revw00000001', { ...over, what })] })
    r.world.prs = [open(9, 'b-a')]
    is({ known: false, why: 'its result is torn' })
    assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
    await r.settled()
    const since = r.clock()
    const { unknown } = await r.minute()
    assert.deepEqual([r.state().live, r.seen.starts.length, unknown?.since], [true, 0, since])
    assert.match(unknown?.why ?? '', over.isReview ? /^a: pull request #9 is open, and whether its newest review approved it is not known$/ : /^a: pull request #9 is open, and run en_revw00000001: what it came to is not known: its result is torn$/)
    is(known('complete'))
    await r.minute()
    assert.deepEqual([r.started(), r.state().unknown], [['b'], null])
  }
})

// ---------- what the person starts by hand meanwhile ----------

test('a named step that the person started by hand is waited for between two runs of its launch, and until its pull request shows', async (t) => {
  for (const [code, then] of [[0, 'pr'], [0, 'push'], [3, 'pr']] as const) {
    const r = rig(t, { steps: [step('a', [], { then }), step('b', ['a'])] })
    const { ticket } = await r.looked()
    const l = await r.go.look({ key: KEY, what: { step: { project: 'example', program: 'site', id: 'a' } } })
    assert.ok(l.ok && l.ticket)
    const got = await r.go.start({ key: KEY, ticket: l.ticket })
    assert.ok(got.ok)
    assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
    await r.settled()
    // Its first run is over, and its review has not begun.
    r.world.runs.a = [other(got.run, { what: known('complete') })]
    await r.minute()
    assert.deepEqual([r.state().live, r.started(), r.state().waits[0]], [true, [], 'a: its run is at work'], `${code} ${then}`)
    r.later(30_000)
    r.outs[0]?.exit(code)
    await new Promise((go) => setImmediate(go))
    await r.next()
    if (code !== 0 || then !== 'pr') {
      ended(r, 'stop', /^a: run en_\w+ finished and branch b-a has no open or merged pull request/, 'a')
      continue
    }
    assert.match(r.state().waits[0] as string, LATE)
    r.world.prs = [open(5, 'b-a')]
    await r.next()
    r.merge('a')
    await r.minute()
    assert.deepEqual(r.started(), ['b'])
  }
})

test('one that ends badly while the last read before another start is out: that start is not made, and it is read once more', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b')] })
  const l = await r.go.look({ key: KEY, what: { step: { project: 'example', program: 'site', id: 'a' } } })
  assert.ok(l.ok && l.ticket)
  // Looked at before it was begun by hand, so that it is one of the two.
  const { ticket } = await r.looked()
  assert.ok((await r.go.start({ key: KEY, ticket: l.ticket })).ok)
  await atTheLast(r, async () => {
    const [a] = r.outs
    assert.ok(a)
    r.world.runs.a = [other(a.run, { what: known('stopped'), asks: known(['Which one?']), next: known('answer'), stopPoint: known('brief') })]
    a.exit(3)
    await new Promise((res) => setImmediate(res))
  }, ticket)
  await r.settled()
  ended(r, 'stop', /^a: /, 'a')
  assert.equal(r.seen.starts.length, 1)
})

test('one for a step of the same name in another build is nothing to it', async (t) => {
  const r = rig(t, { steps: [step('a')] })
  const l = await r.go.look({ key: KEY, what: { step: { project: 'example', program: 'other', id: 'a' } } })
  assert.ok(l.ok && l.ticket)
  assert.ok((await r.go.start({ key: KEY, ticket: l.ticket })).ok)
  r.world.runs = {}
  await r.yes()
  assert.deepEqual(r.started(), ['a'])
})

test('one for a step of this program that is not named takes a place of it', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b')], atOnce: 1 })
  const { ticket } = await r.looked({ steps: [{ id: 'b' }] })
  const l = await r.go.look({ key: KEY, what: { step: { project: 'example', program: 'site', id: 'a' } } })
  assert.ok(l.ok && l.ticket)
  const got = await r.go.start({ key: KEY, ticket: l.ticket })
  assert.ok(got.ok)
  r.world.runs.a = [other(got.run, { what: known('complete') })]
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  await r.settled()
  assert.deepEqual([r.started(), r.state().waits], [[], ['b: the program runs 1 at once']])
  r.outs[0]?.exit(0)
  await new Promise((go) => setImmediate(go))
  // Gone on from by hand, a run is the step's by what the atlas has of it.
  const { begun } = r.go.way
  r.go.way.begun = () => [...begun(), { step: null, run: got.run, then: null, ended: null }]
  await r.minute()
  assert.deepEqual([r.started(), r.state().waits], [[], ['b: the program runs 1 at once']])
  r.go.way.begun = begun
  await r.minute()
  assert.deepEqual(r.started(), ['b'])
})

// ---------- the cap ----------

test('what it has used is what was really paid, and for a run that is out the most it can take', async (t) => {
  // Three of three calls each, one after the other, and seven in all.
  const r = rig(t, { steps: [step('a'), step('b', ['a']), step('c', ['b'])] })
  await r.yes({ cap: 7 })
  await r.finish('a', { calls: 2, runs: [1] })
  assert.deepEqual(r.state().started.map((s) => s.spent), [3], 'with the runs that went on by themselves')
  r.merge('a')
  await r.minute()
  assert.deepEqual(r.started(), ['a', 'b'])
  await r.finish('b', { calls: 1 })
  r.merge('b')
  await r.minute()
  assert.deepEqual(r.started(), ['a', 'b', 'c'], '4 of 7 are used, and c takes 3')
})

test('a next step that does not fit ends it, and what is left is said; a run that is out counts whole', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b')] })
  await r.yes({ cap: 5 })
  ended(r, 'stop', /^b is next and can take 3 paid calls, and 2 of the 5 are left$/, 'b')
  assert.deepEqual([r.started(), r.outs.length], [['a'], 1], 'the run of a is left to finish')
  await r.finish('a', { calls: 1 })
  assert.deepEqual([r.state().started[0]?.spent, r.state().live], [1, false], 'and what it paid is still read')
})

test('where it cannot be read what a run paid, its whole cap counts', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b', ['a'])] })
  await r.yes({ cap: 5 })
  await r.finish('a', { calls: 1, torn: true })
  assert.equal(r.state().started[0]?.spent, null)
  r.merge('a')
  await r.minute()
  ended(r, 'stop', /2 of the 5 are left/, 'b')
})

test('where the review of a wave, which must be there, cannot be read whole, all of the reservation stays', async (t) => {
  const first = (file: string, to: (l: Record<string, unknown>) => void): void => {
    const [line, ...rest] = fs.readFileSync(file, 'utf8').split('\n')
    const l = JSON.parse(line as string)
    to(l)
    fs.writeFileSync(file, [JSON.stringify(l), ...rest].join('\n'))
  }
  const losses: [string, number | null, (r: Rig, id: string) => void][] = [
    ['nothing', 5, () => {}],
    ['its process is not named', null, (r, id) => first(r.journal(id), (l) => delete l.pid)],
    ['its process is a text', null, (r, id) => first(r.journal(id), (l) => (l.pid = String(l.pid)))],
    ['its script is not named', null, (r, id) => first(r.journal(id), (l) => delete l.script)],
    ['its journal is of another run', null, (r, id) => first(r.journal(id), (l) => (l.runId = 'en_abcdefgh00000001'))],
    ['its registration is of another run', null, (r, id) => fs.writeFileSync(reg(r, id), fs.readFileSync(reg(r, id), 'utf8').replace(id, 'en_abcdefgh00000001'))],
    ['its registration is gone', null, (r, id) => fs.rmSync(reg(r, id))],
    ['its journal is gone', null, (r, id) => fs.rmSync(r.journal(id))],
  ]
  const reg = (r: Rig, id: string): string => path.join(r.data, 'engine-runs', `${id}.json`)
  for (const [name, spent, lose] of losses) {
    const r = rig(t, { steps: [{ id: 'w', kind: 'wave', tasks: '1', branch: 'b-w', cap: 4, then: 'pr' }, step('b', ['w'])], plan: 'p' })
    await r.yes({ cap: 9 })
    await r.finish('w', { calls: 2, runs: [1], after: () => lose(r, (fs.readdirSync(path.join(r.data, 'engine-runs')).filter((f) => f.endsWith('.json')).sort().at(-1) as string).slice(0, -5)) })
    assert.equal(r.state().started[0]?.spent, spent, name)
    r.merge('w')
    await r.minute()
    if (spent === null) ended(r, 'stop', /^b is next and can take 3 paid calls, and 2 of the 9 are left$/, 'b')
    else assert.deepEqual(r.started(), ['w', 'b'], name)
  }
})

test('which runs must be there is known by what the start was: the review, the last of the wave, and each that was gone on from', async (t) => {
  const r = rig(t)
  const at = r.clock()
  const [wave, review] = [{ script: 'sdd-wave.js' }, { script: 'branch-review.js' }]
  const made = (pid: number, ...runs: [Record<string, unknown>, string][]): string[] => {
    const ids: string[] = []
    for (const [more, what] of runs) {
      ids.push(r.begin(pid, 'x', { ...more, ...(more.follows === 'last' ? { follows: ids.at(-1) } : {}) }))
      r.pay(ids.at(-1) as string, 1, what)
    }
    return ids
  }
  const says = async (pid: number, [run]: string[], must: { wave: boolean; review: boolean }, well = true) => (await paidBy(r.data, { pid, at, run: run as string }, { ...must, well }))?.runs ?? null
  const [both, alone, brief] = [{ wave: true, review: true }, { wave: true, review: false }, { wave: false, review: false }]
  assert.equal(await says(51, made(51, [wave, 'complete'], [review, 'complete']), both), 2)
  assert.equal(await says(52, made(52, [wave, 'complete']), both), null, 'no review')
  assert.equal(await says(54, made(54, [wave, 'complete']), both, false), null, 'one was to come, and why the engine ended is not known')
  assert.equal(await says(55, made(55, [wave, 'stopped']), both, false), 1, 'none was to come')
  assert.equal(await says(56, made(56, [wave, 'complete']), alone), 1, 'nobody was to review')
  assert.equal(await says(57, made(57, [wave, 'stopped']), alone), null, 'it ended well, so one that is complete is not here')
  assert.equal(await says(58, made(58, [wave, 'stopped'], [{ ...wave, follows: 'last' }, 'complete']), alone), 2)
  assert.equal(await says(59, made(59, [wave, 'stopped'], [{ ...wave, follows: 'en_abcdefgh00000001' }, 'complete']), alone), null, 'one between them is not here')
  assert.equal(await says(60, made(60, [wave, 'complete'], [review, 'stopped']), both), null, 'the review that approved is not here')
  assert.equal(await says(61, made(61, [wave, 'complete'], [review, 'stopped'], [{ ...review, follows: 'last' }, 'complete']), both), 3)
  assert.equal(await says(62, made(62, [{}, 'complete']), brief), 1)
})

test('a small call that may have come before a run counts as one, in the cap and in what was paid', async (t) => {
  const r = rig(t, { steps: [step('a', [], { on: 'claude' }), step('b', ['a'], { on: 'claude' }), { id: 'w', kind: 'wave', tasks: '1', branch: 'b-w', cap: 4, then: 'pr' }, { id: 'v', kind: 'wave', tasks: '2', branch: 'b-v', cap: 4 }], plan: 'p', atOnce: 1 })
  const { look } = await r.looked()
  assert.deepEqual(look.steps.map((s) => [s.step, s.cap, s.small, s.most]), [['a', 3, 1, 4], ['b', 3, 1, 4], ['w', 4, 3, 7], ['v', 4, 1, 5]])
  assert.deepEqual(look.steps.map((s) => s.file), [r.brief('a'), r.brief('b'), r.plan, r.plan])
  r.world.look = { notChecked: ['the start may make one'] }
  await r.yes({ steps: [{ id: 'w' }] })
  await r.finish('w', { calls: 2, runs: [1] })
  assert.equal(r.state().started[0]?.spent, 5, 'three calls and one small one before each of two runs')
  await r.ahead.stop({ key: KEY })
  await r.yes({ steps: [{ id: 'v' }] })
  await r.finish('v', { calls: 2, runs: [1] })
  assert.equal(r.state().started[0]?.spent, 4, 'and no more than the engine said may come')
})

test('a small call that no look named may have come all the same: the most of them counts, one for each run', async (t) => {
  // No pings at the look, and on again before the review: nothing but the yes knows of those.
  const r = rig(t, { steps: [{ id: 'w', kind: 'wave', tasks: '1', branch: 'b-w', cap: 4, then: 'pr' }, step('b', ['w'])], plan: 'p' })
  await r.yes({ cap: 7 })
  await r.finish('w', { calls: 2, runs: [1] })
  assert.equal(r.state().started[0]?.spent, 5)
  r.merge('w')
  await r.minute()
  ended(r, 'stop', /^b is next and can take 3 paid calls, and 2 of the 7 are left$/, 'b')
})

test('how many small calls may come is the engine\'s to say: a step on Codex with a fallback on Claude has one, and a step it does not say it of is in no look', async (t) => {
  const r = rig(t, { steps: [step('a', [], { fallback: true })] })
  const { look } = await r.looked({ cap: 4 })
  assert.deepEqual(look.steps.map((s) => [s.on, s.cap, s.small, s.most]), [['codex', 3, 1, 4]])
  no(await r.look({ cap: 3 }), /^a can take 4 paid calls, which is more than the 3/)
  for (const small of [null, 'one', 1.5, -1, 1e999]) {
    r.world.small = small === null ? 'null' : small
    no(await r.look(), /^a: the engine does not say how many small calls may come beside its cap$/)
  }
})

test('a start that would first make a small call, where the yes was to none, is stopped and pays for nothing', async (t) => {
  const r = rig(t, { steps: [step('a')] })
  r.world.look = { notChecked: ["Claude's figures are 90 min old: the start first makes one small paid Haiku call"] }
  await r.yes()
  ended(r, 'stop', /^a: a small paid call may come beside its cap, and your yes was to none: Claude's figures are 90 min old/, 'a')
  assert.deepEqual([r.seen.starts, r.state().started], [[], []])
})

test('what it paid beyond its most counts as it was paid', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b', ['a'])] })
  await r.yes({ cap: 7 })
  await r.finish('a', { calls: 5 })
  assert.deepEqual(r.state().started.map((s) => [s.most, s.spent]), [[3, 5]])
  r.merge('a')
  await r.minute()
  ended(r, 'stop', /^b is next and can take 3 paid calls, and 2 of the 7 are left$/, 'b')
})

test('what a start paid is read from every run of its process, and from no other', async (t) => {
  const r = rig(t)
  const at = r.clock()
  const any = { wave: false, review: false, well: true }
  const mine = r.begin(41, 'x')
  r.later(5)
  const next = r.begin(41, 'x')
  r.pay(mine, 2)
  assert.equal(await paidBy(r.data, { pid: 41, at, run: mine }, any), null, 'one of them has no end yet')
  r.pay(next, 3)
  r.begin(42, 'x')
  assert.deepEqual(await paidBy(r.data, { pid: 41, at, run: mine }, any), { calls: 5, runs: 2 }, 'one of another process that is still at work is not of it')
  assert.deepEqual(await paidBy(r.data, { pid: 41, at: at + 1, run: next }, any), { calls: 3, runs: 1 }, 'nor one from before')
  assert.equal(await paidBy(r.data, { pid: 41, at, run: 'en_zzzzzzzz00000001' }, any), null, 'the run it named is not there')
  // Its folder is gone, and the copy the engine keeps is read.
  fs.mkdirSync(path.join(r.data, 'engine-runs', mine))
  fs.renameSync(r.journal(mine), path.join(r.data, 'engine-runs', mine, 'journal.jsonl'))
  assert.deepEqual(await paidBy(r.data, { pid: 41, at, run: mine }, any), { calls: 5, runs: 2 })
  fs.writeFileSync(r.journal(next), 'x\n')
  assert.equal(await paidBy(r.data, { pid: 41, at, run: mine }, any), null, 'one that cannot be read may be of it')
  assert.equal(await paidBy(path.join(r.data, 'none'), { pid: 41, at, run: mine }, any), null)
})

// ---------- room ----------

test('a vendor with no room now stops it, also where the step says to wait: that is for a start by hand', async (t) => {
  const until = Date.UTC(2027, 0, 1, 18, 5)
  const opens = new Date(until).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const no = { vendor: 'codex', ok: false, why: "Codex's five-hour window is at 99 percent, over 90", until }
  const first = "a: there is no room now: Codex's five-hour window is at 99 percent, over 90"
  for (const [wait, room, problems, why] of [
    [true, [{ vendor: 'claude', ok: true, why: null, until: null }, no], [], `${first}. It opens ${opens}. The step says to wait for it, and that holds for a start by hand`],
    [false, [no], ['the engine would refuse it'], `${first}. It opens ${opens}`],
    [false, [{ ...no, until: null }], [], first],
  ] as const) {
    const r = rig(t, { steps: [step('a', [], wait ? { wait } : {})] })
    r.world.look = { room, problems }
    await r.yes()
    assert.equal(r.state().ended?.why, why)
    assert.deepEqual([r.state().ended?.how, r.seen.starts, r.state().started], ['stop', [], []])
  }
})

test('it never starts a step that would wait for room: the engine is told of no wait, and refuses by itself where the room went meanwhile', async (t) => {
  const r = rig(t, { steps: [step('a', [], { wait: true })] })
  await r.yes()
  const [show] = r.seen.asks.filter((a) => a.at(-1) === '--show')
  assert.deepEqual([show?.includes('--wait'), r.seen.starts[0]?.includes('--wait'), r.started()], [false, false, ['a']])
  // A click goes by what the step says.
  const by = rig(t, { steps: [step('a', [], { wait: true })] })
  await by.go.look({ key: KEY, what: { step: { project: 'example', program: 'site', id: 'a' } } })
  assert.equal(by.seen.asks.at(-1)?.includes('--wait'), true)
})

// ---------- the end ----------

// The very last read of the atlas before the start of b is held open: what comes meanwhile, and then the answer.
async function atTheLast(r: Rig, meanwhile: () => unknown, given?: string): Promise<void> {
  let go = (): void => {}
  let there = false
  const last = (args?: string[]): boolean => args?.at(-1) === '--show' && args.some((x) => x.endsWith('example-b-b'))
  r.world.read = () => {
    if (there || !last(r.seen.asks.at(-1))) return
    there = true
    return new Promise((res) => (go = res))
  }
  const ticket = given ?? (await r.looked()).ticket
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  await r.until('no last read', () => there)
  await meanwhile()
  go()
  await new Promise((res) => setTimeout(res, 50))
  r.world.read = null
}

test('a run that did not come to complete ends it before what that paid is read: no start whose last read is out goes on', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b')] })
  const real = fs.promises.readFile
  let read = (): void => {}
  const held = new Promise<void>((res) => (read = res))
  await atTheLast(r, async () => {
    const [a] = r.outs
    assert.ok(a)
    r.pay(a.run, 2)
    t.mock.method(fs.promises, 'readFile', async (...args: Parameters<typeof real>) => (await held, real(...args)))
    a.exit(1)
    await new Promise((res) => setImmediate(res))
    ended(r, 'stop', /^a: run en_\w+ did not come to complete$/, 'a')
    assert.deepEqual([r.state().started[0]?.out, r.state().started[0]?.spent], [true, null], 'what it paid is not read yet, so it counts whole')
  })
  assert.deepEqual([r.started(), r.seen.starts.length], [['a'], 1])
  read()
  await r.until('what it paid was not put in', () => r.state().started[0]?.out === false)
  assert.equal(r.state().started[0]?.spent, 2)
  assert.equal(JSON.parse(fs.readFileSync(r.file, 'utf8')).started[0].spent, 2)
  ended(r, 'stop', /did not come to complete$/, 'a')
})

// The last read before the start of b already has what the run of a came to, and its engine ends well as that is out.
for (const [who, by] of [['its own run', 'own'], ['a run begun by hand', 'hand']] as const) for (const [what, red] of [['its review is not known', false], ['its pull request is red', true]] as const) {
  test(`${who} ends well while the last read before another start is out, and ${what}: that start is not made, also while what was paid is read`, async (t) => {
    const r = rig(t, { steps: [step('a'), step('b')], cap: 3 })
    let ticket: string | undefined
    if (by === 'hand') {
      const l = await r.go.look({ key: KEY, what: { step: { project: 'example', program: 'site', id: 'a' } } })
      ;({ ticket } = await r.looked())
      assert.ok(l.ok && l.ticket && (await r.go.start({ key: KEY, ticket: l.ticket })).ok)
    }
    r.world.ask = (args) => {
      if (args.at(-1) === '--show' && args.some((x) => x.endsWith('example-b-b'))) {
        r.world.runs.a = [other('en_revw00000001', { isReview: true, what: red ? known('complete') : { known: false, why: 'its result is torn' } })]
        r.world.prs = [open(9, 'b-a')]
        r.world.standings = red ? { 9: failing(['server tests']) } : {}
      }
      return null
    }
    const real = fs.promises.readFile
    let read = (): void => {}
    const held = new Promise<void>((res) => (read = res))
    await atTheLast(r, async () => {
      const [a] = r.outs
      assert.ok(a)
      r.pay(a.run, 2)
      t.mock.method(fs.promises, 'readFile', async (...args: Parameters<typeof real>) => (await held, real(...args)))
      a.exit(0)
      await new Promise((res) => setImmediate(res))
    }, ticket)
    assert.equal(r.seen.starts.length, 1, 'only a was started')
    read()
    await r.settled()
    assert.equal(r.seen.starts.length, 1, 'and so it stays')
    if (red) return ended(r, 'stop', /^pull request #9 for a cannot be merged: .*its checks failed/, 'a')
    assert.deepEqual([r.state().live, r.state().unknown?.why], [true, 'a: pull request #9 is open, and whether its newest review approved it is not known'])
  })
}

test('a run that ends well counts whole until what it paid is read, and the next one that would fit after is not refused for it', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b')], cap: 3 })
  const { ticket } = await r.looked({ cap: 5 })
  const real = fs.promises.readFile
  let read = (): void => {}
  const held = new Promise<void>((res) => (read = res))
  let go = (): void => {}
  let there = false
  r.world.ask = (args) => {
    if (args.at(-1) !== '--show' || !args.some((x) => x.endsWith('example-b-a'))) return null
    // From here on every read of the atlas is held once a is at work.
    r.world.read = () => (r.outs.length === 0 || there ? undefined : ((there = true), new Promise((res) => (go = res))))
    return null
  }
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  await r.until('no read with a at work', () => there)
  const [a] = r.outs
  assert.ok(a)
  r.pay(a.run, 1)
  r.world.runs.a = [other(a.run, { what: known('complete') })]
  r.world.prs = [open(9, 'b-a')]
  t.mock.method(fs.promises, 'readFile', async (...args: Parameters<typeof real>) => (await held, real(...args)))
  a.exit(0)
  await new Promise((res) => setImmediate(res))
  go()
  await new Promise((res) => setTimeout(res, 50))
  assert.deepEqual([r.state().live, r.started(), r.state().unknown?.why], [true, ['a'], 'a: what its run paid is being read'])
  read()
  await r.until('b was not started', () => r.started().length === 2)
  assert.deepEqual([r.started(), r.state().started[0]?.spent], [['a', 'b'], 1])
})

test('after its time nothing is started, what runs is left to finish, and the time is by the clock at the go', async (t) => {
  const r = rig(t)
  const { look, ticket } = await r.looked({ hours: 2 })
  assert.equal(look.until, r.clock() + 2 * HOUR)
  r.later(5 * MIN)
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  await r.settled()
  assert.equal(r.state().look.until, r.clock() + 2 * HOUR)
  await r.finish('a')
  r.merge('a')
  r.later(2 * HOUR - MIN - 1000)
  await r.minute()
  ended(r, 'time', /^its time is over$/, null)
  assert.deepEqual([r.started(), r.outs.map((x) => x.step), r.state().left], [['a', 'b'], ['b'], ['b', 'c', 'd']])
})

test('the person ends it, or its time runs out, while the last read before a start is out: that start is not made', async (t) => {
  for (const [how, meanwhile] of [['you', (r: Rig) => r.ahead.stop({ key: KEY })], ['time', (r: Rig) => r.later(6 * HOUR)]] as const) {
    const r = rig(t, { steps: [step('b')] })
    await atTheLast(r, () => meanwhile(r))
    await r.settled()
    ended(r, how, /./, null)
    assert.deepEqual([r.seen.starts, r.state().started], [[], []])
    assert.deepEqual(r.seen.asks.at(-1)?.at(-1), '--show', 'it was looked at, and no more')
  }
})

test('its time can run out between the look at a step and its start: then it is not started', async (t) => {
  const r = rig(t, { steps: [step('a')] })
  r.world.ask = (a) => (a.at(-1) === '--show' && r.later(2 * HOUR), null)
  await r.yes({ hours: 1 })
  ended(r, 'time', /its time is over/, null)
  assert.equal(r.seen.starts.length, 0)
})

test('the person ends it: nothing more is started, also when a look was on its way, and what runs goes on', async (t) => {
  const r = rig(t)
  await r.yes({ steps: [{ id: 'a' }, { id: 'c' }] })
  await r.finish('a')
  r.merge('a')
  let go = (): void => {}
  r.world.ask = (a) => (a.at(-1) === '--show' ? new Promise((res) => (go = () => res(null))) : null)
  const minute = r.minute()
  await r.until('no look', () => r.seen.asks.at(-1)?.at(-1) === '--show')
  no(await r.ahead.stop({ key: 'w'.repeat(32) }), /not the key/)
  assert.equal(r.state().live, true)
  assert.deepEqual(await r.ahead.stop({ key: KEY }), { ok: true, line: 'nothing more is started' })
  go()
  await minute
  await new Promise((res) => setTimeout(res, 20))
  ended(r, 'you', /^you ended it$/, null)
  assert.deepEqual([r.started(), r.seen.starts.length], [['a'], 1])
  no(await r.ahead.stop({ key: KEY }), /no go-ahead is live/)
})

test('with the wire not answering, the key that the yes was given with ends it, and does nothing else; one that the wire calls wrong does not', async (t) => {
  const away = { ok: false as const, error: 'the wire did not answer in time: nothing was started', key: false }
  for (const wire of [() => away, () => { throw new Error('no wire') }]) {
    const r = rig(t)
    const { ticket } = await r.looked()
    const l = await r.go.look({ key: KEY, what: { step: { project: 'example', program: 'site', id: 'd' } } })
    assert.equal(l.ok, false)
    await r.yes({ steps: [{ id: 'a' }] })
    r.world.key = wire
    const [reads, asks] = [r.seen.reads, r.seen.asks.length]
    no(await r.ahead.stop({ key: 'w'.repeat(32) }), /nothing was started/)
    no(await r.ahead.look({ key: KEY, what: r.what() }), /nothing was started/)
    no(await r.ahead.start({ key: KEY, ticket }), /nothing was started/)
    no(await r.go.look({ key: KEY, what: { step: { project: 'example', program: 'site', id: 'a' } } }), /nothing was started/)
    no(await r.go.stop({ key: KEY, run: 'en_abcdefgh00000001' }), /nothing was started/)
    assert.deepEqual([r.seen.reads, r.seen.asks.length, r.state().live], [reads, asks, true])
    r.world.key = () => ({ ok: false, error: 'that is not the key this machine was last paired with', key: true })
    assert.deepEqual(await r.ahead.stop({ key: KEY }), { ok: false, error: 'that is not the key this machine was last paired with', key: true })
    assert.equal(r.state().live, true)
    r.world.key = wire
    assert.deepEqual(await r.ahead.stop({ key: KEY }), { ok: true, line: 'nothing more is started' })
    ended(r, 'you', /./, null)
    no(await r.ahead.stop({ key: KEY }), /nothing was started/)
  }
})

// ---------- what is not known ----------

test('while it cannot be read where a step stands nothing is started, since when is said, and it asks again', async (t) => {
  const r = rig(t)
  await r.yes({ steps: [{ id: 'c' }] })
  r.world.prs = 'gh did not answer'
  await r.minute()
  const since = r.clock()
  assert.deepEqual(r.state().unknown?.since, since)
  assert.match(r.state().unknown?.why ?? '', /^c: .*gh did not answer/)
  await r.minute()
  assert.deepEqual([r.state().unknown?.since, r.started(), r.state().waits], [since, [], []])
  r.world.prs = [merged(1, 'b-a')]
  await r.minute()
  assert.deepEqual([r.state().unknown, r.started()], [null, ['c']])
})

test('one named step that is not known keeps every other from being started', () => {
  const v = viewWith({ steps: [step('a'), step('b')], runs: { b: 'cannot be read' } })
  assert.equal(turnOf(v, ['a', 'b'], new Set()).is, 'not known')
  assert.deepEqual(turnOf(v, ['a'], new Set()), { is: 'start', step: 'a' })
})

test('it looks when a run of it ends and else once a minute, asks GitHub once for each, and never once it is over', async (t) => {
  const r = rig(t)
  await r.yes({ steps: [{ id: 'c' }] })
  const reads = r.seen.reads
  await r.minute()
  await r.minute()
  assert.equal(r.seen.reads, reads + 2)
  r.world.prs = [merged(1, 'b-a')]
  await r.minute()
  const now = r.seen.reads
  await r.finish('c')
  assert.equal(r.seen.reads, now + 1)
  r.merge('c')
  await r.minute()
  ended(r, 'done', /./, null)
})

// ---------- one at a time, and beside a person ----------

test('one start at a time, and a look of a person\'s is waited for and is no reason to stop', async (t) => {
  const r = rig(t)
  const { ticket } = await r.looked()
  let release = (): void => {}
  let at = 0
  r.world.ask = (a) => {
    if (a.at(-1) !== '--show') return null
    assert.equal(++at, 1, 'two looks at once')
    const over = new Promise<null>((res) => (release = () => (at--, res(null))))
    if (!a.join(' ').includes('example-b-a')) release()
    return over
  }
  const person = r.go.look({ key: KEY, what: { step: { project: 'example', program: 'site', id: 'a' } } })
  await r.until('no look of the person', () => at === 1)
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  await new Promise((res) => setTimeout(res, 20))
  assert.deepEqual([r.started(), r.state().live], [[], true])
  release()
  const l = await person
  assert.ok(l.ok && l.ticket)
  await r.until('no look of its own', () => at === 1)
  no(await r.go.start({ key: KEY, ticket: l.ticket }), /another one is on its way/)
  release()
  await r.settled()
  assert.deepEqual(r.started(), ['a', 'b'])
  no(await r.go.start({ key: KEY, ticket: l.ticket }), /no longer good/)
  assert.equal(r.seen.starts.length, 2)
})

test('one for the whole inbox: a second is refused while one is live, at the look and at the go', async (t) => {
  const r = rig(t)
  const first = await r.looked()
  const second = await r.looked()
  assert.ok((await r.ahead.start({ key: KEY, ticket: first.ticket })).ok)
  await r.settled()
  no(await r.ahead.start({ key: KEY, ticket: second.ticket }), /live already/)
  no(await r.look(), /live already/)
  await r.ahead.stop({ key: KEY })
  no(await r.ahead.start({ key: KEY, ticket: second.ticket }), /no longer good/)
})

// ---------- the look ----------

test('a look makes nothing: for a step that is clear and one that waits alike, the engine is asked who would be paid, from the program\'s own checkout', async (t) => {
  const r = rig(t)
  r.world.ask = (a) => (a[1] === r.brief('b') ? { started: true, code: 0, stdout: JSON.stringify({ seats: ['who would be paid is not known: the kit is not installed'], cap: null, problems: ['the kit is not installed'] }), stderr: '', timedOut: false } : a[1] === r.brief('d') ? { started: true, code: 2, stdout: '', stderr: 'the brief is empty\n', timedOut: false } : null)
  const { look } = await r.looked({ cap: 8 })
  assert.deepEqual(r.seen.asks.map((a) => a.slice(0, 1).concat(a.slice(4))), Array.from({ length: 4 }, () => ['brief', '--repo', 'C:/work/example', '--cap', '3', '--then', 'pr', '--show', '--seats-only']))
  assert.deepEqual(look.steps.map((s) => [s.step, s.on, s.cap, s.then, s.seats]), ['a', 'c'].map((id) => [id, 'codex', 3, 'pr', ['every label: codex, permission mode auto', 'limits in force: 90']]))
  assert.deepEqual(look.left, [{ step: 'b', why: 'the kit is not installed' }, { step: 'd', why: 'the brief is empty' }])
  assert.deepEqual([look.sure, look.all, look.cap, look.hours], [2, 6, 8, 6])
  assert.deepEqual([r.seen.starts, fs.existsSync(r.file)], [[], false])
  // What it does not cover it never starts.
  await r.yes()
  assert.deepEqual(r.started(), ['a'])
  assert.deepEqual(r.state().asked, [{ id: 'a' }, { id: 'c' }])
})

test('the cap covers for certain as many steps as fit when they are the dearest', async (t) => {
  const r = rig(t, { steps: [step('a', [], { cap: 1 }), step('b', [], { cap: 5 }), step('c', [], { cap: 4 })] })
  for (const [cap, sure] of [[5, 1], [8, 1], [9, 2], [10, 3]] as const) assert.equal((await r.looked({ cap })).look.sure, sure, String(cap))
  no(await r.look({ cap: 4 }), /^b can take 5 paid calls, which is more than the 4 for all of them$/)
})

test('a look is refused with every reason at once, and the engine is asked nothing', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b'), step('c'), step('d'), step('e'), step('f'), step('g', [], { on: undefined, cap: undefined }), { id: 'words', kind: 'you' }, step('ok')] })
  r.world.prs = [merged(1, 'b-a'), open(2, 'b-b')]
  r.world.runs = { c: [asking('en_asks00000001', 'which?')], d: [run('en_live00000001')], e: [other('en_done00000001', { what: known('complete') })], f: 'cannot be read' }
  const l = await r.look({ steps: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'words', 'none', 'ok'].map((id) => ({ id })) })
  no(l, /./)
  const said = (l as { error: string }).error.split('\n')
  for (const [i, why] of [/^a: .*merged/, /^b: pull request #2 is open/, /^c: .*asks/, /^d: .*running/, /^e: .*finished/, /^f: .*cannot be read/, /^g: the step names no vendor/, /^words is yours to do/, /no step none$/].entries()) assert.match(said[i] ?? '', why)
  assert.equal(said.length, 9)
  assert.deepEqual(r.seen.asks, [])
})

test('what a step leaves out is taken from the page by the rule of a click, and only that', async (t) => {
  const r = rig(t, { steps: [step('a', [], { on: undefined, cap: undefined, then: undefined })] })
  const one = (s: Omit<AheadStep, 'id'>) => r.look({ steps: [{ id: 'a', ...s }] })
  no(await one({ cap: 2 }), /^a: the step names no vendor/)
  no(await one({ on: 'codex' }), /^a: the step names no cap/)
  await r.yes({ steps: [{ id: 'a', on: 'claude', cap: 2, push: true }] })
  assert.deepEqual(r.seen.starts[0]?.slice(0, 10), ['brief', r.brief('a'), '--repo', 'C:/work/example-b-a', '--on', 'claude', '--cap', '2', '--then', 'pr'])
  const whole = rig(t, { steps: [step('a')] })
  no(await whole.look({ steps: [{ id: 'a', cap: 9 }] }), /names its own cap/)
  no(await whole.look({ steps: [{ id: 'a', push: true }] }), /names its own --then/)
})

test('where the build stands cannot be read, or a brief: there is nothing to say yes to', async (t) => {
  const r = rig(t)
  r.world.answer = { known: false, at: 1, reason: 'no program site' }
  no(await r.look(), /could not be read: no program site/)
  r.world.answer = null
  r.world.prs = 'gh did not answer'
  no(await r.look(), /gh did not answer/)
  r.world.prs = []
  for (const id of ['a', 'b', 'c', 'd']) fs.rmSync(r.brief(id))
  no(await r.look(), /^a: the file .*a\.md cannot be read\nb: /)
})

// ---------- who may, and what is kept ----------

test('a wrong key: nothing is asked, nothing begun, and nothing is said of the build', async (t) => {
  const r = rig(t)
  const { ticket } = await r.looked()
  const had = [r.seen.reads, r.seen.asks.length]
  const wrong = 'w'.repeat(32)
  for (const a of [await r.look({}, wrong), await r.ahead.start({ key: wrong, ticket }), await r.ahead.stop({ key: wrong })]) assert.deepEqual(a, { ok: false, error: 'that is not the key', key: true })
  assert.deepEqual([[r.seen.reads, r.seen.asks.length], r.ahead.read()], [had, null])
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok, 'and the look is still good for who has the key')
})

test('a yes is good once, for ten minutes', async (t) => {
  const r = rig(t)
  const { ticket: old } = await r.looked()
  r.later(TICKET_MS)
  no(await r.ahead.start({ key: KEY, ticket: old }), /no longer good/)
  const { ticket } = await r.looked()
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  await r.settled()
  await r.ahead.stop({ key: KEY })
  no(await r.ahead.start({ key: KEY, ticket }), /no longer good/)
  no(await r.make().ahead.start({ key: KEY, ticket: (await r.looked({ steps: [{ id: 'c' }] })).ticket }), /no longer good/)
})

test('a server started anew does not go on: it says that the go-ahead ended with it, what it had started and what is left', async (t) => {
  const r = rig(t)
  const { ticket } = await r.looked()
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  await r.settled()
  await r.finish('a', { calls: 2 })
  const was = r.state()
  const file = fs.readFileSync(r.file, 'utf8')
  const next = r.make().ahead
  const s = next.read()
  assert.deepEqual([s?.live, s?.ended?.how, s?.started.map((x) => [x.step, x.run, x.spent, x.out]), s?.left], [false, 'restart', was.started.map((x) => [x.step, x.run, x.spent, false]), ['a', 'b', 'c', 'd']])
  assert.deepEqual(s?.asked, was.asked)
  assert.equal(s?.ended?.at, r.clock(), 'when it was last at work')
  assert.equal(fs.readFileSync(r.file, 'utf8'), file, 'a read writes nothing: its port may be taken')
  assert.deepEqual(r.make().ahead.read(), s, 'and once more, the same')
  // Nothing of a file that is damaged.
  for (const text of ['', '{', '[]', '{"live":true}']) {
    fs.writeFileSync(r.file, text)
    assert.equal(r.make().ahead.read(), null, text)
  }
})

test('a file of another form is nothing, whichever field that the page draws is not what it should be', async (t) => {
  const r = rig(t, { steps: [step('a'), step('b', ['a'])] })
  await r.yes()
  await r.finish('a')
  await r.ahead.stop({ key: KEY })
  const good = JSON.parse(fs.readFileSync(r.file, 'utf8')) as Record<string, unknown>
  const is = (over: object): unknown => {
    fs.writeFileSync(r.file, JSON.stringify({ ...good, ...over }).replaceAll('"inf"', '1e999'))
    return r.make().ahead.read()
  }
  assert.ok(is({}))
  assert.ok(is({ unknown: { since: 1, why: 'x' }, ended: null, live: true }))
  const { look, started, ended: end } = good as unknown as { look: { steps: object[] }; started: object[]; ended: object }
  const texts = [null, 7, { a: 1 }]
  const numbers = [null, 'x', -1, 'inf', 1e300]
  const each = (key: string, bad: unknown[], of: (v: object) => object): [string, object][] => bad.map((v) => [`${key}: ${JSON.stringify(v)}`, of({ [key]: v })])
  const run = (v: object): object => ({ started: [{ ...started[0], ...v }] })
  const looks = (v: object): object => ({ look: { ...look, ...v } })
  const covers = (v: object): object => looks({ steps: [{ ...look.steps[0], ...v }] })
  const over = (v: object): object => ({ ended: { ...end, ...v } })
  const wrong: [string, object][] = [
    ...['project', 'program'].flatMap((k) => each(k, texts, (v) => v)), ...each('at', numbers, (v) => v), ...each('live', [null, 'yes'], (v) => v),
    ...each('asked', [null, [null], [{ id: 7 }], [{ id: 'a', on: 'other' }], [{ id: 'a', cap: 'x' }], [{ id: 'a', push: 1 }]], (v) => v),
    ...['waits', 'left'].flatMap((k) => each(k, [null, 'a', [7], [{ a: 1 }]], (v) => v)),
    ...each('unknown', ['x', {}, { since: 'x', why: 'x' }, { since: 1, why: {} }], (v) => v),
    ...each('started', [null, [null], 'a'], (v) => v),
    ...each('step', texts, run), ...each('run', [7, 'javascript:alert(1)', '../x'], run), ...['at', 'most'].flatMap((k) => each(k, numbers, run)), ...['spent', 'ended'].flatMap((k) => each(k, numbers.slice(1), run)), ...each('out', [null, 'x'], run),
    ...each('steps', [null, [null]], looks), ...['cap', 'hours', 'until', 'sure', 'all'].flatMap((k) => each(k, numbers, looks)), ...each('left', [null, [null], [{ step: 'a' }], [{ step: 'a', why: 7 }]], looks),
    ...['step', 'file'].flatMap((k) => each(k, texts, covers)), ...['cap', 'small', 'most'].flatMap((k) => each(k, numbers, covers)), ...each('on', ['other'], covers), ...each('then', ['merge'], covers), ...each('seats', [null, [7]], covers),
    ...each('ended', ['x', {}], (v) => v), ...each('at', numbers, over), ...each('how', [null, 'later', 'toString'], over), ...each('why', texts, over), ...each('step', [7, {}], over),
    ['over, with no end', { ended: null }], ['live, with an end', { live: true }],
    ['no server', { server: null }], ['a server with no process', { server: { pid: 'x', port: 1, at: 1 } }], ['no time of the server', { server: { pid: 1, port: 1, at: 'x' } }], ['no port', { server: { pid: 1, port: 'x', at: 1 } }],
  ]
  for (const [name, over] of wrong) assert.equal(is(over), null, name)
})

test('no key and no ticket is in the file, in what is said or in an error', async (t) => {
  const r = rig(t)
  const { ticket } = await r.looked()
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  await r.settled()
  await r.finish('a')
  r.world.answer = undefined as never
  Object.defineProperty(r.world, 'answer', { get: () => { throw new Error(`${KEY} ${ticket}`) } })
  await r.minute()
  ended(r, 'stop', /^the inbox failed at this/, null)
  const all = fs.readdirSync(r.data, { recursive: true, encoding: 'utf8' }).filter((f) => fs.statSync(path.join(r.data, f)).isFile())
  assert.ok(all.some((f) => f.endsWith('ahead.json')))
  for (const f of all) for (const secret of [KEY, ticket]) assert.ok(!f.includes(secret) && !fs.readFileSync(path.join(r.data, f), 'utf8').includes(secret), f)
  assert.ok(!JSON.stringify(r.state()).includes(ticket))
})

test('a yes that cannot be written down begins nothing', async (t) => {
  const r = rig(t)
  const { ticket } = await r.looked()
  fs.writeFileSync(path.join(r.data, 'go'), 'a file in the place of the folder')
  no(await r.ahead.start({ key: KEY, ticket }), /could not be written down, so nothing was begun/)
  assert.deepEqual([r.ahead.read(), r.seen.starts], [null, []])
})

test('a body is held to its form', () => {
  const what = { project: 'p', program: 'q', steps: [{ id: 'a', on: 'codex', cap: 1, push: true }, { id: 'b' }], cap: 3, hours: 24 }
  assert.deepEqual(aheadInput.look({ key: 'k', what }), { input: { key: 'k', what } })
  for (const over of [{ cap: 0 }, { cap: 1.5 }, { cap: undefined }, { hours: 0 }, { hours: 25 }, { hours: 1.5 }, { hours: '3' }, { steps: [] }, { steps: 'a' }, { steps: [null] }, { steps: [{ id: '-a' }] }, { steps: [{ id: 'a' }, { id: 'a' }] }, { steps: [{ id: 'a', on: 'other' }] }, { steps: [{ id: 'a', cap: 0 }] }, { steps: [{ id: 'a', push: 'yes' }] }, { steps: [{ id: 'a', after: 'en_abcdefgh' }] }, { steps: Array.from({ length: 51 }, (_, i) => ({ id: `s${i}` })) }, { project: '' }, { program: '--x' }, { more: 1 }]) assert.ok('error' in aheadInput.look({ key: 'k', what: { ...what, ...over } }), JSON.stringify(over))
  for (const body of [null, [], {}, { key: '', what }, { key: 'k', what, more: 1 }]) assert.ok('error' in aheadInput.look(body))
  assert.deepEqual(aheadInput.stop({ key: 'k' }), { input: { key: 'k' } })
  for (const body of [null, {}, { key: 7 }, { key: 'k', run: 'x' }]) assert.ok('error' in aheadInput.stop(body))
})
