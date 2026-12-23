// Cells with installed packages: each has a copy of its own, what it does to it stays in it, and
// removing it touches nothing outside.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { mock, test } from 'node:test'
import { copyPackages } from '../src/cell.ts'
import { contentsOf } from '../src/digest.ts'
import { linkInside, removeFolder, takeLinksOff } from '../src/folder.ts'
import type { Remover } from '../src/folder.ts'
import { openStore, withFolder } from '../src/git.ts'
import type { Layer } from '../src/layer.ts'
import { git, PASS, picture, recipe, storeDir, tmp, write } from './helpers.ts'
import { BUILT, CHECK, compared, FILES, INSTALL, installsOf, layerDir, layersIn, MANIFESTS, outcomes, project } from './packages.ts'

const trees = (p: { data: string }): Record<string, string>[] => layersIn(p).map((key) => picture(path.join(layerDir(p, key), 'tree')))

test('1: with packages and a build, neither, A and B pass and both fails, in the table and in run.json', async () => {
  const p = project()
  const r = await compared(p)
  const rows = [
    ['neither', 'pass', 'the bundle says 2'],
    ['A', 'pass', 'the bundle says 7'],
    ['B', 'pass', 'the bundle says 7'],
    ['both', 'fail', 'the bundle says 12'],
  ]
  assert.deepEqual(r.cells.map((c) => [c.name, c.outcome, c.summary]), rows)
  const kept = JSON.parse(fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8')) as typeof r
  assert.deepEqual(kept.cells.map((c) => [c.name, c.outcome, c.summary]), rows)
})

test('3: a cell that changes a manifest gets a layer of its own and a real outcome, and the others share one', async () => {
  // B changes what is installed: one more between the parts.
  const p = project({}, { 'src/left.mjs': 'export const left = 6\n', 'vendor/glue/index.js': "export const glue = (parts) => parts.join('').replace('right = 1', 'right = 9')\n" })
  const r = await compared(p, BUILT, { b: [p.id('vendor/glue/index.js')] })
  assert.deepEqual(r.cells.map((c) => [c.outcome, c.summary]), [['pass', 'the bundle says 2'], ['pass', 'the bundle says 7'], ['pass', 'the bundle says 10'], ['fail', 'the bundle says 15']])
  assert.equal(layersIn(p).length, 2)
})

// What is in it is the developer's own.
function outside(): { dir: string; before: Record<string, string> } {
  const dir = tmp('compare-outside')
  write(dir, 'mine.txt', 'mine\n')
  write(dir, 'deep/er/mine.txt', 'mine too\n')
  fs.mkdirSync(path.join(dir, 'empty'))
  return { dir, before: picture(dir) }
}

test('4: removing a cell takes its links off and leaves what they point at byte for byte as it was', async () => {
  const p = project()
  const out = outside()
  const links = ['node_modules/out', 'deep/er/out', 'out']
  const script = `import fs from 'node:fs'
fs.mkdirSync('deep/er', { recursive: true })
for (const link of ${JSON.stringify(links)}) fs.symlinkSync(process.env.OUT, link, 'junction')
${PASS}`
  const r = await compared(p, { ...INSTALL, env: ['OUT'] }, { env: { ...process.env, OUT: out.dir } }, script)
  assert.deepEqual(r.cells.map((c) => [c.outcome, c.note]), Array(4).fill(['pass', null]))
  assert.deepEqual(picture(out.dir), out.before)
  assert.ok(fs.existsSync(path.join(out.dir, 'empty')))
  assert.equal(fs.existsSync(path.join(storeDir(p.data), 'cells')), false, 'and the cells are gone')
})

// A remover that goes through links, as some do. Removing has to be safe with this one too.
const through: Remover = (folder) => {
  for (const name of fs.readdirSync(folder)) {
    const at = path.join(folder, name)
    if (fs.statSync(at).isDirectory()) through(at, {})
    else fs.unlinkSync(at)
  }
  fs.rmdirSync(folder)
}

function withLinks(to: string): string {
  const folder = path.join(tmp('compare-linked'), 'cell')
  write(folder, 'a/b/file.txt', 'x')
  fs.symlinkSync(to, path.join(folder, 'a', 'b', 'out'), 'junction')
  fs.symlinkSync(to, path.join(folder, 'out'), 'junction')
  return folder
}

test('4: the links are off before anything is removed, so even a remover that follows links takes nothing outside', () => {
  const lost = outside()
  try {
    through(withLinks(lost.dir), {})
  } catch {
    // some systems stop at the link itself, when what was behind it is gone already
  }
  assert.notDeepEqual(picture(lost.dir), lost.before, 'this remover does follow links')

  const out = outside()
  const folder = withLinks(out.dir)
  removeFolder(folder, through)
  assert.equal(fs.existsSync(folder), false)
  assert.deepEqual(picture(out.dir), out.before)

  // A folder that is itself a link: the link goes.
  const link = path.join(tmp('compare-linked'), 'cell')
  fs.symlinkSync(out.dir, link, 'junction')
  removeFolder(link)
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined)
  assert.deepEqual(picture(out.dir), out.before)
  takeLinksOff(path.join(out.dir, 'never made'))
})

