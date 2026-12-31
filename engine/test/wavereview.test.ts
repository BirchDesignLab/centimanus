// A wave launched with --then pr, from its look to its pull request: the wave, the review of its whole
// branch, and the push of the commit that review approved. The kit's scripts are stand-ins, the seats are
// fakes, `git push` and `gh` are written down and not run, and the checkout and its origin are folders of
// this test. Nothing is paid for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { readPrior } from '../src/continue.ts'
import type { Prior } from '../src/continue.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { briefCommand, continueCommand, ownerOf, reviewCommand, seams, waveCommand } from '../src/main.ts'
import { runsDir } from '../src/paths.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply, FakeSeat } from '../src/seats/fake.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import type { Look } from '../src/show.ts'
import { stopRun } from '../src/stop.ts'
import { runIn } from '../src/review.ts'
import { installedKit } from '../src/wave.ts'
import { FIXTURES, KIT_INSTALLED, fixture, limits, sh, signedIn, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { finding, lane, reviewOf } from './review-shape.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

const PLAN = '# The plan\n\n### Task 1: Add the widget\n\nDo it.\n'
const WAVE = "export const meta = {\n  name: 'sdd-wave',\n}\nconst said = await agent('build it', { label: 'implementer', model: 'sonnet' })\nreturn said === null ? { status: 'stopped', stop: { task: 1, stopPoint: 'implementer' }, tasks: [] } : JSON.parse(said)\n"
// One reviewer, whose answer is the result as it wrote it; none, and the kit stops for an answer.
const ONE = `export const meta = {
  name: 'branch-review',
}
const said = await agent(\`Review \${args.base}..\${args.head}\`, { label: 'reviewer' })
return said === null ? ${JSON.stringify(reviewOf({ stopped: 'reviewer', reviewedSha: null, findings: [], residual: [] }))} : JSON.parse(said)
`
const COMPLETE = JSON.stringify({ status: 'complete', tasks: [] })

type Setup = Repo & {
  base: string; origin: string; plan: string; argv: string[]; said: string[]; claude: FakeSeat; codex: FakeSeat
  outward: string[] // each `git push` and `gh`, as it would have run
  reply: (req: SeatRequest, on: string) => FakeReply | undefined
}
// `script`: the stand-in of the kit's review, one reviewer unless named. By default the implementer commits and every review approves.
function setup(script = ONE): Setup {
  const r = lane()
  const kit = installedKit(r.dir)
  fs.cpSync(KIT_INSTALLED, kit, { recursive: true })
  fs.writeFileSync(path.join(kit, 'sdd-wave.js'), WAVE)
  fs.writeFileSync(path.join(kit, 'branch-review.js'), script)
  const manifest = path.join(kit, 'sdd-kit.json')
  fs.writeFileSync(manifest, JSON.stringify({ ...(JSON.parse(fs.readFileSync(manifest, 'utf8')) as object), scriptPaths: Object.fromEntries(['sdd-wave', 'sdd-task', 'branch-review'].map((n) => [n, path.join(kit, `${n}.js`)])) }))
  fs.writeFileSync(path.join(r.dir, '.gitignore'), 'sandbox/\n.claude/\n')
  sh(r.dir, 'commit', '-q', '-am', 'the kit is ignored')
  const plan = path.join(r.dir, 'sandbox', 'plan.md')
  fs.writeFileSync(plan, PLAN)
  const s: Setup = { ...r, plan, argv: ['--plan', plan, '--task', '1', '--repo', r.dir, '--cap', '5', '--kit', path.join(FIXTURES, 'kit'), '--name', 'w1', '--then', 'pr'], said: [], outward: [], reply: () => undefined } as unknown as Setup
  const seat = (name: string): FakeSeat => fakeSeat(name, (req) => s.reply(req, name) ?? (req.label.startsWith('implementer') ? build(s) : { output: JSON.stringify(reviewOf({ verdict: 'approve', reviewedSha: head(s) })) }))
  s.claude = seat('claude')
  s.codex = seat('codex')
  process.env.CENTIMANUS_DATA = r.data
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  const real = runIn(r.dir)
  Object.assign(seams, {
    seats: { claude: s.claude, codex: s.codex }, cli: (v: string) => `/bin/${v}`, signIn: signedIn, codexLimits: () => limits(Date.now(), 10, 10), codexLive: async () => null,
    say: (l: string) => s.said.push(l), err: (l: string) => s.said.push(l),
    push: (cmd: string, args: string[]) => {
      if (cmd !== 'gh' && args[0] !== 'push') return real(cmd, args)
      s.outward.push([cmd, ...args].join(' '))
      return { status: 0, out: cmd === 'gh' ? 'https://example.invalid/pull/7' : '' }
    },
  })
  return s
}
const head = (r: Repo): string => sh(r.dir, 'rev-parse', 'HEAD')
function build(r: Repo): FakeReply {
  sh(r.dir, 'commit', '-q', '--allow-empty', '-m', 'the task')
  return { output: COMPLETE }
}
const text = (s: Setup): string => s.said.join('\n')
const runs = (s: Setup): Array<{ p: Prior; lines: Line[] }> => [...text(s).matchAll(/^run (en_\w+)$/gm)].map((m) => {
  const p = readPrior(s.data, m[1] as string) as Prior
  return { p, lines: p.runDir ? readJournal(fs.readFileSync(path.join(p.runDir, JOURNAL_FILE), 'utf8')) : [] }
})
const labels = (seat: FakeSeat): string[] => seat.calls.map((c) => c.label)
const pushed = (s: Setup): string[] => [`git push origin ${head(s)}:refs/heads/lane`, 'gh pr create --fill --base main --head lane']
async function look(s: Setup, command: (argv: string[]) => Promise<number>, argv: string[]): Promise<Look> {
  s.said.length = 0
  assert.equal(await command([...argv, '--show']), 0, text(s))
  const line = s.said.find((l) => l.startsWith('{')) as string
  s.said.length = 0
  return JSON.parse(line) as Look
}

// ---------- the ordinary way ----------
test('a complete wave is reviewed by the vendor that did not build, and the commit that is approved is pushed and opened', async () => {
  const s = setup()
  const idFile = path.join(tmp('engine-id-'), 'id')
  assert.equal(await waveCommand([...s.argv, '--run-id-file', idFile]), 0, text(s))
  const [wave, review] = runs(s)
  assert.deepEqual([labels(s.claude), labels(s.codex)], [['implementer'], ['reviewer']])
  assert.deepEqual(s.outward, pushed(s))
  // Two runs like any other, each with its own id, journal, cap and folder. The id file keeps the wave's.
  assert.equal(fs.readFileSync(idFile, 'utf8').trim(), wave?.p.runId)
  assert.deepEqual([wave?.p.cap, review?.p.cap], [5, 8])
  const a = review?.p.args as Record<string, unknown>
  assert.deepEqual([a.base, a.head, a.branch, a.planPath], [s.base, head(s), 'lane', s.plan])
  assert.ok(String(a.workDir).endsWith(`plan-w1-review-${head(s).slice(0, 8)}`), String(a.workDir))
  assert.deepEqual((a.profile as { review: unknown }).review, { artifactDir: null })
  assert.ok(fs.existsSync(path.join(runsDir(s.data), String(review?.p.runId), JOURNAL_FILE)), 'its record is kept as any run\'s')
  // The review began once the wave had given its checkout back.
  assert.ok(String(wave?.lines.at(-1)?.t) <= String(review?.lines[0]?.t))
  assert.equal(review?.lines.find((l) => l.type === 'run_start')?.name, 'review of lane')
})

test('with --then push, or no --then, nothing is reviewed and the review options do nothing; none opens the pull request with no review', async () => {
  for (const [then, out] of [[['--then', 'push'], ['git push -u origin lane']], [[], []]] as const) {
    const s = setup()
    const argv = [...s.argv.slice(0, -2), ...then, '--review', 'codex', '--review-cap', '2']
    const seen = await look(s, waveCommand, argv)
    assert.equal(seen.cap, 5)
    fs.rmSync(path.join(s.dir, 'sandbox', 'sdd'), { recursive: true })
    assert.equal((await look(s, waveCommand, argv.slice(0, -4))).digest, seen.digest, 'they change nothing')
    assert.equal(await waveCommand(argv), 0, text(s))
    assert.deepEqual([labels(s.codex), s.outward], [[], out])
  }
  const s = setup()
  sh(s.dir, 'remote', 'set-head', 'origin', '--delete')
  const none = await look(s, waveCommand, [...s.argv, '--review', 'none'])
  assert.deepEqual([none.cap, none.problems], [5, []])
  assert.ok(none.notes.some((n) => /no one reviews the whole branch/.test(n)), none.notes.join('\n'))
  assert.equal(await waveCommand([...s.argv, '--review', 'none', '--expect', none.digest]), 0, text(s))
  assert.deepEqual([labels(s.codex), s.outward], [[], ['git push -u origin lane', 'gh pr create --fill --head lane']])
})

test('Codex builds and Claude reviews; the fix is the builder\'s, and what is pushed is the commit the re-review approved', async () => {
  const s = setup(fs.readFileSync(fixture('review-fixes.js'), 'utf8'))
  s.reply = (req) => {
    if (req.label === 'fixer') {
      sh(s.dir, 'commit', '-q', '--allow-empty', '-m', 'the fix')
      return { output: head(s) }
    }
    return req.label === 're-reviewer' ? { output: 'approve' } : req.label === 'ruler' ? { output: 'fix' } : undefined
  }
  assert.equal(await waveCommand([...s.argv, '--builds', 'codex']), 0, text(s))
  assert.deepEqual([labels(s.codex), labels(s.claude)], [['implementer', 'fixer'], ['reviewer', 'ruler', 're-reviewer']])
  assert.deepEqual(s.outward, pushed(s))
  assert.doesNotMatch(text(s), /not independent/, 'a fix of the builder is no work of the reviewer')
})

test('minor findings stop nothing, and how many there are is said; a review by the vendor that built says it is not independent', async () => {
  const s = setup()
  const minor = [finding('F1', 'minor')]
  s.reply = (req) => (req.label === 'reviewer' ? { output: JSON.stringify(reviewOf({ verdict: 'approve', reviewedSha: head(s), findings: minor, residual: minor })) } : undefined)
  const seen = await look(s, waveCommand, [...s.argv, '--review', 'claude'])
  assert.ok(seen.seats.some((l) => /Claude reviews, as --review says, and builds here too, so the review is not independent/.test(l)), seen.seats.join('\n'))
  assert.equal(await waveCommand([...s.argv, '--review', 'claude']), 0, text(s))
  assert.deepEqual(labels(s.claude), ['implementer', 'reviewer'])
  assert.match(text(s), /^1 minor finding\(s\) were left/m)
  assert.match(text(s), /^Claude reviewed this branch and built in it too \(run en_\w+\): the review is not independent$/m)
  assert.deepEqual(s.outward, pushed(s))
})

test("a builder's seat that went to the reviewer's vendor is said at the end, and changes nothing else", async () => {
  const s = setup()
  let codex = 10
  seams.codexLimits = () => limits(Date.now(), codex, 10)
  codex = 99
  s.reply = (req) => {
    if (req.label.startsWith('implementer')) codex = 10
    return undefined
  }
  assert.equal(await waveCommand([...s.argv, '--builds', 'codex', '--fallback', '--review', 'claude']), 0, text(s))
  assert.deepEqual(labels(s.claude), ['implementer', 'reviewer'])
  assert.match(text(s), /^Claude reviewed this branch and built in it too/m)
  assert.deepEqual(s.outward, pushed(s))
})

// ---------- the look ----------
test('the look says all the yes covers: who reviews and why, each role and its seat, both caps and their sum', async () => {
  const s = setup()
  const seen = await look(s, waveCommand, s.argv)
  assert.deepEqual([seen.problems, seen.cap], [[], 13])
  const seats = seen.seats.join('\n')
  assert.match(seats, /^cap: at most 13 paid attempts in all, 5 of the wave and 8 of the review after it$/m)
  assert.match(seats, /^then the review of the whole branch, before its pull request: Codex reviews, since Claude builds here; cap: 8 paid attempts of its own$/m)
  assert.match(seats.slice(seats.indexOf('then the review')), /reviewer.*codex gpt-6\.3-astra\/high/)
  assert.match(seats.slice(seats.indexOf('then the review')), /fixer.*claude sonnet/)
  const alone = await look(s, waveCommand, [...s.argv, '--builds', 'claude-only', '--review-cap', '3', '--name', 'w2'])
  assert.equal(alone.cap, 8)
  assert.match(alone.seats.join('\n'), /Codex reviews, since Claude builds here \(--review none for none\); cap: 3/)
  assert.equal(s.claude.calls.length + s.codex.calls.length, 0)
})

test('what would stop the review later is a problem now, and a start with one pays for nothing', async () => {
  const cases: Array<[string, (s: Setup) => void, RegExp]> = [
    ['no base', (s) => sh(s.dir, 'remote', 'set-head', 'origin', '--delete'), /remote set-head origin --auto\. Or --review none/],
    ['no script', (s) => fs.rmSync(path.join(installedKit(s.dir), 'branch-review.js')), /has no branch-review\. Or --review none/],
    ['signed out', () => { seams.signIn = { ...signedIn, proc: async (_, args) => ({ started: true, timedOut: false, ms: 1, code: args[0] === 'auth' ? 0 : 1, stdout: args[0] === 'auth' ? '{"loggedIn":true}' : '', stderr: args[0] === 'auth' ? '' : 'Not logged in\n' }) } }, /Codex.*Or --review none/],
  ]
  for (const [name, spoil, words] of cases) {
    const s = setup()
    spoil(s)
    const argv = [...s.argv, '--builds', 'claude-only']
    const seen = await look(s, waveCommand, argv)
    assert.equal(seen.problems.length, 1, `${name}: ${seen.problems.join('\n')}`)
    assert.match(seen.problems[0] ?? '', words, name)
    assert.equal(await waveCommand(argv), 1, name)
    assert.deepEqual([s.claude.calls.length, s.codex.calls.length, s.outward], [0, 0, []], name)
  }
  // No room for a vendor only the review has a seat for is a note: the wave takes hours, and windows reset.
  const s = setup()
  seams.codexLimits = () => limits(Date.now(), 99, 10)
  const seen = await look(s, waveCommand, [...s.argv, '--builds', 'claude-only'])
  assert.deepEqual(seen.problems, [])
  assert.ok(seen.notes.some((n) => /the review before the pull request has no room now/.test(n)), seen.notes.join('\n'))
})

test('a start whose review is not the one that was looked at is refused: its script, plan, vendor, cap and destination', async () => {
  const s = setup()
  const { digest } = await look(s, waveCommand, s.argv)
  const script = path.join(installedKit(s.dir), 'branch-review.js')
  const refused = async (more: string[] = []): Promise<void> => {
    s.said.length = 0
    assert.equal(await waveCommand([...s.argv, ...more, '--expect', digest]), 1, text(s))
    assert.match(text(s), /not the launch that was looked at: .*the review before the pull request/)
    assert.equal(s.claude.calls.length, 0)
  }
  for (const more of [['--review', 'claude'], ['--review', 'none'], ['--review-cap', '7']]) await refused(more)
  for (const [file, now] of [[script, '\n// edited\n'], [s.plan, '\nA word that no task holds.\n']] as const) {
    const was = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, was + now)
    await refused()
    fs.writeFileSync(file, was)
  }
  sh(s.dir, 'push', '-q', 'origin', 'main:next')
  sh(s.dir, 'remote', 'set-head', 'origin', 'next')
  await refused()
  sh(s.dir, 'remote', 'set-head', 'origin', 'main')
  assert.equal(await waveCommand([...s.argv, '--expect', digest]), 0, text(s))
})

