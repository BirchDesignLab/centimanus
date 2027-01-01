// Where a branch stands, by git's own files. The repositories are made by the real git, so that the files
// are git's own: loose, packed, and as a linked worktree sees them.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { tmp } from '../../records/test/helpers.ts'
import { defaultOf, tipOf } from '../src/tip.ts'

function repository() {
  const root = tmp('conductor-tip')
  const repo = path.join(root, 'app')
  fs.mkdirSync(repo)
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  const commit = (words: string): string => (git('commit', '-q', '--allow-empty', '-m', words), git('rev-parse', 'HEAD'))
  git('init', '-q', '-b', 'main')
  return { root, repo, git, commit }
}
const why = (folder: string, branch: string): string => {
  const t = tipOf(folder, branch)
  return t.known ? assert.fail(t.value) : t.why
}

test('the commit of a branch, loose, packed and moved on since it was packed, by the repository and by a worktree of it', () => {
  const r = repository()
  const first = r.commit('one')
  r.git('branch', 'site/a')
  assert.deepEqual(tipOf(r.repo, 'site/a'), { known: true, value: first })
  r.git('pack-refs', '--all')
  assert.equal(fs.existsSync(path.join(r.repo, '.git', 'refs', 'heads', 'site', 'a')), false, 'git has packed it')
  assert.deepEqual(tipOf(r.repo, 'site/a'), { known: true, value: first })
  const second = r.commit('two')
  assert.deepEqual([tipOf(r.repo, 'main'), tipOf(r.repo, 'site/a')], [{ known: true, value: second }, { known: true, value: first }])
  const tree = path.join(r.root, 'app-site-a')
  r.git('worktree', 'add', '-q', tree, 'site/a')
  assert.deepEqual([tipOf(tree, 'site/a'), tipOf(tree, 'main')], [{ known: true, value: first }, { known: true, value: second }])
})

test('whatever cannot be read is not known: no checkout, no such branch, a name that leads elsewhere, a file with no commit', () => {
  const r = repository()
  r.commit('one')
  assert.match(why(path.join(r.root, 'nowhere'), 'main'), /no git checkout/)
  assert.match(why(r.repo, 'site-a'), /in none of git's files/)
  // The end of another branch's line is no line of its own.
  r.git('branch', 'site/a')
  r.git('pack-refs', '--all')
  assert.match(why(r.repo, 'a'), /in none of git's files/)
  for (const name of ['../../HEAD', 'a/../main', '', 'a\\b']) assert.match(why(r.repo, name), /no branch of such a name/)
  fs.writeFileSync(path.join(r.repo, '.git', 'refs', 'heads', 'main'), 'ref: refs/heads/other\n')
  assert.match(why(r.repo, 'main'), /names no commit/)
})

test("origin's default branch, as a clone has it and a worktree of it sees it; where nothing says it, it is not known", () => {
  const r = repository()
  r.commit('one')
  assert.equal(defaultOf(r.repo).known, false)
  r.git('update-ref', 'refs/remotes/origin/release/next', 'HEAD')
  r.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release/next')
  r.git('worktree', 'add', '-q', '-b', 'site/a', path.join(r.root, 'app-site-a'))
  for (const at of [r.repo, path.join(r.root, 'app-site-a')]) assert.deepEqual(defaultOf(at), { known: true, value: 'release/next' })
  assert.equal(defaultOf(path.join(r.root, 'nowhere')).known, false)
})
