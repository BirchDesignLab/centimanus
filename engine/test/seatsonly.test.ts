// `--show --seats-only`: who would be paid for a step that cannot start yet. What it says is held to what the
// look says once the step can start, and nothing is written, installed or asked of a vendor for it.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { paidBy } from '../../server/src/ahead.ts'
import { parseBrief } from '../src/brief.ts'
import { briefCommand, continueCommand, reviewCommand, seams, waveCommand } from '../src/main.ts'
import { runsDir } from '../src/paths.ts'
import type { Look, SeatsOnly } from '../src/show.ts'
import { installedKit, parseWave } from '../src/wave.ts'
import { limits, sh, tmp } from './helpers.ts'
import { NAME, listed } from './outgoing-rig.ts'
import { setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'
import { flags, lookAt, paid, world } from './show-world.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

const everything = (...dirs: string[]): string[] => dirs.flatMap((dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => {
  const at = path.join(e.parentPath, e.name)
  return e.isFile() ? `${at} ${createHash('sha256').update(fs.readFileSync(at)).digest('hex')} ${fs.statSync(at).mtimeMs}` : at
})).sort()

async function said<T>(s: Setup, ...argv: string[]): Promise<T> {
  s.said.length = 0
  assert.equal(await waveCommand([...argv, '--show']), 0, text(s))
  const lines = s.said.filter((l) => l.startsWith('{'))
  assert.equal(lines.length, 1, text(s))
  return JSON.parse(lines[0] as string) as T
}
// The program's own checkout as it may be found: the default branch, and work of somebody's in it.
const elsewhere = (s: Setup): void => {
  sh(s.dir, 'switch', '-q', 'main')
  fs.writeFileSync(path.join(s.dir, 'README.md'), 'half done\n')
}
const without = (argv: string[], option: string): string[] => argv.filter((a, i) => a !== option && argv[i - 1] !== option)

for (const [name, options] of [
  ['with --then pr', ['--then', 'pr']],
  ['with no --then', []],
  ['with --then push', ['--then', 'push']],
  ['with --review none', ['--then', 'pr', '--review', 'none']],
  ['with --builds codex', ['--then', 'pr', '--builds', 'codex']],
  ['with a review cap and a fallback of its own', ['--then', 'pr', '--review-cap', '4', '--fallback']],
  ['with a budget and a committer', ['--budget', 'strict', '--commit', 'controller']],
] as const) {
  test(`a wave ${name}: the seats and the cap are those of the look, said from another branch and a tree that is not clean`, async () => {
    const s = setup()
    const argv = [...without(s.argv, '--then'), ...options]
    const look = await said<Look>(s, ...argv)
    assert.deepEqual(look.problems, [])
    fs.rmSync(path.join(s.dir, 'sandbox', 'sdd'), { recursive: true })
    elsewhere(s)
    // Whoever is asked anything of a vendor ends the test.
    seams.signIn = { env: {}, proc: async () => assert.fail('a vendor was asked'), platform: 'linux' }
    seams.codexLimits = () => assert.fail('Codex was asked')
    const before = everything(s.dir, s.data)
    const got = await said<SeatsOnly>(s, ...argv, '--seats-only')
    assert.deepEqual([got.cap, got.seats, got.problems], [look.cap, look.seats, []])
    assert.ok(got.seats.length > 3, got.seats.join('\n'))
    assert.equal(got.seats.some((l) => /^no one reviews the whole branch/.test(l)), options.includes('none' as never), got.seats.join('\n'))
    assert.deepEqual(everything(s.dir, s.data), before, 'nothing is written')
    assert.deepEqual([s.claude.calls, s.codex.calls], [[], []])
  })
}

// A look and a start both leave the args they built, with the branch and the commit they were built at.
test('a wave that was looked at in this checkout before: the seats are still said, and its args stay as they were', async () => {
  const s = setup()
  const look = await said<Look>(s, ...s.argv)
  elsewhere(s)
  const before = everything(s.dir, s.data)
  const got = await said<SeatsOnly>(s, ...s.argv, '--seats-only')
  assert.deepEqual([got.cap, got.seats, got.problems], [look.cap, look.seats, []])
  assert.deepEqual(everything(s.dir, s.data), before, 'nothing is written')
})

test('a brief on each vendor: the same as its look', async () => {
  for (const on of ['claude', 'codex']) {
    const w = world()
    const argv = [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', on, '--then', 'pr']
    const look = await lookAt(w, briefCommand, argv)
    w.children.length = 0
    fs.writeFileSync(path.join(w.r.dir, 'README.md'), 'half done\n')
    const before = everything(w.r.dir, w.r.data)
    const got = await lookAt(w, briefCommand, [...argv, '--seats-only'])
    assert.deepEqual(got, { cap: 3, seats: look.seats, small: on === 'claude' ? 1 : 0, problems: [] })
    assert.deepEqual([everything(w.r.dir, w.r.data), w.children], [before, []], 'nothing is written, and nothing is started')
  }
})

// The small calls are beside the cap and in no journal, so what is said of them is held to what a start really pays:
// a start held to its look, with Claude's figures old each time they are read, Codex full where its seats may fall
// back, and every call failing as often as the launch goes on from it by itself.
const small = async (s: Setup, retries: number, ...options: string[]): Promise<{ said: number | null; made: number }> => {
  let made = 0
  const failed = new Map<string, number>()
  const was = s.reply
  s.reply = (req, on) => {
    const kind = req.label.startsWith('implementer') ? 'wave' : 'review'
    const n = failed.get(kind) ?? 0
    // The wave's last try goes well, so that its review comes. None of the review's does.
    if (kind === 'review' || n < retries) return failed.set(kind, n + 1), { fail: 'down' }
    return was(req, on)
  }
  Object.assign(seams, { ping: async () => (made++, { ok: true, limits: null, ms: 1, costUsd: null }) })
  if (options.includes('--fallback')) seams.codexLimits = () => limits(Date.now(), 99, 99)
  const argv = [...without(s.argv, '--then'), '--retries', String(retries), ...options]
  const { small: most } = await said<SeatsOnly>(s, ...argv, '--seats-only')
  const { digest } = await said<Look>(s, ...argv)
  assert.equal(made, 0, 'no look makes one')
  await waveCommand([...argv, '--expect', digest])
  assert.equal(failed.get('wave') ?? 0, retries, text(s))
  return { said: most, made }
}

for (const [name, retries, options, is] of [
  ['Claude builds', 1, ['--builds', 'claude-only'], 1],
  ['Codex alone builds', 1, ['--builds', 'codex-only'], 0],
  ['Codex alone builds, and may fall back on Claude', 1, ['--builds', 'codex-only', '--fallback'], 1],
  ['Codex alone builds, and its branch is pushed', 1, ['--builds', 'codex-only', '--then', 'push'], 0],
  ['Codex alone builds, and Claude reviews', 1, ['--builds', 'codex-only', '--then', 'pr'], 2],
  ['Codex alone builds, and nobody reviews', 1, ['--builds', 'codex-only', '--then', 'pr', '--review', 'none'], 0],
  ['both build', 1, ['--then', 'pr'], 3],
  ['both build, and Claude reviews', 1, ['--then', 'pr', '--review', 'claude'], 3],
  ['both build, and Codex reviews', 1, ['--then', 'pr', '--review', 'codex'], 3],
  ['both build, and nobody reviews', 1, ['--then', 'pr', '--review', 'none'], 1],
  ['both build, and nothing goes on by itself', 0, ['--then', 'pr'], 2],
  ['both build, and it goes on twice by itself', 2, ['--then', 'pr'], 4],
] as const) {
  test(`the small calls that may come beside the cap, where ${name}: as many as are said are made, and no more`, async () => {
    assert.deepEqual(await small(setup(), retries, ...options), { said: is, made: is })
  })
}

test("what a go-ahead of the inbox reads of a wave's account is what the engine leaves of one: the wave, a run that went on from it, and its review", async () => {
  for (const [options, runs, must] of [[['--then', 'pr'], 3, { wave: true, review: true }], [['--then', 'pr', '--review', 'none'], 2, { wave: true, review: false }]] as const) {
    const s = setup()
    const was = s.reply
    let failed = false
    s.reply = (req, on) => (!failed && req.label.startsWith('implementer') ? ((failed = true), { fail: 'down' }) : was(req, on))
    const at = Date.now()
    assert.equal(await waveCommand([...without(s.argv, '--then'), '--retries', '1', ...options]), 0, text(s))
    const ids = fs.readdirSync(runsDir(s.data)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort()
    assert.equal(ids.length, runs)
    const account = () => paidBy(s.data, { pid: process.pid, at, run: ids[0] as string }, { ...must, well: true })
    assert.deepEqual(await account(), { calls: s.claude.calls.length + s.codex.calls.length, runs })
    for (const id of ids) {
      const file = path.join(runsDir(s.data), `${id}.json`)
      const kept = fs.readFileSync(file)
      fs.rmSync(file)
      assert.equal(await account(), null, 'any one of them gone')
      fs.writeFileSync(file, kept)
    }
  }
})

test('the small call of a brief: one on Claude, one on Codex with a fallback on Claude, and none on Codex alone', async () => {
  for (const [options, is] of [[['--on', 'claude'], 1], [['--on', 'codex'], 0], [['--on', 'codex', '--fallback'], 1]] as const) {
    const w = world({ codex: () => limits(Date.now(), ...(options.length > 2 ? [99, 99] : [10, 10]) as [number, number]) })
    const argv = [w.brief, '--repo', w.r.dir, '--cap', '1', ...options]
    const said = await lookAt(w, briefCommand, [...argv, '--seats-only']) as unknown as SeatsOnly
    const { digest } = await lookAt(w, briefCommand, argv)
    w.children.length = 0
    await briefCommand([...argv, '--expect', digest])
    assert.deepEqual([said.small, paid(w).length - 1], [is, is], options.join(' '))
  }
})

test('a wave whose kit is not installed, or is to be replaced: that is said in the place of the seats, and nothing is installed', async () => {
  const s = setup()
  const not = async (why: RegExp, ...argv: string[]): Promise<void> => {
    const before = everything(s.dir, s.data)
    const got = await said<SeatsOnly>(s, ...(argv.length ? argv : s.argv), '--seats-only')
    assert.deepEqual([got.seats.length, got.cap, got.small, got.problems.length], [1, null, null, 1])
    assert.match(got.seats[0] as string, /^who would be paid is not known: /)
    assert.match(got.problems[0] as string, why)
    assert.deepEqual(everything(s.dir, s.data), before)
  }
  // A kit folder with the parts that are read before anything is installed.
  const from = (file: string, body: string): string[] => {
    const kit = tmp('kit-src-')
    fs.mkdirSync(path.join(kit, 'scripts', 'lib'), { recursive: true })
    fs.writeFileSync(path.join(kit, 'scripts', 'install.mjs'), "throw new Error('it is not to be run')\n")
    fs.writeFileSync(path.join(kit, 'scripts', file), body)
    return [...without(s.argv, '--kit'), '--kit', kit]
  }
  const newer = from('lib/profile.mjs', "export const kitVersion = () => '99.0.0'\n")
  await not(/a start installs a newer one, and the kit is what says who a wave asks\. To install it: node ".*install\.mjs" --for/, ...newer)
  // A builder that would write whatever it is told.
  await not(/cannot say a wave's args without writing them/, ...from('sdd-args.mjs', "export const build = () => { throw new Error('it is not to be asked') }\n"))
  await not(/task 9/i, ...without(s.argv, '--task'), '--task', '9')
  fs.rmSync(installedKit(s.dir), { recursive: true })
  await not(/^the kit is not installed in /, ...newer)
})

test('what in the options would refuse the launch is a problem of it', async () => {
  const s = setup()
  sh(s.dir, 'symbolic-ref', '-d', 'refs/remotes/origin/HEAD')
  const got = await said<SeatsOnly>(s, ...s.argv, '--seats-only')
  assert.match(got.problems.join('\n'), /origin's default branch is not known here/)
})

test('it makes no look through what goes out, and says no problem of it: that is of the branch as it will be', async () => {
  for (const then of ['pr', 'push']) for (const list of [undefined, 'torn {']) {
    const s = setup()
    const argv = [...without(s.argv, '--then'), '--then', then]
    const was = await said<SeatsOnly>(s, ...argv, '--seats-only')
    listed(s, list)
    sh(s.dir, 'commit', '-q', '--allow-empty', '-m', `for the ${NAME}`)
    seams.git = () => assert.fail('it asks git of what goes out')
    assert.deepEqual(await said<SeatsOnly>(s, ...argv, '--seats-only'), was)
    delete seams.git
    assert.notDeepEqual((await said<Look>(s, ...argv)).problems, [], 'the look itself does')
  }
})

test('it goes with --show of a wave or a brief alone', async () => {
  const w = world()
  await assert.rejects(briefCommand(flags(w, '--seats-only')), /--seats-only goes with --show/)
  assert.throws(() => parseBrief(flags(w, '--seats-only', '--expect', 'a'.repeat(64)), { readFile: () => 'x', readStdin: () => '' }), /goes with --show/)
  assert.throws(() => parseWave(['--plan', 'p.md', '--task', '1', '--repo', 'r', '--seats-only'], {}), /goes with --show/)
  for (const go of [() => reviewCommand(['--repo', w.r.dir, '--plan', w.brief, '--cap', '1', '--show', '--seats-only']), () => continueCommand(['en_x', '--show', '--seats-only'])]) await assert.rejects(go())
  assert.deepEqual(w.children, [])
})
