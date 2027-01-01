import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { judge } from '../src/judge.ts'
import { copyProblem, layOut, MOST_BYTES, MOST_FILES, nameProblem, NotSealed, placeProblem, seal, sealDigest } from '../src/seal.ts'
import type { Seal } from '../src/seal.ts'
import { sh, tmp } from './helpers.ts'

const CHECK = 'test/slug.pair.test.ts'
const HELP = 'test/pair-help.ts'
type Step = { dir: string; head: string; to: string; put: (name: string, text: string) => void; seal: (...claimed: string[]) => Seal; why: (...claimed: string[]) => string[] }

// A step's folder with one commit, and a place for the copy beside it.
function step(files: Record<string, string> = {}): Step {
  const dir = tmp('engine-seal-')
  sh(dir, 'init', '-q', '-b', 'main', '.')
  const put = (name: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
  put('README.md', 'a repo\n')
  put('.gitignore', 'out/\n')
  sh(dir, 'add', '.')
  sh(dir, 'commit', '-q', '-m', 'init')
  const head = sh(dir, 'rev-parse', 'HEAD')
  for (const [name, text] of Object.entries(files)) put(name, text)
  const to = path.join(tmp('engine-run-'), 'sealed')
  const it = (...claimed: string[]): Seal => seal({ checkout: dir, head, claimed, to })
  return {
    dir, head, to, put, seal: it,
    why: (...claimed) => {
      try {
        it(...claimed)
      } catch (e) {
        if (e instanceof NotSealed) return e.why
        throw e
      }
      return assert.fail('it was sealed')
    },
  }
}

test('new files are sealed: a copy, a hash for each and one digest over all, whatever their order', () => {
  const s = step({ [CHECK]: 'the checks\r\n', [HELP]: 'help\n' })
  const made = s.seal(CHECK, CHECK)
  assert.deepEqual(made.files.map((f) => [f.path, f.bytes]).sort(), [[HELP, 5], [CHECK, 12]])
  assert.match(made.digest, /^[0-9a-f]{64}$/)
  assert.equal(sealDigest([...made.files].reverse()), made.digest)
  assert.equal(fs.readFileSync(path.join(s.to, CHECK), 'utf8'), 'the checks\r\n')
  assert.deepEqual([copyProblem(made.files, made.digest, s.to), placeProblem(made.files, s.dir)], [null, null])
  // Nothing changed where they were written, and a copy is never made over another.
  assert.equal(sh(s.dir, 'status', '--porcelain', '-uall').split('\n').length, 2)
  assert.throws(() => s.seal(CHECK), /EEXIST/)
})

test('git knows nothing of a sealed file, asked from a second worktree of the same store', () => {
  const text = 'a line that nobody else has: 4f1c9a\n'
  const s = step({ [CHECK]: text })
  s.seal(CHECK)
  const build = path.join(tmp(), 'build')
  sh(s.dir, 'worktree', 'add', '-q', '-b', 'build', build, s.head)
  // Its name as an object, made without writing one.
  const name = spawnSync('git', ['hash-object', '--stdin'], { cwd: build, input: text, encoding: 'utf8' }).stdout.trim()
  assert.match(name, /^[0-9a-f]{40}/)
  assert.ok(!sh(build, 'cat-file', '--batch-all-objects', '--batch-check').includes(name))
  assert.equal(sh(build, 'fsck', '--lost-found'), '')
  assert.ok(!sh(build, 'log', '--all', '--name-only').includes('pair'))
})

test('a tracked file that was changed, a file that was added to git and a commit are refused, each with its reason', () => {
  const s = step({ [CHECK]: 'x' })
  s.put('README.md', 'changed\n')
  s.put('added.pair.ts', 'x')
  sh(s.dir, 'add', 'added.pair.ts')
  const why = s.why(CHECK)
  assert.equal(why.length, 2)
  assert.ok(why.some((w) => /"README\.md" is a file that git tracks/.test(w)) && why.some((w) => /"added\.pair\.ts" was added to git/.test(w)))
  sh(s.dir, 'commit', '-q', '-a', '-m', 'mine')
  assert.match(String(s.why(CHECK)), /something was committed/)
  assert.equal(fs.existsSync(s.to), false)
  const gone = step({ [CHECK]: 'x' })
  fs.rmSync(path.join(gone.dir, 'README.md'))
  assert.match(String(gone.why(CHECK)), /"README\.md" is a file that git tracks/)
})

test('a name that is not plain, that leads elsewhere or that has no "pair" in it is refused', () => {
  for (const name of [CHECK, 'test_slug_pair.py', 'SlugPairTest.java', 'a/b-c/_x.pair.ts', '.hid/pair.ts']) assert.equal(nameProblem(name), null, name)
  for (const name of ['a b.pair.ts', 'ä.pair.ts', 'a$.pair.ts', '-a.pair.ts', 'a/-b/pair.ts', 'a\\pair.ts', 'a:pair.ts']) assert.match(String(nameProblem(name)), /only letters/, name)
  for (const name of ['../pair.ts', 'a/../pair.ts', './pair.ts', '/a/pair.ts', 'a//pair.ts', '.git/hooks/pair', '.GIT/pair']) assert.match(String(nameProblem(name)), /somewhere else/, name)
  for (const name of ['nul/pair.ts', 'COM1.pair.ts', 'pair.']) assert.match(String(nameProblem(name)), /Windows/, name)
  for (const name of ['slug.test.ts', 'pair/slug.test.ts']) assert.match(String(nameProblem(name)), /"pair" in it/, name)
  assert.equal(step({ [CHECK]: 'x', 'test/slug.test.ts': 'x', 'a b.pair.ts': 'x' }).why(CHECK).length, 2)
})

test('no new file, one that is only said to be there or is ignored, too many and too much are refused', () => {
  assert.match(String(step().why()), /no new file/)
  const s = step({ [CHECK]: 'x', 'out/slug.pair.test.ts': 'x' })
  assert.match(String(s.why(CHECK, 'out/slug.pair.test.ts')), /"out\/slug\.pair\.test\.ts" is said to have a check/)
  assert.match(String(s.why(CHECK, 'gone.pair.ts')), /"gone\.pair\.ts" is said/)
  const many = step(Object.fromEntries(Array.from({ length: MOST_FILES + 1 }, (_, i) => [`a${i}.pair.ts`, 'x'])))
  assert.match(String(many.why()), /there are 41 new files, and 40 are the most/)
  const half = 'x'.repeat(MOST_BYTES / 2)
  const big = step({ 'a.pair.ts': half, 'b.pair.ts': half })
  big.put('c.pair.ts', 'x')
  assert.match(String(big.why()), /more than 1048576 bytes/)
  fs.rmSync(path.join(big.dir, 'c.pair.ts'))
  assert.equal(big.seal().files.length, 2)
})

test('a link is refused: in the place of a file, on the way to it, and as a second name of its bytes', (t) => {
  const s = step({ [CHECK]: 'x' })
  const other = tmp()
  fs.writeFileSync(path.join(other, 'x.pair.ts'), 'x')
  fs.linkSync(path.join(other, 'x.pair.ts'), path.join(s.dir, 'hard.pair.ts'))
  assert.match(String(s.why(CHECK)), /"hard\.pair\.ts" is a link: its bytes have a second name/)
  fs.rmSync(path.join(s.dir, 'hard.pair.ts'))
  const made = s.seal(CHECK)
  fs.renameSync(path.join(s.dir, 'test'), path.join(other, 'test'))
  fs.symlinkSync(path.join(other, 'test'), path.join(s.dir, 'test'), 'junction')
  assert.equal(placeProblem(made.files, s.dir), `${CHECK} is behind a link`)
  assert.throws(() => layOut({ ...made, copy: s.to, tree: s.dir, again: true }), /is behind a link/)
  assert.throws(() => seal({ checkout: s.dir, head: s.head, claimed: [], to: path.join(tmp(), 'sealed') }), NotSealed)
  const l = step({ [CHECK]: 'x' })
  try {
    fs.symlinkSync(path.join(other, 'x.pair.ts'), path.join(l.dir, 'soft.pair.ts'), 'file')
  } catch {
    t.diagnostic('this account may make no symlink: that case did not run')
    return
  }
  assert.match(String(l.why(CHECK)), /"soft\.pair\.ts" is a link/)
})

test('a copy that was changed is found before it is used, and nothing is written from it', () => {
  const s = step({ [CHECK]: 'one\n', [HELP]: 'help\n' })
  const made = s.seal(CHECK)
  const at = path.join(s.to, CHECK)
  fs.writeFileSync(path.join(s.dir, HELP), 'as it was left\n')
  const found = (why: RegExp): void => {
    assert.match(String(copyProblem(made.files, made.digest, s.to)), why)
    assert.throws(() => layOut({ ...made, copy: s.to, tree: s.dir, again: true }), why)
  }
  fs.writeFileSync(at, 'two\n')
  found(/in the copy test\/slug\.pair\.test\.ts is not what was sealed/)
  fs.rmSync(at)
  found(/is not there/)
  fs.writeFileSync(at, 'one\n')
  assert.equal(copyProblem(made.files, made.digest, s.to), null)
  fs.writeFileSync(path.join(s.to, 'more.pair.ts'), 'x')
  found(/a file that was not sealed/)
  fs.rmSync(path.join(s.to, 'more.pair.ts'))
  // The list comes from a journal: it is held to the digest as well.
  const other = made.files.map((f) => (f.path === CHECK ? { ...f, sha256: '0'.repeat(64) } : f))
  for (const files of [other, made.files.slice(1)]) assert.match(String(copyProblem(files, made.digest, s.to)), /not the one that was sealed/)
  assert.equal(fs.readFileSync(path.join(s.dir, HELP), 'utf8'), 'as it was left\n')
})

test('the files are written out anew where they were, and never over a file of somebody else', () => {
  const s = step({ [CHECK]: 'one\n', [HELP]: 'help\n' })
  const made = s.seal(CHECK)
  fs.writeFileSync(path.join(s.dir, CHECK), 'changed\n')
  assert.equal(placeProblem(made.files, s.dir), `${CHECK} is not what was sealed`)
  fs.rmSync(path.join(s.dir, HELP))
  layOut({ ...made, copy: s.to, tree: s.dir, again: true })
  assert.equal(placeProblem(made.files, s.dir), null)
  assert.equal(fs.readFileSync(path.join(s.dir, CHECK), 'utf8'), 'one\n')

  const build = tmp()
  layOut({ ...made, copy: s.to, tree: build, again: false })
  assert.equal(placeProblem(made.files, build), null)
  // The build has a file of that name: it stays, and no other is written beside it.
  for (const name of [CHECK, HELP]) {
    const own = tmp()
    fs.mkdirSync(path.join(own, 'test'))
    fs.writeFileSync(path.join(own, name), 'mine\n')
    assert.throws(() => layOut({ ...made, copy: s.to, tree: own, again: false }), /of its own/)
    assert.deepEqual([fs.readdirSync(path.join(own, 'test')), fs.readFileSync(path.join(own, name), 'utf8')], [[path.basename(name)], 'mine\n'])
  }
})

test('a run that changes a sealed file is no pass, with the seal asked before and after it', async () => {
  const file = 'slug.pair.test.mjs'
  const text = (act: string): string => `import fs from 'node:fs'\nimport test from 'node:test'\ntest('D1.1 x', () => { ${act} })\n`
  const { NODE_TEST_CONTEXT: _, ...from } = process.env
  for (const [act, word, why] of [['', 'pass', null], [`fs.appendFileSync('${file}', ' ')`, 'not known', `after the run ${file} is not what was sealed`]] as const) {
    const s = step({ [file]: text(act) })
    const made = s.seal(file)
    const got = await judge({ command: 'node --test --test-reporter=junit {files}', checks: [{ id: 'D1.1', file }], cwd: s.dir, scratch: tmp(), timeoutMs: 60_000, from, held: () => copyProblem(made.files, made.digest, s.to) ?? placeProblem(made.files, s.dir) })
    assert.deepEqual([got.checks[0]?.word, got.unknown], [word, why])
  }
})

test('a folder that git cannot read, or that is not the top of its checkout, is an error and no reason for the seat', () => {
  const s = step({ [CHECK]: 'x' })
  for (const checkout of [tmp(), path.join(s.dir, 'test')]) {
    assert.throws(() => seal({ checkout, head: s.head, claimed: [], to: s.to }), (e: unknown) => e instanceof Error && !(e instanceof NotSealed))
  }
})
