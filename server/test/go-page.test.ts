// The page's controls that start, answer and stop, drawn as markup through the interface's build tool, and
// what they post. A stand-in answers where the server would. No browser, no server, no network, no engine.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import { known, notKnown } from '../../conductor/src/known.ts'
import { runsFor } from '../../conductor/src/runs.ts'
import type { Run } from '../../conductor/src/runs.ts'
import type { GoLook, RoomReport, RowEngine, RunLeft, SessionState, WorkView } from '../src/types.ts'
import { buildDetail, toRow } from '../src/view.ts'
import { itemKey } from '../../web/src/build/words.ts'
import { asking, ENDINGS, failing, MIN, NOW, open, ranTo, run, step, stood, viewWith } from './build-fixtures.ts'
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
const LOOK: GoLook = { title: 'Say hello', repo: 'C:/work/x', branch: 'b', head: 'c'.repeat(40), cap: 3, follows: null, then: null, wait: false, seats: ['every label: codex <b>'], problems: [], notes: [], notChecked: [], room: [], folder: { made: true, from: 'origin/main' } }
const STEP = JSON.stringify(['step', 'example', 'site', 'a'])

type Post = { url: string; body: Record<string, unknown> }
async function browser(t: TestContext, o: { paired?: boolean; answer?: (p: Post) => unknown; left?: RunLeft } = {}) {
  const storage = new Map<string, string>(o.paired === false ? [] : [['inbox.pairing', KEY]])
  const stand = (name: string, value: unknown): void => void Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  stand('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) })
  stand('location', { hash: '', pathname: '/', search: '' })
  vite.moduleGraph.invalidateAll()
  const posts: Post[] = []
  const real = globalThis.fetch
  t.after(() => void (globalThis.fetch = real))
  globalThis.fetch = (async (url: string, init?: { body: string }) => {
    if (!init) return new Response(JSON.stringify(o.left ?? {}), { status: o.left ? 200 : 404 })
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
  const detail = async (w: With | WorkView, pick = 'step:a', stale: object | null = null, rows = new Map<string, RowEngine | null>([[RUN, ASKS]])): Promise<string> =>
    renderToStaticMarkup(react.createElement((await module('/src/build/BuildDetail.tsx')).BuildDetail, { view: 'project' in w ? w : viewWith(w), pick, stale, now: NOW, rows, onChanged: () => {} }))
  const room = async (r: RoomReport): Promise<string> => renderToStaticMarkup(react.createElement((await module('/src/Room.tsx')).RoomShown, { room: r, now: NOW, onChanged: async () => {} }))
  const sheet = async (s: SessionState, at: number): Promise<string> =>
    renderToStaticMarkup(react.createElement((await module('/src/Sheet.tsx')).Sheet, { detail: buildDetail(s, { now: at, desktop: () => null, desktopKnown: true, engineTouch: () => NOW - 5 * MIN }, []), now: at, revision: 1, onAct: () => {}, onBack: () => {}, wireSection: null }))
  return { storage, posts, store, detail, sheet, room, module }
}
const ASKS: RowEngine = { script: 's', how: 'returned', next: 'answer', what: 'stopped', stopPoint: 'implementer', followed: false, notRunning: false, task: null, seats: [], attempts: 1, cap: 3, then: null }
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
    assert.doesNotMatch(d, /Look first|placeholder="your answer"|>Stop<|>Done<|>Rule</)
  }
  assert.doesNotMatch(await b.detail({ steps: [step('a')], prs: [] , held: { a: 'ann' } }), /Pairing key/, 'and nowhere where there is nothing to do')
})

