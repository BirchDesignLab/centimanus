import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { AddressInfo } from 'node:net'
import { CODEX_BYTES, CODEX_FACTS, CODEX_OPENS, createCodexLanes } from '../src/codex-lanes.ts'
import type { CodexLanesOptions } from '../src/codex-lanes.ts'
import { MAX_WAITING, codexEvent, freshReading, readLine } from '../src/codex.ts'
import type { CodexFact, Reading } from '../src/codex.ts'
import { summarize, trailKind } from '../src/describe.ts'
import { DesktopIndex } from '../src/desktop.ts'
import { digest } from '../src/digest.ts'
import { createApp } from '../src/http.ts'
import { reduce } from '../src/reduce.ts'
import { Store } from '../src/store.ts'
import { STEP_BYTES, createTail } from '../src/tail.ts'
import type { Fold, Tail } from '../src/tail.ts'
import type { Detail, Inbox, SessionState } from '../src/types.ts'
import { CODEX_GONE_MS, CODEX_LANE_NEED_MS, CODEX_NEED_MS, agentsOf, buildDetail, buildInbox, toRow } from '../src/view.ts'
import type { ViewContext } from '../src/view.ts'
import { GROUPS, stateOf } from '../../web/src/words.ts'

// Codex threads the developer opens by hand. The rollouts here are made up, in the shapes counted by
// scripts/probes/codex-threads.mjs, run 12-22-26 over 218 real rollouts (11 threads of Codex Desktop
// 0.173.0 to 0.179.0, 6 spawned threads, 58 guardians, 143 lanes): each line has timestamp, ordinal,
// type and payload, and only what the reading uses is filled, beside a few things it must not take.
const ID = '00000000-0000-7000-8000-00000000000a'
const PARENT = '00000000-0000-7000-8000-00000000000b'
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
    git: { commit_hash: '0000000', branch: 'main', repository_url: 'https://example.invalid/r.git' },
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

