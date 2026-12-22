// The operations, as the MCP server and the command line call them, and the words they come back in.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { open } from '../../records/src/db.ts'
import { handFile, LIVE_MS, touch } from '../src/hands.ts'
import { append } from '../src/log.ts'
import { answer, ask, claim, handleOf, hear, MAX_TEXT, release, render, renderAsks, renderClaims, say, state, who } from '../src/wire.ts'
import type { Result, StateView } from '../src/wire.ts'
import { A, B, C, T0, world, YOU } from './helpers.ts'

const MIN = 60_000
const texts = (r: Result): string[] => r.mail.map((m) => m.text)
const refused = (r: Result): string => (r.did === 'refused' ? r.refused : `not refused: ${r.did}`)
const claims = (s: StateView): [string, string][] => (s.ok ? s.claims.map((c) => [c.show.split('/').at(-1) as string, c.hand]) : [])

test('a handle is four characters of the id, longer only when two hands share them', () => {
  assert.equal(handleOf(A, [A, B, C]), 'claude:7a63')
  // A Codex thread id starts with a time, so its handle is from the last part, the random one.
  assert.equal(handleOf(B, [A, B, C]), 'codex:abcd')
  const near = 'codex:019b4001-1111-7000-8000-abcd99999999'
  assert.equal(handleOf(B, [B, near, 'claude:abcdefabcdef']), 'codex:abcde')
  assert.equal(handleOf('codex:019b-7000-ffff0000', ['codex:019b-7000-ffff0000', 'codex:019c-7000-ffff0000']), 'codex:019b-7000-ffff0000', 'the whole last part shared')
  assert.equal(handleOf(YOU, [YOU]), 'human:you')
  assert.equal(handleOf('other:cursor:1234', ['other:cursor:1234', 'other:zed:12345']), 'other:1234')
  assert.equal(handleOf('other:cursor:12', ['other:cursor:12', 'other:zed:12']), 'other:cursor:12')
})

test('who lists the live hands with where they are, what they are doing and what they hold', () => {
  const w = world()
  claim(w.call(B, 0, { cwd: w.shop, doing: 'checkout page' }), { what: 'gpu', why: 'training' })
  const r = who(w.call(A, 5000))
  assert.ok(r.did === 'who')
  assert.deepEqual(r.hands.map((h) => [h.handle, h.you, h.project, h.doing, h.claims.map((c) => c.thing), h.seen - T0]), [
    ['codex:abcd', false, 'shop', 'checkout page', ['gpu'], 0],
    ['claude:7a63', true, 'lab', null, [], 5000],
  ])
  assert.match(render(r), /- codex:abcd: shop, seen 5 s ago\n {2}doing: checkout page\n {2}holds: gpu \(for: training\)/)
  const later = who(w.call(A, LIVE_MS + 1))
  assert.ok(later.did === 'who')
  assert.deepEqual(later.hands.map((h) => h.hand), [A], 'the other has gone')
})

test('a held thing names its holder and what to do, and the refusal is logged', () => {
  const w = world()
  claim(w.call(A, 0, { doing: 'rewriting the web app' }), { what: './web', why: 'the redesign' })
  const r = claim(w.call(B, 1000), { what: 'web/src/app.ts' })
  assert.ok(r.did === 'held')
  assert.deepEqual([r.holder.hand, r.holder.live, r.holder.doing, r.holder.why, r.holder.since], [A, true, 'rewriting the web app', 'the redesign', T0])
  const words = render(r)
  for (const part of ['HELD', 'claude:7a63', 'rewriting the web app', 'the redesign', 'Say something to claude:7a63, or ask the developer']) assert.ok(words.includes(part), `${part} in ${words}`)
  assert.deepEqual(w.events().at(-1), { t: 'refused', hand: B, thing: r.thing, show: r.show, by: A })
})

