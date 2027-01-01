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
//   test, test-short-temp: --shard <i>  runs that shard of the suite, as CI does (see shards.mjs);
//                                     without it, all of it
//
// Every check: output goes to the terminal and to ci-results/<check>.log; a watchdog ends the
// whole process tree when the check outlasts its time, so nothing hangs; TypeScript errors become
// annotations; the test checks write a junit file that report.mjs turns into the summary, and pass
// only when that file holds test cases from every test folder. A shard may rightly miss a folder: it
// leaves ci-results/ran-<check>-shard-<i>.json, the files that ran, when it passed and only then, and
// shards.mjs holds the lists of all the shards to every folder and every file. Nothing runs through
// a shell: cmd.exe rewrites arguments (it eats the caret in HEAD^1). The summary goes to
// $GITHUB_STEP_SUMMARY, or to the terminal when there is none.

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readJunit, summarize as summarizeTests, annotateFailures } from './report.mjs'
import { defaultBase } from './rules.mjs'
import { annotate, cell, fence, npmArgv, repoPath, root, seconds, writeSummary } from './lib.mjs'
import { SHARDS, SPLIT, TEST_DIRS, againCommand, filesCommand, filesOf, listOf, readRan, suiteArgv } from './shards.mjs'

export { TEST_DIRS }

const OUT = path.join(root, 'ci-results')
const REDUCER = 'server/src/reduce.ts'
// How long the output pipes may stay open after the process ended or was killed, before they are cut.
const PIPE_GRACE_MS = 15_000

// The reporters: node's own junit reporter writes the file, and spec goes to stdout for the log. They
// are flags of the runner's own command, made from the script of `npm test` (suiteArgv): `npm test --
// <flags>` puts them after the globs, where node reads them as files, and in NODE_OPTIONS they would
// reach every node a test starts, which then opens and empties the same files.
const reporters = (name) => ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=junit', `--test-reporter-destination=ci-results/junit-${name}.xml`]

// How each test run is started, with some flags for node, and some files or the whole suite.
const START = {
  test: (flags, files) => suiteArgv({ flags, files }),
  'test-short-temp': (flags, files) => {
    suiteArgv({ flags, files }) // refuses here what it would refuse in the script
    return [process.execPath, 'scripts/test-short-temp.mjs', ...flags, ...(files ?? [])]
  },
}

// CENTIMANUS_CI_WATCHDOG_SCALE=0.01 shrinks every watchdog (to see one fire). minutes is the watchdog: well over a healthy run here (typecheck 2 s, each test run about 12 min on the runner in one go, build 4 s,
// mutants about 15 s on a 16-core laptop with 4 workers, 8.5 s a mutant on the runner before they ran in parallel and on only the files that reach the reducer) and under the job's own timeout-minutes, which also covers checkout and npm ci.
// argv is [file, ...args]: node itself, or node running npm's own script (see npmArgv).
export const CHECKS = {
  typecheck: { title: 'Typecheck', minutes: 4, argv: () => npmArgv(['run', 'typecheck']), tsc: true },
  test: { title: 'Tests', minutes: 14, argv: () => START.test(reporters('test')), junit: 'junit-test.xml' },
  'test-short-temp': { title: 'Tests, TEMP on a short name', minutes: 14, argv: () => START['test-short-temp'](reporters('test-short-temp')), junit: 'junit-test-short-temp.xml' },
  build: { title: 'Build', minutes: 4, argv: () => npmArgv(['run', 'build']) },
  rules: { title: 'House rules', minutes: 2, argv: (rest) => [process.execPath, 'scripts/ci/rules.mjs', ...rest], reportsItself: true },
  mutants: { title: 'Mutants', minutes: 8, argv: () => npmArgv(['run', 'mutants']), onlyIfChanged: REDUCER },
}
// A shard's own watchdog. Dealt to four, a shard that passed took 4 to 10 min over three runs of main (1-1-27), and two ran out of time. Six makes each a third lighter.
const SHARD_MINUTES = 10
const ORDER = ['typecheck', 'test', 'test-short-temp', 'build', 'rules', 'mutants']

/**
 * One shard of a test check: the same command on the shard's own files, under names of its own. A
 * third reporter names the files that ran (and makes node print one harmless
 * MaxListenersExceededWarning).
 */
export function shardOf(name, shard, files = () => filesOf(shard)) {
  const check = CHECKS[name]
  const key = `${name}-shard-${shard}`
  const ran = `ran-${key}.ndjson`
  const flags = [...reporters(key), '--test-reporter=./scripts/ci/ran-reporter.mjs', `--test-reporter-destination=ci-results/${ran}`]
  return { ...check, title: `${check.title}, shard ${shard} of ${SHARDS}`, minutes: SHARD_MINUTES, key, argv: () => START[name](flags, files()), junit: `junit-${key}.xml`, ran, list: `ran-${key}.json` }
}

