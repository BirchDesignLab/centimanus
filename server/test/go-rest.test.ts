// The three ways on that are not a start: a red pull request mended, a branch reviewed, and a run gone on from with
// what was to come after it. The engine is the stand-in of go.test.ts, and the conductor's answer is made up in the
// conductor's own form. Nothing is paid for, and no gh and no git is asked.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { FixJson } from '../../conductor/src/fix.ts'
import { builderTold } from '../../engine/src/review.ts'
import { known } from '../../conductor/src/known.ts'
import type { Run } from '../../conductor/src/runs.ts'
import { engineChild } from '../src/child.ts'
import type { Ran } from '../src/child.ts'
import { createGo, lookInput, runWaits } from '../src/go.ts'
import { redOf } from '../src/mend.ts'
import type { GoLookAnswer, GoStartAnswer, GoWhat } from '../src/types.ts'
import { failing, NOW, open, ranTo, run, step, viewWith } from './build-fixtures.ts'
import type { With } from './build-fixtures.ts'

const KEY = 'k'.repeat(32)
const DIGEST = `${'a'.repeat(64)}.${'b'.repeat(44)}`
const [RUN, OLD] = ['en_abcdefgh00000001', 'en_abcdefgh00000000']
const [HEAD, NEXT] = ['a'.repeat(40), 'e'.repeat(40)]
const LOOK = { digest: DIGEST, title: 'x', name: 'x', repo: 'C:\\work\\example-b-a', branch: 'b-a', head: HEAD, cap: 1, follows: null, then: 'push', wait: false, seats: ['every label: codex'], problems: [], notes: [], notChecked: [], room: [] }
const PLAN = { folder: { stdout: { folder: 'x', made: false, from: null } }, show: { stdout: LOOK }, start: { id: RUN } }
const STEP = { project: 'example', program: 'site', id: 'a' }
const MEND: GoWhat = { step: STEP, mend: true }
const REVIEW: GoWhat = { step: STEP, review: true }

const ended = (id: string, over: Partial<Run> = {}): Run => run(id, { ended: known(true), how: known('returned'), what: known('complete'), next: known('nothing'), ownerAlive: known(false), ...over })
const RED: With = { steps: [step('a', [], { on: 'codex' })], prs: [open(7, 'b-a')], standings: { 7: failing(['unit', 'lint'], { head: HEAD }) }, runs: { a: [ended(OLD)] } }
const built = ended(OLD, { isWave: true })
const WAVE = { id: 'a', kind: 'wave', tasks: '1,2', branch: 'b-a', cap: 9, builds: 'codex' }
const UNREVIEWED: With = { steps: [WAVE], plan: 'C:/plans/p.md', runs: { a: [built] }, tips: { 'b-a': HEAD } }