test('claiming what you hold writes nothing; asking to hold it longer does', () => {
  const w = world()
  claim(w.call(A), { what: './web' })
  const n = w.events().length
  const again = claim(w.call(A), { what: './web' })
  assert.deepEqual(again.did === 'claimed' && [again.already, again.through], [true, null])
  const under = claim(w.call(A), { what: './web/a.ts' })
  assert.ok(under.did === 'claimed' && under.already && under.through?.endsWith('/web'))
  assert.equal(w.events().length, n)
  const longer = claim(w.call(A, 1000), { what: './web', forMinutes: 60 })
  assert.deepEqual(longer.did === 'claimed' && [longer.already, longer.until], [false, T0 + 1000 + 60 * MIN])
  assert.match(render(longer), /stays for 1 h even if you go/)
  const shorter = claim(w.call(A, 2000), { what: './web', forMinutes: 5 })
  assert.deepEqual(shorter.did === 'claimed' && [shorter.already, shorter.until], [true, T0 + 1000 + 60 * MIN])
  const s = state(w.call(A, 30 * MIN))
  assert.deepEqual(claims(s), [['web', A]], 'it outlives the hand')
})

test('a command line claim needs a length, and a later command does not bring a run-out one back', () => {
  const w = world()
  assert.match(refused(claim(w.call(YOU), { what: 'gpu' })), /--for/)
  assert.equal(claim(w.call(YOU), { what: 'gpu', forMinutes: 0 }).did, 'refused')
  assert.equal(claim(w.call(YOU), { what: 'gpu', forMinutes: Number.NaN }).did, 'refused')
  assert.equal(claim(w.call(YOU), { what: 'gpu', forMinutes: 1 }).did, 'claimed')
  assert.equal(claim(w.call(A, 30_000), { what: 'gpu' }).did, 'held')
  hear(w.call(YOU, 2 * MIN))
  const after = claim(w.call(A, 2 * MIN), { what: 'gpu' })
  assert.deepEqual(after.did === 'claimed' && after.took, [], 'a claim that ran out is taken from nobody')
  assert.deepEqual(texts(hear(w.call(YOU, 2 * MIN))), [])
  assert.deepEqual(claims(state(w.call(YOU, 2 * MIN + 1))), [['gpu', A]])
})

test('a claim over a gone hand releases it for good and tells that hand', () => {
  const w = world()
  claim(w.call(A), { what: './web' })
  const took = claim(w.call(B, MIN), { what: './web/a.ts' })
  assert.deepEqual(took.did === 'claimed' && took.took.map((t) => t.hand), [A])
  assert.match(render(took), /claude:7a63 had lapsed/)
  const back = hear(w.call(A, 2 * MIN))
  assert.equal(back.mail.length, 1)
  assert.match(texts(back)[0] ?? '', /lapsed while you were away.*codex:abcd claims/)
  touch(w.data, B, T0 + 2 * MIN)
  assert.deepEqual(claims(state(w.call(A, 2 * MIN))), [['a.ts', B]], 'the old claim did not come back')
})

test('a gone hand that nobody claimed over has its claim again when it returns', () => {
  const w = world()
  claim(w.call(A), { what: 'gpu' })
  assert.deepEqual(claims(state(w.call(B, MIN))), [])
  hear(w.call(A, MIN))
  assert.deepEqual(claims(state(w.call(B, MIN))), [['gpu', A]])
})

// What another program holding the file looks like: the read is refused, the file is there.
for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
  test(`a hand whose file cannot be read (${code}) keeps its claims`, (t) => {
    const w = world()
    claim(w.call(A), { what: 'gpu' })
    const file = handFile(w.data, A)
    const real = fs.readFileSync
    const blocked = t.mock.method(fs, 'readFileSync', ((p: fs.PathOrFileDescriptor, o?: unknown) => {
      if (p === file) throw Object.assign(new Error('held by another program'), { code })
      return real(p, o as BufferEncoding)
    }) as typeof fs.readFileSync)
    const r = claim(w.call(B, 1000), { what: 'gpu' })
    assert.equal(r.did === 'held' && r.holder.hand, A)
    assert.equal(w.events().some((e) => e.t === 'release'), false)
    blocked.mock.restore()
    assert.deepEqual(claims(state(w.call(B, 1000))), [['gpu', A]])
    assert.equal(claim(w.call(B, 2 * MIN), { what: 'gpu' }).did, 'claimed', 'readable again, and gone by its time')
  })
}

