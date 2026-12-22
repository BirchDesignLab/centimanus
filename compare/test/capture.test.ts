// What a capture holds, and that taking one writes nothing where it looks. Every repository here is
// made up and lives in a temp folder.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { now, pin, run, show } from '../src/compare.ts'
import { bytesCheck, bytesIn, git, PASS, picture, read, recipe, tmp, world, write } from './helpers.ts'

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
  write(w.root, 'b.txt', 'three unstaged and saved\n')
  const edited = seen()
  const n = now(w)
  assert.equal(n.units.length, 2)
  assert.deepEqual(seen(), edited, 'after now')

  await run({ ...w, a: [1], b: [2], recipe: recipe("import fs from 'node:fs'\nfs.writeFileSync('a.txt', 'the check writes')\n") })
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

test('a tracked file that the ignore rules also name is captured, and the repository exclude file holds', async () => {
  const w = world({ '.gitignore': '*.gen\n', 'x.txt': 'x\n', 'y.txt': 'y\n' })
  write(w.root, 'kept.gen', 'tracked though ignored\n')
  git(w.root, 'add', '-f', 'kept.gen')
  git(w.root, 'commit', '-q', '-m', 'kept')
  write(w.root, '.git/info/exclude', 'private/\n')
  write(w.root, 'private/secret.txt', 'not for the store\n')
  pin(w)
  write(w.root, 'x.txt', 'x2\n')
  write(w.root, 'y.txt', 'y2\n')
  now(w)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(bytesCheck(['kept.gen', 'private/secret.txt'])) })
  assert.deepEqual(bytesIn(r, 'neither'), { 'kept.gen': 'tracked though ignored\n', 'private/secret.txt': null })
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

test('a file that becomes ignored after the pin leaves the capture, and a recipe leaves out what it names', () => {
  const w = world({ 'a.txt': 'one\n', 'logs/tracked.log': 'l\n' })
  write(w.root, 'loose.txt', 'x\n')
  const r = recipe(PASS, { capture: { exclude: ['logs/'] } })
  pin({ ...w, recipe: r })
  write(w.root, 'logs/tracked.log', 'changed\n')
  write(w.root, 'logs/new.log', 'new\n')
  assert.deepEqual(now(w).units, [])
  write(w.root, '.gitignore', 'loose.txt\n')
  assert.deepEqual(
    now(w).units.map((u) => [u.path, u.kind]),
    [
      ['.gitignore', 'added'],
      ['loose.txt', 'deleted'],
    ],
  )
})

test('a tree with filter attributes is refused', () => {
  const w = world({ 'a.txt': 'one\n' })
  write(w.root, '.gitattributes', '*.bin filter=lfs\n')
  write(w.root, 'big.bin', 'pointer\n')
  assert.throws(() => pin(w), /filter attribute.*big\.bin/)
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
    now(w).units.map((u) => [u.path, u.kind]),
    [
      ['Name.txt', 'deleted'],
      ['name.txt', 'added'],
    ],
  )
})

test('a lock left by a command that was killed does not stop the next one', () => {
  const w = world()
  pin(w)
  const [key] = fs.readdirSync(path.join(w.data, 'compare'))
  fs.writeFileSync(path.join(w.data, 'compare', key as string, 'store.git', 'capture.index.lock'), '')
  write(w.root, 'a.txt', 'two\n')
  assert.equal(now(w).units.length, 1)
})
