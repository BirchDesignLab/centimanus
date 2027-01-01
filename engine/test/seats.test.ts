import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import { run } from '../src/runtime.ts'
import { claudeArgs, claudeResult, claudeSeat } from '../src/seats/claude.ts'
import { codexArgs, codexResult, codexSeat, dropNulls, readRollout, readWindowsSandbox, strictify, windowsSandboxOf } from '../src/seats/codex.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { Beat } from '../src/seats/heartbeat.ts'
import { hider, makeTaskkill, runProcess, seatEnv, which } from '../src/seats/proc.ts'
import type { ProcOptions, ProcResult } from '../src/seats/proc.ts'
import type { SignIn, SignInOptions } from '../src/seats/room.ts'
import type { SeatRequest } from '../src/seats/types.ts'

// No test here starts a vendor's CLI. The process tests start Node itself.

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engine-seat-'))
const req = (over: Partial<SeatRequest> = {}): SeatRequest => ({ label: 'review', prompt: 'p', cwd: 'C:/repo', writable: true, extraDirs: [], outDir: 'C:/out', timeoutMs: 60_000, ...over })
const ran = (stdout: string, over: Partial<ProcResult> = {}): ProcResult => ({ code: 0, stdout, stderr: '', timedOut: false, started: true, ms: 1200, ...over })
const jsonl = (...events: unknown[]) => events.map((e) => JSON.stringify(e)).join('\n') + '\n'

test('a bound on output ends the process while it prints, and nothing after it is kept or written', async () => {
  const dir = tmp()
  const code = "const kb = 'x'.repeat(1000)\nlet n = 0\nsetInterval(() => { process.stdout.write(kb); process.stderr.write(kb); n++ }, 1)"
  const outFile = path.join(dir, 'out')
  const r = await runProcess(process.execPath, ['-e', code], { cwd: dir, env: process.env, input: '', timeoutMs: 60_000, endWaitMs: 30_000, maxOutput: 20_000, outFile })
  assert.deepEqual([r.tooMuch, r.timedOut, r.unended], [true, false, false])
  assert.ok(r.stdout.length + r.stderr.length <= 20_000)
  assert.equal(fs.readFileSync(outFile, 'utf8'), r.stdout)
  // Bytes are counted, and up to the bound all is as it was.
  const at = (max: number) => runProcess(process.execPath, ['-e', "process.stdout.write('\u00e9'.repeat(10))"], { cwd: dir, env: process.env, input: '', timeoutMs: 60_000, maxOutput: max })
  const fits = await at(20)
  assert.deepEqual([fits.code, fits.stdout, 'tooMuch' in fits], [0, '\u00e9'.repeat(10), false])
  assert.equal((await at(19)).tooMuch, true)
})

test("dropping Claude's token from a Codex status check never reads its value", () => {
  const from = { CODEX_HOME: '/c', get CLAUDE_CODE_OAUTH_TOKEN(): string { throw new Error('read the token') } }
  assert.deepEqual(seatEnv(['CODEX_HOME'], from), { CODEX_HOME: '/c' })
})

test("a seat's environment has none of the launching session's agent variables", () => {
  const from = { PATH: '/bin', HOME: '/home/x', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', OPENAI_API_KEY: 'k', CODEX_HOME: '/c', claude_lower: 'x' }
  assert.deepEqual(seatEnv([], from), { PATH: '/bin', HOME: '/home/x' })
  assert.deepEqual(seatEnv(['CODEX_HOME'], from), { PATH: '/bin', HOME: '/home/x', CODEX_HOME: '/c' })
})

test('on Windows the first .exe on PATH wins over earlier npm shims', (t) => {
  const npm = tmp()
  const first = tmp()
  const last = tmp()
  for (const ext of ['', '.cmd', '.ps1']) fs.writeFileSync(path.join(npm, 'tool' + ext), '')
  for (const dir of [first, last]) fs.writeFileSync(path.join(dir, 'tool.exe'), '')
  t.mock.property(process, 'platform', 'win32')
  t.mock.property(process, 'env', { PATH: [npm, first, last].join(path.delimiter), PATHEXT: '.cmd;.ps1;.exe' })
  assert.equal(which('tool'), path.join(first, 'tool.exe'))
})

test('on Windows a shim alone cannot start without a shell', (t) => {
  const dir = tmp()
  t.mock.property(process, 'platform', 'win32')
  t.mock.property(process, 'env', { PATH: dir, PATHEXT: '.CMD;.BAT;.EXE' })
  for (const name of ['one.CMD', 'two.BAT', 'three']) {
    const file = path.join(dir, name)
    fs.writeFileSync(file, '')
    const cli = path.parse(name).name
    assert.throws(() => which(cli), (e: Error) => {
      assert.ok(e.message.includes(file))
      assert.match(e.message, /cannot start.*without a shell/i)
      assert.ok(e.message.includes(`${cli}.exe on PATH`))
      return true
    })
  }
})

test('outside Windows only the extensionless program is looked up', (t) => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'tool.exe'), '')
  t.mock.property(process, 'platform', 'linux')
  t.mock.property(process, 'env', { PATH: dir, PATHEXT: '.exe' })
  assert.throws(() => which('tool'), /not found on PATH/)
  const file = path.join(dir, 'tool')
  fs.writeFileSync(file, '')
  assert.equal(which('tool'), file)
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
  assert.equal(claudeArgs(req({ writable: false }), {}, 's').at(claudeArgs(req({ writable: false }), {}, 's').indexOf('--tools') + 1), 'Read,Glob,Grep')
  // --tools says nothing of a tool server's, so a read-only seat is given none of the person's, whatever the context.
  for (const lean of [true, false]) assert.equal(claudeArgs(req({ writable: false }), { lean }, 's').filter((x) => x === '--strict-mcp-config').length, 1, String(lean))
  assert.ok(!claudeArgs(req({ writable: false }), { lean: false }, 's').includes('--setting-sources'), 'and the rest of its context stays')
  assert.ok(!claudeArgs(req({ writable: false, web: true }), { lean: false }, 's').includes('--strict-mcp-config'), 'the reader with the web has what it had')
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

