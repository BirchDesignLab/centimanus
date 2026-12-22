import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { MAX_WAITING, codexEvent, freshReading, readLine } from '../src/codex.ts'
import type { CodexFact, Reading } from '../src/codex.ts'
import { reduce } from '../src/reduce.ts'
import { Store } from '../src/store.ts'
import type { SessionState } from '../src/types.ts'

// Codex threads the developer opens by hand. The rollouts here are made up, in the shapes counted by
// scripts/probes/codex-threads.mjs, run 12-22-26 over 218 real rollouts (11 threads of Codex Desktop
// 0.173.0 to 0.179.0, 6 spawned threads, 58 guardians, 143 lanes): each line has timestamp, ordinal,
// type and payload, and only what the reading uses is filled, beside a few things it must not take.
const ID = '01a2814e-c261-7a22-b553-530ea745332e'
const PARENT = '01a2814e-aaaa-7a22-b553-530ea745332e'
const T = (s: number): string => new Date(Date.UTC(2026, 11, 22, 0, 0, s)).toISOString()
const at = (s: number): number => Date.parse(T(s))

type Payload = Record<string, unknown>
let n = 0
const line = (type: string, payload: Payload, ordinal = n): string => {
  n = ordinal + 1
  return JSON.stringify({ timestamp: T(ordinal), ordinal, type, payload })
}
const event = (type: string, more: Payload = {}): string => line('event_msg', { type, turn_id: 't', ...more })
const item = (it: Payload): string => event('item_completed', { thread_id: ID, item: it, completed_at_ms: 0 })
const said = (text: string): string => item({ type: 'UserMessage', id: `u${n}`, client_id: 'c', content: [{ type: 'text', text, text_elements: [] }] })
const asked = (id: string, questions: Array<{ title: string; options: string[] | null }>): string => item({ type: 'AgentMessage', id, content: [], phase: 'commentary', delivery: 'async', questions })
// A reply names its question by a JSON array inside a string: the tool, the item's id, the place.
const questionId = (id: string): string => JSON.stringify(['request_user_input_async', id, 0])
const replyText = (list: Payload[]): string => `<send_user_message_question_reply>\n${JSON.stringify(list)}\n</send_user_message_question_reply>`
const reply = (id: string, answer: string): string => said(replyText([{ questionItemId: questionId(id), question: 'q', answer }]))
const command = (cmd: string): string => item({ type: 'CommandExecution', id: `x${n}`, process_id: '1', command: ['pwsh', '-Command', cmd], cwd: 'C:\\src\\lab', parsed_cmd: [{ type: 'unknown', cmd }], source: 'unified_exec_startup', status: 'completed', aggregated_output: 'never-taken output', exit_code: 0 })
const fileChange = (): string => item({ type: 'FileChange', id: `f${n}`, changes: { 'C:\\src\\lab\\never-taken-path.ts': { type: 'update', unified_diff: 'never-taken diff' } }, status: 'completed', stdout: '', stderr: '' })
const tokens = (total: number): string => event('token_count', { info: { total_token_usage: { input_tokens: total - 10, cached_input_tokens: 0, output_tokens: 10, total_tokens: total }, model_context_window: 100 }, rate_limits: null })
const started = (): string => event('task_started', { started_at: 1797900000, collaboration_mode_kind: 'default' })
const context = (cwd = 'C:\\src\\lab'): string => line('turn_context', { turn_id: 't', cwd, approval_policy: 'on-request', approvals_reviewer: 'auto_review', model: 'gpt-6.3-astra', effort: 'medium' })
const complete = (message: string | null, more: Payload = {}): string => event('task_complete', { last_agent_message: message, duration_ms: 5000, ...more })
const stopped = (): string => event('turn_aborted', { reason: 'interrupted', duration_ms: 100 })

function meta(over: Payload = {}): string {
  return line('session_meta', {
    id: ID,
    session_id: ID,
    cwd: 'C:\\src\\lab',
    runtime_workspace_roots: ['C:\\src\\lab', 'C:\\src\\lab\\.git'],
    originator: 'Codex Desktop',
    cli_version: '0.179.0',
    source: 'vscode',
    thread_source: 'user',
    creator_account_id: 'never-taken account',
    base_instructions: { text: 'You are Codex' },
    git: { commit_hash: '6b734ec', branch: 'main', repository_url: 'https://example.invalid/r.git' },
    ...over,
  }, 0)
}
const spawnedMeta = (over: Payload = {}): string =>
  meta({ source: { subagent: { thread_spawn: { parent_thread_id: PARENT, depth: 1, agent_path: '/root/parser_check' } } }, parent_thread_id: PARENT, agent_path: '/root/parser_check', thread_source: 'subagent', ...over })

