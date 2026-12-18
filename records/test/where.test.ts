// Which project a folder belongs to, and which branch it has out, read from the `.git` entry alone.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { ROOT, branchOf, dataDir, dataFolder, projectOf, recordsFile } from '../src/where.ts'
import { mk, tmp } from './helpers.ts'

// Folders laid out as git lays them out (gitrepository-layout): a main checkout has a `.git`
// folder, a linked worktree a `.git` file naming <main>/.git/worktrees/<name>.
function build() {
  const root = tmp('where')
  const main = mk(root, 'lab')
  mk(main, '.git', 'worktrees', 'side')
  fs.writeFileSync(path.join(main, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  fs.writeFileSync(path.join(main, '.git', 'worktrees', 'side', 'HEAD'), 'ref: refs/heads/feature/records\n')
  const side = mk(root, 'lab-side')
  fs.writeFileSync(path.join(side, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'side').replace(/\\/g, '/')}\n`)
  return { root, main, side }
}

test('a main checkout is its own project, and so is a subfolder of it', () => {
  const l = build()
  assert.deepEqual(projectOf(l.main), { project: 'lab', root: l.main, worktree: null })
  assert.deepEqual(projectOf(mk(l.main, 'scripts', 'deep', 'er')), { project: 'lab', root: l.main, worktree: null }, 'not a project named "er"')
})

test('a linked worktree is the project of its main checkout, named by the worktree', () => {
  const l = build()
  assert.deepEqual(projectOf(l.side), { project: 'lab', root: l.main, worktree: 'side' })
  assert.deepEqual(projectOf(mk(l.side, 'lib')), { project: 'lab', root: l.main, worktree: 'side' })
})

test('a worktree inside the main checkout is found before the checkout around it', () => {
  const l = build()
  const inner = mk(l.main, 'sandbox', 'wt', 'inner')
  fs.writeFileSync(path.join(inner, '.git'), `gitdir: ${path.join(l.main, '.git', 'worktrees', 'side')}\r\n`)
  assert.deepEqual(projectOf(inner), { project: 'lab', root: l.main, worktree: 'side' })
})

test('a .git file that names no worktree (a submodule) is a checkout of its own', () => {
  const root = tmp('where')
  const sub = mk(root, 'vendored')
  fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../.git/modules/vendored\n')
  assert.deepEqual(projectOf(sub), { project: 'vendored', root: sub, worktree: null })
  fs.writeFileSync(path.join(sub, '.git'), 'not what git writes')
  assert.deepEqual(projectOf(sub), { project: 'vendored', root: sub, worktree: null })
})

test('nothing found, or a folder that is not there, is null', () => {
  const root = tmp('where')
  assert.equal(projectOf(mk(root, 'loose', 'deep')), null)
  assert.equal(projectOf(path.join(root, 'not', 'there')), null)
  assert.equal(branchOf(mk(root, 'loose2')), null)
})

test('the branch is read from HEAD of the main checkout or of the worktree', () => {
  const l = build()
  assert.equal(branchOf(l.main), 'main')
  assert.equal(branchOf(mk(l.main, 'a', 'b')), 'main')
  assert.equal(branchOf(l.side), 'feature/records')
  assert.equal(branchOf(mk(l.side, 'lib')), 'feature/records')
})

test('a detached head, or a HEAD that is missing, has no branch', () => {
  const l = build()
  fs.writeFileSync(path.join(l.main, '.git', 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n')
  assert.equal(branchOf(l.main), null)
  fs.rmSync(path.join(l.main, '.git', 'worktrees', 'side', 'HEAD'))
  assert.equal(branchOf(l.side), null)
})

test('a submodule reads its branch from the git folder its file points to', () => {
  const root = tmp('where')
  const sub = mk(root, 'vendored')
  mk(root, 'gitdata')
  fs.writeFileSync(path.join(root, 'gitdata', 'HEAD'), 'ref: refs/heads/dev\n')
  fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../gitdata\n')
  assert.equal(branchOf(sub), 'dev')
})

test('the data folder and the records file follow the environment, else the repository', () => {
  const had = { data: process.env.CENTIMANUS_DATA, file: process.env.CENTIMANUS_RECORDS }
  try {
    delete process.env.CENTIMANUS_DATA
    delete process.env.CENTIMANUS_RECORDS
    assert.equal(dataDir(), dataFolder(ROOT, {}).dir)
    assert.equal(recordsFile(), path.join(dataFolder(ROOT, {}).dir, 'records.db'))
    process.env.CENTIMANUS_DATA = path.join(ROOT, 'elsewhere')
    assert.equal(recordsFile(), path.join(ROOT, 'elsewhere', 'records.db'))
    process.env.CENTIMANUS_RECORDS = path.join(ROOT, 'x', 'mine.db')
    assert.equal(recordsFile(), path.join(ROOT, 'x', 'mine.db'))
  } finally {
    for (const [key, value] of [['CENTIMANUS_DATA', had.data], ['CENTIMANUS_RECORDS', had.file]] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  assert.equal(path.basename(ROOT).length > 0 && fs.existsSync(path.join(ROOT, 'package.json')), true, 'ROOT is the repository')
})

// The same rule, and the same cases, as server/test/config.test.ts and engine/test/runfolder.test.ts.
// Folders shaped as git shapes them (gitrepository-layout): a main checkout with a `.git` folder, and
// a linked worktree whose `.git` file names <main>/.git/worktrees/<name>, which holds `commondir`.
function layout() {
  const top = tmp('where')
  const main = path.join(top, 'main')
  const entry = path.join(main, '.git', 'worktrees', 'side')
  fs.mkdirSync(entry, { recursive: true })
  fs.writeFileSync(path.join(entry, 'commondir'), '../..\n')
  const side = path.join(top, 'side')
  fs.mkdirSync(side)
  fs.writeFileSync(path.join(side, '.git'), `gitdir: ${entry.replace(/\\/g, '/')}\n`)
  return { top, main, side, entry }
}

test('the data folder: a main checkout, a linked worktree, a bare gitdir, an unreadable .git, CENTIMANUS_DATA', () => {
  const l = layout()
  const none = {}
  assert.deepEqual(dataFolder(l.main, none), { dir: path.join(l.main, 'data'), why: 'this checkout' })
  assert.deepEqual(dataFolder(l.side, none), { dir: path.join(l.main, 'data'), why: 'main checkout' })
  // A relative gitdir finds the same place.
  const rel = path.join(l.top, 'rel')
  fs.mkdirSync(rel)
  fs.writeFileSync(path.join(rel, '.git'), 'gitdir: ../main/.git/worktrees/side\n')
  assert.deepEqual(dataFolder(rel, none), { dir: path.join(l.main, 'data'), why: 'main checkout' })
  // A gitdir with no commondir (a submodule, say) is a checkout of its own.
  const bare = path.join(l.top, 'bare')
  fs.mkdirSync(path.join(bare, '..', 'gitdata'), { recursive: true })
  fs.mkdirSync(bare)
  fs.writeFileSync(path.join(bare, '.git'), 'gitdir: ../gitdata\n')
  assert.deepEqual(dataFolder(bare, none), { dir: path.join(bare, 'data'), why: 'this checkout' })
  // Unreadable or unexpected: a file that says nothing, a gitdir that is not there, a common dir that is
  // not a `.git` folder, no `.git` at all. None throws; each is this checkout's own.
  const odd = (name: string, text: string | null, commondir?: string): string => {
    const dir = path.join(l.top, name)
    fs.mkdirSync(dir)
    if (text !== null) fs.writeFileSync(path.join(dir, '.git'), text)
    if (commondir !== undefined) {
      fs.mkdirSync(path.join(l.top, `${name}-entry`))
      fs.writeFileSync(path.join(l.top, `${name}-entry`, 'commondir'), commondir)
    }
    return dir
  }
  for (const dir of [
    odd('garbage', 'not a git file\n'),
    odd('empty', ''),
    odd('missing', `gitdir: ${path.join(l.top, 'nowhere').replace(/\\/g, '/')}\n`),
    odd('notgit', 'gitdir: ../notgit-entry\n', '../main'),
    odd('nogit', null),
  ]) assert.deepEqual(dataFolder(dir, none), { dir: path.join(dir, 'data'), why: 'this checkout' }, dir)
  // CENTIMANUS_DATA wins, in a worktree too, and an empty one is not set.
  const elsewhere = path.join(l.top, 'elsewhere')
  assert.deepEqual(dataFolder(l.side, { CENTIMANUS_DATA: elsewhere }), { dir: elsewhere, why: 'CENTIMANUS_DATA' })
  assert.deepEqual(dataFolder(l.side, { CENTIMANUS_DATA: '' }), { dir: path.join(l.main, 'data'), why: 'main checkout' })
})

