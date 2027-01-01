// The runs of a folder, read from the engine's registrations, journals and results. Every fixture
// is cut from what scripts/probes/run-ends.mjs printed (output kept in sandbox/conductor-1a/run-ends.out,
// findings in scripts/probes/README.md): a registration is { lock, repo, runDir, runId }, a journal's
// run_start has { argsFile, cap, cwd, pid, runId, script, scriptHash, seatMap, seq, t, type } and its
// run_end { how, seq, t, type } or, from the kit's scripts, { how, next, outcome, seq, t, type }.
// What the probe did NOT find on this machine: a result.json of a stopped wave (every real run folder
// of the machine was removed with its worktree). Its `stop.questions` is from engine/src/continue.ts
// (whatNow) and engine/src/reader.ts, which read the kit's scripts; it is not from a captured folder.
// Real processes are never asked: liveness is a stand-in. Proofs for the conductor area of
// scripts/ci/sensitive.json once task 4 wires it.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { tmp } from '../../records/test/helpers.ts'
import type { Known } from '../src/known.ts'
import { runsFor, sameFolder } from '../src/runs.ts'
import type { Run } from '../src/runs.ts'

const T = '2026-12-14T15:00:00.000Z'
const NEVER = (pid: number): boolean => assert.fail(`liveness was asked of ${pid}`)

type Line = Record<string, unknown>
const start = (runId: string, extra: Line = {}): Line => ({ type: 'run_start', runId, script: 'sdd-wave.js', scriptHash: '08948e285bab7021', cwd: 'C:/work/run', argsFile: null, seatMap: {}, cap: 50, pid: 4242, ...extra })
const end = (how: string, extra: Line = {}): Line => ({ type: 'run_end', how, ...extra })
const complete = end('returned', { outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0, head: '6b1f53303a732ccc8c6aae6640399827c15250e3' }, next: 'nothing' })
const stopped = end('returned', { outcome: { what: 'stopped', stopPoint: 'reviewer', questions: 2, escalated: 0, parked: 0 }, next: 'answer' })

// A data folder with its registrations, and run folders under it.
function world() {
  const root = tmp('conductor-runs')
  const data = path.join(root, 'data')
  fs.mkdirSync(path.join(data, 'engine-runs'), { recursive: true })
  const repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  return {
    root,
    data,
    repo,
    // A run id made `n` seconds after a fixed time, so ids sort by when they were made.
    id: (n: number, tail = 'a1b2c3d4') => `en_${(Date.parse(T) + n * 1000).toString(36)}${tail}`,
    register(runId: string, over: Line = {}, folder = path.join(root, 'runs', runId)): string {
      fs.writeFileSync(path.join(data, 'engine-runs', `${runId}.json`), JSON.stringify({ runId, runDir: folder, repo, lock: path.join(data, 'engine-locks', 'x.json'), ...over }, null, 2))
      return folder
    },
    journal(folder: string, lines: Line[], torn = ''): void {
      fs.mkdirSync(folder, { recursive: true })
      fs.writeFileSync(path.join(folder, 'journal.jsonl'), lines.map((l, i) => JSON.stringify({ seq: i + 1, t: T, ...l })).join('\n') + '\n' + torn)
    },
    result(folder: string, v: unknown): void {
      fs.writeFileSync(path.join(folder, 'result.json'), JSON.stringify(v, null, 2))
    },
  }
}

const runsOf = (r: Known<Run[]>): Run[] => (r.known ? r.value : assert.fail(`not known: ${r.why}`))
const first = (r: Known<Run[]>): Run => runsOf(r)[0] as Run
const ok = <T>(k: Known<T>): T => (k.known ? k.value : assert.fail(`not known: ${k.why}`))
const why = (k: Known<unknown>): string => (k.known ? assert.fail(`known: ${JSON.stringify(k.value)}`) : k.why)

test('a data folder that is not there is not known; one with no engine-runs folder has no runs', () => {
  const w = world()
  assert.match(why(runsFor(w.repo, { data: path.join(w.root, 'nowhere'), isAlive: NEVER })), /data folder .* is not there/)
  fs.rmSync(path.join(w.data, 'engine-runs'), { recursive: true })
  assert.deepEqual(ok(runsFor(w.repo, { data: w.data, isAlive: NEVER })), [])
})

