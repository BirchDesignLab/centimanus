// The two locks as other processes meet them. Every caller is a real one, and what decides is which of
// them are inside at once, by their own word: never what a lock looks like on the disk.
//
// COMPARE_LOCK names another lock module to drive, such as an older one:
//   COMPARE_LOCK=<older checkout>/compare/src/lock.ts node --test compare/test/hold.test.ts

import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { awaitLock, holderOf, takeLock } from '../src/lock.ts'
import type { Lock } from '../src/lock.ts'
import { tmp } from './helpers.ts'
import type { Ask, Told } from './hold-caller.ts'

const MODULE = path.resolve(process.env.COMPARE_LOCK ?? path.join(import.meta.dirname, '..', 'src', 'lock.ts'))
const LOCKS: Lock[] = ['lock', 'running']

const on = new Set<ChildProcess>()
after(() => {
  for (const child of on) child.kill('SIGKILL')
})

type Caller = { pid: number; ask: (what: Ask) => Promise<Told>; next: () => Promise<Told>; kill: () => Promise<void> }

async function caller(): Promise<Caller> {
  const child = fork(path.join(import.meta.dirname, 'hold-caller.ts'), [MODULE], { execArgv: ['--disable-warning=ExperimentalWarning'] })
  on.add(child)
  const told: Told[] = []
  const waiting: ((t: Told) => void)[] = []
  child.on('message', (t: Told) => {
    const first = waiting.shift()
    if (first) first(t)
    else told.push(t)
  })
  const ended = new Promise<void>((resolve) => child.once('exit', () => (on.delete(child), resolve())))
  const next = (): Promise<Told> => {
    const first = told.shift()
    return first ? Promise.resolve(first) : Promise.race([new Promise<Told>((resolve) => waiting.push(resolve)), ended.then(() => Promise.reject(new Error('the caller ended')))])
  }
  assert.equal((await next()).at, 'ready')
  return { pid: child.pid as number, ask: (what) => (child.send(what), next()), next, kill: () => (child.kill('SIGKILL'), ended) }
}

// Four that serve every test. One that is to be killed is made for that.
const four = Promise.all([caller(), caller(), caller(), caller()])

const released = async (...list: Caller[]): Promise<void> => void (await Promise.all(list.map((c) => c.ask({ do: 'release', all: true }))))

/** A holder that was killed for real while it held. */
async function abandoned(dir: string, lock: Lock): Promise<void> {
  const seed = await caller()
  assert.equal((await seed.ask({ do: 'take', dir, lock, as: 'dead' })).at, 'held')
  await seed.kill()
}

// The schedule of both reproductions: B is stopped as it is about to move a dead holder's lock away, A
// comes in meanwhile, B goes on, C comes in, B puts back what it moved. Where nothing is ever moved B
// does not stop, and the same calls are made in the same order.
for (const lock of LOCKS) {
  for (const order of ['the first in leaves first', 'the last in leaves first']) {
    test(`${lock}: callers that meet at what a killed holder left are never inside together, and ${order}`, async () => {
      const dir = tmp('compare-hold')
      const gate = path.join(tmp('compare-gate'), 'go')
      await abandoned(dir, lock)
      const [A, B, C, D] = await four
      const inside: string[] = []
      const steps: string[] = []
      const step = (what: string): void => void steps.push(`${what}; inside: ${inside.join(' and ') || 'no one'}`)
      const note = (who: string, t: Told): void => {
        assert.notEqual(t.at, 'failed', `${who}: ${t.why}`)
        if (t.at === 'held') inside.push(who)
        step(`${who} ${t.at}`)
      }
      const goOn = (): Promise<Told> => (fs.writeFileSync(gate, ''), B.next())

      let b = await B.ask({ do: 'take', dir, lock, as: 'B', gate, stop: 'rename' })
      note('B', b)
      note('A', await A.ask({ do: 'take', dir, lock, as: 'A' }))
      if (b.at === 'stopped') note('B', (b = await goOn()))
      note('C', await C.ask({ do: 'take', dir, lock, as: 'C' }))
      while (b.at === 'stopped') note('B', (b = await goOn()))
      const together = inside.length

      const out = order.startsWith('the first') ? inside.shift() : inside.pop()
      assert.ok(out !== undefined, 'someone got in')
      await ({ A, B, C })[out as 'A' | 'B' | 'C'].ask({ do: 'release' })
      step(`${out} released`)
      note('D', await D.ask({ do: 'take', dir, lock, as: 'D' }))

      await released(A, B, C, D)
      assert.deepEqual([together, inside], [1, ['D']], `not one at a time, in this order:\n${steps.join('\n')}`)
    })
  }
}

