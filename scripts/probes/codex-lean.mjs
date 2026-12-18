#!/usr/bin/env node
// What a lean Codex seat saves (#99): the first turn's input_tokens of one `codex exec --json`
// call with the engine's lean flags, and of one without them, on the same one-word prompt.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/codex-lean.mjs
//       prints the two command lines and starts nothing
//   node --disable-warning=ExperimentalWarning scripts/probes/codex-lean.mjs --yes [--model <m>] [--effort <e>] [--repo <dir>]
//       makes the two calls. Paid: two short Codex calls, so ask first. The model is gpt-6-luna,
//       Codex's cheapest, unless --model names another; the effort is low.
//
// The arguments are the engine's own (codexArgs in engine/src/seats/codex.ts), read only, in a
// read-only sandbox on this repo (or --repo, a repo with an AGENTS.md), with the environment a seat gets.
// The prompt asks the seat to name its AGENTS.md's first heading without reading a file, so its
// reply says whether a lean seat still has the project's instructions. Raw events go to
// sandbox/codex-lean/<lean|default>.jsonl, stderr beside them, and the figures to
// sandbox/codex-lean/summary.json. Printed: each call's exit code, time and first-turn token
// counts. No prompt, reply or credential beyond the one-word prompt.
//
// The figures belong in the comment above LEAN in engine/src/seats/codex.ts, as Claude's do.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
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
const repo = path.resolve(flag('--repo', root))
const prompt = 'Do not run any command or read any file. If your instructions include an AGENTS.md, reply with its first line exactly. Otherwise reply with the one word: NONE'

const out = path.join(root, 'sandbox', 'codex-lean')
const req = { label: 'probe', prompt, cwd: repo, writable: false, extraDirs: [], outDir: out, timeoutMs: 300_000, model, effort }
const calls = [
  { name: 'lean', args: codexArgs(req, path.join(out, 'lean-last.txt'), null, { lean: true, windowsSandbox: readWindowsSandbox() }) },
  { name: 'default', args: codexArgs(req, path.join(out, 'default-last.txt'), null, { lean: false }) },
]

if (!go) {
  for (const c of calls) console.log(`${c.name}: codex ${c.args.join(' ')}`)
  console.log('\nNothing was started. --yes makes the two calls (paid).')
  process.exit(0)
}

fs.mkdirSync(out, { recursive: true })
const bin = which('codex')
const version = spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout.trim()
const summary = { at: new Date().toISOString(), version, model, effort, repo, prompt, calls: [] }

for (const c of calls) {
  const t0 = Date.now()
  const r = spawnSync(bin, c.args, { cwd: repo, env: seatEnv(['CODEX_HOME']), input: prompt, encoding: 'utf8', timeout: req.timeoutMs, maxBuffer: 64 * 1024 * 1024 })
  const ms = Date.now() - t0
  fs.writeFileSync(path.join(out, `${c.name}.jsonl`), r.stdout ?? '')
  fs.writeFileSync(path.join(out, `${c.name}-stderr.txt`), r.stderr ?? '')
  const events = String(r.stdout ?? '').split('\n').flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l)] : []
    } catch {
      return []
    }
  })
  const first = events.find((e) => e.type === 'turn.completed' && e.usage)?.usage ?? null
  const lastFile = path.join(out, `${c.name}-last.txt`)
  const reply = fs.existsSync(lastFile) ? fs.readFileSync(lastFile, 'utf8').trim().slice(0, 200) : null
  const row = { name: c.name, argv: c.args, code: r.status, ms, reply, inputTokens: first?.input_tokens ?? null, cachedInputTokens: first?.cached_input_tokens ?? null, outputTokens: first?.output_tokens ?? null }
  summary.calls.push(row)
  console.log(`${c.name}: exit ${r.status}, ${(ms / 1000).toFixed(1)}s, input_tokens ${row.inputTokens ?? 'none'} (cached ${row.cachedInputTokens ?? 'none'}), output_tokens ${row.outputTokens ?? 'none'}, reply: ${row.reply ?? 'none'}`)
}

fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2))
console.log(`\nRaw output and summary.json in ${path.relative(root, out)}`)
