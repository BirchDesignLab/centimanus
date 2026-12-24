// The split of the test runs, and the check that the shards together ran every test file once. The
// last tests run the real scripts in a small made-up repo, shards and all.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { shardAsked, shardOf } from './check.mjs'
import { root } from './lib.mjs'
import { SHARDS, SPLIT, TEST_DIRS, holdLists, inventory, listOf, outsideTheGlobs, readLists, repoFiles, summarize } from './shards.mjs'

const FILES = ['a/test/one.test.ts', 'a/test/two.test.ts', 'b/test/one.test.ts', 'b/test/two.test.ts']
const DIRS = ['a/test', 'b/test']

/** A whole set of lists over FILES, every second file to each shard. */
const lists = () =>
  Object.entries(SPLIT).flatMap(([check, temp]) =>
    Array.from({ length: SHARDS }, (_, s) => ({ check, temp, shard: s + 1, of: SHARDS, attempt: 1, files: FILES.filter((_, i) => i % SHARDS === s).map((file) => ({ file, cases: 3, skipped: 0, ms: 5 })) })),
  )
const hold = (all, options) => holdLists(all.map((l, i) => ({ name: `list-${i}`, text: typeof l === 'string' ? l : JSON.stringify(l) })), FILES, { dirs: DIRS, ...options })

test('lists that hold every file once, in both runs, pass with nothing to say', () => {
  const r = hold(lists())
  assert.deepEqual([r.problems, r.notes], [[], []])
  assert.match(summarize(r, FILES), /held/)
})

test('a shard with no list fails by its name, whichever one it is, and the command to run it is said', () => {
  for (let gone = 0; gone < SHARDS * 2; gone++) {
    const all = lists()
    const [{ check, shard }] = all.splice(gone, 1)
    const { problems } = hold(all)
    assert.ok(problems.includes(`${check}: no list from shard ${shard} of ${SHARDS}. To run it: node scripts/ci/check.mjs ${check} --shard ${shard}`), problems.join('\n'))
  }
  assert.equal(hold([]).problems.length, SHARDS * 2)
})

test('two lists that say they are the same shard fail, and so do their files', () => {
  const all = lists()
  const { problems } = hold([...all, all[0]])
  assert.ok(problems.includes(`test: 2 lists say they are shard 1 of ${SHARDS}`))
  assert.ok(problems.includes('test: a/test/one.test.ts ran 2 times, in shards 1 and 1'))
})

test('a list of another split, another shard or another place for TEMP does not count, so its shard is missing', () => {
  for (const [change, says] of [
    [{ of: SHARDS + 1 }, /split into 3, not 2/],
    [{ shard: SHARDS + 1 }, /no shard 3 of 2/],
    [{ shard: 0 }, /no shard 0 of 2/],
    [{ temp: SPLIT['test-short-temp'] }, /TEMP is on a short name/],
    [{ check: 'build' }, /no test run that is split/],
    [{ check: 'toString' }, /no test run that is split/],
  ]) {
    const all = lists()
    Object.assign(all[0], change)
    const { problems } = hold(all)
    assert.match(problems[0], says)
    assert.ok(problems.some((p) => p.startsWith(`test: no list from shard 1 of ${SHARDS}`)), problems.join('\n'))
  }
})

test('a list that is empty, cut short, or names no file or no count does not count', () => {
  const [first, ...rest] = lists()
  const cut = JSON.stringify(first).slice(0, -9)
  for (const bad of ['', cut, 'null', '[]', { ...first, files: [] }, { ...first, files: [{ file: 'a/test/one.test.ts' }] }, { ...first, files: [{ file: 'a/test/one.test.ts', cases: -1, skipped: 0 }] }]) {
    const { problems } = hold([bad, ...rest])
    assert.match(problems[0] ?? '', /^the list list-0 does not count: /)
    assert.ok(problems.some((p) => /no list from shard 1/.test(p)))
  }
})

test('a file in no shard fails, a file in two shards fails, and so does one that npm test does not run', () => {
  const none = lists()
  none[0].files.pop()
  assert.deepEqual(hold(none).problems, ['test: b/test/one.test.ts ran in no shard'])

  const two = lists()
  two[1].files.push(two[0].files[0])
  assert.deepEqual(hold(two).problems, ['test: a/test/one.test.ts ran 2 times, in shards 1 and 2'])

  const other = lists()
  other[2].files.push({ file: 'c/test/new.test.ts', cases: 1, skipped: 0, ms: 1 })
  assert.deepEqual(hold(other).problems, ['test-short-temp: c/test/new.test.ts ran and is no file of npm test'])
})

test('one shard may lack a test folder, but a folder with no case in any shard fails', () => {
  const all = lists()
  const every = all.slice(0, 2).flatMap((l) => l.files)
  all[0].files = every.filter((f) => f.file.startsWith('a/'))
  all[1].files = every.filter((f) => f.file.startsWith('b/'))
  assert.deepEqual(hold(all).problems, [])
  for (const f of all[1].files) f.cases = 0
  assert.deepEqual(hold(all).problems, ['test: no test case ran from b/test'])
})

