#!/usr/bin/env node
// The two test runs split into shards, and the check that the shards together ran every test file
// once.
//
//   node scripts/ci/check.mjs test --shard 1     runs one shard (or test-short-temp --shard 1)
//   node scripts/ci/shards.mjs [folder]          holds the lists under a folder (ci-results/ by
//                                                default) to the files of `npm test`
//
// The split: the files the globs of `npm test` match, the heaviest first, each to the lightest shard
// so far. weights.json holds the seconds of the slow files alone, and every other file, a new one
// too, has its one default. So there is no list of the files to keep: a new test file falls in a
// shard by itself. A weight is only for balance: one that is wrong, missing or of a file that is gone
// makes a shard slower than the others and nothing else. weigh.mjs makes the weights anew.
// A shard names its files to node. Node's own --test-shard is not used, because node hands it on to
// every test file it starts, and a `node --test` that a test starts could then run half of its files.
//
// A shard that passed leaves a list of the files node says it ran. This script, in a job of its own
// on a fresh checkout, holds the lists to the files on disk. It takes the number of shards from here
// and the files from the globs, never from the lists, so a shard that did not run cannot hide. It
// fails when a list is missing, unreadable or there twice, when a file ran in no shard or in two,
// when a file or a test folder ran no case, when a file ended itself before it was done, and when a
// test file is outside the globs of `npm test`. A file that ran far over its weight, or a weight for a
// file that is gone, is only noted.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { annotate, repoPath, root, seconds, writeSummary } from './lib.mjs'

/** How many shards each test run is split into. The matrix in ci.yml names each one, and workflow.test.mjs holds it to this. */
export const SHARDS = 4

/** The test runs that are split, by their check's name. */
export const SPLIT = ['test', 'test-short-temp']

/** The test folders a passing run must have reported cases from (the globs of `npm test`). */
export const TEST_DIRS = ['server/test', 'engine/test', 'scripts/ci', 'records/test', 'conductor/test', 'wire/test', 'compare/test', 'check/test', 'atlas/test', 'talk/test']

/** Folders whose test files are run by hand and are no part of `npm test`. */
const BY_HAND = ['scripts/probes/']

