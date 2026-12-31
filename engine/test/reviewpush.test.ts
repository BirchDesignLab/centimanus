// The review before a pull request, where it can go wrong around the run itself: what its look asks for, what
// the reviewer is told and is held to, a stop that comes late, and what is said of a commit that was approved
// and did not get out. As in wavereview.test.ts the scripts are stand-ins, the seats fakes, and nothing is
// pushed, opened or paid for.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { known } from '../../conductor/src/known.ts'
import type { Program } from '../../conductor/src/program.ts'
import { runsFor } from '../../conductor/src/runs.ts'
import { queue, stateOf } from '../../conductor/src/state.ts'
import { keepClaudeLimits } from '../src/budget.ts'
import { readPrior } from '../src/continue.ts'
import type { Prior } from '../src/continue.ts'
import { continueCommand, reviewCommand, runCommand, seams, waveCommand } from '../src/main.ts'
import { pushFile, runsDir, stopFile } from '../src/paths.ts'
import type { Runs } from '../src/review.ts'
import type { Ping } from '../src/seats/claudeping.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import type { Look } from '../src/show.ts'
import { stopRun } from '../src/stop.ts'
import { installedKit } from '../src/wave.ts'
import { limits, sh, signedIn, tmp } from './helpers.ts'
import { finding, reviewOf } from './review-shape.ts'
import { build, head, pushed, runs, setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

async function look(s: Setup, command: (argv: string[]) => Promise<number>, argv: string[]): Promise<Look> {
  s.said.length = 0
  assert.equal(await command([...argv, '--show']), 0, text(s))
  const line = s.said.find((l) => l.startsWith('{')) as string
  s.said.length = 0
  return JSON.parse(line) as Look
}
const idOf = (s: Setup, n: number): string => [...text(s).matchAll(/^run (en_\w+)$/gm)][n]?.[1] as string
const alone = (s: Setup): string[] => ['--repo', s.dir, '--plan', s.plan, '--cap', '6', '--on', 'codex']
const paidCalls = (s: Setup): number => s.claude.calls.length + s.codex.calls.length
// `act` as a line is said that begins with `at`, once.
function when(at: string, act: () => void): void {
  const was = seams.say as (l: string) => void
  let done = false
  seams.say = (l) => {
    was(l)
    if (done || !l.startsWith(at)) return
    done = true
    act()
  }
}
// `git push` and `gh` as `over` answers them; what it leaves goes the ordinary way.
function outside(over: (cmd: string, args: string[]) => ReturnType<Runs> | undefined): void {
  const was = seams.push as Runs
  seams.push = (cmd, args) => over(cmd, args) ?? was(cmd, args)
}
// What costs nothing with a commit that was approved, and what is paid for again.
const PUSH = (s: Setup): string => `git push origin ${head(s)}:refs/heads/lane`
const OPEN = 'gh pr create --base main --head lane'
const AGAIN = 'to review the branch again, which is paid for: npm run engine -- review --repo '
// Each of the words is there, after the one before it.
function inOrder(all: string, words: string[]): void {
  let at = -1
  for (const w of words) {
    const next = all.indexOf(w, at + 1)
    assert.ok(next > at, `"${w}" is not there, or not in its place:\n${all}`)
    at = next
  }
}

// ---------- the look ----------
test('a wave whose Codex seats may go to a fallback is still told what its review needs: signed out is a problem, no room a note', async () => {
  const s = setup()
  const argv = [...s.argv, '--fallback']
  seams.codexLimits = () => limits(Date.now(), 99, 10)
  const full = await look(s, waveCommand, argv)
  assert.deepEqual(full.problems, [])
  assert.ok(full.notes.some((n) => /^the review before the pull request has no room now, and is refused if it has none/.test(n)), full.notes.join('\n'))
  seams.codexLimits = () => null
  seams.signIn = { ...signedIn, proc: async (_, args) => ({ started: true, timedOut: false, ms: 1, code: args[0] === 'auth' ? 0 : 1, stdout: args[0] === 'auth' ? '{"loggedIn":true}' : '', stderr: args[0] === 'auth' ? '' : 'Not logged in\n' }) }
  const out = await look(s, waveCommand, argv)
  assert.match(out.problems.join('\n'), /^the review before the pull request: .*Codex.*Or --review none, for none$/m)
  assert.equal(await waveCommand(argv), 1, text(s))
  assert.equal(paidCalls(s), 0, 'the wave is not paid for')
})

test("a start is refused when the reviewer's vendor has another model in its row than when it was looked at, also one no seat names", async () => {
  const s = setup()
  const { digest } = await look(s, waveCommand, s.argv)
  const { brief } = VENDORS.codex.models
  const was = brief.model
  brief.model = 'gpt-another'
  try {
    assert.equal(await waveCommand([...s.argv, '--expect', digest]), 1, text(s))
  } finally {
    brief.model = was
  }
  assert.match(text(s), /not the launch that was looked at: the review before the pull request/)
  assert.equal(paidCalls(s), 0)
})

test('the look says that each run which goes on by itself may ping too', async () => {
  const s = setup()
  seams.ping = async () => assert.fail('a look makes no ping')
  const seen = await look(s, waveCommand, s.argv)
  assert.ok(seen.notChecked.includes('the review after the wave may first make one small paid Haiku call of its own, and so may each run that goes on by itself from calls that failed: none of them is counted in the cap'), seen.notChecked.join('\n'))
})

// What a start may ping for by itself is in its digest; what a run after it may ping for is a word of the look.
test("the digest says that a ping may come only for the wave's own start, not for the review after it", async () => {
  const s = setup()
  seams.ping = async () => assert.fail('a look makes no ping')
  const old = await look(s, waveCommand, s.argv)
  keepClaudeLimits(s.data, limits(Date.now(), 10, 10))
  const fresh = await look(s, waveCommand, s.argv)
  assert.deepEqual([old, fresh].map((l) => [l.notChecked.length, l.digest.endsWith('.ping')]), [[2, true], [1, false]])
  assert.match(String(fresh.notChecked[0]), /^the review after the wave may first make/)
})

test('a review by itself says the same of the runs that go on by themselves; one that is gone on from starts none, and says nothing of it', async () => {
  const s = setup()
  const says = async (command: (argv: string[]) => Promise<number>, argv: string[]): Promise<boolean> => {
    seams.ping = async () => assert.fail('a look makes no ping')
    const seen = await look(s, command, argv)
    delete seams.ping
    return seen.notChecked.includes('each run that goes on by itself from calls that failed may first make one small paid Haiku call of its own: none of them is counted in the cap')
  }
  assert.equal(await says(reviewCommand, alone(s)), true)
  const id = await byHand(s, s.base)
  assert.equal(await says(continueCommand, [id, '--then', 'pr']), false)
  s.reply = () => ({ fail: 'it broke' })
  assert.equal(await continueCommand([id, '--then', 'pr']), 3, text(s))
  assert.equal(paidCalls(s), 2)
})

test('the spending boundary: a wave and its review that fail and are gone on from pay each at most its own cap, and together what the look said', async () => {
  const s = setup()
  const argv = [...s.argv.map((a, i) => (s.argv[i - 1] === '--cap' ? '3' : a)), '--review-cap', '3', '--retries', '5']
  const { cap } = await look(s, waveCommand, argv)
  s.reply = (req) => (req.label === 'reviewer' || s.claude.calls.length < 3 ? { fail: 'it broke' } : undefined)
  assert.equal(await waveCommand(argv), 3, text(s))
  const all = runs(s)
  const paid = (root: string): number => all.filter((r) => r.p.root === root).flatMap((r) => r.lines).filter((l) => l.type === 'agent_reserved').length
  assert.deepEqual([all.length, paid('sdd-wave'), paid('branch-review'), cap], [6, 3, 3, 6], text(s))
  assert.deepEqual([paidCalls(s), s.outward], [6, []])
})

// ---------- what the review is told, and held to ----------
test("the reviewer is told which tasks the wave ran, and that what the plan's others ask for is no missing work", async () => {
  const s = setup()
  fs.appendFileSync(s.plan, '\n### Task 2: Wire it\n\nThen.\n\n### Task 3: Ship it\n\nLast.\n')
  assert.equal(await waveCommand(s.argv.map((a, i) => (s.argv[i - 1] === '--task' ? '1,2' : a))), 0, text(s))
  const line = "The wave before this review ran task 1, 2 of the plan: is all they ask for in this range? What the plan's other tasks ask for is no missing work, and no finding."
  assert.deepEqual((runs(s)[1]?.p.args as { questions: unknown }).questions, [line])
  assert.ok(s.codex.calls[0]?.prompt.includes(`\nController questions (answer each in answers, with file:line evidence):\n1. ${line}\n`), String(s.codex.calls[0]?.prompt))
  // By itself there is no wave to ask.
  assert.equal(await reviewCommand(alone(s)), 0, text(s))
  assert.match(s.codex.calls[1]?.prompt ?? '', /\n1\. This branch may be one part of the plan: which of its tasks are in this range\?$/m)
})

// A review started with `run` on args of its own, whose one call fails: what `continue` is given.
async function byHand(s: Setup, base: string, more: Record<string, unknown> = {}): Promise<string> {
  const work = path.join(s.dir, 'sandbox', 'rv')
  const args = path.join(tmp('engine-args-'), 'args.json')
  fs.writeFileSync(args, JSON.stringify({ base, head: head(s), repoDir: s.dir, branch: 'lane', workDir: work, scratchRoot: path.join(work, 's'), runLabel: 'r', planPath: s.plan, profile: { review: { artifactDir: null } }, ...more }))
  s.reply = () => (paidCalls(s) === 1 ? { fail: 'it broke' } : undefined)
  await runCommand([path.join(installedKit(s.dir), 'branch-review.js'), '--args', args, '--cwd', s.dir, '--cap', '8'])
  return idOf(s, 0)
}

test('a review of a part of the branch is no way to its push: its base is where the branch began, or before', async () => {
  const s = setup()
  const id = await byHand(s, sh(s.dir, 'rev-parse', 'HEAD~1'))
  const seen = await look(s, continueCommand, [id, '--then', 'pr'])
  assert.match(seen.problems.join('\n'), /the review reads from \w{12} on, and the branch parts from main at \w{12}/)
  assert.equal(await continueCommand([id, '--then', 'pr']), 1, text(s))
  assert.deepEqual([s.outward, paidCalls(s)], [[], 1])
  // Without --then it goes on as before, and no push is named for a part that was approved.
  assert.equal(await continueCommand([id]), 0, text(s))
  assert.doesNotMatch(text(s), /git push/)
  // From before the branch began, all of it is read.
  const t = setup()
  const older = sh(t.dir, 'rev-parse', 'main')
  sh(t.dir, 'push', '-q', 'origin', 'HEAD~1:refs/heads/main')
  assert.equal(await continueCommand([await byHand(t, older), '--then', 'pr']), 0, text(t))
  assert.deepEqual(t.outward, pushed(t))
  // It is asked once more before the push: the branch it goes into may have been set back meanwhile.
  const u = setup()
  const began = sh(u.dir, 'rev-parse', 'HEAD~1')
  sh(u.dir, 'push', '-q', 'origin', `${began}:refs/heads/main`)
  const last = await byHand(u, began)
  u.reply = () => {
    sh(u.dir, 'push', '-q', '--force', 'origin', `${u.base}:refs/heads/main`)
    return undefined
  }
  assert.equal(await continueCommand([last, '--then', 'pr']), 3, text(u))
  assert.match(text(u), /^nothing was pushed: the review reads from/m)
  assert.deepEqual(u.outward, [])
})

test('a review whose slices leave a changed file out is one of a part: it is no way to a push, and no free command is named for it', async () => {
  const two = (): Setup => {
    const s = setup()
    for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(s.dir, f), 'x\n')
    sh(s.dir, 'add', '.')
    sh(s.dir, 'commit', '-q', '-m', 'two files')
    return s
  }
  const s = two()
  const id = await byHand(s, s.base, { slices: [{ tier: 'gate', files: ['.gitignore', 'a.txt'] }] })
  assert.match((await look(s, continueCommand, [id, '--then', 'pr'])).problems.join('\n'), /1 file\(s\) that the branch changes are in none of the review's slices, the first b\.txt: it is of a part/)
  assert.equal(await continueCommand([id, '--then', 'pr']), 1, text(s))
  assert.deepEqual([s.outward, paidCalls(s)], [[], 1])
  assert.equal(await continueCommand([id]), 0, text(s))
  assert.match(text(s), /complete: the review approves/)
  assert.doesNotMatch(text(s), /git push/)
  // Slices that hold every one of them read the whole branch.
  const t = two()
  assert.equal(await continueCommand([await byHand(t, t.base, { slices: [{ tier: 'gate', files: ['.gitignore', 'a.txt'] }, { tier: 'rest', files: ['b.txt'] }] }), '--then', 'pr']), 0, text(t))
  assert.deepEqual(t.outward, pushed(t))
})

test('args named with --args are held to the whole branch too', async () => {
  const s = setup()
  const id = await byHand(s, s.base)
  const args = path.join(tmp('engine-args-'), 'other.json')
  fs.writeFileSync(args, JSON.stringify({ ...((readPrior(s.data, id) as Prior).args as object), base: sh(s.dir, 'rev-parse', 'HEAD~1') }))
  assert.match((await look(s, continueCommand, [id, '--args', args, '--then', 'pr'])).problems.join('\n'), /the review reads from/)
  assert.deepEqual((await look(s, continueCommand, [id, '--then', 'pr'])).problems, [])
})

test('--review and --review-cap are refused for a review that is gone on from, and the command that takes a vendor is named', async () => {
  const s = setup()
  const id = await byHand(s, s.base)
  for (const more of [['--review', 'claude'], ['--review', 'none'], ['--review-cap', '2']]) {
    await assert.rejects(continueCommand([id, '--then', 'pr', ...more]), /--review and --review-cap are for a wave, and run en_\w+ is itself a review.*engine -- review --repo .* --on <claude\|codex>/s, more.join(' '))
  }
  assert.equal(paidCalls(s), 1)
})

test('a wave is not reviewed when a pull request would by then go elsewhere, or when the branch has nothing over it', async () => {
  for (const [meanwhile, words] of [
    [(s: Setup) => { sh(s.dir, 'push', '-q', 'origin', 'main:next'); sh(s.dir, 'remote', 'set-head', 'origin', 'next') }, /nothing was pushed: a pull request would now go into next, and not into main/],
    [(s: Setup) => { sh(s.dir, 'push', '-q', 'origin', 'HEAD:refs/heads/main') }, /nothing was pushed: lane has no commit that main has not/],
  ] as const) {
    const s = setup()
    s.reply = (req) => {
      if (!req.label.startsWith('implementer')) return undefined
      const r = build(s)
      meanwhile(s)
      return r
    }
    assert.equal(await waveCommand(s.argv), 3, text(s))
    assert.match(text(s), words)
    assert.deepEqual([s.codex.calls.length, s.outward], [0, []])
  }
})

test('where a pull request goes stays what the look named: when it is another once the review approves, nothing is pushed and both are said', async () => {
  const ways: Record<string, (s: Setup) => Promise<() => Promise<number>>> = {
    wave: async (s) => () => waveCommand(s.argv),
    review: async (s) => () => reviewCommand([...alone(s), '--then', 'pr']),
    continue: async (s) => {
      const id = await byHand(s, s.base)
      return () => continueCommand([id, '--then', 'pr'])
    },
  }
  for (const [way, make] of Object.entries(ways)) {
    const s = setup()
    const go = await make(s)
    s.reply = (req) => {
      if (req.label !== 'reviewer') return undefined
      sh(s.dir, 'push', '-q', 'origin', 'main:next')
      sh(s.dir, 'remote', 'set-head', 'origin', 'next')
      return undefined
    }
    assert.equal(await go(), 3, `${way}: ${text(s)}`)
    assert.match(text(s), /^nothing was pushed: a pull request would now go into next, and not into main$/m, way)
    assert.deepEqual(s.outward, [], way)
  }
})

// ---------- the plan is the one that was looked at ----------
test('a plan named to continue that is not there, or is no file, is a problem in the look and at the start', async () => {
  const s = setup()
  s.reply = () => ({ fail: 'it broke' })
  assert.equal(await waveCommand([...s.argv, '--retries', '0']), 3, text(s))
  const id = idOf(s, 0)
  for (const [plan, more] of [[path.join(s.dir, 'none.md'), ['--then', 'pr']], [s.dir, ['--then', 'pr']], [s.dir, ['--then', 'pr', '--review', 'none']], [s.dir, []]] as const) {
    const argv = [id, ...more, '--plan', plan]
    const { problems } = await look(s, continueCommand, argv)
    assert.deepEqual([problems.length, problems[0]?.includes(`the plan is not there, or is no file: ${plan}`)], [1, true], problems.join('\n'))
    assert.equal(await continueCommand(argv), 1, text(s))
  }
  assert.equal(paidCalls(s), 1)
  // And for the two that name it at first.
  for (const [command, argv] of [[waveCommand, s.argv], [reviewCommand, alone(s)]] as const) {
    await assert.rejects(command([...argv.map((a) => (a === s.plan ? s.dir : a)), '--show']), /the plan does not exist, or is no file/)
  }
})

test('the review reads the plan as it was when the wave was launched, and what is said names the plan itself', async () => {
  const s = setup()
  const plan = fs.readFileSync(s.plan, 'utf8')
  s.reply = (req) => {
    if (req.label === 'reviewer') return s.codex.calls.length === 1 ? { fail: 'it broke' } : { output: JSON.stringify(reviewOf({ reviewedSha: head(s) })) }
    // The first try fails: it is the launch's own run that keeps the plan, not the one that goes on from it.
    if (s.claude.calls.length === 1) return { fail: 'it broke' }
    fs.writeFileSync(s.plan, 'another plan\n')
    return build(s)
  }
  assert.equal(await waveCommand(s.argv), 3, text(s))
  const [wave, , review, again] = runs(s).map((r) => r.p)
  const at = String((again?.args as { planPath: unknown }).planPath)
  assert.equal(path.dirname(at), wave?.runDir)
  assert.equal(fs.readFileSync(at, 'utf8'), plan)
  assert.deepEqual([wave, review, again].map((p) => p?.launch?.plan), [s.plan, s.plan, s.plan])
  const line = `npm run engine -- review --repo "${s.dir}" --plan "${s.plan}" --cap <n> --on codex`
  assert.ok(text(s).includes(`review that one: ${line}`), text(s))
  assert.ok(!text(s).includes(path.basename(at)), text(s))
  // Also in what is said of a run that goes on from that review.
  await assert.rejects(continueCommand([String(again?.runId), '--then', 'pr', '--review', 'claude']), (e: Error) => e.message.includes(`--plan "${s.plan}"`))
})

test('a run folder that has a review-plan.md already is refused: the file stays as it is, and nothing is paid for', async () => {
  for (const folder of [false, true]) {
    const s = setup()
    const runDir = path.join(s.dir, 'sandbox', 'mine')
    const mine = path.join(runDir, 'review-plan.md')
    fs.mkdirSync(folder ? mine : runDir, { recursive: true })
    if (!folder) fs.writeFileSync(mine, 'my own notes\n')
    assert.equal(await waveCommand([...s.argv, '--run-dir', runDir]), 1, text(s))
    assert.match(text(s), /already holds a kept launch with no journal \(review-plan\.md\)/)
    if (!folder) assert.equal(fs.readFileSync(mine, 'utf8'), 'my own notes\n')
    assert.deepEqual([paidCalls(s), s.outward], [0, []])
  }
})

// ---------- one notion of clean ----------
test('a file written again with other line ends is no change: what is clean for a run is clean for the push', async () => {
  const s = setup()
  const manifest = path.join(installedKit(s.dir), 'sdd-kit.json')
  fs.writeFileSync(manifest, JSON.stringify({ ...(JSON.parse(fs.readFileSync(manifest, 'utf8')) as object), version: '1.7.26' }))
  sh(s.dir, 'config', 'core.autocrlf', 'true')
  const file = path.join(s.dir, 'f.txt')
  s.reply = (req) => {
    if (!req.label.startsWith('implementer')) return undefined
    fs.writeFileSync(file, 'a\nb\n')
    sh(s.dir, 'add', 'f.txt')
    const r = build(s)
    fs.writeFileSync(file, 'a\r\nb\r\n')
    return r
  }
  assert.equal(await waveCommand(s.argv), 0, text(s))
  assert.deepEqual(s.outward, pushed(s))
})

// ---------- a stop that comes late ----------
// The command as it is typed, in a process of its own. This one waits for it, and hears nothing meanwhile.
const typed = (s: Setup, id: string): { code: number | null; out: string } => {
  const got = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'stop', id], { env: { ...process.env, CENTIMANUS_DATA: s.data }, encoding: 'utf8', timeout: 30_000, windowsHide: true })
  return { code: got.status, out: got.stdout + got.stderr }
}
const PUSHING = /its launch was at the push: the branch may be pushed already, and no pull request follows/

