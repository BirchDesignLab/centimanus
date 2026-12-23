// How long compare takes on made up worktrees: a capture of 446 and of 2,000 small files, then
// `now` and one build with 200 files added. It costs nothing and starts no vendor. Everything is
// made in a temp folder and removed.
//
//   node --disable-warning=ExperimentalWarning scripts/probes/compare-timings.mjs [<src folder>]
//
// The folder is compare/src unless one is named, so an older copy of it can be timed the same way.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const SRC = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '..', '..', 'compare', 'src'))
const load = (name) => import(pathToFileURL(path.join(SRC, name)).href)
const { now, pin } = await load('compare.ts')
const { build } = await load('units.ts')
const { storePlace } = await load('where.ts')

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'compare-timings-')))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=no-hooks', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })

function world(count) {
  const root = fs.mkdtempSync(path.join(base, 'repo-'))
  const data = fs.mkdtempSync(path.join(base, 'data-'))
  for (let i = 0; i < count; i++) {
    const file = path.join(root, `src/${i % 40}/${i}.ts`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `export const x${i} = ${i}\n`.repeat(20))
  }
  git(root, 'init', '-q')
  git(root, 'config', 'core.autocrlf', 'false')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'start')
  return { root, data }
}

const rows = []
function timed(what, job) {
  const started = performance.now()
  const result = job()
  rows.push([what, Math.round(performance.now() - started)])
  return result
}

try {
  for (const count of [446, 2000]) {
    const w = world(count)
    timed(`${count} files: first pin`, () => pin(w))
    fs.appendFileSync(path.join(w.root, 'src/0/0.ts'), 'one more line\n')
    timed(`${count} files: now, one edit`, () => now(w))
    timed(`${count} files: pin again`, () => pin(w))
  }
  const w = world(10)
  pin(w)
  for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(w.root, `added-${i}.txt`), `${i}\n`)
  const n = timed('200 added files: now', () => now(w))
  // Code before `storePlace` kept its one store under `compare`.
  const older = path.join(w.data, 'compare')
  const dir = storePlace ? storePlace(w.data, w.root) : path.join(older, fs.readdirSync(older)[0])
  const built = timed('200 added files: one build', () => build({ dir, git: path.join(dir, 'store.git') }, n.start.tree, n.units))
  if (built.tree !== n.finish.tree) throw new Error('the build does not give the finish')
  for (const [what, ms] of rows) console.log(`${what.padEnd(30)} ${String(ms).padStart(6)} ms`)
} finally {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
