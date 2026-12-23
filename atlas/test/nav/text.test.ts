// The two texts: a link to one place, and the whole state for a restart. Each is read whole or
// refused with a reason.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { back, go, here, linkOf, load, look, openLink, overview, placeOf, readLink, save, start } from '../../src/nav/index.ts'
import type { Nav, Place } from '../../src/nav/index.ts'
import { keyOf } from '../../src/ids.ts'
import { area, change, freeze, lab, R1, R2, result, run } from './help.ts'

const odd = 'a/b?c&d=e,f#g%\u00fc @'
const places: Place[] = [
  placeOf(lab),
  placeOf(area('storage'), { selection: change('writers') }),
  placeOf(change('writers'), { time: 0 }),
  placeOf(change('writers', R1), { area: 'storage', time: -1.5 }),
  placeOf(run('writers', R1), { viewport: { x: 1e300, y: -1e-7, zoom: 0.1 + 0.2 } }),
  placeOf(result(odd, R1, odd, odd), { area: odd, selection: result(odd, R2, odd, odd), viewport: { x: -0, y: 5, zoom: 2 }, time: 1700000000123 }),
]

test('a place goes to a link and back exactly, and no two share one', () => {
  for (const place of places) assert.deepEqual(readLink(linkOf(place)), { ok: true, value: place })
  assert.equal(new Set(places.map(linkOf)).size, places.length)
})

test('opening a link adds one place, invents no parents and carries nothing over', () => {
  const nav = freeze(go(go(start(lab), area('storage')), change('writers', R1), { time: 7 }))
  const place = placeOf(result('writers', R1), { viewport: { x: 3, y: 4, zoom: 5 } })
  const opened = openLink(nav, linkOf(place))
  assert.ok(opened.ok)
  assert.equal(opened.value.places.length, 4)
  assert.deepEqual(here(opened.value), place)
  assert.deepEqual(openLink(opened.value, linkOf(place)), opened, 'opened twice, it is one place')
})

test('a bad link is refused with a reason', () => {
  const key = keyOf(result('writers', R1))
  const bad: [string, RegExp][] = [
    ['', /cut short/],
    [key, /cut short/],
    [`${key}?view=0,0,1`, /cut short/],
    [`${key}?view=0,0,1&v=2`, /another version/],
    [`${key}?view=0,0,1&v=1 `, /another version/],
    ['p/lab/c/writers@main?view=0,0,1&v=1', /names nothing/],
    ['p/lab/c/writers@1111?view=0,0,1&v=1', /names nothing/],
    ['?view=0,0,1&v=1', /names nothing/],
    [`${key}?v=1`, /view/],
    [`${key}?view=0,0&v=1`, /view/],
    [`${key}?view=0,0,1,1&v=1`, /view/],
    [`${key}?view=0,0,0&v=1`, /zoom/],
    [`${key}?view=0,0,-2&v=1`, /zoom/],
    [`${key}?view=NaN,0,1&v=1`, /number/],
    [`${key}?view=Infinity,0,1&v=1`, /number/],
    [`${key}?view=,0,1&v=1`, /number/],
    [`${key}?view=0x1,0,1&v=1`, /number/],
    [`${key}?view=0,0,1.0&v=1`, /number/],
    [`${key}?view=0,0,1&at=&v=1`, /number/],
    [`${key}?view=0,0,1&at=soon&v=1`, /number/],
    [`${key}?sel=p/lab/x&view=0,0,1&v=1`, /selection/],
    [`${key}?area=%&view=0,0,1&v=1`, /area/],
    [`${key}?area=&view=0,0,1&v=1`, /area/],
    [`${key}?area=a/b&view=0,0,1&v=1`, /as a link is written/],
    ['p/lab?area=storage&view=0,0,1&v=1', /area/],
    [`${key}?view=0,0,1&at=1&at=2&v=1`, /twice/],
    [`${key}?view=0,0,1&colour=red&v=1`, /does not know/],
    [`${key}?at=1&view=0,0,1&v=1`, /as a link is written/],
  ]
  const nav = freeze(start(lab))
  for (const [text, why] of bad) {
    const read = openLink(nav, text)
    assert.ok(!read.ok, text)
    assert.match(read.why, why, text)
  }
  assert.equal(openLink(nav, undefined as unknown as string).ok, false)
})

test('a link cut anywhere is refused, never read as a shorter name', () => {
  for (const place of places) {
    const link = linkOf(place)
    for (let i = 0; i < link.length; i++) assert.equal(readLink(link.slice(0, i)).ok, false, link.slice(0, i))
  }
})

test('a link comes through an address as it was written', () => {
  for (const id of ["it's", '!*()~', 'a+b&c=d', '#?', 'a b', '\u00dcn\u00ef', odd]) {
    const place = placeOf(result(id, R1, id, id), { area: id, selection: change(id) })
    const link = linkOf(place)
    const read = { ok: true, value: place }
    assert.deepEqual(readLink(new URL(`http://x.test/?${link}`).search.slice(1)), read, id)
    assert.deepEqual(readLink(new URL(`http://x.test/#${link}`).hash.slice(1)), read, id)
    const { pathname, search } = new URL(`http://x.test/${link}`)
    assert.deepEqual(readLink(pathname.slice(1) + search), read, id)
  }
})

