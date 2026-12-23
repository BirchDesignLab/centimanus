// The same-file experiment for compare, on this repository's own source. It costs nothing and
// starts no vendor.
//
//   node scripts/probes/compare-inbox-permission.mjs
//
// It copies the files tracked at HEAD into a throwaway git repository under sandbox/, so compare
// has an index and refs of its own to watch. There the developer leaves one unrelated edit, the
// start is pinned, A moves PERMISSION_GRACE_MS from 6500 to 7250 in server/src/view.ts, and B, on
// top of the file A saved, rounds the age down to 500 ms in the provisional check alone. Compare
// then builds neither, A, B and both, and runs compare/recipes/inbox-permission.json on each.
//
// Predicted by reading the source: neither, A and B pass; both fails from 7,250 to 7,499 ms. The
// probe prints what the run says, beside that. The recipe and its check are taken from HEAD, so
// commit them before running. Output is also written to sandbox/compare-probe/<stamp>/.

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const stamp = new Date().toISOString().replace(/[-:.]/g, '')
const OUT = path.join(ROOT, 'sandbox', 'compare-probe', stamp)
const REPO = path.join(OUT, 'repo')
const DATA = path.join(OUT, 'data')
const VIEW = 'server/src/view.ts'
const RECIPE = 'compare/recipes/inbox-permission.json'

let report = ''
const say = (line = '') => {
  report += `${line}\n`
  process.stdout.write(`${line}\n`)
}

const git = (cwd, args, input) => execFileSync('git', args, { cwd, input, maxBuffer: 256 * 1024 * 1024, windowsHide: true, timeout: 120_000 })
// In the throwaway repository only. No hooks, no signing, no line ending changes.
const own = (args) => git(REPO, ['--no-optional-locks', '-c', 'core.hooksPath=no-hooks', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'user.name=probe', '-c', 'user.email=probe@localhost', ...args])

// The files at HEAD, read from git's objects. Nothing in this repository is written.
function copyHead() {
  const entries = git(ROOT, ['ls-tree', '-r', '-z', 'HEAD']).toString('utf8').split('\0').filter(Boolean)
  const files = entries.map((e) => ({ oid: e.slice(0, e.indexOf('\t')).split(' ')[2], mode: e.slice(0, 6), name: e.slice(e.indexOf('\t') + 1) })).filter((f) => f.mode.startsWith('100'))
  const out = git(ROOT, ['cat-file', '--batch'], files.map((f) => `${f.oid}\n`).join(''))
  let at = 0
  for (const f of files) {
    const head = out.indexOf(10, at)
    const size = Number(out.subarray(at, head).toString('utf8').split(' ')[2])
    const file = path.join(REPO, f.name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, out.subarray(head + 1, head + 1 + size))
    at = head + 1 + size + 1
  }
  return files.length
}

// Every file under the throwaway repository, its .git included, and what git says of it.
function picture() {
  const hash = crypto.createHash('sha256')
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(dir, d.name)
      if (d.isDirectory()) walk(file)
      else hash.update(`${path.relative(REPO, file)}\0`).update(fs.readFileSync(file)).update('\0')
    }
  }
  walk(REPO)
  return `${hash.digest('hex')} ${own(['status', '--porcelain=v2']).toString('utf8')}`
}

const env = { ...process.env, CENTIMANUS_DATA: DATA }
const argv = (args) => ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'compare', 'src', 'main.ts'), ...args]
const timings = {}

function compare(label, args) {
  const before = picture()
  const started = Date.now()
  const out = execFileSync(process.execPath, argv(args), { cwd: ROOT, env, encoding: 'utf8', windowsHide: true, timeout: 300_000 })
  timings[label] = Date.now() - started
  if (picture() !== before) throw new Error(`compare ${args[0]} changed the worktree or its repository`)
  return out
}

function edit(name, from, to) {
  const file = path.join(REPO, name)
  const text = fs.readFileSync(file, 'utf8')
  if (text.split(from).length !== 2) throw new Error(`expected "${from}" once in ${name}`)
  fs.writeFileSync(file, text.replace(from, () => to))
}