/** The shard a test check's options name: { shard }, {} for the whole suite, or { error }. */
export function shardAsked(name, rest) {
  if (!SPLIT.includes(name) || !rest.length) return {}
  const shard = Number(rest[1])
  if (rest.length !== 2 || rest[0] !== '--shard' || !/^\d+$/.test(rest[1]) || shard < 1 || shard > SHARDS) return { error: `${name} takes --shard <1 to ${SHARDS}>, or nothing for the whole suite; it was given: ${rest.join(' ')}` }
  return { shard }
}

// Ends a process and everything it started. Bounded: taskkill gets 10 s, and a failed kill falls
// back to killing the one process. Does nothing for a process that has already ended.
function killTree(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000, windowsHide: true })
      if (r.error || r.status !== 0) child.kill('SIGKILL')
    } else process.kill(-child.pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {}
  }
}

/**
 * Runs argv ([file, ...args]) with no shell. onData(chunk, 'out' | 'err') gets the output. Always
 * resolves { code, timedOut, stuck }: after timeoutMs the process tree is killed, and when the
 * output pipes are still open graceMs after the process ended or was killed (a descendant holds
 * them) they are cut and `stuck` is set with code 1. So it cannot wait forever.
 */
export function runProcess(argv, { cwd = root, env = process.env, timeoutMs, graceMs = PIPE_GRACE_MS, onData = () => {} }) {
  return new Promise((resolve) => {
    const [file, ...args] = argv
    const child = spawn(file, args, { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    let timedOut = false
    let stuck = false
    let done = false
    let code = null
    let graceTimer
    const finish = (c) => {
      if (done) return
      done = true
      clearTimeout(timer)
      clearTimeout(graceTimer)
      resolve({ code: stuck ? 1 : (c ?? 1), timedOut, stuck })
    }
    const startGrace = () => {
      graceTimer ??= setTimeout(() => {
        stuck = true
        child.stdout.destroy()
        child.stderr.destroy()
        finish(1)
      }, graceMs)
    }
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true
            onData(`\nno end after ${Math.round(timeoutMs / 1000)} s, ending the process tree\n`, 'err')
            killTree(child)
            startGrace()
          }, timeoutMs)
    child.stdout.on('data', (d) => onData(d, 'out'))
    child.stderr.on('data', (d) => onData(d, 'err'))
    child.on('error', (e) => {
      onData(`could not start ${file}: ${e.message}\n`, 'err')
      finish(1)
    })
    child.on('exit', (c) => {
      code = c
      startGrace()
    })
    child.on('close', (c) => finish(code ?? c))
  })
}

/** Why a junit file cannot vouch for a passing run, or '' when it can: it must be there, be readable, and hold cases from every test folder. */
export function junitProblem(file, dirs = TEST_DIRS) {
  if (!fs.existsSync(file)) return 'no junit report was written'
  let result
  try {
    result = readJunit(file)
  } catch (e) {
    return `the junit report could not be read: ${e.message}`
  }
  if (!result.totals.tests) return 'the junit report holds no test cases'
  const missing = dirs.filter((d) => !result.tests.some((t) => t.file.startsWith(`${d}/`)))
  return missing.length ? `the junit report has no test cases from ${missing.join(', ')}` : ''
}

/**
 * Why a test run that ended well does not pass, or ''. The whole suite must have reported cases from
 * every test folder. A shard may rightly miss a folder: it must have reported cases, and only then
 * leaves its list, without which it does not pass.
 */
export function testProblem({ name, shard, junitFile, ranFile, listFile }) {
  const problem = junitProblem(junitFile, shard ? [] : TEST_DIRS)
  if (problem || !shard) return problem
  try {
    fs.writeFileSync(listFile, JSON.stringify(listOf(name, shard, fs.readFileSync(ranFile, 'utf8')), null, 1) + '\n')
    return ''
  } catch (e) {
    return `the list of the files that ran could not be made: ${e.message}`
  }
}

/**
 * How to run a failed shard again, as [{ say, command }]: the files that failed, when the run got as
 * far as naming them, and the whole shard. A pull request is tested merged into its base, where the
 * files can be dealt to the shards another way than on the branch, so that commit is named.
 */