test('a stop during the push: no pull request follows, and both sides say so', async () => {
  // Of the wave, of the review, and of a wave that nobody reviews.
  for (const [more, n] of [[[], 0], [[], 1], [['--review', 'none'], 0]] as const) {
    const s = setup()
    let got: { code: number | null; out: string } = { code: null, out: '' }
    outside((_, args) => {
      if (args[0] === 'push') got = typed(s, idOf(s, n))
      return undefined
    })
    assert.equal(await waveCommand([...s.argv, ...more]), 3, text(s))
    assert.equal(got.code, 0, got.out)
    assert.match(got.out, PUSHING)
    assert.deepEqual(s.outward.map((l) => l.split(' ').slice(0, 2).join(' ')), ['git push'])
    assert.match(text(s), /^the launch was stopped: lane is pushed, and no pull request was opened/m)
    if (!more.length) assert.ok(text(s).includes(OPEN), text(s))
    assert.ok(!fs.existsSync(stopFile(s.data, idOf(s, n))))
  }
})

test('a stop that comes while HEAD and the tree are read right before the push ends it: nothing is pushed', async () => {
  // The two are read one after the other and nothing is let in between: what comes meanwhile waits to be asked for.
  for (const how of ['a stop file', 'Ctrl-C']) {
    const s = setup()
    outside((_, args) => {
      if (args[0] !== 'rev-parse') return undefined
      if (how === 'Ctrl-C') process.emit('SIGINT')
      else fs.writeFileSync(stopFile(s.data, idOf(s, 1)), '')
      return undefined
    })
    assert.equal(await waveCommand(s.argv), 3, `${how}: ${text(s)}`)
    assert.deepEqual(s.outward, [], how)
    inOrder(text(s), ['nothing was pushed: the launch was stopped', PUSH(s), OPEN, AGAIN])
    assert.ok(!fs.existsSync(pushFile(s.data, idOf(s, 1))), 'the push had not begun')
  }
})

