// The Claude adapter against a stand-in for Claude Code (`fake-claude.ts`), written from what version 2.1.331
// said to a made-up model. No Claude Code is started here. The real one is run against a made-up model by
// `scripts/probes/talk-real-claude.mjs`, on purpose and not here.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { CLAUDE_EFFORT, CLAUDE_MODEL, claudeEnv, createClaude, uuidOf, VERSIONS } from '../src/claude.ts'
import { INSTRUCTIONS, TOOL, TOOLS } from '../src/design.ts'
import type { Line } from '../src/lines.ts'
import { KNOWN, letThrough, lookOf, providersOf } from '../src/settings.ts'
import { notes, ops, problemOf, words } from './bench.ts'
import type { HoldPlan } from './bench.ts'
import { CLAUDE_HOLD } from '../src/hold.ts'
import { claudeBench, FAKE, FOREIGN } from './claude-bench.ts'
import type { Kept } from './claude-bench.ts'
import type { Plan, Step } from './fake-claude.ts'
import { closing, eventsIn, folder, journal, kindsIn, reading } from './helpers.ts'
import { wait, within } from './wait.ts'

type Bench = ReturnType<typeof claudeBench>
const threadIn = (lines: Line[]) => lines.find((l) => l.kind === 'thread')
const wordsOf = (e: Line): string => (e.kind === 'ended' && e.how !== 'done' ? e.words : '')
/** For each of these, eight at a time: many more programs ended at once keep each other waiting. */
const each = async <T>(all: T[], of: (one: T) => Promise<void>): Promise<void> => {
  for (let at = 0; at < all.length; at += 8) await Promise.all(all.slice(at, at + 8).map(of))
}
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
  for (const { args, cwd, env, names } of starts) {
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
    for (const name of ['CODEX_HOME', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'claude_code_child_session', 'CENTIMANUS_X', 'MAX_THINKING_TOKENS', 'mcp_timeout', 'BASH_ENV', ...Object.keys(FOREIGN)]) assert.ok(!names.includes(name), name)
    assert.equal(fs.realpathSync.native(env.CLAUDE_CONFIG_DIR!), fs.realpathSync.native(path.join(b.data, 'claude')))
    const { CLAUDE_CONFIG_DIR: _, ...rest } = env
    assert.deepEqual(rest, {
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_ARTIFACT: '1',
      CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING: '1', CLAUDE_CODE_DISABLE_ULTRATHINK: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0', CLAUDE_CODE_GATEWAY_HINT_HEADERS: '0', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0',
      CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1', CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1', CLAUDE_CODE_MAX_RETRIES: '1', ENABLE_TOOL_SEARCH: 'false', DISABLE_AUTOUPDATER: '1',
      DISABLE_COMPACT: '1', DISABLE_AUTO_COMPACT: '1',
    })
  }
  assert.ok(starts[0]!.args.includes('--session-id') && !starts[0]!.args.includes('--resume'))
  assert.ok(starts[1]!.args.includes('--resume') && !starts[1]!.args.includes('--session-id'))
  // The tool is the one that Codex is given, and the only one.
  const { name, description, inputSchema } = TOOLS[0]!.tools[0]!
  assert.deepEqual(b.heard().flatMap((h) => (h.tools ? [h.tools] : [])), [[{ name, description, inputSchema }], [{ name, description, inputSchema }]])
  assert.deepEqual(b.heard().find((h) => h.method === 'initialize')?.request, { subtype: 'initialize', sdkMcpServers: ['design'] })
})