// The run folders in the store, as full paths.
function runsIn() {
  try {
    const [key] = fs.readdirSync(path.join(DATA, 'compare'))
    const runs = path.join(DATA, 'compare', key, 'runs')
    return fs.readdirSync(runs).map((id) => path.join(runs, id))
  } catch {
    return []
  }
}

// The run, with a third save written into the shared folder while its cells are still running.
function runWithASave(args, save) {
  return new Promise((resolve, reject) => {
    const earlier = new Set(runsIn())
    const started = Date.now()
    const child = spawn(process.execPath, argv(args), { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    let savedAt = null
    let done = false
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    // Cells can be made outside the store. The run's own folder is there once its plan is made, and has
    // no run.json until they are over.
    const running = () => runsIn().some((dir) => !earlier.has(dir) && !fs.existsSync(path.join(dir, 'run.json')))
    const watch = setInterval(() => {
      if (savedAt === null && !done && running()) {
        save()
        savedAt = Date.now() - started
      }
    }, 10)
    const limit = setTimeout(() => child.kill(), 300_000)
    child.on('close', (code) => {
      done = true
      clearInterval(watch)
      clearTimeout(limit)
      timings.run = Date.now() - started
      if (code === 0) resolve({ out, savedAt })
      else reject(new Error(`run exited ${code}: ${err}`))
    })
  })
}

try {
  fs.mkdirSync(REPO, { recursive: true })
  say(`compare, the same-file experiment, on ${git(ROOT, ['rev-parse', '--short', 'HEAD']).toString().trim()}`)
  say(`${copyHead()} tracked files copied to a throwaway repository`)
  own(['init', '-q'])
  own(['config', 'core.autocrlf', 'false'])
  own(['add', '-A'])
  own(['commit', '-q', '-m', 'start'])

  // The developer's own edit, made before the start and left uncommitted.
  fs.appendFileSync(path.join(REPO, 'README.md'), '\nA note the developer is writing.\n')

  say()
  say(compare('pin', ['pin', '--root', REPO]).trim())

  // A saves. Then B saves on top of the file A saved.
  edit(VIEW, 'export const PERMISSION_GRACE_MS = 6500', 'export const PERMISSION_GRACE_MS = 7250')
  edit(VIEW, 'c.now - need.since < PERMISSION_GRACE_MS', 'Math.floor((c.now - need.since) / 500) * 500 < PERMISSION_GRACE_MS')

  const listed = compare('now', ['now', '--root', REPO])
  say(listed.trim())
  const unit = (mark) => {
    const line = listed.split('\n').find((l) => /^ *#\d+ /.test(l) && l.includes(mark))
    if (!line) throw new Error(`no unit with "${mark}"`)
    return line.trim().split(' ')[0]
  }
  const a = unit('= 7250')
  const b = unit('need.provisional')

  const before = fs.readFileSync(path.join(REPO, VIEW), 'utf8')
  const third = `${before}\n// A third save, made while the cells ran.\n`
  const ran = await runWithASave(['run', '--root', REPO, '--a', a, '--b', b, '--recipe', RECIPE], () => fs.writeFileSync(path.join(REPO, VIEW), third))
  say()
  say(ran.out.trim())
  say()
  say(ran.savedAt === null ? 'the third save did not land while the cells ran' : `a third save landed ${ran.savedAt} ms into the run; it is ${fs.readFileSync(path.join(REPO, VIEW), 'utf8') === third ? 'still there' : 'LOST'}`)
  say(compare('show', ['show', '--root', REPO]).trim().split('\n').at(-1))

  // The same two units with their names swapped.
  fs.writeFileSync(path.join(REPO, VIEW), before)
  say()
  say('swapped, A and B:')
  say(
    compare('run, swapped', ['run', '--root', REPO, '--a', b, '--b', a, '--recipe', RECIPE])
      .split('\n')
      .filter((l) => /^(A:|B:|cell |neither |A |B |both )/.test(l))
      .join('\n'),
  )

  say()
  say('predicted: neither pass, A pass, B pass, both fail from 7250 to 7499 ms')
  say('every compare command left the throwaway worktree, its index, refs and status as they were')
  say(`whole commands: ${Object.entries(timings).map(([k, v]) => `${k} ${v} ms`).join(', ')}`)
} finally {
  fs.writeFileSync(path.join(OUT, 'output.txt'), report)
  fs.rmSync(REPO, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