// A: a thread of two turns, with a message in the middle of one, a question and its reply, a tool of
// each kind, a helper thread and token counts.
function threadA(): string[] {
  return [
    meta(),
    started(),
    context(),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>never-taken preamble</environment_context>' }] }),
    said('Fix the date parser.\nKeep the tests green.'),
    command('npm test'),
    fileChange(),
    said('Also handle leap years.'),
    tokens(1200),
    line('response_item', { type: 'function_call', name: 'request_user_input_async', arguments: '{"questions":[]}', call_id: 'call_1' }),
    asked('msg_q1', [{ title: 'Which year format?', options: ['Two digits', 'Four digits'] }]),
    line('response_item', { type: 'function_call_output', call_id: 'call_1', output: 'never-taken output' }),
    item({ type: 'McpToolCall', id: 'm1', server: 'node_repl', tool: 'js', arguments: { code: 'never-taken code' }, status: 'completed' }),
    item({ type: 'Extension', kind: 'web.search', id: 'e1', query: 'never-taken query', results: [] }),
    reply('msg_q1', 'Four digits'),
    item({ type: 'ImageView', id: 'i1', path: 'C:\\src\\lab\\never-taken-shot.png' }),
    item({ type: 'Reasoning', id: 'r1', summary_text: [], raw_content: ['never-taken reasoning'] }),
    item({ type: 'AgentMessage', id: 'msg_a1', content: [], phase: 'final_answer' }),
    tokens(3400),
    complete('The parser takes four digit years.\nLeap years are covered.'),
    started(),
    context(),
    said('Now check the edge cases.'),
    item({ type: 'SubAgentActivity', id: 's1', kind: 'started', agent_thread_id: 'a', agent_path: '/root/parser_check', model: null }),
    item({ type: 'SubAgentActivity', id: 's2', kind: 'interacted', agent_thread_id: 'a', agent_path: '/root/parser_check', model: null }),
    item({ type: 'SubAgentActivity', id: 's3', kind: 'completed', agent_thread_id: 'a', agent_path: '/root/parser_check', model: null }),
    command('git status'),
    tokens(5600),
    complete('Done. Shall I commit it?'),
  ]
}

// B: a spawned thread that began with nothing of its parent's.
function threadB(): string[] {
  return [
    spawnedMeta(),
    started(),
    context(),
    line('response_item', { type: 'agent_message', author: '/root', recipient: '/root/parser_check', content: [{ type: 'encrypted_content', encrypted_content: 'never-taken secret' }] }),
    item({ type: 'AgentMessage', id: 'msg_b1', content: [], phase: 'commentary' }),
    command('npm test'),
    tokens(700),
    complete('Checked.'),
  ]
}

// C: a forked one, which starts with a copy of its parent's history, up to ordinal 12.
function threadC(): string[] {
  const copy = [
    meta(),
    started(),
    context('C:\\src\\other'),
    line('response_item', { type: 'custom_tool_call', name: 'exec', input: 'never-taken copied call' }),
    line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'never-taken copied words' }] }),
    said('A message to the parent.'),
    command('never-taken copied command'),
    tokens(99_000),
    asked('msg_c0', [{ title: 'A copied question?', options: null }]),
    stopped(),
  ]
  const own = spawnedMeta({ forked_from_id: PARENT, subagent_history_start_ordinal: 12 })
  n = 1
  const moved = copy.map((l) => {
    const j = JSON.parse(l) as { payload: Payload; type: string }
    return line(j.type, j.payload)
  })
  n = 12
  return [own, ...moved, started(), context(), item({ type: 'AgentMessage', id: 'msg_c1', content: [] }), complete('Checked.')]
}

// D: Codex's own approval reviewer.
function threadD(): string[] {
  return [meta({ source: { subagent: { other: 'guardian' } }, parent_thread_id: PARENT, thread_source: 'guardian_review' }), started(), context(), said('never-taken'), complete(null, { error: { message: 'refused', codex_error_info: 'other' } })]
}

