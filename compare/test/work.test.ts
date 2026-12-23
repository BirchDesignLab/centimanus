// Where cells are made and installs run: a folder with no `node_modules` or `package.json` above it,
// the one the developer names, or the store with a warning; and what an earlier run left there.
//
// Every place is given to the code under test, and only what a test made itself counts as being above
// one: what this machine has above its temporary folder is no matter here.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { mock, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { now, pin, show } from '../src/compare.ts'
import type { RunRecord } from '../src/compare.ts'
import { takeLock } from '../src/lock.ts'
import { main } from '../src/main.ts'
import { inside } from '../src/where.ts'
import { packagesAbove, takeWork } from '../src/work.ts'
import type { Places, Work } from '../src/work.ts'
import { git, PASS, picture, recipe, storeDir, tmp, write } from './helpers.ts'
import { compared, FILES, INSTALL, installsOf, layerDir, layersIn, outcomes, project } from './packages.ts'
import type { Project } from './packages.ts'

const GHOST = `import 'ghost'\n${PASS}`

/** A folder with a package in its `node_modules` that no project here declares. */
function host(): string {
  const dir = tmp('compare-host')
  write(dir, 'node_modules/ghost/package.json', '{ "name": "ghost", "type": "module", "exports": "./index.js" }\n')
  write(dir, 'node_modules/ghost/index.js', 'export default 1\n')
  return dir
}

/** The places of a machine where only what is in `made` is above anything. */
const places = (temp: string, ...made: string[]): Places => ({ temp, above: (folder) => packagesAbove(folder).filter((found) => made.some((dir) => inside(dir, found))) })

/** A project whose check asks for that package, and whose data folder is below it. */
function below(over: string, files: Record<string, string> = {}): Project & { key: string } {
  const p = project({ 'check.mjs': GHOST, ...files })
  const data = path.join(over, 'inner', 'data')
  fs.mkdirSync(data, { recursive: true })
  fs.renameSync(path.join(p.data, 'compare-2'), path.join(data, 'compare-2'))
  return { ...p, data, key: path.basename(storeDir(data)) }
}

const CHECKED = { check: ['node', 'check.mjs'] }
const CURE = 'Set CENTIMANUS_WORK (or --work) to a folder with no node_modules and no package.json above it to avoid this'
const four = (o: string): string[] => [o, o, o, o]
const lines = (out: string, start: string): string[] => out.split('\n').filter((l) => l.startsWith(start))
const listed = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])

async function cli(p: Project, argv: string[], env: Record<string, string> = {}, cwd = p.root): Promise<{ code: number; out: string }> {
  let out = ''
  const code = await main([...argv, '--root', p.root], { cwd, env: { ...process.env, CENTIMANUS_WORK: undefined, CENTIMANUS_DATA: p.data, ...env }, out: (t) => void (out += t), err: (t) => void (out += t) })
  return { code, out }
}

