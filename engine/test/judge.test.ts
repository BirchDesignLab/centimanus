import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { commandEnv, commandProblem, idsIn, judge, looksSecret, plainName, runCommand, trackedMark } from '../src/judge.ts'
import type { Judged, JudgeOptions } from '../src/judge.ts'
import { killTree } from '../src/seats/proc.ts'
import { fixture, sh, tmp } from './helpers.ts'

// Every command here is Node itself, in a throwaway checkout. `node --test` runs for real.

// Node would take a test run inside this one for a part of it.
const { NODE_TEST_CONTEXT: _, NODE_OPTIONS: __, ...from } = process.env
const NODE = 'node --test --test-reporter=junit {files}'
const TO_FILE = 'node --test --test-reporter=junit --test-reporter-destination={report} {files}'

const checkout = (files: Record<string, string> = {}): string => {
  const dir = tmp('engine-judge-')
  sh(dir, 'init', '-q', '-b', 'main', '.')
  fs.writeFileSync(path.join(dir, 'README.md'), 'a repo\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'init')
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
  return dir
}
const HEAD = "import test, { describe } from 'node:test'\nimport assert from 'node:assert/strict'\n"
const run = (cwd: string, over: Partial<JudgeOptions> = {}): Promise<Judged> => judge({ command: NODE, checks: [{ id: 'D1.1', file: 'a.pair.test.mjs' }], cwd, scratch: tmp('engine-scratch-'), timeoutMs: 60_000, from, ...over })
const words = (j: Judged): Record<string, string> => Object.fromEntries(j.checks.map((c) => [c.id, c.word]))
const ids = (file: string, ...all: string[]): Array<{ id: string; file: string }> => all.map((id) => ({ id, file }))

// A script that writes a kept report, with what may be done to it, and ends with a code.
const writes = (name: string, code: number, then = ''): Record<string, string> => ({
  'write.mjs': `import fs from 'node:fs'\nconst to = process.argv[2]\nconst text = fs.readFileSync(${JSON.stringify(fixture(`junit/${name}`))}, 'utf8')\nfs.writeFileSync(to, text)\n${then}\nprocess.exitCode = ${code}\n`,
})
const WRITES = 'node write.mjs {report} {files}'

// ---------- each word, by real runs of node ----------
const WORDS = `${HEAD}
test('D1.1 a pass', () => {})
test('D1.2 its own assertion', () => assert.equal('ok', 'refused', 'D1.2: an empty name is refused; got "ok"'))
test('D1.3 a crash', () => { (undefined).x })
test('D1.4 skipped', { skip: true }, () => {})
test('D1.5 another assertion', () => assert.equal(1, 2, 'D1.2: not mine'))
test('D1.6 not today', { todo: true }, () => assert.fail('D1.6: later'))
describe('group', () => { test('D1.7 in a group', () => assert.fail('\\u001b[31mD1.7:\\u001b[0m red\\nand more')) })
test('D1.8 in parts', async (t) => { await t.test('one', () => {}) })
test('it says D1.9 further on', () => {})
test('D1.10 the second line', () => assert.fail('no\\nD1.10: here'))
`

test('each check has its own word, from what node says of it, on standard output and in a file', async () => {
  const cwd = checkout({ 'a.pair.test.mjs': WORDS })
  const checks = ids('a.pair.test.mjs', 'D1.1', 'D1.2', 'D1.3', 'D1.4', 'D1.5', 'D1.6', 'D1.7', 'D1.8', 'D1.9', 'D1.10')
  for (const command of [NODE, TO_FILE]) {
    const got = await run(cwd, { command, checks })
    assert.equal(got.unknown, null)
    assert.equal(got.exit, 1)
    assert.deepEqual(words(got), { 'D1.1': 'pass', 'D1.2': 'failed', 'D1.3': 'broke', 'D1.4': 'did not run', 'D1.5': 'broke', 'D1.6': 'did not run', 'D1.7': 'failed', 'D1.8': 'did not run', 'D1.9': 'did not run', 'D1.10': 'broke' })
    const said = Object.fromEntries(got.checks.map((c) => [c.id, c.said]))
    assert.equal(said['D1.1'], null)
    assert.match(String(said['D1.2']), /^D1\.2: an empty name is refused; got "ok"/)
    assert.equal(said['D1.7'], 'D1.7: red\nand more')
    assert.match(String(said['D1.8']), /on a group of tests/)
    assert.match(String(said['D1.9']), /no test with its id/)
    assert.deepEqual(got.checks.map((c) => c.file), ['a.pair.test.mjs', 'a.pair.test.mjs', 'a.pair.test.mjs', 'a.pair.test.mjs', 'a.pair.test.mjs', 'a.pair.test.mjs', 'a.pair.test.mjs', null, null, 'a.pair.test.mjs'])
  }
})

test('all pass; a file that cannot be loaded, or that ends before its checks, is no pass of theirs', async () => {
  const cwd = checkout({
    'a.pair.test.mjs': `${HEAD}test('D1.1 a pass', () => {})\n`,
    't/b.pair.test.mjs': `import './not-there.mjs'\n${HEAD}test('D2.1 never', () => {})\n`,
    't/c.pair.test.mjs': `${HEAD}test('D3.1 ends it all', () => process.exit(0))\ntest('D3.2 never', () => {})\n`,
  })
  const good = await run(cwd)
  assert.deepEqual([words(good), good.exit, good.unknown, good.unended], [{ 'D1.1': 'pass' }, 0, null, null])
  const some = await run(cwd, { checks: [...ids('a.pair.test.mjs', 'D1.1'), ...ids('t/b.pair.test.mjs', 'D2.1')] })
  assert.deepEqual(words(some), { 'D1.1': 'pass', 'D2.1': 'did not run' })
  assert.match(String(some.others[0]?.name), /b\.pair\.test\.mjs/)
  // Node ends with 0 here and says that the file passed.
  const ended = await run(cwd, { checks: ids('t/c.pair.test.mjs', 'D3.1', 'D3.2') })
  assert.deepEqual([ended.exit, words(ended)], [0, { 'D3.1': 'did not run', 'D3.2': 'did not run' }])
})

test('an id twice, and one test with two ids, say nothing of any check', async () => {
  const cwd = checkout({ 'a.pair.test.mjs': `${HEAD}test('D1.1 one', () => {})\ntest('D1.1 two', () => {})\ntest('D1.2 x', () => {})\n`, 'b.pair.test.mjs': `${HEAD}test('D1.1 x > D1.2 y', () => {})\n` })
  const twice = await run(cwd, { checks: ids('a.pair.test.mjs', 'D1.1', 'D1.2') })
  assert.deepEqual(words(twice), { 'D1.1': 'not known', 'D1.2': 'not known' })
  assert.match(String(twice.unknown), /D1\.1 is in the report twice/)
  assert.match(String((await run(cwd, { checks: ids('b.pair.test.mjs', 'D1.1', 'D1.2') })).unknown), /ids of D1\.1 and D1\.2/)
})

test('an exit code that the report does not bear out says nothing of any check', async () => {
  const cwd = checkout({
    'good.pair.test.mjs': `${HEAD}test('D1.1 a pass', () => {})\n`,
    'bad.pair.test.mjs': `${HEAD}test('D1.1 a fail', () => assert.fail('D1.1: no'))\n`,
    'late.pair.test.mjs': `${HEAD}test('D1.1 a pass', () => {})\ntest('something else', () => assert.fail('x'))\n`,
    'lie.mjs': "import { spawnSync } from 'node:child_process'\nspawnSync(process.execPath, ['--test', '--test-reporter=junit', process.argv[3]], { stdio: 'inherit' })\nprocess.exitCode = Number(process.argv[2])\n",
  })
  for (const [file, code, why] of [['bad', 0, /ended with 0, and its report has failures \(1\)/], ['good', 3, /ended with 3, and its report has no failure/], ['late', 1, /every check passed: "something else" failed/]] as const) {
    const got = await run(cwd, { command: `node lie.mjs ${code} {files}`, checks: ids(`${file}.pair.test.mjs`, 'D1.1') })
    assert.equal(got.checks[0]?.word, 'not known', file)
    assert.match(String(got.unknown), why)
  }
})

// ---------- pytest and vitest, by kept reports ----------
test('a report of pytest gives each check its word and its file; one file that cannot be loaded, and none ran', async () => {
  const cwd = checkout({ 'tests/test_slug_pair.py': '', 'tests/test_broken_pair.py': '', ...writes('pytest.xml', 1) })
  const checks = ids('tests/test_slug_pair.py', 'D1.1', 'D1.2', 'D1.3', 'D1.4', 'D1.5', 'D1.6', 'D1.8', 'D1.9')
  const got = await run(cwd, { command: WRITES, checks })
  assert.equal(got.unknown, null)
  assert.deepEqual(words(got), { 'D1.1': 'pass', 'D1.2': 'failed', 'D1.3': 'broke', 'D1.4': 'did not run', 'D1.5': 'broke', 'D1.6': 'did not run', 'D1.8': 'failed', 'D1.9': 'did not run' })
  assert.deepEqual(got.checks.map((c) => c.file !== null), [true, true, true, true, true, false, true, true])
  fs.writeFileSync(path.join(cwd, 'write.mjs'), writes('pytest-broken.xml', 2)['write.mjs'] as string)
  const none = await run(cwd, { command: WRITES, checks })
  assert.equal(none.unknown, null)
  assert.deepEqual([...new Set(none.checks.map((c) => c.word))], ['did not run'])
  assert.deepEqual(none.others, [{ name: 'tests.test_broken_pair', said: 'collection failure' }])
})

test('a report in the form of vitest gives each check its word and its file', async () => {
  const cwd = checkout({ 'src/slug.pair.test.ts': '', ...writes('vitest.xml', 1) })
  const got = await run(cwd, { command: WRITES, checks: ids('src/slug.pair.test.ts', 'D1.1', 'D1.2', 'D1.3', 'D1.4', 'D9.9') })
  assert.equal(got.unknown, null)
  assert.deepEqual(words(got), { 'D1.1': 'pass', 'D1.2': 'failed', 'D1.3': 'broke', 'D1.4': 'did not run', 'D9.9': 'did not run' })
  assert.equal(got.checks[0]?.file, 'src/slug.pair.test.ts')
})

test('a result out of another file than the check\'s own says nothing', async () => {
  // Another test of the project has the name of a check, and the command runs more than it was given.
  const cwd = checkout({ 'a.pair.test.mjs': HEAD, 'own.test.mjs': `${HEAD}test('D1.1 mine', () => {})\n` })
  const got = await run(cwd, { command: `${NODE} own.test.mjs` })
  assert.equal(got.checks[0]?.word, 'not known')
  assert.match(String(got.unknown), /D1\.1 is of another file than a\.pair\.test\.mjs/)
  // The same where only a class name tells it.
  const py = checkout({ 'tests/test_slug_pair.py': '', 'tests/test_other_pair.py': '', ...writes('pytest.xml', 1) })
  assert.match(String((await run(py, { command: WRITES, checks: ids('tests/test_other_pair.py', 'D1.1') })).unknown), /another file/)
  // Where the report does not tell, the word stands and the file is null.
  const mute = checkout({ 'a.pair.test.mjs': '', 'write.mjs': "import fs from 'node:fs'\nfs.writeFileSync(process.argv[2], '<testsuite><testcase name=\"D1.1 x\" classname=\"gone.Test\"/></testsuite>')\n" })
  assert.deepEqual((await run(mute, { command: WRITES })).checks, [{ id: 'D1.1', word: 'pass', said: null, file: null }])
})

test('an <error> is never a check that failed, whatever it says', async () => {
  const cwd = checkout({ 'a.pair.test.mjs': '', 'write.mjs': "import fs from 'node:fs'\nconst e = process.argv[3]\nfs.writeFileSync(process.argv[2], `<testsuite><testcase name=\"D1.1 x\"><${e} message=\"D1.1: no\"/></testcase></testsuite>`)\nprocess.exitCode = 1\n" })
  for (const [element, word] of [['error', 'broke'], ['failure', 'failed']]) assert.equal((await run(cwd, { command: `node write.mjs {report} ${element} {files}` })).checks[0]?.word, word)
})

// ---------- a report that is none ----------
test('a report that is not there, is old, is half, is a folder, is too long or in another encoding', async () => {
  const cases: Array<[string, string, RegExp]> = [
    ['not there', 'fs.rmSync(to)', /not written/],
    ['old', 'const t = Date.now() / 1000 - 60\nfs.utimesSync(to, t, t)', /older than this run/],
    ['half', 'fs.truncateSync(to, 900)', /breaks off/],
    ['a folder', 'fs.rmSync(to)\nfs.mkdirSync(to)', /not a file/],
    ['too long', "fs.appendFileSync(to, ' '.repeat(8 * 1024 * 1024))", /over 8388608 bytes/],
    ['Latin-1', "fs.writeFileSync(to, text.replace('D1_1_passes', 'D1_1_\\u00e9'), 'latin1')", /not UTF-8/],
    ['UTF-16', "fs.writeFileSync(to, '\\ufeff' + text, 'utf16le')", /not UTF-8/],
  ]
  for (const [name, then, why] of cases) {
    const cwd = checkout({ 'tests/test_slug_pair.py': '', ...writes('pytest.xml', 1, then) })
    const got = await run(cwd, { command: WRITES, checks: ids('tests/test_slug_pair.py', 'D1.1') })
    assert.equal(got.checks[0]?.word, 'not known', name)
    assert.match(String(got.unknown), why, name)
  }
  const said = await run(checkout({ 'a.pair.test.mjs': '' }), { command: 'node -e 0 {files}' })
  assert.match(String(said.unknown), /no report was printed/)
})

// ---------- a command that does not end by itself ----------
const gone = async (pid: number): Promise<void> => {
  for (const until = Date.now() + 30_000; Date.now() < until; await sleep(50)) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
  }
  assert.fail(`process ${pid} is still there`)
}
const HANGS = `${HEAD}import fs from 'node:fs'\nfs.writeFileSync('pid.part', String(process.pid))\nfs.renameSync('pid.part', 'pid')\ntest('D1.1 a pass', () => {})\nsetInterval(() => {}, 1000)\n`
const pidOf = async (cwd: string): Promise<number> => {
  while (!fs.existsSync(path.join(cwd, 'pid'))) await sleep(20)
  return Number(fs.readFileSync(path.join(cwd, 'pid'), 'utf8'))
}

