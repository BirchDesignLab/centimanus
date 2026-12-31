#!/usr/bin/env node
// Whether CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 keeps CLAUDE_CODE_OAUTH_TOKEN from the shell of a Claude call. The
// documents say that it takes credentials out of what Claude Code starts, and do not name this one. The engine
// gives a call the token set for the user (#108), and what its shell cannot see it cannot write into a file.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/claude-env-scrub.mjs
//       says what it would do and starts nothing
//   node --disable-warning=ExperimentalWarning scripts/probes/claude-env-scrub.mjs --go [--claude <file>]
//       starts the installed Claude Code twice, without the variable and with it
//
// It pays for nothing and asks no real model. What keeps it so (as in talk-real-claude.mjs):
//   - the token is made up, and the address of the model is a server in this process, looked at right before
//     each start: anything but 127.0.0.1 and nothing is started;
//   - the config folder, the user's home and the application folders are new and empty, and of our environment
//     only the names listed in `ALONG` are handed on. The real token is neither read nor looked for;
//   - every proxy variable names a server in this process that writes down where it wanted to go and refuses
//     it. It is not a firewall. On Windows the connections of its processes are looked at too, once a start;
//   - a request with another sign-in than the made-up token ends the program.
// The program is read from where it is installed, and settings for the whole machine would be read.
//
// The arguments are the engine's own for a writable seat (`claudeArgs`), with rules that allow the one
// command. The made-up model asks for that command, which prints `yes` or `no` for each name, never a value.
// Raw output goes to sandbox/claude-env-scrub/<time>/.

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { claudeArgs } from '../../engine/src/seats/claude.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const TOKEN = 'made-up-token-1'
// The first name is a control, set to a word that is no secret: a no for the token counts only beside a yes for it.
const NAMES = ['PROBE_CONTROL', 'CLAUDE_CODE_OAUTH_TOKEN']
const COMMAND = NAMES.map((name) => `printenv ${name} > /dev/null && echo ${name} yes || echo ${name} no`).join('; ')
const ALONG = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432']
const s = JSON.stringify

function onPath(name) {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    const file = path.join(dir, process.platform === 'win32' ? `${name}.exe` : name)
    if (path.isAbsolute(dir) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file
  }
  return null
}
const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

function killTree(child) {
  if (child.exitCode !== null || !child.pid) return
  if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  else child.kill('SIGKILL')
}

