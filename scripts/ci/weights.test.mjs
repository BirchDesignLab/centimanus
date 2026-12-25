// The weights the test files are dealt to the shards by: only balance, never truth. A wrong weight
// moves files between shards and changes nothing else. shards.test.mjs runs the real scripts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { root } from './lib.mjs'
import { SHARDS, SPLIT, deal, holdLists, inventory, readWeights, weightsOf } from './shards.mjs'
import { weigh } from './weigh.mjs'

const weights = (seconds, light = 2) => weightsOf(JSON.stringify({ default: light, seconds }))
const dealt = (files, w) => Array.from({ length: SHARDS }, (_, i) => deal(files, i + 1, w))

test('the heaviest file is dealt first, each to the lightest shard so far; a file with no weight has the default', () => {
  const heavy = Object.fromEntries(Array.from({ length: SHARDS }, (_, i) => [`h${i}.test.ts`, 100 - i * 10]))
  // The last shard has the least so far, so the light file goes there, though its name is the first.
  const shards = dealt([...Object.keys(heavy), 'a-new.test.ts'], weights(heavy))
  assert.deepEqual(shards, Array.from({ length: SHARDS }, (_, i) => [...(i === SHARDS - 1 ? ['a-new.test.ts'] : []), `h${i}.test.ts`]))
  // A file as heavy as all the others together has a shard to itself.
  const light = Array.from({ length: 20 }, (_, i) => `l${String(i).padStart(2, '0')}.test.ts`)
  assert.deepEqual(dealt([...light, 'z.test.ts'], weights({ 'z.test.ts': 40 }))[0], ['z.test.ts'])
  assert.equal(weights({}).of('constructor'), 2, 'a name is only a name')
})

test('files of one weight are dealt by name, and the deal is the same in any order of input', () => {
  const files = ['b.test.ts', 'B.test.ts', 'a-b.test.ts', 'a/b.test.ts', '\u00e4.test.ts', ...Array.from({ length: 9 }, (_, i) => `n${i}.test.ts`)]
  const w = weights({ 'n3.test.ts': 20, 'n7.test.ts': 20, 'b.test.ts': 35 })
  const first = dealt(files, w)
  assert.deepEqual(first.flat().sort(), [...files].sort())
  assert.deepEqual([first[0].includes('b.test.ts'), first[1].includes('n3.test.ts'), first[2].includes('n7.test.ts')], [true, true, true])
  for (const other of [[...files].reverse(), [...files].sort((a, b) => a.localeCompare(b)), [...files.slice(5), ...files.slice(0, 5)]]) assert.deepEqual(dealt(other, w), first)
})

test('a weight that is wrong, missing or of a file that is gone leaves every file in one shard, and no shard empty', () => {
  const files = inventory()
  for (const w of [weights({}), weights({ [files[0]]: 99_999, 'gone/test/x.test.ts': 500 }), weights(Object.fromEntries(files.map((f, i) => [f, i + 1])))]) {
    const shards = dealt(files, w)
    assert.deepEqual(shards.flat().sort(), files)
    assert.ok(shards.every((s) => s.length))
  }
})

test('weights that cannot be read, or that are no positive number, fail by name', () => {
  const shape = /weights\.json .*"default".*"seconds"/
  for (const [text, says] of [
    ['', /weights\.json could not be read/],
    ['{"default": 2, "seconds": {', /weights\.json could not be read/],
    ...['null', '[]', '{"default": 2}', '{"default": 2, "seconds": []}'].map((t) => [t, shape]),
    ['{"seconds": {}}', /weights\.json: the weight of default is undefined, not a positive number/],
    ['{"default": 0, "seconds": {}}', /weights\.json: the weight of default is 0, not/],
    ...['0', '-5', '"20"', 'null', 'true', '1e999'].map((v) => [`{"default": 2, "seconds": {"a/test/one.test.ts": ${v}}}`, /weights\.json: the weight of a\/test\/one\.test\.ts is .*, not a positive number/]),
  ]) assert.throws(() => weightsOf(text), says, text)
  assert.throws(() => readWeights(path.join(os.tmpdir(), 'onetool-no-such-folder')), /weights\.json could not be read/)
})

