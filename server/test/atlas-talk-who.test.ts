// Who answers, on the page's side: all of it from the server's list, so that one more there needs nothing
// here; whom a message goes to when there are several; and what is said to a person before a message goes
// to one that has not seen all of the conversation.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { decodeSending } from '../../web/src/atlas/talk/kept.ts'
import type { Session } from '../../web/src/atlas/talk/session.ts'
import { handedBack, idle, resends, talking } from '../../web/src/atlas/talk/sight.ts'
import { nameOf, one, readListed, strangers, whoFor, whoIs } from '../../web/src/atlas/talk/who.ts'
import { comesAs, goesAlong } from '../../web/src/atlas/talk/words.ts'
import { FIRST, known, SECOND, settle, state, SUBJECT, world } from './atlas-talk-help.ts'

const NAME = 'Tests on #12'
/** One that no file of the page has heard of. */
const third = { id: 'third-one', name: 'Third', kind: 'model' as const, at: 'Elsewhere', model: 'third-3', goes: 'It goes to Third, elsewhere.', can: { stop: true, resume: true } }
type World = ReturnType<typeof world>
const several = async (t: TestContext, ...all: Parameters<World['net']['restart']>) => {
  const w = world(t)
  w.net.restart(...all)
  return { w, s: await w.visit() }
}
/** A message in the open conversation that this page did not send. */
const elsewhere = async (w: World, s: Session, provider: string, message: string) => {
  w.net.talk.ask({ do: 'send', project: 'demo', conversation: s.now().current, provider, message, subject: SUBJECT, label: NAME, base: 0, text: FIRST, include: [] })
  w.give()
  await settle()
}
const sends = (w: World) => w.net.posts.filter((p) => p.do === 'send')

test('one the page has never heard of is shown, asked and gone on with by what the list says of it', async (t) => {
  const { w, s } = await several(t, third), { list } = s.now()
  assert.deepEqual(s.now().who, { provider: 'third-one', ready: true, why: '' })
  assert.deepEqual([nameOf(list, 'third-one'), whoIs(list, 'third-one', null)], ['Third', 'Third'])
  assert.equal(whoIs(list, 'third-one', { how: 'resumed', model: 'm' }), 'Third, the same thread, resumed')
  s.type(FIRST)
  await s.preview(SUBJECT, NAME)
  const { preview } = s.now()
  assert.ok(preview?.state === 'said' && one(list, preview.to)?.goes === third.goes)
  void s.check()
  assert.equal(w.net.looks[0]!.of, 'third-one')
  await s.send(SUBJECT, NAME)
  await settle()
  w.asks[0]!.tell.event(1, { type: 'say', text: 'only words' })
  w.asks[0]!.tell.ended({ how: 'done', last: 1 })
  await settle()
  assert.deepEqual(s.now().heard.turns.map((x) => [x.provider, x.answers[0]!.text]), [['third-one', 'only words']])
  await w.say(s, SECOND)
  assert.equal(w.asks.length, 2)
})

test('no file of the thread has the name of one who answers in its code', () => {
  const dir = path.join(import.meta.dirname, '..', '..', 'web', 'src', 'atlas', 'talk')
  const files = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f))
  assert.ok(files.length > 8)
  for (const f of files) {
    const code = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    assert.doesNotMatch(code, /codex|offline|openai|claude|anthropic/i, f)
  }
})

test('a conversation goes on with who had its last message, whoever is first by now', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  w.net.restart(third, 'codex')
  await w.pass()
  assert.deepEqual([s.now().list?.first, s.now().who?.provider, s.now().shut, idle(s.now())], ['third-one', 'codex', null, false])
  await w.say(s, SECOND)
  assert.equal(sends(w).at(-1)!.provider, 'codex')
  w.give()
  s.fresh()
  assert.equal(s.now().who?.provider, 'third-one', 'a new one starts with the first')
  await w.say(s, FIRST)
  assert.deepEqual(w.net.posts.slice(-2).map((p) => [p.do, p.provider]), [['start', 'third-one'], ['send', 'third-one']])
})

