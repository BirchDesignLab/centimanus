// Every choice of units, byte for byte. The trees here are made straight in a store with git's
// plumbing, so no worktree and no cell is needed, and a file's mode can be set where the disk has
// no bit for it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { git, gitLine, openStore } from '../src/git.ts'
import type { Store } from '../src/git.ts'
import { build, checkRanges, units } from '../src/units.ts'
import type { Unit } from '../src/units.ts'
import { lines, tmp } from './helpers.ts'

type Files = Record<string, string | Buffer | [mode: string, body: string]>

function tree(store: Store, files: Files): string {
  const workTree = tmp('compare-none')
  const index = `${workTree}/index`
  git(store, ['read-tree', '--empty'], { index })
  for (const [name, given] of Object.entries(files)) {
    const [mode, body] = Array.isArray(given) ? given : ['100644', given]
    const oid = gitLine(store, ['hash-object', '-w', '--stdin'], { input: body })
    git(store, ['update-index', '--add', '--cacheinfo', `${mode},${oid},${name}`], { index, workTree })
  }
  return gitLine(store, ['write-tree'], { index })
}

function between(start: Files, finish: Files) {
  const store = openStore(tmp('compare-store'))
  const from = tree(store, start)
  const to = tree(store, finish)
  const found = units(store, from, to)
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
  return { found, from, to, built, holds }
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
