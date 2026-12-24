// What a change would unlock, on made-up programs. Every case goes through the readers of given.ts, so what
// is compared is what a file can say. The program "lantern" is in fixtures/lantern; the rest are small and
// written where they are used. No files but the fixture, no process, no clock.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { range } from '../src/costs.ts'
import { COSTS } from '../src/costs.ts'
import { parseChange, parseFacts } from '../src/given.ts'
import type { Change, Given } from '../src/given.ts'
import { parseProgram } from '../src/program.ts'
import type { Program } from '../src/program.ts'
import { stateOf } from '../src/state.ts'
import { whatIfText } from '../src/whatif-text.ts'
import { whatIf } from '../src/whatif.ts'
import type { Place, StepView, WhatIf } from '../src/whatif.ts'

type Doc = Record<string, unknown>

const program = (steps: Doc[], over: Doc = {}): Program => {
  const got = parseProgram(JSON.stringify({ version: 1, name: 'made-up', repo: '.', base: 'main', steps, ...over }))
  return got.ok ? got.program : assert.fail(JSON.stringify(got.problems))
}
const NONE: Doc = { version: 1, pullRequests: [], rulings: [], done: [], runs: [], holds: [] }
const facts = (p: Program, over: Doc = {}): Given => {
  const got = parseFacts(JSON.stringify({ ...NONE, ...over }), p)
  return got.ok ? got.value : assert.fail(JSON.stringify(got.faults))
}
const change = (p: Program, g: Given, changes: Doc[]): Change[] => {
  const got = parseChange(JSON.stringify({ version: 1, changes }), p, g)
  return got.ok ? got.value : assert.fail(JSON.stringify(got.faults))
}
const compare = (p: Program, over: Doc, changes: Doc[]): WhatIf => {
  const g = facts(p, over)
  return whatIf(p, g, change(p, g, changes))
}

const wave = (id: string, needs: string[] = [], over: Doc = {}): Doc => ({ id, kind: 'wave', tasks: '1', branch: `b-${id}`, cap: 5, needs, ...over })
const you = (id: string, needs: string[] = []): Doc => ({ id, kind: 'you', needs })
const pr = (number: number, id: string, state = 'OPEN'): Doc => ({ number, state, headRefName: `b-${id}`, baseRefName: 'main', mergedAt: state === 'MERGED' ? '2026-12-01T10:00:00Z' : null, url: `https://example.com/pull/${number}` })
const live = (runId: string): Doc => ({ runId, ended: false, ownerAlive: true })

const view = (side: { steps: StepView[] }, id: string): StepView => side.steps.find((s) => s.step === id) ?? assert.fail(`no step ${id}`)
const place = (side: { steps: StepView[] }, id: string): Place['is'] => view(side, id).place.is
const became = (w: WhatIf): string[] => w.difference.wouldBecomeReady.map((x) => x.step)

const LANTERN = path.join(import.meta.dirname, 'fixtures', 'lantern')
const file = (name: string): Doc => JSON.parse(fs.readFileSync(path.join(LANTERN, name), 'utf8')) as Doc
const lantern = (changes: Doc[], over: Doc = {}): WhatIf => {
  const { steps, ...top } = file('program.json')
  return compare(program(steps as Doc[], top), { ...file('facts.json'), ...over }, changes)
}
const RULED = { ruled: 'evidence-format' }
const MERGED = { merged: 'signal' }

// ---------- two prerequisites ----------

test('each of two prerequisites alone unlocks nothing, and says what is left; both together open the review', () => {
  const ruled = lantern([RULED])
  assert.deepEqual(became(ruled), [])
  assert.deepEqual(ruled.difference.stillWaits[0], { step: 'review-signal', met: ['ruled:evidence-format'], left: [{ need: 'merged:signal', text: 'signal has pull request #41 open, not yet merged into main', person: true }] })
  assert.deepEqual(ruled.difference.furtherOn, { layers: [], thenStillWaits: [] })

  const merged = lantern([MERGED])
  assert.deepEqual(became(merged), [])
  assert.deepEqual(merged.difference.stillWaits[0], { step: 'review-signal', met: ['merged:signal'], left: [{ need: 'ruled:evidence-format', text: 'the ruling "evidence-format" has not been made', person: true }] })
  assert.match(whatIfText(merged), /review-signal: merged:signal would hold, and that alone does not free it\. Left\n {6}ruled:evidence-format \(a person\)/)

  const both = lantern([RULED, MERGED])
  assert.deepEqual(became(both), ['review-signal'])
  assert.deepEqual(both.difference.wouldNowFit, ['review-signal'])
})

