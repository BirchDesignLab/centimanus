// The view, from facts made here: no file, no process, no clock of its own. What the conductor makes
// of the facts is the conductor's, and only what the view adds is held here.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PullRequest } from '../../../conductor/src/facts.ts'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { parseProgram } from '../../../conductor/src/program.ts'
import type { Program } from '../../../conductor/src/program.ts'
import type { Run } from '../../../conductor/src/runs.ts'
import { keyOf, parseKey } from '../../src/ids.ts'
import { statementOf } from '../../src/work/assignments.ts'
import type { Statement } from '../../src/work/assignments.ts'
import { workText } from '../../src/work/text.ts'
import { OLD_AFTER_MS, listingOf, viewOf } from '../../src/work/view.ts'
import type { StepView, View } from '../../src/work/view.ts'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const HOUR = 3_600_000
const REV = 'a'.repeat(40)
const NEXT = 'b'.repeat(40)

const program = (over: Record<string, unknown> = {}): Program => {
  const p = parseProgram(
    JSON.stringify({
      version: 1,
      name: 'site',
      repo: 'C:/work/example',
      base: 'main',
      atOnce: 2,
      steps: [
        { id: 'A', kind: 'session', branch: 'site-a' },
        { id: 'B', kind: 'session', branch: 'site-b', needs: ['merged:A'] },
        { id: 'C', kind: 'you' },
      ],
      ...over,
    }),
  )
  return p.ok ? p.program : assert.fail(JSON.stringify(p.problems))
}
const pr = (number: number, head: string, over: Partial<PullRequest> = {}): PullRequest => ({ number, state: 'OPEN', headRefName: head, baseRefName: 'main', mergedAt: null, url: `https://example.test/pull/${number}`, headRefOid: REV, ...over })
const merged = (number: number, head: string, over: Partial<PullRequest> = {}): PullRequest => pr(number, head, { state: 'MERGED', mergedAt: '2026-12-09T10:00:00Z', ...over })
const run = (runId: string, over: Partial<Run> = {}): Run => ({ runId, ended: known(false), how: known(null), what: known(null), asks: known([]), ownerAlive: known(true), next: known(null), stopPoint: known(null), ...over })

let id = 0
const say = (who: string, body: string, o: { step?: string; ago?: number } = {}): Statement => statementOf({ id: ++id, at: NOW - (o.ago ?? HOUR), name: `site/${o.step ?? 'A'}`, how: 'add', body, meta: { who } })
const held = (o: { step?: string; ago?: number; request?: string; by?: string; more?: string } = {}): Statement[] => {
  const request = o.request ?? 'r-1'
  const by = o.by ?? 'lane two'
  return [say('lead', `offer ${request}; to: ${by}`, o), say(by, `accept ${request}${o.more ?? ''}`, o)]
}

type With = { prs?: PullRequest[] | string; cut?: boolean; complete?: string[]; runs?: Record<string, Known<Run[]>>; said?: Known<Statement[]> | Statement[]; program?: Program; split?: boolean; rulings?: Known<string[]> }
function look(w: With = {}): View {
  const byBranch = new Map<string, PullRequest[]>()
  if (Array.isArray(w.prs)) for (const p of w.prs) byBranch.set(p.headRefName, [...(byBranch.get(p.headRefName) ?? []), p])
  return viewOf({
    project: 'example',
    program: w.program ?? program(),
    split: w.split ?? false,
    facts: {
      prs: typeof w.prs === 'string' ? notKnown(w.prs) : known({ byBranch, truncated: w.cut ?? false, complete: new Set(w.complete ?? []) }),
      rulings: w.rulings ?? known([]),
      done: known([]),
      runs: new Map(Object.entries(w.runs ?? {})),
    },
    statements: Array.isArray(w.said) ? known(w.said) : (w.said ?? known([])),
    read: { records: NOW - 3, runs: NOW - 2, pulls: NOW - 1 },
    at: NOW,
  })
}
const step = (v: View, name = 'A'): StepView => v.steps.find((s) => s.step === name) ?? assert.fail(name)
const why = (s: StepView): string => s.dispatch.reasons.map((r) => `${r.source}: ${r.text}`).join('\n')
const starts = (v: View): boolean => /npm run engine/.test(JSON.stringify(v)) || /npm run engine/.test(workText(v))