test('the look notes, and does not fail on, a weight of a file that is gone and a file that ran far over its weight', () => {
  const files = Array.from({ length: SHARDS }, (_, i) => `a/test/${i}.test.ts`)
  const notes = (seconds, ms) => {
    const lists = SPLIT.flatMap((check) =>
      files.map((file, i) => {
        const short = check === 'test-short-temp'
        return { check, temp: { short, required: short }, shard: i + 1, of: SHARDS, files: [{ file, cases: 1, skipped: 0, failed: 0, whole: true, ms: i ? 5 : ms }] }
      }),
    )
    const r = holdLists(lists.map((l, i) => ({ name: `list-${i}`, text: JSON.stringify(l) })), files, { dirs: ['a/test'], weights: weights(seconds) })
    assert.deepEqual(r.problems, [])
    return r.notes
  }
  assert.deepEqual(notes({ 'a/test/0.test.ts': 20 }, 60_000), [], 'three times its weight, as a slow runner may take')
  assert.deepEqual(notes({}, 32_000), [], 'a light file is not named for a few seconds')
  const over = notes({ 'a/test/0.test.ts': 20 }, 61_000)
  assert.equal(over.length, 1, 'once, though it ran so in both runs')
  assert.match(over[0], /^a\/test\/0\.test\.ts ran 1 min 1 s and its weight is 20 s/)
  assert.match(notes({}, 33_000)[0], /^a\/test\/0\.test\.ts ran 33\.0 s and its weight is 2 s, the default/)
  assert.match(notes({ 'gone/test/x.test.ts': 20 }, 5)[0], /^weights\.json has a weight for gone\/test\/x\.test\.ts, which is no file of npm test/)
})

test('the committed weights can be read, and are as the script writes them: the slow files alone, by name, in fives', () => {
  const { seconds } = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'ci', 'weights.json'), 'utf8'))
  const names = Object.keys(seconds)
  assert.ok(readWeights().light > 0 && names.length > 0)
  assert.deepEqual(names, [...names].sort())
  assert.ok(Object.values(seconds).every((s) => s >= 15 && s % 5 === 0))
})

const FILES = ['slow.test.ts', 'edge.test.ts', 'under.test.ts', 'light.test.ts']
const list = (name, ...ms) => ({ name, text: JSON.stringify({ files: FILES.map((file, i) => ({ file, ms: ms[i] })) }) })
const three = [list('one', 61_000, 15_000, 14_900, 1000), list('two', 900_000, 15_000, 14_900, 1000), list('three', 63_000, 15_000, 14_900, 1000)]

test('weights are made from the lists runs leave: the middle time of each file, the slow ones alone, in fives, and the mean of the rest as the default', () => {
  const made = weigh(three, FILES, weights({}))
  assert.deepEqual(JSON.parse(made.text), { default: 8, seconds: { 'edge.test.ts': 15, 'slow.test.ts': 65 } })
  assert.deepEqual(Object.keys(JSON.parse(made.text).seconds), ['edge.test.ts', 'slow.test.ts'])
  assert.equal(weigh([...three].reverse(), FILES, weights({})).text, made.text)
  assert.deepEqual(made.unmeasured, [])
  weightsOf(made.text)
})

test('a file that no list names keeps the weight it had, and one that is gone is dropped', () => {
  const made = weigh(three, ['slow.test.ts', 'light.test.ts', 'new.test.ts', 'old.test.ts'], weights({ 'old.test.ts': 40, 'gone.test.ts': 70 }))
  assert.deepEqual(JSON.parse(made.text), { default: 1, seconds: { 'old.test.ts': 40, 'slow.test.ts': 65 } })
  assert.deepEqual(made.unmeasured, ['new.test.ts', 'old.test.ts'])
})

test('no weights are made of no list, or of one that cannot be read or holds no time', () => {
  assert.throws(() => weigh([], FILES, weights({})), /no list/)
  for (const bad of ['', 'null', '{}', '{"files":[]}', '{"files":[{"file":"a"}]}', '{"files":[{"file":"a","ms":"5"}]}', '{"files":[{"file":"a","ms":-5}]}']) assert.throws(() => weigh([three[0], { name: 'bad-list', text: bad }], FILES, weights({})), /bad-list/, bad)
})