// ---------- what is not approved is not pushed ----------
const NO: Record<string, { reply: (s: Setup, req: SeatRequest) => FakeReply | undefined; words: RegExp }> = {
  'left findings': { reply: () => ({ output: JSON.stringify(reviewOf()) }), words: /review that one: npm run engine -- review --repo .* --on codex/ },
  'cannot be read': { reply: () => ({ output: '{"verdict":"approve"}' }), words: /cannot be read|cannot be read at/ },
  'another head': { reply: (s) => ({ output: JSON.stringify(reviewOf({ verdict: 'approve', reviewedSha: s.base })) }), words: /not approved/ },
  threw: { reply: () => ({ output: 'no JSON' }), words: /continue en_/ },
  'a commit meanwhile': { reply: (s) => {
    const sha = head(s)
    sh(s.dir, 'commit', '-q', '--allow-empty', '-m', 'by somebody')
    return { output: JSON.stringify(reviewOf({ verdict: 'approve', reviewedSha: sha })) }
  }, words: /not approved/ },
  'a dirty tree': { reply: (s) => {
    fs.writeFileSync(path.join(s.dir, 'stray.txt'), 'x\n')
    return { output: JSON.stringify(reviewOf({ verdict: 'approve', reviewedSha: head(s) })) }
  }, words: /holds changes that are not in it/ },
}
for (const [name, c] of Object.entries(NO)) {
  test(`nothing is pushed after a review that ${name}: exit 3, what it left, and the command that goes on`, async () => {
    const s = setup()
    s.reply = (req) => (req.label === 'reviewer' ? c.reply(s, req) : undefined)
    assert.equal(await waveCommand(s.argv), 3, text(s))
    assert.deepEqual(s.outward, [])
    assert.match(text(s), /^nothing was pushed: /m)
    assert.match(text(s), c.words)
  })
}