test('only the runs registered for the folder are listed, newest first by the time in the id', () => {
  const w = world()
  const [a, b, c, other] = [w.id(10), w.id(30), w.id(20), w.id(40)] as [string, string, string, string]
  for (const id of [a, b, c]) w.journal(w.register(id), [start(id), complete])
  w.journal(w.register(other, { repo: path.join(w.root, 'elsewhere') }), [start(other), complete])
  assert.deepEqual(runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })).map((r) => r.runId), [b, c, a])
})

test('ids made in the same second go by the rest of the id, newest first', () => {
  const w = world()
  const [a, b] = [w.id(5, 'aaaaaaaa'), w.id(5, 'bbbbbbbb')] as [string, string]
  for (const id of [a, b]) w.journal(w.register(id), [start(id), complete])
  assert.deepEqual(runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })).map((r) => r.runId), [b, a])
})

test('a folder is the same folder however it is spelled: case, slashes, a trailing slash', () => {
  const w = world()
  const id = w.id(1)
  w.journal(w.register(id), [start(id), complete])
  const spelled = w.repo.replace(/\\/g, '/').toUpperCase() + '/'
  assert.equal(sameFolder(spelled), sameFolder(w.repo))
  assert.deepEqual(runsOf(runsFor(spelled, { data: w.data, isAlive: NEVER })).map((r) => r.runId), [id])
})

test('a run that came out complete: ended, how, what, no asks, no owner (liveness is not asked)', () => {
  const w = world()
  const id = w.id(1)
  w.journal(w.register(id), [start(id), complete])
  assert.deepEqual(runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })), [
    { runId: id, ended: { known: true, value: true }, how: { known: true, value: 'returned' }, what: { known: true, value: 'complete' }, asks: { known: true, value: [] }, ownerAlive: { known: true, value: false }, next: { known: true, value: 'nothing' }, stopPoint: { known: true, value: null }, isWave: true },
  ])
})

test('a run that has not ended is ended false, and its owner is asked of by the pid its start names', () => {
  const w = world()
  const id = w.id(1)
  w.journal(w.register(id), [start(id), { type: 'preflight_ok' }])
  const asked: number[] = []
  const alive = (v: boolean) => (pid: number) => (asked.push(pid), v)
  const live = first(runsFor(w.repo, { data: w.data, isAlive: alive(true) }))
  assert.deepEqual([ok(live.ended), ok(live.how), ok(live.what), ok(live.asks), ok(live.ownerAlive)], [false, null, null, [], true])
  const dead = first(runsFor(w.repo, { data: w.data, isAlive: alive(false) }))
  assert.deepEqual([ok(dead.ended), ok(dead.ownerAlive)], [false, false], 'it died: not ended, and nobody owns it')
  assert.deepEqual(asked, [4242, 4242])
})

test('a stopped run asks what its result.json says it asks, from the stop of a wave or the top of a task', () => {
  const w = world()
  const [a, b] = [w.id(1), w.id(2)] as [string, string]
  const fa = w.register(a)
  w.journal(fa, [start(a), stopped])
  w.result(fa, { status: 'stopped', stop: { task: 2, stopPoint: 'reviewer', questions: ['keep the old name?', 'drop the flag?', 7] } })
  const fb = w.register(b)
  w.journal(fb, [start(b), stopped])
  w.result(fb, { status: 'stopped', questions: ['one question'] })
  const [rb, ra] = runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })) as [Run, Run]
  assert.deepEqual(ok(ra.asks), ['keep the old name?', 'drop the flag?'], 'a non-string is not a question')
  assert.deepEqual(ok(rb.asks), ['one question'])
  assert.equal(ok(ra.what), 'stopped')
})

