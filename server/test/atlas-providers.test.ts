// Who answers, chosen by the person: what the page takes for a list, what a choice changes, and that no message
// crosses to another provider but with the text that was seen.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { ROOT } from '../src/config.ts'
import { digestOf, standIn, three } from '../../web/src/atlas/providers/fixture.ts'
import { answered, changed, choose, leave, open, readProviders, readShown, start, tick, yes } from '../../web/src/atlas/providers/providers.ts'
import type { Choice, Provider } from '../../web/src/atlas/providers/providers.ts'
import { chosenSays, crossingSays, nameIn } from '../../web/src/atlas/providers/words.ts'

const one = three[0]!
const plain = (s: string) => s.replace(/[\u2066-\u2069]/g, '')
const DESIGN = { pieces: 2 }

test('a list is taken whole or not at all, and what is not said to be there is not there', () => {
  assert.deepEqual(readProviders({ ok: true, providers: three, first: 'codex', provider: 'codex' }), { all: three, first: 'codex' })
  assert.deepEqual(readProviders({ providers: [], first: null }), { all: [], first: null })
  assert.equal(readProviders({ providers: three, first: 'gone' })?.first, null, 'nobody is picked who is not there')
  const bare = readProviders({ providers: [{ id: 'x', name: 'X', kind: 'model', goes: '' }] })?.all[0]
  assert.deepEqual([bare?.ready, bare?.can, bare?.model, bare?.at], [false, { propose: false, stop: false, resume: false }, null, ''])
  for (const wrong of [{ id: 'X' }, { id: '../x' }, { id: 'x y' }, { id: '__proto__' }, { id: 'a'.repeat(41) }, { name: ' ' }, { name: 7 }, { name: 'n'.repeat(61) }, { kind: 'other' }, { goes: undefined }, { why: 1 }, { model: 3 }]) {
    assert.equal(readProviders({ providers: [three[1], { ...one, ...wrong }] }), null, JSON.stringify(wrong))
  }
  for (const wrong of [null, [], {}, { providers: {} }, { providers: [one, one] }, { providers: [null] }]) assert.equal(readProviders(wrong), null, JSON.stringify(wrong))
})

test('the text that would go is one for who was chosen, and names no turn that is not unseen', () => {
  const said = { ok: true, provider: 'codex', shared: 'a', digest: digestOf('a'), thread: 'new', unseen: ['t1', 't2'], included: ['t2'] }
  assert.deepEqual(readShown(said, 'codex'), { shared: 'a', digest: digestOf('a'), thread: 'new', unseen: ['t1', 't2'], included: ['t2'] })
  assert.deepEqual(readShown({ ...said, shared: null, digest: null, included: undefined }, 'codex')?.included, [], 'without a message there is no text')
  assert.equal(readShown(said, 'claude'), null)
  for (const wrong of [{ shared: null }, { digest: null }, { digest: 'A'.repeat(64) }, { digest: 'ab' }, { thread: 'old' }, { unseen: ['t1', 't1'] }, { included: ['t3'] }, { included: ['t2', 't1'] }, { unseen: 'all' }, { shared: 1 }]) {
    assert.equal(readShown({ ...said, ...wrong }, 'codex'), null, JSON.stringify(wrong))
  }
})

/** A page over a stand-in: it asks whenever something changed, and sends only what `yes` gives. */
function page(all: readonly Provider[] = three) {
  const server = standIn(all)
  let c: Choice = start(all[0]!.id), text = ''
  const ask = () => {
    const x = c.crossing
    if (x?.asked != null) c = answered(c, x.asked, server.preview({ provider: c.to!, text, design: DESIGN, include: x.ticks }))
  }
  return {
    server, get choice() { return c },
    to(id: string) { c = choose(c, id) },
    type(words: string) { text = words; c = changed(c); ask() },
    tick(turn: string, on = true) { c = tick(c, turn, on); ask() },
    leave() { c = leave(c) },
    send() {
      const got = server.send({ text, design: DESIGN, provider: c.to!, ...(yes(c) ?? {}) }, 'An answer.')
      if (got.ok) { c = leave(c); text = '' } else if (got.code === 'unseen turns') { c = open(c); ask() }
      return got.ok ? 'sent' : got.code
    },
  }
}

for (const order of [['claude', 'codex', 'claude'], ['codex', 'sample-three', 'codex'], ['sample-three', 'claude', 'sample-three']] as const) {
  test(`there and back again, ${order.join(', ')}: nothing goes before a yes, and each gets only what was ticked`, () => {
    const [a, b] = order, p = page()
    p.to(a); p.type('First')
    assert.equal(p.send(), 'sent', 'the first message has nothing to cross')
    p.type('Second')
    p.to(b)
    assert.deepEqual([p.send(), p.server.sent.length], ['unseen turns', 1], 'it opens what would go, and sends nothing')
    const x = p.choice.crossing!
    assert.deepEqual([x.ticks, x.shown?.unseen, x.shown?.thread], [[], ['t1'], 'new'])
    assert.ok(!x.shown!.shared!.includes('First') && x.shown!.shared!.includes('1 of 1 earlier messages'))
    p.leave()
    assert.deepEqual([p.server.sent.length, p.choice.to, p.choice.crossing], [1, b, null], 'left, nobody got anything')
    p.send(); p.tick('t1')
    const seen = p.choice.crossing!.shown!.shared
    assert.ok(seen!.includes('First'))
    assert.deepEqual([p.send(), p.server.sent.at(-1)], ['sent', { provider: b, shared: seen }], 'what went is what was seen')
    p.to(a); p.type('Third')
    assert.equal(p.send(), 'unseen turns')
    assert.deepEqual([p.choice.crossing?.shown?.unseen, p.choice.crossing?.shown?.thread], [['t2'], 'resumed'], 'its own turn is not asked about again')
    assert.equal(p.send(), 'sent', 'a yes to nothing going along')
    assert.ok(!p.server.sent.at(-1)!.shared.includes('Second'))
    p.to(b); p.type('Fourth')
    p.send()
    assert.deepEqual(p.choice.crossing?.shown?.unseen, ['t3'], 'what went along was seen')
  })
}

