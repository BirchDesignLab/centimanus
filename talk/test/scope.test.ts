// Where a message goes: a yes is to one recipient, a thread belongs to where it was made, and a page that
// knows of another place than the one there is now sends nothing. All of it is made up.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { test } from 'node:test'
import type { About } from '../src/provider.ts'
import { createTalk } from '../src/talk.ts'
import { begun, folder, journal, knowing, puppet, reading, refusal, refused, say, scopeOf, SUBJECT, talkOn } from './helpers.ts'

const by = { model: 'm', effort: 'low', version: '1' }
type Puppet = ReturnType<typeof puppet>
/** The newest message of one, taken by a thread and answered whole. */
function whole(p: Puppet, id: string): void {
  const { ask, tell } = p.last()
  tell.thread(ask.thread ? 'resumed' : 'new', { id, createdAt: 5, tool: 1 }, by)
  tell.taken(ask.name)
  tell.event(1, say(`an answer to: ${ask.text}`))
  tell.ended({ how: 'done', last: 1 })
}
const fails = (p: Puppet): void => p.last().tell.ended({ how: 'failed', problem: 'no room', words: 'x' })
const FIELDS = { subject: SUBJECT, label: 'Tests on #12', base: 0 }

test('a yes is to one recipient: the text that was shown for one does not go to another', (t) => {
  const first = puppet('example'), a = puppet('claude'), b = puppet('codex'), talk = talkOn(folder(t), [first.provider, a.provider, b.provider]), c = begun(talk), r = reading(talk, c.where)
  c.send('what was said before')
  whole(first, 'source')
  const args = { ...c.where, ...FIELDS, text: 'beta', include: ['t1'] }
  const shown = talk.ask({ do: 'preview', provider: 'claude', ...args }), other = talk.ask({ do: 'preview', provider: 'codex', ...args }), lines = r.lines.length
  assert.equal(shown.shared, other.shared, 'the text is the same')
  assert.notEqual(shown.digest, other.digest, 'and the yes is not')
  assert.match(String(shown.digest), /^[0-9a-f]{64}$/)
  const no = refusal(() => talk.ask({ do: 'send', provider: 'codex', ...args, message: 'second', digest: shown.digest, unseen: shown.unseen }))
  assert.deepEqual([no?.code, no?.now], ['other text', other], 'it is told what would go to that one now')
  assert.deepEqual([r.lines.length, b.asks.length], [lines, 0])
  talk.ask({ do: 'send', provider: 'claude', ...args, message: 'second', digest: shown.digest, unseen: shown.unseen })
  assert.equal(a.asks.length, 1)
})

test('the same one at another place is another recipient, by where it says it is and by its own scope', (t) => {
  const places: Partial<About>[] = [{ at: 'Here' }, { at: 'There' }, { at: 'Here', scope: 'one' }, { at: 'Here', scope: 'two' }]
  const digests = new Set<unknown>()
  for (const from of places) for (const to of places) {
    const dir = folder(t), p = puppet('codex', from), one = talkOn(dir, p.provider), c = begun(one)
    // The first message of a conversation: nothing is unseen, and a digest that is given is held all the same.
    const ask = { ...c.where, ...FIELDS, provider: 'codex', text: 'go' }, { digest } = one.ask({ do: 'preview', ...ask })
    digests.add(digest)
    const q = puppet('codex', to), two = talkOn(dir, q.provider), size = fs.statSync(journal(dir, c.where.conversation)).size
    const no = refused(() => two.ask({ do: 'send', ...ask, message: 'm', digest }))
    assert.equal(no, from === to ? null : 'other text', JSON.stringify([from, to]))
    assert.equal(q.asks.length, from === to ? 1 : 0)
    if (from !== to) assert.equal(fs.statSync(journal(dir, c.where.conversation)).size, size, 'nothing is written')
  }
  assert.equal(digests.size, places.length)
})

