// One conversation with several who answer: whose each line is, a thread for each, and what the next one
// has not seen. The three journals in `fixtures/` were written by the version before there could be several,
// and so was what that version read from each. All are made up.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { Damaged, readLines, standing } from '../src/lines.ts'
import type { Line, State } from '../src/lines.ts'
import { begun, eventsIn, folder, journal, kindsIn, knowing, puppet, put, reading, refusal, refused, say, scopeOf, SUBJECT, talkOn } from './helpers.ts'

const by = (model: string) => ({ model, effort: 'low', version: '1' })
const thread = (id: string) => ({ id, createdAt: 5, tool: 1 })
type Puppet = ReturnType<typeof puppet>
/** The newest message of one, taken by its thread and answered whole. */
function whole(p: Puppet, how: 'new' | 'resumed', id: string, turn: string): void {
  const { tell } = p.last()
  tell.thread(how, thread(id), by('m'))
  tell.taken(turn)
  tell.event(1, say(`${turn} is here`))
  tell.ended({ how: 'done', last: 1 })
}
const messages = (lines: Line[]) => lines.filter((l): l is Extract<Line, { kind: 'message' }> => l.kind === 'message')
/** What a preview says of the thread of one. */
const stands = (talk: ReturnType<typeof talkOn>, where: object, provider: string): unknown[] => {
  const said = talk.ask({ do: 'preview', ...where, provider, text: '' })
  return [said.thread, said.unseen]
}

/** A state as the version before had it, which knew of one who answers. */
function before(s: State): object {
  // `said` came later: the words of an answer were in its lines alone.
  const { threads, fresh, turns, ...rest } = s
  return {
    ...rest, thread: threads.get(s.provider) ?? null, fresh: fresh.get(s.provider)?.turns ?? 0,
    turns: turns.map(({ provider, attempts, ...t }) => {
      assert.equal(provider, s.provider)
      return { ...t, attempts: attempts.map(({ thread: _, said: __, ...a }) => a) }
    }),
  }
}

test('a journal of before replays to the same state, and can be gone on with: a model in a new thread, since where the old one is was not kept', (t) => {
  for (const name of ['offline', 'codex', 'codex-again']) {
    const id = name.split('-')[0]!, file = path.join(import.meta.dirname, 'fixtures', `${name}.jsonl`)
    const { state, lines } = readLines(fs.readFileSync(file))
    assert.deepEqual(before(state), JSON.parse(fs.readFileSync(file.replace('.jsonl', '.state.json'), 'utf8')), name)
    const dir = folder(t), where = { project: state.project, conversation: state.conversation }
    fs.mkdirSync(path.join(dir, state.conversation))
    fs.copyFileSync(file, journal(dir, state.conversation))
    const p = puppet(id), talk = talkOn(dir, p.provider)
    const kept = talk.ask({ do: 'kept', ...where }).lines as Line[]
    assert.deepEqual(kept.map((l) => JSON.stringify(l)), lines.filter((l) => l !== null))
    assert.ok(messages(kept).every((m) => m.model === undefined && m.unseen === undefined), 'none is made up for it')
    const asked = knowing(talk, { do: 'send', ...where, provider: id, message: 'next', subject: 's', label: 'l', base: 0, text: 'go on', include: [] })
    assert.deepEqual(asked.unseen, id === 'offline' ? standing(state, id, true).unseen : state.turns.map((x) => x.turn))
    talk.ask(asked)
    assert.equal(p.last().ask.thread, null)
    assert.equal(state.threads.get('codex')?.last, { offline: undefined, codex: 'turn-three', 'codex-again': 'turn-two' }[name], 'it is read all the same')
  }
})

