// The form that takes a plan in, drawn as markup through the interface's build tool, and what it posts. A
// stand-in answers where the server would. No browser, no server, no network, no conductor.

import assert from 'node:assert/strict'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import type { PlanLook } from '../src/types.ts'

const WEB = path.resolve(import.meta.dirname, '..', '..', 'web')
// Named in a variable: the interface's tools and files are no part of the server's typecheck.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const load = async (name: string): Promise<any> => import(name)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let vite: any
before(async () => {
  const { createServer } = await load('vite')
  vite = await createServer({ configFile: false, root: WEB, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } })
})
after(async () => {
  await vite.close()
})

const KEY = 'k'.repeat(32)
const LOOK: PlanLook = {
  name: 'build', project: 'harbor', repo: 'C:/work/harbor', base: 'main', atOnce: 2, plan: 'plan.md', digest: 'the-digest', writes: { program: true, plan: true },
  steps: [
    { id: 'a', kind: 'wave', is: 'changed', needs: [], branch: 'lane-a', on: null, cap: 12, then: 'pr', what: null },
    { id: 'b', kind: 'session', is: 'new', needs: ['merged:a', 'ruled:x'], branch: 'lane-b', on: 'codex', cap: 3, then: null, what: null },
    { id: 'z', kind: 'you', is: 'kept', needs: ['done:b'], branch: null, on: null, cap: null, then: null, what: 'look at <it>' },
    { id: 'c', kind: 'wave', is: 'same', needs: [], branch: 'lane-c', on: null, cap: 2, then: 'push', what: null },
    { id: 'y', kind: 'you', is: 'new', needs: [], branch: null, on: null, cap: null, then: null, what: null },
  ],
  changes: ['changed a: cap 9 -> 12', 'kept, no row names them: z'], notes: ['task <b>4</b> is named twice'],
}
const seen = (look: PlanLook | null, more = {}) => ({ ok: true, look, problems: [], draft: null, ...more })
const FIELDS = { file: ' "C:\\work\\harbor\\plan.md" ', program: 'build ' }
const WHAT = { file: 'C:\\work\\harbor\\plan.md', program: 'build' }

type Post = { url: string; body: Record<string, unknown> }
async function browser(t: TestContext, answer: (p: Post) => unknown = () => seen(LOOK), paired = true) {
  const storage = new Map<string, string>(paired ? [['inbox.pairing', KEY]] : [])
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) } })
  vite.moduleGraph.invalidateAll()
  const posts: Post[] = []
  const real = globalThis.fetch
  t.after(() => void (globalThis.fetch = real))
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    const p = { url, body: JSON.parse(init.body) as Record<string, unknown> }
    posts.push(p)
    const said = (await answer(p)) as { ok?: boolean } | undefined
    if (said === undefined) throw new TypeError('fetch failed')
    return new Response(JSON.stringify(said), { status: said.ok ? 200 : 422 })
  }) as typeof fetch
  const react = await load('react')
  const { renderToStaticMarkup } = await load('react-dom/server')
  const store = await vite.ssrLoadModule('/src/build/planStore.ts')
  const { PlanIn } = await vite.ssrLoadModule('/src/build/PlanIn.tsx')
  const draw = (): string => renderToStaticMarkup(react.createElement(PlanIn, { onKept: () => {} }))
  store.openPlan(true)
  return { posts, store, draw, storage }
}
const KEEP = />Keep<\/button>/