test('a run past its time is ended with all it started, and says nothing of any check', { skip: process.platform !== 'win32' && 'a tree is ended whole on Windows alone' }, async () => {
  const cwd = checkout({ 'a.pair.test.mjs': HANGS })
  const pid = pidOf(cwd)
  const got = await run(cwd, { proc: { overdue: pid, endWaitMs: 30_000 } })
  assert.deepEqual([got.checks[0]?.word, got.unended], ['not known', null])
  assert.match(String(got.unknown), /not over after 60 seconds and was ended/)
  await gone(await pid)
})

test('a process that would not end is said by its number', async () => {
  const cwd = checkout({ 'a.pair.test.mjs': HANGS })
  const pid = pidOf(cwd)
  let shell = 0
  const got = await run(cwd, { onStart: (p) => { shell = p }, proc: { overdue: pid, endWaitMs: 50, kill: () => {} } })
  try {
    assert.deepEqual([got.checks[0]?.word, got.unended], ['not known', shell])
    assert.match(String(got.unknown), new RegExp(`process ${shell}, or something it started, would not go`))
  } finally {
    killTree(shell)
    if (process.platform !== 'win32') killTree(await pid)
    await gone(await pid)
  }
})

test('nine megabytes of output end it while they come; asked to end, it says so', async () => {
  const cwd = checkout({ 'a.pair.test.mjs': '', 'big.mjs': "const mb = 'x'.repeat(1024 * 1024)\nfor (let i = 0; i < 9; i++) process.stdout.write(mb)\nsetInterval(() => {}, 1000)\n" })
  const got = await run(cwd, { command: 'node big.mjs {files}' })
  assert.equal(got.checks[0]?.word, 'not known')
  assert.match(String(got.unknown), /printed more than 8388608 bytes and was ended/)
  const stop = new AbortController()
  const ended = await run(cwd, { command: 'node -e "setInterval(() => {}, 1000)" {files}', signal: stop.signal, onStart: () => stop.abort() })
  assert.match(String(ended.unknown), /was asked to end it/)
})

