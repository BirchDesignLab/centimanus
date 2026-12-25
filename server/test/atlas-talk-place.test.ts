// Whom a yes was for, and where: the page against the conversations themselves (talk/src). The same name may be
// another place after a restart, and a thread of before a start may be of another account. Nobody real is asked.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { About } from '../../talk/src/provider.ts'
import { decodeSending, encodeSending } from '../../web/src/atlas/talk/kept.ts'
import { strayed } from '../../web/src/atlas/talk/sight.ts'
import type { Session } from '../../web/src/atlas/talk/session.ts'
import { FIRST, known, SECOND, settle, SUBJECT, world } from './atlas-talk-help.ts'

const NAME = 'Tests on #12'
const third: About = { id: 'third-one', name: 'Third', kind: 'model', at: 'Elsewhere', model: 'third-3', goes: 'It goes to Third.', can: { propose: true, stop: true, resume: true } }
/** The same one by its name, at another place. */
const moved = (p: About): About => ({ ...p, scope: 'another folder' })
type World = ReturnType<typeof world>

/** One message, answered by `codex` in a thread of its own. `account`: that one can say whose it is. */
const placed = async (t: TestContext, account?: string) => {
  const w = world(t), codex = account === undefined ? known('codex') : { ...known('codex'), can: { ...known('codex').can, account: true } }
  w.net.restart(codex, third)
  const s = await w.visit()
  await w.say(s, FIRST)
  answered(w, 'new', account)
  await settle()
  return { w, s, codex }
}
const answered = (w: World, how: 'new' | 'resumed', account?: string) => {
  w.asks.at(-1)!.tell.thread(how, { id: 'one', createdAt: 1, tool: 1 }, { model: 'm', effort: 'low', version: '1', ...(account === undefined ? {} : { account }) })
  w.give()
}
const failed = async (w: World) => { w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' }); await settle(); w.rest() }
/** Another process has the conversations, and the page has heard of it. */
const after = async (w: World, ...all: About[]) => { w.net.restart(...all); await w.pass() }
const messages = (w: World, s: Session) => w.journal(s).flatMap((l) => (l.kind === 'message' ? [l] : []))
const panel = (s: Session) => s.now().choice.crossing
const sends = (w: World) => w.net.posts.filter((p) => p.do === 'send')
const last = (w: World) => w.net.posts.at(-1)!
const press = async (s: Session, text: string) => { s.type(text); await s.send(SUBJECT, NAME); await settle() }
const agree = async (s: Session) => { await s.agree(); await settle() }
const pick = async (s: Session, id: string) => { s.choose(id); await settle() }

test('every request names the place it is for, as the list has it', async (t) => {
  const { w, s } = await placed(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  await agree(s)
  await failed(w)
  await s.retry()
  await settle()
  await failed(w)
  await s.rethread()
  await settle()
  const named = w.net.posts.filter((p) => p.provider !== undefined), scopes = new Map(s.now().list!.all.map((p) => [p.id, p.scope]))
  assert.deepEqual([...new Set(named.map((p) => p.do))].sort(), ['new thread', 'preview', 'retry', 'send', 'start'])
  assert.ok(named.every((p) => typeof p.scope === 'string' && p.scope === scopes.get(p.provider as string)))
  assert.notEqual(scopes.get('codex'), scopes.get('third-one'))
})

test('a yes is for the one it was shown for: with another name on it the server writes nothing', async (t) => {
  const { w, s } = await placed(t)
  // Somebody else's turn, so that both have not seen the same ones.
  const plain: About = { ...third, id: 'plain-one', name: 'Plain' }
  await after(w, known('codex'), third, plain)
  await pick(s, 'third-one')
  await press(s, SECOND)
  await s.along('t1', true)
  await settle()
  const { digest, unseen, included } = panel(s)!.shown!, scope = s.now().list!.all.find((p) => p.id === 'plain-one')!.scope
  const r = await w.client.post({ do: 'send', provider: 'plain-one', scope, project: 'demo', conversation: s.now().current, message: 'x', subject: SUBJECT, label: NAME, base: 0, text: SECOND, include: included, unseen, digest })
  assert.deepEqual([r.ok, !r.ok && r.code, messages(w, s).length], [false, 'other text', 1])
  // At the page another choice puts what was shown away, with its yes.
  await pick(s, 'plain-one')
  await agree(s)
  assert.deepEqual([panel(s), messages(w, s).length, s.now().draft], [null, 1, SECOND])
})

test('a yes is for the place that was shown: where that is another by then, nothing goes', async (t) => {
  const { w, s } = await placed(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  s.along('t1', true)
  await settle()
  // The page has not heard of it.
  w.net.restart(known('codex'), moved(third))
  await agree(s)
  assert.deepEqual([messages(w, s).length, s.now().draft, w.asks.length], [1, SECOND, 1])
  await w.pass()
  await press(s, SECOND)
  assert.deepEqual([panel(s)?.ticks, messages(w, s).length], [[], 1], 'it is shown again, with nothing ticked')
  await agree(s)
  assert.deepEqual([messages(w, s).at(-1)!.included, w.asks.length], [[], 2])
})

test('the page hears of another place while the text is in sight: the text is an old one at once', async (t) => {
  const { w, s } = await placed(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  const { asks } = s.now().choice, { digest } = panel(s)!.shown!
  w.net.restart(known('codex'), moved(third))
  await s.ask()
  await s.agree()
  assert.deepEqual([messages(w, s).length, s.now().choice.asks > asks], [1, true])
  await w.pass()
  assert.equal(panel(s)?.asked, null)
  assert.notEqual(panel(s)!.shown!.digest, digest)
  await agree(s)
  assert.equal(messages(w, s).length, 2)
})

test('a message with nothing unseen goes to no other place either, nor does one that is sent or tried again', async (t) => {
  const { w, s } = await placed(t)
  w.net.restart(moved(known('codex')), third)
  await press(s, SECOND)
  assert.deepEqual([messages(w, s).length, s.now().draft, s.now().shut, w.asks.length], [1, SECOND, null, 1])
  await w.pass()
  // There it has seen nothing, so all of it is shown.
  await press(s, SECOND)
  assert.deepEqual([panel(s)?.shown?.unseen, panel(s)?.shown?.thread, messages(w, s).length], [['t1'], 'new', 1])
  await agree(s)
  assert.equal(w.asks.at(-1)!.ask.thread, null)
  await failed(w)
  await after(w, known('codex'), third)
  const { length } = w.asks
  await s.retry()
  await settle()
  assert.deepEqual([w.asks.length, s.now().shut], [length, null], 'a try again is for where it was typed for')
  assert.match(s.now().notice!.says, /Send it as a new message/)

  const two = await placed(t)
  two.w.net.lose = 'before'
  await press(two.s, 'One more.')
  assert.equal(two.s.now().post?.state, 'unknown')
  await after(two.w, moved(known('codex')), third)
  await two.s.resend()
  await settle()
  assert.deepEqual([messages(two.w, two.s).length, two.s.now().draft], [1, 'One more.'])
})

test('the place is another after a reconnect: the next Send shows that first, also where only failed turns are not seen', async (t) => {
  const w = world(t)
  w.net.restart(known('codex'), third)
  const s = await w.visit()
  await w.say(s, FIRST)
  await failed(w)
  await after(w, moved(known('codex')), third)
  await press(s, SECOND)
  assert.deepEqual([w.asks.length, s.now().draft, panel(s)?.shown?.unseen], [1, SECOND, ['t1']])
  assert.match(s.now().notice!.says, /Where messages to Codex go has changed/)
  await agree(s)
  assert.equal(w.asks.length, 2)
  // Said once: at the place that was shown it goes on as before.
  await failed(w)
  await press(s, 'And on.')
  assert.deepEqual([w.asks.length, panel(s)?.shown?.unseen], [3, undefined])
})

test('and so it is before anything was said, in a new conversation and in one that was only begun', async (t) => {
  for (const begun of [false, true]) {
    const w = world(t)
    w.net.restart(known('codex'), third)
    const s = await w.visit()
    if (begun) {
      // Its beginning got there, and its first message did not.
      const { post } = w.client
      w.client.post = async (b) => ((b as { do: string }).do === 'send' ? { ok: false, code: 'nobody', error: 'Not now.' } : post(b))
      await press(s, FIRST)
      w.client.post = post
    }
    await after(w, moved(known('codex')), third)
    await s.ask()
    await press(s, SECOND)
    assert.deepEqual([w.asks.length, s.now().draft.endsWith(SECOND)], [0, true], String(begun))
    assert.match(s.now().notice!.says, /Where messages to Codex go has changed.*Nothing was sent/)
    await s.send(SUBJECT, NAME)
    await settle()
    assert.deepEqual([w.asks.length, s.now().draft], [1, ''], 'the next press goes there')
  }
})

test('a page that is loaded again holds a failed turn to the place on its line', async (t) => {
  const w = world(t)
  w.net.restart(known('codex'), third)
  const s = await w.visit()
  await w.say(s, FIRST)
  await failed(w)
  s.leave()
  w.net.restart(moved(known('codex')), third)
  const page = await w.visit()
  await press(page, SECOND)
  assert.deepEqual([w.asks.length, panel(page)?.shown?.unseen], [1, ['t1']])
  // And at the same place it is one press, as it was.
  page.leave()
  w.net.restart(known('codex'), third)
  const back = await w.visit()
  await back.send(SUBJECT, NAME)
  await settle()
  assert.deepEqual([w.asks.length, panel(back)], [2, null])
})

test('where the server was the one to say that the place is another, it is not said a second time', async (t) => {
  const w = world(t)
  w.net.restart(known('codex'), third)
  const s = await w.visit()
  w.net.restart(moved(known('codex')), third)
  await press(s, FIRST)
  assert.match(s.now().notice!.says, /Nothing was sent/)
  assert.deepEqual([w.asks.length, s.now().draft], [0, FIRST])
  await s.send(SUBJECT, NAME)
  await settle()
  assert.equal(w.asks.length, 1)
})

test('the place is another, and the thread there has seen all of it: that is said once, and the next press goes', async (t) => {
  const w = world(t), there = moved(known('codex')), sees = { ...there, can: { ...there.can, account: true } }
  w.net.restart(sees, third)
  const first = await w.visit()
  await w.say(first, FIRST)
  answered(w, 'new', 'c'.repeat(32))
  await settle()
  first.leave()
  // This page is opened while it is at another place, and it comes back to the first.
  w.net.restart(known('codex'), third)
  const s = await w.visit()
  await after(w, sees, third)
  await press(s, SECOND)
  assert.deepEqual([messages(w, s).length, panel(s), s.now().draft], [1, null, SECOND])
  assert.match(s.now().notice!.says, /Where messages to Codex go has changed.*It goes to Codex\..*seen all of this conversation.*Nothing was sent/)
  await s.send(SUBJECT, NAME)
  await settle()
  assert.deepEqual([messages(w, s).length, s.now().draft, w.asks.at(-1)!.ask.thread?.id], [2, '', 'one'])
})

test('one that is chosen is shown with its place, so that takes no press more', async (t) => {
  const w = world(t)
  w.net.restart(known('codex'), third)
  const s = await w.visit()
  await after(w, known('codex'), moved(third))
  await s.ask()
  await pick(s, 'third-one')
  await press(s, FIRST)
  assert.equal(w.asks.length, 1)
})

test('what was ticked stays ticked where only the account is asked about', async (t) => {
  const { w, s, codex } = await placed(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  await agree(s)
  answered(w, 'new')
  await settle()
  await pick(s, 'codex')
  await press(s, 'And back.')
  s.along('t2', true)
  await settle()
  // The page has not heard that the program was started again, at the same place.
  w.net.restart(codex, third)
  await agree(s)
  assert.deepEqual([messages(w, s).length, panel(s)?.shown?.doubt, panel(s)?.ticks, panel(s)?.shown?.included], [2, true, ['t2'], ['t2']])
  await agree(s)
  assert.deepEqual([messages(w, s).at(-1)!.included, last(w).goOn], [['t2'], true])
})

test('a yes to leave turns out is for one place, and is asked again for another', async (t) => {
  const { w, s } = await placed(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  await agree(s)
  answered(w, 'new')
  await settle()
  await press(s, 'And on.')
  answered(w, 'resumed')
  await settle()
  assert.deepEqual([panel(s), messages(w, s).length], [null, 3], 'for the same one it holds')
  await after(w, known('codex'), moved(third))
  await press(s, 'And on again.')
  assert.deepEqual([panel(s)?.shown?.unseen, messages(w, s).length], [['t1', 't2', 't3'], 3])
})

test('a thread of before a start whose account nobody can tell is gone on with only on a yes, with the very text in sight', async (t) => {
  const { w, s, codex } = await placed(t)
  await after(w, codex, third)
  await press(s, SECOND)
  assert.deepEqual([messages(w, s).length, panel(s)?.shown?.doubt, panel(s)?.shown?.unseen, s.now().draft], [1, true, [], SECOND])
  s.stay()
  await settle()
  assert.deepEqual([messages(w, s).length, s.now().draft], [1, SECOND])
  await press(s, SECOND)
  const { shared } = panel(s)!.shown!
  await agree(s)
  assert.deepEqual([messages(w, s).length, last(w).goOn, w.asks.at(-1)!.ask.shared === shared, w.asks.at(-1)!.ask.thread?.id], [2, true, true, 'one'])
  answered(w, 'resumed')
  await settle()
  await press(s, 'And on.')
  assert.deepEqual([panel(s), messages(w, s).length, Object.hasOwn(last(w), 'goOn')], [null, 3, false], 'it is asked once, and what was answered is not said again')
})

test('where the account can be told nobody is asked, and it is one press', async (t) => {
  const { w, s, codex } = await placed(t, 'c'.repeat(32))
  await after(w, codex, third)
  await press(s, SECOND)
  assert.deepEqual([panel(s), messages(w, s).length, w.asks.at(-1)!.ask.thread?.id, w.asks.at(-1)!.ask.goOn], [null, 2, 'one', false])
})

test('or it is left for a new one: that has seen nothing, and all of it is shown before anything goes', async (t) => {
  const { w, s, codex } = await placed(t)
  await after(w, codex, third)
  await press(s, SECOND)
  await s.afresh()
  await settle()
  assert.deepEqual([messages(w, s).length, panel(s)?.shown?.thread, panel(s)?.shown?.unseen, panel(s)?.shown?.doubt, panel(s)?.ticks], [1, 'new', ['t1'], undefined, []])
  // Put away, it is shown again: nothing is left out in silence.
  s.stay()
  await press(s, SECOND)
  assert.deepEqual([panel(s)?.shown?.unseen, messages(w, s).length], [['t1'], 1])
  await agree(s)
  assert.deepEqual([messages(w, s).length, w.asks.at(-1)!.ask.thread, Object.hasOwn(last(w), 'goOn')], [2, null, false])
})

test('a try again in such a thread says so where it stands, and goes on by a press of its own', async (t) => {
  const { w, s, codex } = await placed(t)
  await press(s, SECOND)
  await failed(w)
  await after(w, codex, third)
  await s.retry()
  await settle()
  assert.deepEqual([w.asks.length, s.now().doubt, s.now().heard.turns.at(-1)!.answers.length], [2, 't2', 1])
  await s.retry(true)
  await settle()
  assert.deepEqual([w.asks.length, s.now().doubt, last(w).goOn, w.asks.at(-1)!.ask.goOn], [3, null, true, true])
  // Or a new thread takes the question away.
  await failed(w)
  await after(w, codex, third)
  await s.retry()
  await settle()
  assert.equal(s.now().doubt, 't2')
  await s.rethread()
  await settle()
  assert.equal(s.now().doubt, null)
  await s.retry()
  await settle()
  assert.deepEqual([w.asks.length, w.asks.at(-1)!.ask.thread], [4, null])
})

test('a message whose place changed is not tried again: its words are taken up as a new one, which is shown first', async (t) => {
  const { w, s } = await placed(t)
  await press(s, SECOND)
  assert.equal(strayed(s.now()), false)
  // The folder came to be another while the message was made ready, and the list says so from now on.
  const { state } = w.client
  let asked = 0
  w.client.state = async () => { asked++; const r = await state(); return r.ok ? { ...r, providers: (r.providers as { id: string }[]).map((p) => (p.id === 'codex' ? { ...p, scope: 'f'.repeat(32) } : p)) } : r }
  w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'place changed', words: 'Send it as a new message.' })
  await settle()
  assert.deepEqual([strayed(s.now()), asked], [true, 1])
  s.type('And this.')
  s.anewFrom()
  s.anewFrom()
  assert.equal(s.now().draft, `${SECOND}\n\nAnd this.`, 'before what was typed since, and once')
  const { length } = sends(w)
  await s.send(SUBJECT, NAME)
  await settle()
  assert.deepEqual([sends(w).length, panel(s) !== null], [length, true])
})

test('nor is one that failed at the place of before, and one that failed here is', async (t) => {
  const { w, s } = await placed(t)
  await press(s, SECOND)
  await failed(w)
  assert.equal(strayed(s.now()), false)
  await after(w, moved(known('codex')), third)
  await s.ask()
  assert.equal(strayed(s.now()), true)
  const script = world(t), o = await script.visit()
  await script.say(o, FIRST)
  await failed(script)
  assert.equal(strayed(o.now()), false, 'a script has no place on its lines')
})

test('a yes to go on in such a thread is not kept for a page that is loaded again', () => {
  const yes = { include: [], unseen: [], digest: 'd', goOn: true as const }
  const kept = decodeSending(encodeSending({ provider: 'x', message: 'm', text: 'x', subject: 's', label: 'l', base: 0, design: null, conversation: 'c', scope: 'a', along: yes }))!
  assert.deepEqual([kept.scope, kept.along], ['a', { include: [], unseen: [], digest: 'd' }])
})