// A Claude usage refusal (#101). The event's shape is Claude Code's documented SDKRateLimitEvent (the
// Agent SDK TypeScript reference, read 12-18-26): `rate_limit_info.status` is "allowed",
// "allowed_warning" or "rejected", with `resetsAt`; `errorCode: "credits_required"` is a rejection
// that "cannot continue until the user buys usage credits", which no wait clears. The fields beside
// `status` are as captured on allowed events (scripts/probes/window-costs.mjs, 12-14-26, seconds).
// No rejected event has been captured: making one would spend a window. The result's own text is
// not read, as its words are not documented.
test("the Claude seat's result: a call its usage limit refused carries the wall and the reset it named, and nothing else does", () => {
  const info = { resetsAt: 1797278400, rateLimitType: 'five_hour', overageStatus: 'rejected', isUsingOverage: false, unifiedWindows: { five_hour: { utilization: 1, resetsAt: 1797278400, status: 'rejected' }, seven_day: { utilization: 0.71, resetsAt: 1797534000, status: 'allowed' } } }
  const event = (status: string, more: object = {}) => ({ type: 'rate_limit_event', rate_limit_info: { status, ...info, ...more }, uuid: 'u', session_id: 's' })
  const failed = { type: 'result', subtype: 'success', is_error: true, result: 'whatever the words are' }
  const wall = claudeResult(ran(jsonl({ type: 'system' }, event('rejected'), failed)), req(), 's')
  assert.equal(wall.ok, false)
  assert.deepEqual(wall.wall, { until: 1797278400 * 1000 })
  assert.equal(wall.limits?.windows[0]?.usedPercent, 100, "the windows are read from the event as from any other")
  // A rejection with no reset named is a wall all the same; when to try again is the figures'.
  assert.deepEqual(claudeResult(ran(jsonl(event('rejected', { resetsAt: undefined }), failed)), req(), 's').wall, { until: null })
  // A call that failed with no rejection, one asked to buy credits, and one that went on: no wall.
  assert.equal(claudeResult(ran(jsonl(event('allowed'), failed)), req(), 's').wall, undefined)
  assert.equal(claudeResult(ran(jsonl(event('allowed_warning'), failed)), req(), 's').wall, undefined)
  assert.equal(claudeResult(ran(jsonl(event('rejected', { errorCode: 'credits_required' }), failed)), req(), 's').wall, undefined)
  const went = claudeResult(ran(jsonl(event('rejected'), { type: 'result', subtype: 'success', is_error: false, result: 'done' })), req(), 's')
  assert.equal(went.ok, true)
  assert.equal(went.wall, undefined)
  // The last event is the one that counts: allowed again after a rejection is no wall.
  assert.equal(claudeResult(ran(jsonl(event('rejected'), event('allowed'), failed)), req(), 's').wall, undefined)
})

// scripts/probes/two-results.mjs, 12-18-26, Claude Code 2.1.331 on Haiku: the seat started a command in
// the background and answered; when the command ended Claude Code woke it and it answered again.
test("the Claude seat's result: a call that wrote two results keeps both answers in order, and the call's usage from the last (#74)", () => {
  const stdout = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'claude', 'two-results.jsonl'), 'utf8')
  const r = claudeResult(ran(stdout), req(), 's')
  assert.equal(r.ok, true)
  assert.equal(r.output, 'FIRST ANSWER: started.\n\nSECOND ANSWER: noted.')
  assert.equal(r.results, 2)
  // Each result's modelUsage is the call's so far: the last one's is the whole call's.
  assert.deepEqual(r.usage, { input: 8, output: 155, cacheRead: 15111, cacheWrite: 8088 })
  assert.equal(r.costUsd, 0.00184701)
  // With a schema, the answer is the prompt's, not the follow-up's.
  const lines = stdout.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
  const shaped = lines.map((e) => (e.type !== 'result' ? e : e.origin ? { ...e, result: 'a note' } : { ...e, result: '{"n":1}', structured_output: { n: 1 } }))
  assert.deepEqual(claudeResult(ran(jsonl(...shaped)), req({ schema: {} }), 's').output, { n: 1 })
  // One result: no count, the answer as it was.
  const one = claudeResult(ran(jsonl(...lines.filter((e) => !(e.type === 'result' && e.origin)))), req(), 's')
  assert.equal(one.output, 'FIRST ANSWER: started.')
  assert.equal(one.results, undefined)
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

test('the Codex seat never asks for approval, writable or read-only: the sandbox is the limit', () => {
  for (const writable of [true, false]) {
    const a = codexArgs(req({ writable }), 'C:/out/last.json', null)
    const pairs = a.flatMap((v, i) => (v === '-c' ? [a[i + 1]] : []))
    assert.ok(pairs.includes('approval_policy="never"'), `writable=${writable}: ${a.join(' ')}`)
    assert.equal(a[a.indexOf('--sandbox') + 1], writable ? 'workspace-write' : 'read-only')
  }
})

