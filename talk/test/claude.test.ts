// The Claude adapter against a stand-in for Claude Code (`fake-claude.ts`), written from what version 2.1.331
// said to a made-up model. No Claude Code is started here. The real one is run against a made-up model by
// `scripts/probes/talk-real-claude.mjs`, on purpose and not here.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { CLAUDE_EFFORT, CLAUDE_MODEL, createClaude, uuidOf, VERSIONS } from '../src/claude.ts'
import { INSTRUCTIONS, TOOL, TOOLS } from '../src/design.ts'
import type { Line } from '../src/lines.ts'
import { KNOWN, letThrough, lookOf, providersOf } from '../src/settings.ts'
import { notes, ops, problemOf, words } from './bench.ts'
import type { HoldPlan } from './bench.ts'
import { claudeBench } from './claude-bench.ts'
import type { Kept } from './claude-bench.ts'
import type { Plan, Step } from './fake-claude.ts'
import { closing, eventsIn, folder, journal, kindsIn, reading } from './helpers.ts'

type Bench = ReturnType<typeof claudeBench>
const threadIn = (lines: Line[]) => lines.find((l) => l.kind === 'thread')
const wordsOf = (e: Line): string => (e.kind === 'ended' && e.how !== 'done' ? e.words : '')
const OPEN: Step[] = [{ delta: 'x' }, { until: 'interrupt' }]

test('one message: text as it comes, proposals in their place, the end, and the program is closed', async (t) => {
  const b = claudeBench(t, { turn: [
    { delta: 'A ' }, { delta: 'heading. ' }, { whole: 'A heading. ' }, { call: ops('one') }, { call: ops('two') },
    { delta: 'Done' }, { whole: 'Done now.' }, { end: 'completed' },
  ] })
  b.send('Make a heading')
  assert.equal((await b.r.ended()).how, 'done')
  assert.deepEqual(eventsIn(b.r.lines).map((e) => e.type), ['open', 'say', 'propose', 'propose', 'say', 'done'])
  assert.equal(words(b.r.lines), 'A heading. \n\nDone now.')
  assert.deepEqual(kindsIn(b.r.lines).slice(0, 5), ['conversation', 'message', 'open', 'thread', 'taken'])
  const thread = threadIn(b.r.lines)
  assert.ok(thread?.kind === 'thread' && thread.how === 'new' && thread.model === CLAUDE_MODEL && thread.effort === CLAUDE_EFFORT && thread.version === '2.1.331')
  assert.deepEqual(notes(b.r.lines), [])
  assert.deepEqual(b.answers().map((a) => a?.result?.isError), [undefined, undefined])
  await b.talk.close()
  assert.equal(b.heard().at(-1)?.closed, true)
  // The id of the session was ours before anything was started, and the message has the one made from its name.
  const { args } = b.starts()[0]!, id = args[args.indexOf('--session-id') + 1]
  assert.ok(thread.thread.id === id && fs.readdirSync(path.join(b.data, 'claude', 'projects', 'made-up'))[0] === `${id}.jsonl`)
  const taken = b.r.lines.find((l) => l.kind === 'taken')
  assert.ok(taken?.kind === 'taken' && taken.id === uuidOf(`${b.where.conversation}:t1:0`) && b.messages()[0]?.uuid === taken.id)
})

