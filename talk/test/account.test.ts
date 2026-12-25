// Whose account a thread is on. Where that is known to be another's the thread is not gone on with, and where
// nobody can tell, the person says so first, once for each start of the conversations. Codex is a stand-in.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { createClaude } from '../src/claude.ts'
import { ARGS, codexHome, createCodex, signInIn } from '../src/codex.ts'
import type { Line } from '../src/lines.ts'
import type { About } from '../src/provider.ts'
import { goesTo, idHash, isOther, isSignIn, isWhole, oneForm, signInOf, withMore } from '../src/scope.ts'
import { providersOf } from '../src/settings.ts'
import type { Talk } from '../src/talk.ts'
import { bench, problemOf } from './bench.ts'
import { claudeBench } from './claude-bench.ts'
import type { Plan } from './fake-app-server.ts'
import { begun, digestFor, folder, journal, knowing, puppet, reading, refusal, refused, scopeOf, SUBJECT, talkOn } from './helpers.ts'
import { wait } from './wait.ts'
import { linesIn } from './whole.ts'

const by = { model: 'm', effort: 'low', version: '1' }
const FIELDS = { subject: SUBJECT, label: 'Tests on #12', base: 0 }
const ONE = signInOf({ kind: 'some', user: idHash('x', 'user', 'one'), account: idHash('x', 'account', 'a') }), TWO = signInOf({ kind: 'some', user: idHash('x', 'user', 'two'), account: idHash('x', 'account', 'a') })
type Puppet = ReturnType<typeof puppet>
function whole(p: Puppet, account?: string): void {
  const { ask, tell } = p.last()
  tell.thread(ask.thread ? 'resumed' : 'new', { id: 'th', createdAt: 5, tool: 1 }, { ...by, ...(account === undefined ? {} : { account }) })
  tell.taken(ask.name)
  tell.ended({ how: 'done', last: 0 })
}
const fails = (p: Puppet, problem: 'no room' | 'account not known' = 'no room'): void => p.last().tell.ended({ how: 'failed', problem, words: 'x' })
const CHECKS = { propose: true, stop: true, resume: true, account: true }

/** A conversation with one whole answer, and then the conversations started anew. */
function restarted(t: TestContext, o: { id?: string; over?: Partial<About>; account?: string } = {}) {
  const id = o.id ?? 'codex', dir = folder(t), first = puppet(id, o.over), c = begun(talkOn(dir, first.provider)), file = journal(dir, c.where.conversation)
  c.send('one')
  whole(first, o.account)
  const start = () => {
    const p = puppet(id, o.over), talk = talkOn(dir, p.provider), r = reading(talk, c.where)
    const at = { ...c.where, provider: id, ...FIELDS }
    let n = 0
    return {
      p, talk, r, size: () => fs.statSync(file).size,
      shown: (text = 'two') => talk.ask({ do: 'preview', ...at, text }),
      send: (over: object = {}) => talk.ask({ do: 'send', ...at, text: 'two', message: `${r.lines.length}-${n++}`, ...over }),
      retry: (turn: string, attempt: number, over: object = {}) => talk.ask({ do: 'retry', ...at, turn, attempt, ...over }),
      fresh: () => talk.ask({ do: 'new thread', ...at }),
    }
  }
  return { ...start(), where: c.where, dir, start }
}

test('after a start the person is asked once whether to go on with a thread whose account nobody can tell', (t) => {
  const w = restarted(t), size = w.size(), shown = w.shown()
  assert.deepEqual([shown.thread, shown.unseen, shown.account], ['resumed', [], 'not known'])
  assert.equal(w.shown('').account, 'not known', 'also with nothing typed')
  for (const goOn of [undefined, false]) {
    const no = refusal(() => w.send({ goOn }))
    assert.deepEqual([no?.code, no?.now], ['account not known', shown])
    assert.match(no!.message, /cannot tell whether the account.*Go on with the thread all the same, or start a new one.*Nothing was sent\.$/)
  }
  assert.deepEqual([w.size(), w.p.asks.length], [size, 0], 'nothing is written or asked')
  assert.equal(w.send({ goOn: true }).turn, 't2')
  assert.deepEqual([w.p.last().ask.thread?.id, w.p.last().ask.goOn], ['th', true])
  whole(w.p)
  // Not at each message.
  assert.equal(w.shown().account, undefined)
  w.send()
  whole(w.p)
  // The next start asks anew.
  assert.equal(w.start().shown().account, 'not known')
})