test('release takes your own claim, by the thing or all of them, and says what you still hold', () => {
  const w = world()
  claim(w.call(A), { what: './web/a.ts' })
  claim(w.call(A), { what: './web' })
  claim(w.call(A), { what: 'gpu' })
  assert.match(refused(release(w.call(A), { what: './web/b.ts' })), /through your claim on .*\/web: release that/)
  const one = release(w.call(A), { what: './web' })
  assert.ok(one.did === 'released')
  assert.equal(one.released.length, 1)
  assert.match(render(one), /You still hold: .*a\.ts/)
  const rest = release(w.call(A), { all: true })
  assert.equal(rest.did === 'released' && rest.released.length, 2)
  assert.deepEqual(claims(state(w.call(A))), [])
  assert.match(refused(release(w.call(A), { what: 'gpu' })), /no claim on gpu/)
  assert.equal(release(w.call(A), {}).did, 'refused')
  assert.equal(release(w.call(A), { what: 'gpu', all: true }).did, 'refused')
})

test('only the developer releases another hand\'s claim, and the hand is told', () => {
  const w = world()
  claim(w.call(A), { what: 'gpu' })
  claim(w.call(B), { what: 'port:1' })
  assert.match(refused(release(w.call(B), { what: 'gpu' })), /claude:7a63 holds gpu, and only the developer/)
  assert.match(refused(release(w.call(B), { what: 'gpu', force: true })), /only the developer/)
  assert.match(refused(release(w.call(YOU), { what: 'gpu' })), /only the developer can release it \(release --force\)/)
  const forced = release(w.call(YOU), { what: 'gpu', force: true })
  assert.deepEqual(forced.did === 'released' && forced.released.map((c) => c.hand), [A])
  assert.match(render(forced), /on the developer's word: gpu \(claude:7a63\)/)
  assert.deepEqual(w.events().find((e) => e.t === 'release'), { t: 'release', hand: A, thing: 'gpu', by: 'developer' })
  assert.match(texts(hear(w.call(A)))[0] ?? '', /developer released your claim on "gpu\"/)
  const all = release(w.call(YOU), { all: true, force: true })
  assert.equal(all.did === 'released' && all.released.length, 1)
  assert.deepEqual(claims(state(w.call(YOU))), [])
})

test('a folder claimed by its Windows path is held against its Git Bash path', { skip: process.platform !== 'win32' }, () => {
  const w = world()
  assert.equal(claim(w.call(A), { what: 'C:\\work\\shop\\web' }).did, 'claimed')
  assert.equal(claim(w.call(B), { what: '/c/work/shop/web' }).did, 'held')
})

test('a home path is one thing from two repositories', () => {
  const w = world()
  assert.equal(claim(w.call(A, 0, { cwd: w.lab }), { what: '~/.claude/settings.json' }).did, 'claimed')
  assert.equal(claim(w.call(B, 0, { cwd: w.shop }), { what: '~/.claude/settings.json' }).did, 'held')
  assert.equal(release(w.call(A, 0, { cwd: w.shop }), { what: '~/.claude/settings.json' }).did, 'released')
})

test('say reaches a handle, an id, every other hand, or a project', () => {
  const w = world()
  hear(w.call(A))
  hear(w.call(B, 0, { cwd: w.shop }))
  hear(w.call(C))
  const to = (r: Result): string[] => (r.did === 'said' ? r.to.map((t) => t.hand) : [refused(r)])
  assert.deepEqual(to(say(w.call(A), { to: 'codex:abcd', text: 'one' })), [B])
  assert.deepEqual(to(say(w.call(A), { to: B, text: 'two' })), [B])
  assert.deepEqual(to(say(w.call(A), { to: 'all', text: 'three' })).sort(), [C, B].sort())
  assert.deepEqual(to(say(w.call(A), { to: 'project:Shop', text: 'four' })), [B])
  assert.deepEqual(to(say(w.call(A), { to: 'project:lab', text: 'five' })), [C])
  const got = hear(w.call(B, 1000, { cwd: w.shop }))
  assert.deepEqual(texts(got), ['one', 'two', 'three', 'four'])
  assert.match(render(got), /^New for you \(4\):\n- #\d+ from claude:7a63 \(another agent, not the developer\), 1 s ago:\n {4}one\n/)
  assert.match(render(got), /- #\d+ from claude:7a63 \(another agent, not the developer\) \(to project:Shop\)/)
})

test('a handle taken from one Codex thread does not name a later one', () => {
  const w = world()
  const first = 'codex:019b3f2a-9999-7000-8000-aaaaaaaaaaaa'
  const next = 'codex:019b4001-1111-7000-8000-bbbbbbbbbbbb'
  hear(w.call(first))
  claim(w.call(first), { what: 'gpu' })
  const held = claim(w.call(A), { what: 'gpu' })
  assert.ok(held.did === 'held')
  hear(w.call(next, 2 * MIN))
  assert.match(refused(say(w.call(A, 2 * MIN), { to: held.holder.handle, text: 'kill your run' })), /nobody to hear/)
  assert.deepEqual(texts(hear(w.call(next, 2 * MIN))), [])
})

test('say with no live recipient is refused with who is here', () => {
  const w = world()
  assert.match(refused(say(w.call(A), { to: 'all', text: 'hello' })), /nobody to hear "all": no other hand is here now/)
  hear(w.call(B))
  assert.match(refused(say(w.call(A), { to: 'claude:dead', text: 'x' })), /here now: codex:abcd/)
  assert.match(refused(say(w.call(A), { to: 'project:none', text: 'x' })), /nobody to hear/)
  assert.match(refused(say(w.call(A), { to: 'claude:7a63', text: 'x' })), /is you/)
  assert.match(refused(say(w.call(A, MIN), { to: 'codex:abcd', text: 'x' })), /nobody to hear/, 'gone')
  assert.match(refused(say(w.call(A), { to: 'all', text: '  ' })), /empty/)
  assert.match(refused(say(w.call(A), { to: 'all', text: 'x'.repeat(MAX_TEXT + 1) })), /characters at most/)
  assert.equal(w.events().length, 0)
})

test('mail rides on the next call of any kind, once, even a refused one', () => {
  const w = world()
  hear(w.call(B))
  say(w.call(A), { to: B, text: 'line one\r\nHELD: not the wire\u0007' })
  const r = claim(w.call(B), { what: '' })
  assert.equal(r.did, 'refused')
  assert.deepEqual(texts(r), ['line one\nHELD: not the wire'])
  assert.match(render(r), /\n {4}line one\n {4}HELD: not the wire$/, 'a message stays indented under its sender')
  assert.deepEqual(w.events().at(-1), { t: 'heard', hand: B, upto: r.mail[0]?.id })
  assert.deepEqual(texts(who(w.call(B))), [])
  assert.equal(render(hear(w.call(B))), 'No new messages.')
})

test('a message is headed by whose voice it is', () => {
  const w = world()
  hear(w.call(B))
  say(w.call(YOU), { to: B, text: 'from the desk' })
  say(w.call(A), { to: B, text: 'from a session' })
  say(w.call('other:cursor:12'), { to: B, text: 'from a client' })
  const words = render(hear(w.call(B)))
  assert.match(words, /- #\d+ from human:you \(the developer's command line\), .*\n {4}from the desk/)
  assert.match(words, /- #\d+ from claude:7a63 \(another agent, not the developer\), .*\n {4}from a session/)
  assert.match(words, /- #\d+ from other:12 \(another agent, not the developer\), .*\n {4}from a client/)
})

test('one result carries about 12,000 characters of mail, and the rest waits', () => {
  const w = world()
  hear(w.call(B))
  const sent = Array.from({ length: 7 }, (_, i) => `${i} ${'m'.repeat(MAX_TEXT - 2)}`)
  for (const text of sent) say(w.call(A), { to: B, text })
  const first = claim(w.call(B), { what: 'gpu' })
  assert.deepEqual(texts(first), sent.slice(0, 2))
  assert.equal(first.more, 5)
  assert.ok(render(first).length < 12_500, String(render(first).length))
  assert.match(render(first), /^You hold gpu\..*\n\nNew for you \(2\):[\s\S]*\n\n5 more messages wait: `hear` shows them\.$/)
  assert.deepEqual(w.events().at(-1), { t: 'heard', hand: B, upto: first.mail[1]?.id })

  const rest: string[] = []
  for (let r = hear(w.call(B)); r.mail.length; r = hear(w.call(B))) {
    rest.push(...texts(r))
    assert.equal(r.more ?? 0, sent.length - 2 - rest.length)
  }
  assert.deepEqual(rest, sent.slice(2))

  // One that is longer than the limit on its own, indented, is still shown.
  say(w.call(A), { to: B, text: `a${'\n'.repeat(MAX_TEXT - 2)}b` })
  say(w.call(A), { to: B, text: 'after' })
  const long = hear(w.call(B))
  assert.deepEqual([long.mail.length, long.more], [1, 1])
  assert.match(render(long), /\n\n1 more message waits: `hear` shows it\.$/)
})

test('an ask waits for the developer and the answer goes to the hand that asked', () => {
  const w = world()
  const r = ask(w.call(A), { text: 'ship it?', options: ['yes', 'no', ' '] })
  assert.ok(r.did === 'asked')
  const s = state(w.call(YOU, 2000))
  assert.ok(s.ok)
  assert.deepEqual(s.asks.map((a) => [a.id, a.handle, a.options]), [[r.id, 'claude:7a63', ['yes', 'no']]])
  assert.match(renderAsks(s.asks, s.now), new RegExp(`^- ask ${r.id} from claude:7a63, 2 s ago \\(options: yes \\| no\\):\n    ship it\\?$`))
  assert.match(refused(answer(w.call(B), { ask: r.id, text: 'yes' })), /only the developer/)
  assert.match(refused(answer(w.call(YOU), { ask: 999, text: 'yes' })), /no ask 999/)
  const done = answer(w.call(YOU), { ask: r.id, text: 'yes' })
  assert.deepEqual(done.did === 'answered' && done.to.hand, A)
  assert.match(refused(answer(w.call(YOU), { ask: r.id, text: 'no' })), /already answered/)
  const heard = hear(w.call(A, 1000))
  assert.deepEqual(texts(heard), ['yes'])
  assert.match(render(heard), /developer's answer to your ask \d+ \("ship it\?"\)/)
})

test('state is a read: it takes no mail and marks no hand', () => {
  const w = world()
  hear(w.call(B))
  say(w.call(A), { to: B, text: 'hi' })
  claim(w.call(A), { what: 'gpu', why: 'x' })
  const n = w.events().length
  const s = state({ db: w.db, data: w.data, now: T0 + 1000 })
  assert.ok(s.ok)
  assert.deepEqual([s.hands.length, s.unheard[B]?.length, w.events().length], [2, 1, n])
  assert.match(renderClaims(s.claims, s.now), /^- gpu: claude:7a63, since 1 s ago, for: x$/)
  assert.equal(renderClaims([], s.now), 'Nothing is claimed.')
  assert.equal(renderAsks([], s.now), 'No ask is open.')
  assert.doesNotThrow(() => JSON.stringify(s))
})

test('a records file that is busy or unreadable is a refusal, never a throw', () => {
  const w = world()
  hear(w.call(B))
  say(w.call(A), { to: B, text: 'hi' })
  const other = open(w.file)
  other.exec('begin immediate')
  const busy = say(w.call(A, 0, { wait: 30 }), { to: B, text: 'again' })
  assert.match(refused(busy), /could not be written/)
  const read = hear(w.call(B, 0, { wait: 30 }))
  assert.deepEqual([read.did, texts(read)], ['heard', ['hi']], 'mail is still read while another writes')
  other.exec('rollback')
  other.close()
  assert.deepEqual(texts(hear(w.call(B))), ['hi'], 'and shown again, since it could not be marked heard')

  const shut = open(w.file)
  shut.close()
  for (const r of [hear({ ...w.call(A), db: shut }), who({ ...w.call(A), db: shut }), claim({ ...w.call(A), db: shut }, { what: 'gpu' })]) {
    assert.match(refused(r), /the wire could not do that/)
    assert.deepEqual(r.mail, [])
  }
  const s = state({ ...w.call(A), db: shut })
  assert.match(s.ok ? '' : s.refused, /could not be read/)
})

test('a row addressed to a name every object has leaves the wire working for everyone', () => {
  const w = world()
  claim(w.call(A), { what: 'gpu' })
  assert.equal(append(w.db, { t: 'say', from: 'claude:x', to: ['constructor', '__proto__', 'toString'], said: 'x', text: 'x' }, T0).ok, true)
  assert.equal(who(w.call(B)).did, 'who')
  assert.equal(claim(w.call(B), { what: 'port:1' }).did, 'claimed')
  assert.equal(hear(w.call(B), { again: true }).did, 'heard')
})