test('a parked run asks too; a stopped run whose result.json is not there is not known to ask nothing', () => {
  const w = world()
  const [a, b] = [w.id(1), w.id(2)] as [string, string]
  const fa = w.register(a)
  w.journal(fa, [start(a), end('returned', { outcome: { what: 'parked', questions: 0, escalated: 0, parked: 1 }, next: 'new-wave' })])
  w.result(fa, { status: 'parked', stop: { task: 3, parked: ['item'], questions: ['rule on the item'] } })
  w.journal(w.register(b), [start(b), stopped])
  const [rb, ra] = runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })) as [Run, Run]
  assert.deepEqual(ok(ra.asks), ['rule on the item'])
  assert.match(why(rb.asks), /result\.json could not be read: it is not there/)
  assert.equal(ok(rb.ended), true, 'the rest of that run is still known')
  assert.equal(ok(rb.what), 'stopped')
})

test('a result.json that is not an object or not JSON leaves what a stopped run asks not known', () => {
  const w = world()
  const [a, b] = [w.id(1), w.id(2)] as [string, string]
  for (const [id, body] of [[a, '["builder done"]'], [b, '{not json']] as const) {
    const f = w.register(id)
    w.journal(f, [start(id), stopped])
    fs.writeFileSync(path.join(f, 'result.json'), body)
  }
  const [rb, ra] = runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })) as [Run, Run]
  assert.match(why(ra.asks), /not an object/)
  assert.match(why(rb.asks), /could not be read/)
})

test('a run that ended capped, interrupted or at precondition has its how, no what, no asks', () => {
  const w = world()
  const hows = ['capped', 'interrupted', 'precondition']
  hows.forEach((how, i) => {
    const id = w.id(i + 1)
    w.journal(w.register(id), [start(id), end(how)])
  })
  const got = runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })).reverse()
  assert.deepEqual(got.map((r) => ok(r.how)), hows)
  assert.deepEqual(got.map((r) => ok(r.what)), [null, null, null])
  assert.deepEqual(got.map((r) => ok(r.asks)), [[], [], []])
})

test('a last line that names no way it ended leaves how not known and the rest known', () => {
  const w = world()
  const id = w.id(1)
  w.journal(w.register(id), [start(id), { type: 'run_end', ok: true, wallMs: 11562 }])
  const r = first(runsFor(w.repo, { data: w.data, isAlive: NEVER }))
  assert.match(why(r.how), /names no way/)
  assert.equal(ok(r.ended), true)
})

test('a run folder that is gone with its lock still there is listed, everything that needs the folder not known', () => {
  const w = world()
  const id = w.id(1)
  const lock = path.join(w.data, 'engine-locks', 'x.json')
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, JSON.stringify({ runId: id, pid: 1 }))
  w.register(id)
  const r = first(runsFor(w.repo, { data: w.data, isAlive: () => true }))
  assert.equal(r.runId, id)
  for (const f of [r.ended, r.how, r.what, r.asks, r.next, r.stopPoint]) assert.match(why(f), /run folder is gone/)
})

test('a run folder that is gone with its lock gone too cannot be running: it is not listed', () => {
  const w = world()
  const [gone, kept, noLock] = [w.id(1), w.id(2), w.id(3)] as [string, string, string]
  w.register(gone)
  w.journal(w.register(kept), [start(kept), complete])
  w.register(noLock, { lock: undefined })
  assert.deepEqual(runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })).map((r) => r.runId), [kept])
})

// The copy is the engine's keepRun (engine/src/keep.ts): the run folder's files under
// <data>/engine-runs/<run id>/, made when the run ends, its registration left naming the run folder.
test('a run whose folder was removed after it ended is read from the copy kept in the data folder (#120)', () => {
  const w = world()
  const id = w.id(1)
  const gone = w.register(id)
  const kept = path.join(w.data, 'engine-runs', id)
  w.journal(kept, [start(id), stopped])
  w.result(kept, { status: 'stopped', stop: { questions: ['which?'] } })
  const r = first(runsFor(w.repo, { data: w.data, isAlive: NEVER }))
  assert.equal(fs.existsSync(gone), false)
  assert.equal(r.runId, id, 'listed, though its folder and its lock are gone')
  assert.equal(ok(r.ended), true)
  assert.equal(ok(r.how), 'returned')
  assert.equal(ok(r.what), 'stopped')
  assert.deepEqual(ok(r.asks), ['which?'])
  assert.equal(ok(r.next), 'answer')
  // The original wins while it is there.
  w.journal(gone, [start(id), complete])
  assert.equal(ok(first(runsFor(w.repo, { data: w.data, isAlive: NEVER })).what), 'complete')
  // A folder in engine-runs is not a registration.
  assert.equal(runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })).length, 1)
})

