// The boundary, by reading the source. The conversations import node's own modules, themselves and the
// contract, and nothing else. No other part imports them: the server starts them as a process.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { CLAUDE_HOLD, HOLD } from '../src/hold.ts'
import { ROOM, VERSION_ARGS } from '../src/look.ts'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SPEC = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`\n]+)\1/g
const CONTRACT = 'atlas/src/canvas/events.ts'

// Comments are prose, and prose says `from` too.
const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
const specs = (source: string): string[] => [...code(source).matchAll(SPEC)].map((m) => m[2] as string)
const target = (file: string, spec: string): string => path.relative(ROOT, path.resolve(path.dirname(file), spec)).split(path.sep).join('/')
const sources = (dir: string): string[] =>
  fs
    .readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /\.(ts|tsx|mjs)$/.test(d.name))
    .map((d) => path.join(d.parentPath, d.name))

const allowed = (file: string, spec: string): boolean =>
  spec.startsWith('node:') ? isBuiltin(spec) : spec.startsWith('.') && (target(file, spec).startsWith('talk/src/') || target(file, spec) === CONTRACT)

test('talk/src imports only node, itself and the contract', () => {
  let seen = 0
  for (const file of sources('talk/src')) {
    for (const spec of specs(fs.readFileSync(file, 'utf8'))) {
      seen++
      assert.ok(allowed(file, spec), `${path.relative(ROOT, file)} imports ${spec}`)
    }
  }
  assert.ok(seen >= 25, 'the imports were found')
  const file = path.join(ROOT, 'talk', 'src', 'x.ts')
  for (const spec of ['../../engine/src/seats/proc.ts', '../../server/src/http.ts', '../../atlas/src/ids.ts', '../../atlas/src/canvas/other.ts', '../../records/src/db.ts', 'left-pad']) assert.ok(!allowed(file, spec), spec)
})

test('no part behind the page imports the conversations, and they open no connection themselves', () => {
  for (const file of ['server/src', 'engine/src', 'records/src', 'conductor/src', 'wire/src', 'compare/src', 'check/src', 'atlas/src'].flatMap(sources)) {
    for (const spec of specs(fs.readFileSync(file, 'utf8'))) assert.ok(!spec.startsWith('.') || !target(file, spec).startsWith('talk/'), `${path.relative(ROOT, file)} imports ${spec}`)
  }
  for (const file of sources('talk/src')) assert.doesNotMatch(code(fs.readFileSync(file, 'utf8')), /node:(?:https?|http2|net|tls|dgram|dns)\b|\bfetch\s*\(|\bWebSocket\b/, file)
})

test('what holds for everybody who answers names none of them', () => {
  for (const file of ['book.ts', 'design.ts', 'lines.ts', 'provider.ts', 'rows.ts', 'shared.ts', 'talk.ts', 'voice.ts']) {
    assert.doesNotMatch(code(fs.readFileSync(path.join(ROOT, 'talk', 'src', file), 'utf8')).replace(/\/\/.*$/gm, ''), /codex|offline|openai|claude|anthropic/i, file)
  }
})

test('three files start programs, each its own, and one names the real Codex and asks for the second yes; none names the real Claude', () => {
  const holding = (what: RegExp): string[] => sources('talk/src').filter((f) => what.test(code(fs.readFileSync(f, 'utf8')))).map((f) => path.basename(f))
  assert.deepEqual(holding(/node:child_process/), ['hold.ts', 'look.ts', 'rpc.ts'])
  // `rpc.ts` starts what the adapter hands it, which is what `settings.ts` found, and nothing else hands it one.
  assert.deepEqual(holding(/\bconnect\(/), ['codex.ts', 'rpc.ts'])
  // The Claude adapter starts what it is handed as well, by `open`, and `look.ts` runs it for its version. Nothing hands it one.
  assert.deepEqual(holding(/\bopen\(found\.program/), ['claude.ts'])
  assert.deepEqual(holding(/\brunner\(/), ['claude.ts', 'look.ts'])
  assert.deepEqual(holding(/\bcreateClaude\b/), ['claude.ts'])
  // The adapter's own id, and whom the engine is asked for room for. Neither is a program.
  assert.deepEqual(holding(/'claude(?:\.exe)?'/), ['claude.ts', 'hold.ts', 'look-claude.ts', 'look.ts'])
  assert.deepEqual(holding(/\baskHold\(/), ['claude.ts', 'codex.ts', 'hold.ts'])
  // `hold.ts` has one fixed command for each: Node, with the engine's entry, and nothing a page or a provider said.
  assert.deepEqual(holding(/'engine'/), ['hold.ts', 'look.ts'])
  const engine = ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'engine', 'src', 'main.ts')]
  assert.deepEqual(HOLD, { file: process.execPath, args: [...engine, 'room', '--hold', 'codex'] })
  assert.deepEqual(CLAUDE_HOLD, { file: process.execPath, args: [...engine, 'room', '--hold', 'claude'] })
  // A look has two: the engine's free look at the room, and the program that `settings.ts` found, for its version.
  assert.deepEqual(holding(/\bcreateLook\(/), ['look.ts', 'settings.ts'])
  assert.deepEqual(holding(/\bcreateClaudeLook\(/), ['look-claude.ts'])
  // The sign-in is the person's: the command for it is text to read, and the one that would look at it is not run.
  assert.deepEqual(holding(/\bauth\b|'login'/), ['look-claude.ts'])
  assert.deepEqual(ROOM, { file: process.execPath, args: [...engine, 'room', '--json'] })
  assert.deepEqual(VERSION_ARGS, ['--version'])
  for (const file of ['hold.ts', 'look.ts', 'rpc.ts']) {
    const text = code(fs.readFileSync(path.join(ROOT, 'talk', 'src', file), 'utf8'))
    assert.equal(text.match(/\bspawn\(program\.file, program\.args, \{[^}]*shell: false \}\)/g)?.length, 1, file)
    assert.deepEqual([...text.matchAll(/\bspawn\((?!program\.file)([^,]*)/g)].map((m) => m[1]), file === 'rpc.ts' ? ["'taskkill'"] : [], file)
  }
  // Both looks name it for a person to read, and never read it.
  assert.deepEqual(holding(/CENTIMANUS_TALK_LIVE/), ['look-claude.ts', 'look.ts', 'settings.ts'])
  assert.deepEqual(holding(/\.CENTIMANUS_TALK_LIVE/), ['settings.ts'])
  assert.deepEqual(holding(/\bwhich\(/), ['settings.ts'])
})