test('stop says only what it knows of a launch that is past the push, over, or does not answer', async () => {
  const s = setup()
  assert.equal(await waveCommand(s.argv), 0, text(s))
  const id = idOf(s, 1)
  const [mark, request] = [pushFile(s.data, id), stopFile(s.data, id)]
  const ask = async (sleep: () => void = () => {}): Promise<[number, string]> => {
    const said: string[] = []
    return [await stopRun(id, s.data, { owner: async () => 'gone', sleep: async () => sleep(), say: (l) => said.push(l) }), said.join('\n')]
  }
  const says = async (code: number, words: RegExp, sleep?: () => void): Promise<void> => {
    const got = await ask(sleep)
    assert.deepEqual([got[0], words.test(got[1])], [code, true], got[1])
    assert.ok(!fs.existsSync(request), 'a request that nobody takes is taken back')
  }
  await says(1, /is over, and so is its launch, which had come to the push\. Nothing was changed/)
  fs.writeFileSync(mark, 'pr')
  await says(1, /came too late: its launch has pushed the branch and is opening the pull request/)
  await says(0, PUSHING, () => fs.rmSync(request, { force: true }))
  fs.rmSync(mark)
  await says(1, /its launch did not take the request in time: it is over too, or it is busy and may still push/)
})

test('a stop that comes as a run comes to its end is left for the launch, which still has the push before it', async () => {
  // While the run still looks for one itself, and after all but its last line.
  for (const at of ['added by a commit', 'Claude used']) {
    const s = setup()
    s.reply = (req) => {
      if (!req.label.startsWith('implementer')) return undefined
      fs.mkdirSync(path.join(s.dir, 'scripts'))
      fs.writeFileSync(path.join(s.dir, 'scripts', 'x.mjs'), '\n')
      sh(s.dir, 'add', '.')
      return build(s)
    }
    let asked = false
    when(at, () => {
      asked = true
      fs.writeFileSync(stopFile(s.data, idOf(s, 0)), '')
      if (at.startsWith('added')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100)
    })
    assert.equal(await waveCommand(s.argv), 3, text(s))
    assert.ok(asked, `"${at}" was never said: ${text(s)}`)
    assert.deepEqual([s.codex.calls.length, s.outward], [0, []], at)
    assert.match(text(s), /^nothing was pushed: the launch was stopped$/m)
    assert.deepEqual(fs.readdirSync(runsDir(s.data)).filter((f) => f.endsWith('.stop')), [])
  }
})

