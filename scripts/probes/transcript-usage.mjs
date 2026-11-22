#!/usr/bin/env node
// Cuts a test fixture from a real Claude Code transcript: the token usage lines and nothing else.
//
//   node scripts/probes/transcript-usage.mjs <session.jsonl> [--take 40] [--out <file>]
//
// Kept from each assistant line: type, isSidechain, message.id (renumbered m1, m2, ...),
// message.model and the numbers in message.usage. Every other line is kept as its type alone, so
// a reader still has to skip them. No prompt, reply, tool input, path or id leaves the transcript.
// It prints what it saw and the totals a correct reader must reach, counted here independently.
//
// Why: a transcript writes one line per content block, so one API reply appears on several lines
// with the same message.id. Summing every line counts a reply several times over.

import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const value = (flag, fallback) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback)
const file = args.find((a) => !a.startsWith('--') && a !== value('--take') && a !== value('--out'))
if (!file) {
  console.error('usage: transcript-usage.mjs <session.jsonl> [--take N] [--out <file>]')
  process.exit(2)
}
const take = Number(value('--take', '40'))
const out = value('--out', null)

const NUMBERS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
const rows = []
for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
  if (!line.trim()) continue
  try {
    rows.push(JSON.parse(line))
  } catch {
    // A half-written last line.
  }
}

const ids = new Map()
const kept = []
let assistants = 0
let differing = 0
const lastById = new Map()
for (const r of rows) {
  const usage = r?.message?.usage
  if (r.type !== 'assistant' || !usage || typeof r.message.id !== 'string') {
    kept.push({ type: r.type })
    continue
  }
  if (!ids.has(r.message.id) && ids.size >= take) break
  if (!ids.has(r.message.id)) ids.set(r.message.id, `m${ids.size + 1}`)
  assistants += 1
  const slim = {}
  for (const k of NUMBERS) if (typeof usage[k] === 'number') slim[k] = usage[k]
  const split = usage.cache_creation
  if (split && typeof split === 'object') {
    slim.cache_creation = {}
    for (const k of ['ephemeral_5m_input_tokens', 'ephemeral_1h_input_tokens']) if (typeof split[k] === 'number') slim.cache_creation[k] = split[k]
  }
  const id = ids.get(r.message.id)
  const before = lastById.get(id)
  if (before && JSON.stringify(before.usage) !== JSON.stringify(slim)) differing += 1
  lastById.set(id, { model: r.message.model, usage: slim })
  kept.push({ type: 'assistant', isSidechain: r.isSidechain === true, message: { id, model: r.message.model, usage: slim } })
}

// The totals, counting each reply once by its last line.
const totals = {}
for (const { model, usage } of lastById.values()) {
  const t = (totals[model] ??= { replies: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
  t.replies += 1
  t.input += usage.input_tokens ?? 0
  t.output += usage.output_tokens ?? 0
  t.cacheRead += usage.cache_read_input_tokens ?? 0
  t.cacheWrite += usage.cache_creation_input_tokens ?? 0
}

console.log(`${path.basename(file).replace(/[0-9a-f]{8,}/g, '<id>')}: ${kept.length} lines kept, ${assistants} assistant lines, ${ids.size} replies`)
console.log(`replies whose lines disagree on usage: ${differing} line pairs`)
console.log(JSON.stringify(totals, null, 2))
if (out) {
  fs.writeFileSync(out, `${kept.map((r) => JSON.stringify(r)).join('\n')}\n`)
  console.log(`wrote ${out}`)
}