const detour = (): Nav => {
  let nav = start(lab)
  for (const p of places.slice(1)) nav = go(nav, p.ref, p)
  return freeze(look(back(go(go(overview(nav), change('waiting', R2)), area('speed'))), { time: 12.5 }))
}

test('the state is plain JSON, and saved and read back it is the same', () => {
  let dropped = overview(go(start(lab), change('writers', R1)))
  dropped = go(back(back(dropped)), change('waiting', R2))
  assert.equal(dropped.left?.at, null)
  for (const nav of [start(lab), detour(), dropped]) {
    assert.deepEqual(load(save(nav)), { ok: true, value: nav })
    assert.deepEqual(JSON.parse(JSON.stringify(nav)), nav)
  }
})

test('a saved text cut anywhere is refused', () => {
  const text = save(detour())
  for (let i = 0; i < text.length; i++) assert.equal(load(text.slice(0, i)).ok, false)
})

// One thing wrong at a time, in a text that is otherwise good.
type Raw = { version: unknown; at: unknown; places: Record<string, any>[]; left: any } & Record<string, unknown>
const last = 5

test('a place left that is another ref of the same area is refused', () => {
  const nav = overview(go(go(start(lab), area('storage')), change('writers', R1)))
  const read = load(save(nav).replace(/("left":.*writers)/, '$1-2'))
  assert.ok(!read.ok)
  assert.match(read.why, /place left is not what/)
})

test('a damaged, edited or newer state is refused with a reason', () => {
  const bad: [string, RegExp, (raw: Raw) => void][] = [
    ['newer', /version 2/, (r) => (r.version = 2)],
    ['no version', /version/, (r) => delete r.version],
    ['version as text', /version/, (r) => (r.version = '1')],
    ['unknown field', /field/, (r) => (r.more = 1)],
    ['no field', /field/, (r) => delete r.left],
    ['a field named like the prototype', /field/, (r) => Object.defineProperty(r, '__proto__', { value: 1, enumerable: true })],
    ['no places', /places/, (r) => (r.places = [])],
    ['places not a list', /places/, (r) => (r.places = {} as never)],
    ['position before', /position/, (r) => (r.at = -1)],
    ['position after', /position/, (r) => (r.at = r.places.length)],
    ['position between', /position/, (r) => (r.at = 0.5)],
    ['position as text', /position/, (r) => (r.at = '1')],
    ['a place that is nothing', /place 5/, (r) => (r.places[last] = null as never)],
    ['a place that is a list', /place 5/, (r) => (r.places[last] = [] as never)],
    ['ref', /place 5.*ref/, (r) => (r.places[last]!.ref = 'p/lab/x')],
    ['ref as an object', /place 5.*ref/, (r) => (r.places[last]!.ref = lab)],
    ['selection', /selection/, (r) => (r.places[last]!.selection = 'w2')],
    ['selection left out', /field/, (r) => delete r.places[last]!.selection],
    ['area', /area/, (r) => (r.places[last]!.area = '..')],
    ['area as a number', /area/, (r) => (r.places[last]!.area = 4)],
    ['area on the project', /area/, (r) => (r.places[0]!.area = 'storage')],
    ['time as text', /time/, (r) => (r.places[last]!.time = '1700')],
    ['x', /view/, (r) => (r.places[last]!.viewport.x = null)],
    ['y', /view/, (r) => (r.places[last]!.viewport.y = '0')],
    ['zoom none', /zoom/, (r) => (r.places[last]!.viewport.zoom = 0)],
    ['zoom below', /zoom/, (r) => (r.places[last]!.viewport.zoom = -1)],
    ['view short', /field/, (r) => delete r.places[last]!.viewport.zoom],
    ['view gone', /view/, (r) => (r.places[last]!.viewport = null)],
    ['left is not a place', /place left/, (r) => (r.left.place.ref = 'x')],
    ['left has no position', /field/, (r) => delete r.left.at],
    ['left as text', /place left/, (r) => (r.left = 'yes')],
    ['left points past the end', /place left/, (r) => (r.left.at = 99)],
    ['left points at something else', /place left/, (r) => (r.left.at = 0)],
    ['left looked at in another way', /place left/, (r) => (r.left.place.time = 4)],
    ['left through another area', /place left/, (r) => (r.left.place.area = 'speed')],
    ['left was the project', /place left/, (r) => (r.left = { place: r.places[0], at: 0 })],
  ]
  for (const [name, why, edit] of bad) {
    const raw = JSON.parse(save(detour())) as Raw
    edit(raw)
    const read = load(JSON.stringify(raw))
    assert.ok(!read.ok, name)
    assert.match(read.why, why, name)
  }
  const huge = load(save(detour()).replace('"time":12.5', '"time":1e999'))
  assert.ok(!huge.ok)
  assert.match(huge.why, /time/)
  for (const text of ['', 'null', '[]', '1', '"x"', '{', undefined as unknown as string]) assert.equal(load(text).ok, false)
})