test('with a node_modules above the data folder the cells and the install are made elsewhere, and find no package of it', async () => {
  const over = host()
  const temp = tmp('compare-temp')
  const p = below(over)
  const ask = { places: places(temp, over) }
  const r = await compared(p, CHECKED, ask)
  const work = path.join(temp, 'centimanus-work-2', p.key)
  assert.deepEqual([r.work, r.above], [work, []])
  assert.deepEqual(outcomes(r), four('crashed'))
  assert.match(fs.readFileSync(path.join(r.dir, 'neither.stderr'), 'utf8'), /ERR_MODULE_NOT_FOUND/)
  const kept = JSON.parse(fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8')) as RunRecord
  assert.deepEqual([kept.work, kept.above], [work, []])
  const { out } = await cli(p, ['show'])
  assert.deepEqual([lines(out, 'warning: '), lines(out, 'cells made in ')], [[], [`cells made in ${work}`]])
  assert.deepEqual([fs.existsSync(work), fs.existsSync(path.join(storeDir(p.data), 'cells'))], [false, false], 'and nothing is left there')

  // An install that asks for it does not install, and leaves nothing.
  const file = recipe(PASS, { install: ['node', '-e', "require('ghost'); fs.mkdirSync('node_modules')"], manifests: ['package.json'], packages: ['node_modules'] })
  const installed = await compared(p, {}, { ...ask, recipe: file })
  assert.deepEqual(outcomes(installed), four('does not install'))
  assert.match(fs.readFileSync(path.join(installed.dir, 'install-1.err'), 'utf8'), /Cannot find module 'ghost'/)
  assert.deepEqual([layersIn(p), listed(path.join(work, 'installing')), listed(path.join(storeDir(p.data), 'installing'))], [[], [], []])
})

test('a folder the developer names is used as given: one below a node_modules is warned of by run and show, and recorded', async () => {
  const over = host()
  const p = project({ 'check.mjs': GHOST })
  const key = `${path.basename(storeDir(p.data))}-2`
  const file = recipe('', CHECKED)
  const run = ['run', '--a', '1', '--b', '2', '--recipe', file]
  const [work, modules] = [path.join(over, 'work'), path.join(over, 'node_modules')]
  const line = `warning: ${modules} is above the cells, so a module no cell holds can be found there and nothing records it. ${CURE}`
  // Whatever the environment names, the flag is the last word. It is read from where the command is typed.
  for (const [argv, env] of [[run, { CENTIMANUS_WORK: work }], [[...run, '--work', 'work'], { CENTIMANUS_WORK: tmp('compare-other') }]] as const) {
    const ran = await cli(p, [...argv], env, over)
    assert.equal(ran.code, 0, ran.out)
    for (const { out } of [ran, await cli(p, ['show'])]) {
      assert.equal(out.split('\n')[0], line)
      assert.deepEqual(lines(out, 'cells made in '), [`cells made in ${path.join(work, key)}`])
    }
    const { record } = show(p)
    assert.deepEqual([record.work, record.above[0], outcomes(record)], [path.join(work, key), modules, four('pass')])
  }
  assert.ok(!fs.readFileSync(path.join(storeDir(p.data), 'executions.jsonl'), 'utf8').includes('above'))
})

test('a package.json above is as much as a node_modules: a place below one is passed over, and one named there is warned of', async () => {
  const over = tmp('compare-host')
  write(over, 'package.json', '{ "name": "host" }\n')
  const temp = tmp('compare-temp')
  const p = below(over)
  const ask = { places: places(temp, over) }
  const r = await compared(p, {}, ask, PASS)
  assert.deepEqual([r.work, r.above], [path.join(temp, 'centimanus-work-2', p.key), []])
  const named = await compared(p, {}, { ...ask, work: path.join(over, 'work') }, PASS)
  assert.deepEqual([named.work, named.above], [path.join(over, 'work', `${p.key}-2`), [path.join(over, 'package.json')]])
  const { out } = await cli(p, ['show'])
  assert.deepEqual(lines(out, 'warning: '), [`warning: ${path.join(over, 'package.json')} is above the cells, so Node and npm can take it for a cell's own and nothing records it. ${CURE}`])
})

test('where nowhere is clean the store is used, and the warning stands', async () => {
  const over = host()
  const p = below(over)
  const r = await compared(p, CHECKED, { places: places(path.join(over, 'temp'), over) })
  assert.deepEqual([r.work, r.above, outcomes(r)], [storeDir(p.data), [path.join(over, 'node_modules')], four('pass')])
  const { out } = await cli(p, ['show'])
  assert.deepEqual([lines(out, 'warning: ').length, lines(out, 'cells made in ')], [1, []])
})

test('a layer made below a node_modules is that run\'s alone: the next installs again, and so does a clean one', async () => {
  const over = host()
  const p = project()
  const seen = { places: places(tmp('compare-temp'), over) }
  const below = { ...seen, work: path.join(over, 'work') }
  const [first, second, clean] = [await compared(p, INSTALL, below, PASS), await compared(p, INSTALL, below, PASS), await compared(p, INSTALL, seen, PASS)]
  assert.deepEqual(clean.above, [])
  assert.deepEqual(installsOf(p).map((l) => [l.run, l.keyInputs[10]]), [[first.id, first.id], [second.id, second.id], [clean.id, null]])
  // The one made where nothing is above is any run's.
  await compared(p, INSTALL, seen, PASS)
  assert.equal(installsOf(p).length, 3)
})

test('a key folder that is a link is not gone through: refused when named, passed over when it is the temporary one', async () => {
  const over = host()
  const p = below(over)
  const [work, temp, mine] = [tmp('compare-work'), tmp('compare-temp'), tmp('compare-mine')]
  write(mine, 'cells/precious/a.txt', 'mine\n')
  write(mine, 'installing/precious/a.txt', 'mine\n')
  fs.mkdirSync(path.join(temp, 'centimanus-work-2'))
  for (const link of [path.join(work, `${p.key}-2`), path.join(temp, 'centimanus-work-2', p.key)]) fs.symlinkSync(mine, link, 'junction')
  const before = picture(mine)
  await assert.rejects(compared(p, {}, { places: places(temp, over), work }, PASS), /the work folder .* is a link, and compare does not go through one\. Set CENTIMANUS_WORK \(or --work\)/)
  const r = await compared(p, {}, { places: places(temp, over) }, PASS)
  assert.equal(r.work, storeDir(p.data))
  assert.deepEqual(picture(mine), before)
})

test('a work folder whose cells or installing is a link is refused before anything is made', async () => {
  const p = project()
  const work = tmp('compare-work')
  const place = path.join(work, `${path.basename(storeDir(p.data))}-2`)
  for (const part of ['cells', 'installing']) {
    fs.mkdirSync(place)
    fs.symlinkSync(p.root, path.join(place, part), 'junction')
    const before = picture(p.root)
    await assert.rejects(compared(p, {}, { work }, PASS), new RegExp(`${part} is a link, .*Set CENTIMANUS_WORK \\(or --work\\)`))
    assert.deepEqual([fs.readdirSync(place), picture(p.root)], [[part], before])
    fs.unlinkSync(path.join(place, part))
    fs.rmdirSync(place)
  }
})

test('a named work folder inside the cells or installing of a candidate is refused: a run empties those', async () => {
  const p = project()
  const [store, temp] = [storeDir(p.data), tmp('compare-temp')]
  const elsewhere = path.join(temp, 'centimanus-work-2', path.basename(store))
  for (const work of [path.join(store, 'cells'), path.join(store, 'installing', 'deep'), path.join(elsewhere, 'cells'), path.join(elsewhere, 'installing')]) {
    await assert.rejects(compared(p, {}, { places: places(temp), work }, PASS), /the work folder .* is inside .*, which a run empties\. Set CENTIMANUS_WORK \(or --work\)/, work)
  }
  assert.deepEqual([listed(path.join(store, 'cells')), listed(path.join(store, 'installing')), fs.existsSync(elsewhere)], [[], [], false])
})

test('a work folder in the worktree or its git folder is refused, through a link too, and nothing is made there', async () => {
  const p = project()
  const link = path.join(tmp('compare-link'), 'link')
  fs.symlinkSync(p.root, link, 'junction')
  const [before, status] = [picture(p.root), git(p.root, 'status', '--porcelain=v2')]
  for (const work of [p.root, path.join(p.root, 'deep', 'er'), path.join(p.root, '.git'), link]) {
    await assert.rejects(compared(p, {}, { work }), /the work folder .* is inside .*: compare would write where it must only read\. Set CENTIMANUS_WORK \(or --work\)/)
  }
  // The temporary folder is passed over when it is the one there: a developer can compare such a folder.
  const r = await compared(p, {}, { places: { temp: p.root, above: () => [path.join(p.root, 'node_modules')] } }, PASS)
  assert.equal(r.work, storeDir(p.data))
  assert.deepEqual([picture(p.root), git(p.root, 'status', '--porcelain=v2')], [before, status])
})

test('what a killed run left of its cells and its install is removed by the next, which says so; nothing else is', async () => {
  const p = project({ 'install.json': '{ "how": "hang" }\n', 'tools/install.mjs': `import fs from 'node:fs'\nfs.writeFileSync('pid', String(process.pid))\n${(FILES['tools/install.mjs'] as string).replace("import fs from 'node:fs'\n", '')}` })
  const store = storeDir(p.data)
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.resolve(import.meta.dirname, '..', 'src', 'main.ts'), 'run', '--root', p.root, '--a', '1', '--b', '2', '--recipe', recipe(PASS, INSTALL), '--work', path.dirname(store)], {
    env: { ...process.env, CENTIMANUS_DATA: p.data },
    stdio: 'ignore',
    windowsHide: true,
  })
  const ended = new Promise((resolve) => child.on('exit', resolve))
  const pidOf = (): string => {
    const [folder] = listed(path.join(store, 'installing'))
    const file = path.join(store, 'installing', folder ?? '', 'pid')
    return folder !== undefined && fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  }
  while (!pidOf() && child.exitCode === null) await sleep(50)
  const pid = Number(pidOf())
  assert.ok(pid > 0, 'the install was started')
  child.kill('SIGKILL')
  await ended
  try {
    process.kill(pid)
  } catch {
    // Windows ended the install with the run that started it
  }
  assert.deepEqual([layersIn(p), listed(path.join(store, 'installing')).length, listed(path.join(store, 'cells')).length], [[], 1, 1], 'the layer has nothing of an install that did not end')

  // Leftovers in the other place a run could have used too, and what only looks like some.
  const [temp, outside] = [tmp('compare-temp'), tmp('compare-outside')]
  write(outside, 'mine.txt', 'mine\n')
  const other = path.join(temp, 'centimanus-work-2', path.basename(store))
  write(other, 'cells/old/neither-1/a.txt', 'a\n')
  fs.symlinkSync(outside, path.join(other, 'cells', 'old', 'out'), 'junction')
  const stays = [path.join(other, 'mine', 'cells', 'x'), path.join(other, 'cells.txt'), path.join(temp, 'centimanus-work-2', 'another', 'cells', 'x'), path.join(temp, 'cells', 'x')]
  for (const file of stays) write(path.dirname(file), path.basename(file), 'stays\n')

  const said: string[] = []
  const ask = { places: places(temp), say: (line: string): void => void said.push(line) }
  assert.deepEqual(outcomes(await compared(p, {}, ask, PASS)), four('pass'))
  assert.deepEqual(said, [`removed what an earlier run had left in ${[path.join(store, 'cells'), path.join(store, 'installing'), path.join(other, 'cells')].join(' and ')}: 3 folders`])
  assert.deepEqual([listed(path.join(store, 'cells')), listed(path.join(store, 'installing')), listed(path.join(other, 'cells'))], [[], [], []])
  assert.deepEqual(picture(outside), { 'mine.txt': picture(outside)['mine.txt'] })
  for (const file of stays) assert.equal(fs.readFileSync(file, 'utf8'), 'stays\n')

  // With nothing left, nothing is said.
  said.length = 0
  await compared(p, {}, ask, PASS)
  assert.deepEqual(said, [])
})