test('a commit made between the approval and the push stays here', async () => {
  const s = setup()
  const real = seams.push as NonNullable<typeof seams.push>
  seams.push = (cmd, args) => {
    if (args[0] === 'rev-parse') sh(s.dir, 'commit', '-q', '--allow-empty', '-m', 'late')
    return real(cmd, args)
  }
  assert.equal(await waveCommand(s.argv), 3, text(s))
  assert.deepEqual(s.outward, [])
  assert.match(text(s), /nothing was pushed: the review approves \w{12}, and the checkout is at \w{12}/)
})

test("a wave that rewrites the kit's review script is not reviewed by it", async () => {
  const s = setup()
  s.reply = (req) => {
    if (!req.label.startsWith('implementer')) return undefined
    fs.appendFileSync(path.join(installedKit(s.dir), 'branch-review.js'), '// mine\n')
    return build(s)
  }
  assert.equal(await waveCommand(s.argv), 3, text(s))
  assert.deepEqual([labels(s.codex), s.outward], [[], []])
  assert.match(text(s), /review script is not the one it was/)
})

test('a wave that is not complete is not reviewed', async () => {
  const s = setup()
  s.reply = (req) => (req.label === 'implementer' ? { output: JSON.stringify({ status: 'stopped', stop: { task: 1, stopPoint: 'implementer', questions: ['which?'] }, tasks: [] }) } : undefined)
  assert.equal(await waveCommand(s.argv), 3, text(s))
  assert.deepEqual([labels(s.codex), s.outward], [[], []])
  assert.match(text(s), /^nothing was pushed: the wave is not complete\. --then is not carried over/m)
})