test('one conversation has turns with several: each line is of who it went to, and no thread touches another', (t) => {
  const dir = folder(t), a = puppet('codex'), b = puppet('other-one')
  const talk = talkOn(dir, [a.provider, b.provider]), c = begun(talk), r = reading(talk, c.where)
  c.send('one')
  whole(a, 'new', 'th-a', 'a-1')
  assert.deepEqual(c.send('two', { provider: 'other-one', include: [] }), { provider: 'other-one', turn: 't2', attempt: 0 })
  assert.deepEqual([a.asks.length, b.asks.length, b.last().ask.thread, b.last().ask.before], [1, 1, null, []], 'it is told of no thread but its own')
  whole(b, 'new', 'th-b', 'b-1')
  c.send('three', { include: [] })
  assert.deepEqual(a.last().ask.thread, { ...thread('th-a'), last: 'a-1' })
  assert.deepEqual(a.last().ask.before, ['one'], 'what the other was asked is not what this one knows')
  whole(a, 'resumed', 'th-a', 'a-2')
  // And the same after a restart.
  const [a2, b2] = [puppet('codex'), puppet('other-one')], next = talkOn(dir, [a2.provider, b2.provider])
  next.ask(knowing(next, { do: 'send', ...c.where, provider: 'other-one', message: 'x', subject: 's', label: 'l', base: 0, text: 'four', include: [], goOn: true }))
  assert.deepEqual(b2.last().ask.thread, { ...thread('th-b'), last: 'b-1' })

  assert.deepEqual(messages(r.lines).map((m) => [m.turn, m.provider, m.model]), [['t1', 'codex', 'codex-1'], ['t2', 'other-one', 'other-one-1'], ['t3', 'codex', 'codex-1']])
  let whose = 'codex'
  for (const l of r.lines) {
    if (l.kind === 'message') whose = l.provider
    assert.equal(l.provider, whose, `line ${l.line}`)
  }
})

test('there is no change in the middle of an answer', (t) => {
  const a = puppet('codex'), b = puppet('other-one'), talk = talkOn(folder(t), [a.provider, b.provider]), c = begun(talk)
  c.send('one')
  assert.equal(refused(() => c.send('two', { provider: 'other-one', include: [] })), 'under way')
  assert.equal(refused(() => c.fresh('other-one')), 'under way')
  assert.equal(b.asks.length, 0)
})

test('one that has not seen every turn before is refused, told which, and nothing is written or asked', (t) => {
  const dir = folder(t), a = puppet('codex'), b = puppet('other-one')
  const talk = talkOn(dir, [a.provider, b.provider]), c = begun(talk), r = reading(talk, c.where)
  c.send('the first words')
  whole(a, 'new', 'th-a', 'a-1')
  const lines = r.lines.length, to = { provider: 'other-one' }
  const no = refusal(() => c.send('two', to))
  assert.equal(no?.code, 'unseen turns')
  assert.match(no.message, /Other-one .*1 earlier message.*Nothing was sent/)
  const shown = talk.ask({ do: 'preview', ...c.where, subject: SUBJECT, label: 'Tests on #12', base: 0, text: 'two', ...to })
  assert.deepEqual([shown.thread, shown.unseen], ['new', ['t1']])
  assert.deepEqual(no.now, shown, 'it is told what a preview would say now')
  assert.deepEqual([r.lines.length, b.asks.length], [lines, 0])

  c.send('two', { ...to, include: [], message: 'mine' })
  const m = messages(r.lines).at(-1)!
  assert.deepEqual(m.unseen, ['t1'])
  assert.equal(m.shared, shown.shared, 'the very text that was shown')
  assert.equal(b.last().ask.shared, m.shared)
  const rows = m.shared.split('\n'), says = rows.filter((l) => /not included/.test(l))
  assert.equal(says.length, 1)
  assert.match(says[0]!, /[Ee]arlier turns.*not included.*1/)
  assert.ok(rows.indexOf(says[0]!) < rows.indexOf('The person typed:'), 'and not as words of the person')
  assert.ok(!m.shared.includes('the first words'), 'nothing of what was left out is in it')
  // Sent again it is the same message, whatever was seen meanwhile.
  assert.equal(c.send('two', { ...to, message: 'mine' }).again, true)
  whole(b, 'new', 'th-b', 'b-1')
  assert.equal(c.send('two', { ...to, include: [], message: 'mine' }).again, true)
  // The first has not seen that one, and says so with its own thread.
  const back = refusal(() => c.send('three'))
  assert.deepEqual([back?.code, back?.now?.thread, back?.now?.unseen], ['unseen turns', 'resumed', ['t2']])
  // Said for each message anew.
  c.send('three', { include: [] })
  whole(a, 'resumed', 'th-a', 'a-2')
  assert.equal(refused(() => c.send('four')), 'unseen turns')
})

