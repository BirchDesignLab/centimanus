// What a capture holds, and that taking one writes nothing where it looks. Every repository here is
// made up and lives in a temp folder.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { capture, clash, HEAD, MACHINE } from '../src/capture.ts'
import type { Observer } from '../src/capture.ts'
import { chain, keepState, keepWatch, now, pin, run, show } from '../src/compare.ts'
import { git as gitOn, gitLine, gitStarts, openStore } from '../src/git.ts'
import type { Store } from '../src/git.ts'
import { worktreeKey } from '../src/where.ts'
import { bytesCheck, bytesIn, git, PASS, picture, read, recipe, refusing, storeDir, tmp, withGlobal, world, write } from './helpers.ts'
import type { Refusals } from './helpers.ts'

test('rule 1: pin, now, run and show leave every byte, the index, the refs and status as they were', async () => {
  const w = world({ 'a.txt': 'one\ntwo\n', 'b.txt': 'three\n', '.gitignore': 'out/\n' })
  write(w.root, 'a.txt', 'one staged\ntwo\n')
  git(w.root, 'add', 'a.txt')
  write(w.root, 'b.txt', 'three unstaged\n')
  write(w.root, 'new/untracked.txt', 'loose\n')
  write(w.root, 'out/built.txt', 'ignored\n')
  const seen = () => ({ files: picture(w.root), status: git(w.root, 'status', '--porcelain=v2', '--untracked-files=all'), refs: git(w.root, 'for-each-ref') })
  const before = seen()

  pin(w)
  assert.deepEqual(seen(), before, 'after pin')

  write(w.root, 'a.txt', 'one staged\ntwo saved later\n')
  // A tracked file newer than the index knows: a git that refreshed the index would write it now.
  fs.utimesSync(path.join(w.root, '.gitignore'), new Date(), new Date())
  write(w.root, 'b.txt', 'three unstaged and saved\n')
  const edited = seen()
  const n = now(w)
  assert.equal(n.units.length, 2)
  assert.deepEqual(seen(), edited, 'after now')

  await run({ ...w, a: [1], b: [2], recipe: recipe(`import fs from 'node:fs'\nfs.writeFileSync('a.txt', 'the check writes')\n${PASS}`) })
  assert.deepEqual(seen(), edited, 'after run')
  show(w)
  assert.deepEqual(seen(), edited, 'after show')
})

test('rule 2: a capture is the working bytes: not the staged ones, untracked in, ignored out', async () => {
  const names = ['staged.txt', 'loose.txt', 'out/built.txt', 'crlf.txt', 'bare.txt']
  const w = world({ 'staged.txt': 'committed\n', 'other.txt': 'x\n', '.gitignore': 'out/\n' })
  write(w.root, 'staged.txt', 'staged only\n')
  git(w.root, 'add', 'staged.txt')
  write(w.root, 'staged.txt', 'on disk\n')
  write(w.root, 'loose.txt', 'untracked\n')
  write(w.root, 'out/built.txt', 'ignored\n')
  write(w.root, 'crlf.txt', 'first\r\nsecond\r\n')
  write(w.root, 'bare.txt', 'no last newline')
  pin(w)
  write(w.root, 'other.txt', 'y\n')
  write(w.root, 'more.txt', 'z\n')
  now(w)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(names)) })
  assert.deepEqual(bytesIn(r, 'neither'), {
    'staged.txt': 'on disk\n',
    'loose.txt': 'untracked\n',
    'out/built.txt': null,
    'crlf.txt': 'first\r\nsecond\r\n',
    'bare.txt': 'no last newline',
  })
})

test('rule 2: bytes come back as they were whatever the tree says about line endings, hunks included', async () => {
  const w = world({ '.gitattributes': '* text=auto eol=lf\n', 'keep.txt': 'x\n' })
  write(w.root, 'crlf.txt', 'first\r\nsecond\r\nthird\r\n')
  write(w.root, 'bare.txt', 'a\r\nno last newline')
  pin(w)
  write(w.root, 'crlf.txt', 'first\r\nsecond changed\r\nthird\r\n')
  write(w.root, 'bare.txt', 'a\r\nno last newline still')
  now(w)
  // The units are in name order: bare.txt, then crlf.txt.
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(['crlf.txt', 'bare.txt'])) })
  assert.deepEqual(bytesIn(r, 'neither'), { 'crlf.txt': 'first\r\nsecond\r\nthird\r\n', 'bare.txt': 'a\r\nno last newline' })
  assert.deepEqual(bytesIn(r, 'both'), { 'crlf.txt': 'first\r\nsecond changed\r\nthird\r\n', 'bare.txt': 'a\r\nno last newline still' })
})

test('a tracked file that an ignore rule later matches is captured, and the repository exclude file holds', async () => {
  const w = world({ 'x.txt': 'x\n', 'y.txt': 'y\n', 'kept.gen': 'committed\n' })
  write(w.root, '.gitignore', '*.gen\n')
  write(w.root, 'kept.gen', 'tracked though ignored\n')
  write(w.root, 'other.gen', 'ignored\n')
  write(w.root, '.git/info/exclude', 'private/\n')
  write(w.root, 'private/secret.txt', 'not for the store\n')
  pin(w)
  write(w.root, 'x.txt', 'x2\n')
  write(w.root, 'y.txt', 'y2\n')
  now(w)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(['kept.gen', 'other.gen', 'private/secret.txt'])) })
  assert.deepEqual(bytesIn(r, 'neither'), { 'kept.gen': 'tracked though ignored\n', 'other.gen': null, 'private/secret.txt': null })
})