test('that yes is for one conversation, one who answers and one place', (t) => {
  const w = restarted(t), other = puppet('codex'), dir = w.dir
  const c = begun(talkOn(dir, other.provider))
  c.send('one')
  whole(other)
  const s = w.start()
  s.send({ goOn: true })
  whole(s.p)
  assert.equal(s.talk.ask({ do: 'preview', ...c.where, provider: 'codex', text: '' }).account, 'not known')
})

test('nor is it for another place, and neither is it that a message was begun since the start', (t) => {
  const dir = folder(t), first = puppet('codex', { scope: 'a' }), c = begun(talkOn(dir, first.provider)), say = { do: 'preview', ...c.where, provider: 'codex', text: '' }
  c.send('one')
  whole(first)
  // One run, in which the folder comes to be another one.
  const run = (scope: string) => {
    const p = puppet('codex', { scope }), talk = talkOn(dir, p.provider)
    return { p, talk, send: (over: object = {}) => talk.ask(knowing(talk, { do: 'send', ...c.where, provider: 'codex', ...FIELDS, text: 'x', message: `${scope}${Math.random()}`, include: [], ...over })) }
  }
  const one = run('a')
  one.send({ goOn: true })
  whole(one.p)
  one.p.provider.scope = 'b'
  one.send()
  assert.deepEqual([one.p.last().ask.thread, one.p.last().ask.goOn], [null, false], 'that yes was for the first place')
  whole(one.p)
  // Another run: a message at the first place comes to nothing, and then the folder is the second again, with its thread of before.
  const two = run('a')
  two.send()
  fails(two.p)
  two.p.provider.scope = 'b'
  assert.deepEqual([two.talk.ask(say).thread, two.talk.ask(say).account], ['resumed', 'not known'])
})

test('trying again asks the same, and says what would go', (t) => {
  const w = restarted(t)
  w.send({ goOn: true })
  fails(w.p)
  const s = w.start(), size = s.size(), no = refusal(() => s.retry('t2', 1))
  assert.deepEqual([no?.code, no?.now?.account, no?.now?.thread, no?.now?.unseen, no?.now?.included], ['account not known', 'not known', 'resumed', [], []])
  assert.deepEqual([no?.now?.shared, no?.now?.digest], [w.p.last().ask.shared, digestFor(s.talk, 'codex', w.p.last().ask.shared)])
  assert.deepEqual([s.size(), s.p.asks.length], [size, 0])
  assert.equal(s.retry('t2', 1, { goOn: true }).attempt, 1)
  assert.equal(s.p.last().ask.goOn, true)
  fails(s.p)
  assert.equal(s.retry('t2', 2).attempt, 2, 'and it was asked once')
})

test('a new thread needs no such yes, nor does one that was made since the start', (t) => {
  const w = restarted(t)
  w.fresh()
  assert.deepEqual([w.shown().thread, w.shown().account], ['new', undefined])
  w.talk.ask(knowing(w.talk, { do: 'send', ...w.where, provider: 'codex', ...FIELDS, text: 'two', message: 'x', include: [] }))
  whole(w.p)
  assert.deepEqual([w.shown().thread, w.shown().account], ['resumed', undefined])
  assert.equal(refused(() => w.send({ include: [], ...(({ unseen, digest }) => ({ unseen, digest }))(w.shown()) })), null)
  assert.equal(w.p.last().ask.goOn, false)
})

test('a script has no account, and nobody is asked of it', (t) => {
  const w = restarted(t, { id: 'offline' })
  assert.deepEqual([w.shown().thread, w.shown().account], ['resumed', undefined])
  w.send()
  assert.equal(w.p.asks.length, 1)
})

