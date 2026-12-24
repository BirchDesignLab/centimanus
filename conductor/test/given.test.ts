// The facts file and the change file: what they are read as, and every problem they can have. Text in,
// values out: no files, no process, no clock.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PR_LIMIT } from '../src/facts.ts'
import { parseChange, parseFacts, textFaults } from '../src/given.ts'
import type { Checked, Given } from '../src/given.ts'
import { parseProgram } from '../src/program.ts'
import type { Program } from '../src/program.ts'

const program = ((): Program => {
  const got = parseProgram(JSON.stringify({ version: 1, name: 'n', repo: '.', base: 'main', steps: [{ id: 'a', kind: 'wave', tasks: '1', branch: 'b-a', cap: 1, needs: ['ruled:x'] }, { id: 'constructor', kind: 'session', branch: 'b-c' }, { id: 'y', kind: 'you' }] }))
  return got.ok ? got.program : assert.fail(JSON.stringify(got.problems))
})()
const read = (doc: Record<string, unknown>, p: Program | null = program): Checked<Given> => parseFacts(JSON.stringify({ version: 1, ...doc }), p)
const good = (doc: Record<string, unknown>): Given => {
  const got = read(doc)
  return got.ok ? got.value : assert.fail(JSON.stringify(got.faults))
}
const faults = (got: Checked<unknown>): string[] => (got.ok ? assert.fail('it was taken') : got.faults.map((f) => `${f.where}: ${f.message}`))
const pr = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ number: 1, state: 'OPEN', headRefName: 'b-a', baseRefName: 'main', mergedAt: null, url: 'u', ...over })
const LEFT_OUT = { known: false, why: 'the facts file does not say' }

test('a fact left out is not known, one said not known keeps its why, and an empty list is none', () => {
  const none = good({})
  assert.deepEqual([none.facts.prs, none.facts.rulings, none.facts.done, none.holds], [LEFT_OUT, LEFT_OUT, LEFT_OUT, LEFT_OUT])
  assert.deepEqual([...none.facts.runs], [['a', LEFT_OUT], ['constructor', LEFT_OUT]])
  const told = good({ rulings: { notKnown: 'locked' }, runs: { notKnown: 'gone' } })
  assert.deepEqual([told.facts.rulings, told.facts.runs.get('a')], [{ known: false, why: 'locked' }, { known: false, why: 'gone' }])
  const empty = good({ pullRequests: [], rulings: [], done: [], runs: [], holds: [] })
  assert.deepEqual([empty.facts.rulings, empty.facts.done, empty.holds, empty.facts.runs.get('constructor')], Array(4).fill({ known: true, value: [] }))
  assert.deepEqual(empty.facts.prs, { known: true, value: { byBranch: new Map(), truncated: false, complete: new Set() } })
})

test('the runs of a step left out, and a field of a run left out, are not known', () => {
  const runs = good({ runs: { a: [{ runId: 'r', ended: true, how: { notKnown: 'torn' } }] } }).facts.runs
  assert.deepEqual(runs.get('constructor'), LEFT_OUT)
  const a = runs.get('a')
  assert.deepEqual(a?.known === true && a.value, [{ runId: 'r', ended: { known: true, value: true }, how: { known: false, why: 'torn' }, what: LEFT_OUT, asks: LEFT_OUT, ownerAlive: LEFT_OUT, next: LEFT_OUT, stopPoint: LEFT_OUT }])
})

test('pull requests are kept newest first by branch, and a list as long as the limit is taken as cut', () => {
  const got = good({ pullRequests: [pr({ number: 3, state: 'CLOSED' }), pr({ number: 8 })] }).facts.prs
  assert.deepEqual(got.known && got.value.byBranch.get('b-a')?.map((p) => p.number), [8, 3])
  const full = good({ pullRequests: Array.from({ length: PR_LIMIT }, (_, i) => pr({ number: i + 1, headRefName: 'other' })) }).facts.prs
  assert.equal(full.known && full.value.truncated, true)
})

