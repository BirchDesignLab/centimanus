// How git takes a link to a folder in a worktree, as a junction and as a true symlink: does a rule like
// `node_modules/` match it, does a listing go through it, and does removing or cleaning the worktree take
// what is behind it? Elsewhere than Windows both are a symlink. Throwaway repositories under sandbox/
// only; it pays for nothing and asks nobody.
//
//   node scripts/probes/worktree-links.mjs

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const base = path.join(import.meta.dirname, '..', '..', 'sandbox')
fs.mkdirSync(base, { recursive: true })
const root = fs.mkdtempSync(path.join(base, 'worktree-links-'))
let config = []
const git = (cwd, ...args) => {
  const got = spawnSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...config, ...args], { cwd, encoding: 'utf8', windowsHide: true })
  return { code: got.status, out: got.stdout.trim(), err: got.stderr.trim() }
}
console.log(`${git(root, '--version').out}, ${process.platform}, core.symlinks ${git(root, 'config', 'core.symlinks').out || 'not set'}`)

// One repository with an ignored folder, and a worktree with a link to it, at the top and one folder down.
let n = 0
function make(kind, rule) {
  const main = path.join(root, `r${++n}`)
  const step = `${main}-step`
  const behind = [path.join(main, 'node_modules', 'i.js'), path.join(main, 'sub', 'node_modules', 'i.js')]
  for (const file of behind) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'x')
  }
  git(main, 'init', '-q', '-b', 'main', '.')
  fs.writeFileSync(path.join(main, '.gitignore'), `${rule}\n`)
  git(main, 'add', '.gitignore')
  git(main, 'commit', '-q', '-m', 'one')
  git(main, 'worktree', 'add', '-q', '-b', 'step', step)
  fs.mkdirSync(path.join(step, 'sub'))
  for (const rel of ['node_modules', path.join('sub', 'node_modules')]) fs.symlinkSync(path.join(main, rel), path.join(step, rel), kind)
  return { main, step, kept: () => behind.every((f) => fs.existsSync(f)) }
}

try {
  // Git for Windows can be set up with core.symlinks off, so the symlink is looked at that way too.
  for (const [title, kind, set] of [['junction', 'junction', []], ['true symlink', 'dir', []], ['true symlink, core.symlinks=false', 'dir', ['-c', 'core.symlinks=false']]]) {
    config = set
    console.log(`\n--- ${title} ---`)
    try {
      for (const rule of ['node_modules/', 'node_modules', '# none']) {
        const r = make(kind, rule)
        console.log(`rule "${rule}": status ${JSON.stringify(git(r.step, 'status', '--porcelain', '--untracked-files=all').out)}, listing ${JSON.stringify(git(r.step, 'ls-files', '--others').out)}`)
      }
      // A rule that matches both kinds, so that the tree is clean and only the link is in question.
      for (const [name, act] of [
        ['worktree remove', (r) => git(r.main, 'worktree', 'remove', r.step)],
        ['worktree remove --force', (r) => git(r.main, 'worktree', 'remove', '--force', r.step)],
        ['clean -fdx', (r) => git(r.step, 'clean', '-fdx')],
      ]) {
        const r = make(kind, 'node_modules')
        const got = act(r)
        console.log(`${name}: code ${got.code}${got.err ? ` (${got.err.replaceAll(root, '...')})` : ''}, worktree ${fs.existsSync(r.step) ? 'there' : 'gone'}, links ${fs.existsSync(path.join(r.step, 'node_modules')) ? 'there' : 'gone'}, what is behind them ${r.kept() ? 'KEPT' : 'DELETED'}`)
      }
    } catch (e) {
      console.log(`could not be made: ${e.code ?? e.message}`)
    }
  }
} finally {
  // Links are not gone through by this one.
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
