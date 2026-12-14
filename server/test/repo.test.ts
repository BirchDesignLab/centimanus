import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { reduce } from '../src/reduce.ts'
import { repoLookup, repoOf } from '../src/repo.ts'
import type { SessionState } from '../src/types.ts'
import { toRow } from '../src/view.ts'

const tmp = (): string => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-repo-')))
const mk = (...parts: string[]): string => {
  const dir = path.join(...parts)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

// Folders laid out as git lays them out (gitrepository-layout): a main checkout has a `.git`
// folder, a linked worktree a `.git` file naming <main>/.git/worktrees/<name>.
function layout() {
  const root = tmp()
  const main = mk(root, 'lab')
  mk(main, '.git', 'worktrees', 'lab-pages-a')
  mk(main, '.git', 'worktrees', 'inner')
  const sibling = mk(root, 'lab-pages-a')
  fs.writeFileSync(path.join(sibling, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'lab-pages-a').replace(/\\/g, '/')}\n`)
  const inner = mk(main, 'sandbox', 'wt', 'inner')
  fs.writeFileSync(path.join(inner, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'inner')}\r\n`)
  return { root, main, sibling, inner }
}

test('a folder is shown under its repository: the main checkout, a subfolder of it, and its worktrees beside it or inside it', () => {
  const l = layout()
  assert.deepEqual(repoOf(l.main), { project: 'lab', worktree: null })
  assert.deepEqual(repoOf(mk(l.main, 'scripts', 'mobile', 'shots')), { project: 'lab', worktree: null }, 'not a project named "shots"')
  assert.deepEqual(repoOf(l.sibling), { project: 'lab', worktree: 'lab-pages-a' }, 'a worktree beside the main checkout is the same project')
  assert.deepEqual(repoOf(mk(l.sibling, 'lib')), { project: 'lab', worktree: 'lab-pages-a' })
  assert.deepEqual(repoOf(l.inner), { project: 'lab', worktree: 'inner' }, 'a worktree inside the main checkout is found before the checkout around it')
})

test('what cannot be read is nothing known, and a `.git` file that names no worktree is a checkout of its own', () => {
  const root = tmp()
  assert.equal(repoOf(mk(root, 'loose', 'deep')), null)
  assert.equal(repoOf(path.join(root, 'not', 'there')), null)
  const sub = mk(root, 'vendored')
  fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../.git/modules/vendored\n')
  assert.deepEqual(repoOf(sub), { project: 'vendored', worktree: null })
  fs.writeFileSync(path.join(sub, '.git'), 'not what git writes')
  assert.deepEqual(repoOf(sub), { project: 'vendored', worktree: null })
})

test('an answer is kept for five minutes, nothing known included, and a read that throws is nothing known', () => {
  let now = 0
  let reads = 0
  const lookup = repoLookup(() => now, (cwd) => {
    reads += 1
    if (cwd === 'bad') throw new Error('disk')
    return cwd === 'none' ? null : { project: 'lab', worktree: null }
  })
  assert.deepEqual([lookup('a'), lookup('a'), lookup('none'), lookup('none'), lookup('bad')], [{ project: 'lab', worktree: null }, { project: 'lab', worktree: null }, null, null, null])
  assert.equal(reads, 3)
  now = 5 * 60_000
  lookup('a')
  assert.equal(reads, 4, 'read again once it is five minutes old')
})

test('a row takes its project and worktree from the lookup, and the folder\'s name when nothing is known', () => {
  let s: SessionState | undefined
  let at = 1_000_000
  for (const e of [{ hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { hook_event_name: 'Stop' }]) s = reduce(s, { session_id: 'aaa', cwd: 'C:\\src\\lab-pages-a', ...e }, (at += 1000))
  assert.ok(s)
  const ctx = { now: at + 60_000, desktop: () => null, desktopKnown: false }
  assert.deepEqual([toRow(s, ctx)?.project, toRow(s, ctx)?.branch], ['lab-pages-a', null])
  const known = toRow(s, { ...ctx, repo: (cwd: string) => (cwd === 'C:\\src\\lab-pages-a' ? { project: 'lab', worktree: 'lab-pages-a' } : null) })
  assert.deepEqual([known?.project, known?.branch], ['lab', 'lab-pages-a'])
  assert.deepEqual([toRow(s, { ...ctx, repo: () => null })?.project], ['lab-pages-a'])
})
