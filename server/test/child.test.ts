// The one place that starts the engine: it never starts the real one from a test, passes a list of
// arguments with no shell, and what it starts goes on when the server's process has ended.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { engineChild } from '../src/child.ts'
import { ROOT } from '../src/config.ts'

const STAND_IN = path.join(import.meta.dirname, 'stand-in-engine.mjs')
const REAL = path.join(ROOT, 'engine', 'src', 'main.ts')
const CHILD = JSON.stringify(pathToFileURL(path.join(ROOT, 'server', 'src', 'child.ts')).href)
const NASTY = ['a b', '"quoted" \\', '$(x) `y` %PATH% !z', '; rm -rf / & echo | cat', 'two\nlines', '--show', "it's", 'é漢🙂', '']
const NODE = ['--disable-warning=ExperimentalWarning']

type Call = { args: string[]; cwd: string; pid: number }
function folder(t: TestContext, plan: object) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-child-'))
  t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  fs.writeFileSync(path.join(data, 'plan.json'), JSON.stringify(plan))
  const file = path.join(data, 'calls.jsonl')
  const calls = (): Call[] => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Call) : [])
  return { data, calls, files: { out: path.join(data, 'o'), err: path.join(data, 'e') } }
}
const until = async (what: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 25))
  assert.ok(what(), 'in time')
}

test('a test cannot start the real engine: not by leaving the stand-in out, and not by naming the real one', async (t) => {
  const f = folder(t, {})
  assert.ok(fs.existsSync(REAL))
  for (const entry of [undefined, REAL, REAL.toUpperCase(), REAL.replaceAll('\\', '/'), path.join(f.data, 'engine', 'src', 'main.ts')]) {
    const e = engineChild(f.data, entry)
    const asked = await e.ask(['stop', 'en_abcdefgh1'], 5000)
    assert.deepEqual([asked.started, asked.code], [false, null], String(entry))
    assert.match(asked.stderr, /a test/)
    const started = await e.start(['brief', 'x'], f.files)
    assert.ok(!started.ok && /a test/.test(started.error), String(entry))
    assert.deepEqual([fs.existsSync(f.files.out), fs.existsSync(f.files.err)], [false, false], 'nothing is made for it')
  }
})

test('nor can a test file that is run by itself, with no runner around it', (t) => {
  const f = folder(t, {})
  const file = path.join(f.data, 'alone.test.ts')
  fs.writeFileSync(file, `import { engineChild } from ${CHILD}\nconsole.log(JSON.stringify(await engineChild(${JSON.stringify(f.data)}).ask(['stop'], 5000)))\n`)
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  const ran = spawnSync(process.execPath, [...NODE, file], { env, encoding: 'utf8' })
  assert.equal((JSON.parse(ran.stdout) as { started: boolean }).started, false, ran.stderr)
})

test('what is asked gets its arguments as a list, word for word, and gives back both outputs and the code', async (t) => {
  const f = folder(t, { stop: { code: 5, stdout: 'said', stderr: 'and why' } })
  const got = await engineChild(f.data, STAND_IN).ask(['stop', ...NASTY], 20_000)
  assert.deepEqual(got, { started: true, code: 5, stdout: 'said', stderr: 'and why', timedOut: false })
  assert.deepEqual(f.calls().map((c) => [c.args, c.cwd]), [[['stop', ...NASTY], ROOT]])
})

test('one that does not answer in time is ended, and said so', async (t) => {
  const f = folder(t, { stop: { ms: 60_000 } })
  const got = await engineChild(f.data, STAND_IN).ask(['stop'], 1500)
  assert.deepEqual([got.timedOut, got.code], [true, null])
})

test('a start writes both outputs to the files it is given, never over one, and says when it ended', async (t) => {
  const f = folder(t, { start: { code: 2, stdout: 'out', stderr: 'why' } })
  const e = engineChild(f.data, STAND_IN)
  const words = NASTY.filter((w) => w !== '--show')
  const s = await e.start(['brief', ...words], f.files)
  assert.ok(s.ok)
  assert.equal(await s.exited, 2)
  assert.deepEqual([fs.readFileSync(f.files.out, 'utf8'), fs.readFileSync(f.files.err, 'utf8')], ['out', 'why'])
  assert.deepEqual(f.calls()[0]?.args, ['brief', ...words])
  assert.equal((await e.start(['brief'], f.files)).ok, false)
  assert.equal(f.calls().length, 1, 'and nothing was started')
})

test('what was started goes on when the process of the server has ended', async (t) => {
  const f = folder(t, { start: { id: 'en_abcdefgh1', ms: 2500 } })
  // A process in the server's place: it starts the stand-in, and ends at once.
  const server = path.join(f.data, 'server.mjs')
  const id = path.join(f.data, 'id')
  fs.writeFileSync(server, `import { engineChild } from ${CHILD}\nconst s = await engineChild(${JSON.stringify(f.data)}, ${JSON.stringify(STAND_IN)}).start(['brief', '--run-id-file', ${JSON.stringify(id)}], ${JSON.stringify(f.files)})\nconsole.log(s.ok)\n`)
  const ran = spawnSync(process.execPath, [...NODE, server], { encoding: 'utf8', timeout: 20_000 })
  assert.deepEqual([ran.status, ran.stdout.trim()], [0, 'true'], ran.stderr)
  const ended = path.join(f.data, 'ended.txt')
  assert.equal(fs.existsSync(ended), false, 'the server ended first')
  await until(() => fs.existsSync(ended))
  assert.equal(fs.readFileSync(ended, 'utf8').trim(), String(f.calls()[0]?.pid))
})