test('where every turn before was seen nothing more is asked, and the message and its text say nothing of it', (t) => {
  const p = puppet(), talk = talkOn(folder(t), p.provider), c = begun(talk), r = reading(talk, c.where)
  c.send('one')
  whole(p, 'new', 'th', '1')
  assert.deepEqual(stands(talk, c.where, 'codex'), ['resumed', []])
  c.send('two')
  whole(p, 'resumed', 'th', '2')
  c.send('three', { include: [], unseen: undefined })
  assert.equal(messages(r.lines).length, 3)
  for (const m of messages(r.lines)) {
    assert.ok(!Object.hasOwn(m, 'unseen'))
    assert.doesNotMatch(m.shared, /not included/)
  }
})

test('a turn counts as seen only when the thread it goes on with is known to have it', (t) => {
  const dir = folder(t), p = puppet(), talk = talkOn(dir, p.provider)
  const unseen = (c: ReturnType<typeof begun>, on = talk): unknown => stands(on, c.where, 'codex')[1]
  // It never got there.
  const c = begun(talk)
  c.send('one')
  p.last().tell.ended({ how: 'failed', problem: 'no room', words: 'x' })
  assert.deepEqual(unseen(c), ['t1'])
  assert.equal(refused(() => c.send('two')), 'unseen turns')
  // It got there at another try.
  c.retry('t1', 1)
  whole(p, 'new', 'th', '1')
  assert.deepEqual(unseen(c), [])
  // It was stopped, and the provider had it.
  c.send('two')
  p.last().tell.thread('resumed', thread('th'), by('m'))
  p.last().tell.taken('2')
  c.cancel('t2')
  p.last().tell.ended({ how: 'cancelled' })
  assert.deepEqual(unseen(c), [])
  // The person asked for a new thread, which has nothing of it. Nor has it after a restart.
  c.fresh()
  assert.deepEqual([unseen(c), unseen(c, talkOn(dir, puppet().provider))], [['t1', 't2'], ['t1', 't2']])
  // A thread that was made anew, since no message was known to have reached the one before.
  const d = begun(talk)
  d.send('one')
  p.last().tell.thread('new', thread('first'), by('m'))
  p.last().tell.event(1, say('half'))
  p.last().tell.ended({ how: 'broken off', problem: 'child died', words: 'x' })
  assert.deepEqual(unseen(d), [], 'something of its answer came')
  d.send('two')
  p.last().tell.thread('new', thread('second'), by('m'))
  p.last().tell.taken('1')
  p.last().tell.ended({ how: 'done', last: 0 })
  assert.deepEqual(unseen(d), ['t1'], 'the thread it goes on with now has it not')
})

test('what is not a list of turns is refused, by a message and by a preview', (t) => {
  const p = puppet(), talk = talkOn(folder(t), p.provider), c = begun(talk)
  for (const include of [['t1'], 't1', null, {}, true]) {
    assert.equal(refused(() => c.send('x', { include })), 'bad request', JSON.stringify(include))
    assert.equal(refused(() => talk.ask({ do: 'preview', ...c.where, provider: 'codex', text: '', include })), 'bad request', JSON.stringify(include))
  }
  for (const unseen of ['t1', null, {}, [1]]) assert.equal(refused(() => c.send('x', { include: [], unseen })), 'bad request', JSON.stringify(unseen))
  assert.equal(p.asks.length, 0)
})