test('a message to one that has not seen all of it goes on the second press, once the person was told', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await elsewhere(w, s, 'third-one', 'e1')
  assert.equal(s.now().who?.provider, 'third-one')
  const asks = w.asks.length
  await w.say(s, SECOND)
  assert.deepEqual([w.asks.length, s.now().draft, s.now().sending, s.now().shut, s.now().notice?.way], [asks, SECOND, null, null, null], 'nothing was sent, and the words are back')
  assert.match(s.now().notice!.says, /Third .*1 earlier message.*Nothing was sent.*Send/)
  assert.ok(!Object.hasOwn(sends(w).at(-1)!, 'include'))
  await s.send(SUBJECT, NAME)
  await settle()
  assert.deepEqual([w.asks.length, sends(w).at(-1)!.include], [asks + 1, []])
  assert.match(s.now().heard.turns.at(-1)!.shared, /not included/)
  // They know of that turn now. The next message says so in its text, and nobody has to press twice for it.
  w.give()
  await settle()
  await w.say(s, 'And more')
  assert.deepEqual([w.asks.length, s.now().draft, s.now().notice], [asks + 2, '', null])
  assert.match(s.now().heard.turns.at(-1)!.shared, /not included here: 1/)
})

test('what was told of one is not taken for another, nor after more was said', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await elsewhere(w, s, 'third-one', 'e1')
  await w.say(s, SECOND)
  assert.match(s.now().notice!.says, /1 earlier message/)
  await elsewhere(w, s, 'codex', 'e2')
  const asks = w.asks.length
  await s.send(SUBJECT, NAME)
  await settle()
  assert.equal(w.asks.length, asks)
  assert.match(s.now().notice!.says, /Codex .*1 earlier message/)
})

test('with one who answers, a message after one that failed or after a new thread takes one press, as it did', async (t) => {
  const { w, s } = await several(t, 'codex')
  await w.say(s, FIRST)
  w.asks[0]!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
  await settle()
  await w.say(s, 'Something else')
  assert.deepEqual([w.asks.length, s.now().draft, s.now().notice], [2, '', null])
  assert.match(w.asks[1]!.ask.shared, /not included here: 1/, 'and it is told')
  w.give()
  await s.rethread()
  await w.say(s, SECOND)
  assert.equal(w.asks.length, 3)
  assert.match(w.asks[2]!.ask.shared, /not included here: 2/)
})

test('one that cannot go on with a thread has seen nothing of its own either, and that is said', async (t) => {
  const { w, s } = await several(t, { ...third, can: { propose: true } })
  await w.say(s, FIRST)
  w.give()
  await w.say(s, SECOND)
  assert.equal(w.asks.length, 1)
  assert.match(s.now().notice!.says, /1 earlier message/)
})

test('a try again and a new thread name whose they are', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await elsewhere(w, s, 'third-one', 'e1')
  w.net.talk.ask({ do: 'send', project: 'demo', conversation: s.now().current, provider: 'third-one', message: 'e2', subject: SUBJECT, label: NAME, base: 0, text: 'x', include: [] })
  w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'thread gone', words: 'Gone.' })
  await settle()
  w.rest()
  await s.rethread()
  await s.retry()
  assert.deepEqual(w.net.posts.slice(-2).map((p) => [p.do, p.provider]), [['new thread', 'third-one'], ['retry', 'third-one']])
  assert.equal(w.journal(s).findLast((l) => l.kind === 'new thread')?.provider, 'third-one')
})

test('who is not in the list is read by its id, and nothing is sent in that conversation', async (t) => {
  const { w, s } = await several(t, third)
  await w.say(s, FIRST)
  w.give()
  w.net.restart('codex')
  await w.pass()
  const { heard, list } = s.now()
  assert.deepEqual([nameOf(list, heard.turns[0]!.provider), whoIs(list, heard.provider!, null)], ['third-one', 'third-one'])
  assert.match(strangers(heard.provider, list)!.says, /with third-one, and now Codex answers/)
  assert.equal(idle(s.now()), true)
  const posts = w.net.posts.length
  await w.say(s, SECOND)
  assert.deepEqual([w.net.posts.length, s.now().draft, s.now().shut?.way], [posts, SECOND, 'another'])
})

