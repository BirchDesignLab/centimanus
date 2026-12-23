// Moving: down and up, back and forward, the overview and the way back from it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { back, forward, go, here, load, look, overview, parent, resume, save, settle, start } from '../../src/nav/index.ts'
import type { Nav, Place } from '../../src/nav/index.ts'
import type { Ref } from '../../src/ids.ts'
import { area, change, freeze, lab, must, R1, R2, result, run } from './help.ts'

const refs = (nav: Nav): Ref[] => nav.places.map((p) => p.ref)
const walk = (...to: Ref[]): Nav => to.reduce<Nav>((nav, ref) => freeze(go(nav, ref)), freeze(start(lab)))

// A result looked at closely, at a time of its own, with something else selected.
const deep = (): Nav =>
  freeze(
    look(walk(area('storage'), change('writers', R1), run('writers', R1), result('writers', R1)), {
      viewport: { x: -40.5, y: 12, zoom: 3.25 },
      time: 1700,
      selection: run('writers', R1),
    }),
  )

test('the whole walk down and back up, a new place each time and one revision throughout', () => {
  let nav = walk(area('storage'), change('writers', R1), run('writers', R1), result('writers', R1))
  assert.deepEqual(
    nav.places.map((p) => p.area),
    [null, null, 'storage', 'storage', 'storage'],
  )
  for (const up of [run('writers', R1), change('writers', R1), area('storage'), lab]) {
    nav = freeze(parent(nav))
    assert.deepEqual(here(nav).ref, up)
  }
  assert.equal(nav.places.length, 9)
  assert.equal(nav.at, 8)
  assert.equal(parent(nav), nav)
})

test('with no area come through, the parent of a change is the project', () => {
  for (const ref of [change('writers', R1), change('writers')]) assert.deepEqual(here(parent(walk(ref))).ref, lab)
})

test('one change through two areas is one ref, two places and two ways up', () => {
  const nav = walk(area('storage'), change('writers', R1), area('speed'), change('writers', R1))
  assert.deepEqual(nav.places[2]?.ref, nav.places[4]?.ref)
  assert.deepEqual(here(parent(nav)).ref, area('speed'))
  assert.deepEqual(here(parent(back(back(nav)))).ref, area('storage'))
  const across = go(walk(area('storage'), change('writers', R1)), change('writers', R1), { area: 'speed' })
  assert.equal(across.places.length, 4)
  assert.equal(here(across).area, 'speed')
})

test('an area is carried within one change and nowhere else', () => {
  const from = walk(area('storage'), change('writers', R1))
  assert.equal(here(go(from, change('writers', R2))).area, 'storage')
  assert.equal(here(go(from, change('readers', R1))).area, null)
  assert.equal(here(go(from, { kind: 'change', project: 'other', change: 'writers' })).area, null)
  assert.equal(here(go(walk(area('storage')), { kind: 'change', project: 'other', change: 'writers' })).area, null)
  assert.equal(here(go(walk(area('storage')), change('writers'), { area: null })).area, null)
})

test('a new place has a view of its own and keeps the time', () => {
  const next = here(go(deep(), change('readers', R2)))
  assert.deepEqual(next, { ref: change('readers', R2), area: null, selection: null, viewport: { x: 0, y: 0, zoom: 1 }, time: 1700 })
  assert.equal(here(go(deep(), change('readers', R2), { time: null })).time, null)
})

test('going to where one is adds nothing, however the view was moved', () => {
  const nav = deep()
  assert.equal(go(nav, result('writers', R1)), nav)
  assert.equal(go(nav, here(nav).ref, here(nav)), nav)
  assert.equal(go(back(nav), run('writers', R1)).places.length, nav.places.length)
  const closer = go(nav, here(nav).ref, { viewport: { x: 0, y: 0, zoom: 9 } })
  assert.equal(closer.places.length, nav.places.length + 1)
  assert.deepEqual(here(closer), { ...here(nav), viewport: { x: 0, y: 0, zoom: 9 } })
})

test('looking edits the place and adds no history; coming back gives it back exactly', () => {
  const nav = deep()
  const left = here(nav)
  assert.equal(nav.places.length, 5)
  assert.deepEqual(left, { ref: result('writers', R1), area: 'storage', selection: run('writers', R1), viewport: { x: -40.5, y: 12, zoom: 3.25 }, time: 1700 })
  assert.deepEqual(here(back(freeze(go(nav, change('readers', R2))))), left)
  assert.deepEqual(here(forward(freeze(look(back(nav), { time: 5 })))), left)
  assert.deepEqual(here(look(nav, { selection: null, time: null })), { ...left, selection: null, time: null })
  assert.equal(look(nav, { time: 1700 }), nav)
})

test('a look that changes one thing only is still a look', () => {
  const nav = deep()
  const { viewport } = here(nav)
  for (const to of [{ selection: change('writers', R1) }, { time: 1701 }, { viewport: { ...viewport, x: 1 } }, { viewport: { ...viewport, y: 1 } }, { viewport: { ...viewport, zoom: 1 } }]) {
    const next = look(nav, to)
    assert.deepEqual(here(next), { ...here(nav), ...to })
    assert.equal(next.places.length, nav.places.length)
  }
})

test('at either end, back and forward change nothing', () => {
  const nav = walk(area('storage'))
  assert.equal(forward(nav), nav)
  const first = back(nav)
  assert.equal(back(first), first)
  assert.deepEqual(forward(first), nav)
})