test('a yes is to one list: with another one by then, or with none, nothing is sent and the new one is told', (t) => {
  const a = puppet('codex'), b = puppet('other-one'), talk = talkOn(folder(t), [a.provider, b.provider]), c = begun(talk), r = reading(talk, c.where)
  c.send('one')
  whole(a, 'new', 'th-a', 'a-1')
  const to = { provider: 'other-one', include: [] }
  const no = (unseen: unknown, over: object = to) => {
    const lines = r.lines.length, asks = a.asks.length + b.asks.length, is = refusal(() => c.send('x', { ...over, unseen }))
    assert.deepEqual([r.lines.length, a.asks.length + b.asks.length], [lines, asks], 'nothing is written or asked')
    return is && [is.code, is.now?.unseen]
  }
  for (const unseen of [undefined, [], ['t2'], ['t1', 't2'], ['t1', 't1']]) assert.deepEqual(no(unseen), ['unseen turns', ['t1']], JSON.stringify(unseen))
  // A turn from elsewhere, and then a new thread from elsewhere.
  c.send('two', { ...to, unseen: ['t1'] })
  whole(b, 'new', 'th-b', 'b-1')
  c.send('three', { include: [] })
  whole(a, 'resumed', 'th-a', 'a-2')
  assert.deepEqual(no(['t1']), ['unseen turns', ['t1', 't3']])
  c.fresh('other-one')
  assert.deepEqual(no(['t1', 't3']), ['unseen turns', ['t1', 't2', 't3']])
  assert.deepEqual(no(['t1,t2,t3']), ['unseen turns', ['t1', 't2', 't3']])
  assert.deepEqual(no(['t3', 't2', 't1']), ['unseen turns', ['t1', 't2', 't3']], 'in their order')
  c.send('four', { ...to, unseen: ['t1', 't2', 't3'] })
  assert.deepEqual(messages(r.lines).at(-1)!.unseen, ['t1', 't2', 't3'])
})

test('a list that was told and is empty by then is another list too', (t) => {
  const p = puppet(), talk = talkOn(folder(t), p.provider), c = begun(talk)
  c.send('one')
  p.last().tell.ended({ how: 'failed', problem: 'no room', words: 'x' })
  c.retry('t1', 1)
  whole(p, 'new', 'th', '1')
  const no = refusal(() => c.send('two', { include: [], unseen: ['t1'] }))
  assert.deepEqual([no?.code, no?.now?.unseen], ['unseen turns', []])
  assert.match(no!.message, /has seen all of this conversation by now. Nothing was sent/)
  for (const over of [{}, { include: [], unseen: [] }, { include: [], unseen: undefined }]) {
    assert.equal(refused(() => c.send('two', over)), null, JSON.stringify(over))
    whole(p, 'resumed', 'th', '2')
  }
})

test('with nothing typed a preview says how the thread stands, for one that is not ready too, and in a conversation of that project alone', (t) => {
  const p = puppet(), b = puppet('other-one')
  b.provider.ready = () => ({ ready: false, why: 'closed' })
  const talk = talkOn(folder(t), [p.provider, b.provider]), ask = { do: 'preview', project: 'demo', provider: 'other-one' }
  const none = { provider: 'other-one', shared: null, digest: null, thread: 'new', unseen: [], included: [] }
  for (const text of ['', ' \n']) assert.deepEqual(talk.ask({ ...ask, text }), none)
  const c = begun(talk)
  c.send('one')
  whole(p, 'new', 'th', '1')
  assert.deepEqual(talk.ask({ ...ask, ...c.where, text: '' }), { ...none, unseen: ['t1'] })
  assert.equal(refused(() => talk.ask(ask)), 'bad request', 'a text has to be there')
  assert.equal(refused(() => talk.ask({ ...ask, ...c.where, project: 'other', text: '' })), 'no conversation')
  assert.equal(refused(() => talk.ask({ ...ask, conversation: `c-${'0'.repeat(32)}`, text: 'x', subject: 's', label: 'l', base: 0 })), 'no conversation')
})

