// Two demos of one checkout side by side (scripts/demo.mjs). Each empties a folder as it starts, and none may
// empty another's. They run from a copy of the checkout, so nobody's own demo is near.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ROOT } from '../src/config.ts'

/** Every file under a folder whose path has this in it, with what it says. */
const files = (dir: string, of: RegExp): Record<string, string> => Object.fromEntries(
  fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/')).filter((f) => of.test(f) && fs.statSync(path.join(dir, f)).isFile())
    .sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]))
async function freePort(): Promise<number> {
  const s = net.createServer().listen(0, '127.0.0.1')
  await once(s, 'listening')
  const { port } = s.address() as net.AddressInfo
  s.close()
  await once(s, 'close')
  return port
}

test('two demos of one checkout leave each other\'s data alone, and one whose port is taken touches nothing', async (t) => {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-')), all: ChildProcess[] = []
  t.after(async () => {
    for (const p of all) if (p.exitCode === null && p.signalCode === null) { p.kill(); await once(p, 'exit') }
    fs.rmSync(copy, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  for (const part of ['package.json', 'scripts', 'server/src', 'server/test/fixtures', 'talk/src', 'atlas/src']) fs.cpSync(path.join(ROOT, part), path.join(copy, part), { recursive: true })
  const demo = async (port: number): Promise<{ ready: boolean; code: number | null; said: string }> => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/demo.mjs'], { cwd: copy, env: { ...process.env, CENTIMANUS_DEMO_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] })
    all.push(p)
    let said = '', ready = false
    p.stderr!.on('data', (d) => { said += d })
    await new Promise<void>((go) => {
      p.stdout!.on('data', (d) => { said += d; if (said.includes('demo inbox')) { ready = true; go() } })
      p.once('close', () => go())
    })
    return { ready, code: p.exitCode, said }
  }
  const ask = async (port: number, body: object) => (await fetch(`http://127.0.0.1:${port}/api/talk`, { method: 'POST', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify(body) })).json() as Promise<Record<string, unknown>>
  const has = async (port: number) => ((await (await fetch(`http://127.0.0.1:${port}/api/talk?${new URLSearchParams(where)}`, { headers: { 'sec-fetch-site': 'same-origin' } })).json()) as { ok: boolean }).ok
  const runs = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/api/inbox`)).json() as { rows: { id: string }[] }).rows.filter((r) => r.id.startsWith('en_')).length

  const one = await freePort()
  const first = await demo(one)
  assert.ok(first.ready, first.said)
  const begun = await ask(one, { do: 'start', provider: 'offline', project: 'p', subject: 's', label: 'l' })
  assert.ok(begun.ok, JSON.stringify(begun))
  const where = { project: 'p', conversation: String(begun.conversation) }, data = path.join(copy, 'sandbox', 'demo-data'), kept = /engine-run|journal\.jsonl$/
  const was = files(data, kept), had = await runs(one)
  assert.ok(had > 0 && Object.keys(was).some((f) => /engine-runs\//.test(f)) && Object.keys(was).some((f) => f.endsWith('journal.jsonl')), Object.keys(was).join())
  const still = async (when: string) => {
    const now = files(data, kept)
    for (const [f, text] of Object.entries(was)) assert.equal(now[f], text, `${when}: ${f}`)
    assert.deepEqual([await runs(one), await has(one)], [had, true], when)
  }

  const again = await demo(one)
  assert.deepEqual([again.ready, again.code], [false, 1], again.said)
  assert.match(again.said, new RegExp(`Port ${one} is taken`))
  await still('a second start on its port')

  const two = await freePort(), second = await demo(two)
  assert.ok(second.ready, second.said)
  await still('another demo beside it')
  assert.equal(await runs(two), had)
  assert.equal(await has(two), false, 'it has conversations of its own')
})
