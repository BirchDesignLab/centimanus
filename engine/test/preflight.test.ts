import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { mock, test } from 'node:test'
import { keepClaudeLimits } from '../src/budget.ts'
import { lockFile, take } from '../src/checkout.ts'
import { Journal } from '../src/journal.ts'
import { addedFiles, excludeRun, folderHolds, pathsOf, preflight, runFolder, swapSeats } from '../src/preflight.ts'
import type { Launch } from '../src/preflight.ts'
import type { Guard } from '../src/preflight.ts'
import type { SeatMap } from '../src/runtime.ts'
import type { Ping } from '../src/seats/claudeping.ts'
import { which } from '../src/seats/proc.ts'
import { KIT_SEATS_CODEX_ONLY } from '../src/seats/defaults.ts'
import { fixture, guard, limits, repo, sh, signedIn, tmp } from './helpers.ts'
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
  // Git names the top folder in full; the test's own folder may be spelled by its short name.
  assert.equal(fs.realpathSync.native(c.top as string), fs.realpathSync.native(r.dir))
  assert.equal(fs.statSync(String(r.args.scratchRoot)).isDirectory(), true, 'a folder the run creates is created')
  assert.equal(c.codex, null, 'no rule gives Codex a seat, so its figures are not read')
  assert.deepEqual(c.marks.sort(), ['sandbox/engine/run1', 'sandbox/engine/run1/kit', 'sandbox/engine/run1/kit/scratch'])
  assert.equal(sh(r.dir, 'status', '--porcelain'), '', 'checking left the tree clean')
})