test('what waits has its own control: an answer, a stop, a done, a ruling', async (t) => {
  const b = await browser(t)
  const answer = await b.detail({ steps: [step('a')], runs: { a: [asking(RUN, 'Which of the two, and why?')] } }, 'step:a', null, new Map([[RUN, ASKS]]))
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

// ---------- every end of a run ----------

// What of it can be done, as it is drawn.
const acts = (d: string): Record<string, boolean> => ({ look: />Look first</.test(d), answer: /placeholder="your answer"/.test(d), decide: /Your decision on spec:S1/.test(d), see: />See what it left</.test(d), again: />Start the step again/.test(d) })

// The run as the conductor reads it from its own folder: the same end as the inbox's row has.
function readByConductor(t: TestContext, { script, end, left }: (typeof ENDINGS)[number]): Run {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-ends-'))
  t.after(() => fs.rmSync(data, { recursive: true, force: true }))
  const [runDir, repo] = [path.join(data, 'run'), path.join(data, 'repo')]
  for (const d of [runDir, repo, path.join(data, 'engine-runs')]) fs.mkdirSync(d)
  fs.writeFileSync(path.join(data, 'engine-runs', `${RUN}.json`), JSON.stringify({ runId: RUN, runDir, repo }))
  const lines = [{ type: 'run_start', runId: RUN, script: `C:\\kit\\${script}`, pid: 1 }, ...(end ? [{ type: 'run_end', ...end }] : [])]
  fs.writeFileSync(path.join(runDir, 'journal.jsonl'), lines.map((l, i) => `${JSON.stringify({ seq: i + 1, ...l })}\n`).join(''))
  if (left?.known !== false) fs.writeFileSync(path.join(runDir, 'result.json'), '{}')
  const runs = runsFor(repo, { data, isAlive: () => false })
  return (runs.known && runs.value[0]) || assert.fail(JSON.stringify(runs))
}

test("for every end of a run, its step, what waits and its own sheet say the same and offer the same", async (t) => {
  for (const ending of ENDINGS) {
    const { name, script, end, left, way, says } = ending
    const s = ranTo(RUN, script, end)
    const at = NOW + 3_600_000
    const engine = toRow(s, { now: at, desktop: () => null, desktopKnown: true, engineTouch: () => NOW - 5 * MIN })?.engine ?? null
    const b = await browser(t, { left })
    if (left) await b.store.readLeft(RUN)
    // The conductor leaves a run that never began out of a step's runs.
    const how = end?.how as string | undefined
    const drawn = [await b.sheet(s, at)]
    if (how !== 'precondition') {
      const view = viewWith({ steps: [step('a')], runs: { a: [readByConductor(t, ending)] } })
      const item = view.waiting.items.find((i) => i.runId === RUN)
      // What the conductor cannot read is not known: the step says so, and there is nothing in the list to act on.
      assert.equal(item === undefined, left?.known === false || script === 'own.js', name)
      for (const pick of ['step:a', ...(item ? [`item:${itemKey(item)}`] : [])]) drawn.push(await b.detail(view, pick, null, new Map([[RUN, engine]])))
    }
    const words = drawn.map((d) => /<div class="go"><p class="build__text">([^<]*)/.exec(d)?.[1] ?? 'no words')
    if (way !== 'see') assert.deepEqual(words, words.map(() => words[0]), `${name}: the same words`)
    for (const [i, d] of drawn.entries()) {
      assert.match(i === 0 ? d : (words[i] as string), way === 'see' && i > 0 ? script === 'branch-review.js' ? /The review died.*made again in a terminal/ : /The run died/ : says, name)
      const { again, ...a } = acts(d)
      assert.deepEqual(a, { look: way === 'as it is' || way === 'answer' || way === 'decisions' || again === true, answer: way === 'answer', decide: way === 'decisions', see: way === 'see' }, name)
      if (left?.known && left.others[0]) assert.match(d, /no test for it/, name)
      if (left?.known === false) assert.match(d, /cannot be read: its result is not there/, name)
    }
    assert.deepEqual(b.posts, [])
  }
})

test('findings: each with its words and three choices; what is typed goes along whole, and one change takes the look away', async (t) => {
  const decide = [{ id: 'spec:S1', text: 'no <b>test</b>', severity: 'critical' }, { id: 'IC1', text: 'which?', severity: null }]
  const b = await browser(t, { left: { known: true, decide, others: [{ id: 'old', text: 'from before', severity: null }], more: 0, problem: null, asIs: null }, answer: () => ({ ok: true, look: LOOK, ticket: 'the-ticket' }) })
  await b.store.readLeft(RUN)
  const s = ranTo(RUN, 'sdd-task.js', { how: 'returned', next: 'answer', outcome: { what: 'stopped', stopPoint: 'ruler-review' } })
  const drawn = await b.sheet(s, NOW)
  assert.match(drawn, /spec:S1 · critical.*no &lt;b&gt;test.*fix it.*stands as it is.*verified, no defect.*IC1/s)
  assert.match(drawn, /<details><summary>Parked before, and not part of this.*from before/s)
  const id = JSON.stringify(['run', RUN])
  const what = { run: RUN, decisions: [{ item: 'spec:S1', decision: 'fix', reason: 'one' }, { item: 'IC1', decision: 'stands', reason: 'two' }] }
  b.store.type(id, { decisions: { 'spec:S1': { decision: 'fix', reason: 'one' }, IC1: { decision: 'stands', reason: 'two' } } })
  await b.store.lookAt(id, { what })
  assert.deepEqual(b.posts, [{ url: '/api/go/look', body: { key: KEY, what } }])
  assert.match(await b.sheet(s, NOW), />Decide and go on, at most 3 paid calls<.*/s)
  b.store.type(id, { decisions: {} })
  assert.doesNotMatch(await b.sheet(s, NOW), /at most 3 paid calls</)
})

test('a run that died: what it left first, its folder only under that and by a click of its own, and its step again', async (t) => {
  const b = await browser(t, { answer: (p) => ({ ok: true, line: p.body.release ? 'given back' : 'process 4242 may be at work\n<b>' }) })
  const w: With = { steps: [step('a', [], { on: 'codex', cap: 3, brief: 'a.md' })], runs: { a: [run(RUN, { ownerAlive: known(false) })] } }
  const first = await b.detail(w)
  assert.match(first, />See what it left<.*Start the step again/s)
  assert.doesNotMatch(first, /Give its folder back/)
  const { goClear } = await b.module('/src/api.ts')
  await b.store.doAct(JSON.stringify(['clear', RUN]), () => goClear(RUN, false), () => {})
  assert.match(await b.detail(w), /process 4242 may be at work\n&lt;b&gt;.*>Give its folder back</s)
  assert.deepEqual(b.posts, [{ url: '/api/go/clear', body: { key: KEY, run: RUN, release: false } }])
  await b.store.doAct(JSON.stringify(['release', RUN]), () => goClear(RUN, true), () => {})
  const after = await b.detail(w)
  assert.match(after, /given back/)
  assert.doesNotMatch(after, />Give its folder back</)
  const held = await b.detail({ ...w, held: { a: 'ann' } })
  assert.doesNotMatch(held, /See what it left|Start the step again/, 'nor for a step somebody else has')
})

test('what could not be read of a run is asked for again when its row or the view next changes, once for each change, and what was read is not', async (t) => {
  const b = await browser(t)
  const { StopSaid } = await b.module('/src/build/Go.tsx')
  const react = await load('react')
  // React's own place for the hooks of the component that is drawn: one that runs an effect when what it hangs on changes.
  const inner = react.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
  const had: unknown[][] = []
  let answer: RunLeft | null = null
  let asked = 0
  globalThis.fetch = (async () => (asked++, answer ? new Response(JSON.stringify(answer)) : Promise.reject(new TypeError('fetch failed')))) as typeof fetch
  const draw = async (row: object, view: object): Promise<void> => {
    let n = 0
    const before = inner.H
    inner.H = { useSyncExternalStore: (_: unknown, get: () => unknown) => get(), useEffect: (run: () => void, on: unknown[]) => { const i = n++; if (!had[i] || on.some((x, k) => x !== had[i]?.[k])) { had[i] = on; run() } } }
    try {
      StopSaid({ run: RUN, stop: { kind: 'decide', says: 'x', show: true }, terminal: true, row, view })
    } finally {
      inner.H = before
    }
    await new Promise((r) => setTimeout(r, 20))
  }
  const [row, view] = [{}, {}]
  await draw(row, view)
  assert.equal(asked, 1)
  for (let i = 0; i < 3; i++) await draw(row, view)
  assert.equal(asked, 1, 'drawn again by its own failure, it does not ask in a loop')
  await draw({}, view)
  assert.equal(asked, 2, 'the row changed')
  answer = { known: true, decide: [], others: [], more: 0, problem: null, asIs: null }
  await draw(row, {})
  assert.equal(asked, 3, 'the view changed')
  await draw({}, {})
  assert.equal(asked, 3, 'it is read now')
})

test('a dead run over finished work, or a dead review: what died is said, its folder can be given back, and the step is not offered again', async (t) => {
  const b = await browser(t)
  const dead = (over = {}) => run(RUN, { ownerAlive: known(false), ...over })
  const done = asking('en_done', ''), complete = { ...done, what: known('complete'), next: known('nothing') }
  const drawn = (...runs: ReturnType<typeof run>[]): Promise<string> => b.detail({ steps: [step('a', [], { on: 'codex', cap: 3, brief: 'a.md' })], runs: { a: runs } })
  for (const [d, says, not] of [
    [await drawn(dead({ isReview: true }), complete), /The review died:.*give its folder back.*made again in a terminal.*Run en_done before it is complete/s, /The run died/],
    [await drawn(dead({ isReview: true })), /The review died:.*made again in a terminal/s, /The run died/],
    [await drawn(dead(), complete), /The run died:.*Run en_done before it is complete, so the step is not started again/s, /review/],
    [await drawn(dead(), { ...done, what: notKnown('torn') }), /The run died:.*Whether run en_done before it is complete is not known, so the step is not started again/s, /review/],
  ] as const) {
    assert.match(d, says)
    assert.doesNotMatch(d, not)
    assert.match(d, />See what it left</)
    assert.doesNotMatch(d, /start the step again|start it again|Look first|engine -- brief/i)
  }
  assert.match(await drawn(dead(), done), /Start the step again/, 'an earlier run that did not complete changes nothing')
})

test('unpaired, what a run left is there to read and how to pair is said once', async (t) => {
  const b = await browser(t, { paired: false, left: { known: true, decide: [{ id: 'y', text: 'to decide', severity: null }], others: [{ id: 'x', text: 'to read', severity: null }], more: 0, problem: null, asIs: null } })
  await b.store.readLeft(RUN)
  const s = ranTo(RUN, 'sdd-wave.js', { how: 'returned', next: 'new-wave', outcome: { what: 'parked' } })
  const drawn = await b.sheet(s, NOW)
  assert.match(drawn, /to decide.*to read/s)
  assert.equal(drawn.split('aria-label="Pairing key"').length - 1, 1)
  assert.doesNotMatch(drawn, /Look first/)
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

// ---------- a pull request that cannot be merged ----------

test('a red step shows each failed check as a link and both commands; an answer of before, which says nothing of checks, is drawn as it was', async (t) => {
  const b = await browser(t)
  const red = await b.detail(stood(failing(['Build', '<i>odd</i>'])))
  assert.match(red, /<a href="https:\/\/github\.com\/o\/r\/actions\/runs\/5\/job\/1"[^>]*>Build<\/a>/)
  assert.match(red, /job\/2"[^>]*>&lt;i&gt;odd/)
  assert.match(red, /<code>gh run rerun 5 --failed --repo o\/r<\/code>.*<code>npm run conduct -- fix site a --project example<\/code>/s)
  assert.match(red, /It cannot be merged as it stands\./)
  assert.doesNotMatch(red, /You merge it on GitHub/)
  const v = stood(failing([]))
  const e = v.steps[0]?.eligibility
  assert.ok(e?.kind === 'in review')
  delete e.standing
  const before = await b.detail(v)
  assert.match(before, /You merge it on GitHub\./)
  assert.doesNotMatch(before, /Checks that failed/)
  assert.match(await b.detail(stood({ head: null, checks: { is: 'running' }, conflicts: 'no' })), /Its checks still run\./)
})

// ---------- mended, reviewed, and gone on from with what was to come after ----------

const HEAD = 'a'.repeat(40)
const WAVE = { id: 'a', kind: 'wave', tasks: '1', branch: 'b-a', cap: 9, builds: 'codex' }
const over = (more: Partial<Run> = {}): Run => run(RUN, { ended: known(true), how: known('returned'), what: known('complete'), next: known('nothing'), ownerAlive: known(false), ...more })
const UNREVIEWED: With = { steps: [WAVE], plan: 'C:/plans/p.md', runs: { a: [over({ isWave: true })] }, tips: { 'b-a': HEAD } }
const RED = failing(['unit'], { head: HEAD })
const TO_7 = { base: 'main', into: 'main', pull: { number: 7, head: HEAD } }
const box = (act: string): string => JSON.stringify([act, 'example', 'site', 'a'])

test('a red pull request is mended from its step and from what waits: who does it, a look, and the brief closed and as text', async (t) => {
  const look = { ...LOOK, cap: 1, then: 'push', dest: TO_7, brief: 'Mend it.\n<script>alert(1)</script>\nFrom the log.' }
  const b = await browser(t, { answer: () => ({ ok: true, look, ticket: 'the-ticket' }) })
  const red = stood(RED)
  for (const pick of ['step:a', `item:${itemKey(red.waiting.items[0] ?? assert.fail())}`]) {
    const d = await b.detail(red, pick)
    assert.match(d, /aria-label="Mend it">.*Codex, which built it, mends it.*pushed to pull request #7.*>Look first</s, pick)
    assert.match(d, /conduct -- fix site a/, 'and the command is still there')
    assert.doesNotMatch(d, /Who mends it/)
  }
  assert.match(await b.detail(stood(RED, { steps: [step('a')] })), /Who mends it/)
  assert.match(await b.detail(stood({ ...RED, conflicts: 'yes' })), /Claude settles its conflicts/)
  await b.store.lookAt(box('mend'), { what: { step: WHAT.what.step, mend: true } })
  const d = await b.detail(red)
  assert.match(d, /its branch is pushed to pull request #7</)
  assert.match(d, /<details><summary>The whole brief, with the logs that are in it<\/summary><pre>Mend it\.\n&lt;script&gt;/)
  assert.match(d, />Mend it, at most 1 paid call</)
  await Promise.all([b.store.goOn(box('mend'), () => {}), b.store.goOn(box('mend'), () => {})])
  assert.deepEqual(b.posts.map((p) => p.url), ['/api/go/look', '/api/go/start'], 'a double click is one start')
})

test("a complete wave's branch is reviewed from its step; one that is approved shows what is free", async (t) => {
  const b = await browser(t, { answer: () => ({ ok: true, look: { ...LOOK, cap: 8, then: 'pr' }, ticket: 'the-ticket' }) })
  const d = await b.detail(UNREVIEWED)
  assert.match(d, /aria-label="Review the branch">.*no review of all of it at a{12}.*cap of its own.*>Look first</s)
  assert.match(d, /npm run engine -- review --repo C:\/work\/example-b-a --plan C:\/plans\/p\.md --cap 8 --then pr/)
  await b.store.lookAt(box('review'), { what: { step: WHAT.what.step, review: true } })
  assert.match(await b.detail(UNREVIEWED), />Review the branch, at most 8 paid calls</)
  const approved = await b.detail({ ...UNREVIEWED, runs: { a: [over({ runId: 'en_review', isReview: true, commits: { head: HEAD, all: [HEAD] }, approval: { sha: HEAD, base: HEAD, sliced: false, held: true, began: null } }), over({ isWave: true })] } })
  assert.match(approved, /not reviewed from here: engine runs: review en_review approved/)
  assert.match(approved, /engine -- outgoing --repo C:\/work\/example-b-a<.*git -C C:\/work\/example push --no-follow-tags.*gh pr create --base main --head b-a</s)
  assert.doesNotMatch(approved, /Look first|engine -- review/)
})

test('a mending whose push failed is shown with the free push, once, and "Mend it" is not there as if nothing had been done', async (t) => {
  const b = await browser(t)
  const red: With = { ...UNREVIEWED, prs: [open(7, 'b-a')], standings: { 7: { ...RED, head: 'b'.repeat(40) } } }
  for (const w of [red, { ...red, steps: [step('a')], runs: { a: [over()] } }]) {
    const d = await b.detail(w)
    assert.match(d, /Not mended from here: pull requests: its branch is at a{12} here, and pull request #7 at b{12}\./)
    assert.equal(d.split('if it is ahead (a push that failed), unless the engine held it back for what is in it').length - 1, 1, d)
    assert.match(d, /<code>git -C C:\/work\/example-b-a push origin b-a<\/code>/)
    assert.doesNotMatch(d, /Look first/)
  }
})

test('where a pull request is open, what is pushed goes to that one, by its number, and none is said to be opened', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: true, look: { ...LOOK, then: 'pr', dest: TO_7 }, ticket: 'the-ticket' }) })
  const red: With = { ...UNREVIEWED, prs: [open(7, 'b-a')], standings: { 7: RED } }
  await b.store.lookAt(box('review'), { what: { step: WHAT.what.step, review: true } })
  const d = await b.detail(red)
  assert.match(d, /Once it approves, the branch is pushed to pull request #7\..*<dt>Then<\/dt><dd><p class="build__text">When it is complete, its branch is pushed to pull request #7</s)
  assert.doesNotMatch(d, /pull request is opened/)
  b.store.type(box('review'), {})
  assert.match(await b.detail(UNREVIEWED), /Once it approves, the branch is pushed and a pull request is opened\./)
})

test('the words of a look are of the pull request that it found open, and not of the one that the page was drawn with', async (t) => {
  let dest: GoLook['dest'] = { base: 'main', into: 'main', pull: null }
  const b = await browser(t, { answer: () => ({ ok: true, look: { ...LOOK, then: 'pr', ...(dest ? { dest } : {}) }, ticket: 'the-ticket' }) })
  const look = (): Promise<void> => b.store.lookAt(box('review'), { what: { step: WHAT.what.step, review: true } })
  const red: With = { ...UNREVIEWED, prs: [open(7, 'b-a')], standings: { 7: RED } }
  assert.match(await b.detail(red), /Once it approves, the branch is pushed to pull request #7\./)
  // #7 was closed since.
  await look()
  const closed = await b.detail(red)
  assert.match(closed, /Once it approves, the branch is pushed and a pull request is opened\..*<dt>Then<\/dt><dd><p class="build__text">When it is complete, its branch is pushed and a pull request is opened</s)
  assert.doesNotMatch(closed, /branch is pushed to pull request/)
  // Another one was opened since, and the page knows of none.
  dest = { base: 'main', into: 'main', pull: { number: 8, head: HEAD } }
  await look()
  const other = await b.detail(UNREVIEWED)
  assert.match(other, /Once it approves, the branch is pushed to pull request #8\..*its branch is pushed to pull request #8</s)
  assert.doesNotMatch(other, /pull request is opened/)
  // Whose it is was not known.
  dest = { base: 'main', into: 'main' }
  await look()
  assert.match(await b.detail(red), /its branch is pushed and a pull request is opened if it has none</)
})

test('going on from a run names its step where the page has it, only for a push, and says what the look found', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: true, look: { ...LOOK, then: 'pr', dest: TO_7 }, ticket: 'the-ticket' }) })
  const words = await b.module('/src/build/goWords.ts')
  const what = { run: RUN, cap: 3 }
  assert.deepEqual(words.thenAsked({ what }, true, WHAT.what.step), { what: { ...what, push: true, of: WHAT.what.step } })
  assert.deepEqual([words.thenAsked({ what }, true), words.thenAsked({ what }, false, WHAT.what.step)], [{ what: { ...what, push: true } }, { what }])
  await b.store.lookAt(JSON.stringify(['run', RUN]), { what })
  const going: With = { steps: [WAVE], runs: { a: [over({ isWave: true, how: known('capped'), what: known(null), next: known(null) })] } }
  assert.match(await b.detail(going, 'step:a', null, new Map([[RUN, { ...ASKS, script: 'sdd-wave.js', how: 'capped' as const, then: 'pr' as const }]])), /its branch is pushed to pull request #7</)
})

test('who reviews is asked on the page once the engine cannot tell who built, with who built it by the program; it is never chosen for the person', async (t) => {
  const told = 'who built this branch cannot be told (not every commit of it is of a run kept here): say who reviews it with --on claude|codex. The other one fixes'
  const b = await browser(t, { answer: (p) => ((p.body.what as { on?: string }).on ? { ok: true, look: { ...LOOK, cap: 8, then: 'pr' }, ticket: 'the-ticket' } : { ok: false, error: told, key: false, asks: 'on' }) })
  assert.doesNotMatch(await b.detail(UNREVIEWED), /Who reviews it/)
  await b.store.lookAt(box('review'), { what: { step: WHAT.what.step, review: true } })
  const asked = await b.detail(UNREVIEWED)
  assert.match(asked, /By the program, Codex builds this step\..*Who reviews it<select[^>]*><option value="" selected="">say who<.*say who reviews it with --on/s)
  assert.doesNotMatch(await b.detail({ ...UNREVIEWED, steps: [{ ...WAVE, builds: undefined }] }), /By the program/)
  b.store.type(box('review'), { on: 'claude' })
  assert.match(await b.detail(UNREVIEWED), /Who reviews it<select[^>]*>.*<option value="claude" selected="">/s, 'the choice stays')
  await b.store.lookAt(box('review'), { what: { step: WHAT.what.step, review: true, on: 'claude' } })
  assert.match(await b.detail(UNREVIEWED), />Review the branch, at most 8 paid calls</)
})

test("a pull request that goes into another branch than the program's base is said above each button that opens one, and nowhere else", async (t) => {
  const OTHER = { base: 'develop', into: 'main' }
  const says = /The pull request goes into main, which is origin&#x27;s default branch, and not into develop\. This step waits for one that is merged into develop, so it still waits after that one\..*<button type="button" class="btn btn--plate"/s
  const looked = async (dest: GoLook['dest'], then: string | null = 'pr') => {
    const b = await browser(t, { answer: () => ({ ok: true, look: { ...LOOK, then, ...(dest ? { dest } : {}) }, ticket: 'the-ticket' }) })
    await b.store.lookAt(box('review'), { what: { step: WHAT.what.step, review: true } })
    await b.store.lookAt(box('step'), WHAT)
    await b.store.lookAt(JSON.stringify(['run', RUN]), { what: { run: RUN, cap: 3, push: true } })
    return b
  }
  const going: With = { steps: [WAVE], runs: { a: [over({ isWave: true, how: known('capped'), what: known(null), next: known(null) })] } }
  const rows = new Map([[RUN, { ...ASKS, script: 'sdd-wave.js', how: 'capped' as const, then: 'pr' as const }]])
  const each = [['a review', UNREVIEWED], ['a start', CLEAR], ['a going on', going]] as const
  for (const pull of [{ pull: null }, {}]) {
    const b = await looked({ ...OTHER, ...pull })
    for (const [name, w] of each) assert.match(await b.detail(w, 'step:a', null, rows), says, name)
  }
  // By the look alone, whatever the page was drawn with.
  for (const dest of [{ base: 'main', into: 'main', pull: null }, { base: 'develop', into: null, pull: null }, undefined]) {
    const b = await looked(dest)
    for (const [name, w] of each) assert.doesNotMatch(await b.detail({ ...w, ...OTHER }, 'step:a', null, rows), /origin&#x27;s default branch/, name)
  }
  // Over one that is open, a second one is opened.
  const over7 = await looked({ ...OTHER, pull: { number: 7, head: HEAD } })
  assert.match(await over7.detail(UNREVIEWED), /The push updates pull request #7 into develop, and a second one is opened into main, which is origin&#x27;s default branch\. This step waits for the one into develop\./)
  // One is open into that other branch already: it is updated, and none is opened.
  const [seven, nine] = [7, 9].map((number) => ({ number, head: HEAD }))
  for (const [pull, rest, then] of [
    [null, 'The push updates pull request #9 into main, which is origin&#x27;s default branch, and not into develop\\. This step waits for one that is merged into develop, so it still waits after that one\\.', '#9'],
    [seven, 'The push updates pull request #7 into develop, and #9 into main, which is origin&#x27;s default branch\\. This step waits for the one into develop\\.', '#7 and #9'],
  ] as const) {
    const d = await (await looked({ ...OTHER, pull: pull ?? null, other: nine })).detail(UNREVIEWED)
    assert.match(d, new RegExp(rest))
    assert.match(d, new RegExp(`its branch is pushed to pull request ${then}<`))
    assert.doesNotMatch(d, /pull request is opened|one is opened/)
  }
  // With nothing pushed, or no pull request, there is nothing to say.
  for (const then of [null, 'push']) {
    const c = await looked({ ...OTHER, pull: null }, then)
    assert.doesNotMatch(await c.detail(CLEAR), /origin&#x27;s default branch/)
  }
})

test('neither is offered from an older reading, for a step somebody holds, or beside a run that stopped; the reason is there', async (t) => {
  const b = await browser(t)
  const old = { at: NOW, read: NOW, why: 'x', away: false }
  for (const d of [await b.detail(stood(RED), 'step:a', old), await b.detail(UNREVIEWED, 'step:a', old)]) assert.doesNotMatch(d, /aria-label="(Mend it|Review the branch)"|engine -- review/)
  for (const d of [await b.detail(stood(RED, { held: { a: 'ann' } })), await b.detail({ ...UNREVIEWED, held: { a: 'ann' } })]) {
    assert.doesNotMatch(d, /aria-label="(Mend it|Review the branch)"|engine -- review/)
    assert.match(d, /(Not mended|not reviewed) from here: assignments: ann says they hold it/)
  }
  const capped = await b.detail(stood(RED, { runs: { a: [over({ how: known('capped') })] } }), 'step:a', null, new Map([[RUN, { ...ASKS, script: 'brief.js', how: 'capped' }]]))
  assert.match(capped, /Not mended from here: engine runs: its newest run, en_\w+, ended without finishing \(capped\): that is settled first/)
  assert.doesNotMatch(capped, /aria-label="Mend it"/)
})

test('unpaired, each of the three is its words and the command to copy, and the field to pair once', async (t) => {
  const b = await browser(t, { paired: false })
  const all: [string, RegExp][] = [
    [await b.detail(stood(RED)), /conduct -- fix site a/],
    [await b.detail(UNREVIEWED), /engine -- review --repo/],
    [await b.detail({ steps: [WAVE], runs: { a: [over({ how: known('capped'), what: known(null) })] } }, 'step:a', null, new Map([[RUN, { ...ASKS, script: 'sdd-wave.js', how: 'capped', then: 'pr' }]])), /engine -- /],
  ]
  for (const [d, command] of all) {
    assert.match(d, command)
    assert.equal(d.split('aria-label="Pairing key"').length - 1, 1, d)
    assert.doesNotMatch(d, /Look first|type="checkbox"/)
  }
})

test('going on says what comes after: ticked where that run was to open a pull request, not where it is not known, and by hand after a brief', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: true, look: { ...LOOK, then: 'pr' }, ticket: 'the-ticket' }) })
  const on = (script: string, then: RowEngine['then']): Promise<string> => {
    const s = ranTo(RUN, script, { how: 'capped' })
    return b.sheet({ ...s, engine: { ...(s.engine ?? assert.fail()), then } }, NOW)
  }
  const ticked = /type="checkbox"[^>]*checked=""/
  const wave = await on('sdd-wave.js', 'pr')
  assert.match(wave, ticked)
  assert.match(wave, /have the branch reviewed, and once approved push it, and open a pull request if it has none</)
  // The launch keeps neither, so a wave that is gone on from with the tick takes what the engine takes by itself.
  const anew = /Who reviews it, and with what cap, is chosen anew, and the look names both\./
  assert.match(wave, anew)
  assert.match(await on('sdd-wave.js', null), anew)
  for (const script of ['branch-review.js', 'brief.js']) assert.doesNotMatch(await on(script, 'pr'), anew, script)
  const unsure = await on('sdd-wave.js', 'not said')
  assert.doesNotMatch(unsure, ticked)
  assert.match(unsure, /type="checkbox".*which of the two was not kept\. Nothing is pushed unless you tick this/s)
  const none = await on('branch-review.js', null)
  assert.doesNotMatch(none, ticked)
  assert.match(none, /When it approves, push the branch.*Nothing is pushed unless you tick this/s)
  const brief = await on('brief.js', 'not said')
  assert.doesNotMatch(brief, /type="checkbox"/)
  assert.match(brief, /Going on from here pushes nothing\..*push its branch by hand.*git push origin HEAD/s)
  // The tick goes along, and the look says what comes after before there is a button.
  const id = JSON.stringify(['run', RUN])
  await b.store.lookAt(id, { what: { run: RUN, cap: 3, push: true } })
  assert.match(await on('sdd-wave.js', 'pr'), /a pull request is opened if it has none<.*>Go on, at most 3 paid calls</s)
  b.store.type(id, { push: false })
  const off = await on('sdd-wave.js', 'pr')
  assert.doesNotMatch(off, ticked)
  assert.doesNotMatch(off, /at most 3 paid calls</, 'a change of the tick takes the look away')
})
