// The pure part as a table: lines in, one receipt out. Nothing here is a real store; `Kept` is made up,
// so each case is only what the journal says and what is said of the kept files.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sha256 } from '../../compare/src/digest.ts'
import { blocks, digestOf, filesOf, keyOf, parse } from '../src/journal.ts'
import type { Approval, Entry, Line } from '../src/journal.ts'
import { receiptOf } from '../src/receipt.ts'
import type { Kept, Receipt } from '../src/receipt.ts'

const T = (n: number): string => new Date(Date.UTC(2026, 11, 23, 12, 0, n)).toISOString()
const oid = (c: string): string => c.repeat(40)
const [ONE, OTHER] = [oid('1'), oid('2')]
// The commit of a tree, here: the same digit, twenty times and then an `a`.
const commitOf = (tree: string): string => tree.slice(0, 20) + 'a'.repeat(20)

const APPROVAL: Approval = { root: 'C:/r', name: 'judge', recipe: { path: 'r.json', sha256: sha256('recipe') }, judge: [{ path: 'j.mjs', sha256: sha256('judge') }], policy: { exclude: ['*.log'], leave: ['link'] }, limits: { captureMs: 30_000, totalMs: 900_000, checkMs: 60_000 }, argv: ['node', 'j.mjs'], env: [] }

type Over = Record<string, unknown>
const line = (kind: string, id: string, over: Over = {}): Line => ({ v: 1, kind, id, at: T(30), ...over }) as unknown as Line
const registered = (over: Over = {}, revision = 1): Line => {
  const a = { ...APPROVAL, ...over } as Approval
  return { v: 1, kind: 'registered', ...a, revision, digest: digestOf(a), at: T(0) }
}
const admit = (id = 'x', over: Over = {}): Line => line('admit', id, { name: 'judge', root: 'C:/r', revision: 1, at: T(1), deadline: T(59), launcher: { commit: oid('c'), merged: true }, caller: { source: 'terminal', verified: false }, ...over })
const request = (id = 'x', tree = ONE, over: Over = {}): Line => line('request', id, { commit: commitOf(tree), tree, left: [], captureMs: 5, at: T(2), ...over })
const began = (id = 'x', over: Over = {}): Line => line('stage-start', id, { stage: 'check', argv: ['node', 'j.mjs'], cell: 'cells/x', at: T(3), ...over })
const child = (id = 'x'): Line => line('stage-child', id, { pid: 7, at: T(3) })
const SEEN = { beforeCheck: 'same', afterCheck: 'same', first: null }
const TRACE = { pass: '{"verdict":"pass","summary":"said"}', fail: '{"verdict":"fail","summary":"said"}' }
function end(verdict: 'pass' | 'fail' | null = 'pass', over: Over = {}, id = 'x'): Line {
  const files = filesOf(keyOf(id))
  const [exit, outcome] = verdict === 'pass' ? [0, 'pass'] : verdict === 'fail' ? [1, 'fail'] : [2, 'crashed']
  const trace = verdict && { file: files.trace, sha256: sha256(TRACE[verdict]) }
  return line('stage-end', id, { exit, timedOut: false, ms: 9, verdict, outcome, pinnedSeen: SEEN, above: [], trace, stdout: files.stdout, stderr: files.stderr, printed: { stdout: sha256('out'), stderr: sha256('err') }, toolchain: { node: 'v24', platform: 'win32', arch: 'x64' }, note: verdict ? null : 'exit 2', at: T(4), ...over })
}
const observed = (tree = ONE, id = 'x', over: Over = {}): Line => line('observed', id, { commit: commitOf(tree), tree, left: [], began: T(5), at: T(6), ...over })
const unobserved = (id = 'x'): Line => line('observation-unavailable', id, { reason: 'no look' })
const done = (id = 'x'): Line => line('done', id)
const interrupted = (during: string, of: string, id = 'x'): Line => line('interrupted', id, { during, child: of })
const refusal = (code: string, id = 'x'): Line => line('refused', id, { code, why: `why ${code}` })
const incomplete = (id: string): Line[] => [admit(id), refusal('capture-incomplete', id)]

const STARTED = [registered(), admit(), request(), began(), child()]
const ENDED = [...STARTED, end()]
const WHOLE = [...ENDED, observed(), done()]
const FAILED = [...STARTED, end('fail'), observed(), done()]

