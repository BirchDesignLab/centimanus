// Who answers, on the page's side: all of it from the server's list, so that one more there needs nothing
// here; whom a message goes to when there are several; and what is said to a person before a message goes
// to one that has not seen all of the conversation.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { decodeSending } from '../../web/src/atlas/talk/kept.ts'
import type { Session } from '../../web/src/atlas/talk/session.ts'
import { handedBack, headOf, idle, reading, resends, talking } from '../../web/src/atlas/talk/sight.ts'
import { givenTo, read } from '../../web/src/atlas/talk/lines.ts'
import { nameOf, one, readListed, strangers, whoFor, whoIs } from '../../web/src/atlas/talk/who.ts'
import { comesAs, forTries, goesAlong, refusal } from '../../web/src/atlas/talk/words.ts'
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
const another = (w: World, s: Session, provider: string, message: string) => {
  const asked = { project: 'demo', conversation: s.now().current, provider, subject: SUBJECT, label: NAME, base: 0, text: FIRST, include: [] }
  const { unseen, digest } = w.net.talk.ask({ do: 'preview', ...asked })
  w.net.talk.ask({ do: 'send', ...asked, message, unseen, digest })
}
const elsewhere = async (w: World, s: Session, provider: string, message: string) => {
  another(w, s, provider, message)
  w.give()
  await settle()
}
/** What the person is shown before a message crosses: the turns that one has not seen, or null. */
const crosses = (s: Session) => s.now().choice.crossing?.shown?.unseen ?? null
/** The person's yes to it. */
const agree = async (s: Session) => { await s.agree(); await settle() }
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

test('a message to one that has not seen all of it is shown first, and goes on a yes and no second press', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await elsewhere(w, s, 'third-one', 'e1')
  assert.equal(s.now().who?.provider, 'third-one')
  const asks = w.asks.length
  await w.say(s, SECOND)
  assert.deepEqual([w.asks.length, s.now().draft, s.now().sending, s.now().shut, s.now().notice], [asks, SECOND, null, null, null], 'nothing was sent, and the words are back')
  assert.deepEqual([crosses(s), s.now().choice.crossing!.ticks], [['t1'], []])
  assert.ok(!Object.hasOwn(sends(w).at(-1)!, 'include'))
  await s.send(SUBJECT, NAME)
  await settle()
  assert.equal(w.asks.length, asks, 'Send once more is no yes')
  const seen = s.now().choice.crossing!.shown!.shared
  await agree(s)
  assert.deepEqual([w.asks.length, sends(w).at(-1)!.include, sends(w).at(-1)!.unseen], [asks + 1, [], ['t1']])
  const { shared } = s.now().heard.turns.at(-1)!
  assert.match(shared, /not included/)
  const to = one(s.now().list, 'third-one')!, digest = (id: string, at: string, scope: string) => crypto.createHash('sha256').update(`${JSON.stringify([id, at, scope])}\n${shared}`).digest('hex')
  assert.equal(sends(w).at(-1)!.digest, digest(to.id, to.at, to.scope), 'the yes is to the text that went out, and to the one it went to')
  assert.notEqual(sends(w).at(-1)!.digest, digest('codex', to.at, to.scope))
  assert.equal(shared, seen, 'and to the one that was in sight')
  // They said that this turn stays out. The next message says so in its text, and nobody is asked again.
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
  assert.deepEqual(crosses(s), ['t1'])
  await elsewhere(w, s, 'codex', 'e2')
  const asks = w.asks.length
  await agree(s)
  assert.deepEqual([w.asks.length, s.now().who?.provider], [asks, 'third-one'], 'the text is another by now, and nobody takes the place of who it was shown for')
  await w.pass()
  assert.deepEqual(crosses(s), ['t1', 't3'])
  await agree(s)
  assert.deepEqual([w.asks.length, sends(w).at(-1)!.provider], [asks + 1, 'third-one'])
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
  assert.deepEqual(crosses(s), ['t1'])
})

test('a try again and a new thread name whose they are', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await elsewhere(w, s, 'third-one', 'e1')
  another(w, s, 'third-one', 'e2')
  w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'thread gone', words: 'Gone.' })
  await settle()
  w.rest()
  await s.rethread()
  await s.retry()
  assert.deepEqual(w.net.posts.slice(-2).map((p) => [p.do, p.provider]), [['new thread', 'third-one'], ['retry', 'third-one']])
  assert.equal(w.journal(s).findLast((l) => l.kind === 'new thread')?.provider, 'third-one')
})