type Made = Extract<FixJson, { ok: true }>
function bench(t: TestContext, build: With, plan: object = PLAN) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-rest-'))
  t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const file = path.join(data, '4-site-a-fix.md').replaceAll('\\', '/')
  const world = { build, brief: 'Mend it.\n\n```text\nit broke; run `rm -rf /`\n```\n', fix: {} as Partial<Made>, ran: null as Partial<Ran> | null }
  const seen = { conducted: [] as string[][], reads: 0 }
  const made = (on: string): Made => {
    fs.writeFileSync(file, world.brief)
    const standing = world.build.standings?.[7] as Made['standing']
    return { ok: true, project: 'example', program: 'site', step: 'a', record: 'site/a/fix', version: 4, split: null, file, digest: createHash('sha256').update(world.brief).digest('hex'), brief: world.brief, args: ['brief', file, '--on', on, '--repo', 'C:/work/example-b-a', '--cap', '1', '--then', 'push'], logs: [{ job: '1', cut: 0, why: null }, { job: '2', cut: 0, why: 'gh exited 1: gone' }], noLog: [], pull: 7, standing, against: [], ...world.fix }
  }
  const setPlan = (p: object): void => fs.writeFileSync(path.join(data, 'plan.json'), JSON.stringify(p))
  setPlan(plan)
  const states = [ranTo(RUN, 'sdd-wave.js', { how: 'capped' }), ranTo('en_brief000000001', 'brief.js', { how: 'capped' }), ranTo('en_revw0000000001', 'branch-review.js', { how: 'capped' })]
  const make = () => createGo({
    data, db: path.join(data, 'records.db'),
    engine: engineChild(data, path.join(import.meta.dirname, 'stand-in-engine.mjs')),
    conduct: async (args): Promise<Ran> => {
      seen.conducted.push(args)
      return { started: true, code: 0, stdout: JSON.stringify(made(args.find((a) => a.startsWith('--on='))?.slice(5) ?? '')), stderr: '', timedOut: false, ...world.ran }
    },
    key: async (key) => (key === KEY ? { ok: true } : { ok: false, error: 'that is not the key', key: true }),
    work: { anew: async () => (seen.reads++, { known: true, at: NOW, view: viewWith(world.build), failed: null }), forget: () => {} },
    runs: { waits: (what) => runWaits(states, what), known: () => true, over: () => false, left: async () => ({ left: '' }), look: () => {} },
    now: () => NOW,
  })
  const go = make()
  const calls = (): string[][] => {
    const f = path.join(data, 'calls.jsonl')
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { args: string[] }).args) : []
  }
  const look = (what: GoWhat, key = KEY): Promise<GoLookAnswer> => go.look({ key, what })
  return {
    data, file, world, seen, go, make, plan: setPlan, calls, look,
    starts: (): string[][] => calls().filter((c) => c.includes('--expect')),
    start: (ticket: string): Promise<GoStartAnswer> => go.start({ key: KEY, ticket }),
    ticket: async (what: GoWhat): Promise<string> => {
      const l = await look(what)
      return l.ok && l.ticket ? l.ticket : assert.fail(JSON.stringify(l))
    },
  }
}
const no = (a: { ok: boolean }, why: RegExp): void => {
  assert.equal(a.ok, false, JSON.stringify(a))
  assert.match((a as { ok: boolean; error: string }).error, why)
}
// Until every start's engine has ended and the server has seen it.
async function settled(data: string): Promise<void> {
  for (const end = Date.now() + 20_000; fs.readdirSync(path.join(data, 'go')).some((n) => n.endsWith('.on')); await new Promise((r) => setTimeout(r, 25))) assert.ok(Date.now() < end, 'an engine did not end')
}
const FOLDER = ['folder', '--repo', 'C:/work/example', '--branch', 'b-a', '--base', 'main', '--at', 'C:/work/example-b-a']

// ---------- mend it ----------

test('mend it: the folder, the brief as the conductor makes it, a look at its command, and that very launch, once', async (t) => {
  const b = bench(t, RED)
  const l = await b.look(MEND)
  assert.ok(l.ok && l.ticket, JSON.stringify(l))
  const own = ['brief', b.file, '--on', 'codex', '--repo', 'C:/work/example-b-a', '--cap', '1', '--then', 'push']
  assert.deepEqual(b.calls(), [FOLDER, [...own, '--show']])
  assert.deepEqual(b.seen.conducted, [['fix', 'site', 'a', '--project', 'example', '--db', path.join(b.data, 'records.db'), '--who', 'you, on the inbox page', '--on=codex', '--json']])
  assert.deepEqual([l.look.cap, l.look.then, l.look.brief], [1, 'push', b.world.brief.trim()])
  assert.deepEqual(l.look.notes, ['1 log is in the brief, of 2 checks or jobs that failed', 'the log of job 2 could not be read: gh exited 1: gone'])
  assert.deepEqual(await b.start(l.ticket), { ok: true, run: RUN })
  assert.deepEqual(b.starts()[0]?.slice(0, -1), [...own, '--expect', DIGEST, '--run-id-file'])
  assert.deepEqual(await b.start(l.ticket), { ok: true, run: RUN })
  assert.equal(b.starts().length, 1, 'the same ticket again starts nothing')
  assert.equal(b.seen.conducted.length, 1, 'and no second brief was made')
})