test('of the variables here only those of a list go along: what a program needs to start, and the way out', () => {
  const along = {
    Path: 'p', PATHEXT: 'x', SystemRoot: 'x', windir: 'x', SystemDrive: 'x', ComSpec: 'x', NUMBER_OF_PROCESSORS: '1', PROCESSOR_ARCHITECTURE: 'x', USERPROFILE: 'x', HOMEDRIVE: 'x', HOMEPATH: 'x', USERNAME: 'x', APPDATA: 'x', LOCALAPPDATA: 'x', ProgramData: 'x', ProgramFiles: 'x', 'ProgramFiles(x86)': 'x', ProgramW6432: 'x', TEMP: 'x', TMP: 'x',
    HOME: 'x', USER: 'x', LOGNAME: 'x', SHELL: 'x', TMPDIR: 'x', LANG: 'x', LC_ALL: 'x', TZ: 'x', HTTP_PROXY: 'x', https_proxy: 'x', ALL_PROXY: 'x', no_proxy: 'x', NODE_EXTRA_CA_CERTS: 'x', SSL_CERT_FILE: 'x', SSL_CERT_DIR: 'x',
  }
  const ours = claudeEnv({}, 'home')
  assert.deepEqual(claudeEnv({ ...FOREIGN, CLAUDE_CONFIG_DIR: 'x', ANTHROPIC_PROFILE: 'x', DISABLE_COMPACT: '0', disable_compact: '0', MY_PATH: 'x', PATH_X: 'x', ...along }, 'home'), { ...along, ...ours })
  assert.ok(ours.CLAUDE_CONFIG_DIR === 'home' && ours.DISABLE_COMPACT === '1')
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
    const b = claudeBench(t, { version: version! }, version!.stays ? { times: { version: 1_500 } } : {})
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
      [{ plugins: [{ name: 'private-name', path: 'builtin' }] }, /plugins/], [{ plugins: [{ name: 'cc-plugin-privacy', path: 'C:\\x' }] }, /plugins/], [{ plugins: null }, /plugins/], [{ plugins: { a: 1 } }, /plugins/],
      [{ served_by_anthropic: false }, /not served by Anthropic/], [{ served_by_anthropic: null }, /not served by Anthropic/],
      [{ permissionMode: 'default' }, /permission/], [{ claude_code_version: '2.1.332' }, /another version/], [{ model: 'claude-opus-5-5' }, /another model/], [{ session_id: 'x' }, /another session/],
    ] as [Record<string, unknown>, RegExp][]).map(([init, why]): [Plan, RegExp] => [{ init, stays: true }, why]),
    // It says something of an answer, or calls, and has not said what it has.
    [{ mute: true, stays: true }, /did not say what it has/],
    [{ mute: true, turn: [{ call: ops('a') }], stays: true }, /did not say what it has/],
    [{ mute: true, turn: [{ asks: { subtype: 'mcp_message', server_name: 'design', message: { id: 9, method: 'tools/call', params: { name: 'propose', arguments: ops('a') } } } }], stays: true }, /did not say what it has/],
    [{ mute: true, turn: [{ whole: 'x' }], stays: true }, /did not say what it has/],
    // It was over before it said anything of itself: what it had then is not known.
    [{ mute: true, turn: [{ end: 'completed' }], stays: true }, /did not say what it has/],
  ]
  await each(cases, async ([plan, why]) => {
    const b = claudeBench(t, plan)
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: past its limits', String(why))
    assert.ok(why.test(wordsOf(end)) && /may have gone out/.test(wordsOf(end)) && !/nothing was sent|private-name/.test(wordsOf(end)), wordsOf(end))
    assert.deepEqual(eventsIn(b.r.lines).map((e) => e.type), ['open', 'failed'], 'nothing of its answer is let in')
    await b.talk.close()
  })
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
    ['a permission it was refused, said at the end', { end: 'completed', over: { permission_denials: [{ tool_name: 'Bash', tool_use_id: 'x', tool_input: {} }] } }, /a permission/],
    ['a tool at work', { line: { type: 'tool_progress', tool_name: 'Bash', tool_use_id: 'x', parent_tool_use_id: null } }, /Bash/],
    ['a tool at work that has no name', { line: { type: 'tool_progress', tool_use_id: 'x', parent_tool_use_id: null } }, /not named/],
    ['a task', { line: { type: 'system', subtype: 'task_started', task_id: 'x' } }, /a task/],
    ['a task, by another word', { line: { type: 'task_whatever' } }, /a task/],
    ['tasks in a list', { line: { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'x' }] } }, /a task/],
    ['what a tool that is not ours gave back', { line: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bash', content: 'secret' }] } } }, /answer of a tool/],
    ['a tool in a line of a kind nobody knows', { line: { type: 'assistant_v2', message: { content: [{ type: 'tool_use', name: 'Bash' }] } } }, /Bash/],
    ['a tool in a line of no kind', { line: { deep: { er: [[{ type: 'tool_use', name: 'Bash' }]] } } }, /Bash/],
    ['the name of a tool in a line of a kind nobody knows', { line: { type: 'brand_new', what: { tool_name: 'Bash' } } }, /Bash/],
    ['our tool\'s short name where the whole one belongs', { line: { type: 'brand_new', tool_name: 'propose' } }, /propose/],
    ['a tool of the vendor\'s own side, in any line', { line: { type: 'brand_new', x: { type: 'server_tool_use', name: 'web_search' } } }, /server_tool_use/],
    ['a call that was put off', { end: 'tool_deferred', over: { deferred_tool_use: { id: 'x', name: 'Bash', input: {} } } }, /Bash/],
    ['an answer that is no list', { line: { type: 'assistant', message: { content: { type: 'text', text: 'x' } } } }, /form/],
    ['a tool as a message begins', { line: { type: 'stream_event', event: { type: 'message_start', message: { id: 'm', model: 'claude-haiku-5-5', content: [{ type: 'tool_use', name: 'Bash' }] } } } }, /Bash/],
    ['a block nobody knows, as it begins', { line: { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'brand_new' } } } }, /brand_new/],
    ['a block nobody knows, as a message begins', { line: { type: 'stream_event', event: { type: 'message_start', message: { id: 'm', content: [{ type: 'brand_new' }] } } } }, /brand_new/],
    ['an agent of its own', { line: { type: 'assistant', parent_tool_use_id: 'toolu_1', message: { content: [{ type: 'text', text: 'x' }] } } }, /an agent/],
  ]
  await each(reaches, async ([what, step, why]) => {
    const b = claudeBench(t, { turn: [{ delta: 'x' }, step, { until: 'interrupt' }], stays: true })
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), 'failed: past its limits', what)
    assert.ok(why.test(wordsOf(end)) && !wordsOf(end).includes('private-name'), `${what}: ${wordsOf(end)}`)
    await b.talk.close()
  })
})

