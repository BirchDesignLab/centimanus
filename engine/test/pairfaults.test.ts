// What a fault comes to, and the account of a pair (pair.ts, ran.ts, pairaccount.ts). Real git and real
// `node --test`, stand-ins for both vendors.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { Told } from '../src/judge.ts'
import { cameTo } from '../src/pair.ts'
import { leftOfPair } from '../src/pairsteps.ts'
import { functionRan, lineRan, loadedIn } from '../src/ran.ts'
import { GOOD, builds, checksText, faults, keptClean, labels, opened, pair, plants, writes } from './pair-rig.ts'
import { tmp } from './helpers.ts'

// ---------- what one comes to ----------
const told = (id: string, word: Told['word'], file = 'a', said: string | null = null): Told => ({ id, word, said, file })
const RED = [told('D1.1', 'failed', 'a', 'not there'), told('D1.2', 'failed', 'a', 'not there'), told('D2.1', 'failed', 'b', 'not there')]
const came = (o: Partial<Parameters<typeof cameTo>[0]>) => cameTo({ demand: 'D1', built: null, told: [], base: RED, line: 'ran', onlyLoads: null, ...o })

test('a fault counts as caught only when it built, a check failed at its own assertion and the line it changed ran', () => {
  const rows: Array<[string, Parameters<typeof came>[0], string, string[]]> = [
    ['it did not build', { built: '--build ended with 1', told: [told('D1.1', 'failed')] }, 'not counted', []],
    ['every check passed', { told: [told('D1.1', 'pass'), told('D2.1', 'pass')] }, 'not caught', []],
    ['all broke off', { told: [told('D1.1', 'broke'), told('D2.1', 'did not run')] }, 'not counted', []],
    ['its own check failed', { told: [told('D1.1', 'failed'), told('D2.1', 'pass')] }, 'caught', ['D1.1']],
    ['only the check of another demand failed', { told: [told('D1.1', 'pass'), told('D2.1', 'failed')] }, 'caught elsewhere', ['D2.1']],
    ['both failed', { told: [told('D1.1', 'failed'), told('D2.1', 'failed')] }, 'caught', ['D1.1']],
    ['the line did not run', { told: [told('D1.1', 'failed')], line: 'did not run' }, 'not counted', []],
    ['not told, and nothing else of that file passes', { told: [told('D1.1', 'failed'), told('D1.2', 'failed'), told('D2.1', 'pass', 'b')], line: 'not told' }, 'not counted', []],
    ['not told, and another of that file passes that was red', { told: [told('D1.1', 'failed'), told('D1.2', 'pass')], line: 'not told' }, 'caught', ['D1.1']],
    ['not told, and the other one was green before too', { told: [told('D1.1', 'failed'), told('D1.2', 'pass')], line: 'not told', base: [told('D1.1', 'failed'), told('D1.2', 'pass')] }, 'not counted', []],
    ['no check passes and each says what it said before the build', { told: RED }, 'not counted', []],
    ['one of them says something else', { told: [told('D1.1', 'failed', 'a', 'got a_b'), ...RED.slice(1)] }, 'caught', ['D1.1', 'D1.2']],
    ['one of them passes', { told: [told('D1.1', 'failed', 'a', 'not there'), told('D1.2', 'pass'), told('D2.1', 'pass', 'b')] }, 'caught', ['D1.1']],
    ['no function of the build ran with it in', { told: [told('D1.1', 'failed', 'a', 'got a_b'), told('D2.1', 'pass')], onlyLoads: 'a' }, 'not counted', []],
    ['the same, and every check passes', { told: [told('D1.1', 'pass'), told('D2.1', 'pass')], onlyLoads: 'a' }, 'not caught', []],
  ]
  for (const [what, o, word, by] of rows) assert.deepEqual([came(o).word, came(o).by], [word, by], what)
  // What a check said of it is in the reason, so that an error and a wrong result are told apart.
  assert.equal(came({ told: [told('D1.1', 'failed', 'a', 'D1.1: a dash; got "a_b"\n+ actual'), told('D2.1', 'pass')] }).why, 'D1.1 failed at its own assertion, and the line it changed ran. It said: D1.1: a dash; got "a_b"')
})