test('a repository inside the worktree and a link are left out, and said', async () => {
  const w = world()
  const outside = tmp('compare-outside')
  write(outside, 'theirs.txt', 'not this worktree\n')
  fs.symlinkSync(outside, path.join(w.root, 'linked'), 'junction')
  fs.mkdirSync(path.join(w.root, 'nested'))
  git(path.join(w.root, 'nested'), 'init', '-q')
  write(w.root, 'nested/inner.txt', 'another repository\n')
  const p = pin(w)
  assert.deepEqual(p.left.map((l) => l.path).sort(), ['linked', 'nested'])
  write(w.root, 'a.txt', 'two\n')
  write(w.root, 'b.txt', 'new\n')
  now(w)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(['linked/theirs.txt', 'nested/inner.txt'])) })
  assert.deepEqual(bytesIn(r, 'both'), { 'linked/theirs.txt': null, 'nested/inner.txt': null })
})

test('a file that becomes ignored after the pin leaves the capture; a recipe leaves out untracked files it names', () => {
  const w = world({ 'a.txt': 'one\n', 'logs/tracked.log': 'l\n' })
  write(w.root, 'loose.txt', 'x\n')
  const r = recipe(PASS, { capture: { exclude: ['logs/'] } })
  pin({ ...w, recipe: r })
  write(w.root, 'logs/tracked.log', 'changed\n')
  write(w.root, 'logs/new.log', 'new\n')
  assert.deepEqual(
    now(w).units.map((u) => u.path),
    ['logs/tracked.log'],
  )
  write(w.root, '.gitignore', 'loose.txt\n')
  assert.deepEqual(
    now(w).units.map((u) => [u.path, u.kind]),
    [
      // The capture before this one had it, so it is listed before what came since.
      ['logs/tracked.log', 'hunk'],
      ['.gitignore', 'added'],
      ['loose.txt', 'deleted'],
    ],
  )
})

test('rule 2: with "*.txt text eol=lf" in the tree a CRLF file comes back CRLF, and CRLF and LF are two trees', async () => {
  const w = world({ '.gitattributes': '*.txt text eol=lf\n*.bin filter=lfs\n', 'other.md': 'x\n' })
  write(w.root, 'a.txt', 'a\r\n')
  write(w.root, 'big.bin', 'not a pointer\r\n')
  pin(w)
  const crlf = now(w).finish.tree
  write(w.root, 'a.txt', 'a\n')
  const lf = now(w)
  assert.notEqual(lf.finish.tree, crlf)
  write(w.root, 'other.md', 'y\n')
  now(w)
  // a.txt, then other.md.
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(['a.txt', 'big.bin'])) })
  assert.deepEqual(bytesIn(r, 'neither'), { 'a.txt': 'a\r\n', 'big.bin': 'not a pointer\r\n' })
})

test('a tracked file renamed only in letter case, or its folder, is captured under the name on disk', () => {
  const w = world({ 'Foo.gen': 'f\n', 'Dir/inner.txt': 'i\n' })
  write(w.root, '.gitignore', '*.gen\n')
  pin(w)
  fs.renameSync(path.join(w.root, 'Foo.gen'), path.join(w.root, 'foo.gen'))
  fs.renameSync(path.join(w.root, 'Dir'), path.join(w.root, 'dir'))
  assert.deepEqual(
    now(w).units.map((u) => [u.kind, u.from, u.path]),
    [
      ['moved', 'Dir/inner.txt', 'dir/inner.txt'],
      ['moved', 'Foo.gen', 'foo.gen'],
    ],
  )
})

test('two paths that differ only by letter case, or their folders, are no list a folder can hold, both named', () => {
  assert.match(clash(['a/Foo.ts', 'b.ts', 'a/foo.ts']) ?? '', /a\/Foo\.ts and a\/foo\.ts/)
  assert.match(clash(['a/b/x.ts', 'a/B/y.ts']) ?? '', /a\/b and a\/B/)
  assert.match(clash(['a/b/x.ts', 'a/b']) ?? '', /a\/b is a file .* and a folder/)
  assert.equal(clash(['a/Foo.ts', 'b/foo.ts', 'a/bar.ts']), null)
})

test('a data folder inside the worktree is refused and the knob named, and so is a folder that is no worktree', () => {
  const w = world()
  assert.throws(() => pin({ root: w.root, data: path.join(w.root, 'data') }), /CENTIMANUS_DATA/)
  assert.equal(fs.existsSync(path.join(w.root, 'data')), false)
  assert.throws(() => pin({ root: tmp(), data: w.data }), /not the top of a git worktree/)
})

test('rule 3: a file saved between the two scans gives another try', () => {
  const w = world()
  let tries = 0
  pin({
    ...w,
    between: (attempt) => {
      tries = attempt
      if (attempt === 1) write(w.root, 'a.txt', 'saved between\n')
    },
  })
  assert.equal(tries, 2)
  write(w.root, 'a.txt', 'one\n')
  assert.deepEqual(
    now(w).units.map((u) => u.hint),
    ['one'],
  )
})

test('rule 3: after three tries it is "files still changing", with nothing kept', () => {
  const w = world()
  let tries = 0
  const between = (): void => write(w.root, 'a.txt', `saved ${++tries}\n`)
  assert.throws(() => pin({ ...w, between }), /files still changing/)
  assert.equal(tries, 3)
  assert.throws(() => now(w), /pin first/)

  pin(w)
  assert.throws(() => now({ ...w, between }), /files still changing/)
  assert.throws(() => show(w), /no run yet/)
  assert.equal(read(w.root, 'a.txt'), `saved ${tries}\n`)
})