test('a line of a kind that is not known, with nothing of a tool in it, is passed over and said once; the known ones are not', async (t) => {
  const kinds = async (lines: Record<string, unknown>[]) => {
    const b = claudeBench(t, { turn: [{ delta: 'x' }, { call: { ...ops('a') as object } }, ...lines.map((line) => ({ line })), { end: 'completed' }] })
    b.send('go')
    assert.equal((await b.r.ended()).how, 'done')
    return b.r.lines.flatMap((l) => (l.kind === 'note' ? [l.words] : []))
  }
  const [first, ...more] = await kinds([{ type: 'brand_new', a: 'C:\\Users\\somebody\\x' }, { type: 'system', subtype: 'brand_new' }, { x: 1 }])
  assert.ok(/kind that is not known.*brand_new/.test(first ?? '') && !more.length && !/somebody/.test(first!), String(first))
  assert.match((await kinds([{ type: 'system', subtype: 'other_new' }]))[0] ?? '', /system other_new/)
  assert.match((await kinds([{ x: 1 }]))[0] ?? '', /not named/)
  assert.deepEqual(await kinds([
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }, { type: 'tool_progress', tool_name: 'mcp__design__propose', parent_tool_use_id: null }, { type: 'system', subtype: 'thinking_tokens' }, { type: 'system', subtype: 'background_tasks_changed', tasks: [] },
    { type: 'system', subtype: 'status', status: null }, { type: 'system', subtype: 'ui_invalidate' }, { type: 'system', subtype: 'api_retry' }, { type: 'tool_use_summary' }, { type: 'command_lifecycle' },
  ]), [])
})

test('what the model writes into a proposal is no tool of anybody', async (t) => {
  const b = claudeBench(t, { turn: [{ call: { v: 1, operations: [], tool_name: 'Bash', x: { type: 'tool_use', name: 'Bash' } } }, { call: ops('a') }, { end: 'completed' }] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  assert.deepEqual(b.answers().map((a) => a?.result?.isError ?? false), [true, false])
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
  // The next answer waits for that program to have gone. And a session in which it reached for something is not gone on with.
  const from = b.r.lines.length
  b.send('next')
  assert.equal(problemOf(await b.r.ended(from)), 'failed: thread moved on')
  b.fresh()
  const then = b.r.lines.length
  b.retry('t2', 1)
  assert.equal((await b.r.ended(then)).how, 'done')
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
  const next = await b.r.ended(from)
  assert.equal(problemOf(next), 'done', wordsOf(next))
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
    ['silent after it', { turn: OPEN }, 'no answer', 'resumed'],
  ]
  await Promise.all(plans.map(async ([what, plan, problem, how]) => {
    // This time runs from the message on, when the program is there.
    const b = claudeBench(t, plan, problem === 'no answer' ? { times: { quiet: 2_500 } } : {})
    b.send('go')
    const end = await b.r.ended()
    assert.equal(problemOf(end), `broken off: ${problem}`, `${what}: ${wordsOf(end)}`)
    b.plan({})
    const from = b.r.lines.length
    b.retry('t1', 1)
    assert.equal((await b.r.ended(from)).how, 'done', what)
    const thread = threadIn(b.r.lines.slice(from))
    assert.ok(thread?.kind === 'thread' && thread.how === how, what)
  }))
})

test('it says nothing before the message: the answer is broken off, and a retry begins anew', async (t) => {
  // The time is in the test's own hand, so none is over because this machine took long to start a program.
  const b = claudeBench(t, { initialize: 'silent' })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  closing(t, () => t.mock.timers.reset())
  b.send('go')
  await b.hears('initialize')
  t.mock.timers.tick(20_000)
  assert.equal(problemOf(await b.r.ended()), 'broken off: no answer')
  b.plan({})
  const from = b.r.lines.length
  b.retry('t1', 1)
  assert.equal((await b.r.ended(from)).how, 'done')
  const thread = threadIn(b.r.lines.slice(from))
  assert.ok(thread?.kind === 'thread' && thread.how === 'new')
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
  await wait('the engine is let go', () => b.held().some((h) => h.letGo), { heard: b.held })
  const [file] = b.sessions(), from = b.r.lines.length
  const go = async () => {
    b.send('two')
    return b.r.ended(from)
  }
  return { ...b, file: file!, from, go, change: (f: (l: Kept[]) => Kept[]) => fs.writeFileSync(file!, f(b.lines(file!)).map((l) => `${JSON.stringify(l)}\n`).join('')) }
}
const shifted = (ms: number) => (l: Kept[]): Kept[] => l.map((x, i) => (i ? x : { ...x, timestamp: new Date(Date.parse(x.timestamp!) + ms).toISOString() }))
/** With these lines after it, each hanging on the last one that has an id, as Claude Code writes them. */
const hung = (l: Kept[], ...more: object[]): Kept[] => more.reduce<Kept[]>((all, x) => [...all, {
  type: 'user', parentUuid: all.findLast((y) => y.uuid)?.uuid, isSidechain: false, uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: l[0]!.sessionId, ...x,
}], l)
const typed = (content: unknown, more: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...more })
const answered = (content: unknown, more: object = {}) => ({ type: 'assistant', message: { role: 'assistant', content }, ...more })
const calls = (id: string, name = 'mcp__design__propose') => answered([{ type: 'tool_use', id, name, input: {} }])
const gave = (tool_use_id: string, more: object = {}) => typed([{ type: 'tool_result', tool_use_id, content: 'x' }], more)
const MARK = '[Request interrupted by user]'
const ours = (l: Kept[]): Kept => l.find((x) => x.type === 'user')!
const [ID, NOWHERE] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000009']

test('a session is gone on with only when its id, its time and our last message are as we left them', async (t) => {
  const same = async (what: string, f: (l: Kept[]) => Kept[]): Promise<void> => {
    const b = await after(t), before = fs.readFileSync(b.file)
    b.change(f)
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
    same('what our tool was answered, and the marks of a stop', (l) => hung(l, calls('a'), gave('a'), typed([{ type: 'text', text: MARK }]), typed([{ type: 'text', text: '[Request interrupted by user for tool use]' }]))),
    same('two calls at once, the first answered last', (l) => {
      const two = hung(l, calls('a', undefined), calls('b')), [a, b] = two.slice(-2).map((x) => x.uuid)
      return hung(two, gave('b', { parentUuid: b }), gave('a', { parentUuid: a }))
    }),
    same('lines of another kind that hold no message', (l) => [...hung(l, { type: 'brand_new', message: undefined }), { type: 'cost-state', sessionId: l[0]!.sessionId }]),
    // Neither can be told from what Claude Code writes itself, and the README says so.
    same('an answer of somebody else in the right place', (l) => hung(l, answered([{ type: 'text', text: 'foreign' }]))),
    same('other words under our id', (l) => l.map((x) => (x === ours(l) ? { ...x, message: { role: 'user', content: 'other words' } } : x))),
  ])
})

