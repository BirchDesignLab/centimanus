// A store that older compare code made, with locks this code does not have: it is read and never
// written, and a new one is made beside it. The store in older-store.json was made by that code
// (scripts/probes/compare-older-store.mjs): a start, two captures, one run.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { keepWatch, now, pin, show } from '../src/compare.ts'
import { openStore } from '../src/git.ts'
import { main } from '../src/main.ts'
import { olderPlace, storePlace } from '../src/where.ts'
import { PASS, picture, recipe, storeDir, tmp, world, write } from './helpers.ts'
import { compared, layersIn, project } from './packages.ts'

const KEPT = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'older-store.json'), 'utf8')) as { files: Record<string, { text: string } | { base64: string }> }

type Older = { root: string; data: string; dir: string }

function older(): Older {
  const w = world({ 'a.txt': 'A\n', 'b.txt': 'B\n' })
  const dir = olderPlace(w.data, w.root)
  const places = { '<store>': dir, '<data>': w.data, '<root>': w.root, '<node>': process.execPath }
  for (const [name, kept] of Object.entries(KEPT.files)) {
    if ('base64' in kept) write(dir, name, Buffer.from(kept.base64, 'base64'))
    else write(dir, name, Object.entries(places).reduce((text, [called, folder]) => text.replaceAll(called, name.endsWith('config') ? folder.split(path.sep).join('/') : JSON.stringify(folder).slice(1, -1)), kept.text))
  }
  return { ...w, dir }
}

// Every name in a folder, empty folders too, every byte, and when each was last written.
const whole = (dir: string): unknown => [picture(dir), fs.readdirSync(dir, { recursive: true }).map((name) => [name, fs.statSync(path.join(dir, String(name))).mtimeMs])]

async function cli(w: { root: string; data: string }, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const said = { out: '', err: '' }
  const code = await main([...argv, '--root', w.root], { cwd: w.root, env: { ...process.env, CENTIMANUS_WORK: undefined, CENTIMANUS_DATA: w.data }, out: (t) => void (said.out += t), err: (t) => void (said.err += t) })
  return { code, ...said }
}

const RUN = ['run', '--a', '1', '--b', '2', '--recipe', recipe(PASS)]
const madeNone = (w: Older): void => assert.deepEqual(fs.readdirSync(w.data), ['compare'])

