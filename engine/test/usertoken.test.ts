// The token set for the user (#108): which Claude call is given it, and that it is nowhere else. The
// real one is never read here: a stand-in answers in place of reg.exe, and Node in place of the CLIs.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import { briefCommand, continueCommand, roomCommand, runCommand, seams } from '../src/main.ts'
import { runProcess } from '../src/seats/proc.ts'
import type { ProcOptions, ProcResult } from '../src/seats/proc.ts'
import type { SignInOptions } from '../src/seats/room.ts'
import { fixture, limits, repo, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

const TOKEN = 'never-show-this-7f3a'
const NAME = 'CLAUDE_CODE_OAUTH_TOKEN'
const REG = `\r\nHKEY_CURRENT_USER\\Environment\r\n    ${NAME}    REG_SZ    ${TOKEN}\r\n\r\n`

type Child = { bin: string; args: string[]; env: NodeJS.ProcessEnv }
type World = { r: Repo; children: Child[]; out: string[]; reads: () => number; of: (bin: string, first: string) => Child[] }

// A Claude seat that prints its whole environment on both outputs, in two pieces, and then answers or
// exits 1: the worst a seat could do with what it is given.
const SEAT = `
const env = JSON.stringify(process.env), cut = env.indexOf('never-show') + 7
const event = (e) => JSON.stringify(e) + '\\n'
process.stderr.write(env.slice(0, cut))
process.stdout.write(event({ type: 'system' }) + '{"type":"user","text":' + env.slice(0, cut))
setTimeout(() => {
  process.stderr.write(env.slice(cut))
  process.stdout.write(env.slice(cut) + '}\\n')
  if (process.argv[1] === 'fails') process.exitCode = 1
  else process.stdout.write(event({ type: 'result', is_error: false, result: 'my token is ' + process.env.${NAME} }))
}, 50)`

// `value`: what the stand-in for reg.exe comes to when the value itself is asked for, the nth time.
// `auth`: what Claude's status check comes to, the nth time.
function world(o: { codexRefuses?: boolean; auth?: (nth: number) => Partial<ProcResult>; value?: (nth: number) => { status: number | null; stdout?: unknown } } = {}): World {
  const r = repo()
  const children: Child[] = []
  const out: string[] = []
  let reads = 0
  const proc = async (bin: string, args: string[], p: ProcOptions): Promise<ProcResult> => {
    children.push({ bin, args, env: { ...p.env } })
    const said = (code: number, stdout: string, stderr = ''): ProcResult => ({ started: true, timedOut: false, ms: 1, code, stdout, stderr })
    if (args[0] === 'auth') return { ...said(1, '{"loggedIn":false}'), ...o.auth?.(children.filter((c) => c.args[0] === 'auth').length) }
    if (args[0] === 'login') return said(0, '', 'Logged in using ChatGPT\n')
    if (bin === '/bin/codex') {
      if (o.codexRefuses) return said(1, `${JSON.stringify({ type: 'turn.failed', error: { message: "You've hit your usage limit." } })}\n`)
      fs.writeFileSync(args[args.indexOf('-o') + 1] as string, 'ok')
      return said(0, '')
    }
    return runProcess(process.execPath, ['-e', SEAT, /say fails/.test(p.input) ? 'fails' : 'works'], p)
  }
  const machine: SignInOptions = {
    platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, proc,
    query: (_bin, _args, options) => {
      if (options.stdio === 'ignore') return { status: 0 }
      reads++
      return o.value ? o.value(reads) : { status: 0, stdout: REG }
    },
  }
  process.env.CENTIMANUS_DATA = r.data
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  Object.assign(seams, { proc, signIn: machine, cli: (seat: string) => `/bin/${seat}`, codexLimits: () => limits(Date.now(), 10, 10), codexLive: async () => null, say: (l: string) => out.push(l), err: (l: string) => out.push(l) })
  return { r, children, out, reads: () => reads, of: (bin, first) => children.filter((c) => c.bin === bin && c.args[0] === first) }
}

// Starts labels.js on real seats over the stand-in processes.
function start(w: World, labels: string[], seatMap: unknown): Promise<number> {
  const at = tmp('engine-launch-')
  const file = (name: string, body: unknown): string => {
    fs.writeFileSync(path.join(at, name), JSON.stringify(body))
    return path.join(at, name)
  }
  return runCommand([fixture('labels.js'), '--args', file('args.json', { repoDir: w.r.dir, labels }), '--seats', file('seats.json', seatMap), '--cap', '9'])
}
const runIdOf = (w: World): string => w.out.map((l) => /^run (en_\w+)$/.exec(l)?.[1]).findLast(Boolean) as string

const journalOf = (w: World): Line[] => readJournal(fs.readFileSync(path.join(w.r.dir, 'sandbox', 'engine', runIdOf(w), 'journal.jsonl'), 'utf8'))
const count = (lines: Line[], type: string): number => lines.filter((l) => l.type === type).length
const lost = (how: string): string => `the Claude token set for your user ${how}, so the call was not started. Set it again (claude setup-token makes one) or run claude auth login, then go again`

// Every file under a folder that holds the value, git's own included.
function holding(dir: string): string[] {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
  assert.ok(files.length > 5, `${dir} was looked through`)
  return files.filter((f) => fs.readFileSync(f).includes(TOKEN))
}
function nowhere(w: World): void {
  assert.deepEqual(holding(w.r.dir), [], 'the checkout, with the run folder')
  assert.deepEqual(holding(w.r.data), [], 'the data folder')
  assert.ok(!w.out.join('\n').includes(TOKEN), 'what was said')
  assert.ok(!JSON.stringify(process.env).includes(TOKEN), "the engine's own environment")
  assert.ok(!JSON.stringify(w.children.map((c) => [c.bin, c.args])).includes(TOKEN), 'the arguments of a child')
}

beforeEach(() => {
  delete process.env[NAME]
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

test("the user's token is in the environment of each Claude call and nowhere else: preflight, the ping, a call that works, one that fails, a Codex call, and a run that goes on", async () => {
  const w = world()
  const posted: string[] = []
  const inbox = http.createServer((q, s) => {
    let body = ''
    q.on('data', (d) => (body += d)).on('end', () => {
      posted.push(`${q.url} ${JSON.stringify(q.headers)} ${body}`)
      s.end()
    })
  })
  await new Promise<void>((done) => inbox.listen(0, '127.0.0.1', done))
  process.env.CENTIMANUS_PORT = String((inbox.address() as AddressInfo).port)
  fs.writeFileSync(path.join(w.r.data, 'token'), 'a-token-of-the-inbox-itself')
  try {
    assert.equal(await start(w, ['works', 'fails', 'other'], { rules: { other: { seat: 'codex', model: 'm', effort: 'low' } } }), 0, w.out.join('\n'))
    assert.match(w.out.join('\n'), /a Haiku ping/)
    // The ping, `works`, `fails` and the call with no label.
    const calls = w.of('/bin/claude', '-p')
    assert.deepEqual(calls.map((c) => c.env[NAME]), [TOKEN, TOKEN, TOKEN, TOKEN])
    assert.equal(w.reads(), 5, 'read once by the check and once for each call, and kept for none')
    assert.deepEqual([w.of('/bin/claude', 'auth').length, w.of('/bin/codex', 'login').length, w.of('/bin/codex', 'exec').length], [1, 1, 1])
    for (const c of w.children.filter((x) => !calls.includes(x))) assert.ok(!JSON.stringify(c.env).includes(TOKEN) && !(NAME in c.env), `${c.bin} ${c.args[0]}`)

    const first = runIdOf(w)
    assert.equal(await continueCommand([first]), 0, w.out.join('\n'))
    assert.notEqual(runIdOf(w), first)
    assert.equal(w.of('/bin/claude', '-p').at(-1)?.env[NAME], TOKEN, 'the call that failed is made again, signed in the same way')
    assert.equal(w.of('/bin/claude', 'auth').length, 2, 'the run that goes on asks for itself')

    await roomCommand(['--refresh'])
    await roomCommand(['--json', '--refresh'])
    assert.equal(w.of('/bin/claude', '-p').at(-1)?.env[NAME], TOKEN)
    nowhere(w)
    assert.ok(posted.length > 0, 'the inbox was posted to')
    assert.ok(!posted.join('\n').includes(TOKEN), 'what was posted')
    // What was printed is still there, with the value taken out: the fake seat did print it.
    const kept = fs.readdirSync(w.r.dir, { recursive: true, encoding: 'utf8' }).filter((f) => /(events\.jsonl|stderr\.txt)$/.test(f)).map((f) => fs.readFileSync(path.join(w.r.dir, f), 'utf8'))
    assert.ok(kept.filter((t) => t.includes(`"${NAME}":"[hidden]"`)).length >= 6, 'both outputs of each call')
  } finally {
    delete process.env.CENTIMANUS_PORT
    await new Promise((done) => inbox.close(done))
  }
})

test('a token that is gone, empty or cannot be understood by the time of the call: no Claude call is started, and what is said is a fixed sentence', async () => {
  const cases: Array<[string, () => { status: number | null; stdout?: unknown }]> = [
    ['is gone', () => ({ status: 1, stdout: TOKEN })],
    ['is empty', () => ({ status: 0, stdout: REG.replace(TOKEN, '') })],
    ['could not be read', () => ({ status: 0, stdout: `something else ${TOKEN}` })],
    ['could not be read', () => { throw new Error(TOKEN) }],
  ]
  for (const [how, value] of cases) {
    // Good when the launch is checked, and lost right after.
    const w = world({ value: (nth) => (nth === 1 ? { status: 0, stdout: REG } : value()) })
    assert.equal(await start(w, [], {}), 1)
    assert.equal(w.of('/bin/claude', '-p').length, 0, how)
    // The check, the ping and the one call, which is not tried a second time.
    assert.equal(w.reads(), 3, how)
    const said = lost(how)
    assert.ok(w.out.some((l) => l.includes(`failed (${said})`)), 'the ping says it')
    const lines = journalOf(w)
    assert.equal(lines.find((l) => l.type === 'agent_end')?.error, said, 'and so does the call')
    assert.deepEqual([lines.at(-1)?.how, lines.at(-1)?.reason], ['interrupted', said], 'and so does the run')
    assert.ok(!lines.some((l) => l.type === 'agent_start'))
    nowhere(w)
  }
})

test("a brief on Claude is given the user's token for its one call, and it is nowhere else", async () => {
  const w = world()
  seams.io = { readFile: () => '# Look around\n\nSay what is there.\n', readStdin: () => '' }
  assert.equal(await briefCommand(['b.md', '--on', 'claude', '--repo', w.r.dir, '--cap', '2']), 0, w.out.join('\n'))
  assert.deepEqual(w.of('/bin/claude', '-p').map((c) => c.env[NAME]), [TOKEN, TOKEN], 'the ping and the brief')
  assert.deepEqual([count(journalOf(w), 'agent_reserved'), w.reads()], [1, 3])
  nowhere(w)
})

test('a token lost in the middle of a run ends the run at that call: no second try, no later call on either vendor, and continue goes on from there', async () => {
  let there = true
  const w = world({ value: () => (there ? { status: 0, stdout: REG } : { status: 1 }) })
  const { proc } = seams
  seams.proc = async (bin, args, p) => {
    const ran = await (proc as typeof runProcess)(bin, args, p)
    if (/say first/.test(p.input)) there = false
    return ran
  }
  assert.equal(await start(w, ['first', 'second', 'third'], { rules: { third: { seat: 'codex', model: 'm', effort: 'low' } } }), 1)
  const lines = journalOf(w)
  assert.deepEqual(lines.filter((l) => l.type === 'agent_reserved').map((l) => [l.label, l.attempt]), [['first', 1], ['second', 1]])
  assert.deepEqual([w.of('/bin/claude', '-p').length, w.of('/bin/codex', 'exec').length], [2, 0], 'the ping and the first call')
  assert.deepEqual([lines.at(-1)?.how, lines.at(-1)?.reason], ['interrupted', lost('is gone')])
  assert.ok(w.out.includes(`the engine ended the run: ${lost('is gone')}`))

  there = true
  assert.equal(await continueCommand([runIdOf(w)]), 0, w.out.join('\n'))
  const next = journalOf(w)
  assert.deepEqual([count(next, 'agent_replayed'), count(next, 'agent_reserved'), next.at(-1)?.how], [1, 3, 'returned'])
  assert.ok(w.out.includes("cap: 7 paid attempt(s), what is left of that run's 9"))
  nowhere(w)
})

test("a Claude seat that comes to a run by Codex's fallback is signed in by the same check, made once", async () => {
  const w = world({ codexRefuses: true })
  assert.equal(await start(w, ['a', 'b'], { default: { seat: 'codex', model: 'm', effort: 'low' }, codex: { fallback: { seat: 'claude', model: 'haiku' } } }), 0, w.out.join('\n'))
  assert.equal(w.of('/bin/codex', 'exec').length, 1)
  assert.deepEqual(w.of('/bin/claude', '-p').map((c) => c.env[NAME]), [TOKEN, TOKEN, TOKEN])
  assert.equal(w.of('/bin/claude', 'auth').length, 1)
  assert.ok(!(NAME in (w.of('/bin/codex', 'exec')[0] as Child).env))
  nowhere(w)
})

test("on Codex's fallback only an answer that Claude is signed in is kept: on any other no call is started, it says what the check said, and the next asks again", async () => {
  const toClaude = { default: { seat: 'codex', model: 'm', effort: 'low' }, codex: { fallback: { seat: 'claude', model: 'haiku' } } }
  const ends = (w: World): unknown[] => journalOf(w).filter((l) => l.type === 'agent_end').map((l) => l.error ?? null)
  // One that timed out, and then a sign-out with the user's token there: the next call is signed in.
  const w = world({ codexRefuses: true, auth: (nth) => (nth === 1 ? { timedOut: true } : {}) })
  assert.equal(await start(w, ['a', 'b'], toClaude), 0, w.out.join('\n'))
  assert.deepEqual(ends(w).slice(1), ['Claude sign-in check timed out, so the call was not started. Run claude auth login', null, null])
  assert.deepEqual(w.of('/bin/claude', '-p').map((c) => c.env[NAME]), [TOKEN, TOKEN], 'no call went out unsigned')
  assert.equal(w.of('/bin/claude', 'auth').length, 2, 'asked again once, and then kept')
  nowhere(w)

  // Signed out, with a token that no call could use: every call asks, and none is started.
  const out = world({ codexRefuses: true, value: () => ({ status: 0, stdout: REG.replace(TOKEN, '') }) })
  assert.equal(await start(out, ['a'], toClaude), 0, out.out.join('\n'))
  assert.equal(out.of('/bin/claude', '-p').length, 0)
  assert.deepEqual([...new Set(ends(out).slice(1))], ['Claude is signed out, so the call was not started. Run claude auth login'])
  assert.equal(out.of('/bin/claude', 'auth').length, ends(out).length - 1)

  // The ping that `room --refresh` asks for by name is made all the same, with what this process has.
  await roomCommand(['--refresh'])
  assert.deepEqual(out.of('/bin/claude', '-p').map((c) => c.env[NAME]), [undefined])
})
