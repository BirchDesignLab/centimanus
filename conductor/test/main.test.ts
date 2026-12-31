// The commands: check, put, status, done and rule, run in this process with a stand-in `gh`, a temp
// records file and a temp data folder. Nothing touches the machine's own data folder, and `gh` is
// never run. Also the package's two boundaries, held by reading its source: only facts.ts may start a
// process, and nothing imports engine/ or server/. Proofs for the conductor area of
// scripts/ci/sensitive.json.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { open } from '../../records/src/db.ts'
import { get } from '../../records/src/records.ts'
import { tmp } from '../../records/test/helpers.ts'
import type { Runner } from '../src/facts.ts'
import { commandFor, continueLines, gather, projectFor, run, sessionCommand, stepFolder, waveCommand } from '../src/main.ts'
import type { Io } from '../src/main.ts'
import { parseProgram } from '../src/program.ts'
import { stateOf } from '../src/state.ts'
import type { QueueItem } from '../src/state.ts'
import type { Program } from '../src/program.ts'

type Seen = { code: number; out: string; err: string }

const slash = (p: string): string => p.replace(/\\/g, '/')

const program = (root: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 1,
  name: 'sweep',
  repo: `${slash(root)}/mardiGras`,
  base: 'main',
  plan: 'private/docs/plans/sweep.md',
  atOnce: 2,
  steps: [
    { id: 'SW-A', kind: 'wave', tasks: 'SW1,SW2', branch: 'sweep-a', cap: 40, builds: 'codex', commit: 'controller', then: 'pr', needs: [] },
    { id: 'drill', kind: 'you', what: 'Run the airplane-mode drill', needs: ['merged:SW-A'] },
    { id: 'SW-B', kind: 'wave', tasks: 'SW4', branch: 'sweep-b', cap: 30, needs: ['merged:SW-A', 'ruled:D-7', 'done:drill'] },
    { id: 'key', kind: 'session', what: 'First admin key', branch: 'live-key', needs: [] },
  ],
  ...over,
})

const asProgram = (o: unknown): Program => {
  const p = parseProgram(JSON.stringify(o))
  return p.ok ? p.program : assert.fail(JSON.stringify(p.problems))
}

const gh = (list: unknown[]): Runner => () => ({ ok: true, out: JSON.stringify(list) })
const noGh: Runner = () => ({ ok: false, why: 'gh could not be run: not installed' })
const pr = (number: number, head: string, over: Record<string, unknown> = {}) => ({ number, state: 'OPEN', headRefName: head, baseRefName: 'main', mergedAt: null, url: `https://github.com/x/y/pull/${number}`, ...over })
const merged = (number: number, head: string) => pr(number, head, { state: 'MERGED', mergedAt: '2026-12-15T10:00:00Z' })

function world(runner: Runner = gh([])) {
  const root = tmp('conductor-main')
  const records = path.join(root, 'records.db')
  const data = path.join(root, 'data')
  fs.mkdirSync(data, { recursive: true })
  const exist = new Set<string>()
  const file = path.join(root, 'sweep.json')
  const cli = (args: string[], who = 'dev'): Seen => {
    let out = ''
    let err = ''
    let t = 1_700_000_000_000
    const io: Io = { cwd: root, now: () => (t += 1000), out: (s) => (out += s), err: (s) => (err += s), env: { records, data, gh: runner, alive: () => true, exists: (f) => exist.has(f) } }
    const code = run([...args, '--who', who], io)
    return { code, out, err }
  }
  const write = (o: unknown): void => fs.writeFileSync(file, typeof o === 'string' ? o : JSON.stringify(o))
  const folder = (id: string, branch: string): string => stepFolder({ id, branch }, { repo: `${slash(root)}/mardiGras` })
  return { root, records, data, file, exist, cli, write, folder, put: (): Seen => cli(['put', file]) }
}

