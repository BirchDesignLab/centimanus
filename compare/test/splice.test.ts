// Every choice of units, byte for byte. The trees here are made straight in a store with git's
// plumbing, so no worktree and no cell is needed, and a file's mode can be set where the disk has
// no bit for it.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { git, gitLine, gitStarts, openStore } from '../src/git.ts'
import type { Store } from '../src/git.ts'
import { build, checkRanges, units } from '../src/units.ts'
import type { Limits, Unit } from '../src/units.ts'
import { lines, tmp, withGlobal } from './helpers.ts'

type Files = Record<string, string | Buffer | [mode: string, body: string]>

function tree(store: Store, files: Files): string {
  const workTree = tmp('compare-none')
  const index = `${workTree}/index`
  const all = Object.entries(files).map(([name, given], i) => {
    const [mode, body] = Array.isArray(given) ? given : ['100644', given]
    fs.writeFileSync(`${workTree}/${i}`, body)
    return { name, mode, file: `${workTree}/${i}\n` }
  })
  const oids = gitLine(store, ['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: all.map((f) => f.file).join('') }).split('\n')
  git(store, ['update-index', '-z', '--index-info'], { index, workTree, input: all.map((f, i) => `${f.mode} ${oids[i]}\t${f.name}\0`).join('') })
  return gitLine(store, ['write-tree'], { index })
}

function between(start: Files, finish: Files, limits?: Limits) {
  const store = openStore(path.join(tmp('compare-store'), 'store'))
  const from = tree(store, start)
  const to = tree(store, finish)
  const found = units(store, from, to, limits)
  const cannot = (chosen: Unit[]): string => {
    const r = build(store, from, chosen)
    return 'cannot' in r ? r.cannot : 'it was built'
  }
  const built = (chosen: Unit[]): string => {
    const r = build(store, from, chosen)
    assert.ok('tree' in r, 'cannot' in r ? r.cannot : '')
    return r.tree
  }
  // What the tree holds: each file as "mode content".
  const holds = (at: string): Record<string, string> =>
    Object.fromEntries(
      git(store, ['ls-tree', '-r', '-z', at])
        .toString('utf8')
        .split('\0')
        .filter(Boolean)
        .map((e) => [e.slice(e.indexOf('\t') + 1), `${e.slice(0, 6)} ${git(store, ['cat-file', 'blob', e.split(/[ \t]/)[2] as string]).toString('utf8')}`]),
    )
  return { store, found, from, to, built, cannot, holds }
}

/** The bytes of the one file under every choice of its units, named by the units chosen. */
function everySubset(start: string, finish: string): Record<string, string> {
  const b = between({ f: start }, { f: finish })
  const out: Record<string, string> = {}
  for (let mask = 0; mask < 1 << b.found.length; mask++) {
    const chosen = b.found.filter((_, i) => mask & (1 << i))
    out[chosen.map((u) => u.id).join('+')] = (b.holds(b.built(chosen)).f ?? '').slice('100644 '.length)
  }
  return out
}

test('two insertions in lines: each lands where it was made, with the other left out', () => {
  assert.deepEqual(everySubset(lines('a', 'b', 'c', 'd'), lines('a', 'A', 'b', 'c', 'B', 'd')), {
    '': lines('a', 'b', 'c', 'd'),
    1: lines('a', 'A', 'b', 'c', 'd'),
    2: lines('a', 'b', 'c', 'B', 'd'),
    '1+2': lines('a', 'A', 'b', 'c', 'B', 'd'),
  })
})

test('a deletion above a change does not move the change, though its line appears twice', () => {
  assert.deepEqual(everySubset(lines('a', 'b', 'x', 't', 'x'), lines('x', 't', 'Y')), {
    '': lines('a', 'b', 'x', 't', 'x'),
    1: lines('x', 't', 'x'),
    2: lines('a', 'b', 'x', 't', 'Y'),
    '1+2': lines('x', 't', 'Y'),
  })
})

test('a last line with no newline stays so, and one that gains or loses it comes through', () => {
  assert.deepEqual(everySubset('a\nx', 'a\nY'), { '': 'a\nx', 1: 'a\nY' })
  assert.deepEqual(everySubset('a\nx', 'a\nx\n'), { '': 'a\nx', 1: 'a\nx\n' })
  assert.deepEqual(everySubset('a\nx\n', 'a\nx'), { '': 'a\nx\n', 1: 'a\nx' })
  assert.deepEqual(everySubset('p\nm\nx', 'P\nm\nx\nz'), { '': 'p\nm\nx', 1: 'P\nm\nx', 2: 'p\nm\nx\nz', '1+2': 'P\nm\nx\nz' })
})

test('a carriage return stays inside its line', () => {
  assert.deepEqual(everySubset('a\r\nm\r\nb\r\n', 'A\r\nm\r\nB\n'), { '': 'a\r\nm\r\nb\r\n', 1: 'A\r\nm\r\nb\r\n', 2: 'a\r\nm\r\nB\n', '1+2': 'A\r\nm\r\nB\n' })
})

// Git joins changes on neighbouring lines into one hunk, so they cannot be told apart here: one
// unit, whoever made them.
test('neighbouring lines changed are one unit', () => {
  assert.deepEqual(everySubset(lines('p', 'a', 'b', 'q'), lines('p', 'A', 'B', 'q')), { '': lines('p', 'a', 'b', 'q'), 1: lines('p', 'A', 'B', 'q') })
})

test('two lines inserted at one place are one unit, in their order', () => {
  assert.deepEqual(everySubset(lines('p', 'q'), lines('p', 'Y', 'X', 'q')), { '': lines('p', 'q'), 1: lines('p', 'Y', 'X', 'q') })
})

test('a deleted and an added file of the same content are one unit, "moved": never both names or neither', () => {
  const b = between({ 'old.txt': 'same\n', k: 'k\n' }, { 'new.txt': 'same\n', k: 'K\n' })
  assert.deepEqual(
    b.found.map((u) => [u.id, u.kind, u.from, u.path]),
    [
      [1, 'hunk', null, 'k'],
      [2, 'moved', 'old.txt', 'new.txt'],
    ],
  )
  const [edit, move] = b.found as [Unit, Unit]
  assert.deepEqual(b.holds(b.built([])), { k: '100644 k\n', 'old.txt': '100644 same\n' })
  assert.deepEqual(b.holds(b.built([move])), { k: '100644 k\n', 'new.txt': '100644 same\n' })
  assert.deepEqual(b.holds(b.built([edit])), { k: '100644 K\n', 'old.txt': '100644 same\n' })
  assert.equal(b.built([edit, move]), b.to)
})

test('empty files, and more than one file of a content on either side, are never "moved"', () => {
  const kinds = (start: Files, finish: Files): string[] => between(start, finish).found.map((u) => `${u.kind} ${u.path}`)
  assert.deepEqual(kinds({ 'old.flag': '' }, { 'new.flag': '' }), ['added new.flag', 'deleted old.flag'])
  assert.deepEqual(kinds({ a: 'same\n' }, { b: 'same\n', c: 'same\n' }), ['deleted a', 'added b', 'added c'])
  assert.deepEqual(kinds({ a: 'same\n', b: 'same\n' }, { c: 'same\n' }), ['deleted a', 'deleted b', 'added c'])
  assert.deepEqual(kinds({ a: 'same\n', b: 'other\n' }, { c: 'same\n', d: 'other\n' }), ['moved c', 'moved d'])
  // A file of that content that stayed is not in the way.
  assert.deepEqual(kinds({ a: 'same\n', k: 'same\n' }, { c: 'same\n', k: 'same\n' }), ['moved c'])
})

test('a file whose mode changed is one unit whole, with no lines changed or with many', () => {
  const b = between({ 'run.sh': 'go\n', 'two.sh': lines('a', 'm', 'b') }, { 'run.sh': ['100755', 'go\n'], 'two.sh': ['100755', lines('A', 'm', 'B')] })
  assert.deepEqual(
    b.found.map((u) => [u.path, u.kind]),
    [
      ['run.sh', 'mode'],
      ['two.sh', 'mode'],
    ],
  )
  const [one, two] = b.found as [Unit, Unit]
  assert.deepEqual(b.holds(b.built([one])), { 'run.sh': '100755 go\n', 'two.sh': `100644 ${lines('a', 'm', 'b')}` })
  assert.deepEqual(b.holds(b.built([two])), { 'run.sh': '100644 go\n', 'two.sh': `100755 ${lines('A', 'm', 'B')}` })
  assert.equal(b.built([one, two]), b.to)
})

test('a binary file is one unit and takes the finish', () => {
  const b = between({ 'p.bin': Buffer.from([0, 1, 10, 2]) }, { 'p.bin': Buffer.from([0, 9, 10, 9]) })
  assert.deepEqual(
    b.found.map((u) => u.kind),
    ['binary'],
  )
  assert.equal(b.built(b.found), b.to)
  assert.equal(b.built([]), b.from)
})

test('ranges that do not give both ends back, or are out of order, are refused with the file named', () => {
  const start = Buffer.from('a\nb\nc\n')
  const finish = Buffer.from('A\nb\nC\n')
  const one = { oldAt: 0, oldCount: 1, newAt: 0, newCount: 1 }
  const three = { oldAt: 2, oldCount: 1, newAt: 2, newCount: 1 }
  checkRanges('f.txt', start, finish, [one, three])
  assert.throws(() => checkRanges('f.txt', start, finish, [one]), /f\.txt.*do not give the finish/)
  assert.throws(() => checkRanges('f.txt', start, finish, [three, one]), /f\.txt.*out of order or overlap/)
  assert.throws(() => checkRanges('f.txt', start, finish, [one, { ...one }, three]), /f\.txt.*out of order or overlap/)
})

test('ranges that end past the last line of either file are refused', () => {
  const start = Buffer.from('a\nb\n')
  const finish = Buffer.from('A\nb\n')
  const one = { oldAt: 0, oldCount: 1, newAt: 0, newCount: 1 }
  for (const extra of [
    { oldAt: 2, oldCount: 1, newAt: 2, newCount: 0 },
    { oldAt: 2, oldCount: 0, newAt: 2, newCount: 1 },
    { oldAt: 8, oldCount: 1, newAt: 8, newCount: 1 },
  ]) {
    assert.throws(() => checkRanges('f.txt', start, finish, [one, extra]), /f\.txt.*past the last line/, JSON.stringify(extra))
  }
})

// Git's report is read by its lines, and a line ends at LF alone: what follows a CR is the file's.
test('a carriage return followed by what looks like a header of git is content', () => {
  for (const line of ['x\r@@ -9 +9 @@ y', 'x\r@@ -1 +1 @@ y', 'x\rBinary files ', 'x\rindex 1111111..2222222', 'x\rdiff --git a/f b/f']) {
    const start = lines('one', 'q', 'w')
    const finish = lines('ONE', 'q', line)
    const got = everySubset(start, finish)
    assert.deepEqual(got, { '': start, 1: lines('ONE', 'q', 'w'), 2: lines('one', 'q', line), '1+2': finish }, JSON.stringify(line))
  }
})

test('200,000 lines with two edits: each alone, and both', () => {
  const of = (first: string, last: string): string => `${first}\n${Array.from({ length: 200_000 }, (_, i) => `l${i}\n`).join('')}${last}\n`
  const got = everySubset(of('a', 'z'), of('A', 'Z'))
  assert.deepEqual(Object.keys(got).sort(), ['', '1', '1+2', '2'])
  // Not deepEqual: a difference would print both files.
  for (const [chosen, bytes] of [['', of('a', 'z')], ['1', of('A', 'z')], ['2', of('a', 'Z')], ['1+2', of('A', 'Z')]] as const) assert.ok(got[chosen] === bytes, `units ${chosen}`)
})

test('a choice that leaves two spellings of one name, a folder\'s included, cannot be built', () => {
  const file = between({ 'Foo.txt': 'old\n' }, { 'foo.txt': 'new\n' })
  const [gone, came] = file.found as [Unit, Unit]
  assert.deepEqual([gone.kind, came.kind], ['deleted', 'added'])
  assert.match(file.cannot([came]), /letter case: Foo\.txt and foo\.txt/)
  assert.deepEqual(file.holds(file.built([gone])), {})
  assert.equal(file.built([gone, came]), file.to)

  const folder = between({ Foo: 'old\n', 'Dir/a.txt': 'a\n' }, { 'foo/bar.txt': 'new\n', 'dir/b.txt': 'b\n' })
  const unit = (name: string): Unit => folder.found.find((u) => u.path === name) as Unit
  assert.match(folder.cannot([unit('foo/bar.txt')]), /letter case: Foo and foo$/)
  assert.match(folder.cannot([unit('dir/b.txt')]), /letter case: Dir and dir$/)
  assert.equal(folder.built(folder.found), folder.to)
})

test('a file where another unit needs a folder cannot be built, and says which', () => {
  const b = between({ x: 'a file\n' }, { 'x/inner.txt': 'a folder now\n' })
  const [gone, came] = b.found as [Unit, Unit]
  assert.match(b.cannot([came]), /^x is a file in one of these and a folder in another$/)
  assert.equal(b.built([gone, came]), b.to)
})

// "Cannot be built" says the units need the others. A store with something missing does not say that.
test('an error that is no conflict between paths stops the job with its reason', () => {
  const b = between({ 'a.txt': 'a\n' }, { 'a.txt': 'a\n', 'b.txt': 'b\n' })
  const oid = b.found[0]?.files[0]?.oid as string
  const object = path.join(b.store.git, 'objects', oid.slice(0, 2), oid.slice(2))
  fs.chmodSync(object, 0o666)
  fs.rmSync(object)
  assert.throws(() => build(b.store, b.from, b.found), new RegExp(oid))
})

test('listing units and building start no git process per file: 200 added, 60 changed', () => {
  const many = (n: number, body: (i: number) => string, name: string): Files => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${name}/${i}.txt`, body(i)]))
  const store = openStore(path.join(tmp('compare-store'), 'store'))
  const from = tree(store, many(60, (i) => `${i}\nm\nz\n`, 'old'))
  const to = tree(store, { ...many(60, (i) => `${i}!\nm\nZ\n`, 'old'), ...many(200, (i) => `${i}\n`, 'new') })
  let before = gitStarts()
  const found = units(store, from, to)
  assert.equal(found.length, 320)
  assert.ok(gitStarts() - before <= 5, `units started ${gitStarts() - before}`)
  before = gitStarts()
  assert.deepEqual(build(store, from, found), { tree: to })
  assert.ok(gitStarts() - before <= 5, `the build started ${gitStarts() - before}`)
  before = gitStarts()
  build(store, from, found.filter((u) => u.kind === 'added'))
  assert.ok(gitStarts() - before <= 3, `the build of whole files started ${gitStarts() - before}`)
})

test('no hint is read from a file over the limit that came, went or moved, and one at the limit has it', () => {
  const b = between({ gone: 'gone 678\n', move: 'move 678\n' }, { at: 'at 4567\n', over: 'over 678\n', moved: 'move 678\n' }, { hint: 8, split: 1000 })
  assert.deepEqual(
    b.found.map((u) => [u.path, u.kind, u.hint]),
    [
      ['at', 'added', 'at 4567'],
      ['gone', 'deleted', ''],
      ['moved', 'moved', ''],
      ['over', 'added', ''],
    ],
  )
  assert.equal(b.built(b.found), b.to)
})

test('a changed file over the limit at either end is one unit whole, said as too large to split', () => {
  const small = lines('a', 'm', 'z')
  const big = lines('A', 'm', 'Z', 'more')
  const b = between({ grew: small, shrank: big, same: small }, { grew: big, shrank: small, same: lines('A', 'm', 'Z') }, { hint: 1000, split: 8 })
  assert.deepEqual(
    b.found.map((u) => [u.path, u.kind, u.hint]),
    [
      ['grew', 'large', 'too large to split'],
      ['same', 'hunk', 'A'],
      ['same', 'hunk', 'Z'],
      ['shrank', 'large', 'too large to split'],
    ],
  )
  assert.equal(b.holds(b.built([b.found[0] as Unit])).grew, `100644 ${big}`)
  assert.equal(b.holds(b.built([b.found[0] as Unit])).shrank, `100644 ${big}`)
  assert.equal(b.built(b.found), b.to)
})

test('no diff setting of the machine changes the units', async () => {
  const start: Files = { 'b.txt': lines('a', 'm', 'z'), 'a.txt': 'x\n' }
  const finish: Files = { 'b.txt': lines('A', 'm', 'Z'), 'a.txt': 'X\n' }
  const plain = between(start, finish).found
  assert.equal(plain.length, 3)
  const attributes = path.join(tmp('compare-config'), 'attributes')
  fs.writeFileSync(attributes, '* -diff\n')
  const slashes = (p: string): string => p.split(path.sep).join('/')
  for (const config of [
    `[diff]\n\torderFile = ${slashes(path.join(tmp('compare-config'), 'none'))}\n`,
    '[core]\n\tbigFileThreshold = 1\n',
    `[core]\n\tattributesFile = ${slashes(attributes)}\n`,
    '[diff]\n\talgorithm = patience\n\tcontext = 5\n\tinterHunkContext = 9\n\tnoprefix = true\n\texternal = false\n[color]\n\tui = always\n',
  ]) {
    await withGlobal(config, () => assert.deepEqual(between(start, finish).found, plain, config))
  }
})

// Each edit and its reverse: a header counts from 1, but for a side with no lines, where it names the
// line before, 0 at the top of a file.
test('a line put before the first while the last gains its newline, and the reverse', () => {
  assert.deepEqual(everySubset('a\nz', 'P\na\nz\n'), { '': 'a\nz', 1: 'P\na\nz', 2: 'a\nz\n', '1+2': 'P\na\nz\n' })
  assert.deepEqual(everySubset('P\na\nz\n', 'a\nz'), { '': 'P\na\nz\n', 1: 'a\nz\n', 2: 'P\na\nz', '1+2': 'a\nz' })
})

test('a line inserted after line 2, and the reverse', () => {
  assert.deepEqual(everySubset('a\nb\nc\n', 'a\nb\nX\nc\n'), { '': 'a\nb\nc\n', 1: 'a\nb\nX\nc\n' })
  assert.deepEqual(everySubset('a\nb\nX\nc\n', 'a\nb\nc\n'), { '': 'a\nb\nX\nc\n', 1: 'a\nb\nc\n' })
})

test('a file that gains its last newline while its first line changes, and the reverse', () => {
  assert.deepEqual(everySubset('a\nm\nz', 'A\nm\nz\n'), { '': 'a\nm\nz', 1: 'A\nm\nz', 2: 'a\nm\nz\n', '1+2': 'A\nm\nz\n' })
  assert.deepEqual(everySubset('A\nm\nz\n', 'a\nm\nz'), { '': 'A\nm\nz\n', 1: 'a\nm\nz\n', 2: 'A\nm\nz', '1+2': 'a\nm\nz' })
})

test('a unit is named by what it is: the two trees, the path, the modes, and the range or the contents', () => {
  const names = (start: Files, finish: Files): string[] => between(start, finish).found.map((u) => u.name)
  const start: Files = { 'f.txt': lines('a', 'm', 'z'), 'g.txt': lines('a', 'm', 'z'), 'p.bin': Buffer.from([0, 1]), 'old.txt': 'moves\n' }
  const finish: Files = { 'f.txt': lines('A', 'm', 'Z'), 'g.txt': lines('A', 'm', 'Z'), 'p.bin': Buffer.from([0, 2]), 'new.txt': 'moves\n' }
  const first = names(start, finish)
  assert.equal(first.length, 6)
  assert.equal(new Set(first).size, 6)
  for (const name of first) assert.match(name, /^[0-9a-f]{6}$/)
  assert.deepEqual(names(start, finish), first, 'the same two trees give the same names')
  const other = names({ ...start, k: 'k\n' }, { ...finish, k: 'k\n' })
  assert.ok(other.every((name) => !first.includes(name)), 'and two others give others')
})
