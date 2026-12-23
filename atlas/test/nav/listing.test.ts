// What is still there: read from a listing beside the place, never written into it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { go, here, latest, look, placeOf, save, standing, start } from '../../src/nav/index.ts'
import type { Listing } from '../../src/nav/index.ts'
import { keyOf } from '../../src/ids.ts'
import type { Ref } from '../../src/ids.ts'
import { area, change, freeze, lab, R1, R2, result, run } from './help.ts'

const HEAD = keyOf(change('writers'))
const all: Ref[] = [lab, area('storage'), change('writers'), change('writers', R1), run('writers', R1), result('writers', R1), change('writers', R2), run('writers', R2), result('writers', R2)]
const listing = (refs: Ref[], more: Partial<Listing> = {}): Listing => freeze({ at: 1, complete: true, keys: refs.map(keyOf), heads: { [HEAD]: R1 }, ...more })
const without = (...gone: Ref[]): Ref[] => all.filter((r) => !gone.some((g) => keyOf(g) === keyOf(r)))
const old = freeze(placeOf(result('writers', R1), { area: 'storage' }))

test('there, missing, or not known', () => {
  assert.deepEqual(standing(old, listing(all)), { focus: { ref: old.ref, is: 'there', nearest: null, head: { now: R1, moved: false } }, selection: null })
  assert.equal(standing(old, listing(without(old.ref))).focus.is, 'missing')
  assert.deepEqual(standing(old, null).focus, { ref: old.ref, is: 'unknown', nearest: null, head: null })
})

test('an incomplete listing without it does not say missing, and one with it says there', () => {
  const cut = standing(old, listing(without(old.ref), { complete: false })).focus
  assert.equal(cut.is, 'unknown')
  assert.equal(cut.nearest, null)
  assert.equal(standing(old, listing([old.ref], { complete: false })).focus.is, 'there')
})

test('a result of the same name on another revision is never offered for the missing one', () => {
  const { focus } = standing(old, listing(without(old.ref), { heads: { [HEAD]: R2 } }))
  assert.equal(focus.is, 'missing')
  assert.deepEqual(focus.nearest, run('writers', R1))
  assert.deepEqual(focus.head, { now: R2, moved: true })
  const gone = standing(old, listing(without(old.ref, run('writers', R1), change('writers', R1)))).focus
  assert.deepEqual(gone.nearest, area('storage'))
})

test('the nearest is the deepest that is there, up to the project', () => {
  assert.deepEqual(standing(old, listing([lab, change('writers', R1)])).focus.nearest, change('writers', R1))
  assert.deepEqual(standing(old, listing([lab])).focus.nearest, lab)
  assert.deepEqual(standing(placeOf(old.ref), listing([lab, area('storage')])).focus.nearest, lab)
})

test('a moved head while an old run is looked at: two facts, not one', () => {
  const { focus } = standing(placeOf(run('writers', R1)), listing(all, { heads: { [HEAD]: R2 } }))
  assert.equal(focus.is, 'there')
  assert.deepEqual(focus.head, { now: R2, moved: true })
})

test('a change with no revision has a head and is never behind it; a project has none', () => {
  assert.deepEqual(standing(placeOf(change('writers')), listing(all)).focus.head, { now: R1, moved: false })
  assert.equal(standing(placeOf(lab), listing(all)).focus.head, null)
  assert.equal(standing(placeOf(change('readers', R1)), listing(all)).focus.head, null)
})

test('the focus and the selection stand apart, each on its own', () => {
  const place = placeOf(area('storage'), { selection: result('writers', R1) })
  const both = standing(place, listing(without(result('writers', R1), run('writers', R1), change('writers', R1)), { heads: { [HEAD]: R2 } }))
  assert.equal(both.focus.is, 'there')
  assert.deepEqual(both.selection, { ref: result('writers', R1), is: 'missing', nearest: area('storage'), head: { now: R2, moved: true } })
  const other = standing(placeOf(old.ref, { area: 'storage', selection: change('readers', R1) }), listing(without(old.ref)))
  assert.equal(other.focus.is, 'missing')
  assert.deepEqual(other.selection?.nearest, lab, 'an unrelated selection was not come to through the area')
})