test('check: a good program prints its order and longest chain; a bad one lists every problem and exits 2', () => {
  const w = world()
  w.write(program(w.root))
  const good = w.cli(['check', w.file])
  assert.equal(good.code, 0)
  assert.match(good.out, /sweep: 4 steps/)
  assert.match(good.out, /longest chain \(3\): SW-A -> drill -> SW-B/)
  assert.equal(fs.existsSync(w.records), false, 'check writes nothing')
  w.write(program(w.root, { steps: [{ id: 'a', kind: 'wave', needs: [] }, { id: 'a', kind: 'bogus' }], extra: 1 }))
  const bad = w.cli(['check', w.file])
  assert.equal(bad.code, 2)
  assert.match(bad.err, /problems/)
  assert.match(bad.err, /unknown key "extra"/)
  assert.match(bad.err, /a wave has no tasks/)
  assert.equal(w.cli(['check', path.join(w.root, 'nope.json')]).code, 2)
  w.write('not json')
  assert.equal(w.cli(['check', w.file]).code, 2)
})

test("put: writes the program under the repository's project, prints the version, and the second put writes over it", () => {
  const w = world()
  w.write(program(w.root))
  const first = w.put()
  assert.equal(first.code, 0)
  assert.match(first.out, /program sweep: version 1 \(project mardiGras\)/)
  w.write(program(w.root, { atOnce: 3 }))
  const second = w.put()
  assert.equal(second.code, 0)
  assert.match(second.out, /version 2/)
  const db = open(w.records)
  const got = get(db, { project: 'mardiGras', kind: 'program', name: 'sweep' })
  assert.ok(got && got.form === 'versioned')
  assert.deepEqual(got.heads.map((h) => h.id), [2])
  assert.equal(got.split, false)
  assert.equal(got.heads[0]?.meta.who, 'dev')
  db.close()
  w.write(program(w.root, { steps: [] }))
  assert.equal(w.put().code, 2, 'a program that fails its check is not written')
})

test('status with nothing known: says so, exits 0, starts nothing', () => {
  const w = world(noGh)
  w.write(program(w.root, { steps: [{ id: 'A', kind: 'wave', tasks: 'T1', branch: 'a', cap: 5, needs: [] }, { id: 'B', kind: 'wave', tasks: 'T2', branch: 'b', cap: 5, needs: ['merged:A'] }] }))
  w.put()
  const s = w.cli(['status', 'sweep'])
  assert.equal(s.code, 0)
  assert.match(s.out, /Nothing is known/)
  assert.match(s.out, /not installed/)
  assert.match(s.out, /May start now\n {2}nothing/)
})

test('status: a ready wave prints its exact engine command and the worktree to make first; with the worktree there, no such line', () => {
  const w = world()
  w.write(program(w.root))
  w.put()
  const folder = w.folder('SW-A', 'sweep-a')
  assert.equal(folder, `${slash(w.root)}/mardiGras-sweep-a`)
  const s = w.cli(['status', 'sweep'])
  assert.equal(s.code, 0)
  const cmd = `npm run engine -- wave --plan ${slash(w.root)}/mardiGras/private/docs/plans/sweep.md --task "SW1,SW2" --repo ${folder} --cap 40 --builds codex --commit controller --then pr`
  assert.ok(s.out.includes(`      ${cmd}\n      first: make the worktree ${folder} on branch sweep-a\n`), s.out)
  assert.match(s.out, /SW-B\s+waits/)
  assert.match(s.out, /drill\s+waits/)
  w.exist.add(folder)
  assert.ok(!w.cli(['status', 'sweep']).out.includes(`first: make the worktree ${folder}`), 'the worktree is there')
})

test('waveCommand: a relative plan is printed resolved against the program\'s repo, with forward slashes; an absolute one as it is', () => {
  const rel = asProgram(program('C:/git', { steps: [{ id: 'A', kind: 'wave', tasks: '1', branch: 'a', cap: 3, needs: [] }] }))
  assert.match(waveCommand(rel.steps[0] as Program['steps'][number], rel), /--plan C:\/git\/mardiGras\/private\/docs\/plans\/sweep\.md --task 1 /)
  const abs = asProgram(program('C:/git', { plan: 'C:/plans/sweep.md', steps: [{ id: 'A', kind: 'wave', tasks: '1', branch: 'a', cap: 3, needs: [] }] }))
  assert.match(waveCommand(abs.steps[0] as Program['steps'][number], abs), /--plan C:\/plans\/sweep\.md /)
})

