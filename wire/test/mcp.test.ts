// The MCP server, started as a child process and spoken to over its pipes, with its records file
// and data folder set by the test. Nothing here reaches the machine's own.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { after, test } from 'node:test'
import { open } from '../../records/src/db.ts'
import { mk, tmp } from '../../records/test/helpers.ts'
import { called, handsDir, readHand, readHands } from '../src/hands.ts'
import { parseEvent, readRows } from '../src/log.ts'
import type { Event } from '../src/log.ts'
import { INSTRUCTIONS, serve } from '../src/mcp.ts'
import { rollout, threadId } from './rollouts.ts'

const MAIN = path.resolve(import.meta.dirname, '..', 'src', 'main.ts')
const SESSION = '7a63b1c2-1111-4222-8333-444455556666'
const THREAD = '019b3f2a-9999-7000-8000-abcdefabcdef'
const OTHER_THREAD = '019bffff-9999-7000-8000-fedcbafedcba'

// _meta as each vendor sent it to an MCP server, captured by scripts/probes/wire-probe.mjs on
// 12-22-26 (Codex 0.177.4, Claude Code 2.1.331). The ids and folders here are made up.
const codexMeta = (thread: string, folder: string) => ({
  callId: 'exec-0001',
  'x-codex-turn-metadata': {
    session_id: thread,
    thread_id: thread,
    turn_id: '019b0000-0000-7000-8000-000000000001',
    model: 'gpt-6-luna',
    thread_source: 'user',
    turn_trigger: 'exec',
    workspaces: { [folder]: { has_changes: true } },
  },
  threadId: thread,
  sessionId: thread,
  progressToken: 1,
})
const claudeMeta = { 'claudecode/toolUseId': 'toolu_000000000000000000000001', progressToken: 2 }

type Reply = { jsonrpc: string; id: number | null; result?: any; error?: { code: number; message: string } }

const running: (() => void)[] = []
after(() => {
  for (const kill of running) kill()
})

function world() {
  const dir = tmp('wire-mcp')
  const lab = mk(dir, 'lab')
  mk(lab, '.git')
  const shop = mk(dir, 'shop')
  mk(shop, '.git')
  return { dir, lab, shop, file: path.join(dir, 'records.db'), data: path.join(dir, 'data') }
}
type World = ReturnType<typeof world>

// The test itself may run inside a session: nothing of it is handed to the server.
function clean(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE_CODE_SESSION_ID$|CODEX_HOME$|CENTIMANUS_|ONETOOL_)/i.test(k)))
}

function start(w: World, env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN, 'mcp'], {
    cwd: w.lab,
    env: { ...clean(), CENTIMANUS_RECORDS: w.file, CENTIMANUS_DATA: w.data, CENTIMANUS_CODEX_DIR: '', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  running.push(() => void child.kill())
  const replies: Reply[] = []
  const waiting = new Map<number, (r: Reply) => void>()
  let out = ''
  let err = ''
  let stray = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d: string) => {
    out += d
    let at: number
    while ((at = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, at)
      out = out.slice(at + 1)
      let reply: Reply
      try {
        reply = JSON.parse(line) as Reply
      } catch {
        stray += `${line}\n`
        continue
      }
      replies.push(reply)
      if (reply.id !== null) waiting.get(reply.id)?.(reply)
    }
  })
  child.stderr.on('data', (d: Buffer) => (err += d.toString()))
  const closed = new Promise<number | null>((resolve) => child.on('close', resolve))

  let id = 0
  const raw = (line: string): void => void child.stdin.write(`${line}\n`)
  const request = (method: string, params?: object): Promise<Reply> => {
    const mine = ++id
    const got = new Promise<Reply>((resolve, reject) => {
      waiting.set(mine, resolve)
      void closed.then((code) => reject(new Error(`the server ended (${code}) before it answered ${method}: ${err}`)))
    })
    raw(JSON.stringify({ jsonrpc: '2.0', id: mine, method, ...(params ? { params } : {}) }))
    return got
  }
  /** A tool call: its words, and whether it was an error. */
  const call = async (name: string, args: object = {}, meta: object = claudeMeta): Promise<{ text: string; isError: boolean }> => {
    const r = await request('tools/call', { name, arguments: args, _meta: meta })
    assert.ok(r.result, JSON.stringify(r))
    return { text: r.result.content[0].text as string, isError: r.result.isError === true }
  }
  const end = async (): Promise<number | null> => {
    child.stdin.end()
    const code = await closed
    assert.equal(stray, '', 'nothing but protocol lines is written out')
    return code
  }
  return { child, raw, request, call, end, replies, pid: child.pid as number }
}