test('a session with anything in it that Claude Code did not write so is not gone on with, and nothing is started or asked for', async (t) => {
  const moved: [string, (l: Kept[]) => Kept[]][] = [
    // The session's own time is up to a minute after the one we keep, and on a slow machine it is seconds: so a minute more, both ways.
    ['a later time', shifted(61_000 + 60_000)], ['an earlier one', shifted(-61_000 - 60_000)],
    ['no time', (l) => l.map((x, i) => (i ? x : { ...x, timestamp: undefined }) as Kept)],
    ['a message that is not ours', (l) => hung(l, typed('somebody else'))],
    ['one that only begins like a tool\'s answer', (l) => hung(l, calls('a'), typed([{ type: 'tool_result', tool_use_id: 'a' }, { type: 'text', text: 'x' }]))],
    ['one that only begins like the mark of a stop', (l) => hung(l, typed([{ type: 'text', text: `${MARK} and more` }]))],
    ['our message is gone', (l) => l.filter((x) => x.type !== 'user')],
    ['a line of another session', (l) => [...l, { type: 'cost-state', sessionId: 'x' }]],
    ['a side chain', (l) => hung(l, { ...answered([]), isSidechain: true })],
    ['a message in a line of a kind nobody knows', (l) => hung(l, { type: 'human', message: { role: 'user', content: 'x' } })],
    ['the same with no place in it', (l) => [...l, { type: 'human', sessionId: l[0]!.sessionId, message: { role: 'user', content: 'x' } }]],
    ['a copy of a request that has a place in it', (l) => hung(l, { type: 'api-request-blob', message: { role: 'user', content: 'x' } })],
    ['a line of the person\'s with no message', (l) => hung(l, { message: undefined })],
    ['an answer with no message', (l) => hung(l, { type: 'assistant', message: undefined })],
    ['an answer with no id', (l) => hung(l, answered([], { uuid: undefined }))],
    ['the words of another part than its line says', (l) => hung(l, { type: 'assistant', message: { role: 'user', content: [{ type: 'text', text: 'x' }] } })],
    ['an answer that is no list', (l) => hung(l, answered({ type: 'text', text: 'x' }))],
    ['an answer that hangs on nothing', (l) => [...l, { ...hung(l, answered([])).at(-1)!, parentUuid: undefined }]],
    ['an answer that hangs on what is not there', (l) => hung(l, answered([], { parentUuid: NOWHERE }))],
    ['ours hangs on what is not there, and another line begins', (l) => [...l.map((x) => (x === ours(l) ? { ...x, parentUuid: NOWHERE } : x)), hung(l, answered([], { parentUuid: null })).at(-1)!]],
    ['a second beginning', (l) => hung(l, answered([], { parentUuid: null }))],
    ['a second beginning that holds nothing', (l) => l.flatMap((x) => (x === ours(l) ? [x, hung(l, { type: 'attachment', message: undefined, parentUuid: null }).at(-1)!] : [x]))],
    ['ours hangs on what is not there, and what begins holds nothing', (l) => [l[0]!, ...hung(l, { type: 'attachment', message: undefined, parentUuid: null }).slice(-1), ...l.slice(1).map((x) => (x === ours(l) ? { ...x, parentUuid: NOWHERE } : x))]],
    ['a branch', (l) => hung(l, answered([], { parentUuid: ours(l).uuid }))],
    ['a branch that is gone on with elsewhere', (l) => hung(hung(l, answered([], { parentUuid: ours(l).uuid, uuid: ID })), answered([], { parentUuid: l.findLast((x) => x.uuid)!.uuid }))],
    ['a ring', (l) => hung(l, answered([], { uuid: ID, parentUuid: ID }))],
    ['one id twice', (l) => hung(l, answered([], { uuid: ours(l).uuid }))],
    ['the answer of a call that is not there', (l) => hung(l, gave('a'))],
    ['the answer of a call elsewhere', (l) => hung(l, calls('a'), answered([]), gave('a'))],
    ['a call answered twice', (l) => { const one = hung(l, calls('a')), on = { parentUuid: one.at(-1)!.uuid }; return hung(one, gave('a', on), gave('a', on)) }],
    ['a call of another tool', (l) => hung(l, calls('a', 'Bash'), gave('a'))],
    ['it was shortened after ours', (l) => hung(l, { type: 'system', subtype: 'compact_boundary', message: undefined, parentUuid: null }, typed('summary', { isCompactSummary: true }))],
    ['the mark of that alone', (l) => hung(l, { type: 'system', subtype: 'compact_boundary', message: undefined })],
    ['it was shortened before ours', (l) => {
      const start = [l[0]!, ...hung([l[0]!], { type: 'system', subtype: 'compact_boundary', message: undefined, parentUuid: null }, typed('summary', { isCompactSummary: true })).slice(1)]
      return [...start, ...l.slice(1).map((x) => (x === ours(l) ? { ...x, parentUuid: start.at(-1)!.uuid } : x))]
    }],
    ['a summary alone, before ours', (l) => {
      const start = hung([l[0]!], typed('summary', { isCompactSummary: true, parentUuid: null }))
      return [...start, ...l.slice(1).map((x) => (x === ours(l) ? { ...x, parentUuid: start.at(-1)!.uuid } : x))]
    }],
    ['words of Claude Code\'s own that were never seen', (l) => hung(l, typed('Go on.', { isMeta: true }))],
    ['those that were seen, typed by somebody', (l) => hung(l, typed('Output token limit hit. Resume directly, please.'))],
  ]
  // One conversation for all of them: the same message is tried again after each, and at last with the file as it was.
  const b = await after(t), clean = b.lines(b.file)
  let from = b.from, tries = 0
  for (const [what, f] of moved) {
    b.change(() => f(clean))
    if (tries++) b.retry('t2', tries - 1)
    else b.send('two')
    assert.equal(problemOf(await b.r.ended(from)), 'failed: thread moved on', what)
    from = b.r.lines.length
    assert.deepEqual([b.starts().length, b.messages().length, b.held().filter((h) => h.asked).length], [1, 1, 1], what)
  }
  b.change(() => clean)
  b.retry('t2', tries)
  assert.equal((await b.r.ended(from)).how, 'done')
  const thread = threadIn(b.r.lines.slice(from))
  assert.ok(thread?.kind === 'thread' && thread.how === 'resumed')
  for (const [what, spoil] of [
    ['cut short', (file: string) => fs.appendFileSync(file, '{"type":"us')], ['its last line has no end', (file: string) => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').trimEnd())], ['empty', (file: string) => fs.writeFileSync(file, '')],
    ['there twice', (file: string) => { const other = path.join(path.dirname(file), '..', 'other'); fs.mkdirSync(other); fs.copyFileSync(file, path.join(other, path.basename(file))) }],
  ] as const) {
    const b = await after(t)
    spoil(b.file)
    assert.equal(problemOf(await b.go()), 'failed: thread moved on', what)
  }
})

test('a session is looked at again once there is room, right before it is gone on with', async (t) => {
  let file = '', fake = ''
  // What starts the hold is read as it is asked: after the first look, and before the second.
  const hold = { file: process.execPath, get args() {
    if (file) fs.writeFileSync(file, hung(fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Kept), typed('somebody else')).map((l) => `${JSON.stringify(l)}\n`).join(''))
    return [path.join(import.meta.dirname, 'fake-hold.mjs'), fake]
  } }
  const b = claudeBench(t, {}, { hold })
  fake = b.fake
  b.send('one')
  assert.equal((await b.r.ended()).how, 'done')
  await goneBy(() => b.held().some((h) => h.letGo))
  file = b.sessions()[0]!
  const from = b.r.lines.length
  b.send('two')
  assert.equal(problemOf(await b.r.ended(from)), 'failed: thread moved on')
  assert.deepEqual([b.starts().length, b.messages().length], [1, 1])
  assert.ok(await goneBy(() => b.held().filter((h) => h.letGo).length === 2), 'and the room is given back')
})