test('a retry is for who had the message, and for nobody else', (t) => {
  const dir = folder(t), a = puppet('codex'), b = puppet('other-one')
  const talk = talkOn(dir, [a.provider, b.provider]), c = begun(talk)
  c.send('one', { provider: 'other-one' })
  b.last().tell.ended({ how: 'failed', problem: 'turn failed', words: 'x' })
  const again = { do: 'retry', ...c.where, turn: 't1', attempt: 1 }
  assert.equal(refused(() => talk.ask({ ...again, provider: 'codex' })), 'other provider')
  assert.equal(refused(() => talk.ask(again)), 'bad request', 'a request says who')
  assert.deepEqual([a.asks.length, b.asks.length], [0, 1])
  assert.deepEqual(talk.ask({ ...again, provider: 'other-one' }), { provider: 'other-one', turn: 't1', attempt: 1 })
  b.last().tell.ended({ how: 'failed', problem: 'turn failed', words: 'x' })
  const next = talkOn(dir, a.provider)
  assert.equal(refused(() => next.ask({ ...again, provider: 'other-one', attempt: 2 })), 'other provider', 'and not when they answer here no more')
  assert.equal(a.asks.length, 0)
})

test('a new thread is of the one that is named. The others stay', (t) => {
  const a = puppet('codex'), b = puppet('other-one')
  const talk = talkOn(folder(t), [a.provider, b.provider]), c = begun(talk), r = reading(talk, c.where)
  c.send('one')
  whole(a, 'new', 'th-a', 'a-1')
  c.send('two', { provider: 'other-one', include: [] })
  whole(b, 'new', 'th-b', 'b-1')
  for (const provider of [undefined, 'none', 7]) assert.equal(refused(() => talk.ask({ do: 'new thread', ...c.where, provider })), 'bad request', String(provider))
  assert.equal(refused(() => c.fresh('nobody-here')), 'other provider')
  c.fresh('other-one')
  c.fresh('other-one')
  assert.deepEqual(r.lines.filter((l) => l.kind === 'new thread').map((l) => l.provider), ['other-one'], 'asked twice it is one wish')
  assert.deepEqual([stands(talk, c.where, 'codex'), stands(talk, c.where, 'other-one')], [['resumed', ['t2']], ['new', ['t1', 't2']]])
  c.send('three', { include: [] })
  assert.deepEqual(a.last().ask.thread, { ...thread('th-a'), last: 'a-1' })
})

test('who is not known here can be read and not sent to', (t) => {
  // `constructor` is a usable id, and a name that every object has.
  for (const id of ['somebody-old', 'constructor']) {
    const dir = folder(t), old = puppet(id), c = begun(talkOn(dir, old.provider))
    c.send('one')
    whole(old, 'new', 'th', '1')
    const p = puppet(), talk = talkOn(dir, p.provider)
    const { lines } = talk.ask({ do: 'kept', ...c.where }) as { lines: Line[] }
    assert.ok(lines.length === 8 && lines.every((l) => l.provider === id))
    const text = fs.readFileSync(journal(dir, c.where.conversation), 'utf8')
    const message = { do: 'send', message: 'x', subject: 's', label: 'l', base: 0, text: 'x' }
    for (const asked of [{ ...message, include: [] }, { do: 'preview', text: '' }, { do: 'new thread' }, { do: 'start', subject: 's', label: 'l' }]) {
      const no = refusal(() => talk.ask({ ...c.where, provider: id, ...asked }))
      assert.equal(no?.code, 'other provider', asked.do)
      assert.ok(no.message.includes(id) && /Codex/.test(no.message), no.message)
    }
    assert.equal(fs.readFileSync(journal(dir, c.where.conversation), 'utf8'), text)
    // Somebody who is here goes on with the conversation, and is told that there is more of it.
    assert.equal(refused(() => talk.ask({ ...message, ...c.where, provider: 'codex' })), 'unseen turns')
  }
})

