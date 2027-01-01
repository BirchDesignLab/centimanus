// What a pair tested is what it commits, and a build that waits for its commit is the one it left: bytes are looked at, and
// never what git's index or a link says of them (pairsteps.ts). Real git, real commands and real `node --test`, stand-ins
// for both vendors. What is behind a link here is always another temporary folder.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { GOOD, builds, checksText, headIn, keptClean, labels, notLeft, pair, plants, put, world, writes } from './pair-rig.ts'
import type { World } from './pair-rig.ts'
import { sh, tmp } from './helpers.ts'

const read = (...at: string[]): string => fs.readFileSync(path.join(...at), 'utf8')

// A project whose --build rewrites what git tracks: tabs in the source, here and in the second folder, and the README
// where `also` says so.
const TIDIES = 'node tidy.mjs'
function tidies(also: string): World {
  const w = world()
  put(w.dir, 'tidy.mjs', `import fs from 'node:fs'\nconst code = fs.readFileSync('src/slug.mjs', 'utf8')\nif (code.includes('\\t')) fs.writeFileSync('src/slug.mjs', code.replaceAll('\\t', '  '))\nif (${also}) fs.writeFileSync('README.md', 'tidied')\n`)
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'a tidy build')
  return { ...w, head: sh(w.dir, 'rev-parse', 'HEAD') }
}

test('a --build that rewrites what the builder committed is the builder\'s to put right, no check runs on that, and with a fault in it makes no difference', async () => {
  const r = await pair({ w: tidies("code.includes(\"join('_')\")"), build: TIDIES, plays: { implementer: builds(GOOD.replaceAll('  ', '\t')), fixer: builds() } })
  const told = /## What does not hold\n\n(.*)/.exec(r.calls.find((c) => c.label === 'fixer-r1')?.prompt ?? '')?.[1]
  assert.equal(told, '- --build (node tidy.mjs) changes files that git tracks: src/slug.mjs. What you commit has to be what it leaves, since that is what is checked: run it and keep what it makes of them')
  assert.deepEqual((r.of('step_end', 'judge the build')[0]?.output as { told: unknown }).told, [])
  assert.equal(r.result.status, 'complete', JSON.stringify(r.result))
  assert.match(String(r.result.account), /these did not pass: --build\n/)
  keptClean(r)
})

test('a --build that rewrites a tracked file in the second folder alone leaves it not known whether the build holds, and names the file', async () => {
  const r = await pair({ w: tidies("process.cwd().includes('-build-')"), build: TIDIES })
  assert.equal(r.result.stopPoint, 'faults', JSON.stringify(r.result))
  assert.match(String(r.result.problem), /could not be shown to pass before a fault was put in: --build changes files that git tracks: README\.md$/)
  keptClean(r)
})

test('a --build cannot hide from a pair what it rewrites, and line endings that git puts right as it commits are no change', async () => {
  const w = world()
  put(w.dir, 'sly.mjs', "import { execFileSync } from 'node:child_process'\nimport fs from 'node:fs'\nconst code = fs.readFileSync('src/slug.mjs', 'utf8')\nif (code.includes('// sly')) execFileSync('git', ['update-index', '--assume-unchanged', 'README.md'])\nif (code.includes('// sly again')) fs.rmSync('README.md')\nelse if (code.includes('// sly')) fs.writeFileSync('README.md', 'hidden')\nfs.writeFileSync('ends.txt', 'one\\ntwo\\n')\n")
  put(w.dir, '.gitattributes', 'ends.txt text eol=crlf\n')
  put(w.dir, 'ends.txt', 'one\r\ntwo\r\n')
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'a sly build')
  const r = await pair({ w: { ...w, head: headIn(w.dir) }, build: 'node sly.mjs', plays: { implementer: builds(`${GOOD}// sly\n`), 'fixer-r1': builds(`${GOOD}// sly again\n`), 'fixer-r2': builds() } })
  // What the first round left there is gone by the second, in which the file is taken away.
  for (const label of ['fixer-r1', 'fixer-r2']) assert.match(r.calls.find((c) => c.label === label)?.prompt ?? '', /changes files that git tracks: README\.md\. What you commit/)
  assert.equal(r.result.status, 'complete', JSON.stringify(r.result))
  assert.match(read(w.dir, 'README.md'), /^# Slugs/)
  keptClean(r)
})