test('a file with no case, or with every case skipped, is shown and does not fail, and so is a count that differs between the runs', () => {
  const all = lists()
  all[0].files[0].cases = 0
  all[1].files[0].skipped = 3
  const r = hold(all)
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.notes, ['test: a/test/one.test.ts ran with no case in it', 'test: a/test/two.test.ts ran with all 3 of its cases skipped', 'a/test/one.test.ts: 0 cases in test, 3 in test-short-temp'])
  assert.match(summarize(r, FILES), /worth a look/)
})

test('a test file outside the globs of npm test is found, unless its folder is run by hand', () => {
  assert.deepEqual(outsideTheGlobs(['a/test/one.test.ts', 'new/test/x.test.ts', 'new/x_test.mjs', 'scripts/probes/y.test.mjs', 'scripts/test-short-temp.mjs', 'a/test/helpers.ts'], FILES), ['new/test/x.test.ts', 'new/x_test.mjs'])
  assert.deepEqual(hold(lists(), { outside: ['new/test/x.test.ts'] }).problems, ['new/test/x.test.ts is named as a test and no glob of npm test matches it, so nothing runs it'])
  assert.match(holdLists([], []).problems[0], /match no file/)
})

test('every test file of this repo is one npm test runs, and every test folder has some', () => {
  const wanted = inventory()
  assert.deepEqual(outsideTheGlobs(repoFiles(), wanted), [])
  for (const d of TEST_DIRS) assert.ok(wanted.some((f) => f.startsWith(`${d}/`)), d)
})

test('a test check takes one shard that there is, or nothing; anything else is refused, never run as the whole suite', () => {
  assert.deepEqual(shardAsked('test', []), {})
  assert.deepEqual(shardAsked('test-short-temp', ['--shard', '2']), { shard: 2 })
  assert.deepEqual(shardAsked('rules', ['--base', 'HEAD^1']), {})
  for (const bad of [['--shard'], ['--shard', '0'], ['--shard', String(SHARDS + 1)], ['--shard', '1.0'], ['--shard', ''], ['--shard', '1/2'], ['--shards', '1'], ['--shard', '1', '2'], ['--all']]) assert.match(shardAsked('test', bad).error ?? '', /takes --shard/, bad.join(' '))
})

test('a shard runs the command of the whole check, and each writes files of its own', () => {
  const all = Object.keys(SPLIT).flatMap((name) => Array.from({ length: SHARDS }, (_, i) => shardOf(name, i + 1)))
  for (const key of ['key', 'junit', 'ran', 'list', 'title']) assert.equal(new Set(all.map((c) => c[key])).size, all.length, key)
  assert.match(all[0].env.NODE_OPTIONS, new RegExp(`--test-shard=1/${SHARDS}$`))
})

test('a list cannot be made of nothing, or of lines that are not the reporter\'s', () => {
  assert.throws(() => listOf('test', 1, ''), /no test file that ran/)
  assert.throws(() => listOf('test', 1, 'not json\n'))
  const made = listOf('test', 1, `${JSON.stringify({ file: path.join(root, 'b', 'x.test.ts'), cases: 2, skipped: 1, ms: 3 })}\n`)
  assert.deepEqual(made.files, [{ file: 'b/x.test.ts', cases: 2, skipped: 1, ms: 3 }])
  assert.deepEqual([made.check, made.temp, made.shard, made.of], ['test', 'as it is', 1, SHARDS])
})

// A small repo with the real scripts in it and one test file in most folders, so the shards run in
// about a second each.
let world = ''
const write = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(world, file)), { recursive: true })
  fs.writeFileSync(path.join(world, file), text)
}
const PASSES = "import { test } from 'node:test'\ntest('passes', () => {})\ntest('is skipped', { skip: true }, () => {})\n"

// What this test's own runner and GitHub put in the environment is not the small repo's.
function runIn(args, scale = '') {
  const env = { ...process.env, CENTIMANUS_CI_WATCHDOG_SCALE: scale }
  for (const k of Object.keys(env)) if (/^(GITHUB_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|npm_)/.test(k)) delete env[k]
  const r = spawnSync(process.execPath, args, { cwd: world, env, encoding: 'utf8', windowsHide: true, timeout: 50_000 })
  assert.equal(r.error, undefined)
  return { code: r.status, out: r.stdout + r.stderr }
}
const shard = (check, i, scale) => runIn(['scripts/ci/check.mjs', check, '--shard', String(i)], scale)
const listFile = (check, i) => path.join(world, 'ci-results', shardOf(check, i).list)

before(() => {
  world = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-shards-'))
  for (const f of ['lib.mjs', 'report.mjs', 'rules.mjs', 'check.mjs', 'shards.mjs', 'ran-reporter.mjs']) write(`scripts/ci/${f}`, fs.readFileSync(path.join(root, 'scripts', 'ci', f)))
  write('scripts/test-short-temp.mjs', fs.readFileSync(path.join(root, 'scripts', 'test-short-temp.mjs')))
  write('package.json', JSON.stringify({ name: 'small', private: true, type: 'module', scripts: { test: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.test } }))
  write('.gitignore', 'ci-results/\n')
  for (const d of TEST_DIRS) write(`${d}/a.test.${d === 'scripts/ci' ? 'mjs' : 'ts'}`, PASSES)
  execFileSync('git', ['init', '-q'], { cwd: world, stdio: 'pipe', windowsHide: true })
})
after(() => fs.rmSync(world, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))

