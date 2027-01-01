// A launch looked at before it starts (`--show`), and started as that very launch and no other
// (`--expect`, `--run-id-file`). The seats are the real ones over a stand-in for their processes, so
// what a look starts is counted; the inbox is a server of the test's own.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { briefSeatMap, parseBrief } from '../src/brief.ts'
import { keepClaudeLimits } from '../src/budget.ts'
import { release, take } from '../src/checkout.ts'
import type { Holding } from '../src/checkout.ts'
import { describeSeats } from '../src/launch.ts'
import { briefCommand, continueCommand, runCommand, seams } from '../src/main.ts'
import type { Look } from '../src/show.ts'
import { noteOf } from '../src/outgoing.ts'
import { limitsFile, readLimits } from '../src/seats/room.ts'
import { fixture, limits, sh, tmp } from './helpers.ts'
import { lane } from './review-shape.ts'
import { TEXT, flags, lookAt, world } from './show-world.ts'

const MIN = 60_000

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
  delete process.env.CENTIMANUS_PORT
})

// Every file and folder under some folders, with what is in each.
const everything = (...dirs: string[]): string[] => dirs.flatMap((dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => {
  const at = path.join(e.parentPath, e.name)
  return e.isFile() ? `${at} ${createHash('sha256').update(fs.readFileSync(at)).digest('hex')}` : at
})).sort()