test('a question asks the developer, with its options', () => {
  let s = state(begun())
  s = step(s, fact('asked', 10, { id: 'msg_q', questions: [{ title: 'Which format?', options: ['ISO', 'Local'] }] }))
  assert.equal(s.status, 'waiting')
  assert.deepEqual(s.need, { kind: 'question', since: at(10), headline: 'Which format?', detail: 'Which format?\n- ISO\n- Local', agent: null })
  assert.deepEqual(s.codex?.asked, { id: 'msg_q', title: 'Which format?' })
  // A newer one replaces it.
  s = step(s, fact('asked', 11, { id: 'msg_r', questions: [{ title: 'Which name?', options: null }, { title: 'Which place?', options: null }] }))
  assert.deepEqual([s.need?.headline, s.need?.since, s.codex?.asked?.id], ['Which name? (and 1 more)', at(11), 'msg_r'])
  assert.equal(s.need?.detail, 'Which name?\n\nWhich place?')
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

// ---------- the view ----------

const HOUR = 3600_000
const ctx = (now: number, over: Partial<ViewContext> = {}): ViewContext => ({ now, desktop: () => null, desktopKnown: true, ...over })
const rowOf = (s: SessionState, now: number): NonNullable<ReturnType<typeof toRow>> => {
  const row = toRow(s, ctx(now))
  assert.ok(row)
  return row
}
const NOTHING_HEARD = 'Nothing heard for a while in the middle of a turn. Codex may be closed, or waiting for your approval.'

test('a thread between turns for hours is never not running', () => {
  n = 0
  const done = state(threadA(), 19)
  for (const later of [CODEX_GONE_MS, 3 * HOUR, 23 * HOUR]) {
    const row = rowOf(done, at(19) + later)
    assert.deepEqual([row.group, row.codex?.notRunning, row.headline], ['move', false, 'The parser takes four digit years.'])
  }
  const seen = rowOf({ ...done, seenAt: at(30) }, at(19) + 3 * HOUR)
  assert.deepEqual([seen.group, seen.codex?.notRunning, seen.headline], ['recent', false, 'The parser takes four digit years.'])
  const quit = rowOf(step(state(begun()), fact('turn_stopped', 20, { reason: 'interrupted', tokens: null })), at(20) + 3 * HOUR)
  assert.deepEqual([quit.codex?.notRunning, stateOf(quit)], [false, 'Codex gpt-6.3-astra medium · idle'])
})

test('a thread in a turn says what it ran last, and twenty minutes of silence make it not running', () => {
  n = 0
  const s = state(threadA(), 6)
  const before = rowOf(s, at(6) + CODEX_GONE_MS - 1)
  assert.deepEqual([before.group, before.headline, before.since], ['working', 'Last ran: edited files', at(1)])
  const row = rowOf(s, at(6) + CODEX_GONE_MS)
  assert.deepEqual([row.group, row.codex?.notRunning, row.headline, row.since], ['recent', true, NOTHING_HEARD, at(6)])
  assert.equal(stateOf(row), 'Codex gpt-6.3-astra medium · not running')
  // Before a tool, the line under the title is what the developer said; with neither, nothing.
  n = 0
  assert.equal(rowOf(state(threadA(), 4), at(10)).headline, 'Fix the date parser.')
  assert.equal(rowOf(step(undefined, fact('turn_started', 1)), at(10)).headline, '')
})

test('a question still open stays the headline of a thread gone still', () => {
  n = 0
  const row = rowOf(state(threadA(), 12), at(12) + CODEX_GONE_MS)
  assert.deepEqual([row.group, row.kind, row.headline, row.codex?.notRunning], ['needs', 'question', 'Which year format?', true])
})

// The state of a thread under an id of its own.
const stateAs = (id: string, lines: string[]): SessionState => {
  let s: SessionState | undefined
  for (const f of facts(lines)) s = reduce(s, codexEvent(id, f), Date.parse(f.t))
  assert.ok(s)
  return s
}
const then = (s: SessionState, f: CodexFact): SessionState => reduce(s, codexEvent(s.id, f), Date.parse(f.t))

const ONE = '00000000-1111-7000-8000-000000000001'
const TWO = '00000000-1111-7000-8000-000000000002'
const THREE = '00000000-1111-7000-8000-000000000003'
const parentAtWork = (): SessionState => stateAs(PARENT, begun())
const helper = (id: string): SessionState => {
  n = 0
  return stateAs(id, [spawnedMeta(), started(), context(), command('npm test')])
}

test('a spawned thread has no row; its parent counts it while it works, and its tokens', () => {
  const parent = parentAtWork()
  let one = helper(ONE)
  let two = helper(TWO)
  const seen = (now: number): Array<[string, number, number | null, string]> => buildInbox([parent, one, two], ctx(now), 1).rows.map((r) => [r.id, r.subagents, r.tokens, stateOf(r)])
  const words = 'Codex gpt-6.3-astra medium · working'
  assert.deepEqual(seen(at(10)), [[PARENT, 2, null, `${words} · 2 agents`]])
  one = then(one, fact('turn_ended', 12, { message: 'Checked.', error: null, tokens: 700 }))
  assert.deepEqual(seen(at(13)), [[PARENT, 1, 700, `${words} · 1 agent`]])
  two = then(two, fact('turn_ended', 14, { message: 'Checked.', error: null, tokens: 900 }))
  assert.deepEqual(seen(at(15)), [[PARENT, 0, 1600, words]])
  // Its own tokens, and theirs.
  const counted = then(parent, fact('turn_stopped', 20, { reason: 'interrupted', tokens: 100 }))
  assert.equal(buildInbox([counted, one, two], ctx(at(21)), 1).rows[0]?.tokens, 1700)
  assert.equal(buildInbox([counted], ctx(at(21)), 1).rows[0]?.tokens, 100)
})

test('a helper gone still is not counted, and only its own parent counts it', () => {
  const parent = then(parentAtWork(), fact('ran', 1500, { tool: 'npm test' }))
  const stale = helper(ONE)
  const fresh = then(helper(TWO), fact('ran', 1500, { tool: 'npm test' }))
  const other = stateAs(THREE, begun())
  const inbox = buildInbox([parent, stale, fresh, other], ctx(at(1501)), 1)
  assert.deepEqual(inbox.rows.map((r) => [r.id, r.subagents]).sort(), [[THREE, 0], [PARENT, 1]].sort())
  assert.deepEqual(agentsOf([parent, stale, fresh, other], at(1501)).get(PARENT), { open: 1, tokens: null })
})

test('a spawned thread still opens by its address, as it really is', () => {
  const one = helper(ONE)
  const open = buildDetail(one, ctx(at(10)), [])
  assert.deepEqual([open?.row.id, open?.row.title, open?.row.group, open?.row.headline], [ONE, 'parser_check', 'working', 'Last ran: npm test'])
  assert.equal(buildDetail(one, ctx(at(10) + CODEX_GONE_MS), [])?.row.codex?.notRunning, true)
  assert.equal(buildDetail({ ...one, forgottenAt: at(11) }, ctx(at(20)), [])?.row.id, ONE)
  // The count is for a thread. A lane keeps what it had.
  n = 0
  const lane = stateAs(ID, [meta({ source: 'exec' }), started()])
  const row = toRow(lane, ctx(at(10), { agents: new Map([[ID, { open: 3, tokens: 9 }]]) }))
  assert.deepEqual([row?.subagents, row?.tokens, row?.headline], [0, null, 'Starting'])
})

test('a need on a thread stops asking after a day; a lane still asks', () => {
  assert.equal(CODEX_NEED_MS, 24 * HOUR)
  const needs: CodexFact[] = [
    fact('asked', 10, { id: 'msg_q', questions: [{ title: 'Which format?', options: null }] }),
    fact('turn_ended', 10, { message: 'Done.', error: null, tokens: null }),
    fact('turn_ended', 10, { message: 'Half done.', error: 'boom', tokens: null }),
  ]
  for (const f of needs) {
    const s = step(state(begun()), f)
    const young = rowOf(s, at(10) + 24 * HOUR - 60_000)
    assert.equal(young.kind, s.need?.kind, f.kind)
    assert.ok(young.group === 'needs' || young.group === 'move')
    const old = rowOf(s, at(10) + 24 * HOUR)
    assert.deepEqual([old.kind, old.group, old.ask], [null, 'quiet', null], f.kind)
    assert.equal(buildDetail(s, ctx(at(10) + 24 * HOUR), [])?.need, null)
    // And leaves two days after the last word.
    assert.equal(toRow(s, ctx(at(10) + 48 * HOUR)), null)
  }
  n = 0
  const lane = stateAs(ID, [meta({ source: 'exec' }), started(), complete('Half.', { error: 'boom' })])
  const row = rowOf(lane, at(2) + 25 * HOUR)
  assert.deepEqual([row.group, row.kind], ['needs', 'failure'])
  // Three days, which is what looking in three day folders came to.
  assert.equal(CODEX_LANE_NEED_MS, 72 * HOUR)
  assert.equal(rowOf(lane, at(2) + CODEX_LANE_NEED_MS - 1).group, 'needs')
  assert.equal(toRow(lane, ctx(at(2) + CODEX_LANE_NEED_MS)), null)
  assert.equal(buildDetail(lane, ctx(at(2) + CODEX_LANE_NEED_MS), [])?.need, null)
})

const FILES = '# Files mentioned by the user:\n\n## shot.png: C:/x/shot.png\n\n## My request:\nMake the header smaller.'

test('a thread at work on a message with attached files shows the request, not the files heading', () => {
  let s = step(step(undefined, fact('turn_started', 1)), fact('said', 2, { prompt: FILES }))
  assert.equal(rowOf(s, at(3)).headline, 'Make the header smaller.')
  // Stopped before anything was said back: the same words.
  s = step(s, fact('turn_stopped', 4, { reason: 'interrupted', tokens: null }))
  assert.equal(rowOf(s, at(5)).headline, 'Make the header smaller.')
})

test('a question says Codex goes on only while its turn is open and it is heard from', () => {
  const s = step(state(begun()), fact('asked', 10, { id: 'msg_q', questions: [{ title: 'Which format?', options: null }] }))
  const detail = (now: number, of = s): string | undefined => buildDetail(of, ctx(now), [])?.need?.detail
  assert.equal(detail(at(11)), 'Which format?\n\nCodex goes on working while this waits.')
  assert.equal(detail(at(10) + CODEX_GONE_MS), 'Which format?')
  assert.ok(s.codex)
  assert.equal(detail(at(11), { ...s, codex: { ...s.codex, open: false } }), 'Which format?')
  // The state is not written to.
  assert.equal(s.need?.detail, 'Which format?')
})

test('the words for what needs the developer are true of an agent that goes on working', () => {
  assert.equal(GROUPS.find((g) => g.key === 'needs')?.blurb, 'An agent needs you: a permission, a question, a plan, an error.')
  const app = fs.readFileSync(new URL('../../web/src/App.tsx', import.meta.url), 'utf8')
  const help = /const ALERT_HELP[^}]*}/.exec(app)?.[0]
  assert.ok(help)
  assert.doesNotMatch(help, /stopped/)
})