test('the shards of a small repo, run: together every file once, a new file and an odd one with no list to change', () => {
  write('server/test/deep/new.test.ts', PASSES)
  write('server/test/empty.test.ts', '')
  write('server/test/hollow.test.ts', "import { describe } from 'node:test'\ndescribe('nothing in it', () => {})\n")
  write('server/test/elsewhere.test.ts', "import './cases.ts'\n")
  write('server/test/cases.ts', PASSES)
  // A test that runs a test script of its own hands it the reporters, and that process empties the
  // files they write to. It must not take the names of the files before it along.
  write('wire/test/fails.ts', "import { test } from 'node:test'\ntest('fails on purpose', () => { throw new Error('on purpose') })\n")
  write('wire/test/starts.test.ts', [
    "import assert from 'node:assert/strict'",
    "import { spawnSync } from 'node:child_process'",
    "import { test } from 'node:test'",
    "test('starts a test script', async () => {",
    "  await new Promise((resolve) => setTimeout(resolve, 700))",
    "  const { NODE_TEST_CONTEXT, ...env } = process.env",
    "  assert.equal(spawnSync(process.execPath, ['wire/test/fails.ts'], { env }).status, 1)",
    "})",
  ].join('\n'))
  for (const check of Object.keys(SPLIT)) {
    for (let i = 1; i <= SHARDS; i++) {
      // Off a disk with short names, the short-name run has nothing to show and says so: its lists
      // are then the plain run's under its name, as only the check of the lists is asked here.
      const r = shard(check, i)
      if (check === 'test-short-temp' && /keeps no short name/.test(r.out)) {
        const plain = JSON.parse(fs.readFileSync(listFile('test', i), 'utf8'))
        fs.writeFileSync(listFile(check, i), JSON.stringify({ ...plain, check, temp: SPLIT[check] }))
      } else assert.equal(r.code, 0, r.out)
    }
  }
  const held = runIn(['scripts/ci/shards.mjs'])
  assert.equal(held.code, 0, held.out)
  assert.match(held.out, new RegExp(`runs ${TEST_DIRS.length + 5} files`))
  assert.match(held.out, /server\/test\/empty\.test\.ts ran with no case in it/)
  assert.match(held.out, /server\/test\/hollow\.test\.ts ran with no case in it/)
  const files = readLists(path.join(world, 'ci-results')).flatMap((l) => JSON.parse(l.text)).filter((l) => l.check === 'test').flatMap((l) => l.files)
  assert.deepEqual(files.find((f) => f.file === 'server/test/elsewhere.test.ts').cases, 2)
})

test('a failure planted in one shard of the small repo fails that shard, takes its old list away and says how to run it again', () => {
  const holder = Array.from({ length: SHARDS }, (_, i) => i + 1).find((i) => fs.readFileSync(listFile('test', i), 'utf8').includes('wire/test/a.test.ts'))
  write('wire/test/a.test.ts', "import { test } from 'node:test'\ntest('planted', () => { throw new Error('planted') })\n")
  for (let i = 1; i <= SHARDS; i++) {
    const r = shard('test', i)
    assert.equal(r.code, i === holder ? 1 : 0, r.out)
    assert.equal(r.out.includes(`To run this shard again: node scripts/ci/check.mjs test --shard ${i}`), i === holder)
    assert.equal(fs.existsSync(listFile('test', i)), i !== holder, 'a shard that failed leaves no list, not even the last one')
  }
  const held = runIn(['scripts/ci/shards.mjs'])
  assert.equal(held.code, 1)
  assert.match(held.out, new RegExp(`test: no list from shard ${holder} of ${SHARDS}`))
  write('wire/test/a.test.ts', PASSES)
})

test('a shard its watchdog ended leaves no list', () => {
  const r = shard('test', 1, '0.00001')
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /TIMED OUT/)
  assert.match(r.out, /To run this shard again/)
  assert.equal(fs.existsSync(listFile('test', 1)), false)
})

test('a new test folder the globs do not know, or a folder of lists that is not there, fails in the small repo', () => {
  write('newpart/test/x.test.ts', PASSES)
  assert.match(runIn(['scripts/ci/shards.mjs']).out, /newpart\/test\/x\.test\.ts is named as a test and no glob of npm test matches it/)
  const none = runIn(['scripts/ci/shards.mjs', 'no-such-folder'])
  assert.equal(none.code, 1)
  assert.match(none.out, /no list from shard 1/)
})

test('a shard that is refused starts nothing', () => {
  const r = shard('test', SHARDS + 1)
  assert.equal(r.code, 2)
  assert.match(r.out, /takes --shard/)
  assert.ok(!/watchdog/.test(r.out))
})