test('two that share the one place left: the first in the order has it, and the other is crowded out by name', () => {
  const w = lantern([RULED, MERGED])
  assert.equal(place(w.baseline, 'docs'), 'would fit')
  assert.deepEqual(w.difference.wouldNotFit, [{ step: 'docs', fitBefore: true, by: [{ step: 'lens', how: 'is held', who: ['lane two'] }, { step: 'review-signal', how: 'is ahead in the order' }] }])
})

test('one at once with one lane held: both that are ready are crowded out by the held one, and the held one is no opening', () => {
  const w = lantern([RULED, MERGED, { atOnce: 1 }])
  const by = [{ step: 'lens', how: 'is held', who: ['lane two'] }]
  assert.deepEqual(w.difference.wouldNotFit, [{ step: 'review-signal', by, fitBefore: false }, { step: 'docs', by, fitBefore: true }])
  assert.deepEqual([w.difference.wouldNowFit, w.difference.wouldStillFit], [[], []])
  assert.equal(view(w.projected, 'lens').state, 'ready')
  assert.equal(place(w.projected, 'lens'), 'takes one')
})

test('a step that needs nothing of the change goes on where there is room for it', () => {
  const w = lantern([RULED, MERGED, { atOnce: 3 }])
  assert.deepEqual([w.difference.wouldNowFit, w.difference.wouldStillFit, w.difference.wouldNotFit], [['review-signal'], ['docs'], []])
})

// ---------- places ----------

test('a held step takes a place in every state but done, and is never an opening', () => {
  const p = program([wave('a'), wave('b', ['ruled:x']), wave('c'), wave('d')], { atOnce: 1 })
  const held = (step: string, over: Doc = {}): WhatIf => compare(p, { holds: [{ step, who: 'lane two' }], ...over }, [])
  assert.equal(place(held('a').projected, 'c'), 'would not fit', 'held and ready')
  assert.equal(place(held('b').projected, 'c'), 'would not fit', 'held and waiting')
  assert.equal(place(held('a', { pullRequests: [pr(1, 'a')] }).projected, 'c'), 'would not fit', 'held and in review')
  assert.equal(place(held('a', { runs: { a: [{ runId: 'r', ended: false, ownerAlive: false }], b: [], c: [], d: [] } }).projected, 'c'), 'would not fit', 'held and stopped')
  assert.equal(place(held('a', { pullRequests: [pr(1, 'a', 'MERGED')] }).projected, 'c'), 'would fit', 'held and done')
  assert.equal(place(held('c').projected, 'c'), 'takes one')
  assert.equal(held('c').projected.steps.filter((s) => s.place.is === 'would fit').length, 0)
})

test('a step held and running has one place, and two who hold one step have one', () => {
  const p = program([wave('a'), wave('b')], { atOnce: 2 })
  const w = compare(p, { holds: [{ step: 'a', who: 'lane two' }, { step: 'a', who: 'lane one' }], runs: { a: [live('r')], b: [] } }, [])
  assert.deepEqual(w.baseline.taken, [{ step: 'a', how: 'runs', who: ['lane one', 'lane two'] }])
  assert.equal(place(w.baseline, 'b'), 'would fit')
})

test('a step that runs takes a place; one that may be running leaves it not known whether there is one', () => {
  const p = program([wave('a'), wave('b')])
  const runs = compare(p, { runs: { a: [live('r')], b: [] } }, [])
  assert.deepEqual(runs.difference.wouldNotFit, [{ step: 'b', by: [{ step: 'a', how: 'runs' }], fitBefore: false }])
  const may = compare(p, { runs: { b: [] } }, [])
  assert.deepEqual(may.projected.mayBeTaken, [{ step: 'a', how: 'may be running' }])
  assert.deepEqual(may.difference.fitNotKnown, [{ step: 'b', because: ['a may be running: its runs are not known: the facts file does not say'] }])
  assert.deepEqual([may.difference.wouldStillFit, may.difference.wouldNotFit], [[], []])
})

