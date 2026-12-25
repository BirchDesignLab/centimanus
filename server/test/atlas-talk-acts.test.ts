// What a press on the page's thread or canvas does, and what it must not do: who a message is for, two presses
// that were meant as one, a stop while something else is out, what the design took of an answer, and what the
// page does when the server is away, or cannot write.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { canKeep, choices, find, keep, remove, retry, see, set, standing, told, undo } from '../../atlas/src/canvas/index.ts'
import { createClient } from '../../web/src/atlas/talk/client.ts'
import type { Source } from '../../web/src/atlas/talk/client.ts'
import { running, took } from '../../web/src/atlas/talk/lines.ts'
import { DOUBLE_MS, WAITS } from '../../web/src/atlas/talk/session.ts'
import type { Session } from '../../web/src/atlas/talk/session.ts'
import { atItsEnd, held, idle, keyIn, mapHears, pickedIn, sessions, stepsOf, talking } from '../../web/src/atlas/talk/sight.ts'
import { LONGEST, stateWords, unfit } from '../../web/src/atlas/talk/words.ts'
import { FIRST, SECOND, settle, SUBJECT, state as answersAs, world } from './atlas-talk-help.ts'

type World = ReturnType<typeof world>
const ids = (s: Session) => see(s.now().design!).map((p) => p.id)
const last = (s: Session) => s.now().heard.turns.at(-1)!.answers.at(-1)!
/** What the thread says of the newest answer. */
const says = (s: Session) => { const t = s.now().heard.turns.at(-1)!; return stateWords(last(s), took(s.now().design, t.turn, last(s))) }
const did = (w: World, what: string) => w.net.posts.filter((p) => p.do === what).length
/** What the canvas does for a Cancel and for a Retry: the design first, then the word. */
const cancel = (s: Session, turn = 't1') => {
  const { attempt } = s.now().design!.turns.turns.find((x) => x.turn === turn)!
  s.change((d) => told(d, { turn, attempt, what: 'cancelled' }))
  return s.stopped(turn, attempt)
}
const askAgain = (s: Session, turn = 't1') => {
  s.change((d) => retry(d, turn))
  return s.retried(turn, s.now().design!.turns.turns.find((x) => x.turn === turn)!.attempt)
}
/** Each attempt, with the revision it was written for. */
const revisions = (w: World, s: Session) => w.journal(s).flatMap((l) => (l.kind === 'event' && l.event.type === 'open' ? [[l.event.turn, l.event.attempt, l.event.base]] : []))
const broken = { how: 'broken off', problem: 'child died', words: 'It stopped.' } as const

test('a message goes to who was shown as the person pressed, and to nobody else', async (t) => {
  const w = world(t), s = await w.visit()
  w.net.restart('codex')
  await w.say(s, FIRST)
  assert.deepEqual([w.asks.length, fs.readdirSync(w.dir).length], [0, 0], 'nothing was asked, and no conversation begun')
  assert.deepEqual([s.now().draft, s.now().sending, s.now().shut, s.now().current], [FIRST, null, null, null])
  assert.match(s.now().notice!.says, /now Codex answers. Nothing was sent/)
  assert.deepEqual([s.now().who?.provider, s.now().notice?.way], ['codex', null], 'the head says who it is now')
  await w.pass()
  assert.equal(w.asks.length, 0, 'it is sent by another press alone')
  await s.send(SUBJECT, 'Tests')
  await settle()
  assert.deepEqual([w.asks.length, s.now().heard.provider], [1, 'codex'])
  assert.deepEqual(w.net.posts.filter((p) => p.do === 'start' || p.do === 'send').map((p) => p.provider), ['offline', 'codex', 'codex'])
})

