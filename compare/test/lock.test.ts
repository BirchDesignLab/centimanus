// One compare command at a time on a worktree: the second is refused and told of the first, and what
// a killed command left does not stop the next. What a run holds while its cells run is in
// overlap.test.ts, and the locks as many processes meet them in hold.test.ts.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { now, pin, run, show } from '../src/compare.ts'
import { Refused } from '../src/git.ts'
import { awaitLock, holderOf, takeLock } from '../src/lock.ts'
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

// Whether the store can be taken, as the next command would.
const free = (data: string): void => takeLock(storeDir(data), 'test', () => {})()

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
  free(w.data)
  await assert.rejects(run({ ...w, a: [1], b: [9], recipe: recipe(PASS) }), /no unit #9/)
  assert.throws(() => show(w), /no run yet/)
  let n = 0
  assert.throws(() => now({ ...w, between: () => write(w.root, 'a.txt', `${++n}\n`) }), /still changing/)
  free(w.data)
})

test('a command killed as it held the store is in no other command\'s way, and nothing is said of it', () => {
  const w = two()
  const killed = spawnSync(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `const { pin } = await import(${JSON.stringify(new URL('../src/compare.ts', import.meta.url).href)})\npin({ ...${JSON.stringify(w)}, between: () => process.kill(process.pid, 'SIGKILL') })`],
    { windowsHide: true },
  )
  assert.notEqual(killed.status, 0)
  assert.equal(holderOf(storeDir(w.data), 'lock'), null)
  const next = cli(w.data, 'now', '--root', w.root)
  assert.deepEqual([next.status, next.stderr], [0, ''])
})

test('while the cells of a run are on another process\'s `now` lands, and its `run` is refused at once and names the first', async () => {
  const w = two()
  const file = recipe(PASS)
  let landed = ''
  const r = await run({
    ...w,
    a: [1],
    b: [2],
    recipe: file,
    during: (cell) => {
      if (cell !== 'neither') return
      write(w.root, 'a.txt', 'later\n')
      const other = cli(w.data, 'now', '--root', w.root)
      assert.equal(other.status, 0, other.stderr)
      landed = other.stdout
      const second = cli(w.data, 'run', '--root', w.root, '--a', '1', '--b', '2', '--recipe', file)
      assert.equal(second.status, 2)
      assert.match(second.stderr, new RegExp(`a run of this worktree is on, and there is one at a time: \`run\`, process ${process.pid}, started \\d{4}-`))
    },
  })
  assert.match(landed, /3 captures/)
  assert.deepEqual([r.captures, show(w).record.id, show(w).moved], [2, r.id, true])
})

test('a lock file that is no database, or no file, is refused by its name with the system\'s words, and no one waits on it', async () => {
  const dir = tmp('compare-lock')
  fs.writeFileSync(path.join(dir, 'lock.hold'), 'half')
  fs.mkdirSync(path.join(dir, 'running.hold'))
  assert.throws(() => takeLock(dir, 'now', () => {}), (e: Error) => e instanceof Refused && e.message.includes(path.join(dir, 'lock.hold')) && /not a database/.test(e.message))
  assert.throws(() => takeLock(dir, 'run', () => {}, 'running'), (e: Error) => e instanceof Refused && e.message.includes(path.join(dir, 'running.hold')) && /unable to open/.test(e.message))
  const started = Date.now()
  await assert.rejects(awaitLock(dir, 'run', () => {}, 10_000), /not a database/)
  assert.ok(Date.now() - started < 5000)
  assert.equal(fs.readFileSync(path.join(dir, 'lock.hold'), 'utf8'), 'half')
})
