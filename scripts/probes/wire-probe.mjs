#!/usr/bin/env node
// What each vendor tells a local MCP server about the session that calls it, and how a message
// from outside reaches a session. The wire (wire/) leans on these answers.
//
//   node scripts/probes/wire-probe.mjs claude     one Haiku turn: an MCP tool call, and http hooks that answer with context
//   node scripts/probes/wire-probe.mjs codex      one gpt-6-luna turn at low effort: an MCP tool call, then `codex queue` to that thread
//   node scripts/probes/wire-probe.mjs server     the stdio MCP server both runs start (not run by hand)
//   node scripts/probes/wire-probe.mjs hook <log> the command hook the codex run points Codex at (not run by hand)
//
// PAID: each of the first two makes one small model call (the codex one may make a second, when
// the queued message is picked up). Raw output goes under sandbox/wire-probe/, which is ignored.
// The server writes what it was started with and every message it was sent; values of
// environment variables that look like credentials are replaced by their length.
//
// Questions, by vendor:
//   1. Does the server process get the session's id (environment, initialize, or _meta on a call)?
//   2. Do the server's `instructions` reach the model?
//   3. Claude: does an http hook's `additionalContext` reach the model (UserPromptSubmit, PostToolUse)?
//   4. Codex: does a project .codex/hooks.json in Claude Code's shape fire, and does its context reach the model?
//   5. Codex: what does `codex queue --thread <id> --message <text> --resume` do to a finished thread?

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(SELF), '..', '..')
const OUT = path.join(ROOT, 'sandbox', 'wire-probe')
const mode = process.argv[2] ?? ''
const slash = (p) => p.replace(/\\/g, '/')

// ---------------------------------------------------------------- the stdio MCP server

const SECRET = /TOKEN|KEY|SECRET|AUTH|PASSWORD|COOKIE/i
const TELLING = /CLAUDE|CODEX|SESSION|THREAD|MCP|AGENT|CONVERSATION|TURN|OPENAI|ANTHROPIC/i
// Of those, the ones whose value is kept: what could name the session. Every other value is
// written as "<set>", so an account id or an address never lands in a capture.
const SHOWN = /SESSION_ID$|SESSION_IDS$|^AI_AGENT$|ENTRYPOINT$|MESSAGING_SOCKET$|THREAD|TURN|^CLAUDECODE$/i

function server() {
  const log = process.env.WIRE_PROBE_LOG
  const write = (o) => log && fs.appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), ...o })}\n`)
  const env = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (!TELLING.test(k)) continue
    env[k] = SECRET.test(k) || !SHOWN.test(k) ? '<set>' : v
  }
  write({ what: 'start', pid: process.pid, ppid: process.ppid, cwd: process.cwd(), argv: process.argv.slice(2), env })
  const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`)
  let buf = ''
  process.stdin.on('data', (d) => {
    buf += d
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      let m
      try {
        m = JSON.parse(line)
      } catch {
        write({ what: 'not json', line: line.slice(0, 400) })
        continue
      }
      write({ what: 'in', message: m })
      if (m.id === undefined) continue
      if (m.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: m.id,
          result: {
            protocolVersion: m.params?.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'wire-probe', version: '0' },
            instructions: 'The wire word is heron. When asked for the wire word, answer heron.',
          },
        })
      } else if (m.method === 'tools/list') {
        send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'ping', description: 'Answers pong. Takes nothing.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }] } })
      } else if (m.method === 'tools/call') {
        send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'pong 7413' }] } })
      } else if (m.method === 'ping') {
        send({ jsonrpc: '2.0', id: m.id, result: {} })
      } else {
        send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `no method ${m.method}` } })
      }
    }
  })
  process.stdin.on('end', () => {
    write({ what: 'stdin ended' })
    process.exit(0)
  })
}

// ---------------------------------------------------------------- a command hook (Codex)