test('one that checks the account itself is asked of only where the thread has none to check', (t) => {
  for (const [what, o, asks] of [
    ['it checks, and there is one', { over: { can: CHECKS }, account: ONE }, false], ['it checks, and there is none', { over: { can: CHECKS } }, true],
    ['it checks, and too little was said', { over: { can: CHECKS }, account: 'kind=apiKey' }, true], ['one word for all of it', { over: { can: CHECKS }, account: 'c'.repeat(32) }, false],
    ['it does not say that it checks', { account: ONE }, true], ['nor that it does not', { over: { can: { ...CHECKS, account: false } }, account: ONE }, true],
  ] as const) {
    const w = restarted(t, o)
    assert.equal(w.shown().account, asks ? 'not known' : undefined, what)
    assert.equal(refused(() => w.send()), asks ? 'account not known' : null, what)
  }
})

test('a yes where nothing is asked changes nothing, one that was refused for something else is none, and any other word is no yes', (t) => {
  const w = restarted(t, { over: { can: CHECKS }, account: ONE })
  w.send({ goOn: true })
  assert.equal(w.p.last().ask.goOn, false, 'the adapter still ends where it cannot tell')
  whole(w.p)
  const s = restarted(t)
  for (const odd of ['yes', 1, null, [], {}]) {
    assert.equal(refused(() => s.send({ goOn: odd })), 'bad request', JSON.stringify(odd))
    assert.equal(refused(() => s.retry('t1', 1, { goOn: odd })), 'bad request', JSON.stringify(odd))
  }
  assert.equal(refused(() => s.send({ goOn: true, digest: '0'.repeat(64) })), 'other text')
  assert.equal(refused(() => s.send()), 'account not known')
})

test('an answer that ended since the account could not be told: the next try asks, whenever the thread was made', (t) => {
  const p = puppet('codex', { can: CHECKS }), dir = folder(t), talk = talkOn(dir, p.provider), c = begun(talk), say = { do: 'preview', ...c.where, provider: 'codex', text: '' }
  c.send('one')
  whole(p, ONE)
  c.send('two')
  assert.equal(p.last().ask.goOn, false)
  fails(p, 'account not known')
  for (const on of [talk, talkOn(dir, puppet('codex', { can: CHECKS }).provider)]) assert.equal(on.ask(say).account, 'not known')
  const again = { do: 'retry', ...c.where, provider: 'codex', turn: 't2', attempt: 1 }
  assert.equal(refused(() => talk.ask(again)), 'account not known')
  talk.ask({ ...again, goOn: true })
  assert.equal(p.last().ask.goOn, true)
  whole(p)
  assert.equal(talk.ask(say).account, undefined)
  assert.equal(talkOn(dir, puppet('codex', { can: CHECKS }).provider).ask(say).account, 'not known', 'its line says nothing of the sign-in, so from there on it is not known')
  c.send('three')
  p.last().tell.thread('resumed', { id: 'th', createdAt: 5, tool: 1 }, { ...by, account: ONE })
  p.last().tell.taken('3')
  p.last().tell.ended({ how: 'done', last: 0 })
  c.send('four')
  p.last().tell.thread('resumed', { id: 'th', createdAt: 5, tool: 1 }, { ...by, account: 'kind=some' })
  p.last().tell.taken('4')
  p.last().tell.ended({ how: 'done', last: 0 })
  c.send('five')
  assert.deepEqual([p.last().ask.thread?.account, p.last().ask.goOn], [ONE, false], 'where less is said, what was known of it still is')
  // One that ends so though the person had said yes: it is asked about again.
  fails(p, 'account not known')
  talk.ask({ ...again, turn: 't5', goOn: true })
  fails(p, 'account not known')
  assert.equal(talk.ask(say).account, 'not known')
})

test('a thread that is gone on with on another account is not believed', (t) => {
  const w = restarted(t, { over: { can: CHECKS }, account: ONE })
  w.send()
  w.p.last().tell.thread('resumed', { id: 'th', createdAt: 5, tool: 1 }, { ...by, account: TWO })
  const end = w.r.lines.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off')
})

// Codex, by its stand-in.