export function howToRunAgain(name, shard, ran, env = process.env) {
  let failed = []
  try {
    failed = readRan(ran).files.filter((f) => f.failed).map((f) => f.file)
  } catch {}
  const out = []
  if (failed.length) out.push({ say: 'To run just the files that failed', command: filesCommand(name, failed) })
  out.push({ say: 'To run this shard again', command: againCommand(name, shard) })
  if (env.GITHUB_EVENT_NAME === 'pull_request' && env.GITHUB_SHA) {
    out.push({ say: `This tested ${env.GITHUB_SHA}, the pull request merged into its base, and on the branch alone the shard can hold other files. To have that commit`, command: `git fetch origin ${env.GITHUB_SHA}` })
  }
  return out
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

/**
 * Whether `file` differs from <base> in the working tree: { changed } or { error }. Rename
 * detection is off, so a file renamed away counts as changed (with it on, git lists only the new
 * name). The exit code of `git diff --quiet` is 0 for same, 1 for different; any other is an error.
 */
export function pathChanged(base, file, cwd = root) {
  const git = (args) => spawnSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', windowsHide: true })
  const diff = git(['diff', '--quiet', '--no-renames', base, '--', file])
  if (diff.error || (diff.status !== 0 && diff.status !== 1)) return { error: `git diff against ${base} failed: ${(diff.error?.message ?? diff.stderr ?? '').trim()}` }
  if (diff.status === 1) return { changed: true }
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', file])
  if (untracked.error || untracked.status !== 0) return { error: `git ls-files failed: ${(untracked.error?.message ?? untracked.stderr ?? '').trim()}` }
  return { changed: untracked.stdout.trim() !== '' }
}

/** When the check should run at all. Only the mutants check is conditional. A git failure is an error, not a skip. */
export function shouldRun(check, rest) {
  if (!check.onlyIfChanged) return { run: true }
  if (rest.includes('--always')) return { run: true, why: 'forced with --always' }
  const bi = rest.indexOf('--base')
  const base = bi >= 0 ? rest[bi + 1] : defaultBase()
  if (!base) return { run: true, why: 'no base to compare with' }
  const r = pathChanged(base, check.onlyIfChanged)
  if (r.error) return { run: false, error: r.error }
  return { run: r.changed, why: r.changed ? `${check.onlyIfChanged} changed` : `${check.onlyIfChanged} did not change since ${base.slice(0, 12)}` }
}

async function runCheck(name, rest) {
  const { shard } = shardAsked(name, rest)
  const check = shard ? shardOf(name, shard) : CHECKS[name]
  const decision = shouldRun(check, rest)
  let argv = []
  try {
    argv = check.argv(rest)
  } catch (e) {
    decision.error ??= e.message
  }
  if (decision.error) {
    console.error(`${check.title}: ${decision.error}`)
    annotate('error', { title: check.title }, decision.error)
    writeSummary(`## ${check.title}: FAILED\n\n${decision.error}\n`)
    return { name, title: check.title, status: 'FAILED', ms: 0 }
  }
  if (!decision.run) {
    console.log(`${check.title}: skipped, ${decision.why}`)
    writeSummary(`## ${check.title}: skipped\n\n${decision.why}. The check runs only when it can matter.\n`)
    return { name, title: check.title, status: 'skipped', ms: 0 }
  }

  fs.mkdirSync(OUT, { recursive: true })
  const logFile = path.join(OUT, `${check.key ?? name}.log`)
  const junitFile = check.junit ? path.join(OUT, check.junit) : ''
  const ranFile = check.ran ? path.join(OUT, check.ran) : ''
  const listFile = check.list ? path.join(OUT, check.list) : ''
  for (const f of [logFile, junitFile, ranFile, listFile]) if (f) fs.rmSync(f, { force: true })
  const log = fs.createWriteStream(logFile)

  console.log(`> ${argv.join(' ')}   (watchdog ${check.minutes} min)`)
  const started = Date.now()
  const { code, timedOut, stuck } = await runProcess(argv, {
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    timeoutMs: check.minutes * 60_000 * (Number(process.env.CENTIMANUS_CI_WATCHDOG_SCALE) || 1),
    onData: (d, stream) => {
      const out = stream === 'err' ? process.stderr : process.stdout
      out.write(d)
      log.write(d)
    },
  })
  await new Promise((resolve) => log.end(resolve))
  const ms = Date.now() - started
  const problem = check.junit && code === 0 && !timedOut && !stuck ? testProblem({ name, shard, junitFile, ranFile, listFile }) : ''
  const ok = code === 0 && !timedOut && !stuck && !problem

  // The summary
  const status = ok ? 'passed' : timedOut ? `TIMED OUT after ${check.minutes} min` : stuck ? 'FAILED (the output pipes stayed open after the process ended)' : problem ? `FAILED (${problem})` : `FAILED (exit ${code})`
  const parts = [`## ${check.title}: ${status} in ${seconds(ms)}`, '']
  if (!ok && shard) {
    const again = howToRunAgain(name, shard, fs.existsSync(ranFile) ? fs.readFileSync(ranFile, 'utf8') : '')
    for (const { say, command } of again) {
      console.error(`${say}: ${command}`)
      parts.push(`${say}:`, '', fence(command), '')
    }
    annotate('notice', { title: check.title }, again.map(({ say, command }) => `${say}: ${command}`).join('\n'))
  }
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
  const asked = what === 'all' ? {} : shardAsked(what, rest)
  if (asked.error) {
    console.error(asked.error)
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