test('one form for all of it: nothing that a place or a text says can pass for another', (t) => {
  const seen = new Set<unknown>(), all: [Partial<About>, string][] = [[{ at: 'A' }, 'B'], [{ at: 'A', scope: 'B' }, ''], [{ at: 'A"' }, 'B'], [{ at: 'A\n' }, 'B'], [{ at: 'A","B' }, 'B'], [{ at: '', scope: 'A' }, 'B']]
  for (const [over, text] of all) seen.add(talkOn(folder(t), puppet('codex', over).provider).ask({ do: 'preview', project: 'demo', provider: 'codex', ...FIELDS, text: `x${text}` }).digest)
  assert.equal(seen.size, all.length)
})

test('everybody has an opaque scope in the state: the same after a restart, another for another place, and the own one is not given out', (t) => {
  const own = 'a-folder-that-nobody-is-to-see', dir = folder(t), of = (over: Partial<About> = {}, id = 'codex') => scopeOf(talkOn(dir, puppet(id, over).provider), id)
  const all = [of(), of({ at: 'There' }), of({ scope: own }), of({ scope: 'other' }), of({}, 'other-one'), of({}, 'offline')]
  for (const s of all) assert.match(String(s), /^[0-9a-f]{32}$/)
  assert.equal(new Set(all).size, all.length)
  assert.deepEqual([of(), of({ scope: own })], [all[0], all[2]], 'the same after a restart')
  const talk = talkOn(dir, puppet('codex', { scope: own }).provider), said = JSON.stringify(talk.ask({ do: 'state' }))
  for (const hidden of [own, crypto.createHash('sha256').update(own).digest('hex').slice(0, 32)]) assert.ok(!said.includes(hidden))
})

test('a page that knows of another place is refused before anything is written, in all it can ask for', (t) => {
  const dir = folder(t), p = puppet('codex', { at: 'Here' }), one = talkOn(dir, p.provider), c = begun(one), old = scopeOf(one, 'codex')
  c.send('one', { message: 'mine', scope: old })
  fails(p)
  const q = puppet('codex', { at: 'There' }), talk = talkOn(dir, q.provider), now = scopeOf(talk, 'codex'), size = () => fs.statSync(journal(dir, c.where.conversation)).size, before = size()
  const base = { provider: 'codex', ...c.where, ...FIELDS }
  const asks = {
    start: { do: 'start', ...base }, preview: { do: 'preview', ...base, text: 'x' }, blank: { do: 'preview', ...base, text: '' }, send: { do: 'send', ...base, text: 'x', message: 'new' },
    retry: { do: 'retry', ...base, turn: 't1', attempt: 1 }, 'new thread': { do: 'new thread', ...base },
  }
  for (const [what, ask] of Object.entries(asks)) {
    const no = refusal(() => talk.ask({ ...ask, scope: old }))
    assert.equal(no?.code, 'other provider', what)
    assert.match(no.message, /go has changed.*Nothing was sent\.$/, what)
    for (const odd of ['', 'x', 7, null, [now], {}, `${String(now)} `, String(now).slice(1)]) assert.equal(refused(() => talk.ask({ ...ask, scope: odd })), 'bad request', `${what} ${JSON.stringify(odd)}`)
  }
  assert.deepEqual([size(), q.asks.length, fs.readdirSync(dir).length], [before, 0, 1], 'no line, no program and no conversation')
  assert.equal(talk.ask({ ...asks.preview, scope: now }).provider, 'codex')
  assert.deepEqual(talk.ask(knowing(talk, { ...asks.send, scope: now, include: [] })), { provider: 'codex', turn: 't2', attempt: 0 })
  assert.equal(typeof talk.ask({ ...asks.start, scope: now }).conversation, 'string')
})

