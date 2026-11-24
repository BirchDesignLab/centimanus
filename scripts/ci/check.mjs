#!/usr/bin/env node
// Runs one CI check, or all of them in a row. The workflow's jobs and `npm run ci` both come here,
// so a check is the same command on a laptop and on the runner.
//
//   node scripts/ci/check.mjs <check> [-- options for that check]
//   node scripts/ci/check.mjs all             typecheck, test, test-short-temp, build, rules, and
//                                             mutants when server/src/reduce.ts changed;
//                                             stops at the first failure
//
//   checks: typecheck  test  test-short-temp  build  rules  mutants
//   rules:   --base <rev> | --all     (see rules.mjs)
//   mutants: --base <rev> | --always  runs only when server/src/reduce.ts changed since <rev>
//
// Every check: output goes to the terminal and to ci-results/<check>.log; a watchdog ends the
// whole process tree when the check outlasts its time, so nothing hangs; TypeScript errors become
// annotations; the test checks write a junit file that report.mjs turns into the summary. The
// summary goes to $GITHUB_STEP_SUMMARY, or to the terminal when there is none.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readJunit, summarize as summarizeTests, annotateFailures } from './report.mjs'
import { defaultBase } from './rules.mjs'
import { annotate, cell, fence, repoPath, root, seconds, writeSummary } from './lib.mjs'

const OUT = path.join(root, 'ci-results')
const REDUCER = 'server/src/reduce.ts'

// The reporters go in NODE_OPTIONS: `npm test -- <flags>` puts them after the globs, where node reads them as files.
// Node's own junit reporter writes the file; spec goes to stdout for the log.
const reporters = (name) => ({ NODE_OPTIONS: [process.env.NODE_OPTIONS, '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=junit', `--test-reporter-destination=ci-results/junit-${name}.xml`].filter(Boolean).join(' ') })

// ONETOOL_CI_WATCHDOG_SCALE=0.01 shrinks every watchdog (to see one fire). minutes is the watchdog: well over a healthy run here (typecheck 2 s, each test run 40 s, build 4 s,
// mutants 4 min) and under the job's own timeout-minutes, which also covers checkout and npm ci.
const CHECKS = {
  typecheck: { title: 'Typecheck', minutes: 4, argv: () => ['npm', 'run', 'typecheck'], tsc: true },
  test: { title: 'Tests', minutes: 8, argv: () => ['npm', 'test'], env: reporters('test'), junit: 'junit-test.xml' },
  'test-short-temp': { title: 'Tests, TEMP on a short name', minutes: 8, argv: () => ['node', 'scripts/test-short-temp.mjs'], env: reporters('test-short-temp'), junit: 'junit-test-short-temp.xml' },
  build: { title: 'Build', minutes: 4, argv: () => ['npm', 'run', 'build'] },
  rules: { title: 'House rules', minutes: 2, argv: (rest) => ['node', 'scripts/ci/rules.mjs', ...rest], reportsItself: true },
  mutants: { title: 'Mutants', minutes: 14, argv: () => ['npm', 'run', 'mutants'], onlyIfChanged: REDUCER },
}
const ORDER = ['typecheck', 'test', 'test-short-temp', 'build', 'rules', 'mutants']

function killTree(child) {
  if (!child.pid) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

/** TypeScript's `path(line,col): error TSnnnn: text` lines, with the path made the repo's own. */
export function tscErrors(log) {
  const found = []
  const lines = log.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(lines[i] ?? '')
    if (!m) continue
    let text = m[6] ?? ''
    while (/^\s{2,}\S/.test(lines[i + 1] ?? '') && text.length < 600) text += ' ' + (lines[++i] ?? '').trim()
    const given = m[1] ?? ''
    // `npm run typecheck -w web` reports paths relative to web/
    const file = [given, `web/${given}`].find((p) => fs.existsSync(path.resolve(root, p))) ?? given
    found.push({ file: repoPath(file), line: Number(m[2]), col: Number(m[3]), code: m[5] ?? '', level: m[4] ?? 'error', text })
  }
  return found
}

/** When the check should run at all. Only the mutants check is conditional. */
function shouldRun(check, rest) {
  if (!check.onlyIfChanged) return { run: true }
  if (rest.includes('--always')) return { run: true, why: 'forced with --always' }
  const bi = rest.indexOf('--base')
  const base = bi >= 0 ? rest[bi + 1] : defaultBase()
  if (!base) return { run: true, why: 'no base to compare with' }
  const git = (args) => spawnSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: root, encoding: 'utf8' })
  const diff = git(['diff', '--name-only', base])
  if (diff.status !== 0) return { run: true, why: `cannot diff against ${base}` }
  const names = [...diff.stdout.split('\n'), ...git(['ls-files', '--others', '--exclude-standard']).stdout.split('\n')]
  const changed = names.includes(check.onlyIfChanged)
  return { run: changed, why: changed ? `${check.onlyIfChanged} changed` : `${check.onlyIfChanged} did not change since ${base.slice(0, 12)}` }
}