// ---------- retries and caps ----------
test("a call of the review that failed is made again as often as the wave's are, inside the review's own cap", async () => {
  for (const [retries, code] of [['1', 0], ['0', 3]] as const) {
    const s = setup()
    let n = 0
    s.reply = (req) => (req.label === 'reviewer' && n++ === 0 ? { fail: 'it broke' } : undefined)
    assert.equal(await waveCommand([...s.argv, '--retries', retries, '--review-cap', '2']), code, text(s))
    assert.deepEqual(s.outward, code === 0 ? pushed(s) : [])
    const of = runs(s).slice(1)
    assert.deepEqual(of.map((r) => [r.p.cap, r.p.paid]), code === 0 ? [[2, 1], [1, 1]] : [[2, 1]])
  }
  // One attempt is all there is: it is not made again, and that is no way past the cap.
  const s = setup()
  s.reply = (req) => (req.label === 'reviewer' ? { fail: 'it broke' } : undefined)
  assert.equal(await waveCommand([...s.argv, '--review-cap', '1']), 3, text(s))
  assert.deepEqual([s.codex.calls.length, s.outward], [1, []])
})

// ---------- one stop ends all of it ----------
const stop = (s: Setup, id: string): Promise<number> => stopRun(id, s.data, { owner: (x) => ownerOf(s.data, x), sleep: (ms) => new Promise((done) => setTimeout(done, ms)), say: () => {} })
const idOf = (s: Setup, n: number): string => [...text(s).matchAll(/^run (en_\w+)$/gm)][n]?.[1] as string
const until = async (what: () => boolean): Promise<void> => {
  const end = Date.now() + 20_000
  while (!what()) {
    assert.ok(Date.now() < end, 'it never came')
    await new Promise((done) => setTimeout(done, 10))
  }
}

