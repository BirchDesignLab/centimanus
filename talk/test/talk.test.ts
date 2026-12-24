// What of an answer is let in, what is refused, and what is kept. A provider the test holds in its hand
// stands where the script or Codex would be.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { MOST_BYTES } from '../src/talk.ts'
import type { Line } from '../src/lines.ts'
import { begun, eventsIn, folder, journal, kindsIn, puppet, put, reading, refused, say, SUBJECT, talkOn } from './helpers.ts'

const BY = { model: 'm', effort: 'low', version: '1' }
const THREAD = { id: 'th-1', createdAt: 5, tool: 1 }

test('a message is kept whole with what was shared, before anybody is asked', (t) => {
  const dir = folder(t)
  const p = puppet()
  const talk = talkOn(dir, p.provider)
  const c = begun(talk)
  const seen: string[] = []
  const send = p.provider.send
  p.provider.send = (ask, tell) => {
    seen.push(fs.readFileSync(journal(dir, c.where.conversation), 'utf8'))
    return send(ask, tell)
  }
  assert.deepEqual(c.send('Move it.\nPlease.', { base: 3 }), { provider: 'codex', turn: 't1', attempt: 0 })
  const kept = seen[0]!.trim().split('\n').map((l) => JSON.parse(l) as Line)
  assert.deepEqual(kindsIn(kept), ['conversation', 'message', 'open'])
  const m = kept[1] as Extract<Line, { kind: 'message' }>
  assert.equal(m.text, 'Move it.\nPlease.')
  assert.equal(m.shared, p.last().ask.shared, 'what is kept is what was shared')
  for (const part of [SUBJECT, 'Tests on #12', 'kept: 3', 'Move it.\nPlease.']) assert.ok(m.shared.includes(part), part)
  assert.ok(!m.shared.includes(dir))
  assert.deepEqual(eventsIn(kept)[0], { type: 'open', subject: SUBJECT, base: 3, v: 1, project: 'demo', conversation: c.where.conversation, turn: 't1', attempt: 0, seq: 0 })
})

test('an event told twice counts once, one that came early waits, and the answer is whole', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  const r = reading(talk, c.where)
  c.send('go')
  const { tell } = p.last()
  assert.deepEqual(tell.event(1, say('one')), { ok: true })
  assert.deepEqual(tell.event(1, say('one')), { ok: true })
  assert.deepEqual(tell.event(3, put('three')), { ok: true })
  assert.deepEqual(tell.event(3, put('three')), { ok: true })
  assert.deepEqual(eventsIn(r.lines).map((e) => e.seq), [0, 1], 'the third waits')
  tell.event(2, say('two'))
  assert.deepEqual(eventsIn(r.lines).map((e) => e.seq), [0, 1, 2, 3])
  tell.ended({ how: 'done', last: 3 })
  tell.ended({ how: 'done', last: 3 })
  assert.deepEqual(kindsIn(r.lines), ['conversation', 'message', 'open', 'say', 'say', 'propose', 'done', 'ended'])
  assert.equal(eventsIn(r.lines).at(-1)?.seq, 4)
  assert.deepEqual(r.lines.map((l) => l.line), [1, 2, 3, 4, 5, 6, 7, 8])
})

test('only so many events wait for one that did not come', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  const r = reading(talk, c.where)
  c.send('go')
  const { tell } = p.last()
  for (let n = 2; n <= 201; n++) assert.ok(tell.event(n, say('x')).ok, String(n))
  assert.equal(tell.event(202, say('one too many')).ok, false)
  tell.ended({ how: 'done', last: 202 })
  const end = r.lines.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'part missing')
  assert.deepEqual(kindsIn(r.lines), ['conversation', 'message', 'open', 'ended'])
})

test('an answer with a part missing is not whole', async (t) => {
  for (const [events, last] of [[[1, 3], 3], [[1], 2]] as [number[], number][]) {
    const p = puppet()
    const talk = talkOn(folder(t), p.provider)
    const c = begun(talk)
    const r = reading(talk, c.where)
    c.send('go')
    for (const n of events) p.last().tell.event(n, say('x'))
    p.last().tell.ended({ how: 'done', last })
    const end = await r.ended()
    assert.ok(end.how === 'broken off' && end.problem === 'part missing')
    assert.ok(!kindsIn(r.lines).includes('done'))
  }
})

