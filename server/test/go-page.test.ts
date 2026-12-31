// The page's controls that start, answer and stop, drawn as markup through the interface's build tool, and
// what they post. A stand-in answers where the server would. No browser, no server, no network, no engine.

import assert from 'node:assert/strict'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import type { GoLook, RoomReport, RowEngine, WorkView } from '../src/types.ts'
import { asking, NOW, run, step, viewWith } from './build-fixtures.ts'
import type { With } from './build-fixtures.ts'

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
const RUN = 'en_abcdefgh00000001'
const LOOK: GoLook = { title: 'Say hello', repo: 'C:/work/x', branch: 'b', head: 'c'.repeat(40), cap: 3, follows: null, then: null, wait: false, seats: ['every label: codex <b>'], problems: [], notes: [], notChecked: [], folder: { made: true, from: 'origin/main' } }
const STEP = JSON.stringify(['step', 'example', 'site', 'a'])

type Post = { url: string; body: Record<string, unknown> }
async function browser(t: TestContext, o: { paired?: boolean; answer?: (p: Post) => unknown } = {}) {
  const storage = new Map<string, string>(o.paired === false ? [] : [['inbox.pairing', KEY]])
  const stand = (name: string, value: unknown): void => void Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  stand('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) })
  stand('location', { hash: '', pathname: '/', search: '' })
  vite.moduleGraph.invalidateAll()
  const posts: Post[] = []
  const real = globalThis.fetch
  t.after(() => void (globalThis.fetch = real))
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    const p = { url, body: JSON.parse(init.body) as Record<string, unknown> }
    posts.push(p)
    const said = (await o.answer?.(p)) as { ok?: boolean } | undefined
    if (said === undefined) throw new TypeError('fetch failed')
    return new Response(JSON.stringify(said), { status: said.ok ? 200 : 422 })
  }) as typeof fetch
  const react = await load('react')
  const { renderToStaticMarkup } = await load('react-dom/server')
  const module = (file: string) => vite.ssrLoadModule(file)
  const store = await module('/src/build/goStore.ts')
  const detail = async (w: With | WorkView, pick = 'step:a', stale: object | null = null, rows = new Map<string, RowEngine | null>()): Promise<string> =>
    renderToStaticMarkup(react.createElement((await module('/src/build/BuildDetail.tsx')).BuildDetail, { view: 'project' in w ? w : viewWith(w), pick, stale, now: NOW, rows, onChanged: () => {} }))
  const room = async (r: RoomReport): Promise<string> => renderToStaticMarkup(react.createElement((await module('/src/Room.tsx')).RoomShown, { room: r, now: NOW, onChanged: async () => {} }))
  return { storage, posts, store, detail, room, module }
}
const CLEAR: With = { steps: [step('a', [], { on: 'codex', cap: 3, brief: 'a.md' })] }
const WHAT = { what: { step: { project: 'example', program: 'site', id: 'a' } } }

test('a step that is clear has "Look first" and no start yet; one that is not clear, or read long ago, has neither', async (t) => {
  const b = await browser(t)
  const clear = await b.detail(CLEAR)
  assert.match(clear, />Look first</)
  assert.match(clear, /type="checkbox"/)
  assert.doesNotMatch(clear, /checked=""|Who works on it|at most \d/, 'the box is off, and nothing is asked that the step names')
  const bare = await b.detail({ steps: [step('a', [], { brief: 'a.md' })] })
  assert.match(bare, /Who works on it.*Paid calls, at most/s)
  for (const drawn of [await b.detail({ ...CLEAR, held: { a: 'ann' } }), await b.detail(CLEAR, 'step:a', { at: NOW, read: NOW, why: 'x', away: false })]) assert.doesNotMatch(drawn, /Look first|Start/)
  assert.deepEqual(b.posts, [], 'drawing it asks nothing')
})

test('unpaired, the field to pair stands in place of the controls, once', async (t) => {
  const b = await browser(t, { paired: false })
  const drawn = [await b.detail(CLEAR), await b.detail({ steps: [step('a')], runs: { a: [asking(RUN, 'Which?')] } }), await b.detail({ steps: [step('a')], runs: { a: [run(RUN)] } }), await b.detail({ steps: [step('a', ['ruled:the-look'])] }, 'item:ruling:the-look'), await b.detail({ steps: [{ id: 'a', kind: 'you' }] })]
  for (const d of drawn) {
    assert.equal(d.split('aria-label="Pairing key"').length - 1, 1, d)
    assert.match(d, /npm run wire -- pair/)
    assert.doesNotMatch(d, /Look first|your answer|>Stop<|>Done<|>Rule</)
  }
  assert.doesNotMatch(await b.detail({ steps: [step('a')], prs: [] , held: { a: 'ann' } }), /Pairing key/, 'and nowhere where there is nothing to do')
})