test('the head and the thread know a thread by the one it is of', async (t) => {
  const { w, s } = await several(t, third, 'codex')
  await w.say(s, FIRST)
  w.give()
  w.net.talk.ask({ do: 'send', project: 'demo', conversation: s.now().current, provider: 'codex', message: 'e0', subject: SUBJECT, label: NAME, base: 0, text: FIRST, include: [] })
  await settle()
  const by = { model: 'm', effort: 'low', version: '1' }
  w.asks[1]!.tell.thread('new', { id: 'a', createdAt: 1, tool: 1 }, by)
  w.give()
  await settle()
  assert.equal(s.now().heard.thread?.how, 'new')
  w.net.talk.ask({ do: 'new thread', project: 'demo', conversation: s.now().current, provider: 'third-one' })
  await settle()
  assert.equal(w.journal(s).at(-1)?.kind, 'new thread')
  assert.equal(s.now().heard.thread?.how, 'new', 'another one\'s wish is not this one\'s')
  await elsewhere(w, s, 'third-one', 'e1')
  assert.deepEqual([s.now().heard.provider, s.now().heard.thread], ['third-one', null])
})

test('what the server says is read as a list only as far as it is one', () => {
  const good = { ...known('codex'), ready: false, why: 'closed' }
  const read = readListed({ providers: [good, { ...third, ready: true }], first: 'codex' })
  assert.deepEqual(read.all.map((a) => [a.id, a.ready, a.why, a.can]), [['codex', false, 'closed', { propose: true, stop: true, resume: true }], ['third-one', true, '', { propose: false, stop: true, resume: true }]])
  assert.deepEqual(whoFor(read, null), { provider: 'codex', ready: false, why: 'closed' })
  assert.deepEqual(whoFor(read, 'third-one'), { provider: 'third-one', ready: true, why: '' })
  assert.deepEqual(whoFor(read, 'somebody'), { provider: 'codex', ready: false, why: 'closed' })
  for (const over of [{ id: 7 }, { id: 'none' }, { id: 'A b' }, { name: '' }, { kind: 'person' }, { at: null }, { model: 3 }, { goes: undefined }, { can: null }]) {
    const { all, first, why } = readListed({ providers: [{ ...good, ...over }], first: 'codex' })
    assert.deepEqual([all, first], [[], null], JSON.stringify(over))
    assert.match(why, /cannot be read/)
  }
  assert.equal(readListed({ providers: [{ ...good, ready: 'yes' }], first: 'codex' }).all[0]!.ready, false)
  assert.deepEqual(readListed({ providers: [], first: null, why: 'Nobody.' }), { all: [], first: null, why: 'Nobody.' })
  assert.match(readListed({ ok: true }).why, /cannot be read/)
})

test('the words are for who it is: a script is no model, and one that gives only text is said to', async (t) => {
  const { list } = (await several(t, 'offline', 'codex', third)).s.now()
  assert.equal(whoIs(list, 'offline', null), 'Offline script, no model is called')
  assert.match(strangers('somebody', list)!.says, /with somebody, and now the offline script, Codex and Third answer\./)
  assert.match(comesAs(one(list, 'codex')), /as a design that takes shape/)
  assert.match(comesAs(undefined), /as a design that takes shape/, 'before anybody is known')
  assert.match(comesAs(one(list, 'third-one')), /as text\. Third cannot change the design/)
  assert.doesNotMatch(goesAlong(2, false), /text only/)
})

test('a model that is named and not ready makes the thread a conversation, and a script that is not does not', async (t) => {
  const w = world(t), s = await w.visit()
  for (const [id, is] of [['codex', true], ['offline', false]] as const) {
    w.client.state = async () => state(id, { ready: false, why: 'closed' })
    await s.ask()
    assert.equal(talking(s.now()), is, id)
  }
})

/** A first message whose conversation was begun, and which was lost on its way. */
const lost = async (w: World, s: Session) => {
  const { post } = w.client
  let n = 0
  w.client.post = async (b) => {
    if (++n === 2) w.net.lose = 'before'
    return post(b)
  }
  await w.say(s, FIRST)
  w.client.post = post
  assert.deepEqual([s.now().post?.state, w.asks.length], ['unknown', 0])
}

