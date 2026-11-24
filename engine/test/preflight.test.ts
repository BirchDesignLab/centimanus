import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { lockFile, take } from '../src/checkout.ts'
import { addedFiles, pathsOf, preflight } from '../src/preflight.ts'
import type { Launch } from '../src/preflight.ts'
import type { Guard } from '../src/preflight.ts'
import type { SeatMap } from '../src/runtime.ts'
import { fixture, guard, limits, repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

const NOW = Date.parse('2026-11-24T12:00:00Z')
const SCRIPT = fixture('labels.js')

function check(r: Repo, over: Partial<Launch> = {}, g: Partial<Guard> = {}) {
  return preflight({ script: SCRIPT, args: r.args, seatMap: {}, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: ['claude', 'codex'], ...over }, guard(r.data, { now: () => NOW, ...g }))
}
// Exactly one reason, and it reads like this.
function refused(c: { reasons: string[] }, like: RegExp): void {
  assert.equal(c.reasons.length, 1, c.reasons.join(' | '))
  assert.match(c.reasons[0] as string, like)
}

test("a fresh kit args file passes: the brief is there, the report is not yet, and the folders the run makes are made", async () => {
  const r = repo()
  assert.equal(fs.existsSync(String(r.args.reportPath)), false)
  assert.equal(fs.existsSync(String(r.args.scratchRoot)), false)
  const c = await check(r)
  assert.deepEqual(c.reasons, [])
  assert.equal(c.head, r.head)
  assert.equal(c.branch, 'main')
  assert.equal(path.resolve(c.top as string), path.resolve(r.dir))
  assert.equal(fs.statSync(String(r.args.scratchRoot)).isDirectory(), true, 'a folder the run creates is created')
  assert.equal(c.codex, null, 'no rule gives Codex a seat, so its figures are not read')
  assert.deepEqual(c.marks.sort(), ['sandbox/engine/run1', 'sandbox/engine/run1/kit', 'sandbox/engine/run1/kit/scratch'])
  assert.equal(sh(r.dir, 'status', '--porcelain'), '', 'checking left the tree clean')
})

test('the three kinds of path are told apart, for a task and for a wave', async () => {
  assert.deepEqual(pathsOf({ briefPath: 'b', reportPath: 'r', workDir: 'w', scratchRoot: 's' }), { inputs: ['b'], outputs: ['r'], makes: ['w', 's'] })
  assert.deepEqual(pathsOf({ workDir: 'w', tasks: [{ briefPath: 'b1', reportPath: 'r1' }, { briefPath: 'b2', reportPath: 'r2' }] }), { inputs: ['b1', 'b2'], outputs: ['r1', 'r2'], makes: ['w'] })
  assert.deepEqual(pathsOf({}), { inputs: [], outputs: [], makes: [] })
})

test('refused: the script does not exist, or the cap is not a count', async () => {
  const r = repo()
  refused(await check(r, { script: path.join(r.dir, 'no-such.js') }), /the script does not exist/)
  refused(await check(r, { cap: 0 }), /the cap on paid attempts/)
})

test('refused: the worked folder is not a git checkout', async () => {
  const r = repo()
  const plain = tmp('engine-plain-')
  refused(await check(r, { cwd: plain, args: {}, runDir: path.join(plain, 'run') }), /not a git checkout/)
})

test('refused: the tree is not clean', async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
  refused(await check(r), /the tree is not clean: 1 path.*stray\.txt/)
})

test('refused: the checkout is on another branch, or at another HEAD, than the args name', async () => {
  const r = repo()
  refused(await check(r, { args: { ...r.args, branch: 'feature' } }), /expect branch "feature".*on "main"/)
  refused(await check(r, { args: { ...r.args, base: 'a'.repeat(40) } }), /expect HEAD aaaaaaaaaaaa/)
  // A task built by hand names the head it left, which is not its base.
  fs.writeFileSync(path.join(r.dir, 'more.txt'), 'x')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'by hand')
  const now = sh(r.dir, 'rev-parse', 'HEAD')
  refused(await check(r), /expect HEAD/)
  assert.deepEqual((await check(r, { args: { ...r.args, implemented: { head: now } } })).reasons, [])
})