test('a place taken for certain crowds out whatever else is not known', () => {
  const p = program([wave('a'), wave('b'), wave('c')])
  const w = compare(p, { runs: { a: [live('r')], c: [] } }, [])
  assert.deepEqual(w.difference.wouldNotFit, [{ step: 'c', by: [{ step: 'a', how: 'runs' }], fitBefore: false }])
})

test('a held step that may be merged may be done, and then its hold takes no place', () => {
  const p = program([wave('a'), wave('b')])
  const w = compare(p, { pullRequests: { list: [], truncated: true, complete: ['b-b'] }, holds: [{ step: 'a', who: 'lane two' }] }, [])
  assert.deepEqual(w.projected.mayBeTaken, [{ step: 'a', how: 'is held, or done', who: ['lane two'] }])
  assert.match(w.difference.fitNotKnown[0]?.because.join() ?? '', /^a is held by lane two, or is done: the pull request list is cut/)
  const unread = compare(p, { runs: { b: [] }, holds: [{ step: 'a', who: 'lane two' }] }, [])
  assert.equal(place(unread.projected, 'b'), 'would not fit', 'not merged, so held for certain, whatever its runs are')
})

test('a step that may be ready, and is ahead in the order, leaves the place of the one behind it not known', () => {
  const p = program([wave('a', ['ruled:x']), wave('b')])
  const w = compare(p, { rulings: { notKnown: 'the file is locked' } }, [])
  assert.deepEqual(w.difference.fitNotKnown, [{ step: 'b', because: ['a may be ready, and is ahead of it in the order: ruled:x: the rulings are not known: the file is locked'] }])
  assert.equal(place(compare(p, { rulings: { notKnown: 'locked' } }, [{ order: ['b', 'a'] }]).projected, 'b'), 'would fit', 'behind it, it is no rival')
  const sure = program([wave('z'), wave('a', ['ruled:x', 'merged:z']), wave('b')], { atOnce: 2 })
  assert.equal(place(compare(sure, { rulings: { notKnown: 'locked' } }, []).projected, 'b'), 'would fit', 'a waits for z whatever the ruling is')
})

test('who holds what left out is not known, so no place is sure; an empty list says that nobody does', () => {
  const p = program([wave('a')])
  const g = parseFacts(JSON.stringify({ version: 1, pullRequests: [], rulings: [], done: [], runs: [] }), p)
  assert.ok(g.ok)
  const w = whatIf(p, g.value, [])
  assert.equal(view(w.projected, 'a').state, 'ready')
  assert.deepEqual(w.difference.fitNotKnown, [{ step: 'a', because: ['who holds a step outside the engine is not known: the facts file does not say'] }])
  assert.equal(place(compare(p, {}, []).projected, 'a'), 'would fit')
})

// ---------- the changes ----------

test('a merge says what it rests on: an open pull request, none, or one that cannot be told', () => {
  const p = program([wave('a'), wave('b', ['merged:a'])])
  const rests = (over: Doc): string | undefined => compare(p, over, [{ merged: 'a' }]).supposed[0]?.rests
  assert.equal(rests({ pullRequests: [pr(1, 'a')] }), 'an open pull request')
  assert.equal(rests({}), 'no open pull request')
  assert.equal(rests({ pullRequests: [pr(1, 'a', 'CLOSED')] }), 'no open pull request')
  assert.equal(rests({ pullRequests: { notKnown: 'gh is not there' } }), 'not known')
  assert.equal(rests({ pullRequests: { list: [], truncated: true } }), 'not known')
  assert.equal(rests({ pullRequests: { list: [], truncated: true, complete: ['b-a'] } }), 'no open pull request')
  assert.match(whatIfText(compare(p, {}, [{ merged: 'a' }])), /it has no open pull request: this supposes its work, its review and its pull request as well/)
})