test('a stop right before the review pays for no ping', async () => {
  const s = setup()
  let pings = 0
  seams.ping = async () => {
    pings++
    return { ok: false, limits: null, ms: 1, costUsd: null, error: 'x' } as unknown as Ping
  }
  let before = 0
  when('the wave is complete. Before', () => {
    before = pings
    process.emit('SIGINT')
  })
  assert.equal(await waveCommand(s.argv), 3, text(s))
  assert.deepEqual([before, pings, s.codex.calls.length, s.outward], [1, 1, 0, []])
  assert.match(text(s), /^nothing was pushed: the launch was stopped$/m)
})

// ---------- an approved commit that did not get out ----------
test('where an approved commit is not pushed, or has no pull request, what is free is printed before what is paid', async () => {
  const cases: Record<string, { spoil: (s: Setup) => void; code: number; words: (s: Setup) => string[] }> = {
    'a push that is rejected': {
      spoil: () => outside((_, args) => (args[0] === 'push' ? { status: 1, out: 'rejected' } : undefined)),
      code: 2, words: (s) => ['was not pushed: rejected', s.dir, PUSH(s), OPEN, AGAIN],
    },
    'a gh that says no': {
      spoil: () => outside((cmd, args) => (cmd === 'gh' && args[1] === 'create' ? { status: 1, out: 'signed out' } : undefined)),
      code: 2, words: (s) => ['no pull request was opened: signed out', s.dir, OPEN],
    },
    'a stop after the approval': {
      spoil: () => when('complete: the review approves', () => process.emit('SIGINT')),
      code: 3, words: (s) => ['nothing was pushed: the launch was stopped', s.dir, PUSH(s), OPEN, AGAIN],
    },
    'a tree that is not clean': {
      spoil: (s) => {
        s.reply = (req) => {
          if (req.label === 'reviewer') fs.writeFileSync(path.join(s.dir, 'stray.txt'), 'x\n')
          return undefined
        }
      },
      code: 3, words: (s) => ['holds changes that are not in it', s.dir, PUSH(s), OPEN, AGAIN],
    },
  }
  for (const [name, c] of Object.entries(cases)) {
    const s = setup()
    c.spoil(s)
    const code = await reviewCommand([...alone(s), '--then', 'pr']).catch((e: Error) => {
      s.said.push(e.message)
      return 2
    })
    assert.equal(code, c.code, `${name}: ${text(s)}`)
    const words = c.words(s)
    inOrder(text(s), words)
    for (const w of [PUSH(s), AGAIN]) assert.equal(text(s).includes(w), words.includes(w), `${name}: ${w}`)
  }
})