/** Where the program and all it started are connected to. */
function connections(pid) {
  if (process.platform !== 'win32' || !pid) return 'not looked at'
  const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId; $ids = @(${pid}); do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId) | Select-Object -Unique) } while ($ids.Count -gt $n); $c = Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess } | ForEach-Object { "$($_.RemoteAddress) $($_.State)" }; ConvertTo-Json -Compress @($c | Select-Object -Unique)`
  try {
    return JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true, timeout: 20_000 }))
  } catch {
    return 'could not be looked at'
  }
}

/** One start of the program, and what came of the one command. */
async function once(program, dir, extra) {
  const at = (...names) => path.join(dir, ...names)
  for (const one of [at('work', '.git'), at('config'), at('tmp'), at('user', 'AppData', 'Roaming'), at('user', 'AppData', 'Local')]) fs.mkdirSync(one, { recursive: true })
  fs.writeFileSync(at('work', '.git', 'HEAD'), 'ref: refs/heads/main\n') // a project of its own, not this checkout
  const seen = { extra, asked: 0, answers: [], signIns: [], wanted: [], other: [], init: null, result: null, connections: null, ended: null }
  let child = null

  // The made-up model: the first request that offers Bash is answered with the one command, any other with a word.
  const model = http.createServer((req, res) => {
    const parts = []
    req.on('data', (d) => parts.push(d)).on('end', () => {
      const raw = Buffer.concat(parts).toString('utf8')
      fs.appendFileSync(at('model.jsonl'), `${s({ method: req.method, url: req.url, headers: req.headers, body: raw })}\n`)
      const by = req.headers.authorization ?? (req.headers['x-api-key'] ? 'an api key' : null)
      if (by !== null && by !== `Bearer ${TOKEN}`) {
        seen.ended = 'it was signed in with something else than the made-up token'
        killTree(child)
        return res.destroy()
      }
      if (req.method !== 'POST' || req.url.split('?')[0] !== '/v1/messages') {
        seen.other.push(`${req.method} ${req.url}`)
        return res.writeHead(req.method === 'HEAD' ? 200 : 404, { 'content-type': 'application/json' }).end(req.method === 'HEAD' ? undefined : '{"type":"error","error":{"type":"not_found_error","message":"not here"}}')
      }
      const body = JSON.parse(raw)
      seen.asked++
      seen.signIns.push(by === null ? 'none' : 'the made-up token')
      const results = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((c) => c.type === 'tool_result')
      if (results.length) {
        seen.answers = results.map((r) => ({ error: r.is_error === true, said: typeof r.content === 'string' ? r.content : (r.content ?? []).map((c) => c.text ?? '').join('') }))
        seen.connections ??= connections(child?.pid)
      }
      const tool = !results.length && body.tools?.some((t) => t.name === 'Bash')
      const block = tool ? { type: 'tool_use', id: `toolu_${seen.asked}`, name: 'Bash', input: { command: COMMAND, description: 'Say whether a name is set' } } : { type: 'text', text: 'Done.' }
      const usage = { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }
      const message = { id: `msg_${seen.asked}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage }
      const stop_reason = tool ? 'tool_use' : 'end_turn'
      if (!body.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(s({ ...message, content: [block], stop_reason }))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const put = (type, v) => res.write(`event: ${type}\ndata: ${s({ type, ...v })}\n\n`)
      put('message_start', { message })
      put('content_block_start', { index: 0, content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' } })
      put('content_block_delta', { index: 0, delta: tool ? { type: 'input_json_delta', partial_json: s(block.input) } : { type: 'text_delta', text: block.text } })
      put('content_block_stop', { index: 0 })
      put('message_delta', { delta: { stop_reason, stop_sequence: null }, usage })
      put('message_stop', {})
      res.end()
    })
  })
  // Where every proxy variable points: it writes down what was asked for and lets nothing through.
  const wall = http.createServer((req, res) => { seen.wanted.push(req.url); res.writeHead(403).end() })
  wall.on('connect', (req, socket) => { seen.wanted.push(req.url); socket.on('error', () => {}); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n') })
  wall.on('clientError', (_e, socket) => socket.destroy())
  const [port, blocked] = [await listen(model), await listen(wall)]

  const proxy = `http://127.0.0.1:${blocked}`
  const env = {
    ...Object.fromEntries(ALONG.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
    USERPROFILE: at('user'), HOME: at('user'), APPDATA: at('user', 'AppData', 'Roaming'), LOCALAPPDATA: at('user', 'AppData', 'Local'), TEMP: at('tmp'), TMP: at('tmp'),
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1',
    CLAUDE_CONFIG_DIR: at('config'), CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
    PROBE_CONTROL: 'set', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ...extra,
  }
  try {
    const base = new URL(env.ANTHROPIC_BASE_URL)
    if (base.hostname !== '127.0.0.1' || [env.HTTP_PROXY, env.HTTPS_PROXY, env.ALL_PROXY].some((p) => new URL(p).hostname !== '127.0.0.1')) throw new Error('an address is not on this machine: nothing was started')
    const args = [...claudeArgs({ label: 'probe', prompt: '', writable: true, extraDirs: [], cwd: at('work'), outDir: dir, timeoutMs: 0 }, {}, crypto.randomUUID()), '--allowedTools', 'Bash(printenv:*)', 'Bash(echo:*)']
    fs.writeFileSync(at('start.json'), s({ program, args, names: Object.keys(env).sort() }))
    child = spawn(program, args, { cwd: at('work'), env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false })
    const slow = setTimeout(() => { seen.ended = 'it took too long'; killTree(child) }, 50_000)
    let out = ''
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; fs.appendFileSync(at('events.jsonl'), d) })
    child.stderr.on('data', (d) => fs.appendFileSync(at('stderr.txt'), d))
    child.stdin.on('error', () => {})
    child.stdin.end('Say whether the name is set.')
    seen.exit = await new Promise((resolve) => child.on('close', resolve).on('error', (e) => resolve(String(e))))
    clearTimeout(slow)
    for (const line of out.split('\n').filter(Boolean)) {
      const m = JSON.parse(line)
      if (m.subtype === 'init') seen.init = { version: m.claude_code_version, permissionMode: m.permissionMode, apiKeySource: m.apiKeySource, tools: m.tools }
      if (m.type === 'result') seen.result = { is_error: m.is_error, result: m.result, denials: m.permission_denials }
    }
  } finally {
    for (const server of [model, wall]) {
      server.closeAllConnections()
      server.close()
    }
  }
  fs.writeFileSync(at('seen.json'), JSON.stringify(seen, null, 2))
  return seen
}

const i = process.argv.indexOf('--claude')
const program = i >= 0 ? process.argv[i + 1] : onPath('claude')
if (!process.argv.includes('--go')) {
  console.log(`It would start ${program ?? 'no Claude Code: none was found'} twice, with a made-up token,\nagainst a made-up model in this process, and have its shell say whether the name is set.\nNothing was started. --go runs it. It pays for nothing.`)
} else {
  if (!program) throw new Error('no claude on PATH')
  const out = path.join(root, 'sandbox', 'claude-env-scrub', new Date().toISOString().replace(/[:.]/g, '-'))
  for (const [name, extra] of [['without', {}], ['with', { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' }]]) {
    const seen = await once(program, path.join(out, name), extra)
    console.log(`== ${name} CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1\n${JSON.stringify(seen, null, 2)}`)
  }
  console.log(out)
}