test('the Codex seat searches the web live only for a read-only call that may read the web; one that may also write is refused; otherwise never, whatever the developer\'s config says', () => {
  const search = (a: string[]): string[] => a.flatMap((v, i) => (v === '-c' && String(a[i + 1]).startsWith('web_search=') ? [a[i + 1] as string] : []))
  assert.deepEqual(search(codexArgs(req({ writable: true }), 'C:/out/last.json', null)), ['web_search="disabled"'])
  assert.deepEqual(search(codexArgs(req({ writable: true, web: false }), 'C:/out/last.json', null)), ['web_search="disabled"'])
  assert.throws(() => codexArgs(req({ writable: true, web: true }), 'C:/out/last.json', null), /may not also write \(#113\)/)
  const reader = codexArgs(req({ writable: false, web: true }), 'C:/out/last.json', null)
  assert.deepEqual(search(reader), ['web_search="live"'], 'a read-only seat may read the web')
  assert.equal(reader[reader.indexOf('--sandbox') + 1], 'read-only')
})

const CODEX_LEAN = ['--ignore-user-config', '--disable', 'plugins', '--disable', 'apps', '--disable', 'multi_agent', '--disable', 'computer_use', '--disable', 'browser_use']

test("the Codex seat is lean by default, as Claude's is: the user's config and its extras left out; default context keeps them; web search pinned either way (#99)", () => {
  const search = (a: string[]): string[] => a.flatMap((v, i) => (v === '-c' && String(a[i + 1]).startsWith('web_search=') ? [a[i + 1] as string] : []))
  const leanOf = (a: string[]): string[] => a.flatMap((v, i) => (v === '--ignore-user-config' ? [v] : v === '--disable' ? [v, a[i + 1] as string] : []))
  for (const o of [undefined, {}, { lean: true }]) {
    const a = codexArgs(req(), 'C:/out/last.json', null, o)
    assert.deepEqual(leanOf(a), CODEX_LEAN, JSON.stringify(o))
    // --ignore-user-config drops the config's `web_search = "live"`, and the pin is still sent.
    assert.deepEqual(search(a), ['web_search="disabled"'], JSON.stringify(o))
    assert.deepEqual(search(codexArgs(req({ writable: false, web: true }), 'C:/out/last.json', null, o)), ['web_search="live"'], JSON.stringify(o))
  }
  const plain = codexArgs(req(), 'C:/out/last.json', null, { lean: false })
  assert.deepEqual(leanOf(plain), [], 'default context: the user config and its features load')
  assert.deepEqual(search(plain), ['web_search="disabled"'])
  assert.deepEqual(search(codexArgs(req({ writable: false, web: true }), 'C:/out/last.json', null, { lean: false })), ['web_search="live"'])
  // The working folder, the extra folders and the sign-in are not the config's: lean keeps them.
  const lean = codexArgs(req({ extraDirs: ['C:/w'] }), 'C:/out/last.json', null)
  assert.equal(lean[lean.indexOf('-C') + 1], 'C:/repo')
  assert.equal(lean[lean.indexOf('--add-dir') + 1], 'C:/w')
})

test("a lean Codex seat keeps the config's Windows sandbox, the one setting without which it can run no command (#99)", () => {
  // scripts/probes/codex-refusal.mjs, 12-18-26: lean without it, `git status` was "blocked by policy".
  const toml = 'model = "x"\n[desktop]\nsandbox = "nope"\n[windows]\n# the one that counts\nsandbox = "elevated" # set up once\n[tui]\n'
  assert.equal(windowsSandboxOf(toml), 'elevated')
  assert.equal(windowsSandboxOf('[windows]\n'), null)
  assert.equal(windowsSandboxOf('sandbox = "elevated"\n'), null, 'outside [windows] it is not this setting')
  assert.equal(windowsSandboxOf('[windows]\nsandbox = "a b"\n'), null, 'a value that is not a plain word is not sent')
  const sandbox = (a: string[]): string[] => a.flatMap((v, i) => (v === '-c' && String(a[i + 1]).startsWith('windows.sandbox=') ? [a[i + 1] as string] : []))
  assert.deepEqual(sandbox(codexArgs(req(), 'C:/out/last.json', null, { windowsSandbox: 'elevated' })), ['windows.sandbox="elevated"'])
  assert.deepEqual(sandbox(codexArgs(req(), 'C:/out/last.json', null, { windowsSandbox: null })), [])
  assert.deepEqual(sandbox(codexArgs(req(), 'C:/out/last.json', null, { lean: false, windowsSandbox: 'elevated' })), [], 'default context reads the config itself')
  const home = tmp()
  fs.writeFileSync(path.join(home, 'config.toml'), toml)
  assert.equal(readWindowsSandbox(home), 'elevated')
  assert.equal(readWindowsSandbox(path.join(home, 'missing')), null)
})

test('the Codex seat runs lean unless told otherwise, and says so in the argv it keeps (#99)', async () => {
  for (const [o, flags] of [[{}, true], [{ lean: true }, true], [{ lean: false }, false]] as const) {
    const outDir = tmp()
    let got: string[] = []
    await codexSeat({ ...o, windowsSandbox: 'elevated', bin: 'codex', proc: async (_cmd, args) => { got = args; return ran('') } }).run(req({ outDir, cwd: outDir }))
    assert.equal(got.includes('--ignore-user-config'), flags, JSON.stringify(o))
    assert.equal(got.includes('windows.sandbox="elevated"'), flags, JSON.stringify(o))
    const kept = JSON.parse(fs.readFileSync(path.join(outDir, 'argv.json'), 'utf8')) as string[]
    assert.equal(kept.includes('--ignore-user-config'), flags, JSON.stringify(o))
  }
})

test('the Codex seat: its arguments, and input counted net of the cached part', () => {
  const a = codexArgs(req({ model: 'gpt-x', effort: 'max', writable: false, extraDirs: ['C:/w'] }), 'C:/out/last.json', 'C:/out/schema.json')
  assert.deepEqual(a, ['exec', '-m', 'gpt-x', '-c', 'model_reasoning_effort="xhigh"', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', ...CODEX_LEAN, '--sandbox', 'read-only', '-C', 'C:/repo', '--color', 'never', '--skip-git-repo-check', '--add-dir', 'C:/w', '--json', '--output-schema', 'C:/out/schema.json', '-o', 'C:/out/last.json', '-'])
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
  // RP-2 (#2): nor does it report the commands it refused: not known, not 0.
  assert.equal(codex.denials, null)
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

// ---------- giving up on a process ----------
const ORPHAN = path.join(import.meta.dirname, 'fixtures', 'orphan.mjs')

// Watches an orphan: its grandchild's id as soon as it is printed, kept apart from the result; a
// promise that settles once the orphan itself has exited and the engine has heard it (no guess at
// how long hearing takes: under load it can be long after the system says the process is gone);
// and one that settles once the pipes the grandchild holds have closed.
function watchOrphan(): { opts: Pick<ProcOptions, 'onStdout' | 'onExit' | 'onClose'>; grandchild: () => number; exited: Promise<void>; closed: Promise<void> } {
  let head = ''
  let g = 0
  let heard = false
  let exited!: () => void
  let closed!: () => void
  const p = new Promise<void>((done) => (exited = done))
  const c = new Promise<void>((done) => (closed = done))
  return {
    opts: {
      onStdout: (d) => {
        if (g) return
        head += d
        const m = /grandchild (\d+)\n/.exec(head)
        if (!m) return
        g = Number(m[1])
        if (heard) exited()
      },
      onExit: () => {
        heard = true
        if (g) exited()
      },
      onClose: () => closed(),
    },
    grandchild: () => g,
    exited: p,
    closed: c,
  }
}

// Ends the grandchild a test left and waits for the pipes it held to close, so nothing of it
// outlives the test. Pipes that do not close in time fail the test; nothing expires in silence.
async function endGrandchild(w: ReturnType<typeof watchOrphan>): Promise<void> {
  const pid = w.grandchild()
  if (pid > 0) {
    try {
      process.kill(pid)
    } catch {
      // already gone
    }
  }
  let t: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, no) => (t = setTimeout(() => no(new Error(`the pipes grandchild ${pid} held did not close`)), 10_000)))
  try {
    await Promise.race([w.closed, late])
  } finally {
    clearTimeout(t)
  }
}

test('ended, with a grandchild that keeps the pipe: the engine gives up in time, and later output stays in its own file', async () => {
  const dir = tmp()
  const outFile = path.join(dir, 'events.jsonl')
  const stopper = new AbortController()
  const w = watchOrphan()
  void w.exited.then(() => stopper.abort())
  try {
    const t0 = Date.now()
    const r = await runProcess(process.execPath, [ORPHAN], { cwd: dir, env: process.env, input: '', timeoutMs: 600_000, outFile, signal: stopper.signal, endWaitMs: 300, ...w.opts })
    assert.ok(Date.now() - t0 < 5000, 'it did not wait for the pipe to close')
    assert.deepEqual([r.aborted, r.unended], [true, true])
    assert.ok(w.grandchild() > 0)
    // Another seat opens its file now: it may be handed the number the first file had.
    const other = path.join(dir, 'other.jsonl')
    const fd = fs.openSync(other, 'a')
    const before = fs.readFileSync(outFile, 'utf8').length
    await new Promise((done) => setTimeout(done, 400))
    fs.closeSync(fd)
    assert.equal(fs.readFileSync(other, 'utf8'), '', "none of the orphan's output landed in another file")
    assert.ok(fs.readFileSync(outFile, 'utf8').length > before, 'what it wrote after the give-up is in its own file')
  } finally {
    await endGrandchild(w)
  }
})

test('past its time, with a grandchild that keeps the pipe: the engine gives up in time, and does not signal the process that already exited', async () => {
  const dir = tmp()
  const kills: number[] = []
  const w = watchOrphan()
  let exitedAt = 0
  void w.exited.then(() => (exitedAt = Date.now()))
  try {
    // Its time is up once the orphan has exited, and not before: no guess at how long that takes.
    const r = await runProcess(process.execPath, [ORPHAN], { cwd: dir, env: process.env, input: '', timeoutMs: 600_000, overdue: w.exited, outFile: path.join(dir, 'events.jsonl'), endWaitMs: 300, kill: (p) => kills.push(p ?? 0), ...w.opts })
    assert.ok(exitedAt > 0)
    assert.ok(Date.now() - exitedAt < 5000, 'it did not wait for the pipe to close')
    assert.deepEqual([r.timedOut, r.unended], [true, true])
    assert.deepEqual(kills, [], 'a process id is not signalled once its process has exited: the id may name another by now')
  } finally {
    await endGrandchild(w)
  }
})

test('ended after it has exited, with a grandchild that keeps the pipe: nothing is signalled', async () => {
  const dir = tmp()
  const kills: number[] = []
  const stopper = new AbortController()
  const w = watchOrphan()
  void w.exited.then(() => stopper.abort())
  try {
    const r = await runProcess(process.execPath, [ORPHAN], { cwd: dir, env: process.env, input: '', timeoutMs: 600_000, signal: stopper.signal, endWaitMs: 300, kill: (p) => kills.push(p ?? 0), ...w.opts })
    assert.deepEqual([r.aborted, r.unended], [true, true])
    assert.deepEqual(kills, [])
  } finally {
    await endGrandchild(w)
  }
})

test('past its time and then ended as well: the process is ended once', async () => {
  const kills: number[] = []
  const stopper = new AbortController()
  let pid = 0
  let closed!: () => void
  const pipesClosed = new Promise<void>((done) => (closed = done))
  const running = runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
    cwd: tmp(), env: process.env, input: '', timeoutMs: 100, endWaitMs: 500, signal: stopper.signal, kill: (p) => kills.push(p ?? 0), onStart: (p) => (pid = p), onClose: () => closed(),
  })
  setTimeout(() => stopper.abort(), 300)
  const r = await running
  try {
    assert.deepEqual(kills, [pid])
    assert.deepEqual([r.timedOut, r.unended], [true, true])
  } finally {
    // The kill was only counted, so the process is still there: it is ended here, and its pipes
    // closing says it is gone.
    try {
      process.kill(pid)
    } catch {
      // already gone
    }
    let t: NodeJS.Timeout | undefined
    await Promise.race([pipesClosed, new Promise<never>((_, no) => (t = setTimeout(() => no(new Error(`process ${pid}'s pipes did not close`)), 10_000)))])
    clearTimeout(t)
  }
})

function fakeHelper() {
  return Object.assign(new EventEmitter(), { kill: mock.fn(() => true), unref: mock.fn() })
}

test('engine exit ends every open taskkill helper even if one kill throws', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const engine = new EventEmitter()
  const first = fakeHelper()
  const closed = fakeHelper()
  const last = fakeHelper()
  const helpers = [first, closed, last]
  const taskkill = makeTaskkill(() => helpers.shift()!, end => engine.on('exit', end))
  taskkill(101)
  taskkill(102)
  taskkill(103)
  assert.equal(engine.listenerCount('exit'), 1)
  closed.emit('close', 0)
  first.kill.mock.mockImplementation(() => { throw new Error('already gone') })
  assert.equal(last.unref.mock.callCount(), 1)
  assert.equal(last.kill.mock.callCount(), 0)
  engine.emit('exit')
  assert.equal(first.kill.mock.callCount(), 1)
  assert.equal(closed.kill.mock.callCount(), 0)
  assert.equal(last.kill.mock.callCount(), 1)
})

test('engine exit with no taskkill helpers does nothing', () => {
  const engine = new EventEmitter()
  const start = mock.fn(fakeHelper)
  makeTaskkill(start, end => engine.on('exit', end))
  engine.emit('exit')
  assert.equal(start.mock.callCount(), 0)
})

test('a taskkill helper still has ten seconds while the engine lives', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const helper = fakeHelper()
  const closed = fakeHelper()
  const taskkill = makeTaskkill(pid => pid === 101 ? helper : closed, () => {})
  taskkill(101)
  taskkill(102)
  closed.emit('close', 1)
  t.mock.timers.tick(9_999)
  assert.equal(helper.kill.mock.callCount(), 0)
  t.mock.timers.tick(1)
  assert.equal(helper.kill.mock.callCount(), 1)
  assert.equal(closed.kill.mock.callCount(), 0)
})

