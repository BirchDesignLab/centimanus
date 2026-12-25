// What everybody who answers is held to, whoever it is: the offline script, the Codex adapter with a
// stand-in for its two programs (`bench.ts`), the Claude adapter with its own (`claude-bench.ts`), and one
// that is made up (`third.ts`). One more adapter gets a rig here and passes the same tests. No Codex and no
// Claude Code is started, and no model is asked.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { isProvider } from '../src/lines.ts'
import type { Line } from '../src/lines.ts'
import { createClaude } from '../src/claude.ts'
import { createCodex } from '../src/codex.ts'
import { createOffline } from '../src/offline.ts'
import type { Provider } from '../src/provider.ts'
import { KNOWN, lookOf, providersOf } from '../src/settings.ts'
import { bench } from './bench.ts'
import { claudeBench } from './claude-bench.ts'
import type { Plan } from './fake-app-server.ts'
import { begun, closing, FIRST, folder, kindsIn, puppet, reading, refusal, refused, SECOND, talkOn } from './helpers.ts'
import { does, third } from './third.ts'

type Rig = {
  /** One as a new process has it. What it keeps of its own is there again. */
  make(): Provider
  /** What the next answer does: it says something and waits for a stop, or it says something and fails. Any other is whole. */
  next(p: Provider, what: 'holds' | 'fails'): void
  /** One that is not to be sent to, or null where there is no such thing. */
  closed(): Provider | null
}
const rigs: Record<string, (t: TestContext) => Rig> = {
  offline: () => ({
    make: () => createOffline({ pace: 0 }),
    next: (p, what) => void p.direct!(what === 'holds' ? { hold: 3 } : { fault: 'fail', at: 3 }),
    closed: () => null,
  }),
  codex(t) {
    const b = bench(t)
    const once = (turn: Plan['turn']): void => b.plan({ turn: turn! })
    return {
      make: () => {
        const p = b.provider(), { send } = p
        // A plan is for one answer, as it is with the others.
        return { ...p, send: (ask, tell) => send(ask, { ...tell, ended: (e) => { b.plan({}); tell.ended(e) } }) }
      },
      next: (_, what) => once(what === 'holds' ? [{ delta: 'Some words.' }, { until: 'interrupt' }] : [{ delta: 'Some words.' }, { end: 'failed', error: { message: 'x' } }]),
      closed: () => createCodex({ program: () => ({ ok: false, problem: 'closed' }), folder: path.join(b.dir, 'none'), data: b.dir, hold: { file: 'none', args: [] } }),
    }
  },
  claude(t) {
    const b = claudeBench(t)
    return {
      make: () => {
        const p = b.provider(), { send } = p
        return { ...p, send: (ask, tell) => send(ask, { ...tell, ended: (e) => { b.plan({}); tell.ended(e) } }) }
      },
      next: (_, what) => b.plan({ turn: what === 'holds' ? [{ delta: 'Some words.' }, { until: 'interrupt' }] : [{ delta: 'Some words.' }, { end: 'api_error', over: { is_error: true } }] }),
      closed: () => createClaude({ program: () => ({ ok: false, problem: 'closed' }), folder: path.join(b.dir, 'none'), data: b.dir, hold: { file: 'none', args: [] } }),
    }
  },
  'third-one'(t) {
    const file = path.join(folder(t), 'third.json'), at = { env: {}, data: path.dirname(file), odd: null }
    return { make: () => third.make({ ...at, yes: true }), next: (_, what) => { does.next = what }, closed: () => third.make({ ...at, yes: false }) }
  },
}

/** A conversation with one of them, where another one can answer as well. */
function world(t: TestContext, id: string) {
  const dir = folder(t), rig = rigs[id]!(t), other = puppet('another')
  const start = () => {
    const p = rig.make(), talk = talkOn(dir, [p, other.provider])
    closing(t, () => talk.close())
    return { p, talk }
  }
  const { p, talk } = start(), c = begun(talk), r = reading(talk, c.where)
  const stands = (on = talk) => {
    const said = on.ask({ do: 'preview', ...c.where, provider: id, text: '' })
    return [said.thread, said.unseen]
  }
  const whole = async (text: string, over: Record<string, unknown> = {}): Promise<Line[]> => {
    const from = r.lines.length
    c.send(text, over)
    assert.equal((await r.ended(from)).how, 'done')
    return r.lines.slice(from)
  }
  return { dir, rig, other, start, p, talk, ...c, r, stands, whole }
}
const saysSome = (l: Line): boolean => l.kind === 'event' && l.event.type === 'say'
const threads = (lines: Line[]) => lines.flatMap((l) => (l.kind === 'thread' ? [[l.how, l.thread.id]] : []))