test('a message that is sent again goes to whom it was sent, or to nobody: who had it has gone', async (t) => {
  const { w, s } = await several(t, 'codex')
  await lost(w, s)
  w.net.restart(third)
  await w.pass()
  assert.equal(resends(s.now()), false, 'the thread is shut, so it is off')
  await s.resend()
  await settle()
  assert.deepEqual([w.asks.length, w.journal(s).map((l) => l.kind)], [0, ['conversation']])
  assert.deepEqual([s.now().draft, s.now().sending, s.now().post], [FIRST, null, null], 'the words are back')
  assert.match(s.now().notice!.says, /now Third answers.*Nothing was sent/)
})

test('and where another is first by now, before a line of the conversation is read', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await lost(w, s)
  s.leave()
  const [keptKey, keptText] = [...w.store].find(([k]) => k.includes('.sending.'))!
  w.net.restart(third, 'codex')
  const { kept } = w.client
  let go = (): void => {}
  w.client.kept = async (at) => { await new Promise<void>((r) => { go = r }); return kept(at) }
  const next = await w.visit()
  assert.deepEqual([next.now().heard.provider, next.now().who?.provider, next.now().sending?.provider], [null, 'third-one', 'codex'])
  assert.equal(resends(next.now()), true)
  // Refused because they are not ready after all: it is they who are out for now, and not who is shown.
  const { post } = w.client
  w.client.post = async () => ({ ok: false, code: 'nobody', error: 'not now' })
  await next.resend()
  w.client.post = post
  assert.deepEqual([next.now().list?.all.map((a) => [a.id, a.ready]), next.now().draft], [[['third-one', true], ['codex', false]], FIRST])
  next.leave()
  w.store.set([...w.store.keys()].find((k) => k.includes('.draft.'))!, '')
  w.store.set(keptKey, keptText)
  const again = await w.visit()
  await again.resend()
  go()
  await settle()
  assert.deepEqual([w.asks.length, sends(w).at(-1)!.provider], [1, 'codex'])
  assert.deepEqual(w.journal(again).map((l) => l.provider).filter((p) => p !== 'codex'), [])
  // Not here any more, with nothing begun yet: said, and nothing is sent.
  const b = await several(t, 'codex')
  b.w.net.lose = 'before'
  await b.w.say(b.s, FIRST)
  b.w.net.restart(third)
  await b.s.ask()
  await b.s.resend()
  assert.deepEqual([b.w.asks.length, b.s.now().draft, b.s.now().sending, b.s.now().current], [0, FIRST, null, null])
  assert.match(b.s.now().notice!.says, /codex.*Nothing was sent/)
})

test('one that is not ready is waited for, and nobody is asked in its place', async (t) => {
  const { w, s } = await several(t, 'codex')
  await lost(w, s)
  const { state: asks } = w.client, posts = w.net.posts.length
  w.client.state = async () => ({ ok: true, providers: [{ ...third, ready: true }, { ...known('codex'), ready: false, why: 'closed' }], first: 'third-one' })
  await s.ask()
  assert.equal(resends(s.now()), false)
  await s.resend()
  assert.deepEqual([w.net.posts.length, s.now().sending?.text], [posts, FIRST])
  w.client.state = async () => ({ ok: false, code: 'unknown', error: '' })
  await s.ask()
  await s.resend()
  assert.deepEqual([resends(s.now()), w.net.posts.length, s.now().sending?.text], [false, posts, FIRST], 'nor is it put away while the server does not answer')
  w.client.state = asks
  await s.ask()
  const shut = { ...s.now(), shut: { says: 'It cannot be read.', way: null } }
  assert.deepEqual([resends(s.now()), resends(shut), handedBack(s.now()), handedBack(shut)], [true, false, null, 'It cannot be read.'], 'a shut thread takes nothing')
  await s.resend()
  await settle()
  assert.equal(w.asks.length, 1)
})