test('an error with no message is not journaled whole', () => {
  const errorOf = (error: unknown, source = 'vscode'): unknown => {
    n = 0
    return facts([meta({ source }), started(), complete(null, { error })]).at(-1)?.error
  }
  const secret = 'never-taken'
  assert.equal(errorOf({ kind: 'usage_limit', code: 429, account_id: secret, type: { nested: secret } }), '{"kind":"usage_limit","code":429}')
  assert.equal(errorOf({ message: { text: secret }, codex_error_info: 'other' }), '{"codex_error_info":"other"}')
  assert.equal(errorOf({ account_id: secret }), 'an error with no message')
  assert.equal(errorOf({ message: '', detail: secret }, 'exec'), 'an error with no message')
  assert.equal(errorOf([secret]), 'an error with no message')
  assert.equal(errorOf('boom'), 'boom')
})

test('what is not read whole is left out of the inbox, the counts and the digest, and opens by its address', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-web-'))
  const store = new Store(':memory:')
  store.setLooked(at(0))
  n = 0
  for (const f of facts([...begun(), asked('msg_q', [{ title: 'Which format?', options: null }])])) store.ingestCodex(PARENT, f, at(60))
  n = 0
  for (const f of facts([spawnedMeta(), started(), context(), command('npm test'), tokens(700), command('git status')])) store.ingestCodex(ONE, f, at(60))
  let unread = new Set([ONE])
  const app = createApp({ store, desktop: new DesktopIndex(null), token: 'test-token-0123456789abcdefghij', webRoot: dir, now: () => at(60), unread: () => unread })
  try {
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
    const get = async <T>(p: string): Promise<T> => (await (await fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}${p}`)).json()) as T
    const rows = async (): Promise<Array<[string, number]>> => (await get<Inbox>('/api/inbox')).rows.map((r) => [r.id, r.subagents])
    assert.deepEqual(await rows(), [[PARENT, 0]])
    assert.equal((await get<Detail>(`/api/sessions/${PARENT}`)).row.subagents, 0)
    assert.equal((await get<Detail>(`/api/sessions/${ONE}`)).row.title, 'parser_check')
    assert.equal((await get<{ totals: { sessions: number } }>('/api/since')).totals.sessions, 1)
    unread = new Set([PARENT])
    const inbox = await get<Inbox>('/api/inbox')
    assert.deepEqual([inbox.rows, Object.values(inbox.counts).filter(Boolean)], [[], []])
    assert.equal((await get<{ totals: { sessions: number } }>('/api/since')).totals.sessions, 0)
    const open = await get<Detail>(`/api/sessions/${PARENT}`)
    assert.deepEqual([open.row.id, open.row.group, open.need?.kind], [PARENT, 'needs', 'question'])
  } finally {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------- the digest and the trail ----------

test('the digest counts a question as a stop and a turn that ends as a turn, and nothing for a spawned thread', () => {
  const events = (id: string, list: CodexFact[]) => list.map((f) => ({ at: Date.parse(f.t), session: id, payload: codexEvent(id, f) }))
  const turn: CodexFact[] = [
    fact('turn_started', 101),
    fact('asked', 102, { id: 'msg_q', questions: [{ title: 'Which format?', options: null }] }),
    fact('ran', 103, { tool: 'npm test' }),
    fact('turn_ended', 104, { message: 'Done.', error: null, tokens: 9 }),
  ]
  const states = new Map([[PARENT, then(parentAtWork(), turn[3] as CodexFact)], [ONE, helper(ONE)]])
  const now = at(200)
  const got = digest([...events(PARENT, turn), ...events(ONE, turn)], {
    since: at(100),
    now,
    sessionOf: (id) => {
      const s = states.get(id)
      const row = s ? toRow(s, ctx(now)) : null
      return s && row ? { project: row.project, title: row.title, firstEventAt: s.firstEventAt } : null
    },
  })
  assert.deepEqual([got.totals.stops, got.totals.turnsEnded, got.totals.failures, got.totals.sessions, got.totals.started], [1, 1, 0, 1, 0])
  assert.equal(got.projects[0]?.sessions[0]?.id, PARENT)
})

test("the trail says what each of a thread's facts was, and files it", () => {
  n = 0
  const got = facts(threadA()).map((f) => codexEvent(ID, f))
  const of = (event: string): Array<[string, string]> => got.filter((e) => e.hook_event_name === `Codex.${event}`).map((e) => [trailKind(e.hook_event_name, null), summarize(e)])
  assert.deepEqual(of('opened'), [['turn', 'Codex thread opened']])
  assert.deepEqual(of('turn_started')[0], ['turn', 'Turn started'])
  assert.deepEqual(of('said')[0], ['you', 'You: Fix the date parser.'])
  assert.deepEqual(of('asked'), [['need', 'Asked: Which year format?']])
  assert.deepEqual(of('answered'), [['need', 'You answered: Four digits']])
  assert.deepEqual(of('ran')[0], ['tool', 'npm test'])
  assert.deepEqual(of('agent'), [['agent', 'parser_check started'], ['agent', 'parser_check finished']])
  assert.deepEqual(of('turn_ended'), [['turn', 'The parser takes four digit years.'], ['turn', 'Done. Shall I commit it?']])
  const one = (kind: CodexFact['kind'], data: Payload): [string, string] => {
    const e = codexEvent(ID, fact(kind, 1, data))
    return [trailKind(e.hook_event_name, null), summarize(e)]
  }
  assert.deepEqual(one('turn_stopped', { reason: 'interrupted' }), ['turn', 'Stopped by you'])
  assert.deepEqual(one('turn_ended', { error: 'boom', message: 'x' }), ['turn', 'Stopped on an error: boom'])
  assert.deepEqual(one('turn_ended', { error: null, message: null }), ['turn', 'Finished'])
  assert.deepEqual(one('said', { prompt: '' }), ['you', 'You sent a message with no words'])
  assert.deepEqual(one('asked', { questions: [] }), ['need', 'Asked you a question'])
  assert.deepEqual(one('answered', { ids: [], answer: null }), ['need', 'You answered a question'])
  assert.deepEqual(one('agent', { what: 'started', name: null }), ['agent', 'A helper started'])
})

test("a thread's detail counts its helpers, and a helper opens by its address", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-web-'))
  const store = new Store(':memory:')
  n = 0
  for (const f of facts(begun())) store.ingestCodex(PARENT, f, at(60))
  n = 0
  for (const f of facts([spawnedMeta(), started(), context(), command('npm test')])) store.ingestCodex(ONE, f, at(60))
  const app = createApp({ store, desktop: new DesktopIndex(null), token: 'test-token-0123456789abcdefghij', webRoot: dir, now: () => at(60) })
  try {
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve))
    const get = async <T>(p: string): Promise<T> => (await (await fetch(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}${p}`)).json()) as T
    assert.deepEqual((await get<Inbox>('/api/inbox')).rows.map((r) => [r.id, r.subagents]), [[PARENT, 1]])
    assert.equal((await get<Detail>(`/api/sessions/${PARENT}`)).row.subagents, 1)
    assert.equal((await get<Detail>(`/api/sessions/${ONE}`)).row.title, 'parser_check')
  } finally {
    await app.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---------- the loop ----------

const DAY = 24 * HOUR
const NOW = at(3600)
const pad = (v: number): string => String(v).padStart(2, '0')

// A sessions folder of made-up rollouts, each under the day its thread was opened, and loops on it.
function sessions(today = NOW) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-loop-'))
  return {
    put(daysAgo: number, id: string, lines: string[]): string {
      const now = new Date(today)
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo)
      const folder = path.join(dir, String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()))
      fs.mkdirSync(folder, { recursive: true })
      const file = path.join(folder, `rollout-2026-12-22T00-00-00-${id}.jsonl`)
      fs.writeFileSync(file, lines.join('\n') + '\n')
      return file
    },
    loop(over: Partial<CodexLanesOptions> = {}) {
      const store = new Store(':memory:')
      const tail = createTail()
      return { store, tail, ...createCodexLanes({ store, dir, tail, now: () => today, touchedAt: () => today, ...over }) }
    },
    end: (): void => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

