// The page's words for the wire: the join of hands and rows, what each thing says, and what counts.
// Rules 17 to 19 of the inbox's wire work. Every name here is made up.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  answerCommand,
  asOf,
  claimGroups,
  countingAsks,
  foldHands,
  freshAsks,
  joinHands,
  leftOut,
  messageWords,
  messagesOf,
  orderMessages,
  pairKeyOf,
  quietWords,
  replyWords,
  restWords,
  rowIdOf,
  rowNote,
  stripWords,
  unsettled,
  waiting,
  wireRoute,
} from '../../web/src/wireWords.ts'
import type { Row, WireAnswer, WireAsk, WireClaim, WireHand, WireMessage, WireRefusal, WireReply, WireStanding } from '../src/types.ts'

const NOW = Date.UTC(2026, 11, 22, 12, 0)
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  title: `Title of ${id}`,
  project: 'harbor-site',
  branch: null,
  cwd: null,
  group: 'working',
  kind: null,
  headline: '',
  ask: null,
  tool: null,
  since: NOW - 5 * MIN,
  seen: false,
  snoozeUntil: 0,
  status: 'working',
  lastEventAt: NOW,
  lastEvent: '',
  turnStartedAt: NOW,
  subagents: 0,
  background: 0,
  ended: false,
  firstClass: true,
  link: null,
  tokens: null,
  engine: null,
  ...over,
})
const claim = (hand: string, handle: string, id: number, show: string, why: string | null = null): WireClaim => ({ hand, handle, id, thing: show, show, why, since: NOW - 30 * MIN, until: null })
const hand = (id: string, handle: string, claims: WireClaim[] = [], over: Partial<WireHand> = {}): WireHand => ({ hand: id, handle, vendor: id.split(':')[0] as WireHand['vendor'], project: 'harbor-site', worktree: null, doing: null, claims, ...over })
const to = (id: string, handle: string, state: WireStanding) => ({ hand: id, handle, state, reply: null })
const message = (id: number, from: [string, string], receivers: WireMessage['to'], over: Partial<WireMessage> = {}): WireMessage => ({
  id,
  at: NOW - 4 * MIN,
  from: { hand: from[0], handle: from[1] },
  said: receivers[0]?.handle ?? 'all',
  text: 'words',
  blocking: false,
  re: null,
  files: 0,
  to: receivers,
  ...over,
})
const ask = (id: number, asker: [string, string], over: Partial<WireAsk> = {}): WireAsk => ({ hand: asker[0], handle: asker[1], id, at: NOW - 4 * MIN, text: 'Drop it?', options: [], here: true, ...over })
const reply = (over: Partial<WireReply> = {}): WireReply => ({ hand: 'claude:a', handle: 'claude:aaaa', ask: 3, question: 'Drop it?', text: 'yes', at: NOW - 2 * MIN, heard: false, ...over })
type Known = Extract<WireAnswer, { known: true }>
const answer = (over: Partial<Known> = {}): Known => ({ known: true, used: true, at: NOW, hands: [], claims: [], refusals: [], asks: [], answered: [], messages: [], more: { messages: 0, refusals: 0, asks: 0, answered: 0 }, ...over })

const A: [string, string] = ['claude:a', 'claude:aaaa']
const B: [string, string] = ['codex:b', 'codex:bbbb']

// ---------- rule 17: the join ----------

test('rule 17: the id after its first colon is the row id, for claude and codex alone', () => {
  assert.equal(rowIdOf('claude:abc-123'), 'abc-123')
  assert.equal(rowIdOf('codex:0000:x'), '0000:x')
  assert.equal(rowIdOf('human:you'), null)
  assert.equal(rowIdOf('other:77'), null)
  assert.equal(rowIdOf('wire:wire'), null)
})

test('rule 17: a hand with a row has its title and state words; a hand without one is never guessed at', () => {
  const hands = [hand('claude:a', A[1]), hand('claude:nowhere', 'claude:5d21', [], { project: 'field-notes', worktree: 'nightly' })]
  const lines = joinHands(answer({ hands }), [row('a', { group: 'needs', kind: 'permission', status: 'waiting' })])
  const withRow = lines.find((l) => l.hand.hand === 'claude:a')
  const without = lines.find((l) => l.hand.hand === 'claude:nowhere')
  assert.equal(withRow?.row?.title, 'Title of a')
  assert.equal(withRow?.state, 'asks permission')
  assert.equal(without?.row, null)
  assert.equal(without?.state, 'no session row')
})

