// Before the first message, on the page's side: the exact text that would be shared, and whether a
// conversation can start. Each on a press and never by itself, each can be left, and neither touches what
// is being typed.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { createLook, UNSEEN } from '../../talk/src/look.ts'
import type { Look } from '../../talk/src/look.ts'
import { lookOf } from '../../talk/src/settings.ts'
import { createClient } from '../../web/src/atlas/talk/client.ts'
import type { Source } from '../../web/src/atlas/talk/client.ts'
import { lookSays, nameOfItem, readLook, STANDS } from '../../web/src/atlas/talk/look.ts'
import { asShown, talking } from '../../web/src/atlas/talk/sight.ts'
import { one } from '../../web/src/atlas/talk/who.ts'
import { settle, state as says, SUBJECT, world } from './atlas-talk-help.ts'

const NAME = 'Tests on #12'
/** What the conversations' own look says: of Codex with nothing there, of the script, and of nobody. */
const real = async (who: 'codex' | 'offline' | null, yes = false): Promise<Look> =>
  who === 'codex' ? createLook({ yes, program: () => null, room: { file: 'x', args: [] }, data: 'x', env: {} }).look() : lookOf(who ? { CENTIMANUS_TALK: who } : {}, 'x').look()
const all = async (): Promise<Look> => { const l = await real('codex', true); return { ...l, ready: true, items: l.items.map((i) => ({ ...i, is: 'ready' as const, fix: null })) } }
const codex = async (t: TestContext) => {
  const w = world(t)
  w.net.restart('codex')
  return { w, s: await w.visit() }
}

test('the text that is shown is the text that is then sent, letter for letter', async (t) => {
  const { w, s } = await codex(t)
  s.type('  show me\nthe last result  ')
  await s.preview(SUBJECT, NAME)
  const { preview } = s.now()
  assert.ok(preview?.state === 'said' && preview.to === 'codex')
  assert.equal(one(s.now().list, preview.to)?.goes, 'It goes to Codex.')
  assert.ok(asShown(s.now(), SUBJECT, NAME))
  assert.equal(s.now().current, null, 'no conversation is begun for it')
  assert.equal(w.asks.length, 0)
  assert.equal(s.now().draft, '  show me\nthe last result  ', 'what is typed stays as it was typed')
  await s.send(SUBJECT, NAME)
  await settle()
  const message = w.journal(s).find((l) => l.kind === 'message')
  assert.ok(message?.kind === 'message')
  assert.equal(preview.shared, message.shared)
  assert.equal(w.asks[0]!.ask.shared, preview.shared)
  assert.deepEqual([s.now().preview, s.now().look], [null, null], 'and it is over with the message')
})

test('what is shown is said to be of before once anything that is shared has changed', async (t) => {
  const { s } = await codex(t)
  s.type('one')
  await s.preview(SUBJECT, NAME)
  const is = () => asShown(s.now(), SUBJECT, NAME)
  assert.ok(is())
  assert.ok(!asShown(s.now(), SUBJECT + 'x', NAME) && !asShown(s.now(), SUBJECT, NAME + 'x'))
  s.type('one more')
  assert.ok(!is())
  assert.equal(s.now().preview?.state, 'said', 'it stays where it is while the person types')
  s.type('one ')
  assert.ok(is(), 'a space after it is not sent')
  assert.ok(!asShown({ ...s.now(), picked: 'p' , design: null, who: { provider: 'offline', ready: true, why: '' } }, SUBJECT, NAME), 'nor is it for somebody else')
  s.hide()
  assert.equal(s.now().preview, null)
})

test('what cannot be shown is said, and an answer that comes after it was put away is not heard', async (t) => {
  const { w, s } = await codex(t)
  s.type('  ')
  await s.preview(SUBJECT, NAME)
  assert.equal(s.now().preview, null, 'there is nothing to show')
  s.type('a\u0000b')
  await s.preview(SUBJECT, NAME)
  let { preview } = s.now()
  assert.ok(preview?.state === 'failed' && /not text/.test(preview.why))
  assert.equal(w.net.posts.length, 0)
  s.type('go')
  w.net.down = true
  await s.preview(SUBJECT, NAME)
  preview = s.now().preview
  assert.ok(preview?.state === 'failed' && /did not answer/.test(preview.why))
  assert.equal(s.now().notice, null)
  w.net.down = false
  w.net.held = []
  const asked = s.preview(SUBJECT, NAME)
  await settle()
  assert.equal(s.now().preview?.state, 'asking')
  s.hide()
  w.net.held[0]!()
  await asked
  assert.equal(s.now().preview, null)
})

test('nothing is looked at by itself: not by a visit, a thread that opens, a state, a letter or a message', async (t) => {
  const w = world(t), s = await w.visit()
  s.leave(); s.enter(); s.seen()
  await s.ask()
  s.type('go')
  await s.preview(SUBJECT, NAME)
  await w.say(s, 'go')
  w.give()
  s.fresh()
  await settle()
  assert.deepEqual([w.net.looks.length, s.now().look, s.now().preview], [0, null, null])
})

