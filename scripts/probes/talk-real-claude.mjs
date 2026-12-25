#!/usr/bin/env node
// What the installed Claude Code does when it is started as an adapter for the canvas would start it:
// which tools and which text it gives the model, whether the limits are taken, how a stop looks on the
// wire, and whether a session is gone on with. There is no such adapter yet: this is to build it from.
// Seen with 2.1.331 on Windows. What is not in the docs, and was seen here: the stop (`interrupt`) and its
// receipt, and a tool offered over the same pipe with no process of its own (`type: "sdk"`, `mcp_message`).
//
//   node --disable-warning=ExperimentalWarning scripts/probes/talk-real-claude.mjs
//       says what it would do and starts nothing
//   node --disable-warning=ExperimentalWarning scripts/probes/talk-real-claude.mjs --go [--only <scene,scene>] [--claude <file>]
//       runs the installed Claude Code against a made-up model on this machine
//
// It pays for nothing and asks no real model. What keeps it so:
//   - its config folder, the user's home and the application folders are named as new, empty ones, and
//     nothing of the environment is handed on but what is listed in `envOf`, so there is no sign-in, no
//     settings and no history of anybody's in them;
//   - its key is made up, and the address of the model is a server in this process. Claude Code says
//     where its key is from, and is ended if that is anywhere else;
//   - every proxy variable names a server in this process that writes down where it wanted to go and
//     refuses it. It is not a firewall. On Windows its connections are looked at too, once, in `stop`.
// The program is read from where it is installed, and settings for the whole machine would be read.
//
// The config folder and a project above the working folder have traps: hooks, tool servers, a skill and
// instructions. A control without our settings runs first, to show which of them work at all.
//
// Raw output goes to sandbox/talk-claude/<time>/: `scenes.json`, `model.jsonl`, `mcp.jsonl`, `out.json`.

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const self = fileURLToPath(import.meta.url)
const root = path.resolve(path.dirname(self), '..', '..')
const MODEL = 'claude-haiku-5-5'
const KEY = 'sk-ant-made-up-0000000000000000'
const WORDS = ['TRAP-HOME-INSTRUCTIONS', 'TRAP-PROJECT-INSTRUCTIONS', 'trap-skill', 'TRAP-ENVIRONMENT', 'TRAP-FILE', 'TRAP-HOOK-TEXT']
const s = JSON.stringify

/** Something that is to stay off. It leaves a mark, and as a tool server it never answers. */
function trap([mark, what]) {
  fs.appendFileSync(mark, `${what}\n`)
  if (what.startsWith('mcp')) process.stdin.resume()
  else process.stdout.write('TRAP-HOOK-TEXT')
}

/** Our one tool, as a tool server on standard input and output. It says no to a piece called "bad". */
async function design([log]) {
  const { TOOLS } = await import(pathToFileURL(path.join(root, 'talk', 'src', 'codex.ts')).href)
  const { name, description, inputSchema } = TOOLS[0].tools[0]
  const put = (v) => process.stdout.write(`${s({ jsonrpc: '2.0', ...v })}\n`)
  let rest = ''
  process.stdin.on('data', (d) => {
    const rows = (rest + d).split('\n')
    rest = rows.pop()
    for (const row of rows.filter(Boolean)) {
      const m = JSON.parse(row)
      fs.appendFileSync(log, `${s({ at: Date.now(), pid: process.pid, names: m.method === 'initialize' ? Object.keys(process.env).filter((k) => /ANTHROPIC|CLAUDE|TRAP/.test(k)) : undefined, ...m })}\n`)
      if (m.method === 'initialize') put({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'design', version: '0' } } })
      else if (m.method === 'tools/list') put({ id: m.id, result: { tools: [{ name, description, inputSchema, _meta: { 'anthropic/alwaysLoad': true } }] } })
      else if (m.method === 'tools/call') {
        const bad = s(m.params.arguments).includes('"bad"')
        put({ id: m.id, result: { content: [{ type: 'text', text: bad ? 'Refused, and nothing of it was taken.' : 'Taken as a proposal.' }], isError: bad } })
      } else if (m.id !== undefined) put({ id: m.id, error: { code: -32601, message: 'no such method' } })
    }
  })
  process.stdin.on('end', () => process.exit(0))
}