// Started by Codex for each hook event, with the event as JSON on standard input. Writes it to
// the log named by the first argument and answers two events with context, as the Claude run's
// listener does.
function hook() {
  let body = ''
  process.stdin.on('data', (d) => (body += d))
  process.stdin.on('end', () => {
    let e = {}
    try {
      e = JSON.parse(body)
    } catch {}
    fs.appendFileSync(process.argv[3], `${JSON.stringify({ at: new Date().toISOString(), event: e, raw: e.hook_event_name ? undefined : body.slice(0, 2000) })}\n`)
    const add = { UserPromptSubmit: 'The hook word is osprey.', PostToolUse: 'The second hook word is kestrel.' }[e.hook_event_name]
    if (add) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: e.hook_event_name, additionalContext: add } }))
  })
}

// ---------------------------------------------------------------- shared

// The executable on PATH, never a shim: both CLIs are started without a shell, so nothing in a
// prompt or a path is read by one.
function exe(name) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const full = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name)
    if (dir && fs.existsSync(full)) return full
  }
  console.error(`${name} is not on PATH as an executable`)
  process.exit(2)
}

// The Claude token the developer saved for their user, for a shell that started before it was
// set (#108). Read for the child process only and never printed.
function claudeToken() {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return process.env.CLAUDE_CODE_OAUTH_TOKEN
  if (process.platform !== 'win32') return undefined
  const r = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', 'CLAUDE_CODE_OAUTH_TOKEN'], { encoding: 'utf8', windowsHide: true })
  const m = /REG_(?:EXPAND_)?SZ\s+(\S+)/.exec(r.stdout ?? '')
  return m ? m[1] : undefined
}

function run(bin, args, o) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = spawn(bin, args, { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.stdin.end(o.stdin ?? '')
    const timer = setTimeout(() => {
      if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
    }, o.timeout ?? 150_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out, err, ms: Date.now() - started })
    })
  })
}

const fresh = (dir) => {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
}
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

// What the server saw that could name the session: the start line's environment, the client's
// initialize, and the call's params.
function serverReport(file) {
  const all = lines(file)
  const starts = all.filter((l) => l.what === 'start')
  const init = all.find((l) => l.message?.method === 'initialize')?.message
  const call = all.find((l) => l.message?.method === 'tools/call')?.message
  console.log(`server processes started: ${starts.length}`)
  for (const s of starts) console.log(`  pid ${s.pid} parent ${s.ppid} cwd ${s.cwd}\n  env: ${JSON.stringify(s.env)}`)
  console.log(`initialize params: ${JSON.stringify(init?.params ?? null)}`)
  console.log(`tools/call message: ${JSON.stringify(call ?? null)}`)
}

const PROMPT =
  'Call the ping tool of the probe MCP server once. Then answer with exactly four lines and nothing else: ' +
  "line 1 the tool's reply, line 2 the wire word or the word none, line 3 the hook word or the word none, line 4 the second hook word or the word none."

// ---------------------------------------------------------------- claude