const read = (lines: string[]): Reading => {
  const r = freshReading()
  for (const l of lines) readLine(r, l)
  return r
}
const facts = (lines: string[]): CodexFact[] => {
  const r = read(lines)
  return r.skip ? [] : r.facts
}
const kinds = (lines: string[]): Array<[string, number]> => facts(lines).map((f) => [f.kind, f.ordinal])
const only = (lines: string[], kind: CodexFact['kind']): CodexFact[] => facts(lines).filter((f) => f.kind === kind)

const step = (s: SessionState | undefined, f: CodexFact): SessionState => reduce(s, codexEvent(ID, f), Date.parse(f.t))
const state = (lines: string[], until = Infinity): SessionState => {
  let s: SessionState | undefined
  for (const f of facts(lines)) if (f.ordinal <= until) s = step(s, f)
  assert.ok(s)
  return s
}
// One fact made by hand, at second `when`.
const fact = (kind: CodexFact['kind'], when: number, data: Payload = {}): CodexFact => ({ ordinal: when, t: T(when), kind, ...data })

// A's thread with its first turn open: the developer has said something and no more.
const begun = (): string[] => {
  n = 0
  return [meta(), started(), context(), said('Fix the date parser.')]
}

// ---------- the reader ----------

test('a thread gives a fact for each thing it did, and nothing of what it read or was told', () => {
  n = 0
  assert.deepEqual(kinds(threadA()), [
    ['opened', 0],
    ['turn_started', 1],
    ['context', 2],
    ['said', 4],
    ['ran', 5],
    ['ran', 6],
    ['said', 7],
    ['asked', 10],
    ['ran', 12],
    ['ran', 13],
    ['answered', 14],
    ['ran', 15],
    ['turn_ended', 19],
    ['turn_started', 20],
    ['context', 21],
    ['said', 22],
    ['agent', 23],
    ['agent', 25],
    ['ran', 26],
    ['turn_ended', 28],
  ])
  n = 0
  const got = facts(threadA())
  assert.ok(!JSON.stringify(got).includes('never-taken'))
  assert.ok(!JSON.stringify(got).includes('You are Codex'))
})

test("a thread's facts carry its folder, what was said, asked and run, and its tokens", () => {
  n = 0
  const lines = threadA()
  const data = (f: CodexFact | undefined): Payload => {
    const { ordinal: _o, t: _t, kind: _k, ...rest } = f as CodexFact
    return rest
  }
  assert.deepEqual(data(only(lines, 'opened')[0]), { cwd: 'C:\\src\\lab', branch: 'main', repo: 'lab', cli: '0.179.0', parent: null, name: null })
  assert.deepEqual(data(only(lines, 'context')[0]), { model: 'gpt-6.3-astra', effort: 'medium', cwd: 'C:\\src\\lab', mode: 'on-request' })
  assert.deepEqual(only(lines, 'said').map((f) => f.prompt), ['Fix the date parser.\nKeep the tests green.', 'Also handle leap years.', 'Now check the edge cases.'])
  assert.deepEqual(data(only(lines, 'asked')[0]), { id: 'msg_q1', questions: [{ title: 'Which year format?', options: ['Two digits', 'Four digits'] }] })
  assert.deepEqual(data(only(lines, 'answered')[0]), { ids: ['msg_q1'], answer: 'Four digits' })
  assert.deepEqual(only(lines, 'ran').map((f) => f.tool), ['npm test', 'edited files', 'node_repl js', 'web.search', 'looked at an image', 'git status'])
  assert.deepEqual(only(lines, 'agent').map((f) => [f.what, f.name]), [['started', 'parser_check'], ['completed', 'parser_check']])
  assert.deepEqual(data(only(lines, 'turn_ended')[0]), { message: 'The parser takes four digit years.\nLeap years are covered.', error: null, durationMs: 5000, tokens: 3400 })
  assert.equal(only(lines, 'turn_ended')[1]?.tokens, 5600)
  n = 0
  assert.deepEqual(data(only([meta(), started(), stopped()], 'turn_stopped')[0]), { reason: 'interrupted', tokens: null })
})

test('a token count with nothing in it keeps the last one', () => {
  n = 0
  const lines = [meta(), started(), tokens(500), event('token_count', { info: null }), stopped()]
  assert.equal(only(lines, 'turn_stopped')[0]?.tokens, 500)
})

