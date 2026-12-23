// One compare command at a time on a worktree: the second is refused and told of the first, and what
// a killed command left does not stop the next. What a run holds while its cells run is in overlap.test.ts.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { now, pin, run, show } from '../src/compare.ts'
import { PASS, recipe, storeDir, tmp, world, write } from './helpers.ts'

const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.ts')
const cli = (data: string, ...args: string[]) =>
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', MAIN, ...args], { env: { ...process.env, CENTIMANUS_DATA: data }, encoding: 'utf8', windowsHide: true })

function two(): { root: string; data: string } {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  now(w)
  return w
}

const locks = (data: string): string[] => fs.readdirSync(storeDir(data)).filter((n) => n.startsWith('lock'))

test('a second command on one worktree is refused, from this process or another, and names the first', async () => {
  const w = two()
  const elsewhere = world()
  const first = new RegExp(`another compare command is at work on this worktree: \`now\`, process ${process.pid}, started \\d{4}-\\d\\d-\\d\\dT`)
  const refused: Promise<void>[] = []
  now({
    ...w,
    between: () => {
      for (const job of [() => pin(w), () => now(w), () => show(w)]) assert.throws(job, first)
      // A run waits for the store, so one that is not to wait says so.
      refused.push(assert.rejects(run({ ...w, a: [1], b: [2], recipe: recipe(PASS), waitMs: 0 }), first))
      const other = cli(w.data, 'now', '--root', w.root)
      assert.equal(other.status, 2)
      assert.match(other.stderr, first)
      // Another worktree is not in the way.
      pin({ root: elsewhere.root, data: w.data })
    },
  })
  await Promise.all(refused)
  assert.equal(refused.length, 1)
})

test('the lock is given back when a command ends, refused or not', async () => {
  const w = two()
  assert.deepEqual(locks(w.data), [])
  await assert.rejects(run({ ...w, a: [1], b: [9], recipe: recipe(PASS) }), /no unit #9/)
  assert.throws(() => show(w), /no run yet/)
  let n = 0
  assert.throws(() => now({ ...w, between: () => write(w.root, 'a.txt', `${++n}\n`) }), /still changing/)
  assert.deepEqual(locks(w.data), [])
})

test('a lock whose process is gone is taken over, and that is said', () => {
  const w = two()
  // A process killed while it held the lock.
  const killed = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `const { pin } = await import(${JSON.stringify(new URL('../src/compare.ts', import.meta.url).href)})\npin({ ...${JSON.stringify(w)}, between: () => process.kill(process.pid, 'SIGKILL') })`],
    { windowsHide: true },
  )
  assert.notEqual(killed.status, 0)
  assert.equal(locks(w.data).length, 1)
  const next = cli(w.data, 'now', '--root', w.root)
  assert.equal(next.status, 0, next.stderr)
  assert.match(next.stderr, new RegExp(`took over the lock of \`pin\`, process ${killed.pid}, started \\S+: that process is gone`))
  assert.deepEqual(locks(w.data), [])
  assert.equal(cli(w.data, 'now', '--root', w.root).stderr, '')
})

test('a folder a killed thread of this process left beside the lock does not stop a take', () => {
  const dir = tmp('compare-lock')
  // In a process of its own, so the take is the first one there, as in a new thread.
  const script = [
    "const fs = await import('node:fs')",
    `const { takeLock } = await import(${JSON.stringify(new URL('../src/lock.ts', import.meta.url).href)})`,
    `fs.mkdirSync(${JSON.stringify(path.join(dir, 'lock'))} + '-' + process.pid + '-1')`,
    `takeLock(${JSON.stringify(dir)}, 'watch', () => {})()`,
  ].join('\n')
  const taken = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { encoding: 'utf8', windowsHide: true })
  assert.equal(taken.status, 0, taken.stderr)
  // The left folder stays, and nothing else does.
  assert.equal(fs.readdirSync(dir).length, 1)
})

test('a lock that does not say who holds it is refused by name, not taken', () => {
  const w = two()
  const lock = path.join(storeDir(w.data), 'lock')
  fs.mkdirSync(lock)
  fs.writeFileSync(path.join(lock, 'holder.json'), 'half')
  assert.throws(() => now(w), (e: Error) => e.message.includes(lock))
  assert.equal(fs.existsSync(lock), true)
})