test('who answers is asked again when the thread opens and when a stream opens', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  w.net.restart('codex')
  assert.equal(s.now().who?.provider, 'offline')
  await w.pass()
  assert.deepEqual([s.now().list?.first, s.now().who?.provider, s.now().who?.ready], ['codex', 'offline', false], 'by the stream that opened, and nobody takes the place of who it is with')
  w.net.restart('offline')
  await s.ask()
  assert.deepEqual([s.now().list?.first, s.now().who?.ready], ['offline', true], 'by the thread that opened')
  // An answer that took longer than the next one does not count.
  const { state } = w.client, late: (() => void)[] = []
  w.client.state = async () => { await new Promise<void>((go) => late.push(go)); return answersAs('codex') }
  const slow = s.ask()
  w.client.state = state
  await s.ask()
  late[0]!()
  await slow
  assert.deepEqual([s.now().list?.first, s.now().who?.ready], ['offline', true])
  // One that is sent again after a change is for whom it was sent, and they are not here any more.
  s.fresh()
  w.net.lose = 'before'
  await w.say(s, SECOND)
  w.net.restart('codex')
  await s.resend()
  assert.deepEqual([w.asks.length, s.now().draft], [1, SECOND])
})

test('a second press where Stop stood asks for nothing', async (t) => {
  // The canvas sees to its own buttons (Act.tsx), so what it says is an act.
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give(3)
  await s.stop()
  assert.equal(standing(s.now().design!).state, 'cancelled')
  w.page.now += DOUBLE_MS - 1
  await s.retry()
  assert.deepEqual([did(w, 'retry'), w.asks.length, s.now().notice, s.now().asking], [0, 1, null, null])
  assert.equal(standing(s.now().design!).state, 'cancelled', 'and the design is not told that it was')
  w.page.now += 1
  await s.retry()
  assert.deepEqual([did(w, 'retry'), w.asks.length], [1, 2])
  // An end that came by itself counts as well: a button that has just come is not pressed on purpose.
  w.asks.at(-1)!.tell.ended(broken)
  await s.retry()
  assert.equal(did(w, 'retry'), 1)
  await askAgain(s)
  assert.deepEqual([did(w, 'retry'), w.asks.length], [2, 3], 'an act of the canvas is one')
  await s.stop()
  // What is typed does not go out with the press that stopped the answer.
  s.type('Not yet')
  await s.send(SUBJECT, 'Tests')
  assert.equal(did(w, 'send'), 1)
  // A clock that was put back holds nobody up.
  w.page.now -= 60_000
  await s.send(SUBJECT, 'Tests')
  assert.equal(did(w, 'send'), 2)
})

test('the thread says what the design took of an answer: nothing of one written for another revision', async (t) => {
  // Acceptance step 4: an older revision that is delivered after a newer one.
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  s.change(keep)
  await w.say(s, SECOND)
  assert.equal(w.net.posts.at(-1)!.base, 1)
  w.give()
  assert.equal(says(s), 'Whole, with 6 changes to the design')
  const design = JSON.stringify(see(s.now().design!)), where = { project: 'demo', conversation: s.now().current }
  w.net.talk.ask({ do: 'send', ...where, provider: 'offline', message: 'elsewhere', subject: SUBJECT, label: 'x', base: 0, text: FIRST })
  w.give()
  assert.equal(last(s).state, 'done')
  assert.equal(JSON.stringify(see(s.now().design!)), design, 'the design is as it was')
  assert.match(says(s), /another revision than the one you kept. Nothing of it is in the design. Ask for it anew/)
  // The next one is written for the kept one again, and counts.
  await w.say(s, 'put one')
  w.asks.at(-1)!.tell.event(1, { type: 'propose', ops: [{ op: 'put', id: 'extra', kind: 'text', box: { x: 0, y: 0, w: 4, h: 2 }, texts: { text: 'More' } }] })
  w.asks.at(-1)!.tell.ended({ how: 'done', last: 1 })
  assert.deepEqual([says(s), ids(s).includes('extra')], ['Whole, with 1 change to the design', true])
})