test('what one says of an attempt that is over is not let in, while another answers', (t) => {
  const a = puppet('codex'), b = puppet('other-one'), talk = talkOn(folder(t), [a.provider, b.provider]), c = begun(talk), r = reading(talk, c.where)
  c.send('one')
  whole(a, 'new', 'th-a', 'a-1')
  c.send('two', { provider: 'other-one', include: [] })
  const lines = r.lines.length, { tell } = a.last()
  assert.equal(tell.event(2, put('late')).ok, false)
  tell.thread('new', thread('th-x'), by('m'))
  tell.taken('x')
  tell.note('late', 'x')
  tell.ended({ how: 'done', last: 2 })
  assert.equal(r.lines.length, lines)
  whole(b, 'new', 'th-b', 'b-1')
  assert.equal(eventsIn(r.lines).at(-1)?.type, 'done')
})

test('what one cannot do is not taken from it, and it is not asked to do it', (t) => {
  // No proposals: text only.
  const p = puppet('plain', { can: { stop: true, resume: true } }), talk = talkOn(folder(t), p.provider), c = begun(talk), r = reading(talk, c.where)
  c.send('one')
  assert.equal(p.last().tell.event(1, put('a')).ok, false)
  assert.equal(p.last().tell.event(1, say('only words')).ok, true)
  p.last().tell.ended({ how: 'done', last: 1 })
  assert.deepEqual(kindsIn(r.lines).slice(3), ['note', 'say', 'done', 'ended'])
  // No thread to go on with: it has seen none of what was before.
  const q = puppet('forgetful', { can: { propose: true } }), other = talkOn(folder(t), q.provider), d = begun(other)
  d.send('one')
  whole(q, 'new', 'th', '1')
  const no = refusal(() => d.send('two'))
  assert.deepEqual([no?.code, no?.now?.thread], ['unseen turns', 'new'])
  d.send('two', { include: [] })
  assert.deepEqual([q.last().ask.thread, q.last().ask.before], [null, []])
  // Nor has one that never spoke of a thread.
  const e = begun(other)
  e.send('one')
  q.last().tell.ended({ how: 'done', last: 0 })
  assert.deepEqual(stands(other, e.where, 'forgetful'), ['new', ['t1']])
})

test('the list says of each who it is and what it can, and a missing "can" is a no', (t) => {
  const a = puppet('codex'), b = puppet('plain', { can: {}, model: null }), talk = talkOn(folder(t), [a.provider, b.provider])
  b.provider.ready = () => ({ ready: false, why: 'closed' })
  const { providers, ...rest } = talk.ask({ do: 'state' }) as { providers: object[] }
  assert.deepEqual(rest, { first: 'codex', provider: 'codex', ready: true })
  assert.deepEqual(providers, [
    { id: 'codex', name: 'Codex', kind: 'model', at: 'Somewhere', model: 'codex-1', goes: 'It goes to codex.', scope: scopeOf(talk, 'codex'), can: { propose: true, stop: true, resume: true, account: false }, ready: true },
    { id: 'plain', name: 'Plain', kind: 'model', at: 'Somewhere', model: null, goes: 'It goes to plain.', scope: scopeOf(talk, 'plain'), can: { propose: false, stop: false, resume: false, account: false }, ready: false, why: 'closed' },
  ])
  assert.equal(refused(() => begun(talk, 'demo', 'plain')), 'nobody')
  for (const id of ['', 'Codex', '9x', 'a b', '../x', 'none', 'x'.repeat(41)]) assert.throws(() => talkOn('unused', puppet('x', { id }).provider), /id/, id)
  assert.throws(() => talkOn('unused', [puppet('x').provider, puppet('x').provider]), /id/)
})

