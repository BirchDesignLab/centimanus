// The split of the test runs, and the check that the shards together ran every test file once. The
// last tests run the real scripts in a small made-up repo, shards and all.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { CHECKS, howToRunAgain, runProcess, shardAsked, shardOf, testProblem } from './check.mjs'
import { root } from './lib.mjs'
import { tempNow } from './ran-reporter.mjs'
import { SHARDS, SPLIT, TEST_DIRS, deal, filesCommand, filesOf, holdLists, inventory, listOf, outsideTheGlobs, readLists, readWeights, repoFiles, suite, suiteArgv, summarize } from './shards.mjs'

// One file of each folder for every shard, in the order of their names.
const FILES = ['a', 'b'].flatMap((d) => Array.from({ length: SHARDS }, (_, i) => `${d}/test/${['one', 'two'][i] ?? `with-${i}`}.test.ts`))
const DIRS = ['a/test', 'b/test']
const TEMP = { test: { short: false, required: false }, 'test-short-temp': { short: true, required: true } }
const ran = (file, more) => ({ file, cases: 3, skipped: 0, failed: 0, whole: true, ms: 5, ...more })

/** A whole set of lists over FILES, dealt to the shards in turn. */
const lists = () =>
  SPLIT.flatMap((check) =>
    Array.from({ length: SHARDS }, (_, s) => ({ check, temp: TEMP[check], shard: s + 1, of: SHARDS, attempt: 1, files: FILES.filter((_, i) => i % SHARDS === s).map((file) => ran(file)) })),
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

test('a list of another split, another shard or no test run does not count, so its shard is missing', () => {
  for (const [change, says] of [
    [{ of: SHARDS + 1 }, new RegExp(`split into ${SHARDS + 1}, not ${SHARDS}`)],
    [{ shard: SHARDS + 1 }, new RegExp(`no shard ${SHARDS + 1} of ${SHARDS}`)],
    [{ shard: 0 }, new RegExp(`no shard 0 of ${SHARDS}`)],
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
  for (const bad of ['', cut, 'null', '[]', { ...first, files: [] }, { ...first, files: [{ file: 'a/test/one.test.ts' }] }, { ...first, files: [ran('a/test/one.test.ts', { cases: -1 })] }, { ...first, files: [ran('a/test/one.test.ts', { whole: undefined })] }, { ...first, temp: undefined }, { ...first, temp: 'on a short name' }]) {
    const { problems } = hold([bad, ...rest])
    assert.match(problems[0] ?? '', /^the list list-0 does not count: /)
    assert.ok(problems.some((p) => /no list from shard 1/.test(p)))
  }
})

test('a list is held to where TEMP was in its run: the short-name run had it on a short name and told the tests so, and the plain run did not tell them', () => {
  const says = (check, temp) => {
    const all = lists()
    all.find((l) => l.check === check).temp = temp
    return hold(all).problems
  }
  assert.match(says('test-short-temp', { short: false, required: true })[0], /TEMP was not on a short name/)
  assert.match(says('test-short-temp', { short: true, required: false })[0], /not told to rely on a short TEMP/)
  assert.match(says('test', { short: true, required: true })[0], /which is the other run/)
  assert.deepEqual(says('test', { short: true, required: false }), [], 'GitHub has TEMP on a short name in every job')
})

test('a folder by its full name is on no short name, though a part of it may look like one', () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'onetool~1-')))
  try {
    assert.equal(tempNow(dir).short, false)
    assert.equal(tempNow(path.join(dir, 'gone')).short, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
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
  other[SHARDS].files.push(ran('c/test/new.test.ts'))
  assert.deepEqual(hold(other).problems, ['test-short-temp: c/test/new.test.ts ran and is no file of npm test'])
})

test('one shard may lack a test folder, but a folder with no case in any shard fails', () => {
  const all = lists()
  const plain = all.slice(0, SHARDS)
  const [a, b] = ['a/', 'b/'].map((d) => plain.flatMap((l) => l.files).filter((f) => f.file.startsWith(d)))
  plain[0].files = a
  for (const [i, l] of plain.slice(1).entries()) l.files = b.filter((_, k) => k % (SHARDS - 1) === i)
  assert.deepEqual(hold(all).problems, [])
  for (const [i, l] of plain.entries()) l.files = [a[i]]
  assert.ok(hold(all).problems.includes('test: no test case ran from b/test'))
})

test('a file that ran with no case fails, and one that ended its own process is said to have done so', () => {
  const says = (more) => {
    const all = lists()
    Object.assign(all[0].files[0], more)
    return hold(all).problems
  }
  assert.deepEqual(says({ cases: 0 }), ['test: a/test/one.test.ts ran with no case in it'])
  assert.deepEqual(says({ cases: 2, whole: false }), ['test: a/test/one.test.ts ended its own process after 2 cases, so what came after did not run'])
  assert.deepEqual(says({ cases: 0, whole: false }), ['test: a/test/one.test.ts ran and no case of it was seen: it holds no test, or it ended its own process before one was done'])
})

test('a file with every case skipped is shown and does not fail, and so is a count that differs between the runs', () => {
  const all = lists()
  all[0].files[0].cases = 1
  all[1].files[0].skipped = 3
  const r = hold(all)
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.notes, ['test: a/test/two.test.ts ran with all 3 of its cases skipped', 'a/test/one.test.ts: 1 cases in test, 3 in test-short-temp'])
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

test('the shards hold every file of npm test, each in one shard, and each check writes files of its own', () => {
  const shards = Array.from({ length: SHARDS }, (_, i) => filesOf(i + 1))
  assert.deepEqual(shards.flat().sort(), inventory())
  assert.equal(new Set(shards.flat()).size, shards.flat().length)
  const all = SPLIT.flatMap((name) => Array.from({ length: SHARDS }, (_, i) => shardOf(name, i + 1)))
  for (const key of ['key', 'junit', 'ran', 'list', 'title']) assert.equal(new Set(all.map((c) => c[key])).size, all.length, key)
})

// Dealt to four, a shard had 787 weighed seconds and two of four runs of main ran out of their 10 minutes (1-1-27).
test('no shard is dealt more than fits its time: a suite that has outgrown the shards needs one more', () => {
  const weights = readWeights()
  for (let i = 1; i <= SHARDS; i++) {
    const load = filesOf(i).reduce((sum, file) => sum + weights.of(file), 0)
    assert.ok(load <= 650, `shard ${i} of ${SHARDS} is dealt ${load} weighed seconds, over 650: raise SHARDS in scripts/ci/shards.mjs and both shard lists in ci.yml`)
  }
})

test('the whole suite is the command of npm test and the reporters, read from its script and nowhere else', () => {
  const { flags, globs } = suite()
  const argv = CHECKS.test.argv([])
  assert.deepEqual(argv.filter((a) => !a.startsWith('--test-reporter')), [process.execPath, ...flags, ...globs])
  assert.equal(['node', ...flags, ...globs.map((g) => `"${g}"`)].join(' '), JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.test)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-suite-'))
  try {
    for (const bad of ['node --test', 'node "a/*.ts"', 'tsc && node --test "a/*.ts"', 'node --test "a/*.ts" --test-only', 'node --test $X "a/*.ts"', 'node --test --import ./x.mjs "a/*.ts"', 'npx x --test "a/*.ts"', 'tsx --test "a/*.ts"', 'node --test --test-name-pattern="passes" "a/*.ts"', 'node --test --test-name-pattern="it passes" "a/*.ts"']) {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: bad } }))
      assert.throws(() => suite(dir), /the test script is not/, bad)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('any number of files, none and one included, is dealt out whole: no file twice and none left out', () => {
  for (let n = 0; n <= 25; n++) {
    const files = Array.from({ length: n }, (_, i) => `a/test/${i}.test.ts`)
    const shards = Array.from({ length: SHARDS }, (_, i) => deal(files, i + 1))
    assert.deepEqual(shards.flat().sort(), [...files].sort(), `${n} files`)
    const sizes = shards.map((s) => s.length)
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `${n} files: ${sizes}`)
  }
})

test('the files are dealt in one order on every machine: by code unit, however the disk lists them', () => {
  const sorted = ['B.test.ts', '_.test.ts', 'a-b.test.ts', 'a.test.ts', 'a/b.test.ts', 'b.test.ts', '\u00e4.test.ts']
  for (const files of [sorted, [...sorted].reverse(), [...sorted].sort((a, b) => a.localeCompare(b))]) {
    for (let i = 1; i <= SHARDS; i++) assert.deepEqual(deal(files, i), sorted.filter((_, k) => k % SHARDS === i - 1))
  }
})

test('a shard with no file is refused, and so is a command longer than Windows takes; hundreds of files go through whole', async () => {
  assert.throws(() => suiteArgv({ files: [] }), /no test file to run/)
  const names = (n) => Array.from({ length: n }, (_, i) => `compare/test/a-rather-long-name-${i}.test.ts`)
  for (const name of SPLIT) assert.throws(() => shardOf(name, 1, () => names(2000)).argv(), /2000 test files is \d+ characters, and Windows takes 32,767: split the suite into more shards/)

  const argv = suiteArgv({ files: names(500) })
  let out = ''
  const r = await runProcess([process.execPath, '-e', 'console.log(process.argv.length - 1)', '--', ...argv.slice(1)], { timeoutMs: 20_000, onData: (d) => (out += d) })
  assert.equal(r.code, 0, out)
  assert.equal(Number(out), argv.length - 1)
})

test('a shard gives node every flag of npm test, and beside them only reporters', () => {
  const { flags } = suite()
  for (let i = 1; i <= SHARDS; i++) {
    const argv = shardOf('test', i).argv()
    assert.deepEqual(argv.slice(1).filter((a) => a.startsWith('-') && !a.startsWith('--test-reporter')), flags)
    assert.deepEqual(argv.filter((a) => a.endsWith('.test.ts') || a.endsWith('.test.mjs')), filesOf(i))
    // The short-name run adds the flags of npm test itself, and gets the same reporters and files.
    const mine = argv.slice(1 + flags.length).map((a) => a.replace(`test-shard-${i}`, `test-short-temp-shard-${i}`))
    assert.deepEqual(shardOf('test-short-temp', i).argv(), [process.execPath, 'scripts/test-short-temp.mjs', ...mine])
  }
  assert.ok(flags.some((f) => f.startsWith('--test-timeout=')))
})

test('a glob that both the shards and the look lose is still found, by the names of the files git lists', () => {
  const lost = inventory().filter((f) => !f.startsWith('wire/test/'))
  const outside = outsideTheGlobs(repoFiles(), lost)
  assert.ok(outside.length > 5 && outside.every((f) => f.startsWith('wire/test/')), outside.join())
  assert.throws(() => outsideTheGlobs(['README.md'], lost), /git lists no test file/)
})

test('a file whose name is a glob is given to node as itself', () => {
  assert.equal(suiteArgv({ files: ['a/test/[x]{y}(z).test.ts'] }).at(-1), 'a/test/[[]x[]][{]y[}][(]z[)].test.ts')
})

test('a test file whose name node or a shell would read as something else is refused, and the odd names that work are not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-names-'))
  const holds = (name) => {
    fs.rmSync(path.join(dir, 'a'), { recursive: true, force: true })
    fs.mkdirSync(path.join(dir, 'a'))
    fs.writeFileSync(path.join(dir, 'a', name), '')
    return () => inventory(dir)
  }
  try {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test "a/*.test.ts"' } }))
    for (const bad of ['{x,y}.test.ts', 'a$b.test.ts', 'a`b.test.ts', 'a!b.test.ts']) assert.throws(holds(bad), /rename/, bad)
    for (const good of ['[odd] {name}.test.ts', 'a,b.test.ts', "it's & 5%.test.ts"]) assert.deepEqual(holds(good)(), [`a/${good}`])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const RUN = JSON.stringify({ temp: TEMP.test })
const line = (file, more) => JSON.stringify(ran(path.join(root, file), more))

test('a list cannot be made of nothing, or of lines that are not the reporter\'s', () => {
  for (const bad of ['', RUN, 'not json\n', line('a.test.ts')]) assert.throws(() => listOf('test', 1, bad), undefined, bad)
  const made = listOf('test', 1, `${RUN}\n${line('b/x.test.ts', { cases: 2 })}\n`)
  assert.deepEqual(made.files, [ran('b/x.test.ts', { cases: 2 })])
  assert.deepEqual([made.check, made.temp, made.shard, made.of], ['test', TEMP.test, 1, SHARDS])
})

test('a run that ended well still fails without a report of its cases: the whole suite from every folder, a shard with any and with its list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-problem-'))
  const at = (name) => path.join(dir, name)
  const cases = (files) => fs.writeFileSync(at('junit.xml'), `<testsuites>${files.map((f) => `<testcase name="t" time="0.1" file="${path.join(root, f)}"/>`).join('')}</testsuites>`)
  const asked = { name: 'test', junitFile: at('junit.xml'), ranFile: at('ran.ndjson'), listFile: at('list.json') }
  try {
    fs.writeFileSync(at('ran.ndjson'), `${RUN}\n${line('server/test/a.test.ts')}\n`)
    assert.match(testProblem({ ...asked, shard: 1 }), /no junit report/)
    cases([])
    assert.match(testProblem({ ...asked, shard: 1 }), /holds no test cases/)
    assert.equal(fs.existsSync(at('list.json')), false, 'no list without a report')

    cases(['server/test/a.test.ts'])
    assert.match(testProblem(asked), /no test cases from engine\/test/)
    assert.equal(testProblem({ ...asked, shard: 1 }), '')
    assert.equal(fs.existsSync(at('list.json')), true)
    cases(TEST_DIRS.map((d) => `${d}/a.test.ts`))
    assert.equal(testProblem(asked), '')

    fs.writeFileSync(at('ran.ndjson'), '')
    assert.match(testProblem({ ...asked, shard: 1 }), /the list of the files that ran could not be made/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the lists are read at any depth, as each artifact is unpacked in a folder of its own', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-lists-'))
  try {
    for (const f of ['ran-a/ran-a.json', 'ran-b/ran-a.json', 'ran-c.json', 'ran-a/other.json']) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
      fs.writeFileSync(path.join(dir, f), f)
    }
    assert.deepEqual(readLists(dir).map((l) => [l.name, l.text]).sort(), ['ran-a/ran-a.json', 'ran-b/ran-a.json', 'ran-c.json'].map((f) => [f, f]))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a failure names the files that failed, a command for just them, the shard, and the merge that was tested', () => {
  const text = `${RUN}\n${line('a/test/bad.test.ts', { failed: 1 })}\n${line('a/test/good.test.ts')}\n${line('a/test/odd one.test.ts', { failed: 2 })}\n`
  const plain = howToRunAgain('test', 2, text, {})
  assert.deepEqual(plain.map((l) => l.command), [`node ${suite().flags.join(' ')} a/test/bad.test.ts "a/test/odd one.test.ts"`, 'node scripts/ci/check.mjs test --shard 2'])
  assert.equal(howToRunAgain('test-short-temp', 1, text, {})[0].command, 'node scripts/test-short-temp.mjs a/test/bad.test.ts "a/test/odd one.test.ts"')
  assert.equal(filesCommand('test-short-temp', ['a/b.test.ts']), 'node scripts/test-short-temp.mjs a/b.test.ts')

  const merged = howToRunAgain('test', 2, '', { GITHUB_EVENT_NAME: 'pull_request', GITHUB_SHA: 'abc123' })
  assert.equal(merged.length, 2, 'a run that was cut off names no file')
  assert.match(merged[1].say, /tested abc123, the pull request merged into its base/)
  assert.equal(howToRunAgain('test', 2, '', { GITHUB_EVENT_NAME: 'push', GITHUB_SHA: 'abc123' }).length, 1)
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
  for (const k of Object.keys(env)) if (/^(GITHUB_|NODE_TEST_CONTEXT$|NODE_OPTIONS$|CENTIMANUS_REQUIRE_SHORT_NAMES$|npm_)/.test(k)) delete env[k]
  const r = spawnSync(process.execPath, args, { cwd: world, env, encoding: 'utf8', windowsHide: true, timeout: 50_000 })
  assert.equal(r.error, undefined)
  return { code: r.status, out: r.stdout + r.stderr }
}
const shard = (check, i, scale) => runIn(['scripts/ci/check.mjs', check, '--shard', String(i)], scale)
const listFile = (check, i) => path.join(world, 'ci-results', shardOf(check, i).list)