test('after a retry nothing of the attempt before it, or of an older revision, comes in, and what was done by hand stays', async (t) => {
  // Acceptance step 4, with a retry: two answers with their revisions, a hand edit after them, a retry, then the strays.
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  s.change(keep)
  await w.say(s, SECOND)
  w.give(5)
  w.asks[1]!.tell.ended(broken)
  s.change((d) => set(d, 'newer', 'text', 'By my hand'))
  w.rest()
  await s.retry()
  w.give(3)
  assert.deepEqual(revisions(w, s), [['t1', 0, 0], ['t2', 0, 1], ['t2', 1, 1]])

  const stray = (id: string) => ({ type: 'propose', ops: [
    { op: 'put', id, kind: 'text', box: { x: 0, y: 0, w: 4, h: 2 }, texts: { text: 'A stray' } }, { op: 'set', id: 'newer', field: 'text', to: 'A stray' }, { op: 'set', id: 'title', field: 'text', to: 'A stray' }] })
  // That something came late is counted, and nothing else is.
  const here = () => JSON.stringify([see(s.now().design!), choices(s.now().design!), standing(s.now().design!), s.now().design!.mine, s.now().heard.turns], (k, v: unknown) => (k === 'late' ? 0 : v))
  const was = here(), written = w.journal(s).length
  // Whoever answers is late with both. They are not written, so no page is told.
  for (const [i, seq] of [[0, w.asks[0]!.at + 1], [1, 6]] as const) for (const e of [stray('ghost'), { type: 'say', text: 'A stray' }]) assert.equal(w.asks[i]!.tell.event(seq, e).ok, false)
  assert.deepEqual([here() === was, w.journal(s).length], [true, written])
  // Nor would the page take them if it were told.
  const [stream] = [...w.net.ears], head = { v: 1, project: 'demo', conversation: s.now().current }, provider = 'offline'
  let line = s.now().heard.line
  const tell = (event: object) => stream!.ears.line(JSON.stringify({ line: ++line, provider, kind: 'event', event: { ...head, ...event } }))
  for (const e of [stray('ghost'), { type: 'say', text: 'A stray' }, { type: 'done' }]) {
    tell({ turn: 't1', attempt: 0, seq: w.asks[0]!.at + 5, ...e })
    tell({ turn: 't2', attempt: 0, seq: 6, ...e })
  }
  assert.equal(s.now().heard.line, line, 'they were read')
  assert.deepEqual(JSON.parse(here()), JSON.parse(was))
  // The rest of the retry comes after them.
  const more = line - w.journal(s).length
  stream!.stop()
  const before = w.journal(s).length
  w.give()
  for (const l of w.journal(s).slice(before)) stream!.ears.line(JSON.stringify({ ...l, line: l.line + more }))
  assert.deepEqual([standing(s.now().design!).state, last(s).state, last(s).attempt, running(s.now().heard)], ['whole', 'done', 1, null])
  assert.match(says(s), /^Whole, with \d+ changes to the design$/)
  assert.match(s.now().heard.turns.at(-1)!.answers[0]!.why, /It stopped/)
  assert.ok(!JSON.stringify([see(s.now().design!), choices(s.now().design!), s.now().heard]).includes('A stray') && !ids(s).includes('ghost'))
  assert.equal(see(s.now().design!).find((p) => p.id === 'newer')?.texts.text, 'By my hand')
})

test('a retry of a message that was written for an older revision than the kept one brings nothing, and that is said', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  s.change(keep)
  await w.say(s, SECOND)
  w.give(5)
  w.asks[1]!.tell.ended(broken)
  s.change(keep)
  s.change((d) => set(d, 'newer', 'text', 'By my hand'))
  assert.equal(s.now().design!.mine.kept.n, 2)
  const was = JSON.stringify(see(s.now().design!))
  w.rest()
  await s.retry()
  w.give()
  assert.deepEqual(revisions(w, s).at(-1), ['t2', 1, 1])
  assert.equal(JSON.stringify(see(s.now().design!)), was)
  assert.match(says(s), /another revision than the one you kept. Nothing of it is in the design. Ask for it anew/)
})

test('the thread says when an answer was longer than the design takes', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  const { tell } = w.asks[0]!, put = (id: string) => ({ type: 'propose', ops: [{ op: 'put', id, kind: 'text', box: { x: 0, y: 0, w: 4, h: 2 }, texts: { text: id } }] })
  tell.event(1, put('early'))
  let n = 1
  while (s.now().design!.turns.turns[0]!.end === null) tell.event(++n, { type: 'say', text: 'x'.repeat(19_000) })
  tell.event(++n, put('later'))
  tell.ended({ how: 'done', last: n })
  assert.deepEqual([ids(s), last(s).state], [['early'], 'done'])
  assert.match(says(s), /longer than the design takes. The design has what came before that. Ask for the rest anew/)
})