test('a review that was only asked to review says the free way out, and so does going on from it', async () => {
  const s = setup()
  assert.equal(await reviewCommand(alone(s)), 0, text(s))
  inOrder(text(s), ['complete: the review approves', s.dir, PUSH(s), OPEN])
  await assert.rejects(continueCommand([idOf(s, 0), '--then', 'pr']), (e: Error) => {
    inOrder(e.message, ['is complete: nothing is left to go on with', s.dir, PUSH(s), OPEN])
    return true
  })
  assert.deepEqual([paidCalls(s), s.outward], [1, []])
})

test('a pull request that is open already is updated by the push: its address is said, minor findings are counted, and it exits 0', async () => {
  const own = { url: 'https://example.invalid/pull/3', isCrossRepository: false }
  const s = setup()
  const minor = [finding('F1', 'minor')]
  s.reply = (req) => (req.label === 'reviewer' ? { output: JSON.stringify(reviewOf({ verdict: 'approve', reviewedSha: head(s), findings: minor, residual: minor })) } : undefined)
  s.open = JSON.stringify([own])
  assert.equal(await reviewCommand([...alone(s), '--then', 'pr']), 0, text(s))
  assert.deepEqual(s.outward, pushed(s).slice(0, 1))
  inOrder(text(s), ['pushed lane at', 'updated https://example.invalid/pull/3', '1 minor finding(s) were left'])
  // One of a fork's branch with the same name is another; and where the answer cannot be read, it goes on as before.
  for (const open of [JSON.stringify([{ ...own, isCrossRepository: true }]), 'gh: not signed in']) {
    const t = setup()
    t.open = open
    assert.equal(await reviewCommand([...alone(t), '--then', 'pr']), 0, text(t))
    assert.deepEqual(t.outward, pushed(t), open)
  }
})