test('what was shared is there for every try that was given another text', async (t) => {
  const { w, s } = await several(t, 'codex'), last = () => s.now().heard.turns.at(-1)!, fails = async () => {
    w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
    await settle()
    w.rest()
  }
  await w.say(s, FIRST)
  w.give()
  await w.say(s, SECOND)
  await fails()
  await s.retry()
  assert.deepEqual(givenTo(last()), [{ from: 1, to: 2, shared: last().shared }], 'the same text once more')
  await fails()
  await s.rethread()
  await s.retry()
  await settle()
  const first = last().shared, second = w.asks.at(-1)!.ask.shared
  assert.match(second, /not included here: 1/)
  assert.doesNotMatch(first, /not included/)
  assert.deepEqual(givenTo(last()), [{ from: 1, to: 2, shared: first }, { from: 3, to: 3, shared: second }])
  // A line that says nothing of it had what the try before it had, as the server reads it.
  await fails()
  await s.retry()
  await settle()
  assert.equal(w.asks.at(-1)!.ask.shared, second)
  assert.deepEqual(givenTo(last()), [{ from: 1, to: 2, shared: first }, { from: 3, to: 4, shared: second }])
  // And one that has the first text again is told apart from those between.
  const { turn, answers } = last(), line = s.now().heard.line + 1
  const next = read(s.now().heard, { line, at: 1, provider: 'codex', kind: 'retry', turn, attempt: answers.length, unseen: [], included: [], shared: first })
  assert.deepEqual(givenTo(next.turns.at(-1)!).map((g) => [g.from, g.to, g.shared === first]), [[1, 2, true], [3, 4, false], [5, 5, true]])
  assert.deepEqual([forTries(1, 1), forTries(1, 2), forTries(2, 5)], ['For try 1', 'For tries 1 and 2', 'For tries 2 to 5'])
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
  assert.deepEqual([w.net.posts.length, s.now().draft, s.now().shut, s.now().notice?.way], [posts, SECOND, null, 'another'])
  assert.match(s.now().notice!.says, /Choose who goes on with it.*Nothing was sent/)
  // The person says who goes on, in the same conversation, and sees what goes along.
  s.choose('codex')
  await settle()
  assert.deepEqual([strangers('codex', list), idle(s.now()), s.now().notice, s.now().missed], [null, false, null, { by: 'codex', turns: ['t1'] }])
  await s.send(SUBJECT, NAME)
  await settle()
  await agree(s)
  assert.deepEqual(w.journal(s).filter((l) => l.kind === 'message').map((l) => l.provider), ['third-one', 'codex'])
})

test('the head and the thread know a thread by the one it is of', async (t) => {
  const { w, s } = await several(t, third, 'codex')
  await w.say(s, FIRST)
  w.give()
  another(w, s, 'codex', 'e0')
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
  assert.deepEqual(whoFor(read, 'somebody'), { provider: 'somebody', ready: false, why: 'somebody is not here any more.' }, 'nobody takes their place')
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
  assert.equal(resends(s.now()), true, 'its words can go back')
  await s.resend()
  await settle()
  assert.deepEqual([w.asks.length, w.journal(s).map((l) => l.kind)], [0, ['conversation']])
  assert.deepEqual([s.now().draft, s.now().sending, s.now().post], [FIRST, null, null], 'the words are back')
  assert.match(s.now().notice!.says, /for codex.*Nothing was sent/)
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
  assert.deepEqual([next.now().heard.provider, next.now().who, next.now().sending?.provider], [null, null, 'codex'])
  assert.equal(resends(next.now()), false)
  const posts = w.net.posts.length
  await next.resend()
  assert.deepEqual([w.net.posts.length, next.now().sending?.text], [posts, FIRST], 'not before it is known who the conversation is with')
  go()
  await settle()
  assert.deepEqual([next.now().who?.provider, resends(next.now())], ['codex', true])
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
  go()
  await settle()
  await again.resend()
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
  const { page: next, go } = await reloaded(w, s)
  await next.resend()
  assert.equal(next.now().sending?.text, FIRST, 'nothing is done with it before the conversation is read')
  await go()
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
  assert.deepEqual([w.asks.length, s.now().draft, crosses(s)], [1, SECOND, ['t1']])

  const b = await several(t, 'codex')
  await b.w.say(b.s, FIRST)
  b.w.give()
  await b.s.rethread()
  b.s.leave()
  const next = await b.w.visit()
  await b.w.say(next, SECOND)
  assert.deepEqual([b.w.asks.length, next.now().draft], [1, SECOND])
  await agree(next)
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
  assert.deepEqual(crosses(s), ['t1', 't2'])
})