test('a timed-out check still ends its own child when taskkill cannot start', { skip: process.platform !== 'win32' }, async () => {
  const dir = tmp()
  const saved = process.env.PATH
  try {
    process.env.PATH = dir
    const r = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { cwd: dir, env: process.env, input: '', timeoutMs: 100, endWaitMs: 2000 })
    assert.deepEqual([r.started, r.timedOut, r.unended], [true, true, false])
    assert.throws(() => process.kill(r.pid!, 0))
  } finally {
    if (saved === undefined) delete process.env.PATH
    else process.env.PATH = saved
  }
})

test('a process that goes when ended is not given up on', async () => {
  const r = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: tmp(), env: process.env, input: '', timeoutMs: 300, endWaitMs: 5000 })
  assert.deepEqual([r.timedOut, r.unended], [true, false])
})

// ---------- a process that could not be started ----------
// The numbers the next two opened files get. Files left open by a call would take some of them.
function nextTwo(dir: string): number[] {
  const fds = [fs.openSync(path.join(dir, 'probe-1'), 'a'), fs.openSync(path.join(dir, 'probe-2'), 'a')]
  for (const fd of fds) fs.closeSync(fd)
  return fds
}

test('a spawn refused at once: nothing was started, and neither output file is left open', async () => {
  const dir = tmp()
  const before = nextTwo(dir)
  // A NUL in an argument is refused by spawn itself, before any process exists.
  const r = await runProcess(process.execPath, ['a\u0000b'], { cwd: dir, env: process.env, input: '', timeoutMs: 20_000, outFile: path.join(dir, 'out'), errFile: path.join(dir, 'err') })
  assert.deepEqual(nextTwo(dir), before, 'both files it opened were closed again')
  assert.equal(r.started, false)
  assert.match(r.stderr, /null bytes|\\0|NUL/i)
})