test('every problem of a facts file is said at once', () => {
  const got = faults(read({
    more: 1,
    pullRequests: { list: [pr({ number: 0, state: 'open' }), pr({ state: 'MERGED' }), pr({ mergedAt: '2026-12-01' }), pr(), pr(), pr({ number: 2, title: 't' }), 4], complete: ['nope'], cut: true },
    rulings: ['x', 'x', ''],
    done: ['a', 'zed'],
    runs: { y: [], zed: [], a: [{ ended: 'yes', asks: [1], ownerAlive: 0, next: 3, pid: 4 }, { runId: 'r', ended: true, ownerAlive: true }, { runId: 's', ended: false, how: 'returned' }] },
    holds: [{ step: 'y', who: 'w' }, { step: 'a' }, { step: 'zed', who: 'w', since: 1 }, 'a'],
  }))
  const want = [
    'unknown key "more"', 'unknown key "cut"', 'pullRequests.truncated: truncated is true', 'number must be a positive', 'state must be OPEN', 'has the time of its merge', 'mergedAt is null for one that is OPEN', '#1 is there twice', 'unknown key "title"', 'pullRequests.list[6]: a pull request is an object', 'no step of the program is on branch "nope"',
    'rulings: x is there twice', 'rulings[2]', 'done[0]: a is a wave step', 'done[1]: the program has no step "zed"',
    'runs.y: y is a you step', 'runs.zed: the program has no step "zed"', 'runs.a[0].runId', 'runs.a[0].ended', 'runs.a[0].asks', 'runs.a[0].ownerAlive', 'runs.a[0].next', 'unknown key "pid"', 'runs.a[1]: a run that ended has no owner alive', 'runs.a[2].how: how is null while',
    'holds[0].step: y is a you step', 'holds[1].who', 'unknown key "since"', 'holds[2].step', 'holds[3]: a hold is',
  ]
  for (const w of want) assert.ok(got.some((g) => g.includes(w)), `${w}\n${got.join('\n')}`)
  assert.equal(got.length, want.length, got.join('\n'))
})

test('a key given twice in one object is refused with its place, however it is written', () => {
  const twice = (text: string): string[] => faults(parseFacts(text, program))
  assert.deepEqual(twice('{"version":1,"holds":[{"step":"a","who":"w"}],"holds":[]}'), ['holds: the key "holds" is there twice in one object, and only the last would count'])
  assert.match(twice('{"version":1,"runs":{"a":[{"runId":"r","ended":false,"ownerAlive":true,"\\u0065nded":{"notKnown":"x, \\"ended\\": {"}}]}}').join(), /^runs\.a\[0\]\.ended: the key "ended"/)
  assert.match(faults(parseChange('{"version":1,"changes":[{"atOnce":2},{"ruled":"x","ruled":"x"}]}', program, null)).join(), /^changes\[1\]\.ruled: the key "ruled"/)
  good({ holds: [{ step: 'a', who: 'w' }, { step: 'a', who: 'v' }] })
  assert.deepEqual(textFaults('{"a":{"b":1},"c":{"b":1},"d":["b","b",{"b":"b"}]}', []), [], 'one key in two objects is no repeat')
  assert.deepEqual(textFaults('{"a":1,"a":', []), [], 'what is not JSON is for its reader to say')
})

test('a control character in a name is refused, and free text may have line breaks', () => {
  const bad = ['lane two\n  b: a place would be free', 'x\u001b[2K', 'x\u0085', 'x\u2028y', 'x\u202ey']
  for (const who of bad) {
    assert.match(faults(read({ holds: [{ step: 'a', who }] })).join(), /holds\[0\]\.who: it holds a control character/)
    assert.match(faults(read({ rulings: [who] })).join(), /rulings\[0\]: it holds a control/)
    assert.match(faults(change([{ held: 'a', who }])).join(), /changes\[0\]\.who: it holds a control/)
    assert.match(faults(read({ [who]: 1 })).join('|'), /it holds a control character/)
  }
  good({ rulings: { notKnown: 'torn\nin two' }, runs: { a: [{ runId: 'r', asks: ['one\ntwo'] }] } })
})

test('runs of the engine listed oldest first are refused: only the newest counts, and a live one would be hidden', () => {
  const older = 'en_mj00000000000000'
  const newer = 'en_mj00000100000000'
  const run = (runId: string): Record<string, unknown> => ({ runId, ended: false, ownerAlive: true })
  assert.match(faults(read({ runs: { a: [run(older), run(newer)] } })).join(), /newest first/)
  good({ runs: { a: [run(newer), run(older)] } })
})

test('a version, a list and a why of the wrong kind are refused', () => {
  assert.match(faults(parseFacts('{}', program)).join(), /version is missing/)
  assert.match(faults(read({ version: 2 })).join(), /version 2/)
  for (const key of ['pullRequests', 'rulings', 'done', 'runs', 'holds']) {
    assert.equal(faults(read({ [key]: null })).length, 1, key)
    assert.match(faults(read({ [key]: { notKnown: '' } })).join(), /notKnown says why/, key)
  }
})

