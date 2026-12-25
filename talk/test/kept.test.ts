// What is on the disk after a crash, a restart or damage, and what is then said of it.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Line } from '../src/lines.ts'
import { begun, eventsIn, folder, journal, kindsIn, puppet, put, reading, refused, say, talkOn } from './helpers.ts'

// A conversation with one whole answer and one under way.
function half(t: TestContext) {
  const dir = folder(t)
  const p = puppet()
  const talk = talkOn(dir, p.provider)
  const c = begun(talk)
  c.send('one')
  p.last().tell.event(1, { type: 'other' })
  p.last().tell.event(1, put('kept'))
  p.last().tell.ended({ how: 'done', last: 1 })
  c.send('two')
  p.last().tell.event(1, say('half an ans'))
  const file = journal(dir, c.where.conversation)
  return { dir, file, where: c.where, p, talk, cancel: () => c.cancel('t2'), text: fs.readFileSync(file, 'utf8') }
}
const kept = (dir: string, where: object): Line[] => (talkOn(dir, puppet().provider).ask({ do: 'kept', ...where }) as { lines: Line[] }).lines
const damaged = (dir: string, where: object): string | null => refused(() => kept(dir, where))

test('after a restart an answer under way is broken off, once, and can be tried again', (t) => {
  const h = half(t)
  const lines = kept(h.dir, h.where)
  const end = lines.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'restarted' && end.turn === 't2')
  assert.equal(eventsIn(lines).at(-1)?.type, 'say', 'the contract is not made to say what nobody said')
  assert.deepEqual(kept(h.dir, h.where), lines, 'a second look writes nothing')
  assert.ok(fs.readFileSync(h.file, 'utf8').startsWith(h.text), 'what was there is as it was')
  const p = puppet()
  const next = talkOn(h.dir, p.provider)
  assert.deepEqual(next.ask({ do: 'retry', provider: 'codex', ...h.where, turn: 't2', attempt: 1, goOn: true }), { provider: 'codex', turn: 't2', attempt: 1 })
})

test('a restart after a stop, or between the last event and its end, says what is known', (t) => {
  const stopped = half(t)
  stopped.cancel()
  const end = kept(stopped.dir, stopped.where).at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'cancelled' && !end.confirmed)

  const whole = half(t)
  whole.p.last().tell.ended({ how: 'done', last: 1 })
  const rows = fs.readFileSync(whole.file, 'utf8').trimEnd().split('\n')
  assert.equal((JSON.parse(rows.at(-1)!) as Line).kind, 'ended')
  fs.writeFileSync(whole.file, `${rows.slice(0, -1).join('\n')}\n`)
  const last = kept(whole.dir, whole.where).at(-1)
  assert.ok(last?.kind === 'ended' && last.how === 'done')
})

test('a line cut short at any byte is passed over and said, and the conversation goes on', (t) => {
  const h = half(t)
  const whole = h.text.trimEnd().split('\n')
  const before = `${whole.slice(0, -1).join('\n')}\n`
  const last = whole.at(-1)!
  for (const cut of [1, 2, Math.floor(last.length / 2), last.length - 1]) {
    fs.writeFileSync(h.file, before + last.slice(0, cut))
    const lines = kept(h.dir, h.where)
    assert.deepEqual(kindsIn(lines).slice(-2), ['cut', 'ended'], String(cut))
    const said = lines.at(-2) as Extract<Line, { kind: 'cut' }>
    assert.deepEqual([said.of, said.line], [whole.length, whole.length + 1])
    assert.ok(!kindsIn(lines).slice(-3).includes('say'), 'the half line is not told')
    assert.deepEqual(kept(h.dir, h.where), lines, 'and it reads the same the next time')
    const p = puppet()
    assert.equal(refused(() => talkOn(h.dir, p.provider).ask({ do: 'retry', provider: 'codex', ...h.where, turn: 't2', attempt: 1, goOn: true })), null)
    assert.equal(damaged(h.dir, h.where), null)
  }
  // The whole line without its end was written, so it counts.
  fs.writeFileSync(h.file, before + last)
  assert.deepEqual(kindsIn(kept(h.dir, h.where)).slice(-2), ['say', 'ended'])
})