test('everybody there is has a rig here, and so has one more', () => {
  assert.deepEqual(Object.keys(rigs), [...KNOWN.map((e) => e.id), third.id])
})

test('one more is an entry in the list: it is named, let through and looked at like the others', async (t) => {
  const env = { PATH: '', CENTIMANUS_TALK: 'third-one,offline', CENTIMANUS_TALK_LIVE: 'third-one' }, data = folder(t), known = [...KNOWN, third]
  const { providers } = providersOf(env, data, known), talk = talkOn(path.join(data, 'talk'), providers)
  closing(t, () => talk.close())
  const said = talk.ask({ do: 'state' }) as { first: string; providers: { id: string; ready: boolean; can: object }[] }
  assert.deepEqual([said.first, said.providers.map((p) => [p.id, p.ready])], ['third-one', [['third-one', true], ['offline', true]]])
  assert.deepEqual(said.providers[0]!.can, { propose: false, stop: true, resume: true, account: false })
  assert.equal((await lookOf(env, data, known).look()).provider, 'third-one')
  const c = begun(talk), r = reading(talk, c.where)
  c.send('hello')
  assert.equal((await r.ended()).how, 'done')
})

test('the second yes is not left to the adapter: one that forgets it is closed all the same', async (t) => {
  const p = puppet('forgets'), known = [...KNOWN, { ...third, id: 'forgets', make: () => p.provider }], data = folder(t)
  for (const [live, open] of [[undefined, false], ['yes', false], ['codex', false], ['forgets,somebody', false], ['forgets', true]] as const) {
    const env = { PATH: '', CENTIMANUS_TALK: 'forgets', ...(live === undefined ? {} : { CENTIMANUS_TALK_LIVE: live }) }
    const { providers: [it] } = providersOf(env, data, known), is = it!.ready(), before = p.asks.length
    assert.equal(is.ready, open, String(live))
    if (!is.ready) assert.match(is.why, /Forgets is set but not let through/)
    assert.deepEqual([it!.id, it!.goes, it!.can], ['forgets', p.provider.goes, p.provider.can], 'who it is can be read')
    // Whoever calls it, and whatever they asked before.
    const ended: unknown[] = [], tell = { event: () => ({ ok: true as const }), thread() {}, taken() {}, note() {}, ended: (e: unknown) => void ended.push(e) }
    const run = it!.send({ name: 'n', subject: 's', text: 't', shared: 't', thread: null, goOn: false, unsure: [], before: [] }, tell)
    run.cancel()
    run.abandon()
    assert.equal(p.asks.length - before, open ? 1 : 0, String(live))
    assert.deepEqual(ended.map((e) => (e as { how: string; problem?: string }).problem), open ? [] : ['closed'])
    await it!.close()
  }
})

