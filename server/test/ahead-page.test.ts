// "Run until it needs me" on the page, drawn as markup through the interface's build tool, and what it posts. A
// stand-in answers where the server would. No browser, no server, no network, no engine.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import { known } from '../../conductor/src/known.ts'
import type { Run } from '../../conductor/src/runs.ts'
import { rowWords, sentence, stopWaits } from '../../web/src/build/words.ts'
import { pingName } from '../../engine/src/seats/claudeping.ts'
import { clock } from '../../web/src/time.ts'
import { aheadInput } from '../src/ahead.ts'
import type { Ahead, AheadCovers, AheadLook, WorkProgramRow, WorkView } from '../src/types.ts'
import { rig } from './ahead-rig.ts'
import { asking, failing, merged, MIN, NOW, open, run, step, viewWith } from './build-fixtures.ts'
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
const BUILD = { project: 'example', name: 'site' }
const ID = JSON.stringify(['example', 'site'])
const UNTIL = NOW + 6 * 60 * MIN

// a is done; b may start and leaves out nothing but what comes after it; c waits for b and leaves out who and how
// much; d asks; e is the person's own; f leaves out its brief.
const SITE: With = {
  steps: [step('a'), step('b', [], { on: 'codex', cap: 3, brief: 'b.md', what: 'the <b> page' }), step('c', ['b'], { brief: 'c.md' }), step('d', [], { on: 'codex', cap: 3, brief: 'd.md' }), { id: 'e', kind: 'you' }, step('f', ['b'], { on: 'codex', cap: 3 })],
  prs: [merged(1, 'b-a')],
  runs: { d: [asking('en_asks00000001', 'Which of the two?')] },
}
const view = viewWith(SITE)
const covers = (id: string, more = {}): AheadLook['steps'][number] => ({ step: id, on: 'codex', cap: 3, small: 0, most: 3, then: 'pr', seats: [`every label: codex <${id}>`], file: `${id}.md`, ...more })
const LOOK: AheadLook = { steps: [covers('b'), covers('c', { on: 'claude', cap: 4, small: 1, most: 5 })], left: [{ step: 'f', why: 'the kit is not there' }], cap: 6, hours: 6, until: UNTIL, sure: 1, all: 8 }
const AHEAD: Ahead = {
  project: 'example', program: 'site', asked: [{ id: 'b', push: true }, { id: 'c', on: 'claude', cap: 4, push: true }], look: { ...LOOK, cap: 24 }, at: NOW, live: true,
  started: [{ step: 'b', run: 'en_first0000001', at: NOW, most: 3, spent: 2, out: false, ended: NOW }, { step: 'c', run: 'en_second000001', at: NOW, most: 5, spent: null, out: true, ended: null }],
  waits: ['c: its <run> is at work'], unknown: null, ended: null, left: ['c'], other: null,
}
const over = (how: NonNullable<Ahead['ended']>['how'], more: Partial<Ahead> = {}): Ahead => ({ ...AHEAD, live: false, waits: [], ended: { at: NOW, how, step: 'c', why: 'c: run en_second000001 asks: which <one>?' }, started: AHEAD.started.map((r) => ({ ...r, out: false })), ...more })