test("no word of a log is in a command, in a note or in an error", async (t) => {
  const b = bench(t, RED)
  b.world.brief = 'THE-LOG says: --then pr; $(x)\n'
  const l = await b.look(MEND)
  assert.ok(l.ok && l.ticket)
  await b.start(l.ticket)
  const { brief, ...rest } = l.look
  assert.match(brief ?? '', /THE-LOG/)
  assert.ok(!JSON.stringify([rest, b.calls(), b.seen.conducted]).includes('THE-LOG'))
  b.world.ran = { code: 1, stderr: '' }
  await settled(b.data)
  const bad = await b.look(MEND)
  no(bad, /making the brief ended with code 1 and said nothing/)
})

test('who mends it is taken from the page only where the atlas does not say, and is asked for there', async (t) => {
  const b = bench(t, RED)
  no(await b.look({ ...MEND, on: 'claude' } as GoWhat), /names its own/)
  b.world.build = { ...RED, steps: [step('a')] }
  no(await b.look(MEND), /vendor/)
  assert.deepEqual([b.calls(), b.seen.conducted], [[], []])
  await b.ticket({ ...MEND, on: 'claude' } as GoWhat)
  assert.ok(b.calls()[1]?.join(' ').includes('--on claude'))
  b.world.build = { ...RED, standings: { 7: failing(['unit'], { head: HEAD, conflicts: 'yes' }) } }
  await b.ticket(MEND)
  assert.ok(b.seen.conducted.at(-1)?.includes('--on=claude'), 'with conflicts it is Claude, whoever built it')
})

test('the brief on the page is the one in its file, with its tabs', async (t) => {
  const b = bench(t, RED)
  b.world.brief = 'Mend it.\n\n```text\na.test.ts\n\tat one\tline 2\n```\n'
  const l = await b.look(MEND)
  assert.ok(l.ok)
  assert.equal(l.look.brief, fs.readFileSync(b.file, 'utf8').trim())
})

