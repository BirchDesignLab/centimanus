// Two inbox servers over one data folder, as when one is started from a worktree on another port: a go-ahead of one is
// seen by the other, and there is one of them at a time for the two. The servers are processes with ports of their
// own (ahead-server.ts); their engine and their atlas are made up.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { GONE_MS, LOOK_MS } from '../src/ahead.ts'
import type { Ahead } from '../src/types.ts'
import { KEY, rig } from './ahead-rig.ts'
import type { Rig } from './ahead-rig.ts'
import { step } from './build-fixtures.ts'

async function freePort(): Promise<number> {
  const s = net.createServer().listen(0, '127.0.0.1')
  await once(s, 'listening')
  const { port } = s.address() as net.AddressInfo
  s.close()
  await once(s, 'close')
  return port
}
const node = (t: TestContext, file: string, args: string[], env: NodeJS.ProcessEnv = process.env): ChildProcess => {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(import.meta.dirname, file), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  t.after(async () => {
    if (p.exitCode !== null || p.signalCode !== null) return
    p.kill()
    await once(p, 'exit')
  })
  return p
}
type Said = { ok: boolean; error?: string; ticket?: string }
async function server(t: TestContext, port: number, data: string, ...how: string[]) {
  const p = node(t, 'ahead-server.ts', [String(port), data, ...how])
  let said = ''
  p.stderr?.on('data', (d) => void (said += String(d)))
  await Promise.race([once(p.stdout as NodeJS.EventEmitter, 'data'), once(p, 'exit').then(() => assert.fail(said))])
  const at = `http://127.0.0.1:${port}/api/ahead`
  return {
    port,
    read: async () => ((await (await fetch(at)).json()) as { ahead: Ahead | null }).ahead,
    post: async (act: string, body: object) => (await (await fetch(`${at}/${act}`, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ key: KEY, ...body }) })).json()) as Said,
    kill: async () => {
      p.kill()
      await once(p, 'exit')
    },
  }
}
const what = { project: 'example', program: 'site', steps: [{ id: 'a' }], cap: 9, hours: 2 }
const b = { ...what, steps: [{ id: 'b' }] }
const folder = (t: TestContext): string => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-two-'))
  t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  return data
}

test('two servers over one folder: what is live in one is shown as its own by the other, which looks at none, begins none and writes nothing', async (t) => {
  const data = folder(t)
  const file = path.join(data, 'go', 'ahead.json')
  const [one, two] = [await server(t, await freePort(), data), await server(t, await freePort(), data)]
  assert.deepEqual([await one.read(), await two.read()], [null, null])
  const held = await two.post('look', { what: b })
  assert.ok(held.ticket, JSON.stringify(held))
  const { ticket } = await one.post('look', { what })
  assert.ok((await one.post('start', { ticket })).ok)
  const going = async (): Promise<boolean> => ((a) => a?.started[0]?.run != null && a.waits.length > 0)(await one.read())
  for (const end = performance.now() + 10_000; !(await going()) && performance.now() < end; ) await new Promise((r) => setTimeout(r, 20))
  const [mine, theirs] = [await one.read(), await two.read()]
  assert.deepEqual([mine?.live, mine?.other, mine?.started.map((r) => r.step)], [true, null, ['a']])
  assert.deepEqual(theirs, { ...mine, other: { port: one.port } })
  const was = fs.readFileSync(file, 'utf8')
  const words = `a go-ahead is live in another inbox on this machine, on port ${one.port}, and there is one at a time: end it there first`
  for (const [act, body] of [['look', { what: b }], ['start', { ticket: held.ticket }], ['stop', {}]] as const) assert.deepEqual(await two.post(act, body), { ok: false, error: words, key: false }, act)
  assert.equal(fs.readFileSync(file, 'utf8'), was)

  // A real server whose port is taken ends, and has not touched the file: neither while the one it names is there,
  // nor once that is gone.
  const env = { ...process.env, CENTIMANUS_DATA: data, CENTIMANUS_PORT: String(one.port), CENTIMANUS_CODEX_DIR: '', CENTIMANUS_DESKTOP_DIR: '' }
  const taken = async (): Promise<void> => {
    const p = node(t, '../src/main.ts', [], env)
    assert.deepEqual(await once(p, 'exit'), [1, null])
    assert.equal(fs.readFileSync(file, 'utf8'), was)
  }
  await taken()
  await one.kill()
  const over = await two.read()
  assert.deepEqual([over?.live, over?.other, over?.ended?.how, over?.started.map((r) => [r.step, r.out]), over?.left], [false, null, 'restart', [['a', false]], ['a']])
  const blocker = net.createServer().listen(one.port, '127.0.0.1')
  await once(blocker, 'listening')
  await taken()
  blocker.close()
  await once(blocker, 'close')
  // And the way is free for the other one.
  const next = await two.post('look', { what: b })
  assert.ok((await two.post('start', { ticket: next.ticket })).ok, JSON.stringify(next))
  const again = await server(t, one.port, data)
  assert.deepEqual([(await again.read())?.other, (await two.read())?.other], [{ port: two.port }, null])
})