test('a message has one id, always the same, and another has another', () => {
  // Written down, so that it is seen if the way it is made ever changes: messages that were sent are known by it.
  assert.equal(uuidOf('c-1:t1:0'), 'bb1ec6d1-0554-5d83-a946-eecfa648cc6a')
  assert.match(uuidOf('x'), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(new Set(['c-1:t1:0', 'c-1:t1:1', 'c-1:t2:0', 'c-2:t1:0'].map(uuidOf)).size, 4)
})

test('it is given no power: how it is started, both when a session is new and when it is gone on with', async (t) => {
  const b = claudeBench(t)
  b.send('one')
  await b.r.ended()
  const from = b.r.lines.length
  b.send('two')
  await b.r.ended(from)
  const starts = b.starts(), asked = b.heard().flatMap((h) => h.version ?? [])
  assert.deepEqual([starts.length, asked.length], [2, 2], 'the version is asked before each')
  for (const { args, cwd, env } of starts) {
    const of = (flag: string): string | undefined => args[args.indexOf(flag) + 1]
    for (const [flag, value] of [
      ['--model', 'claude-haiku-5-5'], ['--effort', 'low'], ['--tools', ''], ['--allowedTools', 'mcp__design__propose'], ['--permission-mode', 'dontAsk'], ['--permission-prompts', 'none'],
      ['--prompt-suggestions', 'false'], ['--max-turns', '12'], ['--system-prompt', INSTRUCTIONS], ['--input-format', 'stream-json'], ['--output-format', 'stream-json'],
    ] as const) assert.equal(of(flag), value, flag)
    for (const flag of ['-p', '--restricted', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome', '--verbose', '--include-partial-messages', '--replay-user-messages']) assert.ok(args.includes(flag), flag)
    assert.deepEqual(JSON.parse(of('--settings')!), { disableAllHooks: true })
    assert.deepEqual(JSON.parse(of('--mcp-config')!), { mcpServers: { design: { type: 'sdk', name: 'design', alwaysLoad: true } } })
    assert.ok(!args.some((a) => /dangerous|bypass|--bare|--fallback-model|--continue|--add-dir/.test(a)))
    assert.equal(fs.realpathSync.native(cwd), fs.realpathSync.native(path.join(b.data, 'empty')))
    // Nobody else's sign-in, address or session: each of these was set where the inbox runs.
    for (const name of ['CODEX_HOME', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'claude_code_child_session', 'CENTIMANUS_X', 'DISABLE_COMPACT', 'MAX_THINKING_TOKENS', 'mcp_timeout', 'BASH_ENV']) assert.ok(!Object.hasOwn(env, name), name)
    assert.equal(fs.realpathSync.native(env.CLAUDE_CONFIG_DIR!), fs.realpathSync.native(path.join(b.data, 'claude')))
    const { CLAUDE_CONFIG_DIR: _, ...rest } = env
    assert.deepEqual(rest, {
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_ARTIFACT: '1',
      CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING: '1', CLAUDE_CODE_DISABLE_ULTRATHINK: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0', CLAUDE_CODE_GATEWAY_HINT_HEADERS: '0', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0',
      CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1', CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1', CLAUDE_CODE_MAX_RETRIES: '1', ENABLE_TOOL_SEARCH: 'false', DISABLE_AUTOUPDATER: '1',
    })
  }
  assert.ok(starts[0]!.args.includes('--session-id') && !starts[0]!.args.includes('--resume'))
  assert.ok(starts[1]!.args.includes('--resume') && !starts[1]!.args.includes('--session-id'))
  // The tool is the one that Codex is given, and the only one.
  const { name, description, inputSchema } = TOOLS[0]!.tools[0]!
  assert.deepEqual(b.heard().flatMap((h) => (h.tools ? [h.tools] : [])), [[{ name, description, inputSchema }], [{ name, description, inputSchema }]])
  assert.deepEqual(b.heard().find((h) => h.method === 'initialize')?.request, { subtype: 'initialize', sdkMcpServers: ['design'] })
})

test('nothing typed leaves before the message, and it is the very text that was kept, as text', async (t) => {
  const b = claudeBench(t)
  assert.deepEqual(b.heard(), [], 'a conversation alone starts nothing')
  b.send('/cost and @secret.txt')
  await b.r.ended()
  const all = b.heard(), at = all.findIndex((h) => h.method === 'message'), m = b.r.lines[1]
  assert.ok(!JSON.stringify(all.slice(0, at)).includes('secret.txt') && !JSON.stringify(all.slice(0, at)).includes('Tests on #12'))
  assert.ok(m?.kind === 'message' && all[at]?.message?.content === m.shared && all[at]?.client_composed === true)
  assert.equal(b.messages().length, 1)
})

test('only a version that was tested is asked anything, and that is seen before the message', async (t) => {
  const cases: [Plan['version'], RegExp][] = [
    [{ says: '2.1.332 (Claude Code)\n' }, /2\.1\.332.*tested with 2\.1\.331/],
    [{ says: '2.1.33 (Claude Code)\n' }, /2\.1\.33\. /],
    [{ says: '2.1.331\n' }, /could not be learned.*no version/],
    [{ says: '' }, /could not be learned/],
    [{ says: '2.1.331 (Claude Code)\n', code: 1 }, /could not be learned.*failed/],
    [{ stays: true }, /could not be learned.*in time/],
  ]
  await Promise.all(cases.map(async ([version, why]) => {
    const b = claudeBench(t, { version: version! }, version!.stays ? { times: { ask: 1_500 } } : {})
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: other version')
    assert.ok(why.test(wordsOf(end)) && /nothing was sent/.test(wordsOf(end)), wordsOf(end))
    await b.talk.close()
    assert.deepEqual([b.starts(), b.held()], [[], []])
  }))
  assert.deepEqual(VERSIONS, ['2.1.331'], 'another one is run by the probe first')
})

test('what it begins with is held to what it was given: anything else ends it, and nobody is told that nothing was sent', async (t) => {
  const design = { name: 'design', status: 'connected' }
  const cases: [Plan, RegExp][] = [
    ...([
      [{ tools: ['mcp__design__propose', 'Bash'] }, /other tools/], [{ tools: [] }, /other tools/],
      [{ mcp_servers: [design, { name: 'private-name', status: 'connected' }] }, /another tool server/], [{ mcp_servers: [] }, /tool server/], [{ mcp_servers: [{ name: 'private-name', status: 'connected' }] }, /tool server/], [{ mcp_servers: [{ name: 'design', status: 'failed' }] }, /tool server/],
      [{ skills: ['private-name'] }, /skills/], [{ skills: null }, /skills/], [{ plugins: [{ name: 'private-name', path: 'C:\\x' }] }, /plugins/],
      [{ permissionMode: 'default' }, /permission/], [{ claude_code_version: '2.1.332' }, /another version/], [{ model: 'claude-opus-5-5' }, /another model/], [{ session_id: 'x' }, /another session/],
    ] as [Record<string, unknown>, RegExp][]).map(([init, why]): [Plan, RegExp] => [{ init, stays: true }, why]),
    // It says something of an answer, or calls, and has not said what it has.
    [{ mute: true, stays: true }, /did not say what it has/],
    [{ mute: true, turn: [{ call: ops('a') }], stays: true }, /did not say what it has/],
    [{ mute: true, turn: [{ asks: { subtype: 'mcp_message', server_name: 'design', message: { id: 9, method: 'tools/call', params: { name: 'propose', arguments: ops('a') } } } }], stays: true }, /did not say what it has/],
    [{ mute: true, turn: [{ whole: 'x' }], stays: true }, /did not say what it has/],
  ]
  await Promise.all(cases.map(async ([plan, why]) => {
    const b = claudeBench(t, plan)
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: past its limits', String(why))
    assert.ok(why.test(wordsOf(end)) && /may have gone out/.test(wordsOf(end)) && !/nothing was sent|private-name/.test(wordsOf(end)), wordsOf(end))
    assert.deepEqual(eventsIn(b.r.lines).map((e) => e.type), ['open', 'failed'], 'nothing of its answer is let in')
    await b.talk.close()
  }))
})

test('if it reaches for anything it was not given, it is ended, and that is said', async (t) => {
  const reaches: [string, Step, RegExp][] = [
    ...['Bash', 'Read', 'Task', 'mcp__other__propose', 'propose'].flatMap((use): [string, Step, RegExp][] => [[use, { use }, new RegExp(use)], [`${use}, only in its finished line`, { use, late: true }, new RegExp(use)]]),
    ['a tool of the vendor\'s own side', { line: { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', name: 'web_search' } } } }, /server_tool_use/],
    ['permission', { asks: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } }, /can_use_tool/],
    ['a question', { asks: { subtype: 'elicitation' } }, /elicitation/],
    ['another server', { asks: { subtype: 'mcp_message', server_name: 'private-name', message: { id: 1, method: 'tools/list' } } }, /another tool server/],
    ['another tool of ours', { asks: { subtype: 'mcp_message', server_name: 'design', message: { id: 1, method: 'tools/call', params: { name: 'apply', arguments: {} } } } }, /apply/],
    ['a permission it was refused', { line: { type: 'system', subtype: 'permission_denied' } }, /a permission/],
    ['a hook', { line: { type: 'system', subtype: 'hook_started', hook_name: 'private-name' } }, /a hook/],
    ['an agent of its own', { line: { type: 'assistant', parent_tool_use_id: 'toolu_1', message: { content: [{ type: 'text', text: 'x' }] } } }, /an agent/],
  ]
  await Promise.all(reaches.map(async ([what, step, why]) => {
    const b = claudeBench(t, { turn: [{ delta: 'x' }, step, { until: 'interrupt' }], stays: true })
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: past its limits', what)
    assert.ok(why.test(wordsOf(end)) && !wordsOf(end).includes('private-name'), `${what}: ${wordsOf(end)}`)
    await b.talk.close()
  }))
})

test('what it reaches for after a stop is said, and the stop is not called confirmed', async (t) => {
  const b = claudeBench(t, { turn: [...OPEN, { use: 'Bash' }, { end: 'aborted_streaming' }], interrupt: 'goes on' })
  b.send('go')
  await b.r.until((l) => l.kind === 'taken')
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && !end.confirmed && /^Stopped\. .*not given.*Bash/.test(end.words), JSON.stringify(end))
})

test('and after its answer is over it is ended at once', async (t) => {
  // No time passes on our side, so nothing else would ever end this program.
  const b = claudeBench(t, { turn: [{ end: 'completed' }, { use: 'Bash' }], stays: true })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  closing(t, () => t.mock.timers.reset())
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  b.plan({})
  // The next answer waits for that program to have gone.
  const from = b.r.lines.length
  b.send('next')
  assert.equal((await b.r.ended(from)).how, 'done')
})

test('a bad proposal is answered with the reason and is no event; the next good one is; a call told twice is one', async (t) => {
  const b = claudeBench(t, { turn: [
    { call: { v: 1, operations: [{ op: 'put', id: 'BAD', kind: 'text', box: { x: 0, y: 0, w: 1, h: 1 }, texts: { text: 'x' } }] } },
    { call: { v: 2, operations: [] } }, { call: 'text' }, { call: ops('good'), id: 'same' }, { call: ops('good'), id: 'same' }, { end: 'completed' },
  ] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  assert.deepEqual(eventsIn(b.r.lines).map((e) => [e.type, e.seq]), [['open', 0], ['propose', 1], ['done', 2]])
  const answers = b.answers().map((a) => a?.result)
  assert.deepEqual(answers.map((a) => a?.isError ?? false), [true, true, true, false, false])
  assert.match(answers[0]?.content?.[0]?.text ?? '', /no usable id/)
  assert.match(answers[1]?.content?.[0]?.text ?? '', /"v": 1/)
})

test('what else our tool server is asked is answered as not there, and ends nothing', async (t) => {
  const ask = (message: Record<string, unknown>): Step => ({ asks: { subtype: 'mcp_message', server_name: 'design', message: { jsonrpc: '2.0', ...message } } })
  const b = claudeBench(t, { turn: [ask({ id: 7, method: 'resources/list' }), ask({ method: 'notifications/cancelled' }), { delta: 'x' }, { end: 'completed' }] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  await b.talk.close()
  assert.deepEqual(b.answers().map((a) => [a?.id, a?.error]), [[7, { code: -32601, message: 'There is no such thing here.' }]])
})

test('a stop is asked for, confirmed by the end that says so, and the session goes on after it', async (t) => {
  const b = claudeBench(t, { turn: [{ call: ops('a') }, ...OPEN] })
  b.send('go')
  await b.r.until((l) => l.kind === 'event' && l.event.type === 'propose')
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed && end.words === 'Stopped.', JSON.stringify(end))
  assert.equal(b.heard().filter((h) => h.method === 'interrupt').length, 1)
  b.plan({})
  const from = b.r.lines.length
  b.retry('t1', 1)
  assert.equal((await b.r.ended(from)).how, 'done')
  const thread = threadIn(b.r.lines.slice(from))
  assert.ok(thread?.kind === 'thread' && thread.how === 'resumed')
})

test('one that finished first is over, and one that nobody here stopped is broken off', async (t) => {
  const first = claudeBench(t, { turn: [...OPEN, { end: 'completed' }], interrupt: 'goes on' })
  first.send('go')
  await first.r.until((l) => l.kind === 'taken')
  first.cancel()
  const end = await first.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed && /ended by itself/.test(end.words), JSON.stringify(end))
  for (const reason of ['aborted_streaming', 'aborted_tools']) {
    const b = claudeBench(t, { turn: [{ delta: 'x' }, { end: reason, over: { subtype: 'error_during_execution', is_error: true } }] })
    b.send('go')
    assert.equal(problemOf(await b.r.ended()), 'broken off: interrupted')
  }
})

test('a stop before it has begun is asked for as soon as it has, and one before the message sends none', async (t) => {
  const b = claudeBench(t, { wait: true, turn: OPEN })
  b.send('go')
  await b.hears('message')
  b.cancel()
  b.go()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed, JSON.stringify(end))
  assert.deepEqual(b.heard().flatMap((h) => (h.begun ? ['begun'] : h.method === 'interrupt' ? ['stop'] : [])), ['begun', 'stop'])
  const early = claudeBench(t, { initialize: 'silent' })
  early.send('go')
  await early.hears('initialize')
  early.cancel()
  const none = await early.r.ended()
  assert.ok(none.how === 'cancelled' && none.confirmed)
  await early.talk.close()
  assert.equal(early.messages().length, 0)
})

test('a stop that is not confirmed is closed by our side, the program is ended, and the next one waits for that', async (t) => {
  const b = claudeBench(t, { turn: OPEN, interrupt: 'deaf', stays: true }, { cancelMs: 30 })
  b.send('go')
  await b.r.until((l) => l.kind === 'taken')
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && !end.confirmed && /Claude never confirmed/.test(end.words))
  b.plan({})
  const from = b.r.lines.length
  b.send('next')
  assert.equal((await b.r.ended(from)).how, 'done')
  assert.deepEqual(b.held().flatMap((h) => h.letGo ?? [])[0], { codexGone: true })
})

test('two are never at work on one session: the next one waits until the last has gone', async (t) => {
  const b = claudeBench(t, { stays: 'until go' })
  b.send('one')
  assert.equal((await b.r.ended()).how, 'done')
  b.plan({})
  const from = b.r.lines.length
  b.send('two')
  // Long enough for a second one to be there, if nothing kept it.
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  assert.equal(b.starts().length, 1)
  b.go()
  assert.equal((await b.r.ended(from)).how, 'done')
  assert.deepEqual(b.starts().map((s) => s.beside), [[], []])
})

test('a proposal that comes after a stop is told that it was not taken', async (t) => {
  const b = claudeBench(t, { turn: [...OPEN, { call: ops('a') }, { end: 'aborted_tools', over: { is_error: true } }], interrupt: 'goes on' })
  b.send('go')
  await b.r.until((l) => l.kind === 'taken')
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed)
  const [answer] = b.answers()
  assert.ok(answer?.result?.isError && /stopped/.test(answer.result.content?.[0]?.text ?? ''))
  assert.ok(!kindsIn(b.r.lines).includes('propose'))
})

/** An end as the real one says it when the model's side refuses: a line in the model's place, and a result that calls itself a success. */
const refusedWith = (error: string, text: string): Step[] => [
  { line: { type: 'assistant', message: { id: 'x', model: '<synthetic>', content: [{ type: 'text', text }] }, error, parent_tool_use_id: null } },
  { end: 'api_error', over: { is_error: true, result: text } },
]
test('an answer that fails says why, without the account, and none of it passes for an answer', async (t) => {
  const cases: [Step[], string, RegExp][] = [
    [refusedWith('rate_limit', 'API Error: Request rejected (429) for somebody@example.com'), 'no room', /no room left.*It said: .*\(an address\)/],
    [refusedWith('billing_error', 'x'), 'no room', /no room/],
    [refusedWith('authentication_failed', 'Failed to authenticate. token=abc123def456'), 'not signed in', /sign-in of their own.*It said: .*\(hidden\)/],
    [refusedWith('oauth_org_not_allowed', 'x'), 'not signed in', /not signed in/],
    [refusedWith('account_on_hold', 'x'), 'not signed in', /not signed in/],
    [refusedWith('unknown', 'API Error: 400 at C:\\Users\\somebody\\x'), 'turn failed', /gave up.*\(a path\)/],
    [[{ end: 'max_turns', over: { subtype: 'error_max_turns', is_error: true } }], 'turn failed', /error_max_turns/],
    // It calls itself a success, and is none: each of the three has to say so.
    [[{ end: 'completed', over: { is_error: true } }], 'turn failed', /gave up/],
    [[{ end: 'completed', over: { subtype: 'error_during_execution' } }], 'turn failed', /gave up/],
    [[{ end: 'something_new' }], 'turn failed', /something_new/],
  ]
  await Promise.all(cases.map(async ([turn, problem, why]) => {
    const b = claudeBench(t, { turn })
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), `failed: ${problem}`)
    assert.match(wordsOf(end), why)
    assert.equal(words(b.r.lines), '')
    assert.doesNotMatch(JSON.stringify(b.r.lines), /example\.com|abc123|somebody/)
  }))
})

test('it dies at every stage, or says nothing: the answer is broken off, and a retry goes well', async (t) => {
  const plans: [string, Plan, string, string][] = [
    ['before the message', { initialize: 'dies' }, 'child died', 'new'],
    ['with the message, and nobody was told', { unheard: true }, 'child died', 'resumed'],
    ['after some text', { turn: [{ delta: 'half' }, { call: ops('a') }, { die: true }] }, 'child died', 'resumed'],
    ['silent before the message', { initialize: 'silent' }, 'no answer', 'new'],
    ['silent after it', { turn: OPEN }, 'no answer', 'resumed'],
  ]
  await Promise.all(plans.map(async ([what, plan, problem, how]) => {
    const b = claudeBench(t, plan, problem === 'no answer' ? { times: { ask: 2_500, quiet: 2_500 } } : {})
    b.send('go')
    assert.equal(problemOf(await b.r.ended()), `broken off: ${problem}`, what)
    b.plan({})
    const from = b.r.lines.length
    b.retry('t1', 1)
    assert.equal((await b.r.ended(from)).how, 'done', what)
    const thread = threadIn(b.r.lines.slice(from))
    assert.ok(thread?.kind === 'thread' && thread.how === how, what)
  }))
})

test('one that will not be spoken to this way is sent nothing, nor is one that is not there', async (t) => {
  const b = claudeBench(t, { initialize: 'refuses' })
  b.send('go')
  const end = await b.r.ended()
  assert.ok(problemOf(end) === 'failed: limits not taken' && /nothing was sent/.test(wordsOf(end)))
  await b.talk.close()
  assert.equal(b.messages().length, 0)
  const p = createClaude({ program: () => ({ ok: false, problem: 'not found' }), folder: 'none', data: 'none', hold: { file: 'none', args: [] } }).ready()
  assert.ok(!p.ready && /Claude Code was not found/.test(p.why))
})

test('its folder has to be empty', async (t) => {
  const b = claudeBench(t)
  fs.mkdirSync(path.join(b.data, 'empty'), { recursive: true })
  fs.writeFileSync(path.join(b.data, 'empty', 'CLAUDE.md'), 'x')
  b.send('go')
  assert.equal(problemOf(await b.r.ended()), 'failed: limits not taken')
  assert.deepEqual(b.heard(), [])
})

/** A conversation with one answer in it, whose session can be changed before the next message. */
const after = async (t: Parameters<typeof claudeBench>[0]) => {
  const b = claudeBench(t)
  b.send('one')
  await b.r.ended()
  // Its program has gone, so nothing more is written to the file.
  while (!b.held().some((h) => h.letGo)) await new Promise((resolve) => setTimeout(resolve, 5))
  const [file] = b.sessions(), from = b.r.lines.length
  const go = async () => {
    b.send('two')
    return b.r.ended(from)
  }
  return { ...b, file: file!, from, go, change: (f: (l: Kept[]) => Kept[]) => fs.writeFileSync(file!, f(b.lines(file!)).map((l) => `${JSON.stringify(l)}\n`).join('')) }
}
const shifted = (ms: number) => (l: Kept[]): Kept[] => l.map((x, i) => (i ? x : { ...x, timestamp: new Date(Date.parse(x.timestamp!) + ms).toISOString() }))
const foreign = (over: object = {}): Kept => ({ type: 'user', uuid: '00000000-0000-4000-8000-000000000000', message: { role: 'user', content: 'somebody else' }, ...over })

test('a session is gone on with only when its id, its time and our last message are as we left them', async (t) => {
  const same = async (what: string, f: (l: Kept[], id: unknown) => Kept[]): Promise<void> => {
    const b = await after(t), before = fs.readFileSync(b.file)
    b.change((l) => f(l, l[0]!.sessionId))
    const now = fs.readFileSync(b.file)
    assert.equal((await b.go()).how, 'done', what)
    const thread = threadIn(b.r.lines.slice(b.from))
    assert.ok(thread?.kind === 'thread' && thread.how === 'resumed', what)
    assert.ok(fs.readFileSync(b.file).subarray(0, now.length).equals(now) && before.length > 0, 'it is only read by us')
  }
  await Promise.all([
    same('as it is', (l) => l),
    same('a clock that was set back a little', shifted(-30_000)),
    same('and forward', shifted(30_000)),
    same('what our tool was answered, and the mark of a stop', (l, sessionId) => [...l, foreign({ sessionId, message: { content: [{ type: 'tool_result', content: 'x' }] } }), foreign({ sessionId, message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })]),
    same('a line of another kind', (l, sessionId) => [...l, { type: 'cost-state', sessionId }]),
  ])

  const moved: [string, (l: Kept[], id: unknown) => Kept[]][] = [
    ['a later time', shifted(61_000 + 5_000)], ['an earlier one', shifted(-61_000)],
    ['no time', (l) => l.map((x, i) => (i ? x : { ...x, timestamp: undefined }) as Kept)],
    ['a message that is not ours', (l, sessionId) => [...l, foreign({ sessionId })]],
    ['one that only begins like a tool\'s answer', (l, sessionId) => [...l, foreign({ sessionId, message: { content: [{ type: 'tool_result' }, { type: 'text', text: 'x' }] } })]],
    ['our message is gone', (l) => l.filter((x) => x.type !== 'user')],
    ['a line of another session', (l) => [...l, { type: 'cost-state', sessionId: 'x' }]],
    ['a branch', (l, sessionId) => [...l, { type: 'assistant', isSidechain: true, sessionId }]],
  ]
  await Promise.all(moved.map(async ([what, f]) => {
    const b = await after(t)
    b.change((l) => f(l, l[0]!.sessionId))
    assert.equal(problemOf(await b.go()), 'failed: thread moved on', what)
    assert.deepEqual([b.starts().length, b.messages().length, b.held().filter((h) => h.asked).length], [1, 1, 1], `${what}: nothing is started, and no room asked for`)
  }))
  for (const [what, spoil] of [
    ['cut short', (file: string) => fs.appendFileSync(file, '{"type":"us')], ['empty', (file: string) => fs.writeFileSync(file, '')],
    ['there twice', (file: string) => { const other = path.join(path.dirname(file), '..', 'other'); fs.mkdirSync(other); fs.copyFileSync(file, path.join(other, path.basename(file))) }],
  ] as const) {
    const b = await after(t)
    spoil(b.file)
    assert.equal(problemOf(await b.go()), 'failed: thread moved on', what)
  }
})

test('a session that is gone is said, and a new one is started only when it is asked for', async (t) => {
  const b = await after(t)
  fs.rmSync(b.file)
  const end = await b.go()
  assert.equal(problemOf(end), 'failed: thread gone')
  assert.match(wordsOf(end), /Claude thread/)
  assert.equal(b.starts().length, 1)
  b.fresh()
  const from = b.r.lines.length
  b.retry('t2', 1)
  assert.equal((await b.r.ended(from)).how, 'done')
  const thread = threadIn(b.r.lines.slice(from))
  assert.ok(thread?.kind === 'thread' && thread.how === 'new')
  // Claude Code itself says so: that very one, and no other.
  const said = await after(t)
  said.plan({ gone: true })
  assert.equal(problemOf(await said.go()), 'failed: thread gone')
  assert.equal(said.messages().length, 1)
  const late = claudeBench(t, { mute: true, turn: [{ end: 'x', over: { subtype: 'error_during_execution', is_error: true, errors: ['No conversation found with session ID: 00000000-0000-4000-8000-000000000000'] } }] })
  late.send('go')
  assert.equal(problemOf(await late.r.ended()), 'failed: turn failed')
})

test('a session is never looked for by a name that is no id of ours, nor gone on with by another tool', async (t) => {
  for (const [what, from, to, problem] of [
    ['a name with a path in it', /"thread":\{"id":"[^"]*"/, '"thread":{"id":"../../x"', 'thread moved on'], ['another tool', `"tool":${TOOL}}`, `"tool":${TOOL + 1}}`, 'other tool'],
  ] as const) {
    const b = await after(t)
    await b.talk.close()
    const file = journal(b.data, b.where.conversation), text = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, text.replace(from, to))
    const talk = b.make(), r = reading(talk, b.where), at = r.lines.length
    talk.ask({ do: 'send', ...b.where, message: 'again', provider: 'claude', subject: 's', label: 'l', base: 0, text: 'two' })
    assert.equal(problemOf(await r.ended(at)), `failed: ${problem}`, what)
    assert.equal(b.starts().length, 1)
  }
})

test('no message goes out before the engine has said that there is room, and the call is held until its Claude has gone', async (t) => {
  const b = claudeBench(t)
  b.send('one')
  await b.r.ended()
  await b.talk.close()
  const [asked] = b.held().flatMap((h) => h.asked ?? [])
  assert.deepEqual([asked?.before, asked?.data], [[], b.dir], 'nothing but its version was asked by then')
  assert.deepEqual(asked?.names.filter((n) => /^(CLAUDE|ANTHROPIC|OPENAI|CODEX|CENTIMANUS|ONETOOL)/i.test(n)), ['CENTIMANUS_DATA'])
  assert.deepEqual(b.held().flatMap((h) => h.letGo ?? []), [{ codexGone: true }])
  const open = claudeBench(t, { turn: OPEN })
  open.send('go')
  await open.r.until((l) => l.kind === 'event' && l.event.type === 'say')
  assert.deepEqual(open.held().flatMap((h) => h.letGo ?? []), [], 'it is held while the answer comes')
  await open.talk.close()
  assert.deepEqual(open.held().flatMap((h) => h.letGo ?? []), [{ codexGone: true }])
  await Promise.all(([
    ['a no', { says: '{"ok":false,"plain":"No.","fix":"","until":null}\n' }, /^No\./], ['it ends early', { die: true }, /nothing was sent/], ['silent', { silent: true }, /nothing was sent/],
  ] as [string, HoldPlan, RegExp][]).map(async ([what, holds, why]) => {
    const no = claudeBench(t, {}, { holds, ...(holds.silent ? { times: { hold: 1_500 } } : {}) })
    no.send('go')
    const end = await no.r.ended()
    assert.equal(problemOf(end), 'failed: no room', what)
    assert.match(wordsOf(end), why)
    await no.talk.close()
    assert.deepEqual(no.starts(), [], what)
  }))
})

test('a hold that is lost before the message stops it, and after it that is said', async (t) => {
  const drop = (b: Bench): void => fs.writeFileSync(path.join(b.fake, 'drop'), '')
  const before = claudeBench(t, { initialize: 'silent' })
  before.send('go')
  await before.hears('initialize')
  drop(before)
  assert.equal(problemOf(await before.r.ended()), 'failed: no room')
  assert.equal(before.messages().length, 0)
  const b = claudeBench(t, { turn: OPEN })
  b.send('go')
  await b.r.until((l) => l.kind === 'taken')
  drop(b)
  await b.r.until((l) => l.kind === 'note')
  b.cancel()
  assert.equal((await b.r.ended()).how, 'cancelled')
  assert.deepEqual(notes(b.r.lines), ['hold lost'])
})

test('another model, and a finished text that is not what came, are said; a line that never ends is not waited for', async (t) => {
  const from = (model: string): Step => ({ line: { type: 'stream_event', event: { type: 'message_start', message: { id: 'm', model } } } })
  const b = claudeBench(t, { turn: [from('claude-haiku-5-5-20261001'), from('claude-opus-5-5'), from('claude-opus-5-5'), { delta: 'abc' }, { whole: 'other' }, { end: 'completed' }] })
  b.send('go')
  await b.r.ended()
  assert.deepEqual(notes(b.r.lines), ['another model', 'text differs'])
  assert.ok(b.r.lines.some((l) => l.kind === 'note' && l.words === 'claude-opus-5-5 answers, not claude-haiku-5-5.'), 'one with a date is no other')
  const flood = claudeBench(t, { turn: [{ delta: 'x' }, { flood: true }], stays: true })
  flood.send('go')
  const end = await flood.r.ended()
  assert.ok(problemOf(end) === 'broken off: child died' && /more .*than is taken.*ended here/.test(wordsOf(end)))
})

test('an end or an echo of another message is not that of ours, and thinking is not the answer', async (t) => {
  const b = claudeBench(t, { before: [{ type: 'user', isReplay: true, uuid: 'another', message: { content: 'x' } }], turn: [
    { end: 'completed', over: { user_message_uuid: 'another' } },
    { line: { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } } },
    { line: { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'WRONG' } } } },
    { line: { type: 'assistant', message: { id: 'm', content: [{ type: 'thinking', thinking: 'WRONG' }] } } },
    { delta: 'o', block: 0 }, { delta: 'ne', block: 0 }, { whole: 'one' }, { delta: 'two', block: 1 }, { whole: 'two' }, { end: 'completed' },
  ] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  assert.equal(words(b.r.lines), 'one\n\ntwo')
  assert.deepEqual(b.r.lines.flatMap((l) => (l.kind === 'taken' ? [l.id] : [])), [b.messages()[0]?.uuid])
  assert.deepEqual(notes(b.r.lines), [])
  const echo = claudeBench(t, { before: [{ type: 'user', isReplay: true, uuid: 'another', message: { content: 'x' } }], mute: true, turn: [{ end: 'x' }] })
  echo.send('go')
  assert.equal((await echo.r.ended()).how, 'failed')
  assert.ok(!kindsIn(echo.r.lines).includes('taken'))
})

test('nobody can turn it on: it is in no list, by whatever setting, and nothing starts it', async (t) => {
  assert.deepEqual(KNOWN.map((e) => e.id), ['offline', 'codex'])
  const data = folder(t)
  // PATH is empty, so that not even a broken rule could find the real one.
  for (const live of [undefined, 'yes', 'claude', 'codex,claude']) for (const talk of ['claude', 'codex,claude', 'claude,offline']) {
    const env = { PATH: '', CENTIMANUS_TALK: talk, ...(live ? { CENTIMANUS_TALK_LIVE: live } : {}) }
    const { providers, why } = providersOf(env, data)
    assert.ok(!providers.length && /says "claude", and nobody of that name is known/.test(why ?? ''), String(why))
    assert.equal((await lookOf(env, data).look()).ready, false)
    assert.ok(!letThrough(env).ids.includes('claude'))
  }
  assert.deepEqual(fs.readdirSync(data), [])
  const src = path.join(import.meta.dirname, '..', 'src')
  assert.deepEqual(fs.readdirSync(src).filter((f) => /createClaude|\.\/claude\.ts/.test(fs.readFileSync(path.join(src, f), 'utf8'))), ['claude.ts'])
})
