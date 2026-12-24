// The script, through the acceptance steps that are not the screen's. Held and let go, never waited for
// by the clock.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { CanvasEvent, Op } from '../../atlas/src/canvas/events.ts'
import { createOffline } from '../src/offline.ts'
import { begun, closing, eventsIn, FIRST, folder, kindsIn, reading, refused, SECOND, SUBJECT, talkOn } from './helpers.ts'

function bench(t: TestContext) {
  const talk = talkOn(folder(t), createOffline({ pace: 0 }), { cancelMs: 5 })
  closing(t, () => talk.close())
  const c = begun(talk)
  const r = reading(talk, c.where)
  const direct = (asked: object) => talk.ask({ do: 'direct', ...asked })
  const seq = (n: number, from = 0) => r.until((l) => l.kind === 'event' && l.event.seq === n, from)
  return { talk, ...c, r, direct, seq }
}
const ops = (events: CanvasEvent[]): Op[] => events.flatMap((e) => (e.type === 'propose' ? e.ops : []))
const said = (events: CanvasEvent[]): string => events.map((e) => (e.type === 'say' ? e.text : '')).join('')

test('step 1: plain words get a reply in pieces, with a heading, the result, its evidence and an action one after another', async (t) => {
  const b = bench(t)
  b.direct({ hold: 3 })
  b.send(FIRST)
  await b.seq(2)
  assert.equal(b.r.lines.filter((l) => l.kind === 'message').length, 1)
  assert.deepEqual(kindsIn(b.r.lines).slice(-2), ['say', 'propose'], 'a piece is there while the reply is not whole')
  b.direct({ go: true })
  assert.equal((await b.r.ended()).how, 'done')
  const events = eventsIn(b.r.lines)
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i))
  const puts = ops(events).filter((o) => o.op === 'put')
  assert.deepEqual(puts.slice(0, 4).map((o) => o.kind), ['heading', 'action', 'result', 'evidence'])
  assert.ok(events.filter((e) => e.type === 'say').length >= 3)
  const result = puts[2]
  assert.ok(result?.kind === 'result' && result.ref === SUBJECT && result.texts.covers === 'a1b2c3d')
  assert.match(said(events), /script, not a model/)
  assert.ok(b.r.lines.every((l) => l.provider === 'offline'), 'every line says who')
})

test('step 2: held in the middle, it goes on with another piece and tries to replace the way back', async (t) => {
  const b = bench(t)
  b.direct({ hold: 8 })
  b.send(FIRST)
  await b.seq(7)
  assert.ok(ops(eventsIn(b.r.lines)).some((o) => o.id === 'way-back'))
  const before = b.r.lines.length
  b.direct({ go: true })
  await b.r.ended()
  const after = ops(eventsIn(b.r.lines.slice(before)))
  assert.ok(after.some((o) => o.op === 'put' && o.id === 'way-back'))
  assert.ok(after.some((o) => o.id === 'lead'))
  assert.ok(after.some((o) => o.op === 'set' && o.id === 'title'))
})

test('step 3: the second turn keeps the first result, puts a newer one beside it and says what each covers', async (t) => {
  const b = bench(t)
  b.send(FIRST)
  await b.r.ended()
  const from = b.r.lines.length
  b.send(SECOND, { base: 1 })
  await b.r.ended(from)
  const second = eventsIn(b.r.lines.slice(from))
  assert.ok(second[0]?.type === 'open' && second[0].base === 1)
  const all = ops(second)
  const first = all.filter((o) => o.id === 'last')
  assert.ok(first.length === 1 && first[0]?.op === 'set' && !first[0].texts?.covers && !first[0].texts?.text, 'the first is the same piece, with the same result')
  const newer = all.find((o) => o.id === 'newer'), kept = first[0]?.op === 'set' && first[0].box
  assert.ok(kept && newer?.op === 'put' && newer.texts.covers && newer.box.y === kept.y && newer.box.x >= kept.x + kept.w, 'and the newer one is beside it')
  assert.ok(!all.some((o) => o.id === 'way-back'), 'with no design along, nobody knows where it is, and it is left alone')

  // With the design along, it is said to stay where the person has it.
  const box = { x: 1, y: 14, w: 7, h: 2 }
  const pieces = [{ id: 'way-back', kind: 'action', box, texts: { text: 'Whole project' }, set: ['box'], pinned: false, offered: true }]
  const then = b.r.lines.length
  b.send(SECOND, { base: 1, design: { brief: { v: 1, project: 'demo', revision: 1, columns: 24, rows: 16, pieces, removed: [], choices: [] }, picked: null } })
  await b.r.ended(then)
  assert.deepEqual(ops(eventsIn(b.r.lines.slice(then))).filter((o) => o.id === 'way-back'), [{ op: 'set', id: 'way-back', box }])
})

