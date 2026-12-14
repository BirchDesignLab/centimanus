// Can a Codex seat in a linked worktree commit? One paid `codex exec` call (workspace-write, as the
// engine runs it, with the main checkout's .git as --add-dir). Makes a throwaway repo and worktree
// under the OS temp folder, asks the seat to write a file and `git add` and `git commit` it, then
// reports what git says. Raw output goes under sandbox/probes/codex-worktree/.
//   node scripts/probes/codex-worktree-commit.mjs [--no-add-dir] [--model <m>] [--effort <e>]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const flag = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d }
const addDir = !process.argv.includes('--no-add-dir')
const model = flag('--model', 'gpt-6.3-astra')
const effort = flag('--effort', 'high')
const sh = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' })

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-wt-'))
const main = path.join(base, 'main')
const wt = path.join(base, 'wt')
fs.mkdirSync(main)
sh(main, 'init', '-q')
sh(main, '-c', 'user.name=probe', '-c', 'user.email=p@p', 'commit', '-q', '--allow-empty', '-m', 'base')
sh(main, 'worktree', 'add', '-q', '-b', 'probe', wt)
sh(wt, 'config', 'user.name', 'probe')
sh(wt, 'config', 'user.email', 'p@p')

const out = path.join(process.cwd(), 'sandbox', 'probes', 'codex-worktree')
fs.mkdirSync(out, { recursive: true })
const args = ['exec', '-m', model, '-c', `model_reasoning_effort="${effort}"`, '--sandbox', 'workspace-write', '-C', wt, '--color', 'never', '--skip-git-repo-check', ...(addDir ? ['--add-dir', path.join(main, '.git')] : []), '--json', '-o', path.join(out, 'last.txt'), '-']
const prompt = 'Create a file hello.txt containing the word hi, then run `git add hello.txt` and `git commit -m "add hello"`. Report the exact output of each git command, including any error.'
const r = spawnSync('codex', args, { input: prompt, encoding: 'utf8', timeout: 300_000, shell: process.platform === 'win32' })
fs.writeFileSync(path.join(out, 'events.jsonl'), r.stdout ?? '')
fs.writeFileSync(path.join(out, 'stderr.txt'), r.stderr ?? '')
const log = sh(wt, 'log', '--oneline').stdout.trim().split('\n')
console.log(JSON.stringify({ addDir, model, effort, exit: r.status, commitsInWorktree: log.length - 1, log, status: sh(wt, 'status', '--short').stdout.trim(), base }, null, 2))
