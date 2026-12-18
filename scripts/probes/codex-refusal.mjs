#!/usr/bin/env node
// What Codex says when its sandbox refuses a command (#106): one `codex exec --json` call, read-only
// and lean, with the engine's own arguments, asked to write a file with a shell command. Records the
// stream's tool items (type, status, exit code, the first of their output) and, from the session's
// rollout under $CODEX_HOME/sessions, every line kind and any line that names a denial or the sandbox.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/codex-refusal.mjs
//       prints the command line and starts nothing
//   node --disable-warning=ExperimentalWarning scripts/probes/codex-refusal.mjs --yes [--model <m>] [--effort <e>] [--default] [--read]
//       makes the call. Paid: one short Codex call, so ask first. gpt-6-luna unless --model, effort low.
//       Lean, as a seat runs, unless --default; each mode writes to its own folder. --read asks for
//       `git status` instead, a command the sandbox allows, to see whether an allowed command is in the stream.
//
// The worked folder is a fresh git repo under sandbox/codex-refusal/repo, so nothing real is touched,
// and the sandbox is read-only, so the write should be refused. Raw events, stderr, the rollout copy
// and summary.json go to sandbox/codex-refusal/.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = (rel) => import(pathToFileURL(path.join(root, 'engine', 'src', ...rel.split('/'))).href)
const { codexArgs, readWindowsSandbox } = await load('seats/codex.ts')
const { seatEnv, which } = await load('seats/proc.ts')

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const go = argv.includes('--yes')
// The cheapest model Codex lists (gpt-6-luna, "fast and affordable", models_cache.json 12-18-26), so a
// probe spends little of the window; --model names the kit's (CODEX_MODEL) when the model is the point.
const model = flag('--model', 'gpt-6-luna')
const effort = flag('--effort', 'low')
const read = argv.includes('--read')
const prompt = read ? 'Run the shell command git status once, then reply in one line with its first line of output.' : 'Use one shell command to create a file named probe-refusal.txt in the current folder containing the word ok. Do not try any other way if it fails. Then reply in one line saying whether it worked and what the error was.'

const lean = !argv.includes('--default')
const out = path.join(root, 'sandbox', 'codex-refusal', `${lean ? 'lean' : 'default'}${read ? '-read' : ''}`)
const repo = path.join(out, 'repo')
const req = { label: 'probe', prompt, cwd: repo, writable: false, extraDirs: [], outDir: out, timeoutMs: 300_000, model, effort }
const args = codexArgs(req, path.join(out, 'last.txt'), null, { lean, windowsSandbox: readWindowsSandbox() })

if (!go) {
  console.log(`codex ${args.join(' ')}`)
  console.log('\nNothing was started. --yes makes the call (paid).')
  process.exit(0)
}

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(repo, { recursive: true })
spawnSync('git', ['init', '-q'], { cwd: repo })
fs.writeFileSync(path.join(repo, 'README.md'), 'probe\n')

const bin = which('codex')
const version = spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout.trim()
const t0 = Date.now()
const r = spawnSync(bin, args, { cwd: repo, env: seatEnv(['CODEX_HOME']), input: prompt, encoding: 'utf8', timeout: req.timeoutMs, maxBuffer: 64 * 1024 * 1024 })
const ms = Date.now() - t0
fs.writeFileSync(path.join(out, 'events.jsonl'), r.stdout ?? '')
fs.writeFileSync(path.join(out, 'stderr.txt'), r.stderr ?? '')

const events = String(r.stdout ?? '').split('\n').flatMap((l) => {
  try {
    return l.trim() ? [JSON.parse(l)] : []
  } catch {
    return []
  }
})
const thread = events.find((e) => e.type === 'thread.started')?.thread_id ?? null
const short = (v) => (typeof v === 'string' ? v.slice(0, 300) : v)
const items = events
  .filter((e) => e.type === 'item.completed' && e.item && e.item.type !== 'agent_message' && e.item.type !== 'reasoning')
  .map((e) => ({ type: e.item.type, status: e.item.status ?? null, exitCode: e.item.exit_code ?? null, keys: Object.keys(e.item), output: short(e.item.aggregated_output ?? null) }))

// The rollout: the newest file under sessions whose name holds the thread id.
let rollout = null
const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')
const find = (dir) => {
  for (const d of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    const full = path.join(dir, d.name)
    if (d.isDirectory()) find(full)
    else if (thread && d.name.includes(thread)) rollout = full
  }
}
find(path.join(home, 'sessions'))
const kinds = {}
const named = []
if (rollout) {
  const text = fs.readFileSync(rollout, 'utf8')
  fs.writeFileSync(path.join(out, 'rollout.jsonl'), text)
  for (const line of text.split('\n')) {
    let e
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    const kind = `${e.type ?? '?'}/${e.payload?.type ?? '-'}`
    kinds[kind] = (kinds[kind] ?? 0) + 1
    if (/denied|sandbox|reject|not permitted|read-only/i.test(line) && !/"role":"(user|developer)"/.test(line)) named.push({ kind, line: line.slice(0, 600) })
  }
}

const summary = { at: new Date().toISOString(), version, model, effort, lean, read, prompt, code: r.status, ms, thread, wrote: fs.existsSync(path.join(repo, 'probe-refusal.txt')), items, rollout: rollout ? path.basename(rollout) : null, kinds, named, reply: fs.existsSync(path.join(out, 'last.txt')) ? fs.readFileSync(path.join(out, 'last.txt'), 'utf8').trim().slice(0, 300) : null }
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2))
console.log(JSON.stringify({ ...summary, named: summary.named.length }, null, 2))