test('rule 11: two worktrees of one repository do not share captures', () => {
  const w = world()
  const other = path.join(tmp('compare-linked'), 'wt')
  git(w.root, 'worktree', 'add', '-q', '-b', 'side', other)
  const there = { root: other, data: w.data }
  pin(w)
  assert.throws(() => now(there), /pin first/)
  write(other, 'a.txt', 'the other worktree\n')
  pin(there)
  write(w.root, 'a.txt', 'this one\n')
  assert.deepEqual(
    now(w).units.map((u) => u.hint),
    ['this one'],
  )
  assert.deepEqual(now(there).units, [])
  assert.equal(fs.readdirSync(path.join(w.data, 'compare')).length, 2)
})

test('a file renamed only in letter case is in the capture once, under the name on disk', () => {
  const w = world({ 'Name.txt': 'one\n' })
  pin(w)
  fs.renameSync(path.join(w.root, 'Name.txt'), path.join(w.root, 'name.txt'))
  assert.deepEqual(
    now(w).units.map((u) => [u.kind, u.from, u.path]),
    [['moved', 'Name.txt', 'name.txt']],
  )
})

// Size and time are what git goes by when it is allowed to skip a file. Neither may decide here.
const OLD = new Date('2020-01-01T00:00:00Z')
function writeAsOld(root: string, name: string, body: string): void {
  write(root, name, body)
  fs.utimesSync(path.join(root, name), OLD, OLD)
}

test('a save of the same length with the old time put back is seen by now, and by show', async () => {
  const w = world({ 'a.txt': 'zero\n', 'b.txt': 'b\n' })
  writeAsOld(w.root, 'a.txt', 'one\n')
  pin(w)
  writeAsOld(w.root, 'a.txt', 'two\n')
  assert.deepEqual(
    now(w).units.map((u) => [u.path, u.kind, u.hint]),
    [['a.txt', 'hunk', 'two']],
  )
  write(w.root, 'b.txt', 'B\n')
  now(w)
  await run({ ...w, a: [1], b: [2], recipe: recipe(PASS) })
  assert.equal(show(w).moved, false)
  writeAsOld(w.root, 'a.txt', 'six\n')
  assert.equal(show(w).moved, true)
})

test('rule 3: the same save between the two looks gives another try, and the bytes on disk are what is kept', () => {
  const w = world({ 'a.txt': 'zero\n' })
  writeAsOld(w.root, 'a.txt', 'one\n')
  let tries = 0
  pin({
    ...w,
    between: (attempt) => {
      tries = attempt
      if (attempt === 1) writeAsOld(w.root, 'a.txt', 'two\n')
    },
  })
  assert.equal(tries, 2)
  writeAsOld(w.root, 'a.txt', 'six\n')
  assert.deepEqual(
    now(w).units.map((u) => u.hint),
    ['six'],
  )
})

test('a capture starts as many git processes for 150 new files as for one, and writes them as one pack', () => {
  const cost = (count: number): { starts: number; loose: number } => {
    const w = world(Object.fromEntries(Array.from({ length: count }, (_, i) => [`f${i}.txt`, `file ${i}\n`])))
    const before = gitStarts()
    pin(w)
    const objects = path.join(storeDir(w.data), 'store.git', 'objects')
    const loose = fs.readdirSync(objects).filter((d) => /^[0-9a-f]{2}$/.test(d)).flatMap((d) => fs.readdirSync(path.join(objects, d)))
    return { starts: gitStarts() - before, loose: loose.length }
  }
  const one = cost(1)
  const many = cost(150)
  assert.equal(many.starts, one.starts)
  assert.ok(many.loose <= 3, `${many.loose} loose objects`)
})

test('a data folder inside the git folder of a linked worktree, its own or the shared one, is refused', () => {
  const w = world()
  const linked = path.join(tmp('compare-linked'), 'wt')
  git(w.root, 'worktree', 'add', '-q', linked)
  const shared = path.join(w.root, '.git')
  const alias = path.join(tmp('compare-alias'), 'to-git')
  fs.symlinkSync(shared, alias, 'junction')
  const before = picture(shared)
  for (const data of [path.join(shared, 'cmp'), path.join(shared, 'worktrees', 'wt', 'cmp'), path.join(alias, 'cmp')]) {
    assert.throws(() => pin({ root: linked, data }), /CENTIMANUS_DATA/, data)
  }
  assert.deepEqual(picture(shared), before)
})

// Windows takes these names only when asked in its long form.
const long = (file: string): string => (process.platform === 'win32' ? `\\\\?\\${file}` : file)

test('a file git will not take is left out and named', () => {
  const w = world()
  const odd = process.platform === 'win32' ? ['.git.', 'aux.ts', 'nul'] : ['.git.']
  try {
    for (const name of odd) fs.writeFileSync(long(path.join(w.root, name)), 'odd\n')
    const p = pin(w)
    assert.deepEqual(p.left, odd.map((name) => ({ path: name, why: 'git will not take this name' })))
    write(w.root, 'a.txt', 'two\n')
    const n = now(w)
    assert.equal(n.units.length, 1)
    assert.deepEqual(n.left, p.left)
  } finally {
    for (const name of odd) fs.rmSync(long(path.join(w.root, name)), { force: true })
  }
})

const tool = (name: string, ...args: string[]): string => execFileSync(path.join(process.env.SystemRoot ?? '', 'System32', name), args, { encoding: 'utf8' }).trim()