test('what the design took, by its own word', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  const d = s.now().design!, a = last(s), turn = d.turns.turns[0]!, as = (patch: object) => took({ ...d, turns: { ...d.turns, turns: [{ ...turn, ...patch }] } }, 't1', a)
  assert.deepEqual([as({}), as({ end: 'stale' }), as({ end: 'failed' }), as({ end: 'cancelled' }), as({ end: 'replaced' }), as({ end: null }), as({ attempt: 1 })], ['whole', 'stale', 'long', 'stopped', 'part', 'part', 'part'])
  assert.deepEqual([took(d, 't9', a), took(null, 't1', a)], ['gone', 'gone'])
})

test('a keep waits while a message is on its way, and so does taking one back', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  s.change(keep)
  w.net.cut()
  w.net.held = []
  s.type(SECOND)
  const going = s.send(SUBJECT, 'Tests')
  s.change((d) => set(d, 'title', 'text', 'Mine'))
  s.change(keep)
  assert.deepEqual([s.now().design!.mine.kept.n, see(s.now().design!).find((p) => p.id === 'title')!.texts.text], [1, 'Mine'], 'what was changed stays, and is not kept yet')
  assert.match(s.now().notice!.says, /Not while a message is on its way/)
  const mine = s.now().design
  s.change((d) => undo(undo(d)))
  assert.equal(s.now().design, mine)
  await settle()
  for (const go of w.net.held.splice(0)) go()
  w.net.held = null
  await going
  await w.pass()
  w.give()
  assert.deepEqual([says(s), ids(s).includes('newer')], ['Whole, with 6 changes to the design', true])
  s.change(keep)
  assert.equal(s.now().design!.mine.kept.n, 2)
})

test('the canvas has no Keep from the press on Send until its design knows of the message', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  const seen: [boolean, boolean][] = []
  // Whenever anything is drawn, either Keep is held or the message is in the design.
  const off = s.subscribe(() => seen.push([held(s.now()), !!find(s.now().design!.turns, 't2')]))
  assert.equal(held(s.now()), false)
  s.type(SECOND)
  seen.length = 0
  const { post } = w.client
  let go = (): void => {}
  w.client.post = async (b) => { await new Promise<void>((x) => { go = x }); return post(b) }
  const going = s.send(SUBJECT, 'Tests')
  assert.equal(held(s.now()), true, 'at once')
  go()
  await going
  w.client.post = post
  await settle()
  off()
  assert.equal(held(s.now()), false)
  assert.ok(seen.some(([h]) => h) && seen.every(([h, knows]) => h !== knows), JSON.stringify(seen))
  // One that may not have arrived holds it until it is taken back.
  w.give()
  w.net.lose = 'before'
  await w.say(s, 'And more')
  assert.equal(held(s.now()), true)
  s.withdraw()
  assert.equal(held(s.now()), false)
})

test('an answer that broke off says why in the design, and a connection that is lost does not', async (t) => {
  const w = world(t), s = await w.visit(), words = 'Codex stopped running before the answer was over.'
  await w.say(s, FIRST)
  w.give(3)
  const news = () => { const { state, turn } = standing(s.now().design!); return [state, turn!.why] }
  w.net.cut()
  assert.deepEqual(news(), ['lost', null])
  await w.pass()
  assert.deepEqual(news(), ['arriving', null])
  w.asks[0]!.tell.ended({ how: 'broken off', problem: 'child died', words })
  assert.deepEqual(news(), ['lost', words])
  w.net.cut()
  await w.pass()
  assert.deepEqual(news(), ['lost', words], 'what becomes of the connection is no news of one that is over')
  s.leave()
  assert.equal(standing(w.open().now().design!).turn!.why, words)
})

