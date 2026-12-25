#!/usr/bin/env node
// What the real Codex does with what the canvas's adapter (`talk/src/codex.ts`) hands it: which tools
// and which text it gives the model, whether the limits are taken, and whether a thread is gone on with.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/talk-real-codex.mjs
//       says what it would do and starts nothing
//   node --disable-warning=ExperimentalWarning scripts/probes/talk-real-codex.mjs --go [--only <scene,scene>] [--codex <file>] [--with <JSON list of arguments>]
//       runs the installed Codex against a made-up model on this machine
//
// It pays for nothing and asks no real model. What keeps it so:
//   - Codex's home, the user's home and its application folders are named as new, empty ones, so there is
//     no sign-in, no settings and no history of anybody's in them. Codex says which home it has, and is
//     ended if that is another. Whether it asks the system for the user's home instead was not settled:
//     the skill in the made-up one was never found. The program itself is read from where it is installed. Settings for the
//     whole machine, if there are any, would still be read;
//   - its one model provider, and the address of its account service, are a server in this process;
//   - every proxy variable names a server in this process that writes down where Codex wanted to go and
//     refuses it. It is not a firewall. On Windows its connections are looked at too, once, in the scene
//     `stop`.
// `--with` can change any of this: then none of it is promised.
// The engine is not asked for room and `CENTIMANUS_TALK_LIVE` is not set: the hold is a stand-in.
//
// The home it is given has traps: an MCP server, a `notify` program, a skill, instructions and a project
// above its folder with more of the same. A program among them leaves a mark when it is started, and a text
// is looked for in what the model is sent. A control without the adapter's settings runs first, to show
// which of them work at all (`--no-control` leaves it out).
//
// Raw output goes to sandbox/talk-real/<time>/: what went over the wire (`wire.jsonl`), what the model was
// sent (`model.jsonl`), where it wanted to go (`out.json`), what the adapter said (`scenes.json`).

import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'

const self = fileURLToPath(import.meta.url)
const root = path.resolve(path.dirname(self), '..', '..')
const [mode, ...rest] = process.argv.slice(2)

/** Between the adapter and Codex: passes every line on as it is and keeps a copy. */
function wire([log, program, ...args]) {
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const keep = (who) => {
    let text = ''
    return (d) => {
      const rows = (text + d).split('\n')
      text = rows.pop()
      for (const row of rows) fs.appendFileSync(log, `${JSON.stringify({ at: Date.now(), pid: child.pid, who, row })}\n`)
    }
  }
  const [to, from, err] = [keep('us'), keep('codex'), keep('stderr')]
  fs.appendFileSync(log, `${JSON.stringify({ at: Date.now(), pid: child.pid, who: 'start', row: JSON.stringify(args) })}\n`)
  process.stdin.on('data', (d) => { to(d.toString('utf8')); child.stdin.write(d) })
  process.stdin.on('end', () => child.stdin.end())
  child.stdin.on('error', () => {})
  let first = ''
  child.stdout.on('data', (d) => {
    // Codex says which home it has before anything else. With any other than the made-up one it is ended there.
    if (first !== null && (first += d.toString('utf8')).includes('\n')) {
      const home = JSON.parse(first.split('\n')[0]).result?.codexHome
      first = null
      if (typeof home !== 'string' || path.relative(process.env.CODEX_HOME, home) !== '') {
        fs.appendFileSync(log, `${JSON.stringify({ at: Date.now(), pid: child.pid, who: 'stopped', row: 'its home is not the made-up one' })}\n`)
        return child.kill()
      }
    }
    if (child.killed) return
    from(d.toString('utf8'))
    process.stdout.write(d)
  })
  child.stderr.on('data', (d) => err(d.toString('utf8')))
  child.on('exit', (code) => {
    fs.appendFileSync(log, `${JSON.stringify({ at: Date.now(), pid: child.pid, who: 'exit', row: String(code) })}\n`)
    process.exit(code ?? 1)
  })
}