test('a run that cannot have the store sweeps nothing: whoever holds it may have cells there', async () => {
  const p = project()
  const store = storeDir(p.data)
  write(store, 'cells/theirs/neither-1/a.txt', 'a\n')
  write(store, 'installing/theirs-1/a.txt', 'a\n')
  const release = takeLock(store, 'run', () => {})
  try {
    await assert.rejects(compared(p, {}, { waitMs: 100 }, PASS), /another compare command is at work on this worktree: `run`/)
    assert.deepEqual([listed(path.join(store, 'cells')), listed(path.join(store, 'installing'))], [['theirs'], ['theirs-1']])
  } finally {
    release()
  }
})

test('two stores of one worktree share the folder elsewhere: what a run of the other has there is not removed, and it is not shared while that one is on', async () => {
  const over = host()
  const temp = tmp('compare-temp')
  const p = below(over)
  const work = path.join(temp, 'centimanus-work-2', p.key)
  write(work, 'cells/theirs/neither-1/a.txt', 'a\n')
  const holds = path.join(temp, 'centimanus-work-2', 'holds', p.key)
  fs.mkdirSync(holds, { recursive: true })
  const release = takeLock(holds, 'run', () => {}, 'running')
  try {
    await assert.rejects(compared(p, CHECKED, { places: places(temp, over) }), new RegExp(`a run of this worktree is on, and there is one at a time: \`run\`, process ${process.pid}`))
    // One that makes its cells in the store goes past it.
    assert.equal((await compared(p, CHECKED, { places: places(temp) })).work, storeDir(p.data))
    assert.deepEqual(listed(path.join(work, 'cells')), ['theirs'])
  } finally {
    release()
  }
  assert.equal((await compared(p, CHECKED, { places: places(temp, over) })).work, work)
  assert.deepEqual(listed(path.join(work, 'cells')), [])
})