test('a thread opened weeks ago and touched now is read; one touched over two days ago is not', () => {
  const f = sessions()
  try {
    n = 0
    f.put(20, ONE, begun())
    n = 0
    f.put(30, TWO, begun())
    n = 0
    const stale = f.put(0, THREE, begun())
    // Further back than the journal keeps: not looked in.
    n = 0
    f.put(31, PARENT, begun())
    const l = f.loop({ touchedAt: (file) => (file === stale ? NOW - 49 * HOUR : NOW) })
    l.tick()
    assert.deepEqual([ONE, TWO, THREE, PARENT].map((id) => l.store.get(id)?.status), ['working', 'working', undefined, undefined])
    // A file that cannot be asked when it was touched is left.
    const none = f.loop({ touchedAt: () => null })
    none.tick()
    assert.equal(none.store.get(ONE), undefined)
  } finally {
    f.end()
  }
})

test('by itself the loop takes a rollout with an old modified time that was changed now', () => {
  const now = Date.now()
  const f = sessions(now)
  try {
    n = 0
    const file = f.put(0, ONE, begun())
    const long = new Date(now - 10 * DAY)
    fs.utimesSync(file, long, long)
    // The later of the modified and the change time, on the real clock. Windows leaves a rollout's
    // modified time at when it was made.
    const l = f.loop({ touchedAt: undefined, now: () => Date.now() })
    l.tick()
    assert.ok(l.tail.bytes() > 0)
  } finally {
    f.end()
  }
})

