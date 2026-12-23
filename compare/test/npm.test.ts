// An npm install found again by a later run: what npm is configured with is in the key, by its digest.
//
// One test starts the real npm, through three runs, and has longer for it on a slow machine. The others give compare an npm of a few
// lines, beside a copy of this Node, so each costs little and npm can be made to fail.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { now, pin, run } from '../src/compare.ts'
import type { RunRecord } from '../src/compare.ts'
import { sha256 } from '../src/digest.ts'
import { inputsOf } from '../src/layer.ts'
import { readRecipe } from '../src/recipe.ts'
import { PASS, recipe, storeDir, tmp, world, write } from './helpers.ts'
import { compared, installsOf, layersIn, linesOf, outcomes, project } from './packages.ts'
import type { Project } from './packages.ts'

const THREE = ['APPDATA', 'HOME', 'LOCALAPPDATA']
const four = (o: string): string[] => [o, o, o, o]

/** A home of its own with a name found nowhere else, and the environment that gives it to npm. */
function home(): { dir: string; env: Record<string, string | undefined> } {
  const dir = path.join(tmp('compare-home'), 'zq-only-the-developer-knows-this')
  const [roaming, local] = [path.join(dir, 'roaming'), path.join(dir, 'local')]
  for (const folder of [roaming, local]) fs.mkdirSync(folder, { recursive: true })
  return { dir, env: { ...process.env, HOME: dir, APPDATA: roaming, LOCALAPPDATA: local, OTHER: 'other' } }
}

/** The installs each attempt of a run names. */
const usedBy = (r: RunRecord): (string | undefined)[] => r.cells.flatMap((c) => c.attempts.map((a) => a.layer?.install))

function holdsNone(p: Project, ...values: string[]): void {
  for (const d of fs.readdirSync(storeDir(p.data), { recursive: true, withFileTypes: true })) {
    if (!d.isFile()) continue
    const body = fs.readFileSync(path.join(d.parentPath, d.name))
    for (const value of values) assert.ok(!body.includes(value), `${d.name} holds ${value}`)
  }
}

