// Layers: packages installed once, found again by a key, and looked at before a run uses them.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { sha256 } from '../src/digest.ts'
import { PASS, picture, storeDir, tmp } from './helpers.ts'
import { compared, FILES, INSTALL, installsOf, layerDir, layersIn, linesOf, MANIFESTS, outcomes, project } from './packages.ts'
import type { Project } from './packages.ts'

const only = (p: Project): string => {
  const keys = layersIn(p)
  assert.equal(keys.length, 1)
  return keys[0] as string
}

const FOUR = ['pass', 'pass', 'pass', 'pass']

test('2: four cells of one set of manifests take one install and one layer', async () => {
  // It says what is there before it installs, and where that is.
  const p = project({ 'tools/install.mjs': `import fs from 'node:fs'\nprocess.stdout.write(JSON.stringify([process.cwd(), fs.readdirSync('.', { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).length]) + '\\n')\n${(FILES['tools/install.mjs'] as string).replace("import fs from 'node:fs'\n", '')}` })
  const r = await compared(p, INSTALL, {}, PASS)
  assert.deepEqual(outcomes(r), FOUR)
  const key = only(p)
  assert.deepEqual(
    linesOf(p).filter((l) => l.kind.startsWith('install')).map((l) => [l.kind, l.id, 'layer' in l && l.layer]),
    [['install-start', `${r.id}/install-1`, key], ['install', `${r.id}/install-1`, key]],
  )
  // It is given the manifests and nothing else of the project, in a folder of the work folder, and the
  // layer has what it made.
  const [first, second] = fs.readFileSync(path.join(r.dir, 'install-1.out'), 'utf8').split('\n')
  const [cwd, files] = JSON.parse(first ?? '') as [string, number]
  assert.deepEqual([path.dirname(cwd), path.basename(cwd).slice(0, 65), files, second], [path.join(r.work, 'installing'), `${key}-`, MANIFESTS.length, 'installing'])
  assert.deepEqual(fs.readdirSync(path.join(r.work, 'installing')), [])
  assert.deepEqual(Object.keys(picture(path.join(layerDir(p, key), 'tree'))).sort(), ['node_modules/glue/data/one.txt', 'node_modules/glue/index.js', 'node_modules/glue/package.json'])
})

test('a changed manifest the recipe does not list is said in the row, and does not keep the cell from running', async () => {
  const p = project({ 'web/package.json': '{}\n' }, { 'src/left.mjs': 'export const left = 6\n', 'web/package.json': '{ "x": 1 }\n' })
  const r = await compared(p, INSTALL, { b: [p.id('web/package.json')] }, PASS)
  assert.deepEqual(outcomes(r), FOUR)
  assert.equal(layersIn(p).length, 1)
  const said = 'web/package.json changed, and the recipe does not list it in its manifests: the install did not read it'
  assert.deepEqual(r.cells.map((c) => c.note), [null, null, said, said])
})

const failing: [string, Record<string, unknown>, Record<string, unknown>, RegExp][] = [
  ['an install that fails', { how: 'fail' }, {}, /the install exited 3: no such version/],
  ['an install that does not end', { how: 'hang' }, { timeoutMs: 1500 }, /the install timed out/],
  ['a packages path not made', { how: 'elsewhere' }, {}, /the install: it did not make the folder node_modules/],
]

