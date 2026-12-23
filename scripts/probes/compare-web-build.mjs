// Installed packages and a build for compare, on this repository's own interface. It costs nothing,
// starts no vendor and downloads nothing.
//
//   node scripts/probes/compare-web-build.mjs
//
// It copies the files tracked at HEAD into a throwaway git repository under sandbox/ and pins the
// start. A lowers `.prose strong` from weight 600 to 500 in web/src/styles.css and so drops the 600
// face from web/src/main.tsx. B raises `.tally b` from 500 to 600. Compare then runs
// compare/recipes/web-build.json on neither, A, B and both: the real `npm ci --ignore-scripts
// --offline` once, the real build in each cell, and a check that reads the built bundle alone.
//
// The table it expects is printed before anything runs. `--offline`: with a cold npm cache the
// install fails, the cells are "does not install", and that is what is reported. The recipe and its
// check are taken from HEAD, so commit them before running. Exit 0: the table came out as expected.
// Output is also written to sandbox/compare-web-build/<stamp>/.

import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const OUT = path.join(ROOT, 'sandbox', 'compare-web-build', new Date().toISOString().replace(/[-:.]/g, ''))
const REPO = path.join(OUT, 'repo')
const DATA = path.join(OUT, 'data')
const RECIPE = 'compare/recipes/web-build.json'
const EXPECTED = { neither: 'pass', A: 'pass', B: 'pass', both: 'fail' }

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
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(dir, d.name)
      if (d.isDirectory()) walk(file)
      else hash.update(`${path.relative(REPO, file)}\0`).update(fs.readFileSync(file)).update('\0')
    }
  }
  walk(REPO)
  return `${hash.digest('hex')} ${own(['status', '--porcelain=v2']).toString('utf8')}`
}

const env = { ...process.env, CENTIMANUS_DATA: DATA }

function compare(args) {
  const before = picture()
  const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'compare', 'src', 'main.ts'), ...args], { cwd: ROOT, env, encoding: 'utf8', windowsHide: true, timeout: 45 * 60_000 })
  if (picture() !== before) throw new Error(`compare ${args[0]} changed the worktree or its repository`)
  return out.trim()
}

function edit(name, from, to) {
  const file = path.join(REPO, name)
  const text = fs.readFileSync(file, 'utf8')
  if (text.split(from).length !== 2) throw new Error(`expected "${from}" once in ${name}`)
  fs.writeFileSync(file, text.replace(from, () => to))
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`
const megabytes = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

function executions() {
  const [key] = fs.readdirSync(path.join(DATA, 'compare'))
  const store = path.join(DATA, 'compare', key)
  const lines = fs.readFileSync(path.join(store, 'executions.jsonl'), 'utf8').trimEnd().split('\n')
  return { store, raw: lines, lines: lines.map((l) => JSON.parse(l)) }
}

try {
  fs.mkdirSync(REPO, { recursive: true })
  say(`compare, installed packages and a build, on ${git(ROOT, ['rev-parse', '--short', 'HEAD']).toString().trim()}`)
  say('A: `.prose strong` goes from weight 600 to 500, and the 600 face is dropped from what is imported')
  say('B: `.tally b` goes from weight 500 to 600')
  say(`expected: ${Object.entries(EXPECTED).map(([cell, outcome]) => `${cell} ${outcome}`).join(', ')}, from one install and one layer`)
  say()
  say(`${copyHead()} tracked files copied to a throwaway repository`)
  own(['init', '-q'])
  own(['config', 'core.autocrlf', 'false'])
  own(['add', '-A'])
  own(['commit', '-q', '-m', 'start'])
  say(compare(['pin', '--root', REPO]))

  edit('web/src/main.tsx', "import '@fontsource/spectral/600.css'\n", '')
  edit('web/src/styles.css', '.prose strong {\n  font-weight: 600;', '.prose strong {\n  font-weight: 500;')
  edit('web/src/styles.css', '  font-size: 20px;\n  font-weight: 500;\n  color: var(--ink);\n  font-variant-numeric', '  font-size: 20px;\n  font-weight: 600;\n  color: var(--ink);\n  font-variant-numeric')
  const listed = compare(['now', '--root', REPO])
  say(listed)
  // B's is the first unit of the styles: `.tally b` is above `.prose strong`.
  const units = listed.split('\n').filter((l) => /^ *#\d+ /.test(l)).map((l) => ({ id: l.trim().split(' ')[0], styles: l.includes('styles.css') }))
  const b = units.find((u) => u.styles)
  const a = units.filter((u) => u !== b)
  if (units.length !== 3 || !b) throw new Error(`expected three units, and there are ${units.length}`)

  say()
  const started = Date.now()
  const table = compare(['run', '--root', REPO, '--a', a.map((u) => u.id).join(','), '--b', b.id, '--recipe', RECIPE])
  const whole = Date.now() - started
  say(table)

  const { store, raw, lines } = executions()
  say()
  say('executions.jsonl:')
  for (const line of raw) say(line)
  say()
  const installs = lines.filter((l) => l.kind === 'install')
  for (const l of installs) {
    say(`install: ${seconds(l.ms)}, exit ${l.exit}${l.packages ? `, ${l.packages.map((p) => `${p.path} ${p.files} files, ${megabytes(p.bytes)}`).join(', ')}` : ''}`)
    if (!l.packages) for (const name of [l.out, l.err]) say(`${path.basename(name)}:\n${fs.readFileSync(path.join(store, name), 'utf8').trim()}`)
  }
  const attempts = lines.filter((l) => l.kind === 'attempt')
  for (const l of attempts) say(`${l.cell}: packages copied in ${l.layer ? seconds(l.layer.copyMs) : '-'}, built in ${l.build ? seconds(l.build.ms) : '-'}, checked in ${l.check ? seconds(l.check.ms) : '-'}, whole attempt ${seconds(Date.parse(l.end) - Date.parse(l.start))}, new in its packages: ${l.layer?.after.new ?? '-'}`)
  say(`the whole run: ${seconds(whole)}`)

  const came = Object.fromEntries(['neither', 'A', 'B', 'both'].map((cell, i) => [cell, attempts[i]?.outcome]))
  const right = installs.length === 1 && JSON.stringify(came) === JSON.stringify(EXPECTED)
  say(right ? 'as expected' : `NOT as expected: ${JSON.stringify(came)}, ${installs.length} installs`)
  say('every compare command left the throwaway worktree, its index, refs and status as they were')
  if (!right) process.exitCode = 1
} finally {
  fs.writeFileSync(path.join(OUT, 'output.txt'), report)
  fs.rmSync(REPO, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