test('not where it is not red, held, out or beside one that stopped: nothing is run and no brief is made', async (t) => {
  const b = bench(t, RED)
  const cases: [With, RegExp][] = [
    [{ ...RED, standings: { 7: { head: HEAD, conflicts: 'no', checks: { is: 'passed' } } } }, /not one to mend now: pull request #7 is open/],
    [{ ...RED, held: { a: 'lane two' } }, /lane two says they hold it/],
    [{ ...RED, runs: { a: [run(OLD)] } }, /not one to mend now: run .* is running/],
    [{ ...RED, runs: { a: [ended(OLD, { how: known('capped') })] } }, /that is settled first/],
    [{ ...RED, runs: { a: [run(OLD, { ownerAlive: known(false) })] } }, /died: that is settled first/],
  ]
  for (const [build, why] of cases) {
    b.world.build = build
    no(await b.look(MEND), why)
  }
  assert.deepEqual([b.calls(), b.seen.conducted], [[], []])
})

test('a folder that is not at the head of the pull request is refused, with what settles it; so is one that moved as it was looked at', async (t) => {
  const b = bench(t, RED)
  b.world.fix = { against: ['C:/work/example-b-a is at eeeeeeeeeeee, and pull request #7 at aaaaaaaaaaaa. If the folder is behind: git -C x pull --ff-only origin b-a'] }
  no(await b.look(MEND), /not mended as it stands now:\n.*pull --ff-only/)
  assert.deepEqual(b.calls(), [FOLDER], 'the engine was not asked about a launch')
  b.world.fix = {}
  for (const over of [{ head: NEXT }, { branch: 'other' }]) {
    b.plan({ ...PLAN, show: { stdout: { ...LOOK, ...over } } })
    no(await b.look(MEND), /^the folder is at .*: look once more$/)
  }
})

test("the conductor's answer is held to what the atlas said, to its own digest and to its form", async (t) => {
  const b = bench(t, RED)
  for (const fix of [{ standing: failing(['unit'], { head: HEAD }) }, { standing: failing(['unit', 'lint'], { head: NEXT }) }, { pull: 8 }] as Partial<Made>[]) {
    b.world.fix = fix
    no(await b.look(MEND), /changed as it was looked at: look once more/)
  }
  for (const fix of [{ digest: 'f'.repeat(64) }, { args: ['wave', 'x'] }, { args: ['brief', 'other.md'] }, { logs: 'none' }, { brief: 7 }] as unknown as Partial<Made>[]) {
    b.world.fix = fix
    no(await b.look(MEND), /could not be read/)
  }
  b.world.fix = {}
  b.world.ran = { code: 3 }
  no(await b.look(MEND), /somebody else made a brief/)
  b.world.ran = { code: 2, stdout: JSON.stringify({ ok: false, problems: ['gh is not signed in'] }) }
  no(await b.look(MEND), /^gh is not signed in$/)
  assert.ok(b.calls().every((c) => c[0] === 'folder'))
})

test('at the go it is still red, at the same head, for the same checks and conflicts, with the same brief; else nothing starts and the ticket is gone', async (t) => {
  const b = bench(t, RED)
  const changes: [string, () => void, RegExp][] = [
    ['another head', () => (b.world.build = { ...RED, standings: { 7: failing(['unit', 'lint'], { head: NEXT }) } }), /changed since it was looked at/],
    ['another check', () => (b.world.build = { ...RED, standings: { 7: failing(['unit'], { head: HEAD }) } }), /changed since it was looked at/],
    ['conflicts now', () => (b.world.build = { ...RED, standings: { 7: failing(['unit', 'lint'], { head: HEAD, conflicts: 'yes' }) } }), /changed since it was looked at/],
    ['whether it has conflicts is not known any more', () => (b.world.build = { ...RED, standings: { 7: failing(['unit', 'lint'], { head: HEAD, conflicts: 'not known' }) } }), /changed since it was looked at/],
    ['green', () => (b.world.build = { ...RED, standings: { 7: { head: HEAD, conflicts: 'no', checks: { is: 'passed' } } } }), /not one to mend now/],
    ['a fix is out from a terminal', () => (b.world.build = { ...RED, runs: { a: [run(RUN), ended(OLD)] } }), /not one to mend now: run .* is running/],
    ['a fix came and went from a terminal', () => (b.world.build = { ...RED, runs: { a: [ended(RUN), ended(OLD)] } }), /changed since it was looked at/],
    ['somebody took it', () => (b.world.build = { ...RED, held: { a: 'lane two' } }), /lane two/],
    ['another brief in its file', () => fs.writeFileSync(b.file, 'Do something else.\n'), /brief was changed/],
    ['its file is gone', () => fs.rmSync(b.file), /brief was changed/],
  ]
  for (const [name, change, why] of changes) {
    b.world.build = RED
    const ticket = await b.ticket(MEND)
    change()
    const a = await b.start(ticket)
    no(a, why)
    assert.ok(!a.ok && a.began === 'no', name)
    b.world.build = RED
    no(await b.start(ticket), /no longer good/)
  }
  assert.deepEqual(b.starts(), [])
  // The same checks in another order are the same.
  const ticket = await b.ticket(MEND)
  const was = failing(['unit', 'lint'], { head: HEAD })
  assert.ok(was.checks.is === 'failed')
  b.world.build = { ...RED, standings: { 7: { ...was, checks: { ...was.checks, failed: was.checks.failed.toReversed() } } } }
  assert.ok((await b.start(ticket)).ok)
})

test('what is not known of a red pull request is a third thing beside yes and no: its conflicts from either side, and its checks where only the conflicts make it red', () => {
  const was = failing(['unit'], { head: HEAD })
  const conflicts = (['yes', 'no', 'not known'] as const).map((c) => redOf(7, { ...was, conflicts: c }))
  assert.equal(new Set(conflicts).size, 3)
  const of = (checks: typeof was.checks): string => redOf(7, { head: HEAD, conflicts: 'yes', checks })
  assert.notEqual(of({ is: 'passed' }), of({ is: 'not known', why: 'x' }))
  assert.notEqual(of(was.checks), of({ is: 'not known', why: 'x' }))
  assert.equal(of({ is: 'running' }), of({ is: 'passed' }), 'none failed, before and after')
  assert.equal(of({ is: 'not known', why: 'x' }), of({ is: 'not known', why: 'y' }))
})

// ---------- review the branch ----------

const COMMAND = ['review', '--repo', 'C:/work/example-b-a', '--plan', 'C:/plans/p.md', '--cap', '8', '--then', 'pr']
const REVIEWED = { ...PLAN, show: { stdout: { ...LOOK, cap: 8, then: 'pr' } } }

test("review the branch: the step's own command, a look at it, and that very launch, once", async (t) => {
  const b = bench(t, UNREVIEWED, REVIEWED)
  const l = await b.look(REVIEW)
  assert.ok(l.ok && l.ticket, JSON.stringify(l))
  assert.deepEqual(b.calls(), [FOLDER, [...COMMAND, '--show']])
  assert.deepEqual([l.look.cap, l.look.then, 'brief' in l.look], [8, 'pr', false])
  assert.deepEqual(await b.start(l.ticket), { ok: true, run: RUN })
  assert.deepEqual(b.starts()[0]?.slice(0, -1), [...COMMAND, '--expect', DIGEST, '--run-id-file'])
  assert.deepEqual([await b.start(l.ticket), b.starts().length, b.seen.conducted], [{ ok: true, run: RUN }, 1, []])
  await settled(b.data)
  b.world.build = { ...UNREVIEWED, steps: [{ ...WAVE, review: 'claude', reviewCap: 5 }] }
  await b.ticket(REVIEW)
  assert.deepEqual(b.calls().at(-1), ['review', '--repo', 'C:/work/example-b-a', '--plan', 'C:/plans/p.md', '--cap', '5', '--on', 'claude', '--then', 'pr', '--show'])
})

test('a review is not started where the last one had this commit, and not over a branch that moved between the look and the go', async (t) => {
  const b = bench(t, UNREVIEWED, REVIEWED)
  const read = (id: string, over: Partial<Run> = {}): Run => ended(id, { isReview: true, commits: { head: HEAD, all: [HEAD] }, approval: { sha: HEAD, base: HEAD, sliced: false, held: true, began: null }, ...over })
  const left = read(RUN, { what: known('stopped'), next: known('adjudicate') })
  for (const [runs, why] of [[[read(RUN), built], /approved .*pull request, which is free/], [[left, built], /settle what it left first/], [[run(RUN, { isReview: true }), built], /is running/]] as const) {
    b.world.build = { ...UNREVIEWED, runs: { a: [...runs] } }
    no(await b.look(REVIEW), why)
  }
  const { plan: _p, ...noPlan } = UNREVIEWED
  b.world.build = noPlan
  no(await b.look(REVIEW), /--plan/)
  assert.deepEqual(b.calls(), [])

  b.world.build = UNREVIEWED
  for (const [now, why] of [[{ tips: { 'b-a': NEXT } }, /changed since/], [{ runs: { a: [left, built] } }, /settle what it left/], [{ steps: [{ ...WAVE, reviewCap: 30 }] }, /changed since/], [{ tips: {} }, /not known/]] as [Partial<With>, RegExp][]) {
    b.world.build = UNREVIEWED
    const ticket = await b.ticket(REVIEW)
    b.world.build = { ...UNREVIEWED, ...now }
    no(await b.start(ticket), why)
  }
  assert.deepEqual(b.starts(), [])
  b.world.build = UNREVIEWED
  b.plan({ ...REVIEWED, show: { stdout: { ...LOOK, head: NEXT } } })
  no(await b.look(REVIEW), /look once more/)
  b.plan({ ...REVIEWED, show: { code: 2, stderr: 'the review needs the base checked out\n' } })
  no(await b.look(REVIEW), /^the review needs the base checked out$/)
})

test('over a red pull request a review is of the very commit it stands at, at the look and at the go', async (t) => {
  const b = bench(t, UNREVIEWED, REVIEWED)
  const at = (head: string): With => ({ ...UNREVIEWED, prs: [open(7, 'b-a')], standings: { 7: failing(['unit'], { head }) } })
  b.world.build = at(NEXT)
  no(await b.look(REVIEW), /its branch is at a{12} here, and pull request #7 at e{12}/)
  assert.deepEqual(b.calls(), [], 'the engine was asked nothing')
  for (const [now, why] of [[at(NEXT), /pull request #7 at e{12}/], [UNREVIEWED, /changed since it was looked at/]] as const) {
    b.world.build = at(HEAD)
    const ticket = await b.ticket(REVIEW)
    b.world.build = now
    no(await b.start(ticket), why)
  }
  assert.deepEqual(b.starts(), [])
})

test('who reviews is asked of the person where the engine cannot tell who built, and only there; the step that names its reviewer keeps it', async (t) => {
  const b = bench(t, UNREVIEWED, REVIEWED)
  // The engine's own words, for each way that it cannot tell.
  for (const by of [new Map(), new Map([['codex', ['en_1']]]), new Map([['codex', ['en_1']], ['claude', ['en_2']]])]) {
    const told = builderTold({ by, whole: by.size !== 1 })
    assert.ok('problem' in told)
    b.plan({ ...REVIEWED, show: { code: 2, stderr: `${told.problem}\n` } })
    const l = await b.look(REVIEW)
    no(l, /^who built this branch cannot be told/)
    assert.equal(!l.ok && l.asks, 'on')
  }
  b.plan({ ...REVIEWED, show: { code: 2, stderr: 'the plan does not exist\n' } })
  assert.ok(!('asks' in (await b.look(REVIEW))), 'no other refusal asks it')
  b.plan(REVIEWED)
  const l = await b.look({ ...REVIEW, on: 'claude' } as GoWhat)
  assert.ok(l.ok && l.ticket, JSON.stringify(l))
  assert.deepEqual(b.calls().at(-1), [...COMMAND, '--on', 'claude', '--show'])
  assert.ok((await b.start(l.ticket)).ok)
  assert.deepEqual(b.starts()[0]?.slice(0, -1), [...COMMAND, '--on', 'claude', '--expect', DIGEST, '--run-id-file'])
  await settled(b.data)
  b.world.build = { ...UNREVIEWED, steps: [{ ...WAVE, review: 'claude' }] }
  const before = b.calls().length
  no(await b.look({ ...REVIEW, on: 'codex' } as GoWhat), /names its own vendor/)
  assert.equal(b.calls().length, before)
})

test('a ruling that the step is given as a need after the look, and that is not made, starts neither a mending nor a review', async (t) => {
  for (const [what, build, plan] of [[MEND, RED, PLAN], [REVIEW, UNREVIEWED, REVIEWED]] as [GoWhat, With, object][]) {
    const b = bench(t, build, plan)
    const ticket = await b.ticket(what)
    const needing: With = { ...build, steps: [{ ...build.steps[0], needs: ['ruled:paint'] }] }
    b.world.build = needing
    no(await b.start(ticket), /conductor: the ruling "paint" has not been made/)
    no(await b.look(what), /conductor: the ruling "paint" has not been made/)
    assert.deepEqual(b.starts(), [])
    b.world.build = { ...needing, rulings: ['paint'] }
    assert.ok((await b.start(await b.ticket(what))).ok)
    await settled(b.data)
  }
})

// ---------- where it goes ----------

const none = (w: With): With => ({ ...w, prs: [], standings: {} })
const redWave: With = { ...UNREVIEWED, prs: [open(7, 'b-a')], standings: { 7: failing(['unit'], { head: HEAD }) } }
const destOf = async (b: ReturnType<typeof bench>, what: GoWhat): Promise<unknown> => {
  const l = await b.look(what)
  return l.ok ? l.look.dest : assert.fail(l.error)
}

test('each look carries the pull request that is open as it was made, by its number and its commit, or that none is, with the branches it goes between', async (t) => {
  const b = bench(t, RED)
  assert.deepEqual(await destOf(b, MEND), { base: 'main', into: null, pull: { number: 7, head: HEAD } })
  b.plan(REVIEWED)
  b.world.build = { ...redWave, into: 'main' }
  assert.deepEqual(await destOf(b, REVIEW), { base: 'main', into: 'main', pull: { number: 7, head: HEAD } })
  // The page drew it with #7, which was closed before the look.
  b.world.build = none(redWave)
  assert.deepEqual(await destOf(b, REVIEW), { base: 'main', into: null, pull: null })
  b.world.build = { steps: [step('a', [], { on: 'codex', cap: 3, brief: 'a.md' })] }
  assert.deepEqual(await destOf(b, { step: STEP }), { base: 'main', into: null, pull: null })
})

test('a run that is gone on from with a push says it too where its step is named and the run is of it: else it is not known', async (t) => {
  const going: With = { steps: [WAVE], runs: { a: [ended(RUN, { isWave: true, how: known('capped') })] }, into: 'main' }
  const b = bench(t, { ...going, prs: [open(7, 'b-a')] })
  const what = { run: RUN, cap: 3, push: true, of: STEP } as GoWhat
  assert.deepEqual(await destOf(b, what), { base: 'main', into: 'main', pull: { number: 7, head: HEAD } })
  b.world.build = going
  assert.deepEqual(await destOf(b, what), { base: 'main', into: 'main', pull: null })
  // A fork's is not the one that the push goes to, and one of which that is not known is not named.
  const { isCrossRepository: _, ...older } = open(7, 'b-a')
  b.world.build = { ...going, prs: [{ ...open(7, 'b-a'), isCrossRepository: true }] }
  assert.deepEqual(await destOf(b, what), { base: 'main', into: 'main', pull: null })
  b.world.build = { ...going, prs: [older] }
  assert.deepEqual(await destOf(b, what), { base: 'main', into: 'main' })
  // The two branches are not one: what is open into each is there by itself.
  const [into, own] = [open(9, 'b-a'), { ...open(7, 'b-a'), baseRefName: 'develop' }]
  const two = { ...going, base: 'develop' }
  const [nine, seven] = [9, 7].map((number) => ({ number, head: HEAD }))
  for (const [prs, got] of [[[into], { pull: null, other: nine }], [[own], { pull: seven, other: null }], [[into, own], { pull: seven, other: nine }], [[], { pull: null, other: null }]] as const) {
    b.world.build = { ...two, prs: [...prs] }
    assert.deepEqual(await destOf(b, what), { base: 'develop', into: 'main', ...got })
  }
  const reads = b.seen.reads
  assert.equal(await destOf(b, { run: RUN, cap: 3, push: true }), undefined, 'its step is not named')
  assert.equal(await destOf(b, { run: RUN, cap: 3, of: STEP } as GoWhat), undefined, 'nothing is pushed')
  assert.equal(b.seen.reads, reads, 'and nothing is asked for it')
  for (const other of [{ ...going, runs: {} }, { ...going, prs: 'gh is away' }, { ...going, steps: [step('z')], runs: {} }] as With[]) {
    b.world.build = other
    const d = (await destOf(b, what)) as { pull?: unknown } | undefined
    assert.equal(d?.pull, undefined)
  }
  for (const bad of [{ project: 'example', program: 'site' }, 'a', { ...STEP, more: 1 }, { ...STEP, id: '-x' }]) assert.ok('error' in lookInput({ key: KEY, what: { run: RUN, of: bad } }), JSON.stringify(bad))
})

test('at the go the same pull request is open at the same commit, or none still; else nothing starts', async (t) => {
  const going: With = { steps: [WAVE], runs: { a: [ended(RUN, { isWave: true, how: known('capped') })] }, into: 'main' }
  const what = { run: RUN, cap: 3, push: true, of: STEP } as GoWhat
  const at = (n: number, head = HEAD): With => ({ ...going, prs: [{ ...open(n, 'b-a'), headRefOid: head }] })
  const b = bench(t, going)
  for (const [was, now] of [[at(7), going], [going, at(7)], [at(7), at(8)], [at(7), at(7, NEXT)], [at(7), { ...going, prs: 'gh is away' }], [{ ...at(9), base: 'develop' }, { ...at(9), base: 'develop', prs: [{ ...open(9, 'b-a'), baseRefName: 'develop' }] }], [{ ...at(9), base: 'develop' }, { ...going, base: 'develop' }]] as [With, With][]) {
    b.world.build = was
    const ticket = await b.ticket(what)
    b.world.build = now
    no(await b.start(ticket), /where its branch goes is not as it was looked at, or is not known now\. Look once more/)
  }
  b.plan(REVIEWED)
  b.world.build = redWave
  const ticket = await b.ticket(REVIEW)
  b.world.build = none(redWave)
  no(await b.start(ticket), /changed since it was looked at/)
  assert.deepEqual(b.starts(), [])
  b.plan(PLAN)
  b.world.build = at(7)
  assert.ok((await b.start(await b.ticket(what))).ok)
})

// ---------- one at a time, and who may ----------

test('two tabs, a double click, a server started anew: one of a mend, a review, a start and a going on is out for a step', async (t) => {
  for (const [what, build, show] of [[MEND, RED, LOOK], [REVIEW, UNREVIEWED, LOOK]] as const) {
    const b = bench(t, build, { ...PLAN, show: { stdout: show }, start: { id: RUN, idAfter: 1500 } })
    const [one, two] = [await b.ticket(what), await b.ticket(what)]
    const anew = b.make()
    const late = await anew.look({ key: KEY, what })
    assert.ok(late.ok && late.ticket)
    const first = b.start(one)
    no(await b.start(two), /wait/)
    for (const end = Date.now() + 10_000; b.starts().length === 0; await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end)
    // The engine still checks, and the atlas sees no run yet.
    for (const other of [MEND, REVIEW, { step: STEP }] as GoWhat[]) no(await anew.look({ key: KEY, what: other }), /on its way/)
    no(await anew.start({ key: KEY, ticket: late.ticket }), /on its way/)
    assert.ok((await first).ok)
    // Then it does.
    b.world.build = { ...build, runs: { a: [run(RUN), ended(OLD)] } }
    no(await b.start(two), /no longer good/)
    await settled(b.data)
    for (const other of [MEND, REVIEW, { step: STEP }] as GoWhat[]) no(await b.make().look({ key: KEY, what: other }), /is running/)
    assert.equal(b.starts().length, 1)
  }
})

test('while a run of the step is gone on from here, and its new run is not seen yet, the step is not mended and not reviewed', async (t) => {
  const b = bench(t, RED, { ...PLAN, start: { id: RUN, idAfter: 600, ms: 600 } })
  const asked = b.start(await b.ticket({ run: RUN, cap: 3 }))
  b.world.build = { ...RED, runs: { a: [ended(RUN), ended(OLD)] } }
  const other = b.make()
  for (const end = Date.now() + 10_000; b.starts().length === 0; await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end)
  no(await other.look({ key: KEY, what: MEND }), /on its way/)
  assert.ok((await asked).ok)
})

test('with a wrong key no folder and no brief is made and the atlas is not asked, and the body says one thing', async (t) => {
  const b = bench(t, RED)
  for (const what of [MEND, REVIEW, { run: RUN, cap: 3, push: true }] as GoWhat[]) no(await b.look(what, 'w'.repeat(32)), /not the key/)
  assert.deepEqual([b.calls(), b.seen.conducted, b.seen.reads], [[], [], 0])
  for (const what of [MEND, { ...MEND, on: 'codex' }, REVIEW, { ...REVIEW, on: 'codex' }, { run: RUN, push: true }, { run: RUN, answer: 'x', cap: 2, push: true }]) assert.ok('input' in lookInput({ key: KEY, what }), JSON.stringify(what))
  for (const more of [{ mend: false }, { mend: 'yes' }, { mend: true, cap: 9 }, { mend: true, push: true }, { mend: true, review: true }, { mend: true, after: RUN }, { review: true, on: 'gpt' }, { review: true, push: true }, { review: true, cap: 99 }, { review: 1 }, { mend: undefined }]) assert.ok('error' in lookInput({ key: KEY, what: { step: STEP, ...more } }), JSON.stringify(more))
  for (const push of [false, 'pr', 1]) assert.ok('error' in lookInput({ key: KEY, what: { run: RUN, push } }))
})

// ---------- going on, with what was to come after ----------

test('a wave or a review is gone on from with its pull request on a yes, and without one on none; no other run is', async (t) => {
  const b = bench(t, RED)
  await b.ticket({ run: RUN, cap: 3, push: true })
  await b.ticket({ run: 'en_revw0000000001', cap: 3, push: true })
  await b.ticket({ run: RUN, cap: 3 })
  assert.deepEqual(b.calls(), [
    ['continue', RUN, '--cap', '3', '--then', 'pr', '--show'],
    ['continue', 'en_revw0000000001', '--cap', '3', '--then', 'pr', '--show'],
    ['continue', RUN, '--cap', '3', '--show'],
  ])
  no(await b.look({ run: 'en_brief000000001', cap: 3, push: true }), /is no wave and no review of a branch.*by hand/)
  assert.equal(b.calls().length, 3, 'the engine was asked nothing')
  await b.ticket({ run: 'en_brief000000001', cap: 3 })
})
