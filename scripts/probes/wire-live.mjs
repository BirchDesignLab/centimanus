#!/usr/bin/env node
// The wire with both vendors' real clients at once: a Claude Code session claims a folder, a
// Codex session asks for the same folder, is told who holds it, and the two exchange a message
// each, with nobody carrying anything between them.
//
//   node scripts/probes/wire-live.mjs
//
// PAID: one Haiku turn of about a dozen small steps and one gpt-6-luna turn at low effort.
// Both start the wire's own MCP server (wire/src/main.ts mcp) with a records file and a data
// folder under sandbox/wire-live/, so the machine's own are not touched. Raw output goes there.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const OUT = path.join(ROOT, 'sandbox', 'wire-live')
const slash = (p) => p.replace(/\\/g, '/')
const MAIN = path.join(ROOT, 'wire', 'src', 'main.ts')
const NODE_ARGS = ['--disable-warning=ExperimentalWarning', MAIN]

// The executable on PATH, never a shim: both CLIs are started without a shell.
function exe(name) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const full = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name)
    if (dir && fs.existsSync(full)) return full
  }
  console.error(`${name} is not on PATH as an executable`)
  process.exit(2)
}

// The Claude token saved for the user, for a shell that started before it was set (#108). Read
// for the child process only and never printed.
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
    }, o.timeout)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out, err, ms: Date.now() - started })
    })
  })
}

const parse = (text) => text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
const indent = (text) => String(text).split('\n').map((l) => `  | ${l}`).join('\n')

fs.rmSync(OUT, { recursive: true, force: true })
const data = path.join(OUT, 'data')
const project = path.join(OUT, 'project')
const shared = path.join(project, 'shared')
fs.mkdirSync(data, { recursive: true })
fs.mkdirSync(path.join(project, '.claude'), { recursive: true })
fs.mkdirSync(shared, { recursive: true })
fs.writeFileSync(path.join(project, '.claude', 'settings.json'), '{}\n')
const serverArgs = [...NODE_ARGS, 'mcp', '--data', data]

// ---- Claude: claims, then waits to hear, then answers.
const claudePrompt =
  `Use the centimanus tools. 1) Call claim with what "${slash(shared)}", why "repainting the shared folder", forMinutes 10. ` +
  '2) Then repeat, at most 14 times: run the shell command `sleep 8`, then call hear. Stop repeating as soon as hear shows a message from another agent. ' +
  '3) When a message arrived, call say to its sender with the text "haiku here: done in five minutes, I will release it then". ' +
  '4) Answer with three short lines: what claim said, the message you heard (or "none"), what say said (or "none").'
const mcpFile = path.join(OUT, 'mcp.json')
fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { centimanus: { command: process.execPath, args: serverArgs } } }, null, 2))
const claudeEnv = { ...process.env }
const token = claudeToken()
if (token) claudeEnv.CLAUDE_CODE_OAUTH_TOKEN = token
const claude = run(
  exe('claude'),
  ['-p', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project', '--strict-mcp-config', '--mcp-config', mcpFile, '--disable-slash-commands',
    '--allowedTools', 'mcp__centimanus__claim,mcp__centimanus__hear,mcp__centimanus__say,mcp__centimanus__who,Bash(sleep:*)'],
  { cwd: project, env: claudeEnv, stdin: claudePrompt, timeout: 280_000 },
)

// ---- Codex, twelve seconds later: asks for the same folder, is told it is held, asks the holder.
const codexPrompt =
  `Use the centimanus MCP tools. 1) Call claim with what "${slash(shared)}" and why "indexing the shared folder". ` +
  '2) If it is held, call say to the holder with the text "luna here: I need that folder too, when will you be done?". ' +
  '3) Then repeat, at most 6 times: run the shell command `sleep 10`, then call hear. Stop as soon as hear shows a message. ' +
  '4) Answer with three short lines: what claim said, what say said, the message you heard (or "none").'
const toml = (s) => JSON.stringify(slash(s))
const codex = new Promise((r) => setTimeout(r, 12_000)).then(() =>
  run(
    exe('codex'),
    ['exec', '--json', '--skip-git-repo-check', '--color', 'never', '-m', 'gpt-6-luna', '-c', 'model_reasoning_effort="low"', '-c', 'approval_policy="never"', '--sandbox', 'read-only', '-C', project,
      '-c', `mcp_servers.centimanus.command=${toml(process.execPath)}`,
      '-c', `mcp_servers.centimanus.args=[${serverArgs.map(toml).join(', ')}]`,
      '-c', 'mcp_servers.centimanus.default_tools_approval_mode="approve"',
      '-'],
    { cwd: project, env: process.env, stdin: codexPrompt, timeout: 260_000 },
  ),
)

const [c, x] = await Promise.all([claude, codex])
fs.writeFileSync(path.join(OUT, 'claude.jsonl'), c.out)
fs.writeFileSync(path.join(OUT, 'claude-stderr.txt'), c.err)
fs.writeFileSync(path.join(OUT, 'codex.jsonl'), x.out)
fs.writeFileSync(path.join(OUT, 'codex-stderr.txt'), x.err)

const ce = parse(c.out)
const cr = ce.find((e) => e.type === 'result')
console.log(`== claude (haiku): exit ${c.code}, ${Math.round(c.ms / 1000)} s, ${cr?.num_turns ?? '?'} turns, $${cr?.total_cost_usd ?? '?'}`)
console.log(indent(cr?.result ?? c.err.slice(-600)))
const xe = parse(x.out)
const said = xe.filter((e) => e.type === 'item.completed' && e.item?.type === 'agent_message').map((e) => e.item.text)
const calls = xe.filter((e) => e.type === 'item.completed' && e.item?.type === 'mcp_tool_call').map((e) => e.item.tool)
console.log(`== codex (gpt-6-luna, low): exit ${x.code}, ${Math.round(x.ms / 1000)} s, wire calls: ${calls.join(', ') || 'none'}, usage ${JSON.stringify(xe.find((e) => e.type === 'turn.completed')?.usage ?? null)}`)
console.log(indent(said.join('\n') || x.err.slice(-600)))

// ---- What the wire's own log holds.
const log = spawnSync(process.execPath, [...NODE_ARGS, 'log', '--data', data], { encoding: 'utf8' })
console.log(`== the wire's log (exit ${log.status})`)
console.log(indent((log.stdout || log.stderr).trim()))
console.log(`raw: ${slash(path.relative(ROOT, OUT))}/`)