// ---------- the same files after as before ----------
test('a run that changes what git tracks, or a sealed file, says nothing of any check', async () => {
  const pass = `${HEAD}import fs from 'node:fs'\nimport { execFileSync } from 'node:child_process'\n`
  for (const [name, act] of [['a tracked file', "fs.appendFileSync('README.md', 'x')"], ['the index', "execFileSync('git', ['add', 'a.pair.test.mjs'])"]] as const) {
    const cwd = checkout({ 'a.pair.test.mjs': `${pass}test('D1.1 a pass', () => { ${act} })\n` })
    const got = await run(cwd)
    assert.equal(got.checks[0]?.word, 'not known', name)
    assert.match(String(got.unknown), /changed what git tracks/, name)
  }
  // A new file that git does not track is no change: a cache, a build's output.
  const cwd = checkout({ 'a.pair.test.mjs': `${pass}test('D1.1 a pass', () => { fs.writeFileSync('new.txt', 'x') })\n` })
  fs.appendFileSync(path.join(cwd, 'README.md'), 'a change that was there before\n')
  assert.deepEqual(words(await run(cwd)), { 'D1.1': 'pass' })

  let asked = 0
  const late = await run(cwd, { held: () => (++asked === 2 ? 'a.pair.test.mjs is not what was sealed' : null) })
  assert.deepEqual([asked, late.checks[0]?.word, late.unknown], [2, 'not known', 'after the run a.pair.test.mjs is not what was sealed'])
  let started = false
  const early = await run(cwd, { held: () => 'a.pair.test.mjs is not what was sealed', onStart: () => { started = true } })
  assert.deepEqual([started, early.unknown], [false, 'it was not started: a.pair.test.mjs is not what was sealed'])
  assert.match(String((await run(tmp())).unknown), /not started: git could not say/)
})