const FILES = [sha256('recipe'), sha256(TRACE.pass), sha256(TRACE.fail), sha256('out'), sha256('err')]
const BODIES = ['recipe', TRACE.pass, TRACE.fail, 'out', 'err']
const KEPT: Kept = {
  file: (_name, digest) => (FILES.includes(digest) ? Buffer.from(BODIES[FILES.indexOf(digest)] as string) : null),
  spoiled: () => null,
  has: (commit, tree) => commit === commitOf(tree),
  differ: () => ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
}
const lacks = (what: string): Kept => ({ ...KEPT, file: (name, digest) => (name.endsWith(what) ? null : KEPT.file(name, digest)) })

const textOf = (lines: (Line | string)[]): string => lines.map((l) => `${typeof l === 'string' ? l : JSON.stringify(l)}\n`).join('')
type With = { kept?: Kept; alive?: boolean; tail?: string; id?: string }
function of(lines: (Line | string)[], { kept = KEPT, alive = false, tail = '', id = 'x' }: With = {}): Receipt {
  const j = parse(Buffer.from(textOf(lines) + tail))
  const e = j.ids.get(id) as Entry
  return receiptOf(e, j, kept, { alive, unresolved: blocks(e, alive) })
}
const short = (r: Receipt): unknown[] => [r.exit, r.status, r.outcome, r.freshness, r.evidence]