test('a folder that cannot be listed is left out and named', () => {
  const w = world()
  write(w.root, 'sub/priv/x.txt', 'x\n')
  assert.deepEqual(pin({ ...w, machine: refusing(w.root, { list: ['sub/priv'] }) }).left, [{ path: 'sub/priv', why: 'its files cannot be listed' }])
})

// git's own listing is tried: an administrator may list what an access rule denies everyone else.
const gitLists = (root: string, name: string): boolean => (spawnSync('git', ['ls-files', '-o', '--exclude-standard'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout ?? '').split('\n').includes(name)

test('by an access rule: a folder git may not list is left out and named', (t) => {
  const w = world()
  write(w.root, 'sub/priv/x.txt', 'x\n')
  const folder = path.join(w.root, 'sub', 'priv')
  const windows = process.platform === 'win32'
  const me = windows ? tool('whoami.exe') : ''
  if (windows) tool('icacls.exe', folder, '/deny', `${me}:(RD)`)
  else fs.chmodSync(folder, 0)
  try {
    if (gitLists(w.root, 'sub/priv/x.txt')) return t.skip('the access rule does not stop git listing the folder for this account')
    assert.deepEqual(pin(w).left, [{ path: 'sub/priv', why: 'its files cannot be listed' }])
  } finally {
    if (windows) tool('icacls.exe', folder, '/remove:d', me)
    else fs.chmodSync(folder, 0o755)
  }
})

test('a capture of nothing is refused where there are files, and taken where there are none', () => {
  const w = world({})
  write(w.root, '.git/info/exclude', '*\n')
  pin(w)
  write(w.root, 'deep/a.txt', 'ignored\n')
  assert.throws(() => now(w), /holds files, but none of them/)
})

const INDEX_CONFIG = '[core]\n\tsplitIndex = true\n[splitIndex]\n\tsharedIndexExpire = now\n[index]\n\tskipHash = true\n'

test('a split index and unhashed indexes in the global configuration change no capture', async () => {
  const w = world({ 'a.txt': 'one\n', 'b.txt': 'b\n' })
  const plain = pin({ ...w, data: tmp('compare-data') }).start.tree
  await withGlobal(INDEX_CONFIG, () => {
    assert.equal(pin(w).start.tree, plain)
    write(w.root, 'a.txt', 'two\n')
    assert.equal(now(w).units.length, 1)
  })
})

test('a store made before a setting was pinned gets it', async () => {
  const w = world({ 'a.txt': 'one\n', 'b.txt': 'b\n' })
  const { tree } = pin(w).start
  const store = path.join(storeDir(w.data), 'store.git')
  const config = path.join(store, 'config')
  fs.writeFileSync(config, fs.readFileSync(config, 'utf8').replace(/^\t(splitIndex|skipHash) = .*\n/gm, ''))
  fs.writeFileSync(path.join(store, 'compare-ready'), '')
  await withGlobal(INDEX_CONFIG, () => assert.equal(pin(w).start.tree, tree))
  const size = fs.statSync(config).size
  pin(w)
  assert.equal(fs.statSync(config).size, size, 'written once')
})

test('no hook of the developer\'s runs, not even when the store is made', async () => {
  const w = world({ 'a.txt': 'one\n', 'b.txt': 'b\n' })
  const hooks = tmp('compare-hooks')
  const mark = path.join(hooks, 'ran').split(path.sep).join('/')
  for (const name of ['reference-transaction', 'post-index-change', 'post-checkout']) {
    fs.writeFileSync(path.join(hooks, name), `#!/bin/sh\necho ${name} >> '${mark}'\n`, { mode: 0o755 })
  }
  await withGlobal(`[core]\n\thooksPath = ${hooks.split(path.sep).join('/')}\n`, async () => {
    pin(w)
    write(w.root, 'a.txt', 'two\n')
    write(w.root, 'b.txt', 'B\n')
    now(w)
    await run({ ...w, a: [1], b: [2], recipe: recipe(PASS) })
    show(w)
    assert.equal(fs.existsSync(mark), false, fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8') : '')
  })
})

// A clone that has no trees fetches the ones it lacks when they are asked for, into its own objects.
// Whether git can list such a clone without the tree differs between versions; either way it may not
// fetch.
test('listing what a partial clone tracks fetches nothing into it', (t) => {
  const from = world({ 'in/a.txt': 'a\n', 'out/deep/b.txt': 'b\n' })
  git(from.root, 'config', 'uploadpack.allowFilter', 'true')
  const root = path.join(tmp('compare-partial'), 'clone')
  git(from.root, 'clone', '-q', '--sparse', '--filter=tree:0', `file://${from.root.split(path.sep).join('/')}`, root)
  git(root, 'sparse-checkout', 'set', '--cone', '--sparse-index', 'in')
  const sparse = git(root, 'ls-files', '--sparse').split('\n').includes('out/')
  // What the checkout fetched is gone again: packs, and the promisor files beside them.
  const pack = path.join(root, '.git', 'objects', 'pack')
  for (const name of fs.readdirSync(pack)) fs.rmSync(path.join(pack, name), { force: true })
  const before = picture(root)
  let outcome = 'git listed it'
  try {
    pin({ root, data: from.data })
  } catch (e) {
    assert.match((e as Error).message, /^git ls-files failed/)
    outcome = 'git could not list it'
  }
  assert.deepEqual(picture(root), before)
  t.diagnostic(`${outcome}; the index ${sparse ? 'holds' : 'does not hold'} the folder as one entry`)
})

test('a repository git cannot list is refused with git\'s words, and nothing is kept', () => {
  const w = world()
  const machine = {
    ...MACHINE,
    tracked: (): string[] => {
      throw new Error('git ls-files failed: error: Could not read 0123abc')
    },
  }
  assert.throws(() => pin({ ...w, machine }), /git ls-files failed: error: Could not read/)
  assert.throws(() => now(w), /pin first/)
})

test('where git lists a clone without the folder it lacks, what is on disk is captured and nothing is said', async () => {
  const w = world({ 'in/a.txt': 'a\n', 'out/b.txt': 'b\n' })
  fs.rmSync(path.join(w.root, 'out'), { recursive: true })
  write(w.root, 'out/loose.txt', 'loose\n')
  // As git names a folder it holds as one entry, or not at all.
  for (const listed of [['in/a.txt', 'out/'], ['in/a.txt']]) {
    const machine = { ...MACHINE, tracked: (): string[] => listed }
    assert.deepEqual(pin({ ...w, machine }).left, [])
    write(w.root, 'in/a.txt', 'A\n')
    write(w.root, 'out/loose.txt', 'LOOSE\n')
    assert.deepEqual(
      now({ ...w, machine }).units.map((u) => u.path),
      ['in/a.txt', 'out/loose.txt'],
    )
    write(w.root, 'in/a.txt', 'a\n')
    write(w.root, 'out/loose.txt', 'loose\n')
  }
})

const UNLOOKED = [
  { path: 'priv', why: 'its files cannot be listed' },
  { path: 'priv/x.txt', why: 'it cannot be looked at: EPERM' },
]

test('a tracked file that may not be looked at is left out and named with the error, not taken as deleted without a word', () => {
  const w = world({ 'a.txt': 'a\n', 'priv/x.txt': 'x\n', 'gone.txt': 'g\n' })
  fs.rmSync(path.join(w.root, 'gone.txt'))
  assert.deepEqual(pin({ ...w, machine: refusing(w.root, { list: ['priv'], look: ['priv/x.txt'] }) }).left, UNLOOKED)
})

test('by an access rule: a tracked file that may not be looked at is left out and named with the error', (t) => {
  const w = world({ 'a.txt': 'a\n', 'priv/x.txt': 'x\n' })
  const folder = path.join(w.root, 'priv')
  const file = path.join(folder, 'x.txt')
  const windows = process.platform === 'win32'
  const me = windows ? tool('whoami.exe') : ''
  if (windows) {
    tool('icacls.exe', file, '/deny', `${me}:(RA)`)
    tool('icacls.exe', folder, '/deny', `${me}:(RD)`)
  } else fs.chmodSync(folder, 0)
  try {
    try {
      fs.lstatSync(file)
      return t.skip('the access rule does not stop this account looking at the file')
    } catch {
      // refused, as the rule says
    }
    // The folder's own row is the business of the test about listing.
    assert.deepEqual(
      pin(w).left.filter((l) => l.path !== 'priv'),
      [{ path: 'priv/x.txt', why: `it cannot be looked at: ${windows ? 'EPERM' : 'EACCES'}` }],
    )
  } finally {
    if (windows) {
      tool('icacls.exe', folder, '/remove:d', me)
      tool('icacls.exe', file, '/remove:d', me)
    } else fs.chmodSync(folder, 0o755)
  }
})

const NOT_OPENED = 'it cannot be opened: Permission denied'

test('a file git may not open is left out and named with git\'s reason, however many there are, and the rest are captured', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'priv/x.txt': 'x\n', 'priv/y.txt': 'y\n', 'gone.txt': 'g\n' })
  fs.rmSync(path.join(w.root, 'gone.txt'))
  const machine = refusing(w.root, { open: ['priv/x.txt', 'priv/y.txt'] })
  const left = [
    { path: 'priv/x.txt', why: NOT_OPENED },
    { path: 'priv/y.txt', why: NOT_OPENED },
  ]
  assert.deepEqual(pin({ ...w, machine }).left, left)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  const n = now({ ...w, machine })
  assert.deepEqual(n.left, left)
  assert.deepEqual(
    n.units.map((u) => u.path),
    ['a.txt', 'b.txt'],
  )
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(['a.txt', 'b.txt', 'priv/x.txt', 'priv/y.txt', 'gone.txt'])) })
  assert.deepEqual(bytesIn(r, 'both'), { 'a.txt': 'A\n', 'b.txt': 'B\n', 'priv/x.txt': null, 'priv/y.txt': null, 'gone.txt': null })
})

