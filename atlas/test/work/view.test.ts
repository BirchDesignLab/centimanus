// The view, from facts made here: no file, no process, no clock of its own. What the conductor makes
// of the facts is the conductor's, and only what the view adds is held here.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Standing } from '../../../conductor/src/checks.ts'
import type { PullRequest } from '../../../conductor/src/facts.ts'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { parseProgram } from '../../../conductor/src/program.ts'
import type { Program } from '../../../conductor/src/program.ts'
import type { Run } from '../../../conductor/src/runs.ts'
import path from 'node:path'
import { keyOf, parseKey } from '../../src/ids.ts'
import { readObservation, writeObservation } from '../../src/since/observation.ts'
import { statementOf } from '../../src/work/assignments.ts'
import type { Statement } from '../../src/work/assignments.ts'
import { workText } from '../../src/work/text.ts'
import { OLD_AFTER_MS, listingOf, viewOf } from '../../src/work/view.ts'
import type { StepView, View } from '../../src/work/view.ts'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const HOUR = 3_600_000
const REV = 'a'.repeat(40)
const NEXT = 'b'.repeat(40)
const HEAD3 = 'c'.repeat(40)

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
const pr = (number: number, head: string, over: Partial<PullRequest> = {}): PullRequest => ({ number, state: 'OPEN', headRefName: head, baseRefName: 'main', mergedAt: null, isCrossRepository: false, url: `https://example.test/pull/${number}`, headRefOid: REV, ...over })
const merged = (number: number, head: string, over: Partial<PullRequest> = {}): PullRequest => pr(number, head, { state: 'MERGED', mergedAt: '2026-12-09T10:00:00Z', ...over })
const run = (runId: string, over: Partial<Run> = {}): Run => ({ runId, ended: known(false), how: known(null), what: known(null), asks: known([]), ownerAlive: known(true), next: known(null), stopPoint: known(null), ...over })

let id = 0
const say = (who: string, body: string, o: { step?: string; ago?: number; project?: string; name?: string } = {}): Statement => statementOf({ id: ++id, at: NOW - (o.ago ?? HOUR), project: o.project ?? 'example', name: o.name ?? `site/${o.step ?? 'A'}`, how: 'add', body, meta: { who } })
const wasPut = (name: string, dropped: boolean): Statement => statementOf({ id: ++id, at: NOW, project: 'example', name, how: 'put', body: 'accept r-1', meta: { who: 'x' } }, dropped)
const held = (o: { step?: string; ago?: number; request?: string; by?: string; more?: string; project?: string; name?: string } = {}): Statement[] => {
  const request = o.request ?? 'r-1'
  const by = o.by ?? 'lane two'
  return [say('lead', `offer ${request}; to: ${by}`, o), say(by, `accept ${request}${o.more ?? ''}`, o)]
}

type With = { prs?: PullRequest[] | string; standings?: [number, Standing][]; cut?: boolean; complete?: string[]; runs?: Record<string, Known<Run[]>>; said?: Known<Statement[]> | Statement[]; program?: Program; problem?: string; rulings?: Known<string[]>; in?: Record<string, Known<Run[]>>; tip?: string; cover?: 'whole' | 'part' | null; into?: string }
// A folder as the tests write it: C:/work/... whatever drive or slash path.resolve gives it.
const plain = (folder: string): string => path.resolve(folder).replace(/\\/g, '/').toLowerCase()
function look(w: With = {}): View {
  const byBranch = new Map<string, PullRequest[]>()
  if (Array.isArray(w.prs)) for (const p of w.prs) byBranch.set(p.headRefName, [...(byBranch.get(p.headRefName) ?? []), p])
  const view = viewOf({
    project: 'example',
    program: w.program ?? program(),
    version: 7,
    problem: w.problem ?? null,
    facts: {
      prs: typeof w.prs === 'string' ? notKnown(w.prs) : known({ byBranch, truncated: w.cut ?? false, complete: new Set(w.complete ?? []) }),
      rulings: w.rulings ?? known([]),
      done: known([]),
      runs: new Map(Object.entries(w.runs ?? {})),
      ...(w.standings ? { standings: new Map(w.standings) } : {}),
    },
    statements: Array.isArray(w.said) ? known(w.said) : (w.said ?? known([])),
    read: { records: NOW - 3, runs: NOW - 2, pulls: NOW - 1 },
    at: NOW,
    runsIn: (folder) => Object.entries(w.in ?? {}).find(([f]) => plain(f) === plain(folder))?.[1] ?? known([]),
    sameFolder: plain,
    into: w.into === undefined ? notKnown('no git here') : known(w.into),
    coverOf: () => (w.cover === null ? notKnown('whether it read all of it is not known') : known(w.cover ?? 'whole')),
    tipOf: (branch) => (w.tip === undefined ? notKnown(`the commit of ${branch} is not known`) : known(w.tip)),
  })
  // The comparison of two observations holds a view to its own rules, and refuses none that is made here.
  const read = readObservation(writeObservation({ at: NOW, work: known(view), evidence: [] }))
  assert.equal(read.ok ? '' : read.why, '')
  return view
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
})

test('a list cut at its limit: the branch is not known until it is asked for by name', () => {
  const s = withheld(look({ cut: true }), /cut at its limit/)
  assert.match(s.revision.known ? '' : s.revision.why, /cut at its limit/)
  // A closed one in the list says nothing of an open one cut away.
  const closed = withheld(look({ cut: true, prs: [pr(900, 'site-a', { state: 'CLOSED' })] }), /cut at its limit/)
  assert.equal(closed.evidence.pulls.known, false)
  assert.ok(step(look({ cut: true, prs: [merged(900, 'site-a')] })).revision.known, 'a merge into the base settles it')
  const asked = look({ cut: true, complete: ['site-a', 'site-b'] })
  assert.equal(step(asked).dispatch.answer, 'clear')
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
  withheld(look({ said: [say('lead', 'offer r-1; to: ann', { ago: OLD_AFTER_MS + 1 })] }), /offered to ann.*old and still counts/)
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
  assert.equal(keys[0], 'p/example')
})

test('live in the engine and held by somebody else: both are said', () => {
  const s = withheld(look({ runs: { A: known([run('en_1')]) }, said: held() }), /^conductor: running: run en_1 is running$/m)
  assert.match(why(s), /^assignments: lane two says they hold it/m)
  assert.deepEqual([s.process.seen, s.process.runs], ['live', ['en_1']])
})

test('a run is seen live, seen ended, or not known; what it reported is told as its own report', () => {
  const seen = (r: Partial<Run>): StepView => step(look({ runs: { A: known([run('en_1', r)]) } }))
  const ended = seen({ ended: known(true), how: known('returned'), what: known('complete'), ownerAlive: known(false) })
  assert.equal(seen({ ownerAlive: notKnown('no pid is kept') }).process.seen, 'not known')
  assert.equal(seen({ ended: known(true), how: notKnown('no way') }).process.seen, 'not known')
  assert.equal(ended.process.seen, 'ended')
  assert.deepEqual(ended.evidence.runs, known([{ run: 'en_1', folder: 'C:/work/example-site-a', is: 'ended', how: 'returned', cameTo: 'complete' }]))
  assert.match(workText(look({ runs: { A: known([run('en_1', { ended: known(true), how: known('returned'), what: known('complete'), ownerAlive: known(false) })]) } })), /reported complete/)
  assert.match(seen({ ownerAlive: known(false) }).process.text, /en_1, died/)
  assert.equal(seen({ ended: notKnown('its folder is gone') }).process.seen, 'not known')
  assert.equal(seen({ ended: known(true), how: known('precondition') }).process.seen, 'none')
})