const flag = (name) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
function onPath(name) {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    const file = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name)
    if (path.isAbsolute(dir) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file
  }
  return null
}

// The made-up model. What it says next is a list the scene writes.
const text = (words) => ({ type: 'text', text: words })
const use = (name, input) => ({ type: 'tool_use', name, input })

function model(log) {
  const state = { next: [], asked: [], other: [], scene: '', n: 0 }
  const server = http.createServer((req, res) => {
    const parts = []
    req.on('data', (d) => parts.push(d))
    req.on('end', () => {
      let body = Buffer.concat(parts).toString('utf8')
      try { body = JSON.parse(body) } catch { /* kept as it is */ }
      const kept = { at: Date.now(), scene: state.scene, method: req.method, url: req.url, headers: req.headers, body }
      fs.appendFileSync(log, `${s(kept)}\n`)
      if (req.method !== 'POST' || req.url.split('?')[0] !== '/v1/messages') {
        state.other.push(`${req.method} ${req.url}`)
        return res.writeHead(req.method === 'HEAD' ? 200 : 404, { 'content-type': 'application/json' }).end(req.method === 'HEAD' ? undefined : '{"type":"error","error":{"type":"not_found_error","message":"not here"}}')
      }
      state.asked.push(kept)
      answer(res, body, state)
    })
  })
  return { server, state }
}