for (const [what, told, over, why] of failing) {
  test(`7: ${what} is "does not install" in every cell of its layer, tried once, and no layer is kept`, async () => {
    const p = project({ 'install.json': JSON.stringify(told) })
    const r = await compared(p, { ...INSTALL, ...over }, { twice: true })
    assert.deepEqual(outcomes(r), Array(4).fill('does not install'))
    for (const c of r.cells) assert.match(c.note ?? '', why)
    assert.deepEqual([layersIn(p), fs.readdirSync(path.join(r.work, 'installing'))], [[], []])
    const [line, ...more] = installsOf(p)
    assert.deepEqual([more.length, line?.packages, line?.timedOut], [0, null, told.how === 'hang'])
    // Each cell's line names the one install that failed, and so does run.json.
    const named = { key: line?.layer, install: line?.id, packages: null, copyMs: null, after: null }
    const kept = JSON.parse(fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8')) as typeof r
    for (const run of [r, kept]) assert.deepEqual(run.cells.flatMap((c) => c.attempts.map((a) => a.layer)), Array(4).fill(named))
    // What it said outlasts the folder it ran in, and the row says where it is.
    const err = path.join(storeDir(p.data), line?.err ?? '')
    assert.equal(fs.readFileSync(err, 'utf8'), told.how === 'fail' ? 'no such version\n' : '')
    assert.ok(r.cells[0]?.note?.includes(path.join(r.dir, 'install-1.out')))
  })
}

test('7: a link out of the tree is "does not install", and what it points at is as it was', async () => {
  const outside = tmp('compare-outside')
  fs.writeFileSync(path.join(outside, 'mine.txt'), 'mine\n')
  const before = picture(outside)
  const p = project({ 'install.json': JSON.stringify({ how: 'copy', links: { 'node_modules/out': outside } }) })
  const r = await compared(p, INSTALL)
  assert.deepEqual(outcomes(r), Array(4).fill('does not install'))
  assert.match(r.cells[0]?.note ?? '', /unsupported link node_modules\/out: it points outside/)
  assert.deepEqual(layersIn(p), [])
  assert.deepEqual(picture(outside), before)
})

test('7: a packages path that is itself a link is "does not install"', async () => {
  const p = project({ 'install.json': JSON.stringify({ how: 'elsewhere', links: { node_modules: 'modules' } }) })
  const r = await compared(p, INSTALL)
  assert.deepEqual(outcomes(r), Array(4).fill('does not install'))
  assert.match(r.cells[0]?.note ?? '', /unsupported link node_modules/)
})

const spoiled: [string, (folder: string) => void, RegExp][] = [
  ['with no layer.json', (folder) => fs.rmSync(path.join(folder, 'layer.json')), /an install that did not end had left them/],
  ['with a file changed since', (folder) => fs.writeFileSync(path.join(folder, 'tree/node_modules/glue/index.js'), 'changed\n'), /node_modules was not as it had been installed/],
  ['with a file more', (folder) => fs.writeFileSync(path.join(folder, 'tree/node_modules/more.js'), ''), /node_modules was not as it had been installed/],
  ['with its packages gone', (folder) => fs.rmSync(path.join(folder, 'tree/node_modules'), { recursive: true }), /not as they had been installed/],
  ['with a layer.json that is no JSON', (folder) => fs.writeFileSync(path.join(folder, 'layer.json'), '{'), /layer\.json could not be read/],
]

test('7: a layer that is not as it was installed is installed again, and the first row it is for says so', async () => {
  const p = project()
  await compared(p, INSTALL, {}, PASS)
  const key = only(p)
  const tree = path.join(layerDir(p, key), 'tree')
  const before = picture(tree)
  for (const [what, spoil, why] of spoiled) {
    const done = installsOf(p).length
    spoil(layerDir(p, key))
    const r = await compared(p, INSTALL, {}, PASS)
    assert.deepEqual(outcomes(r), FOUR, what)
    assert.match(r.cells[0]?.note ?? '', /its packages were installed again/, what)
    assert.match(r.cells[0]?.note ?? '', why, what)
    assert.deepEqual(r.cells.slice(1).map((c) => c.note), [null, null, null], what)
    assert.equal(installsOf(p).length, done + 1, what)
    assert.deepEqual(picture(tree), before, what)
    const kept = JSON.parse(fs.readFileSync(path.join(layerDir(p, key), 'layer.json'), 'utf8')) as { install: string }
    assert.equal(kept.install, `${r.id}/install-1`, what)
  }
})

test('every install keeps its own output: a layer installed again at one key writes over nothing', async () => {
  // Each install says something no other does.
  const p = project({ 'tools/install.mjs': `${FILES['tools/install.mjs']}process.stdout.write(process.hrtime.bigint() + '\\n')\nprocess.stderr.write(process.hrtime.bigint() + '\\n')\n` })
  const text = (from: string): string => fs.readFileSync(path.join(storeDir(p.data), from), 'utf8')
  const first = await compared(p, INSTALL, {}, PASS)
  const key = only(p)
  const [one] = installsOf(p)
  const said = [text(one?.out ?? ''), text(one?.err ?? '')]
  fs.writeFileSync(path.join(layerDir(p, key), 'tree/node_modules/more.js'), '')
  const second = await compared(p, INSTALL, {}, PASS)
  const installs = installsOf(p)
  assert.deepEqual(installs.map((l) => [l.layer, l.out, l.err]), [first, second].map((r) => [key, `runs/${r.id}/install-1.out`, `runs/${r.id}/install-1.err`]))
  assert.deepEqual([text(one?.out ?? ''), text(one?.err ?? '')], said)
  assert.match(text(installs[1]?.out ?? ''), /^installing\n\d+\n$/)
  assert.notEqual(text(installs[1]?.out ?? ''), said[0])
  assert.notEqual(text(installs[1]?.err ?? ''), said[1])
  assert.deepEqual(fs.readdirSync(layerDir(p, key)).sort(), ['layer.json', 'tree'])
})

test('14: a layer is found again by the next run; one whose recipe reads the environment is that run\'s alone', async () => {
  const p = project()
  await compared(p, INSTALL, {}, PASS)
  await compared(p, INSTALL, {}, PASS)
  assert.equal(installsOf(p).length, 1)
  assert.equal(installsOf(p)[0]?.keyInputs.at(-1), null)

  const env = { ...process.env, MY_SETTING: 'a value that is no name' }
  const runs = [await compared(p, { ...INSTALL, env: ['MY_SETTING'] }, { env }, PASS), await compared(p, { ...INSTALL, env: ['MY_SETTING'] }, { env }, PASS)]
  const scoped = installsOf(p).slice(1)
  assert.deepEqual(scoped.map((l) => [l.run, l.keyInputs.at(-1), l.keyInputs[6]]), runs.map((r) => [r.id, r.id, ['MY_SETTING']]))
  assert.equal(layersIn(p).length, 3)
  for (const l of installsOf(p)) assert.equal(l.layer, sha256(JSON.stringify(l.keyInputs)))
})

test('14: an installer that is another program has inputs no key holds, so its layer is that run\'s alone', async () => {
  const p = project()
  // The same Node by its full path: to the recipe it is another program.
  const over = { ...INSTALL, install: [process.execPath, 'tools/install.mjs'] }
  const [first, second] = [await compared(p, over, {}, PASS), await compared(p, over, {}, PASS)]
  assert.deepEqual(outcomes(second), FOUR)
  assert.deepEqual(installsOf(p).map((l) => [l.keyInputs[3], l.keyInputs.at(-1)]), [first, second].map((r) => [['other', process.execPath], r.id]))
})