test('an approval whose result is gone is no way to a push, and names no free command; a kept copy of its folder counts', async () => {
  const s = setup()
  const folder = (r: Setup): string => path.join(r.dir, 'sandbox', 'engine', idOf(r, 0))
  when('complete: the review approves', () => fs.rmSync(path.join(folder(s), 'result.json')))
  assert.equal(await reviewCommand([...alone(s), '--then', 'pr']), 3, text(s))
  inOrder(text(s), [`nothing was pushed: the result of review ${idOf(s, 0)} is gone or cannot be read`, AGAIN])
  assert.ok(!text(s).includes('git push'), text(s))
  await assert.rejects(continueCommand([idOf(s, 0)]), (e: Error) => /is complete/.test(e.message) && !e.message.includes('git push'))
  assert.deepEqual(s.outward, [])
  const t = setup()
  when('complete: the review approves', () => fs.rmSync(folder(t), { recursive: true }))
  assert.equal(await reviewCommand([...alone(t), '--then', 'pr']), 0, text(t))
  assert.deepEqual(t.outward, pushed(t))
})

// ---------- what the conductor makes of it ----------
test('a wave whose review never began is said to be not reviewed, with the command, also when a retry completed it', async () => {
  const s = setup()
  let used = 10
  seams.codexLimits = () => limits(Date.now(), used, 10)
  s.reply = (req) => {
    if (!req.label.startsWith('implementer')) return undefined
    if (s.claude.calls.length === 1) return { fail: 'it broke' }
    used = 99
    return undefined
  }
  assert.equal(await waveCommand(s.argv), 3, text(s))
  const wave = idOf(s, 1)
  const line = `npm run engine -- review --repo "${s.dir}" --plan "${s.plan}" --cap <n> --on codex --then pr`
  assert.equal((readPrior(s.data, wave) as Prior).launch?.review, line)
  const program: Program = { version: 1, name: 'p', repo: s.dir, base: 'main', atOnce: 1, steps: [{ id: 'A', kind: 'wave', tasks: '1', branch: 'lane', cap: 5, needs: [], then: 'pr' }] }
  const states = stateOf(program, { prs: known({ byBranch: new Map(), truncated: false, complete: new Set<string>() }), rulings: known([]), done: known([]), runs: new Map([['A', runsFor(s.dir, { data: s.data })]]) })
  const said = `run ${wave} is complete, and its branch lane was not reviewed, so no pull request into main was opened. To have it reviewed and opened: ${line}`
  assert.deepEqual([states[0]?.kind, states[0]?.reason], ['waits', said])
  assert.deepEqual(queue(states, program).map((i) => [i.kind, i.text]), [['pull-request', `A: ${said}`]])
})
