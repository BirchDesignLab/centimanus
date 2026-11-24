// Shared by the CI scripts: where the repo is, how a GitHub Actions run is told from a local one,
// and how annotations and the job summary are written. Plain Node, no dependency.

import fs from 'node:fs'
import path from 'node:path'

export const root = path.resolve(import.meta.dirname, '..', '..')

export const inActions = () => process.env.GITHUB_ACTIONS === 'true'

const escData = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C')

/** The workflow command GitHub turns into an annotation on a file and line. */
export function annotationCommand(level, { file, line, title } = {}, message = '') {
  const props = []
  if (file) props.push(`file=${escProp(file)}`)
  if (file && line) props.push(`line=${escProp(line)}`)
  if (title) props.push(`title=${escProp(title)}`)
  return `::${level}${props.length ? ' ' + props.join(',') : ''}::${escData(message)}`
}

/** Prints an annotation under GitHub Actions. Locally it prints nothing: the summary says it all. */
export function annotate(level, where, message) {
  if (inActions()) console.log(annotationCommand(level, where, message))
}

/** Appends to the job summary, or prints it when there is none (a local run). */
export function writeSummary(markdown) {
  const text = markdown.endsWith('\n') ? markdown : markdown + '\n'
  const file = process.env.GITHUB_STEP_SUMMARY
  if (file) fs.appendFileSync(file, text + '\n')
  else console.log(text)
}

/** A path as the repo spells it: relative to the root, forward slashes. */
export function repoPath(p, base = root) {
  const abs = path.isAbsolute(p) ? p : path.resolve(base, p)
  const rel = path.relative(base, abs)
  return rel.split(path.sep).join('/')
}

export function seconds(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`
}

/** Text safe inside a markdown table cell. */
export const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

/**
 * The command that runs npm without a shell: this node with npm's own script. A shell would
 * rewrite the arguments (cmd.exe eats a caret). Falls back to the npm on the path when npm's
 * script cannot be found.
 */
export function npmArgv(args) {
  const bin = path.dirname(process.execPath)
  const candidates = [process.env.npm_execpath, path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
  for (const c of candidates) if (c && /npm-cli\.c?js$/.test(c) && fs.existsSync(c)) return [process.execPath, c, ...args]
  return [process.platform === 'win32' ? 'npm.cmd' : 'npm', ...args]
}

/** A fence longer than any run of backticks inside the text. */
export function fence(text) {
  const longest = Math.max(2, ...[...String(text).matchAll(/`+/g)].map((m) => m[0].length))
  const bar = '`'.repeat(longest + 1)
  return `${bar}\n${String(text).replace(/\s+$/, '')}\n${bar}`
}
