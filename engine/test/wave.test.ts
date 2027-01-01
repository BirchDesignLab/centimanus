// The wave command's parts: what it is given, the kit installed and asked for the wave's args,
// what is said when a run ends, what is done with a wave that came out complete, and a kit that
// says for itself which roles it calls.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { linkId } from '../src/bring.ts'
import { decisionIn, planOf } from '../src/continue.ts'
import type { Prior } from '../src/continue.ts'
import { DISPATCH_FILE, declaredDispatch } from '../src/kit.ts'
import { afterWave, buildWave, ensureKit, installedKit, parseWave, whatNow } from '../src/wave.ts'
import { FIXTURES, KIT_INSTALLED, repo, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { ART, R1, UNWRITTEN, approved, left, unwritten } from './review-shape.ts'

const KIT = path.join(FIXTURES, 'kit')
const PLAN = '# The plan\n\n### Task 1: Add the widget\n\nDo it.\n\n### Task 2: Wire the widget\n\nThen this.\n'

// A checkout with the fixture kit installed as install.mjs leaves it, and a stand-in wave script.
function withKit(): Repo & { plan: string } {
  const r = repo()
  fs.cpSync(KIT_INSTALLED, installedKit(r.dir), { recursive: true })
  fs.writeFileSync(path.join(installedKit(r.dir), 'sdd-wave.js'), "export const meta = { name: 'sdd-wave' }\nreturn null\n")
  const plan = path.join(r.dir, 'sandbox', 'plan.md')
  fs.writeFileSync(plan, PLAN)
  return { ...r, plan }
}

// ---------- what it is given ----------
test('a wave names its plan, tasks and repo; the rest has defaults, and run\'s own options pass through', () => {
  const o = parseWave(['--plan', 'p.md', '--task', '3,4', '--repo', 'r', '--cap', '40', '--fallback', '--add-dir', '--odd', '--timeout-min', '45'], { CENTIMANUS_KIT: 'k' }, 1_000_000)
  assert.equal(o.plan, path.resolve('p.md'))
  assert.equal(o.repo, path.resolve('r'))
  assert.deepEqual([o.tasks, o.name, o.retries, o.then, o.kit], ['3,4', `w${(1_000_000).toString(36)}`, 1, null, path.resolve('k')])
  assert.deepEqual(o.rest, ['--cap', '40', '--fallback', '--add-dir', '--odd', '--timeout-min', '45'], 'a value that begins with dashes stays with its option')
  const named = parseWave(['--plan', 'p.md', '--task', '1', '--repo', 'r', '--name', 'pagesB2', '--kit', 'x', '--retries', '0', '--then', 'pr', '--budget', 'lean', '--commit', 'controller', '--carries', 'own only lib/'], {})
  assert.deepEqual([named.name, named.kit, named.retries, named.then, named.budget, named.commit, named.carries], ['pagesB2', path.resolve('x'), 0, 'pr', 'lean', 'controller', 'own only lib/'])
})

test('a wave is refused for what it cannot be given', () => {
  const base = ['--plan', 'p.md', '--task', '1', '--repo', 'r']
  assert.throws(() => parseWave(['--task', '1', '--repo', 'r'], {}), /usage: npm run engine -- wave/)
  assert.throws(() => parseWave(['--plan', 'p.md', '--task', '1;2', '--repo', 'r'], {}), /task names joined by commas/)
  // A task's name is the kit's to take or refuse: a plan may head its tasks SW1, SW2.
  assert.equal(parseWave(['--plan', 'p.md', '--task', 'SW1,SW2', '--repo', 'r'], {}).tasks, 'SW1,SW2')
  assert.throws(() => parseWave([...base, '--then', 'merge'], {}), /--then must be push or pr/)
  assert.throws(() => parseWave([...base, '--cwd', 'x'], {}), /--cwd is not taken/)
  assert.throws(() => parseWave([...base, '--args', 'x'], {}), /--args is not taken/)
  assert.throws(() => parseWave([...base, '--retries', '9'], {}), /--retries must be/)
  assert.throws(() => parseWave([...base, '--name', 'a b'], {}), /--name must be/)
})

// ---------- the kit ----------
test('a kit already installed in the repo is used as it is; one that is not is installed from the kit named', async () => {
  const r = withKit()
  const said: string[] = []
  assert.equal(await ensureKit({ kit: null, repo: r.dir }, (l) => said.push(l)), path.join(installedKit(r.dir), 'sdd-wave.js'))
  assert.equal(said.length, 0)
  const bare = repo()
  await assert.rejects(ensureKit({ kit: null, repo: bare.dir }, () => {}), /none is named to install from: name the kit's folder with --kit <dir> or CENTIMANUS_KIT/)
  await assert.rejects(ensureKit({ kit: tmp('not-a-kit-'), repo: bare.dir }, () => {}), /has no scripts\/install\.mjs/)
  // A kit whose installer does what install.mjs says it does: --for <repo> leaves <repo>/.claude/sdd-kit.
  const kit = tmp('kit-src-')
  fs.mkdirSync(path.join(kit, 'scripts'))
  fs.writeFileSync(path.join(kit, 'scripts', 'install.mjs'), "import fs from 'node:fs'\nimport path from 'node:path'\nconst repo = process.argv[process.argv.indexOf('--for') + 1]\nconst to = path.join(repo, '.claude', 'sdd-kit')\nfs.mkdirSync(to, { recursive: true })\nfs.writeFileSync(path.join(to, 'sdd-wave.js'), '')\n")
  assert.equal(await ensureKit({ kit, repo: bare.dir }, (l) => said.push(l)), path.join(installedKit(bare.dir), 'sdd-wave.js'))
  assert.match(said.join('\n'), /the kit was installed in/)
  // An installer that leaves nothing is said, not believed.
  fs.writeFileSync(path.join(kit, 'scripts', 'install.mjs'), "console.error('no profile for this repo')\nprocess.exit(2)\n")
  await assert.rejects(ensureKit({ kit, repo: repo().dir }, () => {}), /could not be installed.*no profile for this repo/)
})

test("the wave's args are built by the kit's own builder, in a work folder of the wave's own inside the repo", async () => {
  const r = withKit()
  const said: string[] = []
  const o = parseWave(['--plan', r.plan, '--task', '1,2', '--repo', r.dir, '--name', 'w1', '--kit', KIT], {})
  const file = await buildWave(o, (l) => said.push(l))
  assert.equal(path.resolve(path.dirname(file)), path.join(r.dir, 'sandbox', 'sdd', 'plan-w1'))
  const args = JSON.parse(fs.readFileSync(file, 'utf8')) as { wave: string; tasks: Array<{ task: number }>; workDir: string; base: string }
  assert.deepEqual([args.wave, args.tasks.map((t) => t.task), args.base], ['w1', [1, 2], r.head])
  assert.equal(path.resolve(args.workDir), path.join(r.dir, 'sandbox', 'sdd', 'plan-w1'), 'never under the home folder')
  assert.deepEqual(said.filter((l) => l.startsWith('task ')), ['task 1: Add the widget', 'task 2: Wire the widget'])
  await assert.rejects(buildWave({ ...o, kit: null }, () => {}), /name the kit's folder with --kit <dir> or CENTIMANUS_KIT/)
  await assert.rejects(buildWave({ ...o, plan: path.join(r.dir, 'none.md') }, () => {}), /the plan does not exist/)
  await assert.rejects(buildWave({ ...o, kit: tmp('not-a-kit-') }, () => {}), /has no scripts\/sdd-args\.mjs/)
})

// ---------- what is said when a run ends ----------
const prior: Prior = {
  runId: 'en_p', runDir: path.join('runs', 'en_p'), script: 'sdd-wave.js', scriptHash: null, cwd: 'repo', cap: 20, paid: 4, how: 'returned', next: 'answer', outcome: null,
  args: null, seatMap: null, launch: null, result: null, results: new Map(), failed: 0,
}

test('a stop says where, what it asks, and the command that answers it', () => {
  // The shape is a real run's result (12-14-26): a wave stopped at its implementer with two questions.
  const p: Prior = { ...prior, outcome: { what: 'stopped', stopPoint: 'implementer', task: 12, questions: 2, escalated: 0, parked: 0 }, result: { status: 'stopped', stop: { task: 12, stopped: 'implementer', questions: ['May I edit line 29?', 'Is the period kept?'] } } }
  assert.deepEqual(whatNow(p), ['stopped at task 12, at implementer', '  it asks: May I edit line 29?', '  it asks: Is the period kept?', 'to go on: npm run engine -- continue en_p --answer "<your answer>"'])
  const dirty: Prior = { ...prior, outcome: { what: 'stopped', stopPoint: 'precondition:ruler-review', task: 8, problem: 'ruler-review: tree dirty', questions: 0, escalated: 0, parked: 0 }, result: { stop: {} } }
  assert.deepEqual(whatNow(dirty).slice(0, 2), ['stopped at task 8, at precondition:ruler-review', '  it says: ruler-review: tree dirty'])
  const fixer: Prior = { ...prior, outcome: { what: 'stopped', stopPoint: 'fixer-r1', task: 11, questions: 0, escalated: 0, parked: 7 }, result: { stop: {} } }
  assert.match(whatNow(fixer).join('\n'), /0 escalated and 7 parked item\(s\) are in .*result\.json\nto go on, with a ruling on each item written into the args: npm run engine -- continue en_p --args <file>/)
  // The same stop, when a call failed in the run: going on makes that call again, with no answer.
  assert.match(whatNow({ ...fixer, failed: 1 }).at(-1) ?? '', /^1 call\(s\) failed in it; going on makes only those again: npm run engine -- continue en_p$/)
})

test('a stop of a ruler prints the decision that each finding takes, by its item, and the engine takes what was printed', () => {
  const at = (stopPoint: string, ...items: string[]): Prior => ({ ...prior, root: 'sdd-wave', args: {}, outcome: { what: 'stopped', stopPoint, task: 2, questions: 0, escalated: items.length, parked: 0 }, result: { status: 'stopped', stop: { task: 2, stopped: stopPoint, escalated: items.map((item) => ({ item, text: 't' })) } } })
  const go = 'to go on, every finding decided: npm run engine -- continue en_p'
  for (const stopPoint of ['ruler-concerns', 'ruler-review']) {
    const said = whatNow(at(stopPoint, '[spec:S1]', 'IC1')).at(-1) as string
    assert.equal(said, `${go} --decide "spec:S1=<fix|stands|verified>:<reason>" --decide "IC1=<fix|stands|verified>:<reason>"`)
    const decisions = [...said.matchAll(/--decide "([^"]*)"/g)].map((m) => decisionIn((m[1] as string).replace('<fix|stands|verified>:<reason>', 'fix:a reason')))
    assert.ok('args' in planOf('sdd-wave', at(stopPoint, '[spec:S1]', 'IC1'), { answers: [], decisions, head: null }))
  }
  // A name that is no plain word is a model's, and goes on no command line.
  assert.equal(whatNow(at('ruler-review', 'IC1', 'a" & del b')).at(-1), `${go} --decide "<item>=<fix|stands|verified>:<reason>"   (once for each finding)`)
  // With nothing named, --decide would be refused.
  assert.match(whatNow(at('ruler-review')).at(-1) ?? '', /--answer "<your answer>"$/)
})

// #110: a brief whose seat said what it left is said so, with both ways on.
test('a brief that left part of its brief says what it left, how to go on with it, and that its work can be taken as it is', () => {
  const p: Prior = { ...prior, script: 'brief.js', outcome: { what: 'stopped', stopPoint: 'LEFT', problem: 'the small towns', questions: 0, escalated: 0, parked: 0 }, result: 'Did some.\nLEFT: the small towns' }
  assert.deepEqual(whatNow(p), [
    'returned with part of the brief not done',
    '  left: the small towns',
    'to go on with what is left: npm run engine -- continue en_p --answer "go on with what is left"',
    'or take what is done as it is: its work is committed, so open its pull request',
  ])
})

test('a parked task, a cap, an ending that was not a return, and a complete run each say their own', () => {
  const parked: Prior = { ...prior, next: 'new-wave', outcome: { what: 'parked', task: 13, parked: 3 } }
  assert.deepEqual(whatNow(parked), [`task 13 is parked with 3 item(s) to rule on: ${path.join('runs', 'en_p', 'result.json')}`, 'to run the tasks not done, leaving it parked: npm run engine -- continue en_p'])
  assert.deepEqual(whatNow({ ...prior, how: 'capped', next: null }), ['it ended at its cap of 20 paid attempt(s). To go on with more: npm run engine -- continue en_p --cap <n>'])
  assert.deepEqual(whatNow({ ...prior, how: 'interrupted', next: null, reason: 'No room. Go on from this run after noon' }), ['it ended interrupted: No room. Go on from this run after noon', `to go on from where it was: npm run engine -- continue ${prior.runId}`])
  assert.deepEqual(whatNow({ ...prior, how: 'threw', next: null }), ['it ended threw. To go on from where it was: npm run engine -- continue en_p'])
  assert.deepEqual(whatNow({ ...prior, next: 'nothing', outcome: { what: 'complete', head: 'abcdef1234567890' } }), ['complete, at HEAD abcdef123456'])
  assert.deepEqual(whatNow({ ...prior, next: null }), [], 'a script with no reader: nothing is claimed of it')
})

test('what a review came to is said: the reason, the counts, the stray file, and the way on', () => {
  const RESULT = path.join('runs', 'en_p', 'result.json')
  const go = 'npm run engine -- continue en_p'
  const R2 = '2'.repeat(40)
  const AGAIN = 'it is paid for again and can end the same way: if it does with the branch as it is, look at how the review is set up'
  assert.deepEqual(whatNow(unwritten), ['not approved: a fresh review is needed', `  why: ${UNWRITTEN}`, `to run it again fresh, with nothing answered from this run: ${go}`, AGAIN])
  assert.deepEqual(whatNow(left), [
    'not approved: 3 finding(s) left after the review, 2 of them critical or important',
    `  it reports a stray artifact, which stands for no approval and is to be deleted: ${ART}`,
    `rule on each: ${RESULT}`,
    `once the branch has a new head, review that one, named in the args: ${go} --args <file>`,
  ])
  // How many block is said only when it is known.
  assert.equal(whatNow({ ...left, outcome: { what: 'stopped', head: R1, residual: 1 } })[0], 'not approved: 1 finding(s) left after the review')
  // A fix pass is named only when it left a commit, and then no bare continue is offered for a failed call.
  const failed = whatNow({ ...left, failed: 1 })
  assert.ok(failed.some((l) => /^1 call\(s\) failed in it/.test(l)), failed.join('\n'))
  for (const p of [{ ...left, failed: 1, result: { fixCommits: [{ sha: R2 }] } }, { ...left, failed: 1, outcome: { ...left.outcome, head: R2 } }]) {
    const said = whatNow(p)
    assert.match(said[0] ?? '', /left after the one fix pass/)
    assert.ok(!said.some((l) => l.endsWith(go)), said.join('\n'))
  }
  // The command printed is one that works: with the branch past the args' head, the bare one is refused.
  for (const p of [{ ...unwritten, outcome: { ...unwritten.outcome, head: R2 } }, { ...unwritten, outcome: { ...unwritten.outcome, checkedOut: R2 } }]) {
    const said = whatNow(p)
    assert.ok(said.includes(`to run it fresh on 222222222222, write the args with that head: ${go} --args <file>`), said.join('\n'))
    assert.ok(!said.some((l) => l.endsWith(go)), said.join('\n'))
  }
  // A sha that is not whole is one of the things wrong with the result. It does not say the branch moved.
  assert.ok(whatNow({ ...unwritten, outcome: { ...unwritten.outcome, head: 'abc1234' } }).includes(`to run it again fresh, with nothing answered from this run: ${go}`))
  const minors = whatNow({ ...unwritten, outcome: { what: 'stopped', stopPoint: 'minorsOnly', residual: 2, residualBlocking: 0 } })
  assert.deepEqual(minors.slice(0, 2), ['not approved: a fresh review is needed', `  2 minor finding(s) to file, and no fix pass ran: ${RESULT}`])
  assert.deepEqual(whatNow({ ...approved, outcome: { what: 'complete', head: R1, residual: 0 } }), ['complete: the review approves 111111111111, and no commit after it'])
  assert.deepEqual(whatNow({ ...approved, outcome: { what: 'complete', head: R1, residual: 2 } }), ['complete: the review approves 111111111111, and no commit after it', `  2 minor finding(s) left, which stop nothing: ${RESULT}`])
  // A stop says a stray file too.
  assert.ok(whatNow({ ...approved, next: 'answer', outcome: { what: 'stopped', stopPoint: 'ruler', strayArtifact: ART } }).some((l) => l.includes(`stray artifact, which stands for no approval and is to be deleted: ${ART}`)))
  // A review's answer goes in the args: --answer is refused for it.
  assert.equal(whatNow({ ...approved, next: 'answer', outcome: { what: 'stopped', stopPoint: 'reviewer' } }).at(-1), `to go on, with your answer written into the args: ${go} --args <file>`)
  assert.deepEqual(whatNow({ ...approved, next: null, unread: true }), [`the review returned a result that cannot be read, so it is not an approval: ${RESULT}`, `to run it again fresh, with nothing answered from this run: ${go}`, AGAIN])
})

// ---------- a wave that came out complete ----------
test('--then pushes the commit that was looked through, and with pr opens a pull request; it never merges, and says what it could not do', async () => {
  const ran: string[] = []
  const sha = 'a'.repeat(40)
  const ok = (cmd: string, args: string[]) => {
    ran.push([cmd, ...args].join(' '))
    return { status: 0, out: args[0] === 'rev-parse' ? sha : cmd === 'git' && args[0] === 'branch' ? 'lane-a' : cmd === 'gh' ? 'Creating pull request\nhttps://example.invalid/pull/7' : '' }
  }
  const said: string[] = []
  const held = (at: string, branch: string) => {
    ran.push(`held ${at} ${branch}`)
    return null
  }
  const o = { say: (l: string) => said.push(l), run: ok, held }
  const push = ['git branch --show-current', 'git rev-parse HEAD', `held ${sha} lane-a`, `git push --no-follow-tags --recurse-submodules=no origin ${sha}:refs/heads/lane-a`, 'git branch --set-upstream-to=origin/lane-a lane-a']
  assert.equal(await afterWave({ ...o, then: 'push' }), null)
  assert.deepEqual(ran, push)
  ran.length = 0
  assert.equal(await afterWave({ ...o, then: 'pr' }), null)
  assert.deepEqual(ran, [...push, 'git rev-parse --verify refs/heads/lane-a', 'gh pr create --fill --head lane-a'])
  assert.deepEqual(said, ['pushed lane-a', 'pushed lane-a', 'opened https://example.invalid/pull/7'])
  ran.length = 0
  assert.deepEqual(await afterWave({ ...o, then: 'pr', held: () => ({ why: 'a name', lines: ['here'] }) }), { why: 'a name', lines: ['here'], pushed: false })
  assert.ok(!ran.some((l) => /push|^gh/.test(l)), ran.join('\n'))
  const says = async (over: Parameters<typeof afterWave>[0]['run']) => (await afterWave({ ...o, then: 'pr', run: over }))?.why ?? ''
  assert.match(await says((cmd, args) => (args[0] === 'push' ? { status: 1, out: 'rejected' } : ok(cmd, args))), /was not pushed: rejected/)
  assert.match(await says((cmd, args) => (cmd === 'gh' ? { status: 1, out: 'no commits' } : ok(cmd, args))), /is pushed, and no pull request was opened: no commits/)
  await assert.rejects(says(() => ({ status: 0, out: '' })), /its branch cannot be read/)
})

// ---------- a kit that says for itself ----------
test('a kit with dispatch.mjs beside its scripts is asked which roles it calls; one that says nothing usable is not believed', async () => {
  const dir = tmp('kit-says-')
  const script = path.join(dir, 'sdd-task.js')
  fs.writeFileSync(script, '')
  assert.equal(await declaredDispatch('sdd-task', script, {}), null, 'no file: the roles written in the engine are used')
  fs.writeFileSync(path.join(dir, DISPATCH_FILE), "export const dispatch = (name, args) => [{ who: name, roles: [{ role: 'implementer', labels: ['implementer'], model: args.big ? 'opus' : 'sonnet', effort: 'medium' }, { role: 'verifyHead', labels: ['verify-head-impl'], model: 'haiku' }] }]\n")
  assert.deepEqual(await declaredDispatch('sdd-task', script, { big: true }), [{ who: 'sdd-task', roles: [{ role: 'implementer', labels: ['implementer'], model: 'opus', effort: 'medium' }, { role: 'verifyHead', labels: ['verify-head-impl'], model: 'haiku' }] }])
  assert.equal(await declaredDispatch(null, script, {}), null, 'a script that is not the kit\'s is not asked')
  for (const [i, bad] of ["export const dispatch = () => [{ who: 'x', roles: [{ role: 'r', labels: 'not a list' }] }]\n", "export const dispatch = () => { throw new Error('no') }\n", 'export const other = 1\n', "export const dispatch = () => []\n"].entries()) {
    const d = tmp(`kit-bad-${i}-`)
    fs.writeFileSync(path.join(d, 'sdd-task.js'), '')
    fs.writeFileSync(path.join(d, DISPATCH_FILE), bad)
    assert.equal(await declaredDispatch('sdd-task', path.join(d, 'sdd-task.js'), {}), null, bad)
  }
})

// ---------- the command ----------
// The seat map names a seat the engine does not have, so the run stops at precondition: nothing
// is paid for, whatever is installed on the machine.
test('the wave command installs nothing it does not need, builds the args, launches the run, and stops before anything is paid for', () => {
  const r = withKit()
  const seats = path.join(r.dir, 'sandbox', 'seats.json')
  fs.writeFileSync(seats, JSON.stringify({ default: { seat: 'nope', model: 'm', effort: 'high' } }))
  const main = path.join(import.meta.dirname, '..', 'src', 'main.ts')
  const got = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', main, 'wave', '--plan', r.plan, '--task', '1', '--repo', r.dir, '--cap', '5', '--name', 'w1', '--kit', KIT, '--seats', seats, '--then', 'push'], { encoding: 'utf8', env: { ...process.env, CENTIMANUS_DATA: r.data }, timeout: 60_000 })
  assert.equal(got.status, 1, got.stdout + got.stderr)
  assert.match(got.stdout, /task 1: Add the widget/)
  assert.match(got.stderr, /names a seat that does not exist: "nope"/)
  assert.ok(fs.existsSync(path.join(r.dir, 'sandbox', 'sdd', 'plan-w1')), 'the args were built')
  assert.doesNotMatch(got.stdout, /pushed/, 'nothing is pushed for a wave that did not come out complete')
})

// ---------- the task names the kit takes ----------
test("a task's name is the kit's own rule, each name alone, and a repeat is refused before anything is built", () => {
  const tasks = (t: string) => parseWave(['--plan', 'p.md', '--task', t, '--repo', 'r'], {}).tasks
  for (const ok of ['SW1', '7', 'a.b-c_d', '1,2,SW3', 'x'.repeat(40), 'a']) assert.equal(tasks(ok), ok)
  for (const bad of ['01', '-x', 'x-', 'x'.repeat(41), '1,,2', '1,', ',1', '.a', 'a b', '0']) {
    assert.throws(() => tasks(bad), /task names joined by commas; ".*" is not one: a name is a positive whole number, or letters/, JSON.stringify(bad))
  }
  assert.throws(() => tasks('01,2'), /"01" is not one/, 'the bad one is named')
  assert.throws(() => tasks('3,3'), /names a task twice: "3,3"/)
  assert.throws(() => tasks('sw1,SW1'), /names a task twice/, 'the kit compares them without case')
})

// ---------- the seat's time limit, told to the kit ----------
// A builder that records what it was handed and writes the args file it names.
function standInBuilder(): { kit: string; seen: string } {
  const kit = tmp('kit-build-')
  const seen = path.join(kit, 'seen.json')
  fs.mkdirSync(path.join(kit, 'scripts'))
  const src = [
    "import fs from 'node:fs'", "import path from 'node:path'", 'export function build(o) {',
    `  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(o))`, '  fs.mkdirSync(o.workDir, { recursive: true })',
    "  const argsFile = path.join(o.workDir, 'wave-args.json')", "  fs.writeFileSync(argsFile, '{}')", '  return { tasks: [], wave: { argsFile } }', '}', '',
  ]
  fs.writeFileSync(path.join(kit, 'scripts', 'sdd-args.mjs'), src.join('\n'))
  return { kit, seen }
}

test("the seat's time limit is told to the kit's builder: the run's own --timeout-min, floored, none under a minute, at most a day", async () => {
  const r = withKit()
  const { kit, seen } = standInBuilder()
  const told = async (...limit: string[]): Promise<Record<string, unknown>> => {
    fs.rmSync(seen, { force: true })
    await buildWave(parseWave(['--plan', r.plan, '--task', '1', '--repo', r.dir, '--kit', kit, ...limit], {}), () => {})
    return JSON.parse(fs.readFileSync(seen, 'utf8')) as Record<string, unknown>
  }
  assert.equal((await told()).timeoutMin, 30, 'the default of a run')
  assert.equal((await told('--timeout-min', '45.9')).timeoutMin, 45)
  assert.equal((await told('--timeout-min', '1')).timeoutMin, 1)
  assert.equal('timeoutMin' in (await told('--timeout-min', '0.5')), false)
  assert.equal((await told('--timeout-min', '5000')).timeoutMin, 1440)
  assert.equal((await told('--timeout-min', '1440')).timeoutMin, 1440)
  // What the run's own parser refuses is not the kit's to be told.
  assert.equal('timeoutMin' in (await told('--timeout-min', 'soon')), false)
})

// ---------- an installed kit older than the one named ----------
// A kit folder that says its version (scripts/lib/profile.mjs's kitVersion) and installs a manifest of it.
function sourceKit(version: string | null): string {
  const kit = tmp('kit-src-')
  fs.mkdirSync(path.join(kit, 'scripts', 'lib'), { recursive: true })
  if (version !== null) fs.writeFileSync(path.join(kit, 'scripts', 'lib', 'profile.mjs'), `export const kitVersion = () => ${JSON.stringify(version)}\n`)
  const stamped = JSON.stringify({ version: version ?? 'unknown' })
  const src = [
    "import fs from 'node:fs'", "import path from 'node:path'", "const repo = process.argv[process.argv.indexOf('--for') + 1]",
    "const to = path.join(repo, '.claude', 'sdd-kit')", 'fs.mkdirSync(to, { recursive: true })', "fs.writeFileSync(path.join(to, 'sdd-wave.js'), '')",
    `fs.writeFileSync(path.join(to, 'sdd-kit.json'), ${JSON.stringify(stamped)})`, "fs.appendFileSync(path.join(to, 'ran.log'), 'x')", '',
  ]
  fs.writeFileSync(path.join(kit, 'scripts', 'install.mjs'), src.join('\n'))
  return kit
}
const installedAt = (r: Repo, version: string | null): void => {
  const dir = installedKit(r.dir)
  fs.rmSync(path.join(dir, 'sdd-kit.json'), { force: true })
  if (version !== null) fs.writeFileSync(path.join(dir, 'sdd-kit.json'), JSON.stringify({ version }))
}
const ran = (r: Repo): boolean => fs.existsSync(path.join(installedKit(r.dir), 'ran.log'))

test('an installed kit older than the kit named is installed again and said; equal, newer, or a kit that does not say its version, is left', async () => {
  const kit = sourceKit('1.7.7')
  const older = withKit()
  installedAt(older, '1.7.1')
  const said: string[] = []
  assert.equal(await ensureKit({ kit, repo: older.dir }, (l) => said.push(l)), path.join(installedKit(older.dir), 'sdd-wave.js'))
  assert.ok(ran(older), 'the installer ran again')
  assert.deepEqual(said, [`the kit in ${installedKit(older.dir)} was 1.7.1; installed 1.7.7 from ${kit}`])

  const equal = withKit()
  installedAt(equal, '1.7.7')
  const none: string[] = []
  await ensureKit({ kit, repo: equal.dir }, (l) => none.push(l))
  assert.equal(ran(equal), false, 'the installer is not run')
  assert.deepEqual(none, [])

  const newer = withKit()
  installedAt(newer, '1.8.0')
  const one: string[] = []
  await ensureKit({ kit, repo: newer.dir }, (l) => one.push(l))
  assert.equal(ran(newer), false)
  assert.equal(one.length, 1)
  assert.match(one[0] as string, /is 1\.8\.0, newer than 1\.7\.7 in .*; it is left as it is/)

  // A kit folder with no lib/profile.mjs: its version is not known, so the install is left alone.
  const unknown = withKit()
  installedAt(unknown, '1.7.1')
  const quiet: string[] = []
  await ensureKit({ kit: sourceKit(null), repo: unknown.dir }, (l) => quiet.push(l))
  assert.equal(ran(unknown), false)
  assert.deepEqual(quiet, [])

  // An install that says no version is not known to be older either.
  const unstamped = withKit()
  installedAt(unstamped, null)
  await ensureKit({ kit, repo: unstamped.dir }, () => {})
  assert.equal(ran(unstamped), false)

  // No kit named: what is installed is used, as ever.
  const bare = withKit()
  installedAt(bare, '1.0.0')
  assert.equal(await ensureKit({ kit: null, repo: bare.dir }, () => {}), path.join(installedKit(bare.dir), 'sdd-wave.js'))
})

// A brief is a script with no reader: what is said of it is whether its calls came back, and
// --then names it as a brief, not a wave.
test('a script with no reader whose call failed says the continue command; --then names what it pushed', async () => {
  assert.deepEqual(whatNow({ ...prior, next: null, failed: 1 }), ['1 call(s) failed in it; going on makes only those again: npm run engine -- continue en_p'])
  await assert.rejects(afterWave({ then: 'push', say: () => {}, run: () => ({ status: 1, out: '' }), held: () => null, what: 'the brief' }), /^Error: the brief is complete, and its branch cannot be read, so nothing was pushed$/)
})

test('--wait goes through a wave to its run on its own, without taking the next option as its value (#55)', () => {
  const o = parseWave(['--wait', '--plan', 'p.md', '--task', '1', '--repo', 'r', '--cap', '9'], { CENTIMANUS_KIT: 'k' }, 1_000_000)
  assert.equal(o.plan.split(/[\\/]/).pop(), 'p.md')
  assert.ok(o.rest.includes('--wait'))
})

// ---------- the second folder of a pair ----------
test('the line that removes the second folder is not printed while a link in it leads out of it, but for the very one the engine made', () => {
  const [repo, folder, packages] = [tmp('engine-repo-'), tmp('engine-second-'), tmp('engine-outside-')]
  const junction = (to: string, at: string): void => fs.symlinkSync(to, at, 'junction')
  fs.writeFileSync(path.join(packages, 'one.txt'), 'one')
  fs.mkdirSync(path.join(folder, 'src'))
  junction(path.join(folder, 'src'), path.join(folder, 'inside'))
  junction(packages, path.join(folder, 'cache'))
  const cache = path.join(folder, 'cache')
  const p = {
    runId: 'en_x', runDir: repo, cwd: repo, how: 'returned', root: 'pair', pair: true, outcome: { what: 'complete' }, next: 'nothing', failed: 0, result: {},
    args: { folder, made: 'centimanus/build-x' }, results: new Map<string, unknown>([['a', null], ['b', { folder, links: { cache: linkId(cache) } }]]),
  } as unknown as Prior
  assert.match(whatNow(p).join('\n'), /worktree remove /)
  // Another one in its place, to the very same folder, is not the engine's: it can be a junction.
  fs.unlinkSync(cache)
  junction(packages, cache)
  const other = whatNow(p).join('\n')
  assert.ok(!other.includes('worktree remove') && other.includes(`cache leads to ${packages}`), other)
  // Nor is one of which nothing was kept.
  p.results.set('b', { folder, linked: ['cache'] })
  assert.ok(!whatNow(p).join('\n').includes('worktree remove'))
  p.results.set('b', { folder, links: { cache: linkId(cache) } })
  assert.match(whatNow(p).join('\n'), /worktree remove /)
  fs.mkdirSync(path.join(folder, 'lib'))
  junction(packages, path.join(folder, 'lib', 'node_modules'))
  for (const outcome of [{ what: 'complete' }, { what: 'parked' }, { what: 'stopped' }]) {
    const said = whatNow({ ...p, outcome }).join('\n')
    assert.ok(!said.includes('worktree remove'), said)
    assert.ok(said.includes(`lib/node_modules leads to ${packages}`) && !said.includes('cache leads') && !said.includes('inside leads'), said)
    assert.match(said, /take (?:it|them) off first/)
  }
  assert.deepEqual(fs.readdirSync(packages), ['one.txt'])
})
