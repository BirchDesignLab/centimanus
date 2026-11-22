import assert from 'node:assert/strict'
import { test } from 'node:test'
import { costLines, tokenCount } from '../../web/src/words.ts'
import type { SessionCost } from '../src/cost.ts'

test('tokenCount is compact and quiet about small numbers', () => {
  assert.equal(tokenCount(0), '0 tokens')
  assert.equal(tokenCount(1), '1 token')
  assert.equal(tokenCount(999), '999 tokens')
  assert.equal(tokenCount(1_234), '1.2k tokens')
  assert.equal(tokenCount(12_345), '12k tokens')
  assert.equal(tokenCount(3_100_000), '3.1M tokens')
  assert.equal(tokenCount(48_000_000), '48M tokens')
  // Rounding never crosses into the next unit's digits.
  assert.equal(tokenCount(9_960), '10k tokens')
  assert.equal(tokenCount(999_950), '1.0M tokens')
})

const model = { replies: 2, input: 1_200, output: 300, cacheRead: 2_000_000, cacheWrite: 5_000 }
const cost = (over: Partial<SessionCost> = {}): SessionCost => ({
  main: { replies: 2, models: { 'model-a': model } },
  agents: { replies: 0, models: {} },
  total: { replies: 2, models: { 'model-a': model } },
  tokens: 2_006_500,
  dollars: null,
  pricedAsOf: null,
  ...over,
})

test('costLines lists tokens per model and says nothing of dollars when there are none', () => {
  const c = costLines(cost())
  assert.equal(c.total, '2.0M tokens')
  assert.equal(c.dollars, null)
  assert.deepEqual(c.parts.map((p) => p.label), ['Session', 'Subagents'])
  assert.equal(c.parts[0]?.tokens, '2.0M tokens')
  assert.equal(c.parts[1]?.tokens, '0 tokens')
  assert.deepEqual(c.models, [{ name: 'model-a', input: '1.2k', output: '300', cacheRead: '2.0M', cacheWrite: '5.0k' }])
})

test('costLines words dollars as list price with the date', () => {
  const c = costLines(cost({ dollars: 12.345, pricedAsOf: '2026-11-01' }))
  assert.equal(c.dollars, 'about $12.35 at list price, prices from 2026-11-01')
  assert.equal(costLines(cost({ dollars: 0.004, pricedAsOf: '2026-11-01' })).dollars, 'about $0.00 at list price, prices from 2026-11-01')
})