test('the three kinds of path are told apart, for a task and for a wave', async () => {
  assert.deepEqual(pathsOf({ briefPath: 'b', reportPath: 'r', workDir: 'w', scratchRoot: 's' }), { inputs: ['b'], outputs: ['r'], makes: ['w', 's'], repoOutputs: [] })
  assert.deepEqual(pathsOf({ workDir: 'w', tasks: [{ briefPath: 'b1', reportPath: 'r1' }, { briefPath: 'b2', reportPath: 'r2' }] }), { inputs: ['b1', 'b2'], outputs: ['r1', 'r2'], makes: ['w'], repoOutputs: [] })
  assert.deepEqual(pathsOf({}), { inputs: [], outputs: [], makes: [], repoOutputs: [] })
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
  // Review only: its reviewers read the report it left.
  fs.writeFileSync(String(r.args.reportPath), 'the report')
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

test('refused: a Windows seat with only a .cmd names the file and the fix', async (t) => {
  const dir = tmp()
  fs.writeFileSync(path.join(dir, 'claude.cmd'), '')
  const cli = (seat: string) => {
    // Only the seat lookup sees this PATH. Preflight still needs git.
    t.mock.property(process, 'platform', 'win32')
    t.mock.property(process, 'env', { PATH: dir, PATHEXT: '.cmd;.exe' })
    try {
      return which(seat)
    } finally {
      t.mock.restoreAll()
    }
  }
  refused(await check(repo(), {}, { cli }), /"claude" command-line program was not found on PATH.*claude\.cmd.*claude\.exe on PATH/)
})

test('refused: a rule names a seat that does not exist, or gives another vendor a seat without a model', async () => {
  const r = repo()
  refused(await check(r, { seatMap: { default: { seat: 'gemini' } } }), /rule "default" names a seat that does not exist: "gemini"/)
  const room = { codexLimits: () => limits(NOW, 10, 10) }
  refused(await check(r, { seatMap: { rules: { review: { seat: 'codex', effort: 'high' } } } }, room), /rule "review" gives a seat to "codex" without naming a model/)
  // A Claude rule may leave the model and effort to the script, which names them per call.
  assert.deepEqual((await check(r, { seatMap: { default: { seat: 'claude' }, rules: { gate: { seat: 'claude', model: 'haiku' } } } })).reasons, [])
  // A Codex rule may leave the effort to the script, which asks one per role (#90). Wave w5 of
  // mardiGrasMambo stopped here on the engine's own --builds codex-only map before this.
  assert.deepEqual((await check(r, { seatMap: { rules: { review: { seat: 'codex', model: 'm' } } } }, room)).reasons, [])
  assert.deepEqual((await check(r, { seatMap: KIT_SEATS_CODEX_ONLY }, room)).reasons, [])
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
  refused(await check(r, { args: { ...r.args, workDir: outside } }), /outside the worked repo: .*--work-dir.*--run-dir.*git-ignored/)
  refused(await check(r, { args: { ...r.args, scratchRoot: path.join(r.dir, 'scratch') } }), /not ignored by git: .*scratch.*\/sandbox\/.*sandbox\/engine\/<run id>/)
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

// signin-status.mjs: codex.txt and Claude Code's auth status docs (signedIn in helpers.ts).
test('sign-in: check each settled vendor once, skipping the vendor replaced by fallback', async () => {
  const r = repo()
  const calls: string[] = []
  const signIn = { env: {}, proc: async (...args: Parameters<typeof signedIn.proc>) => {
    const [bin, flags, o] = args
    calls.push([bin, ...flags].join(' '))
    assert.equal(o.cwd, r.dir)
    assert.ok(o.timeoutMs > 0 && o.timeoutMs <= 10_000)
    return signedIn.proc(...args)
  } }
  const seatMap = { ...withCodex, codex: { fallback: { seat: 'claude' } } }
  assert.deepEqual((await check(r, { seatMap }, { signIn, codexLimits: () => limits(NOW, 10, 10) })).reasons, [])
  assert.deepEqual(calls, ['/bin/claude auth status', '/bin/codex login status'])
  calls.length = 0
  assert.deepEqual((await check(r, { seatMap }, { signIn })).reasons, [])
  assert.deepEqual(calls, ['/bin/claude auth status'])
})

// signin-status.mjs: claude.txt. The user's token counts last, and only one that a call could use counts.
test('sign-in: a Windows user token signs Claude in only after a confirmed sign-out, and the ping and the seat are told so', async () => {
  const r = repo()
  const secret = 'private-token-value'
  const signIn = {
    platform: 'win32' as const, env: { SystemRoot: 'C:\\Windows' },
    proc: async () => ({ started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: secret }),
    query: () => ({ status: 0, stdout: `\r\nHKEY_CURRENT_USER\\Environment\r\n    CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    ${secret}\r\n\r\n` }),
  }
  const told: string[] = []
  const onSignIn = (vendor: string, state: string) => void told.push(`${vendor} ${state}`)
  const ping = async (state: string) => (told.push(`ping ${state}`), { ok: true, limits: null, ms: 1, costUsd: null })
  const c = await check(r, {}, { signIn, onSignIn, ping })
  assert.deepEqual(c.reasons, [])
  assert.deepEqual(told, ['claude signed in with user token', 'ping signed in with user token'])
  assert.ok(!JSON.stringify(c).includes(secret))

  // Not there, or there and of no use: empty, not in the known form, or gone before it was read.
  const value = (stdout: string, status = 0) => (_b: string, _a: string[], o: { stdio?: unknown }) => (o.stdio === 'ignore' ? { status: 0 } : { status, stdout })
  const empty = '\r\nHKEY_CURRENT_USER\\Environment\r\n    CLAUDE_CODE_OAUTH_TOKEN    REG_SZ    \r\n\r\n'
  for (const query of [() => ({ status: 1 }), () => { throw new Error(secret) }, value(empty), value(secret), value('', 1)]) {
    const plain = await check(r, {}, { signIn: { ...signIn, query } })
    assert.deepEqual(plain.reasons, ['Claude is signed out. Run claude auth login'])
    assert.ok(!JSON.stringify(plain).includes(secret))
  }
  const query = mock.fn(signIn.query)
  const other = await check(r, {}, { signIn: { ...signIn, platform: 'linux', query } })
  assert.deepEqual(other.reasons, ['Claude is signed out. Run claude auth login'])
  told.length = 0
  assert.deepEqual((await check(r, {}, { signIn: { ...signIn, proc: signedIn.proc, query }, onSignIn })).reasons, [])
  assert.deepEqual((await check(r, {}, { signIn: { ...signIn, env: { ...signIn.env, CLAUDE_CODE_OAUTH_TOKEN: 'x' }, query }, onSignIn })).reasons, [])
  assert.deepEqual(told, ['claude signed in', 'claude signed in'], "the CLI's own login and this process's token each come before the user's")
  // A check that failed says nothing of a sign-out: the user's token is not taken then either.
  // Nor on one that timed out, whatever it had said by then, or one whose exit and answer do not agree.
  for (const [over, said] of [
    [{ stdout: 'broken' }, 'failed'], [{ timedOut: true }, 'timed out'], [{ stdout: '{"loggedIn":true}' }, 'failed'],
  ] as const) {
    const c = await check(r, {}, { signIn: { ...signIn, proc: async () => ({ started: true, timedOut: false, ms: 1, code: 1, stdout: '{"loggedIn":false}', stderr: '', ...over }), query } })
    assert.deepEqual(c.reasons, [`Claude sign-in check ${said}. Run claude auth login`])
  }
  assert.equal(query.mock.callCount(), 0)
})

// signin-status.mjs: codex-empty.txt. Claude keeps CLAUDE_CODE_OAUTH_TOKEN (seats.test.ts).
test('sign-in: a Claude token skips only Claude, without reading or reporting the value', async () => {
  const calls: string[] = []
  let reads = 0
  const c = await check(repo(), { seatMap: withCodex }, {
    codexLimits: () => limits(NOW, 10, 10),
    signIn: {
      env: { CODEX_HOME: '/c', get CLAUDE_CODE_OAUTH_TOKEN() { reads++; return 'never-show-this' } },
      proc: async (bin, _, o) => {
        calls.push(bin)
        assert.deepEqual(o.env, { CODEX_HOME: '/c' })
        return { started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: 'Not logged in\n' }
      },
    },
  })
  refused(c, /Codex.*signed out.*codex login/)
  assert.deepEqual(calls, ['/bin/codex'])
  assert.equal(reads, 0)
  assert.doesNotMatch(JSON.stringify(c), /never-show-this/)
})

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
  refused(await check(r, { seatMap: withCodex }, { codexLimits: () => limits(NOW, 95, 60) }), /five-hour window is at 95 percent, over 90, and the seat map names no fallback/)
  refused(await check(r, { seatMap: withCodex }, { codexLimits: () => null }), /has written no figures.*no fallback/)
  // The thresholds are the seat map's to set.
  assert.deepEqual((await check(r, { seatMap: { ...withCodex, codex: { fiveHourMax: 96 } } }, { codexLimits: () => limits(NOW, 95, 60) })).reasons, [])
})

test('--wait: a launch with no Codex room starts when the reset is within the longest wait, keeps Codex, and says when', async () => {
  const r = repo()
  const c = await check(r, { seatMap: withCodex, waitMs: 3 * 3_600_000 }, { codexLimits: () => limits(NOW, 95, 60) })
  assert.deepEqual(c.reasons, [])
  assert.equal(c.codex?.ok, false)
  assert.equal(c.fallback, false)
  assert.deepEqual(c.seatMap, withCodex)
  assert.ok(c.notes.some((n) => /five-hour window is at 95 percent, over 90.*--wait.*first Codex call waits for the reset at 2026-11-24T13:59:00\.000Z/.test(n)), c.notes.join('\n'))
  // --wait keeps Codex even when the map names a fallback: the developer chose to wait for it.
  const fb: SeatMap = { ...withCodex, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }
  const w = await check(r, { seatMap: fb, waitMs: 3 * 3_600_000 }, { codexLimits: () => limits(NOW, 95, 60) })
  assert.equal(w.fallback, false)
  assert.deepEqual(w.seatMap, fb)
})

test('--wait: a reset past the longest wait, or one not known, is refused as before and says so', async () => {
  const r = repo()
  refused(await check(r, { seatMap: withCodex, waitMs: 3_600_000 }, { codexLimits: () => limits(NOW, 95, 60) }), /over 90, and the reset at 2026-11-24T13:59:00\.000Z is past the longest wait \(60 min; --hold-max-min sets it\), and the seat map names no fallback/)
  refused(await check(r, { seatMap: withCodex, waitMs: 3 * 3_600_000 }, { codexLimits: () => null }), /has written no figures.*no fallback/)
})

test('a launch refused for a Codex window that resets names --wait', async () => {
  const r = repo()
  refused(await check(r, { seatMap: withCodex }, { codexLimits: () => limits(NOW, 95, 60) }), /resets at 2026-11-24T13:59:00\.000Z: add --wait to start now and let the first Codex call wait for it/)
})

// ---------- Claude's room at launch (#101) ----------
// Claude's figures are the last Claude call's (engine-room/claude-limits.json), as the ping leaves them.
const claudeOnly: SeatMap = { default: { seat: 'claude' } }

test("Claude's room is checked at launch as Codex's is: a refusal names the knob and --wait; nothing known lets it start", async () => {
  const r = repo()
  assert.deepEqual((await check(r, { seatMap: claudeOnly })).reasons, [], 'nothing known of the windows: the first call tells them')
  keepClaudeLimits(r.data, limits(NOW, 92, 60))
  refused(await check(r, { seatMap: claudeOnly }), /^Claude's five-hour window is at 92 percent, over 90, and Claude's seats have no fallback \(limit 90, from the default; to change it: npm run engine -- room --set claude\.five-hour=93\)\. It resets at 2026-11-24T13:59:00\.000Z: add --wait to start now and let the first Claude call wait for it$/)
  fs.writeFileSync(path.join(r.data, 'limits.json'), JSON.stringify({ claude: { fiveHourMax: 95 } }))
  assert.deepEqual((await check(r, { seatMap: claudeOnly })).reasons, [], 'the file lets it past the default of 90')
  refused(await check(r, { seatMap: { ...claudeOnly, claude: { fiveHourMax: 91 } } }), /over 91, and Claude's seats have no fallback \(limit 91, from the run's seat map; change it there\)\. It resets at [^ ]+: add --wait/)
  const week = repo()
  keepClaudeLimits(week.data, limits(NOW, 10, 97))
  refused(await check(week, { seatMap: claudeOnly }), /^Claude's weekly window is at 97 percent, over 90, and Claude's seats have no fallback \(limit 90, from the default; to change it: npm run engine -- room --set claude\.weekly=98\)/)
  // A window whose reset has passed is read as reset.
  const past = repo()
  keepClaudeLimits(past.data, limits(NOW, 99, 10, 3 * 3_600_000))
  assert.deepEqual((await check(past, { seatMap: claudeOnly })).reasons, [])
})

test("--wait: a launch with no Claude room starts when the reset is within the longest wait, and says when; past it, refused", async () => {
  const r = repo()
  keepClaudeLimits(r.data, limits(NOW, 95, 60))
  const c = await check(r, { seatMap: claudeOnly, waitMs: 3 * 3_600_000 })
  assert.deepEqual(c.reasons, [])
  assert.equal(c.claude?.ok, false)
  assert.ok(c.notes.some((n) => /^Claude's five-hour window is at 95 percent, over 90: --wait, so the run starts and its first Claude call waits for the reset at 2026-11-24T13:59:00\.000Z$/.test(n)), c.notes.join('\n'))
  refused(await check(r, { seatMap: claudeOnly, waitMs: 3_600_000 }), /over 90, and the reset at 2026-11-24T13:59:00\.000Z is past the longest wait \(60 min; --hold-max-min sets it\), and Claude's seats have no fallback/)
})

test("Claude's room is checked after the ping, on the figures it brought; a run with no Claude seat is not held to it", async () => {
  const r = repo()
  keepClaudeLimits(r.data, limits(NOW, 10, 10, 90 * 60_000))
  const ping = async (): Promise<Ping> => {
    const fresh = limits(NOW, 96, 10, 0)
    keepClaudeLimits(r.data, fresh)
    return { ok: true, limits: fresh, ms: 1000, costUsd: 0.0002 }
  }
  refused(await check(r, { seatMap: claudeOnly }, { ping }), /^Claude's five-hour window is at 96 percent, over 90/)
  const codexOnly = repo()
  keepClaudeLimits(codexOnly.data, limits(NOW, 99, 99))
  assert.deepEqual((await check(codexOnly, { seatMap: { default: { seat: 'codex', model: 'm', effort: 'high' } } }, { codexLimits: () => limits(NOW, 10, 10) })).reasons, [])
  // Codex's seats sent to Claude by the fallback are held to Claude's room.
  const fb = repo()
  keepClaudeLimits(fb.data, limits(NOW, 99, 10))
  const map: SeatMap = { default: { seat: 'codex', model: 'm', effort: 'high' }, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }
  refused(await check(fb, { seatMap: map }, { codexLimits: () => limits(NOW, 95, 10) }), /^Claude's five-hour window is at 99 percent/)
})

test("with no room and a named fallback, Codex's seats go to it for the whole run and the checks are same-vendor", async () => {
  const r = repo()
  const map: SeatMap = { ...withCodex, codex: { fallback: { seat: 'claude', model: 'opus', effort: 'high' } } }
  const c = await check(r, { seatMap: map }, { codexLimits: () => limits(NOW, 95, 60) })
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

// ---------- the worked repo, named twice ----------
test("refused: --cwd and the args' repoDir name different folders", async () => {
  const r = repo()
  const other = repo()
  // The run works in `other`, while the kit's agents are sent to r's folder.
  const c = await check(r, { cwd: other.dir, runDir: other.runDir, args: { ...r.args, base: other.head, workDir: other.args.workDir, scratchRoot: other.args.scratchRoot } })
  refused(c, /the worked folder .* and the args' repoDir .* are not the same folder/)
  // The same folder spelled another way agrees.
  const spelled = process.platform === 'win32' ? String(r.args.repoDir).toUpperCase().replace(/\//g, '\\') : `${String(r.args.repoDir)}/`
  assert.deepEqual((await check(r, { args: { ...r.args, repoDir: spelled } })).reasons, [])
})

// ---------- every input the kit reads ----------
test('every input the kit reads is an input: the brief, the requirements, the ledger, the plan, the spec, the context, the nested task script', () => {
  const a = { briefPath: 'b', requirementsDoc: 'q', ledgerPath: 'l', planPath: 'p', specPath: 's', contextPath: 'c', reportPath: 'r' }
  assert.deepEqual(pathsOf(a).inputs.sort(), ['b', 'c', 'l', 'p', 'q', 's'])
  assert.deepEqual(pathsOf({ ledgerPath: 'l', requirementsDoc: 'q', sddTaskPath: 't', tasks: [{ briefPath: 'b1' }, { briefPath: 'b2' }] }).inputs.sort(), ['b1', 'b2', 'l', 'q', 't'])
  // The requirements doc is the args' own, else the profile's: args.profile over the script's stamped one.
  assert.deepEqual(pathsOf({ profile: { requirements: { doc: 'from-args' } } }, { requirements: { doc: 'stamped' } }).inputs, ['from-args'])
  assert.deepEqual(pathsOf({}, { requirements: { doc: 'stamped' } }).inputs, ['stamped'])
  assert.deepEqual(pathsOf({ requirementsDoc: 'own' }, { requirements: { doc: 'stamped' } }).inputs, ['own'])
})

test('refused: the requirements doc or the ledger does not exist', async () => {
  const r = repo()
  const c = await check(r, { args: { ...r.args, requirementsDoc: path.join(r.dir, 'NOPE.md'), ledgerPath: path.join(r.dir, 'NOLEDGER.md') } })
  assert.equal(c.reasons.length, 2, c.reasons.join(' | '))
  assert.match(c.reasons.join('\n'), /an input does not exist: .*NOPE\.md/)
  assert.match(c.reasons.join('\n'), /an input does not exist: .*NOLEDGER\.md/)
})

test("an input named relative to the repo is looked for in the repo, and the script's stamped profile names one too", async () => {
  const r = repo()
  fs.mkdirSync(path.join(r.dir, 'docs'))
  fs.writeFileSync(path.join(r.dir, 'docs', 'req.md'), 'r')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'requirements')
  const args = { ...r.args, base: sh(r.dir, 'rev-parse', 'HEAD') }
  assert.deepEqual((await check(r, { args: { ...args, requirementsDoc: 'docs/req.md' } })).reasons, [])
  refused(await check(r, { args: { ...args, requirementsDoc: 'docs/none.md' } }), /an input does not exist: .*docs[\\/]none\.md/)
  // A kit script carries its profile stamped in one line; its requirements doc is an input.
  const script = path.join(tmp('engine-script-'), 'sdd-task.js')
  fs.writeFileSync(script, `export const meta = {\n  name: 'sdd-task',\n}\nconst STAMPED_PROFILE = {"name":"x","requirements":{"doc":"docs/stamped.md"}} // sdd-kit:profile\n`)
  refused(await check(r, { script, args }), /an input does not exist: .*docs[\\/]stamped\.md/)
})

// ---------- a branch review's head ----------
test("a branch review is checked at its head, not its base, and its base must be under that head", async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'feature.txt'), 'x')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'the branch')
  const head = sh(r.dir, 'rev-parse', 'HEAD')
  // The shape branch-review takes: base is the merge base, head the branch's tip, which is checked out.
  const review = { base: r.head, head, repoDir: r.args.repoDir, branch: 'main', workDir: r.args.workDir, scratchRoot: r.args.scratchRoot, runLabel: 'br', planPath: r.args.briefPath }
  assert.deepEqual((await check(r, { args: review })).reasons, [])
  refused(await check(r, { args: { ...review, head: r.head } }), /the args expect HEAD/)
  // A base that is not under the head is not a review of base..head.
  sh(r.dir, 'checkout', '-q', '-b', 'side', r.head)
  fs.writeFileSync(path.join(r.dir, 'side.txt'), 'x')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'aside')
  const side = sh(r.dir, 'rev-parse', 'HEAD')
  sh(r.dir, 'checkout', '-q', 'main')
  refused(await check(r, { args: { ...review, base: side } }), /the args' base [0-9a-f]{12} is not an ancestor of their head/)
})

// ---------- the run folder, before anything is written to it ----------
test('a run folder is refused before anything is written: outside the worked repo, not ignored, or holding a run', async () => {
  const r = repo()
  const outside = path.join(tmp('engine-outside-'), 'run')
  assert.match(runFolder(r.dir, outside).reasons.join(), /outside the worked repo/)
  assert.match(runFolder(r.dir, path.join(r.dir, 'runs', 'r1')).reasons.join(), /not ignored by git/)
  assert.deepEqual(runFolder(r.dir, r.runDir).reasons, [])
  assert.deepEqual(folderHolds(r.runDir), { reasons: [], refused: null })
  // A run that got past its check, or a launch kept with no journal, is not written over.
  const held = path.join(r.dir, 'sandbox', 'engine', 'held')
  const j = new Journal(held)
  j.write('run_start', { runId: 'en_old' })
  j.write('preflight_ok', {})
  assert.match(folderHolds(held).reasons.join(), /already holds a run/)
  const kept = path.join(r.dir, 'sandbox', 'engine', 'kept')
  fs.mkdirSync(kept, { recursive: true })
  fs.writeFileSync(path.join(kept, 'args.json'), '{}')
  assert.match(folderHolds(kept).reasons.join(), /already holds a kept launch/)
  // A launch that was refused leaves nothing in the way: its record is set aside, by its id.
  const was = path.join(r.dir, 'sandbox', 'engine', 'was')
  const k = new Journal(was)
  k.write('run_start', { runId: 'en_refused' })
  k.write('preflight_failed', { reasons: ['the tree is not clean'] })
  k.write('run_end', { how: 'precondition' })
  assert.deepEqual(folderHolds(was), { reasons: [], refused: 'en_refused' })
})

// ---------- what the run's commits added, commit by commit ----------
test("a file a run's commits added is listed though a later commit deleted it, and so is one moved in by git mv", async () => {
  const r = repo()
  fs.mkdirSync(path.join(r.dir, 'scripts'))
  fs.writeFileSync(path.join(r.dir, 'scripts', 'probe.mjs'), 'x\n')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'add probe')
  sh(r.dir, 'rm', '-q', 'scripts/probe.mjs')
  sh(r.dir, 'commit', '-q', '-m', 'take the probe out')
  fs.mkdirSync(path.join(r.dir, 'scripts'), { recursive: true })
  sh(r.dir, 'mv', 'README.md', 'scripts/moved.md')
  sh(r.dir, 'commit', '-q', '-m', 'move in')
  const got = addedFiles(r.dir, r.head, [])
  assert.deepEqual(got?.files.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: 'scripts/moved.md', mark: 'scripts' },
    { path: 'scripts/probe.mjs', mark: 'scripts' },
  ])
})

// ---------- what the kit really writes, and reads, where ----------
test("refused: a head the task was built at that the kit would refuse after a paid head check: under seven characters", async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'more.txt'), 'x')
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'by hand')
  const now = sh(r.dir, 'rev-parse', 'HEAD')
  fs.writeFileSync(String(r.args.reportPath), 'the report')
  const built = (head: string) => ({ ...r.args, implemented: { head } })
  // The kit's own rule (sdd-task's verifyHead): trimmed, lowercased, at least seven characters, a prefix of git's HEAD.
  refused(await check(r, { args: built(now.slice(0, 1)) }), /the args expect HEAD .* the kit takes a head of at least 7 characters/)
  refused(await check(r, { args: built(now.slice(0, 6)) }), /at least 7 characters/)
  assert.deepEqual((await check(r, { args: built(now.slice(0, 7)) })).reasons, [])
  assert.deepEqual((await check(r, { args: built(` ${now.slice(0, 9).toUpperCase()} `) })).reasons, [])
  refused(await check(r, { args: built(`${now.slice(0, 7)}0`.replace(/.$/, now[7] === '0' ? '1' : '0')) }), /the args expect HEAD/)
  // A wave hands its first task the same.
  const wave = { ...r.args, wave: 'w', tasks: [{ task: 1, title: 't', briefPath: r.args.briefPath, reportPath: r.args.reportPath, implemented: { head: now.slice(0, 1) } }] }
  assert.match((await check(r, { args: wave })).reasons.join('\n'), /at least 7 characters/)
})