test('refused: the checkout has a live owner, however old its last touch', async () => {
  const r = repo()
  const got = await take(r.data, { runId: 'en_other', repo: r.dir, runDir: r.runDir, pid: process.pid, startedAt: new Date(NOW).toISOString(), touchedAt: new Date(NOW - 5 * 60_000).toISOString() })
  assert.ok(!('refused' in got))
  try {
    refused(await check(r), /owned by run en_other, which is running/)
  } finally {
    await got.letGo()
  }
})

test('refused: the checkout holds a lock that no process owns, and it is not taken over', async () => {
  const r = repo()
  // What a dead run leaves: its lock file, with a process id that may name anything by now.
  fs.mkdirSync(path.dirname(lockFile(r.data, r.dir)), { recursive: true })
  fs.writeFileSync(lockFile(r.data, r.dir), JSON.stringify({ runId: 'en_dead', repo: r.dir, runDir: r.runDir, pid: process.pid, startedAt: new Date(NOW).toISOString(), touchedAt: new Date(NOW - 5000).toISOString() }))
  refused(await check(r), /left by run en_dead, which is not running.*clear en_dead/)
})

test("refused: a seat's program is not found, only for seats the map uses", async () => {
  const r = repo()
  const none = { cli: () => null }
  refused(await check(r, {}, none), /"claude" command-line program was not found/)
  const c = await check(r, { seatMap: { rules: { review: { seat: 'codex', model: 'm', effort: 'high' } } } }, { cli: (s) => (s === 'codex' ? null : '/bin/claude'), codexLimits: () => limits(NOW, 10, 10) })
  refused(c, /"codex" command-line program was not found/)
})

test('refused: a rule names a seat that does not exist, or gives another vendor a seat without a model and an effort', async () => {
  const r = repo()
  refused(await check(r, { seatMap: { default: { seat: 'gemini' } } }), /rule "default" names a seat that does not exist: "gemini"/)
  const room = { codexLimits: () => limits(NOW, 10, 10) }
  refused(await check(r, { seatMap: { rules: { review: { seat: 'codex', model: 'm' } } } }, room), /rule "review" gives a seat to "codex" without naming both a model and an effort/)
  refused(await check(r, { seatMap: { rules: { review: { seat: 'codex', effort: 'high' } } } }, room), /without naming both/)
  // A Claude rule may leave the model and effort to the script, which names them per call.
  assert.deepEqual((await check(r, { seatMap: { default: { seat: 'claude' }, rules: { gate: { seat: 'claude', model: 'haiku' } } } })).reasons, [])
})

test('refused: an input does not exist', async () => {
  const r = repo()
  fs.rmSync(String(r.args.briefPath))
  refused(await check(r), /an input does not exist: .*task-1-brief\.md/)
})

test("refused: an output's folder cannot be made", async () => {
  const r = repo()
  const file = path.join(r.runDir, 'kit', 'a-file')
  fs.writeFileSync(file, 'x')
  refused(await check(r, { args: { ...r.args, reportPath: path.join(file, 'under', 'report.md') } }), /an output's folder cannot be made/)
})

test('refused: a folder the run writes to is outside the worked repo, or not ignored by git', async () => {
  const r = repo()
  const outside = tmp('engine-outside-')
  refused(await check(r, { args: { ...r.args, workDir: outside } }), /outside the worked repo/)
  refused(await check(r, { args: { ...r.args, scratchRoot: path.join(r.dir, 'scratch') } }), /not ignored by git: .*scratch/)
  refused(await check(r, { runDir: path.join(r.dir, 'runs', 'r1') }), /not ignored by git: .*r1/)
})

test('every reason is given, not only the first', async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
  fs.rmSync(String(r.args.briefPath))
  const c = await check(r, { args: { ...r.args, branch: 'feature' }, cap: 0 })
  assert.equal(c.reasons.length, 4, c.reasons.join(' | '))
  assert.equal(fs.existsSync(String(r.args.scratchRoot)), false, 'nothing is made when the run is refused')
})