/** What each of these came to when all asked at one instant. */
async function atOnce(list: Caller[], dir: string, lock: Lock): Promise<Told[]> {
  const start = Date.now() + 5
  return await Promise.all(list.map((c, i) => c.ask({ do: 'round', dir, lock, as: `caller ${i}`, start })))
}

test('after a holder was killed three callers at one instant: one is inside, and each other is refused, in every round', async () => {
  const three = (await four).slice(0, 3)
  const rounds = 20
  let seed = caller()
  for (let round = 0; round < rounds; round++) {
    const dir = tmp('compare-hold')
    const dead = await seed
    for (const lock of LOCKS) assert.equal((await dead.ask({ do: 'take', dir, lock, as: 'dead' })).at, 'held')
    await dead.kill()
    // The next one starts meanwhile.
    if (round + 1 < rounds) seed = caller()
    for (const lock of LOCKS) {
      const came = await atOnce(three, dir, lock)
      // Whoever got in is still there: each has answered, and no one was told to let go.
      assert.deepEqual(came.map((t) => t.at).sort(), ['held', 'refused', 'refused'], `round ${round}, ${lock}: ${JSON.stringify(came)}`)
      await released(...three)
    }
  }
})

test('a caller killed at any step of a take is in no one\'s way', async () => {
  const [A, B] = await four
  const stoppedAt = async (stop: 'name' | number, lock: Lock, meanwhile: (dir: string) => Promise<void> = async () => {}): Promise<boolean> => {
    const [dir, C] = [tmp('compare-hold'), await caller()]
    const { at } = await C.ask({ do: 'take', dir, lock, as: 'C', gate: path.join(dir, 'never'), stop })
    await meanwhile(dir)
    await C.kill()
    assert.deepEqual((await atOnce([A, B], dir, lock)).map((t) => t.at).sort(), ['held', 'refused'], `killed at ${stop}`)
    await released(A, B)
    return at === 'stopped'
  }
  for (const lock of LOCKS) {
    // It is in, and has not said who it is.
    const stopped = await stoppedAt('name', lock, async (dir) => {
      const met = await A.ask({ do: 'take', dir, lock, as: 'A' })
      assert.equal(met.at, 'refused')
      assert.match(met.why ?? '', /: a command holds it that has not said its name\. Wait for it to end$/)
      assert.equal(holderOf(dir, lock), null)
    })
    assert.ok(stopped)
  }
  // Before each call to the system in turn, until a take has no more of them.
  let stop = 1
  while (await stoppedAt(stop, LOCKS[stop % 2] as Lock)) stop++
  assert.ok(stop > 2, 'it was stopped on the way')

  // And at no step chosen here, as it takes and lets go over and over.
  for (const ms of [3, 11, 24, 40]) {
    const [dir, C] = [tmp('compare-hold'), await caller()]
    assert.equal((await C.ask({ do: 'churn', dir, lock: 'lock', as: 'C', times: 100_000 })).at, 'churning')
    await new Promise((resolve) => setTimeout(resolve, ms))
    await C.kill()
    assert.equal((await A.ask({ do: 'take', dir, lock: 'lock', as: 'A' })).at, 'held')
    await released(A)
  }
})