test('what Claude Code itself writes into a session is no surprise: two calls at once, and an answer cut by its length', async (t) => {
  for (const turn of [[{ calls: [ops('a'), ops('b')] }, { delta: 'x' }, { end: 'completed' }], [{ delta: 'Cut in the mid' }, { cut: true }, { delta: 'dle.' }, { end: 'completed' }], [{ calls: [ops('a'), ops('b')] }, { die: true }]] as Step[][]) {
    const b = claudeBench(t, { turn })
    b.send('one')
    const how = (await b.r.ended()).how, from = b.r.lines.length
    assert.equal(how, 'die' in turn.at(-1)! ? 'broken off' : 'done')
    assert.deepEqual(notes(b.r.lines), [])
    b.plan({})
    if (how === 'done') b.send('two')
    else b.retry('t1', 1)
    assert.equal((await b.r.ended(from)).how, 'done', JSON.stringify(turn))
    const thread = threadIn(b.r.lines.slice(from))
    assert.ok(thread?.kind === 'thread' && thread.how === 'resumed', JSON.stringify(turn))
  }
})

test('a thread that is shortened is ended at the first word of it, and is not gone on with', async (t) => {
  const signs: Step[] = [{ shorten: true }, { line: { type: 'system', subtype: 'status', status: 'compacting' } }, { line: { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } } }]
  await Promise.all(signs.map(async (sign) => {
    const b = await after(t)
    b.plan({ turn: [sign, { delta: 'x' }, { until: 'interrupt' }], stays: true })
    const end = await b.go()
    assert.equal(problemOf(end), 'failed: thread moved on')
    assert.ok(/shorten/.test(wordsOf(end)) && /new thread/.test(wordsOf(end)) && !/nothing was sent/.test(wordsOf(end)), wordsOf(end))
    assert.equal(words(b.r.lines.slice(b.from)), '')
    assert.ok(await goneBy(() => !lives(b.starts()[1]!.pid), 3_000), 'at once, and not once its input has closed')
    if (!('shorten' in sign)) return
    b.plan({})
    const from = b.r.lines.length
    b.retry('t2', 1)
    assert.equal(problemOf(await b.r.ended(from)), 'failed: thread moved on')
    assert.equal(b.starts().length, 2)
  }))
})

