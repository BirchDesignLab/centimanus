#!/usr/bin/env node
// Probe: which hook events does Claude Code post over HTTP, and what does each carry?
//
// Runs `claude -p` in a throwaway project under sandbox/ whose own .claude/settings.json points
// every hook at a listener in this process. Nothing outside sandbox/ is touched: the run loads
// project settings only (--setting-sources project), so user-scope plugins and hooks stay out.
//
//   node scripts/probes/hook-probe.mjs                 every scenario
//   node scripts/probes/hook-probe.mjs permission      one scenario
//
// Each scenario is one Haiku call on the CLI's own login. Raw payloads land in
// sandbox/hook-probe/captures/ (not committed: they hold local paths). What was learned is
// written up in scripts/probes/README.md.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const project = path.join(repo, 'sandbox', 'hook-probe')
const captures = path.join(project, 'captures')

const HTTP_EVENTS = [
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
  'PostToolBatch',
  'Notification',
  'Stop',
  'StopFailure',
  'SubagentStart',
  'SubagentStop',
  'SessionEnd',
]

const SCENARIOS = {
  // A read that is allowed, then a write nobody is there to approve.
  permission: {
    prompt: 'First use the Read tool to read note.txt. Then use the Bash tool to run exactly: mkdir made-by-probe . Then reply with one word: done.',
    args: ['--tools', 'Bash,Read', '--permission-mode', 'default'],
  },
  // The turn ends while a background command is still running: what does Stop carry?
  background: {
    prompt: 'Use the Bash tool with run_in_background set to true to run exactly: node -e "setTimeout(()=>{},15000)" . Do not wait for it. Then reply with one word: started.',
    args: ['--tools', 'Bash', '--permission-mode', 'default', '--allowedTools', 'Bash(node:*)'],
  },
  // A subagent: which events carry agent_id, and what do SubagentStart and SubagentStop hold?
  subagent: {
    prompt: 'Use the Agent tool once to start a general-purpose subagent with the prompt "Read note.txt and report its first word." Then reply with the word the subagent reported.',
    args: ['--tools', 'Agent,Read', '--permission-mode', 'default'],
  },
  // The listener is shut before this one runs: how does a dead endpoint surface?
  down: {
    prompt: 'Reply with one word: ok.',
    args: ['--tools', 'Read', '--permission-mode', 'default'],
    listenerDown: true,
  },
}

function which(name) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD').split(';') : ['']
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const ext of ['', ...exts]) {
      const full = path.join(dir, name + ext)
      if (dir && fs.existsSync(full) && fs.statSync(full).isFile()) return full
    }
  }
  throw new Error(`"${name}" was not found on PATH`)
}

// Ours minus every agent variable, so the run never inherits the session that launched it.
function cleanEnv() {
  const out = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC|OPENAI|CODEX)/.test(k.toUpperCase())) continue
    out[k] = v
  }
  return out
}

function writeProject(port) {
  fs.mkdirSync(path.join(project, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(project, 'note.txt'), 'birch is the tree you could write on\n')
  const handler = { type: 'http', url: `http://127.0.0.1:${port}/hook/probe`, timeout: 3 }
  const hooks = {}
  for (const event of HTTP_EVENTS) hooks[event] = [{ hooks: [handler] }]
  fs.writeFileSync(path.join(project, '.claude', 'settings.json'), JSON.stringify({ hooks }, null, 2))
}

function listen() {
  return new Promise((resolve) => {
    const seen = []
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const at = Date.now()
        let body = null
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        } catch {
          body = { unparsed: Buffer.concat(chunks).toString('utf8').slice(0, 2000) }
        }
        seen.push({ at, method: req.method, url: req.url, contentType: req.headers['content-type'], bytes: Buffer.concat(chunks).length, body })
        res.writeHead(200).end()
      })
    })
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port }))
  })
}

function run(bin, args, input, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn(bin, args, { cwd: project, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d))
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d))
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr, ms: Date.now() - t0 })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

// Local paths out of anything written to disk.
function scrub(text) {
  const home = os.homedir()
  return text.split(home).join('~').split(home.replaceAll('\\', '\\\\')).join('~').split(home.replaceAll('\\', '/')).join('~')
}

function shape(value, depth = 0) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return value.length ? `[${shape(value[0], depth + 1)}] x${value.length}` : '[]'
  if (typeof value === 'object') {
    if (depth >= 2) return '{...}'
    return '{ ' + Object.entries(value).map(([k, v]) => `${k}: ${shape(v, depth + 1)}`).join(', ') + ' }'
  }
  if (typeof value === 'string') return value.length > 40 ? `string(${value.length})` : JSON.stringify(value)
  return String(value)
}

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const names = wanted.length ? wanted : Object.keys(SCENARIOS)
const bin = which('claude')
fs.mkdirSync(captures, { recursive: true })

for (const name of names) {
  const scenario = SCENARIOS[name]
  if (!scenario) throw new Error(`unknown scenario "${name}"`)
  const { server, seen, port } = await listen()
  writeProject(port)
  if (scenario.listenerDown) await new Promise((r) => server.close(r))

  const args = ['-p', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project', '--strict-mcp-config', '--disable-slash-commands', ...scenario.args]
  const ran = await run(bin, args, scenario.prompt, 150_000)
  // Late posts (SessionEnd) arrive as the process exits.
  await new Promise((r) => setTimeout(r, 1500))
  if (!scenario.listenerDown) await new Promise((r) => server.close(r))

  const t0 = seen[0]?.at ?? 0
  const lines = ran.stdout.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  const result = [...lines].reverse().find((l) => l.type === 'result')

  fs.writeFileSync(path.join(captures, `${name}.hooks.json`), scrub(JSON.stringify(seen, null, 2)))
  fs.writeFileSync(path.join(captures, `${name}.stdout.jsonl`), scrub(ran.stdout))
  if (ran.stderr) fs.writeFileSync(path.join(captures, `${name}.stderr.txt`), scrub(ran.stderr))

  console.log(`\n=== ${name}: exit ${ran.code}, ${ran.ms} ms, ${seen.length} hook posts, cost $${result?.total_cost_usd ?? '?'}`)
  console.log(`result: ${JSON.stringify(result?.result ?? null)?.slice(0, 200)}  denials: ${result?.permission_denials?.length ?? 0}`)
  for (const s of seen) {
    const b = s.body ?? {}
    const { hook_event_name, ...rest } = b
    console.log(`  +${String(s.at - t0).padStart(5)}ms ${String(hook_event_name).padEnd(18)} ${s.bytes}b  ${scrub(shape(rest))}`)
  }
  // How hook trouble shows in the stream, if at all.
  const hookish = lines.filter((l) => /hook/i.test(l.subtype ?? '') || /hook/i.test(l.type ?? ''))
  if (hookish.length) console.log(`  stream lines mentioning hooks: ${hookish.length}; first: ${scrub(JSON.stringify(hookish[0])).slice(0, 400)}`)
  if (ran.stderr.trim()) console.log(`  stderr: ${scrub(ran.stderr.trim()).slice(0, 600)}`)
}