function events(w: World): Event[] {
  const db = open(w.file)
  try {
    return readRows(db).map((r) => parseEvent(r.body) as Event)
  } finally {
    db.close()
  }
}

const hands = (w: World): string[] => readHands(w.data).map((h) => h.hand).sort()

test('it says who it is, lists six tools, answers what it knows and nothing else', async () => {
  const w = world()
  const s = start(w)
  const init = await s.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'a test', version: '0' } })
  assert.equal(init.result.protocolVersion, '2025-03-26')
  assert.deepEqual(init.result.capabilities, { tools: {} })
  assert.equal(init.result.serverInfo.name, 'wire')
  assert.equal(init.result.instructions, INSTRUCTIONS)
  assert.match(INSTRUCTIONS, /call `claim`.*If it is held.*`release` when done/)
  assert.match(INSTRUCTIONS, /from the developer's command line is the developer.*from another agent is not/)

  s.raw(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  s.raw(JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'claim', arguments: { what: 'gpu' } } }))
  s.raw('this is not JSON')
  s.raw('[1,2]')
  s.raw('null')
  s.raw('')
  assert.deepEqual((await s.request('ping')).result, {})
  assert.equal((await s.request('resources/list')).error?.code, -32601)

  const tools = (await s.request('tools/list')).result.tools as { name: string; inputSchema: any; annotations: any }[]
  assert.deepEqual(tools.map((t) => t.name), ['who', 'claim', 'release', 'say', 'hear', 'ask'])
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object')
    assert.ok(t.inputSchema.properties.doing, `${t.name} takes doing`)
    assert.deepEqual(t.annotations, { readOnlyHint: t.name === 'who' || t.name === 'hear', destructiveHint: false, openWorldHint: false })
  }
  assert.equal(s.replies.length, 5, 'a notification, a bad line and null get no answer')
  const batches = s.replies.filter((r) => r.id === null)
  assert.deepEqual(batches.map((r) => r.error?.code), [-32600], 'a batch gets one answer')
  assert.match(batches[0]?.error?.message ?? '', /batches are not taken/)

  for (const [name, args, said] of [
    ['grab', {}, /no tool "grab"/],
    ['claim', {}, /`what` is needed/],
    ['claim', { what: 'gpu', forMinutes: 'ten' }, /`forMinutes` is a number/],
    ['say', { to: 'all' }, /`text` is needed/],
    ['ask', { text: 'x', options: [1] }, /`options` is a list of texts/],
    ['release', { all: 'yes' }, /`all` is true or false/],
    ['who', { doing: 7 }, /`doing` is text/],
  ] as const) {
    const r = await s.call(name, args)
    assert.equal(r.isError, true, name)
    assert.match(r.text, said)
    assert.doesNotMatch(r.text, /\n/)
  }
  assert.equal(fs.existsSync(w.file), false, 'nothing was opened for any of that')
  assert.equal(await s.end(), 0)
})

test('a call is Claude by the session id in the environment, in the folder the server runs in', async () => {
  const w = world()
  const s = start(w, { CLAUDE_CODE_SESSION_ID: SESSION })
  const r = await s.call('claim', { what: './web', why: 'the redesign', doing: 'the web app' })
  assert.equal(r.isError, false)
  assert.match(r.text, /^You hold .*lab[\\/]web\. Release it when you are done\.$/)
  const hand = readHand(w.data, `claude:${SESSION}`)
  assert.deepEqual([hand?.vendor, hand?.project, hand?.doing, hand?.pid], ['claude', 'lab', 'the web app', s.pid])
  assert.deepEqual(events(w).map((e) => e.t === 'claim' && [e.hand, e.why]), [[`claude:${SESSION}`, 'the redesign']])
  assert.match((await s.call('release', { all: true })).text, /^Released: /)
  assert.match((await s.call('release', { what: 'gpu', force: true })).text, /there is no claim on gpu/, 'force is not passed on')
  await s.end()
})

test('a call is Codex by its _meta, in its first workspace; two threads of one process are two hands', async () => {
  const w = world()
  const s = start(w)
  await s.request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'codex-mcp-client' } })
  const first = await s.call('claim', { what: './pay' }, codexMeta(THREAD, w.shop))
  assert.equal(first.isError, false)
  assert.match(first.text, /^You hold .*shop[\\/]pay\./)
  const held = await s.call('claim', { what: path.join(w.shop, 'pay', 'form.ts') }, codexMeta(OTHER_THREAD, w.lab))
  assert.equal(held.isError, false, 'held is an answer, not an error')
  assert.match(held.text, /^HELD: /)
  assert.deepEqual(hands(w), [`codex:${THREAD}`, `codex:${OTHER_THREAD}`])
  assert.equal(readHand(w.data, `codex:${THREAD}`)?.project, 'shop')
  assert.equal(readHand(w.data, `codex:${OTHER_THREAD}`)?.project, 'lab')

  // Only the thread id, no turn metadata: the folder is the server's own.
  assert.match((await s.call('claim', { what: './api' }, { threadId: THREAD })).text, /^You hold .*lab[\\/]api\./)
  await s.end()
})

