// Which model a tier is, what the kit's ask comes to, and what a rule that names a tier sends (#124).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tierOf } from '../src/kit.ts'
import { CLAUDE_FALLBACK, CLAUDE_TIERS, CODEX_TIERS, PING_MODEL, TIERS, isTier } from '../src/seats/tiers.ts'
import type { TierModels } from '../src/seats/tiers.ts'
import { VENDORS, VENDOR_NAMES } from '../src/seats/vendors.ts'

// ---------- the table ----------
test('each vendor fills all four tiers, with the models ruled on 12-31', () => {
  assert.deepEqual([...TIERS], ['probe', 'small', 'build', 'top'])
  const models = (v: 'claude' | 'codex') => TIERS.map((t) => VENDORS[v].tiers[t].model)
  assert.deepEqual(models('claude'), ['haiku', 'haiku', 'sonnet', 'opus'])
  assert.deepEqual(models('codex'), ['gpt-6-luna', 'gpt-6-luna', 'gpt-6.3-astra', 'gpt-6.3-astra'])
  assert.deepEqual(TIERS.map((t) => VENDORS.codex.tiers[t].effort), ['low', 'low', undefined, 'high'])
  assert.deepEqual(TIERS.map((t) => VENDORS.claude.tiers[t].effort), [undefined, undefined, undefined, undefined])
  for (const v of VENDOR_NAMES) assert.deepEqual(Object.keys(VENDORS[v].tiers), [...TIERS], v)
  // @ts-expect-error a vendor that leaves a tier out is no row
  const three: TierModels = { probe: { model: 'm' }, small: { model: 'm' }, build: { model: 'm' } }
  assert.equal(Object.keys(three).length, 3)
  for (const no of ['role', 'huge', '', 'toString', undefined, null, 1]) assert.equal(isTier(no), false, String(no))
})

test('what the engine names by itself is read from the table: the ping, the fallback, the brief, the build seat', () => {
  assert.equal(PING_MODEL, CLAUDE_TIERS.probe.model)
  assert.deepEqual(CLAUDE_FALLBACK, { seat: 'claude', model: CLAUDE_TIERS.top.model, effort: 'high' })
  assert.equal(VENDORS.claude.models.build.model, CLAUDE_TIERS.build.model)
  assert.equal(VENDORS.claude.models.brief.model, CLAUDE_TIERS.build.model)
  assert.equal(VENDORS.codex.models.brief.model, CODEX_TIERS.build.model)
})

// ---------- the kit's ask ----------
test("the kit's model and effort come to a tier in one place, and what is not known is build", () => {
  const is = (tier: string, asks: Array<Parameters<typeof tierOf>[0]>): void => {
    for (const a of asks) assert.equal(tierOf(a), tier, JSON.stringify(a))
  }
  is('probe', [{ model: 'haiku' }, { model: 'haiku', effort: 'high' }, { model: 'claude-haiku-4-5' }])
  is('small', [{ model: 'sonnet', effort: 'low' }, { model: 'claude-sonnet-5', effort: 'low' }])
  is('build', [{ model: 'sonnet' }, { model: 'sonnet', effort: 'medium' }, { model: 'sonnet', effort: 'high' }])
  is('top', [{ model: 'opus' }, { model: 'opus', effort: 'low' }, { model: 'claude-opus-5' }])
  // Never cheaper because nobody knew it.
  is('build', [{}, { effort: 'low' }, { model: '' }, { model: 'another', effort: 'low' }, { model: 'mini' }])
})

test('a kit that speaks tiers is taken at its word, over the model beside it; a tier nobody has counts for nothing', () => {
  for (const tier of TIERS) assert.equal(tierOf({ tier, model: 'opus', effort: 'low' }), tier)
  assert.equal(tierOf({ tier: 'huge' }), 'build')
  assert.equal(tierOf({ tier: 'role', model: 'opus' }), 'top')
})