test("a merge makes a step done whatever its run says, as the reducer has it, and the run is named", () => {
  const p = program([wave('a'), wave('b')])
  const w = compare(p, { pullRequests: [pr(1, 'a')], runs: { a: [live('en_live')], b: [] } }, [{ merged: 'a' }])
  assert.deepEqual([view(w.baseline, 'a').state, view(w.projected, 'a').state], ['running', 'done'])
  assert.deepEqual(w.difference.wouldNowFit, ['b'])
  assert.match(w.supposed[0]?.text ?? '', /Now it is running: run en_live is running/)
})

test('a hold added takes a place, and one released gives it back', () => {
  const p = program([wave('a'), wave('b')])
  const added = compare(p, {}, [{ held: 'a', who: 'lane two' }])
  assert.deepEqual(added.difference.wouldNotFit, [{ step: 'b', by: [{ step: 'a', how: 'is held', who: ['lane two'] }], fitBefore: false }])
  const released = compare(p, { holds: [{ step: 'b', who: 'lane two' }] }, [{ released: 'b' }])
  assert.deepEqual(released.difference.wouldNowFit, ['a'])
  const unsure = compare(p, { holds: { notKnown: 'nobody was asked' } }, [{ released: 'a' }])
  assert.equal(place(unsure.projected, 'a'), 'not known', 'who holds b is still not known')
})

test('a new order moves the order the conductor follows, where no step goes before one it needs', () => {
  const p = program([wave('a'), wave('b'), wave('c', ['merged:b'])])
  const w = compare(p, {}, [{ order: ['c', 'b', 'a'] }])
  assert.deepEqual([w.baseline.order, w.projected.order], [['a', 'b', 'c'], ['b', 'c', 'a']])
  assert.deepEqual([w.difference.wouldNowFit, w.difference.wouldNotFit], [['b'], [{ step: 'a', by: [{ step: 'b', how: 'is ahead in the order' }], fitBefore: true }]])
  assert.match(w.supposed[0]?.text ?? '', /The conductor follows b, c, a/)
  assert.deepEqual(w.forecast.projected, w.forecast.baseline, 'an order is no work')
  const same = compare(p, {}, [{ order: ['a', 'c', 'b'] }])
  assert.deepEqual([same.supposed[0]?.altered, same.altersNothing], [false, true])
})

test('an empty change, and one that is so already, are allowed and said to alter nothing', () => {
  const p = program([wave('a', ['ruled:x', 'done:y']), you('y')])
  assert.equal(compare(p, {}, []).altersNothing, true)
  const w = compare(p, { rulings: ['x'], done: ['y'] }, [{ ruled: 'x' }, { done: 'y' }, { atOnce: 1 }])
  assert.equal(w.altersNothing, true)
  assert.deepEqual(w.supposed.map((s) => s.altered), [false, false, false])
  assert.match(whatIfText(w), /as it is already[\s\S]*This alters nothing/)
  assert.equal(compare(p, {}, [{ atOnce: 2 }]).altersNothing, false)
})

// ---------- shapes ----------

test('a diamond: one side merged opens nothing below, both do, and further on is told from one of them', () => {
  const p = program([wave('top'), wave('left', ['merged:top']), wave('right', ['merged:top']), wave('bottom', ['merged:left', 'merged:right'])], { atOnce: 2 })
  const w = compare(p, { pullRequests: [pr(1, 'top')] }, [{ merged: 'top' }])
  assert.deepEqual(became(w), ['left', 'right'])
  assert.deepEqual(w.difference.furtherOn.layers.map((l) => [l.assumes.map((x) => x.step), l.wouldBecomeReady.map((x) => x.step)]), [[['left', 'right'], ['bottom']], [['bottom'], []]])
  const one = compare(p, { pullRequests: [pr(1, 'top', 'MERGED'), pr(2, 'left')] }, [{ merged: 'left' }])
  assert.deepEqual(became(one), [])
  assert.deepEqual(one.difference.stillWaits, [{ step: 'bottom', met: ['merged:left'], left: [{ need: 'merged:right', text: 'right has no pull request merged into main', person: false }] }])
})