// Every ending there is, and what a later line makes of it.
const CASES: [what: string, lines: Line[], is: unknown[], over?: With][] = [
  ['a pass', WHOLE, [0, 'complete', 'pass', 'matches', 'complete']],
  ['a fail', FAILED, [1, 'complete', 'fail', 'matches', 'complete']],
  ['a crash', [...STARTED, end(null), observed(), done()], [3, 'complete', 'crashed', 'matches', 'complete']],
  ['a time that was over, whatever was said', [...STARTED, end('fail', { timedOut: true, outcome: 'timed out' }), observed(), done()], [3, 'complete', 'timed out', 'matches', 'complete']],
  ['an exit 1 that says pass', [...STARTED, end('pass', { exit: 1, outcome: 'crashed' }), observed(), done()], [3, 'complete', 'crashed', 'matches', 'complete']],
  ['a pin that changed', [...STARTED, end('pass', { outcome: 'indeterminate', pinnedSeen: { ...SEEN, afterCheck: 'changed', first: 'j.mjs' } }), observed(), done()], [3, 'complete', 'indeterminate', 'matches', 'complete']],
  ['something new above the cell', [...STARTED, end('fail', { outcome: 'indeterminate', above: ['C:/package.json'] }), observed(), done()], [3, 'complete', 'indeterminate', 'matches', 'complete']],

  ['a pass on old bytes', [...ENDED, observed(OTHER), done()], [5, 'complete', 'pass', 'changed', 'complete']],
  ['a fail on old bytes', [...STARTED, end('fail'), observed(OTHER), done()], [1, 'complete', 'fail', 'changed', 'complete']],
  ['a pass that no look followed', [...ENDED, unobserved(), done()], [5, 'complete', 'pass', 'unknown', 'complete']],
  ['a fail that no look followed', [...STARTED, end('fail'), unobserved(), done()], [1, 'complete', 'fail', 'unknown', 'complete']],
  ['a later request saw other bytes', [...WHOLE, admit('y'), request('y', OTHER)], [5, 'complete', 'pass', 'changed', 'complete']],
  ['and one after that the same', [...WHOLE, admit('y'), request('y', OTHER), admit('z'), request('z')], [0, 'complete', 'pass', 'matches-again', 'complete']],
  ["another's request between the end and its own look", [...ENDED, admit('y'), request('y', OTHER), observed(), done()], [0, 'complete', 'pass', 'matches-again', 'complete']],
  ["another's request before the end says nothing of after it", [...STARTED, admit('y'), request('y', OTHER), end(), observed(), done()], [0, 'complete', 'pass', 'matches', 'complete']],
  ['a later look could not be had', [...WHOLE, ...incomplete('y')], [5, 'complete', 'pass', 'unknown', 'complete']],
  ['and the next one could', [...WHOLE, ...incomplete('y'), admit('z'), request('z')], [0, 'complete', 'pass', 'matches', 'complete']],
  ['a later refusal for another reason is no look', [...WHOLE, admit('y'), refusal('child-unknown', 'y')], [0, 'complete', 'pass', 'matches', 'complete']],
  ['a later look under another policy says nothing', [...WHOLE, registered({ name: 'wide', policy: { exclude: [], leave: [] } }), admit('y', { name: 'wide' }), request('y', OTHER)], [0, 'complete', 'pass', 'matches', 'complete']],
  ['a policy is the same in another order', [...WHOLE, registered({ name: 'same', policy: { exclude: ['*.log', '*.log'], leave: ['link'] } }), admit('y', { name: 'same' }), request('y', OTHER)], [5, 'complete', 'pass', 'changed', 'complete']],
  ['a look whose commit is gone is no look', [...ENDED, observed(ONE, 'x', { commit: oid('9') }), done()], [5, 'complete', 'pass', 'unknown', 'complete']],
  ['a fail with such a look', [...STARTED, end('fail'), observed(ONE, 'x', { commit: oid('9') }), done()], [1, 'complete', 'fail', 'unknown', 'complete']],
  ['a later look whose commit is gone', [...WHOLE, admit('y'), request('y', ONE, { commit: oid('9') })], [5, 'complete', 'pass', 'unknown', 'complete']],

  ['a later look of an id whose lines were against each other before it', [...WHOLE, admit('y'), admit('y'), request('y')], [5, 'complete', 'pass', 'unknown', 'complete']],
  // Any line of an id that cannot be read may have been a look.
  ['a later line of another id that cannot be read', [...WHOLE, admit('y'), request('y', OTHER, { v: 2 })], [5, 'complete', 'pass', 'unknown', 'complete']],
  ['the same, of a kind no one knows, after a fail', [...FAILED, admit('y'), line('surprise', 'y')], [1, 'complete', 'fail', 'unknown', 'complete']],
  ['the same, after a look at other bytes', [...WHOLE, admit('y'), request('y', OTHER), line('surprise', 'y')], [5, 'complete', 'pass', 'unknown', 'complete']],
  ['the same, and a complete look after it', [...WHOLE, admit('y'), request('y', OTHER, { tree: 'x' }), admit('z'), request('z')], [0, 'complete', 'pass', 'matches', 'complete']],
  ['the same, before the end', [...STARTED, admit('y'), line('surprise', 'y'), end(), observed(), done()], [0, 'complete', 'pass', 'matches', 'complete']],

  ['a pass that left something at work', [...STARTED, end('pass', { atWork: true }), observed(), done()], [0, 'complete', 'pass', 'matches', 'complete']],
  ['a fail that did, resolved', [...STARTED, end('fail', { atWork: true }), observed(), done(), line('resolved', 'x')], [1, 'complete', 'fail', 'matches', 'complete']],
  ['a pass that did, and was interrupted', [...STARTED, end('pass', { atWork: true }), interrupted('after', 'unknown'), line('resolved', 'x')], [3, 'interrupted', 'pass', 'unknown', 'complete']],

  ['approved anew with another judge', [...WHOLE, registered({ judge: [{ path: 'j.mjs', sha256: sha256('new') }] }, 2)], [5, 'complete', 'pass', 'changed', 'complete']],
  ['and back again', [...WHOLE, registered({ env: ['A'] }, 2), registered({}, 3)], [0, 'complete', 'pass', 'matches', 'complete']],
  ['a fail, approved anew', [...FAILED, registered({ env: ['A'] }, 2)], [1, 'complete', 'fail', 'changed', 'complete']],
  ['another name approved', [...WHOLE, registered({ name: 'other' })], [0, 'complete', 'pass', 'matches', 'complete']],

  ['admitted, and at work', [registered(), admit()], [4, 'waiting', null, 'unknown', 'complete'], { alive: true }],
  ['bound, and waiting', [registered(), admit(), request()], [4, 'waiting', null, 'unknown', 'complete'], { alive: true }],
  ['running', STARTED, [4, 'running', null, 'unknown', 'complete'], { alive: true }],
  ['ended, and looking again', ENDED, [4, 'running', 'pass', 'unknown', 'complete'], { alive: true }],
  ['admitted, and its process gone', [registered(), admit()], [3, 'interrupted', null, 'unknown', 'complete']],
  ['running, and its process gone', STARTED, [3, 'interrupted', null, 'unknown', 'complete']],
  ['ended, and its process gone', ENDED, [3, 'interrupted', 'pass', 'unknown', 'complete']],
  ['the same, written', [...ENDED, interrupted('after', 'gone')], [3, 'interrupted', 'pass', 'unknown', 'complete']],
  ['the same, and a later look', [...ENDED, interrupted('after', 'gone'), admit('y'), request('y')], [3, 'interrupted', 'pass', 'matches', 'complete']],
  ['stopped in its stage', [...STARTED, end(null, { exit: null }), interrupted('stage', 'gone')], [3, 'interrupted', 'crashed', 'unknown', 'complete']],
  ['interrupted and resolved', [...STARTED, interrupted('stage', 'unknown'), line('resolved', 'x')], [3, 'interrupted', null, 'unknown', 'complete']],

  ['no capture', [registered(), ...incomplete('x')], [3, 'refused', null, 'unknown', 'complete']],
  ['refused before its stage', [registered(), admit(), request(), refusal('approval-changed')], [2, 'refused', null, 'unknown', 'complete']],
  ['its time over before its stage', [registered(), admit(), request(), line('expired', 'x', { code: 'out-of-time', why: 'late' })], [2, 'expired', null, 'unknown', 'complete']],

  ['a kept recipe gone', WHOLE, [3, 'complete', 'pass', 'unknown', 'unavailable'], { kept: lacks('.json') }],
  ['a kept trace gone', WHOLE, [3, 'complete', 'pass', 'unknown', 'unavailable'], { kept: lacks('trace.json') }],
  ['a kept output gone', FAILED, [3, 'complete', 'fail', 'unknown', 'unavailable'], { kept: lacks('check.stderr') }],
  ['the bound version spoiled', FAILED, [3, 'complete', 'fail', 'unknown', 'unavailable'], { kept: { ...KEPT, spoiled: () => 'a file is gone' } }],
  ['a trace that says another verdict', [...STARTED, end('pass', { trace: { file: filesOf(keyOf('x')).trace, sha256: sha256(TRACE.fail) } }), observed(), done()], [3, 'complete', 'pass', 'unknown', 'unavailable']],
  ['a refusal with its recipe gone', [registered(), admit(), request(), refusal('approval-changed')], [3, 'refused', null, 'unknown', 'unavailable'], { kept: lacks('.json') }],
]
for (const [what, lines, is, over] of CASES) test(`the receipt: ${what}`, () => assert.deepEqual(short(of(lines, over)), is))