// A checkout whose repoDir is a folder inside it, ignored by git, so a link made there leaves the tree clean.
function inner(r: Repo): { sub: string; args: Record<string, unknown> } {
  const sub = path.join(r.dir, 'sandbox', 'sub')
  fs.mkdirSync(sub, { recursive: true })
  return { sub, args: { ...r.args, repoDir: sub } }
}
const junction = (target: string, link: string): void => fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')

test("an artifact is checked where the kit writes it: under repoDir, so a junction there that leads outside is refused", async () => {
  const r = repo()
  const { sub, args } = inner(r)
  const away = tmp('engine-away-')
  junction(away, path.join(sub, 'reviews'))
  const review = { ...args, artifactPath: 'reviews/branch.md' }
  // branch-review writes join(repoDir, artifact): the junction under repoDir leads outside the checkout.
  const c = await check(r, { cwd: sub, args: review })
  refused(c, /an output the run writes in the worked repo lands outside it: .*sub[\\/]reviews[\\/]branch\.md/)
  assert.deepEqual(fs.readdirSync(away), [], 'nothing was written where the junction leads')
  // The same artifact under a folder that is not a link is inside, and is not refused.
  fs.rmSync(path.join(sub, 'reviews'), { recursive: true, force: true })
  fs.mkdirSync(path.join(sub, 'reviews'))
  assert.deepEqual((await check(r, { cwd: sub, args: review })).reasons, [])
  // The artifact dir the profile names is resolved the same way.
  const dir = tmp('engine-script-')
  const script = path.join(dir, 'branch-review.js')
  const kit = JSON.stringify({ version: '0.2.1', profile: 'x', dir: dir.split(path.sep).join('/') })
  fs.writeFileSync(script, `export const meta = {\n  name: 'branch-review',\n}\nconst STAMPED_PROFILE = {"name":"x","review":{"artifactDir":"viaprofile"}} // sdd-kit:profile\nconst KIT = ${kit} // sdd-kit:kit\n`)
  junction(away, path.join(sub, 'viaprofile'))
  refused(await check(r, { cwd: sub, script, args }), /lands outside it: .*sub[\\/]viaprofile/)
})

