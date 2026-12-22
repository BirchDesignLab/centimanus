// The command line, run in process with its own records file and data folder.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { run } from '../src/main.ts'
import type { Io } from '../src/main.ts'
import { claim } from '../src/wire.ts'
import { A, T0, world } from './helpers.ts'

type Ran = { code: number; out: string; err: string }

function desk() {
  const w = world()
  let now = T0
  // A terminal on both ends unless a test says otherwise.
  const raw = (argv: string[], env: Io['env'] = {}, input: PassThrough = new PassThrough(), tty: Io['tty'] = { input: true, output: true }): Ran & { io: Io } => {
    const ran = { code: 0, out: '', err: '' }
    const io: Io = { cwd: w.lab, home: w.home, now: () => now, env, pid: 100, input, tty, out: (t) => (ran.out += t), err: (t) => (ran.err += t) }
    // Only install and uninstall answer later, and no test here takes one past its terminal check.
    ran.code = run(argv, io) as number
    return Object.assign(ran, { io })
  }
  /** A command line on this test's own file and folder. Options go before the words. */
  const wire = (command: string, ...rest: string[]): Ran => {
    const { code, out, err } = raw([command, '--db', w.file, '--data', w.data, ...rest])
    return { code, out, err }
  }
  const later = (ms: number): void => void (now += ms)
  return { ...w, raw, wire, later }
}