test('past the most that waits, the oldest command run is dropped, and the turn is kept', () => {
  n = 0
  const lines = [meta(), started()]
  for (let i = 0; i < MAX_WAITING; i++) lines.push(command(`echo ${i}`))
  lines.push(complete('Done.'))
  const got = facts(lines)
  assert.equal(got.length, MAX_WAITING)
  assert.deepEqual([got[0]?.kind, got[1]?.kind, got[2]?.tool, got.at(-1)?.kind], ['opened', 'turn_started', 'echo 3', 'turn_ended'])
})

test('a spawned thread is opened under its parent, by the name it was given', () => {
  n = 0
  const got = facts(threadB())
  assert.deepEqual(got.map((f) => f.kind), ['opened', 'turn_started', 'context', 'ran', 'turn_ended'])
  assert.deepEqual([got[0]?.parent, got[0]?.name], [PARENT, 'parser_check'])
  assert.ok(!JSON.stringify(got).includes('never-taken'))
})

test("the history a forked thread copied from its parent is passed over", () => {
  n = 0
  const got = facts(threadC())
  assert.deepEqual(got.map((f) => [f.kind, f.ordinal]), [['opened', 0], ['turn_started', 12], ['context', 13], ['turn_ended', 15]])
  assert.equal(got.at(-1)?.tokens, null)
  assert.equal(got[0]?.parent, PARENT)
})

test("a guardian, a review, a terminal session and a spawn with no parent are not read", () => {
  n = 0
  assert.equal(read(threadD()).skip, true)
  for (const over of [{ source: { subagent: 'review' }, parent_thread_id: PARENT }, { source: 'cli' }, { source: 'something new' }, { parent_thread_id: PARENT }, { source: { subagent: { thread_spawn: {} } } }]) {
    n = 0
    const r = read([meta(over), started(), context(), said('x'), complete('y')])
    assert.deepEqual([r.skip, r.facts], [true, []], JSON.stringify(over))
  }
})

test('a reply names the items it answers; a damaged one answers nothing and is not a message', () => {
  n = 0
  const two = said(replyText([{ questionItemId: questionId('msg_a'), answer: 'One' }, { questionItemId: 'msg_b', answer: 'Two' }]))
  const damaged = said('<send_user_message_question_reply>\n[{"questionItemId":\n</send_user_message_question_reply>')
  const got = facts([meta(), two, damaged])
  assert.deepEqual(got.map((f) => f.kind), ['opened', 'answered', 'answered'])
  assert.deepEqual([got[1]?.ids, got[1]?.answer], [['msg_a', 'msg_b'], 'One; Two'])
  assert.deepEqual([got[2]?.ids, got[2]?.answer], [[], null])
})

test('a question with no options is read, and a question call with no item gives nothing', () => {
  n = 0
  const call = line('response_item', { type: 'function_call', name: 'request_user_input_async', arguments: '{"questions":[{"title":"Lost?"}]}', call_id: 'c' }, 1)
  const got = facts([meta(), call, asked('msg_q', [{ title: 'What name?', options: null }]), asked('msg_none', [])])
  assert.deepEqual(got.map((f) => f.kind), ['opened', 'asked'])
  assert.deepEqual(got[1]?.questions, [{ title: 'What name?', options: null }])
})

test("an error that is an object with a message gives the message, in a thread and in a lane", () => {
  const error = { message: 'The usage limit was reached', codex_error_info: 'usage_limit_exceeded' }
  n = 0
  assert.equal(only([meta(), started(), complete(null, { error })], 'turn_ended')[0]?.error, 'The usage limit was reached')
  n = 0
  assert.equal(only([meta({ source: 'exec' }), started(), complete(null, { error })], 'task_complete')[0]?.error, 'The usage limit was reached')
})

// ---------- the reducer ----------

const shown = (s: SessionState): Payload => ({ status: s.status, need: s.need?.kind ?? null, open: s.codex?.open, ended: s.ended, turns: s.turns, turnStartedAt: s.turnStartedAt })