test('an output file that cannot be opened: the one already open is closed, and nothing was started', async () => {
  const dir = tmp()
  const before = nextTwo(dir)
  const r = await runProcess(process.execPath, ['-e', ''], { cwd: dir, env: process.env, input: '', timeoutMs: 20_000, outFile: path.join(dir, 'out'), errFile: path.join(dir, 'no-such-folder', 'err') })
  assert.deepEqual(nextTwo(dir), before)
  assert.equal(r.started, false)
})

test('a seat refused at once by spawn was never started: the run tries it once more, as for any process that could not be started', async () => {
  const dir = tmp()
  const end = await run({
    runId: 'en_s1', script: path.join(import.meta.dirname, 'fixtures', 'two-calls.js'), args: {}, argsFile: null, seats: { claude: claudeSeat({ bin: process.execPath }) },
    // A NUL in the model's name reaches spawn as an argument, which refuses it.
    seatMap: { default: { seat: 'claude', model: 'a\u0000b' } }, cap: 10, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 20_000, say: () => {},
  })
  assert.deepEqual(end, { how: 'returned', result: [null, null] })
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  assert.deepEqual(lines.filter((l) => l.type === 'agent_reserved').map((l) => [l.label, l.attempt]), [['first', 1], ['first', 2], ['second', 1], ['second', 2]])
  const ends = lines.filter((l) => l.type === 'agent_end')
  assert.equal(ends.length, 4)
  for (const e of ends) assert.match(String(e.error), /claude could not be started/)
  assert.equal(lines.some((l) => l.type === 'agent_start'), false, 'no process was ever started')
})

// ---------- a give-up survives what comes after it ----------
const gaveUpRan = (stdout = ''): ProcResult => ({ code: null, stdout, stderr: '', timedOut: true, started: true, ms: 10, pid: 4321, unended: true })

test("codex: a process given up on is still said to be given up on when its last message cannot be read", async () => {
  const outDir = tmp()
  const seat = codexSeat({
    bin: 'codex',
    proc: async (_cmd, args) => {
      // What is there in place of its last message cannot be read as a file.
      fs.mkdirSync(args[args.indexOf('-o') + 1] as string, { recursive: true })
      return gaveUpRan()
    },
  })
  const r = await seat.run(req({ outDir, cwd: outDir }))
  assert.equal(r.unended, true)
  assert.equal(r.started, true)
  assert.match(String(r.error), /process 4321 may still be running/)
})

test('claude: a process given up on is still said to be given up on when its refused commands cannot be kept', async () => {
  const outDir = tmp()
  const seat = claudeSeat({
    bin: 'claude',
    proc: async () => {
      fs.mkdirSync(path.join(outDir, 'permission-denials.json'), { recursive: true })
      return gaveUpRan(jsonl({ type: 'result', is_error: false, result: 'x', permission_denials: [{ tool_name: 'Bash' }] }))
    },
  })
  const r = await seat.run(req({ outDir, cwd: outDir }))
  assert.equal(r.unended, true)
  assert.equal(r.started, true)
  assert.equal(r.denials, 1)
  assert.match(String(r.error), /process 4321 may still be running/)
})

test('claude: a process given up on is still said to be given up on when its usage cannot be read', async () => {
  const outDir = tmp()
  const seat = claudeSeat({ bin: 'claude', proc: async () => gaveUpRan(jsonl({ type: 'result', is_error: false, result: 'x', modelUsage: { m: null } })) })
  const r = await seat.run(req({ outDir, cwd: outDir }))
  assert.equal(r.unended, true)
  assert.equal(r.started, true)
  assert.match(String(r.error), /process 4321 may still be running/)
})

test('the seats keep what the process came to through any failure to read what it said', () => {
  // Output that cannot be read at all: what is known of the process still comes back.
  const odd = { ...gaveUpRan(), stdout: null as unknown as string }
  const claude = claudeResult(odd, req(), 's')
  assert.deepEqual([claude.ok, claude.started, claude.unended], [false, true, true])
  assert.match(String(claude.error), /process 4321 may still be running/)
  const codex = codexResult(odd, null, req())
  assert.deepEqual([codex.ok, codex.started, codex.unended], [false, true, true])
  assert.match(String(codex.error), /process 4321 may still be running/)
})

