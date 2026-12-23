// Writes compare/test/older-store.json: a small store as compare kept it before its locks were holds,
// for older.test.ts. It is made by that code itself, taken from a commit of this repository.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/compare-older-store.mjs [--commit 5b8fe3a]
//
// A start, two captures and one run of a made up project, all in a new folder under sandbox/ that is
// removed again. Files of text are kept as text, with the folders they name written as <root>, <store>,
// <data> and <node>, so nothing of this machine is in it; any other file is kept in base64.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const at = process.argv.indexOf('--commit')
const commit = at < 0 ? '5b8fe3a' : process.argv[at + 1]
fs.mkdirSync(path.join(ROOT, 'sandbox'), { recursive: true })
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(ROOT, 'sandbox', 'older-store-')))

const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })

try {
  // The older code, file by file, so no archive program is asked for.
  const code = path.join(base, 'code')
  for (const file of git(ROOT, 'ls-tree', '-r', '--name-only', '--full-tree', commit, 'compare/src').toString().trim().split('\n')) {
    fs.mkdirSync(path.dirname(path.join(code, file)), { recursive: true })
    fs.writeFileSync(path.join(code, file), git(ROOT, 'show', `${commit}:${file}`))
  }
  const { now, pin, run } = await import(pathToFileURL(path.join(code, 'compare', 'src', 'compare.ts')).href)

  const [root, data] = [path.join(base, 'project'), path.join(base, 'data')]
  const write = (name, body) => fs.writeFileSync(path.join(root, name), body)
  fs.mkdirSync(root)
  git(root, 'init', '-q')
  write('a.txt', 'a\n')
  write('b.txt', 'b\n')
  write('check.mjs', "process.stdout.write(JSON.stringify({ verdict: 'pass', summary: 'nothing to say' }) + '\\n')\n")
  write('recipe.json', '{ "check": ["node", "check.mjs"], "pinned": ["check.mjs"] }\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'start')
  const where = { root, data }
  pin(where)
  write('a.txt', 'A\n')
  now(where)
  write('b.txt', 'B\n')
  now(where)
  const [key] = fs.readdirSync(path.join(data, 'compare'))
  const store = path.join(data, 'compare', key)
  await run({ ...where, a: [1], b: [2], recipe: 'recipe.json', work: path.dirname(store) })

  // The longest first: the store is in the data folder.
  const places = [[store, '<store>'], [data, '<data>'], [root, '<root>'], [process.execPath, '<node>']]
  const files = {}
  for (const d of fs.readdirSync(store, { recursive: true, withFileTypes: true })) {
    if (!d.isFile()) continue
    const file = path.join(d.parentPath, d.name)
    const bytes = fs.readFileSync(file)
    let text = bytes.toString('utf8')
    const isText = !text.includes('\0') && Buffer.from(text).equals(bytes)
    for (const [folder, called] of places) {
      // As JSON has it, and as git's settings do.
      text = text.replaceAll(JSON.stringify(folder).slice(1, -1), called).replaceAll(folder.split(path.sep).join('/'), called)
    }
    files[path.relative(store, file).split(path.sep).join('/')] = isText ? { text } : { base64: bytes.toString('base64') }
  }
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)))
  fs.writeFileSync(path.join(ROOT, 'compare', 'test', 'older-store.json'), `${JSON.stringify({ madeBy: git(ROOT, 'rev-parse', commit).toString().trim(), files: sorted }, null, 1)}\n`)
  console.log(`${Object.keys(sorted).length} files of ${commit} kept`)
} finally {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