// ---------- seats, settled at the start ----------
const withCodex: SeatMap = { default: { seat: 'claude' }, rules: { review: { seat: 'codex', model: 'gpt-x', effort: 'high' } } }

test('Codex with room keeps its seats for the whole run', async () => {
  const r = repo()
  const c = await check(r, { seatMap: withCodex }, { codexLimits: () => limits(NOW, 40, 60) })
  assert.deepEqual(c.reasons, [])
  assert.equal(c.codex?.ok, true)
  assert.equal(c.fallback, false)
  assert.equal(c.sameVendor, false)
  assert.deepEqual(c.seatMap, withCodex)
})

test('refused: Codex has no room, or its figures are missing, and the map names no fallback', async () => {
  const r = repo()
  refused(await check(r, { seatMap: withCodex }, { codexLimits: () => limits(NOW, 85, 60) }), /five-hour window is at 85 percent, over 80, and the seat map names no fallback/)
  refused(await check(r, { seatMap: withCodex }, { codexLimits: () => null }), /has written no figures.*no fallback/)
  // The thresholds are the seat map's to set.
  assert.deepEqual((await check(r, { seatMap: { ...withCodex, codex: { fiveHourMax: 90 } } }, { codexLimits: () => limits(NOW, 85, 60) })).reasons, [])
})

test("with no room and a named fallback, Codex's seats go to it for the whole run and the checks are same-vendor", async () => {
  const r = repo()
  const map: SeatMap = { ...withCodex, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }
  const c = await check(r, { seatMap: map }, { codexLimits: () => limits(NOW, 85, 60) })
  assert.deepEqual(c.reasons, [])
  assert.equal(c.fallback, true)
  assert.equal(c.sameVendor, true)
  assert.deepEqual(c.seatMap.rules, { review: { seat: 'claude', model: 'opus', effort: 'high' } })
  assert.equal(c.codex?.ok, false)
})

// ---------- what the run's commits added ----------
test("the files a run's commits added are listed, with a mark on any under a work folder or under scripts/", async () => {
  const r = repo()
  assert.deepEqual(addedFiles(r.dir, r.head, ['sandbox/engine/run1']), { to: r.head, files: [] })
  fs.mkdirSync(path.join(r.dir, 'scripts'))
  fs.mkdirSync(path.join(r.dir, 'src'))
  fs.writeFileSync(path.join(r.dir, 'scripts', 'probe.mjs'), 'x')
  fs.writeFileSync(path.join(r.dir, 'src', 'a.ts'), 'x')
  fs.writeFileSync(path.join(r.dir, 'README.md'), 'changed, not added\n')
  fs.writeFileSync(path.join(r.runDir, 'kit', 'task-1-report.md'), 'a report')
  sh(r.dir, 'add', '.')
  // The lesson this list is for: an agent forcing an ignored report into a commit.
  sh(r.dir, 'add', '-f', 'sandbox/engine/run1/kit/task-1-report.md')
  sh(r.dir, 'commit', '-q', '-m', 'work')
  const got = addedFiles(r.dir, r.head, ['sandbox/engine/run1'])
  assert.equal(got?.to, sh(r.dir, 'rev-parse', 'HEAD'))
  assert.deepEqual(got?.files.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: 'sandbox/engine/run1/kit/task-1-report.md', mark: 'work' },
    { path: 'scripts/probe.mjs', mark: 'scripts' },
    { path: 'src/a.ts', mark: null },
  ])
})
