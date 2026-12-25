// Choosing who answers, in the page's own conversation and against the conversations themselves (talk/src):
// there and back again in one conversation, what the person sees and agrees to before anything crosses, and
// that nothing goes to anybody else, whatever happens meanwhile. Nobody real is asked.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { find, see } from '../../atlas/src/canvas/index.ts'
import type { Along } from '../../web/src/atlas/providers/providers.ts'
import { decodeChosen, decodeSending, encodeChosen, encodeSending } from '../../web/src/atlas/talk/kept.ts'
import type { Session } from '../../web/src/atlas/talk/session.ts'
import { idle } from '../../web/src/atlas/talk/sight.ts'
import { FIRST, known, SECOND, settle, SUBJECT, world } from './atlas-talk-help.ts'

const NAME = 'Tests on #12'
/** Two that no file of the page has heard of. The last gives words only. */
const third = { id: 'third-one', name: 'Third', kind: 'model' as const, at: 'Elsewhere', model: 'third-3', goes: 'It goes to Third.', can: { propose: true, stop: true, resume: true } }
const plain = { id: 'plain-one', name: 'Plain', kind: 'model' as const, at: 'Elsewhere', model: null, goes: 'It goes to Plain.', can: { stop: false, resume: false } }
type World = ReturnType<typeof world>
const begun = async (t: TestContext, ...all: Parameters<World['net']['restart']>) => {
  const w = world(t)
  w.net.restart(...(all.length ? all : ['codex', third, plain]))
  const s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  await settle()
  return { w, s }
}
const sends = (w: World) => w.net.posts.filter((p) => p.do === 'send')
const messages = (w: World, s: Session) => w.journal(s).flatMap((l) => (l.kind === 'message' ? [l] : []))
const panel = (s: Session) => s.now().choice.crossing
const pick = async (s: Session, id: string) => { s.choose(id); await settle() }
/** Types it and presses Send, which shows what goes along where that is due. */
const press = async (s: Session, text: string) => { s.type(text); await s.send(SUBJECT, NAME); await settle() }
const agree = async (s: Session) => { await s.agree(); await settle() }
const along = async (s: Session, turn: string, on = true) => { s.along(turn, on); await settle() }

test('there and back again in one conversation: each gets what it was shown to get, and the design stays', async (t) => {
  const { w, s } = await begun(t), talk = s.now().current, pieces = see(s.now().design!).length
  assert.ok(pieces > 0)
  await pick(s, 'third-one')
  assert.deepEqual([sends(w).length, w.asks.length, s.now().missed], [1, 1, { by: 'third-one', turns: ['t1'] }], 'a choice sends nothing')
  await press(s, SECOND)
  assert.deepEqual([sends(w).length, panel(s)?.shown?.unseen, panel(s)?.ticks, panel(s)?.shown?.thread], [1, ['t1'], [], 'new'], 'none is ticked for them')
  await along(s, 't1')
  const { shared } = panel(s)!.shown!
  assert.ok(shared!.includes(FIRST) && shared!.endsWith(SECOND))
  await agree(s)
  assert.equal(w.asks.at(-1)!.ask.shared, shared, 'what goes is what was in sight')
  w.give()
  await settle()

  await pick(s, 'codex')
  assert.deepEqual(s.now().missed?.turns, ['t2'])
  await press(s, 'And back.')
  assert.equal(panel(s)?.shown?.thread, 'resumed')
  await agree(s)
  assert.ok(!w.asks.at(-1)!.ask.shared.includes(SECOND), 'without a tick it stays out')
  w.give()
  await settle()
  assert.deepEqual(messages(w, s).map((l) => [l.provider, l.included ?? []]), [['codex', []], ['third-one', ['t1']], ['codex', []]])
  assert.deepEqual([s.now().current, s.now().heard.turns.map((x) => x.provider)], [talk, ['codex', 'third-one', 'codex']])
  assert.ok(see(s.now().design!).length >= pieces)

  // One yes to leaving it out holds for the next message on this page.
  const { length } = sends(w)
  await press(s, 'And on.')
  assert.deepEqual([panel(s), messages(w, s).length], [null, 4])
  assert.ok(sends(w).length > length)
})