for (const id of Object.keys(rigs)) {
  test(`${id}: it says who it is, where a text goes and what it can, and that starts nothing`, (t) => {
    const w = world(t, id), { p } = w
    assert.ok(p.id === id && isProvider(p.id))
    for (const text of [p.name, p.at, p.goes]) assert.ok(text.trim() && !text.includes('\u2014'))
    assert.ok(p.goes.includes(p.kind === 'script' ? 'this machine' : p.name))
    assert.ok(p.kind === 'script' ? p.model === null : p.model)
    const [said] = w.talk.ask({ do: 'state' }).providers as Record<string, unknown>[]
    const { name, kind, at, model, goes } = p
    assert.match(String(said?.scope), /^[0-9a-f]{32}$/)
    assert.ok(!p.scope || said?.scope !== p.scope, 'its own is not given out')
    assert.deepEqual({ ...said, can: null, scope: null }, { id, name, kind, at, model, goes, can: null, scope: null, ready: true })
    assert.deepEqual(kindsIn(w.r.lines), ['conversation'])
  })

  test(`${id}: a message is answered whole, every line is its own, and what was shown is what it got`, async (t) => {
    const w = world(t, id)
    const shown = w.talk.ask({ do: 'preview', ...w.where, provider: id, subject: 's', label: 'l', base: 0, text: FIRST })
    const lines = await w.whole(FIRST, { subject: 's', label: 'l' })
    assert.ok(w.r.lines.every((l) => l.provider === id))
    const [m] = lines
    assert.ok(m?.kind === 'message' && m.shared === shown.shared && m.model === (w.p.model ?? undefined) && m.unseen === undefined)
    assert.ok(lines.some(saysSome))
    if (!w.p.can.propose) assert.ok(!kindsIn(lines).includes('propose'))
    for (const l of lines) if (l.kind === 'thread') assert.equal(l.how, 'new')
    assert.deepEqual(w.stands(), ['resumed', []])
  })

  test(`${id}: a stop is confirmed, nothing comes after it, and the conversation goes on`, async (t) => {
    const w = world(t, id)
    w.rig.next(w.p, 'holds')
    w.send(FIRST)
    await w.r.until(saysSome)
    w.cancel()
    const end = await w.r.ended()
    assert.ok(end.how === 'cancelled' && end.confirmed, JSON.stringify(end))
    const kinds = kindsIn(w.r.lines)
    assert.ok(!kinds.slice(kinds.indexOf('stopping')).some((k) => k === 'say' || k === 'propose'))
    assert.deepEqual(w.stands(), ['resumed', []], 'it had the message')
    await w.whole('go on')
  })

  test(`${id}: an answer that fails says so, and the same one is asked again`, async (t) => {
    const w = world(t, id)
    w.rig.next(w.p, 'fails')
    w.send(FIRST)
    const end = await w.r.ended()
    assert.ok(end.how === 'failed' && end.words.trim())
    const from = w.r.lines.length
    assert.equal(refused(() => w.talk.ask({ do: 'retry', ...w.where, provider: 'another', turn: 't1', attempt: 1 })), 'other provider')
    w.retry('t1', 1)
    assert.equal((await w.r.ended(from)).how, 'done')
    assert.equal(w.other.asks.length, 0)
  })

  test(`${id}: tried again after a new thread, it is told of what is not there`, async (t) => {
    const w = world(t, id)
    await w.whole('one')
    w.rig.next(w.p, 'fails')
    w.send(FIRST)
    assert.equal((await w.r.ended(w.r.lines.length)).how, 'failed')
    w.fresh()
    const from = w.r.lines.length
    w.retry('t2', 1)
    assert.equal((await w.r.ended(from)).how, 'done')
    const line = w.r.lines[from], said = w.r.lines.find((l) => l.kind === 'message' && l.turn === 't2')
    assert.ok(line?.kind === 'retry' && said?.kind === 'message')
    assert.deepEqual([line.unseen, line.included], [['t1'], []])
    assert.ok(/not included here: 1/.test(line.shared!) && !/not included/.test(said.shared))
    assert.deepEqual(w.stands(), ['resumed', ['t1']])
  })

  test(`${id}: after a restart it goes on where it was, with every turn before, once the person has said so where it is a model`, async (t) => {
    const w = world(t, id)
    await w.whole(FIRST)
    await w.talk.close()
    const { talk } = w.start(), r = reading(talk, w.where), from = r.lines.length
    assert.deepEqual(w.stands(talk), ['resumed', []])
    const next = { do: 'send', ...w.where, provider: id, message: 'next', subject: 's', label: 'l', base: 0, text: SECOND }
    if (w.p.kind === 'model') {
      assert.equal(refused(() => talk.ask(next)), 'account not known')
      assert.equal(r.lines.length, from)
    }
    talk.ask({ ...next, goOn: true })
    assert.equal((await r.ended(from)).how, 'done')
    const [first, second] = threads(r.lines)
    if (first) assert.deepEqual(second, ['resumed', first[1]])
  })

  test(`${id}: a new thread has nothing of what was before, and a message goes to it only when that is known`, async (t) => {
    const w = world(t, id)
    await w.whole(FIRST)
    w.fresh()
    const no = refusal(() => w.send('two'))
    assert.deepEqual([no?.code, no?.now?.thread, no?.now?.unseen], ['unseen turns', 'new', ['t1']])
    for (const unseen of [undefined, [], ['t1', 't2']]) assert.equal(refused(() => w.send('two', { include: [], unseen })), 'unseen turns', 'a yes to another list is none')
    const lines = await w.whole('two', { include: [], unseen: ['t1'] }), [m] = lines
    assert.ok(m?.kind === 'message' && /not included/.test(m.shared) && m.unseen?.length === 1)
    for (const [how] of threads(lines)) assert.equal(how, 'new')
  })

  test(`${id}: what another one answered it has not seen, and its own thread is as it was`, async (t) => {
    const w = world(t, id)
    await w.whole(FIRST)
    w.send('for the other', { provider: 'another', include: [] })
    assert.equal(w.other.last().ask.thread, null)
    w.other.last().tell.thread('new', { id: 'theirs', createdAt: 1, tool: 1 }, { model: 'm', effort: 'low', version: '1' })
    w.other.last().tell.taken('x')
    w.other.last().tell.ended({ how: 'done', last: 0 })
    assert.deepEqual(w.stands(), ['resumed', ['t2']])
    assert.equal(refused(() => w.send('three')), 'unseen turns')
    await w.whole('three', { include: [] })
    const mine = threads(w.r.lines.filter((l) => l.provider === id))
    if (mine.length) assert.deepEqual(mine[1], ['resumed', mine[0]![1]])
  })

  test(`${id}: what another one answered goes along as it is asked for, and is then in its thread`, async (t) => {
    const w = world(t, id)
    for (const text of ['for the other', 'and this too']) {
      w.send(text, { provider: 'another', include: [] })
      w.other.last().tell.event(1, { type: 'say', text: `an answer to: ${text}` })
      w.other.last().tell.ended({ how: 'done', last: 1 })
    }
    const shown = w.talk.ask({ do: 'preview', ...w.where, provider: id, subject: 's', label: 'l', base: 0, text: FIRST, include: ['t2'] })
    const lines = w.r.lines.length
    assert.equal(refused(() => w.send(FIRST, { subject: 's', label: 'l', include: ['t1'], digest: shown.digest })), 'other text')
    assert.equal(w.r.lines.length, lines)
    const [m] = await w.whole(FIRST, { subject: 's', label: 'l', include: ['t2'], digest: shown.digest })
    assert.ok(m?.kind === 'message' && m.shared === shown.shared)
    assert.deepEqual([m.unseen, m.included], [['t1', 't2'], ['t2']])
    assert.match(m.shared, /"typed":"and this too","by":"another","answer":"an answer to: and this too"/)
    assert.doesNotMatch(m.shared, /for the other/)
    assert.deepEqual(w.stands(), ['resumed', ['t1']])
  })

  test(`${id}: closed in the middle of an answer, it ends, and that is written down`, async (t) => {
    const w = world(t, id)
    w.rig.next(w.p, 'holds')
    w.send(FIRST)
    await w.r.until(saysSome)
    await w.talk.close()
    const end = w.r.lines.at(-1)
    assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'shut down' && end.provider === id)
  })

  test(`${id}: where it is not to be sent to nothing is begun, and what it would get can be read`, (t) => {
    const p = rigs[id]!(t).closed(), dir = folder(t)
    if (!p) return
    const talk = talkOn(dir, p), at = { project: 'demo', provider: id, subject: 's', label: 'l' }
    assert.equal(refused(() => talk.ask({ do: 'start', ...at })), 'nobody')
    assert.match(String(talk.ask({ do: 'state' }).why), /not let through/)
    assert.equal(typeof talk.ask({ do: 'preview', ...at, base: 0, text: 'x' }).shared, 'string')
    assert.deepEqual(fs.readdirSync(dir), [])
  })
}

test('who gets a text and what is added to it is said by the adapter, as it was seen', () => {
  const { goes } = createCodex({ program: () => ({ ok: false, problem: 'closed' }), folder: 'x', data: 'x', hold: { file: 'x', args: [] } })
  // Seen with the real one: it adds text of its own, and the AGENTS.md of its home, to every conversation.
  assert.match(goes, /Codex, at OpenAI.*its own instructions.*AGENTS\.md.*its own history/)
  // Seen with the real one: a line that it is an agent, and an environment with the path of its folder in it.
  const claude = createClaude({ program: () => ({ ok: false, problem: 'closed' }), folder: 'x', data: 'x', hold: { file: 'x', args: [] } }).goes
  for (const said of [/Claude, at Anthropic, on your own sign-in/, /our fixed instructions/, /our one tool/, /a Claude agent/, /the path of an empty folder on this machine/, /the system and its version/, /the date/, /a folder of its own/, /Settings that an organization put on this machine for everybody still hold/, /by what the last call of these conversations showed, and also by what your engine runs last saw, which may be of another account/, /How long Anthropic keeps it follows your own settings there/]) assert.match(claude, said)
  assert.match(createOffline().goes, /this machine.*nobody else/)
})