test('a spawned Codex thread is the same hand as the thread at the root', async () => {
  const w = world()
  const sessions = mk(w.dir, 'sessions')
  const [root, child] = [threadId(1), threadId(2)]
  const files = [rollout(sessions, Date.now(), root), rollout(sessions, Date.now(), child, { parent: root })]
  const s = start(w, { CENTIMANUS_CODEX_DIR: sessions })
  assert.match((await s.call('claim', { what: 'gpu' }, codexMeta(root, w.lab))).text, /^You hold gpu\./)
  assert.match((await s.call('claim', { what: 'gpu' }, codexMeta(child, w.lab))).text, /^You already hold gpu\./)
  assert.deepEqual(hands(w), [`codex:${root}`])
  // The process remembers: the thread is the same hand when its rollouts can no longer be read.
  for (const file of files) fs.rmSync(file)
  assert.match((await s.call('claim', { what: 'port:1' }, codexMeta(child, w.lab))).text, /^You hold port:1\./)
  assert.deepEqual(hands(w), [`codex:${root}`])
  await s.end()
})

test('a Codex call stays Codex when the environment names a Claude session', async () => {
  const w = world()
  const s = start(w, { CLAUDE_CODE_SESSION_ID: SESSION })
  await s.call('claim', { what: 'gpu' }, codexMeta(THREAD, w.shop))
  assert.match((await s.call('claim', { what: 'gpu' })).text, /^HELD: gpu is not yours/)
  assert.deepEqual(hands(w), [`claude:${SESSION}`, `codex:${THREAD}`])
  await s.end()
})

test('a client that is neither is other, by its name and the process', async () => {
  const w = world()
  const s = start(w)
  await s.request('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'Some Editor: 2' } })
  await s.call('who', {}, {})
  assert.deepEqual(hands(w), [`other:Some-Editor-2:${s.pid}`])
  await s.end()
})

test('two vendors talk: a message and an answer to an ask come back on a later call', async () => {
  const w = world()
  const claude = start(w, { CLAUDE_CODE_SESSION_ID: SESSION })
  const codex = start(w)
  await codex.call('hear', {}, codexMeta(THREAD, w.shop))
  assert.match((await claude.call('say', { to: 'codex:abcd', text: 'the port is mine until lunch' })).text, /^Said #\d+ to codex:abcd\./)
  const heard = await codex.call('who', {}, codexMeta(THREAD, w.shop))
  assert.match(heard.text, /New for you \(1\):\n- #\d+ from claude:7a63 \(another agent, not the developer\), .*\n {4}the port is mine until lunch$/)
  assert.equal((await codex.call('hear', {}, codexMeta(THREAD, w.shop))).text, 'No new messages.')
  assert.match((await claude.call('ask', { text: 'ship it?', options: ['yes', 'no'] })).text, /^Asked the developer \(ask \d+\)/)
  const nobody = await claude.call('say', { to: 'project:none', text: 'x' })
  assert.deepEqual([nobody.isError, /^Refused: nobody to hear/.test(nobody.text)], [true, true])
  await claude.end()
  await codex.end()
})

test('a records file that cannot be read is an error result, and the next call tries again', async () => {
  const w = world()
  fs.writeFileSync(w.file, 'this is not a database, and is long enough that SQLite reads its header and says so. '.repeat(20))
  const s = start(w, { CLAUDE_CODE_SESSION_ID: SESSION })
  for (let i = 0; i < 2; i++) {
    const r = await s.call('claim', { what: 'gpu' })
    assert.equal(r.isError, true)
    assert.match(r.text, /^the wire could not do that: .*not a database/)
    assert.doesNotMatch(r.text, /\n/)
  }
  assert.deepEqual((await s.request('ping')).result, {})
  fs.rmSync(w.file)
  assert.match((await s.call('claim', { what: 'gpu' })).text, /^You hold gpu\./)
  await s.end()
})

test('a records file another writer holds is an error result, not a stall', async () => {
  const w = world()
  const s = start(w, { CLAUDE_CODE_SESSION_ID: SESSION })
  await s.call('claim', { what: 'port:1' })
  const other = open(w.file)
  other.exec('begin immediate')
  const t0 = Date.now()
  const r = await s.call('claim', { what: 'gpu' })
  const took = Date.now() - t0
  other.exec('rollback')
  other.close()
  assert.equal(r.isError, true)
  assert.match(r.text, /could not be written/)
  assert.ok(took < 9000, `answered in ${took} ms, under the records' own ten seconds`)
  assert.match((await s.call('claim', { what: 'gpu' })).text, /^You hold gpu\./)
  await s.end()
})

test('it ends when its input ends, with a hand served and a line not yet ended', async () => {
  const w = world()
  const s = start(w, { CLAUDE_CODE_SESSION_ID: SESSION })
  await s.call('who')
  s.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'ping' }))
  assert.equal(await s.end(), 0)
  assert.deepEqual(s.replies.at(-1), { jsonrpc: '2.0', id: 99, result: {} })
})