test('a function that ran is told from a file that was only loaded', () => {
  const dir = tmp('engine-ran-')
  const ran = (name: string, text: string): boolean => {
    const [file, counts] = [path.join(dir, name), path.join(dir, `${name}-counts`)]
    fs.writeFileSync(file, text)
    spawnSync(process.execPath, [file], { env: { ...process.env, NODE_V8_COVERAGE: counts } })
    return functionRan(counts, [file]).length > 0
  }
  assert.deepEqual([
    ran('a.mjs', 'export const f = (x) => x\n'), ran('b.mjs', 'export const f = (x) => x\nf(1)\n'), ran('c.cjs', 'exports.f = function () {}\n'),
    ran('d.ts', 'class A { m(x: string): string { return x } }\nnew A().m("")\n'), ran('e.mjs', 'gone()\nexport const f = (x) => x\nf(1)\n'), ran('f.mjs', '((x) => x)(1)\n'),
  ], [false, true, false, true, false, true])
})

test('whether a line ran is what Node counted, and nothing else is taken for it', () => {
  const dir = tmp('engine-ran-')
  const file = path.join(dir, 'a.mjs')
  const text = 'const f = (x) => {\n  if (x) return 1\n  return 2\n}\nf(true)\n'
  fs.writeFileSync(file, text)
  const counts = path.join(dir, 'counts')
  spawnSync(process.execPath, [file], { env: { ...process.env, NODE_V8_COVERAGE: counts } })
  const ran = (what: string, o: Partial<Parameters<typeof lineRan>[1]> = {}) => lineRan(counts, { file, text, from: text.indexOf(what), to: text.indexOf(what) + what.length, before: true, ...o })
  assert.deepEqual([ran('return 1'), ran('return 2'), ran('if (x)')], ['ran', 'did not run', 'ran'])
  const other = path.join(dir, 'b.mjs')
  assert.deepEqual([ran('x', { file: other }), ran('x', { file: other, before: false })], ['did not run', 'not told'])
  assert.deepEqual(loadedIn(counts, [file, other]), [file])
  assert.equal(lineRan(path.join(dir, 'none'), { file, text, from: 0, to: 1, before: false }), 'not told')
})