test('going after stepping back drops what was ahead', () => {
  const nav = go(freeze(back(back(walk(change('a'), change('b'), change('c'))))), change('d'))
  assert.deepEqual(refs(nav), [lab, change('a'), change('d')])
  assert.equal(forward(nav), nav)
})

test('the detour: overview, unrelated work, and one action back to the exact place', () => {
  const nav = deep()
  const away = freeze(overview(nav))
  assert.deepEqual(here(away).ref, lab)
  assert.equal(away.places.length, nav.places.length + 1)
  let work = freeze(go(away, change('waiting', R2)))
  work = freeze(look(work, { viewport: { x: 1, y: 1, zoom: 8 }, time: null }))
  const again = resume(work)
  assert.deepEqual(here(again), here(nav))
  assert.equal(again.left, null)
  assert.deepEqual(here(back(again)), here(work), 'the return is a new place, the detour is behind it')
  assert.equal(resume(again), again)
})

test('the return works when the detour dropped the place itself from the history', () => {
  let nav = overview(deep())
  for (let i = 0; i < 4; i++) nav = freeze(back(nav))
  nav = freeze(go(nav, change('waiting', R2)))
  assert.ok(!refs(nav).some((r) => r.kind === 'result'))
  assert.deepEqual(here(resume(nav)), here(deep()))
})

test('a second overview in the detour keeps the first place left', () => {
  const nav = overview(go(overview(deep()), change('waiting', R2)))
  assert.deepEqual(must(nav.left).place, here(deep()))
  assert.deepEqual(here(resume(nav)), here(deep()))
  const same = overview(go(overview(deep()), result('writers', R1)))
  assert.deepEqual(here(resume(same)), here(deep()), 'even when it is left from a second look at the same result')
})

test('an overview from the project leaves nothing', () => {
  const nav = freeze(look(start(lab), { viewport: { x: 5, y: 5, zoom: 2 } }))
  assert.equal(overview(nav), nav)
  const away = freeze(overview(deep()))
  assert.equal(overview(away), away)
})

test('stepping back onto the place left and going on from it ends the detour', () => {
  const glanced = freeze(back(overview(deep())))
  assert.deepEqual(here(resume(forward(glanced))), here(deep()), 'stepping alone ends nothing')
  const settled = resume(glanced)
  assert.deepEqual(settled, { ...glanced, left: null }, 'already there, so nothing is added and nothing ahead is dropped')
  const on = freeze(go(glanced, change('readers', R2)))
  assert.equal(on.left, null)
  assert.deepEqual(must(overview(on).left).place.ref, change('readers', R2))
})

test('the place left is as it was last seen, so an edit made back on it is kept', () => {
  const edited = freeze(look(back(overview(deep())), { time: 9 }))
  const seen = here(edited)
  assert.deepEqual(resume(edited), { ...edited, left: null }, 'on it, the return only ends the detour')
  const read = load(save(edited))
  assert.ok(read.ok)
  for (const nav of [edited, freeze(read.value)]) {
    assert.deepEqual(here(resume(forward(nav))), seen)
    assert.deepEqual(here(resume(go(forward(nav), change('waiting', R2)))), seen)
    assert.deepEqual(here(resume(go(back(nav), change('waiting', R2)))), seen, 'and once it was dropped')
  }
  const elsewhere = look(overview(deep()), { time: 9 })
  assert.deepEqual(here(resume(elsewhere)), here(deep()), 'an edit anywhere else is not one of it')
})

test('settling gives up the return and moves nothing', () => {
  const away = freeze(go(overview(deep()), change('waiting', R2)))
  const nav = settle(away)
  assert.deepEqual(nav, { ...away, left: null })
  assert.equal(resume(nav), nav)
  assert.equal(settle(nav), nav)
})

test('a restart in the middle of a detour, then the return', () => {
  const away = go(overview(deep()), change('waiting', R2))
  const read = load(save(away))
  assert.ok(read.ok)
  assert.deepEqual(here(resume(read.value)), here(deep()))
})

test('what is not a place is refused where it is made, so no state holds it', () => {
  const nav = deep()
  for (const zoom of [0, -1, NaN, Infinity]) assert.throws(() => look(nav, { viewport: { x: 0, y: 0, zoom } }), TypeError)
  assert.throws(() => look(nav, { viewport: { x: NaN, y: 0, zoom: 1 } }), TypeError)
  assert.throws(() => look(nav, { time: Infinity }), TypeError)
  assert.throws(() => go(nav, change('writers', 'main')), TypeError)
  assert.throws(() => go(nav, { kind: 'project' } as unknown as Ref), TypeError)
  assert.throws(() => go(nav, change('writers'), { area: '' }), TypeError)
  assert.throws(() => go(nav, area('storage'), { area: 'speed' }), TypeError)
})

test('a place keeps nothing of what it was made from', () => {
  const viewport = { x: 1, y: 1, zoom: 1 }
  const ref = { ...change('writers', R1), extra: 1 }
  const nav = go(start(lab), ref, { viewport })
  viewport.x = 99
  ref.change = 'other'
  assert.deepEqual(here(nav), { ref: change('writers', R1), area: null, selection: null, viewport: { x: 1, y: 1, zoom: 1 }, time: null } satisfies Place)
})
