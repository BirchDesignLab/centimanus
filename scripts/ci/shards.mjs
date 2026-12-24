#!/usr/bin/env node
// The two test runs split into shards, and the check that the shards together ran every test file
// once.
//
//   node scripts/ci/check.mjs test --shard 1     runs one shard (or test-short-temp --shard 1)
//   node scripts/ci/shards.mjs [folder]          holds the lists under a folder (ci-results/ by
//                                                default) to the files of `npm test`
//
// Node does the split: --test-shard=1/2 sorts the files the globs of `npm test` match and takes
// every second one. So there is no list to keep: a new test file falls in a shard by itself. The
// price is balance: a new file moves the files after it to the other shard, and one shard can come
// out slower than the other. It cannot lose a file.
//
// A shard that passed leaves a list of the files node says it ran. This script, in a job of its own
// on a fresh checkout, holds the lists to the files on disk. It takes the number of shards from here
// and the files from the globs, never from the lists, so a shard that did not run cannot hide. It
// fails when a list is missing, unreadable or there twice, when a file ran in no shard or in two,
// when a test folder ran nothing, and when a test file is outside the globs of `npm test`.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { annotate, repoPath, root, seconds, writeSummary } from './lib.mjs'

/** How many shards each test run is split into. The matrix in ci.yml names each one, and workflow.test.mjs holds it to this. */
export const SHARDS = 2

/** The test runs that are split, by their check's name, and where each has TEMP. */
export const SPLIT = { test: 'as it is', 'test-short-temp': 'on a short name' }

/** The test folders a passing run must have reported cases from (the globs of `npm test`). */
export const TEST_DIRS = ['server/test', 'engine/test', 'scripts/ci', 'records/test', 'conductor/test', 'wire/test', 'compare/test', 'check/test', 'atlas/test']

/** Folders whose test files are run by hand and are no part of `npm test`. */
const BY_HAND = ['scripts/probes/']

/** The one command that runs a shard again on a laptop. */
export const againCommand = (check, shard) => `node scripts/ci/check.mjs ${check} --shard ${shard}`

/** A shard's list, from the lines ran-reporter.mjs wrote. Throws when they are not what it writes. */
export function listOf(check, shard, lines, cwd = root) {
  const files = lines
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const { file, cases, skipped, ms } = JSON.parse(l)
      return { file: repoPath(file, cwd), cases, skipped, ms }
    })
    .sort((a, b) => (a.file < b.file ? -1 : 1))
  if (!files.length) throw new Error('node named no test file that ran')
  return { check, temp: SPLIT[check], shard, of: SHARDS, attempt: Number(process.env.GITHUB_RUN_ATTEMPT) || 1, files }
}

/** The files `npm test` runs: what the globs of its script match on disk. */
export function inventory(cwd = root) {
  const script = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts.test
  const globs = [...script.matchAll(/"([^"]*\*[^"]*)"/g)].map((m) => m[1])
  return [...new Set(globs.flatMap((g) => fs.globSync(g, { cwd })).map((f) => f.split(path.sep).join('/')))].sort()
}

/** Files named as tests that `npm test` does not run and that are not run by hand: a new test folder its globs do not know. */
export const outsideTheGlobs = (repoFiles, wanted) => repoFiles.filter((f) => /[._-]test\.[cm]?[jt]sx?$/.test(f) && !wanted.includes(f) && !BY_HAND.some((d) => f.startsWith(d)))

const count = (n) => Number.isInteger(n) && n >= 0

/** Why a list does not count, by its own shape, or ''. */
function malformed(l) {
  if (!l || typeof l !== 'object' || !Object.hasOwn(SPLIT, l.check ?? '')) return 'it names no test run that is split'
  if (l.temp !== SPLIT[l.check]) return `it says TEMP is ${l.temp}, and ${l.check} runs with TEMP ${SPLIT[l.check]}`
  if (l.of !== SHARDS) return `it is of a split into ${l.of}, not ${SHARDS}`
  if (!Number.isInteger(l.shard) || l.shard < 1 || l.shard > SHARDS) return `there is no shard ${l.shard} of ${SHARDS}`
  if (!Array.isArray(l.files) || !l.files.length) return 'it names no file'
  if (!l.files.every((f) => f && typeof f.file === 'string' && count(f.cases) && count(f.skipped))) return 'a file in it has no name or no count'
  return ''
}

/**
 * Holds the shards' lists to the files `npm test` runs. `texts` is [{ name, text }], one for each
 * list found; `wanted` is the inventory; `outside` the test files its globs miss. Returns
 * { problems, notes, runs }: a problem fails the check, a note is only shown.
 */
