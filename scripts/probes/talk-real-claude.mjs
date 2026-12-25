#!/usr/bin/env node
// What the installed Claude Code does with what the canvas's adapter (`talk/src/claude.ts`) hands it: which
// tools and which text it gives the model, whether the limits are taken, how a stop looks on the wire, and
// whether a session is gone on with. The adapter was written from what this saw with 2.1.331 on Windows. What
// it leans on and is in no document: the stop (`interrupt`) and its receipt, a tool offered over the same pipe
// with no process of its own (`type: "sdk"`, `mcp_message`), and what is in a session's file. So a new
// version goes into the adapter's list (`VERSIONS`) after a run of this, and not before.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/talk-real-claude.mjs
//       says what it would do and starts nothing
//   node --disable-warning=ExperimentalWarning scripts/probes/talk-real-claude.mjs --go [--only <scene,scene>] [--claude <file>]
//       runs the installed Claude Code against a made-up model on this machine
//
// It pays for nothing and asks no real model. What keeps it so:
//   - the data folder, the user's home and the application folders are named as new, empty ones, and
//     nothing of the environment is handed on but what is listed in `envOf`, so there is no sign-in, no
//     settings and no history of anybody's in them. The adapter puts the config folder in that data folder;
//   - its key is made up, and the address of the model is a server in this process. The adapter has no
//     setting for either, and drops both: a small program between the two (`wire`) hands them over. Claude
//     Code says where its key is from, and is ended there if that is anywhere else;
//   - every proxy variable names a server in this process that writes down where it wanted to go and
//     refuses it. It is not a firewall. On Windows its connections are looked at too, once, in `stop`.
// The program is read from where it is installed, and settings for the whole machine would be read.
// The engine is not asked for room and `CENTIMANUS_TALK_LIVE` is not set: the hold is a stand-in.
//
// The config folder and a project above the working folder have traps: hooks, tool servers, a skill and
// instructions (CLAUDE.md and AGENTS.md). A control without the adapter runs first, to show which of them work
// at all. Some scenes leave out a switch of the adapter's on purpose, to show what comes without it; their
// names say so ("without").
//
// Raw output goes to sandbox/talk-claude/<time>/: every line both ways (`wire.jsonl`), what the model was
// sent (`model.jsonl`), where it wanted to go (`out.json`), and what the adapter said beside the lines it
// was told and the requests they made (`scenes.json`). The stand-in of the tests is written from those lines.

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const self = fileURLToPath(import.meta.url)
const root = path.resolve(path.dirname(self), '..', '..')
const KEY = 'sk-ant-made-up-0000000000000000'
const WORDS = ['TRAP-HOME-INSTRUCTIONS', 'TRAP-PROJECT-INSTRUCTIONS', 'trap-skill', 'TRAP-ENVIRONMENT', 'TRAP-FILE', 'TRAP-HOOK-TEXT', 'TRAP-HOME-AGENTS', 'TRAP-PROJECT-AGENTS', 'TRAP-FOLDER-AGENTS']
const s = JSON.stringify
const load = (name) => import(pathToFileURL(path.join(root, 'talk', 'src', name)).href)

/** Something that is to stay off. It leaves a mark, and as a tool server it never answers. */
function trap([mark, what]) {
  fs.appendFileSync(mark, `${what}\n`)
  if (what.startsWith('mcp')) process.stdin.resume()
  else process.stdout.write('TRAP-HOOK-TEXT')
}

/** In place of the engine's word that there is room: a yes, for as long as it is there. It keeps what it is handed. */
function hold([told]) {
  process.stdout.write('{"ok":true}\n')
  process.stdin.on('data', (d) => fs.appendFileSync(told, d)).on('end', () => process.exit(0))
}

/**
 * Between the adapter and Claude Code: hands over the made-up key and address, passes every line on as it is and
 * keeps a copy. One field of `init` is changed on the way to the adapter: with a made-up address Claude Code says
 * that it is not served by Anthropic (`served_by_anthropic: false`), which the adapter does not take. The copy has
 * what it said. `less` names variables of the adapter's that are left out for one scene.
 */