async function runCheck(name, rest) {
  const check = CHECKS[name]
  const decision = shouldRun(check, rest)
  if (!decision.run) {
    console.log(`${check.title}: skipped, ${decision.why}`)
    writeSummary(`## ${check.title}: skipped\n\n${decision.why}. The check runs only when it can matter.\n`)
    return { name, title: check.title, status: 'skipped', ms: 0 }
  }

  fs.mkdirSync(OUT, { recursive: true })
  const logFile = path.join(OUT, `${name}.log`)
  const junitFile = check.junit ? path.join(OUT, check.junit) : ''
  for (const f of [logFile, junitFile]) if (f) fs.rmSync(f, { force: true })
  const log = fs.createWriteStream(logFile)

  const argv = check.argv(rest)
  console.log(`> ${argv.join(' ')}   (watchdog ${check.minutes} min)`)
  const started = Date.now()
  const child = spawn(argv.join(' '), { cwd: root, shell: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...check.env, FORCE_COLOR: '0', NO_COLOR: '1' } })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    console.error(`\n${check.title}: no end after ${check.minutes} min, ending the process tree`)
    killTree(child)
  }, check.minutes * 60_000 * (Number(process.env.ONETOOL_CI_WATCHDOG_SCALE) || 1))
  child.stdout.on('data', (d) => {
    process.stdout.write(d)
    log.write(d)
  })
  child.stderr.on('data', (d) => {
    process.stderr.write(d)
    log.write(d)
  })
  const code = await new Promise((resolve) => {
    child.on('error', () => resolve(1))
    child.on('close', (c) => resolve(c ?? 1))
  })
  clearTimeout(timer)
  await new Promise((resolve) => log.end(resolve))
  const ms = Date.now() - started
  const ok = code === 0 && !timedOut

  // The summary
  const status = ok ? 'passed' : timedOut ? `TIMED OUT after ${check.minutes} min` : `FAILED (exit ${code})`
  const parts = [`## ${check.title}: ${status} in ${seconds(ms)}`, '']
  let explained = false
  const text = fs.readFileSync(logFile, 'utf8')

  if (check.tsc) {
    const errors = tscErrors(text)
    if (errors.length) {
      explained = true
      for (const e of errors.slice(0, 10)) annotate(e.level, { file: e.file, line: e.line, title: e.code }, e.text)
      parts.push(`${errors.length} TypeScript error${errors.length === 1 ? '' : 's'}:`, '', '| Where | Code | What |', '| --- | --- | --- |')
      for (const e of errors.slice(0, 50)) parts.push(`| \`${e.file}:${e.line}\` | ${e.code} | ${cell(e.text)} |`)
      if (errors.length > 50) parts.push('', `${errors.length - 50} more in the log.`)
      parts.push('')
    }
  }

  if (check.junit) {
    if (fs.existsSync(junitFile)) {
      try {
        const result = readJunit(junitFile)
        if (result.totals.tests) parts.push(summarizeTests([result], { title: 'Test report' }), '')
        else parts.push('The junit file holds no tests: the run ended before the runner reported any. The log has what it printed.', '')
        const left = annotateFailures([result])
        if (left) parts.push(`${left} more failure(s) are not annotated.`, '')
        if (result.totals.failed) explained = true
      } catch (e) {
        parts.push(`The junit file could not be read: ${e.message}`, '')
      }
    } else if (!ok) {
      parts.push('No junit file was written: the run ended before the test runner could write its report. The log has what it printed.', '')
    }
  }

  if (!ok && !explained && !check.reportsItself) {
    const tail = text.trimEnd().split('\n').slice(-40).join('\n')
    parts.push('The end of the log:', '', fence(tail), '')
    annotate('error', { title: check.title }, `${check.title} ${status}. ${text.trimEnd().split('\n').slice(-1)[0] ?? ''}`)
  } else if (!ok && timedOut) {
    annotate('error', { title: check.title }, `${check.title} ${status}`)
  }
  writeSummary(parts.join('\n'))
  return { name, title: check.title, status: ok ? 'passed' : 'FAILED', ms }
}

async function main() {
  const [what, ...raw] = process.argv.slice(2)
  const rest = raw[0] === '--' ? raw.slice(1) : raw
  if (what !== 'all' && !CHECKS[what ?? '']) {
    console.error(`usage: node scripts/ci/check.mjs <${ORDER.join('|')}|all> [-- options]`)
    process.exit(2)
  }
  const names = what === 'all' ? ORDER : [what]
  const done = []
  for (const name of names) {
    if (what === 'all') console.log(`\n=== ${CHECKS[name].title} ===`)
    const r = await runCheck(name, name === what ? rest : [])
    done.push(r)
    if (r.status === 'FAILED') break
  }
  if (what === 'all') {
    console.log('\n=== Result ===')
    for (const r of done) console.log(`${r.status.padEnd(8)} ${r.title.padEnd(32)} ${r.status === 'skipped' ? '' : seconds(r.ms)}`)
    const skipped = ORDER.slice(done.length)
    if (skipped.length) console.log(`not run, after the failure: ${skipped.join(', ')}`)
  }
  process.exit(done.some((r) => r.status === 'FAILED') ? 1 : 0)
}

if (import.meta.main) await main()