test('rule 17: working sessions with no hand are said once, engine runs aside', () => {
  const rows = [row('a'), row('t'), row('u', { group: 'runs' }), row('e', { engine: {} as Row['engine'] }), row('m', { group: 'move' })]
  const a = answer({ hands: [hand('claude:a', A[1])] })
  assert.equal(quietWords(a, rows), '2 working sessions have not used the wire')
  assert.equal(quietWords(a, [row('t')]), '1 working session has not used the wire')
  assert.equal(quietWords(a, [row('a')]), null)
})

test('rule 17: a row says what its hand holds and has not heard, only when there is something to say', () => {
  const held = [claim('claude:a', A[1], 1, 'web/checkout'), claim('claude:a', A[1], 2, 'gpu')]
  const a = answer({
    hands: [hand('claude:a', A[1], held), hand('codex:b', B[1])],
    claims: held,
    messages: [message(10, B, [to('claude:a', A[1], 'open')]), message(11, B, [to('claude:a', A[1], 'open')]), message(12, B, [to('claude:a', A[1], 'heard')])],
  })
  assert.deepEqual(rowNote(a, 'a', NOW), { waits: null, rest: 'Holds web/checkout, gpu · 2 not heard' })
  assert.equal(rowNote(a, 'b', NOW), null, 'nothing to say')
  assert.equal(rowNote(a, 'zzz', NOW), null, 'a row with no hand')
})

test('rule 17: a row waits on its blocking message until it is done or refused', () => {
  const of = (state: WireStanding, blocking = true) =>
    rowNote(answer({ hands: [hand('codex:b', B[1])], messages: [message(10, B, [to('claude:a', 'claude:9f2c', state)], { blocking })] }), 'b', NOW)
  for (const state of ['open', 'heard', 'answered', 'gone'] as const) assert.equal(of(state)?.waits, 'Waits for claude:9f2c, 4 min')
  assert.equal(of('done'), null)
  assert.equal(of('refused'), null)
  assert.equal(of('open', false), null, 'not blocking')
  const two = [to('claude:a', A[1], 'open'), to('claude:c', 'claude:cccc', 'open')]
  const many = answer({ hands: [hand('codex:b', B[1])], messages: [message(10, B, two, { blocking: true })] })
  assert.equal(rowNote(many, 'b', NOW)?.waits, 'Waits for 2 sessions, 4 min')
})

test('rule 17: a message not heard by a session that finished its turn says why, and is warm when it blocks', () => {
  const m = message(10, B, [to('claude:a', A[1], 'open')], { blocking: true })
  const why = 'not heard: that session finished its turn, and hears when it next calls the wire'
  for (const group of ['move', 'recent', 'quiet'] as const) {
    const said = messageWords(m, [row('a', { group, kind: 'turn_end', status: 'waiting' })])
    assert.equal(said.standing, why, group)
    assert.equal(said.warm, true)
  }
  assert.equal(messageWords(m, [row('a', { group: 'working' })]).standing, 'not heard')
  assert.equal(messageWords(m, [row('a', { group: 'working' })]).warm, false)
  assert.equal(messageWords(m, []).standing, 'not heard', 'no row: not guessed')
  const snoozed = row('a', { group: 'quiet', kind: 'permission', status: 'waiting' })
  assert.equal(messageWords(m, [snoozed]).standing, 'not heard', 'snoozed on a permission: its turn did not finish')
  assert.equal(messageWords({ ...m, blocking: false }, [row('a', { group: 'move' })]).warm, false)
})

test('rule 17: those that hold, wait, are waited for or are working come first', () => {
  const held = [claim('claude:holds', 'claude:hhhh', 1, 'gpu')]
  const a = answer({
    hands: [
      hand('claude:idle', 'claude:iiii'),
      hand('claude:working', 'claude:wwww'),
      hand('claude:holds', 'claude:hhhh', held),
      hand('claude:asks', 'claude:qqqq'),
      hand('claude:sends', 'claude:ssss'),
      hand('claude:wanted', 'claude:tttt'),
    ],
    claims: held,
    asks: [ask(1, ['claude:asks', 'claude:qqqq'])],
    messages: [message(10, ['claude:sends', 'claude:ssss'], [to('claude:wanted', 'claude:tttt', 'open')], { blocking: true })],
  })
  const lines = joinHands(a, [row('working'), row('idle', { group: 'recent' })])
  assert.deepEqual(
    lines.map((l) => l.hand.handle),
    ['claude:qqqq', 'claude:ssss', 'claude:tttt', 'claude:hhhh', 'claude:wwww', 'claude:iiii'],
  )
  assert.deepEqual(
    lines.map((l) => l.first),
    [true, true, true, true, true, false],
  )
})