test('show and chain read an older store and say so in one line, and nothing in it is written or moved', async () => {
  const w = older()
  const before = whole(w.dir)
  const line = `compare: ${w.dir} is a store of older compare code: it is read, and nothing is written in it. \`pin\` makes a new one\n`
  const chained = await cli(w, 'chain')
  assert.deepEqual([chained.code, chained.err], [0, line])
  assert.match(chained.out, /^ {2}0 {2}\S+ {2}the start\n {2}1 {2}\S+ {2}1 unit in 1 file: a\.txt\n {2}2 {2}\S+ {2}1 unit in 1 file: b\.txt\nits finish is capture 2\n$/)
  const shown = await cli(w, 'show')
  assert.deepEqual([shown.code, shown.err], [0, line])
  assert.match(shown.out, /^A: #1 a\.txt:1\nB: #2 b\.txt:1$/m)
  assert.match(shown.out, /^both {5}\S+ +pass +nothing to say$/m)
  assert.match(shown.out, /whether the worktree has moved on since that finish is not known: to look would write in the older store\n$/)
  assert.deepEqual(whole(w.dir), before)
  madeNone(w)
})

test('now and run refuse an older store and ask for a new pin, and nothing is made or changed', async () => {
  const w = older()
  const before = whole(w.dir)
  for (const argv of [['now'], ['now', '--flat'], RUN]) {
    const { code, err } = await cli(w, ...argv)
    assert.equal(code, 2)
    assert.ok(err.includes(w.dir) && /was taken by older compare code.*: `pin` again/.test(err), err)
  }
  assert.deepEqual(whole(w.dir), before)
  madeNone(w)
  // With no start in it nothing is said of one.
  fs.rmSync(path.join(w.dir, 'state.json'))
  assert.equal((await cli(w, 'now')).err, `compare: no start for ${w.root}: pin first\n`)
})

test('pin makes a new store, says once that the older one stays, and from then on the new one is used without a word', async () => {
  const w = older()
  const before = whole(w.dir)
  const said: string[] = []
  const ask = { ...w, say: (line: string): void => void said.push(line) }
  // A pin that comes to nothing leaves no start, so the older store is still what is read.
  let n = 0
  assert.throws(() => pin({ ...ask, between: () => write(w.root, 'a.txt', `${++n}\n`) }), /still changing/)
  assert.equal(show(ask).record.finish.tree.length, 40)
  assert.throws(() => now(ask), /pin first/)
  said.length = 0

  pin(ask)
  assert.deepEqual(said, [`the store older compare code made stays as it is in ${w.dir}, and that code can still read it`])
  said.length = 0
  write(w.root, 'a.txt', 'again\n')
  write(w.root, 'b.txt', 'again\n')
  assert.deepEqual(now(ask).units.map((u) => u.path), ['a.txt', 'b.txt'])
  assert.throws(() => show(ask), /no run yet/)
  pin(ask)
  assert.deepEqual(said, [])
  assert.deepEqual(whole(w.dir), before)
})

test('where a lock of older code stands in its store, live or dead, show and chain refuse and name it, and nothing is moved', async () => {
  const { pid: dead } = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  const w = older()
  // The last is a lock another command had moved out of the way as it was stopped or killed.
  for (const [name, pid] of [['lock', process.pid], ['lock', dead], ['running', process.pid], ['running', dead], ['lock-12-ab-gone', dead]] as const) {
    write(path.join(w.dir, name), 'holder.json', JSON.stringify({ command: 'run', pid, at: '2026-01-01T00:00:00.000Z' }))
    const before = whole(w.dir)
    for (const command of ['show', 'chain']) {
      const { code, out, err } = await cli(w, command)
      assert.deepEqual([code, out], [2, ''])
      assert.ok(err.includes(`${path.join(w.dir, name)} is a lock of older compare code`), err)
    }
    for (const argv of [['now'], RUN]) {
      const { code, err } = await cli(w, ...argv)
      assert.equal(code, 2)
      assert.match(err, /`show` and `chain` still read it, unless a lock of that code stands there/)
    }
    assert.deepEqual(whole(w.dir), before)
    fs.rmSync(path.join(w.dir, name), { recursive: true })
  }
  madeNone(w)
})

test('what an older store never wrote down is said not to be known, and is not worked out', async () => {
  // As a watch of older code leaves it: captures and a finish, and no command that listed the units.
  const w = older()
  fs.rmSync(path.join(w.dir, 'edges'), { recursive: true })
  fs.rmSync(path.join(w.dir, 'edges.json'))
  const before = whole(w.dir)
  const { code, out } = await cli(w, 'chain')
  assert.equal(code, 0)
  assert.match(out, /its finish is capture 2\nnot listed: captures 1, 2\. What came with them was never written down in this older store, so it is not known\n$/)
  assert.deepEqual(whole(w.dir), before)
})

test('a store that says another layout, or none, is refused by every command, and nothing is made in it', async () => {
  for (const said of ['{ "layout": 3 }', 'half', null]) {
    const w = world()
    const dir = storePlace(w.data, w.root)
    write(dir, 'mine.txt', 'mine\n')
    if (said !== null) write(dir, 'layout.json', said)
    const before = whole(dir)
    for (const argv of [['pin'], ['now'], ['chain'], ['show'], ['run', '--a', '1', '--b', '2', '--recipe', 'none.json']]) {
      const { code, err } = await cli(w, ...argv)
      assert.equal(code, 2)
      assert.ok(err.includes(`the store ${dir} is not laid out as this code knows it`), err)
    }
    assert.deepEqual(whole(dir), before)
  }
})

test('a store folder that stands with no layout, empty or not, is refused with what to do, and stays as it is', async () => {
  for (const left of [null, 'layout.json.123.tmp']) {
    const w = world()
    const dir = storePlace(w.data, w.root)
    fs.mkdirSync(dir, { recursive: true })
    if (left !== null) write(dir, left, '{')
    const before = whole(dir)
    const { code, err } = await cli(w, 'pin')
    assert.equal(code, 2)
    assert.ok(err.includes(`the store ${dir} `) && /has no layout\.json.*Delete it if nothing in it is wanted/.test(err), err)
    assert.deepEqual(whole(dir), before)
  }
})

test('one killed as it makes a store leaves none that is seen without its layout, and the next makes it', () => {
  for (const step of ['writeFileSync', 'renameSync']) {
    const w = world()
    const dir = storePlace(w.data, w.root)
    const script = `import fs from 'node:fs'
const { makeStore } = await import(${JSON.stringify(new URL('../src/git.ts', import.meta.url).href)})
fs.${step} = () => process.kill(process.pid, 'SIGKILL')
makeStore(${JSON.stringify(dir)})
process.stdout.write('made')`
    const killed = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { encoding: 'utf8', windowsHide: true })
    assert.deepEqual([killed.status === 0, killed.stdout, killed.stderr], [false, '', ''])
    assert.equal(fs.readdirSync(path.dirname(dir)).length, 1, 'it was killed on the way')
    assert.equal(fs.existsSync(dir), false)
    pin(w)
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'layout.json'), 'utf8')).layout, 2)
  }
})