test('the real npm: a second run installs nothing and names the first install, and a line more in .npmrc is another key', { timeout: 180_000 }, async () => {
  const card = { 'vendor/card/package.json': '{ "name": "card", "version": "1.0.0" }\n' }
  const top = { name: 'fixture', version: '1.0.0', dependencies: { card: 'file:vendor/card' } }
  const lock = { name: 'fixture', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': top, 'node_modules/card': { resolved: 'vendor/card', link: true }, 'vendor/card': { version: '1.0.0' } } }
  const p = project({ ...card, 'package.json': JSON.stringify(top), 'package-lock.json': JSON.stringify(lock) })
  const { dir, env } = home()
  const file = recipe(PASS, { install: ['npm', 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], manifests: ['package.json', 'package-lock.json', 'vendor/card/package.json'], packages: ['node_modules'], env: THREE })
  const ran = async (): Promise<RunRecord> => {
    const r = await compared(p, {}, { recipe: file, env })
    assert.deepEqual(outcomes(r), four('pass'), r.cells[0]?.note ?? '')
    return r
  }

  const first = await ran()
  const [install] = installsOf(p)
  const before = linesOf(p).length
  const second = await ran()
  assert.equal(installsOf(p).length, 1)
  assert.deepEqual([usedBy(first), usedBy(second)], [four(install?.id ?? ''), four(install?.id ?? '')])
  assert.deepEqual([...new Set(linesOf(p).slice(before).map((l) => l.kind))], ['attempt-start', 'attempt'])
  assert.match(String(install?.keyInputs[11]), /^[0-9a-f]{64}$/)

  fs.writeFileSync(path.join(dir, '.npmrc'), 'init-author-name=zq-a-line-of-npmrc\n')
  const third = await ran()
  const [, other, ...more] = installsOf(p)
  assert.deepEqual([usedBy(third), more], [four(other?.id ?? ''), []])
  // Only what npm is configured with is another.
  assert.deepEqual(install?.keyInputs.map((x, i) => JSON.stringify(x) === JSON.stringify(other?.keyInputs[i])), [...Array(11).fill(true), false])
  assert.deepEqual(layersIn(p), [install?.layer, other?.layer].sort())
  holdsNone(p, path.basename(dir), 'zq-a-line-of-npmrc')
})

// What it does is told by files in the home it is given: `settings` is what it says it is configured
// with, `broken` makes it fail to say, and `fails` makes the install fail.
const NPM = `const fs = require('node:fs')
const home = process.env.HOME
const has = (name) => fs.existsSync(home + '/' + name)
if (process.argv[2] === 'config') {
  fs.appendFileSync(home + '/asked', process.argv.slice(2).join(' ') + '\\n' + fs.readdirSync('.').join(' ') + '\\n')
  if (has('broken')) {
    process.stderr.write('cannot read ' + home)
    process.exit(4)
  }
  process.stdout.write(fs.readFileSync(home + '/settings', 'utf8'))
} else if (has('fails')) {
  process.stderr.write(fs.readFileSync(home + '/fails', 'utf8'))
  process.exit(3)
}
else {
  // As npm: it works in the nearest folder at or above with a package.json or a node_modules, unless told.
  const path = require('node:path')
  const project = (at) => ['package.json', 'node_modules'].some((name) => fs.existsSync(path.join(at, name)))
  let at = process.cwd()
  while (!project(at) && path.dirname(at) !== at) at = path.dirname(at)
  if (!project(at) || process.argv.some((a) => a.startsWith('--prefix'))) at = process.cwd()
  fs.mkdirSync(path.join(at, 'node_modules'), { recursive: true })
}
`

// A copy and no link: Windows may not let a file that is a running program be removed under any name.
let node: string | null = null
function nodeWithNpm(): string {
  if (node !== null) return node
  const beside = tmp('compare-node')
  node = path.join(beside, path.basename(process.execPath))
  fs.copyFileSync(process.execPath, node)
  write(beside, 'node_modules/npm/package.json', '{ "version": "0.0.1" }')
  write(beside, 'node_modules/npm/bin/npm-cli.js', NPM)
  return node
}

/** Runs a job on a Node with that npm beside it. */
async function withNpm<T>(job: () => Promise<T>): Promise<T> {
  const real = process.execPath
  process.execPath = nodeWithNpm()
  try {
    return await job()
  } finally {
    process.execPath = real
  }
}

const NPM_INSTALL = { install: ['npm', 'ci'], manifests: ['package.json'], packages: ['node_modules'] }

test('a name beside the three npm finds its folders by, and an install that failed: the next run installs again', async () => {
  await withNpm(async () => {
    const p = project()
    const { dir, env } = home()
    write(dir, 'settings', '{ "a": 1 }')
    const file = recipe(PASS, { ...NPM_INSTALL, env: [...THREE, 'OTHER'] })
    const runs = [await compared(p, {}, { recipe: file, env }), await compared(p, {}, { recipe: file, env })]
    assert.deepEqual(runs.map(outcomes), [four('pass'), four('pass')])
    assert.deepEqual(installsOf(p).map((l) => [l.run, l.keyInputs[10]]), runs.map((r) => [r.id, r.id]))

    write(dir, 'fails', '')
    const again = recipe(PASS, { ...NPM_INSTALL, env: THREE })
    const failed = await compared(p, {}, { recipe: again, env })
    fs.rmSync(path.join(dir, 'fails'))
    const good = await compared(p, {}, { recipe: again, env })
    assert.deepEqual([failed, good].map(outcomes), [four('does not install'), four('pass')])
    const [one, two, ...more] = installsOf(p).slice(2)
    assert.deepEqual([one?.layer, one?.run, two?.run, more], [two?.layer, failed.id, good.id, []])
    // One digest, of what npm printed.
    assert.deepEqual(installsOf(p).map((l) => l.keyInputs[11]), four(sha256('{ "a": 1 }')))
  })
})

for (const [what, said] of [['fails', 'npm config list exited 4'], ['prints no JSON', 'npm config list printed no JSON']] as const) {
  test(`an npm that ${what} when asked for its configuration: the layer is that run's alone, which is said, and none of its words is written`, async () => {
    await withNpm(async () => {
      // B has a manifest of its own, so there are two layers, and npm is asked once.
      const p = project({}, { 'src/left.mjs': 'export const left = 6\n', 'package.json': '{ "name": "other" }\n' })
      const { dir, env } = home()
      if (what === 'fails') write(dir, 'broken', '')
      else write(dir, 'settings', 'zq-no-json')
      const r = await compared(p, {}, { b: [p.id('package.json')], recipe: recipe(PASS, { ...NPM_INSTALL, env: THREE }), env })
      assert.deepEqual(outcomes(r), four('pass'))
      assert.deepEqual(installsOf(p).map((l) => l.keyInputs.slice(10)), [[r.id, null], [r.id, null]])
      assert.deepEqual(r.cells.map((c) => c.note), [`${said}, so its packages are for this run alone`, null, null, null])
      // In a folder where npm finds no project's settings above it.
      assert.equal(fs.readFileSync(path.join(dir, 'asked'), 'utf8'), 'config list --json --no-update-notifier\npackage.json\n')
      assert.equal(fs.existsSync(path.join(r.work, 'installing')), false)
      holdsNone(p, path.basename(dir), 'zq-no-json')
    })
  })
}

test('the note of a failed npm install has npm\'s reason, and not the lines about its log, which name a folder of this machine', async () => {
  await withNpm(async () => {
    const p = project()
    const { dir, env } = home()
    write(dir, 'settings', '{}')
    const file = recipe(PASS, { ...NPM_INSTALL, env: THREE })
    // Each way npm ends a failure.
    for (const end of [`A complete log of this run can be found in: ${dir}`, `Log files were not written due to an error writing to the directory: ${dir}\nnpm error You can rerun the command with \`--loglevel=verbose\` to see the logs in your terminal`]) {
      write(dir, 'fails', `npm error code E404\nnpm error no such zq\nnpm error ${end}\n`)
      const r = await compared(p, {}, { recipe: file, env })
      assert.deepEqual(outcomes(r), four('does not install'))
      for (const c of r.cells) assert.match(c.note ?? '', /^the install exited 3: npm error no such zq; its output: /)
      assert.ok(!fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8').includes(path.basename(dir)))
      // The program's own words are kept whole.
      assert.ok(fs.readFileSync(path.join(r.dir, 'install-1.err'), 'utf8').includes(end.split('\n')[0] as string))
    }
  })
})

test('a version with no package.json is not installed by npm, which would do it in a folder above: unless the command says where', async () => {
  await withNpm(async () => {
    // The unit of B is the package.json: neither and A have none.
    const w = world({ 'a.txt': 'a\n' })
    pin(w)
    write(w.root, 'a.txt', 'A\n')
    write(w.root, 'package.json', '{ "name": "p" }\n')
    const units = now(w).units
    const id = (name: string): number => units.find((u) => u.path === name)?.id ?? 0
    const host = tmp('compare-host')
    write(host, 'package.json', '{ "name": "host" }\n')
    const { env } = home()
    write(env.HOME as string, 'settings', '{}')
    const ran = (install: string[]): Promise<RunRecord> => run({ ...w, a: [id('a.txt')], b: [id('package.json')], env, work: path.join(host, 'work'), places: { temp: tmp('compare-temp'), above: () => [] }, recipe: recipe(PASS, { ...NPM_INSTALL, install, env: THREE }) })

    const r = await ran(['npm', 'ci'])
    assert.deepEqual(outcomes(r), ['does not install', 'does not install', 'pass', 'pass'])
    assert.deepEqual(fs.readdirSync(host).sort(), ['package.json', 'work'], 'nothing was made above the work folder')
    for (const c of r.cells.slice(0, 2)) assert.match(c.note ?? '', /^the install: this version has no package\.json and npm would work in a folder above; its output: /)
    const [line] = installsOf(w)
    assert.deepEqual([line?.exit, line?.timedOut, line?.packages], [null, false, null])
    for (const install of [['npm', 'ci', '--prefix=.'], ['npm', 'ci', '-C', '.', '--prefix=.']]) assert.deepEqual(outcomes(await ran(install)), four('pass'), install.join(' '))
  })
})

test('whose layer a set of inputs makes: any run\'s, or one run\'s alone', () => {
  const scope = (install: string[], env: string[], settings: string | null = null, above = false): unknown[] => inputsOf(readRecipe(recipe('', { install, manifests: ['x'], packages: ['y'], env })), [['x', null]], 'this-run', settings, above).slice(10)
  const [any, one] = [[null, 'd'], ['this-run', 'd']]
  for (const env of [[], THREE, ['HOME']]) assert.deepEqual(scope(['npm', 'ci'], env, 'd'), any, env.join())
  for (const env of [[...THREE, 'PATH'], ['HOMES']]) assert.deepEqual(scope(['npm', 'ci'], env, 'd'), one, env.join())
  // Letter case makes another variable, but not on Windows.
  assert.deepEqual(scope(['npm', 'ci'], ['home', 'AppData'], 'd'), process.platform === 'win32' ? any : one)
  assert.deepEqual(scope(['npm', 'ci'], []), ['this-run', null], 'npm did not say')
  // With something above the work folder no layer is any run's, whatever installs it.
  assert.deepEqual([scope(['npm', 'ci'], [], 'd', true), scope(['node', 'x'], [], null, true)], [one, ['this-run', null]])
  // As before for the others: the three are npm's.
  assert.deepEqual([scope(['node', 'x'], []), scope(['node', 'x'], ['HOME']), scope(['pnpm', 'i'], [])], [[null, null], ['this-run', null], ['this-run', null]])
})
