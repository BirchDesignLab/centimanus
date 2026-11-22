import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { clearCostCache, costReads, sessionCost } from '../src/cost.ts'
import { dollarsFor, PRICES, PRICES_AS_OF } from '../src/prices.ts'
import type { PriceTable } from '../src/prices.ts'
import { readUsage } from '../src/usage.ts'

const fixture = (name: string): string => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const MAIN = fixture('transcript-main.jsonl')
const AGENT = fixture('transcript-agent.jsonl')

let dir = ''
let transcript = ''

beforeEach(() => {
  clearCostCache()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-cost-'))
  transcript = path.join(dir, 'abc.jsonl')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const addAgent = (name: string, text: string): void => {
  const sub = path.join(dir, 'abc', 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(sub, name), text)
}

test('main and subagent transcripts add up', () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  addAgent('agent-2.jsonl', AGENT)
  addAgent('notes.txt', 'not a transcript')
  const c = sessionCost(transcript)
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
test("a workflow's agents are counted too", () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  for (const run of ['wf_one', 'wf_two']) {
    const folder = path.join(dir, 'abc', 'subagents', 'workflows', run)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'agent-9.jsonl'), AGENT)
    fs.writeFileSync(path.join(folder, 'journal.jsonl'), AGENT)
  }
  const c = sessionCost(transcript)
  assert.equal(c?.agents.replies, 36)
  assert.equal(c?.total.replies, 66)
})

test('a session with no subagents folder is fine', () => {
  fs.writeFileSync(transcript, MAIN)
  const c = sessionCost(transcript)
  assert.equal(c?.agents.replies, 0)
  assert.deepEqual(c?.total, readUsage(MAIN))
})

test('no path, a missing file or an unreadable one is null', () => {
  assert.equal(sessionCost(null), null)
  assert.equal(sessionCost(path.join(dir, 'nope.jsonl')), null)
  fs.mkdirSync(transcript)
  assert.equal(sessionCost(transcript), null)
})

test('a subagent file that cannot be read is skipped', () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  fs.mkdirSync(path.join(dir, 'abc', 'subagents', 'agent-2.jsonl'))
  assert.equal(sessionCost(transcript)?.agents.replies, 12)
})

test('an unchanged file is read once, a grown file again', () => {
  fs.writeFileSync(transcript, MAIN)
  sessionCost(transcript)
  sessionCost(transcript)
  assert.equal(costReads(), 1)
  fs.appendFileSync(transcript, '\n{"type":"user"}\n')
  const again = sessionCost(transcript)
  assert.equal(costReads(), 2)
  assert.equal(again?.main.replies, 30)
  sessionCost(transcript)
  assert.equal(costReads(), 2)
})

test('dollars appear only when every model has a price', () => {
  fs.writeFileSync(transcript, MAIN)
  addAgent('agent-1.jsonl', AGENT)
  const mythos = { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 3 }
  const sonnet = { input: 10, output: 20, cacheRead: 5, cacheWrite: 30 }
  assert.equal(sessionCost(transcript, { 'claude-mythos': mythos })?.dollars, null)
  const c = sessionCost(transcript, { 'claude-mythos': mythos, 'claude-sonnet': sonnet })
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