// In this process, so the timer can be made short and the clock moved.
test('the server touches the hands it has served until its input ends', async () => {
  const w = world()
  const input = new PassThrough()
  let out = ''
  let t = Date.parse('2026-12-22T12:00:00Z')
  serve({ input, out: (text) => (out += text), file: w.file, data: w.data, env: { CLAUDE_CODE_SESSION_ID: SESSION }, cwd: w.lab, home: w.dir, pid: 7, now: () => t, touchMs: 5 })
  input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'who', arguments: {} } })}\n`)
  const hand = () => readHand(w.data, `claude:${SESSION}`)
  const until = async (is: () => boolean): Promise<void> => {
    while (!is()) await new Promise((r) => setTimeout(r, 5))
  }
  await until(() => out.includes('\n'))
  assert.equal(hand()?.touchedAt, t)
  const called = t
  t += 25_000
  await until(() => hand()?.touchedAt === t)
  assert.equal(hand()?.calledAt, called, 'a touch is not a call')
  input.end()
  await new Promise((r) => setTimeout(r, 30))
  t += 25_000
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(hand()?.touchedAt, t - 25_000, 'the timer stopped with the input')
  assert.equal(fs.readdirSync(handsDir(w.data)).length, 1)
})

const T = Date.parse('2026-12-22T12:00:00Z')

// A server started again for a session that had a hand already: the file is there, no call has come.
function restarted(w: World) {
  const input = new PassThrough()
  let out = ''
  const hand = `claude:${SESSION}`
  const write = (): boolean => called(w.data, { hand, vendor: 'claude', session: SESSION, pid: 1, cwd: w.lab }, T - 20_000)
  const send = (message: object): void => void input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const start = (): void => serve({ input, out: (text) => (out += text), file: w.file, data: w.data, env: { CLAUDE_CODE_SESSION_ID: SESSION, CENTIMANUS_CODEX_DIR: '' }, cwd: w.lab, home: w.dir, pid: 7, now: () => T, touchMs: 5 })
  const touched = (): number | undefined => readHand(w.data, hand)?.touchedAt
  /** Waits for `is`, two seconds at most. */
  const until = async (is: () => boolean): Promise<void> => {
    for (let i = 0; i < 400 && !is(); i++) await new Promise((r) => setTimeout(r, 5))
  }
  /** Ends the input and waits until the server has closed the records file. */
  const end = async (): Promise<void> => {
    const ended = once(input, 'end')
    input.end()
    await ended
  }
  return { hand, write, send, start, touched, until, end, out: () => out }
}

test('the session the environment names is touched from the start, before any call', async () => {
  const w = world()
  const s = restarted(w)
  s.start()
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(readHands(w.data), [], 'a touch makes no hand')
  s.write()
  await s.until(() => s.touched() === T)
  assert.equal(s.touched(), T)
  assert.equal(readHand(w.data, s.hand)?.calledAt, T - 20_000)
  await s.end()
})

test('a Codex server that was handed a Claude session does not keep that session here', async () => {
  for (const message of [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'codex-mcp-client' } } },
    { id: 1, method: 'tools/call', params: { name: 'hear', arguments: {}, _meta: codexMeta(THREAD, os.tmpdir()) } },
  ]) {
    const w = world()
    const s = restarted(w)
    s.start()
    s.send(message)
    await s.until(() => s.out().includes('\n'))
    s.write()
    await new Promise((r) => setTimeout(r, 60))
    assert.equal(s.touched(), T - 20_000, message.method)
    await s.end()
  }
})

test('the tools refuse unknown fields, take the new ones, and the instructions name them', async () => {
  const w = world()
  const s = start(w)
  const tools = (await s.request('tools/list')).result.tools as { name: string; inputSchema: any }[]
  assert.equal(tools.length, 6)
  const fields = (name: string): string[] => Object.keys(tools.find((t) => t.name === name)?.inputSchema.properties ?? {}).sort()
  for (const t of tools) assert.equal(t.inputSchema.additionalProperties, false, t.name)
  assert.deepEqual(fields('claim'), ['doing', 'forMinutes', 'in', 'things', 'what', 'why'])
  assert.deepEqual(fields('release'), ['all', 'doing', 'in', 'things', 'what'])
  assert.deepEqual(fields('say'), ['blocking', 'doing', 'files', 'in', 're', 'state', 'text', 'to'])
  assert.deepEqual(fields('hear'), ['again', 'doing', 'sent'])
  for (const word of ['`re`', '`state`', '`files`', '`things`', '`in`']) assert.ok(INSTRUCTIONS.includes(word), word)
  assert.ok(INSTRUCTIONS.length < 1200, String(INSTRUCTIONS.length))

  for (const [name, args, said] of [
    ['claim', { things: 'gpu' }, /`things` is a list of texts/],
    ['claim', { what: 'gpu', in: 7 }, /`in` is text/],
    ['release', { things: [1] }, /`things` is a list of texts/],
    ['say', { text: 'x' }, /`to` is needed/],
    ['say', { text: 'x', re: 'one' }, /`re` is the number of a message/],
    ['say', { to: 'all', text: 'x', state: 'ok' }, /`state` is done or refused/],
    ['say', { to: 'all', text: 'x', blocking: 'yes' }, /`blocking` is true or false/],
    ['say', { to: 'all', text: 'x', files: 'a.md' }, /`files` is a list of texts/],
    ['hear', { again: 'yes' }, /`again` is true or false/],
    ['hear', { sent: 1 }, /`sent` is true or false/],
  ] as const) {
    const r = await s.call(name, args)
    assert.equal(r.isError, true, name)
    assert.match(r.text, said)
  }
  assert.equal(fs.existsSync(w.file), false, 'nothing was opened for any of that')
  await s.end()
})

test('the new calls are answered over the pipes: a set, files by version, a reply, hear again and sent', async () => {
  const w = world()
  fs.writeFileSync(path.join(w.lab, 'plan.md'), 'the plan')
  const claude = start(w, { CLAUDE_CODE_SESSION_ID: SESSION })
  const codex = start(w)
  await codex.call('hear', {}, codexMeta(THREAD, w.lab))
  assert.match((await claude.call('claim', { things: ['./web', 'gpu'] })).text, /^You hold:\n- .*web\n- gpu\n/)
  assert.match((await claude.call('release', { things: ['gpu'] })).text, /^Released: gpu\./)
  const said = await claude.call('say', { to: 'codex:abcd', text: 'read it', files: ['plan.md'], blocking: true })
  const id = Number(/^Said #(\d+)/.exec(said.text)?.[1])
  const heard = await codex.call('hear', {}, codexMeta(THREAD, w.lab))
  assert.match(heard.text, new RegExp(`- BLOCKING #${id} from claude:7a63 `))
  assert.match(heard.text, /\n {2}file: .*plan\.md @ [0-9a-f]{12} \(8 bytes\): same\n/)
  assert.match(heard.text, new RegExp(`\nStill open and blocking: #${id} from claude:7a63$`))
  const reply = await codex.call('say', { re: id, state: 'done', text: 'read' }, codexMeta(THREAD, w.lab))
  assert.equal(reply.isError, false, reply.text)
  assert.match((await claude.call('hear', { sent: true })).text, new RegExp(`- #${id}, .*codex:abcd done`))
  assert.match((await codex.call('hear', { again: true }, codexMeta(THREAD, w.lab))).text, /^Heard before, newest first \(1\):/)
  await claude.end()
  await codex.end()
})

// The server answers every call at once: nothing it is made of starts a program. The installer and
// the command line that leads to it are not part of the server.
test('nothing the server imports starts a program', () => {
  const src = path.resolve(import.meta.dirname, '..', 'src')
  const seen = new Set<string>()
  const walk = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    const code = fs.readFileSync(file, 'utf8')
    assert.doesNotMatch(code, /node:child_process|node:worker_threads|node:cluster/, file)
    for (const m of code.matchAll(/\bfrom\s+'(\.[^']+)'/g)) walk(path.resolve(path.dirname(file), m[1] as string))
  }
  walk(path.join(src, 'mcp.ts'))
  assert.ok([...seen].some((f) => f.endsWith('files.ts')), 'the files are read by the server')
})