test('what the contract does not know is refused with the reason, uses no number, and is noted', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  const r = reading(talk, c.where)
  c.send('go')
  const { tell } = p.last()
  const bad = (said: unknown): string => {
    const heard = tell.event(1, said)
    assert.ok(!heard.ok)
    return heard.why
  }
  assert.match(bad({ type: 'propose', ops: [{ op: 'put', id: 'a', kind: 'script', box: { x: 0, y: 0, w: 1, h: 1 }, texts: { text: 'x' } }] }), /kind/)
  assert.match(bad({ type: 'propose', ops: [{ op: 'put', id: 'a', kind: 'text', box: { x: 23, y: 0, w: 2, h: 1 }, texts: { text: 'x' } }] }), /frame/)
  assert.match(bad({ type: 'propose', ops: [{ op: 'run', id: 'a', command: 'x' }] }), /operation/)
  assert.match(bad({ type: 'propose', ops: [] }), /1 to/)
  for (const type of ['open', 'done', 'cancelled', 'failed', 'other']) assert.match(bad({ type }), /only says and proposes/, type)
  assert.match(bad(null), /only says/)
  // The place an event has is ours: what a provider writes there counts for nothing.
  tell.event(1, { ...say('mine'), project: 'other', turn: 't9', attempt: 7, seq: 44 })
  const e = eventsIn(r.lines).at(-1)!
  assert.deepEqual([e.project, e.turn, e.attempt, e.seq], ['demo', 't1', 0, 1])
  assert.equal(r.lines.filter((l) => l.kind === 'note' && l.what === 'refused a proposal').length, 10)
})

test('after a stop nothing more is let in, and the end says that it was confirmed', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  const r = reading(talk, c.where)
  c.send('go')
  const { tell } = p.last()
  tell.event(1, say('one'))
  assert.deepEqual(c.cancel(), { provider: 'codex', over: false })
  c.cancel()
  assert.equal(p.last().cancels, 1, 'asked once')
  assert.equal(tell.event(2, put('late')).ok, false)
  assert.equal(tell.event(3, put('later')).ok, false)
  tell.ended({ how: 'cancelled' })
  assert.equal(tell.event(2, put('after')).ok, false)
  assert.deepEqual(kindsIn(r.lines).slice(3), ['say', 'stopping', 'note', 'cancelled', 'ended'])
  const end = r.lines.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'cancelled' && end.confirmed)
  assert.deepEqual(c.cancel(), { provider: 'codex', over: true })
})

test('a stop that meets an answer just ending is a stop: the rest of it does not come in', (t) => {
  for (const [end, confirmed] of [[{ how: 'done', last: 3 }, true], [{ how: 'failed', problem: 'turn failed', words: 'x' }, true], [{ how: 'broken off', problem: 'child died', words: 'x' }, false]] as const) {
    const p = puppet()
    const talk = talkOn(folder(t), p.provider)
    const c = begun(talk)
    const r = reading(talk, c.where)
    c.send('go')
    c.cancel()
    p.last().tell.ended(end)
    const last = r.lines.at(-1)
    assert.ok(last?.kind === 'ended' && last.how === 'cancelled' && last.confirmed === confirmed, JSON.stringify(last))
    assert.equal(kindsIn(r.lines).includes('cancelled'), confirmed, 'the contract says "cancelled" only when the provider does')
  }
})

test('a stop that nobody confirms is closed by our side, and says so', async (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider, { cancelMs: 1 })
  const c = begun(talk)
  const r = reading(talk, c.where)
  c.send('go')
  c.cancel()
  const end = await r.ended()
  assert.ok(end.how === 'cancelled' && !end.confirmed)
  assert.match(end.words, /never confirmed/)
  assert.equal(p.last().abandoned, 1, 'whatever is at work is ended')
  p.last().tell.event(1, put('late'))
  p.last().tell.ended({ how: 'done', last: 1 })
  assert.equal(r.lines.at(-1), end, 'nothing came after the end')
  assert.ok(!kindsIn(r.lines).includes('cancelled'))
  assert.equal(refused(() => c.send('again')), null, 'the next message may go')
})

test('one answer at a time: a second message is refused and never reaches the provider', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  c.send('one')
  assert.equal(refused(() => c.send('two')), 'under way')
  assert.equal(refused(() => talk.ask({ do: 'new thread', ...c.where })), 'under way')
  c.cancel()
  assert.equal(refused(() => c.send('two')), 'under way', 'not before the stop is known')
  assert.equal(p.asks.length, 1)
  p.last().tell.ended({ how: 'cancelled' })
  const other = begun(talk)
  other.send('another conversation')
  assert.equal(p.asks.length, 2)
})