test('rule 17: many hands that hold nothing fold into one line, a few are listed', () => {
  const idle = (n: number) => Array.from({ length: n }, (_, i) => hand(`claude:i${String(i).padStart(2, '0')}`, `claude:i${String(i).padStart(2, '0')}`))
  const few = foldHands(joinHands(answer({ hands: idle(5) }), []))
  assert.equal(few.shown.length, 5)
  assert.equal(few.rest.length, 0)
  const held = [claim('claude:h', 'claude:hhhh', 1, 'gpu')]
  const many = foldHands(joinHands(answer({ hands: [...idle(41), hand('claude:h', 'claude:hhhh', held)], claims: held }), []))
  assert.equal(many.shown.length, 1)
  assert.equal(many.rest.length, 41)
  assert.equal(restWords(many.rest.length, many.shown.length), '41 more here, holding nothing')
  assert.equal(restWords(6, 0), '6 here, holding nothing')
})

test("rule 17: a session's own unsettled messages: what it sent and still waits on, and what it has not heard or settled", () => {
  const list = [
    message(1, A, [to('codex:b', B[1], 'open')]),
    message(2, B, [to('claude:a', A[1], 'open')]),
    message(3, B, [to('claude:a', A[1], 'heard')], { blocking: true }),
    message(4, B, [to('claude:a', A[1], 'heard'), to('claude:c', 'claude:cccc', 'open')]),
    message(5, A, [to('codex:b', B[1], 'done')], { blocking: true }),
    message(6, B, [to('claude:a', A[1], 'done'), to('claude:c', 'claude:cccc', 'heard')], { blocking: true }),
  ]
  assert.deepEqual(
    messagesOf(answer({ messages: list }), 'a').map((m) => m.id),
    [3, 2, 1],
  )
})

// ---------- rule 18: the words ----------

test('rule 18: each standing in words', () => {
  const of = (state: WireStanding) => messageWords(message(1, B, [to('claude:a', A[1], state)]), []).standing
  assert.equal(of('open'), 'not heard')
  assert.equal(of('heard'), 'heard')
  assert.equal(of('answered'), 'answered')
  assert.equal(of('done'), 'done')
  assert.equal(of('refused'), 'refused')
  assert.equal(of('gone'), 'left before hearing it')
})

test('rule 18: one receiver is named; many are counted, as the sender wrote them', () => {
  assert.equal(messageWords(message(1, B, [to('claude:a', A[1], 'open')]), []).head, 'codex:bbbb to claude:aaaa')
  const twelve = Array.from({ length: 12 }, (_, i) => to(`claude:r${i}`, `claude:r${i}`, i < 9 ? 'heard' : 'open'))
  const all = message(2, B, twelve, { said: 'all' })
  assert.equal(messageWords(all, []).head, 'codex:bbbb to all')
  assert.equal(messageWords(all, []).standing, 'heard by 9 of 12')
  const why = messageWords(all, [row('r9', { group: 'move' })])
  assert.deepEqual(why.whys, ['claude:r9 not heard: that session finished its turn, and hears when it next calls the wire'])
})

test('rule 18: only your own command from a terminal is said to be you', () => {
  const you = message(1, ['human:you', 'human:you'], [to('claude:a', A[1], 'open')])
  assert.equal(messageWords(you, []).head, 'you to claude:aaaa')
  assert.equal(messageWords({ ...you, noTerminal: true }, []).head, 'a command with no terminal to claude:aaaa')
})

test('rule 18: unsettled first, blocking before the rest, then newest', () => {
  const list = [
    message(1, B, [to('claude:a', A[1], 'done')], { blocking: true }),
    message(2, B, [to('claude:a', A[1], 'open')]),
    message(3, B, [to('claude:a', A[1], 'heard')], { blocking: true }),
    message(4, B, [to('claude:a', A[1], 'heard')]),
    message(5, B, [to('claude:a', A[1], 'gone')]),
    message(6, B, [to('claude:a', A[1], 'answered')], { blocking: true }),
  ]
  assert.deepEqual(list.map(unsettled), [false, true, true, false, true, true])
  assert.deepEqual(
    orderMessages(list).map((m) => m.id),
    [6, 3, 5, 2, 4, 1],
  )
})

test('rule 18: the strip when the wire is unused, not known, empty and busy', () => {
  assert.equal(stripWords(null), null)
  assert.equal(stripWords(answer({ used: false })), null)
  assert.equal(stripWords({ known: false, reason: 'the wire did not answer in time' }), 'Not known: the wire did not answer in time')
  assert.equal(stripWords(answer()), 'nobody here')
  const held = [claim('claude:a', A[1], 1, 'gpu')]
  const messages = [message(1, B, [to('claude:a', A[1], 'open')]), message(2, B, [to('claude:a', A[1], 'heard')])]
  const busy = answer({ hands: [hand('claude:a', A[1], held), hand('codex:b', B[1])], claims: held, messages })
  assert.equal(stripWords(busy), '2 here · 1 claim · 1 not heard')
})