const signedIn = (user: string | null, account: string | null, email = 'somebody@example.com'): Plan => ({
  on: { 'account/read': { over: { account: { type: 'chatgpt', email, planType: 'pro', workspaceName: 'Somewhere' }, userId: user, workspaceRouting: account === null ? null : { chatgptAccountId: account, backendOrigin: 'https://example.com', accountRoutingOverride: 'NO_CONSTRAINT' } } } },
})
const MINE = signedIn('user-1', 'acc-1')
const other = (over: object): Plan => ({ on: { 'account/read': { over: { userId: null, workspaceRouting: null, ...over } } } })
const KEY = other({ account: { type: 'apiKey' } })
/** Sign-ins that say less than both ids, and enough to be another one. */
const OTHERS: [string, Plan][] = [
  ['an API key', KEY], ['another vendor', other({ account: { type: 'amazonBedrock' } })], ['no sign-in at all', other({ account: null, requiresOpenaiAuth: false })],
  ['another user, and nothing of the account', signedIn('user-2', null)], ['another account, and nothing of the user', signedIn(null, 'acc-2')], ['a kind that is not known', other({ account: { type: 7 } })],
]
/** A Codex thread with one answer, made while that was signed in, and the conversations started anew if it says so. */
async function codex(t: TestContext, was: Plan, anew = true) {
  const b = bench(t, was)
  b.send('one')
  assert.equal((await b.r.ended()).how, 'done')
  if (anew) await b.talk.close()
  const talk: Talk = anew ? b.make() : b.talk, r = reading(talk, b.where)
  let n = 0
  const asked = (): number => b.held().filter((h) => h.asked).length
  const send = async (is: Plan, over: object = {}) => {
    b.plan(is)
    const from = r.lines.length, heard = b.heard().length, held = asked()
    talk.ask(knowing(talk, { do: 'send', ...b.where, provider: 'codex', ...FIELDS, text: 'two', message: `n${n++}`, include: [], ...over }))
    const end = await r.ended(from)
    return { end, heard: b.heard().slice(heard).flatMap((h) => h.method ?? []), holds: asked() - held, thread: r.lines.slice(from).find((l): l is Extract<Line, { kind: 'thread' }> => l.kind === 'thread') }
  }
  return { ...b, talk, r, send, shown: () => talk.ask({ do: 'preview', ...b.where, provider: 'codex', text: '' }).account }
}

test('Codex: the same account is checked with what is asked anyway, and gone on with without a word', async (t) => {
  const b = await codex(t, MINE), now = await b.send(signedIn('user-1', 'acc-1', 'renamed@example.com'))
  assert.deepEqual([now.end.how, now.thread?.how], ['done', 'resumed'])
  const accounts = b.r.lines.flatMap((l) => (l.kind === 'thread' ? [l.account] : []))
  assert.deepEqual(accounts, Array(2).fill(signInOf({ kind: 'chatgpt', user: idHash('codex', 'user', 'user-1'), account: idHash('codex', 'account', 'acc-1') })))
  assert.doesNotMatch(JSON.stringify(b.r.lines), /user-1|acc-1|@example/)
  assert.equal(b.of('account/read').length, 2, 'asked as often as before')
})