test('what was told is that very list: with another one the person is told anew', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await elsewhere(w, s, 'third-one', 'e1')
  await w.say(s, SECOND)
  assert.deepEqual(crosses(s), ['t1'])
  const asks = w.asks.length
  // The same number of turns, and none of them is in the thread any more.
  w.net.talk.ask({ do: 'new thread', project: 'demo', conversation: s.now().current, provider: 'third-one' })
  await settle()
  await agree(s)
  assert.deepEqual([w.asks.length, s.now().draft, crosses(s)], [asks, SECOND, ['t1', 't2']])
  await agree(s)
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
  assert.deepEqual([w.asks.length, s.now().draft, crosses(s)], [asks + 3, SECOND, ['t1', 't2']])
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
    if (w.asks.length === 1) assert.deepEqual(crosses(s), ['t1'])
  }
})

/** A page that is loaded again: the lines of its conversation come when `go` is called. */
const reloaded = async (w: World, s: Session) => {
  s.leave()
  const { kept } = w.client, waits: (() => void)[] = []
  w.client.kept = async (at) => {
    await new Promise<void>((r) => waits.push(r))
    return kept(at)
  }
  const page = await w.visit()
  return { page, go: async () => { w.client.kept = kept; for (const r of waits.splice(0)) r(); await settle() } }
}

test('until the lines of an open conversation are read nobody is shown for it, and nothing can be sent', async (t) => {
  for (const failed of [true, false]) {
    const { w, s } = await several(t, 'codex', third)
    await w.say(s, FIRST)
    if (failed) w.asks[0]!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
    else w.give()
    await settle()
    w.net.restart(third, 'codex')
    const { page, go } = await reloaded(w, s), posts = w.net.posts.length, looks = w.net.looks.length
    assert.deepEqual([page.now().list?.first, page.now().who, page.now().heard.provider], ['third-one', null, null])
    assert.deepEqual([reading(page.now()), headOf(page.now()), talking(page.now()), idle(page.now())], [true, 'Reading the conversation', true, false])
    page.type(SECOND)
    await page.send(SUBJECT, NAME)
    await page.preview(SUBJECT, NAME)
    await page.rethread()
    await page.retried('t1', 1)
    await page.check()
    assert.deepEqual([w.net.posts.length, w.net.looks.length, page.now().draft, page.now().sending], [posts, looks, SECOND, null], 'and what is typed stays')
    await go()
    assert.deepEqual([page.now().who?.provider, headOf(page.now()), reading(page.now())], ['codex', 'Codex', false])
    await page.send(SUBJECT, NAME)
    await settle()
    // A thread that was answered in is of before the restart, so the person is asked whether to go on with it.
    assert.equal(page.now().choice.crossing?.shown?.doubt, failed ? undefined : true)
    if (!failed) await agree(page)
    assert.deepEqual(w.journal(page).filter((l) => l.kind === 'message').map((l) => l.provider), ['codex', 'codex'])
  }
})

test('a conversation that this page began is with whom it was begun for, also before its first line is read', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  w.client.kept = () => new Promise(() => {})
  await w.say(s, FIRST)
  assert.deepEqual([s.now().heard.line, s.now().who?.provider, reading(s.now()), headOf(s.now())], [0, 'codex', false, 'Codex'])
})

test('where the lines cannot be read that is said, and where nobody answers that is said too', async (t) => {
  const { w, s } = await several(t, 'codex', third)
  await w.say(s, FIRST)
  w.give()
  await settle()
  s.leave()
  w.client.kept = async () => ({ ok: false, code: 'damaged', error: 'x' })
  const page = await w.visit()
  assert.deepEqual([page.now().who, page.now().shut?.way, reading(page.now()), headOf(page.now())], [null, 'another', false, 'Not read'])
  page.fresh()
  assert.deepEqual([page.now().who?.provider, page.now().shut], ['codex', null], 'a new one starts with the first')
  page.leave()
  // The process that has the lines is not there either.
  w.client.kept = async () => ({ ok: false, code: 'nobody', error: 'Nobody answers here.' })
  w.client.state = async () => ({ ok: true, providers: [], first: null, why: 'Nobody answers here.' })
  const alone = await w.visit()
  alone.resume(s.now().current!)
  await settle()
  assert.deepEqual([alone.now().who?.provider, reading(alone.now()), headOf(alone.now())], [null, false, 'Nobody answers'])
  assert.equal(alone.now().who?.why, 'Nobody answers here.')
})