test('a crash while that is being said harms nothing: every line that was cut is passed over', (t) => {
  const h = half(t)
  const whole = h.text.trimEnd().split('\n')
  // The last line is cut, then the line that says so, then the next one that does.
  let text = h.text.slice(0, -20)
  for (const [n, cut] of [1, 30, 60].entries()) {
    fs.writeFileSync(h.file, text)
    const lines = kept(h.dir, h.where)
    assert.deepEqual(kindsIn(lines).slice(-2), ['cut', 'ended'])
    const said = lines.at(-2) as Extract<Line, { kind: 'cut' }>
    assert.deepEqual([said.from, said.of, said.line], [n ? whole.length : undefined, whole.length + n, whole.length + n + 1])
    assert.deepEqual(lines.slice(0, -2), whole.slice(0, -1).map((l) => JSON.parse(l) as Line), 'and all before it is there')
    assert.deepEqual(kept(h.dir, h.where), lines, 'it reads the same the next time')
    text = `${text}\n${JSON.stringify(said).slice(0, cut)}`
  }
  // One that says it is about fewer lines than are cut, or more, is damage.
  const mended = fs.readFileSync(h.file, 'utf8').trimEnd().split('\n')
  const at = mended.findIndex((l) => l.endsWith('}') && l.includes('"kind":"cut"'))
  const cut = JSON.parse(mended[at]!) as Extract<Line, { kind: 'cut' }>
  for (const from of [undefined, cut.of, cut.from! + 1, cut.from! - 1, 'x']) {
    fs.writeFileSync(h.file, `${[...mended.slice(0, at), JSON.stringify({ ...cut, from }), ...mended.slice(at + 1)].join('\n')}\n`)
    assert.equal(damaged(h.dir, h.where), 'damaged', String(from))
  }
})

test('a line with bytes that are no text is not read as if it had others', (t) => {
  const h = half(t)
  const broken = (was: string, now: string): void => {
    const bytes = Buffer.from(h.text.replace(was, now))
    bytes[bytes.indexOf(0xa9)] = 0x41
    fs.writeFileSync(h.file, bytes)
  }
  broken('"text":"kept"', '"text":"caf\u00e9"')
  assert.equal(damaged(h.dir, h.where), 'damaged')
  // In the last line it is a line that was cut short.
  broken('half an ans', 'caf\u00e9')
  const lines = kept(h.dir, h.where)
  assert.deepEqual(kindsIn(lines).slice(-2), ['cut', 'ended'])
  assert.ok(!JSON.stringify(lines).includes('caf'))
})

test('any other damage refuses the conversation with the reason, and the file is left as it is', (t) => {
  const h = half(t)
  const rows = h.text.trimEnd().split('\n')
  const change = (n: number, over: object): string[] => rows.map((r, i) => (i === n ? JSON.stringify({ ...(JSON.parse(r) as object), ...over }) : r))
  const cases: Record<string, string[]> = {
    'a line in the middle that cannot be read': rows.map((r, i) => (i === 4 ? r.slice(0, 20) : r)),
    'a note in the middle that cannot be read': rows.map((r, i) => (i === 3 ? r.slice(0, 20) : r)),
    'a line with another number': change(3, { line: 9 }),
    'a line that is gone': rows.filter((_, i) => i !== 4),
    'two lines changed about': [...rows.slice(0, 4), rows[5]!, rows[4]!, ...rows.slice(6)],
    'a line twice': [...rows, rows.at(-1)!],
    'the first line cut': [rows[0]!.slice(0, 9)],
    'another project in an event': change(2, { event: { ...(JSON.parse(rows[2]!) as { event: object }).event, project: 'other' } }),
    'another version': change(0, { v: 2 }),
    'another conversation': change(0, { conversation: `c-${'0'.repeat(32)}` }),
    'another provider': change(2, { provider: 'offline' }),
    'a kind nobody knows': change(3, { kind: 'more' }),
    'nothing at all': [],
  }
  for (const [what, lines] of Object.entries(cases)) {
    const text = lines.map((l) => `${l}\n`).join('')
    fs.writeFileSync(h.file, text)
    assert.equal(damaged(h.dir, h.where), 'damaged', what)
    assert.equal(fs.readFileSync(h.file, 'utf8'), text, what)
  }
})

test('a write that fails ends the answer, tells the page, and nothing more is taken', (t) => {
  const h = half(t)
  const r = reading(h.talk, h.where)
  assert.equal('closed' in h.talk.ask({ do: 'kept', ...h.where }), false)
  // A folder in the place of the file: every write to it fails.
  fs.rmSync(h.file)
  fs.mkdirSync(h.file)
  const before = r.lines.length
  assert.equal(h.p.last().tell.event(2, say('more')).ok, false)
  assert.equal(r.lines.length, before, 'what was not kept is not told')
  assert.equal(r.gone.length, 1)
  assert.equal(h.p.last().abandoned, 1)
  assert.equal(refused(() => h.talk.ask({ do: 'send', ...h.where, message: 'x', provider: 'codex', subject: 's', label: 'l', base: 0, text: 't' })), 'not written')
  assert.equal(refused(() => h.talk.ask({ do: 'send', ...h.where, message: 'x', provider: 'codex', subject: 's', label: 'l', base: 0, text: 't', design: 'none' })), 'not written', 'said before what is wrong with a design')
  assert.equal(refused(() => reading(h.talk, h.where)), 'not written')
  assert.equal(refused(() => h.talk.ask({ do: 'new thread', provider: 'codex', ...h.where })), 'not written')
})