test('one refused file or three, a capture starts as many git processes', () => {
  const cost = (open: string[]): number => {
    const w = world({ 'a.txt': 'a\n', 'x.txt': 'x\n', 'y.txt': 'y\n', 'z.txt': 'z\n' })
    const before = gitStarts()
    assert.equal(pin({ ...w, machine: refusing(w.root, { open }) }).left.length, open.length)
    return gitStarts() - before
  }
  assert.equal(cost(['x.txt', 'y.txt', 'z.txt']), cost(['x.txt']))
})

test('a file that refuses one look only gives another try, and is in the capture', () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  const refused: Refusals = { open: ['a.txt'] }
  let tries = 0
  const p = pin({
    ...w,
    machine: refusing(w.root, refused),
    between: (attempt) => {
      tries = attempt
      refused.open = []
    },
  })
  assert.equal(tries, 2)
  assert.deepEqual(p.left, [])
  assert.deepEqual(now(w).units, [])
})

test('what git fails to read for another reason is not left out: the capture ends with it, and nothing is kept', () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' })
  assert.throws(() => pin({ ...w, machine: refusing(w.root, { open: ['a.txt'], broken: ['b.txt'] }) }), /b\.txt: failed to insert/)
  assert.throws(() => now(w), /pin first/)
})

