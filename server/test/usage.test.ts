import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { addUsage, readUsage, totalTokens } from '../src/usage.ts'

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

const line = (id: unknown, usage: unknown, over: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'assistant', message: { id, model: 'm1', usage, ...over } })

test('the main transcript fixture gives its one model', () => {
  const u = readUsage(fixture('transcript-main.jsonl'))
  assert.deepEqual(Object.keys(u.models), ['claude-mythos-5-2'])
  assert.equal(u.replies, 30)
  assert.deepEqual(u.models['claude-mythos-5-2'], { replies: 30, input: 60, output: 19591, cacheRead: 3044289, cacheWrite: 77218 })
})

test('the agent transcript fixture gives its one model', () => {
  const u = readUsage(fixture('transcript-agent.jsonl'))
  assert.deepEqual(Object.keys(u.models), ['claude-sonnet-5-5'])
  assert.equal(u.replies, 12)
  assert.deepEqual(u.models['claude-sonnet-5-5'], { replies: 12, input: 24, output: 6597, cacheRead: 821984, cacheWrite: 52243 })
})

test('one reply is counted once, from its last line', () => {
  const text = [line('a', { input_tokens: 1, output_tokens: 2 }), line('a', { input_tokens: 1, output_tokens: 9 }), line('b', { output_tokens: 5 })].join('\n')
  const u = readUsage(text)
  assert.equal(u.replies, 2)
  assert.equal(u.models.m1?.output, 14)
  assert.equal(u.models.m1?.input, 1)
})

test('only assistant lines with a usage object and a string id count', () => {
  const text = [
    JSON.stringify({ type: 'user', message: { id: 'u', usage: { output_tokens: 1 } } }),
    line('x', undefined),
    line('y', 'nope'),
    line(7, { output_tokens: 1 }),
    JSON.stringify({ type: 'assistant' }),
    JSON.stringify(null),
    '[]',
    line('ok', { output_tokens: 3 }),
  ].join('\n')
  const u = readUsage(text)
  assert.equal(u.replies, 1)
  assert.equal(u.models.m1?.output, 3)
})

test('the four counts map to their fields; missing or non-numeric is zero', () => {
  const full = readUsage(line('a', { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }))
  assert.deepEqual(full.models.m1, { replies: 1, input: 1, output: 2, cacheRead: 3, cacheWrite: 4 })
  const bad = readUsage(line('b', { input_tokens: '5', output_tokens: null, cache_read_input_tokens: {} }))
  assert.deepEqual(bad.models.m1, { replies: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
})

test('a missing model is unknown', () => {
  const u = readUsage(line('a', { output_tokens: 1 }, { model: undefined }))
  assert.deepEqual(Object.keys(u.models), ['unknown'])
})

test('lines that are not JSON are skipped, including a half-written last line', () => {
  const text = ['garbage', line('a', { output_tokens: 1 }), '', '{"type":"assistant","message":{"id":"b","usa'].join('\n')
  const u = readUsage(text)
  assert.equal(u.replies, 1)
  assert.equal(u.models.m1?.output, 1)
})

test('empty text gives nothing', () => {
  const none = readUsage('')
  assert.equal(none.replies, 0)
  assert.deepEqual(Object.keys(none.models), [])
})

test('addUsage merges across models and changes neither argument', () => {
  const a = readUsage([line('a', { input_tokens: 1, output_tokens: 2 }), line('b', { output_tokens: 1 }, { model: 'm2' })].join('\n'))
  const b = readUsage(line('c', { input_tokens: 10, cache_read_input_tokens: 4 }))
  const before = JSON.stringify([a, b])
  const sum = addUsage(a, b)
  assert.equal(JSON.stringify([a, b]), before)
  assert.equal(sum.replies, 3)
  assert.deepEqual(sum.models.m1, { replies: 2, input: 11, output: 2, cacheRead: 4, cacheWrite: 0 })
  assert.deepEqual(sum.models.m2, { replies: 1, input: 0, output: 1, cacheRead: 0, cacheWrite: 0 })
  sum.models.m2!.output = 99
  assert.equal(a.models.m2?.output, 1)
})

test('totalTokens sums input, output and cache write over all models, and leaves cache reads out', () => {
  const u = addUsage(readUsage(line('a', { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 })), readUsage(line('b', { output_tokens: 10 }, { model: 'm2' })))
  assert.equal(totalTokens(u), 17)
  assert.equal(totalTokens(readUsage('')), 0)
})

test('model names that clash with Object.prototype stay plain keys and touch nothing global', () => {
  const t = (id: string, model: string): string => line(id, { input_tokens: 1, output_tokens: 2 }, { model })
  const u = readUsage([t('a', '__proto__'), t('b', 'constructor'), t('c', 'm1')].join('\n'))
  assert.deepEqual(Object.keys(u.models).sort(), ['__proto__', 'constructor', 'm1'])
  assert.equal(u.replies, 3)
  assert.equal(totalTokens(u), 9)
  const merged = addUsage(u, u)
  assert.deepEqual(Object.keys(merged.models).sort(), ['__proto__', 'constructor', 'm1'])
  assert.equal(merged.models['__proto__']?.replies, 2)
  assert.equal(merged.models['constructor']?.replies, 2)
  assert.equal(totalTokens(merged), 18)
  assert.equal((({}) as Record<string, unknown>).replies, undefined)
  assert.equal(Object.getPrototypeOf(Object.prototype), null)
})