test('the mark of tracked files changes with a second change to a file that was changed already', () => {
  const cwd = checkout()
  const marks = [trackedMark(cwd)]
  for (const text of ['one\n', 'two\n']) {
    fs.writeFileSync(path.join(cwd, 'README.md'), text)
    marks.push(trackedMark(cwd))
  }
  assert.equal(new Set(marks).size, 3)
  assert.ok(marks.every((m) => m !== null))
})

// ---------- the command and its environment ----------
test("the engine puts in the files and the report's place alone, also where that has a space in it", async () => {
  const cwd = checkout({ 'a.pair.test.mjs': '', 't/b.pair.test.mjs': '', 'argv.mjs': "import fs from 'node:fs'\nconsole.error(JSON.stringify(process.argv.slice(2)))\nfs.writeFileSync(process.argv[3].slice(6), '<testsuites/>')\n" })
  const scratch = path.join(tmp(), 'a & b')
  fs.mkdirSync(scratch)
  const got = await run(cwd, { command: 'node argv.mjs "a \'b\' c" --out={report} {files} {FILES}', scratch, checks: [...ids('a.pair.test.mjs', 'D1.1', 'D1.2'), ...ids('t/b.pair.test.mjs', 'D2.1')] })
  assert.equal(got.unknown, null)
  const argv = JSON.parse(got.tail) as string[]
  assert.deepEqual([argv[0], ...argv.slice(2)], ["a 'b' c", 'a.pair.test.mjs', 't/b.pair.test.mjs', '{FILES}'])
  assert.equal(path.dirname(path.dirname(fs.realpathSync.native(String(argv[1]).slice(6)))), fs.realpathSync.native(scratch))
  const odd = path.join(tmp(), 'a%b')
  fs.mkdirSync(odd)
  assert.match(String((await run(cwd, { command: WRITES, scratch: odd })).unknown), /place cannot be put into a command/)
})

