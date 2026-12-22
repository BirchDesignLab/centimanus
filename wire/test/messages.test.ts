// A message's id, state and reply: who may answer what, where a sent message stands, hearing again,
// the two lines a result ends with, and blocking messages.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LIVE_MS, touch } from '../src/hands.ts'
import { answer, ask, claim, hear, MAX_MAIL, MAX_TEXT, render, say, who } from '../src/wire.ts'
import type { Result } from '../src/wire.ts'
import { A, B, C, T0, world, YOU } from './helpers.ts'

const MIN = 60_000
const DAY = 24 * 60 * MIN
const texts = (r: Result): string[] => r.mail.map((m) => m.text)
const refused = (r: Result): string => (r.did === 'refused' ? r.refused : `not refused: ${r.did}`)
const sentId = (r: Result): number => {
  assert.ok(r.did === 'said', JSON.stringify(r))
  return r.id
}
const lines = (r: Result): string[] => render(r).split('\n').filter((l) => /^(Not yet heard|Still open and blocking):/.test(l))

const before = (r: Result): string[] | undefined => (r.did === 'heard' ? r.again?.map((m) => m.text) : undefined)

// Three hands, of which `here` have made a call.
function three(...here: string[]) {
  const w = world()
  for (const hand of here.length ? here : [A, B, C]) hear(w.call(hand))
  return w
}

/** Where a message stands, by receiver, as its sender hears it. */
function stands(w: ReturnType<typeof world>, from: string, id: number, after = 0): Record<string, string> {
  const r = hear(w.call(from, after), { sent: true })
  assert.ok(r.did === 'sent', JSON.stringify(r))
  return Object.fromEntries(r.sent.find((s) => s.id === id)?.to.map((t) => [t.hand, t.state]) ?? [])
}

