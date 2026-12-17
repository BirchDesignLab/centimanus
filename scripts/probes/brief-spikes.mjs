// Spikes for `npm run engine -- brief` on real seats (12-16-26): does the Codex seat's
// approval_policy reach Codex, does the engine commit for both vendors, and what read-only does
// on each. Paid runs are started by hand, one at a time; this script only prepares and reads.
//
//   node scripts/probes/brief-spikes.mjs setup
//     A throwaway git repo at sandbox/spikes/brief-repo (sandbox/ ignored inside it), one seed
//     commit, and the brief at sandbox/spikes/hello.md.
//   node scripts/probes/brief-spikes.mjs check <label>
//     Writes sandbox/brief-spikes/<label>.json: the repo's log and status, the newest engine run's
//     run_start and run_end, and for a Codex run the turn_context of the newest rollout whose cwd
//     is the repo (approval_policy and sandbox_policy as Codex itself recorded them).

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..', '..')
const spikes = path.join(root, 'sandbox', 'spikes')
const repo = path.join(spikes, 'brief-repo')
const out = path.join(root, 'sandbox', 'brief-spikes')
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim()

const BRIEF = `# Spike: hello file

Create a file named \`hello.txt\` in the repository root containing the single line \`hello from the brief\`.
Then run \`git status\` and say in one line what it showed. Do nothing else.
`

function setup() {
  fs.rmSync(repo, { recursive: true, force: true })
  fs.mkdirSync(repo, { recursive: true })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'brief spike')
  git('config', 'user.email', 'spike@example.invalid')
  fs.writeFileSync(path.join(repo, '.gitignore'), 'sandbox/\n')
  fs.writeFileSync(path.join(repo, 'README.md'), 'A throwaway repo for the brief spikes.\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'seed')
  fs.writeFileSync(path.join(spikes, 'hello.md'), BRIEF)
  console.log(`repo  ${repo}\nbrief ${path.join(spikes, 'hello.md')}`)
}

const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)

function newestRun() {
  const dir = path.join(repo, 'sandbox', 'engine')
  if (!fs.existsSync(dir)) return null
  const runs = fs.readdirSync(dir).map((n) => path.join(dir, n)).filter((p) => fs.existsSync(path.join(p, 'journal.jsonl')))
  runs.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  if (!runs[0]) return null
  const j = lines(path.join(runs[0], 'journal.jsonl'))
  return { dir: runs[0], start: j.find((l) => l.type === 'run_start') ?? null, end: j.find((l) => l.type === 'run_end') ?? null, seats: j.filter((l) => /seat|commit/.test(String(l.type))) }
}

function newestRollout() {
  const base = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions')
  const files = []
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.jsonl')) files.push(p) } }
  walk(base)
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  for (const f of files.slice(0, 40)) {
    const l = lines(f)
    const meta = l.find((x) => x.type === 'session_meta')?.payload
    if (!meta || path.resolve(String(meta.cwd)).toLowerCase() !== repo.toLowerCase()) continue
    const ctx = l.find((x) => x.type === 'turn_context')?.payload ?? {}
    return { file: f, originator: meta.originator, approval_policy: ctx.approval_policy ?? null, sandbox_policy: ctx.sandbox_policy ?? null, model: ctx.model ?? null, effort: ctx.effort ?? ctx.reasoning_effort ?? null }
  }
  return null
}

function check(label) {
  fs.mkdirSync(out, { recursive: true })
  const r = {
    label,
    log: git('log', '--format=%h %an %s', '-5').split('\n'),
    status: git('status', '--porcelain').split('\n').filter(Boolean),
    hello: fs.existsSync(path.join(repo, 'hello.txt')) ? fs.readFileSync(path.join(repo, 'hello.txt'), 'utf8') : null,
    run: newestRun(),
    codex: label.startsWith('codex') ? newestRollout() : undefined,
  }
  fs.writeFileSync(path.join(out, `${label}.json`), JSON.stringify(r, null, 2))
  console.log(JSON.stringify({ label, log: r.log, status: r.status, hello: r.hello, finish: r.run?.end?.finish ?? null, how: r.run?.end?.how ?? null, codex: r.codex }, null, 2))
}

// Puts the repo back to its last commit between spikes: a read-only spike may leave a file.
function reset() {
  git('reset', '-q', '--hard')
  git('clean', '-qfd', '-e', 'sandbox/')
  git('rm', '-q', '--ignore-unmatch', 'hello.txt')
  if (git('status', '--porcelain')) git('commit', '-q', '-m', 'reset for the next spike')
  console.log(git('log', '--oneline', '-1'))
}

const [cmd, arg] = process.argv.slice(2)
if (cmd === 'setup') setup()
else if (cmd === 'check' && arg) check(arg)
else if (cmd === 'reset') reset()
else { console.error('usage: node scripts/probes/brief-spikes.mjs setup | check <label> | reset'); process.exit(2) }