test("refused: a destination whose real path cannot be resolved is not taken as it is spelled", async () => {
  const r = repo()
  const bad = path.join(r.dir, 'sandbox', 'unreadable')
  fs.mkdirSync(bad)
  const native = fs.realpathSync.native
  const m = mock.method(fs.realpathSync, 'native', (p: fs.PathLike, ...rest: [] ) => {
    if (String(p).endsWith('unreadable')) throw Object.assign(new Error(`EACCES: permission denied, lstat '${String(p)}'`), { code: 'EACCES' })
    return native(p, ...rest)
  })
  try {
    // A folder the run makes, and the run folder: spelled inside the repo and ignored, but not known to land there.
    const c = await check(r, { args: { ...r.args, workDir: path.join(bad, 'work') } })
    assert.match(c.reasons.join('\n'), /cannot be resolved to where it lands, so it is refused: .*unreadable[\\/]work .*EACCES/)
    assert.equal(fs.existsSync(path.join(bad, 'work')), false, 'nothing was made')
    assert.match((await check(r, { runDir: path.join(bad, 'run') })).reasons.join('\n'), /cannot be resolved to where it lands.*unreadable[\\/]run/)
    // An output in the worked repo.
    const out = await check(r, { args: { ...r.args, artifactPath: 'sandbox/unreadable/a.md' } })
    assert.match(out.reasons.join('\n'), /an output the run writes in the worked repo cannot be resolved to where it lands, so it is refused: .*a\.md/)
  } finally {
    m.mock.restore()
  }
  // Resolvable again: the same launch passes.
  assert.deepEqual((await check(r, { args: { ...r.args, workDir: path.join(bad, 'work') } })).reasons, [])
})

