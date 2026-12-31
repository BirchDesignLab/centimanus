import assert from 'node:assert/strict'
import os from 'node:os'
import { test } from 'node:test'
import { open } from '../src/rpc.ts'
import { within } from './wait.ts'

const at = { cwd: os.tmpdir(), env: process.env }
const program = (code: string) => ({ file: process.execPath, args: ['-e', code] })

test('what a program says right before it ends is heard, and it has gone only after that', async () => {
  // This process looks away once it heard the first line, so the other two and the end wait here together.
  const code = 'const fs = require("node:fs"); const say = (n) => fs.writeSync(1, JSON.stringify({ n }) + "\\n"); say(1); setTimeout(() => { say(2); say(3); process.exit(1) }, 100)'
  const seen: unknown[] = []
  const pipe = open(program(code), at, {
    line(m) {
      seen.push(m.n)
      if (m.n === 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000)
    },
    gone: (started) => seen.push(started),
  })
  await within('the end of the program', pipe.gone)
  assert.deepEqual(seen, [1, 2, 3, true])
})

test('a program has gone soon after its end, also when something it started keeps its output open', async () => {
  const left = 'require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 6000)"], { stdio: ["ignore", "inherit", "ignore"], windowsHide: true, detached: true }); setTimeout(() => { console.log("{}"); process.exit(0) }, 300)'
  let [from, ended] = [0, 0]
  // From its last word on: how long it took to start is this machine's.
  const pipe = open(program(left), at, { line: () => { from = Date.now() }, gone: () => { ended = Date.now() } })
  await within('the end of the program', pipe.gone)
  assert.ok(from && ended - from < 4_000, `it took ${ended - from} ms`)
})