test('a look says what the launch would be, for either vendor, and starts no seat, makes no ping, posts nothing and writes nothing', async () => {
  let posts = 0
  const inbox = http.createServer((q, s) => {
    posts += 1
    q.resume()
    s.end()
  })
  await new Promise<void>((done) => inbox.listen(0, '127.0.0.1', done))
  try {
    for (const [vendor, check] of [['claude', ['/bin/claude', 'auth', 'status']], ['codex', ['/bin/codex', 'login', 'status']]] as const) {
      const w = world({}, lane())
      process.env.CENTIMANUS_PORT = String((inbox.address() as AddressInfo).port)
      fs.writeFileSync(path.join(w.r.data, 'token'), 'a-token-of-the-inbox-itself')
      // An index that a plain `git status` would write anew: a file's time moved, its words the same.
      fs.utimesSync(path.join(w.r.dir, 'README.md'), new Date(), new Date(Date.now() - 5000))
      const before = everything(w.r.dir, w.r.data)
      const argv = [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', vendor, '--then', 'pr', '--wait']
      const look = await lookAt(w, briefCommand, argv)
      assert.deepEqual(w.children, [[...check]], 'the sign-in check is all it starts')
      assert.deepEqual(everything(w.r.dir, w.r.data), before, 'nothing is written, in the checkout, its git folder or the data folder')
      const b = parseBrief(argv, { readFile: () => TEXT, readStdin: () => '' })
      const { digest, notChecked, ...rest } = look
      assert.match(digest, vendor === 'claude' ? /^[0-9a-f]{64}\.[0-9a-f]{48}\.ping$/ : /^[0-9a-f]{64}\.[0-9a-f]{48}$/)
      const expected: Omit<Look, 'digest' | 'notChecked'> = {
        title: 'Fix the parser', name: 'Fix the parser', repo: w.r.dir, branch: 'lane', head: w.r.head, cap: 3, follows: null, then: 'pr', wait: true,
        seats: describeSeats(briefSeatMap(b), { cap: 3, lean: true, from: 'brief', readOnly: false, web: false, limits: readLimits(limitsFile(w.r.data)) }),
        problems: [], notes: [noteOf(w.r.data, w.r.dir)], room: [{ vendor, ok: true, why: null, until: null }],
      }
      assert.deepEqual(rest, expected)
      assert.match(look.seats.join('\n'), vendor === 'claude' ? /claude sonnet\/high, permission mode auto/ : /codex gpt-\S+\/high, sandbox workspace-write/)
      if (vendor === 'claude') assert.match(notChecked.join('\n'), /Nothing is known of Claude's windows: the start first makes one small paid Haiku call.*not counted in the cap/)
      else assert.deepEqual(notChecked, [])
      assert.equal((await lookAt(w, briefCommand, argv)).digest, digest, 'a second look at the same launch gives the same digest')
    }
    assert.equal(posts, 0)
  } finally {
    await new Promise((done) => inbox.close(done))
  }
})

test("Claude's figures: fresh ones are looked at and nothing is left to the start; old ones are said with their age", async () => {
  const w = world()
  keepClaudeLimits(w.r.data, limits(Date.now(), 10, 10, 5 * MIN))
  assert.deepEqual((await lookAt(w, briefCommand, flags(w))).notChecked, [])
  const old = world()
  keepClaudeLimits(old.r.data, limits(Date.now(), 10, 10, 100 * MIN))
  assert.match((await lookAt(old, briefCommand, flags(old))).notChecked.join('\n'), /^Claude's figures are 100 min old: the start first makes one small paid Haiku call/)
  // Told never to ping, the start makes none.
  fs.writeFileSync(limitsFile(old.r.data), JSON.stringify({ claude: { pingAfterMin: 0 } }))
  assert.deepEqual((await lookAt(old, briefCommand, flags(old))).notChecked, [])
})

test('figures that will be too old within the ten minutes a look is good for: the start may make the ping, and the look says so', async () => {
  const said = async (age: number): Promise<string> => {
    const w = world()
    keepClaudeLimits(w.r.data, limits(Date.now(), 10, 10, age))
    return (await lookAt(w, briefCommand, flags(w))).notChecked.join('\n')
  }
  assert.equal(await said(49 * MIN), '')
  assert.match(await said(55 * MIN), /^Claude's figures are 55 min old: the start may make one small paid Haiku call.*not counted in the cap/)
  assert.match(await said(61 * MIN), /^Claude's figures are 61 min old: the start first makes one small paid Haiku call/)
})

test('what would refuse the launch is said, all of it: a dirty tree, a checkout somebody holds, a vendor signed out, a window that is full', async () => {
  const w = world({ signedOut: true })
  keepClaudeLimits(w.r.data, limits(Date.now(), 99, 10))
  fs.writeFileSync(path.join(w.r.dir, 'stray.txt'), 'x\n')
  const now = new Date().toISOString()
  const held = await take(w.r.data, { runId: 'en_other', repo: w.r.dir, runDir: path.join(w.r.dir, 'sandbox', 'x'), pid: process.pid, startedAt: now, touchedAt: now })
  assert.ok(!('refused' in held))
  try {
    const { problems } = await lookAt(w, briefCommand, flags(w))
    for (const re of [/the checkout is owned by run en_other, which is running/, /the tree is not clean: 1 path/, /Claude.*signed out/, /Claude's five-hour window is at 99 percent, over 90/]) assert.equal(problems.filter((p) => re.test(p)).length, 1, `${re}: ${problems.join('\n')}`)
  } finally {
    await release(held as Holding)
  }
  const c = world({ codex: () => limits(Date.now(), 99, 10) })
  const on = [c.brief, '--repo', c.r.dir, '--cap', '3', '--on', 'codex']
  assert.match((await lookAt(c, briefCommand, on)).problems.join('\n'), /Codex's five-hour window is at 99 percent/)
  // With --wait it would start, and with a fallback it would go to Claude: neither is a problem, both are said.
  const waits = await lookAt(c, briefCommand, [...on, '--wait'])
  assert.deepEqual([waits.problems, waits.wait], [[], true])
  assert.match(waits.notes.join('\n'), /--wait, so the run starts and its first Codex call waits/)
  const falls = await lookAt(c, briefCommand, [...on, '--fallback'])
  assert.deepEqual(falls.problems, [])
  assert.match(falls.notes.join('\n'), /Codex has no room.*its seats go to the fallback for the whole run/)
})

test('whether each vendor with a seat has room now is a field of the look, with when its window resets, and the same with --wait', async () => {
  const at = Date.now()
  const full = () => limits(at, 99, 10)
  const until = full().windows.find((w) => w.windowMinutes <= 24 * 60)?.resetsAt as number
  const c = world({ codex: full })
  const on = [c.brief, '--repo', c.r.dir, '--cap', '3', '--on', 'codex']
  const none = { vendor: 'codex', ok: false, why: "Codex's five-hour window is at 99 percent, over 90", until }
  assert.deepEqual((await lookAt(c, briefCommand, on)).room, [none])
  assert.deepEqual((await lookAt(c, briefCommand, [...on, '--wait'])).room, [none])
  // With a fallback Codex has no seat in this start, and Claude has.
  assert.deepEqual((await lookAt(c, briefCommand, [...on, '--fallback'])).room, [{ vendor: 'claude', ok: true, why: null, until: null }])
  keepClaudeLimits(c.r.data, full())
  assert.deepEqual((await lookAt(c, briefCommand, [...flags(c), '--wait'])).room, [{ ...none, vendor: 'claude', why: "Claude's five-hour window is at 99 percent, over 90" }])
  // What the machine's own settings allow is what holds.
  fs.writeFileSync(limitsFile(c.r.data), JSON.stringify({ codex: { fiveHourMax: 100, reserve: 1 } }))
  assert.deepEqual((await lookAt(c, briefCommand, on)).room, [{ vendor: 'codex', ok: true, why: null, until: null }])
  assert.deepEqual((await lookAt(world({ codex: () => null }), briefCommand, on)).room, [{ vendor: 'codex', ok: false, why: 'Codex has written no figures for its limits on this machine', until: null }])
})

test('a vendor under its limit has no room in the look where less is left than one call is allowed: a start would go, and its first call would wait', async () => {
  const at = Date.now()
  const on = (c: ReturnType<typeof world>) => [c.brief, '--repo', c.r.dir, '--cap', '3', '--on', 'codex']
  const tight = world({ codex: () => limits(at, 81, 10) })
  const seen = await lookAt(tight, briefCommand, on(tight))
  assert.deepEqual([seen.problems, seen.room.map((v) => [v.vendor, v.ok, v.why])], [[], [['codex', false, "Codex's five-hour window is at 81 percent, and a call is allowed 20 points"]]])
  assert.ok((seen.room[0]?.until as number) > at)
  // It opens later than a run waits: with a fallback its first call goes there.
  const week = world({ codex: () => limits(at, 10, 85) })
  fs.writeFileSync(limitsFile(week.r.data), JSON.stringify({ codex: { weeklyReserve: 20 } }))
  assert.deepEqual((await lookAt(week, briefCommand, on(week))).room.map((v) => [v.vendor, v.ok]), [['codex', false]])
  assert.deepEqual((await lookAt(week, briefCommand, [...on(week), '--fallback'])).room.map((v) => [v.vendor, v.ok]), [['codex', true]])
})

test('a checkout that does not ignore its run folders is no problem, since the start adds the rule: the look only says so', async () => {
  const w = world()
  fs.rmSync(path.join(w.r.dir, 'sandbox'), { recursive: true })
  fs.writeFileSync(path.join(w.r.dir, '.gitignore'), '')
  sh(w.r.dir, 'commit', '-q', '-am', 'nothing is ignored')
  const before = everything(w.r.dir)
  const look = await lookAt(w, briefCommand, flags(w))
  assert.deepEqual(look.problems, [])
  assert.match(look.notes.join('\n'), /the start adds the run folder to git's info\/exclude/)
  assert.deepEqual(everything(w.r.dir), before)
})

test('a run folder named with --run-dir that holds a run, or lies outside the checkout, is a problem', async () => {
  const w = world()
  const dir = path.join(w.r.dir, 'sandbox', 'mine')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'journal.jsonl'), '{"n":1,"type":"run_start","runId":"en_x"}\n')
  assert.match((await lookAt(w, briefCommand, flags(w, '--run-dir', dir))).problems.join('\n'), /the run folder already holds a run/)
  assert.match((await lookAt(w, briefCommand, flags(w, '--run-dir', path.join(w.r.data, 'x')))).problems.join('\n'), /outside the worked repo/)
})

test('a launch that cannot be made out is an error, and no object is printed', async () => {
  const w = world()
  await assert.rejects(briefCommand([w.brief, '--repo', w.r.dir, '--on', 'claude', '--show']), /--cap is needed/)
  await assert.rejects(continueCommand(['en_none', '--show']), /no run en_none is registered/)
  for (const more of [['--expect', '0'.repeat(64)], ['--run-id-file', 'x']]) await assert.rejects(briefCommand(flags(w, '--show', ...more)), /--show starts nothing/)
  await assert.rejects(briefCommand(flags(w, '--expect', 'abc')), /--expect takes the digest that --show printed/)
  // Only the three commands have them.
  for (const f of [['--show'], ['--expect', '0'.repeat(64)], ['--run-id-file', 'x']]) await assert.rejects(runCommand([fixture('labels.js'), '--cap', '1', ...f]), /unknown option/)
  assert.deepEqual([w.out, w.children], [[], []])
})

test("a value that is spelled like one of these options is that option's value", async () => {
  const w = world()
  assert.equal((await lookAt(w, briefCommand, flags(w, '--name', '--show'))).title, '--show')
})

// Programs by the vendors' names that answer nothing and end: a started engine has no seams, and must
// find these before anything real.
function standIns(): string {
  const bin = tmp('engine-bin-')
  for (const name of ['claude', 'codex']) {
    if (process.platform === 'win32') fs.copyFileSync(path.join(process.env.SystemRoot as string, 'System32', 'where.exe'), path.join(bin, `${name}.exe`))
    else fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  }
  return bin
}

test('typed as a command, a look prints its object alone on standard output, and what is said on the way on standard error', () => {
  const w = world()
  fs.writeFileSync(limitsFile(w.r.data), JSON.stringify({ claude: { nonsense: 1 } }))
  const git = (process.env.PATH ?? '').split(path.delimiter).filter((d) => d && fs.existsSync(path.join(d, process.platform === 'win32' ? 'git.exe' : 'git')))
  const home = tmp('engine-home-')
  const env = {
    PATH: [standIns(), ...git].join(path.delimiter), SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, HOME: home, USERPROFILE: home,
    CLAUDE_CONFIG_DIR: tmp('engine-claudehome-'), CODEX_HOME: tmp('engine-codexhome-'), CENTIMANUS_DATA: w.r.data, CLAUDE_CODE_OAUTH_TOKEN: 'made-up-token-1',
  }
  const engine = path.join(import.meta.dirname, '..', 'src', 'main.ts')
  const got = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', engine, 'brief', ...flags(w), '--show'], { encoding: 'utf8', env, timeout: 50_000, windowsHide: true })
  assert.equal(got.status, 0, got.stderr)
  assert.notEqual(got.stdout, '', `standard output is empty: ${got.stderr}`)
  assert.equal((JSON.parse(got.stdout) as Look).title, 'Fix the parser')
  assert.match(got.stderr, /claude\.nonsense is not a limit/)
  assert.doesNotMatch(got.stderr, /"digest"/)
})
