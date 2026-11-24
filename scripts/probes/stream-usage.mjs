// Does a Claude seat's stream-json output carry per-reply counts as a transcript does?
// Reads raw seat output already captured (no CLI started) and holds each reply's last line
// against the seat's own result line.
// node scripts/probes/stream-usage.mjs [events.jsonl ...]
// With no arguments it reads the slice 0 captures under sandbox/engine-plan/.

import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const base = 'sandbox/engine-plan'
const defaults = [
  'launch/run/agents/01-builder/events.jsonl',
  'launch-control/run/agents/01-builder/events.jsonl',
  'resume/claude-single/events.jsonl',
  'resume/claude-pair-a/events.jsonl',
  'resume/claude-pair-b/events.jsonl',
].map((p) => join(base, p))

const files = process.argv.length > 2 ? process.argv.slice(2) : defaults
const out = []
const say = (s) => {
  out.push(s)
  console.log(s)
}

for (const file of files) {
  if (!existsSync(file)) {
    say(`${file}: missing`)
    continue
  }
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l)
      } catch {
        return null
      }
    })
    .filter(Boolean)
  const last = new Map()
  let linesPerReply = 0
  let stamped = 0
  let result = null
  for (const o of lines) {
    if (o.type === 'assistant' && o.message?.usage && typeof o.message.id === 'string') {
      last.set(o.message.id, o.message.usage)
      linesPerReply++
      if (typeof o.timestamp === 'string') stamped++
    }
    if (o.type === 'result') result = o
  }
  const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const u of last.values()) {
    sum.input += u.input_tokens ?? 0
    sum.output += u.output_tokens ?? 0
    sum.cacheRead += u.cache_read_input_tokens ?? 0
    sum.cacheWrite += u.cache_creation_input_tokens ?? 0
  }
  const u = result?.usage
  const res = u
    ? {
        input: u.input_tokens,
        output: u.output_tokens,
        cacheRead: u.cache_read_input_tokens,
        cacheWrite: u.cache_creation_input_tokens,
        thinking: u.output_tokens_details?.thinking_tokens,
      }
    : null
  say(`${file}`)
  say(`  replies ${last.size}, assistant lines ${linesPerReply}, with a timestamp ${stamped}`)
  say(`  sum of last lines ${JSON.stringify(sum)}`)
  say(`  result line       ${res ? JSON.stringify(res) : 'none'}`)
  if (res) {
    const same = ['input', 'cacheRead', 'cacheWrite'].every((k) => sum[k] === res[k])
    say(`  input and cache ${same ? 'match' : 'differ'}; output ${sum.output === res.output ? 'matches' : `${sum.output} of ${res.output}`}`)
  }
}

mkdirSync(join('sandbox', 'stream-usage'), { recursive: true })
writeFileSync(join('sandbox', 'stream-usage', 'out.txt'), out.join('\n') + '\n')