test('a claim needs a length, is held against another, shows in claims and who, and is released', () => {
  const d = desk()
  const bare = d.wire('claim', 'gpu')
  assert.deepEqual([bare.code, bare.out], [2, ''])
  assert.match(bare.err, /^Refused: .*--for <minutes>/)

  const got = d.wire('claim', './web', '--for', '5', '--why', 'the redesign')
  assert.equal(got.code, 0, got.err)
  assert.match(got.out, /^You hold .*lab[\\/]web\. Release it when you are done\. It stays for 5 min even if you go\.\n$/)

  d.later(1000)
  const held = d.wire('claim', './web/a.ts', '--for=5', '--as', 'me')
  assert.equal(held.code, 3)
  assert.match(held.out, /^HELD: .*\nTheir reason: the redesign/s)
  assert.match(d.wire('claims').out, /^- .*web: human:you, since 1 s ago, held for another 5 min at least, for: the redesign\n$/)
  assert.match(d.wire('who', '--as', 'me').out, /- human:me \(you\): lab, seen 0 s ago/)

  const not = d.wire('release', './web', '--as', 'me')
  assert.equal(not.code, 2)
  assert.match(not.err, /only the developer can release it \(release --force\)/)
  const forced = d.wire('release', './web', '--as', 'me', '--force')
  assert.equal(forced.code, 0, forced.err)
  assert.match(forced.out, /on the developer's word: .*web \(human:you\)/)
  // The one whose claim went is told on its next command.
  assert.match(d.wire('hear').out, /developer released your claim on/)
  assert.equal(d.wire('claims').out, 'Nothing is claimed.\n')
  assert.equal(d.wire('release', 'gpu').code, 2)
  assert.equal(d.wire('release').code, 2)
  assert.equal(d.wire('claim', 'gpu', '--for', '1').code, 0)
  assert.match(d.wire('release', '--all').out, /^Released: gpu\./)
})

test('the developer talks to a hand, sees its ask and answers it', () => {
  const d = desk()
  const hand = d.call(A)
  claim(hand, { what: 'gpu' })
  const said = d.wire('say', 'claude:7a63', 'leave', 'the', 'port', 'alone')
  assert.deepEqual([said.code, said.out], [0, 'Said to claude:7a63. They hear it on their next wire call.\n'])
  assert.equal(d.wire('say', 'claude:dead', 'x').code, 2)

  const asked = d.wire('ask', 'ship', 'it?', '--as', 'me')
  assert.equal(asked.code, 0)
  const id = /ask (\d+)/.exec(asked.out)?.[1] as string
  assert.match(d.wire('asks').out, new RegExp(`^- ask ${id} from human:me, 0 s ago:\\n {4}ship it\\?\\n$`))
  assert.deepEqual((JSON.parse(d.wire('asks', '--json').out) as { id: number }[]).map((a) => a.id), [Number(id)])
  assert.match(d.wire('answer', id, 'yes', 'today').out, new RegExp(`^Answered ask ${id}\\.`))
  assert.equal(d.wire('answer', id, 'no').code, 2)
  assert.equal(d.wire('asks').out, 'No ask is open.\n')
  assert.match(d.wire('hear', '--as', 'me').out, /answer to your ask .*\n {4}yes today\n$/)

  // Words that start with a dash go after --.
  assert.equal(d.wire('say', '--', 'claude:7a63', '--force', 'was', 'used').code, 0)

  const log = d.wire('log')
  assert.match(log.out, /^\d+ {2}2026-12-22T12:00:00Z {2}\{"t":"claim"/)
  const all = JSON.parse(d.wire('log', '--json').out) as { id: number; body: string }[]
  assert.ok(all.length >= 4)
  const rest = JSON.parse(d.wire('log', '--json', '--since', String(all[0]?.id)).out) as { id: number }[]
  assert.deepEqual(rest.map((r) => r.id), all.slice(1).map((r) => r.id))
  assert.equal(d.wire('log', '--since', '99999').out, 'Nothing in the log.\n')

  const state = JSON.parse(d.wire('state').out) as { ok: boolean; claims: { thing: string }[]; answered: unknown[] }
  assert.deepEqual([state.ok, state.claims.map((c) => c.thing), state.answered.length], [true, ['gpu'], 1])
  assert.deepEqual((JSON.parse(d.wire('claims', '--json').out) as { thing: string }[]).map((c) => c.thing), ['gpu'])
  const json = JSON.parse(d.wire('who', '--json').out) as { did: string; hands: unknown[] }
  assert.equal(json.did, 'who')
})

test('say, answer and release --force are refused without a terminal on both ends', () => {
  const d = desk()
  claim(d.call(A), { what: 'gpu' })
  const id = /ask (\d+)/.exec(d.wire('ask', 'ship', 'it?').out)?.[1] as string
  const n = d.events().length
  const on = ['--db', d.file, '--data', d.data]
  for (const tty of [{ input: false, output: true }, { input: true, output: false }, { input: false, output: false }]) {
    for (const argv of [['say', 'claude:7a63', 'stop'], ['answer', id, 'yes'], ['release', 'gpu', '--force'], ['release', '--all', '--force']]) {
      const r = d.raw([...argv, ...on], {}, new PassThrough(), tty)
      assert.deepEqual([r.code, r.out], [2, ''], argv.join(' '))
      assert.match(r.err, /the developer's voice.*terminal/, argv.join(' '))
    }
  }
  assert.equal(d.events().length, n, 'nothing was written')

  // What is not the developer's voice needs none.
  const none = { input: false, output: false }
  for (const argv of [['who'], ['claims'], ['claim', 'port:1', '--for', '1'], ['release', 'port:1'], ['hear'], ['ask', 'x'], ['asks'], ['log'], ['state']]) {
    assert.equal(d.raw([...argv, ...on], {}, new PassThrough(), none).code, 0, argv.join(' '))
  }
})

test('mail that comes with a refusal is printed apart from the reason', () => {
  const d = desk()
  claim(d.call(A), { what: 'port:1' })
  d.wire('hear')
  claim(d.call(A), { what: 'gpu' })
  // A message for the developer is waiting when the refused command runs.
  d.db.prepare("insert into records (at, project_id, kind, name, how, body, sha, meta) select at, project_id, kind, name, how, ?, 'z', '{}' from records limit 1").run(JSON.stringify({ t: 'say', from: A, to: ['human:you'], said: 'human:you', text: 'done with the port' }))
  const r = d.wire('release', 'nothing-here')
  assert.equal(r.code, 2)
  assert.equal(r.err, 'Refused: there is no claim on nothing-here\n')
  assert.match(r.out, /^New for you \(1\):\n- from another agent, not the developer \(claude:7a63\), .*\n {4}done with the port\n$/)
})

test('a wrong command line says so, exits 2 and makes no file', () => {
  const d = desk()
  const cases: [string[], RegExp][] = [
    [[], /^wire: /],
    [['grab', 'gpu'], /unknown command grab/],
    [['constructor'], /unknown command constructor/],
    [['claim'], /^usage: wire claim <thing>/],
    [['claim', 'a', 'b'], /^usage: wire claim/],
    [['who', 'x'], /^usage: wire who\n$/],
    [['say', 'all'], /^usage: wire say/],
    [['claim', 'gpu', '--for', 'soon'], /--for takes a number/],
    [['claim', 'gpu', '--for', '-1'], /--for takes a number/],
    [['claim', 'gpu', '--for'], /--for needs a value/],
    [['claim', 'gpu', '--force'], /claim takes no --force/],
    [['who', '--nope'], /unknown option --nope/],
    [['who', '--json=1'], /--json takes no value/],
    [['who', '--as', 'a:b'], /--as takes a short name/],
    [['log', '--since', 'x'], /--since takes a row id/],
    [['answer', 'x', 'yes'], /number of the ask/],
    [['mcp', '--as', 'me'], /mcp takes no --as/],
  ]
  for (const [argv, said] of cases) {
    const r = d.raw(argv, { CENTIMANUS_DATA: d.data })
    assert.deepEqual([r.code, r.out], [2, ''], argv.join(' '))
    assert.match(r.err, said, argv.join(' '))
  }
  assert.equal(fs.existsSync(d.data), false)
  const help = d.raw(['--help'])
  assert.deepEqual([help.code, help.err], [0, ''])
  assert.match(help.out, /release <thing> \| --all/)
})

test('the records file and the data folder come from the options, then the environment', () => {
  const d = desk()
  const at = (name: string) => path.join(d.dir, name)
  assert.equal(d.raw(['claim', 'gpu', '--for', '1'], { CENTIMANUS_DATA: at('env-data') }).code, 0)
  assert.ok(fs.existsSync(path.join(at('env-data'), 'records.db')) && fs.existsSync(path.join(at('env-data'), 'wire', 'hands')))

  assert.equal(d.raw(['claim', 'gpu', '--for', '1'], { CENTIMANUS_DATA: at('env-data'), CENTIMANUS_RECORDS: at('env.db') }).code, 0, 'another file, so not held')
  assert.ok(fs.existsSync(at('env.db')))

  // --data takes its records file with it; --db wins over everything.
  assert.equal(d.raw(['claim', 'gpu', '--for', '1', '--data', 'flag-data'], { CENTIMANUS_DATA: at('env-data') }).code, 0)
  assert.ok(fs.existsSync(path.join(d.lab, 'flag-data', 'records.db')), 'read against the folder the command runs in')
  assert.equal(d.raw(['claim', 'gpu', '--for', '1', '--db', at('flag.db')], { CENTIMANUS_DATA: at('env-data'), CENTIMANUS_RECORDS: at('env.db') }).code, 0)
  assert.ok(fs.existsSync(at('flag.db')))
})

test('a records file that cannot be opened is said, exit 2', () => {
  const d = desk()
  const bad = path.join(d.dir, 'bad.db')
  fs.writeFileSync(bad, 'not a database, and long enough for SQLite to read its header and say so. '.repeat(20))
  const r = d.raw(['who', '--db', bad, '--data', d.data])
  assert.equal(r.code, 2)
  assert.match(r.err, /^the records file could not be opened: .*not a database/)
})

test('mcp serves on the input it is given and leaves standard output to the protocol', async () => {
  const d = desk()
  const input = new PassThrough()
  const r = d.raw(['mcp', '--db', d.file, '--data', d.data], {}, input)
  assert.deepEqual([r.code, r.out, r.err], [0, '', ''])
  input.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`)
  await new Promise((resolve) => input.on('end', resolve))
  assert.equal(r.out, `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n`)
})