test('a thread that is full says so, and that a new one goes on; a first message that is too long is not called that', async (t) => {
  for (const reason of ['blocking_limit', 'prompt_too_long']) {
    const turn = [...refusedWith('invalid_request', 'Prompt is too long').slice(0, 1), { end: reason, over: { is_error: true, result: 'Prompt is too long' } }]
    const b = await after(t)
    b.plan({ turn })
    const end = await b.go()
    assert.equal(problemOf(end), 'failed: thread moved on', reason)
    assert.ok(/full/.test(wordsOf(end)) && /new thread/.test(wordsOf(end)), wordsOf(end))
    const first = claudeBench(t, { turn })
    first.send('go')
    const only = await first.r.ended()
    assert.ok(problemOf(only) === 'failed: turn failed' && /Prompt is too long/.test(wordsOf(only)), wordsOf(only))
  }
})

/** Whether it is so within a few seconds. What is waited for would come much later, or never, if a rule were broken. */
const goneBy = async (is: () => boolean, ms = 8_000): Promise<boolean> => {
  for (const last = Date.now() + ms; Date.now() < last;) {
    if (is()) return true
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return is()
}
const lives = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

test('a stop while its version is asked ends it there: no room is asked for after that', async (t) => {
  const b = claudeBench(t, { version: { stays: 'until go' } })
  b.send('go')
  const asked = () => b.heard().flatMap((h) => h.version ?? [])
  assert.ok(await goneBy(() => asked().length > 0))
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed)
  b.go()
  assert.ok(await goneBy(() => !lives(asked()[0]!.pid)))
  // Long enough for the engine to have been asked, if nothing kept it.
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  assert.deepEqual([b.held(), b.starts()], [[], []])
})

test('a stop while the engine is asked lets go of what it would hold, and nothing is started', async (t) => {
  const b = claudeBench(t, {}, { holds: { silent: true } })
  b.send('go')
  assert.ok(await goneBy(() => b.held().some((h) => h.asked)))
  b.cancel()
  const end = await b.r.ended()
  assert.ok(end.how === 'cancelled' && end.confirmed)
  assert.ok(await goneBy(() => b.held().some((h) => h.letGo)), 'the inbox goes on, and the engine is not asked any more')
  assert.deepEqual(b.starts(), [])
})

test('a program that is not there any more once there is room gives the room back', async (t) => {
  let fake = ''
  const b = claudeBench(t, {}, { program: (args) => (args[0] === '--version' ? { ok: true, program: { file: process.execPath, args: [FAKE, fake, ...args] } } : { ok: false, problem: 'not found' }) })
  fake = b.fake
  b.send('go')
  assert.equal(problemOf(await b.r.ended()), 'failed: not found')
  assert.ok(await goneBy(() => b.held().some((h) => h.letGo)))
})

test('closing ends the program that is asked for its version too', async (t) => {
  const b = claudeBench(t, { version: { stays: true } })
  b.send('go')
  assert.ok(await goneBy(() => b.heard().some((h) => h.version)))
  const { pid } = b.heard().flatMap((h) => h.version ?? [])[0]!
  await b.talk.close()
  assert.ok(await goneBy(() => !lives(pid)))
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
    talk.ask({ do: 'send', ...b.where, message: 'again', goOn: true, provider: 'claude', subject: 's', label: 'l', base: 0, text: 'two' })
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
  // Only the finished line says it.
  const late = claudeBench(t, { turn: [{ delta: 'x' }, { line: { type: 'assistant', message: { id: 'm', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'x' }] } } }, { end: 'completed' }] })
  late.send('go')
  await late.r.ended()
  assert.deepEqual(notes(late.r.lines), ['another model'])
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

const limitsAre = (status: string, over: object = {}): Step => ({ line: { type: 'rate_limit_event', uuid: 'e', rate_limit_info: { status, unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: Math.round(Date.now() / 1000) + 3_600 }, seven_day: { utilization: 0.1, resetsAt: Math.round(Date.now() / 1000) + 86_400 } }, ...over } } })
const told = (b: Bench) => b.held().flatMap((h) => (h.told === undefined ? [] : [JSON.parse(h.told) as Record<string, unknown>]))