test('what was sent is never called unsent: a message or a try that is there is answered, wherever messages go by now', (t) => {
  const dir = folder(t), a = puppet('codex', { at: 'Here' }), other = puppet('other-one'), live = (p: Puppet) => createTalk({ dir, providers: [p.provider, other.provider], live: ['codex'] })
  const one = live(a), scope = scopeOf(one, 'codex'), { conversation } = one.ask({ do: 'start', provider: 'codex', project: 'demo', ...FIELDS, scope }) as { conversation: string }, at = { project: 'demo', conversation, provider: 'codex' }
  const send = { do: 'send', ...at, ...FIELDS, text: 'x', message: 'mine' }, retry = { do: 'retry', ...at, turn: 't1', attempt: 1 }
  one.ask({ ...send, scope })
  fails(a)
  one.ask({ ...retry, scope })
  whole(a, 'th')
  const b = puppet('codex', { at: 'There' }), gone = createTalk({ dir, providers: [other.provider] }), file = journal(dir, conversation), size = fs.statSync(file).size
  // With the scope it went to, with the one of now, with one of a page of before, and where that one has left the list.
  for (const [talk, scopes] of [[live(b), [scope, scopeOf(live(b), 'codex'), undefined, 'f'.repeat(32)]], [gone, [scope, undefined]]] as const) for (const s of scopes) {
    assert.deepEqual(talk.ask({ ...send, scope: s }), { provider: 'codex', turn: 't1', attempt: 0, again: true })
    assert.deepEqual(talk.ask({ ...retry, scope: s }), { provider: 'codex', turn: 't1', attempt: 1, again: true })
    assert.equal(refused(() => talk.ask({ ...send, scope: s, text: 'y' })), 'bad request', 'all else has to be the same')
  }
  for (const ask of [send, retry]) {
    const no = refusal(() => live(b).ask({ ...ask, provider: 'other-one' }))
    assert.equal(no?.code, 'other provider')
    assert.match(no.message, /^This message went to Codex, and to nobody else\. For another it is a new message\.$/)
    assert.equal(refused(() => live(b).ask({ ...ask, scope: 'x' })), 'bad request')
  }
  // What is not there yet is held as before.
  assert.equal(refused(() => live(b).ask({ ...send, message: 'new', scope })), 'other provider')
  assert.equal(refused(() => live(b).ask({ ...retry, attempt: 2, scope })), 'other provider')
  assert.deepEqual([fs.statSync(file).size, b.asks.length, other.asks.length], [size, 0, 0], 'and nothing was sent')
  // Also when it is not the last one any more.
  one.ask({ ...send, scope, text: 'more', message: 'later' })
  assert.equal(one.ask({ ...retry, scope }).again, true)
  assert.equal(refused(() => one.ask({ ...retry, attempt: 2, scope })), 'over')
})

test('a message is tried again only where it was to go: elsewhere it is a new message', (t) => {
  const dir = folder(t), a = puppet('codex', { at: 'Here' }), other = puppet('other-one'), one = talkOn(dir, [a.provider, other.provider]), c = begun(one)
  c.send('for the other', { provider: 'other-one' })
  whole(other, 'theirs')
  c.send('two', { include: ['t1'] })
  fails(a)
  const retry = { do: 'retry', ...c.where, provider: 'codex', turn: 't2' }
  one.ask({ ...retry, attempt: 1 })
  fails(a)
  const b = puppet('codex', { at: 'There' }), two = talkOn(dir, [b.provider, other.provider]), size = fs.statSync(journal(dir, c.where.conversation)).size
  const no = refusal(() => two.ask({ ...retry, attempt: 2, scope: scopeOf(two, 'codex') }))
  assert.equal(no?.code, 'other provider')
  assert.match(no.message, /changed since this message.*Send it as a new message\. Nothing was sent\.$/)
  assert.deepEqual([fs.statSync(journal(dir, c.where.conversation)).size, b.asks.length], [size, 0], 'what was let go along for one place does not go to another')
  assert.equal(talkOn(dir, [a.provider, other.provider]).ask({ ...retry, attempt: 2 }).attempt, 2, 'and back there it can be')
})

test('a page of before says no scope: for one whose messages leave this machine it is asked to load again', (t) => {
  const dir = folder(t), p = puppet('codex'), talk = createTalk({ dir, providers: [p.provider], live: ['codex'] }), scope = scopeOf(talk, 'codex'), base = { provider: 'codex', project: 'demo', ...FIELDS }
  const old = (ask: object): void => {
    const no = refusal(() => talk.ask({ ...ask }))
    assert.equal(no?.code, 'other provider')
    assert.match(no.message, /Load the page again.*Nothing was sent\.$/)
  }
  old({ do: 'start', ...base })
  assert.deepEqual(fs.readdirSync(dir), [])
  const { conversation } = talk.ask({ do: 'start', ...base, scope }) as { conversation: string }, at = { ...base, conversation }
  old({ do: 'send', ...at, text: 'x', message: 'm' })
  assert.equal(p.asks.length, 0)
  talk.ask({ do: 'send', ...at, text: 'x', message: 'm', scope })
  fails(p)
  old({ do: 'retry', ...at, turn: 't1', attempt: 1 })
  assert.equal(p.asks.length, 1)
  talk.ask({ do: 'preview', ...at, text: 'x' })
  talk.ask({ do: 'retry', ...at, turn: 't1', attempt: 1, scope })
  fails(p)
  talk.ask({ do: 'new thread', ...at })
  // For anybody else it is as it was.
  const q = puppet('codex'), c = begun(talkOn(folder(t), q.provider))
  c.send('x')
  assert.equal(q.asks.length, 1)
})