test('what was to go along and did not get there is not left out in silence', async (t) => {
  const { w, s } = await begun(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  await along(s, 't1')
  await agree(s)
  w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
  await settle()
  const { length } = messages(w, s)
  await press(s, 'Once more, then.')
  assert.deepEqual([messages(w, s).length, panel(s)?.shown?.unseen.includes('t1'), s.now().draft], [length, true, 'Once more, then.'])
})

test('not now sends nothing, and the words and the choice stay', async (t) => {
  const { w, s } = await begun(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  s.stay()
  await settle()
  assert.deepEqual([panel(s), s.now().draft, s.now().choice.to, sends(w).length, w.asks.length], [null, SECOND, 'third-one', 1, 1])
  await agree(s)
  assert.equal(sends(w).length, 1, 'there is nothing left to say yes to')
  await w.pass()
  assert.equal(sends(w).length, 1)
})

test('what changes while it is looked at makes the text an old one, and only the new one can go', async (t) => {
  const changes: [string, (s: Session) => void][] = [
    ['the words', (s) => s.type('Something else.')],
    ['the picked piece', (s) => s.pick(see(s.now().design!)[0]!.id)],
    ['the subject', (s) => s.regards('p/demo', 'The whole project')],
  ]
  for (const [what, to] of changes) {
    const { w, s } = await begun(t)
    await pick(s, 'third-one')
    await press(s, SECOND)
    await along(s, 't1')
    const was = panel(s)!.shown!.digest
    to(s)
    await s.agree()
    assert.equal(sends(w).length, 1, `${what}: the old text does not go`)
    await w.pass()
    const is = panel(s)!
    assert.deepEqual([is.asked, is.ticks], [null, ['t1']], what)
    assert.notEqual(is.shown!.digest, was, what)
    const { shared } = is.shown!
    await agree(s)
    assert.equal(w.asks.at(-1)!.ask.shared, shared, what)
  }
})

test('without words there is no text and no yes, and what was ticked waits for them', async (t) => {
  const { w, s } = await begun(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  await along(s, 't1')
  s.type('')
  await w.pass()
  assert.deepEqual([panel(s)?.shown?.shared, panel(s)?.ticks], [null, ['t1']])
  await agree(s)
  assert.equal(sends(w).length, 1)
  s.type(SECOND)
  await w.pass()
  await agree(s)
  assert.deepEqual([messages(w, s).at(-1)!.included, s.now().draft], [['t1'], ''])
})

test('a choice while an answer is written moves nobody: it ends with who writes it, and the next message is the other one\'s', async (t) => {
  const { w, s } = await begun(t)
  await press(s, SECOND)
  await settle()
  w.give(2)
  await settle()
  const [, going] = w.asks
  await pick(s, 'third-one')
  s.type('Then this.')
  await s.send(SUBJECT, NAME)
  await settle()
  assert.deepEqual([sends(w).length, panel(s), w.asks.length], [2, null, 2], 'nothing goes while it is written')
  w.give()
  await settle()
  assert.deepEqual([s.now().heard.turns.at(-1)!.provider, s.now().heard.turns.at(-1)!.answers.at(-1)!.state], ['codex', 'done'])
  assert.deepEqual([s.now().choice.to, s.now().missed?.turns], ['third-one', ['t1', 't2']], 'and it is counted among what was not seen')
  await press(s, 'Then this.')
  await agree(s)
  // Whatever the one before still says is let in nowhere.
  const { line } = s.now().heard
  going!.tell.event(99, { type: 'say', text: 'late' })
  await settle()
  assert.equal(s.now().heard.line, line)
  assert.equal(messages(w, s).at(-1)!.provider, 'third-one')
})

test('a try again is with who had the message, whoever is chosen for the next one', async (t) => {
  const { w, s } = await begun(t)
  await press(s, SECOND)
  w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
  await settle()
  await pick(s, 'third-one')
  w.rest()
  await s.retry()
  await settle()
  const last = w.net.posts.findLast((p) => p.do === 'retry')
  assert.equal(last?.provider, 'codex')
  assert.deepEqual([w.asks.length, s.now().choice.to, s.now().heard.turns.at(-1)!.provider], [3, 'third-one', 'codex'])
})

test('a page that is loaded again has the choice and the words, and asks anew what goes along', async (t) => {
  const { w, s } = await begun(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  await along(s, 't1')
  s.leave()
  const again = await w.visit()
  assert.deepEqual([again.now().choice.to, panel(again), again.now().draft, again.now().who?.provider], ['third-one', null, SECOND, 'third-one'])
  assert.deepEqual([again.now().missed?.turns, sends(w).length], [['t1'], 1])
  await again.send(SUBJECT, NAME)
  await settle()
  assert.deepEqual(panel(again)?.ticks, [], 'no yes is taken over')
  // The choice was for that conversation, and not for the next.
  again.stay()
  again.fresh()
  assert.deepEqual([again.now().choice.to, again.now().who?.provider], [null, 'codex'])
})

test('a message with a yes whose end is not known is sent again as the same one, with the same yes', async (t) => {
  for (const lose of ['before', 'answer'] as const) {
    const { w, s } = await begun(t)
    await pick(s, 'third-one')
    await press(s, SECOND)
    await along(s, 't1')
    w.net.ears.forEach((e) => { e.ears.line = () => {} })
    w.net.lose = lose
    await agree(s)
    assert.equal(s.now().post?.state, 'unknown', lose)
    s.leave()
    const again = await w.visit()
    if (lose === 'before') await again.resend()
    await settle()
    assert.deepEqual([messages(w, again).length, again.now().sending, again.now().draft], [2, null, ''], lose)
    assert.deepEqual([messages(w, again).at(-1)!.provider, messages(w, again).at(-1)!.included], ['third-one', ['t1']], lose)
    const [a, b] = sends(w).slice(1)
    if (b) assert.deepEqual([b.message, b.digest, b.include], [a!.message, a!.digest, a!.include])
  }
})

test('more was said meanwhile: the yes was to another list, so nothing goes and the new one is shown', async (t) => {
  const { w, s } = await begun(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  // Another tab, whose lines have not come yet.
  w.net.ears.forEach((e) => { e.ears.line = () => {} })
  w.net.talk.ask({ do: 'send', project: 'demo', conversation: s.now().current, provider: 'codex', subject: SUBJECT, label: NAME, base: 0, text: FIRST, message: 'e1' })
  w.give()
  await agree(s)
  assert.deepEqual([messages(w, s).map((l) => l.provider), panel(s)?.shown?.unseen, s.now().draft], [['codex', 'codex'], ['t1', 't2'], SECOND])
})

test('another choice takes what was ticked with it, and an answer for the one before counts for nothing', async (t) => {
  const { w, s } = await begun(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  await along(s, 't1')
  w.net.held = []
  s.along('t1', false)
  s.choose('plain-one')
  const late = w.net.held
  w.net.held = null
  for (const go of late) go()
  await settle()
  assert.deepEqual([panel(s), s.now().missed], [null, { by: 'plain-one', turns: ['t1'] }])
  await press(s, SECOND)
  assert.deepEqual(panel(s)?.ticks, [])
  await agree(s)
  assert.equal(messages(w, s).at(-1)!.provider, 'plain-one')
})

test('one that leaves the list stays chosen and gets nothing, and nobody gets it in their place', async (t) => {
  const { w, s } = await begun(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  w.net.restart('codex', plain)
  await w.pass()
  assert.deepEqual([s.now().who, idle(s.now())], [{ provider: 'third-one', ready: false, why: 'third-one is not here any more.' }, true])
  await agree(s)
  s.stay()
  await press(s, SECOND)
  assert.deepEqual([messages(w, s).length, s.now().draft, w.asks.length], [1, SECOND, 1])
  // What it said is still there to be read, and the one who was there before goes on.
  // Its thread is of before the restart, and whose account that is on nobody can tell: that is asked, and no turn is.
  await pick(s, 'codex')
  await press(s, SECOND)
  assert.deepEqual([panel(s)?.shown?.unseen, panel(s)?.shown?.doubt, messages(w, s).length], [[], true, 1])
  await agree(s)
  assert.deepEqual(messages(w, s).map((l) => l.provider), ['codex', 'codex'])
})

test('one that is not ready can be chosen and is not sent to', async (t) => {
  const { w, s } = await begun(t), { state } = w.client
  w.client.state = async () => {
    const r = await state()
    return r.ok ? { ...r, providers: (r.providers as { id: string }[]).map((p) => (p.id === 'third-one' ? { ...p, ready: false, why: 'Sign in first.' } : p)) } : r
  }
  await s.ask()
  await pick(s, 'third-one')
  assert.deepEqual(s.now().who, { provider: 'third-one', ready: false, why: 'Sign in first.' })
  await press(s, SECOND)
  await agree(s)
  assert.deepEqual([sends(w).length, panel(s), s.now().draft], [1, null, SECOND])
})

test('a choice before the first message begins the conversation with that one, and nothing is asked along', async (t) => {
  const w = world(t)
  w.net.restart('codex', third)
  const s = await w.visit()
  await pick(s, 'third-one')
  assert.deepEqual([w.net.posts.length, s.now().missed], [0, null])
  await press(s, FIRST)
  assert.deepEqual([panel(s), w.net.posts.map((p) => [p.do, p.provider])], [null, [['start', 'third-one'], ['send', 'third-one']]])
  assert.equal(messages(w, s)[0]!.provider, 'third-one')
})

test('two pages on one conversation each keep their own choice, and see what the other said', async (t) => {
  const { w, s } = await begun(t), two = await w.visit()
  await pick(s, 'third-one')
  assert.equal(two.now().choice.to, null)
  await press(two, 'From the other page.')
  w.give()
  await settle()
  assert.deepEqual([messages(w, s).at(-1)!.provider, s.now().choice.to, s.now().missed?.turns], ['codex', 'third-one', ['t1', 't2']])
  await press(s, SECOND)
  assert.deepEqual(panel(s)?.shown?.unseen, ['t1', 't2'])
})

test('a stop in the design is the turn\'s own, whoever is chosen', async (t) => {
  const { w, s } = await begun(t)
  await press(s, SECOND)
  w.give(2)
  await settle()
  await pick(s, 'third-one')
  await s.stop()
  await settle()
  const { turn, answers } = s.now().heard.turns.at(-1)!
  assert.deepEqual([answers.at(-1)!.state, find(s.now().design!.turns, turn)?.end], ['cancelled', 'cancelled'])
})

test('one that left the list as the person said yes: another is chosen, and the same conversation goes on', async (t) => {
  const { w, s } = await begun(t)
  await pick(s, 'third-one')
  await press(s, SECOND)
  w.net.restart('codex', plain)
  await agree(s)
  await w.pass()
  await s.ask()
  await pick(s, 'codex')
  assert.deepEqual([s.now().shut, s.now().draft], [null, SECOND])
  await press(s, SECOND)
  assert.equal(panel(s)?.shown?.doubt, true)
  await agree(s)
  assert.deepEqual(messages(w, s).map((l) => l.provider), ['codex', 'codex'])
})

test('a try again of one that left the list shuts nothing', async (t) => {
  const { w, s } = await begun(t)
  await press(s, SECOND)
  w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
  await settle()
  await pick(s, 'third-one')
  w.net.restart(third, plain)
  await w.pass()
  w.rest()
  await s.retry()
  await settle()
  assert.deepEqual([s.now().shut, s.now().who?.provider, s.now().who?.ready], [null, 'third-one', true])
})

test('a yes that was refused counts for nothing after it', async (t) => {
  const { w, s } = await begun(t)
  await press(s, 'Two.')
  w.give()
  await settle()
  await pick(s, 'third-one')
  await press(s, SECOND)
  // Another tab lets the second one go along, and its lines come late.
  const at = { project: 'demo', conversation: s.now().current, provider: 'third-one', subject: SUBJECT, label: NAME, base: 0, text: 'From the other tab.', include: ['t2'] }
  const ears = [...w.net.ears].map((e) => [e, e.ears.line] as const), late: string[] = []
  for (const [e] of ears) e.ears.line = (x) => void late.push(x)
  const { digest } = w.net.talk.ask({ do: 'preview', ...at })
  w.net.talk.ask({ do: 'send', ...at, message: 'e1', unseen: ['t1', 't2'], digest })
  w.give()
  await agree(s)
  for (const [e, line] of ears) { e.ears.line = line; for (const x of late) line(x) }
  await w.pass(200)
  assert.deepEqual([panel(s)?.shown?.unseen, messages(w, s).length], [['t1'], 3])
  await along(s, 't1')
  s.stay()
  await s.send(SUBJECT, NAME)
  await settle()
  assert.deepEqual([messages(w, s).length, panel(s)?.shown?.unseen], [3, ['t1']])
})

test('an answer that is being written is not lost because the one chosen for the next message has gone', async (t) => {
  const { w, s } = await begun(t), { state } = w.client
  await press(s, SECOND)
  w.give(1)
  await settle()
  await pick(s, 'third-one')
  w.client.state = async () => { const r = await state(); return r.ok ? { ...r, providers: (r.providers as { id: string }[]).filter((p) => p.id !== 'third-one') } : r }
  await s.ask()
  await settle()
  assert.deepEqual([idle(s.now()), find(s.now().design!.turns, 't2')?.why], [false, null])
  w.give()
  await settle()
  assert.equal(idle(s.now()), true, 'after it, somebody has to be chosen')
})

test('a refusal is of the one that was asked, and not of the one that is chosen', async (t) => {
  for (const what of ['retry', 'new thread']) {
    const { w, s } = await begun(t), { post } = w.client
    await press(s, SECOND)
    w.asks.at(-1)!.tell.ended({ how: 'failed', problem: 'no room', words: 'No room.' })
    await settle()
    await pick(s, 'third-one')
    w.rest()
    w.client.post = async (b) => ((b as { do: string }).do === what ? { ok: false, code: 'nobody', error: 'Sign in to Codex.' } : post(b))
    await (what === 'retry' ? s.retry() : s.rethread())
    await settle()
    assert.deepEqual(s.now().list!.all.map((p) => [p.id, p.ready]), [['codex', false], ['third-one', true], ['plain-one', true]], what)
  }
})

test('a page where nobody chose leaves the choice of another page alone', async (t) => {
  const { w, s } = await begun(t), two = await w.visit()
  await pick(s, 'third-one')
  await w.pass()
  two.type('x')
  await w.pass()
  assert.equal((await w.visit()).now().choice.to, 'third-one')
  s.fresh()
  s.resume(two.now().current!)
  assert.equal((await w.visit()).now().choice.to, null, 'and takes away its own')
})

test('what is looked at is about what is selected by then', async (t) => {
  const { w, s } = await begun(t)
  w.net.held = []
  s.choose('third-one')
  s.type(SECOND)
  void s.send(SUBJECT, NAME)
  await settle()
  s.regards('p/demo', 'The whole project')
  const go = w.net.held
  w.net.held = null
  for (const g of go) g()
  await settle()
  assert.ok(panel(s)!.shown!.shared!.includes('The whole project'))
})

test('what is kept of a choice and of a yes is read back whole, or not at all', () => {
  const chosen = { conversation: 'c', to: 'third-one' }
  assert.deepEqual(decodeChosen(encodeChosen(chosen)), chosen)
  for (const bad of ['', '{}', '{"conversation":1,"to":"a"}', '{"conversation":null,"to":"none"}', '[]']) assert.equal(decodeChosen(bad), null, bad)
  const yes: Along = { include: ['t1'], unseen: ['t1'], digest: 'd' }
  const sending = { provider: known('codex').id, message: 'm', text: 'x', subject: 's', label: 'l', base: 0, design: null, conversation: 'c', along: yes }
  assert.deepEqual(decodeSending(encodeSending(sending)), sending)
  assert.equal(decodeSending(JSON.stringify({ ...sending, along: { ...yes, include: [1] } })), null)
  assert.equal(decodeSending(JSON.stringify({ ...sending, along: { ...yes, digest: null } })), null)
})
