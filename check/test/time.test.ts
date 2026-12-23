// The time a run has: a git that hangs, a store that is not let go, a deadline. The limits are shortened by
// the code's own arguments, as they are registered.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { describe } from 'node:test'
import { spawnSync } from 'node:child_process'
import { takeLock } from '../../compare/src/lock.ts'
import type { Limits } from '../src/journal.ts'
import { approve, drive, ends, held, kindsOf, linesOf, storeOf, test, tmp, undo, world } from './helpers.ts'
import type { World } from './helpers.ts'

async function approveWith(w: World, limits: Partial<Limits>, name: string): Promise<void> {
  const args = ['register', name, '--recipe', 'check/recipe.json']
  const { json } = await drive(w, { limits }, args).done
  held(await drive(w, { limits }, [...args, '--approve', json.approve as string]).done, 0)
}

/** A git configuration that can be told to never come to its end: git itself hangs on it, for real. */
async function config(): Promise<{ file: string; hang: () => void }> {
  let hangs = false
  if (process.platform !== 'win32') {
    const file = path.join(tmp('check-config'), 'config')
    fs.writeFileSync(file, '')
    return { file, hang: () => (fs.rmSync(file), void spawnSync('mkfifo', [file])) }
  }
  const file = `\\\\.\\pipe\\check-${process.pid}-${Date.now()}`
  const sockets = new Set<net.Socket>()
  const server = net.createServer((s) => {
    sockets.add(s)
    s.on('error', () => {})
    if (!hangs) s.end()
  })
  await new Promise<void>((resolve) => server.listen(file, resolve))
  undo(() => {
    for (const s of sockets) s.destroy()
    server.close()
  })
  return { file, hang: () => (hangs = true) }
}

describe('the time a run has', { concurrency: 2 }, () => {
  test('a git that hangs is inside the time for a capture: the run ends in it, lets the store go, and leaves no verdict', async () => {
    const w = world()
    const { file, hang } = await config()
    const captureMs = 2000
    await approve(w)
    await approveWith(w, { captureMs }, 'short')
    const one = drive(w, { hold: 'admitted' }, ['run', 'short', '--id', 'one'], { env: { GIT_CONFIG_GLOBAL: file } })
    await one.held
    hang()
    const from = performance.now()
    one.tell('go')
    const r = held(await one.done, 3)
    const ms = performance.now() - from
    assert.deepEqual([r.status, r.refused, r.outcome], ['refused', 'capture-incomplete', null])
    assert.match(r.why ?? '', /could not be looked at in \d+ ms/)
    // Git's own time is two minutes. What is over the limit is ending it and writing that down.
    assert.ok(ms >= captureMs && ms < 25_000, `${ms} ms`)
    await ends(w, 0, 'run', 'judge')
  })

  test('the store held by another: it is waited for inside the time of a capture, and an id whose end cannot be written is left for the next', async () => {
    const w = world()
    await approveWith(w, { captureMs: 300 }, 'short')
    await approve(w)
    const one = drive(w, { hold: 'admitted' }, ['run', 'short', '--id', 'one'])
    await one.held
    const release = takeLock(storeOf(w), 'the test', () => {})
    one.tell('go')
    const s = await one.done
    const r = held(s, 3)
    assert.deepEqual([r.status, kindsOf(w, 'one')], ['interrupted', ['admit']])
    assert.match(s.err, /waiting for `the test`, process \d+/)
    release()
    await ends(w, 0, 'run', 'judge')
    assert.deepEqual(kindsOf(w, 'one'), ['admit', 'interrupted'])
  })

  test('its deadline: over before its turn came it is expired, over after its check it was not looked at again', async () => {
    const w = world()
    // Long enough for what comes before it, however busy the machine is; the rest of it is waited out.
    const totalMs = 20_000
    await approveWith(w, { totalMs }, 'short')
    const one = drive(w, { hold: 'stage-end' }, ['run', 'short', '--id', 'one'])
    await one.held
    const deadline = Date.parse((linesOf(w).find((l) => l.kind === 'admit') as { deadline: string }).deadline)
    // The first let its turn go. This holds it instead.
    const release = takeLock(storeOf(w), 'the test', () => {}, 'running')
    const two = drive(w, {}, ['run', 'short', '--id', 'two'])
    await new Promise((resolve) => setTimeout(resolve, deadline - Date.now() + 5))
    one.tell('go')
    const r = held(await one.done, 5)
    assert.deepEqual([r.outcome, r.freshness], ['pass', 'unknown'])
    assert.match(r.why ?? '', /the time for this check was over before the folder could be looked at again/)
    const late = held(await two.done, 2)
    assert.deepEqual([late.status, late.refused], ['expired', 'out-of-time'])
    assert.match(late.why ?? '', /held by `the test`/)
    release()
  })
})