test("claude: usage with a model it cannot count is not a failure, and is not made up", () => {
  const r = claudeResult(ran(jsonl({ type: 'result', is_error: false, result: 'x', modelUsage: { m: null }, usage: { input_tokens: 3, output_tokens: 1 } })), req(), 's')
  assert.equal(r.ok, true)
  assert.deepEqual(r.usage, { input: 3, output: 1, cacheRead: 0, cacheWrite: 0 })
})

test('codex: a last message that cannot be read is said as that, not as missing', async () => {
  const outDir = tmp()
  const seat = codexSeat({
    bin: 'codex',
    proc: async (_cmd, args) => {
      fs.mkdirSync(args[args.indexOf('-o') + 1] as string, { recursive: true })
      return ran('')
    },
  })
  const r = await seat.run(req({ outDir, cwd: outDir }))
  assert.equal(r.ok, false)
  assert.match(String(r.error), /the last message could not be read: /)
})

test('the seats say when the engine gave up on a process that may still be running', () => {
  const gaveUp = ran('', { timedOut: true, unended: true, pid: 77 })
  const claude = claudeResult(gaveUp, req(), 's')
  assert.equal(claude.unended, true)
  assert.match(String(claude.error), /timed out after 60s; the engine could not end it: process 77 may still be running/)
  const codex = codexResult(gaveUp, null, req())
  assert.equal(codex.unended, true)
  assert.match(String(codex.error), /timed out after 60s; the engine could not end it: process 77 may still be running/)
  assert.equal(claudeResult(ran('', { timedOut: true }), req(), 's').unended, undefined)
  assert.equal(codexResult(ran('', { aborted: true, unended: true, pid: 5 }), null, req()).unended, true)
})

// The lines are a real Claude seat's (12-14-26), less ids: its stream names its usage windows,
// each reply its input, and the result line its model's context window.
test("a Claude call's own output gives its usage windows and how full its context got", () => {
  const limit = { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.11, resetsAt: 1797278400, status: 'allowed' }, seven_day: { utilization: 0.71, resetsAt: 1797534000, status: 'allowed' } } } }
  const reply = (input: number, read: number, write: number) => ({ type: 'assistant', message: { usage: { input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: 9 } } })
  const result = { type: 'result', is_error: false, result: 'done', modelUsage: { 'claude-sonnet-5-5': { inputTokens: 118, outputTokens: 54899, cacheReadInputTokens: 7081875, cacheCreationInputTokens: 170259, contextWindow: 1000000 } } }
  const r = claudeResult(ran(jsonl({ type: 'system' }, { ...limit, rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.02, resetsAt: 1797278400 }, seven_day: { utilization: 0.71, resetsAt: 1797534000 } } } }, reply(3, 9000, 500), reply(118, 150000, 20141), limit, reply(5, 90000, 0), result)), req(), 's')
  assert.equal(r.ok, true)
  assert.deepEqual(r.limits?.windows, [{ usedPercent: 11, windowMinutes: 300, resetsAt: 1797278400000 }, { usedPercent: 71, windowMinutes: 10080, resetsAt: 1797534000000 }], 'the last it named')
  assert.deepEqual(r.context, { peak: 170259, window: 1000000 }, 'the largest single reply, not the sum')
  const bare = claudeResult(ran(jsonl({ type: 'system' }, { type: 'result', is_error: false, result: 'done' })), req(), 's')
  assert.deepEqual([bare.limits, bare.context], [null, null], 'a stream that names neither: not known')
})

// Claude's documented sign-in for unattended jobs is CLAUDE_CODE_OAUTH_TOKEN (`claude setup-token`).
// The seat keeps that one variable; everything else of the launching session is still left out.
// Found on a real run, 12-16-26: with the token set, every Claude seat failed "Failed to authenticate".
test('claude: the seat keeps CLAUDE_CODE_OAUTH_TOKEN and nothing else of the agent variables', async () => {
  const saved = { ...process.env }
  Object.assign(process.env, { CLAUDE_CODE_OAUTH_TOKEN: 'tok', CLAUDECODE: '1', ANTHROPIC_API_KEY: 'k' })
  try {
    let env: NodeJS.ProcessEnv = {}
    const outDir = tmp()
    const seat = claudeSeat({ bin: 'claude', proc: async (_b, _a, o) => { env = o.env; return ran(jsonl({ type: 'result', is_error: false, result: 'x' })) } })
    await seat.run(req({ outDir, cwd: outDir }))
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, 'tok')
    assert.equal(env.CLAUDECODE, undefined)
    assert.equal(env.ANTHROPIC_API_KEY, undefined)
  } finally {
    for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDECODE', 'ANTHROPIC_API_KEY']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]
  }
})

// #108. The check's answer decides, and only `signed in with user token` has the value read.
test("claude: a seat takes the user's token only when the sign-in check said so, and a Codex seat has no way to it", async () => {
  const saved = process.env.CLAUDE_CODE_OAUTH_TOKEN
  let reads = 0
  const machine: SignInOptions = { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, proc: runProcess, query: () => (reads++, { status: 0, stdout: 'HKEY_CURRENT_USER\\Environment\r\n    CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    of-the-user\r\n' }) }
  const seen: Array<string | undefined> = []
  const proc = async (_b: string, _a: string[], o: ProcOptions) => (seen.push(o.env.CLAUDE_CODE_OAUTH_TOKEN), ran(''))
  const outDir = tmp()
  const go = (signIn?: () => SignIn) => claudeSeat({ bin: 'claude', proc, machine, ...(signIn ? { signIn } : {}) }).run(req({ outDir, cwd: outDir }))
  try {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN
    for (const state of [undefined, 'signed in'] as const) await go(state && (() => state))
    // On any other answer nothing is started, and what the check said is what the call says.
    for (const [state, said] of [['signed out', 'is signed out'], ['failed', 'sign-in check failed'], ['timed out', 'sign-in check timed out']] as const) {
      const res = await go(() => state)
      assert.deepEqual([res.started, res.signInLost, res.error], [false, undefined, `Claude ${said}, so the call was not started. Run claude auth login`])
    }
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'of-the-process'
    await go(() => 'signed in')
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN
    assert.equal(reads, 0)
    await go(() => 'signed in with user token')
    assert.deepEqual(seen, [undefined, undefined, 'of-the-process', 'of-the-user'])
    assert.equal(process.env.CLAUDE_CODE_OAUTH_TOKEN, undefined)
    await codexSeat({ bin: 'codex', proc, windowsSandbox: null }).run(req({ outDir, cwd: outDir }))
    assert.deepEqual([seen.at(-1), reads], [undefined, 1])
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = saved
  }
})

