// The Codex adapter against a stand-in for the program (`fake-app-server.ts`), written from the schema
// of version 0.177.4. No Codex is started here: the adapter is given the stand-in as its program, and
// the way to the real one is only tried where it refuses. What the real one does was not seen.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { ARGS, createCodex, EFFORT, MODEL, noRoom, TOOL } from '../src/codex.ts'
import type { CodexOptions } from '../src/codex.ts'
import type { Line } from '../src/lines.ts'
import { codexProgram, providerOf } from '../src/settings.ts'
import { scrub } from '../src/words.ts'
import type { Plan, Step } from './fake-app-server.ts'
import { begun, closing, eventsIn, folder, journal, kindsIn, put, reading, talkOn } from './helpers.ts'

const FAKE = path.join(import.meta.dirname, 'fake-app-server.ts')
type Heard = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: { success?: boolean; contentItems?: { text: string }[] }; error?: unknown; started?: { args: string[]; cwd: string; names: string[]; server?: string; home?: string; pid: number }; closed?: true }

function bench(t: TestContext, first: Plan = {}, o: Partial<CodexOptions> & { cancelMs?: number } = {}) {
  const dir = folder(t)
  const fake = path.join(dir, 'fake')
  const data = path.join(dir, 'talk')
  fs.mkdirSync(fake)
  const plan = (p: Plan): void => fs.writeFileSync(path.join(fake, 'plan.json'), JSON.stringify(p))
  plan(first)
  const env = { ...process.env, CODEX_HOME: path.join(dir, 'home'), CODEX_THREAD: 'x', OPENAI_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', CLAUDE_CODE: 'x', CENTIMANUS_X: 'x' }
  const provider = () => createCodex({ program: () => ({ ok: true, program: { file: process.execPath, args: [FAKE, fake, ...ARGS] } }), folder: path.join(data, 'empty'), env, ...o })
  const make = () => {
    const talk = talkOn(data, provider(), { cancelMs: o.cancelMs ?? 20_000 })
    closing(t, () => talk.close())
    return talk
  }
  const talk = make()
  const c = begun(talk)
  const heard = (): Heard[] => fs.readFileSync(path.join(fake, 'heard.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Heard)
  const of = (method: string): Record<string, unknown>[] => heard().flatMap((h) => (h.method === method ? [h.params ?? {}] : []))
  // Lets an answer go that the stand-in holds, and waits until it was asked for something.
  const go = (): void => fs.writeFileSync(path.join(fake, 'go'), '')
  const hears = async (method: string): Promise<void> => {
    while (!fs.existsSync(path.join(fake, 'heard.jsonl')) || !fs.readFileSync(path.join(fake, 'heard.jsonl'), 'utf8').includes(`"method":"${method}"`)) await new Promise((resolve) => setImmediate(resolve))
  }
  return { dir, data, fake, plan, go, hears, provider, talk, make, ...c, r: reading(talk, c.where), heard, of }
}
type End = Extract<Line, { kind: 'ended' }>
const problemOf = (e: End): string => (e.how === 'failed' || e.how === 'broken off' ? `${e.how}: ${e.problem}` : e.how)
const ops = (id: string): unknown => ({ v: 1, operations: put(id).ops })
const words = (lines: Line[]): string => eventsIn(lines).map((e) => (e.type === 'say' ? e.text : '')).join('')
const notes = (lines: Line[]): string[] => lines.flatMap((l) => (l.kind === 'note' ? [l.what] : []))

test('one message: text as it comes, proposals in their place, the end, and the program is closed', async (t) => {
  const b = bench(t, { turn: [
    { told: 'item/started', params: { item: { type: 'reasoning', id: 'r' } } },
    { delta: 'A ' }, { delta: 'heading. ' },
    { told: 'item/started', params: { item: { type: 'dynamicToolCall', id: 'd', namespace: 'design', tool: 'propose' } } },
    { call: 'c1', args: ops('one') }, { call: 'c2', args: ops('two') },
    { delta: 'Done', item: 'i2' },
    { told: 'item/completed', params: { item: { type: 'agentMessage', id: 'i2', text: 'Done now.' } } },
    { end: 'completed' },
  ] })
  b.send('Make a heading')
  assert.equal((await b.r.ended()).how, 'done')
  assert.deepEqual(eventsIn(b.r.lines).map((e) => e.type), ['open', 'say', 'propose', 'propose', 'say', 'done'])
  assert.equal(words(b.r.lines), 'A heading. \n\nDone now.')
  assert.deepEqual(kindsIn(b.r.lines).slice(0, 5), ['conversation', 'message', 'open', 'thread', 'taken'])
  const thread = b.r.lines[3]
  assert.ok(thread?.kind === 'thread' && thread.how === 'new' && thread.model === MODEL && thread.effort === EFFORT && thread.version === '0.177.4')
  assert.deepEqual(notes(b.r.lines), [])
  const answers = b.heard().filter((h) => h.result)
  assert.deepEqual(answers.map((a) => a.result?.success), [true, true])
  await b.talk.close()
  assert.equal(b.heard().at(-1)?.closed, true)
  assert.ok(!JSON.stringify(b.r.lines).match(/somebody|example\.com|\.codex|Somewhere/), 'nothing of the account or this machine is kept')
})

test('it is given no power: how it is started, and what every request says', async (t) => {
  const b = bench(t)
  b.send('one')
  await b.r.ended()
  const from = b.r.lines.length
  b.send('two')
  await b.r.ended(from)
  const starts = b.heard().flatMap((h) => h.started ?? [])
  assert.equal(starts.length, 2)
  for (const s of starts) {
    assert.equal(s.server, 'none')
    assert.equal(s.home, path.join(b.dir, 'home'), 'its own home stays')
    assert.deepEqual(s.names.filter((n) => /^(CLAUDE|ANTHROPIC|OPENAI|CODEX|CENTIMANUS|ONETOOL)/i.test(n)).sort(), ['CODEX_EXEC_SERVER_URL', 'CODEX_HOME'])
    assert.equal(fs.realpathSync.native(s.cwd), fs.realpathSync.native(path.join(b.data, 'empty')))
    for (const off of ['shell_tool', 'view_image', 'apps', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'goals', 'hooks']) assert.equal(s.args[s.args.indexOf(off) - 1], '--disable', off)
    for (const set of ['web_search="disabled"', 'agents.enabled=false', 'project_doc_max_bytes=0', 'skills.include_instructions=false', 'tools.experimental_request_user_input.enabled=false', 'notify=[]']) assert.equal(s.args[s.args.indexOf(set) - 1], '-c', set)
  }
  const [started] = b.of('thread/start')
  const [resumed] = b.of('thread/resume')
  assert.deepEqual(started?.environments, [])
  assert.ok(Array.isArray(started?.dynamicTools))
  for (const p of [started, resumed]) {
    assert.deepEqual([p?.approvalPolicy, p?.sandbox], ['never', 'read-only'])
    assert.deepEqual((p?.config as { mcp_servers: unknown }).mcp_servers, { 'one.two': { enabled: false }, wire: { enabled: false } })
  }
  for (const no of ['history', 'path', 'environments', 'dynamicTools']) assert.ok(!Object.hasOwn(resumed!, no), no)
  assert.equal(b.of('turn/start').length, 2)
  for (const p of b.of('turn/start')) {
    assert.deepEqual([p.environments, p.approvalPolicy, p.sandboxPolicy, p.model, p.effort], [[], 'never', { type: 'readOnly', networkAccess: false }, MODEL, EFFORT])
  }
  const known = ['initialize', 'initialized', 'account/read', 'account/rateLimits/read', 'config/read', 'thread/start', 'thread/resume', 'thread/turns/list', 'turn/start']
  assert.deepEqual(b.heard().filter((h) => h.method && !known.includes(h.method)), [], 'and nothing else is ever asked of it')
})

test('nothing typed leaves before the turn, and the turn has the very text that was kept', async (t) => {
  const b = bench(t)
  assert.ok(!fs.existsSync(path.join(b.fake, 'heard.jsonl')), 'a conversation alone starts nothing')
  b.send('the words of the person')
  await b.r.ended()
  const all = b.heard()
  const at = all.findIndex((h) => h.method === 'turn/start')
  assert.ok(!JSON.stringify(all.slice(0, at)).includes('the words of the person') && !JSON.stringify(all.slice(0, at)).includes('Tests on #12'))
  const m = b.r.lines[1] as Extract<Line, { kind: 'message' }>
  assert.deepEqual(b.of('turn/start')[0]?.input, [{ type: 'text', text: m.shared, text_elements: [] }])
})

test('a bad proposal is answered with the reason and is no event; the next good one is; a call told twice is one', async (t) => {
  const b = bench(t, { turn: [
    { call: 'c1', args: { v: 1, operations: [{ op: 'put', id: 'BAD', kind: 'text', box: { x: 0, y: 0, w: 1, h: 1 }, texts: { text: 'x' } }] } },
    { call: 'c2', args: { v: 2, operations: put('a').ops } },
    { call: 'c3', args: { v: 1, operations: put('a').ops, path: 'x' } },
    { call: 'c4', args: 'text' },
    { call: 'c5', args: ops('good') },
    { call: 'c5', args: ops('good') },
    { end: 'completed' },
  ] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  assert.deepEqual(eventsIn(b.r.lines).map((e) => [e.type, e.seq]), [['open', 0], ['propose', 1], ['done', 2]])
  const answers = b.heard().flatMap((h) => h.result ?? [])
  assert.deepEqual(answers.map((a) => a.success), [false, false, false, false, true, true])
  assert.match(answers[0]?.contentItems?.[0]?.text ?? '', /no usable id/)
  assert.match(answers[1]?.contentItems?.[0]?.text ?? '', /"v": 1/)
})

test('whatever else Codex asks for is refused with an error, and that is said', async (t) => {
  const methods = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request', 'account/chatgptAuthTokens/refresh', 'attestation/generate', 'applyPatchApproval', 'execCommandApproval', 'something/new']
  const b = bench(t, { turn: [
    ...methods.map((ask): Step => ({ ask })),
    { call: 'c1', args: ops('a'), over: { tool: 'other' } },
    { call: 'c2', args: ops('a'), over: { namespace: null } },
    { call: 'c3', args: ops('a'), over: { turnId: 'turn-9' } },
    { call: 'c4', args: ops('a'), over: { threadId: 'th-9' } },
    { end: 'completed' },
  ] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  const answers = b.heard().filter((h) => !h.method && h.id !== undefined)
  assert.equal(answers.length, methods.length + 4)
  assert.ok(answers.every((a) => a.error && a.result === undefined))
  assert.equal(notes(b.r.lines).filter((n) => n === 'refused a request').length, methods.length + 4)
  assert.ok(!kindsIn(b.r.lines).includes('propose'))
})

test('if it starts to do anything it was not given, it is ended', async (t) => {
  const types = ['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'imageView', 'collabAgentToolCall', 'somethingNew']
  // The end of one is enough: its start may never have been told.
  for (const [type, told] of [...types.map((type) => [type, 'item/started'] as const), ['commandExecution', 'item/completed'] as const]) {
    const b = bench(t, { turn: [{ told, params: { item: { type, id: 'x' } } }, { until: 'interrupt' }] })
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: past its limits')
    assert.ok(end.how === 'failed' && end.words.includes(type))
    await b.talk.close()
  }
})

const COMMAND = { item: { type: 'commandExecution', id: 'x' } }
const server = (status: string, over: object = {}) => ({ told: 'mcpServer/startupStatus/updated', params: { name: 'private-name', status, ...over } })

test('and whatever thread or turn it names, and before our own turn is known', async (t) => {
  const plans: [string, Plan][] = [
    ['another thread, as of a subagent', { turn: [{ told: 'item/started', params: { ...COMMAND, threadId: 'th-9', turnId: 'turn-9' } }, { delta: 'x' }, { end: 'completed' }] }],
    ['another turn', { turn: [{ told: 'item/started', params: { ...COMMAND, turnId: 'turn-9' } }, { delta: 'x' }, { end: 'completed' }] }],
    ['no thread', { turn: [{ told: 'item/completed', params: { ...COMMAND, threadId: null, turnId: null } }, { delta: 'x' }, { end: 'completed' }] }],
    ['before the answer to the message', { on: { 'turn/start': { first: [{ told: 'item/started', params: { ...COMMAND, threadId: 'th-1', turnId: 'turn-1' } }] } } }],
  ]
  await Promise.all(plans.map(async ([what, plan]) => {
    const b = bench(t, plan)
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: past its limits', what)
    assert.ok(end.how === 'failed' && end.words.includes('commandExecution'), what)
  }))
  const early = bench(t, { on: { 'thread/start': { first: [{ told: 'item/started', params: { ...COMMAND, threadId: 'th-1', turnId: 'turn-0' } }] } } })
  early.send('go')
  assert.equal(problemOf(await early.r.ended()), 'failed: past its limits')
  await early.talk.close()
  assert.equal(early.of('turn/start').length, 0)
})

test('a tool server that is not off: before the message nothing is sent, and after it the answer is ended', async (t) => {
  for (const status of ['ready', 'starting', 'somethingNew']) {
    await Promise.all(['config/read', 'thread/start'].map(async (m) => {
      const b = bench(t, { on: { [m]: { first: [server(status, { threadId: 'th-1' })] } } })
      b.send('go')
      const end = await b.r.ended()
      assert.equal(problemOf(end), 'failed: limits not taken', `${status} at ${m}`)
      assert.ok(end.how === 'failed' && /nothing was sent.*tool server/.test(end.words) && !end.words.includes('private-name'), JSON.stringify(end))
      await b.talk.close()
      assert.equal(b.of('turn/start').length, 0)
    }))
  }
  await Promise.all([{}, { threadId: null }, { threadId: 'th-9' }].map(async (over) => {
    const b = bench(t, { turn: [{ delta: 'x' }, server('ready', over), { end: 'completed' }] })
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: past its limits')
    assert.ok(end.how === 'failed' && /tool server/.test(end.words) && !end.words.includes('private-name'), JSON.stringify(end))
  }))
  // One that says it is off, or that it did not start, is as it should be.
  const off = ['failed', 'cancelled', 'disabled', 'notStarted'].map((status) => server(status))
  const b = bench(t, { on: { 'thread/start': { first: off } }, turn: [...off, { end: 'completed' }] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
})

test('what it starts after a stop is said, and the stop is not called confirmed', async (t) => {
  const b = bench(t, { turn: [{ delta: 'x' }, { until: 'interrupt' }, { told: 'item/started', params: COMMAND }, { end: 'interrupted' }], interrupt: 'goes on' })
  b.send('go')
  await b.r.until((l) => l.kind === 'taken')
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && !end.confirmed, JSON.stringify(end))
  assert.match(end.words, /^Stopped\. .*not given.*commandExecution/)
  assert.ok(!kindsIn(b.r.lines).includes('cancelled'))
})

test('what it starts after its answer is over ends it at once', async (t) => {
  // No time passes on our side, so nothing else would ever end this program.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const b = bench(t, { turn: [{ end: 'completed' }, { told: 'item/started', params: COMMAND }], stays: true })
  closing(t, () => t.mock.timers.reset())
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  b.plan({})
  // The next answer waits for that program to have gone.
  const from = b.r.lines.length
  b.send('next')
  assert.equal((await b.r.ended(from)).how, 'done')
})

test('what is of another thread or turn is not heard', async (t) => {
  const b = bench(t, { turn: [
    { told: 'item/agentMessage/delta', params: { turnId: 'turn-9', itemId: 'i', delta: 'WRONG' } },
    { told: 'item/agentMessage/delta', params: { threadId: 'th-9', itemId: 'i', delta: 'WRONG' } },
    { told: 'turn/completed', params: { turn: { id: 'turn-9', status: 'completed' } } },
    { raw: 'not json' }, { raw: '[1]' }, { raw: '{"id":99,"result":{}}' },
    { told: 'error', params: { willRetry: true, error: { message: 'again' } } },
    { delta: 'right' }, { end: 'completed' },
  ] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  assert.equal(words(b.r.lines), 'right')
})

test('a stop is asked for, confirmed by the end of the turn, and the thread goes on after it', async (t) => {
  const b = bench(t, { turn: [{ call: 'c1', args: ops('a') }, { until: 'interrupt' }] })
  b.send('go')
  await b.r.until((l) => l.kind === 'event' && l.event.type === 'propose')
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed)
  assert.deepEqual(b.of('turn/interrupt'), [{ threadId: 'th-1', turnId: 'turn-1' }])
  b.plan({})
  const from = b.r.lines.length
  b.retry('t1', 1)
  assert.equal((await b.r.ended(from)).how, 'done')
  const thread = b.r.lines.slice(from).find((l) => l.kind === 'thread')
  assert.ok(thread?.kind === 'thread' && thread.how === 'resumed')
})

test('a stop that is not confirmed is closed by our side, and the program is ended', async (t) => {
  for (const interrupt of ['deaf', 'over'] as const) {
    const b = bench(t, { turn: [{ delta: 'x' }, { until: 'interrupt' }], interrupt, stays: true }, { cancelMs: 30 })
    b.send('go')
    await b.r.until((l) => l.kind === 'taken')
    b.cancel()
    const end = await b.r.ended()
    assert.ok(end.how === 'cancelled' && !end.confirmed)
    assert.match(end.words, /Codex never confirmed/)
    // The next answer waits for that program to go, since it holds the thread.
    b.plan({})
    const from = b.r.lines.length
    b.send('next')
    assert.equal((await b.r.ended(from)).how, 'done')
  }
})

test('a stop before the message is out sends no message', async (t) => {
  const b = bench(t, { on: { 'thread/start': { silent: true } } })
  b.send('go')
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed)
  await b.talk.close()
  assert.ok(!fs.existsSync(path.join(b.fake, 'heard.jsonl')) || b.of('turn/start').length === 0)
})

test('the program dies at every stage: the answer is broken off, in words, and a retry goes well', async (t) => {
  const stages = ['initialize', 'account/read', 'account/rateLimits/read', 'config/read', 'thread/start', 'turn/start']
  const plans: [string, Plan][] = [
    ...stages.map((m): [string, Plan] => [m, { on: { [m]: { die: true } } }]),
    ['after some text', { turn: [{ delta: 'half' }, { call: 'c', args: ops('a') }, { die: true }] }],
  ]
  await Promise.all(plans.map(async ([what, plan]) => {
    const b = bench(t, plan)
    b.send('go')
    assert.equal(problemOf(await b.r.ended()), 'broken off: child died', what)
    b.plan({})
    const from = b.r.lines.length
    b.retry('t1', 1)
    assert.equal((await b.r.ended(from)).how, 'done', what)
    const thread = b.r.lines.slice(from).find((l) => l.kind === 'thread')
    // A thread is only gone on with when a message may have reached it.
    assert.ok(thread?.kind === 'thread' && thread.how === (what === 'turn/start' || what === 'after some text' ? 'resumed' : 'new'), what)
  }))
})

test('and at the stages of a thread gone on with', async (t) => {
  for (const m of ['thread/resume', 'thread/turns/list']) {
    const b = bench(t)
    b.send('one')
    await b.r.ended()
    b.plan({ on: { [m]: { die: true } } })
    const from = b.r.lines.length
    b.send('two')
    assert.equal(problemOf(await b.r.ended(from)), 'broken off: child died', m)
    assert.equal(b.of('turn/start').length, 1)
  }
})

test('a program that says nothing is not waited for without end', async (t) => {
  await Promise.all(['initialize', 'account/read', 'account/rateLimits/read', 'config/read', 'thread/start', 'turn/start'].map(async (m) => {
    const b = bench(t, { on: { [m]: { silent: true } } }, { times: { ask: 1_500 } })
    b.send('go')
    assert.equal(problemOf(await b.r.ended()), 'broken off: no answer', m)
  }))
  const b = bench(t, { turn: [{ delta: 'x' }, { until: 'interrupt' }] }, { times: { quiet: 50 } })
  b.send('go')
  assert.equal(problemOf(await b.r.ended()), 'broken off: no answer')
})

test('each trouble has words of its own, and no message is sent for one that is seen first', async (t) => {
  const cases: [Plan['on'], string, RegExp][] = [
    [{ initialize: { over: { userAgent: 'centimanus/0.178.0 (x)' } } }, 'other version', /0\.178\.0.*0\.177\.4/],
    [{ initialize: { over: { userAgent: 7 } } }, 'other version', /not named/],
    [{ 'account/read': { result: { account: null, requiresOpenaiAuth: true } } }, 'not signed in', /not signed in/],
    [{ 'account/rateLimits/read': { result: { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 4e9 } } } } }, 'no room', /room again/],
    [{ 'account/rateLimits/read': { result: { ordinaryUsageAllowed: false, rateLimits: {} } } }, 'no room', /no room/],
    [{ 'config/read': { error: { message: 'x' } } }, 'limits not taken', /nothing was sent/],
    [{ 'thread/start': { over: { approvalPolicy: 'on-request' } } }, 'limits not taken', /nothing was sent/],
    [{ 'thread/start': { over: { sandbox: { type: 'dangerFullAccess' } } } }, 'limits not taken', /nothing was sent/],
    [{ 'thread/start': { over: { sandbox: { type: 'readOnly', networkAccess: true } } } }, 'limits not taken', /nothing was sent/],
    [{ 'thread/start': { over: { thread: { id: 'th', createdAt: 1, environments: [{ id: 'local' }] } } } }, 'limits not taken', /nothing was sent/],
    [{ 'thread/start': { error: { message: 'no such model for somebody@example.com at C:\\Users\\somebody\\x' } } }, 'turn failed', /no such model for \(an address\) at \(a path\)/],
  ]
  await Promise.all(cases.map(async ([on, problem, said]) => {
    const b = bench(t, { on: on! })
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), `failed: ${problem}`)
    assert.ok(end.how === 'failed' && said.test(end.words), JSON.stringify(end))
    assert.equal(eventsIn(b.r.lines).at(-1)?.type, 'failed', 'and the contract is told that a retry may follow')
    assert.equal(b.of('turn/start').length, 0)
  }))
})

test('a turn that fails says why, without the account', async (t) => {
  const cases: [Step, string][] = [
    [{ end: 'failed', error: { message: 'You are out. Ask somebody@example.com', codexErrorInfo: 'usageLimitExceeded' } }, 'failed: no room'],
    [{ end: 'failed', error: { message: 'Bearer abc123def456ghi', codexErrorInfo: 'unauthorized' } }, 'failed: not signed in'],
    [{ end: 'failed', error: { message: 'odd', codexErrorInfo: { somethingNew: {} } } }, 'failed: turn failed'],
    [{ end: 'failed' }, 'failed: turn failed'],
    [{ end: 'interrupted' }, 'broken off: interrupted'],
  ]
  await Promise.all(cases.map(async ([step, problem]) => {
    const b = bench(t, { turn: [{ delta: 'x' }, step] })
    b.send('go')
    assert.equal(problemOf(await b.r.ended()), problem)
    assert.doesNotMatch(JSON.stringify(b.r.lines), /example\.com|abc123/)
  }))
})

test('after a restart a thread is gone on with only when its id, its time and our last turn all match', async (t) => {
  const start = async () => {
    const b = bench(t)
    b.send('one')
    await b.r.ended()
    await b.talk.close()
    const file = path.join(b.fake, 'threads.json')
    const threads = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { id: string; createdAt: number; turns: { id: string; client: string }[] }>
    const talk = b.make()
    const r = reading(talk, b.where)
    const from = r.lines.length
    const go = async (): Promise<End> => {
      talk.ask({ do: 'send', ...b.where, message: 'again', provider: 'codex', subject: 's', label: 'l', base: 0, text: 'two' })
      return r.ended(from)
    }
    const how = (): string | null => {
      const l = r.lines.slice(from).find((x) => x.kind === 'thread')
      return l?.kind === 'thread' ? l.how : null
    }
    return { ...b, talk, r, from, go, how, change: (f: (th: (typeof threads)[string]) => void) => { f(threads['th-1']!); fs.writeFileSync(file, JSON.stringify(threads)) }, lose: () => fs.writeFileSync(file, '{}') }
  }
  const good = await start()
  assert.equal((await good.go()).how, 'done')
  assert.equal(good.how(), 'resumed')

  const moved: [string, (th: { createdAt: number; turns: { id: string; client: string }[] }) => void][] = [
    ['another time', (th) => { th.createdAt++ }],
    ['a turn that is not ours', (th) => { th.turns.push({ id: 'turn-x', client: 'somebody' }) }],
    ['our last turn is gone', (th) => { th.turns.pop() }],
  ]
  for (const [what, change] of moved) {
    const b = await start()
    b.change(change)
    assert.equal(problemOf(await b.go()), 'failed: thread moved on', what)
    assert.equal(b.how(), null, what)
    assert.equal(b.of('turn/start').length, 1, what)
  }

  const lost = await start()
  lost.lose()
  assert.equal(problemOf(await lost.go()), 'failed: thread gone')
  assert.equal(lost.of('thread/start').length, 1, 'no new one is started by itself')
  lost.talk.ask({ do: 'new thread', ...lost.where })
  const from = lost.r.lines.length
  lost.talk.ask({ do: 'retry', ...lost.where, turn: 't2', attempt: 1 })
  assert.equal((await lost.r.ended(from)).how, 'done')
  const l = lost.r.lines.slice(from).find((x) => x.kind === 'thread')
  assert.ok(l?.kind === 'thread' && l.how === 'new')

  for (const [message, problem] of [['session th-1 is archived. Run unarchive', 'thread archived'], ['thread th-1 already has an active writer', 'thread busy'], ['odd', 'turn failed']]) {
    const b = await start()
    b.plan({ on: { 'thread/resume': { error: { message: message! } } } })
    assert.equal(problemOf(await b.go()), `failed: ${problem}`)
  }
})

test('only a reply that names the thread as missing makes it gone: anything else is said, and no thread is started for it', async (t) => {
  // The message was never known to be taken, so a thread that is gone is replaced without asking.
  const after = async (message: string) => {
    const b = bench(t, { on: { 'turn/start': { die: true } } })
    b.send('one')
    await b.r.ended()
    b.plan({ on: { 'thread/resume': { error: { message } } } })
    const from = b.r.lines.length
    b.retry('t1', 1)
    return { end: await b.r.ended(from), started: b.of('thread/start').length }
  }
  await Promise.all(['model not found', 'no rollout found', 'config for th-1 not found', 'no rollout found for thread id th-9', 'thread th-1: model not found'].map(async (message) => {
    const { end, started } = await after(message)
    assert.equal(problemOf(end), 'failed: turn failed', message)
    assert.ok(end.how === 'failed' && end.words.includes('It said: '), message)
    assert.equal(started, 1, message)
  }))
  const gone = await after('no rollout found for thread id th-1')
  assert.deepEqual([gone.end.how, gone.started], ['done', 2])
})

test('a piece with no end is not waited for: the program is ended, and it is said that we did it', async (t) => {
  const b = bench(t, { turn: [{ delta: 'x' }, { flood: true }], stays: true })
  b.send('go')
  const end = await b.r.ended()
  assert.equal(problemOf(end), 'broken off: child died')
  assert.ok(end.how === 'broken off' && /more .*than is taken.*ended here/.test(end.words) && !/stopped running/.test(end.words), JSON.stringify(end))
})

test('a message that reached the thread with nobody told of it is known by its name', async (t) => {
  // It dies between taking the message and saying so.
  const b = bench(t, { on: { 'turn/start': { die: true } } })
  b.send('one')
  await b.r.ended()
  assert.ok(!kindsIn(b.r.lines).includes('taken'))
  b.plan({})
  const from = b.r.lines.length
  b.retry('t1', 1)
  assert.equal((await b.r.ended(from)).how, 'done')
  assert.equal(b.of('thread/turns/list')[0]?.limit, 2)
})

test('instructions Codex loads by itself and another model are said, with no path', async (t) => {
  const b = bench(t, { on: { 'thread/start': { over: { instructionSources: ['C:\\Users\\somebody\\.codex\\AGENTS.md'], model: 'gpt-9' } } }, turn: [
    { told: 'model/rerouted', params: { fromModel: 'gpt-6-luna', toModel: 'gpt-7' } },
    { delta: 'abc' }, { told: 'item/completed', params: { item: { type: 'agentMessage', id: 'i1', text: 'other' } } }, { end: 'completed' },
  ] })
  b.send('go')
  await b.r.ended()
  assert.deepEqual(notes(b.r.lines), ['loaded instructions', 'another model', 'another model', 'text differs'])
  assert.ok(!JSON.stringify(b.r.lines).includes('somebody'))
})

test('a thread made for another version of the tool is not gone on with', async (t) => {
  const b = bench(t)
  b.send('one')
  await b.r.ended()
  await b.talk.close()
  const file = journal(b.data, b.where.conversation)
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(text.includes(`"tool":${TOOL}}`))
  fs.writeFileSync(file, text.replace(`"tool":${TOOL}}`, `"tool":${TOOL + 1}}`))
  const talk = b.make()
  const r = reading(talk, b.where)
  const from = r.lines.length
  talk.ask({ do: 'send', ...b.where, message: 'again', provider: 'codex', subject: 's', label: 'l', base: 0, text: 'two' })
  assert.equal(problemOf(await r.ended(from)), 'failed: other tool')
  assert.equal(b.heard().filter((h) => h.started).length, 1, 'and no program is started for it')
})

test('a stop while the message is on its way is asked for as soon as Codex says that it has it', async (t) => {
  const b = bench(t, { on: { 'turn/start': { wait: true } }, turn: [{ until: 'interrupt' }] })
  b.send('go')
  await b.hears('turn/start')
  b.cancel()
  assert.equal(b.of('turn/interrupt').length, 0, 'there is no turn to name yet')
  b.go()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed, JSON.stringify(end))
  assert.deepEqual(b.of('turn/interrupt'), [{ threadId: 'th-1', turnId: 'turn-1' }])
})

test('the message does not go out when the line of its thread could not be written', async (t) => {
  const b = bench(t, { on: { 'thread/start': { wait: true } } })
  b.send('go')
  await b.hears('thread/start')
  const file = journal(b.data, b.where.conversation)
  fs.rmSync(file)
  fs.mkdirSync(file)
  b.go()
  // It holds nothing of ours any more once it has gone.
  while (!b.r.gone.length) await new Promise((resolve) => setImmediate(resolve))
  await b.talk.close()
  assert.equal(b.of('turn/start').length, 0)
})

test('an answer that is over says nothing more, whatever still comes', async (t) => {
  const b = bench(t, { on: { 'thread/start': { wait: true } }, stays: true })
  const provider = b.provider()
  closing(t, () => provider.close())
  const said: string[] = []
  const run = provider.send({ name: 'n', subject: 's', text: 't', shared: 't', thread: null, unsure: [], before: [] }, {
    event: () => { said.push('event'); return { ok: true } },
    thread: () => void said.push('thread'), taken: () => void said.push('taken'), note: () => void said.push('note'), ended: (e) => void said.push(e.how),
  })
  await b.hears('thread/start')
  run.cancel()
  b.go()
  await provider.close()
  assert.deepEqual(said, ['cancelled'])
})

test('an account whose limits cannot be read is not held back', async (t) => {
  const b = bench(t, { on: { 'account/rateLimits/read': { error: { message: 'no such account' } } } })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
})

test('a proposal that comes after a stop is told that it was not taken', async (t) => {
  const b = bench(t, { turn: [{ delta: 'x' }, { until: 'interrupt' }, { call: 'c1', args: ops('a') }, { end: 'interrupted' }], interrupt: 'goes on' })
  b.send('go')
  await b.r.until((l) => l.kind === 'taken')
  b.cancel()
  assert.equal((await b.r.ended()).how, 'cancelled')
  const [answer] = b.heard().flatMap((h) => h.result ?? [])
  assert.equal(answer?.success, false)
  assert.match(answer?.contentItems?.[0]?.text ?? '', /stopped/)
  assert.ok(!kindsIn(b.r.lines).includes('propose'))
})

test('a program that does not go when it is asked to is ended when the inbox closes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const b = bench(t, { turn: [{ end: 'completed' }], stays: true })
  closing(t, () => t.mock.timers.reset())
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  const closed = b.talk.close()
  // The second it has to go by itself, and no more: its own five are never over here.
  t.mock.timers.tick(1_000)
  await closed
})

test('what the program started ends with it', { skip: process.platform !== 'win32' && 'elsewhere only the program itself is ended' }, async (t) => {
  // It stays connected here while it runs, and the system closes that as it ends.
  const door = `\\\\.\\pipe\\talk-${crypto.randomUUID()}`
  let came = (): void => {}
  let left = (): void => {}
  const here = new Promise<void>((resolve) => { came = resolve })
  const gone = new Promise<void>((resolve) => { left = resolve })
  const on = new Set<net.Socket>()
  const pipe = net.createServer((one) => {
    on.add(one)
    one.on('error', () => {}).on('close', left).resume()
    came()
  })
  await new Promise<void>((resolve) => pipe.listen(door, resolve))
  const b = bench(t, { turn: [{ delta: 'x' }, { child: door }, { until: 'interrupt' }], interrupt: 'deaf', stays: true }, { cancelMs: 1 })
  closing(t, () => {
    for (const one of on) one.destroy()
    pipe.close()
  })
  b.send('go')
  await here
  b.cancel()
  await b.r.ended()
  await gone
})

test('its folder has to be empty', async (t) => {
  const b = bench(t)
  fs.mkdirSync(path.join(b.data, 'empty'), { recursive: true })
  fs.writeFileSync(path.join(b.data, 'empty', 'AGENTS.md'), 'x')
  b.send('go')
  assert.equal(problemOf(await b.r.ended()), 'failed: limits not taken')
  assert.ok(!fs.existsSync(path.join(b.fake, 'heard.jsonl')))
})

test('long text and control characters come through as the contract takes them', async (t) => {
  const long = `${'x'.repeat(19_999)}\u{1f600}${'y'.repeat(20_100)}`
  const b = bench(t, { turn: [{ delta: `a\u0007b${long}` }, { end: 'completed' }] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  assert.equal(words(b.r.lines), `ab${long}`)
})

test('without the second yes there is no Codex to start, whatever else is set', () => {
  // PATH is empty, so that not even a broken rule could find the real one.
  for (const live of [undefined, '', 'no', '1', 'true', 'YES', 'yes ', ' yes']) {
    const env = { CENTIMANUS_TALK: 'codex', PATH: '', ...(live === undefined ? {} : { CENTIMANUS_TALK_LIVE: live }) }
    assert.deepEqual(codexProgram(env, ARGS), { ok: false, problem: 'closed' }, String(live))
    const { provider } = providerOf(env, 'unused', ARGS)
    const ready = provider!.ready()
    assert.ok(!ready.ready && /not let through/.test(ready.why))
  }
  for (const who of [undefined, '', 'Codex', 'claude']) assert.equal(providerOf({ CENTIMANUS_TALK: who }, 'unused', ARGS).provider, null)
})

test('no address, secret or place on this machine is left in a text from outside', () => {
  const nasty = 'for a.b+c@mail.example.com with Bearer abc.def123 token=xyz9876543 sk-proj-aaaabbbb1111 eyJhbGciOi.J9 in C:\\Users\\Jo Smith\\.codex\\x, \\\\host\\share\\x, /home/me/.codex/auth.json and ~/x 0123456789abcdef0123456789abcdef\nend'
  const out = scrub(nasty)
  for (const part of ['example.com', 'def123', 'xyz987', 'aaaabbbb', 'hbGci', 'Users', 'Smith', 'share', 'home', '~/x', 'abcdef', '\n']) assert.ok(!out.includes(part), `${part} in ${out}`)
  assert.ok(out.startsWith('for (an address) with'))
  for (const [text, out] of [
    ['api_key=abcd1234efgh and access_token=abcd1234 x', 'api_key=(hidden) and access_token=(hidden) x'],
    ['Authorization: Bearer abcdefghijklmnop end', 'Authorization: Bearer (hidden) end'],
    ['the bearer of news, a monkey1234567 and a token', 'the bearer of news, a monkey1234567 and a token'],
    ['cannot open C:\\Users\\Jo Smith', 'cannot open (a path)'],
    ['cannot open C:\\Users\\jo van smith: denied', 'cannot open (a path): denied'],
    ['"C:\\Users\\Jo Smith" and D:\\Work Files\\x are gone', '"(a path)" and (a path) are gone'],
    ['C:\\Users\\Jo Smith and D:\\x\\y are gone', '(a path) (a path) are gone'],
    ['at C:\\Users\\jo: denied', 'at (a path) denied'],
  ] as const) assert.equal(scrub(text), out)
  assert.equal(scrub({}), '')
  assert.ok(scrub('x '.repeat(5000)).length <= 300)
  assert.equal(noRoom({ rateLimits: { primary: { usedPercent: 99.9 } } }, 0), null)
})
