// What a capture holds, and that taking one writes nothing where it looks. Every repository here is
// made up and lives in a temp folder.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { clash } from '../src/capture.ts'
import { now, pin, run, show } from '../src/compare.ts'
import { gitStarts } from '../src/git.ts'
import { bytesCheck, bytesIn, git, PASS, picture, read, recipe, storeDir, tmp, withGlobal, world, write } from './helpers.ts'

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
      ['.gitignore', 'added'],
      ['logs/tracked.log', 'hunk'],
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

test('a folder that cannot be listed is left out and named', { skip: process.getuid?.() === 0 }, () => {
  const w = world()
  write(w.root, 'sub/priv/x.txt', 'x\n')
  const folder = path.join(w.root, 'sub', 'priv')
  const windows = process.platform === 'win32'
  const me = windows ? tool('whoami.exe') : ''
  if (windows) tool('icacls.exe', folder, '/deny', `${me}:(RD)`)
  else fs.chmodSync(folder, 0)
  try {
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
test('listing what a partial clone tracks fetches nothing into it', () => {
  const from = world({ 'in/a.txt': 'a\n', 'out/deep/b.txt': 'b\n' })
  git(from.root, 'config', 'uploadpack.allowFilter', 'true')
  const root = path.join(tmp('compare-partial'), 'clone')
  git(from.root, 'clone', '-q', '--sparse', '--filter=tree:0', `file://${from.root.split(path.sep).join('/')}`, root)
  git(root, 'sparse-checkout', 'set', '--cone', '--sparse-index', 'in')
  // What the checkout fetched is gone again, so the index names a tree this clone does not have.
  const pack = path.join(root, '.git', 'objects', 'pack')
  for (const name of fs.readdirSync(pack)) fs.rmSync(path.join(pack, name), { force: true })
  const before = picture(root)
  assert.throws(() => pin({ root, data: from.data }), /git ls-files failed/)
  assert.deepEqual(picture(root), before)
})

test('a tracked file that may not be looked at is left out and named with the error, not taken as deleted without a word', { skip: process.getuid?.() === 0 }, () => {
  const w = world({ 'a.txt': 'a\n', 'priv/x.txt': 'x\n', 'gone.txt': 'g\n' })
  fs.rmSync(path.join(w.root, 'gone.txt'))
  const folder = path.join(w.root, 'priv')
  const file = path.join(folder, 'x.txt')
  const windows = process.platform === 'win32'
  const me = windows ? tool('whoami.exe') : ''
  if (windows) {
    tool('icacls.exe', file, '/deny', `${me}:(RA)`)
    tool('icacls.exe', folder, '/deny', `${me}:(RD)`)
  } else fs.chmodSync(folder, 0)
  try {
    assert.deepEqual(pin(w).left, [
      { path: 'priv', why: 'its files cannot be listed' },
      { path: 'priv/x.txt', why: `it cannot be looked at: ${windows ? 'EPERM' : 'EACCES'}` },
    ])
  } finally {
    if (windows) {
      tool('icacls.exe', folder, '/remove:d', me)
      tool('icacls.exe', file, '/remove:d', me)
    } else fs.chmodSync(folder, 0o755)
  }
})
