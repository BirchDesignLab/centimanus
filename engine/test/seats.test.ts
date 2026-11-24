import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { claudeArgs, claudeResult } from '../src/seats/claude.ts'
import { codexArgs, codexResult, dropNulls, strictify } from '../src/seats/codex.ts'
import { runProcess, seatEnv } from '../src/seats/proc.ts'
import type { ProcResult } from '../src/seats/proc.ts'
import type { SeatRequest } from '../src/seats/types.ts'

// No test here starts a vendor's CLI. The process tests start Node itself.

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engine-seat-'))
const req = (over: Partial<SeatRequest> = {}): SeatRequest => ({ label: 'review', prompt: 'p', cwd: 'C:/repo', writable: true, extraDirs: [], outDir: 'C:/out', timeoutMs: 60_000, ...over })
const ran = (stdout: string, over: Partial<ProcResult> = {}): ProcResult => ({ code: 0, stdout, stderr: '', timedOut: false, started: true, ms: 1200, ...over })
const jsonl = (...events: unknown[]) => events.map((e) => JSON.stringify(e)).join('\n') + '\n'

test("a seat's environment has none of the launching session's agent variables", () => {
  const from = { PATH: '/bin', HOME: '/home/x', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', OPENAI_API_KEY: 'k', CODEX_HOME: '/c', claude_lower: 'x' }
  assert.deepEqual(seatEnv([], from), { PATH: '/bin', HOME: '/home/x' })
  assert.deepEqual(seatEnv(['CODEX_HOME'], from), { PATH: '/bin', HOME: '/home/x', CODEX_HOME: '/c' })
})

test('a seat is not started through a shell: shell syntax in an argument arrives as it is', async () => {
  const odd = 'a & b | c > d "q" %PATH% $HOME `x` ; echo'
  const r = await runProcess(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', odd], { cwd: tmp(), env: process.env, input: '', timeoutMs: 20_000 })
  assert.equal(r.code, 0)
  assert.equal(r.stdout, odd)
})

test("a seat's output is in its file as it arrives, not only at the end", async () => {
  const dir = tmp()
  const outFile = path.join(dir, 'events.jsonl')
  const seen: string[] = []
  let pid = 0
  const code = 'process.stdout.write("first\\n"); setTimeout(() => process.stdout.write("second\\n"), 400)'
  const r = await runProcess(process.execPath, ['-e', code], {
    cwd: dir, env: process.env, input: '', timeoutMs: 20_000, outFile,
    onStart: (p) => (pid = p),
    onStdout: () => seen.push(fs.readFileSync(outFile, 'utf8')),
  })
  assert.equal(seen[0], 'first\n', 'the file held the first line while the process was still running')
  assert.equal(fs.readFileSync(outFile, 'utf8'), 'first\nsecond\n')
  assert.equal(r.started, true)
  assert.ok(pid > 0)
})

test('a program that cannot be started says so', async () => {
  const r = await runProcess(path.join(tmp(), 'no-such-program'), [], { cwd: tmp(), env: process.env, input: '', timeoutMs: 20_000 })
  assert.equal(r.started, false)
  assert.equal(r.code, null)
})

test('a process past its time is ended and marked', async () => {
  const r = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: tmp(), env: process.env, input: '', timeoutMs: 300 })
  assert.equal(r.timedOut, true)
})

test('the Claude seat: lean by default, the prompt never in the arguments, no effort for Haiku', () => {
  const a = claudeArgs(req({ model: 'opus', effort: 'high', schema: { type: 'object' }, extraDirs: ['C:/w'] }), {}, 'sess-1')
  assert.deepEqual(a.slice(0, 5), ['-p', '--model', 'opus', '--effort', 'high'])
  assert.ok(a.includes('--strict-mcp-config') && a.includes('--setting-sources'))
  assert.equal(a[a.indexOf('--permission-mode') + 1], 'auto')
  assert.equal(a[a.indexOf('--add-dir') + 1], 'C:/w')
  assert.equal(a[a.indexOf('--session-id') + 1], 'sess-1')
  assert.equal(a[a.indexOf('--json-schema') + 1], '{"type":"object"}')
  assert.ok(!a.includes('p'), 'the prompt goes on standard input')
  const haiku = claudeArgs(req({ model: 'haiku', effort: 'high' }), { lean: false, permissionMode: 'plan' }, 's')
  assert.ok(!haiku.includes('--effort') && !haiku.includes('--strict-mcp-config'))
  assert.equal(haiku[haiku.indexOf('--permission-mode') + 1], 'plan')
  assert.equal(claudeArgs(req({ writable: false }), {}, 's').at(claudeArgs(req({ writable: false }), {}, 's').indexOf('--tools') + 1), 'Bash,Read,Glob,Grep')
})

test("the Claude seat's result: the answer, usage across models, and refused commands counted", () => {
  const result = {
    type: 'result', is_error: false, result: '{"n":1}', structured_output: { n: 1 }, total_cost_usd: 0.0123,
    modelUsage: { a: { inputTokens: 10, outputTokens: 4, cacheReadInputTokens: 100, cacheCreationInputTokens: 30 }, b: { inputTokens: 2, outputTokens: 1 } },
    permission_denials: [{ tool_name: 'Bash' }, { tool_name: 'Bash' }],
  }
  const r = claudeResult(ran(jsonl({ type: 'system' }, result)), req({ schema: {} }), 'sess-1')
  assert.equal(r.ok, true)
  assert.deepEqual(r.output, { n: 1 })
  assert.deepEqual(r.usage, { input: 12, output: 5, cacheRead: 100, cacheWrite: 30 })
  assert.equal(r.costUsd, 0.0123)
  // A seat that was refused a command did not simply succeed: the count goes with the result.
  assert.equal(r.denials, 2)
  assert.equal(r.session, 'sess-1')
})