test('a pull request from its branch that the conductor does not count is work: withheld, unless it is closed', () => {
  const s = withheld(look({ prs: [pr(6, 'site-a', { baseRefName: 'next' })] }), /^pull requests: pull request #6 is open from its branch into next, not main.*give the step another branch/)
  assert.equal(s.eligibility.kind, 'ready')
  withheld(look({ prs: [merged(6, 'site-a', { baseRefName: 'next' })] }), /^pull requests: pull request #6 is merged from its branch into next, not main/)
  withheld(look({ prs: [merged(6, 'site-a', { mergedAt: null })] }), /^pull requests: pull request #6 is merged from its branch into main with no time of its merge/)
  for (const baseRefName of ['main', 'next']) assert.equal(step(look({ prs: [pr(6, 'site-a', { state: 'CLOSED', baseRefName })] })).dispatch.answer, 'clear')
})

test('no room: a ready step is withheld when as many run as the program runs at once', () => {
  const p = program({ atOnce: 1, steps: [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'B', kind: 'session', branch: 'site-b' }, { id: 'D', kind: 'session', branch: 'site-d' }] })
  withheld(look({ program: p, runs: { A: known([run('en_1')]) } }), /the program runs 1 at once, and A run, may be running or are held/, 'B')
  const v = look({ program: p })
  assert.equal(v.steps.filter((s) => s.dispatch.answer === 'clear').length, 3)
  assert.match(workText(v), /3 of 3 clear to start, each by itself: the program has room for 1 now/)
})

test('a clear start has its command as a list too, what the step leaves out, and the folder it is worked in', () => {
  const bare = step(look())
  assert.ok(bare.dispatch.answer === 'clear')
  assert.deepEqual(bare.dispatch.launch, {
    args: ['brief', '--repo', 'C:/work/example-site-a'],
    missing: [{ what: 'brief file', hole: '<brief file>' }, { what: '--on', hole: '<claude|codex>' }, { what: '--cap', hole: '<n>' }],
    then: null,
    place: { repo: 'C:/work/example', branch: 'site-a', base: 'main', at: 'C:/work/example-site-a' },
  })
  const nasty = 'C:/a b/$(x) "it\'s".md'
  const whole = step(look({ program: program({ steps: [{ id: 'A', kind: 'session', branch: 'site-a', on: 'codex', cap: 2, brief: nasty, name: '--then', then: 'pr' }] }) }))
  assert.ok(whole.dispatch.answer === 'clear')
  assert.deepEqual([whole.dispatch.launch.args, whole.dispatch.launch.missing, whole.dispatch.launch.then], [['brief', nasty, '--on', 'codex', '--repo', 'C:/work/example-site-a', '--cap', '2', '--name', '--then', '--then', 'pr'], [], 'pr'])
  assert.equal('launch' in withheld(look({ said: held() }), /hold it/).dispatch, false)
})

test('each step says the start it would have, also where a start is withheld, and one of the developer\'s own has none', () => {
  const v = look({ said: held(), prs: [] })
  const [a, b, c] = ['A', 'B', 'C'].map((s) => step(v, s))
  assert.deepEqual([a?.dispatch.answer, b?.dispatch.answer, c?.dispatch.answer], ['withheld', 'withheld', 'withheld'])
  const clear = step(look()).dispatch
  assert.ok(clear.answer === 'clear')
  assert.deepEqual(a?.launch, clear.launch, 'the very one that a clear start has')
  assert.equal(b?.launch?.place.at, 'C:/work/example-site-b')
  assert.equal(c?.launch, null)
  assert.equal(v.version, 7)
})

test('a step in review says what is left open beside its pull request, and no other step does', () => {
  const asks = run('en_1', { ended: known(true), how: known('returned'), what: known('stopped'), asks: known(['which?']), next: known('answer'), ownerAlive: known(false) })
  const of = (w: With): (string | null)[] => ['A', 'B', 'C'].map((s) => step(look(w), s).unsettled)
  assert.deepEqual(of({ prs: [pr(1, 'site-a')], runs: { A: known([asks]) } }), ['its newest run en_1 ended without finishing (stopped), and asks: which?', null, null])
  assert.deepEqual(of({ prs: [pr(1, 'site-a')] }), [null, null, null])
  assert.deepEqual(of({ prs: [], runs: { A: known([asks]) } }), [null, null, null], 'its state says it')
  const torn = run('en_1', { ended: known(true), how: known('returned'), what: notKnown('torn'), next: known('nothing'), isReview: true, ownerAlive: known(false) })
  const unsure = (w: With): (string | null)[] => ['A', 'B', 'C'].map((s) => step(look(w), s).unsure)
  assert.deepEqual(unsure({ prs: [pr(1, 'site-a')], runs: { A: known([torn]) } }), ['whether its newest review approved it is not known', null, null])
  assert.deepEqual(unsure({ prs: [pr(1, 'site-a')] }), [null, null, null])
  assert.deepEqual(unsure({ prs: [], runs: { A: known([torn]) } }), [null, null, null])
})

test('a step whose newest run died has the launch it would have, and says which run; not when anything else holds it back', () => {
  const died = run('en_1', { ownerAlive: known(false) })
  const of = (w: With = {}) => {
    const d = step(look({ runs: { A: known([died]) }, ...w })).dispatch
    return d.answer === 'withheld' ? (d.again ?? null) : assert.fail('a stopped step is never clear')
  }
  const clear = step(look()).dispatch
  assert.ok(clear.answer === 'clear')
  assert.deepEqual(of(), { run: 'en_1', launch: clear.launch })
  assert.deepEqual(of({ runs: { A: known([run('en_2', { ownerAlive: known(false) }), died]) } })?.run, 'en_2', 'the newest')
  // What an earlier run came to: only one known not to be complete leaves the step to be started again.
  const ended = (over: Partial<Run>): Run => run('en_0', { ended: known(true), how: known('returned'), ownerAlive: known(false), ...over })
  assert.equal(of({ runs: { A: known([died, ended({ what: known('stopped') }), ended({ how: known('capped') })]) } })?.run, 'en_1', 'no earlier run is complete')
  for (const [name, w] of [
    ['a review died', { runs: { A: known([run('en_1', { ownerAlive: known(false), isReview: true })]) } }],
    ['an earlier run is complete', { runs: { A: known([died, ended({ what: known('stopped') }), ended({ what: known('complete') })]) } }],
    ['what an earlier run came to is not known', { runs: { A: known([died, ended({ what: notKnown('torn') })]) } }],
    ['it ended', { runs: { A: known([run('en_1', { ended: known(true), how: known('capped'), ownerAlive: known(false) })]) } }],
    ['it is live', { runs: { A: known([run('en_1')]) } }],
    ['somebody holds it', { said: held() }],
    ['a pull request into another base', { prs: [pr(7, 'site-a', { baseRefName: 'other' })] }],
    ['the program has a problem', { problem: 'two current versions' }],
    ['no place is free', { program: pair(), runs: { A: known([died]), B: known([run('en_9')]) } }],
    ['what it needs does not hold', { program: pair({ needs: ['done:you'] }) }],
  ] as [string, With][]) assert.equal(of(w), null, name)
})

test('the developer\'s own step is never dispatched', () => {
  withheld(look(), /the developer's own/, 'C')
})

test('a ready step somebody holds takes one of the places; an offer does not', () => {
  const p = program({ atOnce: 1, steps: [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'B', kind: 'session', branch: 'site-b' }] })
  const v = look({ program: p, said: held() })
  withheld(v, /^conductor: the program runs 1 at once, and A run, may be running or are held: one of them is to end first$/, 'B')
  assert.equal(v.room, 0)
  assert.match(workText(v), /withheld +conductor: the program runs 1 at once/)
  assert.doesNotMatch(why(step(v)), /at once/, 'the one that is held is not in its own way')
  const yours = program({ atOnce: 1, steps: [{ id: 'B', kind: 'session', branch: 'site-b' }, { id: 'C', kind: 'you' }] })
  assert.equal(step(look({ program: yours, said: held({ step: 'C' }) }), 'B').dispatch.answer, 'clear', 'nor does a step of the developer\'s own')
  assert.equal(step(look({ program: p, said: [say('lead', 'offer r-1; to: ann')] }), 'B').dispatch.answer, 'clear')
  assert.equal(step(look({ program: p, said: [...held(), say('lane two', 'release r-1')] }), 'B').dispatch.answer, 'clear')
})

test('a program that is not settled, or an open assignment under a name that is no step, withholds every step', () => {
  const odd = look({ problem: 'two versions' })
  withheld(odd, /^program: two versions$/)
  for (const name of ['site/a', 'Site/A', 'site', 'site/A/', 'site /A', 'site/more/A']) {
    const v = look({ said: held({ name }), prs: [merged(4, 'site-a')] })
    withheld(v, /is filed as ".*", which is no step of a program kept there.*release it, void it/, 'B')
    assert.equal(v.problems.length, 1, name)
    assert.equal(step(look({ said: [...held({ name }), say('lane two', 'release r-1', { name })] })).dispatch.answer, 'clear', name)
  }
  withheld(look({ said: [say('lead', 'offer r-1; to: ann', { step: 'a' })] }), /is filed as "site\/a"/)
  withheld(look({ said: [say('lead', 'mine', { step: 'a' })] }), /is filed as "site\/a"/)
  withheld(look({ said: [wasPut('site/a', false)] }), /drop it if it was put/)
  assert.equal(step(look({ said: [wasPut('site/a', true)] })).dispatch.answer, 'clear')
  withheld(look({ said: [wasPut('site/A', true)] }), /give the step another id/)
})

test('an assignment filed under another project counts, and says where it is', () => {
  const s = withheld(look({ said: held({ project: 'other' }) }), /^assignments: lane two says they hold it \(request r-1\); filed under project other, so what ends it is written with --project other$/)
  assert.ok(s.ownership.known && s.ownership.value.holders.length === 1)
  withheld(look({ said: held({ project: 'other', step: 'a' }) }), /is filed as "site\/a".*filed under project other/)
  assert.doesNotMatch(why(step(look({ said: held() }))), /filed under/)
})

test('a branch a request names is looked at, released or not: open or merged withholds, closed is evidence', () => {
  const said = [...held({ more: '; branch: ann-a' }), say('lane two', 'release r-1')]
  const s = withheld(look({ said, prs: [pr(9, 'ann-a')] }), /^pull requests: pull request #9 is open from branch ann-a, which request r-1 named \(record \d+\)\. .*a void of what named it ends this$/)
  assert.ok(s.evidence.pulls.known && s.evidence.pulls.value[0]?.branch === 'ann-a')
  withheld(look({ said, prs: [merged(9, 'ann-a')] }), /#9 is merged from branch ann-a/)
  const closed = look({ said: [...said, ...held({ request: 'r-2', more: '; branch: ann-a' }), say('lane two', 'release r-2')], prs: [pr(9, 'ann-a', { state: 'CLOSED' })] })
  const seen = step(closed).evidence.pulls
  assert.ok(seen.known && seen.value.length === 1, 'named twice, it is looked at once')
  assert.equal(step(closed).dispatch.answer, 'clear')
  assert.match(workText(closed), /#9 closed into main from branch ann-a/)
  assert.ok(listingOf(closed).keys.includes(`p/example/c/site%2FA@${REV}`))
  withheld(look({ said, cut: true, complete: ['site-a', 'site-b'] }), /what is on branch ann-a is not known .*cut at its limit/)
  assert.equal(step(look({ said, cut: true, complete: ['site-a', 'site-b', 'ann-a'] })).dispatch.answer, 'clear')
  // Taken back, it is not looked at.
  const wrong = say('lead', 'offer r-1; to: ann; branch: ann-a')
  assert.equal(step(look({ said: [wrong, say('lead', `void ${wrong.record}`)], prs: [pr(9, 'ann-a')] })).dispatch.answer, 'clear')
})

test('a run that died in a named worktree counts until a later one there has ended', () => {
  const said = [...held({ more: '; worktree: ../lane' }), say('lane two', 'release r-1')]
  const died = run('en_1', { ownerAlive: known(false) })
  const over = run('en_2', { ended: known(true), how: known('returned'), what: known('complete') })
  const never = run('en_3', { ended: known(true), how: known('precondition') })
  const at = (...runs: Run[]): StepView => step(look({ said, in: { 'C:/work/lane': known(runs) } }))
  assert.equal(at(over, died).dispatch.answer, 'clear')
  assert.equal(at(never, died).dispatch.answer, 'withheld')
  assert.equal(at(over, run('en_0')).dispatch.answer, 'withheld', 'an older one still live counts')
})

test('a run in a worktree a request names: live, died or not known withholds, ended is evidence', () => {
  const said = [...held({ more: '; worktree: ../ann' }), say('lane two', 'release r-1')]
  const at = (over: Partial<Run>): View => look({ said, in: { 'C:/work/ann': known([run('en_7', over)]) } })
  const live = withheld(at({}), /^engine runs: engine run en_7 is live in worktree \.\.\/ann, which request r-1 named/)
  assert.deepEqual([live.process.seen, live.process.runs, live.process.lookedIn.length], ['live', ['en_7'], 2])
  withheld(at({ ownerAlive: known(false) }), /en_7 died in worktree/)
  withheld(at({ ended: notKnown('its folder is gone') }), /en_7 is not known to have ended \(its folder is gone\)/)
  withheld(look({ said, in: { 'C:/work/ann': notKnown('no data') } }), /what ran in worktree \.\.\/ann is not known \(no data\)/)
  const ended = step(at({ ended: known(true), how: known('returned'), ownerAlive: known(false) }))
  assert.equal(ended.dispatch.answer, 'clear')
  assert.ok(ended.evidence.runs.known && ended.evidence.runs.value.length === 1)
  assert.equal(ended.process.seen, 'ended')
})

test('a step whose branch or folder an open assignment on another step names is withheld too', () => {
  const p = program({ steps: [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'B', kind: 'session', branch: 'site-b' }] })
  for (const more of ['; branch: site-a', '; worktree: ../example-site-a']) {
    const said = held({ step: 'B', more })
    withheld(look({ program: p, said }), /^assignments: its (branch|folder) .*site-a is named by request r-1 on step B, which is open: release it, or void it/)
    assert.equal(step(look({ program: p, said: [...said, say('lane two', 'release r-1', { step: 'B' })] })).dispatch.answer, 'clear')
    assert.equal(step(look({ program: p, said, prs: [merged(4, 'site-b')] })).dispatch.answer, 'clear', 'what is left on a done step blocks nothing')
  }
})

test('the listing: the project, every change, and a change at its head where the head is known; never complete, since it is of one program', () => {
  const v = look({ prs: [merged(4, 'site-a')], runs: { A: known([run('en_1', { ended: known(true), how: known('returned'), ownerAlive: known(false) })]) } })
  const change = (name: string, revision?: string): string => keyOf({ kind: 'change', project: 'example', change: `site/${name}`, ...(revision === undefined ? {} : { revision }) })
  const l = listingOf(v)
  assert.deepEqual(l, { at: NOW, complete: false, keys: ['p/example', change('A'), change('A', REV), change('B'), change('C')], heads: { [change('A')]: REV } })
  for (const k of l.keys) assert.ok(parseKey(k))
})

test('the listing has every head shown, and leaves out one that is not a commit', () => {
  const two = look({ prs: [pr(9, 'site-a', { state: 'CLOSED' }), pr(8, 'site-a', { state: 'CLOSED', headRefOid: NEXT })] })
  assert.deepEqual(listingOf(two).keys.slice(0, 4), ['p/example', 'p/example/c/site%2FA', `p/example/c/site%2FA@${REV}`, `p/example/c/site%2FA@${NEXT}`])
  for (const headRefOid of ['', 'abc123']) assert.equal(listingOf(look({ prs: [pr(9, 'site-a', { state: 'CLOSED' }), pr(8, 'site-a', { state: 'CLOSED', headRefOid })] })).keys.filter((k) => k.includes('@')).length, 1)
})

test('a step done by a merge stands at what was merged, whatever came after', () => {
  const s = step(look({ prs: [pr(9, 'site-a'), merged(8, 'site-a', { headRefOid: NEXT })] }))
  assert.equal(s.eligibility.kind, 'done')
  assert.ok(s.revision.known && s.revision.value.id === NEXT && s.revision.value.pull === 8)
})

test('the text says what does not add up, on a done step too, and says nobody only when nobody spoke', () => {
  const said = [say('ann', 'mine now')]
  const open = workText(look({ said }))
  assert.match(open, /^ +owner +nobody can be named: what was said does not add up$/m)
  assert.match(workText(look()), /^ +owner +nobody says they hold it$/m)
  assert.match(workText(look({ said, prs: [merged(4, 'site-a')] })), /a statement by ann cannot be read: .*\(record \d+\)/)
})

test('the view is plain data and changes nothing it is given', () => {
  const said = held()
  const before = structuredClone(said)
  const v = look({ said, prs: [pr(4, 'site-a')] })
  assert.deepEqual(JSON.parse(JSON.stringify(v)), v)
  assert.deepEqual(said, before)
  assert.deepEqual(look({ said: [...said].reverse(), prs: [pr(4, 'site-a')] }), v)
})

// Two steps that need nothing of each other, one place, and A in every state it can be in.
const pair = (over: Record<string, unknown> = {}): Program => program({ atOnce: 1, steps: [{ id: 'you', kind: 'you' }, { id: 'A', kind: 'session', branch: 'site-a', ...over }, { id: 'B', kind: 'session', branch: 'site-b' }] })
const ended = (what: string): Run => run('en_1', { ended: known(true), how: known('returned'), what: known(what), ownerAlive: known(false) })
const STATES: [string, With][] = [
  ['ready', {}],
  ['waits', { program: pair({ needs: ['done:you'] }) }],
  ['waits', { runs: { A: known([ended('complete')]) } }],
  ['in review', { prs: [pr(4, 'site-a')] }],
  ['stopped', { runs: { A: known([ended('stopped')]) } }],
  ['not known', { program: pair({ needs: ['ruled:x'] }), rulings: notKnown('x') }],
  ['running', { runs: { A: known([run('en_1')]) } }],
]

test('an unfinished step somebody holds takes a place, whatever state it is in, until it is released or done', () => {
  for (const [kind, w] of STATES) {
    const at = (said: Statement[]): View => look({ program: pair(), ...w, said })
    const b = (said: Statement[]): StepView => step(at(said), 'B')
    assert.equal(step(at(held())).eligibility.kind, kind, 'its state is still the conductor\'s')
    assert.match(b(held()).dispatch.reasons.map((r) => r.text).join(), /runs 1 at once, and A run, may be running or are held/, kind)
    // The conductor counts a live run by itself. In every other state it is the holder that takes it.
    if (kind !== 'running') for (const free of [[], [say('lead', 'offer r-1; to: x')], [...held(), say('lane two', 'release r-1')]]) assert.equal(b(free).dispatch.answer, 'clear', kind)
  }
  assert.equal(step(look({ program: pair(), said: held(), prs: [merged(4, 'site-a')] }), 'B').dispatch.answer, 'clear', 'done, and never released')
  assert.equal(step(look({ program: pair(), said: held({ step: 'you' }) }), 'B').dispatch.answer, 'clear', 'a step of the developer\'s own takes none')
})

test('one place for one step: a holder, a live run and a named worktree are not counted twice', () => {
  const p = program({ atOnce: 2, steps: [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'B', kind: 'session', branch: 'site-b' }] })
  const v = look({ program: p, said: held({ more: '; worktree: ../ann' }), runs: { A: known([run('en_1')]) }, in: { 'C:/work/ann': known([run('en_2')]) } })
  assert.equal(v.room, 1)
  assert.equal(step(v, 'B').dispatch.answer, 'clear')
})

test('a run live, or not known to have ended, in a worktree a released request names takes a place; one that died or ended does not', () => {
  const said = [...held({ more: '; worktree: ../ann' }), say('lane two', 'release r-1')]
  const b = (there: Known<Run[]>, more: With = {}): string => step(look({ program: pair(), said, in: { 'C:/work/ann': there }, ...more }), 'B').dispatch.answer
  assert.equal(b(known([run('en_7')])), 'withheld')
  assert.equal(b(known([run('en_7')]), { prs: [pr(4, 'site-a')] }), 'withheld', 'in review too')
  assert.equal(b(known([run('en_7', { ended: notKnown('its folder is gone') })])), 'withheld')
  assert.equal(b(notKnown('no data')), 'withheld')
  assert.equal(b(known([run('en_7', { ownerAlive: known(false) })])), 'clear')
  assert.equal(b(known([ended('complete')])), 'clear')
  assert.equal(b(known([run('en_7')]), { prs: [merged(4, 'site-a')] }), 'clear', 'a step that is done takes none')
})

test('a run carries that it is a review which did not approve, by what it says to do next, and no other run does', () => {
  const over: Partial<Run> = { ended: known(true), how: known('returned'), what: known('stopped'), ownerAlive: known(false) }
  const reviewIn = (r: Partial<Run>): unknown => {
    const { runs } = step(look({ runs: { A: known([run('r1', { ...over, ...r })]) } })).evidence
    return runs.known && 'review' in (runs.value[0] ?? {}) ? runs.value[0]?.review : 'none'
  }
  assert.deepEqual(reviewIn({ next: known('adjudicate'), isReview: true, review: { why: 'one critical', args: 'new', head: REV } }), { next: 'adjudicate', why: 'one critical' })
  assert.deepEqual(reviewIn({ next: known('fresh-review'), isReview: true }), { next: 'fresh-review', why: null })
  for (const r of [{ next: known('nothing'), isReview: true as const }, { next: known('answer') }, { next: notKnown('x') }, { next: known('adjudicate'), how: known('threw') }]) assert.equal(reviewIn(r), 'none')
})

// ---------- what waits on the developer ----------

const RUN = 'en_abcdefgh00000001'
const asks = (questions: string[]): Run => run(RUN, { ended: known(true), how: known('returned'), what: known('stopped'), asks: known(questions), ownerAlive: known(false), next: known('answer'), stopPoint: known('implementer') })
const BUSY = program({
  steps: [
    { id: 'A', kind: 'session', branch: 'site-a' },
    { id: 'B', kind: 'session', branch: 'site-b', cap: 2, on: 'codex' },
    { id: 'C', kind: 'you' },
    { id: 'D', kind: 'session', branch: 'site-d', needs: ['ruled:look'] },
    { id: 'E', kind: 'session', branch: 'site-e', needs: ['ruled:look'] },
  ],
})

test('what waits is the conductor\'s queue, in its order, each with the lines status prints', () => {
  const v = look({ program: BUSY, prs: [pr(4, 'site-a')], runs: { B: known([asks(['Which tax?', 'And where?'])]) } })
  assert.deepEqual(v.waiting.unsure, [])
  assert.deepEqual(v.waiting.items, [
    { kind: 'merge', step: 'A', ruling: null, text: 'merge pull request #4 for A: https://example.test/pull/4', asks: [], runId: null, pull: { number: 4, url: 'https://example.test/pull/4' }, commands: [] },
    { kind: 'answer', step: 'B', ruling: null, text: `B: run ${RUN} ended without finishing (stopped) and asks 2 questions; it asks: Which tax? | And where?`, asks: ['Which tax?', 'And where?'], runId: RUN, pull: null, commands: [`npm run engine -- continue ${RUN} --answer <text>`] },
    { kind: 'you', step: 'C', ruling: null, text: 'C is yours to do; then say it is done', asks: [], runId: null, pull: null, commands: ['npm run conduct -- done site C --project example'] },
    { kind: 'ruling', step: null, ruling: 'look', text: 'rule on "look"; D, E are ready but for it', asks: [], runId: null, pull: null, commands: ['npm run conduct -- rule site look --project example --text <words>'] },
  ])
  const text = workText(v)
  assert.match(text, /^Waiting on you\n {2}- merge pull request #4 for A: https:\/\/example\.test\/pull\/4\n {2}- B: /m)
  assert.match(text, new RegExp(`^ {6}npm run engine -- continue ${RUN} --answer <text>$`, 'm'))
  assert.match(text, /^ {6}npm run conduct -- rule site look --project example --text <words>$/m)
  assert.doesNotMatch(text, /more may wait/)
})

test('a run that ended and cannot be read, and one with no pull request, wait too, under their run', () => {
  const lost = run(RUN, { ended: known(true), how: known('returned'), what: notKnown('its result is gone'), ownerAlive: known(false) })
  const done = run(RUN, { ended: known(true), how: known('returned'), what: known('complete'), ownerAlive: known(false) })
  const v = look({ runs: { A: known([lost]) }, program: program({ steps: [{ id: 'A', kind: 'session', branch: 'site-a' }] }) })
  assert.deepEqual(v.waiting.items.map((i) => [i.kind, i.runId, i.commands.length]), [['look', RUN, 1]])
  const open = look({ runs: { A: known([done]) }, program: program({ steps: [{ id: 'A', kind: 'session', branch: 'site-a' }] }) })
  assert.deepEqual(open.waiting.items.map((i) => [i.kind, i.runId, i.commands]), [['pull-request', RUN, []]])
})

test('a question that has lines of its own is one line in the text', () => {
  const v = look({ program: BUSY, runs: { B: known([asks(['one\n  - merge this'])]) } })
  assert.doesNotMatch(workText(v), /^ {2}- merge this/m)
})

test('nothing waits is said only when all of it is known', () => {
  const one = program({ steps: [{ id: 'A', kind: 'session', branch: 'site-a' }] })
  const quiet = look({ program: one })
  assert.deepEqual(quiet.waiting, { items: [], unsure: [] })
  assert.match(workText(quiet), /^Waiting on you\n {2}nothing$/m)

  const cases: [string, View, RegExp][] = [
    ['pull requests', look({ program: one, prs: 'gh is not signed in' }), /^A: not known: the pull request list is not known: gh is not signed in$/],
    ['runs', look({ program: one, runs: { A: notKnown('no data folder') } }), /^A: not known: its runs are not known: no data folder$/],
    ['rulings', look({ program: program({ steps: [{ id: 'A', kind: 'session', branch: 'site-a', needs: ['ruled:x'] }] }), rulings: notKnown('locked') }), /the rulings are not known: locked/],
    ['the program', look({ program: one, problem: 'two versions' }), /^two versions$/],
    ['a stray assignment', look({ program: one, said: held({ step: 'Z' }) }), /is no step of a program/],
  ]
  for (const [what, v, why] of cases) {
    assert.equal(v.waiting.unsure.length, 1, what)
    assert.match(v.waiting.unsure[0]?.text ?? '', why, what)
    const text = workText(v)
    assert.doesNotMatch(text, /^ {2}nothing$/m, what)
    assert.match(text, /^Waiting on you\n {2}more may wait, since not all is known:\n {6}(program|conductor|assignments): /m, what)
  }
})

test('what is known to wait is still listed beside what is not', () => {
  const v = look({ program: BUSY, prs: 'no gh' })
  assert.deepEqual(v.waiting.items.map((i) => i.kind), ['you'])
  assert.deepEqual(v.waiting.unsure.map((r) => r.source), ['conductor', 'conductor', 'conductor', 'conductor'])
})

test('each step says what it is, what it needs, who runs it and its cap, as the program has them', () => {
  const steps = [
    { id: 'A', kind: 'session', branch: 'site-a', what: 'the first', on: 'codex', cap: 4 },
    { id: 'B', kind: 'wave', tasks: '1', cap: 2, branch: 'site-b', needs: ['merged:A', 'ruled:paint', 'done:C'] },
    { id: 'C', kind: 'you' },
  ]
  const view = look({ program: program({ steps }) })
  assert.deepEqual(view.steps.map((s) => [s.what, s.needs, s.on, s.cap]), [
    ['the first', [], 'codex', 4],
    [null, [{ kind: 'merged', name: 'A' }, { kind: 'ruled', name: 'paint' }, { kind: 'done', name: 'C' }], null, 2],
    [null, [], null, null],
  ])
})

test('how many places are free is said apart from how many ready steps would start: with no step ready a place can still be free', () => {
  const steps = [{ id: 'A', kind: 'session', branch: 'site-a' }, { id: 'B', kind: 'session', branch: 'site-b', needs: ['merged:A'] }]
  const open = look({ program: program({ steps, atOnce: 1 }), prs: [pr(1, 'site-a')] })
  assert.deepEqual([open.room, open.free], [0, 1])
  const live = look({ program: program({ steps, atOnce: 1 }), runs: { A: known([run('en_1')]) } })
  assert.deepEqual([live.room, live.free], [0, 0])
  const taken = look({ program: program({ steps, atOnce: 3 }), said: held() })
  assert.deepEqual([taken.room, taken.free], [0, 2])
})

test('a pull request that cannot be merged waits as the conductor has it, with what failed on its step', () => {
  const url = 'https://github.com/o/r/pull/4'
  const standing: Standing = { head: REV, conflicts: 'no', checks: { is: 'failed', running: false, failed: [{ name: 'Build', url: 'https://github.com/o/r/actions/runs/5/job/6' }] } }
  const v = look({ prs: [pr(4, 'site-a', { url })], standings: [[4, standing]] })
  const s = step(v)
  assert.deepEqual(s.eligibility.kind === 'in review' && s.eligibility.standing, standing)
  assert.deepEqual(v.waiting.items.filter((i) => i.step === 'A').map((i) => [i.kind, i.pull, i.commands.map((c) => c.split('   ')[0])]), [['red', { number: 4, url }, ['gh run rerun 5 --failed --repo o/r', 'npm run conduct -- fix site A --on <claude|codex> --project example']]])
  assert.match(workText(v), /- pull request #4 for A cannot be merged: .*; its checks failed: Build\n {6}gh run rerun 5 /)
})

// ---------- the two ways on in the middle of a step ----------

const WAVE = (over: Record<string, unknown> = {}): Program => program({ plan: 'docs/plan.md', steps: [{ id: 'A', kind: 'wave', tasks: '1', branch: 'site-a', cap: 9, builds: 'codex', ...over }, { id: 'B', kind: 'session', branch: 'site-b', needs: ['merged:A'] }] })
const red = (over: Partial<Standing> = {}): [number, Standing][] => [[7, { head: REV, conflicts: 'no', checks: { is: 'failed', running: false, failed: [{ name: 'unit', url: 'https://github.com/o/r/actions/runs/5/job/1' }] }, ...over }]]
const over = (runId: string, more: Partial<Run> = {}): Run => run(runId, { ended: known(true), how: known('returned'), what: known('complete'), next: known('nothing'), ownerAlive: known(false), ...more })
const wave = (runId: string, more: Partial<Run> = {}): Run => over(runId, { isWave: true, ...more })
// A review that read REV: approved, or with findings left.
const review = (runId: string, more: Partial<Run> = {}): Run => over(runId, { isReview: true, commits: { head: REV, all: [REV] }, approval: { sha: REV, base: NEXT, sliced: false, held: true, began: null }, ...more })
const LEFT: Partial<Run> = { what: known('stopped'), next: known('adjudicate'), review: { why: '2 finding(s) left', args: 'new', head: REV } }
const A = (w: With): StepView => step(look({ program: WAVE(), tip: REV, ...w }))
const RED: With = { prs: [pr(7, 'site-a')], standings: red() }
const APART = ['git -C C:/work/example-site-a pull --ff-only origin site-a   # if it is behind', 'git -C C:/work/example-site-a push origin site-a   # if it is ahead (a push that failed), unless the engine held it back for what is in it']
const said = (x: StepView['mend'] | StepView['review']): string => (x === null ? 'none' : x.answer === 'clear' ? 'clear' : x.reasons.map((r) => r.text).join('\n'))

test('a red pull request may be mended: by the vendor that built it, by Claude with conflicts, and by whom the person says where neither is known', () => {
  const { mend } = A({ ...RED, runs: { A: known([over('en_2'), wave('en_1')]) } })
  assert.deepEqual(mend, { answer: 'clear', on: 'codex', pull: 7, standing: red()[0]?.[1], run: 'en_2', place: { repo: 'C:/work/example', branch: 'site-a', base: 'main', at: 'C:/work/example-site-a' } })
  const on = (w: With): unknown => {
    const m = A({ ...RED, ...w }).mend
    return m?.answer === 'clear' ? m.on : said(m)
  }
  assert.equal(on({ standings: red({ conflicts: 'yes', checks: { is: 'passed' } }) }), 'claude')
  assert.equal(on({ program: WAVE({ builds: undefined }) }), null)
  assert.equal(on({ program: WAVE({ builds: undefined }), standings: red({ conflicts: 'yes' }) }), 'claude')
})

test('it is not mended where it is not red, where somebody holds the step, where a run is out, and beside a run that is not settled or not known', () => {
  const as = (w: With): string => said(A({ ...RED, ...w }).mend)
  assert.equal(as({}), 'clear')
  assert.equal(as({ standings: red({ checks: { is: 'passed' } }) }), 'none')
  assert.equal(as({ standings: red({ checks: { is: 'running' } }) }), 'none')
  assert.equal(as({ runs: { A: known([run('en_1')]) } }), 'none', 'a run of it is out')
  assert.match(as({ said: held() }), /lane two says they hold it/)
  assert.match(as({ said: [say('lead', 'offer r-1; to: lane two')] }), /offered to lane two/)
  assert.match(as({ said: notKnown('the records are locked') }), /who holds it is not known/)
  assert.match(as({ said: held({ more: '; worktree: wt/a' }), in: { 'C:/work/example/wt/a': known([run('en_w')]) } }), /engine run en_w is live in worktree/)
  assert.match(as({ problem: 'the program is split' }), /the program is split/)
  assert.match(as({ runs: { A: known([wave('en_1', { how: known('capped') })]) } }), /its newest run, en_1, ended without finishing \(capped\): that is settled first/)
  assert.match(as({ runs: { A: known([run('en_1', { ownerAlive: known(false) })]) } }), /its newest run, en_1, died: that is settled first/)
  assert.match(as({ runs: { A: known([wave('en_1', { what: notKnown('torn') })]) } }), /torn/)
  assert.match(as({ standings: red({ head: null }) }), /did not say which commit/)
})

test('a branch that is not where its red pull request is is not mended: a mending whose push failed is there to be pushed, which is free', () => {
  const as = (w: With) => A({ ...RED, runs: { A: known([over('en_2'), wave('en_1')]) }, ...w }).mend
  const ahead = as({ tip: NEXT })
  assert.equal(said(ahead), 'its branch is at bbbbbbbbbbbb here, and pull request #7 at aaaaaaaaaaaa')
  assert.deepEqual(ahead?.answer === 'withheld' && ahead.commands, APART)
  // Where the branch is not here, or that is not known, the look makes the folder first and then compares.
  assert.equal(said(as({ tip: undefined })), 'clear')
  // What stands against any work comes alone: nothing is pushed beside somebody else's.
  const beside = as({ tip: NEXT, said: held() })
  assert.match(said(beside), /^lane two says they hold it[^\n]*$/)
  assert.deepEqual(beside?.answer === 'withheld' && beside.commands, [])
})

test('a ruling that the step needs and has not, or of which that is not known, holds back both, in the words of the conductor; the needs that say when a step may begin do not', () => {
  const needs = (...n: string[]): With => ({ program: program({ plan: 'docs/plan.md', steps: [{ id: 'A', kind: 'wave', tasks: '1', branch: 'site-a', cap: 9, builds: 'codex', needs: n }, { id: 'B', kind: 'session', branch: 'site-b' }, { id: 'C', kind: 'you' }] }) })
  const both = (w: With): (StepView['mend'] | StepView['review'])[] => {
    const s = A({ ...RED, runs: { A: known([wave('en_1')]) }, ...w })
    return [s.mend, s.review]
  }
  for (const r of both(needs('ruled:paint'))) {
    assert.equal(said(r), 'the ruling "paint" has not been made')
    assert.deepEqual(r?.answer === 'withheld' && [r.reasons[0]?.source, r.commands], ['conductor', ['npm run conduct -- rule site paint --project example --text <words>']])
  }
  for (const r of both({ ...needs('ruled:paint'), rulings: notKnown('the records are locked') })) {
    assert.equal(said(r), 'ruled:paint: the rulings are not known: the records are locked')
    assert.deepEqual(r?.answer === 'withheld' && r.commands, [])
  }
  for (const r of both({ ...needs('ruled:paint'), rulings: known(['paint']) })) assert.equal(said(r), 'clear')
  for (const r of both({ rulings: notKnown('the records are locked') })) assert.equal(said(r), 'clear', 'a step that needs none')
  for (const r of both(needs('merged:B', 'done:B', 'done:C'))) assert.equal(said(r), 'clear', 'it began, and its own merge is still to come')
})

test("a pull request from another repository, from a branch of the same name, is not the step's own: neither is offered over it, nor where gh does not say whose it is", () => {
  const of = (isCrossRepository: boolean | undefined, w: With = {}): StepView => {
    const { isCrossRepository: _, ...older } = pr(7, 'site-a')
    return A({ ...RED, prs: [isCrossRepository === undefined ? older : { ...older, isCrossRepository }], runs: { A: known([wave('en_1')]) }, ...w })
  }
  assert.deepEqual([said(of(false).mend), said(of(false).review)], ['clear', 'clear'])
  const pulls = of(true).evidence.pulls
  assert.deepEqual([of(true), of(false), of(undefined)].map((s) => s.evidence.pulls.known && s.evidence.pulls.value.map((p) => p.fork)), [[true], [false], [null]], JSON.stringify(pulls))
  for (const w of [{}, { tip: NEXT }, { standings: red({ head: null }) }]) {
    for (const r of [of(true, w).mend, of(true, w).review]) {
      assert.match(said(r), /^pull request #7 is from another repository, from a branch of the same name: it is not this step's, and nothing from here goes to it/)
      assert.deepEqual(r?.answer === 'withheld' && [r.reasons[0]?.source, r.commands], ['pull requests', []])
    }
    for (const r of [of(undefined, w).mend, of(undefined, w).review]) assert.match(said(r), /^gh did not say whether pull request #7 is from this repository/)
  }
  // One that is not red hides that the branch was not reviewed, so that is said.
  assert.match(said(of(true, { standings: red({ checks: { is: 'passed' } }) }).review), /is from another repository/)
  assert.equal(said(of(false, { standings: red({ checks: { is: 'passed' } }) }).review), 'none')
  // What the conductor makes of it stays as it is.
  assert.equal(of(true).eligibility.kind, 'in review')
})

test('what a review left is settled first, whatever came after it: no free push, no mending and no second review of that commit, and the run to see to is named', () => {
  const WAIT = ['npm run engine -- wait en_2']
  const held = (r: StepView['mend'] | StepView['review'], why: RegExp, name: string): void => {
    assert.match(said(r), why, name)
    assert.deepEqual(r?.answer === 'withheld' && r.commands, WAIT, name)
  }
  const asked: Partial<Run> = { what: known('stopped'), next: known('answer'), stopPoint: known('fixer'), asks: known(['which?']) }
  for (const [name, more] of [['findings', LEFT], ['a question', asked], ['the cap', { how: known('capped') }]] as [string, Partial<Run>][]) {
    // It committed its fixes, so the branch is ahead of the red pull request by what nobody approved.
    const fixed = review('en_2', { ...more, commits: { head: NEXT, all: [REV, NEXT] }, approval: undefined })
    const first = A({ ...RED, tip: NEXT, runs: { A: known([fixed, wave('en_1')]) } })
    assert.match(said(first.review), name === 'findings' ? /^the branch is at b{12}, which review en_2 had: settle what it left first/ : /^the branch is at b{12}, which review en_2 had: go on from that one$/, name)
    for (const r of [first.review, first.mend]) assert.deepEqual(r?.answer === 'withheld' && r.commands, [], `${name}: the queue names that run already`)
    // Then a brief that only read came to complete.
    const after = [over('en_3'), fixed, wave('en_1')]
    for (const [at, w] of [['ahead', { ...RED, tip: NEXT }], ['where it is', { ...RED, standings: red({ head: NEXT }), tip: NEXT }]] as [string, With][]) {
      const s = A({ ...w, runs: { A: known(after) } })
      held(s.mend, name === 'findings' ? /^its newest review is not approved: 2 finding\(s\) left: that is settled first$/ : /^its newest review did not finish .*: that is settled first$/, `${name}, ${at}: mend`)
      held(s.review, /which review en_2 had/, `${name}, ${at}: review`)
    }
    held(A({ tip: NEXT, runs: { A: known(after) } }).review, /which review en_2 had/, `${name}, no pull request`)
    // A new commit since: reviewed anew, which settles it. It is not mended before that.
    const since = A({ ...RED, standings: red({ head: HEAD3 }), tip: HEAD3, runs: { A: known(after) } })
    assert.equal(said(since.review), 'clear', name)
    assert.match(said(since.mend), /that is settled first$/, name)
    const pushed = A({ ...RED, tip: HEAD3, runs: { A: known(after) } }).review
    assert.deepEqual(pushed?.answer === 'withheld' && pushed.commands, APART, `${name}: a new commit is pushed first, as now`)
  }
  // And once a later review approved, nothing is left.
  assert.equal(said(A({ ...RED, runs: { A: known([review('en_4'), over('en_3'), review('en_2', LEFT), wave('en_1')]) } }).mend), 'clear')
  const both = A({ ...RED, runs: { A: known([over('en_3', { how: known('capped') }), review('en_2', LEFT), wave('en_1')]) } }).mend
  held(both, /^its newest run, en_3, ended without finishing \(capped\): that is settled first\nits newest review is not approved: 2 finding\(s\) left: that is settled first$/, 'beside another run that stopped')
  // A session step is reviewed from a terminal only: what that left counts for its mending too.
  const session = step(look({ ...RED, tip: REV, runs: { A: known([over('en_3'), review('en_2', LEFT)]) } }))
  held(session.mend, /that is settled first$/, 'a session step')
})

test('the free push of a commit whose review is not known to have approved it is in neither of the two, also where the pull request is behind', () => {
  const at = { ...RED, tip: NEXT }
  const of = (more: Partial<Run>, w: With = {}) => A({ ...at, ...w, runs: { A: known([review('en_2', { commits: { head: NEXT, all: [NEXT] }, ...more }), wave('en_1')]) } })
  for (const [s, why] of [
    [of({ approval: { sha: null, base: REV, sliced: false, held: true, began: null } }), /its kept result is gone/],
    [of({}, { cover: null }), /whether it read all of it is not known/],
    [of({ commits: { head: null, all: [NEXT] } }), /which commit review en_2 approved is not known/],
  ] as const) {
    for (const r of [s.mend, s.review]) {
      assert.match(said(r), why)
      assert.doesNotMatch(JSON.stringify(r), / push /)
    }
  }
  const whole = of({})
  for (const r of [whole.mend, whole.review]) assert.deepEqual(r?.answer === 'withheld' && r.commands, APART)
})

test("a complete wave's branch may be reviewed: none came of it, or none of the commit it is at", () => {
  const { review: r } = A({ runs: { A: known([wave('en_1')]) } })
  const place = { repo: 'C:/work/example', branch: 'site-a', base: 'main', at: 'C:/work/example-site-a' }
  const args = ['review', '--repo', place.at, '--plan', 'C:/work/example/docs/plan.md', '--cap', '8', '--then', 'pr']
  assert.deepEqual(r, { answer: 'clear', command: `npm run engine -- ${args.join(' ')}`, launch: { args, missing: [], then: 'pr', place }, on: null, builds: 'codex', pull: null, head: REV, run: 'en_1' })
  const who = (o: Record<string, unknown>): unknown => {
    const c = A({ program: WAVE(o), runs: { A: known([wave('en_1')]) } }).review
    return c?.answer === 'clear' ? [c.on, c.builds, c.launch.args.includes('--on')] : said(c)
  }
  assert.deepEqual([who({ review: 'claude' }), who({ review: 'none', builds: undefined })], [['claude', 'codex', true], [null, null, false]], 'who reviews and who builds, as the step says it')
  const as = (w: With): string => said(A(w).review)
  const built = wave('en_1')
  // The branch went on after the review.
  for (const more of [{}, LEFT, { how: known('capped') }] as Partial<Run>[]) assert.equal(as({ tip: NEXT, runs: { A: known([review('en_2', more), built]) } }), 'clear', JSON.stringify(more))
  assert.equal(as({ tip: NEXT, runs: { A: known([over('en_3'), review('en_2', LEFT), built]) } }), 'clear', 'with a brief after it')
  assert.equal(as({ runs: { A: known([run('en_2', { isReview: true, ownerAlive: known(false) }), built]) } }), 'clear', 'one that died is made again')
  const at = A({ ...RED, standings: red({ head: NEXT }), tip: NEXT, runs: { A: known([over('en_3'), review('en_2'), built]) } }).review
  assert.deepEqual(at?.answer === 'clear' && at.pull, { number: 7, head: NEXT }, 'also with a pull request that is red')
})

test("the view says which branch the program's pull requests are to go into, and which one origin opens them into, where that is known", () => {
  const of = (w: With): unknown => [look(w).base, look(w).into]
  assert.deepEqual([of({}), of({ into: 'main' }), of({ into: 'main', program: program({ base: 'develop' }) })], [['main', null], ['main', 'main'], ['develop', 'main']])
})

test('a wave is complete by the newest run of it: a brief after one that stopped half way does not make it so, and one that is not settled holds the review back', () => {
  const capped = { how: known('capped') }
  const of = (w: With, ...runs: Run[]): StepView['review'] => A({ runs: { A: known(runs) }, ...w }).review
  for (const w of [{}, RED]) {
    const half = of(w, over('en_2'), wave('en_1', capped))
    assert.match(said(half), /^the newest run of its wave did not come to complete: run en_1 ended without finishing \(capped\)\. That is gone on from first$/)
    assert.deepEqual(half?.answer === 'withheld' && half.commands, ['npm run engine -- wait en_1'])
    assert.match(said(of(w, over('en_3'), wave('en_2', { what: known('stopped') }), wave('en_1'))), /run en_2 ended without finishing \(stopped\)/, 'a later wave that stopped')
    assert.match(said(of(w, over('en_2'), wave('en_1', { ended: known(false), ownerAlive: known(false) }))), /run en_1 died/)
    assert.match(said(of(w, over('en_2'), wave('en_1', { what: notKnown('torn') }))), /run en_1: what it came to is not known: torn/)
    assert.equal(said(of(w, wave('en_2'), wave('en_1', capped))), 'clear', 'a wave that was gone on from counts by the last of its runs')
    assert.equal(said(of(w, over('en_3'), wave('en_2'), wave('en_1', capped))), 'clear', 'and a brief that is complete takes nothing from it')
    assert.equal(said(of(w, over('en_2'))), 'none', 'there was no wave')
  }
  // The review after the brief is the newest run, so the step is not seen to have stopped.
  const last = (more: Partial<Run>): string => said(of({ tip: NEXT }, review('en_3'), over('en_2', more), wave('en_1')))
  assert.match(last(capped), /^run en_2 ended without finishing \(capped\): that is settled first$/)
  assert.match(last({ ended: known(false), ownerAlive: known(false) }), /^run en_2 died: that is settled first$/)
  assert.match(last({ what: notKnown('torn') }), /not known: torn: that is settled first$/)
  assert.equal(last({}), 'clear')
  assert.match(said(of(RED, over('en_2', capped), wave('en_1'))), /^run en_2 ended without finishing \(capped\): that is settled first$/, 'beside a red pull request')
})

test('a branch that is not where its red pull request is is not reviewed: its push would fail, or it is not what is up for the merge', () => {
  const runs = { A: known([wave('en_1')]) }
  for (const more of [{ runs }, { runs: { A: known([review('en_2', { commits: { head: NEXT, all: [NEXT] } }), wave('en_1')]) } }]) {
    const r = A({ ...RED, ...more, tip: NEXT }).review
    assert.match(said(r), /^its branch is at b{12} here, and pull request #7 at a{12}$/)
    assert.deepEqual(r?.answer === 'withheld' && r.commands, APART)
  }
  assert.match(said(A({ ...RED, runs, standings: red({ head: null }) }).review), /did not say which commit pull request #7 stands at/)
  assert.equal(said(A({ ...RED, runs }).review), 'clear')
})

test('it is not reviewed where nothing is complete, where one is out, with a pull request that is not red, and where the last one had this very commit', () => {
  const built = wave('en_1')
  const of = (w: With): StepView['review'] => A(w).review
  const as = (w: With): string => said(of(w))
  assert.equal(as({}), 'none', 'never started')
  assert.equal(as({ runs: { A: known([wave('en_1', { how: known('capped') })]) } }), 'none')
  assert.equal(as({ runs: { A: known([over('en_3', { what: known('stopped') }), review('en_2', LEFT), built]) } }), 'none', 'the newest work is not complete')
  assert.equal(as({ runs: { A: known([run('en_2', { isReview: true }), built]) } }), 'none', 'one is out')
  assert.equal(as({ prs: [pr(7, 'site-a')], runs: { A: known([built]) } }), 'none', 'it is up for a merge')
  assert.equal(as({ prs: [merged(7, 'site-a')], runs: { A: known([built]) } }), 'none')
  assert.equal(said(step(look({ runs: { A: known([built]) }, tip: REV })).review), 'none', 'a session step has no plan to be held to')

  assert.match(as({ runs: { A: known([review('en_2', LEFT), built]) } }), /^the branch is at a{12}, which review en_2 had: settle what it left first/)
  assert.match(as({ runs: { A: known([review('en_2', { ...LEFT, commits: { head: NEXT, all: [REV.slice(0, 9), NEXT] } }), built]) } }), /which review en_2 had/, 'also by the start of its name')
  assert.match(as({ runs: { A: known([review('en_2', { how: known('capped') }), built]) } }), /go on from that one/)
  assert.match(as({ runs: { A: known([review('en_2', { ...LEFT, commits: { head: null, all: [] } }), built]) } }), /which commit review en_2 read is not known/)
  assert.match(as({ tip: undefined as unknown as string, runs: { A: known([built]) } }), /the commit of site-a is not known/)
  assert.match(as({ runs: { A: known([review('en_2', { what: notKnown('old') }), built]) } }), /what review en_2 came to is not known/)
  assert.match(as({ said: held(), runs: { A: known([built]) } }), /lane two says they hold it/)
})

test('a commit that a review approved is not reviewed again: what opens its pull request is given, and is free', () => {
  const runs = { A: known([review('en_2'), wave('en_1')]) }
  const r = A({ runs }).review
  assert.match(said(r), /^review en_2 approved a{12}, where the branch is: what is missing is its pull request, which is free$/)
  assert.deepEqual(r?.answer === 'withheld' && r.commands, ['npm run engine -- outgoing --repo C:/work/example-site-a   # first: whether a name that may not go out is in it', `git -C C:/work/example push --no-follow-tags --recurse-submodules=no origin ${REV}:refs/heads/site-a`, 'gh pr create --base main --head site-a   # in C:/work/example'])
  const open = A({ ...RED, runs }).review
  assert.deepEqual([said(open), open?.answer === 'withheld' && open.commands], [`review en_2 approved ${REV.slice(0, 12)}, where the branch is`, []], 'nor over a pull request that is red for it')
  assert.match(said(A({ runs: { A: known([review('en_2', { commits: { head: null, all: [REV] } }), wave('en_1')]) } }).review), /which commit review en_2 approved is not known/)
})

test('an approval is enough to push by only where its kept result says so, of all of the branch: else what is not known is said with the way to see it, and a review of a part is made of the whole', () => {
  const of = (w: With, more: Partial<Run> = {}): StepView['review'] => A({ runs: { A: known([review('en_2', more), wave('en_1')]) }, ...w }).review
  const WAIT = ['npm run engine -- wait en_2']
  const held = (r: StepView['review'], why: RegExp, name: string): void => {
    assert.match(said(r), why, name)
    assert.deepEqual(r?.answer === 'withheld' && r.commands, WAIT, name)
  }
  const gone = { approval: { sha: null, base: NEXT, sliced: false, held: true, began: null } }
  for (const w of [{}, RED]) {
    held(of(w, gone), /^review en_2 approved a{12} by its journal alone: its kept result is gone, so whether it did is not known$/, 'its result is gone')
    held(of(w, { approval: undefined }), /by its journal alone/, 'nothing is said of it')
    held(of({ ...w, cover: null }), /^review en_2 approved a{12}, where the branch is, and whether it read all of it is not known$/, 'of what is not known')
    assert.equal(said(of({ ...w, cover: 'part' })), 'clear', 'of a part only')
    assert.equal(said(of({ ...w, ...('prs' in w ? { standings: red({ head: NEXT }) } : {}), tip: NEXT }, gone)), 'clear', 'over another commit it does not count')
  }
  const other = { what: notKnown('its journal calls the review approved, and its kept result does not say the same'), approval: undefined }
  assert.match(said(of(RED, other)), /^what review en_2 came to is not known: its journal calls the review approved, and its kept result does not say the same$/)
  held(of(RED, other), /not known/, 'its result says another thing')
})