test('a capture in which every file refuses to be opened is refused, with each named', () => {
  const w = world({ 'a.txt': 'a\n' })
  assert.throws(() => pin({ ...w, machine: refusing(w.root, { open: ['a.txt'] }) }), /holds files, but none of them.*a\.txt: it cannot be opened/)
})

// libuv's UV_FS_O_EXLOCK, which Node passes on but does not name: a handle that shares nothing.
// Windows refuses every other program that asks to read, an administrator's included.
const shut = (file: string): number => fs.openSync(file, fs.constants.O_RDONLY | 0x10000000)

test('a file another program holds shut is left out and named (Windows: a real handle that shares nothing)', { skip: process.platform === 'win32' ? false : 'only on Windows can a handle refuse other readers' }, () => {
  const w = world({ 'a.txt': 'a\n', 'priv/x.txt': 'x\n', 'z.txt': 'z\n' })
  const held = ['priv/x.txt', 'z.txt'].map((name) => shut(path.join(w.root, name)))
  try {
    assert.deepEqual(pin(w).left, [
      { path: 'priv/x.txt', why: NOT_OPENED },
      { path: 'z.txt', why: NOT_OPENED },
    ])
  } finally {
    for (const fd of held) fs.closeSync(fd)
  }
  assert.deepEqual(
    now(w).units.map((u) => [u.path, u.kind]),
    [
      ['priv/x.txt', 'added'],
      ['z.txt', 'added'],
    ],
  )
})

test('by an access rule: a file that may be seen but not read is left out and named, and the capture goes on', (t) => {
  const w = world({ 'a.txt': 'a\n', 'priv/x.txt': 'x\n' })
  const file = path.join(w.root, 'priv', 'x.txt')
  const windows = process.platform === 'win32'
  const me = windows ? tool('whoami.exe') : ''
  if (windows) tool('icacls.exe', file, '/deny', `${me}:(RD)`)
  else fs.chmodSync(file, 0)
  try {
    // git's own read is tried: Node's may pass, for an administrator, where git's is refused.
    if (spawnSync('git', ['hash-object', '--no-filters', 'priv/x.txt'], { cwd: w.root, windowsHide: true }).status === 0) return t.skip('the access rule does not stop git reading the file for this account')
    assert.deepEqual(pin(w).left, [{ path: 'priv/x.txt', why: NOT_OPENED }])
  } finally {
    if (windows) tool('icacls.exe', file, '/remove:d', me)
    else fs.chmodSync(file, 0o644)
  }
})

test('a folder another program holds shut is left out and named (Windows: a real handle that shares nothing)', { skip: process.platform === 'win32' ? false : 'only on Windows can a handle refuse other readers' }, (t) => {
  const w = world()
  write(w.root, 'sub/priv/x.txt', 'x\n')
  const held = shut(path.join(w.root, 'sub', 'priv'))
  try {
    if (gitLists(w.root, 'sub/priv/x.txt')) return t.skip('the handle does not stop git listing the folder on this machine')
    assert.deepEqual(pin(w).left, [{ path: 'sub/priv', why: 'its files cannot be listed' }])
  } finally {
    fs.closeSync(held)
  }
})

/** A store of its own for a world, and an observer that writes down every call. */
function watched(): { root: string; store: Store; told: unknown[][]; observer: Required<Observer> } {
  const w = world()
  const told: unknown[][] = []
  const note = (name: string) => (given: object) => void told.push([name, given])
  const observer = { onParent: note('parent'), onScanStart: note('scan'), onScanEnd: note('scanned'), onRefStart: note('ref'), onRefEnd: note('moved') }
  return { root: w.root, store: openStore(tmp('compare-store')), told, observer }
}

const headIn = (store: Store): string => gitLine(store, ['for-each-ref', '--format=%(objectname)', HEAD])
/** Another writer of the same store puts a head of its own there, with no lock. */
function otherWriter(store: Store): string {
  const tree = gitLine(store, ['mktree'], { input: '' })
  const commit = gitLine(store, ['commit-tree', tree, '-m', 'another writer'])
  gitOn(store, ['update-ref', HEAD, commit])
  return commit
}

test('an observer is told the head, each look and the ref update, in order; a first capture has nulls and no ref to move from', () => {
  const w = watched()
  const between = (attempt: number): void => void w.told.push(['between', attempt])
  const first = capture(w.store, w.root, [], between, undefined, w.observer)
  const look = (retry: number, pass: number, tree: string): unknown[][] => [['scan', { retry, pass }], ['scanned', { retry, pass, tree, error: null }]]
  const clean = (parent: string | null, taken: { tree: string; commit: string }): unknown[][] => {
    const move = { retry: 0, parent, tree: taken.tree, candidate: taken.commit }
    return [...look(0, 1, taken.tree), ['between', 1], ...look(0, 2, taken.tree), ['ref', move], ['moved', { ...move, error: null }]]
  }
  assert.deepEqual(w.told, [['parent', { commit: null, tree: null }], ...clean(null, first)])
  assert.equal(headIn(w.store), first.commit)

  w.told.length = 0
  write(w.root, 'a.txt', 'two\n')
  const second = capture(w.store, w.root, [], between, undefined, w.observer)
  assert.deepEqual(w.told, [['parent', { commit: first.commit, tree: first.tree }], ...clean(first.commit, second)])
  assert.equal(gitLine(w.store, ['log', '-1', '--format=%P', second.commit]), first.commit)
})