before(() => {
  world = fs.mkdtempSync(path.join(os.tmpdir(), 'onetool-ci-shards-'))
  for (const f of ['lib.mjs', 'report.mjs', 'rules.mjs', 'check.mjs', 'shards.mjs', 'weigh.mjs', 'ran-reporter.mjs']) write(`scripts/ci/${f}`, fs.readFileSync(path.join(root, 'scripts', 'ci', f)))
  write('scripts/test-short-temp.mjs', fs.readFileSync(path.join(root, 'scripts', 'test-short-temp.mjs')))
  write('package.json', JSON.stringify({ name: 'small', private: true, type: 'module', scripts: { test: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.test } }))
  write('.gitignore', 'ci-results/\n')
  write('scripts/ci/weights.json', JSON.stringify({ default: 2, seconds: { 'wire/test/a.test.ts': 40 } }))
  for (const d of TEST_DIRS) write(`${d}/a.test.${d === 'scripts/ci' ? 'mjs' : 'ts'}`, PASSES)
  execFileSync('git', ['init', '-q'], { cwd: world, stdio: 'pipe', windowsHide: true })
})
after(() => fs.rmSync(world, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))

test('the shards of a small repo, run: together every file once, a new file and an odd one with no list to change', () => {
  write('server/test/deep/new.test.ts', PASSES)
  write('server/test/[odd] {name}.test.ts', PASSES)
  write('server/test/elsewhere.test.ts', "import './cases.ts'\n")
  write('server/test/cases.ts', PASSES)
  // What a test starts gets neither the shard nor the reporters: a script with a failing test does
  // not empty the files the reporters write to, and a `node --test` runs all it is given.
  for (const n of [1, 2, 3]) write(`other/in${n}.mjs`, "import { test } from 'node:test'\ntest('inner', () => {})\n")
  write('wire/test/fails.ts', "import { test } from 'node:test'\ntest('fails on purpose', () => { throw new Error('on purpose') })\n")
  write('wire/test/starts.test.ts', [
    "import assert from 'node:assert/strict'",
    "import { spawnSync } from 'node:child_process'",
    "import { test } from 'node:test'",
    "test('starts a test script', () => {",
    "  const { NODE_TEST_CONTEXT, ...env } = process.env",
    "  assert.equal(spawnSync(process.execPath, ['wire/test/fails.ts'], { env }).status, 1)",
    "  for (const own of [[], process.execArgv]) {",
    "    const r = spawnSync(process.execPath, [...own, '--test', '--test-reporter=tap', 'other/in*.mjs'], { env, encoding: 'utf8' })",
    "    assert.match(r.stdout, /^# pass 3$/m, r.stdout + r.stderr)",
    "  }",
    "  assert.ok(!/test-(shard|reporter)/.test([...process.execArgv, process.env.NODE_OPTIONS].join(' ')))",
    "})",
  ].join('\n'))
  for (const check of SPLIT) {
    for (let i = 1; i <= SHARDS; i++) {
      // Off a disk with short names, the short-name run has nothing to show and says so: its lists
      // are then the plain run's under its name, as only the check of the lists is asked here.
      const r = shard(check, i)
      if (check === 'test-short-temp' && /keeps no short name/.test(r.out)) {
        const plain = JSON.parse(fs.readFileSync(listFile('test', i), 'utf8'))
        fs.writeFileSync(listFile(check, i), JSON.stringify({ ...plain, check, temp: TEMP[check] }))
      } else assert.equal(r.code, 0, r.out)
    }
  }
  const held = runIn(['scripts/ci/shards.mjs'])
  assert.equal(held.code, 0, held.out)
  assert.match(held.out, new RegExp(`runs ${TEST_DIRS.length + 4} files`))
  const files = readLists(path.join(world, 'ci-results')).flatMap((l) => JSON.parse(l.text)).filter((l) => l.check === 'test').flatMap((l) => l.files)
  assert.equal(files.find((f) => f.file === 'server/test/elsewhere.test.ts').cases, 2)
  assert.equal(files.find((f) => f.file === 'server/test/deep/new.test.ts').skipped, 1)
  assert.deepEqual(files.map((f) => f.file).sort(), inventory(world), 'node ran the files named, whatever their names')
  fs.rmSync(path.join(world, 'wire/test/starts.test.ts'))
})

