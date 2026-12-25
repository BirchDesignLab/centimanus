#!/usr/bin/env node
// The house rules CI can check without a human:
//
//   1. No em dash (U+2014) in anything the change adds. On a whole tree: anywhere in a tracked
//      text file. Fixtures (captured data) and the lockfile are not prose and are left out.
//   2. No dependencies in server/ or engine/: they take none. The root package.json is the
//      server's own, so it takes none either. `web/` is a separate package and may.
//   3. A relative import in server/src, engine/src, records/src, conductor/src, wire/src, compare/src, check/src, atlas/src and talk/src (and their tests) ends in `.ts`: Node runs
//      the TypeScript directly and does not guess an extension.
//   4. The sensitive paths (scripts/ci/sensitive.json): a new file under a watched path is placed
//      in an area or in notSensitive; no glob in the file is stale; a change to an area's files
//      comes with a change to one of its proof tests, or a line in the pull request body (env
//      PR_BODY): `No proof test for S<n>: <reason>`.
//   5. No merge conflict marker in anything the change adds, or on a whole tree anywhere in a
//      tracked text file: a line that opens, closes or names the base of a conflict, and the
//      line of equals signs between them in a file that has an opening one. A merge whose
//      conflicted file is staged by hand commits its markers, and nothing else stops that.
//   6. A pull request goes against main, not against the branch of another one. A stack is as many
//      merges as it has layers, each on what the one below it left. Only read in a pull request's
//      own run; there is no line in the body that lets one through.
//
//   node scripts/ci/rules.mjs                 what this branch changed since main (a local run)
//   node scripts/ci/rules.mjs --base <rev>    what changed since <rev>, working tree included
//   node scripts/ci/rules.mjs --all           the whole tree
//
// Under GitHub Actions each break is an `::error` annotation on its line; the job summary lists
// them all. It exits 1 on a break. No dependency.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { annotate, cell, root, writeSummary } from './lib.mjs'

const EM_DASH = String.fromCodePoint(0x2014)
const BINARY = /\.(woff2?|ttf|png|jpe?g|gif|ico|db|zip|gz|pdf)$/i
const NOT_PROSE = (file) => /(^|\/)fixtures\//.test(file) || file === 'package-lock.json' || BINARY.test(file)
export const IMPORT_DIRS = ['server/src', 'engine/src', 'server/test', 'engine/test', 'records/src', 'records/test', 'conductor/src', 'conductor/test', 'wire/src', 'wire/test', 'compare/src', 'compare/test', 'check/src', 'check/test', 'atlas/src', 'atlas/test', 'talk/src', 'talk/test']