test('a new store that a watch has begun is the one that is read, though it has no start yet', async () => {
  const w = older()
  keepWatch(openStore(storePlace(w.data, w.root)), [])
  for (const command of ['show', 'chain']) {
    const { code, err } = await cli(w, command)
    assert.equal(code, 2)
    assert.match(err, /^compare: the watch of .* has taken no capture yet\n$/)
  }
})

test('commands that make one store at the same instant leave one, whole', async () => {
  for (let round = 0; round < 2; round++) {
    const w = world()
    const script = `const { pin } = await import(${JSON.stringify(new URL('../src/compare.ts', import.meta.url).href)})
while (Date.now() < ${Date.now() + 500});
try { pin(${JSON.stringify(w)}) } catch (e) { process.stderr.write(e.constructor.name + ' ' + e.message); process.exitCode = 2 }`
    const ends = await Promise.all(
      Array.from({ length: 3 }, () => {
        const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
        let err = ''
        child.stderr.on('data', (d) => (err += String(d)))
        return new Promise<{ code: number | null; err: string }>((resolve) => child.on('close', (code) => resolve({ code, err })))
      }),
    )
    assert.ok(ends.some((e) => e.code === 0), JSON.stringify(ends))
    for (const { code, err } of ends) if (code !== 0) assert.match(err, /^Refused another compare command is at work on this worktree/)
    // One folder, with nothing left beside it, that the next command works in.
    assert.equal(JSON.parse(fs.readFileSync(path.join(storeDir(w.data), 'layout.json'), 'utf8')).layout, 2)
    write(w.root, 'a.txt', 'two\n')
    assert.equal(now(w).units.length, 1)
  }
})

test('where older code works, in its temporary folder, its stores or a folder named for both, nothing is swept or changed', async () => {
  const p = project()
  const temp = tmp('compare-temp')
  const key = path.basename(storeDir(p.data))
  const theirs = path.join(temp, 'centimanus-work', key)
  write(theirs, 'cells/old/neither-1/a.txt', 'a\n')
  write(theirs, 'installing/old-1/a.txt', 'a\n')
  const before = whole(theirs)
  const places = { temp, above: () => [] }
  const said: string[] = []
  const say = (line: string): void => void said.push(line)
  await compared(p, {}, { places, say }, PASS)
  // Its stores are closed as a whole, and not the one of this worktree alone.
  const stores = path.dirname(olderPlace(p.data, p.root))
  for (const work of [path.dirname(theirs), stores, path.join(stores, 'another'), path.join(stores, key, 'cells')]) {
    await assert.rejects(compared(p, {}, { places, work }, PASS), /the work folder .* is inside .*: compare would write where it must only read/, work)
  }
  assert.deepEqual([whole(theirs), fs.existsSync(stores)], [before, false])

  // A folder the developer names for both. Older code has its lock and its cells in `<dir>/<key>`, a name this code does not use.
  const named = tmp('compare-work')
  write(path.join(named, key), 'running/holder.json', '{}')
  write(path.join(named, key), 'cells/theirs/a.txt', 'a\n')
  const was = whole(path.join(named, key))
  const r = await compared(p, {}, { places, work: named, say }, PASS)
  assert.deepEqual([r.work, said], [path.join(named, `${key}-2`), []])
  assert.deepEqual(whole(path.join(named, key)), was)
})