test('where nobody can answer any more the canvas is idle, and what had arrived can be kept', async (t) => {
  const why = 'What became of this answer is not known.'
  const ways: Record<string, (w: World) => void> = {
    'the lines cannot be written': (w) => { const { kept } = w.client; w.client.kept = async (at) => ({ ...await kept(at), closed: 'The disk is full.' }) },
    'the server does not have it': (w) => { w.client.kept = async () => ({ ok: false, code: 'no conversation', error: '' }) },
    'nobody answers': (w) => { w.client.kept = async () => ({ ok: false, code: 'nobody', error: 'Nobody answers.' }) },
    'another one answers': (w) => { w.client.state = async () => answersAs('codex') },
  }
  for (const [name, happens] of Object.entries(ways)) {
    const w = world(t), s = await w.visit()
    assert.equal(idle(s.now()) || idle({ ...s.now(), who: { provider: null, ready: false, why: '' } }), false, 'nothing was begun')
    await w.say(s, FIRST)
    w.give(3)
    assert.equal(idle(s.now()), false)
    happens(w)
    w.net.cut('gone')
    assert.deepEqual([idle(s.now()), canKeep(s.now().design!), standing(s.now().design!).turn!.why], [false, 'arrived', null], 'a connection that is lost may come back')
    await w.pass()
    await settle()
    const design = s.now().design!, { state, turn } = standing(design)
    assert.deepEqual([idle(s.now()), state, turn!.why, canKeep(design)], [true, 'lost', why, 'arrived'], name)
    s.change(keep)
    assert.equal(s.now().design!.mine.kept.n, 1, name)
  }
  // Who answers may be out for a while, or a question may be lost. That is not nobody.
  const w = world(t), s = await w.visit(), { state } = w.client
  await w.say(s, FIRST)
  w.give(3)
  const answers = async (r: Awaited<ReturnType<typeof state>>) => { w.client.state = async () => r; await s.ask(); return [idle(s.now()), standing(s.now().design!).state] }
  assert.deepEqual(await answers(answersAs('offline', { ready: false, why: 'No room until 5.' })), [false, 'arriving'], 'the answer goes on, and can be stopped')
  assert.deepEqual(await answers({ ok: false, code: 'unknown', error: '' }), [false, 'arriving'])
  assert.deepEqual(await answers(answersAs('codex')), [true, 'lost'])
  assert.deepEqual(await answers(answersAs('offline')), [false, 'arriving'], 'back, and still being written')
})

test('the first piece does not take the map from under a hand, and says that it is there', async (t) => {
  const w = world(t), s = await w.visit()
  let busy = true
  s.mind(() => busy)
  await w.say(s, FIRST)
  w.give(2)
  assert.deepEqual([s.now().view, s.now().unseen, ids(s).length], ['map', true, 1])
  busy = false
  w.give()
  assert.equal(s.now().view, 'map', 'nor later, when it is not expected')
  s.fresh()
  await w.say(s, FIRST)
  w.give(2)
  assert.equal(s.now().view, 'design')
})

test('two presses before the first is answered are one, also when the journal says nothing of it yet', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give(3)
  // Whoever answers may take a while to end, and the reply to a stop says so.
  const { post } = w.client
  let stops = 0
  w.client.post = async (b) => ((b as { do: string }).do === 'cancel' ? (stops++, { ok: true, over: false }) : post(b))
  await Promise.all([cancel(s), cancel(s)])
  assert.equal(stops, 1)
  w.client.post = post
  w.asks[0]!.tell.ended({ how: 'cancelled' })
  w.rest()
  w.net.cut()
  await Promise.all([s.retry(), s.retry()])
  assert.deepEqual([did(w, 'retry'), w.asks.length], [1, 2])
})