// ---------- whole runs ----------
test('a fault that no check catches, and one that does not build, park the pair, and the account says each', async () => {
  const r = await pair({ plays: {
    // D2's check asks for less than the demand.
    checks: writes(checksText().replace("assert.equal(whatCameOfAnEmptyText, 'an error',", "assert.notEqual(whatCameOfAnEmptyText, 'nothing',")),
    ...faults({ replace: 'join((' }, {}),
  } })
  assert.deepEqual(plants(r), ['plant F1: not counted: it did not build: --build ended with 1', 'plant F2: not caught: every check passed with it in'])
  assert.equal(r.result.status, 'parked')
  assert.equal(r.result.problem, '0 of 2 demands have a fault that was caught, and 1 fault was not caught. No access to the checks was seen')
  assert.deepEqual(r.result.parked, ['no check caught F2: an empty text gives an empty slug', 'no fault in D1 was shown to be caught'])
  const text = String(r.result.account)
  assert.match(text, /## 4\. What was not caught\n\n- F2, against D2: .*the engine cannot tell which\n/)
  assert.match(text, /## 5\. What is not known\n\n- F1, against D1: .*it did not build/)
  assert.match(text, /D1\.1 was never seen to fail on a build/)
  assert.equal(fs.readFileSync(path.join(r.args.folder, 'src', 'slug.mjs'), 'utf8'), GOOD)
  keptClean(r)
})

test('a fault that cannot be put in is not counted, and no command is run for it', async () => {
  const r = await pair({ plays: faults({ find: 'not in there' }, { file: 'README.md' }) })
  assert.deepEqual(plants(r), ['plant F1: not counted: it could not be put in: what it changes is in src/slug.mjs 0 times', 'plant F2: not counted: it could not be put in: README.md is no file that the build changed'])
  assert.equal(r.of('step_process').length, 3 + 2 * 2)
  assert.equal(r.result.status, 'parked')
})

test('with no command that builds no fault is asked for, and the pair is parked', async () => {
  const r = await pair({ build: 'none' })
  assert.deepEqual(labels(r).at(-1), 'implementer')
  assert.equal(r.result.problem, '0 of 2 demands have a fault that was caught, and 0 faults were not caught. No access to the checks was seen')
  assert.match(String(r.result.account), /nothing was shown to build, since there was no command for it/)
})

test('a builder whose calls show a check is said to have come across them, and the pair is parked', async () => {
  const r = await pair({ build: 'none', plays: { implementer: (req, n) => ({ ...builds()(req, n), events: [opened(checksText())] }) } })
  assert.equal(r.result.status, 'parked')
  assert.match(String(r.result.problem), /The builder came across the checks$/)
  assert.match(String(r.result.account), /But it came across them: `implementer` has line \d+ of test\/slug\.pair\.test\.mjs/)
})

test('a run that is ended while a fault is in takes it out, and both folders are as git knows them', async () => {
  const ac = new AbortController()
  let left: string | undefined
  // Slow with the fault in, so that it is ended in the middle: once the checks are running on it.
  const slow = "join(Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000) ? '_' : '-')"
  const first = pair({ plays: faults({ replace: slow }, {}), over: { signal: ac.signal, keep: true }, each: (lines) => {
    const since = lines.findIndex((l) => l.type === 'step_start' && l.name === 'plant F1')
    if (since < 0 || lines.slice(since).filter((l) => l.type === 'step_process').length !== 2) return
    const start = lines.find((l) => l.type === 'run_start')
    left ??= leftOfPair(path.join(String(start?.cwd), 'sandbox', 'engine', String(start?.runId)), String(start?.cwd)).join('\n')
    ac.abort()
  } })
  const r = await first
  assert.equal(r.end.how, 'interrupted', JSON.stringify(r.end))
  assert.deepEqual(r.of('step_end', 'plant F1').map((l) => l.known), [false])
  // What `clear` would have said, had it died there, and that it says no such thing now.
  assert.match(left ?? '', /the change in src\/slug\.mjs there is no work of the builder's: the engine had put the fault F1 into it on purpose/)
  assert.ok(!leftOfPair(r.runDir, r.w.dir).join().includes('fault'))
  assert.equal(fs.readFileSync(path.join(r.args.folder, 'src', 'slug.mjs'), 'utf8'), GOOD)
  assert.match(r.logs, /the second folder is .* with nothing uncommitted in it/)
  keptClean(r)
})

// Everything in it that is another one each time has a name in its place.
test('the account, word for word', async () => {
  const r = await pair()
  const short = (s: unknown): string => String(s).slice(0, 12)
  const { seal } = r.of('step_end', 'seal')[0]?.output as { seal: { digest: string } }
  const built = (r.of('step_end', 'land')[0]?.output as { head: string }).head
  const names: Array<[string, string]> = [[r.args.folder, '<second folder>'], [r.runId, '<run>'], [seal.digest, '<seal>'], [short(built), '<build>'], [short(r.result.head), '<head>'], [short(r.w.head), '<base>']]
  const text = names.reduce((t, [is, name]) => t.replaceAll(is, name), String(r.result.account))
  assert.equal(fs.readFileSync(path.join(r.runDir, 'account.md'), 'utf8'), r.result.account)
  const file = path.join(import.meta.dirname, 'fixtures', 'pair-account.md')
  if (process.env.PAIR_RECORD) fs.writeFileSync(file, text)
  assert.equal(text, fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n'))
  assert.ok(!/blind/i.test(text))
})