test('a name that a shell could read otherwise, and ids that are none, never get into a command', async () => {
  for (const file of ['a b.mjs', 'a;b.mjs', '-e.mjs', 't/--x.mjs', 'a$b.mjs', 'a%b%.mjs', 'ä.mjs', '']) {
    assert.equal(plainName(file), false, file)
    await assert.rejects(run(tmp(), { checks: ids(file, 'D1.1') }), /cannot be put into a command/)
  }
  for (const checks of [[], ids('a.mjs', 'D1'), ids('a.mjs', 'D1.1', 'D1.1'), ids('a.mjs', 'x')]) await assert.rejects(run(tmp(), { checks }), /not the ids of checks/)
})

test('a command that cannot be run is refused with its reason', () => {
  assert.equal(commandProblem(NODE, 'check'), null)
  assert.equal(commandProblem('npx vitest run --reporter=junit --outputFile={report} {files}', 'check'), null)
  assert.equal(commandProblem('node -e "it\'s" && npm run build', 'build'), null)
  assert.match(String(commandProblem(' ', 'build')), /empty/)
  assert.match(String(commandProblem('npm test', 'check')), /must hold \{files\}/)
  assert.match(String(commandProblem('npm test {files} {files}', 'check')), /must hold \{files\} once/)
  assert.match(String(commandProblem('x {files} {report} {report}', 'check')), /\{report\} once/)
  assert.match(String(commandProblem('x {files} --out="{report}"', 'check')), /\{report\} stands in quotes/)
  assert.match(String(commandProblem("x '{files}'", 'check')), /\{files\} stands in quotes/)
  assert.match(String(commandProblem('x\ny {files}', 'check')), /one line/)
  assert.match(String(commandProblem('build {files}', 'build')), /for --check alone/)
  assert.match(String(commandProblem('%HOME%\\x {files}', 'check', true)), /percent signs/)
  assert.equal(commandProblem('x --cover=80% {files}', 'check', true), null)
})