test('a stop that is pressed while a retry is on its way is told once that one is answered', async (t) => {
  for (const by of ['thread', 'canvas'] as const) for (const how of ['taken', 'lost', 'refused'] as const) {
    const w = world(t), s = await w.visit(), what = `${by}, ${how}`
    await w.say(s, FIRST)
    w.give(3)
    w.asks[0]!.tell.ended(broken)
    w.rest()
    const { post } = w.client
    w.net.held = []
    if (how === 'lost') w.net.lose = 'answer'
    if (how === 'refused') w.client.post = async (b) => ((b as { do: string }).do === 'retry' ? new Promise((r) => w.net.held!.push(() => r({ ok: false, code: 'over', error: 'It is over.' }))) : post(b))
    const again = s.retry()
    await settle()
    // The thread knows of the new attempt by its line, and the canvas at once.
    const stop = by === 'thread' ? s.stop() : cancel(s)
    if (by === 'canvas' || how !== 'refused') assert.deepEqual([s.now().asking, standing(s.now().design!).state], ['stop', 'cancelled'], what)
    void s.stop()
    assert.equal(did(w, 'cancel'), 0)
    for (const go of w.net.held.splice(0)) go()
    w.net.held = null
    await Promise.all([again, stop])
    await settle()
    if (how === 'refused') {
      assert.deepEqual([did(w, 'cancel'), w.asks.length, standing(s.now().design!).state, s.now().asking], [0, 1, 'lost', null], what)
      assert.match(s.now().notice!.says, /over/)
    } else assert.deepEqual([did(w, 'cancel'), last(s).state, standing(s.now().design!).state, s.now().asking, running(s.now().heard)], [1, 'cancelled', 'cancelled', null, null], what)
  }
  // Another conversation was opened meanwhile. The answer that was not wanted is stopped all the same.
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.asks[0]!.tell.ended(broken)
  w.rest()
  w.net.held = []
  void s.retry()
  await settle()
  void s.stop()
  const { conversation } = w.net.posts.at(-1)!
  s.fresh()
  assert.equal(s.now().asking, null)
  for (const go of w.net.held.splice(0)) go()
  w.net.held = null
  await settle()
  assert.deepEqual(w.net.posts.at(-1), { do: 'cancel', project: 'demo', conversation, turn: 't1', attempt: 1 })
  // A press in the new one is not held up by what is still out in the other.
  w.rest()
  await w.say(s, SECOND)
  w.give(1)
  await s.stop()
  assert.equal(last(s).state, 'cancelled')
})

test('when nothing more can be written, the page says why and asks no more', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give(2)
  const file = path.join(w.dir, s.now().current!, 'journal.jsonl'), text = fs.readFileSync(file)
  // A folder in the place of the file: every write to it fails.
  fs.rmSync(file)
  fs.mkdirSync(file)
  w.give(1)
  fs.rmdirSync(file)
  fs.writeFileSync(file, text)
  assert.deepEqual(waits(await w.pass()), [WAITS.first])
  assert.match(s.now().shut!.says, /could not be written to the disk.*To go on, start another/)
  assert.deepEqual([s.now().shut!.way, s.now().link, ids(s).length], ['another', 'none', 1])
  assert.deepEqual(waits(await w.pass()), [], 'and does not ask again and again')
  s.type(SECOND)
  s.fresh()
  await s.send(SUBJECT, 'Tests')
  await settle()
  assert.equal(s.now().heard.turns[0]!.text, SECOND)
})
const waits = (all: number[]) => all.filter((ms) => ms >= WAITS.first && ms !== 2_500)

test('an answer from the server ends the wait for it, and what it has is not typed again', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  const away = async (times: number) => {
    w.net.down = true
    w.net.cut()
    const all: number[] = []
    for (let i = 0; i < times; i++) all.push(...waits(await w.pass()))
    w.net.down = false
    return all
  }
  assert.equal((await away(8)).at(-1), WAITS.most)
  s.type(SECOND)
  await s.send(SUBJECT, 'Tests')
  await settle()
  assert.deepEqual([s.now().link, s.now().heard.turns.length, s.now().sending], ['open', 2, null], 'the line is there at once')
  w.give()
  await away(3)
  await s.ask()
  await settle()
  assert.equal(s.now().link, 'open', 'also by who answers')
  assert.deepEqual(await away(2), [WAITS.first, 2 * WAITS.first], 'and the waits begin anew')
  await w.pass()
  // Sent and answered, and its line is not here yet: it is in that conversation, and nowhere else.
  for (const l of w.net.ears) l.stop()
  s.type('On its way')
  await s.send(SUBJECT, 'Tests')
  assert.equal(s.now().post?.state, 'sent')
  s.fresh()
  assert.deepEqual([s.now().draft, s.now().sending], ['', null])
})

test('a stream that was refused has the reason looked up, and one that spoke begins the waits anew', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give(2)
  await w.pass()
  const { follow, kept } = w.client
  let asked = 0
  w.client.follow = (_, __, ears) => { queueMicrotask(() => ears.lost()); return () => {} }
  w.client.kept = async (where) => { asked++; return kept(where) }
  w.net.cut()
  for (let i = 0; i < 3; i++) await w.pass()
  assert.equal(asked, 2, 'each time it was refused')
  w.client.follow = follow
  await w.pass()
  assert.equal(s.now().link, 'open')
  w.net.cut()
  assert.ok(Math.max(...[...w.timers].map((x) => x.ms)) > 8 * WAITS.first, 'one that only opened does not count yet')
  await w.pass()
  w.give(1)
  w.net.cut()
  assert.equal(Math.min(...[...w.timers].filter((x) => x.ms !== 2_500).map((x) => x.ms)), WAITS.first)
})