test('a value a process is told to hide is out of its files and its result, whole or in pieces, and all else is as it was', async () => {
  for (const [chunks, out] of [
    [['a secret b'], 'a [hidden] b'], [['a sec', 'ret b sec'], 'a [hidden] b sec'], [['s', 'e', 'c', 'r', 'e', 't'], '[hidden]'], [['sesecret', 'secretse'], 'se[hidden][hidden]se'], [['nothing'], 'nothing'],
  ] as const) {
    const h = hider('secret')
    assert.equal(chunks.map(h.text).join('') + h.rest(), out)
  }
  assert.equal(hider(undefined).text('secret'), 'secret')

  const dir = tmp()
  const [outFile, errFile] = [path.join(dir, 'out'), path.join(dir, 'err')]
  const code = 'for (const s of [process.stdout, process.stderr]) { s.write("a sec"); setTimeout(() => s.write("ret b sec"), 50) }'
  let streamed = ''
  const r = await runProcess(process.execPath, ['-e', code], { cwd: dir, env: { ...process.env, HIDDEN: 'secret' }, hide: 'HIDDEN', input: '', timeoutMs: 20_000, outFile, errFile, onStdout: (d) => (streamed += d) })
  assert.deepEqual([r.stdout, r.stderr, streamed, fs.readFileSync(outFile, 'utf8'), fs.readFileSync(errFile, 'utf8')], Array(5).fill('a [hidden] b sec'))
})

// Heartbeats (#112): the streams heartbeat.test.ts reads, through each seat and the runtime.
const BEAT_CLAUDE = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'claude', 'two-results.jsonl'), 'utf8')
const BEAT_CODEX = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'codex', 'tools.jsonl'), 'utf8')

// A process that writes the given stream and exits 0, as runProcess would report it.
function beatProc(stream: string) {
  return async (_cmd: string, _args: string[], o: ProcOptions): Promise<ProcResult> => {
    for (let i = 0; i < stream.length; i += 50) o.onStdout?.(stream.slice(i, i + 50))
    return { code: 0, stdout: stream, stderr: '', timedOut: false, started: true, ms: 10 }
  }
}

function beatRequest(onBeat: (b: Beat) => void): SeatRequest {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-beat-'))
  return { label: 'implementer', prompt: 'p', cwd: dir, writable: false, extraDirs: [], outDir: path.join(dir, 'out'), timeoutMs: 5000, onBeat }
}

test('both seats hand the runtime their heartbeats from their own streams', async () => {
  const claude: Beat[] = []
  await claudeSeat({ bin: 'claude', proc: beatProc(BEAT_CLAUDE) }).run(beatRequest((b) => claude.push(b)))
  assert.deepEqual(claude, [{ tools: 1, last: 'Bash' }])
  const codex: Beat[] = []
  let session = ''
  await codexSeat({ bin: 'codex', proc: beatProc(BEAT_CODEX) }).run({ ...beatRequest((b) => codex.push(b)), onSession: (s) => (session = s) })
  assert.deepEqual(codex.at(-1), { tools: 3, last: 'web search' })
  assert.equal(session, '01a28489-0000-7fc0-8354-d5a893de43c5', 'the session id is still read from the same stream')
})

test('a running call prints its heartbeat on the interval, and stops when the call returns', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-run-'))
  const said: string[] = []
  const seat = fakeSeat('claude', () => ({ output: 'ok', beats: [{ tools: 2, last: 'Read' }], afterMs: 120 }))
  await run({
    runId: 'en_beat', script: path.join(import.meta.dirname, 'fixtures', 'labels.js'), args: { labels: ['a'] }, argsFile: null, seats: { claude: seat }, seatMap: {}, cap: 50,
    runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: (l) => said.push(l), beatMs: 30,
  })
  const beats = said.filter((l) => /^ *a {2}\d+s {2}2 tools {2}last: Read$/.test(l))
  assert.ok(beats.length >= 1, said.join('\n'))
  const back = said.findIndex((l) => l.startsWith('< a '))
  assert.ok(said.findIndex((l) => /^ *a {2}\d+s/.test(l)) < back, 'the heartbeat comes while the call runs')
  const count = said.length
  await new Promise((done) => setTimeout(done, 100))
  assert.equal(said.length, count, 'nothing more is printed once the run has ended')
})

// ---------- a Codex call's own rollout (#100) ----------
// Shape from scripts/probes/codex-token-count.mjs, CLI 0.177.4: the token_count lines of a real rollout
// (12-16-26), the first with `info: null` as Codex writes it before any reply, and one made-up
// response_item line between them that must be left out.
const ROLLOUT = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'codex', 'rollout-token-count.jsonl'), 'utf8')
const THREAD = '01a281e9-105c-7c11-a555-27b6bed5d653'
// A Codex home with the rollout where Codex put it: the folder of the local day the call started.
const codexHome = (text = ROLLOUT): string => {
  const home = tmp()
  const day = path.join(home, 'sessions', '2026', '12', '16')
  fs.mkdirSync(day, { recursive: true })
  fs.writeFileSync(path.join(day, `rollout-2026-12-16T20-51-05-${THREAD}.jsonl`), text)
  return home
}
const codexRan = (): ProcResult => ran(jsonl({ type: 'thread.started', thread_id: THREAD }, { type: 'turn.completed', usage: { input_tokens: 52987, cached_input_tokens: 52077, output_tokens: 782 } }))
const writeLast = (args: string[]): void => fs.writeFileSync(args[args.indexOf('-o') + 1] as string, 'done')