test('the next and the stop point of a run are read from its last line', () => {
  const w = world()
  const [a, b] = [w.id(1), w.id(2)] as [string, string]
  w.journal(w.register(a), [start(a), stopped])
  w.journal(w.register(b), [start(b), end('capped')])
  const [rb, ra] = runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })) as [Run, Run]
  assert.deepEqual([ok(ra.next), ok(ra.stopPoint)], ['answer', 'reviewer'])
  assert.deepEqual([ok(rb.next), ok(rb.stopPoint)], [null, null])
})

test('a folder without its journal is not known to have ended, and says the journal is what is missing', () => {
  const w = world()
  fs.mkdirSync(w.register(w.id(1)), { recursive: true })
  assert.match(why(first(runsFor(w.repo, { data: w.data, isAlive: NEVER })).ended), /journal is not in its run folder/)
})

test('with its journal gone, a lock that is there still says whether the owner lives', () => {
  const w = world()
  const id = w.id(1)
  const lock = path.join(w.data, 'engine-locks', 'x.json')
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  fs.writeFileSync(lock, JSON.stringify({ runId: id, repo: w.repo, runDir: 'x', pid: 777, startedAt: T, touchedAt: T }))
  w.register(id)
  const r = first(runsFor(w.repo, { data: w.data, isAlive: (pid) => pid === 777 }))
  assert.equal(ok(r.ownerAlive), true)
  assert.match(why(r.ended), /gone/)
  // A lock that is another run's says nothing of this one.
  fs.writeFileSync(lock, JSON.stringify({ runId: 'en_other', pid: 777, touchedAt: T }))
  assert.match(why(first(runsFor(w.repo, { data: w.data, isAlive: NEVER })).ownerAlive), /gone/)
})

test('a run that has not ended and kept no pid has an owner that is not known', () => {
  const w = world()
  const id = w.id(1)
  const { pid: _pid, ...bare } = start(id)
  w.journal(w.register(id), [bare])
  const r = first(runsFor(w.repo, { data: w.data, isAlive: NEVER }))
  assert.equal(ok(r.ended), false)
  assert.match(why(r.ownerAlive), /no pid/)
})

test('a wave whose launch was to have its branch reviewed keeps the command; any other run has none', () => {
  const w = world()
  const [a, b, c] = [w.id(10), w.id(20), w.id(30)] as [string, string, string]
  w.journal(w.register(a), [start(a, { launch: { goesOn: true, review: 'engine -- review X' } }), complete])
  w.journal(w.register(b), [start(b, { launch: { goesOn: true } }), complete])
  w.journal(w.register(c), [start(c), complete])
  assert.deepEqual(runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })).map((r) => r.toReview), [undefined, undefined, 'engine -- review X'])
})

test("another launch's journal in the folder is not this run's: nothing of it is known", () => {
  const w = world()
  w.journal(w.register(w.id(1)), [start(w.id(99)), complete])
  assert.match(why(first(runsFor(w.repo, { data: w.data, isAlive: NEVER })).ended), /another launch wrote there/)
})

test('a journal with a gap or a damaged line and no end is not known to have none; with an end it is read', () => {
  const w = world()
  const [a, b, c] = [w.id(1), w.id(2), w.id(3)] as [string, string, string]
  // a: line 3 is missing and there is no end.
  const fa = w.register(a)
  fs.mkdirSync(fa, { recursive: true })
  fs.writeFileSync(path.join(fa, 'journal.jsonl'), [{ seq: 1, ...start(a) }, { seq: 2, type: 'log' }, { seq: 4, type: 'log' }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  // b: the last line was cut short.
  w.journal(w.register(b), [start(b)], '{"seq":2,"type":"run_en')
  // c: the same cut line, but the end is there.
  w.journal(w.register(c), [start(c), complete], '{"seq":3,"type":"lo')
  const [rc, rb, ra] = runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })) as [Run, Run, Run]
  assert.match(why(ra.ended), /incomplete/)
  assert.match(why(rb.ended), /incomplete/)
  assert.equal(ok(rc.ended), true)
})

