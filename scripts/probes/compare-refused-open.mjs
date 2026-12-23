// What git says, and leaves behind, when it may not open a file: the two commands compare relies on
// (compare/src/capture.ts). It costs nothing and starts no vendor. Windows only: it holds two files
// with a handle that shares nothing, so no access rule is set and an administrator is refused too.
//
//   node scripts/probes/compare-refused-open.mjs
//
// It works in a throwaway folder under sandbox/, removed at the end. Expected: `update-index` stops
// at the first file it may not open; `add -u --ignore-errors` exits 1, names each, and leaves the
// entry of each as it was.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

if (process.platform !== 'win32') {
  console.log('Windows only: nothing run')
  process.exit(0)
}

const ROOT = path.resolve(import.meta.dirname, '..', '..')
fs.mkdirSync(path.join(ROOT, 'sandbox'), { recursive: true })
const base = fs.mkdtempSync(path.join(ROOT, 'sandbox', 'compare-refused-open-'))
const work = path.join(base, 'work')
const env = { ...process.env, GIT_DIR: path.join(base, 'store.git'), GIT_WORK_TREE: work, GIT_INDEX_FILE: path.join(base, 'index'), LC_ALL: 'C' }
const NONE = 'f'.repeat(40)
const held = []

function git(args, input = '', given = env) {
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: base, env: given, input, encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  console.log(`\n$ git ${args.join(' ')}\nexit ${r.status}\n${(r.stdout + r.stderr).replaceAll('\0', '\n').trim()}`)
}

try {
  fs.mkdirSync(work)
  const names = ['a.txt', 'x.txt', 'y.txt']
  for (const name of names) fs.writeFileSync(path.join(work, name), `${name}\n`)
  git(['--version'])
  git(['init', '-q', '--bare', '--template=', env.GIT_DIR], '', process.env)
  // libuv's UV_FS_O_EXLOCK.
  for (const name of ['x.txt', 'y.txt']) held.push(fs.openSync(path.join(work, name), fs.constants.O_RDONLY | 0x10000000))
  git(['update-index', '--add', '--remove', '-z', '--stdin'], names.map((n) => `${n}\0`).join(''))
  fs.rmSync(env.GIT_INDEX_FILE, { force: true })
  git(['update-index', '-z', '--index-info'], names.map((n) => `100644 ${NONE} 0\t${n}\0`).join(''))
  git(['add', '-u', '--ignore-errors'])
  git(['ls-files', '-s', '-z'])
} finally {
  for (const fd of held) fs.closeSync(fd)
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