function withheld(v: View, reason: RegExp, name = 'A'): StepView {
  const s = step(v, name)
  assert.equal(s.dispatch.answer, 'withheld')
  assert.match(why(s), reason)
  assert.equal('command' in s.dispatch, false)
  return s
}

test('ready by its needs, held by a session, no run seen: withheld, no command, and the reason names the holder', () => {
  const v = look({ said: held({ more: '; branch: site-a; worktree: wt/a' }) })
  const s = withheld(v, /^assignments: lane two says they hold it on branch site-a in worktree wt\/a \(request r-1\)$/)
  assert.equal(starts(v), false)
  // Each thing by itself: still ready, still no process seen, and that is not said as "not running".
  assert.equal(s.eligibility.kind, 'ready')
  assert.equal(s.process.seen, 'none')
  assert.match(s.process.text, /no process seen.*work outside the engine does not show/)
  assert.doesNotMatch(workText(v), /not running/)
  assert.deepEqual(s.change, { kind: 'change', project: 'example', change: 'site/A' })
})

test('the same with no assignment is clear, with the conductor\'s command', () => {
  const v = look()
  const s = step(v)
  assert.ok(s.dispatch.answer === 'clear')
  assert.match(s.dispatch.command, /^npm run engine -- brief .* --repo C:\/work\/example-site-a /)
  assert.equal(s.revision.known, false)
  assert.ok(workText(v).includes(s.dispatch.command))
})

test('a source that is not known withholds, and names itself', () => {
  withheld(look({ prs: 'gh is not signed in' }), /^conductor: not known: .*gh is not signed in/)
  const lost = look({ said: notKnown('the file is locked') })
  const s = withheld(lost, /^assignments: who holds it is not known: the file is locked$/)
  assert.deepEqual(s.ownership, { known: false, why: 'the file is locked' })
  assert.equal(lost.sources.find((r) => r.source === 'records')?.known, false)
  withheld(look({ runs: { A: notKnown('no data folder') } }), /conductor: not known: .*no data folder/)
  for (const v of [look({ prs: 'x' }), lost, look({ runs: { A: notKnown('x') } }), look({ rulings: notKnown('x') })]) assert.equal(listingOf(v).complete, false)
})

test('a list cut at its limit: the branch is not known until it is asked for by name', () => {
  const s = withheld(look({ cut: true }), /cut at its limit/)
  assert.match(s.revision.known ? '' : s.revision.why, /cut at its limit/)
  const asked = look({ cut: true, complete: ['site-a', 'site-b'] })
  assert.equal(step(asked).dispatch.answer, 'clear')
  assert.equal(listingOf(asked).complete, false)
})

test('offered and not accepted: withheld, and nobody is said to hold it', () => {
  const s = withheld(look({ said: [say('lead', 'offer r-1; to: lane two')] }), /offered to lane two by lead \(request r-1\), who has not accepted/)
  assert.ok(s.ownership.known && s.ownership.value.holders.length === 0)
})

test('two holders: both are named, and that it is two', () => {
  const s = withheld(look({ said: [...held({ by: 'ann' }), ...held({ by: 'ben', request: 'r-2' })] }), /2 say they hold it at once: ann and ben/)
  assert.match(why(s), /ann says they hold it/)
  assert.match(why(s), /ben says they hold it/)
})

test('one request id on two steps withholds both, unless one of them is done', () => {
  const p = program({ steps: [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'B', kind: 'session', branch: 'site-b' }] })
  const said = [...held(), say('lane two', 'release r-1'), ...held({ step: 'B' }), say('lane two', 'release r-1', { step: 'B' })]
  const v = look({ program: p, said })
  withheld(v, /r-1 is used for two things: steps A and B/)
  withheld(v, /steps A and B/, 'B')
  assert.equal(step(look({ program: p, said, prs: [merged(4, 'site-a')] }), 'B').dispatch.answer, 'clear')
})