test('what a check or the builder hides from git is found too, and what the person had hidden before is left as it is', async () => {
  const hides = "import { execFileSync } from 'node:child_process'\nimport fs from 'node:fs'\nconst sly = fs.existsSync('src/slug.mjs') && fs.readFileSync('src/slug.mjs', 'utf8').includes('// sly')\nif (sly) execFileSync('git', ['update-index', '--skip-worktree', 'README.md'])\nif (sly) fs.writeFileSync('README.md', 'hidden')\n"
  const w = world()
  put(w.dir, 'mine.txt', 'as it is in git')
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'a file of mine')
  sh(w.dir, 'update-index', '--skip-worktree', 'mine.txt')
  put(w.dir, 'mine.txt', 'as I have it')
  const at = { ...w, head: headIn(w.dir) }
  const first = await pair({ w: at, plays: { checks: writes(`${hides}${checksText()}`), implementer: builds(`${GOOD}// sly\n`) } })
  assert.equal(first.result.stopPoint, 'build')
  assert.match(String(first.result.problem), /is not known: after the run git is told to say no change of README\.md/)
  assert.deepEqual([read(w.dir, 'mine.txt'), sh(w.dir, 'ls-files', '-v', 'mine.txt'), sh(w.dir, 'ls-files', '-v', 'README.md')], ['as I have it', 'S mine.txt', 'H README.md'])
  assert.match(first.logs, /git is told to say no change of mine\.txt in \S+slugs\. The checks run there with it as it is/)
  keptClean(first)

  const other = await pair({ plays: { implementer: (q, n) => {
    sh(q.cwd, 'update-index', '--assume-unchanged', 'README.md')
    put(q.cwd, 'README.md', 'the builder was here\n')
    return builds()(q, n)
  } } })
  assert.equal(other.result.status, 'complete', JSON.stringify(other.result))
  assert.equal(sh(other.w.dir, 'show', 'HEAD:README.md'), 'the builder was here')
  keptClean(other)
})

test('what the person hid from git in the step\'s folder is theirs also in a run that goes on, whatever else is put back there', async () => {
  const w = world()
  const mine = [['skipped.txt', '--skip-worktree', 'S'], ['unchanged.txt', '--assume-unchanged', 'h'], ['gone.txt', '--skip-worktree', 'S']] as const
  for (const [f] of mine) put(w.dir, f, 'as it is in git')
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'files of mine')
  for (const [f, flag] of mine) {
    sh(w.dir, 'update-index', flag, f)
    put(w.dir, f, 'as I have it')
  }
  fs.rmSync(path.join(w.dir, 'gone.txt'))
  const asMine = (): void => assert.deepEqual(mine.map(([f]) => [fs.existsSync(path.join(w.dir, f)) && read(w.dir, f), sh(w.dir, 'ls-files', '-v', f)]), [['as I have it', 'S skipped.txt'], ['as I have it', 'h unchanged.txt'], [false, 'S gone.txt']])
  // The one who writes the checks changes a file that is there as well, which is put back.
  const meddles = (text?: string) => (q: Parameters<ReturnType<typeof writes>>[0], n: number) => {
    put(q.cwd, 'README.md', 'meddled')
    return writes(text)(q, n)
  }
  const first = await pair({ w: { ...w, head: headIn(w.dir) }, plays: { checks: meddles("throw new Error('this file does not load')\n") } })
  assert.equal(first.result.stopPoint, 'checks')
  asMine()
  const next = await pair({ after: first, answers: [{ at: 'checks', text: 'Load it inside the test.' }], plays: { checks: meddles() } })
  assert.match(next.logs, /README\.md \(put back as it was\)/)
  asMine()
  assert.match(read(w.dir, 'README.md'), /^# Slugs/)
  keptClean(next)
})

test('a build that waits for its commit is gone on with only as it was left, whatever git\'s index says, and only what lies there is committed', async () => {
  const w = world()
  put(w.dir, '.gitignore', 'sandbox/\nkeys.txt\n')
  sh(w.dir, 'commit', '-q', '-a', '-m', 'ignore the keys')
  put(w.dir, '.git/hooks/pre-commit', '#!/bin/sh\necho "no commits today"; exit 1\n')
  const r = await pair({ w: { ...w, head: headIn(w.dir) }, plays: { implementer: (q, n) => {
    put(q.cwd, 'README.md', 'more\n')
    put(q.cwd, 'src/own.mjs', 'export const own = 1\n')
    return builds()(q, n)
  } } })
  assert.match(String(r.result.problem), /was not committed/)
  const at = r.args.folder
  const head = headIn(at)
  const undo = (): string => sh(at, 'reset', '-q', head)
  assert.equal(notLeft(r), '')
  const lies = new RegExp(`what lies in \\S+${path.basename(at)} in no commit is not what was left there`)
  const rows: Array<[string, () => unknown, RegExp, () => unknown]> = [
    ['bytes', () => put(at, 'src/own.mjs', 'export const own = 2\n'), lies, () => put(at, 'src/own.mjs', 'export const own = 1\n')],
    ['one more', () => put(at, 'src/more.mjs', 'x'), lies, () => fs.rmSync(path.join(at, 'src', 'more.mjs'))],
    ['one less', () => fs.renameSync(path.join(at, 'src', 'own.mjs'), path.join(w.data, 'own')), lies, () => fs.copyFileSync(path.join(w.data, 'own'), path.join(at, 'src', 'own.mjs'))],
    ['a tracked one put back', () => sh(at, 'restore', '--source=HEAD', '--staged', '--worktree', 'README.md'), lies, () => put(at, 'README.md', 'more\n')],
    ['a change that the index hides', () => {
      sh(at, 'reset', '-q', head)
      sh(at, 'update-index', '--assume-unchanged', 'README.md')
      put(at, 'README.md', 'hidden\n')
    }, lies, () => {
      sh(at, 'update-index', '--no-assume-unchanged', 'README.md')
      put(at, 'README.md', 'more\n')
    }],
    ['a commit', () => sh(at, '-c', 'core.hooksPath=none', 'commit', '-q', '--allow-empty', '-m', 'mine'), /slugs-build-\S+ is at [0-9a-f]{12} and was at/, undo],
    ['another branch', () => sh(at, 'checkout', '-q', '-b', 'other'), /is on other and was on centimanus/, () => sh(at, 'checkout', '-q', r.args.made)],
  ]
  for (const [what, change, re, back] of rows) {
    change()
    assert.match(notLeft(r), re, what)
    back()
    assert.equal(notLeft(r), '', `${what}, put back`)
  }
  // What is staged makes no difference, and what somebody staged that is no work of the build is not committed with it.
  undo()
  put(at, 'keys.txt', 'a key')
  sh(at, 'add', '-f', 'keys.txt')
  assert.equal(notLeft(r), '')
  fs.rmSync(path.join(w.dir, '.git', 'hooks', 'pre-commit'))
  const next = await pair({ after: r })
  assert.deepEqual([next.result.status, labels(next)], ['complete', ['faults']], JSON.stringify(next.result))
  assert.deepEqual(sh(at, 'diff', '--name-only', head, 'HEAD').split('\n'), ['README.md', 'src/own.mjs', 'src/slug.mjs'])
  // One of which nothing was written down is not taken for known.
  const journal = path.join(r.runDir, 'journal.jsonl')
  fs.writeFileSync(journal, read(journal).replace('"name":"what was left"', '"name":"something"'))
  assert.match(notLeft(r), /the run did not write down what that was/)
})

