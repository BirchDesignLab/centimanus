#!/usr/bin/env node
// Makes scripts/ci/weights.json anew, the seconds the test files are dealt to the shards by, from the
// lists that runs left (ran-*.json, at any depth under a folder; CONTRIBUTING.md says how to get them).
//
//   node scripts/ci/weigh.mjs <folder>
//
// A file's time is the middle one of all the lists that name it, so one slow runner does not set it.
// Files of 15 s and up are written, rounded to 5 s; the default is the mean of the others. A file no
// list names keeps the weight it had, and one that is gone is dropped. Take whole runs: shards alone
// measure only their own files. The weights only balance the shards (see shards.mjs).

import fs from 'node:fs'
import path from 'node:path'
import { root } from './lib.mjs'
import { inventory, readLists, readWeights, weightsOf } from './shards.mjs'

const SLOW_SECONDS = 15
const STEP = 5

/** The new weights from [{ name, text }], for the files `wanted`; `before` is what stood. Returns { text, unmeasured }. */
export function weigh(texts, wanted, before) {
  if (!texts.length) throw new Error('there is no list (ran-*.json) to make weights of')
  const times = new Map()
  for (const { name, text } of texts) {
    let files
    try {
      files = JSON.parse(text)?.files
    } catch (e) {
      throw new Error(`the list ${name} could not be read: ${e.message}`)
    }
    if (!Array.isArray(files) || !files.length || !files.every((f) => typeof f?.file === 'string' && Number.isFinite(f.ms) && f.ms >= 0)) throw new Error(`the list ${name} does not name files and their times`)
    for (const { file, ms } of files) times.set(file, [...(times.get(file) ?? []), ms / 1000])
  }
  const seconds = {}
  const light = []
  const unmeasured = []
  for (const file of [...wanted].sort()) {
    const all = times.get(file)?.sort((a, b) => a - b)
    if (!all) {
      unmeasured.push(file)
      if (before.files.includes(file)) seconds[file] = before.of(file)
      continue
    }
    const middle = all[Math.floor(all.length / 2)]
    if (middle >= SLOW_SECONDS) seconds[file] = Math.round(middle / STEP) * STEP
    else light.push(middle)
  }
  const mean = light.length ? light.reduce((a, s) => a + s, 0) / light.length : before.light
  return { text: JSON.stringify({ default: Math.max(1, Math.round(mean)), seconds }, null, 2) + '\n', unmeasured }
}

function main() {
  const dir = process.argv[2]
  if (!dir || process.argv.length > 3) {
    console.error('usage: node scripts/ci/weigh.mjs <folder with the lists of some runs>')
    process.exit(2)
  }
  try {
    const lists = readLists(path.resolve(dir))
    // Weights that cannot be read are no reason not to make new ones.
    let before = weightsOf('{"default": 1, "seconds": {}}')
    try {
      before = readWeights()
    } catch (e) {
      console.error(`${e.message}; made without it`)
    }
    const { text, unmeasured } = weigh(lists, inventory(), before)
    fs.writeFileSync(path.join(root, 'scripts', 'ci', 'weights.json'), text)
    for (const f of unmeasured) console.log(`not in any list, left as it was: ${f}`)
    console.log(`scripts/ci/weights.json written from ${lists.length} lists`)
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}

if (import.meta.main) main()