test('missing, then back: the place never moved, so it is whole again', () => {
  const nav = freeze(look(go(go(start(lab), area('storage')), change('writers', R1)), { selection: result('writers', R1), time: 3, viewport: { x: 1, y: 2, zoom: 3 } }))
  const before = save(nav)
  const first = standing(here(nav), listing(all))
  assert.equal(standing(here(nav), listing(without(result('writers', R1)))).selection?.is, 'missing')
  assert.deepEqual(standing(here(nav), listing(all, { at: 3 })), first)
  assert.equal(save(nav), before)
})

test('the order of the keys, repeats and what is not a key make no difference', () => {
  const place = placeOf(old.ref, { area: 'storage', selection: result('writers', R2) })
  const refs = without(old.ref)
  const plain = standing(place, listing(refs))
  const keys = refs.map(keyOf)
  const junk = ['', 'p/', 'w2', `${keyOf(old.ref)}/`, null, 7, {}] as string[]
  for (const mixed of [[...keys].reverse(), [...keys, ...keys], [...junk, ...keys]]) assert.deepEqual(standing(place, listing([], { keys: mixed })), plain)
})

test('a head that is no commit is no head', () => {
  for (const heads of [{ [HEAD]: 'main' }, { [HEAD]: 7 }, { [`${HEAD}@${R1}`]: R2 }, {}]) assert.equal(standing(old, listing(all, { heads: heads as Record<string, string> })).focus.head, null)
  const inherited = Object.create({ [HEAD]: R2 }) as Record<string, string>
  assert.equal(standing(old, listing(all, { heads: inherited })).focus.head, null)
})

test('an older listing that comes late is let go', () => {
  const newer = listing(all, { at: 2 })
  const older = listing([], { at: 1 })
  assert.equal(latest(newer, older), newer)
  assert.equal(latest(older, newer), newer)
  assert.equal(latest(null, older), older)
  const cut = listing([], { at: 3, complete: false })
  assert.equal(latest(newer, cut), cut, 'newer and cut is still what is known now')
  assert.equal(latest(cut, newer), cut)
})

test('of two from one moment the complete one is held, else the one that was', () => {
  const cut = listing(all, { complete: false })
  const whole = listing([lab])
  assert.equal(latest(cut, whole), whole)
  assert.equal(latest(whole, cut), whole)
  for (const complete of [true, false]) {
    const [one, other] = [listing([lab], { complete }), listing(all, { complete })] as const
    assert.equal(latest(one, other), one)
    assert.equal(latest(other, one), other)
  }
})

test('a listing speaks only for the projects it lists', () => {
  const place = placeOf({ ...old.ref, project: 'other' }, { selection: old.ref })
  const both = standing(place, listing(without(old.ref)))
  assert.deepEqual([both.focus.is, both.focus.nearest, both.selection?.is], ['unknown', null, 'missing'])
  assert.equal(standing(placeOf({ kind: 'project', project: 'other' }), listing(all)).focus.is, 'unknown')
  assert.equal(standing(old, listing([])).focus.is, 'unknown')
  assert.equal(standing(old, listing([old.ref])).focus.is, 'there', 'what is listed is there')
})

test('what is not a listing is not heard', () => {
  const held = listing(all)
  const bad = [undefined, null, 'x', [], {}, { ...held, at: NaN }, { ...held, at: '9' }, { ...held, at: 9, complete: 'yes' }, { ...held, at: 9, keys: 'p/lab' }, { ...held, at: 9, heads: null }, { ...held, at: 9, heads: [] }]
  for (const came of bad) {
    assert.equal(latest(held, came), held)
    assert.equal(latest(null, came), null)
    assert.equal(standing(old, came as Listing).focus.is, 'unknown')
  }
})