for (const id of ['claude', 'codex']) test(`${id}: a thread belongs to where it was made, and is not gone on with elsewhere`, async (t) => {
  const dir = folder(t), a = puppet(id, { at: 'Account A' }), one = talkOn(dir, a.provider), c = begun(one)
  c.send('alpha')
  whole(a, 'made-at-a')
  await one.close()
  const b = puppet(id, { at: 'Account B' }), two = talkOn(dir, b.provider), args = { ...c.where, ...FIELDS, provider: id, text: 'beta', include: [] }
  const shown = two.ask({ do: 'preview', ...args })
  assert.deepEqual([shown.thread, shown.unseen, shown.account], ['new', ['t1'], undefined])
  assert.equal(refused(() => two.ask({ do: 'send', ...args, include: undefined, message: 'second' })), 'unseen turns')
  two.ask(knowing(two, { do: 'send', ...args, message: 'second' }))
  const { ask } = b.last()
  assert.deepEqual([ask.thread, ask.before, ask.unsure], [null, [], []], 'nothing of the other place is told')
  whole(b, 'made-at-b')
  // And there it is gone on with.
  two.ask(knowing(two, { do: 'send', ...args, message: 'third', text: 'gamma' }))
  assert.deepEqual([b.last().ask.thread?.id, b.last().ask.before], ['made-at-b', ['beta']])
  whole(b, 'made-at-b')
  await two.close()
  // Back at the first the newest thread counts, so it is new again.
  const again = puppet(id, { at: 'Account A' }), three = talkOn(dir, again.provider), back = three.ask({ do: 'preview', ...args })
  assert.deepEqual([back.thread, back.unseen], ['new', ['t1', 't2', 't3']])
  three.ask(knowing(three, { do: 'send', ...args, message: 'fourth' }))
  assert.deepEqual([again.last().ask.thread, again.last().ask.before], [null, []], 'nor is what the old thread there had taken for the new one')
})

test('a message of before that does not say where it was to go is not tried again by a model', (t) => {
  for (const id of ['codex', 'offline']) {
    const dir = folder(t), a = puppet(id), c = begun(talkOn(dir, a.provider)), file = journal(dir, c.where.conversation)
    c.send('alpha')
    fails(a)
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/,"scope":"[0-9a-f]{32}"/g, ''))
    const no = refusal(() => talkOn(dir, puppet(id).provider).ask({ do: 'retry', ...c.where, provider: id, turn: 't1', attempt: 1 }))
    assert.equal(no?.code, id === 'offline' ? undefined : 'other provider', id)
    if (no) assert.match(no.message, /was not kept with it\. Send it as a new message/)
  }
})

test('one that keeps no thread of its own has seen only what it was told at the same place', (t) => {
  const dir = folder(t), a = puppet('codex', { scope: 'a' }), c = begun(talkOn(dir, a.provider)), ask = { do: 'preview', ...c.where, provider: 'codex', text: '' }
  c.send('alpha')
  a.last().tell.event(1, say('x'))
  a.last().tell.ended({ how: 'done', last: 1 })
  const there = (scope: string) => { const { thread, unseen } = talkOn(dir, puppet('codex', { scope }).provider).ask(ask); return [thread, unseen] }
  assert.deepEqual([there('a'), there('b')], [['resumed', []], ['new', ['t1']]])
})