type Post = { url: string; body: Record<string, unknown> }
async function browser(t: TestContext, o: { paired?: boolean; answer?: (p: Post) => unknown; ahead?: () => Ahead | null } = {}) {
  const storage = new Map<string, string>(o.paired === false ? [] : [['inbox.pairing', KEY]])
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) } })
  vite.moduleGraph.invalidateAll()
  const [posts, gets]: [Post[], string[]] = [[], []]
  const real = globalThis.fetch
  t.after(() => void (globalThis.fetch = real))
  globalThis.fetch = (async (url: string, init?: { body: string }) => {
    if (!init) {
      gets.push(url)
      return new Response(JSON.stringify({ now: NOW, ahead: (o.ahead ?? (() => null))() }))
    }
    const p = { url, body: JSON.parse(init.body) as Record<string, unknown> }
    posts.push(p)
    const said = (await o.answer?.(p)) as { ok?: boolean } | undefined
    if (said === undefined) throw new TypeError('fetch failed')
    return new Response(JSON.stringify(said), { status: said.ok ? 200 : 422 })
  }) as typeof fetch
  const react = await load('react')
  const { renderToStaticMarkup } = await load('react-dom/server')
  const store = await vite.ssrLoadModule('/src/build/aheadStore.ts')
  const part = async (file: string, name: string, props: object): Promise<string> => renderToStaticMarkup(react.createElement((await vite.ssrLoadModule(`/src/build/${file}.tsx`))[name], props))
  const draw = (v: WorkView | null = view, stale: object | null = null, build = BUILD): Promise<string> => part('Ahead', 'Ahead', { view: v, build, stale, now: NOW, onChanged: () => {} })
  const box = (): Record<string, unknown> => {
    let got: Record<string, unknown> = {}
    renderToStaticMarkup(react.createElement(() => ((got = store.useAheadBox(ID)), null)))
    return got
  }
  if (o.ahead) await store.readAhead()
  gets.length = 0
  return { storage, posts, gets, store, draw, part, box }
}
type Browser = Awaited<ReturnType<typeof browser>>
const SEEN = { ok: true, look: LOOK, ticket: 'the-ticket' }
const FILLED = { given: { c: { on: 'claude', cap: '4' } }, push: true, cap: '6', hours: '6' }
const ask = (b: Browser, v = view): Promise<void> => b.store.lookAhead(ID, b.store.aheadAsked(BUILD, b.store.choicesOf(v), b.box()))
const GO = /Go ahead: at most/

test('folded it is one button; open it has each step that is not done, those that can be are chosen, and why another cannot is said', async (t) => {
  const b = await browser(t)
  assert.match(await b.draw(), /aria-expanded="false"[^>]*>Run until it needs me/)
  assert.doesNotMatch(await b.draw(), /<form|checkbox/)
  b.store.openAhead(ID, true)
  const drawn = await b.draw()
  const boxes = [...drawn.matchAll(/<li><label class="go__check"><input type="checkbox"([^>]*)\/><span>(.*?)<\/span><\/label>/gs)].map((m) => [m[1]?.includes('disabled'), m[1]?.includes('checked'), m[2]?.replace(/<[^>]*>/g, '')])
  assert.deepEqual(boxes.map(([off, on]) => [off, on]), [[false, true], [false, true], [true, false], [true, false], [true, false]], 'b, c; d, e, f')
  assert.match(String(boxes[0]?.[2]), /^the &lt;b&gt; page b/)
  assert.match(String(boxes[2]?.[2]), /Not one of them: run en_asks00000001 ended without finishing/)
  assert.match(String(boxes[3]?.[2]), /It is yours to do/)
  assert.match(String(boxes[4]?.[2]), /The program leaves out brief file/)
  assert.match(drawn, /aria-label="Who works on c"/)
  assert.match(drawn, /aria-label="Paid calls for c, at most"/)
  assert.doesNotMatch(drawn, /Who works on (the|b|d)|Paid calls for (the|b|d)/, 'nothing is asked that the step names')
  assert.match(drawn, /does not say it for 2 of them.*so it stops once such a step is complete/s)
  assert.match(drawn, /<form.*Paid calls for all of them, at most.*Hours, 1 to 24.*<button type="submit"[^>]*>Look first/s, 'so that Enter looks')
  assert.doesNotMatch(drawn, GO)
  assert.deepEqual([b.posts, b.gets], [[], []], 'drawing it asks nothing')
})