test('two servers told to start in one moment, each with a good ticket: one of them does, each time', async (t) => {
  const data = folder(t)
  const two = [await server(t, await freePort(), data, 'together'), await server(t, await freePort(), data, 'together')]
  for (let i = 0; i < 40; i++) {
    const tickets = await Promise.all(two.map(async (s) => (await s.post('look', { what })).ticket))
    const got = await Promise.all(two.map((s, n) => s.post('start', { ticket: tickets[n] })))
    const won = two[got.findIndex((g) => g.ok)]
    assert.ok(won && got.filter((g) => g.ok).length === 1, `${i}: ${JSON.stringify(got)}`)
    assert.match(got.find((g) => !g.ok)?.error ?? '', new RegExp(`^a go-ahead is live in another inbox on this machine, on port ${won.port}, `))
    assert.deepEqual(await Promise.all(two.map(async (s) => ((a) => [a?.live, a?.other])(await s.read()))), two.map((s) => [true, s === won ? null : { port: won.port }]))
    assert.ok((await won.post('stop', {})).ok)
  }
})

test('a server that ends between a start and the name of its run: the next one says what was started and starts nothing, and the run is in the inbox', async (t) => {
  const data = folder(t)
  const port = await freePort()
  const first = await server(t, port, data, 'silent')
  const { ticket } = await first.post('look', { what })
  assert.ok((await first.post('start', { ticket })).ok)
  const begun = async (): Promise<boolean> => (await first.read())?.started.length === 1
  for (const end = performance.now() + 10_000; !(await begun()) && performance.now() < end; ) await new Promise((r) => setTimeout(r, 20))
  await first.kill()
  // The engine goes on without it: the run is registered, and named in the file that nobody waits for any more.
  const late = rig(t, { data })
  const run = late.begin(700_000_001, 'C:/work/example-b-a')
  const outs = (): string[] => fs.readdirSync(path.join(data, 'go')).filter((f) => f.endsWith('.out'))
  const [out] = outs()
  assert.ok(out)
  fs.writeFileSync(path.join(data, 'go', out.replace(/out$/, 'id')), `${run}\n`)

  const p = node(t, '../src/main.ts', [], { ...process.env, CENTIMANUS_DATA: data, CENTIMANUS_PORT: String(port), CENTIMANUS_CODEX_DIR: '', CENTIMANUS_DESKTOP_DIR: '' })
  // It holds files in the folder, so it is ended before that is taken away.
  try {
    await once(p.stdout as NodeJS.EventEmitter, 'data')
    const get = async <T>(at: string): Promise<T> => (await (await fetch(`http://127.0.0.1:${port}${at}`)).json()) as T
    const { ahead } = await get<{ ahead: Ahead | null }>('/api/ahead')
    assert.deepEqual([ahead?.live, ahead?.other, ahead?.ended?.how, ahead?.left], [false, null, 'restart', ['a']])
    assert.deepEqual(ahead?.started.map((r) => [r.step, r.run, r.spent, r.most]), [['a', null, null, 3]])
    let rows: string[] = []
    for (const end = performance.now() + 10_000; !rows.includes(run) && performance.now() < end; await new Promise((r) => setTimeout(r, 50))) rows = (await get<{ rows: { id: string }[] }>('/api/inbox')).rows.map((r) => r.id)
    assert.ok(rows.includes(run), rows.join())
    assert.deepEqual([outs(), fs.readdirSync(path.join(data, 'engine-runs'))], [[out], [`${run}.json`]])
  } finally {
    p.kill()
    if (p.exitCode === null && p.signalCode === null) await once(p, 'exit')
  }
})