test('a file of the small repo that ends its own process, or holds nothing, passes its shard and fails the look at the lists', () => {
  const odd = {
    'server/test/half.test.ts': "import './cases.ts'\nimport { describe, test } from 'node:test'\ndescribe('a suite', () => { test('is one case', () => {}) })\ntest('ends it', async () => {\n  await new Promise((resolve) => setTimeout(resolve, 300))\n  process.exit(0)\n})\ntest('never runs', () => { throw new Error('no') })\n",
    'server/test/empty.test.ts': '',
    'server/test/hollow.test.ts': "import { describe } from 'node:test'\ndescribe('nothing in it', () => {})\n",
  }
  write('server/test/cases.ts', PASSES)
  for (const [f, text] of Object.entries(odd)) write(f, text)
  for (let i = 1; i <= SHARDS; i++) assert.equal(shard('test', i).code, 0)
  const { code, out } = runIn(['scripts/ci/shards.mjs'])
  assert.equal(code, 1)
  assert.match(out, /^test: server\/test\/half\.test\.ts ended its own process after 3 cases/m)
  assert.match(out, /^test: server\/test\/empty\.test\.ts ran and no case of it was seen/m)
  assert.match(out, /^test: server\/test\/hollow\.test\.ts ran with no case in it/m)
  assert.ok(!/^test: .*half\.test\.ts ran in no shard/m.test(out), out)
  for (const f of Object.keys(odd)) fs.rmSync(path.join(world, f))
})