test('a thread goes through its states by what it did', () => {
  n = 0
  const lines = threadA()
  const as = (until: number): Payload => shown(state(lines, until))
  assert.deepEqual(as(0), { status: 'idle', need: null, open: false, ended: false, turns: 0, turnStartedAt: 0 })
  assert.deepEqual(as(1), { status: 'working', need: null, open: true, ended: false, turns: 0, turnStartedAt: at(1) })
  assert.deepEqual(as(4), { status: 'working', need: null, open: true, ended: false, turns: 1, turnStartedAt: at(1) })
  assert.deepEqual(as(10), { status: 'waiting', need: 'question', open: true, ended: false, turns: 2, turnStartedAt: at(1) })
  assert.deepEqual(as(14), { status: 'working', need: null, open: true, ended: false, turns: 2, turnStartedAt: at(1) })
  assert.deepEqual(as(19), { status: 'waiting', need: 'turn_end', open: false, ended: false, turns: 2, turnStartedAt: at(1) })
  assert.deepEqual(as(20), { status: 'working', need: null, open: true, ended: false, turns: 2, turnStartedAt: at(20) })
  assert.deepEqual(as(28), { status: 'waiting', need: 'turn_end', open: false, ended: false, turns: 3, turnStartedAt: at(20) })
})

test('a thread sits in its folder, on its model and approval policy, and says what it is', () => {
  n = 0
  // From its first line, before any turn has said where it is.
  const opened = state(threadA(), 0)
  assert.deepEqual([opened.cwd, opened.codex?.repo, opened.codex?.branch, opened.codex?.thread], ['C:\\src\\lab', 'lab', 'main', true])
  n = 0
  const s = state(threadA(), 4)
  assert.deepEqual([s.cwd, s.model, s.permissionMode], ['C:\\src\\lab', 'gpt-6.3-astra', 'on-request'])
  assert.deepEqual(s.codex, { repo: 'lab', branch: 'main', effort: 'medium', tool: null, durationMs: null, thread: true, open: true, parent: null, asked: null, tokens: null })
  assert.deepEqual([s.lastPrompt, s.lastPromptAt, s.title], ['Fix the date parser.\nKeep the tests green.', at(4), 'Fix the date parser.'])
  assert.deepEqual([s.lastEvent, s.events, s.lastEventAt], ['Codex.said', 4, at(4)])
})

test('a thread whose opening is gone still says it is one, and takes its folder from a context', () => {
  let s = step(undefined, fact('context', 1, { model: 'm', effort: 'low', cwd: 'C:\\src\\late', mode: 'never' }))
  assert.deepEqual([s.codex?.thread, s.cwd, s.permissionMode], [true, 'C:\\src\\late', 'never'])
  s = step(s, fact('context', 2, { model: 'm', effort: 'low', cwd: 'C:\\src\\elsewhere', mode: null }))
  assert.deepEqual([s.cwd, s.permissionMode], ['C:\\src\\late', 'never'])
  for (const kind of ['turn_started', 'said', 'ran', 'agent', 'turn_stopped'] as const) assert.equal(step(undefined, fact(kind, 3)).codex?.thread, true, kind)
})

test('what it ran last is kept, and the answer of a tool that says nothing keeps it', () => {
  n = 0
  let s = state(threadA(), 6)
  assert.equal(s.codex?.tool, 'edited files')
  s = step(s, fact('ran', 40, { tool: '' }))
  assert.equal(s.codex?.tool, 'edited files')
  assert.equal(s.status, 'working')
})

test('a new turn starts clean, with its own clock', () => {
  n = 0
  let s = state(threadA(), 12)
  assert.deepEqual([s.need?.kind, s.codex?.asked?.id, s.codex?.tool], ['question', 'msg_q1', 'node_repl js'])
  s = step(s, fact('turn_started', 40))
  assert.deepEqual([s.status, s.need, s.codex?.asked, s.codex?.tool, s.turnStartedAt, s.codex?.open], ['working', null, null, null, at(40), true])
})

test('a question asks the developer, in words that say Codex goes on', () => {
  let s = state(begun())
  s = step(s, fact('asked', 10, { id: 'msg_q', questions: [{ title: 'Which format?', options: ['ISO', 'Local'] }] }))
  assert.equal(s.status, 'waiting')
  assert.deepEqual(s.need, { kind: 'question', since: at(10), headline: 'Which format?', detail: 'Which format?\n- ISO\n- Local\n\nCodex goes on working while this waits.', agent: null })
  assert.deepEqual(s.codex?.asked, { id: 'msg_q', title: 'Which format?' })
  // A newer one replaces it.
  s = step(s, fact('asked', 11, { id: 'msg_r', questions: [{ title: 'Which name?', options: null }, { title: 'Which place?', options: null }] }))
  assert.deepEqual([s.need?.headline, s.need?.since, s.codex?.asked?.id], ['Which name? (and 1 more)', at(11), 'msg_r'])
  assert.equal(s.need?.detail, 'Which name?\n\nWhich place?\n\nCodex goes on working while this waits.')
  assert.equal(step(s, fact('asked', 12, { id: 'msg_s', questions: [{ title: '', options: null }] })).need?.headline, 'Asked you a question')
})