test('the receipt has what the interface says, and no more than five paths', () => {
  const r = of([...ENDED, observed(OTHER), done()])
  assert.deepEqual(r, {
    v: 1, exit: 5, id: 'x', check: 'judge', root: 'C:/r', status: 'complete', outcome: 'pass', freshness: 'changed', evidence: 'complete', summary: 'said',
    commit: commitOf(ONE), tree: ONE, ran: { start: T(3), end: T(4), ms: 9 }, observed: { at: T(6), commit: commitOf(OTHER), tree: OTHER },
    changed: { count: 7, first: ['a', 'b', 'c', 'd', 'e'] }, registration: { revision: 1, recipe: sha256('recipe') }, launcher: { commit: oid('c'), merged: true },
    caller: { source: 'terminal', verified: false }, why: 'the folder has changed since',
  })
  assert.equal(of([registered(), ...incomplete('x')]).refused, 'capture-incomplete')
  assert.match(of([...WHOLE, registered({ env: ['A'] }, 2)]).why ?? '', /another registration of judge was approved since: revision 2/)
  assert.match(of(ENDED).why ?? '', /was not looked at again/)
})

// Each of these is a journal no command of this code writes.
const drop = (kind: string, lines: Line[] = WHOLE): Line[] => lines.filter((l) => l.kind !== kind)
const twice = (kind: string): Line[] => WHOLE.flatMap((l) => (l.kind === kind ? [l, l] : [l]))
const swap = (a: string, b: string): Line[] => WHOLE.map((l) => (l.kind === a ? WHOLE.find((x) => x.kind === b) : l.kind === b ? WHOLE.find((x) => x.kind === a) : l) as Line)
const change = (kind: string, over: Over): Line[] => WHOLE.map((l) => (l.kind === kind ? ({ ...l, ...over } as unknown as Line) : l))
const AGAINST: [what: string, lines: Line[]][] = [
  ...['admit', 'request', 'stage-start', 'stage-child', 'stage-end', 'observed'].map((k): [string, Line[]] => [`${k} is missing`, drop(k)]),
  ...['admit', 'request', 'stage-start', 'stage-child', 'stage-end', 'observed', 'done'].map((k): [string, Line[]] => [`${k} is there twice`, twice(k)]),
  ['the request and the start change places', swap('request', 'stage-start')],
  ['the look is before the end', swap('stage-end', 'observed')],
  ['the outcome is not what the line says', change('stage-end', { outcome: 'pass', exit: 1 })],
  ['a pass with a pin that changed', change('stage-end', { pinnedSeen: { ...SEEN, afterCheck: 'changed' } })],
  ['a verdict with no trace', change('stage-end', { trace: null })],
  ['its output is said to be elsewhere', change('stage-end', { stdout: '../out' })],
  ['another command ran', change('stage-start', { argv: ['node', 'k.mjs'] })],
  ['a revision no one approved', change('admit', { revision: 2 })],
  ['of another folder', change('admit', { root: 'C:/q' })],
  ['a look that left out more than the policy names', change('request', { left: [{ path: 'secret', why: 'a link' }] })],
  ['a kind no one knows', [...drop('done'), line('surprise', 'x'), done()]],
  ['a version no one knows', change('request', { v: 2 })],
  ['a field that is no digest', change('request', { tree: '--output=x' })],
  ['two ends', [...WHOLE, interrupted('after', 'gone')]],
  ['resolved with nothing to resolve', [...WHOLE, line('resolved', 'x')]],
  ['interrupted with nothing left, and its end says that something was', [...STARTED, end('pass', { atWork: true }), interrupted('after', 'gone')]],
  ['interrupted with a child its lines know nothing of', [...STARTED, interrupted('stage', 'none')]],
]
for (const [what, lines] of AGAINST) {
  test(`lines against each other are no evidence: ${what}`, () => {
    const r = of([...lines, admit('y'), request('y'), began('y'), child('y'), end('pass', {}, 'y'), observed(ONE, 'y'), done('y')])
    assert.deepEqual([r.exit, r.evidence], [3, 'unavailable'], JSON.stringify(r))
    // And they are only of their own id.
    assert.deepEqual(short(of([...lines, admit('y'), request('y'), began('y'), child('y'), end('pass', {}, 'y'), observed(ONE, 'y'), done('y')], { id: 'y' })), [0, 'complete', 'pass', 'matches', 'complete'])
  })
}

