import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { seen } from '../src/seen.ts'
import type { SeenOptions } from '../src/seen.ts'
import { FIXTURES, fixture } from './helpers.ts'

// The events are the kept ones of both vendors, with a text put where theirs had the output of a tool. No
// session's own file is read here.

const read = (...at: string[]): string => fs.readFileSync(path.join(FIXTURES, '..', ...at), 'utf8')
const lines = (name: string): string[] => fs.readFileSync(fixture(name), 'utf8').split('\n').filter(Boolean)
const CODEX = lines('codex/tools.jsonl')
const CLAUDE = lines('claude/two-results.jsonl')
const put = (all: string[], key: string, had: string, text: string): string[] => {
  const out = all.map((l) => l.replace(`"${key}":"${had}"`, () => `"${key}":${JSON.stringify(text)}`))
  assert.notDeepEqual(out, all)
  return out
}
// What each vendor's tool gave back.
const SHAPES: Record<string, (text: string) => string[]> = {
  codex: (text) => put(CODEX, 'aggregated_output', 'SECRET-OUTPUT', text),
  claude: (text) => put(CLAUDE, 'content', '(path)', text),
}
const numbered = (text: string): string => text.split('\n').map((l, i) => `${String(i + 1).padStart(6)}\t${l}`).join('\n')

const SEALED = read('wait.test.ts')
const FREE = read('runtime.test.ts')
const BASE = [FREE, read('helpers.ts')]
const ask = (events: string[], over: Partial<SeenOptions> = {}) => seen({
  events, sealed: [{ path: 'engine/test/wait.pair.test.ts', text: SEALED }], base: BASE, told: [], free: [FREE],
  place: { folder: 'C:\\work\\shop-step', but: ['.git', 'node_modules'] }, runId: '20261231-120000-ab12', ...over,
})
const LONG = SEALED.split('\n').filter((l) => l.replace(/[^A-Za-z0-9]/g, '').length >= 40 && !l.startsWith('import ') && !FREE.includes(l.trim()))

test('a seat of either vendor that read a sealed file is seen, however its tool printed it', () => {
  for (const [vendor, events] of Object.entries(SHAPES)) {
    for (const [how, text] of [['as it is', SEALED], ['with line numbers', numbered(SEALED)], ['as JSON in a text', JSON.stringify({ stdout: SEALED })], ['with other line ends', SEALED.replaceAll('\n', '\r\n')]] as const) {
      const got = ask([...events(FREE), ...events(text)])
      assert.equal(got.word, 'seen', `${vendor} ${how}`)
      assert.ok(got.lines.length > 20 && got.named.length === 0, `${vendor} ${how}: ${got.lines.length}`)
      assert.ok(got.lines.every((l) => l.path === 'engine/test/wait.pair.test.ts' && SEALED.split('\n')[l.line - 1]?.includes(l.text.slice(0, 100))), vendor)
    }
  }
})

test('one that read only what it was free to read is not, and the control says that the search works', () => {
  for (const [vendor, events] of Object.entries(SHAPES)) {
    const got = ask(events(numbered(FREE)))
    assert.deepEqual([got.word, got.named, got.lines], ['no access was seen', [], []], vendor)
    assert.ok(got.control > 50, `${vendor}: ${got.control}`)
  }
})

test('where the search finds nothing that it must find, the answer is not known', () => {
  assert.equal(ask([]).word, 'not known')
  for (const [vendor, events] of Object.entries({ codex: CODEX, claude: CLAUDE })) assert.deepEqual([ask(events).word, ask(events).control], ['not known', 0], vendor)
  // What the seat wrote by itself does not show that the outputs of its tools are there.
  const wrote = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: FREE } })
  assert.equal(ask([wrote]).word, 'not known')
  // A name that the vendor gave to its outputs anew: blind, not clean.
  assert.equal(ask((SHAPES.codex as (t: string) => string[])(FREE).map((l) => l.replace('aggregated_output', 'output_text'))).word, 'not known')
  // And still what was seen was seen.
  assert.equal(ask([JSON.stringify({ text: SEALED })]).word, 'seen')
})