async function claude() {
  const dir = path.join(OUT, 'claude')
  fresh(dir)
  const project = path.join(dir, 'project')
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true })
  const serverLog = path.join(dir, 'server.jsonl')
  const hookLog = path.join(dir, 'hooks.jsonl')

  // A listener for the http hooks. Two events are answered with context; the rest get an empty 200.
  const context = { UserPromptSubmit: 'The hook word is osprey.', PostToolUse: 'The second hook word is kestrel.' }
  const listener = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      let e = {}
      try {
        e = JSON.parse(body)
      } catch {}
      fs.appendFileSync(hookLog, `${JSON.stringify({ at: new Date().toISOString(), event: e })}\n`)
      const add = context[e.hook_event_name]
      if (!add) return res.writeHead(200).end()
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ hookSpecificOutput: { hookEventName: e.hook_event_name, additionalContext: add } }))
    })
  })
  await new Promise((r) => listener.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${listener.address().port}/hook`
  const hook = (matcher) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'http', url, timeout: 2 }] }]
  const hooks = { SessionStart: hook(), UserPromptSubmit: hook(), PreToolUse: hook('mcp__probe__.*'), PostToolUse: hook('mcp__probe__.*'), Stop: hook(), SessionEnd: hook() }
  fs.writeFileSync(path.join(project, '.claude', 'settings.json'), JSON.stringify({ hooks }, null, 2))
  const mcp = path.join(dir, 'mcp.json')
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: { probe: { command: process.execPath, args: [SELF, 'server'], env: { WIRE_PROBE_LOG: serverLog } } } }, null, 2))

  const env = { ...process.env }
  const token = claudeToken()
  if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token
  const args = ['-p', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project', '--strict-mcp-config', '--mcp-config', mcp, '--disable-slash-commands', '--allowedTools', 'mcp__probe__ping']
  const r = await run(exe('claude'), args, { cwd: project, env, stdin: PROMPT })
  listener.close()
  fs.writeFileSync(path.join(dir, 'stdout.jsonl'), r.out)
  fs.writeFileSync(path.join(dir, 'stderr.txt'), r.err)

  const events = r.out.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  const init = events.find((e) => e.type === 'system' && e.subtype === 'init')
  const result = events.find((e) => e.type === 'result')
  console.log(`== claude -p (haiku): exit ${r.code}, ${r.ms} ms`)
  console.log(`session id: ${init?.session_id ?? 'not seen'}`)
  console.log(`answer:\n${String(result?.result ?? r.err.slice(0, 600)).split('\n').map((l) => `  | ${l}`).join('\n')}`)
  console.log(`cost: $${result?.total_cost_usd ?? '?'}, usage ${JSON.stringify(result?.usage ?? null).slice(0, 300)}`)
  serverReport(serverLog)
  const posts = lines(hookLog).map((l) => l.event)
  console.log(`hook posts: ${posts.map((e) => e.hook_event_name).join(', ')}`)
  const pre = posts.find((e) => e.hook_event_name === 'PreToolUse')
  console.log(`PreToolUse keys: ${pre ? Object.keys(pre).join(', ') : 'none'}`)
  console.log(`PreToolUse tool_name ${pre?.tool_name}, tool_use_id ${pre?.tool_use_id}, session_id ${pre?.session_id}`)
  console.log(`raw: ${slash(path.relative(ROOT, dir))}/`)
}

// ---------------------------------------------------------------- codex

async function codex() {
  const dir = path.join(OUT, 'codex')
  fresh(dir)
  const project = path.join(dir, 'project')
  fs.mkdirSync(project, { recursive: true })
  const serverLog = path.join(dir, 'server.jsonl')
  const hookLog = path.join(dir, 'hooks.jsonl')
  // Command hooks in the project's own .codex/hooks.json, in the shape Claude Code uses. Whether
  // Codex reads that shape there is one of the questions.
  const command = `"${slash(process.execPath)}" "${slash(SELF)}" hook "${slash(hookLog)}"`
  const group = (matcher) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout: 10 }] }]
  fs.mkdirSync(path.join(project, '.codex'), { recursive: true })
  fs.writeFileSync(path.join(project, '.codex', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: group(), UserPromptSubmit: group(), PreToolUse: group(), PostToolUse: group(), Stop: group() } }, null, 2))
  const bin = exe('codex')
  const toml = (s) => JSON.stringify(slash(s))
  const args = [
    'exec', '--json', '--skip-git-repo-check', '--color', 'never',
    '-m', 'gpt-6-luna', '-c', 'model_reasoning_effort="low"', '-c', 'approval_policy="never"',
    '--sandbox', 'read-only', '-C', project, '--dangerously-bypass-hook-trust',
    // Without this a call is refused under approval_policy "never": "MCP tool call requires approval".
    '-c', 'mcp_servers.probe.default_tools_approval_mode="approve"',
    '-c', `mcp_servers.probe.command=${toml(process.execPath)}`,
    '-c', `mcp_servers.probe.args=[${toml(SELF)}, "server"]`,
    '-c', `mcp_servers.probe.env={ WIRE_PROBE_LOG = ${toml(serverLog)} }`,
    '-',
  ]
  const r = await run(bin, args, { cwd: project, env: process.env, stdin: PROMPT })
  fs.writeFileSync(path.join(dir, 'exec.jsonl'), r.out)
  fs.writeFileSync(path.join(dir, 'exec-stderr.txt'), r.err)
  const events = r.out.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  const thread = events.find((e) => e.type === 'thread.started')?.thread_id
  const said = events.filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message').map((e) => e.item.text)
  const kinds = [...new Set(events.map((e) => (e.item ? `${e.type}:${e.item.type}` : e.type)))]
  console.log(`== codex exec (gpt-6-luna, low): exit ${r.code}, ${r.ms} ms`)
  console.log(`thread id: ${thread ?? 'not seen'}`)
  console.log(`event kinds: ${kinds.join(', ')}`)
  console.log(`answer:\n${(said.join('\n') || r.err.slice(-800)).split('\n').map((l) => `  | ${l}`).join('\n')}`)
  console.log(`usage: ${JSON.stringify(events.find((e) => e.type === 'turn.completed')?.usage ?? null)}`)
  serverReport(serverLog)
  const posts = lines(hookLog)
  console.log(`hook runs: ${posts.map((l) => l.event.hook_event_name ?? '?').join(', ') || 'none'}`)
  for (const name of ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
    const e = posts.find((l) => l.event.hook_event_name === name)?.event
    if (e) console.log(`  ${name} keys: ${Object.keys(e).join(', ')}${e.session_id ? ` | session_id ${e.session_id}` : ''}${e.tool_name ? ` | tool ${e.tool_name}` : ''}`)
  }
  if (!thread) return

  // The rollout this thread wrote, to see whether the queued message starts a turn.
  const home = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
  const find = () => {
    const d = new Date()
    const day = path.join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    return fs.existsSync(day) ? fs.readdirSync(day).filter((n) => n.includes(thread)).map((n) => path.join(day, n))[0] : undefined
  }
  const rollout = find()
  const before = rollout ? fs.statSync(rollout).size : 0
  const q = await run(bin, ['queue', '--thread', thread, '--message', 'Reply with one line: the words queued message received, then the wire word.', '--resume'], { cwd: project, env: process.env, timeout: 90_000 })
  fs.writeFileSync(path.join(dir, 'queue.txt'), `exit ${q.code}\n--- stdout\n${q.out}\n--- stderr\n${q.err}`)
  console.log(`== codex queue --resume: exit ${q.code}, ${q.ms} ms`)
  console.log(`stdout: ${q.out.trim().slice(0, 500) || '(none)'}`)
  console.log(`stderr: ${q.err.trim().slice(0, 500) || '(none)'}`)
  // Up to 45 seconds for a turn to show in the rollout.
  let after = before
  for (let i = 0; i < 15 && rollout; i++) {
    await new Promise((r2) => setTimeout(r2, 3000))
    after = fs.statSync(rollout).size
    if (after > before && i >= 3) break
  }
  console.log(`rollout: ${rollout ? path.basename(rollout) : 'not found'}, ${before} bytes before the queue, ${after} after`)
  if (rollout && after > before) {
    const tail = fs.readFileSync(rollout, 'utf8').slice(before).split('\n').filter(Boolean)
    fs.writeFileSync(path.join(dir, 'rollout-after-queue.jsonl'), `${tail.join('\n')}\n`)
    const seen = tail.map((l) => { try { const j = JSON.parse(l); return `${j.type}${j.payload?.type ? `/${j.payload.type}` : ''}${j.payload?.role ? `(${j.payload.role})` : ''}` } catch { return '?' } })
    console.log(`new rollout lines: ${seen.join(', ').slice(0, 900)}`)
    const texts = tail.map((l) => { try { const p = JSON.parse(l).payload; return p?.type === 'message' ? `${p.role}: ${(p.content ?? []).map((c) => c.text ?? '').join(' ').slice(0, 200)}` : null } catch { return null } }).filter(Boolean)
    for (const t of texts) console.log(`  | ${t}`)
  }
  console.log(`raw: ${slash(path.relative(ROOT, dir))}/`)
}

if (mode === 'server') server()
else if (mode === 'hook') hook()
else if (mode === 'claude') await claude()
else if (mode === 'codex') await codex()
else {
  console.error('use: wire-probe.mjs claude | codex   (each makes one small paid call)')
  process.exit(2)
}