test('a line that cannot be read, or names no id and no kind there is, damages every receipt', () => {
  for (const bad of ['{"v":1,"kind":"do', '', '[]', '{"v":1,"kind":"surprise"}', '{"v":2,"kind":"registered"}', JSON.stringify({ ...registered(), env: ['A'] }), JSON.stringify(registered({}, 3))]) {
    const r = of([...WHOLE, bad])
    assert.deepEqual([r.exit, r.evidence], [3, 'unavailable'], bad)
  }
})

const torn = (half: string): string => JSON.stringify({ v: 1, kind: 'torn', bytes: Buffer.byteLength(half), sha256: sha256(half), at: T(8) })

test('half a line at the end never counts, though it reads as a whole one, before and after the next line speaks of it', () => {
  const half = JSON.stringify(done())
  assert.deepEqual(short(of([...ENDED, observed()], { tail: half, alive: true })), [4, 'running', 'pass', 'matches', 'complete'])
  // The next one that writes says so, and every id with no end there is over: what was lost may have been a launch.
  const lost = [...ENDED, observed(), half, torn(half)]
  assert.deepEqual(short(of(lost, { alive: true })), [3, 'interrupted', 'pass', 'matches', 'complete'])
  assert.deepEqual(short(of([...lost, interrupted('after', 'unknown')])), [3, 'interrupted', 'pass', 'matches', 'complete'])
  assert.equal(of([...lost, interrupted('after', 'gone')]).evidence, 'unavailable', 'what was lost is not known to be nothing')
  assert.equal(of([...lost, done()]).evidence, 'unavailable', 'nothing goes on after it')
  // One that had its end keeps it.
  assert.deepEqual(short(of([...WHOLE, '{"v":1,"ki', torn('{"v":1,"ki')])), [0, 'complete', 'pass', 'matches', 'complete'])
  assert.equal(of([...WHOLE, '{"v":1,"ki', torn('{"v":1')]).evidence, 'unavailable', 'it speaks of another half line')
})

test('what keeps new work from starting: a child nothing is known of, until someone says so', () => {
  const blocking = (lines: (Line | string)[], alive = false): boolean => blocks(parse(Buffer.from(textOf(lines))).ids.get('x') as Entry, alive)
  assert.equal(blocking(STARTED), true)
  assert.equal(blocking(STARTED, true), false)
  assert.equal(blocking([registered(), admit(), request(), began()]), true, 'its start is on the disk and its process never was')
  assert.equal(blocking([...STARTED, interrupted('stage', 'unknown')]), true)
  assert.equal(blocking([...STARTED, interrupted('stage', 'unknown'), line('resolved', 'x')]), false)
  assert.equal(blocking(ENDED), false)
  const left = [...STARTED, end('pass', { atWork: true })]
  assert.equal(blocking(left, true), true, 'also while it looks again: another may have its turn')
  assert.equal(blocking([...left, observed(), done()]), true)
  assert.equal(blocking([...left, observed(), done(), line('resolved', 'x')]), false)
  assert.equal(blocking([registered(), admit(), request()]), false)
  assert.equal(blocking([registered(), admit(), request(), '{', torn('{')]), true, 'the lost line may have been a launch')
  assert.equal(blocking([registered(), admit(), '{', torn('{')]), false, 'nothing was bound, so nothing was started')
})