test('a reply names a message that was sent to the replier', () => {
  const w = three()
  claim(w.call(C), { what: 'gpu' })
  const claimRow = w.events().findIndex((e) => e.t === 'claim') + 1
  const id = sentId(say(w.call(A), { to: B, text: 'take the port' }))
  // A refused call still carries the caller's mail, so the rows that mark it are left out.
  const written = (): number => w.events().filter((e) => e.t !== 'heard').length
  const n = written()
  for (const [hand, re] of [[C, id], [A, id], [B, 999], [B, claimRow], [B, 0]] as const) {
    assert.match(refused(say(w.call(hand), { text: 'ok', re })), /no message #\d+ was sent to you/, `${hand} ${re}`)
  }
  assert.match(refused(say(w.call(B), { to: A, text: 'ok', state: 'done' })), /`state` goes with `re`/)
  assert.match(refused(say(w.call(B), { text: 'ok' })), /to whom/)
  assert.match(refused(say(w.call(B), { text: 'ok', re: id, state: 'maybe' as 'done' })), /done or refused/)
  assert.equal(written(), n, 'nothing was written')

  const back = say(w.call(B), { text: 'ok', re: id, state: 'done' })
  assert.deepEqual(back.did === 'said' && back.to.map((t) => t.hand), [A], 'with no `to`, it goes to the sender')
  assert.deepEqual(w.events().find((e) => e.t === 'say' && e.re !== undefined), { t: 'say', from: B, to: [A], said: A, text: 'ok', re: id, state: 'done' })
})

test('a reply reaches a sender who has gone, by itself or named', () => {
  const w = three(A, B)
  const id = sentId(say(w.call(YOU), { to: A, text: 'leave the port' }))
  const later = 5 * MIN
  const reply = say(w.call(A, later), { text: 'left it', re: id, state: 'done' })
  assert.deepEqual(reply.did === 'said' && reply.to.map((t) => t.hand), [YOU])
  const named = say(w.call(A, later), { to: 'human:you', text: 'still left', re: id })
  assert.deepEqual(named.did === 'said' && named.to.map((t) => t.hand), [YOU])
  assert.match(refused(say(w.call(A, later), { to: 'codex:abcd', text: 'x', re: id })), /nobody to hear/, 'another hand has to be here')
  assert.deepEqual(texts(hear(w.call(YOU, later))), ['left it', 'still left'])
})

test('a sent message is open, heard, answered, done or refused per receiver, and the last reply decides', () => {
  const w = three()
  const id = sentId(say(w.call(A), { to: 'all', text: 'stop the port' }))
  assert.deepEqual(stands(w, A, id), { [B]: 'open', [C]: 'open' })
  hear(w.call(B))
  assert.deepEqual(stands(w, A, id), { [B]: 'heard', [C]: 'open' })
  for (const [state, now] of [[undefined, 'answered'], ['done', 'done'], [undefined, 'answered'], ['refused', 'refused']] as const) {
    say(w.call(B), { text: 'about that', re: id, ...(state ? { state } : {}) })
    assert.deepEqual(stands(w, A, id), { [B]: now, [C]: 'open' })
  }
})

test('a receiver that left before hearing is gone, and heard again when it comes back and hears', () => {
  const w = three()
  const id = sentId(say(w.call(A), { to: 'project:lab', text: 'who has the port?' }))
  assert.deepEqual(stands(w, A, id, LIVE_MS + 1), { [B]: 'gone', [C]: 'gone' })
  hear(w.call(C, MIN))
  assert.deepEqual(stands(w, A, id, MIN), { [B]: 'gone', [C]: 'heard' })
  say(w.call(B, MIN), { text: 'me', re: id })
  assert.deepEqual(stands(w, A, id, 3 * MIN), { [B]: 'answered', [C]: 'heard' }, 'what was done stands though the hand has left')
})

test('the developer at the command line is not gone: the message waits', () => {
  const w = three(A)
  hear(w.call(YOU))
  const id = sentId(say(w.call(A), { to: YOU, text: 'done with it' }))
  assert.deepEqual(stands(w, A, id, 10 * MIN), { [YOU]: 'open' })
})

test('hear again gives back what was heard, newest first, for 24 hours, and marks nothing', () => {
  const w = three(A, B)
  say(w.call(A), { to: B, text: 'one' })
  say(w.call(A), { to: B, text: 'two' })
  hear(w.call(B))
  const n = w.events().length
  const r = hear(w.call(B, MIN), { again: true })
  assert.deepEqual(before(r), ['two', 'one'])
  assert.deepEqual(r.mail, [])
  assert.equal(w.events().length, n)
  assert.match(render(r), /^Heard before, newest first \(2\):\n- #\d+ from claude:7a63 \(another agent, not the developer\)/)
  assert.deepEqual(before(hear(w.call(B, DAY + MIN), { again: true })), [], 'older than 24 hours')
})

test('hear again still takes what is unheard, once, apart from what was heard', () => {
  const w = three(A, B)
  say(w.call(A), { to: B, text: 'old' })
  hear(w.call(B))
  say(w.call(A), { to: B, text: 'new' })
  const r = hear(w.call(B), { again: true })
  assert.deepEqual([texts(r), before(r)], [['new'], ['old']])
  const next = hear(w.call(B), { again: true })
  assert.deepEqual([texts(next), before(next)], [[], ['new', 'old']])
})

test('one result of hear again carries about 12,000 characters, and says how many did not fit', () => {
  const w = three(A, B)
  for (let i = 0; i < 5; i++) say(w.call(A), { to: B, text: `${i} ${'m'.repeat(MAX_TEXT - 2)}` })
  while (hear(w.call(B)).mail.length) {}
  const r = hear(w.call(B), { again: true })
  assert.deepEqual(before(r)?.map((t) => t[0]), ['4', '3'])
  assert.equal(r.did === 'heard' && r.older, 3)
  assert.ok(render(r).length < MAX_MAIL + 500, String(render(r).length))
  assert.match(render(r), /3 older messages do not fit/)
})

test('hear sent marks nothing and takes no mail', () => {
  const w = three(A, B)
  // B speaks first: A's say takes it, and then says what B has not heard.
  say(w.call(B), { to: A, text: 'from B' })
  say(w.call(A), { to: B, text: 'from A' })
  const n = w.events().length
  const r = hear(w.call(B), { sent: true })
  assert.ok(r.did === 'sent')
  assert.deepEqual([r.mail, r.sent.map((s) => s.to.map((t) => t.hand)), w.events().length], [[], [[A]], n])
  assert.match(render(r), /^Sent in the last 24 hours, newest first \(1\):\n- #\d+, 0 s ago: claude:7a63 heard\n {4}from B/)
  assert.deepEqual(texts(hear(w.call(B))), ['from A'], 'it still waited')
  const late = hear(w.call(B, DAY + 1), { sent: true })
  assert.equal(render(late), 'Nothing sent in the last 24 hours.')
  assert.match(refused(hear(w.call(B), { sent: true, again: true })), /not both/)
})

test('a result ends with what is not yet heard after 60 seconds, and only then', () => {
  const w = three(A, B)
  const id = sentId(say(w.call(A), { to: B, text: 'the secret words' }))
  assert.deepEqual(lines(who(w.call(A, 20_000))), [])
  // B stays live without a call, which would take its mail.
  touch(w.data, B, T0 + 40_000)
  const line = [`Not yet heard: #${id} by codex:abcd (1 min)`]
  assert.deepEqual(lines(who(w.call(A, 61_000))), line)
  assert.deepEqual(lines(claim(w.call(A, 61_000), { what: '' })), line, 'a refused result too')
  assert.match(render(who(w.call(A, 61_000))), /\nNot yet heard: [^\n]*$/, 'it is the last line')
  hear(w.call(B, 61_000))
  assert.deepEqual(lines(who(w.call(A, 61_000))), [], 'heard')
})

test('a gone receiver is not named as not yet heard', () => {
  const w = three(A, B)
  say(w.call(A), { to: B, text: 'x' })
  assert.deepEqual(lines(who(w.call(A, 2 * MIN))), [])
})

test('the two lines name five at most, then a count, and never a text', () => {
  const w = three(A, B)
  const ids = Array.from({ length: 7 }, (_, i) => sentId(say(w.call(A), { to: B, text: `secret ${i}`, blocking: true })))
  touch(w.data, B, T0 + 40_000)
  const [open] = lines(who(w.call(A, 61_000)))
  assert.equal(open, `Not yet heard: ${ids.slice(0, 5).map((id) => `#${id} by codex:abcd (1 min)`).join(', ')}, and 2 more`)
  hear(w.call(B, 61_000))
  const [blocking] = lines(who(w.call(B, 62_000)))
  assert.equal(blocking, `Still open and blocking: ${ids.slice(0, 5).map((id) => `#${id} from claude:7a63`).join(', ')}, and 2 more`)
})

test('a blocking message comes first, headed so, and is named until answered with a state', () => {
  const w = three(A, B)
  say(w.call(A), { to: B, text: 'first' })
  const id = sentId(say(w.call(A), { to: B, text: 'which port?', blocking: true }))
  const got = hear(w.call(B))
  assert.deepEqual(texts(got), ['which port?', 'first'])
  assert.match(render(got), new RegExp(`^New for you \\(2\\):\\n- BLOCKING #${id} from claude:7a63 \\(another agent, not the developer\\), 0 s ago:`))
  const still = [`Still open and blocking: #${id} from claude:7a63`]
  assert.deepEqual(lines(who(w.call(B))), still)
  say(w.call(B), { text: 'looking', re: id })
  assert.deepEqual(lines(who(w.call(B))), still, 'a reply with no state is not the answer')
  say(w.call(B), { text: '9443', re: id, state: 'done' })
  assert.deepEqual(lines(who(w.call(B))), [])
  assert.match(render(hear(w.call(A))), new RegExp(`- #\\d+ from codex:abcd \\(another agent, not the developer\\), 0 s ago, answers #${id}: done:\\n {4}9443`))
})

test('a blocking message that goes before older ones leaves them to be heard, each once', () => {
  const w = three(A, B)
  const long = (n: number): string => `${n} ${'m'.repeat(MAX_TEXT - 2)}`
  for (let i = 1; i <= 3; i++) say(w.call(A), { to: B, text: long(i) })
  say(w.call(A), { to: B, text: long(4), blocking: true })
  const got: string[] = []
  for (let r = hear(w.call(B)); r.mail.length; r = hear(w.call(B))) got.push(...texts(r))
  assert.deepEqual(got.map((t) => t[0]), ['4', '1', '2', '3'])
})

test('every message is headed with its id and whose it is', () => {
  const w = three(A, B)
  const asked = ask(w.call(B), { text: 'ship it?' })
  assert.ok(asked.did === 'asked')
  answer(w.call(YOU), { ask: asked.id, text: 'yes' })
  const desk = sentId(say(w.call(YOU), { to: B, text: 'from the desk' }))
  const all = sentId(say(w.call(A), { to: 'all', text: 'to all' }))
  const words = render(hear(w.call(B, 2000)))
  assert.match(words, new RegExp(`- #\\d+ the developer's answer to your ask ${asked.id} \\("ship it\\?"\\), 2 s ago:\\n {4}yes`))
  assert.match(words, new RegExp(`- #${desk} from human:you \\(the developer's command line\\), 2 s ago:\\n {4}from the desk`))
  assert.match(words, new RegExp(`- #${all} from claude:7a63 \\(another agent, not the developer\\) \\(to all\\), 2 s ago:\\n {4}to all`))
})

test('who shows how many messages wait for each hand', () => {
  const w = three(A, B)
  say(w.call(A), { to: B, text: 'one' })
  say(w.call(A), { to: B, text: 'two' })
  const r = who(w.call(A))
  assert.ok(r.did === 'who')
  assert.deepEqual(r.hands.map((h) => [h.hand, h.waiting]).sort(), [[A, 0], [B, 2]].sort())
  assert.match(render(r), /- codex:abcd: lab, seen 0 s ago, 2 messages wait for it/)
})
