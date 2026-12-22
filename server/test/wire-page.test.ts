// The page's own modules and components, loaded through the interface's build tool and drawn as
// markup, with a stand-in for the browser's storage and address. No browser, no server, no network.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { after, before, test } from 'node:test'
import type { TestContext } from 'node:test'
import { run } from '../../wire/src/main.ts'
import type { WireAnswer } from '../src/types.ts'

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

const PAIRING = 'inbox.pairing'

// A browser of its own: what it keeps and the address it is at. The page's modules are loaded afresh.
async function browser(o: { kept?: string; hash?: string } = {}) {
  const storage = new Map<string, string>(o.kept === undefined ? [] : [[PAIRING, o.kept]])
  const replaced: string[] = []
  const stand = (name: string, value: unknown): void => void Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  stand('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) })
  stand('location', { hash: o.hash ?? '', pathname: '/', search: '' })
  stand('history', { replaceState: (_: unknown, __: string, url: string) => void replaced.push(url), pushState: () => {} })
  vite.moduleGraph.invalidateAll()
  const react = await load('react')
  const { renderToStaticMarkup } = await load('react-dom/server')
  const draw = async (file: string, name: string, props: object = {}): Promise<string> => renderToStaticMarkup(react.createElement((await vite.ssrLoadModule(file))[name], props))
  return { storage, replaced, draw, module: (file: string) => vite.ssrLoadModule(file) }
}

const EMPTY: WireAnswer = { known: true, used: true, at: 1, hands: [], claims: [], refusals: [], asks: [], answered: [], messages: [], more: { messages: 0, refusals: 0, asks: 0, answered: 0 } }
const sheet = (answer: WireAnswer | null) => ({ answer, rows: [], now: 1, serverNow: 1, ask: null, onBack: () => {}, onSent: () => {} })

// ---------- pairing is by pasting only ----------

test('a pairing address stores nothing and leaves a kept key as it was', async () => {
  const kept = 'k'.repeat(32)
  for (const [hash, before] of [['#/pair/x', kept], [`#/pair/${'e'.repeat(32)}`, kept], ['#/pair/x', undefined]] as const) {
    const b = await browser({ hash, ...(before === undefined ? {} : { kept: before }) })
    await b.draw('/src/App.tsx', 'App')
    assert.deepEqual([...b.storage].filter(([key]) => key === PAIRING), before === undefined ? [] : [[PAIRING, before]], hash)
    assert.deepEqual(b.replaced, [], 'and the address is not touched')
  }
})

test("the wire's sheet shows the pairing field while this browser is unpaired, with no ask open", async () => {
  const answers: (WireAnswer | null)[] = [EMPTY, { ...EMPTY, used: false } as WireAnswer, { known: false, reason: 'made up' }, null]
  for (const answer of answers) {
    const b = await browser()
    const drawn = await b.draw('/src/Wire.tsx', 'WireSheet', sheet(answer))
    assert.match(drawn, /aria-label="Pairing key"/, JSON.stringify(answer))
    assert.match(drawn, /npm run wire -- pair/)
  }
  const paired = await browser({ kept: 'k'.repeat(32) })
  assert.doesNotMatch(await paired.draw('/src/Wire.tsx', 'WireSheet', sheet(EMPTY)), /Pairing key/)
})

// ---------- what the page keeps as a key ----------

const KEY = 'Ab3-_'.repeat(6) + 'zZ'
const NOT_KEYS = ['', '   ', 'x', 'EVILKEY', KEY.slice(1), `${KEY}x`, `${KEY.slice(1)}!`, `${KEY.slice(0, 16)} ${KEY.slice(17)}`, `http://127.0.0.1:7717/#/pair/${KEY}`, 'k'.repeat(70_000)]

test('with an ask open the sheet offers one pairing field, and the ask points at it', async () => {
  const ask = { hand: 'claude:7a63', handle: 'claude:7a63', id: 41, at: 1, text: 'Drop the old table?', options: [], here: true }
  const b = await browser()
  const drawn = await b.draw('/src/Wire.tsx', 'WireSheet', sheet({ ...EMPTY, asks: [ask] } as WireAnswer))
  assert.equal(drawn.split('aria-label="Pairing key"').length - 1, 1, 'one field, not one a part')
  assert.match(drawn, /pair this browser above/)
})

test('the key pair prints has the shape the page takes', async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-wire-page-'))
  t.after(() => fs.rmSync(data, { recursive: true, force: true }))
  const input = new PassThrough()
  let said = ''
  const ran = run(['pair', '--data', data], { cwd: data, home: data, now: Date.now, env: {}, pid: 1, input, tty: { input: true, output: true }, out: (text) => void (said += text), err: () => {} })
  input.end('pair\n')
  assert.equal(await ran, 0)
  const key = /^  (\S+)$/m.exec(said)?.[1] as string
  const b = await browser()
  const { KEY_SHAPE, notAKey } = await b.module('/src/wireWords.ts')
  assert.match(key, KEY_SHAPE)
  assert.equal(notAKey(key), null)
  assert.equal(notAKey(`  ${key}\n`), null)
})