test('a message kept by a page of before says not whom it was for: it is handed back, and not sent', async (t) => {
  const { w, s } = await several(t, 'codex')
  await lost(w, s)
  s.leave()
  const [key, text] = [...w.store].find(([k]) => k.includes('.sending.'))!, { provider, ...old } = JSON.parse(text) as { provider: string }
  assert.equal(provider, 'codex')
  w.store.set(key, JSON.stringify(old))
  const next = await w.visit()
  assert.deepEqual([next.now().sending?.text, next.now().post?.state], [FIRST, 'unknown'], 'it is there to read')
  await next.resend()
  await settle()
  assert.deepEqual([w.asks.length, next.now().draft, next.now().sending], [0, FIRST, null])
  assert.match(next.now().notice!.says, /not known who.*Nothing was sent/)
  await next.send(SUBJECT, NAME)
  await settle()
  assert.equal(w.asks.length, 1, 'and it goes as a new one')
  // What says it in a way that nobody can read is not a message that can be sent.
  for (const [provider, is] of [['codex', 'codex'], [null, null], ['none', undefined], ['Not A Name', undefined], [7, undefined]] as const) assert.equal(decodeSending(JSON.stringify({ ...old, provider }))?.provider, is)
})

test('a new thread that this page did not ask for is told of first: of another tab, and of a page before', async (t) => {
  const { w, s } = await several(t, 'codex')
  await w.say(s, FIRST)
  w.give()
  w.net.talk.ask({ do: 'new thread', project: 'demo', conversation: s.now().current, provider: 'codex' })
  await settle()
  await w.say(s, SECOND)
  assert.deepEqual([w.asks.length, s.now().draft], [1, SECOND])
  assert.match(s.now().notice!.says, /1 earlier message/)

  const b = await several(t, 'codex')
  await b.w.say(b.s, FIRST)
  b.w.give()
  await b.s.rethread()
  b.s.leave()
  const next = await b.w.visit()
  await b.w.say(next, SECOND)
  assert.deepEqual([b.w.asks.length, next.now().draft], [1, SECOND])
  await next.send(SUBJECT, NAME)
  await settle()
  assert.equal(b.w.asks.length, 2)
})

test('a new thread of this page covers what was there then, and nothing that came after', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await s.rethread()
  await elsewhere(w, s, 'third-one', 'e1')
  await elsewhere(w, s, 'codex', 'e2')
  const asks = w.asks.length
  await w.say(s, SECOND)
  assert.equal(w.asks.length, asks, 'what was said to another meanwhile was not in it')
  assert.match(s.now().notice!.says, /2 earlier messages/)
})

test('what was told is that very list: with another one the person is told anew', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await elsewhere(w, s, 'third-one', 'e1')
  await w.say(s, SECOND)
  assert.match(s.now().notice!.says, /1 earlier message /)
  const asks = w.asks.length
  // The same number of turns, and none of them is in the thread any more.
  w.net.talk.ask({ do: 'new thread', project: 'demo', conversation: s.now().current, provider: 'third-one' })
  await settle()
  await s.send(SUBJECT, NAME)
  await settle()
  assert.deepEqual([w.asks.length, s.now().draft], [asks, SECOND])
  assert.match(s.now().notice!.says, /2 earlier messages/)
  await s.send(SUBJECT, NAME)
  await settle()
  assert.equal(w.asks.length, asks + 1)
  // The turns of another conversation have the same names, and nothing was told of those.
  w.give()
  s.fresh()
  await w.say(s, FIRST)
  w.give()
  await elsewhere(w, s, 'third-one', 'e2')
  w.net.talk.ask({ do: 'new thread', project: 'demo', conversation: s.now().current, provider: 'third-one' })
  await settle()
  await w.say(s, SECOND)
  assert.deepEqual([w.asks.length, s.now().draft], [asks + 3, SECOND])
  assert.match(s.now().notice!.says, /2 earlier messages/)
})

test('only an end that is shown as failed is known without a word, and only while what is shown is what there is', async (t) => {
  // Stopped before anything came, and broken off: nothing on the page says that the message never got there.
  for (const end of [{ how: 'broken off', problem: 'child died', words: 'It stopped.' }, { how: 'failed', problem: 'no room', words: 'No room.' }] as const) for (const cut of [false, true]) {
    const { w, s } = await several(t, 'codex')
    await w.say(s, FIRST)
    w.asks[0]!.tell.ended(end)
    await settle()
    if (cut) w.net.cut()
    await w.say(s, SECOND)
    assert.equal(w.asks.length, end.how === 'failed' && !cut ? 2 : 1, `${end.how}, cut ${cut}`)
    if (w.asks.length === 1) assert.match(s.now().notice!.says, /1 earlier message/)
  }
})
