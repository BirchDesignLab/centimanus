// Whom a yes was for, and where. The same name may be another place after a restart, and a thread that was kept may
// be of another account. The server says so (`scope`, `account not known`); these hold what the page does then.
// The refusals here are made by the test, in the form that `talk/README.md` gives them.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { decodeSending, encodeSending } from '../../web/src/atlas/talk/kept.ts'
import type { Session } from '../../web/src/atlas/talk/session.ts'
import { FIRST, SECOND, settle, SUBJECT, world } from './atlas-talk-help.ts'

const NAME = 'Tests on #12', A = 'a'.repeat(32), B = 'b'.repeat(32)
const third = { id: 'third-one', name: 'Third', kind: 'model' as const, at: 'Elsewhere', model: 'third-3', goes: 'It goes to Third.', can: { propose: true, stop: true, resume: true } }
type World = ReturnType<typeof world>
type Fields = Record<string, unknown>

/** Each has a scope by its id, and is refused where another is named. `doubted`: whose kept thread cannot be checked. */
const placed = async (t: TestContext) => {
  const w = world(t), scopes: Record<string, string> = { codex: A, 'third-one': A }, doubted = new Set<string>()
  w.net.restart('codex', third)
  const { state, post } = w.client
  w.client.state = async () => {
    const r = await state()
    return r.ok ? { ...r, providers: (r.providers as { id: string }[]).map((p) => ({ ...p, scope: scopes[p.id] })) } : r
  }
  const refused: Fields[] = []
  w.client.post = async (body) => {
    const b = body as Fields, id = b.provider as string, { scope, goOn, ...rest } = b
    const no = (code: string, more: object = {}) => { w.net.posts.push(b); refused.push(b); return { ok: false as const, code, error: 'So it is.', ...more } }
    if (id !== undefined && scope !== scopes[id]) return no('other provider')
    if (b.do === 'new thread') doubted.delete(id)
    if ((b.do === 'send' || b.do === 'retry') && doubted.has(id) && goOn !== true) return no('account not known')
    if (goOn === true) doubted.delete(id)
    const r = await post(rest)
    Object.assign(w.net.posts.at(-1)!, b)
    return r.ok && b.do === 'preview' && doubted.has(id) && r.thread === 'resumed' ? { ...r, account: 'not known' } : r
  }
  const s = await w.visit()
  await w.say(s, FIRST)
  w.asks[0]!.tell.thread('new', { id: 'one', createdAt: 1, tool: 1 }, { model: 'm', effort: 'low', version: '1' })
  w.give()
  await settle()
  return { w, s, scopes, doubted, refused }
}
const messages = (w: World, s: Session) => w.journal(s).flatMap((l) => (l.kind === 'message' ? [l] : []))
const panel = (s: Session) => s.now().choice.crossing
const press = async (s: Session, text: string) => { s.type(text); await s.send(SUBJECT, NAME); await settle() }
const agree = async (s: Session) => { await s.agree(); await settle() }

test('every request names the place it is for, as the list has it', async (t) => {
  const { w, s } = await placed(t)
  s.choose('third-one')
  await settle()
  await press(s, SECOND)
  await agree(s)
  w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
  await settle()
  w.rest()
  await s.retry()
  await s.rethread()
  await settle()
  const named = w.net.posts.filter((p) => p.provider !== undefined)
  assert.deepEqual([...new Set(named.map((p) => p.do))].sort(), ['new thread', 'preview', 'retry', 'send', 'start'])
  assert.ok(named.every((p) => p.scope === A))
})

test('a yes is for the place that was shown: where that is another by then, nothing goes', async (t) => {
  const { w, s, scopes } = await placed(t)
  s.choose('third-one')
  await settle()
  await press(s, SECOND)
  s.along('t1', true)
  await settle()
  // The page has not heard of it: the server refuses, and nothing is written.
  scopes['third-one'] = B
  await agree(s)
  assert.deepEqual([messages(w, s).length, s.now().draft, w.asks.length], [1, SECOND, 1])
  await press(s, SECOND)
  assert.deepEqual([panel(s)?.ticks, messages(w, s).length], [[], 1], 'it is shown again, with nothing ticked')
  await agree(s)
  assert.deepEqual([messages(w, s).at(-1)!.included, w.net.posts.at(-1)!.scope], [[], B])
})

test('the page hears of another place while the text is in sight: the text is an old one at once', async (t) => {
  const { w, s, scopes } = await placed(t)
  s.choose('third-one')
  await settle()
  await press(s, SECOND)
  const { asks } = s.now().choice
  scopes['third-one'] = B
  await s.ask()
  await s.agree()
  assert.deepEqual([messages(w, s).length, s.now().choice.asks > asks], [1, true])
  await w.pass()
  assert.equal(panel(s)?.asked, null)
  await agree(s)
  assert.equal(messages(w, s).length, 2)
})

