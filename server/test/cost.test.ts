import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { createCost, sessionCost } from '../src/cost.ts'
import { dollarsFor, PRICES, PRICES_AS_OF } from '../src/prices.ts'
import type { PriceTable } from '../src/prices.ts'
import { createReads } from '../src/reads.ts'
import type { Reads } from '../src/reads.ts'
import { readUsage } from '../src/usage.ts'

const fixture = (name: string): string => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const MAIN = fixture('transcript-main.jsonl')
const AGENT = fixture('transcript-agent.jsonl')

let dir = ''
let transcript = ''
let q: Reads

beforeEach(() => {
  q = createReads({ recheckMs: 0 })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-cost-'))
  transcript = path.join(dir, 'abc.jsonl')
})
afterEach(() => {
  q.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

// Asks, lets the queue read what was asked for, and asks again until an ask finds nothing new to
// read: the main file and folders first, then the agent files the folders named.
async function pumped(p: string | null, prices: PriceTable = PRICES): Promise<ReturnType<typeof sessionCost>> {
  let c = sessionCost(p, prices, q)
  while (!q.idle()) {
    await q.drain()
    c = sessionCost(p, prices, q)
  }
  return c
}

const addAgent = (name: string, text: string): void => {
  const sub = path.join(dir, 'abc', 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(sub, name), text)
}

test('main and subagent transcripts add up', async () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  addAgent('agent-2.jsonl', AGENT)
  addAgent('notes.txt', 'not a transcript')
  // Still being read: nothing yet, and then the figure.
  assert.equal(sessionCost(transcript, PRICES, q), null)
  const c = await pumped(transcript)
  assert.ok(c)
  assert.equal(c.main.replies, 30)
  assert.equal(c.agents.replies, 24)
  assert.equal(c.total.replies, 54)
  assert.equal(c.agents.models['claude-sonnet-5-5']?.output, 6597 * 2)
  assert.equal(c.total.models['claude-mythos-5-2']?.cacheRead, 3044289)
  assert.equal(c.tokens, 60 + 19591 + 3044289 + 77218 + 2 * (24 + 6597 + 821984 + 52243))
  assert.equal(c.dollars, null)
  assert.equal(c.pricedAsOf, null)
})

// A workflow's agents write one folder deeper, one folder per run.
test("a workflow's agents are counted too", async () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  for (const run of ['wf_one', 'wf_two']) {
    const folder = path.join(dir, 'abc', 'subagents', 'workflows', run)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'agent-9.jsonl'), AGENT)
    fs.writeFileSync(path.join(folder, 'journal.jsonl'), AGENT)
  }
  const c = await pumped(transcript)
  assert.equal(c?.agents.replies, 36)
  assert.equal(c?.total.replies, 66)
})

test('a figure once known is held while a new subagent file is read', async () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  const cost = createCost(PRICES, q)
  const held = async (): Promise<ReturnType<typeof cost>> => {
    let c = cost(transcript)
    while (!q.idle()) {
      await q.drain()
      c = cost(transcript)
    }
    return c
  }
  // Nothing to hold before a first figure.
  assert.equal(cost(transcript), null)
  const first = await held()
  assert.equal(first?.agents.replies, 12)
  // A second agent's file appears. The folder is listed again; the new file is not read yet.
  addAgent('agent-2.jsonl', AGENT)
  q.recheck()
  await q.drain()
  assert.equal(sessionCost(transcript, PRICES, q), null)
  assert.deepEqual(cost(transcript), first)
  // And then the figure with it.
  assert.equal((await held())?.agents.replies, 24)
  // A transcript found gone is nothing known, not the old figure.
  fs.rmSync(transcript)
  q.recheck()
  assert.equal(await held(), null)
})

test('a session with no subagents folder is fine', async () => {
  fs.writeFileSync(transcript, MAIN)
  const c = await pumped(transcript)
  assert.equal(c?.agents.replies, 0)
  assert.deepEqual(c?.total, readUsage(MAIN))
})

test('no path, a missing file or an unreadable one is null', async () => {
  assert.equal(await pumped(null), null)
  assert.equal(await pumped(path.join(dir, 'nope.jsonl')), null)
  fs.mkdirSync(transcript)
  assert.equal(await pumped(transcript), null)
})

test('a subagent file that cannot be read is skipped', async () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  fs.mkdirSync(path.join(dir, 'abc', 'subagents', 'agent-2.jsonl'))
  assert.equal((await pumped(transcript))?.agents.replies, 12)
})

// Task 2, rule 2: an unchanged file is not opened again; a grown one is read from its old end and
// folds to the totals of a fresh read of the whole file.
test('an unchanged file is not read again, and a grown file is read from its old end', async () => {
  fs.writeFileSync(transcript, MAIN)
  await pumped(transcript)
  await pumped(transcript)
  assert.equal(q.reads(), 1)
  q.recheck()
  await q.drain()
  assert.equal(q.reads(), 1)
  const bytes = q.bytes()
  const more = '\n{"type":"user"}\n' + JSON.stringify({ type: 'assistant', message: { id: 'grown-1', model: 'claude-mythos-5-2', usage: { output_tokens: 1000 } } }) + '\n'
  fs.appendFileSync(transcript, more)
  q.recheck()
  const again = await pumped(transcript)
  assert.equal(q.reads(), 2)
  assert.equal(q.bytes() - bytes, Buffer.byteLength(more))
  assert.deepEqual(again?.main, readUsage(MAIN + more))
  assert.equal(again?.main.replies, 31)
  assert.equal(again?.main.models['claude-mythos-5-2']?.output, 19591 + 1000)
  await pumped(transcript)
  assert.equal(q.reads(), 2)
})

test('dollars appear only when every model has a price', async () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  const mythos = { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 3 }
  const sonnet = { input: 10, output: 20, cacheRead: 5, cacheWrite: 30 }
  assert.equal((await pumped(transcript, { 'claude-mythos': mythos }))?.dollars, null)
  const c = await pumped(transcript, { 'claude-mythos': mythos, 'claude-sonnet': sonnet })
  const per = (u: typeof mythos, n: number[]): number => (u.input * n[0]! + u.output * n[1]! + u.cacheRead * n[2]! + u.cacheWrite * n[3]!) / 1e6
  const want = per(mythos, [60, 19591, 3044289, 77218]) + per(sonnet, [24, 6597, 821984, 52243])
  assert.ok(c?.dollars !== null && c?.dollars !== undefined)
  assert.ok(Math.abs(c.dollars - want) < 1e-9)
})

test('the shipped price table is empty', () => {
  assert.deepEqual(PRICES, {})
  assert.equal(PRICES_AS_OF, null)
})

test('the longest matching prefix prices a model', () => {
  const usage = readUsage(AGENT)
  const table: PriceTable = {
    'claude-': { input: 100, output: 100, cacheRead: 100, cacheWrite: 100 },
    'claude-sonnet': { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
  assert.equal(dollarsFor(usage, table), 24 / 1e6)
  assert.equal(dollarsFor(usage, {}), null)
})