test('a message or a retry that was not written is not said to be in when it is sent again', (t) => {
  const again = (dir: string, c: ReturnType<typeof begun>, ask: () => unknown): void => {
    const file = journal(dir, c.where.conversation)
    const was = fs.readFileSync(file)
    fs.rmSync(file)
    fs.mkdirSync(file)
    assert.equal(refused(ask), 'not written')
    assert.equal(refused(ask), 'not written', 'the same again')
    fs.rmdirSync(file)
    fs.writeFileSync(file, was)
    assert.equal(refused(ask), 'not written', 'and with a disk that is well again')
    assert.deepEqual(fs.readFileSync(file), was)
  }
  const dir = folder(t)
  const p = puppet()
  const c = begun(talkOn(dir, p.provider))
  again(dir, c, () => c.send('hello', { message: 'mine' }))
  assert.equal(p.asks.length, 0)

  const d = begun(talkOn(dir, p.provider))
  d.send('hello')
  p.last().tell.ended({ how: 'failed', problem: 'no room', words: 'x' })
  again(dir, d, () => d.retry('t1', 1))
  assert.equal(p.asks.length, 1)
})

test('what was kept can be read though nothing can be written: the first look and the next say the same', (t) => {
  const h = half(t)
  const whole = h.text.trimEnd().split('\n')
  const mock = t.mock.method(fs, 'appendFileSync', () => { throw Object.assign(new Error('C:\\private'), { code: 'EROFS' }) })
  // An answer under way, a last line with no end, and a last line that is cut.
  for (const [text, lines] of [[h.text, whole.length], [h.text.trimEnd(), whole.length], [h.text.slice(0, -20), whole.length - 1]] as const) {
    fs.writeFileSync(h.file, text)
    const p = puppet()
    const talk = talkOn(h.dir, p.provider)
    assert.match(String(talk.ask({ do: 'kept', ...h.where }).closed), /could not be written to the disk/, 'and the page is told that no more is taken')
    for (const look of [1, 2]) assert.equal((talk.ask({ do: 'kept', ...h.where }) as { lines: Line[] }).lines.length, lines, String(look))
    let words = ''
    try { talk.ask({ do: 'retry', provider: 'codex', ...h.where, turn: 't2', attempt: 1, goOn: true }) } catch (e) { words = (e as Error).message }
    assert.match(words, /could not be written to the disk \(EROFS\)/)
    assert.equal(refused(() => reading(talk, h.where)), 'not written')
    assert.equal(p.asks.length, 0)
    assert.equal(fs.readFileSync(h.file, 'utf8'), text)
  }
  // With a disk that takes lines again, the next process ends what was left.
  mock.mock.restore()
  assert.equal(kept(h.dir, h.where).at(-1)?.kind, 'ended')
})

test('what a person waits on is on the disk itself before it is told, and a piece of an answer need not be', (t) => {
  const flushed = new Map<string, unknown>()
  const append = fs.appendFileSync
  t.mock.method(fs, 'appendFileSync', (...a: Parameters<typeof append>) => {
    flushed.set((JSON.parse(String(a[1])) as Line).kind, (a[2] as { flush?: boolean }).flush)
    append(...a)
  })
  const p = puppet()
  const talk = talkOn(folder(t), p.provider)
  const c = begun(talk)
  c.send('one')
  p.last().tell.thread('new', { id: 'th', createdAt: 5, tool: 1 }, { model: 'm', effort: 'low', version: '1' })
  p.last().tell.taken('turn-1')
  p.last().tell.ended({ how: 'failed', problem: 'no room', words: 'x' })
  c.retry('t1', 1)
  p.last().tell.ended({ how: 'done', last: 0 })
  talk.ask({ do: 'new thread', provider: 'codex', ...c.where })
  assert.deepEqual(Object.fromEntries(flushed), { conversation: true, message: true, event: false, thread: true, taken: true, ended: true, retry: true, 'new thread': true })
})

test('closing writes down what was under way, and ends it', async (t) => {
  const h = half(t)
  const r = reading(h.talk, h.where)
  await h.talk.close()
  const end = r.lines.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'shut down')
  assert.equal(h.p.last().abandoned, 1)
  assert.equal(h.p.last().tell.event(2, say('late')).ok, false)
  assert.deepEqual(kept(h.dir, h.where), r.lines)
})