test('a run leaves no empty folder behind, and takes nothing that holds something', async () => {
  const over = host()
  const temp = tmp('compare-temp')
  const p = below(over)
  const ask = { places: places(temp, over) }
  assert.deepEqual(outcomes(await compared(p, INSTALL, ask, PASS)), four('pass'))
  // Never the folder above the work folder, nor its lock beside it.
  assert.deepEqual(fs.readdirSync(path.join(temp, 'centimanus-work-2')), ['holds'])
  assert.ok(fs.statSync(path.join(temp, 'centimanus-work-2', 'holds', p.key, 'running.hold')).isFile())
  const work = path.join(temp, 'centimanus-work-2', p.key)
  write(work, 'mine.txt', 'mine\n')
  await compared(p, INSTALL, ask, PASS)
  assert.deepEqual(fs.readdirSync(work), ['mine.txt'])
  // In the store, the two folders and nothing else.
  const clean = project()
  await compared(clean, INSTALL, {}, PASS)
  assert.deepEqual(fs.readdirSync(storeDir(clean.data)).filter((name) => name === 'cells' || name === 'installing'), [])
})

/** The work folder of a run whose store is in a data folder of its own, with this folder named for it. */
const taken = (named: string, key: string, say: (line: string) => void = () => {}): Work =>
  takeWork({ store: path.join(tmp('compare-data'), 'compare-2', key), key, closed: [], named, places: places(tmp('compare-temp')), say })

