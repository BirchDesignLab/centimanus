// A recipe that names an install, and how its programs are started.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { command, npmOf, resolved } from '../src/command.ts'
import { now, pin, run } from '../src/compare.ts'
import { gitStarts } from '../src/git.ts'
import { readRecipe } from '../src/recipe.ts'
import { PASS, recipe, storeDir, tmp, world, write } from './helpers.ts'

const INSTALL = { install: ['node', 'tools/install.mjs'], manifests: ['package.json'], packages: ['node_modules'] }

test('a recipe can name an install, its manifests, its packages and what the build makes', () => {
  const r = readRecipe(recipe(PASS, { ...INSTALL, manifests: ['package.json', './web\\package.json'], packages: ['node_modules/'], artifacts: ['web/dist'] }))
  assert.deepEqual([r.install, r.manifests, r.packages, r.artifacts], [['node', 'tools/install.mjs'], ['package.json', 'web/package.json'], ['node_modules'], ['web/dist']])
  const plain = readRecipe(recipe(PASS))
  assert.deepEqual([plain.install, plain.manifests, plain.packages, plain.artifacts], [null, [], [], []])
})

test('an install without its manifests or packages, and either without an install, is refused', () => {
  const { install, manifests, packages } = INSTALL
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ install, packages }, /"install" needs "manifests"/],
    [{ install, manifests }, /"install" needs "packages"/],
    [{ manifests }, /"manifests" goes with "install"/],
    [{ packages }, /"packages" goes with "install"/],
    [{ ...INSTALL, install: [] }, /"install" names no program/],
    [{ ...INSTALL, manifests: ['*/package.json'] }, /exact paths and no patterns/],
    [{ ...INSTALL, manifests: ['../package.json'] }, /"manifests" names files or folders from the top of the tree/],
    [{ ...INSTALL, packages: ['.'] }, /"packages" names files or folders from the top of the tree/],
    [{ ...INSTALL, packages: ['node_modules', './node_modules'] }, /names "node_modules" twice/],
    [{ ...INSTALL, packages: ['node_modules', 'node_modules/x'] }, /inside another of them/],
    [{ artifacts: [path.resolve('x')] }, /"artifacts" names files or folders from the top of the tree/],
  ]
  for (const [over, why] of cases) assert.throws(() => readRecipe(recipe(PASS, over)), why, JSON.stringify(over))
})

// A folder laid out as Node's own on Windows, with an npm that is never started.
function nodeWithNpm(): string {
  const dir = tmp('compare-node')
  write(dir, 'node_modules/npm/bin/npm-cli.js', 'process.exitCode = 9\n')
  write(dir, 'node_modules/npm/package.json', '{ "version": "1.2.3" }')
  return path.join(dir, 'node.exe')
}

test('13: "npm" is the npm beside this Node, started by Node with no shell, and "node" is this Node', () => {
  const node = nodeWithNpm()
  const cli = path.join(path.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  assert.deepEqual(npmOf(node), { cli, version: '1.2.3' })
  assert.deepEqual(resolved(['npm', 'ci', '--ignore-scripts', '--offline'], node), [node, cli, 'ci', '--ignore-scripts', '--offline'])
  assert.deepEqual(resolved(['node', 'x.mjs']), [process.execPath, 'x.mjs'])
  // Any other program is as it was written, and so is npm by any other name.
  for (const argv of [['npm.cmd', 'ci'], ['/opt/npm', 'ci'], ['pnpm', 'i']]) assert.deepEqual(resolved(argv, node), argv)
})

test('13: where Node keeps its npm under ../lib, as on Linux and macOS, "npm" is that one; one beside the Node is taken first', () => {
  const dir = tmp('compare-node')
  const lay = (at: string, version: string): string => {
    write(dir, `${at}/npm/bin/npm-cli.js`, 'process.exitCode = 9\n')
    write(dir, `${at}/npm/package.json`, `{ "version": "${version}" }`)
    return path.join(dir, at, 'npm', 'bin', 'npm-cli.js')
  }
  const node = path.join(dir, 'bin', 'node')
  const under = lay('lib/node_modules', '4.5.6')
  assert.deepEqual(npmOf(node), { cli: under, version: '4.5.6' })
  assert.deepEqual(resolved(['npm', 'ci'], node), [node, under, 'ci'])
  const first = lay('bin/node_modules', '7.8.9')
  assert.deepEqual(npmOf(node), { cli: first, version: '7.8.9' })
})

test('13: with no npm beside this Node "npm" is refused, saying to name the program by its full path', () => {
  const node = path.join(tmp('compare-node'), 'node.exe')
  assert.throws(() => resolved(['npm', 'ci'], node), /no npm beside this Node .*name the program by its full path/)
})

test('13: no shell reads a command: what a shell would act on reaches the program as it was written', async () => {
  const args = ['a & b', '%PATH%', '$HOME', '"q"', '> out.txt']
  const cwd = tmp('compare-argv')
  const r = await command(resolved(['node', '-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...args]), cwd, {}, 30_000)
  assert.deepEqual(JSON.parse(r.stdout), args)
  assert.deepEqual(fs.readdirSync(cwd), [])
})

test('a packages path the capture holds is refused, before anything runs', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'package.json': '{}\n', 'node_modules/x/index.js': 'x\n' })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  // Gone at the finish, and still in what some version could hold.
  fs.rmSync(path.join(w.root, 'node_modules'), { recursive: true })
  now(w)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: recipe(PASS, INSTALL) }), /"packages" names node_modules, and a capture holds node_modules\/x\/index\.js/)
  // A file where a folder has to be is as bad.
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: recipe(PASS, { ...INSTALL, packages: ['a.txt/node_modules'] }) }), /a capture holds a\.txt/)
})