test("the Claude seat's result: no result line is a failure with usage unknown", () => {
  const died = claudeResult(ran(jsonl({ type: 'system' }), { code: 1, stderr: 'boom' }), req(), 's')
  assert.equal(died.ok, false)
  assert.equal(died.usage, null)
  assert.match(String(died.error), /exited 1 with no result: boom/)
  assert.match(String(claudeResult(ran('', { timedOut: true }), req(), 's').error), /timed out after 60s/)
  assert.match(String(claudeResult(ran('', { started: false, code: null, stderr: 'ENOENT' }), req(), 's').error), /could not be started/)
  const refused = claudeResult(ran(jsonl({ type: 'result', is_error: true, result: 'limit reached', usage: { input_tokens: 3, output_tokens: 0 } })), req(), 's')
  assert.equal(refused.ok, false)
  assert.equal(refused.error, 'limit reached')
  assert.deepEqual(refused.usage, { input: 3, output: 0, cacheRead: 0, cacheWrite: 0 })
})

test('the Codex seat: its arguments, and input counted net of the cached part', () => {
  const a = codexArgs(req({ model: 'gpt-x', effort: 'max', writable: false, extraDirs: ['C:/w'] }), 'C:/out/last.json', 'C:/out/schema.json')
  assert.deepEqual(a, ['exec', '-m', 'gpt-x', '-c', 'model_reasoning_effort="xhigh"', '--sandbox', 'read-only', '-C', 'C:/repo', '--color', 'never', '--skip-git-repo-check', '--add-dir', 'C:/w', '--json', '--output-schema', 'C:/out/schema.json', '-o', 'C:/out/last.json', '-'])
  const out = jsonl({ type: 'thread.started', thread_id: 't-1' }, { type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 900, output_tokens: 50 } })
  const r = codexResult(ran(out), '{"ok":true,"note":null}', req({ schema: { type: 'object', properties: { ok: {}, note: {} }, required: ['ok'] } }))
  assert.equal(r.ok, true)
  assert.deepEqual(r.output, { ok: true })
  assert.equal(r.session, 't-1')
  assert.deepEqual(r.usage, { input: 100, cacheRead: 900, cacheWrite: 0, output: 50 })
  assert.equal(r.costUsd, null)
})

// The launch probe's two seats, 11-24-26, kept by scripts/probes/engine-launch-fixture.mjs. The
// fixture lives with the server's, since both sides read it.
const launch = (name: string): string => fs.readFileSync(new URL(`../../server/test/fixtures/engine-launch/${name}`, import.meta.url), 'utf8')

test("the launch probe's seats: Codex's gross input is split into net and cached, Claude's is counted across models", () => {
  const codex = codexResult(ran(launch('codex.jsonl')), 'free text', req())
  // 34,266 gross, of which 16,896 cached: 17,370 not cached.
  assert.deepEqual(codex.usage, { input: 17_370, cacheRead: 16_896, cacheWrite: 0, output: 144 })
  assert.equal(codex.costUsd, null, 'Codex reports no price')
  const claude = claudeResult(ran(launch('claude.jsonl')), req(), 's')
  assert.deepEqual(claude.usage, { input: 4, cacheWrite: 9_273, cacheRead: 8_644, output: 708 })
  assert.equal(claude.costUsd, 0.00229544)
  assert.equal(claude.denials, 0)
})

test("the Codex seat's result: a failed turn, a missing last message, and usage unknown", () => {
  const failed = codexResult(ran(jsonl({ type: 'thread.started', thread_id: 't' }, { type: 'turn.failed', error: { message: 'usage limit' } })), null, req())
  assert.equal(failed.ok, false)
  assert.match(String(failed.error), /codex failed: .*usage limit/)
  assert.equal(failed.usage, null)
  assert.equal(codexResult(ran(''), null, req()).error, 'codex wrote no last message')
  assert.equal(codexResult(ran(''), 'not json', req({ schema: {} })).error, 'the last message is not valid JSON')
  assert.equal(codexResult(ran(''), 'free text', req()).output, 'free text')
})

test('a schema written for Claude is made strict for Codex, and the nulls it adds are dropped again', () => {
  const schema = { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string', enum: ['x'] }, c: { type: 'array', items: { type: 'object', properties: { d: { type: 'number' } } } } }, required: ['a'] }
  const s = strictify(schema)
  assert.deepEqual(s.required, ['a', 'b', 'c'])
  assert.equal(s.additionalProperties, false)
  assert.deepEqual(s.properties.b, { type: ['string', 'null'], enum: ['x', null] })
  assert.deepEqual(s.properties.c.items.required, ['d'])
  assert.deepEqual(dropNulls({ a: 'v', b: null, c: [{ d: null }] }, schema), { a: 'v', c: [{}] })
})

test('a process the engine ends is ended and says so', async () => {
  const stopper = new AbortController()
  let pid = 0
  const running = runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: tmp(), env: process.env, input: '', timeoutMs: 60_000, signal: stopper.signal, onStart: (p) => (pid = p) })
  await new Promise((done) => setTimeout(done, 300))
  stopper.abort()
  const r = await running
  assert.equal(r.aborted, true)
  assert.equal(r.unended, false)
  assert.equal(r.pid, pid)
  assert.throws(() => process.kill(pid, 0), 'the process is gone')
  // What the seats make of it.
  assert.equal(claudeResult(r, req(), 's').error, 'ended by the engine')
  assert.match(String(codexResult({ ...r, unended: true }, null, req()).error), new RegExp(`could not end it: process ${pid} may still be running`))
})