test('a journal that became shorter is read anew, and the page goes on from its end', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give(4)
  await w.net.talk.close()
  const file = path.join(w.dir, s.now().current!, 'journal.jsonl')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').slice(0, 5).join('\n') + '\n')
  const had = s.now().heard.line, { spoken } = s.now()
  w.net.restart()
  await w.pass()
  assert.ok(s.now().heard.line < had)
  assert.deepEqual([s.now().link, last(s).state, s.now().line, s.now().spoken], ['open', 'broken off', s.now().heard.line, spoken], 'and nothing is said aloud again')
  w.rest()
  await s.retry()
  w.give()
  assert.deepEqual([last(s).state, ids(s).length], ['done', 6])
  // The same after a reload: a saved design that is ahead goes on from the end of the file.
  s.leave()
  await w.net.talk.close()
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').slice(0, 5).join('\n') + '\n')
  w.net.restart()
  const again = await w.visit()
  assert.equal(again.now().line, again.now().heard.line)
})

test('nothing of a stream or a reply that is no longer looked at is heard', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give(2)
  const [old] = [...w.net.ears], { kept } = w.client
  let go = (): void => {}
  w.client.kept = async (where) => { const r = await kept(where); await new Promise<void>((x) => { go = x }); return r }
  const first = s.now().current!
  s.fresh()
  s.resume(first)
  await settle()
  for (const line of w.journal(s)) old!.ears.line(JSON.stringify(line))
  assert.equal(s.now().heard.turns.length, 0, 'an older stream')
  const mine = go
  w.client.kept = kept
  s.fresh()
  mine()
  await settle()
  assert.deepEqual([s.now().current, s.now().heard.turns.length, w.net.ears.size], [null, 0, 0], 'an older reply')
})

test('a message on its way holds the conversation, and none goes out over an answer', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  const first = s.now().current!
  s.fresh()
  w.net.held = []
  s.type(SECOND)
  const going = s.send(SUBJECT, 'Tests')
  await settle()
  s.resume(first)
  s.fresh()
  assert.equal(s.now().sending?.text, SECOND, 'it stays where it is until it is known where it is')
  for (let i = 0; i < 3; i++) { for (const go of w.net.held.splice(0)) go(); await settle() }
  w.net.held = null
  await going
  assert.equal(s.now().heard.turns[0]!.text, SECOND)
  const posts = w.net.posts.length
  s.type('And more')
  await s.send(SUBJECT, 'Tests')
  assert.deepEqual([w.net.posts.length, s.now().draft], [posts, 'And more'])
})

test('a piece that is gone is not sent as the picked one', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, FIRST)
  w.give()
  s.pick('title')
  assert.equal(pickedIn(s.now()), 'title')
  s.change((d) => remove(d, 'title'))
  assert.equal(pickedIn(s.now()), null)
  await w.say(s, SECOND)
  assert.equal((w.net.posts.at(-1)!.design as { picked: unknown }).picked, null)
  assert.equal(pickedIn({ design: null, picked: 'title' }), null)
})

test('text that the server would refuse begins no conversation, by the same rule', async (t) => {
  const w = world(t), s = await w.visit()
  await w.say(s, 'one two\u0007three')
  assert.deepEqual([w.net.posts.length, s.now().draft, s.now().talks.length], [0, 'one two\u0007three', 0])
  assert.match(s.now().notice!.says, /not text, after "one two"/)
  await w.say(s, 'x'.repeat(LONGEST + 1))
  assert.equal(w.net.posts.length, 0)
  const { conversation } = w.net.talk.ask({ do: 'start', provider: 'offline', project: 'demo', subject: 's', label: 'l' })
  const takes = (text: string) => {
    try { w.net.talk.ask({ do: 'send', provider: 'offline', project: 'demo', conversation, message: 'm', subject: 's', label: 'l', base: 0, text }) } catch (e) { return !/not text|longer than/.test((e as Error).message) }
    return true
  }
  const codes = [...Array.from({ length: 0xa0 }, (_, i) => i), 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xfeff, 0xfffd]
  for (const text of [...codes.map((c) => `a${String.fromCharCode(c)}b`), 'a\ud83d\ude00b', 'x'.repeat(LONGEST), 'x'.repeat(LONGEST + 1)]) assert.equal(unfit(text) === '', takes(text), JSON.stringify(text.slice(0, 9)))
})