test('there is nothing to fold open where no step can be chosen, and from old facts nothing is offered', async (t) => {
  const b = await browser(t)
  b.store.openAhead(ID, true)
  assert.equal(await b.draw(viewWith({ steps: [step('a')], prs: [merged(1, 'b-a')] })), '')
  assert.equal(await b.draw(null), '')
  assert.equal(await b.draw(view, { at: NOW, read: NOW, why: 'x', away: false }), '')
})

test('what the page lets one choose is what the look takes, over every state of a step', async (t) => {
  const { choicesOf } = (await browser(t)).store
  const other = (id: string, more: Partial<Run>): Run => run(id, { ended: known(true), how: known('returned'), ownerAlive: known(false), ...more })
  const states: [string, Partial<With>, boolean][] = [
    ['ready', {}, true],
    ['waits for a merge', { steps: [step('a', ['z']), step('z')] }, true],
    ['waits for a ruling', { steps: [step('a', ['ruled:look'])] }, true],
    ['held by somebody', { held: { a: 'lane two' } }, true],
    ['in review', { prs: [open(1, 'b-a')] }, false],
    ['in review, and red', { prs: [open(1, 'b-a')], standings: { 1: failing(['server tests']) } }, false],
    ['running', { runs: { a: [run('en_live00000001')] } }, false],
    ['died', { runs: { a: [run('en_dead00000001', { ownerAlive: known(false) })] } }, false],
    ['asks', { runs: { a: [asking('en_asks00000001', 'which?')] } }, false],
    ['capped', { runs: { a: [other('en_capp00000001', { how: known('capped') })] } }, false],
    ['finished, with no pull request', { runs: { a: [other('en_done00000001', { what: known('complete') })] } }, false],
    ['GitHub away', { prs: 'gh did not answer' }, false],
  ]
  for (const [name, w, can] of states) {
    const steps = w.steps ?? [step('a')]
    const r = rig(t, { steps })
    Object.assign(r.world, w)
    const l = await r.look({ steps: [{ id: 'a' }] })
    const all = steps.map((s) => ({ ...s, on: 'codex', cap: 3, brief: `${String(s.id)}.md` }))
    const c = choicesOf(viewWith({ ...w, steps: all })).find((x: { id: string }) => x.id === 'a')
    assert.deepEqual([l.ok, c.not === null], [can, can], `${name}: ${JSON.stringify(l)} ${c.not}`)
  }
})

test('what is missing is said, and nothing is posted for it; what is posted is what the server takes', async (t) => {
  const b = await browser(t, { answer: () => SEEN })
  const { typeAhead } = b.store
  b.store.openAhead(ID, true)
  const says = async (why: RegExp): Promise<void> => {
    await ask(b)
    assert.match((await b.draw()).split('role="alert"')[1] ?? '', why)
  }
  await says(/Say who works on c first/)
  typeAhead(ID, { given: { c: { on: 'claude', cap: '' } } })
  await says(/how many paid calls c may make/)
  typeAhead(ID, { given: FILLED.given })
  await says(/how many paid calls all of them/)
  for (const cap of ['0', '1.5', '-3', 'ten', '1e2']) {
    typeAhead(ID, { cap })
    await says(/how many paid calls all of them/)
  }
  for (const hours of ['', '0', '25', '1.5']) {
    typeAhead(ID, { cap: '6', hours })
    await says(/for how many hours: a whole number from 1 to 24/)
  }
  typeAhead(ID, { hours: '6', off: ['b', 'c'] })
  await says(/Choose at least one step/)
  assert.equal(b.posts.length, 0)

  typeAhead(ID, { ...FILLED, off: [] })
  await ask(b)
  const what = { project: 'example', program: 'site', steps: [{ id: 'b', push: true }, { id: 'c', on: 'claude', cap: 4, push: true }], cap: 6, hours: 6 }
  assert.deepEqual(b.posts, [{ url: '/api/ahead/look', body: { key: KEY, what } }])
  assert.deepEqual(aheadInput.look(b.posts[0]?.body), { input: { key: KEY, what } })
  typeAhead(ID, { push: false, off: ['b'] })
  await ask(b)
  assert.deepEqual((b.posts[1]?.body.what as typeof what).steps, [{ id: 'c', on: 'claude', cap: 4 }], 'a push nobody ticked is not asked for')
})

