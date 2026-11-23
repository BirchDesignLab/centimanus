import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { readReplies, repliesFold } from '../src/run.ts'
import { createTail, STEP_BYTES } from '../src/tail.ts'
import type { Tail } from '../src/tail.ts'
import { readUsage, usageFold } from '../src/usage.ts'

const fixture = (name: string): string => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
const MAIN = fixture('transcript-main.jsonl')
const AGENT = fixture('transcript-agent.jsonl')
const W3 = fs.readFileSync(new URL('./fixtures/run-w3/agent-a1.jsonl', import.meta.url), 'utf8')

let dir = ''
let file = ''
let tail: Tail

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-tail-'))
  file = path.join(dir, 'abc.jsonl')
  tail = createTail()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

// Steps a path until it has nothing more to read now.
const catchUp = (p: string): void => {
  for (let i = 0; i < 10_000 && tail.step(p).more; i += 1);
}

const linesOf = (text: string): string[] => text.split('\n').filter((l) => l.trim())

// Moves a file's modified time on, so a replacement within the same tick is still seen.
const touch = (p: string, ms: number): void => {
  const t = new Date(Date.now() + ms)
  fs.utimesSync(p, t, t)
}

test('a file is read once to its end, and an unchanged file is not opened again', () => {
  fs.writeFileSync(file, MAIN)
  tail.follow(file, usageFold)
  assert.deepEqual(tail.answer(file, usageFold), { value: null, settled: false })
  catchUp(file)
  assert.deepEqual(tail.answer(file, usageFold), { value: readUsage(MAIN), settled: true })
  const opened = tail.reads()
  assert.equal(opened, 1)
  assert.deepEqual(tail.step(file), { more: false, changed: false })
  assert.equal(tail.reads(), opened)
})

// Rule 2.
test('a file that grew is read from its old end and folds to the totals of a fresh read', () => {
  const lines = linesOf(MAIN)
  const half = lines.slice(0, 13).join('\n') + '\n'
  const rest = lines.slice(13).join('\n') + '\n'
  fs.writeFileSync(file, half)
  tail.follow(file, usageFold)
  tail.follow(file, repliesFold)
  catchUp(file)
  assert.deepEqual(tail.answer(file, usageFold).value, readUsage(half))
  const bytes = tail.bytes()
  fs.appendFileSync(file, rest)
  const step = tail.step(file)
  assert.equal(step.changed, true)
  catchUp(file)
  assert.equal(tail.bytes() - bytes, Buffer.byteLength(rest))
  assert.deepEqual(tail.answer(file, usageFold), { value: readUsage(half + rest), settled: true })
  assert.deepEqual(tail.answer(file, repliesFold).value, readReplies(half + rest))
})

test("task 1's replies fold reaches what readReplies reaches, over a real agent transcript read in pieces", () => {
  const lines = linesOf(W3)
  fs.writeFileSync(file, '')
  tail.follow(file, repliesFold)
  for (let i = 0; i < lines.length; i += 7) {
    fs.appendFileSync(file, lines.slice(i, i + 7).join('\n') + '\n')
    catchUp(file)
  }
  assert.deepEqual(tail.answer(file, repliesFold).value, readReplies(W3))
  assert.ok(readReplies(W3).lines.length > 0)
})

// Rule 3.
test('a file replaced by a shorter one is read from the start and folds to the new totals', () => {
  fs.writeFileSync(file, MAIN)
  tail.follow(file, usageFold)
  catchUp(file)
  fs.writeFileSync(file, AGENT)
  assert.ok(AGENT.length < MAIN.length)
  catchUp(file)
  assert.deepEqual(tail.answer(file, usageFold), { value: readUsage(AGENT), settled: true })
})

test('a file replaced by one of the same length with different first bytes is read from the start', () => {
  const a = linesOf(AGENT)
  const before = a.join('\n') + '\n'
  // Same length, different first bytes, and one reply's count changed by a digit.
  const digit = before.lastIndexOf('"output_tokens":') + '"output_tokens":'.length
  const changed = before.slice(0, digit) + (before[digit] === '9' ? '8' : '9') + before.slice(digit + 1)
  const swapped = changed.replace('{"type":"user"}', '{"type":"usex"}')
  assert.equal(swapped.length, before.length)
  assert.notDeepEqual(readUsage(swapped), readUsage(before))
  fs.writeFileSync(file, before)
  tail.follow(file, usageFold)
  catchUp(file)
  assert.equal(tail.answer(file, usageFold).value?.replies, 12)
  fs.writeFileSync(file, swapped)
  touch(file, 5000)
  catchUp(file)
  assert.deepEqual(tail.answer(file, usageFold), { value: readUsage(swapped), settled: true })
})

