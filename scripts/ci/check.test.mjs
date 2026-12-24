import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { CHECKS, TEST_DIRS, junitProblem, pathChanged, runProcess, shouldRun } from './check.mjs'
import { root } from './lib.mjs'

const node = (code, ...args) => [process.execPath, '-e', code, ...args]
const collect = () => {
  const out = { text: '' }
  out.onData = (d) => (out.text += String(d))
  return out
}

test('no check goes through a shell: each one starts node itself or npm as a script of node', () => {
  for (const [name, check] of Object.entries(CHECKS)) {
    const argv = check.argv(['--base', 'HEAD^1'])
    const [file, second] = argv
    // Without npm's script to be found the fallback is npm itself, still without a shell.
    assert.ok(file === process.execPath || /^npm(\.cmd)?$/.test(file ?? ''), `${name}: ${file}`)
    if (file === process.execPath) assert.ok(second && !/^-c$|^\/c$/i.test(second), `${name}: ${second}`)
    for (const a of argv) assert.ok(!/^(cmd|cmd\.exe|sh|bash)$/i.test(a), `${name}: ${a}`)
  }
  assert.deepEqual(CHECKS.rules.argv(['--base', 'HEAD^1']).slice(-2), ['--base', 'HEAD^1'])
})

test('an argument reaches the program as it is: a caret, a percent sign, an ampersand and a space survive', async () => {
  const given = ['HEAD^1', '%PATH%', '&echo x', 'a b', '"q"']
  const got = collect()
  const r = await runProcess(node('console.log(JSON.stringify(process.argv.slice(1)))', ...given), { onData: got.onData, timeoutMs: 20_000 })
  assert.equal(r.code, 0, got.text)
  assert.deepEqual(JSON.parse(got.text.trim()), given)
})

test('a check that outlasts its time is ended and reported, not waited for', async () => {
  const started = Date.now()
  const got = collect()
  const r = await runProcess(node('setTimeout(() => {}, 60000)'), { onData: got.onData, timeoutMs: 500, graceMs: 5000 })
  assert.equal(r.timedOut, true)
  assert.notEqual(r.code, 0)
  assert.ok(Date.now() - started < 30_000, `took ${Date.now() - started} ms`)
})

test('a descendant that keeps the output pipe open after the process ended is given a grace time, then cut: the run fails and returns', async () => {
  // The parent starts a grandchild that inherits the pipe, and ends at once (unref: it does not wait for it; detached: on Windows node ends a non-detached child with its parent).
  const parent = "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit', detached: true }).unref(); console.log('parent done')"
  const started = Date.now()
  const got = collect()
  const r = await runProcess(node(parent), { onData: got.onData, timeoutMs: 20_000, graceMs: 400 })
  assert.match(got.text, /parent done/)
  assert.equal(r.stuck, true)
  assert.equal(r.code, 1)
  assert.ok(Date.now() - started < 3500, `took ${Date.now() - started} ms: it waited for the grandchild`)
})

test('a program that cannot start fails with the reason in the output', async () => {
  const got = collect()
  const r = await runProcess([path.join(os.tmpdir(), 'onetool-no-such-program-x')], { onData: got.onData, timeoutMs: 5000 })
  assert.equal(r.code, 1)
  assert.match(got.text, /could not start/)
})

// A throwaway repo to ask git about.
function withRepo(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-check-'))
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, stdio: 'pipe', encoding: 'utf8' })
  try {
    git('init', '-q')
    return fn(dir, git)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

test('the reducer renamed away counts as changed; untouched, it does not; a git failure is an error, not a skip', () => {
  withRepo((dir, git) => {
    fs.mkdirSync(path.join(dir, 'server', 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'server', 'src', 'reduce.ts'), Array.from({ length: 30 }, (_, i) => `export const rule${i} = ${i}\n`).join(''))
    fs.writeFileSync(path.join(dir, 'other.txt'), 'x\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'one')
    git('mv', 'server/src/reduce.ts', 'server/src/reducer.ts')
    git('commit', '-q', '-am', 'two')

    // The old question, `git diff --name-only`, names only where the file went.
    assert.ok(!git('diff', '--name-only', '-M', 'HEAD~1').split('\n').includes('server/src/reduce.ts'))
    assert.deepEqual(pathChanged('HEAD~1', 'server/src/reduce.ts', dir), { changed: true })
    assert.deepEqual(pathChanged('HEAD~1', 'other.txt', dir), { changed: false })

    fs.writeFileSync(path.join(dir, 'server', 'src', 'reduce.ts'), 'export const back = 1\n')
    assert.deepEqual(pathChanged('HEAD', 'server/src/reduce.ts', dir), { changed: true }, 'untracked')

    const bad = pathChanged('HEAD1', 'server/src/reduce.ts', dir)
    assert.match(bad.error ?? '', /failed/)
    assert.equal(bad.changed, undefined)
  })
})

test('the mutants check fails, rather than skips, when git cannot answer; it runs when forced', () => {
  const failed = shouldRun(CHECKS.mutants, ['--base', 'no-such-rev-HEAD1'])
  assert.equal(failed.run, false)
  assert.match(failed.error ?? '', /failed/)
  assert.deepEqual(shouldRun(CHECKS.mutants, ['--always']), { run: true, why: 'forced with --always' })
  assert.deepEqual(shouldRun(CHECKS.build, []), { run: true })
})

function junit(files, { name = 'junit.xml' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-junit-'))
  const file = path.join(dir, name)
  const cases = files.map((f) => `<testcase name="t" time="0.1" classname="test" file="${path.join(root, f)}"/>`).join('\n')
  fs.writeFileSync(file, `<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n${cases}\n</testsuites>\n`)
  return { file, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

test('a test run passes only with a readable report that has cases from every test folder', () => {
  const whole = junit(TEST_DIRS.map((d) => `${d}/a.test.x`))
  const partial = junit(['server/test/a.test.ts', 'engine/test/b.test.ts'])
  const empty = junit([])
  const junk = junit([])
  fs.writeFileSync(junk.file, 'not xml at all')
  try {
    assert.equal(junitProblem(whole.file), '')
    assert.match(junitProblem(partial.file), /no test cases from scripts\/ci/)
    assert.match(junitProblem(empty.file), /no test cases/)
    assert.match(junitProblem(junk.file), /no test cases/)
    assert.match(junitProblem(path.join(os.tmpdir(), 'onetool-no-such-junit.xml')), /no junit report was written/)
    assert.match(junitProblem(partial.file), /records\/test/, 'the records tests are one of the folders a passing run must have reported')
    assert.match(junitProblem(partial.file), /conductor\/test/, 'the conductor tests are one of the folders a passing run must have reported')
    assert.match(junitProblem(partial.file), /wire\/test/, 'the wire tests are one of the folders a passing run must have reported')
    assert.match(junitProblem(partial.file), /compare\/test/, 'the compare tests are one of the folders a passing run must have reported')
    assert.match(junitProblem(partial.file), /check\/test/, 'the check tests are one of the folders a passing run must have reported')
    assert.match(junitProblem(partial.file), /atlas\/test/, 'the atlas tests are one of the folders a passing run must have reported')
    assert.match(junitProblem(partial.file), /talk\/test/, 'the conversations\' tests are one of the folders a passing run must have reported')
    assert.equal(junitProblem(partial.file, ['server/test', 'engine/test']), '')
  } finally {
    for (const j of [whole, partial, empty, junk]) j.done()
  }
})