// A thread whose rollout is big: `commands` facts, and `mb` megabytes of lines nothing is taken from.
const big = (mb: number, commands: number): string[] => {
  n = 0
  const out = [meta(), started()]
  for (let i = 0; i < commands; i++) out.push(command(`echo ${i}`))
  for (let i = 0; i < mb * 100; i++) out.push(line('response_item', { type: 'reasoning', encrypted_content: 'x'.repeat(10_000) }))
  out.push(complete('Done.'))
  return out
}

// Turns of the loop after the first, until every thread has had its end, with what each turn cost.
async function carried(l: { store: Store; tail: ReturnType<typeof createTail> }, ids: string[]): Promise<Array<[bytes: number, facts: number]>> {
  const turns: Array<[number, number]> = []
  for (let i = 0; i < 50 && !ids.every((id) => l.store.get(id)?.need?.kind === 'turn_end'); i++) {
    const bytes = l.tail.bytes()
    const events = l.store.stats().events
    await new Promise((resolve) => setImmediate(resolve))
    turns.push([l.tail.bytes() - bytes, l.store.stats().events - events])
  }
  return turns
}

test('one turn reads a bounded amount over all the rollouts, and the rest is carried on', async () => {
  const f = sessions()
  try {
    for (const id of [ONE, TWO, THREE]) f.put(0, id, big(3, 1))
    let told = 0
    const l = f.loop({ onChange: () => told++ })
    l.tick()
    assert.ok(l.tail.bytes() <= CODEX_BYTES + STEP_BYTES, `first turn read ${l.tail.bytes()}`)
    assert.ok([ONE, TWO, THREE].some((id) => l.store.get(id)?.need?.kind !== 'turn_end'))
    const turns = await carried(l, [ONE, TWO, THREE])
    assert.ok(turns.length > 0 && turns.every(([bytes]) => bytes <= CODEX_BYTES + STEP_BYTES), JSON.stringify(turns))
    assert.deepEqual([ONE, TWO, THREE].map((id) => l.store.get(id)?.need?.kind), ['turn_end', 'turn_end', 'turn_end'])
    assert.ok(told > 1)
  } finally {
    f.end()
  }
})