test('a look runs until it is there, can be left, and is asked for again by a press only', async (t) => {
  const { w, s } = await codex(t)
  s.type('a draft')
  const one = s.check()
  assert.equal(s.now().look?.state, 'asking')
  await s.check()
  assert.deepEqual([w.net.looks.length, s.now().look?.state], [1, 'asking'], 'the second press of a double one is the first one')
  w.rest()
  await s.check()
  assert.equal(s.now().look?.state, 'left')
  assert.ok(w.net.looks[0]!.left(), 'and the page waits for it no longer')
  w.net.looks[0]!.say({ ok: true, ...await all() })
  await one
  assert.equal(s.now().look?.state, 'left', 'what comes of it then is not heard')

  w.rest()
  const two = s.check()
  const said = await real('codex')
  w.rest()
  w.net.looks[1]!.say({ ok: true, ...said })
  await two
  let { look } = s.now()
  assert.ok(look?.state === 'said')
  assert.deepEqual(look.said, said)
  await s.check()
  assert.equal(w.net.looks.length, 2, 'a press that was meant to leave it does not begin another')

  for (const r of [{ ok: false as const, code: 'stopped', error: 'The look took too long.' }, { ok: true as const, ready: true }]) {
    w.rest()
    const next = s.check()
    w.net.looks.at(-1)!.say(r)
    await next
    look = s.now().look
    assert.ok(look?.state === 'failed' && look.why, JSON.stringify(look))
  }
  assert.equal(s.now().draft, 'a draft')
  assert.equal(s.now().notice, null)
})

test('a look that is out when the message goes or another conversation opens is left', async (t) => {
  const { w, s } = await codex(t)
  const one = s.check()
  await w.say(s, 'go')
  assert.ok(w.net.looks[0]!.left())
  w.net.looks[0]!.say({ ok: true, ...await all() })
  await one
  assert.equal(s.now().look, null)
})

test('a look of somebody else than who answers now is not left standing', async (t) => {
  const { w, s } = await codex(t)
  const one = s.check()
  w.net.looks[0]!.say({ ok: true, ...await all() })
  await one
  await settle()
  assert.equal(s.now().look?.state, 'said')
  w.net.restart('offline')
  await s.ask()
  assert.equal(s.now().look, null)
})

test('with Codex named and not ready the thread is a conversation, and what is typed is kept', async (t) => {
  const { w, s } = await codex(t)
  const { state } = w.client
  w.client.state = async () => says('codex', { ready: false, why: 'closed' })
  await s.ask()
  assert.ok(talking(s.now()), 'so that Check can be reached')
  await w.say(s, 'for later')
  assert.deepEqual([s.now().draft, w.net.posts.length, s.now().sending], ['for later', 0, null])
  s.flush()
  assert.ok([...w.store.values()].includes('for later') || [...w.store.values()].some((v) => v.includes('for later')))
  await s.preview(SUBJECT, NAME)
  assert.equal(s.now().preview?.state, 'said', 'what would be shared can be read before the yes is given')
  w.client.state = state
  assert.ok(!talking({ ...s.now(), draft: '', who: { provider: null, ready: false, why: 'x' } }))
})

test('the words: what is missing is said first, what is not known is never called missing, and it is no promise', async () => {
  const none = await real(null), script = await real('offline'), bare = await real('codex')
  assert.equal(lookSays(none), none.items[0]!.words)
  assert.equal(lookSays(script), script.items[0]!.words)
  assert.equal(lookSays(bare), 'A first message cannot go yet. Missing: your second yes, the program. Not known: its version, the sign-in, the figures of both windows, room for one more call.')
  const full = await all()
  assert.match(lookSays(full), /^All that a first message needs is there now\. .*asked once more/)
  const unknown = { ...full, ready: false, items: full.items.map((i) => (i.what === 'windows' ? { ...i, is: 'not known' as const } : i)) }
  assert.equal(lookSays(unknown), 'Whether a first message can go is not known. Not known: the figures of both windows.')
  assert.deepEqual(Object.keys(STANDS), ['ready', 'missing', 'not known'])
  for (const i of [...bare.items, ...none.items]) assert.ok(nameOfItem(i.what))
})

test('an answer is read as a look only when it is one, and ready is never more than its items', async () => {
  const good = { ok: true, ...await all() }
  assert.deepEqual(readLook(good), await all())
  assert.deepEqual(readLook(good)?.unseen, UNSEEN)
  const item = good.items[0]!
  for (const over of [{ items: [] }, { items: 'x' }, { items: [null] }, { items: [{ ...item, is: 'fine' }] }, { items: [{ ...item, words: 3 }] }, { items: [{ ...item, what: 'x' }] }, { items: [{ ...item, fix: 3 }] }, { unseen: [3] }, { unseen: null }, { provider: 'X y' }, { provider: null }]) {
    assert.equal(readLook({ ...good, ...over }), null, JSON.stringify(over))
  }
  assert.equal(readLook({ ...good, items: [{ ...item, is: 'not known' }] })?.ready, false)
  assert.equal(readLook({ ...good, ready: 'yes' })?.ready, false)
})

test('the client: a look has an address and a patience of its own, longer than the server\'s, and is let go when it is left', async () => {
  const open = (): Source => { throw Error('not here') }
  const urls: string[] = []
  const hangs = (url: string, init?: { signal?: AbortSignal }) => { urls.push(url); return new Promise<never>((_, no) => init!.signal!.addEventListener('abort', () => no(Error('aborted')))) }
  const c = createClient({ open, fetch: hangs, patienceMs: 20 }), leave = new AbortController()
  let over = false
  const look = c.look(leave.signal).then((r) => { over = true; return r })
  assert.equal((await c.state()).ok, false)
  assert.equal(over, false, 'the state was given up and the look was not')
  leave.abort()
  assert.deepEqual(await look, { ok: false, code: 'unknown', error: '' })
  assert.deepEqual(urls, ['/api/talk/look', '/api/talk/state'])
  void c.look(AbortSignal.abort(), 'a-b')
  assert.equal(urls.at(-1), '/api/talk/look?provider=a-b')
  const short = createClient({ open, fetch: hangs, lookMs: 20 })
  assert.equal((await short.look(new AbortController().signal)).ok, false)
})