test('the whole suite of the small repo, run: it passes, and fails when a test folder has no file', () => {
  assert.equal(runIn(['scripts/ci/check.mjs', 'test']).code, 0)
  fs.renameSync(path.join(world, 'atlas/test/a.test.ts'), path.join(world, 'atlas/test/a.away'))
  const r = runIn(['scripts/ci/check.mjs', 'test'])
  fs.renameSync(path.join(world, 'atlas/test/a.away'), path.join(world, 'atlas/test/a.test.ts'))
  assert.equal(r.code, 1)
  assert.match(r.out, /no test cases from atlas\/test/)
})

test('a failure planted in one shard of the small repo fails that shard, takes its old list away and says how to run it again', () => {
  const holder = Array.from({ length: SHARDS }, (_, i) => i + 1).find((i) => filesOf(i, world).includes('wire/test/a.test.ts'))
  for (let i = 1; i <= SHARDS; i++) assert.equal(shard('test', i).code, 0)
  write('wire/test/a.test.ts', "import { test } from 'node:test'\ntest('planted', () => { throw new Error('planted') })\n")
  for (let i = 1; i <= SHARDS; i++) {
    const r = shard('test', i)
    assert.equal(r.code, i === holder ? 1 : 0, r.out)
    assert.equal(r.out.includes(`To run this shard again: node scripts/ci/check.mjs test --shard ${i}\n`), i === holder)
    const just = /To run just the files that failed: node (.*)/.exec(r.out)?.[1]
    assert.equal(just?.endsWith(' wire/test/a.test.ts'), i === holder ? true : undefined)
    if (just) assert.match(runIn(just.split(' ')).out, /planted[^]*fail 1\b/)
    assert.equal(fs.existsSync(listFile('test', i)), i !== holder, 'a shard that failed leaves no list, not even the last one')
  }
  const held = runIn(['scripts/ci/shards.mjs'])
  assert.equal(held.code, 1)
  assert.match(held.out, new RegExp(`test: no list from shard ${holder} of ${SHARDS}`))
  write('wire/test/a.test.ts', PASSES)
})