test('a line of somebody else than the turn is with is damage, and so is a list of turns that are not there', () => {
  const all = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'codex.jsonl'), 'utf8').trimEnd().split('\n')
  const as = (n: number, over: object) => all.map((l, i) => (i === n - 1 ? JSON.stringify({ ...(JSON.parse(l) as object), ...over }) : l))
  const read = (lines: string[]) => readLines(Buffer.from(lines.map((l) => `${l}\n`).join('')))
  // Lines 3 to 10 are of the first turn, 15 begins the second try of the second, 31 says that the one before was cut.
  for (const n of [3, 4, 5, 6, 7, 10, 15, 17, 20, 23, 31, 32]) assert.throws(() => read(as(n, { provider: 'other-one' })), Damaged, `line ${n}`)
  for (const provider of [undefined, 'Codex', '', 'a b', 7]) for (const n of [1, 11, 24]) assert.throws(() => read(as(n, { provider })), Damaged, `line ${n} of ${String(provider)}`)
  for (const unseen of ['t1', [], ['t9'], ['t2'], ['t1', 't1'], [1]]) assert.throws(() => read(as(11, { unseen })), Damaged, JSON.stringify(unseen))
  assert.throws(() => read(as(25, { unseen: ['t2', 't1'] })), Damaged, 'the oldest is first')
  assert.throws(() => read(as(11, { model: 7 })), Damaged)
  const both = ['t1', 't2']
  for (const over of [{ included: [] }, { included: ['t1'] }, { unseen: both, included: 't1' }, { unseen: ['t1'], included: ['t2'] }, { unseen: both, included: ['t2', 't1'] }, { unseen: both, included: ['t1', 't1'] }]) assert.throws(() => read(as(25, over)), Damaged, JSON.stringify(over))
  // Line 15 tries the second turn again. What it says of the turns before is whole, or it says nothing.
  const own = { unseen: ['t1'], included: ['t1'], shared: 'x' }
  assert.deepEqual(read(as(15, own)).state.turns[1]?.attempts[1]?.told, own)
  assert.deepEqual(read(as(15, { ...own, unseen: [], included: [] })).state.turns[1]?.attempts[1]?.told?.unseen, [])
  for (const over of [{ unseen: undefined }, { included: undefined }, { shared: undefined }, { shared: 7 }, { unseen: ['t2'], included: [] }, { unseen: ['t9'], included: [] }, { unseen: [] }]) assert.throws(() => read(as(15, { ...own, ...over })), Damaged, JSON.stringify(over))
  assert.deepEqual(read(as(25, { unseen: both, included: ['t2'] })).state.turns[2]?.included, ['t2'])
  assert.deepEqual(read(as(25, { unseen: ['t1', 't2'], model: 'm' })).state.turns[2]?.unseen, ['t1', 't2'])
  // A new thread of somebody else leaves this one's as it is.
  assert.equal(read(as(24, { provider: 'other-one' })).state.fresh.get('codex'), undefined)
})

test('a new thread is told apart by the try it was asked for after: the same message again is in it', (t) => {
  const dir = folder(t), p = puppet(), talk = talkOn(dir, p.provider), c = begun(talk), r = reading(talk, c.where)
  c.send('one')
  whole(p, 'new', 'A', '1')
  c.send('two')
  p.last().tell.ended({ how: 'failed', problem: 'thread gone', words: 'x' })
  c.fresh()
  assert.deepEqual(stands(talk, c.where, 'codex'), ['new', ['t1', 't2']])
  c.retry('t2', 1)
  assert.deepEqual([p.last().ask.thread, p.last().ask.unsure, p.last().ask.before], [null, [], []], 'the try before it went to the thread before')
  p.last().tell.ended({ how: 'broken off', problem: 'child died', words: 'x' })
  c.retry('t2', 2)
  assert.deepEqual(p.last().ask.unsure, [`${c.where.conversation}:t2:1`], 'one since then may be in this one')
  whole(p, 'new', 'B', '2')
  for (const on of [talk, talkOn(dir, puppet().provider)]) assert.deepEqual(stands(on, c.where, 'codex'), ['resumed', ['t1']])
  c.send('three', { include: [] })
  const m = messages(r.lines).at(-1)!
  assert.deepEqual(m.unseen, ['t1'])
  assert.match(m.shared, /not included here: 1, as data: \["t1"\]$/m)
  assert.deepEqual([p.last().ask.before, p.last().ask.unsure, p.last().ask.thread?.last], [['two'], [`${c.where.conversation}:t2:1`], '2'])
  // The one kept by the version before says the same.
  const { state } = readLines(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'codex-again.jsonl')))
  assert.deepEqual(standing(state, 'codex', true), { thread: 'resumed', unseen: ['t1'] })
})

