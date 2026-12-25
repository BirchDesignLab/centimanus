// How the tests wait and read, held to it: a wait that nobody answers ends by itself and says so, and a line
// that is still being written is not there yet.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { bench } from './bench.ts'
import { claudeBench } from './claude-bench.ts'
import { begun, folder, puppet, reading, talkOn } from './helpers.ts'
import { wait, WAIT_MS, within } from './wait.ts'
import { linesIn } from './whole.ts'

test('only whole lines are read, and a whole one that is damaged is thrown', (t) => {
  const file = path.join(folder(t), 'x.jsonl')
  assert.deepEqual(linesIn(file), [], 'there is no file yet')
  for (const [text, there] of [['', []], ['{"n":', []], ['{"n":1}', []], ['{"n":1}\n', [1]], ['{"n":1}\n{"n"', [1]], ['{"n":1}\n{"n":2}\n', [1, 2]]] as const) {
    fs.writeFileSync(file, text)
    assert.deepEqual(linesIn<{ n: number }>(file).map((l) => l.n), there, JSON.stringify(text))
  }
  for (const text of ['{"n":\n', '\n', '{"n":1}\nx\n{"n":2}\n']) {
    fs.writeFileSync(file, text)
    assert.throws(() => linesIn(file), SyntaxError, JSON.stringify(text))
  }
})

test('both benches read so what their stand-ins write', (t) => {
  for (const b of [bench(t), claudeBench(t)]) {
    const file = path.join(b.fake, 'hold.jsonl')
    fs.writeFileSync(file, '')
    assert.deepEqual(b.held(), [])
    fs.writeFileSync(file, '{"told":"one"}\n{"told":')
    assert.deepEqual(b.held(), [{ told: 'one' }])
    fs.writeFileSync(path.join(b.fake, 'heard.jsonl'), '{"method":"one"}\n{"method":')
    assert.deepEqual(b.heard(), [{ method: 'one' }])
  }
})

test('a wait ends well before the test is given up, with what was waited for and what was heard', async (t) => {
  assert.ok(WAIT_MS <= 30_000)
  await assert.rejects(wait('the moon', () => false, { ms: 30, heard: () => ['a', 'b'] }), /It did not come in 0\.03 s: the moon\. Heard by then: \["a","b"\]/)
  await assert.rejects(wait('the moon', () => null, { ms: 30, waits: new Set(), heard: () => { throw Error('no file') } }), /the moon\. What was heard by then cannot be read: no file/)
  // Also where the test has the clock in its own hand.
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  await assert.rejects(wait('the moon', () => false, { ms: 30 }), /the moon/)
})

test('a wait gives back what it finds, and what goes wrong in the looking ends it', async () => {
  let n = 0
  assert.equal(await wait('the third look', () => ++n === 3 && 'here'), 'here')
  await assert.rejects(wait('nothing', () => { throw Error('damaged') }), /damaged/)
  assert.equal(await within('it', Promise.resolve(0)), 0)
  await assert.rejects(within('it', Promise.reject(Error('gone wrong'))), /gone wrong/)
})

const left: Promise<unknown>[] = []
test('a wait that a test leaves behind', (t) => {
  const p = puppet(), talk = talkOn(folder(t), p.provider), c = begun(talk)
  left.push(wait('the moon', () => false), reading(talk, c.where).ended(), within('the moon', new Promise(() => {})), bench(t).hears('turn/start'), claudeBench(t).hears('message'))
})
test('is over with that test, and keeps nothing running', async () => {
  assert.equal(left.length, 5)
  for (const p of left) await assert.rejects(p, /The test was over while it waited for/)
})