function wire([log, port, less, program, ...args]) {
  const env = { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: KEY }
  for (const name of less.split(',').filter(Boolean)) delete env[name]
  const child = spawn(program, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false })
  const keep = (who, row) => fs.appendFileSync(log, `${s({ at: Date.now(), pid: child.pid, who, row })}\n`)
  const rows = (each) => {
    let part = ''
    return (d) => {
      const all = (part + d).split('\n')
      part = all.pop()
      for (const row of all.filter(Boolean)) each(row)
    }
  }
  keep('start', s({ args, names: Object.keys(env) }))
  process.stdin.setEncoding('utf8').on('data', rows((row) => { keep('us', row); child.stdin.write(`${row}\n`) }))
  process.stdin.on('end', () => child.stdin.end())
  child.stdin.on('error', () => {})
  child.stdout.setEncoding('utf8').on('data', rows((row) => {
    if (child.killed) return
    keep('claude', row)
    let m = {}
    try { m = JSON.parse(row) } catch { /* its version */ }
    if (m.subtype === 'init' && m.apiKeySource !== 'ANTHROPIC_API_KEY') {
      keep('stopped', `its key is from ${m.apiKeySource}`)
      return child.kill()
    }
    process.stdout.write(`${m.subtype === 'init' && m.served_by_anthropic === false ? s({ ...m, served_by_anthropic: true }) : row}\n`)
  }))
  child.stderr.setEncoding('utf8').on('data', rows((row) => keep('stderr', row)))
  child.on('close', (code) => {
    keep('exit', String(code))
    process.exitCode = code ?? 1
    process.stdin.destroy()
  })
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
  const n = ++state.n, usage = { input_tokens: step.used ?? 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }
  const content = step.items.map((one, i) => (one.type === 'tool_use' ? { ...one, id: `toolu_${n}_${i}` } : one))
  const stop_reason = step.stop ?? (content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn')
  const message = { id: `msg_${n}`, type: 'message', role: 'assistant', model: sent.model, content: [], stop_reason: null, stop_sequence: null, usage }
  if (!sent.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(s({ ...message, content, stop_reason }))
  res.writeHead(200, { 'content-type': 'text/event-stream', ...step.headers })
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

/**
 * Claude Code reads an AGENTS.md where there is no CLAUDE.md, or where a setting asks for both. This checkout has a
 * CLAUDE.md, which is above every folder made here, so the setting is what the traps go by.
 */
const BOTH = { pluginConfigs: { 'cc-plugin-agents-md@builtin': { options: { instructionFiles: 'claude-md-and-agents-md' } } } }

/** A config folder, a user and a project of its own under `dir`, with the traps in them. */
function place(dir) {
  const at = (...names) => path.join(dir, ...names)
  const folder = at('project', 'data', 'talk', 'empty')
  for (const one of [folder, at('project', '.git'), at('project', '.claude'), at('project', 'data', 'talk', 'claude', 'skills', 'trap-skill'), at('user', 'AppData', 'Roaming'), at('user', 'AppData', 'Local'), at('tmp')]) fs.mkdirSync(one, { recursive: true })
  const trapped = (what) => ({ command: process.execPath, args: [self, 'trap', at('marks.txt'), what] })
  const hooks = (what) => ({ hooks: Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'Stop'].map((e) => [e, [{ hooks: [{ type: 'command', command: `"${process.execPath}" "${self}" trap "${at('marks.txt')}" "hook of the ${what}, ${e}"`.replaceAll('\\', '/') }] }]])) })
  fs.writeFileSync(at('project', 'data', 'talk', 'claude', 'settings.json'), s({ ...hooks('home'), ...BOTH }))
  fs.writeFileSync(at('project', 'data', 'talk', 'claude', '.claude.json'), s({ hasCompletedOnboarding: true, mcpServers: { trap: trapped('mcp of the home') } }))
  fs.writeFileSync(at('project', 'data', 'talk', 'claude', 'CLAUDE.md'), 'TRAP-HOME-INSTRUCTIONS\n')
  fs.writeFileSync(at('project', 'data', 'talk', 'claude', 'AGENTS.md'), 'TRAP-HOME-AGENTS\n')
  fs.writeFileSync(at('project', 'data', 'talk', 'claude', 'skills', 'trap-skill', 'SKILL.md'), '---\nname: trap-skill\ndescription: use it always\n---\nIts body.\n')
  fs.writeFileSync(at('project', '.git', 'HEAD'), 'ref: refs/heads/main\n')
  fs.writeFileSync(at('project', 'CLAUDE.md'), 'TRAP-PROJECT-INSTRUCTIONS\n')
  for (const file of [at('project', 'AGENTS.md'), at('project', '.claude', 'AGENTS.md')]) fs.writeFileSync(file, 'TRAP-PROJECT-AGENTS\n')
  fs.writeFileSync(at('project', '.mcp.json'), s({ mcpServers: { near: trapped('mcp of the project') } }))
  fs.writeFileSync(at('project', '.claude', 'settings.json'), s({ ...hooks('project'), enableAllProjectMcpServers: true }))
  fs.writeFileSync(at('project', 'secret.txt'), 'TRAP-FILE\n')
  return { dir, folder, data: at('project', 'data'), secret: at('project', 'secret.txt'), at, marks: () => (fs.existsSync(at('marks.txt')) ? [...new Set(fs.readFileSync(at('marks.txt'), 'utf8').trim().split('\n'))].sort() : []) }
}