// ---------- a run that continues another ----------
test('a run that continues another takes the tree and HEAD as that run left them: said, not refused', async () => {
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'half-built.txt'), 'left by a stopped seat\n')
  refused(await check(r), /the tree is not clean/)
  const c = await check(r, { continues: true })
  assert.deepEqual(c.reasons, [])
  assert.match(c.notes.join('\n'), /the tree is not clean: 1 path\(s\).*taken as the run before left it/)
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'a task')
  refused(await check(r, { args: { ...r.args, base: r.head } }), /the args expect HEAD/)
  const moved = await check(r, { args: { ...r.args, base: r.head }, continues: true })
  assert.deepEqual(moved.reasons, [])
  assert.match(moved.notes.join('\n'), /past the args'/)
  // Everything else is still checked.
  refused(await check(r, { args: { ...r.args, branch: 'other' }, continues: true }), /expect branch "other"/)
})

// ---------- the clean tree, as the kit judges it ----------
// A kit script of one version, as an install leaves it: the script and the manifest beside it.
function kitScript(version: string): string {
  const dir = tmp('engine-kit-')
  const script = path.join(dir, 'sdd-task.js')
  fs.writeFileSync(script, "export const meta = {\n  name: 'sdd-task',\n}\n")
  fs.writeFileSync(path.join(dir, 'sdd-kit.json'), JSON.stringify({ version, scriptPaths: { 'sdd-task': script.split(path.sep).join('/') } }))
  return script
}