test('4: a scratch folder is removed the same way, and nothing else in compare/src removes a folder', () => {
  const out = outside()
  let folder = ''
  withFolder(openStore(path.join(tmp('compare-store'), 'store')), (dir) => {
    folder = dir
    fs.symlinkSync(out.dir, path.join(dir, 'out'), 'junction')
  })
  assert.equal(fs.existsSync(folder), false)
  assert.deepEqual(picture(out.dir), out.before)

  const src = path.resolve(import.meta.dirname, '..', 'src')
  const removing = fs.readdirSync(src).filter((name) => /recursive: true, force|\.rm\(|rmdirSync\([^)]*recursive/.test(fs.readFileSync(path.join(src, name), 'utf8')))
  assert.deepEqual(removing, ['folder.ts'])
})

test('a link is made only inside the folder it is for: any other throws, and is not made', () => {
  const folder = path.join(tmp('compare-linked'), 'cell')
  fs.mkdirSync(folder)
  const made = path.join(folder, 'link')
  for (const target of [path.dirname(folder), `${folder}-2`, path.join(folder, '..', 'other')]) {
    assert.throws(() => linkInside(folder, made, target, true), /it would leave/)
    assert.throws(() => linkInside(folder, path.join(target, 'link'), folder, true), /it would leave/)
  }
  assert.deepEqual(fs.readdirSync(folder), [])
})

test('5: what a build adds to its packages stays in that cell: the layer is as it was and the next cell does not have it', async () => {
  const p = project({
    'tools/adds.mjs': `import fs from 'node:fs'
if (fs.existsSync('node_modules/.cache')) process.exit(7)
fs.mkdirSync('node_modules/.cache')
fs.writeFileSync('node_modules/.cache/x', 'x')
await import('./build.mjs')
`,
  })
  await compared(p, INSTALL, {}, PASS)
  const before = trees(p)
  const r = await compared(p, { ...BUILT, build: ['node', 'tools/adds.mjs'] }, { twice: true })
  assert.deepEqual(outcomes(r), ['pass', 'pass', 'pass', 'fail'])
  for (const a of r.cells.flatMap((c) => c.attempts)) assert.deepEqual(a.layer?.after, { new: 1, changed: 0, gone: 0, first: 'node_modules/.cache/x' })
  assert.deepEqual(trees(p), before)
})

const GLUE = 'node_modules/glue/index.js'
const spoils: [string, string, RegExp][] = [
  ['changes a file of its packages', `fs.appendFileSync('${GLUE}', '// more')`, /node_modules\/glue\/index\.js was changed/],
  ['deletes a file of them', `fs.rmSync('${GLUE}')`, /node_modules\/glue\/index\.js is gone/],
  ['puts a folder where a file was', `fs.rmSync('${GLUE}'); fs.mkdirSync('${GLUE}'); fs.writeFileSync('${GLUE}/x', '')`, /node_modules\/glue\/index\.js was changed/],
  ['deletes all of them', "fs.rmSync('node_modules', { recursive: true })", /node_modules\/glue\/data\/one\.txt is gone/],
]

for (const [what, code, why] of spoils) {
  test(`6: a build or a check that ${what} makes the cell "indeterminate", and the layer is as it was`, async () => {
    const p = project({ 'tools/spoils.mjs': `import fs from 'node:fs'\nawait import('./build.mjs')\n${code}\n` })
    await compared(p, INSTALL, {}, PASS)
    const before = trees(p)
    const built = await compared(p, { ...BUILT, build: ['node', 'tools/spoils.mjs'] })
    const checked = await compared(p, BUILT, {}, `import fs from 'node:fs'\n${CHECK}${code}\n`)
    for (const r of [built, checked]) {
      assert.deepEqual(outcomes(r), Array(4).fill('indeterminate'))
      assert.match(r.cells[0]?.note ?? '', why)
      assert.match(r.cells[3]?.note ?? '', /otherwise fail/)
      assert.equal(r.cells[0]?.summary, null)
      const [line] = r.cells[0]?.attempts ?? []
      assert.ok((line?.layer?.after?.changed ?? 0) + (line?.layer?.after?.gone ?? 0) > 0)
      assert.match(`${line?.layer?.after?.first} `, new RegExp(`^${why.source.split(' ')[0]} `))
      // What the check said stays on record.
      assert.deepEqual([line?.outcome, line?.check?.verdict], ['indeterminate', 'pass'])
    }
    assert.deepEqual(trees(p), before)
  })
}

test("8: a workspace folder the installer linked is, in a cell, that cell's own: a build that imports it by name sees that cell's source", async () => {
  const p = project(
    {
      'install.json': JSON.stringify({ how: 'copy', links: { 'node_modules/work': 'packages/work', 'node_modules/glue/sources': 'src' } }),
      'packages/work/package.json': '{ "name": "work", "type": "module", "exports": "./index.js" }\n',
      'packages/work/index.js': 'export const extra = 0\n',
      'tools/works.mjs': `import fs from 'node:fs'
import { extra } from 'work'
if (!fs.realpathSync('node_modules/work').startsWith(fs.realpathSync('.'))) process.exit(8)
// Linked to a folder the install never saw: no manifest is in it.
if (fs.readFileSync('node_modules/glue/sources/left.mjs', 'utf8') !== fs.readFileSync('src/left.mjs', 'utf8')) process.exit(9)
await import('./build.mjs')
fs.writeFileSync('dist/bundle.mjs', fs.readFileSync('dist/bundle.mjs', 'utf8').replace('right = 1', 'right = ' + (1 + extra)))
`,
    },
    { 'src/left.mjs': 'export const left = 6\n', 'packages/work/index.js': 'export const extra = 5\n' },
  )
  const r = await compared(p, { ...BUILT, manifests: [...MANIFESTS, 'packages/work/package.json'], build: ['node', 'tools/works.mjs'] }, { b: [p.id('packages/work/index.js')] })
  assert.deepEqual(r.cells.map((c) => [c.outcome, c.summary ?? c.note]), [['pass', 'the bundle says 2'], ['pass', 'the bundle says 7'], ['pass', 'the bundle says 7'], ['fail', 'the bundle says 12']])
  assert.equal(layersIn(p).length, 1)
})

test('a copy that cannot be made is "does not install", told from a failed install: the line has the digests and says what was refused', async () => {
  const p = project({ 'install.json': JSON.stringify({ how: 'copy', links: { 'node_modules/work': 'packages/work' } }), 'packages/work/index.js': 'x\n' })
  // As on a system that does not let this account make a link: only in a cell, so the layer is made.
  const real = fs.symlinkSync
  mock.method(fs, 'symlinkSync', (target: fs.PathLike, at: fs.PathLike, type?: fs.symlink.Type) => {
    if (String(at).includes(`${path.sep}cells${path.sep}`)) throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' })
    real(target, at, type)
  })
  try {
    const r = await compared(p, INSTALL, {}, PASS)
    assert.deepEqual(outcomes(r), Array(4).fill('does not install'))
    assert.match(r.cells[0]?.note ?? '', /unsupported link node_modules\/work: this system does not let you make it/)
    const [install] = installsOf(p)
    const packages = install?.packages?.map(({ path, sha256 }) => ({ path, sha256 }))
    assert.equal(packages?.length, 1)
    const line = { key: install?.layer, install: install?.id, packages, copyMs: null, after: null, refused: 'unsupported link node_modules/work' }
    const kept = JSON.parse(fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8')) as typeof r
    for (const run of [r, kept]) assert.deepEqual(run.cells.flatMap((c) => c.attempts.map((a) => [a.layer, a.build, a.check])), Array(4).fill([line, null, null]))
    assert.equal(layersIn(p).length, 1, 'the layer is good, and stays')
  } finally {
    mock.restoreAll()
  }
})

test('a copy of the packages has the rows of the layer, its links inside it, and shares no file with it', () => {
  const root = tmp('compare-layer')
  const tree = path.join(root, 'tree')
  write(tree, 'node_modules/x/index.js', 'x\n')
  write(tree, 'web/node_modules/y/index.js', 'y\n')
  fs.mkdirSync(path.join(tree, 'node_modules', 'none'))
  fs.symlinkSync(path.join(tree, 'web'), path.join(tree, 'node_modules', 'web'), 'junction')
  fs.symlinkSync(path.join(tree, 'src'), path.join(tree, 'node_modules', 'to-come'), 'junction')
  let toFile = true
  try {
    fs.symlinkSync(path.join('..', 'x', 'index.js'), path.join(tree, 'web', 'node_modules', 'y', 'link.js'), 'file')
    fs.rmSync(path.join(tree, 'web', 'node_modules', 'y', 'link.js'))
    fs.symlinkSync(path.join(tree, 'node_modules', 'x', 'index.js'), path.join(tree, 'web', 'node_modules', 'y', 'link.js'), 'file')
  } catch {
    toFile = false // this system lets no one make it
  }
  const names = ['node_modules', 'web/node_modules']
  const rows = names.map((name) => contentsOf(tree, path.join(tree, name)).rows)
  assert.deepEqual(rows[0], [['none', 'dir'], ['to-come', 'link', 'root:src'], ['web', 'link', 'root:web'], ['x/index.js', 'file', rows[0]?.[3]?.[2]]])
  assert.equal(rows[1]?.length, toFile ? 2 : 1)

  const cell = path.join(root, 'cell')
  write(cell, 'src/a.txt', 'a\n')
  copyPackages({ key: '', install: '', tree, packages: names.map((name) => ({ path: name, sha256: '', files: 0, bytes: 0 })), rows } satisfies Layer, cell)
  assert.deepEqual(names.map((name) => contentsOf(cell, path.join(cell, name)).rows), rows)
  assert.equal(fs.realpathSync(path.join(cell, 'node_modules', 'web')), path.join(cell, 'web'))
  assert.equal(fs.readFileSync(path.join(cell, 'node_modules', 'to-come', 'a.txt'), 'utf8'), 'a\n')
  // Two names of one file would let a cell write into the layer.
  assert.equal(fs.statSync(path.join(tree, 'node_modules/x/index.js')).nlink, 1)
  fs.writeFileSync(path.join(cell, 'node_modules/x/index.js'), 'other\n')
  assert.equal(fs.readFileSync(path.join(tree, 'node_modules/x/index.js'), 'utf8'), 'x\n')
})

test("15: a run with an install and a build changes nothing in the worktree or its repository, and takes nothing of the worktree's own node_modules", async () => {
  const p = project({ '.gitignore': 'node_modules/\ndist/\n' })
  // What the developer has installed: were it used, the build would end with 5.
  write(p.root, 'node_modules/glue/package.json', FILES['vendor/glue/package.json'] as string)
  write(p.root, 'node_modules/glue/index.js', 'process.exit(5)\n')
  write(p.root, 'dist/bundle.mjs', 'mine\n')
  const [before, status] = [picture(p.root), git(p.root, 'status', '--porcelain=v2')]
  const file = recipe(CHECK, BUILT)
  const r = await compared(p, BUILT, { recipe: file, twice: true })
  assert.deepEqual(outcomes(r), ['pass', 'pass', 'pass', 'fail'])
  assert.deepEqual(picture(p.root), before)
  assert.equal(git(p.root, 'status', '--porcelain=v2'), status)
})