test('while another program is at the file nothing is begun, and what one that is live comes to is written right after', async (t) => {
  const r = rig(t, { steps: [step('a')] })
  fs.mkdirSync(path.dirname(r.file), { recursive: true })
  const hold = (): (() => void) => {
    const db = new DatabaseSync(`${r.file}.hold`)
    try {
      db.exec('begin immediate')
    } catch (e) {
      db.close()
      throw e
    }
    return () => db.close()
  }
  const { ticket } = await r.looked()
  let free = hold()
  const got = await r.ahead.start({ key: KEY, ticket })
  assert.match(got.ok ? '' : got.error, /^another inbox on this machine is at its go-ahead just now, so nothing was begun: look once more$/)
  assert.deepEqual([fs.existsSync(r.file), r.ahead.read(), r.seen.starts.length], [false, null, 0])
  free()
  await r.yes()
  free = hold()
  const live = (): boolean => (JSON.parse(fs.readFileSync(r.file, 'utf8')) as Ahead).live
  assert.ok((await r.ahead.stop({ key: KEY })).ok)
  assert.deepEqual([r.state().live, live()], [false, true])
  free()
  await r.until('its end was not written', () => !live())
  // One whose process was killed with the hold leaves nothing behind.
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `const db = new (require('node:sqlite').DatabaseSync)(${JSON.stringify(`${r.file}.hold`)}); db.exec('begin immediate'); console.log('held'); setInterval(() => {}, 1000)`], { stdio: ['ignore', 'pipe', 'inherit'] })
  await once(p.stdout, 'data')
  assert.throws(hold, /locked/)
  p.kill()
  await once(p, 'exit')
  hold()()
})

test("one that is live in another inbox is shown before this one's own that is over, whichever time each says", async (t) => {
  const r = rig(t, { steps: [step('a')] })
  await r.yes()
  assert.ok((await r.ahead.stop({ key: KEY })).ok)
  leave(r, {}, { live: true, ended: null, program: 'other' })
  assert.deepEqual([r.ahead.read()?.program, r.ahead.read()?.other], ['other', { port: 7717 }])
})

// The file as another server left it: a process that is there, or is not, and when it was last at work.
const leave = (r: Rig, server: object, more: object = {}): void => fs.writeFileSync(r.file, JSON.stringify({ ...JSON.parse(fs.readFileSync(r.file, 'utf8')), ...more, server: { pid: process.ppid, port: 7717, at: r.clock(), ...server } }))