test('a retry is told with its own number and both its passes', () => {
  const w = watched()
  const between = (attempt: number): void => void (attempt === 1 && write(w.root, 'a.txt', 'saved between\n'))
  const taken = capture(w.store, w.root, [], between, undefined, w.observer)
  const passes = w.told.filter(([name]) => name === 'scanned').map(([, given]) => given as { retry: number; pass: number; tree: string })
  assert.deepEqual(passes.map((p) => [p.retry, p.pass]), [[0, 1], [0, 2], [1, 1], [1, 2]])
  assert.notEqual(passes[0]?.tree, passes[1]?.tree)
  assert.deepEqual([passes[2]?.tree, passes[3]?.tree], [taken.tree, taken.tree])
  assert.deepEqual(w.told.filter(([name]) => name === 'ref').map(([, given]) => (given as { retry: number }).retry), [1])
})

test('a look that throws is told with what it threw, which is then thrown on, and no ref update is begun', () => {
  const w = watched()
  const broke = new Error('git ls-files failed: error: Could not read 0123abc')
  let listed = 0
  const machine = { ...MACHINE, tracked: (store: Store, root: string): string[] => {
    if (++listed === 2) throw broke
    return MACHINE.tracked(store, root)
  } }
  assert.throws(() => capture(w.store, w.root, [], undefined, machine, w.observer), (e) => e === broke)
  assert.deepEqual(w.told.map(([name]) => name), ['parent', 'scan', 'scanned', 'scan', 'scanned'])
  assert.deepEqual(w.told.at(-1)?.[1], { retry: 0, pass: 2, tree: null, error: broke })
  assert.equal(headIn(w.store), '')
})

test('a ref update that fails is told with its error, which is then thrown on', () => {
  const w = watched()
  const held = path.join(w.store.git, `${HEAD}.lock`)
  const observer = { ...w.observer, onRefStart: () => write(path.dirname(held), path.basename(held), '') }
  let thrown: unknown
  assert.throws(() => capture(w.store, w.root, [], undefined, undefined, observer), (e) => {
    thrown = e
    return /^git update-ref failed/.test((e as Error).message)
  })
  const [name, given] = w.told.at(-1) as [string, { error: unknown; parent: null }]
  assert.deepEqual([name, given.parent], ['moved', null])
  assert.equal(given.error, thrown)
  assert.equal(headIn(w.store), '')
})

// An end call that fails itself.
const failing = (): never => {
  throw new Error('the observer broke')
}

test('a look that throws stays the error when the call that tells of it throws too', () => {
  const w = watched()
  const broke = new Error('git ls-files failed: error: Could not read 0123abc')
  const machine = { ...MACHINE, tracked: (): string[] => {
    throw broke
  } }
  assert.throws(() => capture(w.store, w.root, [], undefined, machine, { onScanEnd: failing }), (e) => e === broke)
  assert.equal(headIn(w.store), '')
})

test('a failed ref update stays the error when the call that tells of it throws too', () => {
  const w = watched()
  const held = path.join(w.store.git, `${HEAD}.lock`)
  const observer = { onRefStart: () => write(path.dirname(held), path.basename(held), ''), onRefEnd: failing }
  assert.throws(() => capture(w.store, w.root, [], undefined, undefined, observer), /^Error: git update-ref failed/)
  assert.equal(headIn(w.store), '')
})

test('with no error on its way, an end call that throws ends the capture with its own', () => {
  const w = watched()
  assert.throws(() => capture(w.store, w.root, [], undefined, undefined, { onScanEnd: failing }), /the observer broke/)
  assert.equal(headIn(w.store), '')
  // After the ref update, which has happened by then.
  assert.throws(() => capture(w.store, w.root, [], undefined, undefined, { onRefEnd: failing }), /the observer broke/)
  assert.notEqual(headIn(w.store), '')
})

test('the ref moves only from the head that was read: one another writer put there since stays, and the capture fails', () => {
  const w = watched()
  const refused = (when: (other: () => void) => unknown, why: RegExp): void => {
    let other = ''
    assert.throws(() => when(() => void (other ||= otherWriter(w.store))), why)
    assert.equal(headIn(w.store), other)
    gitOn(w.store, ['update-ref', '-d', HEAD])
  }
  // Where there was no head, there must still be none.
  refused((other) => capture(w.store, w.root, [], other), /git update-ref failed: .*reference already exists/)
  // Where there was one, it must still be that one: before the looks were done, or just before the move.
  for (const at of ['between the looks', 'before the move']) {
    write(w.root, 'a.txt', `${at}\n`)
    capture(w.store, w.root, [])
    refused((other) => (at === 'between the looks' ? capture(w.store, w.root, [], other) : capture(w.store, w.root, [], undefined, undefined, { onRefStart: other })), /git update-ref failed: .*is at [0-9a-f]+ but expected [0-9a-f]+/)
  }
})

test('a head git cannot read fails the capture before any look, and is left as it is', () => {
  const w = watched()
  const file = path.join(w.store.git, HEAD)
  write(path.dirname(file), path.basename(file), 'no commit\n')
  assert.throws(() => capture(w.store, w.root, [], undefined, undefined, w.observer), /^Error: git for-each-ref failed/)
  assert.deepEqual(w.told, [])
  assert.equal(fs.readFileSync(file, 'utf8'), 'no commit\n')
})

