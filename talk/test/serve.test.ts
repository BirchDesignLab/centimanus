// The process itself, as the server starts it: its lines, its hold on the folder, and its end. With the
// offline script, and with no way to any other program.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Line } from '../src/lines.ts'
import { closing, FIRST, folder, kindsIn } from './helpers.ts'
import { wait, within } from './wait.ts'

const ENTRY = path.join(import.meta.dirname, '..', 'src', 'main.ts')
type Said = { id?: number | null; ok?: boolean; code?: string; of?: number; line?: string; gone?: string; [k: string]: unknown }

function start(t: TestContext, data: string, set: Record<string, string> = { CENTIMANUS_TALK: 'offline', CENTIMANUS_TALK_PACE: '0' }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|CENTIMANUS_.*)$/i.test(k)))
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ENTRY, 'serve', '--data', data], { env: { ...env, PATH: '', ...set }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  const said: Said[] = []
  let raw = ''
  const waits = new Set<() => void>()
  p.stdout.setEncoding('utf8').on('data', (d: string) => {
    raw += d
    const rows = raw.split('\n')
    raw = rows.pop() ?? ''
    // A line that is not of the protocol is thrown here, and the test fails.
    for (const row of rows) said.push(JSON.parse(row) as Said)
    for (const w of [...waits]) w()
  })
  const gone = new Promise<number | null>((resolve) => p.on('exit', resolve))
  /** Its end, for a test to wait on. */
  const ends = (): Promise<number | null> => within('the end of the process', gone, () => said)
  const until = (is: (s: Said) => boolean, what = `something said of which this is so: ${is}`): Promise<Said> => wait(what, () => said.find(is), { waits, heard: () => said })
  let ids = 0
  const tell = (text: string): void => void p.stdin.write(`${text}\n`)
  const ask = (asked: object): Promise<Said> => {
    const id = ++ids
    tell(JSON.stringify({ id, ...asked }))
    return until((s) => s.id === id, `an answer to ${JSON.stringify(asked)}`)
  }
  closing(t, async () => {
    p.kill()
    await gone
  })
  return { p, said, until, ask, tell, ends, linesOf: (of: number) => said.flatMap((s) => (s.of === of && s.line ? [JSON.parse(s.line) as Line] : [])) }
}

const subject = { provider: 'offline', subject: 's', label: 'l' }

test('it answers in lines, tells a conversation as it is written, and ends when its input closes', async (t) => {
  const data = folder(t)
  const s = start(t, data)
  const { providers, ...state } = await s.ask({ do: 'state' })
  assert.deepEqual(state, { id: 1, ok: true, first: 'offline', provider: 'offline', ready: true })
  assert.deepEqual((providers as { id: string }[]).map((p) => p.id), ['offline'])
  const { conversation } = await s.ask({ do: 'start', project: 'demo', ...subject })
  const where = { project: 'demo', conversation }
  assert.equal((await s.ask({ do: 'follow', ...where, after: 0 })).ok, true)
  await s.ask({ do: 'direct', hold: 3 })
  await s.ask({ do: 'send', ...where, message: 'm', base: 0, text: FIRST, ...subject })
  await s.until((x) => x.of === 3 && !!x.line?.includes('"seq":2'))
  assert.deepEqual(kindsIn(s.linesOf(3)), ['conversation', 'message', 'open', 'say', 'propose'])
  assert.equal((await s.ask({ do: 'unfollow', of: 3 })).ok, true)
  await s.ask({ do: 'direct', go: true, hold: 5 })
  s.tell('{nope')
  assert.equal((await s.until((x) => x.id === null)).code, 'bad request')
  assert.equal(s.linesOf(3).length, 5, 'nothing more is told')
  s.p.stdin.end()
  assert.equal(await s.ends(), 0)
  const kept = fs.readFileSync(path.join(data, 'talk', String(conversation), 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Line)
  const end = kept.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'shut down')
})

test('killed in the middle of an answer: the next process says it was broken off', async (t) => {
  const data = folder(t)
  const s = start(t, data)
  const { conversation } = await s.ask({ do: 'start', project: 'demo', ...subject })
  const where = { project: 'demo', conversation }
  await s.ask({ do: 'follow', ...where })
  await s.ask({ do: 'direct', hold: 3 })
  await s.ask({ do: 'send', ...where, message: 'm', base: 0, text: FIRST, ...subject })
  await s.until((x) => !!x.line?.includes('"seq":2'))
  s.p.kill()
  await s.ends()
  const next = start(t, data)
  const kept = (await next.ask({ do: 'kept', ...where })) as { lines?: Line[] }
  const end = kept.lines?.at(-1)
  assert.ok(end?.kind === 'ended' && end.how === 'broken off' && end.problem === 'restarted')
  assert.equal((await next.ask({ do: 'retry', provider: 'offline', ...where, turn: 't1', attempt: 1 })).ok, true)
})

