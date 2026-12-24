// A branch review's end, followed from its result to what the engine does next: the run's last line,
// what `wait` and the commands say, and what `continue` starts. The one thing held throughout: an
// approval whose evidence is not there is never said, continued or replayed as one.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { planOf, readPrior } from '../src/continue.ts'
import type { Plan, Prior } from '../src/continue.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { continueCommand, runCommand, seams } from '../src/main.ts'
import { runsDir } from '../src/paths.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeSeat } from '../src/seats/fake.ts'
import { endedSays } from '../src/wait.ts'
import { whatNow } from '../src/wave.ts'
import { fixture, limits, repo, sh, signedIn, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { ART, R1, finding, reviewOf } from './review-shape.ts'

const RESULT = path.join('runs', 'en_p', 'result.json')
const base: Prior = {
  runId: 'en_p', runDir: path.join('runs', 'en_p'), script: 'branch-review.js', scriptHash: null, cwd: 'repo', cap: 20, paid: 4, how: 'returned', next: 'nothing', outcome: null,
  args: { base: 'b'.repeat(40), head: R1, branch: 'lantern-signal' }, seatMap: null, launch: null, result: null, results: new Map(), failed: 0, root: 'branch-review',
}
const none = { questions: 0, escalated: 0, parked: 0 }
const UNWRITTEN = `the review reports that its artifact was not written: ${ART}`
const unwritten: Prior = { ...base, next: 'fresh-review', outcome: { what: 'stopped', problem: UNWRITTEN, ...none, head: R1, residual: 0, residualBlocking: 0 } }
const left: Prior = { ...base, next: 'adjudicate', outcome: { what: 'stopped', ...none, head: R1, residual: 3, residualBlocking: 2, strayArtifact: ART } }
const planned = (v: Plan | { refused: string }): Plan => {
  if ('refused' in v) throw new Error(v.refused)
  return v
}
const refusal = (v: Plan | { refused: string }): string => ('refused' in v ? v.refused : '')

// ---------- the args the next run is given ----------
test('going on from a review that wants a fresh one starts it with nothing replayed and no old answer', () => {
  const answers = [{ at: 'ruler', decisions: [{ item: 'F1', decision: 'stands', reason: 'as ruled' }] }]
  const got = planned(planOf('branch-review', { ...unwritten, args: { ...(base.args as object), answers } }, { answers: [], head: R1 }))
  assert.equal(got.replay, false)
  assert.equal(got.fresh, true)
  assert.deepEqual(got.args, base.args, 'a decision on F1 was on the last review\'s F1, and a fresh review numbers its own')
  assert.match(got.says.join('\n'), /fresh review.*nothing.*answered from/)
  // Known by what its reader said and not by where the script is: a copy outside an installed kit too.
  assert.equal(planned(planOf(null, unwritten, { answers: [], head: R1 })).replay, false)
  // The same when its result could not be read.
  assert.equal(planned(planOf('branch-review', { ...base, next: null, unread: true }, { answers: [], head: R1 })).replay, false)
  // The same after minors only, which the kit says is run again fresh.
  assert.equal(planned(planOf('branch-review', { ...unwritten, outcome: { what: 'stopped', stopPoint: 'minorsOnly' } }, { answers: [], head: R1 })).replay, false)
})

test('a fresh review is not started over a branch that moved since, nor by an answer', () => {
  // The kit reviews the head its args name, so the same args would review the old one again.
  assert.match(refusal(planOf('branch-review', unwritten, { answers: [], head: '2'.repeat(40) })), /HEAD is 222222222222.*args name 111111111111.*--args/)
  assert.match(refusal(planOf('branch-review', unwritten, { answers: ['approved'], head: R1 })), /wants a fresh review, which no answer stands in for/)
})

test('args given for a review that wants a fresh one, or is complete, replay nothing either', () => {
  for (const p of [unwritten, { ...base, outcome: { what: 'complete' } }]) {
    const got = planned(planOf('branch-review', p, { answers: [], args: { head: R1 }, head: R1 }))
    assert.deepEqual([got.args, got.replay, got.fresh], [{ head: R1 }, false, true])
  }
  assert.match(planned(planOf('branch-review', unwritten, { answers: [], args: { answers: [{ at: 'ruler' }] }, head: R1 })).says.join('\n'), /answers.*this review's own findings/)
  // A stop is still answered through the args, over what was replayed: the kit's own way.
  assert.equal(planned(planOf('branch-review', { ...base, next: 'answer', outcome: { what: 'stopped', stopPoint: 'ruler' } }, { answers: [], args: {}, head: R1 })).replay, true)
})

test('a review that left findings is adjudicated: the same args are refused, and so is an answer', () => {
  assert.match(refusal(planOf('branch-review', left, { answers: [], head: R1 })), /left 3 finding\(s\).*Rule on each.*result\.json/)
  assert.match(refusal(planOf('branch-review', left, { answers: ['fine as it is'], head: R1 })), /left 3 finding\(s\)/)
  // A call that failed in it is made again, and the script may get past it, as at any stop.
  assert.equal(planned(planOf('branch-review', { ...left, failed: 1 }, { answers: [], head: R1 })).replay, true)
  // Args at the same head may carry decisions on its findings; at another head it is a new review.
  assert.equal(planned(planOf('branch-review', left, { answers: [], args: { head: R1, answers: [] }, head: R1 })).replay, true)
  const next = planned(planOf('branch-review', left, { answers: [], args: { head: '2'.repeat(40) }, head: '2'.repeat(40) }))
  assert.deepEqual([next.replay, next.fresh], [false, true])
})

// ---------- what is said ----------
test('what a review came to is said: the reason, the counts, the stray file, and the way on', () => {
  const go = 'npm run engine -- continue en_p'
  assert.deepEqual(whatNow(unwritten), ['not approved: a fresh review is needed', `  why: ${UNWRITTEN}`, `to run it again fresh, with nothing answered from this run: ${go}`])
  assert.deepEqual(whatNow(left), [
    'not approved: 3 finding(s) left after the one fix pass, 2 of them critical or important',
    `  it reports a stray artifact, which stands for no approval and is to be deleted: ${ART}`,
    `rule on each: ${RESULT}`,
    `once the branch has a new head, review that one, named in the args: ${go} --args <file>`,
  ])
  // How many block is said only when it is known.
  assert.equal(whatNow({ ...left, outcome: { what: 'stopped', residual: 1 } })[0], 'not approved: 1 finding(s) left after the one fix pass')
  const minors = whatNow({ ...unwritten, outcome: { what: 'stopped', stopPoint: 'minorsOnly', residual: 2, residualBlocking: 0 } })
  assert.deepEqual(minors.slice(0, 2), ['not approved: a fresh review is needed', `  2 minor finding(s) to file, and no fix pass ran: ${RESULT}`])
  assert.deepEqual(whatNow({ ...base, outcome: { what: 'complete', head: R1, residual: 0 } }), ['complete: the review approves 111111111111, and no commit after it'])
  assert.deepEqual(whatNow({ ...base, outcome: { what: 'complete', head: R1, residual: 2 } }), ['complete: the review approves 111111111111, and no commit after it', `  2 minor finding(s) left, which stop nothing: ${RESULT}`])
  // A stop says a stray file too.
  assert.ok(whatNow({ ...base, next: 'answer', outcome: { what: 'stopped', stopPoint: 'ruler', strayArtifact: ART } }).some((l) => l.includes(`stray artifact, which stands for no approval and is to be deleted: ${ART}`)))
  assert.deepEqual(whatNow({ ...base, next: null, unread: true }), [`the review returned a result that cannot be read, so it is not an approval: ${RESULT}`, `to run it again fresh, with nothing answered from this run: ${go}`])
})

// ---------- a run that ended before this was read ----------
const T = '2026-12-18T12:00:00.000Z'
function ended(end: Record<string, unknown>, result?: unknown, script = 'C:/kit/branch-review.js'): { data: string; id: string } {
  const data = tmp('engine-review-data-')
  const id = 'en_old'
  const runDir = path.join(data, 'runs', id)
  fs.mkdirSync(runsDir(data), { recursive: true })
  fs.mkdirSync(runDir, { recursive: true })
  fs.writeFileSync(path.join(runsDir(data), `${id}.json`), JSON.stringify({ runId: id, runDir, repo: data, lock: null }))
  const lines = [{ type: 'run_start', runId: id, script, cwd: 'C:/repo', cap: 9, pid: 1 }, { type: 'preflight_ok' }, { type: 'run_end', how: 'returned', ...end }]
  fs.writeFileSync(path.join(runDir, JOURNAL_FILE), lines.map((l, i) => JSON.stringify({ seq: i + 1, t: T, ...l })).join('\n') + '\n')
  if (result !== undefined) fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(result))
  return { data, id }
}
const OLD_COMPLETE = { outcome: { what: 'complete', ...none, head: R1 }, next: 'nothing' }

test('a review an older engine called complete is read again from its kept result, which can tell', () => {
  const o = ended(OLD_COMPLETE, reviewOf({ verdict: 'approve', artifactPath: ART }))
  const p = readPrior(o.data, o.id) as Prior
  assert.deepEqual([p.next, p.outcome?.what, p.outcome?.problem], ['fresh-review', 'stopped', UNWRITTEN])
  const said = endedSays(o.data, o.id)
  assert.equal(said.code, 3, said.lines.join('\n'))
  const fixes = ended({}, reviewOf())
  assert.equal((readPrior(fixes.data, fixes.id) as Prior).next, 'adjudicate')
  const whole = ended(OLD_COMPLETE, reviewOf({ verdict: 'approve' }))
  assert.equal(endedSays(whole.data, whole.id).code, 0)
})

test('a review an older engine called complete whose result is gone stays as its journal has it: that journal cannot tell', () => {
  const o = ended(OLD_COMPLETE)
  const p = readPrior(o.data, o.id) as Prior
  assert.deepEqual([p.next, p.outcome], ['nothing', OLD_COMPLETE.outcome])
})

test('reading a kept result again only ever takes an approval away', () => {
  const whole = reviewOf({ verdict: 'approve' })
  const at = (o: { data: string; id: string }) => {
    const p = readPrior(o.data, o.id) as Prior
    return [p.next, p.outcome?.what, p.unread]
  }
  // Stopped or not read in its journal: an approval in the file beside it does not make it one.
  assert.deepEqual(at(ended({ outcome: unwritten.outcome, next: 'fresh-review' }, whole)), ['fresh-review', 'stopped', undefined])
  assert.deepEqual(at(ended({}, whole)), [null, undefined, true])
  // Complete in its journal, and the result there is no review's, or is not JSON.
  assert.deepEqual(at(ended(OLD_COMPLETE, { error: 'x' })), [null, undefined, true])
  const torn = ended(OLD_COMPLETE, whole)
  fs.writeFileSync(path.join(torn.data, 'runs', torn.id, 'result.json'), '{"verdict":"appr')
  assert.deepEqual(at(torn), [null, undefined, true])
  assert.equal(endedSays(torn.data, torn.id).code, 3)
})

test('a review whose result cannot be read is not said to have ended well', () => {
  const o = ended({}, { verdict: 'fixes' })
  const said = endedSays(o.data, o.id)
  assert.equal(said.code, 3)
  assert.match(said.lines.join('\n'), /cannot be read, so it is not an approval/)
  // A script no reader knows only returned, as before.
  const other = ended({}, { verdict: 'fixes' }, 'C:/other/pair-smoke.js')
  assert.equal(endedSays(other.data, other.id).code, 0)
})

// ---------- end to end: fake seats, a throwaway checkout, nothing paid for ----------
type Launched = { code: number; said: string; dir: string; id: string; lines: Line[] }
async function command(r: Repo, seat: FakeSeat, go: () => Promise<number>): Promise<Launched> {
  const said: string[] = []
  process.env.CENTIMANUS_DATA = r.data
  Object.assign(seams, { seats: { claude: seat }, cli: () => '/bin/claude', signIn: signedIn, codexLimits: () => limits(Date.now(), 10, 10), say: (l: string) => said.push(l), err: (l: string) => said.push(l) })
  const code = await go()
  const text = said.join('\n')
  const dir = /^run folder: (.*)$/m.exec(text)?.[1] ?? ''
  const journal = path.join(dir, JOURNAL_FILE)
  return { code, said: text, dir, id: /^run (en_\w+)$/m.exec(text)?.[1] ?? '', lines: dir && fs.existsSync(journal) ? readJournal(fs.readFileSync(journal, 'utf8')) : [] }
}
const reviews = (...results: Array<Record<string, unknown>>): FakeSeat => {
  let n = 0
  return fakeSeat('claude', () => ({ output: JSON.stringify(results[Math.min(n++, results.length - 1)]) }))
}
function start(r: Repo): string[] {
  const file = path.join(r.runDir, 'review-args.json')
  fs.writeFileSync(file, JSON.stringify({ base: r.head, head: r.head, branch: 'main' }))
  return [fixture('branch-review.js'), '--args', file, '--cwd', r.dir, '--cap', '5']
}

test('a review that reports its artifact unwritten ends its run at 3, and continue pays for a new review instead of replaying the old', async () => {
  const r = repo()
  const seat = reviews(reviewOf({ verdict: 'approve', artifactPath: ART }), reviewOf({ verdict: 'approve', artifactPath: ART, artifactWritten: true }))
  const first = await command(r, seat, () => runCommand(start(r)))
  assert.equal(first.code, 3, first.said)
  assert.match(first.said, /not approved: a fresh review is needed\n {2}why: the review reports that its artifact was not written/)
  const end = first.lines.find((l) => l.type === 'run_end')
  assert.deepEqual([end?.next, (end?.outcome as Record<string, unknown>).problem], ['fresh-review', UNWRITTEN])

  const second = await command(r, seat, () => continueCommand([first.id]))
  assert.equal(second.code, 0, second.said)
  assert.equal(second.lines.filter((l) => l.type === 'agent_replayed').length, 0)
  assert.equal(seat.calls.length, 2, 'the reviewer was asked again')
  assert.equal(second.lines[0]?.follows, first.id)
  assert.equal(second.lines.find((l) => l.type === 'run_end')?.next, 'nothing')
})

test('a fresh review is held to the head and the clean tree a first one is', async () => {
  const r = repo()
  const seat = reviews(reviewOf({ verdict: 'approve', artifactPath: ART, strayArtifact: ART }))
  const args = start(r)
  const first = await command(r, seat, () => runCommand(args))
  assert.equal(first.code, 3, first.said)
  // The stray file is still there: it is named, and nothing is paid for.
  fs.mkdirSync(path.join(r.dir, 'docs', 'reviews'), { recursive: true })
  fs.writeFileSync(path.join(r.dir, ART), 'a stray review\n')
  const dirty = await command(r, seat, () => continueCommand([first.id]))
  assert.equal(dirty.code, 1, dirty.said)
  assert.match(dirty.said, /not clean/)
  // Committed since: the args name a head that is not the branch's.
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'since')
  await assert.rejects(command(r, seat, () => continueCommand([first.id])), /HEAD is .*args name/)
  const again = await command(r, seat, () => continueCommand([first.id, '--args', args[2] as string]))
  assert.equal(again.code, 1, again.said)
  assert.match(again.said, /the args expect HEAD/)
  assert.equal(seat.calls.length, 1, 'no review was paid for')
})

test('an ordinary fixes, and a result that cannot be read, end their runs at 3; a whole approval ends at 0', async () => {
  const r = repo()
  const fixes = await command(r, reviews(reviewOf()), () => runCommand(start(r)))
  assert.equal(fixes.code, 3, fixes.said)
  assert.match(fixes.said, /not approved: 1 finding\(s\) left after the one fix pass, 1 of them critical or important/)
  await assert.rejects(command(r, reviews(reviewOf()), () => continueCommand([fixes.id])), /left 1 finding\(s\)/)
  const bare = await command(r, reviews({ verdict: 'fixes' }), () => runCommand(start(r)))
  assert.equal(bare.code, 3, bare.said)
  assert.equal('outcome' in (bare.lines.find((l) => l.type === 'run_end') ?? {}), false)
  const whole = await command(r, reviews(reviewOf({ verdict: 'approve' })), () => runCommand(start(r)))
  assert.equal(whole.code, 0, whole.said)
})