test('a registration that names no run folder is listed, everything of it not known', () => {
  const w = world()
  w.register(w.id(1), { runDir: undefined })
  assert.match(why(first(runsFor(w.repo, { data: w.data, isAlive: NEVER })).ended), /no run folder/)
})

test('a registration that cannot be read makes the whole list not known, whichever folder it is for', () => {
  const w = world()
  const id = w.id(1)
  w.journal(w.register(id), [start(id), complete])
  fs.writeFileSync(path.join(w.data, 'engine-runs', 'en_zzzzzzzz00000000.json'), '{"runId": ')
  assert.match(why(runsFor(w.repo, { data: w.data, isAlive: NEVER })), /en_zzzzzzzz00000000\.json could not be read/)
  fs.writeFileSync(path.join(w.data, 'engine-runs', 'en_zzzzzzzz00000000.json'), '["not", "a", "registration"]')
  assert.match(why(runsFor(w.repo, { data: w.data, isAlive: NEVER })), /not \{ runId, repo/)
})

test('a half-written registration (its .tmp file) is not a registration', () => {
  const w = world()
  fs.writeFileSync(path.join(w.data, 'engine-runs', 'en_x.json.tmp'), '{"runId": ')
  assert.deepEqual(ok(runsFor(w.repo, { data: w.data, isAlive: NEVER })), [])
})

test('reading writes nothing: the data and run folders are the same after as before', () => {
  const w = world()
  const id = w.id(1)
  w.journal(w.register(id), [start(id), complete])
  const snapshot = (): string[] => fs.readdirSync(w.root, { recursive: true }).map(String).sort().map((p) => `${p} ${fs.statSync(path.join(w.root, p)).mtimeMs}`)
  const before = snapshot()
  runsFor(w.repo, { data: w.data, isAlive: NEVER })
  assert.deepEqual(snapshot(), before)
})

test('a .json file that is not named like a run id is not a registration, even when it cannot be read; a run-id-named one that cannot be read still makes the list not known', () => {
  const w = world()
  const id = w.id(1)
  w.journal(w.register(id), [start(id), complete])
  for (const n of ['notes.json', 'en_x.json', 'en_zzzzzzzz0000000g.json']) fs.writeFileSync(path.join(w.data, 'engine-runs', n), '{"broken": ')
  assert.deepEqual(runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })).map((r) => r.runId), [id])
  fs.writeFileSync(path.join(w.data, 'engine-runs', 'en_zzzzzzzz00000000.json'), '{"broken": ')
  assert.match(why(runsFor(w.repo, { data: w.data, isAlive: NEVER })), /could not be read/)
})

// A brief's result.json is its seat's text, a JSON string (engine/src/runtime.ts keeps the script's
// return as JSON): what a stopped brief asks, or what it left (#110), is its outcome's problem.
test('a stopped brief asks what its outcome says: the question it stopped on, or what it left', () => {
  const w = world()
  const [a, b] = [w.id(1), w.id(2)] as [string, string]
  const cases: Array<[string, string, string]> = [[a, 'STOP', 'Recut the map?'], [b, 'LEFT', 'the small towns']]
  for (const [id, at, problem] of cases) {
    const f = w.register(id)
    w.journal(f, [start(id, { script: 'brief.js' }), end('returned', { outcome: { what: 'stopped', stopPoint: at, problem, questions: 0, escalated: 0, parked: 0 }, next: 'answer' })])
    w.result(f, `Did some of it.\n\n${at}: ${problem}`)
  }
  const [rb, ra] = runsOf(runsFor(w.repo, { data: w.data, isAlive: NEVER })) as [Run, Run]
  assert.deepEqual(ok(ra.asks), ['Recut the map?'])
  assert.deepEqual(ok(rb.asks), ['the small towns'])
  assert.equal(ok(rb.stopPoint), 'LEFT')
})

