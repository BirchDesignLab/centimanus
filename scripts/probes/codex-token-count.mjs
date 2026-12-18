// The `token_count` lines of one Codex rollout, read only and with nothing else of it (#100). Each such
// `event_msg` line carries one reply's token usage, the model's context window and the account's windows,
// with a time. Every other line (instructions, prompt, replies, tool calls) is left out, and so is
// `rate_limits.credits`, which is account detail nothing reads. No vendor call is made.
//
//   node scripts/probes/codex-token-count.mjs [<rollout.jsonl>] [--out <file>]
//
// With no file, the newest rollout under $CODEX_HOME (or ~/.codex)/sessions. Prints the lines, or writes
// them to --out. engine/test/fixtures/codex/rollout-token-count.jsonl was made with it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2)
const at = args.indexOf('--out')
const out = at >= 0 ? args[at + 1] : null
const given = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--out') ?? null

function newest() {
  const root = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions')
  let best = null
  const walk = (dir) => {
    let list = []
    try {
      list = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of list) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) {
        const m = fs.statSync(p).mtimeMs
        if (!best || m > best.m) best = { p, m }
      }
    }
  }
  walk(root)
  return best?.p ?? null
}

const file = given ?? newest()
if (!file) {
  console.error('no rollout found')
  process.exit(1)
}
const kept = []
for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
  let j
  try {
    j = JSON.parse(raw)
  } catch {
    continue
  }
  if (j?.type !== 'event_msg' || j.payload?.type !== 'token_count') continue
  if (j.payload.rate_limits && 'credits' in j.payload.rate_limits) j.payload.rate_limits.credits = null
  kept.push(JSON.stringify(j))
}
const text = kept.length ? `${kept.join('\n')}\n` : ''
if (out) {
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, text)
  console.error(`${kept.length} token_count line(s) from ${path.basename(file)} to ${out}`)
} else process.stdout.write(text)