test('waveCommand: only the flags the step names, and a value with a space is quoted', () => {
  const prog = asProgram(program('C:/my repos', { plan: 'docs/my plan.md', steps: [{ id: 'A', kind: 'wave', tasks: '1', branch: 'a', cap: 3, needs: [] }] }))
  assert.equal(waveCommand(prog.steps[0] as Program['steps'][number], prog), 'npm run engine -- wave --plan "C:/my repos/mardiGras/docs/my plan.md" --task 1 --repo "C:/my repos/mardiGras-a" --cap 3')
})

test('status: a stopped run prints its continue command; a merged step is done; an open pull request is to be merged', () => {
  const w = world(gh([pr(7, 'sweep-b'), merged(3, 'sweep-a')]))
  w.write(program(w.root))
  w.put()
  // The session step's folder has a run that capped: it ended without finishing.
  const folder = w.folder('key', 'live-key')
  const runId = 'en_aaaaaaaaaaaaaaaa'
  const runDir = path.join(w.root, 'runs', runId)
  fs.mkdirSync(runDir, { recursive: true })
  fs.mkdirSync(path.join(w.data, 'engine-runs'), { recursive: true })
  fs.writeFileSync(path.join(w.data, 'engine-runs', `${runId}.json`), JSON.stringify({ runId, runDir, repo: folder, lock: path.join(w.root, 'lock.json') }))
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), [{ seq: 1, type: 'run_start', runId, pid: 1 }, { seq: 2, type: 'run_end', how: 'capped' }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  fs.mkdirSync(folder, { recursive: true })
  const s = w.cli(['status', 'sweep'])
  assert.equal(s.code, 0)
  assert.match(s.out, /SW-A\s+done/)
  assert.match(s.out, /key\s+stopped/)
  assert.ok(s.out.includes(`- key: run ${runId} ended without finishing (capped)\n      npm run engine -- continue ${runId} --cap <n>\n`), s.out)
  assert.match(s.out, /SW-B\s+in review/)
  assert.match(s.out, /merge pull request #7 for SW-B: https:\/\/github.com\/x\/y\/pull\/7/)
  assert.match(s.out, /npm run conduct -- done sweep drill/)
})

test('status: a review an older engine called complete is there to be looked at, by the command that reads it again', () => {
  const w = world()
  w.write(program(w.root))
  w.put()
  const folder = w.folder('key', 'live-key')
  const runId = 'en_aaaaaaaaaaaaaaaa'
  const runDir = path.join(w.root, 'runs', runId)
  fs.mkdirSync(runDir, { recursive: true })
  fs.mkdirSync(path.join(w.data, 'engine-runs'), { recursive: true })
  fs.writeFileSync(path.join(w.data, 'engine-runs', `${runId}.json`), JSON.stringify({ runId, runDir, repo: folder, lock: path.join(w.root, 'lock.json') }))
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), [{ seq: 1, type: 'run_start', runId, pid: 1, script: 'branch-review.js' }, { seq: 2, type: 'run_end', how: 'returned', outcome: { what: 'complete', questions: 0, escalated: 0, parked: 0 }, next: 'nothing' }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  fs.mkdirSync(folder, { recursive: true })
  const s = w.cli(['status', 'sweep'])
  assert.match(s.out, /key\s+not known/)
  assert.ok(s.out.includes(`the engine's wait command reads its result again\n      npm run engine -- wait ${runId}   (`), s.out)
})

test('status: a session step may start and prints the brief command, placeholders where the step names nothing', () => {
  const w = world()
  w.write(program(w.root))
  w.put()
  const folder = w.folder('key', 'live-key')
  const s = w.cli(['status', 'sweep'])
  assert.ok(s.out.includes(`  key  (session)\n      npm run engine -- brief <brief file> --on <claude|codex> --repo ${folder} --cap <n>\n`), s.out)
  const steps = (program(w.root).steps as Record<string, unknown>[]).slice()
  steps[3] = { ...steps[3], brief: 'briefs/key.md', on: 'codex', cap: 12, then: 'push' }
  w.write(program(w.root, { steps }))
  w.put()
  assert.ok(w.cli(['status', 'sweep']).out.includes(`npm run engine -- brief briefs/key.md --on codex --repo ${folder} --cap 12 --then push\n`))
})

test('status: on a cut list a branch is asked for by name unless the list shows its merge into the base', () => {
  const closed = pr(2000, 'sweep-a', { state: 'CLOSED' })
  const elsewhere = { ...merged(1998, 'other-base'), baseRefName: 'next' }
  const cut = [closed, merged(1999, 'live-key'), elsewhere, ...Array.from({ length: 297 }, (_, i) => pr(1000 + i, `old${i}`))]
  const heads: string[] = []
  const w = world((args) => {
    const at = args.indexOf('--head')
    if (at < 0) return { ok: true, out: JSON.stringify(cut) }
    heads.push(args[at + 1] as string)
    return { ok: true, out: JSON.stringify(args[at + 1] === 'sweep-a' ? [closed, pr(5, 'sweep-a')] : [elsewhere, merged(4, 'other-base')]) }
  })
  w.write(program(w.root, { steps: [{ id: 'SW-A', kind: 'wave', tasks: 'SW1', branch: 'sweep-a', cap: 5 }, { id: 'key', kind: 'session', branch: 'live-key' }, { id: 'other', kind: 'session', branch: 'other-base' }] }))
  w.put()
  const s = w.cli(['status', 'sweep'])
  assert.deepEqual(heads, ['sweep-a', 'other-base'])
  assert.match(s.out, /SW-A\s+in review\s+pull request #5 is open/)
  assert.match(s.out, /key\s+done/)
  assert.match(s.out, /other\s+done\s+pull request #4/)
})

test('status: a pull request list cut at its limit still lets a new step start; a failed targeted call keeps only that step not known', () => {
  const cut = Array.from({ length: 300 }, (_, i) => pr(1000 + i, `old${i}`))
  const heads: string[] = []
  const runner = (failing: string): Runner => (args) => {
    const at = args.indexOf('--head')
    if (at < 0) return { ok: true, out: JSON.stringify(cut) }
    heads.push(args[at + 1] as string)
    return args[at + 1] === failing ? { ok: false, why: 'gh exited 1: boom' } : { ok: true, out: '[]' }
  }
  const steps = [{ id: 'SW-A', kind: 'wave', tasks: 'SW1', branch: 'sweep-a', cap: 5, needs: [] }, { id: 'key', kind: 'session', branch: 'live-key', needs: [] }]
  let w = world(runner('none'))
  w.write(program(w.root, { steps }))
  w.put()
  let s = w.cli(['status', 'sweep'])
  assert.match(s.out, /SW-A\s+ready/)
  assert.match(s.out, /key\s+ready/)
  assert.deepEqual(heads, ['sweep-a', 'live-key'])
  w = world(runner('sweep-a'))
  w.write(program(w.root, { steps }))
  w.put()
  s = w.cli(['status', 'sweep'])
  assert.match(s.out, /SW-A\s+not known/)
  assert.match(s.out, /key\s+ready/)
})

// The clock moves only while a made-up gh answers.
test('gather: all that is asked of a slow GitHub has one bound, and what was not asked is not known', () => {
  const steps = [{ id: 'SW-A', kind: 'wave', tasks: 'SW1', branch: 'sweep-a', cap: 5 }, { id: 'key', kind: 'session', branch: 'live-key' }]
  const look = (list: unknown[], seconds: number) => {
    let at = 0
    const given: (number | undefined)[] = []
    const slow: Runner = (args, _cwd, ms) => {
      given.push(ms)
      at += Math.min(seconds * 1000, ms ?? Infinity)
      return { ok: true, out: JSON.stringify(args.includes('--head') ? list.slice(0, 1) : list) }
    }
    const prog = asProgram(program('C:/git', { steps }))
    const facts = gather(prog, 'p', { known: false, why: 'none' }, { data: tmp('conductor-slow-gh'), gh: slow, alive: () => true, now: () => at }, ['lane'])
    return { at, given, facts, states: stateOf(prog, facts) }
  }
  const two = look([pr(5, 'sweep-a')], 50)
  assert.deepEqual([two.at, two.given], [75_000, [75_000, 25_000]])
  const cut = look([pr(5, 'sweep-a'), ...Array.from({ length: 299 }, (_, i) => pr(1000 + i, `old${i}`))], 40)
  assert.deepEqual([cut.at, cut.given], [75_000, [75_000, 35_000]], 'the branch of the second step, the other branch and the checks are not asked for')
  assert.deepEqual(cut.facts.standings?.get(5), { head: null, checks: { is: 'not known', why: 'GitHub was slow' }, conflicts: 'not known' })
  assert.match(cut.states[0]?.reason ?? '', /is open: .*; whether its checks passed is not known: GitHub was slow$/)
  assert.match(cut.states[1]?.reason ?? '', /branch live-key was not asked for by name \(GitHub was slow\)/)
})

test('commandFor: a wave gets the wave command and a session the brief command; the project is the repository\'s folder name', () => {
  const prog = asProgram(program('C:/git'))
  const [wave, , , session] = prog.steps as [Program['steps'][number], never, never, Program['steps'][number]]
  assert.match(commandFor(wave, prog), /^npm run engine -- wave /)
  assert.match(commandFor(session, prog), /^npm run engine -- brief /)
  assert.match(sessionCommand(session, prog), /--repo C:\/git\/mardiGras-live-key /)
  assert.equal(projectFor(prog), 'mardiGras')
})

test('a session prints every option it names as the engine takes it; a flag set false prints nothing; claude and codex differ only in --on', () => {
  const opts = { model: 'sonnet', effort: 'medium', readOnly: true, web: true, name: 'Notices', fallback: false, wait: true, timeoutMin: 90 }
  const make = (on: string) => asProgram(program('C:/git', { steps: [{ id: 'S', kind: 'session', branch: 'data-6', brief: 'b.md', on, cap: 4, ...opts }] }))
  const claude = make('claude')
  const cmd = sessionCommand(claude.steps[0] as Program['steps'][number], claude)
  assert.match(cmd, /^npm run engine -- brief b\.md --on claude --repo \S+ --cap 4 --model sonnet --effort medium --read-only --web --name Notices --wait --timeout-min 90$/)
  assert.doesNotMatch(cmd, /--fallback/)
  const codex = make('codex')
  assert.equal(sessionCommand(codex.steps[0] as Program['steps'][number], codex), cmd.replace('--on claude', '--on codex'))
})

test('a wave prints the run options it names after its own, in the table\'s order', () => {
  const prog = asProgram(program('C:/git', { steps: [{ id: 'A', kind: 'wave', tasks: '1', branch: 'a', cap: 3, builds: 'codex', commit: 'controller', fallback: true, timeoutMin: 45, then: 'pr', needs: [] }] }))
  assert.match(waveCommand(prog.steps[0] as Program['steps'][number], prog), / --cap 3 --builds codex --commit controller --fallback --timeout-min 45 --then pr$/)
})

test("done: writes the developer's word with who and when; saying it again says already and exits 0; a wave is refused", () => {
  const w = world()
  w.write(program(w.root))
  w.put()
  const first = w.cli(['done', 'sweep', 'drill', '--text', 'flew it'])
  assert.equal(first.code, 0)
  assert.match(first.out, /done sweep\/drill: version \d+ \(project mardiGras\)/)
  const db = open(w.records)
  const got = get(db, { project: 'mardiGras', kind: 'done', name: 'sweep/drill' })
  assert.ok(got && got.form === 'versioned')
  assert.equal(got.heads[0]?.meta.who, 'dev')
  assert.equal(got.heads[0]?.body, 'flew it')
  assert.equal(typeof got.heads[0]?.at, 'number')
  const before = db.prepare('select count(*) as n from records').get()
  db.close()
  const again = w.cli(['done', 'sweep', 'drill'])
  assert.equal(again.code, 0)
  assert.match(again.out, /already said done/)
  const db2 = open(w.records)
  assert.deepEqual(db2.prepare('select count(*) as n from records').get(), before, 'nothing was written')
  db2.close()
  const refused = w.cli(['done', 'sweep', 'SW-A'])
  assert.equal(refused.code, 2)
  assert.match(refused.err, /done when its pull request is merged/)
  assert.equal(w.cli(['done', 'sweep', 'key']).code, 2)
  assert.equal(w.cli(['done', 'sweep', 'nope']).code, 2)
  assert.equal(w.cli(['done', 'nothing', 'drill']).code, 2)
})

test('rule: writes a ruling that unlocks a step needing it; a second rule on the name writes over the first; no words is refused', () => {
  const w = world(gh([merged(3, 'sweep-a')]))
  w.write(program(w.root))
  w.put()
  w.cli(['done', 'sweep', 'drill'])
  assert.match(w.cli(['status', 'sweep']).out, /rule on "D-7"; SW-B is ready but for it\n {6}npm run conduct -- rule sweep D-7 --text <words>/)
  assert.equal(w.cli(['rule', 'sweep', 'D-7']).code, 2)
  const r = w.cli(['rule', 'sweep', 'D-7', '--text', 'use the long form'])
  assert.equal(r.code, 0)
  assert.match(r.out, /ruling D-7: version \d+/)
  assert.match(w.cli(['status', 'sweep']).out, /May start now\n(.*\n)* {2}SW-B\n/)
  assert.equal(w.cli(['rule', 'sweep', 'D-7', '--text', 'use the short form']).code, 0)
  const db = open(w.records)
  const got = get(db, { project: 'mardiGras', kind: 'ruling', name: 'D-7' })
  assert.ok(got && got.form === 'versioned')
  assert.equal(got.heads.length, 1)
  assert.equal(got.heads[0]?.body, 'use the short form')
  db.close()
})

test('dry: prints calls, minutes, window points, sittings and earliest finish, each with its source, and says it is rough', () => {
  const w = world(gh([merged(3, 'sweep-a')]))
  w.write(program(w.root))
  w.put()
  const d = w.cli(['dry', 'sweep'])
  assert.equal(d.code, 0, d.err)
  assert.match(d.out, /Left: drill, SW-B, key/)
  // SW-B is one task and names no vendor; the session has no figure.
  assert.match(d.out, /calls\s+5 to 10\n\s+source: queryModule recorded waves/)
  assert.match(d.out, /not said: no figure \(the step names no vendor in builds or on\) \(SW-B, key\)/)
  assert.match(d.out, /Sittings for you: 4\n.*merges 2 \(SW-B, key\); your steps 1 \(drill\); rulings 1 \(D-7\); answers 0/)
  assert.match(d.out, /chain: drill -> SW-B/)
  assert.match(d.out, /source: .*merge-waits probe 12-14-26/)
  assert.match(d.out, /rough figure from few runs/)
  // Every figure line is followed by its source.
  for (const head of ['calls', 'minutes']) assert.match(d.out, new RegExp(`  ${head} .*\\n\\s+source: \\S`))
})

test('dry: a program with every step done says nothing is left; an unknown program is refused', () => {
  const w = world(gh([merged(3, 'sweep-a'), merged(4, 'sweep-b'), merged(5, 'live-key')]))
  w.write(program(w.root, { steps: [{ id: 'SW-A', kind: 'wave', tasks: 'SW1', branch: 'sweep-a', cap: 5, needs: [] }] }))
  w.put()
  const d = w.cli(['dry', 'sweep'])
  assert.equal(d.code, 0)
  assert.match(d.out, /Nothing is left/)
  assert.doesNotMatch(d.out, /source:/)
  const none = w.cli(['dry', 'nope'])
  assert.equal(none.code, 2)
  assert.match(none.err, /no program nope/)
})

test('usage: no command, an unknown command and a wrong option are exit 2; --help is not; a read makes no file', () => {
  const w = world()
  assert.equal(w.cli([]).code, 2)
  assert.equal(w.cli(['frobnicate']).code, 2)
  assert.equal(w.cli(['status']).code, 2)
  assert.equal(w.cli(['status', 'sweep', '--bogus']).code, 2)
  assert.equal(w.cli(['status', 'sweep']).code, 2, 'no records file, no program')
  assert.equal(fs.existsSync(w.records), false)
  assert.equal(w.cli(['--help']).code, 0)
})

// ---------- the package's boundaries, read from its source ----------

const SRC = path.join(import.meta.dirname, '..', 'src')
const sources = (): { file: string; text: string }[] => fs.readdirSync(SRC).filter((f) => f.endsWith('.ts')).map((file) => ({ file, text: fs.readFileSync(path.join(SRC, file), 'utf8') }))
const code = (text: string): string => text.replace(/^\s*\/\/.*$/gm, '')

test('only facts.ts starts a process, and it starts gh alone', () => {
  const users = sources().filter((s) => /child_process/.test(code(s.text)))
  assert.deepEqual(users.map((u) => u.file), ['facts.ts'])
  assert.deepEqual(code(users[0]?.text ?? '').match(/\bspawn\w*\(/g), ['spawnSync('])
  assert.deepEqual(code(users[0]?.text ?? '').match(/spawnSync\('[^']*'/g), ["spawnSync('gh'"])
})

test('the conductor imports records/ and never engine/ or server/', () => {
  for (const s of sources()) {
    const imports = [...code(s.text).matchAll(/^\s*(?:import|export)\b[^'"\n]*from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1] as string)
    assert.ok(imports.length > 0 || s.file === 'known.ts' || s.file === 'checks.ts' || s.file === 'costs.ts' || s.file === 'program.ts', `${s.file} has imports`)
    for (const spec of imports) {
      assert.ok(!/(^|\/)(engine|server)(\/|$)/.test(spec), `${s.file} imports ${spec}`)
      assert.ok(spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../../records/src/'), `${s.file} imports ${spec}`)
    }
  }
})

// ---------- the command printed for a stopped run ----------

const answer = (over: Partial<Extract<QueueItem, { kind: 'answer' }>>): Extract<QueueItem, { kind: 'answer' }> => ({ kind: 'answer', step: 'A', runId: 'en_x', asks: [], died: false, returned: false, how: 'capped', next: null, stopPoint: null, text: '', ...over })
const WAVE = 'npm run engine -- wave ...'
const C = 'npm run engine -- continue en_x'

test('continueLines: a died run is cleared on the developer\'s word, then the wave command; never continued', () => {
  const l = continueLines(answer({ died: true, how: 'died' }), WAVE)
  assert.equal(l.length, 2)
  assert.match(l[0] as string, /^npm run engine -- clear en_x --release .*developer's word/)
  assert.equal(l[1], `then start it again: ${WAVE}`)
  assert.ok(!l.join('\n').includes('continue'))
})

test('continueLines: after a review that died, or a run that died over finished work, the step is not started again', () => {
  for (const [over, why] of [[{ isReview: true as const }, /the review is then made again by hand/], [{ before: { runId: 'en_w', complete: true } }, /run en_w before it is complete/], [{ before: { runId: 'en_w', complete: false } }, /whether run en_w before it is complete is not known/]] as const) {
    const l = continueLines(answer({ died: true, how: 'died', ...over }), WAVE)
    assert.equal(l.length, 1)
    assert.match(l[0] as string, /^npm run engine -- clear en_x --release   \(.*developer's word.*\)$/)
    assert.match(l[0] as string, why)
  }
})

test('continueLines: capped gets --cap; the other ends that are not returned continue bare', () => {
  assert.deepEqual(continueLines(answer({ how: 'capped' }), WAVE), [`${C} --cap <n>`])
  for (const how of ['broke', 'interrupted', 'threw', 'unkept']) assert.deepEqual(continueLines(answer({ how }), WAVE), [C], how)
})

test('continueLines: returned stopped at a point an answer goes to takes --answer', () => {
  assert.deepEqual(continueLines(answer({ returned: true, how: 'stopped', next: 'answer', stopPoint: 'reviewer' }), WAVE), [`${C} --answer <text>`])
})

test('continueLines: a ruler that escalated takes a decision for each finding, never --answer', () => {
  for (const stopPoint of ['ruler-concerns', 'ruler-review']) {
    assert.deepEqual(continueLines(answer({ returned: true, how: 'stopped', next: 'answer', stopPoint }), WAVE), [`${C} --decide "<item>=<fix|stands|verified>:<reason>"   (once for each finding, all of them at once)`])
  }
})

test('continueLines: stopped at a fixer round, or at no point, takes its answer in --args, never --answer', () => {
  for (const stopPoint of ['fixer-r2', null]) {
    const l = continueLines(answer({ returned: true, how: 'stopped', next: 'answer', stopPoint }), WAVE)
    assert.equal(l.length, 1)
    assert.match(l[0] as string, new RegExp(`^${C} --args <file>`))
    assert.ok(!l[0]?.includes('--answer'))
  }
})

test('continueLines: a branch review stopped at a question takes its answer in --args, wherever it stopped', () => {
  for (const stopPoint of ['fixer', 'reviewer', 'precondition', 'ruler', 're-review']) {
    assert.deepEqual(continueLines(answer({ returned: true, how: 'stopped', next: 'answer', stopPoint, isReview: true }), WAVE), [`${C} --args <file>   (the answer goes in that file: stopped at ${stopPoint})`])
  }
})

// next adjudicate and fresh-review: engine/src/reader.ts and planOf in engine/src/continue.ts, read 12-23-26.
test('continueLines: a review goes on by a command the engine takes, with a word on the head to name', () => {
  const way = (next: string, review?: { why: string; args: 'same' | 'new' | 'either'; head: string | null }): string[] => continueLines(answer({ returned: true, how: 'stopped', next, ...(review ? { review } : {}) }), WAVE)
  const R2 = '2'.repeat(40)
  assert.deepEqual(way('fresh-review', { why: 'w', args: 'same', head: null }), [C])
  assert.deepEqual(way('fresh-review', { why: 'w', args: 'new', head: R2 }), [`${C} --args <file>   (the file names the branch's head: 222222222222, or a newer one)`])
  assert.deepEqual(way('fresh-review', { why: 'w', args: 'new', head: null }), [`${C} --args <file>   (the file names the branch's head)`])
  const both = [`${C}   (while the branch is at the head that run's args name)`, `${C} --args <file>   (once it is past it: the file names the branch's head)`]
  assert.deepEqual(way('fresh-review', { why: 'w', args: 'either', head: null }), both)
  assert.deepEqual(way('fresh-review'), both)
  // Minors alone ran no fix pass, so bare is enough, unless its args are gone or the branch has moved.
  const minors = (args: 'same' | 'new' | 'either', head: string | null): string[] => continueLines(answer({ returned: true, how: 'stopped', next: 'fresh-review', stopPoint: 'minorsOnly', review: { why: 'w', args, head } }), WAVE)
  for (const args of ['same', 'either'] as const) assert.deepEqual(minors(args, null), [C], args)
  assert.deepEqual(minors('new', null), [`${C} --args <file>   (the file names the branch's head)`])
  // One that left findings is ruled on first, and never continued bare.
  for (const review of [undefined, { why: 'w', args: 'same' as const, head: null }]) {
    const l = way('adjudicate', review)
    assert.match(l[0] ?? '', /^npm run engine -- wait en_x .*rule on/)
    assert.deepEqual(l.slice(1), [`${C} --args <file>   (once the branch has a new head, named in that file)`])
  }
})

test('continueLines: next new-wave continues without --answer; next nothing is refused by continue, so the wave command again; rule and fresh-review continue bare', () => {
  assert.deepEqual(continueLines(answer({ returned: true, how: 'parked', next: 'new-wave' }), WAVE), [C])
  assert.deepEqual(continueLines(answer({ returned: true, how: 'stopped', next: 'new-wave', stopPoint: 'reviewer' }), WAVE), [C])
  assert.deepEqual(continueLines(answer({ returned: true, how: 'parked', next: 'nothing' }), WAVE), [WAVE])
  assert.deepEqual(continueLines(answer({ returned: true, how: 'parked', next: 'rule' }), WAVE), [C])
  assert.deepEqual(continueLines(answer({ returned: true, how: 'stopped', next: 'fresh-review', stopPoint: 'minorsOnly' }), WAVE), [C])
})