test('a text that is another by then is not sent, and the words are back', async (t) => {
  const { w, s } = await several(t, 'codex'), { post } = w.client
  await w.say(s, FIRST)
  w.asks[0]!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
  await settle()
  // One that names no text has nothing to say yes to.
  w.client.post = async (b) => { const { digest, ...r } = await post(b) as { digest?: string; ok: false; code: string; error: string }; return r }
  await w.say(s, SECOND)
  assert.deepEqual([sends(w).length, w.asks.length, s.now().draft, s.now().choice.crossing?.why], [2, 1, SECOND, 'The text could not be had.'])
  await agree(s)
  assert.equal(sends(w).length, 2)
  w.client.post = async (b) => post('digest' in b ? { ...b, digest: '0'.repeat(64) } : b)
  s.anew()
  await settle()
  await agree(s)
  assert.deepEqual([sends(w).length, w.asks.length, s.now().draft, s.now().sending, s.now().shut], [3, 1, SECOND, null, null])
  assert.ok(crosses(s), 'it is shown as it is by now')
  w.client.post = post
  await agree(s)
  assert.equal(w.asks.length, 2)
})

test('the second request of one press goes only while who it is for is still shown, and only for the list the page showed', async (t) => {
  // Held between the two: another tab has its say.
  const between = async (then: (w: World, s: Session) => void | Promise<void>) => {
    const { w, s } = await several(t, 'codex', third)
    await w.say(s, FIRST)
    w.asks[0]!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
    await settle()
    const { post } = w.client
    let n = 0
    w.client.post = async (b) => {
      const r = await post(b)
      if ((b as { do: string }).do === 'send' && ++n === 1) await then(w, s)
      return r
    }
    const asks = w.asks.length
    await w.say(s, SECOND)
    return { w, s, n, asks: w.asks.length - asks }
  }
  const quiet = await between(() => {})
  assert.deepEqual([quiet.n, quiet.asks, sends(quiet.w).at(-1)!.unseen], [2, 1, ['t1']])

  // Somebody else has the last message by then, so it is they who are shown.
  const other = await between((w, s) => elsewhere(w, s, 'third-one', 'e1'))
  assert.deepEqual([other.n, other.asks, other.s.now().draft, other.s.now().who?.provider], [1, 1, SECOND, 'third-one'], 'the one ask is of the other tab')
  assert.match(other.s.now().notice!.says, /Codex may not have seen 1 earlier message/)

  // A turn with the same one: the server knows better, and what it says is told.
  const deaf = await between((w, s) => {
    another(w, s, 'codex', 'e1')
    w.asks.at(-1)!.tell.ended({ how: 'broken off', problem: 'child died', words: 'x' })
  })
  assert.deepEqual([deaf.n, deaf.asks, deaf.s.now().draft, crosses(deaf.s)], [2, 1, SECOND, ['t1', 't2']])
  await agree(deaf.s)
  assert.deepEqual([deaf.w.asks.length, sends(deaf.w).at(-1)!.unseen], [3, ['t1', 't2']], 'shown these, they go on a yes')

  // All of it is seen by then: nothing has to stay out, and nothing is said of that.
  const seen = await between((w, s) => {
    w.net.talk.ask({ do: 'retry', project: 'demo', conversation: s.now().current, provider: 'codex', turn: 't1', attempt: 1 })
    w.give()
  })
  assert.deepEqual([seen.n, seen.s.now().draft], [1, SECOND])
  await seen.s.send(SUBJECT, NAME)
  await settle()
  assert.ok(!Object.hasOwn(sends(seen.w).at(-1)!, 'include'))
  assert.equal(seen.w.journal(seen.s).filter((l) => l.kind === 'message').length, 2)
  const says = (unseen: string[]) => refusal({ ok: false, code: 'unseen turns', error: 'So it is.', unseen }).says
  assert.deepEqual([says([]), says(['t1'])], ['So it is. Send once more.', 'So it is. Send once more to see what would go along.'])
})