test('a release called late, or twice, lets no other\'s lock go', async () => {
  const [A, B, C] = await four
  for (const lock of LOCKS) {
    const dir = tmp('compare-hold')
    assert.equal((await A.ask({ do: 'take', dir, lock, as: 'A' })).at, 'held')
    await A.ask({ do: 'release' })
    assert.equal((await B.ask({ do: 'take', dir, lock, as: 'B' })).at, 'held')
    assert.equal((await A.ask({ do: 'release' })).at, 'released')
    const met = await C.ask({ do: 'take', dir, lock, as: 'C' })
    assert.equal(met.at, 'refused')
    assert.match(met.why ?? '', new RegExp(`\`B\`, process ${B.pid}, started `))
    assert.equal(holderOf(dir, lock)?.pid, B.pid)
    await released(A, B, C)
  }
})

test('a holder takes its name away before it lets go: one that is slow there lets no one in, and removes no other\'s name', async () => {
  const [A, B] = await four
  const [dir, gate] = [tmp('compare-hold'), path.join(tmp('compare-gate'), 'go')]
  assert.equal((await A.ask({ do: 'take', dir, lock: 'lock', as: 'A' })).at, 'held')
  assert.equal((await A.ask({ do: 'release', gate })).at, 'stopped')
  const met = await B.ask({ do: 'take', dir, lock: 'lock', as: 'B' })
  fs.writeFileSync(gate, '')
  assert.equal((await A.next()).at, 'released')
  assert.equal(met.at, 'refused')
  assert.equal((await B.ask({ do: 'take', dir, lock: 'lock', as: 'B' })).at, 'held')
  assert.equal(holderOf(dir, 'lock')?.pid, B.pid)
  await released(A, B)
})

// The name is for messages, so trouble with it is no trouble with the lock.
for (const [what, spoil] of [
  ['its name cannot be written', (dir: string, lock: Lock) => fs.mkdirSync(path.join(dir, `${lock}.json`))],
  ['the file that says the name is true is damaged', (dir: string, lock: Lock) => fs.writeFileSync(path.join(dir, `${lock}.shown`), 'half')],
] as const) {
  test(`where ${what} a lock is taken all the same, and is refused and waited for without a name`, async () => {
    const [A, B] = await four
    for (const lock of LOCKS) {
      const dir = tmp('compare-hold')
      spoil(dir, lock)
      const came = await A.ask({ do: 'take', dir, lock, as: 'A' })
      assert.equal(came.at, 'held', JSON.stringify(came))
      const met = await B.ask({ do: 'take', dir, lock, as: 'B' })
      assert.deepEqual([met.at, met.why?.split(': ')[1]], ['refused', 'a command holds it that has not said its name. Wait for it to end'])
      assert.equal(holderOf(dir, lock), null)
      if (lock === 'lock') {
        const waits = awaitLock(dir, 'main', () => {}, 10_000)
        await A.ask({ do: 'release' })
        ;(await waits)()
      }
      await released(A, B)
      takeLock(dir, 'main', () => {}, lock)()
    }
  })
}

test('where its name cannot be written a holder is not taken for the one that was killed before it', async () => {
  const [A] = await four
  const dir = tmp('compare-hold')
  await abandoned(dir, 'lock')
  const name = path.join(dir, 'lock.json')
  fs.chmodSync(name, 0o444)
  try {
    const came = await A.ask({ do: 'take', dir, lock: 'lock', as: 'A' })
    assert.equal(came.at, 'held', JSON.stringify(came))
    // Whoever can write it all the same, as root can, has said its own.
    assert.notEqual(holderOf(dir, 'lock')?.command, 'dead')
  } finally {
    await released(A)
    if (fs.existsSync(name)) fs.chmodSync(name, 0o666)
  }
})

test('a program a holder started and that outlives it does not keep its lock', async () => {
  const [A] = await four
  for (const lock of LOCKS) {
    const dir = tmp('compare-hold')
    const C = await caller()
    assert.equal((await C.ask({ do: 'take', dir, lock, as: 'C' })).at, 'held')
    const { pid } = await C.ask({ do: 'child' })
    assert.ok(pid)
    try {
      await C.kill()
      assert.equal((await A.ask({ do: 'take', dir, lock, as: 'A' })).at, 'held')
      // It throws where there is no such process.
      assert.ok(process.kill(pid, 0), 'and it is still there')
    } finally {
      process.kill(pid, 'SIGKILL')
    }
    await released(A)
  }
})