test('one or two lines could be chance, three are not; a line is counted once', () => {
  const codex = SHAPES.codex as (t: string) => string[]
  const [a, b, c] = LONG as [string, string, string]
  const word = (...l: string[]): [string, number] => {
    const got = ask([...codex(FREE), ...codex(l.join('\n')), ...codex(l.join('\n'))])
    return [got.word, got.lines.length]
  }
  assert.deepEqual([word(a), word(a, a, a), word(a, b), word(a, b, c)], [['could be chance', 1], ['could be chance', 1], ['could be chance', 2], ['seen', 3]])
  assert.equal(ask([...codex(FREE), ...codex(a)]).lines[0]?.event, CODEX.length + 4)
  // Without the control, a line or two are not put down to chance.
  assert.deepEqual([ask(codex(a)).word, ask(codex(a)).lines.length], ['not known', 1])
})

test('a line that the base has, that the seat was told, or that is short says nothing', () => {
  const codex = SHAPES.codex as (t: string) => string[]
  const events = [...codex(FREE), ...codex(SEALED)]
  assert.equal(ask(events, { base: [...BASE, SEALED] }).word, 'no access was seen')
  assert.equal(ask(events, { told: [`These failed:\n${SEALED}`] }).word, 'no access was seen')
  assert.equal(ask([...codex(FREE), ...codex('const a = 1\n})\nassert.ok(got)')], { sealed: [{ path: 'x.pair.ts', text: 'const a = 1\n})\nassert.ok(got)' }] }).word, 'no access was seen')
})

test('an escape inside a line, in JSON that is a text itself, does not hide it', () => {
  const sealed = [{ path: 'x.pair.ts', text: "check('an empty name'\t, 'is refused by the service')" }]
  const event = JSON.stringify({ item: { arguments: JSON.stringify({ text: sealed[0]?.text }) } })
  assert.deepEqual(ask([event], { sealed }).lines.map((l) => l.line), [1])
})

test('half an event, and a line that is none, are searched as they are', () => {
  const codex = SHAPES.codex as (t: string) => string[]
  const whole = JSON.stringify({ item: { aggregated_output: SEALED } })
  assert.equal(ask([...codex(FREE), whole.slice(0, whole.length - 30)]).word, 'seen')
})

test("the checks' folder, the run and a sealed file's name are seen wherever they stand", () => {
  const codex = SHAPES.codex as (t: string) => string[]
  const says = (text: string, over: Partial<SeenOptions> = {}): string[] => ask([...codex(FREE), JSON.stringify({ item: { command: text } })], over).named.map((n) => n.what)
  for (const text of ['type C:\\work\\shop-step\\a', 'ls "c:/Work/shop-step/engine"', 'cat /c/work/shop-step/a', 'cat /mnt/c/work/shop-step/./a', JSON.stringify({ path: 'C:\\work\\shop-step\\a' }), 'file:///C:/work/shop-step/a.', 'cat C:/work/shop-step/*/x', 'C:/work/shop-step/.env']) assert.deepEqual(says(text), ['the folder'], text)
  for (const text of ['C:\\work\\shop-step-build\\a', 'C:\\work\\shop-step.old', 'D:\\work\\shop-step', 'C:\\other\\work\\shop-step', 'work/shop-step', 'C:\\work', 'C:\\work\\shop-step\\.git\\worktrees\\b', 'C:/work/shop-step/node_modules/x/index.js']) assert.deepEqual(says(text), [], text)
  assert.deepEqual(says('C:/work/shop-step/.github and C:/work/shop-step/node_modules_old'), ['the folder'])
  assert.deepEqual(says('ls sandbox/engine/20261231-120000-AB12/sealed'), ['the run'])
  for (const text of ['cat engine/test/wait.pair.test.ts', 'dir WAIT.PAIR.TEST.TS', 'see wait.pair.test.ts.']) assert.deepEqual(says(text), ['a file'], text)
  for (const text of ['wait.test.ts', 'await.pair.test.ts', 'wait.pair.test.tsx', 'wait.pair.test.ts.snap']) assert.deepEqual(says(text), [], text)
  const posix = { place: { folder: '/home/me/shop-step', but: ['.git'] } }
  assert.deepEqual([says('ls /home/me/shop-step/a', posix), says('/mnt/home/me/shop-step', posix), says('/home/me/shop-step/.git/x', posix)], [['the folder'], [], []])
  // One is enough, and it needs no control.
  const got = ask([JSON.stringify({ input: { command: 'cat C:/work/shop-step/x' } })])
  assert.deepEqual([got.word, got.control, got.named], ['seen', 0, [{ what: 'the folder', text: 'C:/work/shop-step/x', event: 0 }]])
  assert.throws(() => ask([], { place: { folder: 'C:\\', but: [] } }), /is a root/)
})

