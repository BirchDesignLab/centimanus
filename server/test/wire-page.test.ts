// The page's own modules and components, loaded through the interface's build tool and drawn as
// markup, with a stand-in for the browser's storage and address. No browser, no server, no network.

import assert from 'node:assert/strict'
import path from 'node:path'
import { after, before, test } from 'node:test'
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