test('released, then held by another', () => {
  const said = [...held({ by: 'ann' }), say('ann', 'release r-1')]
  assert.equal(step(look({ said })).dispatch.answer, 'clear')
  const s = withheld(look({ said: [...said, ...held({ by: 'ben', request: 'r-2' })] }), /^assignments: ben says they hold it/)
  assert.doesNotMatch(why(s), /ann/)
})

test('an old statement still withholds, and is marked old', () => {
  const s = withheld(look({ said: held({ ago: OLD_AFTER_MS + 1 }) }), /lane two says they hold it.*old and still counts/)
  assert.deepEqual(s.freshness.statements.map((t) => [t.old, t.recorded]), [[true, NOW - OLD_AFTER_MS - 1]])
  const recent = step(look({ said: held({ ago: OLD_AFTER_MS }) }))
  assert.equal(recent.freshness.statements[0]?.old, false)
  assert.doesNotMatch(why(recent), /\bold\b/)
})

test('a head that moved: what was said of the older one accepts nothing now, and its sayer still holds the work', () => {
  const said = held({ more: `; revision: ${REV}` })
  const at = (head: string): StepView => step(look({ prs: [pr(7, 'site-a', { headRefOid: head })], said }))
  assert.equal(at(REV).freshness.statements[0]?.about, 'this head')
  const moved = at(NEXT)
  assert.equal(moved.freshness.statements[0]?.about, 'another revision')
  assert.match(why(moved), /lane two says they hold it.*said of another revision than the head known now/)
  assert.ok(moved.revision.known && moved.revision.value.id === NEXT)
  // What somebody said is not where the head is read from.
  const none = step(look({ said }))
  assert.equal(none.revision.known, false)
  assert.equal(none.freshness.statements[0]?.about, 'head not known')
})

test('done with an assignment never released: done, the assignment shown, and nothing blocked by it', () => {
  const v = look({ prs: [merged(4, 'site-a')], said: held() })
  const s = step(v)
  assert.equal(s.eligibility.kind, 'done')
  assert.deepEqual(s.dispatch.reasons.map((r) => r.source), ['conductor'])
  assert.ok(s.ownership.known && s.ownership.value.holders[0]?.who === 'lane two')
  assert.match(workText(v), /never released; it blocks nothing/)
  assert.equal(step(v, 'B').dispatch.answer, 'clear')
})

