// A branch review's end, followed from its result to what the engine does next: the run's last line,
// what `wait` and the commands say, and what `continue` starts. The one thing held throughout: an
// approval whose evidence is not there is never said, continued or replayed as one. The args the next run
// is given are in continue.test.ts, and the words in wave.test.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { readPrior } from '../src/continue.ts'
import type { Prior } from '../src/continue.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { continueCommand, runCommand, seams } from '../src/main.ts'
import { runsDir } from '../src/paths.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeSeat } from '../src/seats/fake.ts'
import { endedSays } from '../src/wait.ts'
import { fixture, limits, repo, sh, signedIn, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { ART, R1, UNWRITTEN, reviewOf, unwritten } from './review-shape.ts'

const none = { questions: 0, escalated: 0, parked: 0 }

// ---------- a run that ended before this was read ----------
const T = '2026-12-18T12:00:00.000Z'
function ended(end: Record<string, unknown>, result?: unknown, script = 'C:/kit/branch-review.js', name?: string): { data: string; id: string } {
  const data = tmp('engine-review-data-')
  const id = 'en_old'
  const runDir = path.join(data, 'runs', id)
  fs.mkdirSync(runsDir(data), { recursive: true })
  fs.mkdirSync(runDir, { recursive: true })
  fs.writeFileSync(path.join(runsDir(data), `${id}.json`), JSON.stringify({ runId: id, runDir, repo: data, lock: null }))
  const lines = [{ type: 'run_start', runId: id, script, cwd: 'C:/repo', cap: 9, pid: 1 }, { type: 'preflight_ok' }, ...(name ? [{ type: 'workflow_start', trail: name, script }] : []), { type: 'run_end', how: 'returned', ...end }]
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

test('an approval kept beside the journal of another commit is no approval of either', () => {
  const R2 = '2'.repeat(40)
  const complete = (head?: string) => ({ outcome: { what: 'complete', ...none, ...(head === undefined ? {} : { head }), residual: 0, residualBlocking: 0 }, next: 'nothing' })
  const cross = ended(complete(R1), reviewOf({ verdict: 'approve', reviewedSha: R2 }))
  const p = readPrior(cross.data, cross.id) as Prior
  assert.deepEqual([p.next, p.outcome?.what, p.outcome?.head], ['fresh-review', 'stopped', R1])
  const said = endedSays(cross.data, cross.id)
  assert.equal(said.code, 3, said.lines.join('\n'))
  assert.ok(said.lines.includes("  why: the run's journal says the review approved 111111111111, and its kept result says 222222222222: neither is taken as approved"), said.lines.join('\n'))
  // A journal that names no whole commit vouches for none.
  for (const head of [undefined, R1.slice(0, 12)]) {
    const o = ended(complete(head), reviewOf({ verdict: 'approve' }))
    assert.equal(endedSays(o.data, o.id).code, 3, String(head))
  }
  // The same commit in capitals is the same commit.
  const A = 'a'.repeat(40)
  const same = ended(complete(A.toUpperCase()), reviewOf({ verdict: 'approve', reviewedSha: A }))
  assert.equal(endedSays(same.data, same.id).code, 0)
})

test('a review whose result cannot be read is not said to have ended well', () => {
  const o = ended({}, { verdict: 'fixes' })
  const said = endedSays(o.data, o.id)
  assert.equal(said.code, 3)
  assert.match(said.lines.join('\n'), /cannot be read, so it is not an approval/)
  // The reader is chosen by the script's own name, as the run wrote it, and not by its file's.
  const renamed = ended({}, { verdict: 'fixes' }, 'C:/other/my-review.js', 'branch-review')
  assert.equal(endedSays(renamed.data, renamed.id).code, 3)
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
  const seat = reviews(reviewOf({ verdict: 'approve', artifactPath: ART }), reviewOf({ verdict: 'approve', artifactPath: ART, artifactWritten: true, reviewedSha: r.head }))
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
  // The inbox reads the journal alone, so the run's end says it there too.
  const end = bare.lines.find((l) => l.type === 'run_end')
  assert.deepEqual([end?.next, (end?.outcome as Record<string, unknown> | undefined)?.problem], ['fresh-review', 'the review returned a result that cannot be read, so it is not an approval'])
  const whole = await command(r, reviews(reviewOf({ verdict: 'approve', reviewedSha: r.head })), () => runCommand(start(r)))
  assert.equal(whole.code, 0, whole.said)
})

// ---------- an approval is of one commit ----------
const approves = (r: Repo, more: () => void = () => {}): FakeSeat => fakeSeat('claude', () => {
  more()
  return { output: JSON.stringify(reviewOf({ verdict: 'approve', reviewedSha: r.head })) }
})
const commit = (r: Repo, name: string): string => {
  fs.writeFileSync(path.join(r.dir, name), 'x\n')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', name)
  return sh(r.dir, 'rev-parse', 'HEAD')
}

test('an approval of another commit than the one checked out as the run ends is not complete, and says both', async () => {
  const r = repo()
  const got = await command(r, approves(r, () => void commit(r, 'meanwhile.txt')), () => runCommand(start(r)))
  const now = sh(r.dir, 'rev-parse', 'HEAD')
  assert.equal(got.code, 3, got.said)
  const end = got.lines.find((l) => l.type === 'run_end')
  const outcome = end?.outcome as Record<string, unknown>
  assert.deepEqual([outcome.what, end?.next, outcome.checkedOut], ['stopped', 'fresh-review', now])
  assert.equal(outcome.problem, `the review approves ${r.head.slice(0, 12)}, and ${now.slice(0, 12)} was checked out when the run ended`)
  assert.equal(endedSays(r.data, got.id).code, 3)
  assert.match(got.said, new RegExp(`to run it fresh on ${now.slice(0, 12)}, write the args with that head: .* --args <file>`))
})

test('an approval is not complete when the commit checked out as the run ends cannot be read', async () => {
  const r = repo()
  const file = path.join(r.dir, '.git', 'HEAD')
  const was = fs.readFileSync(file, 'utf8')
  const got = await command(r, approves(r, () => fs.writeFileSync(file, 'ref: refs/heads/none\n')), () => runCommand(start(r)))
  fs.writeFileSync(file, was)
  assert.equal(got.code, 3, got.said)
  assert.match(got.said, /the review approves \w{12}, and the commit checked out when the run ended could not be read/)
})

// The path a review found: the ruler's call fails, the fixer commits, the re-review leaves the finding.
// Going on answered the first review from the journal and approved the commit from before the fix.
test('a review that left a finding after its fix commit cannot be brought to approve the commit before it', async () => {
  const r = repo()
  let round = 1
  const seat = fakeSeat('claude', (req) => {
    if (req.label === 'ruler') return round === 1 ? { fail: 'the vendor hung up' } : { output: 'stands' }
    if (req.label === 'fixer') return { output: commit(r, 'fix.txt') }
    if (req.label === 're-reviewer') return { output: round === 1 ? 'fixes' : 'approve' }
    return { output: 'found F1' }
  })
  const args = start(r)
  args[0] = fixture('review-fixes.js')
  const first = await command(r, seat, () => runCommand(args))
  assert.equal(first.lines.find((l) => l.type === 'run_end')?.next, 'adjudicate', first.said)
  // With every finding ruled in the args, at the same head: it is replayed, approves, and is not complete.
  round = 2
  const ruled = path.join(r.runDir, 'ruled.json')
  fs.writeFileSync(ruled, JSON.stringify({ base: r.head, head: r.head, branch: 'main', answers: [{ at: 'ruler', decisions: [{ item: 'F1', decision: 'stands' }] }] }))
  const second = await command(r, seat, () => continueCommand([first.id, '--args', ruled]))
  assert.ok(second.lines.some((l) => l.type === 'agent_replayed'), second.said)
  assert.equal(JSON.parse(fs.readFileSync(path.join(second.dir, 'result.json'), 'utf8')).verdict, 'approve')
  assert.equal(second.code, 3, second.said)
  assert.equal(second.lines.find((l) => l.type === 'run_end')?.next, 'fresh-review')
  assert.equal(endedSays(r.data, second.id).code, 3)
  // Bare, though a call failed in the first run: refused, and not offered.
  const paid = seat.calls.length
  assert.doesNotMatch(first.said, /failed in it; going on/)
  await assert.rejects(command(r, seat, () => continueCommand([first.id])), /is a review that was not approved/)
  await assert.rejects(command(r, seat, () => continueCommand([second.id, '--cap', '9'])), /HEAD is .*args name/)
  assert.equal(seat.calls.length, paid)
})