test('a message sent again is the same message, whatever has happened since', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  c.send('one', { message: 'mine' })
  const again = { provider: 'codex', turn: 't1', attempt: 0, again: true }
  assert.deepEqual(c.send('one', { message: 'mine' }), again)
  p.last().tell.ended({ how: 'done', last: 0 })
  assert.deepEqual(c.send('one', { message: 'mine' }), again)
  assert.equal(refused(() => c.send('other words', { message: 'mine' })), 'bad request')
  assert.equal(refused(() => c.send('one', { message: 'mine', base: 1 })), 'bad request')
  assert.equal(p.asks.length, 1)
})

test('a retry is the same turn with a higher attempt, from 0 again, and an older attempt is not heard', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  const r = reading(talk, c.where)
  c.send('one')
  const first = p.last().tell
  first.event(1, say('a'))
  assert.equal(refused(() => c.retry('t1', 1)), 'under way')
  first.ended({ how: 'broken off', problem: 'child died', words: 'x' })
  assert.equal(refused(() => c.retry('t1', 2)), 'bad request')
  assert.equal(refused(() => c.retry('t0', 1)), 'over')
  assert.deepEqual(c.retry('t1', 1), { provider: 'codex', turn: 't1', attempt: 1 })
  assert.deepEqual(c.retry('t1', 1), { provider: 'codex', turn: 't1', attempt: 1, again: true })
  assert.equal(p.asks.length, 2)
  assert.equal(p.last().ask.shared, p.asks[0]?.ask.shared)
  assert.notEqual(p.last().ask.name, p.asks[0]?.ask.name)
  assert.equal(first.event(2, put('old')).ok, false)
  p.last().tell.event(1, put('new'))
  p.last().tell.ended({ how: 'done', last: 1 })
  assert.deepEqual(eventsIn(r.lines).map((e) => [e.type, e.attempt, e.seq]), [['open', 0, 0], ['say', 0, 1], ['open', 1, 0], ['propose', 1, 1], ['done', 1, 2]])
  assert.equal(refused(() => c.retry('t1', 2)), 'over', 'a whole answer is not asked for twice')
})

test('two projects never mix, whatever a request says', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const one = begun(talk, 'one')
  const two = begun(talk, 'two')
  const heardTwo = reading(talk, two.where)
  one.send('about one')
  p.last().tell.event(1, put('heading', 'The same words'))
  assert.deepEqual(kindsIn(heardTwo.lines), ['conversation'])
  const mixed = { project: 'two', conversation: one.where.conversation }
  for (const asked of [{ do: 'kept' }, { do: 'send', message: 'm', provider: 'codex', subject: 's', label: 'l', base: 0, text: 't' }, { do: 'cancel', turn: 't1', attempt: 0 }, { do: 'retry', turn: 't1', attempt: 1 }, { do: 'new thread' }]) {
    assert.equal(refused(() => talk.ask({ ...asked, ...mixed })), 'no conversation', asked.do)
  }
  assert.equal(refused(() => reading(talk, mixed)), 'no conversation')
  assert.equal(p.asks.length, 1)
  assert.ok(!JSON.stringify(talk.ask({ do: 'kept', ...two.where })).includes('The same words'))
})

test('two pages on one conversation are told the same, and one that comes back goes on without a gap or a double', (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  const a = reading(talk, c.where)
  const b = reading(talk, c.where)
  c.send('go')
  p.last().tell.event(1, say('one'))
  b.stop()
  p.last().tell.event(2, say('two'))
  const back = reading(talk, c.where, b.lines.at(-1)!.line)
  p.last().tell.event(3, say('three'))
  assert.deepEqual([...b.lines, ...back.lines], a.lines)
  assert.deepEqual((talk.ask({ do: 'kept', ...c.where }) as { lines: unknown }).lines, a.lines)
  assert.equal(refused(() => reading(talk, c.where, 99)), 'bad request')
})