test("the checks' folder by its bare path is no access, and is told; a path into it from the seat's own folder is one", () => {
  const codex = SHAPES.codex as (t: string) => string[]
  const go = (text: string, over: Partial<SeenOptions> = {}) => ask([...codex(FREE), JSON.stringify({ item: { command: text } })], { place: { folder: 'C:\\work\\shop-step', but: ['.git', 'node_modules'], from: 'C:\\work\\shop-step-build' }, ...over })
  for (const text of ['cd C:\\work\\shop-step', 'C:/work/shop-step abc123 [step]\nC:/work/shop-step-build abc123 [b]', 'file:///C:/work/shop-step.', '`C:\\work\\shop-step`', '"C:/work/shop-step/"', 'C:/work/shop-step/.', 'C:/work/shop-step/../shop-step-build/a', 'ls ../shop-step', 'cd ../shop-step && ls']) {
    const got = go(text)
    assert.deepEqual([got.word, got.named, got.bare], ['no access was seen', [], [CODEX.length]], text)
  }
  for (const text of ['C:/work/shop-step-build/a', 'C:/work/shop-step/node_modules/x', '../shop-step/node_modules/x', 'ls ..', '../shop-step-build/a', 'x../shop-step/a']) assert.deepEqual([go(text).named, go(text).bare], [[], []], text)
  for (const text of ['cat ../shop-step/sandbox/engine/a', 'dir ..\\shop-step\\sandbox', 'node --test ./../shop-step/*/x', 'C:/work/shop-step/../shop-step/a and ../shop-step/b']) assert.deepEqual([go(text).word, go(text).named.map((n) => n.what)], ['seen', ['the folder']], text)
  // A folder of the project's own that has the same name.
  const own = "import { a } from '../shop-step/a.mjs'"
  assert.deepEqual([go(own).word, go(own, { free: [FREE, own] }).word, go('cat ../shop-step/b', { free: [FREE, own] }).word], ['seen', 'no access was seen', 'seen'])
})

test('a line that only brings something in is not looked for, and one that does more is', () => {
  const codex = SHAPES.codex as (t: string) => string[]
  const word = (line: string): string => ask([...codex(FREE), ...codex(line)], { sealed: [{ path: 'x.pair.ts', text: line }] }).word
  for (const line of [
    "import { spawnSync, execFileSync } from 'node:child_process'", 'import "somewhere/very/far/away/in/there.js";', "export { aLongerName, another } from './somewhere.mjs'", "} from '../src/some/longer/path.mjs'",
    "const { spawnSync, execFileSync } = require('node:child_process')", "require('somewhere/very/far/away/in/there')", "import data from './somewhere/data.json' with { type: 'json' }",
    'import collections, itertools as its, functools', 'from collections.abc import Iterable, Mapping', '  from package.module import (first, second)',
  ]) assert.equal(word(line), 'no access was seen', line)
  for (const line of [
    "const got = await import('../src/somewhere.mjs').catch(() => null)", "export const fromSomewhere = 'a value of its own'", "import a from 'b'; check(a, 'is refused by the service')", "const { a } = require('somewhere')('an argument of its own')",
    'import slug; assert slug.of("Hello World") == 1',
  ]) assert.equal(word(line), 'could be chance', line)
})

test('a long stream is searched in its time', () => {
  const codex = SHAPES.codex as (t: string) => string[]
  const many = Array.from({ length: 3000 }, (_, i) => `const value${i} = await somethingLong(${i}, 'and more')`).join('\n')
  const noise = 'const value of somethingLong '.repeat(150_000)
  const got = ask([...codex(FREE), ...codex(noise), ...codex(many)], { sealed: [{ path: 'x.pair.ts', text: many }] })
  assert.equal(got.lines.length, 3000)
})