test('captures another program took are opened by the commands once their state is kept: the first is the start and stays, the newest the finish', () => {
  const w = world()
  const dir = path.join(w.data, 'compare', worktreeKey(w.root))
  const store = openStore(dir)
  const take = (): string => {
    keepWatch(store, ['logs/'])
    const { commit } = capture(store, w.root, ['logs/'])
    keepState(store, w.root, ['logs/'], commit)
    return commit
  }
  assert.throws(() => chain(w), /pin first/)
  const first = take()
  assert.deepEqual(chain(w).steps.map((s) => [s.commit, s.number]), [[first, 0]])
  assert.equal(chain(w).finish, null, 'one capture is a start with no finish, as after `pin`')

  write(w.root, 'a.txt', 'two\n')
  write(w.root, 'logs/x.log', 'left out\n')
  const second = take()
  write(w.root, 'b.txt', 'new\n')
  const third = take()
  const listed = chain(w)
  assert.deepEqual(listed.steps.map((s) => s.commit), [first, second, third])
  assert.equal(listed.finish, 2)
  assert.deepEqual(listed.steps.map((s) => s.came?.files), [[], ['a.txt'], ['b.txt']])
  // `now` goes on from the same start, leaving out what was left out.
  assert.deepEqual(now(w).units.map((u) => u.path), ['a.txt', 'b.txt'])
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) as { pin: { commit: string; exclude: string[] } }
  assert.deepEqual([state.pin.commit, state.pin.exclude], [first, ['logs/']])
})

/** A world whose store a watch is about to use, with that store opened. */
function watchedWorld(): { root: string; data: string; dir: string; store: Store } {
  const w = world()
  const dir = path.join(w.data, 'compare', worktreeKey(w.root))
  return { ...w, dir, store: openStore(dir) }
}

const markerIn = (dir: string): string => read(dir, 'watch.json')

test('a watch writes its patterns down in an empty store, and the same ones again change nothing, in any order', () => {
  const w = watchedWorld()
  keepWatch(w.store, ['logs/', 'dist'])
  const written = markerIn(w.dir)
  const marker = JSON.parse(written) as { exclude: string[]; at: string }
  assert.deepEqual(marker.exclude, ['logs/', 'dist'])
  assert.equal(new Date(marker.at).toISOString(), marker.at)
  keepWatch(w.store, ['dist', 'logs/'])
  assert.equal(markerIn(w.dir), written)
})

test('a watch with other patterns is refused, with both lists, and the marker stays', () => {
  const w = watchedWorld()
  keepWatch(w.store, ['dist'])
  const written = markerIn(w.dir)
  assert.throws(() => keepWatch(w.store, ['logs/']), (e: Error) => ['["dist"]', '["logs/"]', 'new output folder'].every((part) => e.message.includes(part)))
  assert.equal(markerIn(w.dir), written)
})

test('a watch is refused a store that has a start of its own, or any capture, and marks neither', () => {
  const pinned = watchedWorld()
  pin(pinned)
  const captured = watchedWorld()
  capture(captured.store, captured.root, [])
  for (const w of [pinned, captured]) {
    assert.throws(() => keepWatch(w.store, []), /has a start that is not a watch's, and a watch needs a data folder of its own/)
    assert.equal(fs.existsSync(path.join(w.dir, 'watch.json')), false)
  }
})

test('pin is refused in a watch\'s store before it reads a file, and before any capture now does not ask for one', () => {
  const w = watchedWorld()
  keepWatch(w.store, ['dist'])
  const looked = { ...MACHINE, tracked: (): string[] => assert.fail('a file was looked for') }
  assert.throws(() => pin({ ...w, machine: looked }), /a watch keeps the start in this store and leaves out \["dist"\].*CENTIMANUS_DATA/)
  assert.equal(headIn(w.store), '')
  assert.equal(fs.existsSync(path.join(w.dir, 'state.json')), false)
  assert.throws(() => now(w), /the watch of .* has taken no capture yet/)
  capture(w.store, w.root, ['dist'])
  assert.throws(() => now(w), /has not written its start yet/)
})

test('state is kept only where a watch is marked, for its patterns and a start that has them', () => {
  const w = watchedWorld()
  const state = path.join(w.dir, 'state.json')
  const { commit } = capture(w.store, w.root, ['logs/'])
  assert.throws(() => keepState(w.store, w.root, ['logs/'], commit), /no watch keeps this store/)
  assert.equal(fs.existsSync(state), false)

  const marked = watchedWorld()
  const other = path.join(marked.dir, 'state.json')
  keepWatch(marked.store, ['logs/'])
  const taken = capture(marked.store, marked.root, ['logs/'])
  assert.throws(() => keepState(marked.store, marked.root, [], taken.commit), /leaves out \["logs\/"\]/)
  assert.equal(fs.existsSync(other), false)

  keepState(marked.store, marked.root, ['logs/'], taken.commit)
  const altered = read(marked.dir, 'state.json').replace('"logs/"', '"other/"')
  write(marked.dir, 'state.json', altered)
  assert.throws(() => keepState(marked.store, marked.root, ['logs/'], taken.commit), /is not written over/)
  assert.equal(read(marked.dir, 'state.json'), altered)
})

test('run in a watch\'s store asks the recipe for the watch\'s patterns, and not for a new pin', async () => {
  const w = watchedWorld()
  for (const body of ['one\n', 'two\n']) {
    write(w.root, 'a.txt', body)
    keepWatch(w.store, ['logs/', 'dist'])
    keepState(w.store, w.root, ['logs/', 'dist'], capture(w.store, w.root, ['logs/', 'dist']).commit)
  }
  await assert.rejects(run({ ...w, a: [1], b: [1], recipe: recipe(PASS, { capture: { exclude: ['logs/'] } }) }), (e: Error) => {
    assert.match(e.message, /must hold exactly the watch's patterns, \["logs\/","dist"\]/)
    assert.doesNotMatch(e.message, /pin again/)
    return true
  })
})