test('a long chain is followed to its end, a layer a step', () => {
  const p = program(Array.from({ length: 40 }, (_, i) => wave(`s${i}`, i === 0 ? ['ruled:go'] : [`merged:s${i - 1}`])))
  const w = compare(p, {}, [{ ruled: 'go' }])
  assert.deepEqual(became(w), ['s0'])
  assert.deepEqual(w.difference.furtherOn.layers.map((l) => l.wouldBecomeReady.map((x) => x.step).join()), [...Array.from({ length: 39 }, (_, i) => `s${i + 1}`), ''])
})

test('a you step in the middle becomes ready for a person, is on their queue and is no opening', () => {
  const p = program([wave('a'), you('look', ['merged:a']), wave('b', ['done:look'])])
  const w = compare(p, { pullRequests: [pr(1, 'a')] }, [{ merged: 'a' }])
  assert.deepEqual(w.difference.wouldBecomeReady, [{ step: 'look', before: 'waits', person: true, place: { is: 'asks for none' } }])
  assert.deepEqual([w.difference.wouldNowFit, w.difference.wouldStillFit], [[], []])
  assert.deepEqual(w.difference.queue.appears.map((q) => q.kind), ['you'])
  assert.deepEqual(w.difference.queue.goes.map((q) => q.kind), ['merge'])
  assert.deepEqual(w.difference.furtherOn.layers[0], { assumes: [{ step: 'look', person: true }], wouldBecomeReady: [{ step: 'b', person: false }] })
  assert.match(whatIfText(w), /look {2}\(waits before\); it is yours to do/)
  assert.deepEqual(became(compare(p, { pullRequests: [pr(1, 'a', 'MERGED')] }, [{ done: 'look' }])), ['b'])
})

test('a ruling that comes to be all that is missing goes on the queue, and one that serves more steps says for whom before', () => {
  const p = program([wave('a'), wave('b', ['merged:a', 'ruled:x']), wave('c', ['ruled:x'])])
  const w = compare(p, { pullRequests: [pr(1, 'a')] }, [{ merged: 'a' }])
  assert.deepEqual(w.difference.queue.appears, [])
  assert.deepEqual(w.difference.queue.stays.map((q) => [q.item.kind === 'ruling' && q.item.steps, q.stepsBefore]), [[['b', 'c'], ['c']]])
  assert.deepEqual(lantern([MERGED]).difference.queue.appears.map((q) => q.kind), ['ruling'])
})

test('all done: nothing is left, nothing opens, and the forecast is empty on both sides', () => {
  const p = program([wave('a'), you('y')])
  const w = compare(p, { pullRequests: [pr(1, 'a', 'MERGED')], done: ['y'] }, [{ atOnce: 4 }])
  assert.deepEqual(w.projected.steps.map((s) => s.state), ['done', 'done'])
  assert.deepEqual([became(w), w.difference.stillWaits, w.projected.queue], [[], [], []])
  assert.deepEqual([w.forecast.baseline, w.forecast.projected], [{ empty: true }, { empty: true }])
  assert.match(whatIfText(w), /as given nothing is left; supposed nothing is left/)
})

// ---------- not known ----------

test('the pull request list not known: no wave opens or closes, and a step of your own is still answered', () => {
  const p = program([wave('a'), wave('b', ['merged:a']), you('y', ['ruled:x']), you('z', ['merged:a'])])
  const w = compare(p, { pullRequests: { notKnown: 'gh is not there' } }, [{ ruled: 'x' }])
  assert.deepEqual(became(w), ['y'])
  assert.deepEqual(w.notKnown.map((x) => x.step), ['a', 'b', 'z'])
  assert.deepEqual([w.difference.wouldNowFit, w.difference.wouldNotFit, w.difference.stillWaits], [[], [], []])
  assert.match(whatIfText(w), /Not known, so neither opened nor closed\n {2}a: the pull request list is not known: gh is not there/)
  const nothing = compare(p, { pullRequests: { notKnown: 'gh is not there' } }, [])
  assert.match(whatIfText(nothing), /Would become ready\n {2}nothing that is known; see Not known/)
})

