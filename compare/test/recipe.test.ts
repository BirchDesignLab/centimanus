// A recipe that names an install, and how its programs are started.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { command, npmOf, resolved } from '../src/command.ts'
import { now, pin, run } from '../src/compare.ts'
import { readRecipe } from '../src/recipe.ts'
import { PASS, recipe, tmp, world, write } from './helpers.ts'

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