test('one turn journals a bounded number of facts over all the rollouts, and loses none', async () => {
  const f = sessions()
  try {
    for (const id of [ONE, TWO, THREE]) f.put(0, id, big(0, CODEX_FACTS + 100))
    const l = f.loop()
    l.tick()
    assert.equal(l.store.stats().events, CODEX_FACTS)
    const turns = await carried(l, [ONE, TWO, THREE])
    assert.ok(turns.every(([, count]) => count <= CODEX_FACTS), JSON.stringify(turns))
    // The opening, the turn, every command and the end, of each.
    assert.equal(l.store.stats().events, 3 * (CODEX_FACTS + 103))
  } finally {
    f.end()
  }
})

test("Codex's reviewer is stepped once, and not again when it grows", async () => {
  const f = sessions()
  try {
    n = 0
    const file = f.put(0, ONE, [...threadD(), ...Array.from({ length: 300 }, () => line('response_item', { type: 'reasoning', encrypted_content: 'x'.repeat(10_000) }))])
    assert.ok(fs.statSync(file).size > 3_000_000)
    const l = f.loop()
    assert.equal(l.tick(), false)
    assert.deepEqual([l.tail.reads(), l.tail.bytes()], [1, STEP_BYTES])
    fs.appendFileSync(file, complete('More.') + '\n')
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(l.tick(), false)
    assert.deepEqual([l.tail.reads(), l.tail.bytes(), l.store.stats().events], [1, STEP_BYTES, 0])
  } finally {
    f.end()
  }
})