test('what waits has its own control: an answer, a stop, a done, a ruling', async (t) => {
  const b = await browser(t)
  const engine: RowEngine = { script: 's', how: 'returned', next: 'answer', what: 'stopped', stopPoint: 'implementer', notRunning: false, task: null, seats: [], attempts: 1, cap: 3 }
  const answer = await b.detail({ steps: [step('a')], runs: { a: [asking(RUN, 'Which of the two, and why?')] } }, 'step:a', null, new Map([[RUN, engine]]))
  assert.match(answer, /Which of the two, and why\?/)
  assert.match(answer, /<textarea[^>]*your answer/)
  assert.match(answer, /what is left of that run&#x27;s: 2 paid calls/)
  assert.match(await b.detail({ steps: [step('a')], runs: { a: [run(RUN)] } }), />Stop</)
  assert.match(await b.detail({ steps: [{ id: 'a', kind: 'you' }] }), />Done</)
  assert.match(await b.detail({ steps: [step('a', ['ruled:the-look'])] }, 'item:ruling:the-look'), /<textarea[^>]*your ruling.*>Rule</s)
  const held = await b.detail({ steps: [step('a')], runs: { a: [asking(RUN, 'Which?')] }, held: { a: 'ann' } })
  assert.doesNotMatch(held, /<textarea/, 'nor for a step somebody else has')
})

test('a look shows what would start in the engine\'s words, and one button that names the act and the cap', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: true, look: LOOK, ticket: 'the-ticket' }) })
  await b.store.lookAt(STEP, WHAT)
  assert.deepEqual(b.posts, [{ url: '/api/go/look', body: { key: KEY, ...WHAT } }])
  const drawn = await b.detail(CLEAR)
  assert.match(drawn, />Start, at most 3 paid calls</)
  assert.match(drawn, /every label: codex &lt;b&gt;/)
  assert.doesNotMatch(drawn, /the-ticket|k{32}/)
})

test('a look with a problem has it in the button\'s place', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: true, look: { ...LOOK, problems: ['the tree is not clean'] }, ticket: null }) })
  await b.store.lookAt(STEP, WHAT)
  const drawn = await b.detail(CLEAR)
  assert.match(drawn, /It cannot start:.*the tree is not clean/s)
  assert.doesNotMatch(drawn, /at most 3 paid calls<\/button>/)
})

test('one click is one start: the ticket alone is posted, once, and the run is linked', async (t) => {
  let answered = (_: unknown): void => {}
  const answer = new Promise((r) => void (answered = r))
  const b = await browser(t, { answer: (p) => (p.url.endsWith('look') ? { ok: true, look: LOOK, ticket: 'the-ticket' } : answer) })
  await b.store.lookAt(STEP, WHAT)
  const both = [b.store.goOn(STEP, () => {}), b.store.goOn(STEP, () => {})]
  const out = await b.detail(CLEAR)
  assert.match(out, /<button[^>]*disabled=""[^>]*>Starting</)
  assert.match(out, /Starting\. This can take a minute/)
  answered({ ok: true, run: RUN })
  await Promise.all(both)
  await b.store.goOn(STEP, () => {})
  assert.deepEqual(b.posts.slice(1), [{ url: '/api/go/start', body: { key: KEY, ticket: 'the-ticket' } }])
  assert.match(await b.detail({ ...CLEAR, runs: { a: [run(RUN)] } }), new RegExp(`Started as <a href="#/${RUN}">`), 'also once the step is running')
})

test('what is changed after a look takes the look away', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: true, look: LOOK, ticket: 'the-ticket' }) })
  await b.store.lookAt(STEP, WHAT)
  b.store.type(STEP, { push: true })
  assert.doesNotMatch(await b.detail(CLEAR), /at most 3 paid calls</)
  await b.store.goOn(STEP, () => {})
  assert.equal(b.posts.length, 1, 'and nothing is started from it')
})

