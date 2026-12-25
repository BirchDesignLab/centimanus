// Who answers, on the page's side: all of it from the server's list, so that one more there needs nothing
// here; whom a message goes to when there are several; and what is said to a person before a message goes
// to one that has not seen all of the conversation.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Session } from '../../web/src/atlas/talk/session.ts'
import { idle, talking } from '../../web/src/atlas/talk/sight.ts'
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
  // What was said to that message was not said to the next one.
  w.give()
  await settle()
  await w.say(s, 'And more')
  assert.deepEqual([w.asks.length, s.now().draft], [asks + 1, 'And more'])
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