test('a text that is not the one in sight cannot be sent', () => {
  const server = standIn(three), m = { provider: 'codex', text: 'Go on', design: DESIGN }
  server.send({ ...m, provider: 'claude' }, 'One')
  let c = open(choose(start('claude'), 'codex'))
  assert.equal(yes(c), null, 'nothing was shown yet')
  const first = c.crossing!.asked!
  c = answered(c, first, server.preview(m))
  const now = yes(c)
  assert.deepEqual(now?.include, [])
  const later = changed(c)
  assert.equal(yes(later), null, 'the words changed')
  assert.equal(yes(answered(later, first, server.preview(m))), null, 'an answer to the question before counts for nothing')
  assert.ok(later.crossing!.shown, 'the old one stays in sight meanwhile')
  assert.equal(yes(tick(c, 't1', true)), null)
  assert.equal(tick(c, 'other', true), c)
  // The server holds to it as well.
  assert.equal(server.send({ ...m, text: 'Go on!', ...now! }, 'x').ok, false)
  assert.equal(server.sent.length, 1)
  // An answer with other turns in it than were ticked, or none at all.
  const t = tick(c, 't1', true), asked = t.crossing!.asked!
  assert.match(answered(t, asked, server.preview(m)).crossing!.why, /not the one/)
  const failed = answered(t, asked, { ok: false }, 'The server did not answer.')
  assert.deepEqual([yes(failed), failed.crossing!.why, failed.crossing!.ticks], [null, 'The server did not answer.', ['t1']])
  // Nothing typed any more: there is no text to say yes to.
  assert.equal(yes(answered(t, asked, server.preview({ ...m, text: ' ', include: ['t1'] }))), null)
})

test('another choice takes what was ticked for the one before with it, and an earlier question does not come back', () => {
  const server = standIn(three), m = { provider: 'codex', text: 'Go on', design: DESIGN }
  server.send({ ...m, provider: 'claude' }, 'One')
  let c = open(choose(start('claude'), 'codex'))
  c = tick(answered(c, c.crossing!.asked!, server.preview(m)), 't1', true)
  const asked = c.crossing!.asked!, other = open(choose(c, 'sample-three'))
  assert.deepEqual([other.crossing!.ticks, other.crossing!.shown], [[], null])
  assert.notEqual(other.crossing!.asked, asked)
  assert.equal(answered(other, asked, server.preview({ ...m, include: ['t1'] })), other)
  assert.equal(choose(c, 'codex'), c, 'the same again is no change')
  assert.equal(open(start(null)).crossing, null)
})

test('what is said of a choice names who it is by the list, and what is in the way comes first', () => {
  const says = (to: string | null, now = {}, all: readonly Provider[] = three) => plain(chosenSays(all, to, { answering: null, unseen: 0, ...now }))
  assert.equal(says('claude'), 'Claude answers.')
  assert.equal(says('sample-three'), 'Sample three answers in words only and does not change the design.')
  assert.equal(says('codex', { answering: 'claude', unseen: 2 }), 'Claude finishes its answer. The next message goes to Codex. Codex has not seen 2 messages here. You see what goes along before you send.')
  assert.equal(says('codex', { answering: 'codex' }), 'Codex answers.')
  assert.equal(says('claude', { unseen: 2, answering: 'codex' }, [{ ...one, ready: false, why: 'Nobody is signed in.' }]), 'Claude cannot answer yet. Nobody is signed in.')
  assert.equal(says('claude', {}, [{ ...one, model: 'm-1' }]), 'Claude answers, with m-1.')
  assert.equal(says('claude', {}, [{ ...one, kind: 'script' }]), 'Claude calls no model.')
  assert.equal(says('old-one'), 'old-one is not here any more. Choose who answers.')
  assert.deepEqual([says(null), says('claude', {}, [])], ['Choose who answers.', 'Nobody answers here.'])
  assert.equal(plain(nameIn(three, 'old-one')), 'old-one')
  const x = { ticks: ['t1'], asked: null, why: '', shown: { shared: 'a', digest: '', thread: 'resumed' as const, unseen: ['t1', 't2'], included: ['t1'] } }
  assert.deepEqual(Object.values(crossingSays(one, x)).map(plain), ['Claude has not seen 2 messages', 'It goes on in its own earlier thread and knows only what is in that.', '1 of 2 goes along.'])
  assert.equal(crossingSays(one, { ...x, ticks: [] }).along, 'None of it goes along unless you tick it.')
})

test('nothing but the made-up list names a vendor', () => {
  const dir = path.join(ROOT, 'web', 'src', 'atlas', 'providers')
  for (const f of fs.readdirSync(dir)) if (f !== 'fixture.ts') assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /claude|codex|openai|anthropic/i, f)
})