test('hostile text is text: it is kept as it was typed and names nothing', (t) => {
  const dir = folder(t)
  const p = puppet()
  const talk = talkOn(dir, p.provider)
  const nasty = '<img src=x onerror=alert(1)> $(rm -rf /) "\\"}\u2028{"kind":"ended"}\u2029 ..\\..\\x \u202eback'
  const project = '../<b>&\\'
  const { conversation } = talk.ask({ do: 'start', provider: 'codex', project, subject: nasty, label: nasty }) as { conversation: string }
  const where = { project, conversation }
  const r = reading(talk, where)
  talk.ask({ do: 'send', ...where, message: nasty, provider: 'codex', subject: nasty, label: nasty, base: 0, text: nasty })
  p.last().tell.event(1, say(nasty))
  p.last().tell.event(2, put('a', nasty))
  p.last().tell.ended({ how: 'done', last: 2 })
  const m = r.lines[1] as Extract<Line, { kind: 'message' }>
  assert.deepEqual([m.text, m.label, m.message, p.last().ask.text], [nasty, nasty, nasty, nasty])
  assert.deepEqual(eventsIn(r.lines).map((e) => e.type), ['open', 'say', 'propose', 'done'])
  assert.deepEqual(fs.readdirSync(dir), [conversation])
  // Read again by a process that never saw it: the same lines.
  const again = reading(talkOn(dir, p.provider), where)
  assert.deepEqual(again.lines, r.lines)
})

test('a request that is not whole is refused before anything is written', (t) => {
  const dir = folder(t)
  const p = puppet()
  const talk = talkOn(dir, p.provider)
  const good = { do: 'start', provider: 'codex', project: 'demo', subject: 's', label: 'l' }
  for (const over of [{ provider: undefined }, { provider: 'none' }, { provider: ['codex'] }, { project: '' }, { project: 7 }, { project: 'x'.repeat(201) }, { subject: undefined }, { subject: '\u0000' }, { label: '\ud800' }]) assert.equal(refused(() => talk.ask({ ...good, ...over })), 'bad request', JSON.stringify(over))
  assert.deepEqual(fs.readdirSync(dir), [])
  const c = begun(talk)
  for (const over of [{ provider: undefined }, { provider: 'none' }, { message: '' }, { base: -1 }, { base: 1.5 }, { base: '0' }, { text: ' ' }, { text: 'x'.repeat(8001) }, { text: 'a\u0007' }, { subject: 5 }]) assert.equal(refused(() => c.send('x', over)), 'bad request', JSON.stringify(over))
  for (const conversation of ['..', 'c-../../x', `c-${'0'.repeat(31)}`, `C-${'0'.repeat(32)}`, `c-${'0'.repeat(32)}`, null, ['a']]) assert.equal(refused(() => talk.ask({ do: 'kept', project: 'demo', conversation })), 'no conversation', String(conversation))
  for (const name of ['', 'toString', '__proto__', 'thread/start', 7, undefined]) assert.equal(refused(() => talk.ask({ do: name })), 'bad request', String(name))
  assert.equal(p.asks.length, 0)
  assert.equal((talk.ask({ do: 'kept', ...c.where }) as { lines: unknown[] }).lines.length, 1)
})

test('an id that is not ours never becomes a path, even when a journal lies there', (t) => {
  const dir = folder(t)
  const inside = path.join(dir, 'talk')
  const talk = talkOn(inside, puppet().provider)
  const c = begun(talk)
  for (const id of ['../outside', 'plain']) {
    fs.mkdirSync(path.join(inside, id), { recursive: true })
    fs.copyFileSync(journal(inside, c.where.conversation), journal(inside, id))
    assert.equal(refused(() => talk.ask({ do: 'kept', project: 'demo', conversation: id })), 'no conversation', id)
  }
})

test('with nobody to answer, everything is refused in words and nothing is written', (t) => {
  const dir = folder(t)
  const talk = talkOn(dir, null, { why: 'Nobody answers here.' })
  assert.deepEqual(talk.ask({ do: 'state' }), { provider: 'none', ready: false, why: 'Nobody answers here.' })
  assert.equal(refused(() => begun(talk)), 'nobody')
  assert.deepEqual(fs.readdirSync(dir), [])
  const p = puppet()
  p.provider.ready = () => ({ ready: false, why: 'closed' })
  assert.equal(refused(() => begun(talkOn(dir, p.provider))), 'nobody')
})

test('a conversation is with one provider: another does not go on with it', (t) => {
  const dir = folder(t)
  const script = puppet('offline')
  const c = begun(talkOn(dir, script.provider))
  const codex = puppet('codex')
  const talk = talkOn(dir, codex.provider)
  const asked = { do: 'send', ...c.where, message: 'm', provider: 'codex', subject: 's', label: 'l', base: 0, text: 't' }
  assert.equal(refused(() => talk.ask(asked)), 'other provider')
  assert.equal(codex.asks.length, 0)
  assert.ok((talk.ask({ do: 'kept', ...c.where }) as { lines: Line[] }).lines.every((l) => l.provider === 'offline'), 'it can still be read')
})