// ---------- a branch review ----------
//
// The outcomes are what engine/src/reader.ts (review, reviewEnd) writes, from what the kit's
// branch-review.js returns; args.json is the run's kept args (engine/src/preflight.ts KEPT_ARGS) and
// fixCommits the result's own. Made up: no such run folder was captured.
const [R1, R2] = ['1'.repeat(40), '2'.repeat(40)] as [string, string]
const none = { questions: 0, escalated: 0, parked: 0 }
const UNWRITTEN = 'the review reports that its artifact was not written: docs/reviews/lantern-signal.md'
type Ended = { outcome?: Line; next?: string; args?: unknown; result?: unknown; script?: string; trail?: string }
function reviewed(o: Ended): Run {
  const w = world()
  const id = w.id(1)
  const f = w.register(id)
  w.journal(f, [start(id, { script: o.script ?? 'branch-review.js' }), ...(o.trail ? [{ type: 'workflow_start', trail: o.trail }] : []), end('returned', { ...(o.outcome ? { outcome: o.outcome } : {}), ...(o.next ? { next: o.next } : {}) })])
  if (o.args !== undefined) fs.writeFileSync(path.join(f, 'args.json'), JSON.stringify(o.args))
  if (o.result !== undefined) w.result(f, o.result)
  return first(runsFor(w.repo, { data: w.data, isAlive: NEVER }))
}

test('why a review is not approved is a reason and not a question it asks', () => {
  const fresh = reviewed({ outcome: { what: 'stopped', problem: UNWRITTEN, ...none, head: R1, residual: 0, residualBlocking: 0 }, next: 'fresh-review', args: { head: R1 }, result: { fixCommits: [] } })
  assert.deepEqual(fresh.asks, { known: true, value: [] })
  assert.deepEqual(fresh.review, { why: UNWRITTEN, args: 'same', head: null })
  const left = reviewed({ outcome: { what: 'stopped', ...none, head: R2, residual: 3, residualBlocking: 2, strayArtifact: 'docs/r.md' }, next: 'adjudicate', args: { head: R1 }, result: { questions: [] } })
  assert.deepEqual(left.asks, { known: true, value: [] })
  assert.equal(left.review?.why, '3 finding(s) left, 2 of them critical or important; it reports a stray artifact: docs/r.md')
  assert.equal(reviewed({ outcome: { what: 'stopped', stopPoint: 'minorsOnly', ...none, head: R1, residual: 1 }, next: 'fresh-review' }).review?.why, 'only minor findings, and no fix pass ran')
  // A stop that is answered asks as before, and has no such reason.
  const ruler = reviewed({ outcome: { what: 'stopped', stopPoint: 'fixer', ...none, questions: 1 }, next: 'answer', result: { questions: ['which?'] } })
  assert.deepEqual([ruler.asks, ruler.review], [{ known: true, value: ['which?'] }, undefined])
})

test('which args a review goes on with: the same at the head they name, new ones past it, either when it cannot be told', () => {
  const way = (outcome: Line, o: Ended = {}): unknown[] => {
    const r = reviewed({ outcome: { what: 'stopped', problem: 'p', ...none, ...outcome }, next: 'fresh-review', args: { head: R1 }, result: {}, ...o }).review
    return [r?.args, r?.head]
  }
  assert.deepEqual(way({ head: R1 }), ['same', null])
  assert.deepEqual(way({ head: R1 }, { args: { head: R1.slice(0, 9) } }), ['same', null])
  assert.deepEqual(way({ head: R2 }), ['new', R2], 'its fix pass left a commit')
  assert.deepEqual(way({ head: R1, checkedOut: R2 }), ['new', R2], 'another commit was checked out as it ended')
  assert.deepEqual(way({}, { result: { fixCommits: [{ sha: R2 }] } }), ['new', R2])
  assert.deepEqual(way({ head: R1 }, { args: undefined }), ['new', R1], 'with no args kept the engine takes only new ones')
  assert.deepEqual(way({}), ['same', null], 'a result that shows no commit')
  assert.deepEqual(way({}, { result: undefined }), ['either', null])
  assert.deepEqual(way({}, { args: undefined }), ['new', null], 'no args kept, and nothing else to tell by')
  assert.deepEqual(way({ head: 'ab'.repeat(20) }, { args: { head: 'AB'.repeat(20) } }), ['same', null], 'a head is the same in capitals')
})