test('what one never took is not said to another as a message it may have', (t) => {
  const a = puppet('codex'), b = puppet('other-one'), talk = talkOn(folder(t), [a.provider, b.provider]), c = begun(talk)
  c.send('one')
  a.last().tell.ended({ how: 'broken off', problem: 'child died', words: 'x' })
  c.send('two', { provider: 'other-one', include: [] })
  assert.deepEqual(b.last().ask.unsure, [])
  b.last().tell.ended({ how: 'broken off', problem: 'child died', words: 'x' })
  c.send('three', { include: [] })
  assert.deepEqual(a.last().ask.unsure, [`${c.where.conversation}:t1:0`])
})

test('a restart, a close and a cut while the second one answers: the end is of that one, and its thread is kept', async (t) => {
  for (const closed of [false, true]) for (const cut of [false, true]) {
    const what = `closed ${closed}, cut ${cut}`
    const dir = folder(t), a = puppet('codex'), b = puppet('other-one'), talk = talkOn(dir, [a.provider, b.provider]), c = begun(talk)
    c.send('one')
    whole(a, 'new', 'th-a', 'a-1')
    c.send('two', { provider: 'other-one', include: [] })
    const { tell } = b.last()
    tell.thread('new', thread('th-b'), by('m'))
    tell.taken('b-1')
    tell.event(1, say('half an ans'))
    if (closed) await talk.close()
    const file = journal(dir, c.where.conversation)
    if (cut) fs.writeFileSync(file, fs.readFileSync(file).subarray(0, -9))
    const [a2, b2] = [puppet('codex'), puppet('other-one')], next = talkOn(dir, [a2.provider, b2.provider])
    const { lines, closed: shut } = next.ask({ do: 'kept', ...c.where }) as { lines: Line[]; closed?: string }
    assert.equal(shut, undefined, what)
    const end = lines.at(-1)!
    assert.ok(end.kind === 'ended' && end.provider === 'other-one' && end.how === 'broken off' && end.problem === (closed && !cut ? 'shut down' : 'restarted'), `${what}: ${JSON.stringify(end)}`)
    assert.deepEqual(lines.filter((l) => l.kind === 'cut').map((l) => l.provider), cut ? ['codex'] : [], what)
    next.ask(knowing(next, { do: 'send', ...c.where, provider: 'other-one', message: 'x', subject: 's', label: 'l', base: 0, text: 'three', include: [], goOn: true }))
    assert.deepEqual(b2.last().ask.thread, { ...thread('th-b'), last: 'b-1' }, what)
  }
})

test('a message that is sent again is for who had it. For another it is refused, and where who had it is not here any more it is still told of', (t) => {
  const dir = folder(t), a = puppet('codex'), b = puppet('other-one'), talk = talkOn(dir, [a.provider, b.provider]), c = begun(talk), r = reading(talk, c.where)
  c.send('one', { message: 'mine' })
  const lines = r.lines.length
  for (const provider of ['other-one', 'not-here']) assert.equal(refused(() => c.send('one', { message: 'mine', provider })), 'other provider', provider)
  assert.deepEqual([r.lines.length, a.asks.length, b.asks.length], [lines, 1, 0])
  assert.equal(c.send('one', { message: 'mine' }).again, true)
  whole(a, 'new', 'th', '1')
  const next = talkOn(dir, b.provider), again = { do: 'send', ...c.where, provider: 'codex', message: 'mine', subject: SUBJECT, label: 'Tests on #12', base: 0, text: 'one' }
  assert.equal(next.ask(again).again, true)
  assert.equal(refused(() => next.ask({ ...again, message: 'another' })), 'other provider')
  assert.equal(b.asks.length, 0)
})