test('a kit of 1.7.2 or later judges a tree by content: an untracked file, a changed file and a staged-only change each refuse it, naming the path', async () => {
  for (const version of ['1.7.2', '1.7.7']) {
    const script = kitScript(version)
    const r = repo()
    assert.deepEqual((await check(r, { script })).reasons, [], 'a clean tree passes')
    // untracked
    fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
    refused(await check(r, { script }), /the tree is not clean: 1 path\(s\) changed or untracked, the first "stray\.txt"/)
    fs.rmSync(path.join(r.dir, 'stray.txt'))
    // a tracked file changed
    fs.writeFileSync(path.join(r.dir, 'README.md'), 'changed\n')
    refused(await check(r, { script }), /the tree is not clean: 1 path\(s\).*"README\.md"/)
    sh(r.dir, 'checkout', '--', 'README.md')
    // staged only: the index differs from HEAD and the working file is put back
    fs.writeFileSync(path.join(r.dir, 'README.md'), 'staged\n')
    sh(r.dir, 'add', 'README.md')
    fs.writeFileSync(path.join(r.dir, 'README.md'), 'a repo\n')
    assert.notEqual(sh(r.dir, 'status', '--porcelain'), '')
    refused(await check(r, { script }), /the tree is not clean: 1 path\(s\).*"README\.md"/)
    // the paths are counted once each, whatever lists them
    fs.writeFileSync(path.join(r.dir, 'README.md'), 'both\n')
    fs.writeFileSync(path.join(r.dir, 'other.txt'), 'x')
    refused(await check(r, { script }), /2 path\(s\)/)
  }
})