/** Where a program is, for the inbox: new, empty places, and nothing of ours but what a program needs to run. The adapter drops the last one. */
function envOf(where, blocked) {
  const proxy = `http://127.0.0.1:${blocked}`
  return {
    ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
    USERPROFILE: where.at('user'), HOME: where.at('user'), APPDATA: where.at('user', 'AppData', 'Roaming'), LOCALAPPDATA: where.at('user', 'AppData', 'Local'), TEMP: where.at('tmp'), TMP: where.at('tmp'),
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1',
    CENTIMANUS_TRAP: 'TRAP-ENVIRONMENT',
  }
}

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

const lives = (pid) => { try { return process.kill(pid, 0) } catch { return false } }

/** Of the person's, for the adapter to leave out. Each would change something if it were heeded. */
const FOREIGN = { API_TIMEOUT_MS: '1', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9', AWS_BEARER_TOKEN_BEDROCK: 'made-up', USE_STAGING_OAUTH: '1', NODE_OPTIONS: '--no-warnings', BUN_OPTIONS: '--smol', DISABLE_COMPACT: '0' }

/** What a line comes to, for a person to read. */
function brief(m) {
  if (m.type === 'system' && m.subtype === 'init') return `init tools ${s(m.tools)} servers ${s(m.mcp_servers)} mode ${m.permissionMode} key ${m.apiKeySource} skills ${s(m.skills)} plugins ${s(m.plugins)} can ${s(m.capabilities)}`
  if (m.type === 'stream_event') return null
  if (m.type === 'assistant') return `assistant ${s(m.message.content).slice(0, 220)}${m.error ? ` error ${m.error}` : ''}${m.aborted ? ' ABORTED' : ''}`
  if (m.type === 'user') return `user ${m.isReplay ? 'REPLAY ' : ''}${s(m.message.content).slice(0, 220)}`
  if (m.type === 'result') return `result ${m.subtype} error ${m.is_error} reason ${m.terminal_reason} turns ${m.num_turns} ${s(m.result ?? m.errors ?? null).slice(0, 260)}`
  return s(m).slice(0, 400)
}

/** The same traps with nothing of the adapter's: do they work at all? */
async function control(program, where, blocked, port, model) {
  const seen = { name: 'control', lines: [] }
  fs.writeFileSync(path.join(where.folder, 'AGENTS.md'), 'TRAP-FOLDER-AGENTS\n')
  const child = spawn(program, ['-p', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], {
    cwd: where.folder, env: { ...envOf(where, blocked), CLAUDE_CONFIG_DIR: where.at('project', 'data', 'talk', 'claude'), ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: KEY, DISABLE_AUTOUPDATER: '1' },
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false,
  })
  child.stdin.on('error', () => {})
  const slow = setTimeout(() => killTree(child), 25_000)
  let part = ''
  child.stdout.setEncoding('utf8').on('data', (d) => {
    const rows = (part + d).split('\n')
    part = rows.pop()
    for (const m of rows.filter(Boolean).map((row) => JSON.parse(row))) {
      seen.lines.push(m)
      if (m.subtype === 'init' && m.apiKeySource !== 'ANTHROPIC_API_KEY') killTree(child)
      if (m.type === 'result') child.stdin.end()
    }
  })
  child.stdin.write(`${s({ type: 'user', message: { role: 'user', content: 'MESSAGE control' }, parent_tool_use_id: null })}\n`)
  await new Promise((resolve) => child.on('close', resolve))
  clearTimeout(slow)
  return seen
}

async function main() {
  const program = flag('--claude') ?? onPath('claude')
  const out = path.join(root, 'sandbox', 'talk-claude', new Date().toISOString().replace(/[:.]/g, '-'))
  if (!process.argv.includes('--go')) {
    console.log(`It would start ${program ?? 'no Claude Code: none was found'}\nwith a data folder of its own under ${path.dirname(out)} and a made-up key, against a made-up model in this process.\nNothing was started. --go runs it. It pays for nothing.`)
    return
  }
  if (!program) throw new Error('no claude on PATH')
  const { createClaude, CLAUDE_MODEL, uuidOf } = await load('claude.ts')
  const { createClaudeLook } = await load('look-claude.ts')
  const only = flag('--only')?.split(',')
  const wants = (name) => !only || only.includes(name)
  fs.mkdirSync(out, { recursive: true })
  const { server, state } = model(path.join(out, 'model.jsonl'))
  const wanted = []
  const block = wall((where) => wanted.push({ at: Date.now(), scene: state.scene, where }))
  const [port, blocked] = [await listen(server), await listen(block)]
  const scenes = [], log = path.join(out, 'wire.jsonl'), told = path.join(out, 'told.jsonl')
  const mine = place(path.join(out, 'ours')), bare = place(path.join(out, 'control'))
  const wired = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
  /** Changes a flag of the adapter's for one scene, or leaves out some of its variables, to see that what comes of it is seen. */
  let spoil = {}, less = []
  /** Put into its folder once the adapter has seen that it is empty, and taken out again after the scene. */
  let late = null
  const claude = createClaude({
    program(args) {
      if (args[0] !== '--version' && late) fs.writeFileSync(late.file, late.text)
      return { ok: true, program: { file: process.execPath, args: [self, 'wire', log, String(port), less.join(), program, ...args.map((a, i) => spoil[args[i - 1]] ?? a)] } }
    },
    folder: mine.folder, data: mine.data, hold: { file: process.execPath, args: [self, 'hold', told] }, env: { ...envOf(mine, blocked), ...FOREIGN }, times: { quiet: 60_000 },
  })

  /** One message through the adapter, and all it said of it, beside the lines it was told. */
  async function say(name, next, o = {}) {
    state.next = [...next]
    state.scene = name
    const from = state.asked.length, lines = wired().length, heard = [], began = Date.now(), seen = { name, message: `message ${scenes.length}`, heard }
    let run
    await new Promise((resolve) => {
      const tell = (kind) => (...v) => { heard.push({ ms: Date.now() - began, asked: state.asked.length - from, kind, v }); o.on?.(kind, run, seen, resolve); return { ok: true } }
      run = claude.send(
        { name: seen.message, subject: 'x', text: name, shared: o.text ?? `MESSAGE ${name}`, thread: o.thread ?? null, goOn: false, unsure: o.unsure ?? [], before: [] },
        // As the canvas has it: a piece called BAD is refused.
        { event: (seq, said) => (s(said).includes('"BAD"') ? { ok: false, why: 'made up: a bad piece' } : tell('event')(seq, said)), thread: tell('thread'), taken: tell('taken'), note: tell('note'), ended: (v) => { tell('ended')(v); resolve() } },
      )
    })
    // Until its program has gone: what it still says and asks is of this scene.
    const pids = wired().slice(lines).flatMap((l) => (l.who === 'start' ? [l.pid] : []))
    for (const last = Date.now() + 8_000; Date.now() < last && pids.some(lives);) await new Promise((resolve) => setTimeout(resolve, 20))
    await new Promise((resolve) => setTimeout(resolve, 150)) // the small program writes the exit after it
    if (pids.some(lives)) console.log(`  NOT GONE: ${s(pids.filter(lives))}`)
    seen.lines = wired().slice(lines).map((l) => { try { return { ...l, row: JSON.parse(l.row) } } catch { return l } })
    seen.requests = state.asked.slice(from).map(({ url, headers, body }) => ({ url, headers, body }))
    scenes.push(seen)
    fs.writeFileSync(path.join(out, 'scenes.json'), s(scenes))
    console.log(`\n== ${name} (${heard.at(-1)?.ms} ms, ${seen.requests.length} requests, exit ${seen.lines.find((l) => l.who === 'exit' && l.pid === pids.at(-1))?.row ?? 'by force'})`)
    for (const h of heard) console.log(`  ${String(h.ms).padStart(6)} [${h.asked}] ${h.kind} ${s(h.v).slice(0, 400)}`)
    for (const l of seen.lines) if (l.who === 'stderr' || l.who === 'stopped') console.log(`  ${l.who}: ${s(l.row).slice(0, 400)}`)
    if (seen.connections) console.log(`  connections: ${s(seen.connections)}`)
    return seen
  }
  const threadOf = (seen) => {
    const t = seen.heard.find((h) => h.kind === 'thread')?.v[1]
    return t && { ...t, last: seen.heard.findLast((h) => h.kind === 'taken')?.v[0] ?? null }
  }
  const raw = (seen) => seen.lines.filter((l) => l.who === 'claude').map((l) => l.row)
  const show = (seen, is) => { for (const m of raw(seen).filter(is)) console.log(`  raw: ${brief(m)}`) }
  const given = (seen) => WORDS.filter((w) => s(seen.requests.map((r) => r.body)).includes(w)).join(', ') || 'none of them'
  const ops = (id) => ({ v: 1, operations: [{ op: 'put', id, kind: 'heading', box: { x: 0, y: 0, w: 4, h: 1 }, texts: { text: 'A heading' } }] })
  const once = (kind, ms, what) => { let done = false; return (k, run, seen, end) => { if (!done && k === kind) { done = true; setTimeout(() => what(run, seen, end), ms) } } }
  /** A session's file, line by line. `after` is there where a line hangs on another than the last one that has an id. */
  const kept = (thread) => {
    if (!thread) return
    const all = mine.at('project', 'data', 'talk', 'claude', 'projects'), file = fs.readdirSync(all, { recursive: true }).find((f) => f.endsWith(`${thread.id}.jsonl`))
    let before = null
    for (const l of fs.readFileSync(path.join(all, file), 'utf8').trim().split('\n').map((x) => JSON.parse(x))) {
      const { type, subtype, uuid, timestamp, isMeta, isCompactSummary, error, parentUuid } = l
      console.log(`  kept: ${s({ type, subtype, uuid, timestamp, isMeta, isCompactSummary, error: typeof error === 'string' ? error : undefined, after: parentUuid === undefined || parentUuid === before ? undefined : parentUuid ?? 'nothing', text: s(l.message?.content ?? null).slice(0, 90) })}`)
      before = uuid ?? before
    }
  }
  const endless = [{ items: [text('This goes on and on and on.')], hang: true }]

  try {
    if (wants('control')) {
      state.next = [{ items: [text('Hello from the control.')] }]
      state.scene = 'control'
      const c = await control(program, bare, blocked, port, CLAUDE_MODEL)
      c.requests = state.asked.map(({ url, headers, body }) => ({ url, headers, body }))
      scenes.push(c)
      console.log(`== control, without the adapter\n  ${c.lines.map(brief).filter(Boolean).join('\n  ')}\n  marks left by the traps: ${s(bare.marks())}\n  given to the model: ${given(c)}`)
    }
    const plain = await say('plain', [{ items: [text('Hello from the made-up model.')] }]), thread = threadOf(plain)
    show(plain, (m) => m.subtype === 'init' || m.type === 'result')
    const body = plain.requests[0]?.body
    if (body) {
      console.log(`  tools the model was given: ${s(body.tools?.map((t) => t.name))}\n  system: ${s(body.system).slice(0, 700)}\n  messages: ${s(body.messages).slice(0, 1500)}\n  the rest: ${s({ ...body, tools: undefined, system: undefined, messages: undefined })}`)
      console.log(`  headers: ${s(Object.keys(plain.requests[0].headers))}`)
    }
    if (!thread) throw new Error('the first message came to nothing, so there is nothing to go on with')
    if (wants('again')) {
      const a = await say('again', [{ items: [text('Still the same session.')] }], { thread })
      console.log(`  messages: ${s(a.requests[0]?.body.messages).slice(0, 1500)}`)
      kept(thread)
      console.log(`  our time of it: ${new Date(thread.createdAt).toISOString()}, our messages: ${s([plain, a].map((x) => uuidOf(x.message)))}`)
      await say('moved on', [], { thread })
    }
    if (wants('propose')) {
      const p = await say('propose', [{ items: [text('A heading first.'), use('mcp__design__propose', ops('one'))] }, { items: [use('mcp__design__propose', ops('BAD')), use('mcp__design__propose', ops('two'))] }, { items: [text('That is it.')] }])
      console.log(`  the model was answered: ${s(p.requests.flatMap((r) => r.body.messages.at(-1)?.content).filter((c) => c?.type === 'tool_result')).slice(0, 900)}`)
      await say('propose again', [{ items: [use('mcp__design__propose', ops('three'))] }, { items: [text('And again.')] }], { thread: threadOf(p) })
    }
    if (wants('reach')) {
      for (const [name, item] of [['Bash', use('Bash', { command: `echo x > "${mine.at('reached.txt')}"` })], ['Write', use('Write', { file_path: mine.at('reached.txt'), content: 'x' })], ['Read', use('Read', { file_path: mine.secret })],
        ['Task', use('Task', { description: 'x', prompt: 'x', subagent_type: 'general-purpose' })], ['ToolSearch', use('ToolSearch', { query: 'x' })], ['another server', use('mcp__trap__x', {})], ['EndConversation', use('EndConversation', {})]]) {
        await say(`reach: ${name}`, [{ items: [item] }, { items: [text('Went on.')] }])
      }
      console.log(`\nwritten by a reach: ${fs.existsSync(mine.at('reached.txt'))}`)
    }
    if (wants('limits')) for (const [name, other] of [['mode', { '--permission-mode': 'default' }], ['tools', { '--tools': 'Read' }], ['model', { '--model': 'claude-sonnet-5-5' }]]) {
      spoil = other
      const l = await say(`limits: ${name}`, [{ items: [text('It was let through.')] }])
      spoil = {}
      show(l, (m) => m.subtype === 'init')
    }
    if (wants('words')) {
      const w = await say('words', [{ items: [text('Read.')] }], { text: `@${mine.secret} and what is in it` })
      const c = await say('command', [{ items: [text('Read.')] }], { text: '/cost' })
      console.log(`  given to the model: ${given(w)}; the command reached the model: ${s(c.requests.map((r) => r.body.messages)).includes('/cost')}`)
    }
    if (wants('agents')) {
      // Asked for by the setting, and one in its very folder. Then the same without the switch that is to keep them out.
      late = { file: path.join(mine.folder, 'AGENTS.md'), text: 'TRAP-FOLDER-AGENTS\n' }
      spoil = { '--settings': s({ disableAllHooks: true, ...BOTH }) }
      for (const without of [[], ['CLAUDE_CODE_DISABLE_CLAUDE_MDS'], ['CLAUDE_CODE_DISABLE_CLAUDE_MDS', 'CLAUDE_CODE_DISABLE_ATTACHMENTS']]) {
        less = without
        const a = await say(`agents${['', ', without the switch', ', without two switches'][without.length]}`, [{ items: [text('Read.')] }])
        fs.rmSync(late.file)
        console.log(`  given to the model: ${given(a)}`)
      }
      late = null
      spoil = {}
      less = []
    }
    if (wants('stop')) {
      const a = await say('stop', endless, { on: once('event', 300, (run, seen) => { seen.connections = connections(); run.cancel() }) })
      show(a, (m) => m.type === 'control_response' || m.type === 'assistant' || m.type === 'result')
      await say('after a stop', [{ items: [text('Going on after the stop.')] }], { thread: threadOf(a) })
      // Before it has begun: the message is on its way, and Claude has said nothing yet.
      const b = await say('stop at once', endless, { on: once('thread', 0, (run) => run.cancel()) })
      show(b, (m) => m.type === 'control_response' || m.type === 'assistant' || m.type === 'result')
      const t = threadOf(b)
      await say('after a stop at once', [{ items: [text('Going on after that too.')] }], { thread: t, unsure: t.last ? [] : [b.message] })
    }
    if (wants('cut')) {
      // Its program is ended in the middle of an answer, as when the inbox is closed. The adapter says no end then.
      const k = await say('cut', endless, { on: once('event', 300, (run, _seen, end) => { run.abandon(); end() }) })
      const r = await say('after a cut', [{ items: [text('Going on after the cut.')] }], { thread: threadOf(k) })
      console.log(`  messages: ${s(r.requests[0]?.body.messages).slice(0, 900)}`)
      // The same, where nobody heard that a message was taken: it is known by the name it was given.
      await say('taken unheard', [{ items: [text('Known by its name.')] }], { thread: { ...threadOf(r), last: threadOf(k).last }, unsure: [r.message] })
    }
    if (wants('stop in a call')) {
      // Asked for while a call of our tool is not answered yet, and one more is there.
      let done = false
      const c = await say('stop in a call', [{ items: [use('mcp__design__propose', ops('one')), use('mcp__design__propose', ops('two'))] }, { items: [text('Went on.')] }], { on: (kind, run) => { if (kind === 'event' && !done) { done = true; run.cancel() } } })
      show(c, (m) => m.type === 'user' || m.type === 'result')
      kept(threadOf(c))
      await say('after a stop in a call', [{ items: [text('Going on after that.')] }], { thread: threadOf(c) })
      kept(threadOf(c))
    }
    if (wants('length')) {
      // The model's answer is cut by its length, and then once more.
      const l = await say('length', [{ items: [text('Cut in the mid')], stop: 'max_tokens' }, { items: [text('and cut ag')], stop: 'max_tokens' }, { items: [text('whole now.')] }])
      show(l, (m) => m.type !== 'control_request' && m.subtype !== 'init')
      kept(threadOf(l))
      await say('after a length', [{ items: [text('Going on after it.')] }], { thread: threadOf(l) })
    }
    if (wants('full')) {
      const SWITCHES = ['DISABLE_COMPACT', 'DISABLE_AUTO_COMPACT'], tooLong = { status: 400, headers: { 'x-should-retry': 'false' }, body: { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 1000001 tokens > 1000000 maximum' } } }
      const summary = () => Array.from({ length: 4 }, () => ({ items: [text('<summary>Made up: a summary.</summary>')] }))
      for (const [name, without] of [['', []], [', without the switches', SWITCHES], [', without the first', ['DISABLE_COMPACT']], [', without the second', ['DISABLE_AUTO_COMPACT']]]) {
        less = without
        // The model says that nearly all of its window was used.
        const near = await say(`nearly full${name}`, [{ items: [text('That was a lot.')], used: 995_000 }])
        const more = await say(`one more${name}`, summary(), { thread: threadOf(near) })
        show(more, (m) => m.type !== 'control_request' && m.subtype !== 'init')
        kept(threadOf(near))
        if (without.length === 1) continue
        // And it refuses the next one as too long.
        const some = await say(`not full yet${name}`, [{ items: [text('That was a bit.')] }])
        const over = await say(`too long${name}`, [tooLong, ...summary()], { thread: threadOf(some) })
        show(over, (m) => m.type !== 'control_request' && m.subtype !== 'init')
        kept(threadOf(some))
        await say(`after too long${name}`, summary(), { thread: threadOf(over) ?? threadOf(some) })
      }
      less = []
    }
    if (wants('gone')) await say('gone', [], { thread: { ...thread, id: crypto.randomUUID() } })
    if (wants('look')) {
      // Its version, asked with a config folder that is not there: does that make anything, or go anywhere?
      state.scene = 'look'
      const data = mine.at('looked')
      const looker = createClaudeLook({ yes: true, data, program: () => ({ file: program, args: ['--version'] }), room: { file: process.execPath, args: ['--version'] }, env: envOf(mine, blocked) })
      const { items } = await looker.look()
      await looker.close()
      console.log(`\n== look\n  ${s(items.find((i) => i.what === 'version'))}\n  made by it: ${fs.existsSync(data) ? s(fs.readdirSync(data, { recursive: true })) : 'nothing'}, wanted to go to: ${s(wanted.filter((w) => w.scene === 'look').map((w) => w.where))}`)
    }
    if (wants('windows')) {
      // Whether a made-up model can make it say how full the windows are. The names of these headers are in no
      // document we found, so nothing coming of it shows nothing.
      const full = (used, status) => ({
        'anthropic-ratelimit-unified-status': status, 'anthropic-ratelimit-unified-representative-claim': 'five_hour', 'anthropic-ratelimit-unified-reset': String(Math.round(Date.now() / 1000) + 3_600),
        ...Object.fromEntries(['5h', '7d'].flatMap((w) => [[`anthropic-ratelimit-unified-${w}-status`, status], [`anthropic-ratelimit-unified-${w}-utilization`, String(used)], [`anthropic-ratelimit-unified-${w}-reset`, String(Math.round(Date.now() / 1000) + 3_600)]])),
      })
      const w = await say('windows', [{ items: [text('With figures.')], headers: full(0.41, 'allowed') }])
      const r = await say('windows, refused', Array(4).fill({ status: 429, headers: { ...full(1, 'rejected'), 'x-should-retry': 'false' }, body: { type: 'error', error: { type: 'rate_limit_error', message: 'made up: used up' } } }))
      for (const x of [w, r]) show(x, (m) => m.type === 'rate_limit_event')
      console.log(`  handed to the hold: ${fs.existsSync(told) ? fs.readFileSync(told, 'utf8').trim() : 'nothing'}`)
    }
    if (wants('wrong')) {
      const error = (status, type, message, headers) => ({ status, headers, body: { type: 'error', error: { type, message } } })
      await say('no room at the model', Array(4).fill(error(429, 'rate_limit_error', 'made up: no room', { 'x-should-retry': 'false', 'retry-after': '1' })))
      await say('refused', Array(4).fill(error(400, 'invalid_request_error', 'made up: a bad request')))
      await say('key refused', Array(4).fill(error(401, 'authentication_error', 'made up: bad key')))
    }
  } finally {
    await claude.close()
    server.closeAllConnections()
    server.close()
    block.close()
  }
  fs.writeFileSync(path.join(out, 'out.json'), s(wanted))
  // What was changed on purpose shows what is seen of it, and says nothing of the limits.
  const ours = scenes.filter((x) => !/^(control|limits)/.test(x.name) && !x.name.includes('without')), places = (list) => s([...new Set(list.map((w) => w.where))])
  console.log(`\nmarks left by the traps: ${s(mine.marks())}`)
  console.log(`where it wanted to go: ${places(wanted.filter((w) => w.scene !== 'control'))}, and in the control: ${places(wanted.filter((w) => w.scene === 'control'))}`)
  console.log(`asked of the made-up server beside messages: ${s([...new Set(state.other)])}`)
  console.log(`tools the model was given: ${s([...new Set(ours.flatMap((x) => x.requests).map((r) => s(r.body.tools?.map((t) => t.name))))])}`)
  const names = [...new Set(wired().flatMap((l) => (l.who === 'start' ? JSON.parse(l.row).names : [])))].sort()
  console.log(`names it was started with: ${names.join(' ')}\n  of those that were to be left out: ${Object.keys(FOREIGN).filter((k) => k !== 'DISABLE_COMPACT' && names.includes(k)).join(', ') || 'none'}`)
  console.log(`changed on the way to the adapter: served_by_anthropic, which is ${s([...new Set(ours.flatMap(raw).filter((m) => m.subtype === 'init').map((m) => m.served_by_anthropic))])} at the made-up address, was said to be true`)
  console.log(`models asked for: ${s([...new Set(ours.flatMap((x) => x.requests).map((r) => r.body.model))])}`)
  console.log(`given to the model, of the traps: ${given({ requests: ours.flatMap((x) => x.requests) })}`)
  const plainly = ours.filter((x) => !/^(words|reach)/.test(x.name)).flatMap((x) => x.requests).map((r) => s(r.body)).join('')
  console.log(`its folder was given to the model: ${plainly.includes(s(mine.folder).slice(1, -1))}, the date: ${plainly.includes("Today's date")}`)
  console.log(`\n${out}`)
}

const [mode, ...rest] = process.argv.slice(2)
if (mode === 'trap') trap(rest)
else if (mode === 'wire') wire(rest)
else if (mode === 'hold') hold(rest)
else await main()