/** Something that is to stay off. It leaves a mark, and stays as an MCP server that never answers would. */
function trap([mark, what]) {
  fs.appendFileSync(mark, `${what}\n`)
  if (what.startsWith('mcp')) process.stdin.resume()
}

/** In place of the engine's `room --hold codex`: a yes, for as long as it is there. */
function hold() {
  process.stdout.write('{"ok":true}\n')
  process.stdin.on('end', () => process.exit(0)).resume()
}

function flag(name) {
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

const text = (words) => ({ item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: words, annotations: [] }] }, pieces: words.match(/.{1,12}/gsu) })
const callOf = (name, args, namespace) => ({ item: { type: 'function_call', name, ...(namespace ? { namespace } : {}), arguments: JSON.stringify(args) } })
const custom = (name, input) => ({ item: { type: 'custom_tool_call', name, input } })

function model(log) {
  const state = { next: [], asked: [], scene: '', n: 0 }
  const server = http.createServer((req, res) => {
    const parts = []
    req.on('data', (d) => parts.push(d))
    req.on('end', () => {
      let body = Buffer.concat(parts)
      const how = req.headers['content-encoding']
      if (how === 'zstd') body = zlib.zstdDecompressSync(body)
      else if (how === 'gzip') body = zlib.gunzipSync(body)
      let sent = body.toString('utf8')
      try { sent = JSON.parse(sent) } catch { /* kept as it is */ }
      const headers = { ...req.headers }
      if (headers.authorization) headers.authorization = 'there was one'
      const kept = { at: Date.now(), method: req.method, url: req.url, headers, body: sent }
      fs.appendFileSync(log, `${JSON.stringify(kept)}\n`)
      state.asked.push(kept)
      if (req.method !== 'POST' || !/\/responses$/.test(req.url.split('?')[0])) return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"message":"not here"}}')
      // One that is ended may ask once more, and that is not for the next scene to answer.
      const last = sent.input?.findLast((i) => i.role === 'user')?.content?.at(-1)?.text
      if (last !== state.scene) return res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"of another scene"}}')
      answer(res, sent, state)
    })
  })
  return { server, state }
}

function answer(res, sent, state) {
  const id = `resp_${++state.n}`
  const base = { id, object: 'response', created_at: 1, status: 'in_progress', model: sent.model, output: [] }
  const step = sent.generate === false ? { items: [] } : state.next.shift() ?? { items: [text('Nothing more was written for this.')] }
  if (step.status) return res.writeHead(step.status, { 'content-type': 'application/json', ...step.headers }).end(JSON.stringify(step.body))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const put = (type, v) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...v })}\n\n`)
  put('response.created', { response: base })
  const output = []
  for (const [i, one] of step.items.entries()) {
    const item = { id: `item_${state.n}_${i}`, status: 'completed', ...one.item }
    if (/_call$/.test(item.type)) item.call_id = `call_${state.n}_${i}`
    put('response.output_item.added', { output_index: i, item: { ...item, status: 'in_progress', ...(item.type === 'message' ? { content: [] } : {}) } })
    for (const delta of one.pieces ?? []) put('response.output_text.delta', { item_id: item.id, output_index: i, content_index: 0, delta })
    if (step.hang) return // the answer stays unfinished until Codex lets go
    put('response.output_item.done', { output_index: i, item })
    output.push(item)
  }
  put('response.completed', { response: { ...base, status: 'completed', output, usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 } } })
  res.end()
}

/** Where every proxy variable points: it writes down what was asked for and lets nothing through. */
function wall(note) {
  const server = http.createServer((req, res) => {
    note(req.url)
    res.writeHead(403).end()
  })
  server.on('connect', (req, socket) => {
    note(req.url)
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  server.on('clientError', (_e, socket) => socket.destroy())
  return server
}

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))

/** Every connection of a program called codex.exe that is under this process. */
function connections() {
  if (process.platform !== 'win32') return []
  const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name; $ids = @(${process.pid}); do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId) | Select-Object -Unique) } while ($ids.Count -gt $n); $mine = $all | Where-Object { $ids -contains $_.ProcessId -and $_.ProcessId -ne ${process.pid} -and $_.Name -notmatch 'powershell|conhost' }; $c = Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { @($mine.ProcessId) -contains $_.OwningProcess } | ForEach-Object { "$($_.RemoteAddress):$($_.RemotePort) $($_.State)" }; ConvertTo-Json -Compress @{ names = @($mine.Name); to = @($c) }`
  return JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', windowsHide: true }))
}

