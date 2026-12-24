// The limits the contract itself holds events to.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HIGHEST, readEvent } from '../src/canvas/events.ts'

const head = { v: 1, project: 'trial', conversation: 'talk', turn: 't1' }

test('an attempt and an event\'s number go up to a million, and no further', () => {
  assert.equal(HIGHEST, 1_000_000)
  const read = (attempt: number, seq: number) => readEvent({ ...head, attempt, seq, ...(seq ? { type: 'say', text: 'x' } : { type: 'open', subject: 's', base: 0 }) })
  assert.ok(read(HIGHEST, 0).ok)
  assert.ok(read(0, HIGHEST).ok)
  assert.deepEqual(read(HIGHEST + 1, 0), { ok: false, why: 'attempt is higher than 1000000' })
  assert.deepEqual(read(Number.MAX_SAFE_INTEGER, 3), { ok: false, why: 'attempt is higher than 1000000' })
  assert.deepEqual(read(0, HIGHEST + 1), { ok: false, why: 'seq is higher than 1000000' })
  // A revision is the page's own count and has no such end.
  assert.ok(readEvent({ ...head, attempt: 0, seq: 0, type: 'open', subject: 's', base: HIGHEST + 1 }).ok)
})
