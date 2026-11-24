// Makes the committed fixture of one real launch from slice 0's launch probe: a lean Claude seat's
// stream and a Codex seat's turn line, under server/test/fixtures/engine-launch/. Reads the raw
// output in sandbox/engine-plan/launch/ (not committed: it holds local paths and another project's
// commands) and keeps only what the counts need: for Claude each assistant line's time, reply id,
// model and usage, and the result line's usage, per-model usage, price and refusals; for Codex the
// turn.completed line. No text, no tool input, no path.
// node scripts/probes/engine-launch-fixture.mjs

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const from = 'sandbox/engine-plan/launch/run/agents'
const to = 'server/test/fixtures/engine-launch'
const lines = (file) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))

const claude = []
for (const o of lines(join(from, '01-builder', 'events.jsonl'))) {
  if (o.type === 'assistant') claude.push({ type: 'assistant', timestamp: o.timestamp, message: { id: o.message.id, model: o.message.model, usage: o.message.usage } })
  if (o.type === 'result') {
    claude.push({
      type: 'result',
      subtype: o.subtype,
      is_error: o.is_error,
      result: '',
      usage: o.usage,
      modelUsage: o.modelUsage,
      total_cost_usd: o.total_cost_usd,
      permission_denials: o.permission_denials,
    })
  }
}
const codex = lines(join(from, '02-checker', 'events.jsonl')).filter((o) => o.type === 'turn.completed')

mkdirSync(to, { recursive: true })
writeFileSync(join(to, 'claude.jsonl'), claude.map((o) => JSON.stringify(o)).join('\n') + '\n')
writeFileSync(join(to, 'codex.jsonl'), codex.map((o) => JSON.stringify(o)).join('\n') + '\n')
console.log(`claude: ${claude.length} lines; codex: ${codex.length} line(s)`)
