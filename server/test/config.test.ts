// The data folder: the same rule as engine/src/paths.ts and records/src/where.ts, each a copy of its
// own. The same cases are in engine/test/runfolder.test.ts and records/test/where.test.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { ROOT, dataDir, dataFolder } from '../src/config.ts'

const made: string[] = []
const tmp = (): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'config-data-')))
  made.push(dir)
  return dir
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
})

// Folders shaped as git shapes them (gitrepository-layout): a main checkout with a `.git` folder, and
// a linked worktree whose `.git` file names <main>/.git/worktrees/<name>, which holds `commondir`.
function layout() {
  const top = tmp()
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

test('dataDir() is the folder dataFolder() names for this checkout and the environment', () => {
  assert.equal(dataDir(), dataFolder(ROOT, process.env).dir)
})