test('a second process on the same folder is refused, and has it once the first has gone', async (t) => {
  const data = folder(t)
  const one = start(t, data)
  assert.equal((await one.ask({ do: 'state' })).ok, true)
  const two = start(t, data)
  const no = await two.ask({ do: 'state' })
  assert.deepEqual([no.ok, no.code], [false, 'nobody'])
  one.p.stdin.end()
  await one.ends()
  assert.equal((await two.ask({ do: 'state' })).ok, true)
})

test('with Codex named and no second yes, it says why, keeps nothing and starts nothing', async (t) => {
  const data = folder(t)
  const s = start(t, data, { CENTIMANUS_TALK: 'codex' })
  const state = await s.ask({ do: 'state' })
  assert.deepEqual([state.provider, state.ready], ['codex', false])
  assert.match(String(state.why), /not let through/)
  const { scope } = (state.providers as { scope: string }[])[0]!, begin = { do: 'start', project: 'demo', ...subject, provider: 'codex' }
  assert.equal((await s.ask({ ...begin, scope })).code, 'nobody')
  assert.equal((await s.ask(begin)).code, 'other provider', 'who is live comes from the settings')
  assert.deepEqual(fs.readdirSync(path.join(data, 'talk')).filter((n) => !n.startsWith('serve.hold')), [])
})

type Looked = Said & { ready?: boolean; provider?: string; items?: { what: string; is: string; words: string }[] }
const states = (l: Looked): string => (l.items ?? []).map((i) => i.is).join(', ')

test('a look makes no file, holds nothing up, and leaves the folder to whoever has it', async (t) => {
  const data = folder(t)
  const s = start(t, data, { CENTIMANUS_TALK: 'codex' })
  const look = await s.ask({ do: 'look' }) as Looked
  assert.deepEqual([look.ok, look.provider, look.ready, states(look)], [true, 'codex', false, 'missing, missing, not known, not known, not known, not known'])
  assert.deepEqual(fs.readdirSync(data), [])
  // Another process has the folder by now, so nobody answers in this one.
  const other = start(t, data)
  assert.equal((await other.ask({ do: 'state' })).ok, true)
  const no = await s.ask({ do: 'look' })
  assert.deepEqual([no.ok, no.code], [false, 'nobody'])
  assert.deepEqual([(await other.ask({ do: 'look' }) as Looked).ready, (await other.ask({ do: 'look' }) as Looked).items?.length], [true, 1])
})

test('a program of that name on PATH is asked for its version and nothing else, and others are answered meanwhile', async (t) => {
  const data = folder(t), bin = folder(t), home = folder(t)
  // Node under another name: it says a version, and it is not one of Codex.
  fs.copyFileSync(process.execPath, path.join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex'))
  const s = start(t, data, { CENTIMANUS_TALK: 'codex', PATH: bin, CODEX_HOME: home })
  s.tell(JSON.stringify({ id: 'look', do: 'look' }))
  assert.equal((await s.ask({ do: 'state' })).ready, false)
  assert.ok(!s.said.some((x) => String(x.id) === 'look'), 'the look is still going')
  const look = await s.until((x) => String(x.id) === 'look') as Looked
  assert.deepEqual([look.ready, states(look)], [false, 'missing, ready, not known, not known, not known, not known'], JSON.stringify(look))
  assert.match(look.items?.[2]?.words ?? '', /is not a version of Codex/)
  assert.ok(!JSON.stringify(look).includes(path.basename(bin)))
  assert.deepEqual(fs.readdirSync(path.join(data, 'talk')).filter((n) => !n.startsWith('serve.hold')), [])
  assert.deepEqual([fs.readdirSync(data), fs.readdirSync(home)], [['talk'], []])
  // Its input closes in the middle of another, and it goes.
  s.tell(JSON.stringify({ id: 'more', do: 'look' }))
  s.p.stdin.end()
  assert.equal(await s.ends(), 0)
})
