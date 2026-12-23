// What another program may ask of a capture and of a command that compare itself does not: two looks
// that agree on more than the tree, a command's process, and its end before its time.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { capture, MACHINE } from '../src/capture.ts'
import type { Agree } from '../src/capture.ts'
import { command } from '../src/command.ts'
import { openStore } from '../src/git.ts'
import { git, tmp, world, write } from './helpers.ts'

test('two looks at one tree that leave out other things agree, unless the caller asks for more', () => {
  const { root, data } = world()
  const store = openStore(path.join(data, 'store'))
  const inner = path.join(root, 'inner')
  // A repository of its own that comes and goes: never in the tree, and named as left out.
  const flips = (): void => {
    if (fs.existsSync(inner)) return fs.rmSync(inner, { recursive: true })
    write(inner, 'x.txt', 'x')
    git(inner, 'init', '-q')
  }
  const sameLeft: Agree = (a, b) => JSON.stringify(a.left) === JSON.stringify(b.left)
  assert.deepEqual(capture(store, root, [], flips).left.map((l) => l.path), ['inner'])
  assert.throws(() => capture(store, root, [], flips, MACHINE, {}, sameLeft), /files still changing: 3 tries/)
  // Once it stays as it is they agree.
  const taken = capture(store, root, [], (attempt) => void (attempt === 1 && flips()), MACHINE, {}, sameLeft)
  assert.deepEqual(taken.left.map((l) => l.path), fs.existsSync(inner) ? ['inner'] : [])
  // And they are never asked of two trees that differ.
  let n = 0
  assert.throws(() => capture(store, root, [], () => write(root, 'a.txt', `${n++}`), MACHINE, {}, () => true), /files still changing/)
})

const there = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

test('a command says its process as it starts, and is ended with all it started when it is told to stop', async () => {
  const stop = new AbortController()
  const dir = tmp('compare-stop')
  const script = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 50000)'], { stdio: 'inherit' })
require('node:fs').writeFileSync('new', String(c.pid)); require('node:fs').renameSync('new', 'pid'); setTimeout(() => {}, 50000)`
  let pid = 0
  const ran = command([process.execPath, '-e', script], dir, process.env, 50_000, { started: (p) => void (pid = p), stop: stop.signal })
  assert.ok(pid > 0 && there(pid), 'known before anything is waited for')
  while (!fs.existsSync(path.join(dir, 'pid'))) await new Promise((resolve) => setTimeout(resolve, 15))
  stop.abort()
  const exit = await ran
  assert.deepEqual([exit.killed, exit.timedOut], ['all', false])
  assert.deepEqual([pid, Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'))].map(there), [false, false])
  // One that is told so from the start does not go on either.
  const late = await command([process.execPath, '-e', 'setTimeout(() => {}, 50000)'], dir, process.env, 50_000, { stop: stop.signal })
  assert.ok(late.killed !== undefined && !late.timedOut)
})

test('a command that ends by itself says nothing of an end it was not given', async () => {
  const stop = new AbortController()
  const exit = await command([process.execPath, '-e', 'process.exitCode = 3'], tmp('compare-stop'), process.env, 50_000, { stop: stop.signal })
  stop.abort()
  assert.deepEqual([exit.code, 'killed' in exit, 'held' in exit], [3, false, false])
  // Something it started still has what it prints to once it is over.
  const script = "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 50000)'], { stdio: ['ignore', 'ignore', 'inherit'], detached: true, windowsHide: true }); console.log(c.pid); c.unref()"
  const left = await command([process.execPath, '-e', script], tmp('compare-stop'), process.env, 50_000)
  process.kill(Number(left.stdout), 'SIGKILL')
  assert.deepEqual([left.code, left.held, 'killed' in left], [0, true, false])
})