test('a question stands while Codex works on, until its reply or a message', () => {
  let s = step(state(begun()), fact('asked', 10, { id: 'msg_q', questions: [{ title: 'Which format?', options: null }] }))
  s = step(s, fact('ran', 11, { tool: 'npm test' }))
  assert.deepEqual([s.status, s.need?.kind, s.codex?.asked?.id], ['waiting', 'question', 'msg_q'])
  // A reply to some other question, or a damaged one, leaves it.
  s = step(s, fact('answered', 12, { ids: ['msg_old'], answer: 'x' }))
  s = step(s, fact('answered', 13, { ids: [], answer: null }))
  assert.deepEqual([s.need?.kind, s.codex?.asked?.id, s.lastPromptAt], ['question', 'msg_q', at(13)])
  // Its own reply answers it. What the developer said last stays what they said.
  const replied = step(s, fact('answered', 14, { ids: ['msg_q'], answer: 'ISO' }))
  assert.deepEqual([replied.status, replied.need, replied.codex?.asked, replied.lastPrompt, replied.lastPromptAt, replied.turns], ['working', null, null, 'Fix the date parser.', at(14), 1])
  // So does an ordinary message.
  const spoke = step(s, fact('said', 15, { prompt: 'Use ISO.' }))
  assert.deepEqual([spoke.status, spoke.need, spoke.codex?.asked, spoke.lastPrompt, spoke.turns], ['working', null, null, 'Use ISO.', 2])
})

test('a turn that ends with a question open asks it', () => {
  let s = step(state(begun()), fact('asked', 10, { id: 'msg_q', questions: [{ title: 'Which format?', options: null }, { title: 'Which name?', options: null }] }))
  s = step(s, fact('turn_ended', 20, { message: 'I assumed ISO.\nShall I go on?', error: null, tokens: 9 }))
  assert.deepEqual(s.need, { kind: 'turn_end', since: at(20), headline: 'I assumed ISO.', detail: '', agent: null, ask: 'Which format?' })
  assert.deepEqual([s.status, s.codex?.asked, s.codex?.open, s.ended], ['waiting', null, false, false])
  // A reply that comes after the turn, in a turn of its own, finds nothing to answer.
  s = step(s, fact('turn_started', 30))
  s = step(s, fact('answered', 31, { ids: ['msg_q'], answer: 'ISO' }))
  assert.deepEqual([s.status, s.need, s.lastPromptAt], ['working', null, at(31)])
})

test("a turn's end is the developer's move: what it said, a closing question, its tokens", () => {
  n = 0
  const s = state(threadA())
  assert.deepEqual(s.need, { kind: 'turn_end', since: at(28), headline: 'Done. Shall I commit it?', detail: '', agent: null })
  assert.deepEqual([s.lastMessage, s.lastMessageAt, s.codex?.tokens, s.ended, s.endReason], ['Done. Shall I commit it?', at(28), 5600, false, null])
  const asks = step(state(begun()), fact('turn_ended', 20, { message: 'Implemented.\nShall I commit it?', error: null, tokens: null }))
  assert.equal(asks.need?.ask, 'Shall I commit it?')
  const silent = step(asks, fact('turn_ended', 21, { message: null, error: null, tokens: null }))
  assert.deepEqual([silent.need?.headline, silent.lastMessage], ['Finished its turn', null])
})

test('a count of tokens that was not heard keeps the last', () => {
  let s = step(state(begun()), fact('turn_ended', 20, { message: 'a', error: null, tokens: 100 }))
  s = step(s, fact('turn_ended', 30, { message: 'b', error: null, tokens: null }))
  assert.equal(s.codex?.tokens, 100)
  s = step(s, fact('turn_stopped', 40, { reason: 'interrupted', tokens: 250 }))
  assert.equal(s.codex?.tokens, 250)
})