function git(args, { allowFail = false } = {}) {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (r.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`)
  return r.status === 0 ? r.stdout : null
}

/** Where this branch left main: the merge base with origin/main or main, or null when neither is here. */
export function defaultBase() {
  for (const ref of ['origin/main', 'main']) {
    const out = git(['merge-base', 'HEAD', ref], { allowFail: true })
    if (out?.trim()) return out.trim()
  }
  return null
}

/** The lines a unified diff (-U0) adds: [{ file, line, text }]. */
export function addedLines(diff) {
  const out = []
  let file = ''
  let line = 0
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      file = raw.startsWith('+++ b/') ? raw.slice(6) : ''
    } else if (raw.startsWith('@@')) {
      const m = /\+(\d+)/.exec(raw)
      line = m ? Number(m[1]) : 0
    } else if (raw.startsWith('+') && file) {
      out.push({ file, line, text: raw.slice(1) })
      line += 1
    }
  }
  return out
}

/** Em dashes in a set of added lines. */
export function emDashBreaks(lines) {
  const found = []
  for (const l of lines) {
    if (NOT_PROSE(l.file)) continue
    const at = l.text.indexOf(EM_DASH)
    if (at >= 0) found.push({ rule: 'no-em-dash', file: l.file, line: l.line, message: `Em dash at column ${at + 1}. Use a colon, a comma, parentheses or a new sentence.` })
  }
  return found
}

// Seven of one character, then a space or the end of the line. The middle line is seven equals signs
// and nothing else, which is also how a heading is underlined: it counts only beside an opening line.
const CONFLICT_EDGE = /^(<{7}|>{7}|\|{7})( |$)/
const CONFLICT_OPEN = /^<{7}( |$)/
const CONFLICT_MIDDLE = /^={7}$/

/** Merge conflict markers in a set of lines. */
export function conflictBreaks(lines) {
  const found = []
  const bare = (text) => text.replace(/\r$/, '')
  const opened = new Set(lines.filter((l) => CONFLICT_OPEN.test(bare(l.text))).map((l) => l.file))
  for (const l of lines) {
    if (NOT_PROSE(l.file)) continue
    const text = bare(l.text)
    if (CONFLICT_EDGE.test(text) || (CONFLICT_MIDDLE.test(text) && opened.has(l.file))) {
      found.push({ rule: 'no-conflict-marker', file: l.file, line: l.line, message: 'A merge conflict marker. Resolve the conflict and take the marker out.' })
    }
  }
  return found
}

/** Dependencies in a package.json (given as text), as breaks. `who` says why the package takes none. */
export function dependencyBreaks(file, text, who) {
  let pkg
  try {
    pkg = JSON.parse(text)
  } catch (e) {
    return [{ rule: 'no-dependencies', file, line: 1, message: `Not valid JSON: ${e.message}` }]
  }
  const lineOf = (key) => {
    const i = text.indexOf(`"${key}"`)
    return i < 0 ? 1 : text.slice(0, i).split('\n').length
  }
  const found = []
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const names = Object.keys(pkg[key] ?? {})
    if (names.length) found.push({ rule: 'no-dependencies', file, line: lineOf(key), message: `${who} takes no ${key}, found: ${names.join(', ')}. Use what Node 24 ships.` })
  }
  const workspaces = Array.isArray(pkg.workspaces) ? pkg.workspaces : (pkg.workspaces?.packages ?? [])
  for (const w of workspaces) {
    if (/^(server|engine)(\/|$)/.test(w)) found.push({ rule: 'no-dependencies', file, line: lineOf('workspaces'), message: `"${w}" is a workspace: server/ and engine/ are not packages, they take no dependencies.` })
  }
  return found
}

/** Entries in the lockfile that would mean server/ or engine/ installed something. */
export function lockBreaks(file, text) {
  let lock
  try {
    lock = JSON.parse(text)
  } catch {
    return []
  }
  const found = []
  for (const key of Object.keys(lock.packages ?? {})) {
    if (/^(server|engine)(\/|$)/.test(key)) found.push({ rule: 'no-dependencies', file, line: text.slice(0, text.indexOf(`"${key}"`)).split('\n').length, message: `The lockfile has an entry for "${key}": server/ and engine/ take no dependencies.` })
  }
  return found
}

// After these words a `/` starts a regular expression; after any other word, a number or a closing
// bracket it divides.
const REGEX_AFTER = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await'])

/**
 * Splits TypeScript or JavaScript source into tokens: { type, value, at } with type word, number,
 * punct, string, template or regex. A comment makes no token. A string or template keeps its text
 * in `value` (a template shows each `${}` as is, and the tokens inside it follow it), so what is
 * written inside a string is never read as code. Enough of the language for the import rule, not a
 * parser: a `/` is told from a regex by the token before it.
 */
export function tokenize(src) {
  const tokens = []
  const n = src.length
  let i = 0
  const regexAllowed = () => {
    const prev = tokens[tokens.length - 1]
    if (!prev) return true
    if (prev.type === 'punct') return !')]}'.includes(prev.value)
    if (prev.type === 'word') return REGEX_AFTER.has(prev.value)
    return false
  }
  const template = () => {
    const tok = { type: 'template', value: '', at: i }
    tokens.push(tok)
    i += 1
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') {
        tok.value += src.slice(i, i + 2)
        i += 2
      } else if (src[i] === '$' && src[i + 1] === '{') {
        tok.value += '${}'
        i += 2
        scan(true)
      } else tok.value += src[i++]
    }
    i += 1
  }
  // Scans to the end of the source, or, inside a `${`, to its closing brace.
  function scan(inSubstitution) {
    let depth = 0
    while (i < n) {
      const c = src[i] ?? ''
      if (/\s/.test(c)) i += 1
      else if (c === '/' && src[i + 1] === '/') {
        while (i < n && src[i] !== '\n') i += 1
      } else if (c === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2)
        i = end < 0 ? n : end + 2
      } else if (c === '"' || c === "'") {
        const tok = { type: 'string', value: '', at: i }
        i += 1
        while (i < n && src[i] !== c && src[i] !== '\n') {
          if (src[i] === '\\') {
            tok.value += src.slice(i, i + 2)
            i += 2
          } else tok.value += src[i++]
        }
        i += 1
        tokens.push(tok)
      } else if (c === '`') template()
      else if (c === '/' && regexAllowed()) {
        const at = i
        let inClass = false
        i += 1
        while (i < n && src[i] !== '\n' && (inClass || src[i] !== '/')) {
          if (src[i] === '\\') i += 1
          else if (src[i] === '[') inClass = true
          else if (src[i] === ']') inClass = false
          i += 1
        }
        i += 1
        while (i < n && /[a-z]/i.test(src[i] ?? '')) i += 1
        tokens.push({ type: 'regex', value: '', at })
      } else if (/[\p{L}_$]/u.test(c)) {
        const at = i
        while (i < n && /[\p{L}\p{N}_$]/u.test(src[i] ?? '')) i += 1
        tokens.push({ type: 'word', value: src.slice(at, i), at })
      } else if (/[0-9]/.test(c)) {
        const at = i
        while (i < n && /[\w.]/.test(src[i] ?? '')) i += 1
        tokens.push({ type: 'number', value: src.slice(at, i), at })
      } else {
        if (inSubstitution && c === '}') {
          if (depth === 0) {
            i += 1
            return
          }
          depth -= 1
        } else if (inSubstitution && c === '{') depth += 1
        tokens.push({ type: 'punct', value: c, at: i })
        i += 1
      }
    }
  }
  scan(false)
  return tokens
}

