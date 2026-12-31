// `stop`: a live run asked to end as Ctrl+C ends it, through a file beside its registration. The seats
// are fakes, and the command is the real one in a process of its own.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { briefCommand, continueCommand, ownerOf, seams } from '../src/main.ts'
import { runsDir, stopFile } from '../src/paths.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import { stopRun } from '../src/stop.ts'
import { limits, repo, signedIn, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

const said: string[] = []
function setup(r: Repo, reply: (nth: number) => FakeReply): ReturnType<typeof fakeSeat> {
  said.length = 0
  const claude = fakeSeat('claude', (_req, nth) => reply(nth))
  process.env.CENTIMANUS_DATA = r.data
  Object.assign(seams, { seats: { claude }, cli: (seat: string) => `/bin/${seat}`, signIn: signedIn, codexLimits: () => limits(Date.now(), 10, 10), say: (l: string) => said.push(l), err: (l: string) => said.push(l), io: { readFile: () => 'Do it.', readStdin: () => '' } })
  return claude
}
const brief = (r: Repo): Promise<number> => briefCommand(['b.md', '--on', 'claude', '--repo', r.dir, '--cap', '3', '--read-only'])
const lines = (runDir: string): Line[] => readJournal(fs.readFileSync(path.join(runDir, JOURNAL_FILE), 'utf8'))

// The command as it is typed. It starts nothing, so the real one can be run.
const typed = (r: Repo, id: string): Promise<{ code: number | null; out: string }> =>
  new Promise((done) => {
    const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(import.meta.dirname, '..', 'src', 'main.ts'), 'stop', id], { env: { ...process.env, CENTIMANUS_DATA: r.data }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    for (const s of [c.stdout, c.stderr]) s.on('data', (d) => (out += String(d)))
    c.on('close', (code) => done({ code, out }))
  })
// The run in `said`, once its call is out.
async function outNow(seat: { calls: unknown[] }): Promise<{ id: string; runDir: string }> {
  while (!seat.calls.length) await new Promise((done) => setTimeout(done, 20))
  const text = said.join('\n')
  return { id: /^run (en_\w+)$/m.exec(text)?.[1] as string, runDir: /^run folder: (.*)$/m.exec(text)?.[1] as string }
}

test('a live run is ended as Ctrl+C ends it: its call is ended, its journal closed and its checkout given back, and continue goes on from it', async () => {
  const r = repo()
  const seat = setup(r, (nth) => (nth === 1 ? { never: true } : { output: 'done\nLEFT: nothing' }))
  const running = brief(r)
  const { id, runDir } = await outNow(seat)
  const got = await typed(r, id)
  assert.equal(got.code, 0, got.out)
  assert.match(got.out, new RegExp(`run ${id} has taken the request`))
  assert.equal(await running, 1, said.join('\n'))
  const all = lines(runDir)
  assert.equal(all.find((l) => l.type === 'agent_end')?.error, 'ended by the engine')
  assert.deepEqual([all.at(-1)?.type, all.at(-1)?.how, all.at(-1)?.reason], ['run_end', 'interrupted', undefined], 'as Ctrl+C: the developer ended it, not the engine')
  assert.equal(await ownerOf(r.data, id), 'gone')
  assert.ok(!fs.existsSync(stopFile(r.data, id)))
  assert.equal(await continueCommand([id]), 0, said.join('\n'))
  assert.equal(seat.calls.length, 2)
})

test('a run that is over, one whose process is gone and one nobody knows: that is said, and nothing is changed', async () => {
  const r = repo()
  setup(r, () => ({ output: 'done' }))
  assert.equal(await brief(r), 0)
  const [id] = fs.readdirSync(runsDir(r.data)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) as [string]
  // One that died: registered, with a journal that has no end and nobody who holds its checkout.
  const died = path.join(tmp('engine-died-'), 'run')
  fs.mkdirSync(died)
  fs.writeFileSync(path.join(died, JOURNAL_FILE), '{"n":1,"type":"run_start","runId":"en_died"}\n')
  fs.writeFileSync(path.join(runsDir(r.data), 'en_died.json'), JSON.stringify({ runId: 'en_died', runDir: died, repo: r.dir }))
  const before = fs.readdirSync(runsDir(r.data)).sort()
  for (const [run, code, words] of [[id, 1, /is over\. Nothing was changed/], ['en_died', 1, /is not running.*Nothing was changed.*engine -- clear en_died/s], ['en_none', 2, /no run en_none is registered/], ['../x', 2, /is not a run id/]] as const) {
    const got = await typed(r, run)
    assert.equal(got.code, code, got.out)
    assert.match(got.out, words)
  }
  assert.deepEqual(fs.readdirSync(runsDir(r.data)).sort(), before)
  const none = await typed(r, '--now')
  assert.equal(none.code, 2)
  assert.match(none.out, /usage: npm run engine -- stop <run id>/)
})

test('a run that ends by itself as it is asked is said to be over, and leaves no request behind', async () => {
  const r = repo()
  const seat = setup(r, () => ({ output: 'done', afterMs: 300 }))
  const running = brief(r)
  const { id } = await outNow(seat)
  const heard: string[] = []
  // It is asked, and by the next look it has ended: the request lies there and nobody takes it.
  const code = await stopRun(id, r.data, { owner: async () => 'running', say: (l) => heard.push(l), sleep: async () => {
    await running
    fs.writeFileSync(stopFile(r.data, id), '')
  } })
  assert.equal(code, 1)
  assert.match(heard.join('\n'), /is over/)
  assert.ok(!fs.existsSync(stopFile(r.data, id)))
  // The same when the run took it away itself as it ended: it is not said to have been ended by this.
  const again = setup(r, () => ({ output: 'done', afterMs: 300 }))
  const second = brief(r)
  const { id: other } = await outNow(again)
  assert.equal(await stopRun(other, r.data, { owner: async () => 'running', say: (l) => heard.push(l), sleep: async () => { await second } }), 1)
  assert.ok(!fs.existsSync(stopFile(r.data, other)))
  // A request that nobody waits on any more is the run's own to take away as it ends.
  const third = setup(r, () => ({ output: 'done', afterMs: 300 }))
  const last = brief(r)
  const { id: alone } = await outNow(third)
  fs.writeFileSync(stopFile(r.data, alone), '')
  assert.equal(await last, 0)
  assert.ok(!fs.existsSync(stopFile(r.data, alone)))
  // One that is over is asked nothing, also while its process has not quite gone.
  assert.equal(await stopRun(alone, r.data, { owner: async () => 'running', say: () => {}, sleep: async () => assert.fail('it was asked') }), 1)
})

test('a run that does not take the request in time is said to be still running, and the request stays', async () => {
  const r = repo()
  const seat = setup(r, () => ({ never: true }))
  const running = brief(r)
  const { id } = await outNow(seat)
  const heard: string[] = []
  // No time passes for the run between the looks, so it takes nothing.
  assert.equal(await stopRun(id, r.data, { owner: async () => 'running', say: (l) => heard.push(l), sleep: async () => {} }), 5)
  assert.match(heard.join('\n'), /has not taken the request yet.*It stays/s)
  assert.ok(fs.existsSync(stopFile(r.data, id)))
  // Asked once more, it is the same request; and the run takes it at its next look.
  assert.equal(await stopRun(id, r.data, { owner: async () => 'running', say: () => {}, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) }), 0)
  assert.equal(await running, 1)
})