test('a look shows each step with who is paid, its cap and what is pushed, the end, and one button that says it whole', async (t) => {
  const b = await browser(t, { answer: () => ({ ...SEEN, look: { ...LOOK, steps: [...LOOK.steps, covers('g', { on: null, then: null }), covers('h', { then: 'push' })] } }) })
  b.store.typeAhead(ID, FILLED)
  b.store.openAhead(ID, true)
  await ask(b)
  const drawn = await b.draw()
  assert.match(drawn, /<button type="button"[^>]*>Go ahead: at most (<!-- -->)?6 paid calls(<!-- -->)?, (<!-- -->)?for 6 hours<\/button>/)
  const text = drawn.slice(drawn.indexOf('go__confirm')).replace(/<[^>]*>/g, ' ')
  for (const says of [/b +Codex, at most 3 paid calls\. Then its branch is pushed and a pull request is opened\. +every label: codex &lt;b&gt;/, /c +Claude, at most 4 paid calls, and up to 1 small Haiku call before them\./, /g +At most 3 paid calls\. Then nothing is pushed\. .*it stops once this step is complete/, /h +Codex, at most 3 paid calls\. Then its branch is pushed\. With no pull request there is nothing for you to merge, so it stops once this step is complete/, /Not one of them +f: the kit is not there/, /At most 6 paid calls\. They can take 8, so it is enough for 1 of the 4 for certain/, /what runs is left to finish/, /Its folder is made/, /or who is paid has no room, it stops, also where the step says to wait/]) assert.match(text, says)
  assert.ok(text.includes(clock(UNTIL)), text)
  assert.doesNotMatch(drawn, /the-ticket|k{32}/)
})

