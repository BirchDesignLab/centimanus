import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { beatLine, beatReader, claudeTools, codexTools } from '../src/seats/heartbeat.ts'
import type { Beat } from '../src/seats/heartbeat.ts'

const FIXTURES = path.join(import.meta.dirname, 'fixtures')
// A real Claude Code stream (12-18-26, scripts/probes/two-results.mjs): one tool_use, Bash, whose
// input names a node timer.
const CLAUDE = fs.readFileSync(path.join(FIXTURES, 'claude', 'two-results.jsonl'), 'utf8')
// Codex exec --json, in the shapes of sandbox/codex-probe/exec.jsonl (11-22-26) and the engine's own
// run folders (12-16-26, web_search with its id given twice as Codex writes it); every text a seat
// might have read or written is marked SECRET.
const CODEX = fs.readFileSync(path.join(FIXTURES, 'codex', 'tools.jsonl'), 'utf8')

// Feeds a stream in uneven chunks, so a line is cut across them.
function feed(text: string, read: Parameters<typeof beatReader>[0]): Beat[] {
  const beats: Beat[] = []
  const r = beatReader(read, (b) => beats.push(b))
  for (let i = 0; i < text.length; i += 37) r(text.slice(i, i + 37))
  return beats
}

test('a Claude stream gives a heartbeat per new tool, by its name, never its input', () => {
  const beats = feed(CLAUDE, claudeTools)
  assert.deepEqual(beats, [{ tools: 1, last: 'Bash' }])
  const line = beatLine('implementer', 125_000, beats.at(-1) as Beat)
  assert.equal(line, 'implementer  2m  1 tool  last: Bash')
  assert.doesNotMatch(line, /setTimeout|background/)
})

test('a Codex stream counts each tool item once, started or only completed, and not messages or reasoning', () => {
  const beats = feed(CODEX, codexTools)
  assert.deepEqual(beats.at(-1), { tools: 3, last: 'web search' })
  assert.deepEqual(beats.map((b) => b.tools), [1, 2, 3])
  for (const b of beats) assert.doesNotMatch(beatLine('reader', 1000, b), /SECRET/)
})

test('a heartbeat line says seconds under a minute, and says when no tool has run yet', () => {
  assert.equal(beatLine('reviewer', 42_000, null), 'reviewer  42s  no tools yet')
  assert.equal(beatLine('implementer', 6 * 60_000 + 5_000, { tools: 31, last: 'WebFetch' }), 'implementer  6m  31 tools  last: WebFetch')
})