test('rule 18: an answer says as of once it is 90 seconds old by the server clock', () => {
  assert.equal(asOf(answer({ at: NOW - 89_000 }), NOW), null)
  assert.match(asOf(answer({ at: NOW - 91_000 }), NOW) ?? '', /^as of \d/)
  assert.equal(asOf(answer({ used: false, at: 0 }), NOW), null)
  assert.equal(asOf({ known: false, reason: 'x' }, NOW), null)
})

test('rule 18: an answered ask says whether it was heard, and whose answer it is not shown to be', () => {
  assert.match(replyWords(reply(), NOW), /^Answered \d.*, not heard yet$/)
  assert.match(replyWords(reply({ heard: true }), NOW), /^Answered \d.*, heard$/)
  assert.match(replyWords(reply({ noTerminal: true }), NOW), /^Answered from a command with no terminal .*, not heard yet$/)
})

test('rule 18: a refusal sits under the claim that caused it while that stands, the others after', () => {
  const held = [claim('claude:a', A[1], 7, 'web/checkout'), claim('claude:a', A[1], 8, 'gpu')]
  const turned = (thing: string, claimId: number | null): WireRefusal => ({ hand: B[0], handle: B[1], thing, show: thing, by: { hand: A[0], handle: A[1] }, at: NOW - 3 * MIN, times: 2, claim: claimId })
  const groups = claimGroups(answer({ claims: held, refusals: [turned('web/checkout', 7), turned('port:4000', null), turned('dist', 99)] }))
  assert.deepEqual(
    groups.claims.map((g) => [g.claim.show, g.turned.map((r) => r.show)]),
    [
      ['gpu', []],
      ['web/checkout', ['web/checkout']],
    ],
  )
  assert.deepEqual(
    groups.earlier.map((r) => r.show),
    ['port:4000', 'dist'],
  )
})

test('rule 18: what was left out for room is said', () => {
  assert.deepEqual(leftOut({ messages: 0, refusals: 0, asks: 0, answered: 0 }), [])
  assert.deepEqual(leftOut({ messages: 12, refusals: 1, asks: 0, answered: 0 }), ['12 more messages', '1 more refusal'])
})

test('the address: the wire sheet, an ask on it, and a pairing key', () => {
  assert.deepEqual(wireRoute('wire'), { ask: null })
  assert.deepEqual(wireRoute('wire/41'), { ask: 41 })
  assert.equal(wireRoute('checkout'), null)
  assert.equal(wireRoute(null), null)
  assert.equal(pairKeyOf('#/pair/abc_DEF-1'), 'abc_DEF-1')
  assert.equal(pairKeyOf('#/pair/'), '')
  assert.equal(pairKeyOf('#/wire'), null)
  assert.equal(answerCommand(412), 'npm run wire -- answer 412 "..."')
})

// ---------- rule 19: what counts ----------

test('rule 19: an open ask counts once, unless it is over a day old and its asker is gone', () => {
  const asks = [ask(1, A), ask(1, A), ask(2, A, { at: NOW - 2 * DAY }), ask(3, A, { at: NOW - 2 * DAY, here: false }), ask(4, A, { at: NOW - HOUR, here: false })]
  assert.deepEqual(
    countingAsks(answer({ asks }), NOW).map((a) => a.id),
    [1, 2, 4],
  )
  assert.deepEqual(countingAsks({ known: false, reason: 'x' }, NOW), [])
  assert.deepEqual(countingAsks(null, NOW), [])
})

test('rule 19: asks are in the count of what needs you and in the tab count', () => {
  const rows = [row('a', { group: 'needs', kind: 'permission' }), row('b', { group: 'needs', kind: 'plan', seen: true }), row('c', { group: 'move' })]
  const a = answer({ asks: [ask(1, A), ask(2, A)] })
  assert.deepEqual(waiting(rows, 2, a, NOW), { stops: 3, unseen: 4 })
  assert.deepEqual(waiting(rows, 2, null, NOW), { stops: 1, unseen: 2 })
})

test('rule 19: an ask already there when the page opened raises no alert, and each alerts once', () => {
  const asks = [ask(1, A, { at: NOW - MIN }), ask(2, A, { at: NOW + MIN })]
  const told = new Set<number>()
  assert.deepEqual(
    freshAsks(asks, NOW, told).map((a) => a.id),
    [2],
  )
  told.add(2)
  assert.deepEqual(freshAsks(asks, NOW, told), [])
})