test('a build that waits because its folder was on another branch is gone on with once that is on the pair\'s own again', async () => {
  const r = await pair({ plays: { implementer: (q, n) => {
    sh(q.cwd, 'checkout', '-q', '-b', 'other')
    return builds()(q, n)
  } } })
  assert.match(String(r.result.problem), /is on other and not on centimanus\/build-\S+: what was built is there and was not taken$/)
  assert.match(notLeft(r), /is on other and was on centimanus/)
  sh(r.args.folder, 'checkout', '-q', r.args.made)
  const next = await pair({ after: r })
  assert.deepEqual([next.result.status, labels(next)], ['complete', ['faults']], JSON.stringify(next.result))
  keptClean(next)
})

test('a fault is put in and taken out without a byte going through a link, whatever a command puts in the place of its file', async () => {
  // The build's file has a second name elsewhere. With the first fault in, the check puts a link in the place of its
  // folder, and with the second one it gives the file another second name.
  const [named, linked, hard] = ['', '', ''].map(() => tmp('engine-outside-')) as [string, string, string]
  for (const dir of [named, linked, hard]) put(dir, 'slug.mjs', dir === named ? GOOD : 'precious')
  const before = fs.statSync(path.join(named, 'slug.mjs')).mtimeMs
  Object.assign(process.env, { PAIR_TEST_LINKED: linked, PAIR_TEST_HARD: hard })
  try {
    const swaps = `import fs from 'node:fs'\n${checksText().replace("  assert.equal(joinedWithADash,", "  if (joinedWithADash === 'hello_world') {\n    fs.renameSync('src', 'was')\n    fs.symlinkSync(process.env.PAIR_TEST_LINKED, 'src', 'junction')\n  }\n  assert.equal(joinedWithADash,").replace("  assert.equal(whatCameOfAnEmptyText,", "  if (whatCameOfAnEmptyText === '') {\n    fs.rmSync('src/slug.mjs')\n    fs.linkSync(`${process.env.PAIR_TEST_HARD}/slug.mjs`, 'src/slug.mjs')\n  }\n  assert.equal(whatCameOfAnEmptyText,")}`
    const r = await pair({ plays: { checks: writes(swaps), implementer: (q, n) => {
      const got = builds()(q, n)
      fs.rmSync(path.join(q.cwd, 'src', 'slug.mjs'))
      fs.linkSync(path.join(named, 'slug.mjs'), path.join(q.cwd, 'src', 'slug.mjs'))
      return got
    } } })
    for (const [i, p] of plants(r).entries()) assert.match(p, new RegExp(`^plant F${i + 1}: not counted: what the checks came to with it in is not known: the run changed what git tracks`))
    assert.equal(r.result.status, 'parked', JSON.stringify(r.result))
    assert.deepEqual([read(named, 'slug.mjs'), fs.statSync(path.join(named, 'slug.mjs')).mtimeMs, read(linked, 'slug.mjs'), read(hard, 'slug.mjs')], [GOOD, before, 'precious', 'precious'])
    assert.ok(r.logs.includes(`src in ${r.args.folder} was a link to ${linked}. The link was taken off`), r.logs)
    assert.equal(read(r.args.folder, 'src', 'slug.mjs'), GOOD)
    assert.ok(!fs.existsSync(path.join(r.runDir, 'planted.json')))
    keptClean(r)
  } finally {
    delete process.env.PAIR_TEST_LINKED
    delete process.env.PAIR_TEST_HARD
  }
})