test('a stop of the review, of the wave while its review runs, or Ctrl-C then, ends both and pushes nothing', async () => {
  for (const how of ['review', 'wave', 'Ctrl-C']) {
    const s = setup()
    s.reply = (req) => (req.label === 'reviewer' ? { never: true } : undefined)
    const going = waveCommand(s.argv)
    await until(() => s.codex.calls.length > 0)
    if (how === 'Ctrl-C') process.emit('SIGINT')
    else assert.equal(await stop(s, idOf(s, how === 'review' ? 1 : 0)), 0, how)
    assert.equal(await going, 3, text(s))
    assert.deepEqual([s.codex.calls.length, s.outward], [1, []], how)
    assert.equal(runs(s)[1]?.p.how, 'interrupted')
    assert.equal(process.listenerCount('SIGINT'), 0)
  }
})

test('a stop that comes between the wave and its review, or between the approval and the push, is not lost', async () => {
  for (const how of ['Ctrl-C', 'stop']) {
    for (const [at, codex] of [['the script returned', 0], ['complete: the review approves', 1]] as const) {
      const s = setup()
      let asked: Promise<number> | null = null
      const was = seams.say as (l: string) => void
      seams.say = (l) => {
        was(l)
        // The run is over here, and what comes after it has not begun.
        if (asked || !l.startsWith(at)) return
        if (how === 'stop') asked = stop(s, idOf(s, codex))
        else {
          process.emit('SIGINT')
          asked = Promise.resolve(0)
        }
      }
      // The answer to `stop` waits for the launch, which must not have gone on meanwhile.
      const code = await waveCommand(s.argv)
      assert.equal(await (asked as Promise<number> | null), 0, `${how} at ${at}: ${text(s)}`)
      assert.equal(code, 3, text(s))
      assert.deepEqual([s.codex.calls.length, s.outward], [codex, []], `${how} at ${at}`)
    }
  }
})