export function holdLists(texts, wanted, { outside = [], dirs = TEST_DIRS } = {}) {
  const problems = outside.map((f) => `${f} is named as a test and no glob of npm test matches it, so nothing runs it`)
  const notes = []
  if (!wanted.length) problems.push('the globs of npm test match no file')
  const lists = []
  for (const { name, text } of texts) {
    let list
    let why
    try {
      list = JSON.parse(text)
      why = malformed(list)
    } catch (e) {
      why = `it could not be read: ${e.message}`
    }
    if (why) problems.push(`the list ${name} does not count: ${why}`)
    else lists.push(list)
  }

  const runs = Object.keys(SPLIT).map((check) => {
    const mine = lists.filter((l) => l.check === check).sort((a, b) => a.shard - b.shard)
    for (let i = 1; i <= SHARDS; i++) {
      const n = mine.filter((l) => l.shard === i).length
      if (n === 0) problems.push(`${check}: no list from shard ${i} of ${SHARDS}. To run it: ${againCommand(check, i)}`)
      if (n > 1) problems.push(`${check}: ${n} lists say they are shard ${i} of ${SHARDS}`)
    }
    const ran = new Map()
    for (const l of mine) for (const f of l.files) ran.set(f.file, [...(ran.get(f.file) ?? []), { ...f, shard: l.shard }])
    // With a whole list gone, that is the problem to name, not each file it would have held.
    if (new Set(mine.map((l) => l.shard)).size === SHARDS) for (const f of wanted) if (!ran.has(f)) problems.push(`${check}: ${f} ran in no shard`)
    for (const [f, at] of ran) {
      if (at.length > 1) problems.push(`${check}: ${f} ran ${at.length} times, in shards ${at.map((a) => a.shard).join(' and ')}`)
      if (!wanted.includes(f)) problems.push(`${check}: ${f} ran and is no file of npm test`)
      if (at[0].cases === at[0].skipped) notes.push(`${check}: ${f} ran with ${at[0].cases ? `all ${at[0].cases} of its cases skipped` : 'no case in it'}`)
    }
    if (mine.length) for (const d of dirs) if (![...ran].some(([f, at]) => f.startsWith(`${d}/`) && at.some((a) => a.cases > 0))) problems.push(`${check}: no test case ran from ${d}`)
    return { check, lists: mine, ran }
  })

  // The two runs are the same suite. A test may one day be written for one of them only, so a
  // difference is shown and does not fail.
  const [one, two] = runs
  for (const [f, [a]] of one.ran) {
    const b = two.ran.get(f)?.[0]
    if (b && b.cases !== a.cases) notes.push(`${f}: ${a.cases} cases in ${one.check}, ${b.cases} in ${two.check}`)
  }
  return { problems, notes, runs }
}

const sum = (files, key) => files.reduce((a, f) => a + f[key], 0)

export function summarize({ problems, notes, runs }, wanted) {
  const out = [`## Every test file ran once: ${problems.length ? 'FAILED' : 'held'}`, '', `\`npm test\` runs ${wanted.length} files.`, '']
  if (problems.length) out.push(...problems.slice(0, 50).map((p) => `- ${p}`), ...(problems.length > 50 ? [`- and ${problems.length - 50} more, in the log`] : []), '')
  out.push('| Run | Shard | Attempt | Files | Cases | Skipped | Longest file |', '| --- | --- | ---: | ---: | ---: | ---: | --- |')
  for (const { check, lists } of runs) {
    for (const l of lists) {
      const longest = l.files.reduce((a, f) => ((f.ms ?? 0) > (a.ms ?? 0) ? f : a))
      out.push(`| ${check} | ${l.shard} of ${l.of} | ${l.attempt ?? ''} | ${l.files.length} | ${sum(l.files, 'cases')} | ${sum(l.files, 'skipped')} | \`${longest.file}\` ${seconds(longest.ms ?? 0)} |`)
    }
    const all = lists.flatMap((l) => l.files)
    out.push(`| ${check} | all | | ${all.length} | ${sum(all, 'cases')} | ${sum(all, 'skipped')} | |`)
  }
  if (notes.length) out.push('', 'Not a failure, worth a look:', '', ...notes.map((n) => `- ${n}`))
  return out.join('\n')
}

/** Every list under a folder, at any depth: each artifact is unpacked in a folder of its own, so two of one name are both read. */
export function readLists(dir) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /^ran-.*\.json$/.test(d.name))
    .map((d) => path.join(d.parentPath, d.name))
    .sort()
    .map((f) => ({ name: path.relative(dir, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
}

export function repoFiles() {
  const r = spawnSync('git', ['-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  if (r.error || r.status !== 0) throw new Error(`git ls-files failed: ${r.error?.message ?? r.stderr}`)
  return r.stdout.split('\n').filter((f) => f && fs.existsSync(path.join(root, f)))
}

function main() {
  const dir = path.resolve(process.argv[2] ?? path.join(root, 'ci-results'))
  const wanted = inventory()
  const result = holdLists(readLists(dir), wanted, { outside: outsideTheGlobs(repoFiles(), wanted) })
  for (const p of result.problems) console.error(p)
  // GitHub shows ten annotations a step at most.
  for (const p of result.problems.slice(0, 10)) annotate('error', { title: 'Every test file ran once' }, p)
  writeSummary(summarize(result, wanted))
  process.exit(result.problems.length ? 1 : 0)
}

if (import.meta.main) main()