test("one is another inbox's while its process is there and was at work in the last three minutes: both", async (t) => {
  const old = rig(t, { steps: [step('a')] })
  await old.yes()
  const is = (server: object): unknown => {
    leave(old, server)
    const a = old.make().ahead.read()
    return a?.live ? a.other : a?.ended?.how
  }
  const gone = spawn(process.execPath, ['-e', ''])
  await once(gone, 'exit')
  assert.deepEqual(is({}), { port: 7717 })
  assert.deepEqual(is({ port: null }), { port: null })
  assert.deepEqual(is({ at: old.clock() - GONE_MS + 1 }), { port: 7717 })
  assert.equal(is({ at: old.clock() - GONE_MS }), 'restart', "its id is somebody else's by now")
  assert.equal(is({ pid: gone.pid }), 'restart')
  leave(old, { port: null })
  const l = await old.make().ahead.look({ key: KEY, what: old.what() })
  assert.match(l.ok ? '' : l.error, /live in another inbox on this machine, and there is one/)
})

test("one of another inbox's that is over, a moment ago too, keeps none from beginning here", async (t) => {
  const old = rig(t, { steps: [step('a'), step('b')] })
  await old.yes({ steps: [{ id: 'a' }] })
  assert.ok((await old.ahead.stop({ key: KEY })).ok)
  leave(old, {})
  const { ahead } = old.make()
  assert.deepEqual([ahead.read()?.live, ahead.read()?.other], [false, null])
  const l = await ahead.look({ key: KEY, what: { ...old.what(), steps: [{ id: 'b' }] } })
  assert.ok(l.ok, l.ok ? '' : l.error)
  assert.ok((await ahead.start({ key: KEY, ticket: l.ticket })).ok)
  assert.ok((await ahead.stop({ key: KEY })).ok)
})

test('a file that is there and cannot be read may be a live one of another inbox: none is looked at or begun beside it', async (t) => {
  const r = rig(t, { steps: [step('a')] })
  const { ticket } = await r.looked()
  fs.mkdirSync(r.file, { recursive: true })
  for (const a of [await r.look(), await r.ahead.start({ key: KEY, ticket })]) assert.match(a.ok ? '' : a.error, /^whether another inbox on this machine has a go-ahead cannot be read just now: try again$/)
  assert.equal(r.ahead.read(), null)
  assert.deepEqual(r.seen.starts, [])
})

test('it says that it is at work at least once a minute, also while a start takes long', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const r = rig(t, { steps: [step('a')] })
  let go = (): void => {}
  r.world.ask = (a) => (a[0] === 'folder' ? new Promise((res) => (go = () => res(null))) : null)
  const { ticket } = await r.looked()
  assert.ok((await r.ahead.start({ key: KEY, ticket })).ok)
  const said = (): number => (JSON.parse(fs.readFileSync(r.file, 'utf8')) as { server: { at: number } }).server.at
  for (let i = 0; i < 5; i++) {
    r.later(LOOK_MS)
    t.mock.timers.tick(LOOK_MS)
    assert.equal(said(), r.clock())
  }
  r.world.ask = null
  go()
  await r.settled()
  assert.deepEqual(r.started(), ['a'])
  await r.ahead.stop({ key: KEY })
  const last = said()
  r.later(LOOK_MS)
  t.mock.timers.tick(LOOK_MS)
  assert.equal(said(), last, 'and no more once it is over')
})

test('one whose machine slept finds that another inbox has begun one since: it stops, and writes nothing over it', async (t) => {
  for (const more of [{}, { live: false, ended: { at: 1, how: 'you', step: null, why: 'you ended it' } }]) {
    const r = rig(t, { steps: [step('a'), step('b', ['a'])] })
    await r.yes()
    r.later(10 * LOOK_MS)
    leave(r, {}, { at: r.clock(), program: 'other', ...more })
    const was = fs.readFileSync(r.file, 'utf8')
    await r.minute()
    assert.deepEqual([r.ahead.read()?.program, fs.readFileSync(r.file, 'utf8')], ['other', was])
    assert.equal(r.ticking(), false)
    r.outs[0]?.exit(0)
    await new Promise((go) => setImmediate(go))
    assert.deepEqual([r.seen.starts.length, fs.readFileSync(r.file, 'utf8')], [1, was])
  }
})