test('only something of the shape of a key is kept, and the page says when what was pasted is not one', async () => {
  for (const pasted of NOT_KEYS) {
    const b = await browser({ kept: KEY })
    const api = await b.module('/src/api.ts')
    const { notAKey } = await b.module('/src/wireWords.ts')
    assert.equal(api.pairWith(pasted), false, pasted.slice(0, 60))
    assert.equal(b.storage.get(PAIRING), KEY, 'the kept key is as it was')
    assert.match(notAKey(pasted), /not a pairing key/)
  }
  const b = await browser()
  const api = await b.module('/src/api.ts')
  assert.equal(api.pairWith(` ${KEY}\n`), true)
  assert.deepEqual([b.storage.get(PAIRING), api.isPaired()], [KEY, true])
})

// The server's answer to an answer, standing where it would be.
function answers(t: TestContext, body: object, status = 422): string[] {
  const sent: string[] = []
  const real = globalThis.fetch
  t.after(() => void (globalThis.fetch = real))
  globalThis.fetch = (async (_: unknown, o: { body: string }) => {
    sent.push(o.body)
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  return sent
}

test('a kept value that is not a key, an over-long one too, is never sent: it is forgotten and the field is offered', async (t) => {
  const sent = answers(t, { error: 'too large' }, 413)
  for (const kept of ['EVILKEY', 'k'.repeat(70_000)]) {
    const b = await browser({ kept })
    assert.match(await b.draw('/src/Wire.tsx', 'WireSheet', sheet(EMPTY)), /aria-label="Pairing key"/, 'the field is offered')
    const api = await b.module('/src/api.ts')
    assert.equal(api.isPaired(), false)
    assert.deepEqual(await api.answerAsk(1, 'yes'), { ok: false, error: 'this browser is not paired' })
    assert.deepEqual([sent, b.storage.has(PAIRING)], [[], false])
  }
})

test('a refusal that means the key is wrong forgets it and offers the field again; another keeps it', async (t) => {
  answers(t, { ok: false, error: 'that is not the key', key: true })
  const wrong = await browser({ kept: KEY })
  const api = await wrong.module('/src/api.ts')
  assert.deepEqual(await api.answerAsk(1, 'yes'), { ok: false, error: 'that is not the key' })
  assert.deepEqual([wrong.storage.has(PAIRING), api.isPaired()], [false, false])
  assert.match(await wrong.draw('/src/Wire.tsx', 'WireSheet', sheet(EMPTY)), /aria-label="Pairing key"/)
})

test('a refusal that does not mean the key is wrong keeps it', async (t) => {
  answers(t, { ok: false, error: 'ask 1 is already answered', key: false })
  const other = await browser({ kept: KEY })
  await (await other.module('/src/api.ts')).answerAsk(1, 'yes')
  assert.equal(other.storage.get(PAIRING), KEY)
})

// ---------- the tally ----------

test('while the wire is not known the tally does not say that nothing needs you', async () => {
  const inbox = { counts: { move: 0, working: 2 } }
  const b = await browser()
  const tally = (wire: WireAnswer | null) => b.draw('/src/App.tsx', 'Tally', { inbox, stops: 0, wire })
  for (const reason of ['the wire did not answer in time', 'not read yet']) {
    const drawn = await tally({ known: false, reason })
    assert.doesNotMatch(drawn, /Nothing needs you/)
    assert.match(drawn, /The wire could not be read\. 2 sessions are working\./)
  }
  for (const wire of [null, EMPTY]) assert.match(await tally(wire), /Nothing needs you\. 2 sessions are working\./)
  // What is counted is still said.
  assert.match(await b.draw('/src/App.tsx', 'Tally', { inbox, stops: 1, wire: { known: false, reason: 'x' } }), /<b>1<\/b> needs you/)
})
