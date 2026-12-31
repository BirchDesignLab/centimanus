// What the page holds of the builds (web/src/build/buildsStore.ts) when answers come late, and what is drawn
// of it. The reads are answered by hand, in whichever order. No browser, no server, no network.

import assert from 'node:assert/strict'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { WorkProgramAnswer, WorkProgramsAnswer } from '../src/types.ts'
import { NOW, viewWith } from './build-fixtures.ts'

const WEB = path.resolve(import.meta.dirname, '..', '..', 'web')
// Named in a variable: the interface's tools and files are no part of the server's typecheck.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = async (name: string): Promise<any> => import(name)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let vite: any
before(async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: () => 'k'.repeat(32), setItem: () => {}, removeItem: () => {} } })
  const { createServer } = await load('vite')
  vite = await createServer({ configFile: false, root: WEB, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } })
})
after(async () => {
  await vite.close()
})

const B = { project: 'example', name: 'site' }
const view = (what: string): WorkProgramAnswer => ({ known: true, at: NOW, view: viewWith({ steps: [{ id: 'try', kind: 'you', what }] }) }) as WorkProgramAnswer
const programs = (...names: string[]): WorkProgramsAnswer => ({ known: true, at: NOW, programs: names.map((name) => ({ project: 'example', name, repo: 'C:/work/example', steps: 1, written: NOW, trouble: null })) }) as WorkProgramsAnswer

// An answer that comes when the test says so.
type Late<T> = { promise: Promise<T>; say: (v: T) => Promise<void>; fail: () => Promise<void> }
function late<T>(): Late<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  const settled = (): Promise<void> => new Promise((r) => setImmediate(r))
  return { promise, say: (v) => (resolve(v), settled()), fail: () => (reject(new Error('gone')), settled()) }
}

async function world() {
  const lists: Late<WorkProgramsAnswer>[] = []
  const views: (Late<WorkProgramAnswer> & { fresh: boolean })[] = []
  const get = {
    list: () => {
      const l = late<WorkProgramsAnswer>()
      lists.push(l)
      return l.promise
    },
    view: (_: unknown, fresh: boolean) => {
      const l = late<WorkProgramAnswer>()
      views.push({ ...l, fresh })
      return l.promise
    },
  }
  const { createBuilds } = await vite.ssrLoadModule('/src/build/buildsStore.ts')
  const { buildKey } = await vite.ssrLoadModule('/src/build/words.ts')
  const key: string = buildKey(B)
  const store = createBuilds(get, () => {}, () => NOW)
  const react = await load('react')
  const { renderToStaticMarkup } = await load('react-dom/server')
  const { BuildDetail } = await vite.ssrLoadModule('/src/build/BuildDetail.tsx')
  const { BuildSheet } = await vite.ssrLoadModule('/src/build/BuildSheet.tsx')
  const held = () => store.now().held[key]
  const reading = (): boolean => store.now().reading.has(key)
  // The chosen step with its controls; with no view held, the sheet as it is then.
  const draw = (): string =>
    renderToStaticMarkup(
      held()?.answer?.known
        ? react.createElement(BuildDetail, { view: held().answer.view, pick: 'step:try', stale: null, now: NOW, rows: new Map(), onChanged: () => {} })
        : react.createElement(BuildSheet, { build: B, row: null, held: held(), reading: reading(), now: NOW, rows: new Map(), onRead: () => {}, onBack: () => {} }),
    )
  return { store, lists, views, draw, held, reading }
}
const DONE = />[^<]*done[^<]*<\/button>/i

test('after a Keep the old view goes at once, and a read asked for before it is not taken, whichever answers first', async () => {
  for (const first of ['old', 'new']) {
    const w = await world()
    w.store.read(B, false)
    await w.views[0]?.say(view('the old words'))
    assert.match(w.draw(), /the old words/)
    assert.match(w.draw(), DONE, 'and it can be said done')
    // One more is on its way as the plan is kept.
    w.store.read(B, false)
    w.store.kept(B)
    assert.doesNotMatch(w.draw(), /the old words/)
    assert.doesNotMatch(w.draw(), DONE)
    assert.match(w.draw(), /Reading/)
    assert.equal(w.views[2]?.fresh, true)
    const [old, next] = [w.views[1], w.views[2]]
    if (first === 'old') {
      await old?.say(view('the old words'))
      assert.doesNotMatch(w.draw(), /the old words/)
      assert.ok(w.reading(), 'the end of the old one is not the end of the new one')
      await next?.say(view('the new words'))
    } else {
      await next?.say(view('the new words'))
      await old?.say(view('the old words'))
    }
    assert.match(w.draw(), /the new words/)
    assert.match(w.draw(), DONE)
    assert.doesNotMatch(w.draw(), /the old words/)
    assert.ok(!w.reading())
  }
})

test('a first plan: a list asked for before the Keep does not take the new row away, whichever answers first', async () => {
  for (const first of ['old', 'new']) {
    const w = await world()
    w.store.readList()
    w.store.kept(B)
    const [old, next] = w.lists
    if (first === 'old') {
      await old?.say(programs())
      assert.equal(w.store.now().list, null)
      await next?.say(programs('site'))
    } else {
      await next?.say(programs('site'))
      await old?.say(programs())
    }
    assert.deepEqual(w.store.now().list, programs('site'))
  }
})

test('a read asked for before the Keep that fails after it says nothing of the new one', async () => {
  const w = await world()
  w.store.read(B, false)
  w.store.readList()
  w.store.kept(B)
  await w.views[1]?.say(view('the new words'))
  await w.lists[1]?.say(programs('site'))
  await w.views[0]?.fail()
  await w.lists[0]?.fail()
  assert.deepEqual([w.held().away, w.store.now().listAway], [null, null])
  assert.match(w.draw(), /the new words/)
})

test('a read that fails after the Keep shows no step and no control, and says that nothing is known', async () => {
  const w = await world()
  w.store.read(B, false)
  await w.views[0]?.say(view('the old words'))
  w.store.kept(B)
  await w.views[1]?.fail()
  assert.match(w.draw(), /Nothing of this build is known/)
  assert.doesNotMatch(w.draw(), DONE)
})

test('with no Keep a failed read keeps what was held and says since when, and an answer that is not known stands beside the last good one', async () => {
  const w = await world()
  w.store.read(B, false)
  await w.views[0]?.say(view('the words'))
  w.store.read(B, true)
  await w.views[1]?.fail()
  assert.equal(w.held().away, NOW)
  assert.match(w.draw(), /the words/)
  w.store.read(B, true)
  await w.views[2]?.say({ known: false, at: NOW + 1, reason: 'busy' } as WorkProgramAnswer)
  assert.deepEqual([w.held().away, w.held().answer.known, w.held().answer.failed.reason], [null, true, 'busy'])
  w.store.readList()
  await w.lists[0]?.say(programs('site'))
  w.store.readList()
  await w.lists[1]?.fail()
  assert.deepEqual([w.store.now().listAway, w.store.now().list], [NOW, programs('site')])
})
