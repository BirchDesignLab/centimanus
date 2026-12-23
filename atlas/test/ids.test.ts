// The names every part of the atlas shares: one ref, one key, and nothing else is a key.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isId, isRevision, keyOf, parseKey, sameRef } from '../src/ids.ts'
import type { Ref } from '../src/ids.ts'

const R1 = '1'.repeat(40)
const R2 = '2'.repeat(40)

const refs: Ref[] = [
  { kind: 'project', project: 'lab' },
  { kind: 'area', project: 'lab', area: 'storage' },
  { kind: 'change', project: 'lab', change: 'first/writers' },
  { kind: 'change', project: 'lab', change: 'first/writers', revision: R1 },
  { kind: 'change', project: 'lab', change: 'first/writers', revision: R2 },
  { kind: 'run', project: 'lab', change: 'first/writers', revision: R1, run: 'slow' },
  { kind: 'result', project: 'lab', change: 'first/writers', revision: R1, run: 'slow', result: 'w2' },
  { kind: 'result', project: 'lab', change: 'first/writers', revision: R2, run: 'slow', result: 'w2' },
]

test('every kind of ref goes to a key and back, and no two share one', () => {
  for (const ref of refs) assert.deepEqual(parseKey(keyOf(ref)), ref)
  assert.equal(new Set(refs.map(keyOf)).size, refs.length)
})

test('one result name on two revisions is two results', () => {
  assert.equal(sameRef(refs[6] as Ref, refs[7] as Ref), false)
})

test('an id may hold what an address uses', () => {
  for (const id of ["it's", '!*()~+&=', 'a/b', 'a@b', 'a b', '100%', '?x=1#y', '\u00dcn\u00ef', '...']) {
    const ref: Ref = { kind: 'result', project: id, change: id, revision: R1, run: id, result: id }
    assert.deepEqual(parseKey(keyOf(ref)), ref, id)
  }
})

test('what is not an id is not written', () => {
  for (const id of ['', '.', '..', '\ud800', undefined, null, 7, ['x']] as string[]) {
    assert.equal(isId(id), false)
    assert.throws(() => keyOf({ kind: 'project', project: id }), TypeError)
  }
})

test('a revision is the full id of a commit, never a branch or a short id', () => {
  assert.ok(isRevision(R1) && isRevision('a'.repeat(64)))
  for (const revision of ['main', '1234567', 'A'.repeat(40), `${R1} `, '']) {
    assert.equal(isRevision(revision), false)
    assert.throws(() => keyOf({ kind: 'change', project: 'lab', change: 'c', revision }), TypeError)
  }
})

test('a text keyOf would not write is not a key', () => {
  const bad = ['', 'p', 'p/', '/p/lab', 'p/lab/', 'p/lab/a', 'p/lab/x/y', 'p/lab/a/s/r/x', 'p/lab/c/w@', 'p/lab/c/w@main', `p/lab/c/w@${R1}@${R1}`, 'p/lab/c/w/r/slow', `p/lab/c/w@${R1}/r`, `p/lab/c/w@${R1}/r/s/o`, `p/lab/c/w@${R1}/r/s/o/w2/more`, 'p/%', 'p/%6cab', 'p/a b', 'p/%2e', "p/it's"]
  for (const key of bad) assert.equal(parseKey(key), undefined, key)
})