/** Relative imports and re-exports that do not end in `.ts`. Strings and comments are not code. */
export function importBreaks(file, src) {
  const tokens = tokenize(src)
  const found = []
  const seen = new Set()
  const isSpec = (t) => t !== undefined && (t.type === 'string' || t.type === 'template')
  const relative = (spec) => spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../')
  const note = (t) => {
    if (!relative(t.value) || t.value.endsWith('.ts') || seen.has(t.at)) return
    seen.add(t.at)
    const line = src.slice(0, t.at).split('\n').length
    found.push({ rule: 'import-ts', file, line, message: `Relative import '${t.value}' must end in .ts: Node runs the TypeScript directly and adds no extension.` })
  }
  tokens.forEach((t, k) => {
    if (t.type !== 'word' || (t.value !== 'import' && t.value !== 'export')) return
    const before = tokens[k - 1]
    if (before?.type === 'punct' && before.value === '.') return // a property named import
    const next = tokens[k + 1]
    if (t.value === 'import' && isSpec(next)) return note(next) // import './x'
    if (t.value === 'import' && next?.type === 'punct' && next.value === '(') {
      const arg = tokens[k + 2] // import('./x'), with any literal kind
      if (isSpec(arg)) note(arg)
      return
    }
    // import a, { b as c } from './x'   export * from './x'   export { y } from './x'
    for (let j = k + 1; j < tokens.length; j++) {
      const u = tokens[j]
      if (u?.type === 'word') {
        if (u.value === 'from' && isSpec(tokens[j + 1])) return note(tokens[j + 1])
      } else if (!(u?.type === 'punct' && '{},*'.includes(u.value))) return
    }
  })
  return found.sort((a, b) => a.line - b.line)
}

const SENSITIVE = 'scripts/ci/sensitive.json'
const GLOB_LISTS = ['files', 'proofs']
const match = (file, globs) => globs.some((g) => path.matchesGlob(file, g))

/** The sensitive.json text as { cfg } or { error }. Checks the shape the rule relies on. */
function readSensitive(text) {
  let cfg
  try {
    cfg = JSON.parse(text)
  } catch (e) {
    return { error: `Not readable JSON: ${e instanceof Error ? e.message : String(e)}` }
  }
  const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string')
  if (!cfg || typeof cfg !== 'object' || !Array.isArray(cfg.areas)) return { error: 'Expected an object with an "areas" array' }
  if (!strings(cfg.watched) || !strings(cfg.notSensitive)) return { error: '"watched" and "notSensitive" must each be an array of globs' }
  for (const a of cfg.areas) {
    if (!a || typeof a.id !== 'string' || typeof a.title !== 'string' || !GLOB_LISTS.every((k) => strings(a[k]))) return { error: 'Each area needs a string "id" and "title" and arrays "files" and "proofs"' }
  }
  return { cfg }
}