/** What `npm test` runs, read from its script: { flags, globs }. That script is the one place that names the suite, so one that cannot be read here is refused. */
export function suite(cwd = root) {
  const script = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts.test
  const [node, ...rest] = [...script.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2])
  const flags = rest.filter((a) => a.startsWith('-'))
  const globs = rest.slice(flags.length)
  // Every glob has a star, so the value of a flag written with a space is not taken for one. A quote
  // inside a flag (--name="x") would stay in it here and not in a shell, so it is refused.
  if (node !== 'node' || !flags.includes('--test') || !globs.length || globs.some((g) => g.startsWith('-') || !g.includes('*')) || flags.some((f) => f.includes('"')) || /[&|<>^%$;']/.test(script)) throw new Error(`the test script is not node, then its flags, then its globs: ${script}`)
  return { flags, globs }
}

// In a file's name: what a shell reads in quotes too, and a comma in braces, which node splits however it is escaped.
const MISREAD = /[$`"!]|\{[^}]*,/

/** The files `npm test` runs: what its globs match on disk. Node looks in no node_modules, so neither does this. */
export function inventory(cwd = root) {
  const files = suite(cwd).globs.flatMap((g) => fs.globSync(g, { cwd })).map((f) => f.split(path.sep).join('/'))
  const found = [...new Set(files)].filter((f) => !f.split('/').includes('node_modules')).sort()
  const odd = found.filter((f) => MISREAD.test(f))
  if (odd.length) throw new Error(`rename ${odd.join(' and ')}: a test file's name holds no $, \`, " or !, and no comma in braces, which node or a shell reads as something else`)
  return found
}

/** Reads the text of weights.json: { light, of(file), files }, in seconds. What is no positive number is refused by name: a deal by it could leave a shard empty. */
export function weightsOf(text) {
  let read
  try {
    read = JSON.parse(text)
  } catch (e) {
    throw new Error(`scripts/ci/weights.json could not be read: ${e.message}`)
  }
  const seconds = read?.seconds
  if (!seconds || typeof seconds !== 'object' || Array.isArray(seconds)) throw new Error('scripts/ci/weights.json is not { "default": seconds, "seconds": { file: seconds } }')
  // A map, so that no file's name is taken for something every object has.
  const known = new Map(Object.entries(seconds))
  for (const [name, w] of [['default', read.default], ...known]) if (!Number.isFinite(w) || w <= 0) throw new Error(`scripts/ci/weights.json: the weight of ${name} is ${JSON.stringify(w)}, not a positive number`)
  return { light: read.default, of: (file) => known.get(file) ?? read.default, files: [...known.keys()] }
}

export function readWeights(cwd = root) {
  let text
  try {
    text = fs.readFileSync(path.join(cwd, 'scripts', 'ci', 'weights.json'), 'utf8')
  } catch (e) {
    throw new Error(`scripts/ci/weights.json could not be read: ${e.message}`)
  }
  return weightsOf(text)
}

/**
 * The files of one shard, sorted. All of them are dealt, the heaviest first, each to the lightest
 * shard so far; ties go by name, by code unit as sort() does on every machine, and to the first shard.
 * Their order says nothing to node, which sorts the files it is given and starts them so.
 */
export function deal(files, shard, weights = readWeights()) {
  const shards = Array.from({ length: SHARDS }, () => ({ load: 0, files: [] }))
  for (const file of [...files].sort().sort((a, b) => weights.of(b) - weights.of(a))) {
    const lightest = shards.reduce((a, s) => (s.load < a.load ? s : a))
    lightest.files.push(file)
    lightest.load += weights.of(file)
  }
  return shards[shard - 1].files.sort()
}

export const filesOf = (shard, cwd = root) => deal(inventory(cwd), shard, readWeights(cwd))

// Node reads a file it is given as a glob.
const asGlob = (file) => file.replace(/[[\]{}()*?]/g, '[$&]')

// Windows takes a command of 32,767 characters. An argument can cost a space and two quotes more.
const LONGEST_COMMAND = 32_000

/** The command of `npm test`, with more flags, and with some files in place of its globs. No file is refused: node would look for tests by itself. */
export function suiteArgv({ flags = [], files } = {}, cwd = root) {
  const all = suite(cwd)
  if (files && !files.length) throw new Error('there is no test file to run')
  const argv = [process.execPath, ...all.flags, ...flags, ...(files ? files.map(asGlob) : all.globs)]
  const length = argv.reduce((n, a) => n + a.length + 3, 0)
  if (length > LONGEST_COMMAND) throw new Error(`the command that names ${files?.length ?? 0} test files is ${length} characters, and Windows takes 32,767: split the suite into more shards (SHARDS)`)
  return argv
}

/** The one command that runs a shard again on a laptop. */
export const againCommand = (check, shard) => `node scripts/ci/check.mjs ${check} --shard ${shard}`

/** The one command that runs just some files again, with TEMP where the check had it. */
export function filesCommand(check, files) {
  const args = check === 'test' ? suiteArgv({ files }).slice(1) : ['scripts/test-short-temp.mjs', ...files]
  return ['node', ...args.map((a) => (/^[\w./=-]+$/.test(a) ? a : `"${a}"`))].join(' ')
}

/** What ran-reporter.mjs wrote: { temp, files }, the files by their names in the repo. Throws when it is not what it writes. */
export function readRan(text, cwd = root) {
  const [first, ...files] = text.split('\n').filter(Boolean).map((l) => JSON.parse(l))
  if (!first?.temp) throw new Error('it does not say where TEMP was')
  if (!files.length) throw new Error('node named no test file that ran')
  return { temp: first.temp, files: files.map((f) => ({ ...f, file: repoPath(f.file, cwd) })).sort((a, b) => (a.file < b.file ? -1 : 1)) }
}

/** The list that a shard that passed leaves. */
export const listOf = (check, shard, text, cwd = root) => ({ check, shard, of: SHARDS, attempt: Number(process.env.GITHUB_RUN_ATTEMPT) || 1, ...readRan(text, cwd) })

/**
 * Files named as tests that `npm test` does not run and that are not run by hand: a new test folder
 * its globs do not know. The shards and the look at them both take the files from inventory(), so
 * this is also what holds inventory() to something else: git's own list, and the names.
 */
export function outsideTheGlobs(repoFiles, wanted) {
  const named = repoFiles.filter((f) => /[._-]test\.[cm]?[jt]sx?$/.test(f) && !BY_HAND.some((d) => f.startsWith(d)))
  if (!named.length) throw new Error('git lists no test file, so there is nothing to hold the globs to')
  return named.filter((f) => !wanted.includes(f))
}

const count = (n) => Number.isInteger(n) && n >= 0

/** Why a list does not count, by its own shape, or ''. */
function malformed(l) {
  if (!l || typeof l !== 'object' || !SPLIT.includes(l.check)) return 'it names no test run that is split'
  if (l.of !== SHARDS) return `it is of a split into ${l.of}, not ${SHARDS}`
  if (!Number.isInteger(l.shard) || l.shard < 1 || l.shard > SHARDS) return `there is no shard ${l.shard} of ${SHARDS}`
  if (!Array.isArray(l.files) || !l.files.length) return 'it names no file'
  if (!l.files.every((f) => f && typeof f.file === 'string' && count(f.cases) && count(f.skipped) && typeof f.whole === 'boolean')) return 'a file in it has no name or no count'
  // What the run itself saw, not what the check is called. TEMP can be on a short name in the plain
  // run too (GitHub's runner has it so), but only the other run tells the tests to rely on it.
  if (typeof l.temp?.short !== 'boolean' || typeof l.temp.required !== 'boolean') return 'it does not say where TEMP was'
  if (l.check === 'test' && l.temp.required) return 'its tests were told to rely on a short TEMP, which is the other run'
  if (l.check === 'test-short-temp' && !l.temp.short) return 'TEMP was not on a short name'
  if (l.check === 'test-short-temp' && !l.temp.required) return 'its tests were not told to rely on a short TEMP'
  return ''
}

/** What is wrong with how a file ran, or ''. */
function cutShort({ cases, whole }) {
  if (whole) return cases ? '' : 'ran with no case in it'
  if (cases) return `ended its own process after ${cases} case${cases === 1 ? '' : 's'}, so what came after did not run`
  return 'ran and no case of it was seen: it holds no test, or it ended its own process before one was done'
}

// How far over its weight a file runs before it is named: more than three times it, and more than 30
// seconds. Over 13 runs a file with a weight took at most twice it, and one without at most 22 s.
const FAR_TIMES = 3
const FAR_SECONDS = 30

/** What is worth a look in the weights: one of a file that is gone, and a file that ran far over its own. */
function weightNotes(weights, wanted, runs) {
  const notes = weights.files.filter((f) => !wanted.includes(f)).map((f) => `weights.json has a weight for ${f}, which is no file of npm test`)
  for (const f of wanted) {
    const ms = Math.max(0, ...runs.flatMap((r) => (r.ran.get(f) ?? []).map((a) => a.ms ?? 0)))
    const weight = weights.of(f)
    if (ms > weight * FAR_TIMES * 1000 && ms > (weight + FAR_SECONDS) * 1000) notes.push(`${f} ran ${seconds(ms)} and its weight is ${weight} s${weights.files.includes(f) ? '' : ', the default'}: weigh.mjs makes the weights anew`)
  }
  return notes
}

/**
 * Holds the shards' lists to the files `npm test` runs. `texts` is [{ name, text }], one for each
 * list found; `wanted` is the inventory; `outside` the test files its globs miss; `weights`, when
 * given, what the files were dealt by. Returns
 * { problems, notes, runs }: a problem fails the check, a note is only shown.
 */
export function holdLists(texts, wanted, { outside = [], dirs = TEST_DIRS, weights } = {}) {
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

  const runs = SPLIT.map((check) => {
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
      const why = at.map(cutShort).find(Boolean)
      if (why) problems.push(`${check}: ${f} ${why}`)
      else if (at[0].cases === at[0].skipped) notes.push(`${check}: ${f} ran with all ${at[0].cases} of its cases skipped`)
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
  if (weights) notes.push(...weightNotes(weights, wanted, runs))
  return { problems, notes, runs }
}

const sum = (files, key) => files.reduce((a, f) => a + f[key], 0)

export function summarize({ problems, notes, runs }, wanted) {
  const out = [`## Every test file ran once: ${problems.length ? 'FAILED' : 'held'}`, '', `\`npm test\` runs ${wanted.length} files.`, '']
  if (problems.length) out.push(...problems.slice(0, 50).map((p) => `- ${p}`), ...(problems.length > 50 ? [`- and ${problems.length - 50} more, in the log`] : []), '')
  out.push('| Run | Shard | Attempt | TEMP on a short name | Files | Cases | Skipped | Longest file |', '| --- | --- | ---: | --- | ---: | ---: | ---: | --- |')
  for (const { check, lists } of runs) {
    for (const l of lists) {
      const longest = l.files.reduce((a, f) => ((f.ms ?? 0) > (a.ms ?? 0) ? f : a))
      out.push(`| ${check} | ${l.shard} of ${l.of} | ${l.attempt ?? ''} | ${l.temp.short ? 'yes' : 'no'} | ${l.files.length} | ${sum(l.files, 'cases')} | ${sum(l.files, 'skipped')} | \`${longest.file}\` ${seconds(longest.ms ?? 0)} |`)
    }
    const all = lists.flatMap((l) => l.files)
    out.push(`| ${check} | all | | | ${all.length} | ${sum(all, 'cases')} | ${sum(all, 'skipped')} | |`)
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
  let weights
  let unweighed = []
  try {
    weights = readWeights()
  } catch (e) {
    unweighed = [e.message]
  }
  const result = holdLists(readLists(dir), wanted, { outside: outsideTheGlobs(repoFiles(), wanted), weights })
  result.problems.unshift(...unweighed)
  for (const p of result.problems) console.error(p)
  // GitHub shows ten annotations a step at most.
  for (const p of result.problems.slice(0, 10)) annotate('error', { title: 'Every test file ran once' }, p)
  writeSummary(summarize(result, wanted))
  process.exit(result.problems.length ? 1 : 0)
}

if (import.meta.main) main()