test('a list that is not known still takes what is supposed of it, and only that', () => {
  const p = program([wave('a', ['ruled:x']), wave('b', ['ruled:x', 'ruled:y'])])
  const w = compare(p, { rulings: { notKnown: 'locked' } }, [{ ruled: 'x' }])
  assert.deepEqual(w.difference.wouldBecomeReady.map((x) => [x.step, x.before]), [['a', 'not known']])
  assert.deepEqual(w.notKnown, [{ step: 'b', met: ['ruled:x'], because: ['ruled:y: the rulings are not known: locked'] }])

  const q = program([wave('a'), wave('b'), you('one', ['merged:a']), you('two', ['merged:a', 'merged:b']), you('three', ['done:one']), wave('c', ['done:one'])])
  const m = compare(q, { pullRequests: { notKnown: 'gh is not there' }, done: { notKnown: 'locked' } }, [{ merged: 'a' }, { done: 'one' }])
  assert.deepEqual(m.projected.steps.map((s) => s.state), ['done', 'not known', 'done', 'not known', 'not known', 'not known'])
  const known = compare(q, { pullRequests: { notKnown: 'gh is not there' } }, [{ merged: 'a' }])
  assert.deepEqual(became(known), ['one'])
  assert.deepEqual(known.notKnown.find((x) => x.step === 'two')?.because, ['merged:b: the pull request list is not known: gh is not there'])
})

test('a list cut at its limit: a branch asked for by name is answered, one that was not is not known', () => {
  const p = program([wave('a'), wave('b'), wave('c', ['merged:a'])], { atOnce: 2 })
  const w = compare(p, { pullRequests: { list: [pr(1, 'a')], truncated: true, complete: ['b-a', 'b-c'] } }, [{ merged: 'a' }])
  assert.deepEqual(w.projected.steps.map((s) => s.state), ['done', 'not known', 'ready'])
  assert.equal(place(w.projected, 'c'), 'would fit', 'b may take one of the two')
  assert.deepEqual(w.notKnown.map((x) => x.step), ['b'])
})

// ---------- the forecast ----------

test('a merge of work not yet made takes that work, forecast by itself, out of the count', () => {
  const p = program([wave('a', [], { tasks: '1,2', builds: 'claude' }), wave('b', ['merged:a'], { builds: 'claude' })])
  const f = compare(p, {}, [{ merged: 'a' }]).forecast
  assert.deepEqual(f.difference.calls, { is: 'less', lo: 10, hi: 20, steps: ['a'] })
  assert.deepEqual(f.difference.minutes, { is: 'less', lo: 30, hi: 110, steps: ['a'] })
  assert.deepEqual(f.difference.windows, [{ vendor: 'claude', points: { is: 'less', lo: 20, hi: 40, steps: ['a'] } }])
  assert.deepEqual(f.difference.finish.is, 'not subtracted')
  assert.deepEqual(compare(p, { pullRequests: [pr(1, 'a')] }, [{ merged: 'a' }]).forecast.difference.calls, { is: 'none' }, 'in review its work is made')
})

test('a step with no figure beside one with figures: a difference it is part of is not known, and never 0', () => {
  const p = program([wave('a'), { id: 's', kind: 'session', branch: 'b-s' }])
  const w = compare(p, {}, [{ merged: 's' }])
  assert.deepEqual(w.forecast.difference.calls, { is: 'not known', why: 's has no figure' })
  assert.match(whatIfText(w), /calls\n {6}as given 5 to 10; supposed 5 to 10\n {6}difference not known: s has no figure/)
  assert.deepEqual(compare(p, {}, [{ atOnce: 2 }]).forecast.difference.calls, { is: 'none' })
  assert.deepEqual(compare(p, {}, [{ merged: 'a' }]).forecast.difference.calls, { is: 'not known', why: 'there is no figure as supposed' })
  const more = program([wave('a'), wave('b'), { id: 's', kind: 'session', branch: 'b-s' }])
  assert.deepEqual(compare(more, {}, [{ merged: 'a' }, { merged: 's' }]).forecast.difference.calls, { is: 'not known', why: 's has no figure' }, 'a sum short of s is not the difference')
  const only = program([{ id: 's', kind: 'session', branch: 'b-s' }])
  assert.match(whatIfText(compare(only, {}, [])), /calls\n {6}as given no figure; supposed no figure\n {6}difference not known: there is no figure on either side/)
})