test("before the yes it is said where the pull requests go, where that is not the program's base", async (t) => {
  const shown = async (more: Partial<With>, then: 'pr' | null = 'pr'): Promise<string> => {
    const b = await browser(t, { answer: () => ({ ...SEEN, look: { ...LOOK, steps: [covers('b', { then })] } }) })
    b.store.typeAhead(ID, FILLED)
    b.store.openAhead(ID, true)
    await ask(b)
    return b.draw(viewWith({ ...SITE, ...more }))
  }
  const other = { base: 'develop', into: 'main', prs: [] }
  assert.match(await shown(other), /The pull request of each goes into main, which is origin&#x27;s default branch, and not into develop\. A step waits for one that is merged into develop, so the go-ahead gets no further by it\..*<button type="button"[^>]*>Go ahead/s)
  for (const d of [await shown({}), await shown({ into: 'main' }), await shown({ ...other, into: undefined }), await shown(other, null)]) assert.doesNotMatch(d, /origin&#x27;s default branch/)
})

test('before the yes it is said what a small call is and how many may come, and what is copied and linked into each folder, with where that is named', async (t) => {
  const shown = async (...steps: AheadCovers[]): Promise<string> => {
    const b = await browser(t, { answer: () => ({ ...SEEN, look: { ...LOOK, steps } }) })
    b.store.typeAhead(ID, FILLED)
    b.store.openAhead(ID, true)
    await ask(b)
    const drawn = await b.draw()
    return drawn.slice(drawn.indexOf('go__confirm')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  }
  const two = await shown(covers('b', { small: 1 }), covers('c', { small: 3 }), covers('d'))
  assert.ok(two.includes(`Up to 4 of these are small ${pingName()} calls, at most one before each run: it reads how full Claude&#x27;s windows are, where what is known of them is old.`), two)
  assert.ok((await shown(covers('c', { small: 1 }))).includes(`Up to 1 of these is a small ${pingName()} call`))
  const none = await shown(covers('b'))
  assert.doesNotMatch(none, /small/)
  for (const says of [two, none]) {
    assert.ok(says.includes('Copied into each folder: what .worktreeinclude in the repository names, also a .env if it is named there.'), says)
    assert.ok(says.includes('Linked there: the folders that worktree.symlinkDirectories names, in .claude/settings.json and .claude/settings.local.json.'), says)
  }
  // The names are the engine's own.
  const bring = fs.readFileSync(path.join(import.meta.dirname, '../../engine/src/bring.ts'), 'utf8')
  for (const name of ['.worktreeinclude', 'symlinkDirectories', '.claude/settings.json', '.claude/settings.local.json']) assert.ok(bring.includes(name))
})

test('one click is one yes: the ticket alone is posted, once, and where it stands is read right after', async (t) => {
  let there: Ahead | null = null
  let answered = (_: unknown): void => {}
  const b = await browser(t, { ahead: () => there, answer: (p) => (p.url.endsWith('look') ? SEEN : new Promise((r) => void (answered = r))) })
  b.store.typeAhead(ID, FILLED)
  await ask(b)
  const both = [b.store.goAhead(ID), b.store.goAhead(ID)]
  b.store.openAhead(ID, true)
  assert.doesNotMatch(await b.draw(), GO)
  assert.match(await b.draw(), /Going ahead/)
  b.store.typeAhead(ID, { cap: '99' })
  there = AHEAD
  answered({ ok: true, line: 'l' })
  await Promise.all(both)
  await b.store.goAhead(ID)
  assert.deepEqual(b.posts.slice(1), [{ url: '/api/ahead/start', body: { key: KEY, ticket: 'the-ticket' } }])
  assert.match(await b.draw(), /Live until/)
  assert.doesNotMatch(await b.draw(), /<form/, 'one at a time')
  assert.equal(b.box().cap, '', 'what was typed was for that one')
})

test('what is changed after a look takes the look away, and nothing goes ahead from it', async (t) => {
  const b = await browser(t, { answer: () => SEEN })
  b.store.openAhead(ID, true)
  for (const change of [{ cap: '7' }, { hours: '7' }, { push: false }, { off: ['b'] }, { given: {} }]) {
    b.store.typeAhead(ID, { ...FILLED, off: [] })
    await ask(b)
    assert.match(await b.draw(), GO)
    b.store.typeAhead(ID, change)
    assert.doesNotMatch(await b.draw(), GO)
    await b.store.goAhead(ID)
  }
  assert.ok(b.posts.every((p) => p.url === '/api/ahead/look'))
})

test('a refusal is said as it was said, each reason on its line; a yes that got no answer is not known, and is read', async (t) => {
  let answer: unknown = { ok: false, error: 'b: it is <done>\nc: it is running', key: false }
  const b = await browser(t, { ahead: () => null, answer: (p) => (p.url.endsWith('look') ? answer : undefined) })
  b.store.typeAhead(ID, FILLED)
  b.store.openAhead(ID, true)
  await ask(b)
  assert.match(await b.draw(), /It cannot go ahead like this:<pre>b: it is &lt;done&gt;\nc: it is running<\/pre>/)
  answer = SEEN
  await ask(b)
  await b.store.goAhead(ID)
  assert.match(await b.draw(), /Whether it went ahead is not known/)
  assert.doesNotMatch(await b.draw(), GO, 'it is looked at again before another yes')
  assert.deepEqual(b.gets, ['/api/ahead'])
  assert.equal(b.box().cap, '6', 'what was typed is still there')
})

test('unpaired, or with a key that is refused, the field to pair stands in place of the form', async (t) => {
  const b = await browser(t, { answer: () => ({ ok: false, error: 'that is not the key this machine was last paired with', key: true }) })
  b.store.typeAhead(ID, FILLED)
  b.store.openAhead(ID, true)
  await ask(b)
  assert.equal(b.storage.has('inbox.pairing'), false)
  const drawn = await b.draw()
  assert.match(drawn, /that is not the key this machine was last paired with.*Pairing key/s)
  assert.doesNotMatch(drawn, /Look first|checkbox/)
  const live = await browser(t, { paired: false, ahead: () => AHEAD })
  const there = await live.draw()
  assert.match(there, /Pairing key/)
  assert.match(there, /en_first0000001/, 'where it stands is for everybody')
  assert.doesNotMatch(there, /Start nothing more/)
})

test('live: what it started, what it waits for, what is paid, held and left, its end, and the way to end it', async (t) => {
  let now: Ahead = AHEAD
  const b = await browser(t, { ahead: () => now, answer: () => ({ ok: true, line: 'l' }) })
  const drawn = await b.draw()
  assert.match(drawn, /aria-expanded="true"[^>]*>Run until it needs me: live/, 'open by itself')
  assert.match(drawn, /<a href="#\/en_first0000001">en_first0000001<\/a>\. (<!-- -->)?Paid for: 2 paid calls/)
  assert.match(drawn, /<a href="#\/en_second000001">.*Out, so its 5 paid calls count whole/s)
  assert.match(drawn, /c: its &lt;run&gt; is at work/)
  assert.match(drawn, /2 paid for, 5 held, 17 left of 24/)
  assert.ok(drawn.includes(`Live until ${clock(UNTIL)}`), drawn)
  assert.match(drawn, /After that nothing is started, and what runs is left to finish/)
  assert.doesNotMatch(drawn, /<form|Go on with the rest/)
  assert.match(await b.draw(null), /Live until/, 'also while nothing of the build is known')
  now = { ...AHEAD, waits: [], unknown: { since: NOW - 9 * MIN, why: 'gh did not <answer>' } }
  await b.store.readAhead()
  assert.ok((await b.draw()).includes(`Not known since ${clock(NOW - 9 * MIN)}, so nothing is started`))
  assert.match(await b.draw(), /gh did not &lt;answer&gt;/)

  now = over('you')
  await b.store.endAhead(ID)
  assert.deepEqual(b.posts, [{ url: '/api/ahead/stop', body: { key: KEY } }])
  assert.match(await b.draw(), /You ended it/)
})

test('one that is live in another inbox is said to be that one\'s, on its port, with no way to end it from here and no form', async (t) => {
  for (const [port, says] of [[7719, /in another inbox on this machine, on port 7719\. End it there\./], [null, /in another inbox on this machine\. End it there\./]] as const) {
    const b = await browser(t, { ahead: () => ({ ...AHEAD, other: { port } }) })
    const drawn = await b.draw()
    assert.match(drawn.replace(/<[^>]*>/g, ''), says)
    assert.match(drawn, /en_first0000001/)
    assert.doesNotMatch(drawn, /<form|Start nothing more|Pairing key/)
  }
})

test('one that is live in another build is said there, with the way to it, and no form', async (t) => {
  const b = await browser(t, { ahead: () => ({ ...AHEAD, program: 'other' }) })
  assert.match(await b.draw(), /aria-expanded="false"/)
  b.store.openAhead(ID, true)
  const drawn = await b.draw()
  assert.match(drawn, /live in <a href="#\/build\/example\/other">other<\/a>, and there is one at a time/)
  assert.doesNotMatch(drawn, /<form|Start nothing more|en_first/)
})

test('over: why, that it does not go on by itself, and the rest is filled into the form with nothing looked at', async (t) => {
  let now = over('stop')
  const b = await browser(t, { ahead: () => now })
  const drawn = await b.draw()
  assert.match(drawn, /needs me: stopped/)
  assert.match(drawn, /It stopped.*It does not go on by itself.*c: run en_second000001 asks: which &lt;one&gt;\?/s)
  assert.match(drawn, /What it paid for is not known here, so 5 paid calls count/)
  assert.match(drawn, /Not done.*Go on with the rest/s)
  b.store.takeRest(now, b.store.choicesOf(view))
  const { off, given, push, cap, hours, seen } = b.box()
  assert.deepEqual({ off, given: (given as { c: unknown }).c, push, cap, hours, seen }, { off: ['b', 'd', 'e', 'f'], given: { on: 'claude', cap: '4' }, push: true, cap: '17', hours: '6', seen: null })
  assert.deepEqual(b.posts, [])

  for (const [how, says] of [['time', /Its time was over/], ['restart', /It ended with the inbox it was given in/], ['done', /It is through/]] as const) {
    now = over(how, how === 'done' ? { left: [] } : {})
    await b.store.readAhead()
    b.store.openAhead(ID, true)
    assert.match(await b.draw(), says)
    assert.equal((await b.draw()).includes('Go on with the rest'), how !== 'done')
  }
  now = over('you', { started: [{ ...(AHEAD.started[1] as Ahead['started'][number]) }] })
  await b.store.readAhead()
  assert.match(await b.draw(), /What still runs is left to finish/)
})

test('the inbox away: how it was is kept, and that it may have changed is said', async (t) => {
  let away = false
  const b = await browser(t, { ahead: () => (away ? assert.fail('away') : AHEAD) })
  away = true
  await b.store.readAhead()
  assert.match(await b.draw(), /The inbox has not answered since.*en_first0000001/s)
  away = false
  await b.store.readAhead()
  assert.doesNotMatch(await b.draw(), /has not answered/)
})

test('the row and the sheet say that one is live or stopped, and a stop counts as one thing that waits on you, until its steps are done', async (t) => {
  const row: WorkProgramRow = { project: 'example', name: 'site', repo: 'C:/work/example', written: 1, steps: 6, trouble: null }
  const held = { answer: { known: true as const, at: NOW, view, failed: null }, away: null }
  const until = `Go-ahead until ${clock(UNTIL)} · `
  assert.deepEqual(rowWords(row, held, AHEAD), { text: `${until}Two things wait on you`, tone: 'warm' })
  assert.deepEqual(rowWords(row, undefined, AHEAD), { text: `${until}6 steps`, tone: 'plain' })
  for (const how of ['stop', 'restart'] as const) {
    assert.deepEqual(rowWords(row, held, over(how)), { text: 'Go-ahead stopped · Three things wait on you', tone: 'warm' })
    assert.deepEqual(rowWords(row, undefined, over(how)), { text: 'Go-ahead stopped · 6 steps', tone: 'warm' })
  }
  const plain = rowWords(row, held)
  for (const how of ['you', 'time', 'done'] as const) assert.deepEqual(rowWords(row, held, over(how)), plain, how)
  assert.deepEqual(rowWords({ ...row, name: 'other' }, held, over('stop')), plain, 'another build')
  const later = viewWith({ ...SITE, prs: [merged(1, 'b-a'), merged(2, 'b-b'), merged(3, 'b-c')] })
  assert.deepEqual([stopWaits(over('stop'), view), stopWaits(over('stop'), later), stopWaits(over('stop'), null)], [true, false, true])
  assert.equal(sentence(view, new Set(), null, 1).warm, 'Three things wait on you.')

  const b = await browser(t, { ahead: () => over('stop') })
  const list = await b.part('BuildRows', 'BuildRows', { list: { known: true, at: NOW, programs: [row], failed: null }, listAway: null, held: { [ID]: held }, now: NOW, open: null, onOpen: () => {} })
  assert.match(list, /Go-ahead stopped · Three things wait on you/)
  const sheet = await b.part('BuildSheet', 'BuildSheet', { build: BUILD, row, held, reading: false, now: NOW, rows: new Map(), onRead: () => {}, onBack: () => {} })
  assert.match(sheet, /Three things wait on you\..*Waiting on you.*<button type="button">.*The go-ahead stopped.*c · (<!-- -->)?Give a new one for the rest.*needs me: stopped/s)
})