test('a page that showed another than who answers sends nothing: neither a conversation nor a message is written or asked', (t) => {
  const dir = folder(t), codex = puppet('codex'), talk = talkOn(dir, codex.provider)
  const start = { do: 'start', provider: 'offline', project: 'demo', subject: 's', label: 'l' }
  assert.equal(refused(() => talk.ask(start)), 'other provider')
  try { talk.ask(start) } catch (e) { assert.match((e as Error).message, /showed the offline script, and now Codex answers. Nothing was sent/) }
  assert.deepEqual(fs.readdirSync(dir), [])
  const c = begun(talk), r = reading(talk, c.where)
  assert.equal(refused(() => c.send('go', { provider: 'offline' })), 'other provider')
  assert.deepEqual([kindsIn(r.lines), codex.asks.length], [['conversation'], 0])
  // One that is in already is in, whoever the page shows by now.
  const first = c.send('go', { message: 'mine' })
  assert.deepEqual(c.send('go', { message: 'mine', provider: 'offline' }), { ...first, again: true })
  assert.equal(codex.asks.length, 1)
})

test('the thread is gone on with, by the last turn that was kept, until the person asks for a new one', (t) => {
  const dir = folder(t)
  const p = puppet()
  const talk = talkOn(dir, p.provider)
  const c = begun(talk)
  c.send('one')
  assert.equal(p.last().ask.thread, null)
  p.last().tell.thread('new', THREAD, BY)
  p.last().tell.taken('turn-1')
  p.last().tell.ended({ how: 'done', last: 0 })
  c.send('two')
  assert.deepEqual(p.last().ask.thread, { ...THREAD, last: 'turn-1' })
  assert.deepEqual(p.last().ask.before, ['one'])
  p.last().tell.ended({ how: 'failed', problem: 'thread gone', words: 'gone' })
  c.retry('t2', 1)
  assert.deepEqual(p.last().ask.thread, { ...THREAD, last: 'turn-1' }, 'a retry alone starts no new thread')
  assert.deepEqual(p.last().ask.unsure, [`${c.where.conversation}:t2:0`])
  p.last().tell.ended({ how: 'failed', problem: 'thread gone', words: 'gone' })
  talk.ask({ do: 'new thread', ...c.where })
  talk.ask({ do: 'new thread', ...c.where })
  // And the same after a restart.
  const later = puppet()
  const next = talkOn(dir, later.provider)
  next.ask({ do: 'retry', ...c.where, turn: 't2', attempt: 2 })
  assert.equal(later.last().ask.thread, null)
  assert.deepEqual(later.last().ask.before, [])
  const r = reading(next, c.where)
  assert.equal(kindsIn(r.lines).filter((k) => k === 'new thread').length, 1)
})

test('a provider that speaks out of turn ends its answer, and the conversation is not stuck', async (t) => {
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  const r = reading(talk, c.where)
  c.send('one')
  p.last().tell.thread('resumed', THREAD, BY)
  const end = await r.ended()
  assert.equal(end.how, 'broken off')
  assert.equal(p.last().abandoned, 1)
  p.provider.send = () => { throw new Error('C:\\private') }
  c.send('two')
  assert.ok(!JSON.stringify(r.lines).includes('private'))
  assert.equal(r.lines.at(-1)?.kind, 'ended')
  assert.equal(refused(() => c.retry('t2', 1)), null)
})

test('a conversation has an end to its size', (t) => {
  const dir = folder(t)
  const p = puppet()
  const talk = talkOn(dir, p.provider)
  const c = begun(talk)
  const r = reading(talk, c.where)
  c.send('one')
  const long = 'x'.repeat(20_000)
  for (let n = 1; r.lines.at(-1)?.kind !== 'ended'; n++) {
    assert.ok(n < 400)
    p.last().tell.event(n, say(long))
  }
  const end = r.lines.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'too long')
  assert.equal(p.last().abandoned, 1)
  assert.ok(fs.statSync(journal(dir, c.where.conversation)).size < MOST_BYTES.stop + 30_000)
  assert.equal(refused(() => c.send('more')), 'too long')
  assert.equal(refused(() => c.retry('t1', 1)), 'too long')
})
