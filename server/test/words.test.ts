import assert from 'node:assert/strict'
import { test } from 'node:test'
import { costLines, digestParts, digestSession, digestText, digestTotals, tokenCount, runFacts } from '../../web/src/words.ts'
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

const none = { failures: 0, stops: 0, turnsEnded: 0, started: 0, ended: 0 }

test('digest words: singular and plural, in the order that matters, zeros left out', () => {
  assert.equal(digestText(digestParts({ ...none, failures: 1, stops: 2, turnsEnded: 9 })), '1 error · 2 stops · 9 turns ended')
  assert.equal(digestText(digestParts({ ...none, failures: 2, stops: 1, turnsEnded: 1 })), '2 errors · 1 stop · 1 turn ended')
  assert.equal(digestText(digestParts({ ...none, turnsEnded: 3 })), '3 turns ended')
})

test('digest words: sessions started or ended are said only when alone', () => {
  assert.equal(digestText(digestParts({ ...none, started: 1, ended: 2 })), '1 session started · 2 sessions ended')
  assert.equal(digestText(digestParts({ ...none, started: 3 })), '3 sessions started')
  assert.equal(digestText(digestParts({ ...none, stops: 1, started: 3, ended: 1 })), '1 stop')
})

test('digest words: nothing for all zero', () => {
  assert.deepEqual(digestParts(none), [])
  assert.deepEqual(digestTotals({ ...none, projects: 0 }), [])
  assert.deepEqual(digestTotals({ ...none, projects: 2 }), [])
})

test('digest words: the strip ends with the projects, and errors are marked as such', () => {
  const parts = digestTotals({ ...none, failures: 1, stops: 2, turnsEnded: 9, projects: 3 })
  assert.equal(digestText(parts), '1 error · 2 stops · 9 turns ended · 3 projects')
  assert.equal(parts[0]?.kind, 'error')
  assert.equal(digestText(digestTotals({ ...none, started: 2, projects: 2 })), '2 sessions started · 2 projects')
  // One project is not worth saying: the line under it names it.
  assert.equal(digestText(digestTotals({ ...none, turnsEnded: 4, projects: 1 })), '4 turns ended')
})

test('digest words: a session says started and ended plainly', () => {
  const s = { id: 'a', title: 'T', failures: 0, stops: 0, turnsEnded: 0, started: true, ended: true }
  assert.equal(digestText(digestSession(s)), 'started · ended')
  assert.equal(digestText(digestSession({ ...s, failures: 1, turnsEnded: 2 })), '1 error · 2 turns ended')
})

test('a run as a line: its state, when, its agents and its tokens, and nothing for what is not known', () => {
  const r = { state: 'running', status: null, agents: 3, atWork: 2, tokens: 1_240_000 } as const
  assert.equal(runFacts(r, '14:02'), 'running, 2 at work · 14:02 · 3 agents · 1.2M tokens')
  assert.equal(runFacts({ ...r, state: 'ended', status: 'completed', agents: 1, atWork: 0, tokens: 0 }, ''), 'ended · 1 agent')
  assert.equal(runFacts({ ...r, state: 'ended', status: 'killed', atWork: 0 }, 'Nov 22, 14:02'), 'killed · Nov 22, 14:02 · 3 agents · 1.2M tokens')
  assert.equal(runFacts({ ...r, state: 'ended', status: 'failed', atWork: 0 }, '').split(' · ')[0], 'failed')
  assert.equal(runFacts({ ...r, state: 'unconfirmed', atWork: 0 }, '').split(' · ')[0], 'end not reported')
})