test('a file that fails only in a hook after its cases is named among the files that failed', () => {
  write('server/test/hook.test.ts', "import { after, test } from 'node:test'\nafter(() => { throw new Error('in the hook') })\ntest('passes', () => {})\n")
  const holder = Array.from({ length: SHARDS }, (_, i) => i + 1).find((i) => filesOf(i, world).includes('server/test/hook.test.ts'))
  const r = shard('test', holder)
  fs.rmSync(path.join(world, 'server/test/hook.test.ts'))
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /To run just the files that failed: node .* server\/test\/hook\.test\.ts$/m)
})

test('a flag added to the test script reaches the shards of both runs, and a glob taken away from it fails the look', () => {
  const kept = fs.readFileSync(path.join(world, 'package.json'), 'utf8')
  const script = JSON.parse(kept).scripts.test
  const withScript = (text) => write('package.json', JSON.stringify({ name: 'small', private: true, type: 'module', scripts: { test: text } }))
  try {
    write('other/mark.mjs', "import fs from 'node:fs'\nfs.appendFileSync('marks.txt', 'here ')\n")
    withScript(script.replace(' --test ', ' --import=./other/mark.mjs --test '))
    for (const check of SPLIT) {
      const { out } = shard(check, 1)
      if (/keeps no short name/.test(out)) continue
      assert.ok(fs.existsSync(path.join(world, 'marks.txt')), `${check}: ${out}`)
      fs.rmSync(path.join(world, 'marks.txt'))
    }
    withScript(script.replace(' "wire/test/**/*.test.ts"', ''))
    for (let i = 1; i <= SHARDS; i++) assert.equal(shard('test', i).code, 0)
    const { code, out } = runIn(['scripts/ci/shards.mjs'])
    assert.equal(code, 1)
    assert.match(out, /wire\/test\/a\.test\.ts is named as a test and no glob of npm test matches it/)
    assert.match(out, /test: no test case ran from wire\/test/)
    withScript('node --test "nowhere/*.test.ts"')
    for (const check of SPLIT) {
      const r = shard(check, 1)
      assert.equal(r.code, 1)
      assert.match(r.out, /there is no test file to run/)
      assert.ok(!/watchdog/.test(r.out), 'nothing was started')
    }
  } finally {
    fs.writeFileSync(path.join(world, 'package.json'), kept)
  }
})