test('two runs share a named work folder, and one begins as the other ends: it is refused until the folder is gone, and then has one', () => {
  const work = tmp('compare-work')
  const begin = (): Work => taken(work, '0123456789abcdef')
  const first = begin()
  const folder = first.dir
  assert.equal(fs.existsSync(folder), true)
  const met: string[] = []
  const meet = (): void => {
    try {
      met.push(`has ${begin().dir}`)
    } catch (e) {
      met.push((e as Error).message.split(':')[0] as string)
    }
  }
  const real = fs.rmdirSync
  mock.method(fs, 'rmdirSync', (dir: string) => {
    if (dir === folder) meet()
    real(dir)
    if (dir === folder) meet()
  })
  try {
    first.release()
  } finally {
    mock.restoreAll()
  }
  const refused = 'a run of this worktree is on, and there is one at a time'
  assert.deepEqual(met, [refused, refused])
  assert.equal(fs.existsSync(folder), false, 'one that is refused makes no folder')
  const second = begin()
  assert.deepEqual([second.dir, fs.existsSync(folder)], [folder, true])
  second.release()
})

test('a run named into the stores of another data folder shares nothing with a store made there meanwhile: both run, and neither removes what the other has', async () => {
  const A = project()
  const B = { ...A, data: tmp('compare-data') }
  const named = path.join(B.data, 'compare-2')
  const key = path.basename(storeDir(A.data))
  const said: string[] = []
  const say = (line: string): void => void said.push(line)
  // The store is made as the run of A is about to make its first cell folder, and that of B runs among A's cells.
  const real = fs.mkdirSync
  let made = false
  mock.method(fs, 'mkdirSync', (...args: Parameters<typeof fs.mkdirSync>) => {
    const at = String(args[0])
    if (!made && at.startsWith(named) && path.basename(path.dirname(at)) === 'cells') {
      made = true
      const edits = ['src/left.mjs', 'src/right.mjs'].map((name) => [name, fs.readFileSync(path.join(A.root, name))] as const)
      for (const [name] of edits) write(A.root, name, FILES[name] as string)
      pin(B)
      for (const [name, body] of edits) write(A.root, name, body)
      now(B)
    }
    return real(...args)
  })
  let beside: Promise<RunRecord> | undefined
  try {
    const r = await compared(A, {}, { work: named, say, during: (cell) => void (cell === 'neither' && (beside = compared(B, {}, { say }, PASS))) }, PASS)
    assert.ok(made && beside)
    const other = await beside
    assert.deepEqual([outcomes(r), outcomes(other), said], [four('pass'), four('pass'), []])
    assert.deepEqual([r.work, other.work], [path.join(named, `${key}-2`), path.join(named, key)])
  } finally {
    mock.restoreAll()
    await beside?.catch(() => {})
  }
})

