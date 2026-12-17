import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
// The inbox's own reader of growing files. The engine's code never imports it; this test does, to
// hold that what the engine writes is what the inbox can read.
import { createTail } from '../../server/src/tail.ts'
import type { Fold } from '../../server/src/tail.ts'
import { readEngineJournal } from '../../server/src/engine.ts'
import { JOURNAL_FILE, Journal, keyOf, readJournal } from '../src/journal.ts'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engine-journal-'))

const lines: Fold<string[], string[]> = { start: () => [], line: (s, l) => void s.push(l), result: (s) => [...s] }
const parsed = (raw: string[]) => readJournal(`${raw.join('\n')}\n`)

test('lines are numbered from 1 with no gaps, each with a time and a type', () => {
  const dir = tmp()
  const j = new Journal(dir)
  j.write('run_start', { runId: 'en_x' })
  j.write('log', { message: 'a' })
  j.write('run_end', { how: 'returned' })
  const got = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  assert.deepEqual(got.map((l) => l.seq), [1, 2, 3])
  assert.deepEqual(got.map((l) => l.type), ['run_start', 'log', 'run_end'])
  for (const l of got) assert.ok(!Number.isNaN(Date.parse(l.t)))
})

test('text after the last newline is not a line, and damaged lines are skipped', () => {
  const text = '{"seq":1,"t":"2026-11-24T00:00:00.000Z","type":"a"}\nnot json\n{"t":"x","type":"no seq"}\n\n{"seq":2,"t":"2026-11-24T00:00:01.000Z","type":"b"}\n{"seq":3,"t":"2026-11-24T00:00:02.000Z","type":"c"}'
  assert.deepEqual(readJournal(text).map((l) => l.type), ['a', 'b'])
})

test('a write killed halfway is mended on open: the torn bytes are skipped and the numbers go on', () => {
  const dir = tmp()
  const file = path.join(dir, JOURNAL_FILE)
  const first = new Journal(dir)
  first.write('run_start')
  first.write('agent_reserved', { key: 'k1' })
  // The inbox is following the file when the write dies.
  const tail = createTail()
  tail.follow(file, lines)
  while (tail.step(file).more) {}
  assert.equal(parsed(tail.answer(file, lines).value ?? []).length, 2)

  fs.appendFileSync(file, '{"seq":3,"t":"2026-11-24T00:00:00.000Z","type":"agent_st')
  while (tail.step(file).more) {}
  assert.equal(parsed(tail.answer(file, lines).value ?? []).length, 2, 'the torn bytes are not yet a line to the inbox')

  const second = new Journal(dir)
  assert.equal(second.seq, 2)
  const next = second.write('agent_start', { key: 'k1' })
  assert.equal(next.seq, 3)

  // The engine's reader.
  const mine = readJournal(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(mine.map((l) => [l.seq, l.type]), [[1, 'run_start'], [2, 'agent_reserved'], [3, 'agent_start']])

  // The inbox's tail that was following all along, and one that starts cold: both get the same.
  while (tail.step(file).more) {}
  const cold = createTail()
  cold.follow(file, lines)
  while (cold.step(file).more) {}
  for (const t of [tail, cold]) {
    const raw = t.answer(file, lines).value ?? []
    assert.equal(raw.length, 4, 'three whole lines and the torn one, closed')
    assert.deepEqual(parsed(raw).map((l) => [l.seq, l.type]), [[1, 'run_start'], [2, 'agent_reserved'], [3, 'agent_start']])
  }
})

test('a journal whose last line only lacked its newline keeps that line', () => {
  const dir = tmp()
  const file = path.join(dir, JOURNAL_FILE)
  fs.writeFileSync(file, '{"seq":1,"t":"2026-11-24T00:00:00.000Z","type":"run_start"}')
  const j = new Journal(dir)
  assert.equal(j.write('log').seq, 2)
  assert.deepEqual(readJournal(fs.readFileSync(file, 'utf8')).map((l) => l.seq), [1, 2])
})

test("a call's key changes with the trail, the label, the prompt and the repeat", () => {
  const base = keyOf('wave/task#1', 'review', 'p', 0)
  assert.equal(base, keyOf('wave/task#1', 'review', 'p', 0))
  const others = [keyOf('wave/task#2', 'review', 'p', 0), keyOf('wave/task#1', 'gate', 'p', 0), keyOf('wave/task#1', 'review', 'q', 0), keyOf('wave/task#1', 'review', 'p', 1)]
  assert.equal(new Set([base, ...others]).size, 5)
})

test('a write that fails does not use up its number: the next line takes it, and the inbox reads on to the end', () => {
  const dir = tmp()
  const file = path.join(dir, JOURNAL_FILE)
  const j = new Journal(dir)
  j.write('run_start')
  // One line that cannot be made, one that cannot be put on disk.
  assert.throws(() => j.write('log', { n: 1n }))
  const real = j.append.bind(j)
  j.append = () => {
    throw new Error('the disk is full')
  }
  assert.throws(() => j.write('log', { message: 'lost' }))
  j.append = real
  assert.equal(j.write('run_end', { how: 'returned' }).seq, 2)
  const text = fs.readFileSync(file, 'utf8')
  assert.deepEqual(readJournal(text).map((l) => [l.seq, l.type]), [[1, 'run_start'], [2, 'run_end']])
  assert.deepEqual(readEngineJournal(text).map((l) => [l.seq, l.type]), [[1, 'run_start'], [2, 'run_end']], "the inbox's reader gets the end")
})

test('a write that fails halfway leaves no torn bytes in front of the next line', () => {
  const dir = tmp()
  const file = path.join(dir, JOURNAL_FILE)
  const j = new Journal(dir)
  j.write('run_start')
  const real = j.append.bind(j)
  j.append = (text) => {
    fs.appendFileSync(file, text.slice(0, 12))
    throw new Error('cut short')
  }
  assert.throws(() => j.write('log', { message: 'torn' }))
  j.append = real
  j.write('run_end', { how: 'returned' })
  const text = fs.readFileSync(file, 'utf8')
  assert.deepEqual(readJournal(text).map((l) => [l.seq, l.type]), [[1, 'run_start'], [2, 'run_end']])
  assert.deepEqual(readEngineJournal(text).map((l) => [l.seq, l.type]), [[1, 'run_start'], [2, 'run_end']])
})

test('a write cut after its closing brace keeps its number when the same journal writes again', () => {
  const dir = tmp()
  const j = new Journal(dir)
  j.write('run_start')
  const real = j.append.bind(j)
  j.append = (text) => {
    real(text.slice(0, -1))
    throw new Error('cut before the newline')
  }
  assert.throws(() => j.write('log'), /cut before the newline/)
  j.append = real
  j.write('run_end')
  const text = fs.readFileSync(j.file, 'utf8')
  for (const lines of [readJournal(text), readEngineJournal(text)]) {
    assert.deepEqual(lines.map((l) => [l.seq, l.type]), [[1, 'run_start'], [2, 'log'], [3, 'run_end']])
  }
})

test("a journal opened again after its run's last line stays closed", () => {
  const dir = tmp()
  const j = new Journal(dir)
  j.write('run_start')
  j.write('run_end', { how: 'returned' })
  const again = new Journal(dir)
  assert.equal(again.closed, true)
  again.write('log', { message: 'after the end' })
  assert.deepEqual(readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8')).map((l) => l.type), ['run_start', 'run_end'])
})