test('the loop says once that a thread went still in a turn, and nothing of one between turns', () => {
  const between = sessions()
  const within = sessions()
  try {
    n = 0
    between.put(0, ONE, [...begun(), complete('Done.')])
    n = 0
    within.put(0, TWO, begun())
    let now = at(60)
    const done = between.loop({ now: () => now, touchedAt: () => now })
    const open = within.loop({ now: () => now, touchedAt: () => now })
    assert.deepEqual([done.tick(), open.tick()], [true, true])
    now = at(60) + 3 * HOUR
    assert.deepEqual([done.tick(), open.tick()], [false, true])
    assert.equal(open.tick(), false)
  } finally {
    between.end()
    within.end()
  }
})

// Lines nothing is taken from, ten thousand bytes each.
const noise = (mb: number): string[] => Array.from({ length: mb * 100 }, () => line('response_item', { type: 'reasoning', encrypted_content: 'x'.repeat(10_000) }))
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

test('after a start, a rollout is not shown until it has been read to its end', async () => {
  const f = sessions()
  try {
    // A question and its reply further down than one turn reads, then the turn's end.
    n = 0
    f.put(0, ONE, [meta(), started(), context(), said('Fix the date parser.'), asked('msg_q', [{ title: 'Which format?', options: null }]), ...noise(5), reply('msg_q', 'ISO'), ...noise(1), complete('Done.')])
    let told = 0
    const l = f.loop({ onChange: () => told++ })
    const groups = (loop: typeof l): string[] => buildInbox(l.store.all(), ctx(NOW, { unread: loop.unread() }), 1).rows.map((r) => r.group)
    l.tick()
    assert.equal(l.store.get(ONE)?.need?.kind, 'question')
    for (let i = 0; i < 50 && l.store.get(ONE)?.need?.kind !== 'turn_end'; i++) {
      assert.deepEqual([groups(l), told, [...l.unread()]], [[], 0, [ONE]])
      await turn()
    }
    assert.deepEqual([groups(l), told, l.unread().size], [['move'], 1, 0])
    // Started again, with every fact already journaled: still not shown until whole, and then told.
    let again = 0
    const second = f.loop({ store: l.store, onChange: () => again++ })
    assert.equal(second.tick(), false)
    assert.deepEqual([groups(second), again], [[], 0])
    for (let i = 0; i < 50 && second.unread().size; i++) await turn()
    assert.deepEqual([groups(second), again], [['move'], 1])
  } finally {
    f.end()
  }
})

const many = (i: number): string => `00000000-2222-7000-8000-${String(i).padStart(12, '0')}`

test('one turn opens a bounded number of rollouts, and the rest are carried on', async () => {
  const f = sessions()
  try {
    assert.equal(CODEX_OPENS, 50)
    const count = 3 * CODEX_OPENS
    for (let i = 0; i < count; i++) {
      n = 0
      f.put(0, many(i), begun())
    }
    const l = f.loop()
    l.tick()
    const opens = [l.tail.reads()]
    for (let i = 0; i < 20 && l.store.stats().sessions < count; i++) {
      const before = l.tail.reads()
      await turn()
      opens.push(l.tail.reads() - before)
    }
    assert.ok(opens.every((o) => o <= CODEX_OPENS), JSON.stringify(opens))
    assert.deepEqual([l.store.stats().sessions, l.unread().size], [count, 0])
  } finally {
    f.end()
  }
})

test("a step that reads nothing where there is said to be more ends the file's turn", async () => {
  const f = sessions()
  try {
    n = 0
    f.put(0, ONE, begun())
    let stuck = true
    let steps = 0
    const tail: Tail = {
      ...createTail(),
      step: () => {
        if (++steps > 100) throw new Error('the turn did not end')
        return { more: stuck, changed: false }
      },
    }
    f.loop({ tail }).tick()
    assert.equal(steps, 1)
    stuck = false
    await turn()
  } finally {
    f.end()
  }
})