test('an adapter that goes on with it all the same is not believed', (t) => {
  const dir = folder(t), a = puppet('codex', { scope: 'a' }), c = begun(talkOn(dir, a.provider))
  c.send('alpha')
  whole(a, 'made-at-a')
  const b = puppet('codex', { scope: 'b' }), two = talkOn(dir, b.provider), r = reading(two, c.where), from = r.lines.length
  two.ask(knowing(two, { do: 'send', ...c.where, ...FIELDS, provider: 'codex', text: 'beta', include: [], message: 'x' }))
  b.last().tell.thread('resumed', { id: 'made-at-a', createdAt: 5, tool: 1 }, by)
  const end = r.lines.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off')
  assert.ok(!r.lines.slice(from).some((l) => l.kind === 'thread'))
})

test('the code of before the scopes goes on in a thread that has one: that is no damage, and the next message is in a new one', (t) => {
  const dir = folder(t), a = puppet('codex'), c = begun(talkOn(dir, a.provider)), file = journal(dir, c.where.conversation)
  c.send('one')
  a.last().tell.thread('new', { id: 'th', createdAt: 5, tool: 1 }, { ...by, account: 'c'.repeat(32) })
  a.last().tell.taken('one')
  a.last().tell.ended({ how: 'done', last: 0 })
  // As that code writes them: neither the message nor the thread says where it is, or whose.
  const base = fs.readFileSync(file, 'utf8'), n = base.trimEnd().split('\n').length, at = { turn: 't2', attempt: 0 }, head = { v: 1, ...c.where, ...at }
  const more = (thread: object) => [
    { kind: 'message', turn: 't2', message: 'mo', ...FIELDS, text: 'two', shared: 'two', model: 'codex-1' }, { kind: 'event', event: { ...head, seq: 0, type: 'open', subject: SUBJECT, base: 0 } },
    { kind: 'thread', ...at, how: 'resumed', thread: { id: 'th', createdAt: 5, tool: 1 }, ...by, ...thread }, { kind: 'taken', ...at, id: 'two' },
    { kind: 'event', event: { ...head, seq: 1, type: 'done' } }, { kind: 'ended', ...at, how: 'done' },
  ].map((l, i) => `${JSON.stringify({ line: n + 1 + i, at: 9, provider: 'codex', ...l })}\n`).join('')
  const there = (thread: object, over: object = { can: { propose: true, stop: true, resume: true, account: true } }) => {
    fs.writeFileSync(file, base + more(thread))
    return talkOn(dir, puppet('codex', over).provider)
  }
  const ask = { do: 'preview', ...c.where, provider: 'codex', text: '' }, scope = scopeOf(there({}), 'codex')
  const next = there({}).ask(ask)
  assert.deepEqual([next.thread, next.unseen, next.account], ['new', ['t1', 't2'], undefined])
  // Where only whose it is was not said, the person is asked.
  const known = there({ scope }).ask(ask)
  assert.deepEqual([known.thread, known.account], ['resumed', 'not known'])
  assert.equal(there({ scope, account: 'c'.repeat(32) }).ask(ask).account, undefined)
  // Another one that is said is damage.
  for (const thread of [{ scope: 'f'.repeat(32) }, { scope, account: 'd'.repeat(32) }, { scope: 7 }, { scope, account: 'somebody@example.com' }]) assert.equal(refused(() => there(thread).ask(ask)), 'damaged', JSON.stringify(thread))
})

test('a thread of before says no scope, and is not gone on with by a model; a script has none to say', (t) => {
  for (const [id, over, thread] of [['codex', {}, 'new'], ['codex', { scope: 'a' }, 'new'], ['offline', {}, 'resumed']] as const) {
    const dir = folder(t), a = puppet(id, over), c = begun(talkOn(dir, a.provider)), file = journal(dir, c.where.conversation)
    c.send('alpha')
    whole(a, 'th')
    const kept = fs.readFileSync(file, 'utf8')
    assert.equal(/"scope"/.test(kept), id !== 'offline')
    fs.writeFileSync(file, kept.replace(/,"scope":"[0-9a-f]{32}"/g, ''))
    assert.equal(talkOn(dir, puppet(id, over).provider).ask({ do: 'preview', ...c.where, provider: id, text: '' }).thread, thread)
  }
})