test('what the call shows of the windows is handed to the engine whole, and nothing else of it is', async (t) => {
  const events = [limitsAre('allowed', { extra: { deep: [1, 'x'] } }), limitsAre('allowed_warning')]
  const b = claudeBench(t, { turn: [events[0]!, { delta: 'private words' }, { call: ops('a') }, events[1]!, { end: 'completed' }] })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  await b.talk.close()
  assert.deepEqual(told(b), events.map((e) => (e as { line: object }).line))
  assert.deepEqual([notes(b.r.lines), words(b.r.lines)], [[], 'private words'], 'and none of it is told to the page')
  // One that comes when the answer is over is of that call too.
  const late = claudeBench(t, { turn: [{ end: 'completed' }, limitsAre('allowed')] })
  late.send('go')
  assert.equal((await late.r.ended()).how, 'done')
  await late.talk.close()
  assert.equal(told(late).length, 1)
  // And so is one that comes once a stop was asked for.
  const stopped = claudeBench(t, { turn: [{ delta: 'x' }, { until: 'interrupt' }, limitsAre('allowed'), { end: 'aborted_streaming' }], interrupt: 'goes on' })
  stopped.send('go')
  await stopped.r.until((l) => l.kind === 'event' && l.event.type === 'say')
  stopped.cancel()
  assert.equal((await stopped.r.ended()).how, 'cancelled')
  await stopped.talk.close()
  assert.deepEqual([told(stopped).length, notes(stopped.r.lines)], [1, []])
})

test('a call that is refused for usage is no room, where nothing of an answer came and nothing else is known to be the reason', async (t) => {
  const failed: Step = { end: 'api_error', over: { is_error: true } }, credits = limitsAre('rejected', { errorCode: 'credits_required' }), DIES: Step = { die: 'until go' }
  const cases: [string, Step[], string, Partial<Parameters<typeof claudeBench>[2]>?][] = [
    ['it fails', [limitsAre('rejected'), failed], 'failed: no room'],
    ['with a word that says nothing of it', [limitsAre('rejected'), ...refusedWith('unknown', 'x')], 'failed: no room'],
    ['it says that it is not signed in', [limitsAre('rejected'), ...refusedWith('authentication_failed', 'x')], 'failed: not signed in'],
    ['it dies', [limitsAre('rejected'), DIES], 'failed: no room'],
    ['it is silent', [limitsAre('rejected'), { until: 'interrupt' }], 'failed: no room', { times: { quiet: 1_500 } }],
    ['it is let through again', [limitsAre('rejected'), limitsAre('allowed'), failed], 'failed: turn failed'],
    ['only a warning', [limitsAre('allowed_warning'), failed], 'failed: turn failed'],
    ['the answer comes', [limitsAre('rejected'), { delta: 'x' }, { end: 'completed' }], 'done'],
    // Something of an answer came, before it or after: what ended it is something else.
    ['it dies after some text', [limitsAre('rejected'), { delta: 'x' }, DIES], 'broken off: child died'],
    ['it dies, and the text came first', [{ delta: 'x' }, limitsAre('rejected'), DIES], 'broken off: child died'],
    ['the text came whole', [{ whole: 'x' }, limitsAre('rejected'), DIES], 'broken off: child died'],
    ['a proposal came', [limitsAre('rejected'), { call: ops('a') }, DIES], 'broken off: child died'],
    ['too much in one piece', [limitsAre('rejected'), { delta: 'x' }, { flood: true }], 'broken off: child died'],
    ['it is silent after some text', [{ delta: 'x' }, limitsAre('rejected'), { until: 'interrupt' }], 'broken off: no answer', { times: { quiet: 1_500 } }],
    ['it had its turns', [limitsAre('rejected'), { delta: 'x' }, { end: 'max_turns', over: { subtype: 'error_max_turns', is_error: true } }], 'failed: turn failed'],
    ['it says so itself after some text', [{ delta: 'x' }, ...refusedWith('rate_limit', 'x')], 'failed: turn failed'],
    // Waiting does not help here.
    ['credits, and it fails', [credits, failed], 'failed: turn failed'],
    ['credits, and it says that it is the limits', [credits, ...refusedWith('rate_limit', 'x')], 'failed: turn failed'],
    ['credits, and it dies', [credits, DIES], 'failed: turn failed'],
    ['credits, and it is not signed in', [credits, ...refusedWith('authentication_failed', 'x')], 'failed: not signed in'],
    ['credits, and it is let through', [credits, limitsAre('allowed'), DIES], 'broken off: child died'],
    ['credits after some text', [{ delta: 'x' }, credits, DIES], 'broken off: child died'],
  ]
  await each(cases, async ([what, turn, how, o]) => {
    const b = claudeBench(t, { turn }, o)
    b.send('go')
    if (turn.includes(DIES)) {
      // All that it said before has been heard.
      await wait('the engine is told every line about the windows', () => told(b).length >= turn.filter((s) => 'line' in s).length, { heard: b.held })
      if (turn.some((s) => 'delta' in s || 'whole' in s)) await b.r.until((l) => l.kind === 'event' && l.event.type === 'say')
      b.go()
    }
    const end = await b.r.ended()
    assert.equal(problemOf(end), how, what)
    if (how.endsWith('no room')) assert.match(wordsOf(end), /^Claude has no room left for now\./, what)
    else assert.doesNotMatch(wordsOf(end), /no room/, what)
    assert.equal(/until usage credits are bought.*[Ww]aiting does not help/.test(wordsOf(end)), /^credits, and it (fails|says|dies)/.test(what), `${what}: ${wordsOf(end)}`)
  })
})