test('work that may be done already is no known difference', () => {
  const p = program([wave('a'), wave('b')])
  const f = compare(p, { pullRequests: { notKnown: 'gh is not there' } }, [{ merged: 'a' }]).forecast
  assert.deepEqual(f.difference.calls, { is: 'not known', why: 'whether a had work left is not known' })
  assert.equal(f.difference.sittings.is, 'not known')
  assert.deepEqual(f.countsNotKnown, { baseline: ['a', 'b'], projected: ['b'] })
})

test('the costs are printed with every source, a session step\'s own as well', () => {
  const p = program([{ id: 's', kind: 'session', branch: 'b-s' }])
  const text = whatIfText(compare(p, {}, []))
  for (const source of [COSTS.callsPerTask, COSTS.minutesPerTask, COSTS.windowPerCall.claude, COSTS.windowPerCall.codex, COSTS.mergeWaitMinutes].map((c) => c.source)) assert.ok(text.includes(source))
  const costs = { ...COSTS, session: { calls: range(1, 2, 'a made-up count'), minutes: range(3, 4, 'a made-up clock') } }
  const w = whatIf(p, facts(p), [{ kind: 'merged', step: 's' }], costs)
  assert.deepEqual(w.forecast.difference.calls, { is: 'less', lo: 1, hi: 2, steps: ['s'] })
  assert.match(whatIfText(w), /source: a made-up count[\s\S]*source: a made-up clock/)
})

// ---------- what it is not ----------

test('it is a projection: it says so, prints no command, and names no field as a go-ahead', () => {
  for (const w of [lantern([RULED, MERGED]), lantern([RULED, MERGED, { atOnce: 3 }, { released: 'lens' }]), lantern([], { runs: { signal: [{ runId: 'r', ended: true, how: 'capped', next: null, stopPoint: null }] } })]) {
    const text = whatIfText(w)
    const json = JSON.stringify(w)
    assert.ok(text.includes(w.projection) && json.includes('it gives no permission, and it starts nothing'))
    for (const said of [text, json]) assert.doesNotMatch(said, /npm run|engine --|conductor\/src\/main|--repo|--cap/)
    const keys = new Set<string>()
    JSON.stringify(w, (k: string, v: unknown) => (keys.add(k), v))
    for (const k of keys) assert.doesNotMatch(k, /start|launch|clear|dispatch|command|permi|allow|approv|proceed|\bgo\b|\bok\b/i, k)
  }
})

const frozen = <T>(v: T): T => {
  if (typeof v !== 'object' || v === null || Object.isFrozen(v)) return v
  if (v instanceof Map || v instanceof Set) {
    for (const x of v.values()) frozen(x)
    for (const k of ['set', 'add', 'delete', 'clear']) if (k in v) Object.defineProperty(v, k, { value: () => assert.fail(`${k} was called on what was given`) })
  } else for (const x of Object.values(v)) frozen(x)
  return Object.freeze(v)
}

test('nothing it is given is changed, and the baseline worked out again after it is the same', () => {
  const { steps, ...top } = file('program.json')
  const p = frozen(program(steps as Doc[], top))
  const g = frozen(facts(p, file('facts.json')))
  const before = stateOf(p, g.facts)
  const changes = frozen(change(p, g, [RULED, MERGED, { order: ['ship', 'docs', 'lens', 'review-signal', 'signal'] }, { held: 'docs', who: 'lane one' }, { released: 'lens' }, { atOnce: 3 }]))
  const first = JSON.stringify(whatIf(p, g, changes))
  assert.deepEqual(stateOf(p, g.facts), before)
  assert.equal(JSON.stringify(whatIf(p, g, changes)), first)
  assert.deepEqual(whatIf(p, g, []).baseline, (JSON.parse(first) as WhatIf).baseline)
})

test('the changes are applied together: their order in the file makes no difference', () => {
  const list = [RULED, MERGED, { atOnce: 1 }, { released: 'lens' }, { held: 'docs', who: 'lane one' }]
  assert.equal(JSON.stringify(lantern([...list].reverse())), JSON.stringify(lantern(list)))
})