test('folded it is one button; open it asks for the file and the name, and folded away for the three that may be left out', async (t) => {
  const b = await browser(t)
  const drawn = b.draw()
  const [out, folded] = drawn.split('<details>') as [string, string]
  assert.equal(out.split('<input').length - 1, 2)
  assert.match(out, /The plan&#x27;s file.*The program&#x27;s name/s)
  assert.equal(folded.split('<input').length - 1, 3)
  assert.match(folded, /<summary>.*Repository.*Base branch.*Steps at once/s)
  assert.match(drawn, /<form.*<button type="submit"[^>]*>Look first</s, 'so that Enter looks')
  assert.doesNotMatch(drawn, KEEP)
  b.store.openPlan(false)
  assert.doesNotMatch(b.draw(), /<input/)
  assert.deepEqual(b.posts, [], 'drawing it asks nothing')
})

test('not paired, the field to pair stands in its place', async (t) => {
  const b = await browser(t, undefined, false)
  assert.match(b.draw(), /npm run wire -- pair.*Pairing key/s)
  assert.doesNotMatch(b.draw(), /<details>|Look first/)
})

test('a look posts what was typed and no more, and shows every step, what changes and what is kept, as text', async (t) => {
  const b = await browser(t)
  await b.store.lookAtPlan()
  assert.deepEqual(b.posts, [], 'nothing is asked with no file and no name')
  assert.match(b.draw(), /Name the plan&#x27;s file and the program first/)
  b.store.typePlan(FIELDS)
  await b.store.lookAtPlan()
  b.store.typePlan({ repo: 'C:\\work\\harbor', base: 'trunk', atOnce: '2' })
  await b.store.lookAtPlan()
  assert.deepEqual(b.posts, [{ url: '/api/plan/look', body: { key: KEY, ...WHAT } }, { url: '/api/plan/look', body: { key: KEY, ...WHAT, repo: 'C:\\work\\harbor', base: 'trunk', atOnce: '2' } }])
  const drawn = b.draw()
  for (const want of [/a · wave · changed.*needs nothing · branch lane-a · cap 12 · then its branch is pushed and a pull request is opened</s, /b · session · new.*needs merged:a, ruled:x · branch lane-b · Codex · cap 3 · then nothing is pushed</s, /z · you · kept, not in the plan.*needs done:b · for you: look at &lt;it&gt;</s, /c · wave · as it is.*cap 2 · then its branch is pushed</s, /y · you · new.*needs nothing</s, /changed a: cap 9 -&gt; 12/, /kept, no row names them: z/, /Note: task &lt;b&gt;4/, KEEP]) assert.match(drawn, want)
  assert.doesNotMatch(drawn, /the-digest|k{32}/)
})

test('with a problem, or with nothing new, there is no Keep; a plan with no table has one to copy', async (t) => {
  let said: unknown = seen(null, { problems: ['line 7: cap must be a positive whole number', 'and another'], draft: { says: ['look at each: 1'], text: '## Steps\n\n| Step |\n' } })
  const b = await browser(t, () => said)
  b.store.typePlan(FIELDS)
  await b.store.lookAtPlan()
  const drawn = b.draw()
  assert.match(drawn, /line 7: cap must be a positive whole number.*and another.*look at each: 1.*<pre[^>]*>## Steps\n\n\| Step \|/s)
  assert.doesNotMatch(drawn, KEEP)
  said = seen({ ...LOOK, writes: { program: false, plan: false } })
  await b.store.lookAtPlan()
  assert.match(b.draw(), /There is nothing to keep/)
  assert.doesNotMatch(b.draw(), KEEP)
  await b.store.keepPlan(() => assert.fail())
  assert.equal(b.posts.length, 2)
})

test('any field that changes takes the look and Keep away until the next look', async (t) => {
  const b = await browser(t)
  b.store.typePlan(FIELDS)
  for (const field of ['file', 'program', 'repo', 'base', 'atOnce']) {
    await b.store.lookAtPlan()
    assert.match(b.draw(), KEEP)
    b.store.typePlan({ [field]: 'x' })
    assert.doesNotMatch(b.draw(), KEEP, field)
    const before = b.posts.length
    await b.store.keepPlan(() => assert.fail())
    assert.equal(b.posts.length, before)
  }
})

test('while a look is out no field takes what is typed, so its answer never stands beside other fields', async (t) => {
  let end = (_: unknown): void => {}
  const b = await browser(t, () => new Promise((resolve) => void (end = resolve)))
  b.store.typePlan(FIELDS)
  const look = b.store.lookAtPlan()
  assert.equal(b.draw().split('readOnly=""').length - 1, 5)
  for (const field of ['file', 'program', 'repo', 'base', 'atOnce']) b.store.typePlan({ [field]: 'other' })
  end(seen(LOOK))
  await look
  assert.match(b.draw(), KEEP)
  assert.doesNotMatch(b.draw(), /value="other"/)
  assert.match(b.draw(), /value="build "/)
})

test('Keep is one post with the digest of the look; then the build is opened and the form is empty', async (t) => {
  const b = await browser(t, (p) => (p.url.endsWith('look') ? seen(LOOK) : { ok: true, project: 'harbor', name: 'build' }))
  b.store.typePlan(FIELDS)
  await b.store.lookAtPlan()
  const kept: unknown[] = []
  await Promise.all([b.store.keepPlan((x: unknown) => kept.push(x)), b.store.keepPlan((x: unknown) => kept.push(x))])
  assert.deepEqual(b.posts.slice(1), [{ url: '/api/plan/keep', body: { key: KEY, ...WHAT, digest: 'the-digest' } }])
  assert.deepEqual(kept, [{ project: 'harbor', name: 'build' }])
  b.store.openPlan(true)
  assert.doesNotMatch(b.draw(), /plan\.md"|value="build|Keep</)
})

test('a Keep that was refused says so, one that was lost is not known; what was typed stays and it is looked at again first', async (t) => {
  let said: unknown
  const b = await browser(t, (p) => (p.url.endsWith('look') ? seen(LOOK) : said))
  b.store.typePlan(FIELDS)
  for (const [answer, want] of [
    [{ ok: false, key: false, kept: 'no', error: 'nothing was written: <the words> changed' }, /It was not kept\..*&lt;the words&gt; changed/s],
    [{ ok: false, key: false, kept: 'not known', error: 'how to see' }, /not known whether the plan was kept.*how to see/s],
    [{ ok: false, error: 7 }, /not known whether the plan was kept/],
    [undefined, /not known whether the plan was kept.*did not answer/s],
  ] as const) {
    said = answer
    await b.store.lookAtPlan()
    await b.store.keepPlan(() => assert.fail())
    const drawn = b.draw()
    assert.match(drawn, want)
    assert.match(drawn, /value="build "/)
    assert.doesNotMatch(drawn, KEEP)
  }
})

test('a key that is refused is forgotten, and why is said beside the field for another one', async (t) => {
  const b = await browser(t, () => ({ ok: false, key: true, error: 'that is not the key' }))
  b.store.typePlan(FIELDS)
  await b.store.lookAtPlan()
  assert.equal(b.storage.has('inbox.pairing'), false)
  assert.match(b.draw(), /Pairing key.*that is not the key/s)
})
