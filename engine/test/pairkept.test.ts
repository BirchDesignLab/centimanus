// What is not a pair's own: a person's changes in the step's folder, whatever is behind a link, and work that is paid
// for and in no commit yet (pairsteps.ts, bring.ts). Real git and real `node --test`, stand-ins for both
// vendors. What is behind a link here is always another temporary folder.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { GOOD, TEST, builds, headIn, keptClean, checksText, labels, notLeft, pair, plants, put, world, writes } from './pair-rig.ts'
import type { Play, Ran } from './pair-rig.ts'
import { sh, tmp } from './helpers.ts'

// A folder that is not the repository's, with two files in it.
const outside = (): string => {
  const dir = tmp('engine-outside-')
  put(dir, 'one.txt', 'one')
  put(dir, 'sub/two.txt', 'two')
  return dir
}
const whole = (dir: string): string[] => fs.readdirSync(dir, { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).sort()
const read = (...at: string[]): string => fs.readFileSync(path.join(...at), 'utf8')
const link = (to: string, at: string): void => fs.symlinkSync(to, at, 'junction')
const fails: Play = () => ({ fail: 'broke off' })

test('a link in either folder is taken off alone, and nothing behind it is touched, copied or taken for a file of ours', async () => {
  const [a, b] = [outside(), outside()]
  // One made by who writes the checks, in a folder that is new too, and one by who builds.
  const r = await pair({ plays: {
    checks: (q, n) => {
      fs.mkdirSync(path.join(q.cwd, 'new'))
      link(a, path.join(q.cwd, 'new', 'data'))
      return fails(q, n)
    },
  } })
  assert.equal(r.result.problem, 'the call "checks" failed')
  const s = await pair({ plays: {
    implementer: (q, n) => {
      link(b, path.join(q.cwd, 'data'))
      put(q.cwd, 'README.md', 'changed')
      return fails(q, n)
    },
  } })
  for (const [ran, to, at] of [[r, a, 'new/data'], [s, b, 'data']] as const) {
    assert.deepEqual(whole(to), ['one.txt', 'sub', 'sub/two.txt'])
    assert.ok(ran.logs.includes(`${at} in ${ran === r ? ran.w.dir : ran.args.folder} was a link to ${to}. The link was taken off, and what it leads to was not touched`), ran.logs)
    keptClean(ran)
  }
  // What was behind it was never taken for a file to keep, and the tracked one is told as put back.
  assert.deepEqual(whole(path.join(s.runDir, 'left-1')), ['README.md'])
  assert.match(s.logs, /They are in \S+left-1 now, and it is as git knows it: README\.md \(put back as it was\)/)
})

const edits = (r: { dir: string }): void => {
  put(r.dir, 'README.md', 'my own words\n')
  put(r.dir, 'notes/mine.txt', 'mine')
}
const edited = (r: Ran): void => {
  assert.deepEqual([read(r.w.dir, 'README.md'), read(r.w.dir, 'notes', 'mine.txt')], ['my own words\n', 'mine'])
  assert.ok(!fs.existsSync(path.join(r.runDir, 'left-1')))
  assert.match(r.logs, /slugs has changes that nothing of this pair made, and they are left as they are: README\.md, notes\/mine\.txt/)
}
const undone = (r: Ran): void => {
  sh(r.w.dir, 'checkout', '--', 'README.md')
  fs.rmSync(path.join(r.w.dir, 'notes'), { recursive: true })
}

test("what somebody changes in the step's folder while the builder works stays as it is, no check runs on it, and the run goes on once it is gone", async () => {
  const w = world()
  const r = await pair({ w, plays: { implementer: (q, n) => {
    edits(w)
    return builds()(q, n)
  } } })
  assert.deepEqual([r.result.stopPoint, r.result.answer], ['build', undefined])
  assert.match(String(r.result.problem), /has changes that nothing of this pair made, and they are left as they are: README\.md, notes\/mine\.txt\. Once that folder is as git knows it, this can be gone on from$/)
  assert.equal(r.of('step_end', 'judge the build')[0]?.known, false)
  edited(r)
  undone(r)
  const next = await pair({ after: r })
  assert.equal(next.result.status, 'complete', JSON.stringify(next.result))
  assert.deepEqual(labels(next), ['faults'])
})

test("nor are checks written beside it, or committed beside it, and it is there at the end of a pair that is complete", async () => {
  const w = world()
  const first = await pair({ w, plays: { compare: (q, n) => {
    edits(w)
    return { output: { demands: [{ says: 'words are joined', from: ['C1', 'B1'] }, { says: 'an empty text is refused', from: ['C2', 'B2'] }], differ: [] } }
  } } })
  assert.equal(first.result.stopPoint, 'readings')
  assert.deepEqual(labels(first), ['reading-check', 'reading-build', 'compare'])
  edited(first)
  undone(first)
  // While the faults are in the second folder.
  const next = await pair({ after: first, each: (lines) => {
    if (lines.some((l) => l.type === 'step_start' && l.name === 'plant F1') && !fs.existsSync(path.join(w.dir, 'notes'))) edits(w)
  } })
  assert.deepEqual([next.result.stopPoint, labels(next)], ['faults', ['checks', 'implementer', 'faults']], JSON.stringify(next.result))
  assert.match(String(next.result.problem), /^the checks could not be committed: .*nothing of this pair made/)
  edited(next)
  undone(next)
  const last = await pair({ after: next, each: (lines) => {
    if (lines.some((l) => l.type === 'step_end' && l.name === 'commit the checks') && !fs.existsSync(path.join(w.dir, 'notes'))) edits(w)
  } })
  assert.deepEqual([last.result.status, labels(last)], ['complete', []])
  assert.ok(!fs.existsSync(path.join(last.runDir, 'left-1')))
})

test('a build that came back as the run was ended is left where it is, and the run that goes on commits it', async () => {
  const ac = new AbortController()
  const r = await pair({ over: { signal: ac.signal }, plays: { implementer: (q, n) => {
    const got = builds()(q, n)
    ac.abort()
    return got
  } } })
  assert.equal(r.end.how, 'interrupted')
  assert.equal(r.of('step_start', 'land').length, 0)
  assert.equal(read(r.args.folder, 'src', 'slug.mjs'), GOOD)
  assert.match(r.logs, /what was built is in \S+, in no commit of the step's branch, and is left there for the run that goes on/)
  assert.equal(notLeft(r), '')
  const next = await pair({ after: r })
  assert.deepEqual([next.result.status, labels(next)], ['complete', ['faults']], JSON.stringify(next.result))
  // Once it is taken nothing may lie there.
  put(next.args.folder, 'src/new.mjs', 'x')
  assert.match(notLeft(next), /has changes that are in no commit: src\/new\.mjs/)
})

test('a file that cannot be taken out of a folder is said, with where its copy is', async (t) => {
  const real = fs.rmSync
  t.mock.method(fs, 'rmSync', (p: fs.PathLike, o?: fs.RmOptions) => {
    if (String(p).endsWith('open.xlsx')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
    return real(p, o)
  })
  const r = await pair({ plays: { implementer: (q, n) => {
    put(q.cwd, 'open.xlsx', 'a sheet')
    return fails(q, n)
  } } })
  assert.match(r.logs, /slugs-build-\S+ could not be put back as git knows it: EPERM: operation not permitted\. What was changed in it was copied first, into \S+left-1/)
  assert.equal(read(r.runDir, 'left-1', 'open.xlsx'), 'a sheet')
})

test('what who writes the checks left is in the log too, with where it is', async () => {
  const r = await pair({ plays: { checks: writes() } })
  assert.equal(r.result.head, headIn(r.w.dir))
  assert.match(r.logs, new RegExp(`the step's folder had changes that are in no commit\\. They are in \\S+draft-1 now, and it is as git knows it: ${TEST.replaceAll('.', '\\.')}`))
  keptClean(r)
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

test('a fault is put in and taken out without a byte going through a link, whatever a command puts in the place of its file', async () => {
  // The build's file has a second name elsewhere. With the first fault in, the check puts a link in the place of its
  // folder, and with the second one it gives the file another second name.
  const [named, linked, hard] = [outside(), outside(), outside()]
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