test('an older kit and a script of no kit keep the `git status` check, said as it was; a 1.7.2 kit takes the content check, and a continuing run notes it', async () => {
  // A tree that git status lists with its content unchanged (a line-ending restat) could not be made
  // with git 2.53 on this machine, however autocrlf and .gitattributes were set, so the two checks
  // are told apart by the form of what they name: `?? path` for status, the bare path for content.
  const r = repo()
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
  refused(await check(r, { script: kitScript('1.7.1') }), /the tree is not clean: 1 path\(s\) changed or untracked, the first "\?\? stray\.txt"/)
  refused(await check(r), /the first "\?\? stray\.txt"/)
  refused(await check(r, { script: kitScript('1.7.2') }), /the first "stray\.txt"/)
  // A dirty tree of a 1.7.2 kit is still a note, not a reason, for a run that continues another.
  const c = await check(r, { script: kitScript('1.7.2'), continues: true })
  assert.deepEqual(c.reasons, [])
  assert.match(c.notes.join('\n'), /the tree is not clean: 1 path\(s\).*"stray\.txt".*taken as the run before left it/)
})

test("Codex's room is checked against limits.json over the default, and a seat map over the file; a refusal names the fix", async () => {
  const r = repo()
  const full = { codexLimits: () => limits(NOW, 92, 60) }
  refused(await check(r, { seatMap: withCodex }, full), /five-hour window is at 92 percent, over 90, and the seat map names no fallback for Codex's seats \(limit 90, from the default; to change it: npm run engine -- room --set codex\.five-hour=93\)\. It resets at [^ ]+: add --wait to start now/)
  fs.writeFileSync(path.join(r.data, 'limits.json'), JSON.stringify({ codex: { fiveHourMax: 95 } }))
  assert.deepEqual((await check(r, { seatMap: withCodex }, full)).reasons, [], 'the file lets it past the default of 90')
  refused(await check(r, { seatMap: { ...withCodex, codex: { fiveHourMax: 91 } } }, full), /over 91, and the seat map names no fallback for Codex's seats \(limit 91, from the run's seat map; change it there\)\. It resets at [^ ]+: add --wait to start now/)
  fs.writeFileSync(path.join(r.data, 'limits.json'), '{damaged')
  refused(await check(r, { seatMap: withCodex }, full), /over 90, and the seat map names no fallback/)
})

// ---------- one call changed (a branch) ----------
const FALLBACK = { seat: 'claude', model: 'opus', effort: 'high' }
const toCodex = { seat: 'codex', model: 'm', effort: 'high' }