/**
 * The sensitive-paths rule, pure. `text` is sensitive.json; `tracked` every file the repo has
 * (tracked, or untracked and not ignored). In base mode (`all` false) `added` are the files added
 * since the base and `changed` every file the diff touches; `body` is the pull request body, ''
 * when there is none.
 */
export function sensitiveBreaks(text, { all, tracked, added, changed, body }) {
  const read = typeof text === 'string' ? readSensitive(text) : { error: 'Missing' }
  if (read.error) return [{ rule: 'sensitive-paths', file: SENSITIVE, line: 1, message: `${SENSITIVE}: ${read.error}` }]
  const { cfg } = read
  const found = []
  const lineOf = (glob) => {
    const i = text.indexOf(JSON.stringify(glob))
    return i < 0 ? 1 : text.slice(0, i).split('\n').length
  }

  // Stale: a glob that matches no file points at something that was moved or removed.
  const stale = (glob) => {
    if (!tracked.some((f) => path.matchesGlob(f, glob))) found.push({ rule: 'sensitive-paths', file: SENSITIVE, line: lineOf(glob), message: `Glob "${glob}" matches no file: remove it or fix it` })
  }
  for (const area of cfg.areas) for (const k of GLOB_LISTS) area[k].forEach(stale)
  cfg.notSensitive.forEach(stale)

  // Placed: a watched file is in an area or in notSensitive.
  const placed = (f) => cfg.areas.some((a) => match(f, a.files)) || match(f, cfg.notSensitive)
  for (const f of all ? tracked : added) {
    if (match(f, cfg.watched) && !placed(f)) found.push({ rule: 'sensitive-paths', file: f, line: 1, message: `${f} is in no area of ${SENSITIVE}: add it to an area or to notSensitive` })
  }

  // Proved: a change to an area's files comes with a change to one of its proofs, or an exemption line.
  if (!all) {
    const touched = changed.filter((f) => f !== SENSITIVE)
    const excused = new Set([...body.matchAll(/^\s*No proof test for (S\d+)\s*:\s*\S/gim)].map((m) => (m[1] ?? '').toUpperCase()))
    for (const area of cfg.areas) {
      const hit = touched.filter((f) => match(f, area.files))
      if (!hit.length || touched.some((f) => match(f, area.proofs)) || excused.has(area.id.toUpperCase())) continue
      found.push({
        rule: 'sensitive-paths',
        file: hit[0] ?? SENSITIVE,
        line: 1,
        message: `${area.id} ${area.title}: changed ${hit.join(', ')} with no proof test. Change one of: ${area.proofs.join(', ')} (a test that failed first). Or add a line to the pull request body: No proof test for ${area.id}: <reason>`,
      })
    }
  }
  return found
}

function readTracked(file) {
  try {
    return fs.readFileSync(path.join(root, file), 'utf8')
  } catch {
    return null
  }
}