test('an artifact the capture already holds is refused, before any cell runs: a build that makes nothing would pass on it', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'report.txt': 'good\n', 'out/deep/kept.txt': 'x\n' })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  now(w)
  // In one capture between the start and the finish, and in no other.
  write(w.root, 'late.txt', 'late\n')
  now(w)
  fs.rmSync(path.join(w.root, 'late.txt'))
  now(w)
  // It makes nothing, and the check would read what was there all along.
  const check = "import fs from 'node:fs'\nif (fs.readFileSync('report.txt', 'utf8') !== 'good\\n') process.exit(3)\n" + PASS
  const asked = (artifact: string) => run({ ...w, a: [1], b: [2], recipe: recipe(check, { build: ['node', '-e', '0'], artifacts: [artifact] }) })
  const refused: [string, RegExp][] = [
    ['report.txt', /"artifacts" names report\.txt, and a capture holds report\.txt \(capture 0\)/],
    // A folder with a captured file under it, at any depth.
    ['out', /"artifacts" names out, and a capture holds out\/deep\/kept\.txt \(capture 0\)/],
    ['out/deep', /a capture holds out\/deep\/kept\.txt/],
    // A file where a folder has to be.
    ['report.txt/made', /"artifacts" names report\.txt\/made, and a capture holds report\.txt/],
    ['late.txt', /a capture holds late\.txt \(capture 2\)/],
  ]
  for (const [artifact, why] of refused) await assert.rejects(asked(artifact), why, artifact)
  const store = storeDir(w.data)
  assert.deepEqual([fs.existsSync(path.join(store, 'runs')), fs.existsSync(path.join(store, 'executions.jsonl'))], [false, false])
  assert.equal(fs.readFileSync(path.join(w.root, 'report.txt'), 'utf8'), 'good\n')
})

test('captures that hold one tree are listed once for the artifacts, and the first that holds the path is named', async () => {
  // How many git processes the refusal takes, with this many captures of each tree.
  const asked = async (same: number): Promise<number> => {
    const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
    pin(w)
    write(w.root, 'a.txt', 'A\n')
    write(w.root, 'b.txt', 'B\n')
    for (let i = 0; i < same; i++) now(w)
    write(w.root, 'late.txt', 'late\n')
    for (let i = 0; i < same; i++) now(w)
    const file = recipe(PASS, { artifacts: ['late.txt'] })
    const before = gitStarts()
    await assert.rejects(run({ ...w, a: [1], b: [2], recipe: file }), new RegExp(`a capture holds late\\.txt \\(capture ${same + 1}\\)`))
    return gitStarts() - before
  }
  assert.equal(await asked(6), await asked(1))
})

test('an artifact no capture holds costs no git call, however many captures and trees the chain has', async () => {
  // How many git processes naming the artifact adds to a run, with this many more captures, each of a tree of its own.
  const added = async (more: number): Promise<number> => {
    const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
    pin(w)
    write(w.root, 'a.txt', 'A\n')
    write(w.root, 'b.txt', 'B\n')
    now(w)
    for (let i = 0; i < more; i++) {
      write(w.root, `more-${i}.txt`, `${i}\n`)
      now(w)
    }
    const starts = async (over: Record<string, unknown>): Promise<number> => {
      const file = recipe(PASS, { build: ['node', '-e', "require('node:fs').writeFileSync('made', '')"], ...over })
      const before = gitStarts()
      const r = await run({ ...w, a: [1], b: [2], recipe: file })
      assert.deepEqual(r.cells.map((c) => c.outcome), Array(4).fill('pass'))
      return gitStarts() - before
    }
    const without = await starts({})
    return (await starts({ artifacts: ['made'] })) - without
  }
  assert.deepEqual([await added(0), await added(8)], [0, 0])
})

test('an artifact in a folder the repository ignores is taken, though files beside it are captured', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'web/package.json': '{}\n', '.gitignore': 'web/dist/\n' })
  write(w.root, 'web/dist/old.txt', 'mine\n')
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  now(w)
  const build = "const fs = require('node:fs'); fs.mkdirSync('web/dist'); fs.writeFileSync('web/dist/new.txt', 'new')"
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(PASS, { build: ['node', '-e', build], artifacts: ['web/dist'] }) })
  assert.deepEqual(r.cells.map((c) => [c.outcome, c.note]), Array(4).fill(['pass', null]))
  assert.equal(fs.readFileSync(path.join(w.root, 'web', 'dist', 'old.txt'), 'utf8'), 'mine\n')
})