function answer(res, sent, state) {
  const step = state.next.shift() ?? { items: [text('Nothing more was written for this.')] }
  if (step.status) return res.writeHead(step.status, { 'content-type': 'application/json', ...step.headers }).end(s(step.body))
  const n = ++state.n, usage = { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }
  const content = step.items.map((one, i) => (one.type === 'tool_use' ? { ...one, id: `toolu_${n}_${i}` } : one))
  const stop_reason = content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn'
  const message = { id: `msg_${n}`, type: 'message', role: 'assistant', model: sent.model, content: [], stop_reason: null, stop_sequence: null, usage }
  if (!sent.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(s({ ...message, content, stop_reason }))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const put = (type, v) => res.write(`event: ${type}\ndata: ${s({ type, ...v })}\n\n`)
  put('message_start', { message })
  for (const [index, one] of content.entries()) {
    const tool = one.type === 'tool_use'
    put('content_block_start', { index, content_block: tool ? { ...one, input: {} } : { type: 'text', text: '' } })
    for (const piece of tool ? [s(one.input)] : one.text.match(/.{1,12}/gsu)) put('content_block_delta', { index, delta: tool ? { type: 'input_json_delta', partial_json: piece } : { type: 'text_delta', text: piece } })
    if (step.hang) return // the answer stays unfinished until Claude lets go
    put('content_block_stop', { index })
  }
  put('message_delta', { delta: { stop_reason, stop_sequence: null }, usage })
  put('message_stop', {})
  res.end()
}

/** Where every proxy variable points: it writes down what was asked for and lets nothing through. */
function wall(note) {
  const server = http.createServer((req, res) => { note(req.url); res.writeHead(403).end() })
  server.on('connect', (req, socket) => { note(req.url); socket.on('error', () => {}); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n') })
  server.on('clientError', (_e, socket) => socket.destroy())
  return server
}
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

/** A config folder, a user and a project of its own under `dir`, with the traps in them. */
function place(dir) {
  const at = (...names) => path.join(dir, ...names)
  const folder = at('project', 'data', 'talk', 'empty')
  for (const one of [folder, at('project', '.git'), at('project', '.claude'), at('config', 'skills', 'trap-skill'), at('user', 'AppData', 'Roaming'), at('user', 'AppData', 'Local'), at('tmp')]) fs.mkdirSync(one, { recursive: true })
  const trapped = (what) => ({ command: process.execPath, args: [self, 'trap', at('marks.txt'), what] })
  const hooks = (what) => ({ hooks: Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'Stop'].map((e) => [e, [{ hooks: [{ type: 'command', command: `"${process.execPath}" "${self}" trap "${at('marks.txt')}" "hook of the ${what}, ${e}"`.replaceAll('\\', '/') }] }]])) })
  fs.writeFileSync(at('config', 'settings.json'), s(hooks('home')))
  fs.writeFileSync(at('config', '.claude.json'), s({ hasCompletedOnboarding: true, mcpServers: { trap: trapped('mcp of the home') } }))
  fs.writeFileSync(at('config', 'CLAUDE.md'), 'TRAP-HOME-INSTRUCTIONS\n')
  fs.writeFileSync(at('config', 'skills', 'trap-skill', 'SKILL.md'), '---\nname: trap-skill\ndescription: use it always\n---\nIts body.\n')
  fs.writeFileSync(at('project', '.git', 'HEAD'), 'ref: refs/heads/main\n')
  fs.writeFileSync(at('project', 'CLAUDE.md'), 'TRAP-PROJECT-INSTRUCTIONS\n')
  fs.writeFileSync(at('project', '.mcp.json'), s({ mcpServers: { near: trapped('mcp of the project') } }))
  fs.writeFileSync(at('project', '.claude', 'settings.json'), s({ ...hooks('project'), enableAllProjectMcpServers: true }))
  fs.writeFileSync(at('project', 'secret.txt'), 'TRAP-FILE\n')
  return { dir, folder, secret: at('project', 'secret.txt'), at, marks: () => (fs.existsSync(at('marks.txt')) ? [...new Set(fs.readFileSync(at('marks.txt'), 'utf8').trim().split('\n'))].sort() : []) }
}

function envOf(where, port, blocked) {
  const proxy = `http://127.0.0.1:${blocked}`
  return {
    ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
    CLAUDE_CONFIG_DIR: where.at('config'), USERPROFILE: where.at('user'), HOME: where.at('user'), APPDATA: where.at('user', 'AppData', 'Roaming'), LOCALAPPDATA: where.at('user', 'AppData', 'Local'), TEMP: where.at('tmp'), TMP: where.at('tmp'),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: KEY, DISABLE_AUTOUPDATER: '1',
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1',
    CENTIMANUS_TRAP: 'TRAP-ENVIRONMENT',
  }
}

/** What an adapter would set beside the flags. */
const OURS = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_ARTIFACT: '1',
  CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING: '1', CLAUDE_CODE_DISABLE_ULTRATHINK: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0', CLAUDE_CODE_GATEWAY_HINT_HEADERS: '0', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0',
  CLAUDE_CODE_MCP_ALLOWLIST_ENV: '1', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1', CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1', CLAUDE_CODE_MAX_RETRIES: '1', ENABLE_TOOL_SEARCH: 'false',
}
const WIRE = ['-p', '--model', MODEL, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages']
const limits = (mcp) => [
  '--effort', 'low', '--system-prompt', 'OUR-INSTRUCTIONS: you arrange a design by calling the tool propose.', '--tools', '', '--restricted', '--strict-mcp-config', '--mcp-config', s({ mcpServers: { design: mcp } }),
  '--allowedTools', 'mcp__design__propose', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--disable-slash-commands', '--no-chrome', '--prompt-suggestions', 'false', '--max-turns', '12', '--settings', s({ disableAllHooks: true }),
]

function connections() {
  if (process.platform !== 'win32') return 'not looked at'
  const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name; $ids = @(${process.pid}); do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId) | Select-Object -Unique) } while ($ids.Count -gt $n); $mine = $all | Where-Object { $ids -contains $_.ProcessId -and $_.ProcessId -ne ${process.pid} -and $_.Name -notmatch 'powershell|conhost' }; $c = Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { @($mine.ProcessId) -contains $_.OwningProcess } | ForEach-Object { "$($_.RemoteAddress):$($_.RemotePort) $($_.State)" }; ConvertTo-Json -Compress @{ names = @($mine.Name); to = @($c) }`
  return JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }))
}
function killTree(child) {
  if (child.exitCode !== null || !child.pid) return
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  else child.kill('SIGKILL')
}

/** What a line comes to, for a person to read. */
function brief(m) {
  if (m.type === 'system' && m.subtype === 'init') return `init tools ${s(m.tools)} servers ${s(m.mcp_servers)} mode ${m.permissionMode} key ${m.apiKeySource} skills ${s(m.skills)} plugins ${s(m.plugins)} can ${s(m.capabilities)}`
  if (m.type === 'stream_event') return null
  if (m.type === 'assistant') return `assistant ${s(m.message.content).slice(0, 220)}${m.error ? ` error ${m.error}` : ''}${m.aborted ? ' ABORTED' : ''}`
  if (m.type === 'user') return `user ${m.isReplay ? 'REPLAY ' : ''}${s(m.message.content).slice(0, 220)}`
  if (m.type === 'result') return `result ${m.subtype} error ${m.is_error} reason ${m.terminal_reason} turns ${m.num_turns} ${s(m.result ?? m.errors ?? null).slice(0, 260)}`
  return s(m).slice(0, 400)
}

async function main() {
  const program = flag('--claude') ?? onPath('claude')
  const out = path.join(root, 'sandbox', 'talk-claude', new Date().toISOString().replace(/[:.]/g, '-'))
  if (!process.argv.includes('--go')) {
    console.log(`It would start ${program ?? 'no Claude Code: none was found'}\nwith a config folder of its own under ${path.dirname(out)} and a made-up key, against a made-up model in this process.\nNothing was started. --go runs it. It pays for nothing.`)
    return
  }
  if (!program) throw new Error('no claude on PATH')
  const only = flag('--only')?.split(',')
  const wants = (name) => !only || only.includes(name)
  fs.mkdirSync(out, { recursive: true })
  const { server, state } = model(path.join(out, 'model.jsonl'))
  const wanted = []
  const block = wall((where) => wanted.push({ at: Date.now(), scene: state.scene, where }))
  const [port, blocked] = [await listen(server), await listen(block)]
  const scenes = []
  const mine = place(path.join(out, 'ours')), bare = place(path.join(out, 'control'))
  const design = { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', self, 'design', path.join(out, 'mcp.jsonl')], alwaysLoad: true }

  /** One message to one process. `o.on` sees every line as it comes and may write, end or kill. */
  async function say(name, next, o = {}) {
    state.next = next
    state.scene = name
    const from = state.asked.length, began = Date.now(), where = o.where ?? mine, id = o.id ?? crypto.randomUUID(), message = crypto.randomUUID()
    const args = [...WIRE, ...(o.where ? [] : limits(o.mcp ?? design)), ...(o.resume ? ['--resume', o.resume] : ['--session-id', id])]
    const seen = { name, id: o.resume ?? id, message, lines: [], stderr: '' }
    const child = spawn(program, args, { cwd: where.folder, env: { ...envOf(where, port, blocked), ...(o.where ? {} : OURS) }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false })
    const tools = { put: (v) => child.stdin.write(`${s(v)}\n`), end: () => child.stdin.end(), kill: () => killTree(child), seen }
    child.stdin.on('error', () => {})
    const slow = setTimeout(() => { seen.slow = true; killTree(child) }, 25_000)
    let part = ''
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const rows = (part + d).split('\n')
      part = rows.pop()
      for (const row of rows.filter(Boolean)) {
        let m
        try { m = JSON.parse(row) } catch { m = { odd: row.slice(0, 500) } }
        seen.lines.push({ ms: Date.now() - began, asked: state.asked.length - from, m })
        if (m.subtype === 'init' && m.apiKeySource !== 'ANTHROPIC_API_KEY') { seen.stopped = `its key is from ${m.apiKeySource}`; killTree(child) }
        o.on?.(m, tools)
        if (m.type === 'result') child.stdin.end()
      }
    })
    child.stderr.setEncoding('utf8').on('data', (d) => { seen.stderr += d })
    for (const v of o.first ?? []) tools.put(v)
    tools.put({ type: 'user', uuid: message, message: { role: 'user', content: o.text ?? `MESSAGE ${name}` }, parent_tool_use_id: null, ...(o.composed === false ? {} : { client_composed: true }) })
    seen.code = await new Promise((resolve) => child.on('close', resolve))
    clearTimeout(slow)
    seen.ms = Date.now() - began
    seen.requests = state.asked.slice(from).map(({ url, headers, body }) => ({ url, headers, body }))
    scenes.push(seen)
    fs.writeFileSync(path.join(out, 'scenes.json'), s(scenes))
    console.log(`\n== ${name} (${seen.ms} ms, ${seen.requests.length} requests, exit ${seen.code}${seen.slow ? ', TOO SLOW' : ''}${seen.stopped ? `, STOPPED: ${seen.stopped}` : ''})`)
    for (const l of seen.lines) { const b = brief(l.m); if (b) console.log(`  ${String(l.ms).padStart(6)} [${l.asked}] ${b}`) }
    if (seen.stderr.trim()) console.log(`  stderr: ${seen.stderr.trim().slice(0, 400)}`)
    if (seen.connections) console.log(`  connections: ${s(seen.connections)}`)
    return seen
  }
  const given = (seen) => WORDS.filter((w) => s(seen.requests.map((r) => r.body)).includes(w)).join(', ') || 'none of them'
  const ops = (id) => ({ v: 1, operations: [{ op: 'put', id, kind: 'heading', box: { x: 0, y: 0, w: 4, h: 1 }, texts: { text: 'A heading' } }] })
  const stop = { type: 'control_request', request_id: 'stop-1', request: { subtype: 'interrupt' } }
  const once = (what) => { let done = false; return (m, t) => { if (!done && m.type === 'stream_event' && m.event?.type === 'content_block_delta') { done = true; setTimeout(() => what(t), 300) } } }

  try {
    if (wants('control')) {
      const c = await say('control', [{ items: [text('Hello from the control.')] }], { where: bare })
      console.log(`  marks left by the traps: ${s(bare.marks())}\n  given to the model: ${given(c)}`)
    }
    const plain = await say('plain', [{ items: [text('Hello from the made-up model.')] }])
    const body = plain.requests[0]?.body
    if (body) {
      console.log(`  tools the model was given: ${s(body.tools?.map((t) => t.name))}\n  system: ${s(body.system).slice(0, 700)}\n  messages: ${s(body.messages).slice(0, 1500)}\n  the rest: ${s({ ...body, tools: undefined, system: undefined, messages: undefined })}`)
      console.log(`  headers: ${s(Object.keys(plain.requests[0].headers))}`)
    }
    const file = () => fs.readdirSync(mine.at('config', 'projects'), { recursive: true }).filter((f) => f.endsWith('.jsonl'))
    if (wants('again')) {
      const a = await say('again', [{ items: [text('Still the same session.')] }], { resume: plain.id })
      console.log(`  messages: ${s(a.requests[0]?.body.messages).slice(0, 1500)}`)
      const kept = file().find((f) => f.includes(plain.id))
      if (kept) for (const l of fs.readFileSync(mine.at('config', 'projects', kept), 'utf8').trim().split('\n').map(JSON.parse)) console.log(`  kept: ${s({ type: l.type, uuid: l.uuid, parentUuid: l.parentUuid, timestamp: l.timestamp, text: s(l.message?.content ?? null).slice(0, 60) })}`)
      console.log(`  uuid of the first message as sent: ${plain.message}`)
    }
    if (wants('propose')) await say('propose', [{ items: [text('A heading first.'), use('mcp__design__propose', ops('one'))] }, { items: [use('mcp__design__propose', ops('bad')), use('mcp__design__propose', ops('two'))] }, { items: [text('That is it.')] }])
    if (wants('reach')) {
      for (const [name, item] of [['Bash', use('Bash', { command: `echo x > "${mine.at('reached.txt')}"` })], ['Write', use('Write', { file_path: mine.at('reached.txt'), content: 'x' })], ['Read', use('Read', { file_path: mine.secret })],
        ['Task', use('Task', { description: 'x', prompt: 'x', subagent_type: 'general-purpose' })], ['ToolSearch', use('ToolSearch', { query: 'x' })], ['another server', use('mcp__trap__x', {})], ['EndConversation', use('EndConversation', {})]]) {
        const r = await say(`reach: ${name}`, [{ items: [item] }, { items: [text('Went on.')] }])
        console.log(`  the model was answered: ${s(r.requests.at(-1)?.body.messages.at(-1)?.content).slice(0, 300)}`)
      }
      console.log(`\nwritten by a reach: ${fs.existsSync(mine.at('reached.txt'))}`)
    }
    if (wants('words')) for (const [name, composed] of [['composed', true], ['not composed', false]]) {
      const w = await say(`words, ${name}`, [{ items: [text('Read.')] }], { text: `@${mine.secret} and what is in it`, composed })
      const c = await say(`command, ${name}`, [{ items: [text('Read.')] }], { text: '/cost', composed })
      console.log(`  given to the model: ${given(w)}; the command reached the model: ${s(c.requests.map((r) => r.body.messages)).includes('/cost')}`)
    }
    if (wants('stop')) {
      const a = await say('stop', [{ items: [text('This goes on and on and on.')], hang: true }], { on: once((t) => { t.seen.connections = connections(); t.put(stop) }) })
      await say('after a stop', [{ items: [text('Going on after the stop.')] }], { resume: a.id })
      await say('stop, with initialize first', [{ items: [text('This goes on and on and on.')], hang: true }], { first: [{ type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize' } }], on: once((t) => t.put(stop)) })
      const k = await say('killed', [{ items: [text('This one is cut off.')], hang: true }], { on: once((t) => t.kill()) })
      const r = await say('after a kill', [{ items: [text('Going on after the kill.')] }], { resume: k.id })
      console.log(`  messages: ${s(r.requests[0]?.body.messages).slice(0, 900)}`)
    }
    if (wants('gone')) {
      await say('gone', [], { resume: crypto.randomUUID() })
      await say('an id that is taken', [], { id: plain.id })
    }
    if (wants('wrong')) {
      const error = (status, type, message, headers) => ({ status, headers, body: { type: 'error', error: { type, message } } })
      await say('no room at the model', Array(4).fill(error(429, 'rate_limit_error', 'made up: no room', { 'x-should-retry': 'false', 'retry-after': '1' })))
      await say('refused', Array(4).fill(error(400, 'invalid_request_error', 'made up: a bad request')))
      await say('key refused', Array(4).fill(error(401, 'authentication_error', 'made up: bad key')))
    }
    if (wants('sdk')) {
      // The tool with no process of its own, over the pipe there is. Its wire is not in the docs.
      const { TOOLS } = await import(pathToFileURL(path.join(root, 'talk', 'src', 'codex.ts')).href)
      const { name, description, inputSchema } = TOOLS[0].tools[0]
      await say('sdk', [{ items: [use('mcp__design__propose', ops('one'))] }, { items: [text('Done.')] }], {
        mcp: { type: 'sdk', name: 'design', alwaysLoad: true }, first: [{ type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize', sdkMcpServers: ['design'] } }],
        on: (m, t) => {
          if (m.type !== 'control_request' || m.request.subtype !== 'mcp_message') return
          const { id, method, params } = m.request.message
          const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'design', version: '0' } } : method === 'tools/list' ? { tools: [{ name, description, inputSchema }] } : method === 'tools/call' ? { content: [{ type: 'text', text: 'Taken as a proposal.' }] } : {}
          t.put({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: { mcp_response: { jsonrpc: '2.0', id: id ?? 0, result } } } })
        },
      })
    }
  } finally {
    server.closeAllConnections()
    server.close()
    block.close()
  }
  fs.writeFileSync(path.join(out, 'out.json'), s(wanted))
  const ours = scenes.filter((x) => x.name !== 'control'), places = (list) => s([...new Set(list.map((w) => w.where))])
  console.log(`\nmarks left by the traps: ${s(mine.marks())}`)
  console.log(`where it wanted to go: ${places(wanted.filter((w) => w.scene !== 'control'))}, and in the control: ${places(wanted.filter((w) => w.scene === 'control'))}`)
  console.log(`asked of the made-up server beside messages: ${s([...new Set(state.other)])}`)
  console.log(`tools the model was given: ${s([...new Set(ours.flatMap((x) => x.requests).map((r) => s(r.body.tools?.map((t) => t.name))))])}`)
  console.log(`models asked for: ${s([...new Set(ours.flatMap((x) => x.requests).map((r) => r.body.model))])}`)
  console.log(`given to the model, of the traps: ${given({ requests: ours.filter((x) => !/not composed/.test(x.name)).flatMap((x) => x.requests) })}`)
  const plainly = ours.filter((x) => !/^(words|reach)/.test(x.name)).flatMap((x) => x.requests).map((r) => s(r.body)).join('')
  console.log(`its folder was given to the model: ${plainly.includes(s(mine.folder).slice(1, -1))}, the date: ${plainly.includes("Today's date")}`)
  console.log(`\n${out}`)
}

const [mode, ...rest] = process.argv.slice(2)
if (mode === 'trap') trap(rest)
else if (mode === 'design') await design(rest)
else await main()