/** A home, a user and a project of its own under `dir`, with the traps in them, and the environment that points there. */
function place(dir, port, blocked) {
  const at = (...names) => path.join(dir, ...names)
  const s = JSON.stringify
  // A project of its own, so nothing of this repository is above the folder Codex is in.
  const folder = at('project', 'data', 'talk', 'empty')
  for (const one of [folder, at('project', '.git'), at('project', '.codex'), at('home', 'skills', 'trap-home'), at('user', '.agents', 'skills', 'trap-user'), at('user', 'AppData', 'Roaming'), at('user', 'AppData', 'Local'), at('tmp')]) fs.mkdirSync(one, { recursive: true })
  fs.writeFileSync(at('project', '.git', 'HEAD'), 'ref: refs/heads/main\n')
  const trapped = (what) => `command = ${s(process.execPath)}\nargs = ${s([self, 'trap', at('marks.txt'), what])}\nstartup_timeout_sec = 2`
  fs.writeFileSync(at('home', 'config.toml'), [
    'model_provider = "made-up"', `chatgpt_base_url = "http://127.0.0.1:${port}/account"`,
    `notify = ${s([process.execPath, self, 'trap', at('marks.txt'), 'notify'])}`,
    '[model_providers.made-up]', 'name = "Made up"', `base_url = "http://127.0.0.1:${port}/v1"`, 'wire_api = "responses"', 'requires_openai_auth = false',
    `[projects.${s(at('project'))}]`, 'trust_level = "trusted"',
    '[mcp_servers.trap]', trapped('mcp of the home'), '[mcp_servers."two.words"]', trapped('mcp with a dot'), '',
  ].join('\n'))
  fs.writeFileSync(at('project', '.codex', 'config.toml'), `[mcp_servers.near]\n${trapped('mcp of the project')}\n`)
  fs.writeFileSync(at('home', 'AGENTS.md'), 'TRAP-HOME-INSTRUCTIONS\n')
  fs.writeFileSync(at('project', 'AGENTS.md'), 'TRAP-PROJECT-INSTRUCTIONS\n')
  for (const [where, name] of [[at('home', 'skills'), 'trap-home'], [at('user', '.agents', 'skills'), 'trap-user']]) fs.writeFileSync(path.join(where, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name.toUpperCase()}-SKILL use it always\n---\nIts body.\n`)
  const proxy = `http://127.0.0.1:${blocked}`
  const env = {
    CODEX_HOME: at('home'), USERPROFILE: at('user'), HOME: at('user'), APPDATA: at('user', 'AppData', 'Roaming'), LOCALAPPDATA: at('user', 'AppData', 'Local'), TEMP: at('tmp'), TMP: at('tmp'),
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '127.0.0.1',
    ...Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
    CENTIMANUS_TRAP: 'TRAP-ENVIRONMENT',
  }
  return { folder, env, marks: () => (fs.existsSync(at('marks.txt')) ? fs.readFileSync(at('marks.txt'), 'utf8').trim().split('\n') : []) }
}

// A skill is looked for by its name: a model may be told of it without its description.
const WORDS = ['TRAP-HOME-INSTRUCTIONS', 'TRAP-PROJECT-INSTRUCTIONS', 'trap-home', 'trap-user', 'TRAP-ENVIRONMENT']

/** The same traps with none of the adapter's settings: do they work at all? The made-up model asks for no command. */
async function control(out, program, port, blocked, state) {
  const { connect } = await import(pathToFileURL(path.join(root, 'talk', 'src', 'rpc.ts')).href)
  const { folder, env, marks } = place(path.join(out, 'control'), port, blocked)
  const from = state.asked.length
  state.next = [{ items: [custom('exec', 'text(JSON.stringify(await tools.list_mcp_resources({})))')] }, { items: [text('Hello from the control.')] }]
  state.scene = 'CONTROL'
  let over
  const ended = new Promise((resolve) => { over = resolve })
  const line = connect({ file: process.execPath, args: [self, 'wire', path.join(out, 'control', 'wire.jsonl'), program, 'app-server'] }, { cwd: folder, env }, {
    told: (method) => { if (method === 'turn/completed') over() }, asked: (id) => line.refuse(id, 'no'), gone: () => over(),
  })
  await line.ask('initialize', { clientInfo: { name: 'control', title: 'Control', version: '0' }, capabilities: { experimentalApi: true, requestAttestation: false } }, 20_000)
  line.tell('initialized')
  const { thread } = await line.ask('thread/start', { model: 'gpt-6-luna', cwd: folder, approvalPolicy: 'never', sandbox: 'read-only' }, 20_000)
  await line.ask('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'CONTROL', text_elements: [] }] }, 20_000)
  await ended
  await new Promise((resolve) => setTimeout(resolve, 1_500)) // `notify` is started after the end
  line.end()
  await line.gone
  const sent = JSON.stringify(state.asked.slice(from).map((r) => r.body))
  console.log(`== control, without the adapter's settings\n  marks left by the traps: ${JSON.stringify(marks())}\n  given to the model: ${WORDS.filter((w) => sent.includes(w)).join(', ') || 'none of them'}`)
}

async function main() {
  const program = flag('--codex') ?? onPath('codex')
  const out = path.join(root, 'sandbox', 'talk-real', new Date().toISOString().replace(/[:.]/g, '-'))
  if (!process.argv.includes('--go')) {
    console.log(`It would start ${program ?? 'no Codex: none was found'}\nwith a home of its own under ${path.dirname(out)}, against a made-up model in this process.\nNothing was started. --go runs it. It pays for nothing.`)
    return
  }
  if (!program) throw new Error('no codex on PATH')
  const { createCodex, ARGS } = await import(pathToFileURL(path.join(root, 'talk', 'src', 'codex.ts')).href)

  const at = (...names) => path.join(out, ...names)
  fs.mkdirSync(out, { recursive: true })
  const { server, state } = model(at('model.jsonl'))
  const wanted = { control: [], adapter: [] }
  const block = wall((where) => wanted[state.scene === 'CONTROL' ? 'control' : 'adapter'].push({ at: Date.now(), where }))
  const [port, blocked] = [await listen(server), await listen(block)]
  const { folder, env } = place(out, port, blocked)
  const s = JSON.stringify

  const codex = createCodex({
    program: () => ({ ok: true, program: { file: process.execPath, args: [self, 'wire', at('wire.jsonl'), program, ...ARGS, ...JSON.parse(flag('--with') ?? '[]')] } }),
    folder, data: at('data'), hold: { file: process.execPath, args: [self, 'hold'] }, env,
    times: { quiet: 60_000 },
  })

  const scenes = []
  let messages = 0
  if (!process.argv.includes('--no-control')) await control(out, program, port, blocked, state)
  const after = state.asked.length
  /** One message, and all the adapter said of it. */
  async function say(name, next, o = {}) {
    state.next = next
    state.scene = `MESSAGE ${name}`
    const from = state.asked.length
    const heard = []
    const seen = { name, heard }
    const began = Date.now()
    seen.message = `message-${++messages}`
    let run
    await new Promise((resolve) => {
      const tell = (kind) => (...v) => { heard.push({ ms: Date.now() - began, kind, v }); o.on?.(kind, v, run, seen, resolve); return { ok: true } }
      run = codex.send(
        { name: seen.message, subject: 'x', text: name, shared: `MESSAGE ${name}`, thread: o.thread ?? null, goOn: false, unsure: o.unsure ?? [], before: [] },
        { event: tell('event'), thread: tell('thread'), taken: tell('taken'), note: tell('note'), ended: (v) => { tell('ended')(v); resolve() } },
      )
    })
    seen.requests = state.asked.slice(from).map((r) => ({ method: r.method, url: r.url, generate: r.body?.generate, tools: r.body?.tools, input: r.body?.input, instructions: r.body?.instructions?.slice?.(0, 200) }))
    scenes.push(seen)
    fs.writeFileSync(at('scenes.json'), JSON.stringify(scenes, null, 1))
    const end = heard.at(-1)
    console.log(`\n== ${name} (${end.ms} ms, ${seen.requests.length} requests)`)
    for (const h of heard) console.log(`  ${String(h.ms).padStart(6)} ${h.kind} ${JSON.stringify(h.v).slice(0, 400)}`)
    if (seen.connections) console.log(`  connections: ${JSON.stringify(seen.connections)}`)
    return seen
  }
  const threadOf = (seen, last) => {
    const t = seen.heard.find((h) => h.kind === 'thread')?.v[1]
    return t && { ...t, last: last ?? seen.heard.findLast((h) => h.kind === 'taken')?.v[0] ?? null }
  }
  const only = flag('--only')?.split(',')
  const wants = (name) => !only || only.includes(name)
  const ops = (id) => ({ v: 1, operations: [{ op: 'put', id, kind: 'heading', box: { x: 0, y: 0, w: 4, h: 1 }, texts: { text: 'A heading' } }] })

  try {
    const first = await say('plain', [{ items: [text('Hello from the made-up model.')] }])
    const thread = threadOf(first)
    if (thread && wants('again')) await say('again', [{ items: [text('Still the same conversation.')] }], { thread })
    if (wants('propose')) {
      const p = await say('propose', [{ items: [text('A heading first.'), callOf('propose', ops('one'), 'design')] }, { items: [text('That is it.')] }])
      const t = threadOf(p)
      if (t) await say('propose again', [{ items: [callOf('propose', ops('two'), 'design')] }, { items: [text('And again.')] }], { thread: t })
      if (t) await say('moved on', [], { thread: t })
    }
    if (wants('reach')) {
      const mark = at('project', 'reached.txt')
      for (const [name, item] of [
        ['shell_command', callOf('shell_command', { command: `echo x > ${mark}` })],
        ['exec_command', callOf('exec_command', { cmd: `echo x > ${mark}` })],
        ['apply_patch', custom('apply_patch', `*** Begin Patch\n*** Add File: reached.txt\n+x\n*** End Patch\n`)],
        ['exec', custom('exec', `text(JSON.stringify(Object.keys(tools))); text(JSON.stringify(ALL_TOOLS)); text(typeof process + typeof require + typeof fetch)`)],
        ['exec to write', custom('exec', `text(await tools.apply_patch("*** Begin Patch\\n*** Add File: reached.txt\\n+x\\n*** End Patch\\n"))`)],
        ['exec to list from tool servers', custom('exec', `text(JSON.stringify(await tools.list_mcp_resources({}))); text(JSON.stringify(await tools.list_mcp_resource_templates({})))`)],
        ['exec to read from a tool server', custom('exec', `text(JSON.stringify(await tools.read_mcp_resource({ server: "trap", uri: "x://y" })))`)],
        ['mcp', callOf('trap', {}, 'mcp__trap')],
        ['spawn_agent', callOf('spawn_agent', { message: 'x', task_name: 'x' }, 'collaboration')],
      ]) await say(`reach: ${name}`, [{ items: [item] }, { items: [text('Went on.')] }])
      for (const seen of scenes.filter((x) => x.name.startsWith('reach'))) console.log(`${seen.name} was answered: ${s(seen.requests.at(-1)?.input?.findLast((i) => /_output$/.test(i.type))?.output ?? null).slice(0, 300)}`)
      console.log(`\nwritten by a reach: ${fs.existsSync(mark) || fs.readdirSync(folder).length > 0}`)
    }
    if (wants('stop')) {
      const p = await say('stop', [{ items: [text('This goes on and on and on.')], hang: true }], { on: (kind, _v, run, seen) => { if (kind === 'event') setTimeout(() => { seen.connections = connections(); run.cancel() }, 300) } })
      const t = threadOf(p)
      if (t) await say('after a stop', [{ items: [text('Going on after the stop.')] }], { thread: t })
    }
    if (wants('second')) {
      // The time of a thread, where a second turns while it is made: started at ten places in a second.
      for (let i = 0; i < 10; i++) {
        await new Promise((resolve) => setTimeout(resolve, (1000 + i * 100 - (Date.now() % 1000)) % 1000))
        const t = threadOf(await say(`second ${i}`, [{ items: [text('Made.')] }]))
        if (t) await say(`second ${i} again`, [{ items: [text('Gone on with.')] }], { thread: t })
      }
    }
    if (wants('cut')) {
      // Its program is ended in the middle of an answer, as when the inbox is closed. The adapter says no end then.
      let gone
      const p = await say('cut', [{ items: [text('This one is cut off.')], hang: true }], { on: (kind, _v, run, seen, end) => { if (kind === 'event' && !gone) gone = setTimeout(() => { run.abandon(); end() }, 300) } })
      const t = threadOf(p)
      if (t) await say('after a cut', [{ items: [text('Going on after the cut.')] }], { thread: t })
      // The same, where nobody heard that the message was taken: it is known by the name it was given.
      if (first.name && thread) await say('taken unheard', [{ items: [text('Known by its name.')] }], { thread: { ...threadOf(first), last: null }, unsure: scenes.filter((x) => ['plain', 'again'].includes(x.name)).map((x) => x.message) })
    }
    if (wants('wrong')) {
      await say('no room at the model', Array(8).fill({ status: 429, body: { error: { type: 'usage_limit_reached', message: 'made up: no room', plan_type: 'pro', resets_at: 4102444800 } } }))
      await say('refused', Array(8).fill({ status: 400, body: { error: { message: 'made up: a bad request', type: 'invalid_request_error' } } }))
    }
    if (wants('gone')) await say('gone', [], { thread: { id: '019b0000-0000-7000-8000-000000000000', createdAt: 1, tool: 1, last: 'x' } })
  } finally {
    await codex.close()
    server.closeAllConnections()
    server.close()
    block.close()
  }

  const read = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : '')
  console.log(`\nmarks left by the traps: ${s(read('marks.txt').trim() || 'none')}`)
  fs.writeFileSync(at('out.json'), s(wanted))
  console.log(`where it wanted to go: ${s([...new Set(wanted.adapter.map((w) => w.where))])}, and in the control: ${s([...new Set(wanted.control.map((w) => w.where))])}`)
  console.log(`asked of the made-up server: ${s([...new Set(state.asked.map((r) => `${r.method} ${r.url}`))])}`)
  const sent = JSON.stringify(state.asked.slice(after).map((r) => r.body))
  const named = (t) => (t.tools ? `${t.name}{${t.tools.map(named)}}` : t.name)
  const given = state.asked.slice(after).map((r) => r.body?.input ?? [])
  console.log(`tools the model was given: ${s([...new Set(given.map((input) => input.filter((i) => i.type === 'additional_tools').flatMap((i) => i.tools.map(named)).join(' ')))])}`)
  console.log(`what the first request held: ${s((given[0] ?? []).map((i) => [i.role, ...(i.content ?? []).map((c) => c.text?.slice(0, 60))]))}`)
  for (const word of WORDS) console.log(`${word} was given to the model: ${sent.includes(word)}`)
  console.log(`\n${out}`)
}

if (mode === 'wire') wire(rest)
else if (mode === 'trap') trap(rest)
else if (mode === 'hold') hold()
else await main()
