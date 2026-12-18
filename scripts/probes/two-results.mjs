#!/usr/bin/env node
// #74: a `claude -p` call that leaves a background command behind writes more than one `result`.
// One paid call on Haiku, made the way the engine's Claude seat makes it (engine/src/seats/claude.ts:
// stream-json, the lean flags, the prompt on stdin, permission mode auto), in a throwaway folder.
//
//   node scripts/probes/two-results.mjs [--model haiku] [--sleep 20]
//
// The seat is asked to start a command in the background, not wait for it, and answer at once.
// When the command ends, Claude Code wakes the seat for one more turn. What this settles:
// - how many `result` events come, and in what order with the rest;
// - what tells a background follow-up apart (subtype, num_turns, the prompt that woke it);
// - whether each result's usage and modelUsage are that turn's or the whole call's so far.
// The raw stream goes under sandbox/probes/two-results/<stamp>/; the summary is printed. It prints
// no token, path or prompt text beyond the probe's own.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const argv = process.argv.slice(2)
const opt = (name, dflt) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : dflt)
const model = opt('--model', 'haiku')
const sleep = Number(opt('--sleep', '20'))

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const out = path.resolve('sandbox', 'probes', 'two-results', stamp)
fs.mkdirSync(out, { recursive: true })
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'two-results-'))

const prompt = [
  `Start this shell command in the background (the Bash tool's run_in_background), and do not wait for it: node -e "setTimeout(() => console.log('background done'), ${sleep * 1000})"`,
  'Then, without checking on it, answer with exactly one line: FIRST ANSWER: started.',
  'If you are later told the background command ended, answer with exactly one line: SECOND ANSWER: noted.',
].join('\n')

const LEAN = ['--setting-sources', 'project', '--strict-mcp-config', '--disable-slash-commands', '--exclude-dynamic-system-prompt-sections']
const args = ['-p', '--model', model, '--output-format', 'stream-json', '--verbose', ...LEAN, '--tools', 'Bash,Read', '--permission-mode', 'auto']
fs.writeFileSync(path.join(out, 'argv.json'), JSON.stringify(['claude', ...args], null, 2))

const t0 = Date.now()
const child = spawn('claude', args, { cwd: work, shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
const chunks = []
const errs = []
const seenAt = []
let buf = ''
child.stdout.on('data', (d) => {
  chunks.push(d)
  buf += d.toString('utf8')
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    buf = buf.slice(i + 1)
    seenAt.push(Date.now() - t0)
  }
})
child.stderr.on('data', (d) => errs.push(d))
child.stdin.end(prompt)
const code = await new Promise((done) => child.on('close', done))
const text = Buffer.concat(chunks).toString('utf8')
fs.writeFileSync(path.join(out, 'events.jsonl'), text)
fs.writeFileSync(path.join(out, 'stderr.txt'), Buffer.concat(errs).toString('utf8'))

const events = text.split('\n').filter((l) => l.trim()).map((l) => {
  try {
    return JSON.parse(l)
  } catch {
    return { type: '(unparsed)' }
  }
})
const kinds = events.map((e, i) => `${seenAt[i] ?? '?'}ms ${e.type}${e.subtype ? `/${e.subtype}` : ''}`)
const results = events.map((e, i) => ({ e, i })).filter(({ e }) => e.type === 'result')
const usersAfterFirst = results.length ? events.slice(results[0].i + 1).filter((e) => e.type === 'user') : []
const summary = {
  model, sleep, exit: code, ms: Date.now() - t0, events: events.length, results: results.length,
  each: results.map(({ e, i }) => ({
    at: i, ms: seenAt[i], subtype: e.subtype, is_error: e.is_error, num_turns: e.num_turns, duration_ms: e.duration_ms,
    result: typeof e.result === 'string' ? e.result.slice(0, 200) : e.result,
    usage: e.usage ? { in: e.usage.input_tokens, out: e.usage.output_tokens, cacheRead: e.usage.cache_read_input_tokens, cacheWrite: e.usage.cache_creation_input_tokens } : null,
    modelUsage: e.modelUsage ? Object.fromEntries(Object.entries(e.modelUsage).map(([k, m]) => [k, { in: m.inputTokens, out: m.outputTokens, cacheRead: m.cacheReadInputTokens, cacheWrite: m.cacheCreationInputTokens }])) : null,
    total_cost_usd: e.total_cost_usd, session_id: e.session_id ? 'same as first' : null,
    keys: Object.keys(e).sort(),
  })),
  sameSession: results.every(({ e }) => e.session_id === results[0]?.e.session_id),
  // What woke the seat after the first result: the first user line's content, cut short.
  wokenBy: usersAfterFirst.slice(0, 2).map((u) => JSON.stringify(u.message?.content ?? u).slice(0, 300)),
  order: kinds,
}
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2))
fs.rmSync(work, { recursive: true, force: true })
console.log(JSON.stringify({ ...summary, order: undefined }, null, 2))
console.log(`raw: ${out}`)