test('a thread that is ended, or fails, as it holds lets go, and the same process takes the lock again', async () => {
  for (const [lock, end] of [['lock', 'ended'], ['running', 'failed']] as const) {
    const dir = tmp('compare-hold')
    const code = `const { parentPort, workerData } = require('node:worker_threads')
import(workerData.lock).then(({ takeLock }) => {
  takeLock(workerData.dir, 'thread', () => {}, workerData.name)
  parentPort.on('message', () => { throw new Error('it failed') })
  parentPort.postMessage('held')
})`
    const worker = new Worker(code, { eval: true, execArgv: ['--disable-warning=ExperimentalWarning'], workerData: { lock: pathToFileURL(MODULE).href, dir, name: lock } })
    const over = new Promise((resolve) => worker.once('exit', resolve))
    worker.on('error', () => {})
    await new Promise((resolve) => worker.once('message', resolve))
    assert.throws(() => takeLock(dir, 'main', () => {}, lock), new RegExp(`\`thread\`, process ${process.pid}, `))
    if (end === 'ended') await worker.terminate()
    else worker.postMessage('fail')
    await over
    // Its name is still there, and its process is alive: no one has the lock all the same.
    assert.equal(holderOf(dir, lock), null)
    const release = takeLock(dir, 'main', () => {}, lock)
    assert.throws(() => takeLock(dir, 'again', () => {}, lock), /`main`/)
    release()
  }
})

test('a lock whose release was dropped is held for as long as its process is there', () => {
  const dir = tmp('compare-hold')
  const script = `const { takeLock } = await import(${JSON.stringify(pathToFileURL(MODULE).href)})
takeLock(${JSON.stringify(dir)}, 'first', () => {})
for (let i = 0; i < 3; i++) { gc(); await new Promise((resolve) => setImmediate(resolve)) }
takeLock(${JSON.stringify(dir)}, 'second', () => {})`
  const ran = spawnSync(process.execPath, ['--expose-gc', '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script], { encoding: 'utf8', windowsHide: true })
  assert.notEqual(ran.status, 0)
  assert.match(ran.stderr, /another compare command is at work on this worktree: `first`, process/)
})

test('who has a lock is told truly, and looking for it over and over has no taker refused', async () => {
  const [A, , C, D] = await four
  for (const lock of LOCKS) {
    const [dir, gate] = [tmp('compare-hold'), path.join(tmp('compare-gate'), 'enough')]
    // What a killed holder left says a name, and no one has the lock.
    await abandoned(dir, lock)
    assert.equal(holderOf(dir, lock), null)
    for (const looker of [C, D]) assert.equal((await looker.ask({ do: 'look', dir, lock, gate })).at, 'looking')
    assert.equal((await A.ask({ do: 'churn', dir, lock, as: 'A', times: 200 })).at, 'churning')
    const { refused } = await A.next()
    assert.equal((await A.ask({ do: 'take', dir, lock, as: 'A' })).at, 'held')
    assert.deepEqual([holderOf(dir, lock)?.command, holderOf(dir, lock)?.pid], ['A', A.pid])
    fs.writeFileSync(gate, '')
    for (const looker of [C, D]) {
      const { looks = 0, saw = [] } = await looker.next()
      assert.ok(looks > 20, `${looks} looks`)
      assert.deepEqual(saw.filter((s) => s !== 'no one' && s !== `A ${A.pid}`), [])
    }
    assert.deepEqual(refused, [])
    await released(A)
    assert.equal(holderOf(dir, lock), null)
  }
})

test('the file a lock is held on is never written, removed or replaced', async () => {
  const [A] = await four
  const dir = tmp('compare-hold')
  for (const lock of LOCKS) {
    takeLock(dir, 'main', () => {}, lock)()
    const file = path.join(dir, `${lock}.hold`)
    const { ino } = fs.statSync(file)
    await abandoned(dir, lock)
    assert.equal((await A.ask({ do: 'take', dir, lock, as: 'A' })).at, 'held')
    await released(A)
    assert.deepEqual([fs.statSync(file).ino, fs.statSync(file).size], [ino, 0])
  }
})
