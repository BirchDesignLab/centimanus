// `--show --seats-only`: who would be paid for a step that cannot start yet. What it says is held to what the
// look says once the step can start, and nothing is written, installed or asked of a vendor for it.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { parseBrief } from '../src/brief.ts'
import { briefCommand, continueCommand, reviewCommand, seams, waveCommand } from '../src/main.ts'
import type { Look, SeatsOnly } from '../src/show.ts'
import { installedKit, parseWave } from '../src/wave.ts'
import { sh, tmp } from './helpers.ts'
import { setup, text } from './review-rig.ts'
import type { Setup } from './review-rig.ts'
import { flags, lookAt, world } from './show-world.ts'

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
    assert.deepEqual(got, { cap: look.cap, seats: look.seats, problems: [] })
    assert.ok(got.seats.length > 3, got.seats.join('\n'))
    assert.deepEqual(everything(s.dir, s.data), before, 'nothing is written')
    assert.deepEqual([s.claude.calls, s.codex.calls], [[], []])
  })
}

test('a brief on each vendor: the same as its look', async () => {
  for (const on of ['claude', 'codex']) {
    const w = world()
    const argv = [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', on, '--then', 'pr']
    const look = await lookAt(w, briefCommand, argv)
    w.children.length = 0
    fs.writeFileSync(path.join(w.r.dir, 'README.md'), 'half done\n')
    const before = everything(w.r.dir, w.r.data)
    const got = await lookAt(w, briefCommand, [...argv, '--seats-only'])
    assert.deepEqual(got, { cap: 3, seats: look.seats, problems: [] })
    assert.deepEqual([everything(w.r.dir, w.r.data), w.children], [before, []], 'nothing is written, and nothing is started')
  }
})

test('a wave whose kit is not installed, or is to be replaced: that is said in the place of the seats, and nothing is installed', async () => {
  const s = setup()
  const not = async (why: RegExp, ...argv: string[]): Promise<void> => {
    const before = everything(s.dir, s.data)
    const got = await said<SeatsOnly>(s, ...(argv.length ? argv : s.argv), '--seats-only')
    assert.deepEqual([got.seats.length, got.cap, got.problems.length], [1, null, 1])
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

test('it goes with --show of a wave or a brief alone', async () => {
  const w = world()
  await assert.rejects(briefCommand(flags(w, '--seats-only')), /--seats-only goes with --show/)
  assert.throws(() => parseBrief(flags(w, '--seats-only', '--expect', 'a'.repeat(64)), { readFile: () => 'x', readStdin: () => '' }), /goes with --show/)
  assert.throws(() => parseWave(['--plan', 'p.md', '--task', '1', '--repo', 'r', '--seats-only'], {}), /goes with --show/)
  for (const go of [() => reviewCommand(['--repo', w.r.dir, '--plan', w.brief, '--cap', '1', '--show', '--seats-only']), () => continueCommand(['en_x', '--show', '--seats-only'])]) await assert.rejects(go())
  assert.deepEqual(w.children, [])
})