test('with weights that cannot be used, a shard of the small repo fails by their name and starts nothing, and so does the look', () => {
  const kept = fs.readFileSync(path.join(world, 'scripts/ci/weights.json'), 'utf8')
  try {
    write('scripts/ci/weights.json', '{"default": 2, "seconds": {"wire/test/a.test.ts": -1}}')
    for (const args of [['scripts/ci/check.mjs', 'test', '--shard', '1'], ['scripts/ci/shards.mjs']]) {
      const r = runIn(args)
      assert.equal(r.code, 1)
      assert.match(r.out, /weights\.json: the weight of wire\/test\/a\.test\.ts is -1, not a positive number/)
      assert.ok(!/watchdog|^    at /m.test(r.out), r.out)
    }
  } finally {
    write('scripts/ci/weights.json', kept)
  }
})

test('the weights of the small repo are made anew from the lists its shards left, and nothing is written when there is none', () => {
  const now = () => fs.readFileSync(path.join(world, 'scripts/ci/weights.json'), 'utf8')
  const kept = now()
  const none = runIn(['scripts/ci/weigh.mjs', 'no-such-folder'])
  assert.equal(none.code, 1)
  assert.match(none.out, /no list/)
  assert.equal(now(), kept)
  try {
    for (let i = 1; i <= SHARDS; i++) assert.equal(shard('test', i).code, 0)
    const r = runIn(['scripts/ci/weigh.mjs', 'ci-results'])
    assert.equal(r.code, 0, r.out)
    assert.deepEqual(JSON.parse(now()).seconds, {})
  } finally {
    write('scripts/ci/weights.json', kept)
  }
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
