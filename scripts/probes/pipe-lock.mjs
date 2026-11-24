// What a named pipe does as a checkout lock on this machine, before the engine relies on it.
// Checks: a second listen in this process and in another is refused, and with which code; a
// connect to a name nobody holds, and its code; a holder killed hard frees the name; a holder
// whose loop is blocked still accepts a connect but answers nothing; a closed server frees the
// name while a client is still connected, once its accepted sockets are destroyed.
//
//   node scripts/probes/pipe-lock.mjs > sandbox/slice1-fix/w1/pipe2/probe.txt
//
// The pipe's name is made from a random value, so it never meets a real run's.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const name = (tag) => (process.platform === 'win32' ? `\\\\.\\pipe\\onetool-probe-${tag}-${randomBytes(6).toString('hex')}` : path.join(os.tmpdir(), `onetool-probe-${tag}-${randomBytes(6).toString('hex')}.sock`))
const say = (what, v) => console.log(`${what}: ${JSON.stringify(v)}`)

const listen = (p) => new Promise((done) => {
  const s = net.createServer((c) => c.end('hello'))
  s.once('error', (e) => done({ err: e.code }))
  s.listen(p, () => done({ server: s }))
})
// `connected` is reported only when the client's `connect` was seen: a timeout alone says nothing
// of whether the pipe took the connection.
const connect = (p, ms = 500) => new Promise((done) => {
  const c = net.connect(p)
  let text = ''
  let connected = false
  c.once('connect', () => (connected = true))
  const t = setTimeout(() => {
    c.destroy()
    done({ connected, answer: null, timedOut: true })
  }, ms)
  c.on('data', (d) => (text += d))
  c.once('end', () => {
    clearTimeout(t)
    c.destroy()
    done({ connected, answer: text })
  })
  c.once('error', (e) => {
    clearTimeout(t)
    done({ err: e.code })
  })
})
const child = (code) => {
  const c = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
  return new Promise((done) => c.stdout.once('data', () => done(c)))
}

say('platform', process.platform)

// 1. a second listen, in this process
const p1 = name('same')
const a = await listen(p1)
say('first listen', a.err ?? 'ok')
say('second listen, same process', (await listen(p1)).err ?? 'ok')
say('connect to a held pipe', await connect(p1))
await new Promise((d) => a.server.close(d))
say('listen after close', await listen(p1).then((r) => (r.server ? (r.server.close(), 'ok') : r.err)))

// 2. a name nobody holds
say('connect to a free name', await connect(name('free')))

// 3. another process holds it; then it is killed hard
const p3 = name('kill')
const holder = await child(`require('net').createServer((c) => c.end('child')).listen(${JSON.stringify(p3)}, () => console.log('up'))`)
say('listen while another process holds it', (await listen(p3)).err ?? 'ok')
holder.kill()
await new Promise((d) => holder.once('exit', d))
const after = await listen(p3)
say('listen right after the holder was killed', after.err ?? 'ok')
after.server?.close()

// 4. a holder whose loop is blocked
const p4 = name('stall')
const stalled = await child(`require('net').createServer((c) => c.end('child')).listen(${JSON.stringify(p4)}, () => { console.log('up'); setTimeout(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000), 50) })`)
await new Promise((d) => setTimeout(d, 300))
say('connect to a blocked holder', await connect(p4, 800))
say('listen while the holder is blocked', (await listen(p4)).err ?? 'ok')
stalled.kill()

// 5. close with a client still connected
const p5 = name('close')
const sockets = new Set()
const s5 = net.createServer((c) => sockets.add(c))
await new Promise((d) => s5.listen(p5, d))
const client = net.connect(p5)
client.on('error', () => {})
await new Promise((d) => client.once('connect', d))
await new Promise((d) => setTimeout(d, 50))
const closing = new Promise((d) => s5.close(d))
say('listen after close() with a client connected, sockets not destroyed', (await listen(p5)).err ?? 'ok')
for (const c of sockets) c.destroy()
await closing
const again = await listen(p5)
say('listen after destroying the accepted sockets', again.err ?? 'ok')
again.server?.close()
client.destroy()
