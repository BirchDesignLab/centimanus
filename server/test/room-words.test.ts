import assert from 'node:assert/strict'
import { test } from 'node:test'
import { figureOf, figuresAge, needs, pingText, signInText, summary, typed, vendorWord, windowText } from '../../web/src/roomWords.ts'
import type { RoomReport, VendorRoom } from '../src/types.ts'

const fig = (value: number, source: 'default' | 'limits.json' | 'seat map' = 'default') => ({ value, source })
const vendor = (name: string, over: Partial<VendorRoom> = {}): VendorRoom => ({
  name,
  signIn: { state: 'signed in', step: null },
  windows: { fiveHour: { usedPercent: 10, resetsAt: null }, weekly: { usedPercent: 20, resetsAt: null } },
  figuresAt: null,
  ageMinutes: null,
  source: null,
  conversations: null,
  limits: { fiveHour: fig(90), weekly: fig(80, 'limits.json') },
  reserves: { fiveHour: fig(3), weekly: fig(1, 'seat map') },
  pingAfterMin: null,
  callsOut: 0,
  mayStart: { ok: true, refusal: null },
  ...over,
})
const report = (claude: VendorRoom, codex: VendorRoom): RoomReport => ({ at: 0, vendors: { claude, codex }, problems: [], dataFolder: { dir: 'd', why: 'CENTIMANUS_DATA' }, limitsFile: { path: 'f', exists: false } })

test('typed: only a whole number inside the setting\'s range may be sent', () => {
  assert.equal(typed('95', 1), 95)
  assert.equal(typed(' 7 ', 1), 7)
  assert.equal(typed('0', 0), 0)
  assert.equal(typed('0', 1), null, 'a limit cannot be 0')
  assert.equal(typed('101', 0), null)
  assert.equal(typed('1.5', 0), null)
  assert.equal(typed('-3', 0), null)
  assert.equal(typed('', 0), null)
  assert.equal(typed('9e1', 0), null)
})

test('figureOf reads each of the four settings with its source', () => {
  const v = vendor('Claude')
  assert.deepEqual(figureOf(v, 'five-hour'), fig(90))
  assert.deepEqual(figureOf(v, 'weekly'), fig(80, 'limits.json'))
  assert.deepEqual(figureOf(v, 'reserve'), fig(3))
  assert.deepEqual(figureOf(v, 'weekly-reserve'), fig(1, 'seat map'))
})

test('a window says its figure, and when it resets only while that is ahead', () => {
  assert.equal(windowText(null, null, 0), 'not known')
  assert.equal(windowText(34, null, 0), '34 percent')
  assert.equal(windowText(34, 1000, 5000), '34 percent')
  assert.match(windowText(34, 9_000_000, 5000), /^34 percent, resets /)
})

test('a five-hour window that the figures do not have is said to be none, not unknown, where they name the weekly one alone', () => {
  assert.equal(windowText(null, null, 0, true), 'no five-hour window')
  assert.equal(windowText(null, null, 0, false), 'not known')
  assert.equal(windowText(34, null, 0, true), '34 percent')
})

test('figures age: minutes, then hours, nothing when none are known', () => {
  assert.equal(figuresAge(vendor('x')), null)
  assert.equal(figuresAge(vendor('x', { ageMinutes: 0 })), 'figures from just now')
  assert.equal(figuresAge(vendor('x', { ageMinutes: 45 })), 'figures 45 min old')
  assert.equal(figuresAge(vendor('x', { ageMinutes: 180 })), 'figures 3 hours old')
})

test('figuresAge says where the figures came from, and what figures from the last call cannot see', () => {
  assert.equal(figuresAge(vendor('Codex', { ageMinutes: 0, source: 'live' })), 'read live from the account just now')
  assert.equal(figuresAge(vendor('Codex', { ageMinutes: 3, source: 'live' })), 'read live from the account 3 min ago')
  assert.equal(
    figuresAge(vendor('Claude', { ageMinutes: 384, source: 'last call' })),
    'from the last Claude call, 6 hours old: a reset or use outside the engine since then is not seen',
  )
  assert.equal(figuresAge(vendor('Claude', { ageMinutes: null, source: 'last call' })), null)
})

test('pingText says when a launch pings Claude first, and where the setting came from', () => {
  assert.equal(pingText(vendor('Codex')), null)
  assert.equal(pingText(vendor('Claude', { pingAfterMin: fig(60) })), 'A launch with a Claude seat pings Haiku first when these figures are over 60 min old (the default).')
  assert.equal(pingText(vendor('Claude', { pingAfterMin: fig(30, 'limits.json') })), 'A launch with a Claude seat pings Haiku first when these figures are over 30 min old (set here).')
  assert.equal(pingText(vendor('Claude', { pingAfterMin: fig(0, 'limits.json') })), 'No ping before a launch: these figures are as new as the last Claude call (set here).')
})

test('the closed heading says each vendor in a word, and counts the sign-ins that need the developer', () => {
  const out = vendor('Claude', { signIn: { state: 'signed out', step: 'run claude auth login in a terminal' }, mayStart: { ok: false, refusal: 'x' } })
  const held = vendor('Codex', { mayStart: { ok: false, refusal: 'over' } })
  assert.equal(vendorWord(out), 'signed out')
  assert.equal(vendorWord(held), 'held')
  assert.equal(vendorWord(vendor('x')), 'ready')
  const ofUser = vendor('Claude', { signIn: { state: 'signed in with user token', step: null } })
  assert.equal(vendorWord(ofUser), 'ready')
  assert.equal(needs(report(ofUser, held)), 0)
  assert.deepEqual([ofUser, vendor('x'), out].map(signInText), ['Signed in with the token set for your user', 'Signed in', 'Signed out'])
  assert.equal(vendorWord(vendor('x', { signIn: { state: 'timed out', step: 's' } })), 'sign-in not known')
  assert.equal(summary(report(out, held)), 'Claude: signed out · Codex: held')
  assert.equal(needs(report(out, held)), 1)
  assert.equal(needs(report(vendor('Claude'), vendor('Codex'))), 0)
})