test('what it does not know, and the second request with no first, get an honest answer and no proposal', async (t) => {
  for (const text of ['Delete every file.', '<script>alert(1)</script>', SECOND]) {
    const b = bench(t)
    b.send(text)
    assert.equal((await b.r.ended()).how, 'done')
    assert.deepEqual(ops(eventsIn(b.r.lines)), [])
    assert.match(said(eventsIn(b.r.lines)), /This is a script/)
  }
})

test('step 4: it fails, breaks off, repeats, is late and is deaf when told to, for one answer only', async (t) => {
  const failing = bench(t)
  failing.direct({ fault: 'fail', at: 4 })
  failing.send(FIRST)
  const failed = await failing.r.ended()
  assert.ok(failed.how === 'failed' && failed.problem === 'script')
  assert.equal(eventsIn(failing.r.lines).at(-1)?.type, 'failed')
  const from = failing.r.lines.length
  failing.retry('t1', 1)
  assert.equal((await failing.r.ended(from)).how, 'done')

  const breaking = bench(t)
  breaking.direct({ fault: 'break off', at: 4 })
  breaking.send(FIRST)
  assert.equal((await breaking.r.ended()).how, 'broken off')
  assert.deepEqual(eventsIn(breaking.r.lines).map((e) => e.seq), [0, 1, 2, 3])

  const plain = bench(t)
  plain.send(FIRST)
  await plain.r.ended()
  const repeating = bench(t)
  repeating.direct({ fault: 'repeat', at: 4 })
  repeating.send(FIRST)
  await repeating.r.ended()
  assert.deepEqual(kindsIn(repeating.r.lines), kindsIn(plain.r.lines))

  const late = bench(t)
  late.direct({ fault: 'late', hold: 4 })
  late.send(FIRST)
  await late.seq(3)
  late.cancel()
  await late.r.ended()
  assert.deepEqual(kindsIn(late.r.lines).slice(-4), ['stopping', 'note', 'cancelled', 'ended'])

  const deaf = bench(t)
  deaf.direct({ fault: 'deaf' })
  deaf.send(FIRST)
  deaf.cancel()
  const end = await deaf.r.ended()
  assert.ok(end.how === 'cancelled' && !end.confirmed)
})

test('a held answer can be stopped, or told to go wrong where it stands, and only known directions are taken', async (t) => {
  const b = bench(t)
  assert.equal(refused(() => b.direct({ go: true })), 'bad request')
  b.direct({ hold: 2 })
  b.send(FIRST)
  await b.seq(1)
  b.direct({ go: true, hold: 4 })
  await b.seq(3)
  b.direct({ go: true, fault: 'break off', at: 5 })
  await b.r.ended()
  assert.equal(eventsIn(b.r.lines).at(-1)?.seq, 4)
  for (const asked of [{ hold: 0 }, { hold: 'x' }, { pace: -1 }, { fault: 'explode' }, { at: 1.5 }, { go: 1 }, { command: 'x' }]) assert.equal(refused(() => b.direct(asked)), 'bad request', JSON.stringify(asked))
})