test('what the yes says of old figures is told beside the answer, once, and a yes without it tells nothing', async (t) => {
  const says = (old: unknown): HoldPlan => ({ says: `${JSON.stringify({ ok: true, vendor: 'claude', old })}\n` })
  const b = claudeBench(t, {}, { holds: says("What is known is\u0007\n3 hours old.") })
  b.send('go')
  assert.equal((await b.r.ended()).how, 'done')
  assert.deepEqual(b.r.lines.flatMap((l) => (l.kind === 'note' ? [[l.what, l.words]] : [])), [['old figures', 'What is known is 3 hours old.']])
  await Promise.all([null, undefined, '', '  ', 7, { a: 1 }].map(async (old) => {
    const none = claudeBench(t, {}, { holds: says(old) })
    none.send('go')
    assert.equal((await none.r.ended()).how, 'done')
    assert.deepEqual(notes(none.r.lines), [], String(old))
  }))
})

test("with the engine's own command: old figures are said, what the call shows is kept, and the next call goes by it", async (t) => {
  // PATH is empty, and the figures are in the data folder made here: no Claude is looked for and no account read.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH')), PATH: '' }
  const b = claudeBench(t, { turn: [limitsAre('allowed'), { delta: 'x' }, { end: 'completed' }] }, { hold: CLAUDE_HOLD, env })
  const figures = path.join(b.dir, 'engine-room', 'claude-talk-limits.json')
  const next = async (text: string) => {
    const from = b.r.lines.length
    b.send(text)
    const end = await b.r.ended(from)
    return { end, notes: b.r.lines.slice(from).flatMap((l) => (l.kind === 'note' ? [l.words] : [])) }
  }
  const first = await next('one')
  assert.deepEqual([problemOf(first.end), first.notes], ['done', ["Nothing is known of how full Claude's windows are for these conversations, and only a call can tell."]])
  // It is counted until its program has gone, and by then the figures are kept.
  const marks = path.join(b.dir, 'engine-room', 'claude')
  await wait('no call is counted any more', () => !fs.readdirSync(marks).length, { heard: () => fs.readdirSync(marks) })
  assert.deepEqual((JSON.parse(fs.readFileSync(figures, 'utf8')) as { windows: { usedPercent: number }[] }).windows.map((w) => w.usedPercent), [40, 10])
  assert.ok(!fs.existsSync(path.join(b.dir, 'engine-room', 'claude-limits.json')), 'and no run goes by them')
  const second = await next('two')
  assert.deepEqual([problemOf(second.end), second.notes], ['done', []])
  fs.writeFileSync(path.join(b.dir, 'limits.json'), JSON.stringify({ claude: { fiveHourMax: 30 } }))
  const starts = b.starts().length, third = await next('three')
  assert.equal(problemOf(third.end), 'failed: no room')
  assert.match(wordsOf(third.end), /^Claude's five-hour window is at 40 percent, over 30 .*claude\.five-hour=41\)\. There is room again /)
  assert.equal(b.starts().length, starts)
})

test('nobody can turn it on without both names, and "yes" is not one of them', async (t) => {
  const data = folder(t)
  // PATH is empty, so that not even a broken rule could find the real one: "not found" says that it was looked for.
  for (const [talk, live, open] of [
    ['claude', undefined, false], ['claude', '', false], ['claude', 'yes', false], ['claude', 'codex', false], ['codex,claude', 'yes', false], ['claude', 'Claude', false], ['claude', 'claude,yes', false], ['claude', 'claude,', false],
    ['claude', 'claude', true], ['codex,claude', 'claude', true], ['claude,offline', 'codex,claude', true],
  ] as const) {
    const env = { PATH: '', CENTIMANUS_TALK: talk, ...(live === undefined ? {} : { CENTIMANUS_TALK_LIVE: live }) }, what = `${talk} and ${String(live)}`
    const it = providersOf(env, data).providers.find((p) => p.id === 'claude')!, is = it.ready()
    assert.ok(!is.ready && is.why.startsWith(open ? 'Claude Code was not found' : 'Claude is set but not let through'), `${what}: ${JSON.stringify(is)}`)
    assert.equal(letThrough(env).ids.includes('claude'), open, what)
    const ends: string[] = []
    await within('the end of an answer', new Promise<void>((resolve) => void it.send({ name: 'n', subject: 's', text: 't', shared: 't', thread: null, goOn: false, unsure: [], before: [] }, {
      event: () => ({ ok: true }), thread: () => void ends.push('thread'), taken: () => void ends.push('taken'), note: () => void ends.push('note'), ended(e) { ends.push(e.how === 'failed' ? e.problem : e.how); resolve() },
    })), () => ends)
    assert.deepEqual(ends, [open ? 'not found' : 'closed'], what)
    await it.close()
    const look = await lookOf(env, data).look('claude')
    assert.deepEqual([look.provider, look.ready, look.items[0]!.what, look.items[0]!.is], ['claude', false, 'second yes', open ? 'ready' : 'missing'], what)
  }
  for (const live of ['claude', 'codex,claude']) for (const talk of [undefined, 'codex', 'offline', 'Claude']) {
    const { providers } = providersOf({ PATH: '', CENTIMANUS_TALK: talk, CENTIMANUS_TALK_LIVE: live }, data)
    assert.ok(!providers.some((p) => p.id === 'claude'), `${String(talk)} does not name it`)
  }
  assert.deepEqual(fs.readdirSync(data), [])
  assert.ok(KNOWN.find((e) => e.id === 'claude')!.live)
})