test('a run of a wave is marked as one, by the name that the run wrote, also while it has no end; no other run is', () => {
  assert.equal(reviewed({ script: 'sdd-wave.js' }).isWave, true)
  assert.equal(reviewed({ script: 'mine.js', trail: 'sdd-wave' }).isWave, true)
  for (const script of ['brief.js', 'branch-review.js', 'sdd-task.js']) assert.ok(!('isWave' in reviewed({ script })))
  const w = world()
  w.journal(w.register(w.id(1)), [start(w.id(1), { script: 'sdd-wave.js' })])
  assert.equal(first(runsFor(w.repo, { data: w.data, isAlive: () => false })).isWave, true)
})

test('a branch review is marked as one however it ended, or while it has not; no other run is', () => {
  for (const o of [{ outcome: { what: 'complete', ...none, residual: 0 }, next: 'nothing' }, { outcome: { what: 'complete', ...none }, next: 'nothing' }, { outcome: { what: 'stopped', stopPoint: 'fixer', ...none, questions: 1 }, next: 'answer', result: { questions: ['which?'] } }, {}]) {
    assert.equal(reviewed(o).isReview, true, JSON.stringify(o))
    assert.ok(!('isReview' in reviewed({ ...o, script: 'sdd-wave.js' })))
  }
  assert.equal(reviewed({ script: 'mine.js', trail: 'branch-review' }).isReview, true, 'by the name the run wrote')
  for (const last of [[end('capped')], []]) {
    const w = world()
    const id = w.id(1)
    w.journal(w.register(id), [start(id, { script: 'branch-review.js' }), ...last])
    assert.equal(first(runsFor(w.repo, { data: w.data, isAlive: () => false })).isReview, true)
  }
})

// An engine before 12-23-26 called an approval complete with its artifact reported unwritten. One since
// writes `residual` on every review it calls complete.
test('a review an older engine called complete is not known to be; one with its residual counted is', () => {
  const old = { what: 'complete', ...none, head: R1 }
  assert.match(why(reviewed({ outcome: old, next: 'nothing' }).what), /engine that could not tell an approval whose artifact was not written/)
  // By the script's own name, as the run wrote it.
  assert.match(why(reviewed({ outcome: old, next: 'nothing', script: 'mine.js', trail: 'branch-review' }).what), /could not tell/)
  assert.equal(ok(reviewed({ outcome: { ...old, residual: 0, residualBlocking: 0 }, next: 'nothing' }).what), 'complete')
  assert.equal(ok(reviewed({ outcome: old, next: 'nothing', script: 'sdd-wave.js' }).what), 'complete', 'a wave has no residual and needs none')
})

test('the commits a review had: the one it was given, the one its result is of, and the one it ended at; no other run has any', () => {
  const R3 = '3'.repeat(40)
  const given = (over: object, args?: unknown, ...more: Line[]): unknown => {
    const w = world()
    const id = w.id(1)
    const f = w.register(id)
    w.journal(f, [start(id, { script: 'branch-review.js' }), ...more, end('returned', { outcome: { what: 'stopped', ...none, ...over }, next: 'adjudicate' })])
    if (args !== undefined) fs.writeFileSync(path.join(f, 'args.json'), JSON.stringify(args))
    return first(runsFor(w.repo, { data: w.data, isAlive: NEVER })).commits
  }
  assert.deepEqual(given({ head: R2, checkedOut: R3 }, { head: R1.slice(0, 9).toUpperCase() }), { head: R2, all: [R1.slice(0, 9), R2, R3] })
  assert.deepEqual(given({}, { head: R1 }, { type: 'files_added', from: R1, to: R3, files: [] }), { head: null, all: [R1, R3] }, 'where it was as it ended')
  assert.deepEqual(given({}), { head: null, all: [] })
  assert.ok(!('commits' in reviewed({ outcome: { what: 'complete', ...none, head: R1 }, next: 'nothing', script: 'sdd-wave.js' })))
})
