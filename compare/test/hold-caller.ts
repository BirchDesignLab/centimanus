// A process of its own that asks for a lock, for hold.test.ts. It is given the lock module to use, is
// told what to do by messages, and answers each. For a schedule it stops at a named step of a take,
// says so, and goes on when a file is there. Nothing the system answers is made up.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import type { Lock } from '../src/lock.ts'

/**
 * `stop` is where a take stops. `rename`: before the lock itself is moved, or something is moved back
 * to it. `name`: before the name is written. A number: before that call to SQLite, from 1.
 */
export type Ask =
  | { do: 'take'; dir: string; lock: Lock; as: string; gate?: string; stop?: 'rename' | 'name' | number }
  | { do: 'round'; dir: string; lock: Lock; as: string; start: number }
  // The release it was given last, or every one it ever was. With a gate it stops before the name goes.
  | { do: 'release'; all?: boolean; gate?: string }
  | { do: 'child' }
  | { do: 'churn'; dir: string; lock: Lock; as: string; times: number }
  | { do: 'look'; dir: string; lock: Lock; gate: string }
export type Told = {
  at: 'ready' | 'stopped' | 'held' | 'refused' | 'failed' | 'released' | 'child' | 'churning' | 'churned' | 'looking' | 'looked'
  why?: string
  pid?: number
  refused?: string[]
  looks?: number
  saw?: string[]
}

const lockModule = process.argv[2] as string
const { holderOf, takeLock } = (await import(pathToFileURL(lockModule).href)) as typeof import('../src/lock.ts')
const { Refused } = (await import(pathToFileURL(path.join(path.dirname(lockModule), 'git.ts')).href)) as typeof import('../src/git.ts')

const tell = (told: Told): void => void process.send?.(told)
const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const real = { rename: fs.renameSync, write: fs.writeFileSync, exec: DatabaseSync.prototype.exec, rm: fs.rmSync }
const releases: (() => void)[] = []

function stopped(gate: string): void {
  tell({ at: 'stopped' })
  for (const until = Date.now() + 20_000; !fs.existsSync(gate); pause(2)) if (Date.now() > until) throw new Error(`${gate} never came`)
  fs.rmSync(gate)
}

function take(dir: string, lock: Lock, as: string): void {
  try {
    releases.push(takeLock(dir, as, () => {}, lock))
    tell({ at: 'held' })
  } catch (e) {
    tell({ at: e instanceof Refused ? 'refused' : 'failed', why: (e as Error).message })
  }
}

function takeInSteps(m: Extract<Ask, { do: 'take' }>): void {
  const { gate = '', stop } = m
  const lock = path.join(m.dir, m.lock)
  let calls = 0
  if (stop === 'rename') {
    fs.renameSync = (from, to) => {
      // The two moves of a takeover: the lock out of the way, and back when it was another's.
      if (from === lock || (to === lock && String(from).endsWith('-gone'))) stopped(gate)
      real.rename(from, to)
    }
  } else if (stop === 'name') {
    fs.writeFileSync = (...args: Parameters<typeof fs.writeFileSync>) => {
      if (++calls === 1) stopped(gate)
      real.write(...args)
    }
  } else if (stop !== undefined) {
    DatabaseSync.prototype.exec = function (sql) {
      if (++calls === stop) stopped(gate)
      real.exec.call(this, sql)
    }
  }
  try {
    take(m.dir, m.lock, m.as)
  } finally {
    fs.renameSync = real.rename
    fs.writeFileSync = real.write
    DatabaseSync.prototype.exec = real.exec
  }
}

process.on('message', (m: Ask) => {
  if (m.do === 'take') takeInSteps(m)
  if (m.do === 'round') {
    while (Date.now() < m.start);
    take(m.dir, m.lock, m.as)
  }
  if (m.do === 'release') {
    const why: string[] = []
    const { gate } = m
    if (gate !== undefined) {
      fs.rmSync = (...args) => {
        fs.rmSync = real.rm
        stopped(gate)
        real.rm(...args)
      }
    }
    for (const release of m.all ? releases : releases.slice(-1)) {
      try {
        release()
      } catch (e) {
        why.push((e as Error).message)
      }
    }
    tell(why.length ? { at: 'failed', why: why.join('; ') } : { at: 'released' })
  }
  if (m.do === 'child') {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { detached: true, stdio: 'ignore', windowsHide: true })
    tell({ at: 'child', pid: child.pid as number })
  }
  if (m.do === 'churn') {
    tell({ at: 'churning' })
    const refused: string[] = []
    for (let i = 0; i < m.times; i++) {
      try {
        takeLock(m.dir, m.as, () => {}, m.lock)()
      } catch (e) {
        refused.push((e as Error).message)
      }
    }
    tell({ at: 'churned', refused })
  }
  if (m.do === 'look') {
    tell({ at: 'looking' })
    const saw = new Set<string>()
    let looks = 0
    for (const until = Date.now() + 20_000; !fs.existsSync(m.gate) && Date.now() < until; looks++) {
      const holder = holderOf(m.dir, m.lock)
      saw.add(holder === null ? 'no one' : `${holder.command} ${holder.pid}`)
    }
    tell({ at: 'looked', looks, saw: [...saw] })
  }
})
tell({ at: 'ready' })