// Rule 4.
test('a half-written last line is carried, and counted once it is finished', () => {
  const lines = linesOf(AGENT)
  const whole = lines.slice(0, -1).join('\n') + '\n'
  const last = lines[lines.length - 1] ?? ''
  const cut = Math.floor(last.length / 2)
  fs.writeFileSync(file, whole + last.slice(0, cut))
  tail.follow(file, usageFold)
  tail.follow(file, repliesFold)
  catchUp(file)
  assert.deepEqual(tail.answer(file, usageFold).value, readUsage(whole))
  fs.appendFileSync(file, last.slice(cut) + '\n')
  catchUp(file)
  assert.deepEqual(tail.answer(file, usageFold).value, readUsage(AGENT))
  assert.deepEqual(tail.answer(file, repliesFold).value, readReplies(AGENT))
})

test('a character split across two steps is carried whole', () => {
  const line = (id: string, model: string): string => JSON.stringify({ type: 'assistant', message: { id, model, usage: { output_tokens: 3 } } })
  // A step boundary that lands inside a three byte character.
  const pad = 'x'.repeat(STEP_BYTES - 40)
  const text = `${JSON.stringify({ type: 'user', pad })}\n${line('r1', 'modèle€')}\n${line('r2', 'modèle€')}\n`
  fs.writeFileSync(file, text)
  tail.follow(file, usageFold)
  catchUp(file)
  assert.deepEqual(tail.answer(file, usageFold).value, readUsage(text))
  assert.equal(tail.answer(file, usageFold).value?.models['modèle€']?.output, 6)
})

test('a large file is read in steps of at most 1 MB, and each step returns', () => {
  const line = JSON.stringify({ type: 'user', pad: 'y'.repeat(1000) })
  fs.writeFileSync(file, `${line}\n`.repeat(5000))
  const size = fs.statSync(file).size
  tail.follow(file, usageFold)
  let steps = 0
  let last = 0
  while (tail.step(file).more) {
    steps += 1
    assert.ok(tail.bytes() - last <= STEP_BYTES)
    last = tail.bytes()
    assert.equal(tail.answer(file, usageFold).settled, false)
  }
  assert.equal(tail.bytes(), size)
  assert.ok(steps >= Math.floor(size / STEP_BYTES))
  assert.equal(tail.answer(file, usageFold).settled, true)
})

test('a fold that joins a file already read is given every line', () => {
  fs.writeFileSync(file, MAIN)
  tail.follow(file, usageFold)
  catchUp(file)
  tail.follow(file, repliesFold)
  catchUp(file)
  assert.deepEqual(tail.answer(file, repliesFold).value, readReplies(MAIN))
  assert.deepEqual(tail.answer(file, usageFold).value, readUsage(MAIN))
})

// Rule 7.
test('a missing or unreadable file is nothing known, and nothing throws', () => {
  const missing = path.join(dir, 'nope.jsonl')
  tail.follow(missing, usageFold)
  assert.doesNotThrow(() => catchUp(missing))
  assert.deepEqual(tail.answer(missing, usageFold), { value: null, settled: true })

  const folder = path.join(dir, 'folder.jsonl')
  fs.mkdirSync(folder)
  tail.follow(folder, usageFold)
  assert.doesNotThrow(() => catchUp(folder))
  assert.deepEqual(tail.answer(folder, usageFold), { value: null, settled: true })

  // Never followed: nothing known, and a step does nothing.
  assert.deepEqual(tail.step(path.join(dir, 'other.jsonl')), { more: false, changed: false })
  assert.deepEqual(tail.answer(path.join(dir, 'other.jsonl'), usageFold), { value: null, settled: false })

  // Known, then gone: what was folded is thrown away.
  fs.writeFileSync(file, MAIN)
  tail.follow(file, usageFold)
  catchUp(file)
  fs.rmSync(file)
  assert.equal(tail.step(file).changed, true)
  assert.deepEqual(tail.answer(file, usageFold), { value: null, settled: true })
})