test('a rollout not to be read is not asked again when it was touched', () => {
  const f = sessions()
  try {
    n = 0
    const file = f.put(0, ONE, threadD())
    let asks = 0
    const l = f.loop({
      touchedAt: (asked) => {
        if (asked === file) asks++
        return NOW
      },
    })
    l.tick()
    l.tick()
    assert.equal(asks, 1)
  } finally {
    f.end()
  }
})

test('a rollout that leaves the listing while it waits to be read on is let go, and the loop goes quiet', async () => {
  const f = sessions()
  try {
    n = 0
    const gone = f.put(0, ONE, big(6, 1))
    f.put(0, TWO, big(6, 1))
    const real = createTail()
    // Every turn of the loop asks the tail how much it has read.
    let turns = 0
    const tail: Tail = {
      ...real,
      bytes: () => {
        turns++
        return real.bytes()
      },
      follow: <S, R>(file: string, fold: Fold<S, R>) => real.follow(file, fold),
    }
    const l = f.loop({ tail })
    l.tick()
    fs.rmSync(gone)
    l.tick()
    for (let i = 0; i < 50 && l.store.get(TWO)?.need?.kind !== 'turn_end'; i++) await turn()
    assert.equal(l.store.get(TWO)?.need?.kind, 'turn_end')
    await turn()
    turns = 0
    for (let i = 0; i < 5; i++) await turn()
    assert.equal(turns, 0)
  } finally {
    f.end()
  }
})

test('a file is not read further than the turn can journal, so a dense one loses no command', async () => {
  const f = sessions()
  try {
    const commands = 4000
    n = 0
    const lines = [meta(), started()]
    for (let i = 0; i < commands; i++) lines.push(command(`echo ${i}`), line('response_item', { type: 'reasoning', encrypted_content: 'x'.repeat(1000) }))
    lines.push(complete('Done.'))
    const file = f.put(0, ONE, lines)
    assert.ok(fs.statSync(file).size > CODEX_BYTES)
    const l = f.loop()
    l.tick()
    await carried(l, [ONE])
    // The opening, the turn, every command and the end.
    assert.equal(l.store.stats().events, commands + 3)
  } finally {
    f.end()
  }
})

test('a rollout whose modified time alone is recent is read', () => {
  // Fifty hours on, the change time (when the file was written here) is past the quiet window.
  const now = Date.now() + 50 * HOUR
  const f = sessions(now)
  try {
    n = 0
    const file = f.put(0, ONE, begun())
    const later = new Date(now - HOUR)
    fs.utimesSync(file, later, later)
    const l = f.loop({ touchedAt: undefined })
    l.tick()
    assert.ok(l.tail.bytes() > 0)
  } finally {
    f.end()
  }
})

// The server started on a throwaway data folder, up to the line that says what it reads of Codex.
// A port that is taken ends it, and the next is tried.
async function codexLine(codexDir: string, data: string): Promise<string> {
  const main = fileURLToPath(new URL('../src/main.ts', import.meta.url))
  for (let port = 7750; port < 7760; port++) {
    const env = { ...process.env, CENTIMANUS_DATA: data, CENTIMANUS_PORT: String(port), CENTIMANUS_CODEX_DIR: codexDir, CENTIMANUS_DESKTOP_DIR: '' }
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', main], { env, stdio: ['ignore', 'pipe', 'ignore'] })
    const closed = new Promise<void>((resolve) => child.on('close', () => resolve()))
    let out = ''
    const found = await new Promise<string | null>((resolve) => {
      child.stdout.on('data', (chunk) => {
        out += String(chunk)
        const m = /^codex +(.*)$/m.exec(out)
        if (m?.[1]) resolve(m[1].trim())
      })
      void closed.then(() => resolve(null))
    })
    child.kill()
    await closed
    if (found !== null) return found
  }
  throw new Error('no port from 7750 to 7759 was free')
}

test('the server says at start that it reads lanes and threads', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-start-'))
  try {
    const rollouts = path.join(dir, 'sessions')
    assert.equal(await codexLine(rollouts, path.join(dir, 'data')), `lanes and threads read from ${rollouts}`)
    assert.equal(await codexLine('', path.join(dir, 'data')), 'lanes and threads not read (CENTIMANUS_CODEX_DIR is empty)')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
})