test('a stop between a call that failed and its being made again pays for nothing more', async () => {
  const s = setup()
  s.reply = (req) => (req.label === 'reviewer' ? { fail: 'it broke' } : undefined)
  const was = seams.say as (l: string) => void
  seams.say = (l) => {
    was(l)
    if (/^1 call\(s\) failed in it/.test(l)) process.emit('SIGINT')
  }
  assert.equal(await waveCommand(s.argv), 3, text(s))
  assert.deepEqual([s.codex.calls.length, s.outward], [1, []])
})

// ---------- going on keeps the way open ----------
test('a wave that stopped is gone on from with --then pr named anew: its branch is then reviewed and opened', async () => {
  const s = setup()
  s.reply = (req) => (req.label === 'implementer' && s.claude.calls.length === 1 ? { fail: 'it broke' } : undefined)
  assert.equal(await waveCommand([...s.argv, '--retries', '0']), 3, text(s))
  const id = idOf(s, 0)
  // The kit's args do not name the plan: it is kept with the launch.
  assert.equal((readPrior(s.data, id) as Prior).launch?.plan, s.plan)
  const seen = await look(s, continueCommand, [id, '--then', 'pr', '--review-cap', '4'])
  assert.deepEqual([seen.problems, seen.then, seen.cap], [[], 'pr', 4 + 4])
  assert.notEqual((await look(s, continueCommand, [id, '--then', 'pr'])).digest, seen.digest)
  assert.equal(await continueCommand([id, '--then', 'pr', '--review-cap', '4', '--expect', seen.digest]), 0, text(s))
  assert.deepEqual(s.outward, pushed(s))
  assert.equal(runs(s)[1]?.p.cap, 4)
  // Without it, it goes on as before and nothing leaves.
  const t = setup()
  t.reply = (req) => (req.label === 'implementer' && t.claude.calls.length === 1 ? { fail: 'it broke' } : undefined)
  await waveCommand([...t.argv, '--retries', '0'])
  assert.equal(await continueCommand([idOf(t, 0)]), 0, text(t))
  assert.deepEqual([labels(t.codex), t.outward], [[], []])
})