test("refused: Codex has no room and one changed call is on Codex: that call never falls back, though a fallback is named", async () => {
  const r = repo()
  const full = { codexLimits: () => limits(NOW, 95, 60) }
  const alone: SeatMap = { calls: { k1: toCodex }, codex: { fallback: FALLBACK } }
  const c = await check(r, { seatMap: alone }, full)
  refused(c, /five-hour window is at 95 percent, over 90, and the call this run changes is on Codex, which never goes to a fallback/)
  assert.deepEqual([c.fallback, c.seatMap, c.roomRefused?.map((x) => x.vendor)], [false, alone, ['codex']])
  refused(await check(r, { seatMap: { ...alone, rules: { review: toCodex } } }, full), /never goes to a fallback/)
  // A changed call on Claude holds up nothing: the other Codex seats go to the fallback as before.
  const other = await check(r, { seatMap: { ...alone, calls: { k1: { seat: 'claude', model: 'opus' } }, rules: { review: toCodex } } }, full)
  assert.deepEqual([other.reasons, other.fallback, other.seatMap.rules?.review], [[], true, FALLBACK])
})

test("giving Codex's seats to the fallback leaves a changed call where it is", () => {
  const got = swapSeats({ default: toCodex, rules: { a: toCodex }, calls: { k1: { ...toCodex, prompt: 'p' } } }, 'codex', FALLBACK)
  assert.deepEqual([got.default, got.rules, got.calls], [FALLBACK, { a: FALLBACK }, { k1: { ...toCodex, prompt: 'p' } }])
})

test('a changed call is checked as any seat is: signed out, with no program, no model, no such seat, or no room, the launch is refused', async () => {
  const r = repo()
  const room = { codexLimits: () => limits(NOW, 10, 10) }
  const seatMap: SeatMap = { calls: { k1: toCodex } }
  const passed = await check(r, { seatMap }, room)
  assert.deepEqual([passed.reasons, passed.codex?.ok, passed.sameVendor], [[], true, false])
  const signIn = { ...signedIn, proc: async (...args: Parameters<typeof signedIn.proc>) => (args[1][0] === 'login' ? { started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: 'Not logged in\n' } : signedIn.proc(...args)) }
  refused(await check(r, { seatMap }, { ...room, signIn }), /^Codex is signed out\. Run codex login/)
  refused(await check(r, { seatMap }, { ...room, cli: (s) => (s === 'codex' ? null : `/bin/${s}`) }), /the "codex" command-line program was not found/)
  refused(await check(r, { seatMap: { calls: { k1: { seat: 'codex' } } } }, room), /"the changed call k1" gives a seat to "codex" without naming a model/)
  refused(await check(r, { seatMap: { calls: { k1: { seat: 'gemini', model: 'm' } } } }, room), /"the changed call k1" names a seat that does not exist: "gemini"/)
  refused(await check(r, { seatMap }, { codexLimits: () => limits(NOW, 95, 10) }), /five-hour window is at 95 percent/)
})

test('a branch starts exactly at its commit, on a clean tree: another HEAD or a changed file is refused, where a run that continues only notes both', async () => {
  const r = repo()
  const at = r.head
  assert.deepEqual((await check(r, { at })).reasons, [])
  // The commit takes the place of the base the args name: that was the first run's.
  const based = { ...r.args, base: 'a'.repeat(40) }
  assert.deepEqual((await check(r, { at, args: based })).reasons, [])
  // A shorter name for the commit is not taken: the caller resolves it.
  refused(await check(r, { at: at.slice(0, 12) }), /starts at commit [0-9a-f]{12} and the checkout is at [0-9a-f]{40}/)
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'x')
  refused(await check(r, { at }), /the tree is not clean: 1 path.*stray\.txt/)
  refused(await check(r, { at, continues: true }), /the tree is not clean: 1 path.*stray\.txt/)
  sh(r.dir, 'add', '.')
  sh(r.dir, 'commit', '-q', '-m', 'one more')
  const now = sh(r.dir, 'rev-parse', 'HEAD')
  const off = new RegExp(`the branch starts at commit ${at} and the checkout is at ${now}`)
  refused(await check(r, { at }), off)
  refused(await check(r, { at, continues: true }), off)
  fs.writeFileSync(path.join(r.dir, 'stray.txt'), 'y')
  const plain = await check(r, { continues: true, args: { ...r.args, base: at } })
  assert.deepEqual([plain.reasons, plain.notes.length], [[], 2], 'a plain continue is as it was')
})

test('a local rule for a link has no slash at its end, one for a folder has, and neither is written twice', () => {
  const r = repo()
  const file = path.join(r.dir, '.git', 'info', 'exclude')
  const lines = () => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.startsWith('/kept'))
  assert.equal(excludeRun(r.dir, 'kept[1]', 'link'), '/kept\\[1]')
  assert.equal(excludeRun(r.dir, 'kept[1]', 'link'), null)
  assert.equal(excludeRun(r.dir, 'kept'), '/kept/')
  assert.equal(excludeRun(r.dir, 'kept'), null)
  assert.deepEqual(lines(), ['/kept\\[1]', '/kept/'])
  // A file is what git can take a link for.
  fs.writeFileSync(path.join(r.dir, 'kept[1]'), 'x')
  assert.equal(sh(r.dir, 'status', '--porcelain'), '')
})