// ---------- the change ----------

const NONE = { pullRequests: [], rulings: [], done: [], runs: [], holds: [{ step: 'a', who: 'w' }] }
const change = (changes: unknown, given: Given | null = good(NONE), p: Program | null = program): Checked<unknown> => parseChange(JSON.stringify({ version: 1, changes }), p, given)

test('each kind of change is read', () => {
  const got = change([{ ruled: 'x' }, { done: 'y' }, { merged: 'a' }, { order: ['y', 'constructor', 'a'] }, { atOnce: 3 }, { held: 'constructor', who: 'w', from: 'the board' }, { released: 'a' }])
  assert.deepEqual(got.ok && got.value, [{ kind: 'ruled', ruling: 'x' }, { kind: 'done', step: 'y' }, { kind: 'merged', step: 'a' }, { kind: 'order', steps: ['y', 'constructor', 'a'] }, { kind: 'atOnce', atOnce: 3 }, { kind: 'held', step: 'constructor', who: 'w', from: 'the board' }, { kind: 'released', step: 'a' }])
})

test('every change that cannot be is refused, all at once', () => {
  const given = good({ ...NONE, pullRequests: [pr({ state: 'MERGED', mergedAt: 't' })] })
  const cases: [unknown, RegExp][] = [
    [{ ruled: 'z' }, /no step of the program needs a ruling "z"/],
    [{ done: 'a' }, /a is a wave step: it is done when its pull request is merged/],
    [{ done: 'zed' }, /no step "zed"/],
    [{ merged: 'a' }, /a is merged already, by pull request #1/],
    [{ merged: 'y' }, /y is a you step and has no pull request/],
    [{ merged: 'zed' }, /no step "zed"/],
    [{ order: ['a', 'a', 'zed'] }, /it leaves out constructor, y; the program has no step zed; it names a twice/],
    [{ atOnce: 1.5 }, /atOnce must be a positive whole number/],
    [{ held: 'y', who: 'w' }, /y is a you step/],
    [{ held: 'a' }, /who holds it/],
    [{ released: 'constructor' }, /nobody holds constructor/],
    [{ who: 'w' }, /exactly one of/],
    [{ ruled: 'x', who: 'w' }, /unknown key "who"/],
    ['merge a', /a change is an object/],
  ]
  const all = faults(change(cases.map(([c]) => c), given))
  for (const [i, [, want]] of cases.entries()) assert.ok(all.some((s) => s.startsWith(`changes[${i}]`) && want.test(s)), `${String(want)}\n${all.join('\n')}`)
})

test('the same thing twice is refused, and held and released are two words on one thing', () => {
  assert.match(faults(change([{ merged: 'a' }, { merged: 'a' }])).join(), /changes\[1\]: a merged is there twice; the first is changes\[0\]/)
  for (const two of [[{ ruled: 'x' }, { ruled: 'x' }], [{ atOnce: 1 }, { atOnce: 2 }], [{ held: 'a', who: 'v' }, { released: 'a' }]]) assert.equal(faults(change(two)).length, 1)
})

test('with a program or facts that did not pass, what can be checked still is', () => {
  assert.equal(change([{ merged: 'zed' }, { released: 'zed' }], null, null).ok, true)
  assert.match(faults(change([{ atOnce: 0 }, { order: ['q', 'q'] }], null, null)).join(), /atOnce must be[\s\S]*names q twice/)
  assert.equal(read({ done: ['zed'], holds: [{ step: 'zed', who: 'w' }], runs: { zed: [] } }, null).ok, true)
  assert.match(faults(parseChange('{"version":1}', null, null)).join(), /changes is missing/)
})

test('why a review is not approved can be given with its run, and with no other', () => {
  const read1 = (over: Record<string, unknown>): Checked<Given> => read({ runs: { a: [{ runId: 'r', ended: true, how: 'returned', what: 'stopped', ownerAlive: false, stopPoint: null, ...over }] } })
  const got = read1({ next: 'fresh-review', why: 'its artifact was not written' })
  assert.ok(got.ok)
  const runs = got.value.facts.runs.get('a')
  assert.deepEqual(runs?.known && runs.value[0]?.review, { why: 'its artifact was not written', args: 'either', head: null })
  assert.match(faults(read1({ next: 'answer', why: 'x' })).join(), /runs\.a\[0\]\.why: why goes with next fresh-review or adjudicate/)
  assert.match(faults(read1({ next: 'adjudicate', why: '' })).join(), /runs\.a\[0\]\.why/)
})