test('the revision is a pull request\'s head, and is never said to be the merge\'s commit', () => {
  const v = look({ prs: [merged(4, 'site-a')] })
  assert.deepEqual(step(v).revision, { known: true, value: { id: REV, pull: 4, state: 'MERGED', url: 'https://example.test/pull/4' } })
  assert.match(workText(v), /head of pull request #4 \(merged\); the commit its merge made is another/)
  const { headRefOid: _, ...older } = pr(4, 'site-a')
  const s = step(look({ prs: [older] }))
  assert.match(s.revision.known ? '' : s.revision.why, /#4 was read without its head commit/)
  assert.equal(s.eligibility.kind, 'in review')
  assert.equal(listingOf(look({ prs: [older] })).complete, false)
  const open = step(look({ prs: [pr(9, 'site-a', { state: 'CLOSED' }), pr(8, 'site-a', { headRefOid: NEXT })] }))
  assert.ok(open.revision.known && open.revision.value.pull === 8, 'an open one follows the branch, a closed one does not')
  const two = step(look({ prs: [pr(9, 'site-a'), pr(8, 'site-a', { headRefOid: NEXT, baseRefName: 'next' })] }))
  assert.match(two.revision.known ? '' : two.revision.why, /different commits: #9, #8/)
})

test('two steps at one revision do not mix', () => {
  const p = program({ steps: [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'B', kind: 'session', branch: 'site-b' }] })
  const v = look({ program: p, prs: [pr(4, 'site-a', { state: 'CLOSED' }), pr(5, 'site-b', { state: 'CLOSED' })], said: held({ more: `; revision: ${REV}` }) })
  withheld(v, /lane two/)
  assert.equal(step(v, 'B').dispatch.answer, 'clear')
  assert.deepEqual(step(v, 'B').freshness.statements, [])
  const keys = listingOf(v).keys
  assert.equal(new Set(keys).size, 5)
})

test('live in the engine and held by somebody else: both are said', () => {
  const s = withheld(look({ runs: { A: known([run('en_1')]) }, said: held() }), /^conductor: running: run en_1 is running$/m)
  assert.match(why(s), /^assignments: lane two says they hold it/m)
  assert.deepEqual([s.process.seen, s.process.runs], ['live', ['en_1']])
})

test('a run is seen live, seen ended, or not known; what it reported is told as its own report', () => {
  const seen = (r: Partial<Run>): StepView => step(look({ runs: { A: known([run('en_1', r)]) } }))
  const ended = seen({ ended: known(true), how: known('returned'), what: known('complete'), ownerAlive: known(false) })
  assert.equal(ended.process.seen, 'ended')
  assert.deepEqual(ended.evidence.runs, known([{ run: 'en_1', is: 'ended', how: 'returned', cameTo: 'complete' }]))
  assert.match(workText(look({ runs: { A: known([run('en_1', { ended: known(true), how: known('returned'), what: known('complete'), ownerAlive: known(false) })]) } })), /reported complete/)
  assert.match(seen({ ownerAlive: known(false) }).process.text, /en_1, died/)
  assert.equal(seen({ ended: notKnown('its folder is gone') }).process.seen, 'not known')
  assert.equal(seen({ ended: known(true), how: known('precondition') }).process.seen, 'none')
})

test('an open pull request from its branch into another base is work: withheld', () => {
  const s = withheld(look({ prs: [pr(6, 'site-a', { baseRefName: 'next' })] }), /^pull requests: pull request #6 is open from its branch into next, not main/)
  assert.equal(s.eligibility.kind, 'ready')
})

test('no room: a ready step is withheld when as many run as the program runs at once', () => {
  const p = program({ atOnce: 1, steps: [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'B', kind: 'session', branch: 'site-b' }, { id: 'D', kind: 'session', branch: 'site-d' }] })
  withheld(look({ program: p, runs: { A: known([run('en_1')]) } }), /the program runs 1 at once/, 'B')
  const v = look({ program: p })
  assert.equal(v.steps.filter((s) => s.dispatch.answer === 'clear').length, 3)
  assert.match(workText(v), /3 of 3 clear to start, each by itself: the program has room for 1 now/)
})

test('the developer\'s own step is never dispatched', () => {
  withheld(look(), /the developer's own/, 'C')
})

test('a program kept in two versions, or an open assignment to a step it does not have, withholds every step', () => {
  withheld(look({ split: true }), /^program: .*more than one current version/)
  const v = look({ said: held({ step: 'a' }) })
  withheld(v, /names step "a", which the program does not have/)
  assert.equal(v.problems.length, 1)
  assert.equal(step(look({ said: [...held({ step: 'a' }), say('lane two', 'release r-1', { step: 'a' })] })).dispatch.answer, 'clear')
  assert.equal(step(look({ said: held({ step: 'more/A' }) })).dispatch.answer, 'clear', 'that is program site/more\'s')
})

test('the listing: the project, every change, and a change at its head where the head is known', () => {
  const v = look({ prs: [merged(4, 'site-a')], runs: { A: known([run('en_1', { ended: known(true), how: known('returned'), ownerAlive: known(false) })]) } })
  const change = (name: string, revision?: string): string => keyOf({ kind: 'change', project: 'example', change: `site/${name}`, ...(revision === undefined ? {} : { revision }) })
  const l = listingOf(v)
  assert.deepEqual(l, { at: NOW, complete: true, keys: ['p/example', change('A'), change('A', REV), change('B'), change('C')], heads: { [change('A')]: REV } })
  for (const k of l.keys) assert.ok(parseKey(k))
})

test('the view is plain data and changes nothing it is given', () => {
  const said = held()
  const before = structuredClone(said)
  const v = look({ said, prs: [pr(4, 'site-a')] })
  assert.deepEqual(JSON.parse(JSON.stringify(v)), v)
  assert.deepEqual(said, before)
  assert.deepEqual(look({ said: [...said].reverse(), prs: [pr(4, 'site-a')] }), v)
})