test('Codex: with another account the thread is never touched, whatever the person said', async (t) => {
  for (const [what, is] of [['another person', signedIn('user-2', 'acc-1')], ['another account of the same person', signedIn('user-1', 'acc-2')], ...OTHERS] as const) for (const anew of [true, false]) {
    const b = await codex(t, MINE, anew), no = await b.send(is, { goOn: true })
    assert.equal(problemOf(no.end), 'failed: thread moved on', what)
    assert.match((no.end as { words: string }).words, /^The sign-in of Codex is another one.*Nothing was sent\.$/)
    assert.deepEqual([no.heard.filter((m) => /^(thread|turn)\//.test(m)), no.holds], [[], 0], what)
  }
  // Also where they said yes to one that could not be told.
  const b = await codex(t, MINE)
  assert.equal(problemOf((await b.send(signedIn(null, null))).end), 'failed: account not known')
  assert.equal((await b.send(signedIn(null, null), { goOn: true })).end.how, 'done')
  assert.equal(problemOf((await b.send(signedIn('user-2', 'acc-2'))).end), 'failed: thread moved on')
})

test('Codex: where the account cannot be told this time it ends before the thread is touched, and the person is asked', async (t) => {
  for (const is of [signedIn(null, 'acc-1'), signedIn('user-1', null), signedIn('', 'acc-1')]) {
    const b = await codex(t, MINE)
    assert.equal(b.shown(), undefined)
    const no = await b.send(is)
    assert.equal(problemOf(no.end), 'failed: account not known')
    assert.match((no.end as { words: string }).words, /did not say enough of its sign-in.*nothing was sent/)
    assert.deepEqual([no.heard.filter((m) => /^(thread|turn)\//.test(m)), no.holds], [[], 0])
    assert.equal(b.shown(), 'not known')
    const yes = await b.send(is, { goOn: true })
    assert.deepEqual([yes.end.how, yes.thread?.how, isWhole(yes.thread?.account)], ['done', 'resumed', false])
  }
})

test('Codex: a thread with no account is asked about, and has one from the yes on', async (t) => {
  const b = await codex(t, {})
  assert.equal(b.shown(), 'not known', 'the user alone is no account')
  await assert.rejects(b.send(MINE), /cannot tell whether/)
  const yes = await b.send(MINE, { goOn: true })
  assert.deepEqual([yes.end.how, yes.thread?.account], ['done', signInIn({ account: { type: 'chatgpt' }, userId: 'user-1', workspaceRouting: { chatgptAccountId: 'acc-1' } })])
  assert.equal(problemOf((await b.send(signedIn('user-2', 'acc-2'))).end), 'failed: thread moved on')
})

test('Codex: a check that went well ends the yes of before, and so does a refusal', async (t) => {
  const none = signedIn(null, null), b = await codex(t, MINE)
  assert.equal(problemOf((await b.send(none)).end), 'failed: account not known')
  assert.equal((await b.send(none, { goOn: true })).end.how, 'done')
  assert.equal((await b.send(none)).end.how, 'done', 'it is asked once')
  assert.equal((await b.send(MINE)).end.how, 'done')
  assert.equal(problemOf((await b.send(none)).end), 'failed: account not known', 'it was checked since')
  assert.equal((await b.send(none, { goOn: true })).end.how, 'done')
  assert.equal(problemOf((await b.send(KEY)).end), 'failed: thread moved on')
  assert.equal(problemOf((await b.send(none)).end), 'failed: account not known', 'and here it was another in between')
})

test('Codex: a thread of a sign-in with no ids goes on in the run it was made in, and only on a sign-in of that kind', async (t) => {
  const b = await codex(t, KEY, false)
  assert.equal(b.shown(), undefined)
  assert.equal((await b.send(KEY)).end.how, 'done')
  assert.equal(problemOf((await b.send(MINE)).end), 'failed: thread moved on')
  const later = await codex(t, KEY)
  assert.equal(later.shown(), 'not known')
  assert.equal(problemOf((await later.send(MINE, { goOn: true })).end), 'failed: thread moved on')
  assert.equal((await later.send(KEY, { goOn: true })).end.how, 'done')
})

test('Codex: what it says of its sign-in is kept part by part, and nothing of it can be read there', () => {
  const of = (type: unknown, userId: unknown, chatgptAccountId: unknown) => signInIn({ account: { type, email: 'x@example.com' }, userId, workspaceRouting: { chatgptAccountId } })
  assert.match(of('chatgpt', 'u', 'a'), /^kind=chatgpt user=[0-9a-f]{32} account=[0-9a-f]{32}$/)
  assert.deepEqual([of('chatgpt', 'u', null), of('chatgpt', 'u', 'u')].map((s) => s.split(' ')[1]), Array(2).fill(of('chatgpt', 'u', 'a').split(' ')[1]))
  assert.notEqual(of('x', 'u', 'u').split(' ')[1]!.slice(5), of('x', 'u', 'u').split(' ')[2]!.slice(8), 'one id in two places is two')
  // The first is what the real one said with nobody signed in (scripts/probes/talk-real-codex.mjs).
  for (const [v, is] of [[{ account: null, userId: null, requiresOpenaiAuth: false, workspaceRouting: null }, 'kind=none'], [{}, 'kind=none'], [{ account: { type: 'apiKey' }, userId: 7, workspaceRouting: [] }, 'kind=apiKey'], [{ account: { type: 'somebody@example.com' } }, 'kind=unknown'], [{ account: { type: 'gcp' }, userId: '' }, 'kind=gcp']] as const) assert.equal(signInIn(v), is)
})

test('two sign-ins are two where something that is said of both differs, and one is whole with both ids', () => {
  for (const [a, b, other] of [['kind=a', 'kind=a', false], ['kind=a', 'kind=b', true], ['kind=a user=1', 'user=2', true], ['kind=a user=1', 'kind=a account=1', false], ['kind=a user=1 account=2', 'account=2 user=1', false],
    // One word for all of it is held to one word alone. Beside parts it says nothing that can be compared, and is not taken for the same.
    ['c'.repeat(32), 'c'.repeat(32), false], ['c'.repeat(32), 'd'.repeat(32), true], ['c'.repeat(32), 'kind=a user=1 account=2', true]] as const) assert.deepEqual([isOther(a, b), isOther(b, a)], [other, other], `${a} and ${b}`)
  assert.deepEqual([undefined, 'kind=a', 'user=1', 'account=1', 'user=1 account=1', 'c'.repeat(32)].map(isWhole), [false, false, false, false, true, true])
  assert.deepEqual([withMore(undefined, 'kind=a'), withMore('kind=a user=1', 'kind=a'), withMore('kind=a', 'user=1')], ['kind=a', 'kind=a user=1', 'kind=a user=1'])
  assert.ok([ONE, 'kind=a', 'c'.repeat(32)].every(isSignIn))
  assert.ok(!['', 'a@b', 'kind', 'kind=a kind=a', 'kind=a ', 'user=somebody@example.com', `user=${'x'.repeat(41)}`, 7, null, { kind: 'a' }].some(isSignIn))
})

// Where the live two are: the folder with their sign-in and their threads.

const none = () => ({ ok: false as const, problem: 'closed' as const }), hold = { file: 'x', args: [] }

test('the scope of the live two is the folder of their sign-in, in one form however it is written, and no path is in it', (t) => {
  const dir = fs.realpathSync.native(folder(t)), home = path.join(dir, 'Home'), other = path.join(dir, 'Other')
  for (const d of [home, other, path.join(dir, 'empty')]) fs.mkdirSync(d)
  fs.symlinkSync(home, path.join(dir, 'link'), 'junction')
  const codexAt = (CODEX_HOME: string, folder = path.join(dir, 'empty')) => createCodex({ program: none, folder, data: dir, hold, env: { CODEX_HOME } }).scope
  const claudeAt = (data: string) => createClaude({ program: none, folder: 'x', data, hold, env: {} }).scope
  const ways = [home, home + path.sep, path.join(dir, 'Other', '..', 'Home'), `${dir}${path.sep}.${path.sep}Home`, path.join(dir, 'link'), path.join('..', 'Home')]
  if (process.platform === 'win32') ways.push(home.toUpperCase(), home.toLowerCase(), home.replaceAll('\\', '/'))
  const all = new Set(ways.map((w) => codexAt(w)))
  assert.equal(all.size, 1)
  assert.match(String([...all][0]), /^[0-9a-f]{32}$/)
  assert.notEqual(codexAt(other), codexAt(home))
  assert.equal(codexAt(''), codexAt(codexHome({}, dir)), 'an empty one is none')
  assert.equal(codexHome({}, dir), codexHome({ CODEX_HOME: '' }, 'x'))
  if (process.platform === 'win32') assert.equal(codexHome({ codex_home: home }, dir), home)
  // The data folder has Claude's, which may not be there yet, and is the same once it is.
  const before = claudeAt(home)
  assert.equal(claudeAt(path.join(dir, 'link')), before)
  fs.mkdirSync(path.join(home, 'talk', 'claude'), { recursive: true })
  assert.equal(claudeAt(home), before)
  assert.notEqual(claudeAt(other), before)
  assert.notEqual(before, codexAt(path.join(home, 'talk', 'claude')), 'nor are the two ever at one place')
  assert.equal(oneForm(path.join(dir, 'link', 'not', 'there')), path.join(home, 'not', 'there'))
})

test('a folder that comes to be another one is seen without a restart', (t) => {
  const dir = folder(t), link = path.join(dir, 'link')
  for (const d of ['a', 'b']) fs.mkdirSync(path.join(dir, d))
  fs.symlinkSync(path.join(dir, 'a'), link, 'junction')
  const p = createCodex({ program: none, folder: dir, data: dir, hold, env: { CODEX_HOME: link } }), was = goesTo(p)
  fs.rmdirSync(link)
  fs.symlinkSync(path.join(dir, 'b'), link, 'junction')
  assert.notEqual(goesTo(p), was)
})

test('where the folder comes to be another one while a message is made ready, nothing goes out, and that is said', async (t) => {
  for (const who of ['codex', 'claude'] as const) for (const swaps of [true, false]) {
    let swap = (): void => {}, fake = ''
    const args = (more: string[]) => { swap(); return { ok: true as const, program: { file: process.execPath, args: [path.join(import.meta.dirname, who === 'codex' ? 'fake-app-server.ts' : 'fake-claude.ts'), fake, ...more] } } }
    const root = fs.realpathSync.native(folder(t)), link = path.join(root, 'link')
    for (const d of ['a', 'b']) fs.mkdirSync(path.join(root, d))
    fs.symlinkSync(path.join(root, 'a'), link, 'junction')
    const b = who === 'codex' ? bench(t, {}, { program: () => args(ARGS), env: { ...process.env, CODEX_HOME: link } }) : claudeBench(t, {}, { program: args })
    fake = b.fake
    if (who === 'claude') fs.symlinkSync(link, path.join(b.data, 'claude'), 'junction')
    // Once the message is there, which is after it was held to the place that was shown.
    swap = () => {
      if (!swaps || !b.r.lines.some((l) => l.kind === 'message')) return
      swap = () => {}
      fs.rmdirSync(link)
      fs.symlinkSync(path.join(root, 'b'), link, 'junction')
    }
    b.send('some words', { scope: scopeOf(b.talk, who) })
    const end = await b.r.ended()
    if (!swaps) {
      assert.equal(end.how, 'done', who)
      continue
    }
    assert.equal(problemOf(end), 'failed: place changed', who)
    assert.match((end as { words: string }).words, new RegExp(`the folder with the sign-in of ${who === 'codex' ? 'Codex' : 'Claude'} came to be another one, so nothing was sent\\. Send it as a new message`))
    assert.ok(!b.r.lines.some((l) => l.kind === 'thread' || l.kind === 'taken'))
    assert.ok(!linesIn<{ method?: string }>(path.join(b.fake, 'heard.jsonl')).some((h) => h.method === 'message' || h.method === 'initialize'), 'no program was started for it')
    await wait('the engine counts no call for it', () => b.held().filter((h) => h.asked).length === b.held().filter((h) => h.letGo).length, { heard: b.held })
    assert.equal(refused(() => b.retry('t1', 1)), 'other provider')
  }
})

test('the settings hand on who is live and where each is, with the second yes and without it', (t) => {
  const data = folder(t), of = (CENTIMANUS_TALK_LIVE?: string) => providersOf({ PATH: '', CENTIMANUS_TALK: 'codex,offline,claude', CENTIMANUS_TALK_LIVE, CODEX_HOME: data }, data)
  const shut = of(), open = of('codex,claude')
  assert.deepEqual([shut.live, open.live], [['codex', 'claude'], ['codex', 'claude']])
  assert.deepEqual(shut.providers.map(goesTo), open.providers.map(goesTo))
  assert.ok(open.providers.every((p) => (p.kind === 'model') === (p.scope !== undefined)))
})