test('a turn that ends on an error needs the developer, and the next turn clears it', () => {
  let s = step(state(begun()), fact('turn_ended', 20, { message: 'Half done.', error: 'usage limit reached', tokens: null }))
  assert.deepEqual(s.need, { kind: 'failure', since: at(20), headline: 'Codex stopped on an error: usage limit reached', detail: 'usage limit reached\n\nHalf done.', agent: null })
  assert.deepEqual([s.status, s.codex?.open, s.ended], ['waiting', false, false])
  s = step(s, fact('turn_started', 30))
  assert.deepEqual([s.status, s.need], ['working', null])
})

test('a turn the developer stops leaves nothing to answer', () => {
  let s = step(state(begun()), fact('asked', 10, { id: 'msg_q', questions: [{ title: 'Which format?', options: null }] }))
  s = step(s, fact('turn_stopped', 20, { reason: 'interrupted', tokens: null }))
  assert.deepEqual([s.status, s.need, s.codex?.asked, s.codex?.open, s.ended], ['idle', null, null, false, false])
})

test('a thread is titled by the first thing the developer said', () => {
  n = 0
  assert.equal(state(threadA()).title, 'Fix the date parser.')
  // Attached files come first, under the app's own headings: the title is the request's.
  const files = '# Files mentioned by the user:\n\n## shot.png: C:/x/shot.png\n\n## My request:\nMake the header smaller.'
  assert.equal(step(undefined, fact('said', 1, { prompt: files })).title, 'Make the header smaller.')
  assert.equal(step(undefined, fact('said', 1, { prompt: '# Files mentioned by the user:\n\n## a: b\n\n## My request for Codex:\nLook at it.' })).title, 'Look at it.')
  // The request heading means that only under the files heading. A pasted heading is not what was said.
  assert.equal(step(undefined, fact('said', 1, { prompt: 'Read this.\n\n## My request:\nno' })).title, 'Read this.')
  // A message with no words keeps what was said before, and still counts.
  let s = step(state(begun()), fact('said', 9, { prompt: '' }))
  assert.deepEqual([s.title, s.lastPrompt, s.lastPromptAt, s.turns], ['Fix the date parser.', 'Fix the date parser.', at(9), 2])
  s = step(undefined, fact('said', 1, { prompt: '' }))
  assert.deepEqual([s.title, s.lastPrompt], [null, null])
})

test('a spawned thread keeps its name for a title and knows its parent', () => {
  n = 0
  let s = state(threadB())
  assert.deepEqual([s.title, s.codex?.parent, s.codex?.thread], ['parser_check', PARENT, true])
  s = step(s, fact('said', 30, { prompt: 'Something else.' }))
  assert.equal(s.title, 'parser_check')
  n = 0
  assert.equal(state(threadA(), 0).codex?.parent, null)
  assert.equal(state(threadA(), 0).title, null)
})

test('a helper starting or finishing is counted and changes nothing else', () => {
  const before = state(begun())
  const after = step(before, fact('agent', 9, { what: 'started', name: 'x' }))
  assert.equal(after.events, before.events + 1)
  assert.deepEqual({ ...after, events: 0, lastEvent: '', lastEventAt: 0 }, { ...before, events: 0, lastEvent: '', lastEventAt: 0 })
})

test('a lane says whether its turn is open', () => {
  n = 0
  const lines = [meta({ source: 'exec' }), started(), complete('Done.')]
  assert.deepEqual([state(lines, 0).codex?.open, state(lines, 1).codex?.open, state(lines, 2).codex?.open], [true, true, false])
  assert.equal(state(lines).codex?.thread, false)
  // A task that starts after the end opens it again.
  assert.equal(step(state(lines), fact('task_started', 30)).codex?.open, true)
  // A lane whose first line is gone is opened by its task.
  assert.equal(step(undefined, fact('task_started', 1)).codex?.open, true)
})

test('the store replays a thread to the same state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-threads-'))
  try {
    const store = new Store(path.join(dir, 'journal.db'))
    n = 0
    for (const f of facts(threadA())) assert.ok(store.ingestCodex(ID, f, at(60)))
    const live = store.get(ID)
    assert.equal(live?.need?.kind, 'turn_end')
    store.rebuild()
    assert.deepEqual(store.get(ID), live)
    n = 0
    assert.deepEqual(live, state(threadA()))
    store.close()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