test('an older wave kept no plan: its review asks for it, and --plan names it', async () => {
  const s = setup()
  s.reply = (req) => (req.label === 'implementer' && s.claude.calls.length === 1 ? { fail: 'it broke' } : undefined)
  await waveCommand([...s.argv, '--retries', '0'])
  const id = idOf(s, 0)
  const journal = path.join((readPrior(s.data, id) as Prior).runDir, JOURNAL_FILE)
  fs.writeFileSync(journal, fs.readFileSync(journal, 'utf8').replace(/,"plan":"[^"]*"/, ''))
  const seen = await look(s, continueCommand, [id, '--then', 'pr'])
  assert.match(seen.problems.join('\n'), /the run before kept no plan, which a review reads: name it with --plan <plan\.md>/)
  assert.equal(await continueCommand([id, '--then', 'pr', '--plan', s.plan]), 0, text(s))
  assert.deepEqual(s.outward, pushed(s))
})

test('a review gone on from and approved goes straight to the push, when --then is named', async () => {
  for (const then of [['--then', 'pr'], []]) {
    const s = setup()
    s.reply = (req) => (req.label === 'reviewer' && s.codex.calls.length === 1 ? { fail: 'it broke' } : undefined)
    assert.equal(await waveCommand([...s.argv, '--retries', '0']), 3, text(s))
    const id = idOf(s, 1)
    assert.equal(await continueCommand([id, ...then]), 0, text(s))
    assert.equal(s.claude.calls.length, 1, 'the wave is not run again')
    assert.deepEqual(s.outward, then.length ? pushed(s) : [])
  }
})

test('--then goes with a wave or a review: for a brief it is refused, and nothing is started', async () => {
  const s = setup()
  s.reply = () => ({ output: 'STOP: which one?' })
  seams.io = { readFile: () => '# A brief\n\nDo it.\n', readStdin: () => '' }
  assert.equal(await briefCommand(['b.md', '--on', 'claude', '--repo', s.dir, '--cap', '3', '--read-only']), 3, text(s))
  for (const more of [['--then', 'pr'], ['--review', 'codex'], ['--review-cap', '2'], ['--plan', 'p.md']]) await assert.rejects(continueCommand([idOf(s, 0), '--answer', 'this', ...more]), /go on from a wave or a branch review, and run en_\w+ is neither/)
  assert.equal(s.claude.calls.length, 1)
})

// ---------- the review by itself ----------
test('review: the branch as it is checked out, by the vendor that did not build it by what its runs left', async () => {
  const s = setup()
  assert.equal(await waveCommand([...s.argv.slice(0, -2), '--builds', 'codex']), 0, text(s))
  const argv = ['--repo', s.dir, '--plan', s.plan, '--cap', '6']
  // The branch began with commits made by hand, so the runs alone do not say who built it.
  await assert.rejects(reviewCommand(argv), /cannot be told \(not every commit of it is of a run kept here\): say who reviews it with --on claude\|codex/)
  sh(s.dir, 'push', '-q', 'origin', `${sh(s.dir, 'rev-parse', 'HEAD~1')}:refs/heads/main`)
  const seen = await look(s, reviewCommand, [...argv, '--then', 'pr'])
  assert.deepEqual([seen.title, seen.cap, seen.then, seen.problems], ['review of lane', 6, 'pr', []])
  assert.match(seen.notes.join('\n'), /Claude reviews lane, from \w{12} to \w{12}: Codex built every commit of it, by what run en_\w+ left/)
  assert.equal(s.claude.calls.length, 0)
  assert.equal(await reviewCommand([...argv, '--then', 'pr', '--expect', seen.digest]), 0, text(s))
  assert.deepEqual([labels(s.claude), s.outward], [['reviewer'], pushed(s)])
})

test('review --on says who reviews; without --then it only reviews, and one that does not approve exits 3', async () => {
  const s = setup()
  const argv = ['--repo', s.dir, '--plan', s.plan, '--cap', '6', '--on', 'codex']
  assert.equal(await reviewCommand(argv), 0, text(s))
  assert.deepEqual([labels(s.codex), s.outward], [['reviewer'], []])
  s.reply = () => ({ output: JSON.stringify(reviewOf()) })
  assert.equal(await reviewCommand([...argv, '--then', 'pr']), 3, text(s))
  assert.deepEqual(s.outward, [])
  sh(s.dir, 'checkout', '-q', 'main')
  await assert.rejects(reviewCommand(argv), /which is the branch a pull request would go into/)
})