function walkTs(dir) {
  const abs = path.join(root, dir)
  if (!fs.existsSync(abs)) return []
  return fs.readdirSync(abs, { recursive: true, withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith('.ts')).map((d) => path.relative(root, path.join(d.parentPath, d.name)).split(path.sep).join('/'))
}

/**
 * Rule 6. GitHub sets both names in the run of a pull request; a local run may have inherited them, and is not asked.
 * Changing the base starts the check again (the workflow listens to `edited`). No name of a branch goes into the
 * message: anybody who opens a pull request chooses it, and it would stand where people copy commands from.
 */
export function stackBreaks({ GITHUB_ACTIONS: actions, GITHUB_EVENT_NAME: event, GITHUB_BASE_REF: onto }) {
  if (actions !== 'true' || event !== 'pull_request' || onto === 'main') return []
  return [{
    rule: 'one-pull-request', file: 'CONTRIBUTING.md', line: 1,
    message: 'This pull request does not go against main. If it is one feature with the pull request below it, change the base of this one to main on its page, check that it holds every change, and only then close the other. If not, wait until the other is merged. See "One feature, one pull request" in CONTRIBUTING.md.',
  }]
}

/** Runs the six rules. `mode` is { all: true } or { base: '<rev>' }. Returns the breaks. */
export function check(mode) {
  const breaks = stackBreaks(process.env)

  // 1. Em dashes, and 5. conflict markers, in the same lines
  let lines = []
  if (mode.all) {
    for (const file of git(['ls-files']).split('\n').filter(Boolean)) {
      if (NOT_PROSE(file)) continue
      const text = readTracked(file)
      if (text === null) continue
      text.split('\n').forEach((t, i) => lines.push({ file, line: i + 1, text: t }))
    }
  } else {
    lines = addedLines(git(['diff', '-U0', '--no-color', '--no-ext-diff', mode.base]))
    for (const file of git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)) {
      if (NOT_PROSE(file)) continue
      const text = readTracked(file)
      if (text !== null) text.split('\n').forEach((t, i) => lines.push({ file, line: i + 1, text: t }))
    }
  }
  breaks.push(...emDashBreaks(lines))
  breaks.push(...conflictBreaks(lines))

  // 2. No dependencies
  const pkgs = [['package.json', 'The root package (the server runs from it)'], ['server/package.json', 'server/'], ['engine/package.json', 'engine/']]
  for (const [file, who] of pkgs) {
    const text = readTracked(file)
    if (text !== null) breaks.push(...dependencyBreaks(file, text, who))
  }
  const lock = readTracked('package-lock.json')
  if (lock !== null) breaks.push(...lockBreaks('package-lock.json', lock))

  // 3. Imports end in .ts
  for (const dir of IMPORT_DIRS) {
    for (const file of walkTs(dir)) {
      const text = readTracked(file)
      if (text !== null) breaks.push(...importBreaks(file, text))
    }
  }

  // 4. Sensitive paths
  const listOf = (out) => out.split('\n').filter(Boolean)
  const untracked = listOf(git(['ls-files', '--others', '--exclude-standard']))
  const tracked = [...new Set([...listOf(git(['ls-files'])), ...untracked])].filter((f) => fs.existsSync(path.join(root, f)))
  let added = []
  let changed = []
  if (!mode.all) {
    for (const l of listOf(git(['diff', '--name-status', '--no-renames', '--no-ext-diff', mode.base]))) {
      const [status, file] = l.split('\t')
      if (status === 'A' && file) added.push(file)
    }
    added = [...added, ...untracked]
    changed = [...listOf(git(['diff', '--name-only', '--no-renames', '--no-ext-diff', mode.base])), ...untracked]
  }
  breaks.push(...sensitiveBreaks(readTracked(SENSITIVE), { all: Boolean(mode.all), tracked, added, changed, body: process.env.PR_BODY ?? '' }))
  return breaks
}

const TITLES = {
  'no-em-dash': 'No em dash',
  'no-dependencies': 'No dependencies in server/ or engine/',
  'import-ts': 'Relative imports end in .ts',
  'sensitive-paths': 'Sensitive paths are placed, and changes to them proved',
  'no-conflict-marker': 'No merge conflict marker',
  'one-pull-request': 'The pull request goes against main',
}

export function summarize(breaks, scope) {
  const out = [`### House rules: ${breaks.length ? `${breaks.length} break${breaks.length === 1 ? '' : 's'}` : 'all held'}`, '', `Checked ${scope}.`, '']
  for (const [rule, title] of Object.entries(TITLES)) {
    const mine = breaks.filter((b) => b.rule === rule)
    out.push(`- ${mine.length ? 'BROKEN' : 'held'}: ${title}`)
  }
  if (breaks.length) {
    out.push('', '| Rule | Where | What |', '| --- | --- | --- |')
    for (const b of breaks) out.push(`| ${b.rule} | \`${b.file}:${b.line}\` | ${cell(b.message)} |`)
  }
  return out.join('\n')
}

function main() {
  const args = process.argv.slice(2)
  let mode
  const bi = args.indexOf('--base')
  if (args.includes('--all')) mode = { all: true }
  else if (bi >= 0 && args[bi + 1]) mode = { base: args[bi + 1] }
  else {
    const base = defaultBase()
    mode = base ? { base } : { all: true }
    if (!base) console.log('no main to compare with: checking the whole tree')
  }
  const scope = mode.all ? 'the whole tree' : `what changed since ${mode.base.slice(0, 12)}`
  const breaks = check(mode)
  for (const b of breaks) {
    console.log(`${b.file}:${b.line}: [${b.rule}] ${b.message}`)
    annotate('error', { file: b.file, line: b.line, title: TITLES[b.rule] }, b.message)
  }
  writeSummary(summarize(breaks, scope))
  process.exit(breaks.length ? 1 : 0)
}

if (import.meta.main) main()