test('a message with nothing unseen goes to no other place either, nor does one that is sent again', async (t) => {
  const { w, s, scopes } = await placed(t)
  scopes.codex = B
  await press(s, SECOND)
  assert.deepEqual([messages(w, s).length, s.now().draft, s.now().shut], [1, SECOND, null])
  await press(s, SECOND)
  assert.equal(messages(w, s).length, 2, 'the list was asked for again, and shows where it goes')
  w.give()
  await settle()
  w.net.lose = 'before'
  await press(s, 'Third of all.')
  assert.equal(s.now().post?.state, 'unknown')
  scopes.codex = A
  await s.ask()
  await s.resend()
  await settle()
  assert.deepEqual([messages(w, s).length, s.now().draft, w.net.posts.at(-1)!.scope], [2, 'Third of all.', B])
})

test('a yes to leave turns out is for one place, and is asked again for another', async (t) => {
  const { w, s, scopes } = await placed(t)
  s.choose('third-one')
  await settle()
  await press(s, SECOND)
  await agree(s)
  w.give()
  await settle()
  await press(s, 'And on.')
  w.give()
  await settle()
  assert.deepEqual([panel(s), messages(w, s).length], [null, 3], 'for the same one it holds')
  scopes['third-one'] = B
  await s.ask()
  await press(s, 'And on again.')
  assert.deepEqual([panel(s)?.shown?.unseen.includes('t1'), messages(w, s).length], [true, 3])
})

test('a thread whose account cannot be checked is gone on with only on a yes, with the very text in sight', async (t) => {
  const { w, s, doubted } = await placed(t)
  doubted.add('codex')
  await press(s, SECOND)
  assert.deepEqual([messages(w, s).length, panel(s)?.shown?.doubt, panel(s)?.shown?.unseen, s.now().draft], [1, true, [], SECOND])
  s.stay()
  await settle()
  assert.deepEqual([messages(w, s).length, s.now().draft], [1, SECOND])
  await press(s, SECOND)
  const { shared } = panel(s)!.shown!
  await agree(s)
  assert.deepEqual([messages(w, s).length, w.net.posts.at(-1)!.goOn, w.asks.at(-1)!.ask.shared === shared, w.asks.at(-1)!.ask.thread?.id], [2, true, true, 'one'])
  w.asks.at(-1)!.tell.thread('resumed', { id: 'one', createdAt: 1, tool: 1 }, { model: 'm', effort: 'low', version: '1' })
  w.give()
  await settle()
  await press(s, 'And on.')
  assert.deepEqual([panel(s), messages(w, s).length, Object.hasOwn(w.net.posts.at(-1)!, 'goOn')], [null, 3, false], 'it is asked once, and what was answered is not said again')
})

test('or it is left for a new one: that has seen nothing, and all of it is shown before anything goes', async (t) => {
  const { w, s, doubted } = await placed(t)
  doubted.add('codex')
  await press(s, SECOND)
  await s.afresh()
  await settle()
  assert.deepEqual([messages(w, s).length, panel(s)?.shown?.thread, panel(s)?.shown?.unseen, panel(s)?.shown?.doubt, panel(s)?.ticks], [1, 'new', ['t1'], undefined, []])
  // Put away, it is shown again: nothing is left out in silence.
  s.stay()
  await press(s, SECOND)
  assert.deepEqual([panel(s)?.shown?.unseen, messages(w, s).length], [['t1'], 1])
  await agree(s)
  assert.deepEqual([messages(w, s).length, w.asks.at(-1)!.ask.thread, Object.hasOwn(w.net.posts.at(-1)!, 'goOn')], [2, null, false])
})

test('a try again in such a thread says so where it stands, and goes on by a press of its own', async (t) => {
  const { w, s, doubted } = await placed(t)
  await press(s, SECOND)
  w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
  await settle()
  w.rest()
  doubted.add('codex')
  await s.retry()
  await settle()
  assert.deepEqual([w.asks.length, s.now().doubt, s.now().heard.turns.at(-1)!.answers.length], [2, 't2', 1])
  await s.retry(true)
  await settle()
  assert.deepEqual([w.asks.length, s.now().doubt, w.net.posts.at(-1)!.goOn], [3, null, true])
})

test('a yes to go on in such a thread is not kept for a page that is loaded again', () => {
  const yes = { include: [], unseen: [], digest: 'd', goOn: true as const }
  const kept = decodeSending(encodeSending({ provider: 'x', message: 'm', text: 'x', subject: 's', label: 'l', base: 0, design: null, conversation: 'c', scope: A, along: yes }))!
  assert.deepEqual([kept.scope, kept.along], [A, { include: [], unseen: [], digest: 'd' }])
})