test('typed words stay until the run has started; a start that is lost is not known, and is not made again', async (t) => {
  let answer: unknown = { ok: true, look: LOOK, ticket: 'the-ticket' }
  const b = await browser(t, { answer: (p) => (p.url.endsWith('look') ? { ok: true, look: LOOK, ticket: 'the-ticket' } : answer) })
  const id = JSON.stringify(['run', RUN])
  const asked = { what: { run: RUN, answer: 'keep it' } }
  const w: With = { steps: [step('a')], runs: { a: [asking(RUN, 'Which?')] } }
  b.store.type(id, { text: 'keep it' })
  for (const [said, why] of [[{ ok: false, began: 'ended', error: 'stopped at precondition', key: false }, /ended before it named a run.*stopped at precondition/s], [{ ok: false, began: 'not known', error: 'not known yet: look at the inbox', key: false }, /not known yet: look at the inbox/], [undefined, /whether it runs is not known/]] as const) {
    answer = said
    await b.store.lookAt(id, asked)
    const before = b.posts.length
    await b.store.goOn(id, () => {})
    assert.equal(b.posts.length, before + 1)
    const drawn = await b.detail(w)
    assert.match(drawn, why)
    assert.match(drawn, />keep it</)
    assert.doesNotMatch(drawn, /at most 3 paid calls</, 'it is looked at again before another go')
    assert.doesNotMatch(drawn, /nothing was paid|not paid/i)
  }
  answer = { ok: true, run: 'en_next00000001' }
  await b.store.lookAt(id, asked)
  await b.store.goOn(id, () => {})
  assert.doesNotMatch(await b.detail(w), />keep it</)
})

test('a key that is refused is forgotten, why is said over the field, and typed words are still there', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: false, error: 'that is not the key this machine was last paired with', key: true }) })
  const id = JSON.stringify(['run', RUN])
  b.store.type(id, { text: 'keep it' })
  await b.store.lookAt(id, { what: { run: RUN, answer: 'keep it' } })
  assert.equal(b.storage.has('inbox.pairing'), false)
  const w: With = { steps: [step('a')], runs: { a: [asking(RUN, 'Which?')] } }
  const drawn = await b.detail(w)
  assert.match(drawn, /that is not the key this machine was last paired with.*Pairing key/s)
  b.storage.set('inbox.pairing', KEY)
  assert.match(await b.detail(w), />keep it</)
})

// ---------- the limits ----------

const figure = { value: 90, source: 'default' as const }
const vendorRoom = { name: 'Claude', signIn: { state: 'signed in', step: null }, windows: { fiveHour: { usedPercent: 1, resetsAt: null }, weekly: { usedPercent: 2, resetsAt: null } }, figuresAt: null, ageMinutes: null, source: null, conversations: null, pingAfterMin: null, limits: { fiveHour: figure, weekly: figure }, reserves: { fiveHour: figure, weekly: figure }, callsOut: 0, mayStart: { ok: true, refusal: null } }
const ROOM = { at: NOW, vendors: { claude: vendorRoom, codex: { ...vendorRoom, name: 'Codex' } }, problems: [], dataFolder: { dir: 'd', why: 'w' }, limitsFile: { path: 'l', exists: false } } as unknown as RoomReport

test('the limits: everybody sees the values, only a paired browser has the fields, and how to pair is said once', async (t) => {
  for (const paired of [true, false]) {
    const b = await browser(t, { paired })
    const drawn = await b.room(ROOM)
    assert.equal(drawn.split('<b>90</b>').length - 1, 8)
    assert.equal(drawn.split('>Set</button>').length - 1, paired ? 8 : 0)
    assert.equal(drawn.split('aria-label="Pairing key"').length - 1, paired ? 0 : 1)
  }
})

test('a limit is posted with the key; one that is refused is forgotten, why is said over the field, and what was typed is still there', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: false, error: 'that is not the key', key: true }) })
  const id = 'room-claude-weekly'
  b.store.type(id, { text: '77' })
  const { setRoom } = await b.module('/src/api.ts')
  await b.store.doAct(id, () => setRoom('claude', 'weekly', 77), () => {})
  assert.deepEqual(b.posts, [{ url: '/api/room/set', body: { pairing: KEY, vendor: 'claude', key: 'weekly', value: 77 } }])
  assert.equal(b.storage.has('inbox.pairing'), false)
  assert.match(await b.room(ROOM), /that is not the key.*Pairing key/s)
  b.storage.set('inbox.pairing', KEY)
  assert.match(await b.room(ROOM), /value="77"/)
})
