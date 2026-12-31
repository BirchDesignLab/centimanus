// How git takes a link to a folder in a worktree: does a rule like `node_modules/` match it, does a listing go
// through it, and does removing or cleaning the worktree take what is behind it? A junction on Windows, a
// symlink elsewhere. Throwaway repositories under sandbox/ only; it pays for nothing and asks nobody.
//
//   node scripts/probes/worktree-links.mjs

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const base = path.join(import.meta.dirname, '..', '..', 'sandbox')
fs.mkdirSync(base, { recursive: true })
const root = fs.mkdtempSync(path.join(base, 'worktree-links-'))
const git = (cwd, ...args) => {
  const got = spawnSync('git', ['-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args], { cwd, encoding: 'utf8', windowsHide: true })
  return { code: got.status, out: got.stdout.trim(), err: got.stderr.trim() }
}
console.log(`${git(root, '--version').out}, ${process.platform}`)

// One repository with an ignored folder, and a worktree with a link to it.
function make(name, rule) {
  const main = path.join(root, name)
  const step = path.join(root, `${name}-step`)
  fs.mkdirSync(path.join(main, 'node_modules', 'p'), { recursive: true })
  git(main, 'init', '-q', '-b', 'main', '.')
  fs.writeFileSync(path.join(main, '.gitignore'), `${rule}\n`)
  fs.writeFileSync(path.join(main, 'node_modules', 'p', 'i.js'), 'x')
  git(main, 'add', '.gitignore')
  git(main, 'commit', '-q', '-m', 'one')
  git(main, 'worktree', 'add', '-q', '-b', 'step', step)
  fs.symlinkSync(path.join(main, 'node_modules'), path.join(step, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  return { main, step, kept: () => fs.existsSync(path.join(main, 'node_modules', 'p', 'i.js')) }
}

try {
  for (const rule of ['node_modules/', 'node_modules', '# none']) {
    const r = make(`rule-${rule.replace(/\W/g, '') || 'x'}-${rule.length}`, rule)
    console.log(`rule "${rule}": status ${JSON.stringify(git(r.step, 'status', '--porcelain').out)}, listing ${JSON.stringify(git(r.step, 'ls-files', '--others').out)}`)
  }
  for (const [name, act] of [
    ['worktree remove', (r) => git(r.main, 'worktree', 'remove', r.step)],
    ['worktree remove --force', (r) => git(r.main, 'worktree', 'remove', '--force', r.step)],
    ['clean -fdx', (r) => git(r.step, 'clean', '-fdx')],
    ['worktree remove --force, the link taken off first', (r) => (fs.unlinkSync(path.join(r.step, 'node_modules')), git(r.main, 'worktree', 'remove', '--force', r.step))],
  ]) {
    const r = make(`act-${name.replace(/\W+/g, '-')}`, 'node_modules/')
    const got = act(r)
    console.log(`${name}: code ${got.code}${got.err ? ` (${got.err.replaceAll(root, '...')})` : ''}, worktree ${fs.existsSync(r.step) ? 'there' : 'gone'}, what is behind the link ${r.kept() ? 'KEPT' : 'DELETED'}`)
  }
} finally {
  // Links are not gone through by this one.
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