test('what is typed is in sight when nobody answers, and an empty page has the local thread', async (t) => {
  const w = world(t), s = await w.visit(), { post } = w.client
  w.client.post = async () => ({ ok: false, code: 'nobody', error: 'No room until five.' })
  await w.say(s, 'my long words')
  assert.deepEqual([s.now().who?.ready, s.now().draft, talking(s.now())], [false, 'my long words', true])
  w.client.post = post
  s.type(' ')
  assert.equal(talking(s.now()), false)
  const now = s.now()
  assert.ok(talking({ ...now, who: null }) && talking({ ...now, who: { provider: 'offline', ready: true, why: '' } }) && talking({ ...now, current: 'c' }))
  assert.ok(talking({ ...now, shut: { says: 'x', way: null } }) && talking({ ...now, sending: { provider: null, message: 'm', text: 'x', subject: 's', label: 'l', base: 0, design: null, conversation: null } }))
})

test('undo, the keys of the map and Enter mean what is in sight', () => {
  const at = (designing: boolean, covered: boolean) => ({ designing, covered })
  assert.deepEqual([stepsOf(at(false, false)), stepsOf(at(true, false)), stepsOf(at(true, true)), stepsOf(at(false, true))], ['map', 'design', null, null])
  assert.deepEqual([mapHears(at(false, false), false), mapHears(at(true, false), false), mapHears(at(false, true), false), mapHears(at(false, false), true)], [true, false, false, false])
  const key = (over: object = {}, isComposing = false) => keyIn({ key: 'Enter', shiftKey: false, repeat: false, keyCode: 13, nativeEvent: { isComposing }, ...over })
  assert.deepEqual([key(), key({ repeat: true }), key({ shiftKey: true }), key({ keyCode: 229 }), key({}, true), key({ key: 'a' })], ['sends', 'nothing', 'types', 'types', 'types', 'types'])
  assert.deepEqual([atItsEnd({ scrollHeight: 500, scrollTop: 373, clientHeight: 100 }), atItsEnd({ scrollHeight: 500, scrollTop: 372, clientHeight: 100 })], [true, false])
})

test('each atlas has a session of its own, and has the same one again', (t) => {
  const w = world(t), of = sessions((atlas, project) => w.open(atlas, project)), one = of('atlas-1', 'demo')
  assert.notEqual(of('atlas-2', 'demo'), one)
  assert.equal(of('atlas-1', 'demo'), one)
})

test('the client waits only so long, and a 200 that is not a yes is not one', async () => {
  const open = (): Source => { throw Error('not here') }
  const slow = createClient({ open, patienceMs: 20, fetch: (_, init) => new Promise((_, no) => init!.signal!.addEventListener('abort', () => no(Error('aborted')))) })
  assert.deepEqual(await slow.state(), { ok: false, code: 'unknown', error: '' })
  const odd = createClient({ open, fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: false, code: 'under way', error: 'x' }) }) })
  assert.deepEqual(await odd.post({ do: 'send' }), { ok: false, code: 'unknown', error: '' })
  // The turns that a refusal names go through, and only as a list of them.
  for (const [unseen, is] of [[['t1', 't2'], ['t1', 't2']], ['t1', undefined], [[1], undefined]] as const) {
    const no = createClient({ open, fetch: async () => ({ ok: false, status: 422, json: async () => ({ ok: false, code: 'unseen turns', error: 'x', unseen }) }) })
    assert.deepEqual((await no.post({ do: 'send' }) as { unseen?: string[] }).unseen, is)
  }
  for (const [digest, is] of [['ab', 'ab'], [7, undefined], [null, undefined]] as const) {
    const no = createClient({ open, fetch: async () => ({ ok: false, status: 422, json: async () => ({ ok: false, code: 'unseen turns', error: 'x', digest }) }) })
    assert.equal((await no.post({ do: 'send' }) as { digest?: string }).digest, is)
  }
})
