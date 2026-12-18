#!/usr/bin/env node
// End to end, with nothing shared touched: a real inbox, real hooks, a real Claude Code run.
//
//   node scripts/probes/end-to-end.mjs
//
// 1. Starts the inbox on its own port with its own journal under sandbox/.
// 2. Installs the hooks with scripts/hooks.mjs into a throwaway project's settings file (the
//    same code path as the real install, pointed at a different file).
// 3. Runs one `claude -p` Haiku turn there that asks for a permission nobody grants.
// 4. Reads back what the inbox made of it.
// 5. Posts two made-up events under the id of the desktop session most recently on screen, to
//    see the title, the link and the "seen" rule work against the app's real records.
// 6. Uninstalls the hooks and stops the inbox.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const base = path.join(repo, 'sandbox', 'e2e')
const project = path.join(base, 'project')
const settings = path.join(project, '.claude', 'settings.json')
const port = 7719
const env = { ...process.env, CENTIMANUS_PORT: String(port), CENTIMANUS_DATA: path.join(base, 'data') }
const origin = `http://127.0.0.1:${port}`
const node = process.execPath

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

function cleanEnv() {
  const out = {}
  for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDE|ANTHROPIC|OPENAI|CODEX)/.test(k.toUpperCase())) out[k] = v
  return out
}

const get = async (p) => (await fetch(origin + p)).json()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const hooks = (...args) => spawnSync(node, [path.join(repo, 'scripts', 'hooks.mjs'), ...args, '--file', settings], { env, encoding: 'utf8' }).stdout.trim()

fs.rmSync(base, { recursive: true, force: true })
fs.mkdirSync(path.join(project, '.claude'), { recursive: true })
fs.writeFileSync(path.join(project, 'note.txt'), 'birch is the tree you could write on\n')

const t0 = Date.now()
const server = spawn(node, ['--disable-warning=ExperimentalWarning', path.join(repo, 'server', 'src', 'main.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
let serverOut = ''
server.stdout.on('data', (d) => (serverOut += d))
server.stderr.on('data', (d) => (serverOut += d))

try {
  for (let i = 0; i < 100; i++) {
    try {
      await get('/api/health')
      break
    } catch {
      await sleep(100)
    }
  }
  console.log(`1. inbox up in ${Date.now() - t0} ms`)
  console.log(serverOut.trim().split('\n').map((l) => `     ${l}`).join('\n'))

  console.log(`2. ${hooks('install').split('\n').pop()}`)
  console.log(`     ${hooks('status').split('\n').slice(1).join('\n     ')}`)

  const args = ['-p', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--setting-sources', 'project', '--strict-mcp-config', '--disable-slash-commands', '--tools', 'Bash,Read', '--permission-mode', 'default']
  const prompt = 'First use the Read tool to read note.txt. Then use the Bash tool to run exactly: mkdir made-by-probe . Then reply with one word: done.'
  const ran = spawnSync(which('claude'), args, { cwd: project, env: cleanEnv(), input: prompt, encoding: 'utf8', timeout: 150_000, windowsHide: true })
  const lines = ran.stdout.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l))
  const result = lines.findLast((l) => l.type === 'result')
  const sessionId = result?.session_id ?? lines.find((l) => l.session_id)?.session_id
  console.log(`3. claude -p exit ${ran.status}, cost $${result?.total_cost_usd}, session ${sessionId}`)
  if (ran.stderr.trim()) console.log(`     stderr: ${ran.stderr.trim().slice(0, 300)}`)

  await sleep(500)
  const health = await get('/api/health')
  const detail = await get(`/api/sessions/${sessionId}`)
  console.log(`4. journal: ${health.events} events, ${health.dropped} dropped, desktop records ${health.desktopKnown ? 'found' : 'not found'}`)
  console.log(`     state: group=${detail.row.group} ended=${detail.row.ended} firstClass=${detail.row.firstClass} project=${detail.row.project} turns=${detail.turns}`)
  console.log(`     said last: ${JSON.stringify(detail.lastMessage?.slice(0, 90))}`)
  for (const t of [...detail.trail].reverse()) console.log(`     ${t.event.padEnd(18)} ${t.summary.slice(0, 80)}`)
  const inbox = await get('/api/inbox')
  console.log(`     in the list: ${inbox.rows.some((r) => r.id === sessionId) ? 'yes' : 'no (a headless run that ended is nobody\'s move)'}`)

  // 5. The desktop app's own records.
  const { DesktopIndex, defaultDesktopDir } = await import('../../server/src/desktop.ts')
  const dir = defaultDesktopDir()
  const newest = dir
    ? fs
        .readdirSync(dir, { recursive: true })
        .filter((f) => path.basename(f).startsWith('local_') && f.endsWith('.json'))
        .map((f) => path.join(dir, f))
        .map((f) => ({ f, m: fs.statSync(f).mtimeMs }))
        .sort((a, b) => b.m - a.m)[0]
    : null
  if (!newest) console.log('5. no desktop session records on this machine: skipped')
  else {
    const record = JSON.parse(fs.readFileSync(newest.f, 'utf8'))
    const index = new DesktopIndex(dir)
    const t1 = Date.now()
    index.refresh()
    console.log(`5. desktop records indexed in ${Date.now() - t1} ms`)
    const token = fs.readFileSync(path.join(base, 'data', 'token'), 'utf8').trim()
    const post = (body) => fetch(`${origin}/hook/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: record.cliSessionId, cwd: record.cwd, ...body }) })
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'A made-up prompt, for the probe only.' })
    await post({ hook_event_name: 'Stop', last_assistant_message: 'A made-up final message, for the probe only.', background_tasks: [] })
    const row = (await get('/api/inbox')).rows.find((r) => r.id === record.cliSessionId)
    console.log(`     found by its Claude Code id: ${row ? 'yes' : 'no'}`)
    if (row) {
      console.log(`     title from the app: ${row.title === record.title ? 'matches' : 'differs'} (${row.title.length} characters)`)
      console.log(`     link: ${row.link?.replace(/local_.*/, 'local_<id>')}   firstClass=${row.firstClass} project=${row.project}`)
      console.log(`     group=${row.group} seen=${row.seen}   (unseen: it was last on screen ${Math.round((Date.now() - record.lastFocusedAt) / 1000)} s ago, before this stop)`)
    }
  }
} finally {
  console.log(`6. ${hooks('uninstall')}; settings now: ${fs.readFileSync(settings, 'utf8').trim()}`)
  server.kill()
}