test('what looks like a key or a token is taken out by its name, and its value is never read', () => {
  const secret = ['GITHUB_TOKEN', 'GH_TOKEN', 'npm_config_//registry.npmjs.org/:_authToken', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'STRIPE_KEY', 'DB_PASSWORD', 'PGPASSFILE_PASS', 'GITLAB_PAT', 'SSH_AUTH_SOCK', 'SESSION_COOKIE', 'GOOGLE_APPLICATION_CREDENTIALS', 'MY_JWT', 'SSHKEYS', 'MYSQL_PWD', 'AZURE_STORAGE_CONNECTION_STRING', 'DbConnectionString']
  const plain = ['PATH', 'Path', 'PWD', 'OLDPWD', 'HOME', 'USERPROFILE', 'KEYBOARD_LAYOUT', 'PATHEXT', 'COMPUTERNAME', 'AUTHOR', 'PASSED', 'CENTIMANUS_DATA', 'PATTERN']
  for (const k of secret) assert.equal(looksSecret(k), true, k)
  for (const k of plain) assert.equal(looksSecret(k), false, k)
  const addresses = { DATABASE_URL: 'postgres://me:word@db.local/shop', CACHE: 'see redis://:word@host' }
  const kept = { REGISTRY: 'https://registry.local:4873/@scope/a', MAIL: 'mailto:me@example.invalid', SITE: 'https://me@example.invalid/' }
  const all: NodeJS.ProcessEnv = { PATH: '/bin', CLAUDE_CODE_ENTRYPOINT: 'cli', ...addresses, ...kept }
  for (const k of secret) Object.defineProperty(all, k, { enumerable: true, get: () => { throw new Error(`read ${k}`) } })
  const got = commandEnv(all)
  assert.deepEqual(got.env, { PATH: '/bin', ...kept })
  assert.deepEqual(got.taken, ['CLAUDE_CODE_ENTRYPOINT', ...Object.keys(addresses), ...secret].sort())
})

test('the command itself gets none of them, and its exit code comes back', async () => {
  const cwd = tmp()
  const got = await runCommand(`node -e "console.log(JSON.stringify([process.env.GITHUB_TOKEN, process.env.KEPT])); process.exitCode = 7"`, { cwd, timeoutMs: 60_000, from: { ...from, GITHUB_TOKEN: 'made-up', KEPT: 'yes' } })
  assert.deepEqual([got.why, got.exit, got.unended, JSON.parse(got.stdout)], [null, 7, null, [null, 'yes']])
  const missing = await runCommand('no-such-command-here', { cwd, timeoutMs: 60_000, from })
  assert.equal(missing.why, null)
  assert.notEqual(missing.exit, 0)
  assert.match(missing.tail, /no-such-command-here/)
  assert.match(String((await runCommand('x', { cwd: path.join(cwd, 'gone'), timeoutMs: 60_000, from })).why), /could not be started/)
})

test("an id counts only where a test's name begins with it", () => {
  assert.deepEqual(['D1.1 x', 'D1.1', 'd1.1: x', 'test_D1_1_x', 'test D1.1', 'testD1_1', 'a > b > D1.1 x', 'D1.1 x > D1.2 y', 'D12.10_x'].map(idsIn), [['D1.1'], ['D1.1'], ['D1.1'], ['D1.1'], ['D1.1'], ['D1.1'], ['D1.1'], ['D1.1', 'D1.2'], ['D12.10']])
  for (const name of ['x D1.1', 'D1.1.2 x', 'D1.1a', 'D1', 'AD1.1', 'test_x[D1.1]', 'latest D1.1']) assert.deepEqual(idsIn(name), [], name)
})