test('a store of another layout, or a folder older code works in, keeps every byte where a work folder is named', () => {
  const key = '0123456789abcdef'
  for (const files of [{ 'layout.json': '{ "layout": 3 }' }, { 'store.git/HEAD': 'ref: refs/heads/master\n' }, { 'running/holder.json': '{}' }]) {
    const named = tmp('compare-work')
    const other = path.join(named, key)
    for (const [name, body] of Object.entries({ ...files, 'cells/theirs/a.txt': 'a\n' })) write(other, name, body)
    const whole = (): unknown => [picture(other), fs.readdirSync(other, { recursive: true })]
    const before = whole()
    const said: string[] = []
    const work = taken(named, key, (line) => said.push(line))
    assert.equal(work.dir, `${other}-2`)
    work.release()
    assert.deepEqual([whole(), said, fs.readdirSync(named).sort()], [before, [], [key, 'holds']])
  }
})

test('a place that was swept and not used keeps no empty folder, and whatever else it holds', async () => {
  const p = project()
  const temp = tmp('compare-temp')
  const above = path.join(temp, 'centimanus-work-2')
  const passed = path.join(above, path.basename(storeDir(p.data)))
  write(passed, 'cells/old/neither-1/a.txt', 'a\n')
  write(passed, 'installing/old-1/a.txt', 'a\n')
  // Nothing is above the store, so the cells are made there.
  const r = await compared(p, {}, { places: places(temp) }, PASS)
  assert.deepEqual([r.work, fs.readdirSync(above)], [storeDir(p.data), ['holds']])
  write(passed, 'cells/old/a.txt', 'a\n')
  write(passed, 'mine.txt', 'mine\n')
  await compared(p, {}, { places: places(temp) }, PASS)
  assert.deepEqual(fs.readdirSync(passed), ['mine.txt'])
})

test('packages are moved into their layer, or copied where the system will not move them: the same digest, each link to the same place in it', async () => {
  const p = project({ 'install.json': JSON.stringify({ how: 'copy', links: { 'node_modules/work': 'packages/work', 'node_modules/glue/up': 'node_modules/glue/data' } }) })
  const [work, other] = [tmp('compare-work'), tmp('compare-work')]
  await compared(p, INSTALL, { work }, PASS)
  const [key] = layersIn(p)
  const tree = path.join(layerDir(p, key ?? ''), 'tree')
  const targets = (): string[] => ['node_modules/work', 'node_modules/glue/up'].map((l) => path.resolve(path.dirname(path.join(tree, l)), fs.readlinkSync(path.join(tree, l))).replace(/[\\/]$/, ''))
  assert.deepEqual(targets(), ['packages/work', 'node_modules/glue/data'].map((t) => path.join(tree, t)))
  fs.rmSync(path.join(layerDir(p, key ?? ''), 'layer.json'))

  const real = fs.renameSync
  let refused = 0
  mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (from.includes(`${path.sep}installing${path.sep}`)) {
      refused++
      throw Object.assign(new Error('EXDEV: cross-device link not permitted, rename'), { code: 'EXDEV' })
    }
    real(from, to)
  })
  try {
    assert.deepEqual(outcomes(await compared(p, INSTALL, { work: other }, PASS)), four('pass'))
  } finally {
    mock.restoreAll()
  }
  assert.equal(refused, 1)
  const [moved, copied, ...more] = installsOf(p)
  assert.deepEqual([copied?.packages, more], [moved?.packages, []])
  assert.deepEqual(targets(), ['packages/work', 'node_modules/glue/data'].map((t) => path.join(tree, t)))
  for (const dir of [work, other]) assert.deepEqual(listed(path.join(dir, `${path.basename(storeDir(p.data))}-2`, 'installing')), [])
})