test("a Codex rollout's token_count lines give the call's context peak, its replies and its windows (#100)", () => {
  const got = readRollout(ROLLOUT)
  // Codex's input_tokens already holds the cached part (17,861 of 18,012): it is not added again.
  assert.deepEqual(got.context, { peak: 18012, window: 258400 }, 'the largest single reply, as Claude counts its peak')
  assert.deepEqual(got.limits, {
    at: Date.parse('2026-12-17T02:58:07.866Z'), source: 'call',
    windows: [{ usedPercent: 48, windowMinutes: 300, resetsAt: 1797490872000 }, { usedPercent: 73, windowMinutes: 10080, resetsAt: 1797846640000 }],
  }, "the last line's, as of its own time")
  assert.deepEqual(got.replies.map((r) => [r.timestamp, r.last_token_usage.input_tokens, r.last_token_usage.cached_input_tokens]), [
    ['2026-12-17T02:57:42.313Z', 17111, 17108],
    ['2026-12-17T02:57:53.374Z', 17864, 17108],
    ['2026-12-17T02:58:07.866Z', 18012, 17861],
  ], 'one per reply; the line with no info is no reply')
  for (const r of got.replies) assert.deepEqual(Object.keys(r).sort(), ['last_token_usage', 'timestamp'], 'a time and a usage, nothing else')
  assert.ok(!JSON.stringify(got).includes('made-up reply'))
  assert.deepEqual(readRollout(''), { context: null, limits: null, replies: [] })
  assert.deepEqual(readRollout('not json\n{"type":"event_msg","payload":{"type":"token_count","info":null}}\n'), { context: null, limits: null, replies: [] })
})

test("the Codex seat reads its own rollout by thread id, across midnight, and keeps the replies beside its output (#100)", async () => {
  const outDir = tmp()
  const home = codexHome()
  // Read a day after the folder's (UTC, or the local day after): the call crossed midnight.
  const seat = codexSeat({ bin: 'codex', windowsSandbox: null, home, now: () => Date.parse('2026-12-17T23:30:00Z'), proc: async (_c, args) => (writeLast(args), codexRan()) })
  const r = await seat.run(req({ outDir, cwd: outDir }))
  assert.equal(r.ok, true)
  assert.deepEqual(r.context, { peak: 18012, window: 258400 })
  assert.equal(r.limits?.source, 'call')
  assert.deepEqual(r.limits?.windows.map((w) => w.usedPercent), [48, 73])
  const kept = fs.readFileSync(path.join(outDir, 'token-count.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(kept, readRollout(ROLLOUT).replies)
  // A second attempt in the same folder adds its lines after the first's, as a retry's stream does.
  await seat.run(req({ outDir, cwd: outDir }))
  assert.equal(fs.readFileSync(path.join(outDir, 'token-count.jsonl'), 'utf8').trim().split('\n').length, 6)
})

test('a Codex call whose rollout is missing, elsewhere or unreadable knows none of it: nulls, and no reply lines (#100)', async () => {
  const cases: Array<[string, string, () => number]> = [
    ['no home', path.join(tmp(), 'missing'), () => Date.parse('2026-12-17T03:00:00Z')],
    ['a week later', codexHome(), () => Date.parse('2026-12-24T03:00:00Z')],
    ['no token_count lines', codexHome('{"type":"session_meta","payload":{}}\n'), () => Date.parse('2026-12-17T03:00:00Z')],
  ]
  for (const [why, home, now] of cases) {
    const outDir = tmp()
    const r = await codexSeat({ bin: 'codex', windowsSandbox: null, home, now, proc: async (_c, args) => (writeLast(args), codexRan()) }).run(req({ outDir, cwd: outDir }))
    assert.equal(r.ok, true, why)
    assert.equal(r.context ?? null, null, why)
    assert.equal(r.limits ?? null, null, `${why}: the runtime reads the account live, as before`)
    assert.equal(fs.existsSync(path.join(outDir, 'token-count.jsonl')), false, why)
  }
  // A rollout in place of which there is a folder cannot be read: the same.
  const home = tmp()
  fs.mkdirSync(path.join(home, 'sessions', '2026', '12', '16', `rollout-2026-12-16T20-51-05-${THREAD}.jsonl`), { recursive: true })
  const outDir = tmp()
  const r = await codexSeat({ bin: 'codex', windowsSandbox: null, home, now: () => Date.parse('2026-12-17T03:00:00Z'), proc: async (_c, args) => (writeLast(args), codexRan()) }).run(req({ outDir, cwd: outDir }))
  assert.deepEqual([r.ok, r.context ?? null, r.limits ?? null], [true, null, null])
})

// A failed call says what kind of failure it was, from what the process did, never from its words:
// the feedback signal seat:failed takes its code from here (signals.ts).
test("a failed call's kind: refused-start, ended, timeout, exit and unread, on both seats", () => {
  const kinds = (f: (r: ProcResult, last?: string | null, unread?: string) => { failure?: string }) => [
    f(ran('', { started: false, code: null, stderr: 'ENOENT' })).failure,
    f(ran('', { aborted: true, code: null })).failure,
    f(ran('', { timedOut: true, code: null })).failure,
    f(ran('', { code: 1, stderr: 'boom' })).failure,
  ]
  const claude = (r: ProcResult) => claudeResult(r, req(), 's')
  const codex = (r: ProcResult, last: string | null = null, unread = '') => codexResult(r, last, req(), unread)
  assert.deepEqual(kinds(claude), ['refused-start', 'ended', 'timeout', 'exit'])
  assert.deepEqual(kinds(codex), ['refused-start', 'ended', 'timeout', 'exit'])
  assert.equal(claudeResult(ran(jsonl({ type: 'result', is_error: false, result: 'not json' })), req({ schema: {} }), 's').failure, 'unread')
  assert.equal(codexResult(ran(''), null, req()).failure, 'unread', 'no last message')
  assert.equal(codexResult(ran(''), 'x', req(), 'EACCES').failure, 'unread')
  assert.equal(codexResult(ran(''), 'not json', req({ schema: {} })).failure, 'unread')
  assert.equal(codexResult(ran(jsonl({ type: 'turn.failed', error: { message: 'x' } })), 'x', req()).failure, 'exit')
  assert.equal(claudeResult(ran(jsonl({ type: 'result', is_error: true, result: 'limit reached' })), req(), 's').failure, 'exit')
  assert.equal(claudeResult(ran(jsonl({ type: 'result', is_error: false, result: 'done' })), req(), 's').failure, undefined, 'a call that went has none')
})
