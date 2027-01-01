// A build is judged in two folders, the step's and the second one: what each needs to be the same place
// (pairsteps.ts, pair.ts). Real git, real commands and real `node --test`, stand-ins for both vendors.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { pairSays, runsOf } from '../src/pair.ts'
import { CHECK, GOOD, TEST, builds, checksText, faults, keptClean, labels, pair, put, world, writes } from './pair-rig.ts'
import type { Play, Ran, World } from './pair-rig.ts'
import { sh } from './helpers.ts'

const ran = (r: Ran, command: string): number => r.of('step_process').filter((l) => String(l.command).startsWith(command)).length
const CHECKED = CHECK.split(' {')[0] as string

// A project whose tests go by what its build makes, which git does not ignore.
const MAKES = 'node make.mjs'
function makes(): World {
  const w = world()
  put(w.dir, 'make.mjs', "import fs from 'node:fs'\nconst code = fs.readFileSync('src/slug.mjs', 'utf8')\nif (code.includes('broken')) {\n  console.error(`made nothing in ${process.cwd()}: broken`)\n  process.exit(3)\n}\nfs.mkdirSync('dist', { recursive: true })\nfs.writeFileSync('dist/slug.mjs', code)\n")
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'a build')
  return { ...w, head: sh(w.dir, 'rev-parse', 'HEAD') }
}
const made = (): Play => writes(checksText().replace('../src/slug.mjs', '../dist/slug.mjs'))

test('--build runs before the checks in each folder, and a whole pair runs each command as often as the look says at most', async () => {
  const wrong = (q: { label: string }): string => GOOD.replace("join('-')", "join('+')") + `// ${q.label}\n`
  const w = makes()
  // One that formats what is committed, as many projects have.
  put(w.dir, '.git/hooks/pre-commit', '#!/bin/sh\nfor f in $(git diff --cached --name-only | grep pair); do printf "\\n// formatted\\n" >> "$f"; git add "$f"; done\n')
  const r = await pair({ w, build: MAKES, plays: {
    // Each round that there is without an answer: one repair, and two of fixing.
    checks: (q, nth) => (q.label === 'checks' ? writes("throw new Error('does not load')\n") : made())(q, nth),
    implementer: (q, nth) => builds(wrong(q))(q, nth), 'fixer-r1': (q, nth) => builds(wrong(q))(q, nth), 'fixer-r2': builds(),
  } })
  assert.equal(r.result.status, 'complete', JSON.stringify(r.result))
  assert.deepEqual(labels(r), ['reading-check', 'reading-build', 'compare', 'checks', 'checks-2', 'implementer', 'fixer-r1', 'fixer-r2', 'faults'])
  assert.match(String(r.result.account), /A commit hook of the project rewrote test\/slug\.pair\.test\.mjs as the checks were committed\. Run once more as they are in the commit, every one of them passes\. The sealed ones are in \S+sealed-2\./)
  assert.match(fs.readFileSync(path.join(w.dir, TEST), 'utf8'), /\/\/ formatted/)
  assert.deepEqual({ check: ran(r, CHECKED), build: ran(r, MAKES) }, runsOf(2, MAKES))
  assert.ok(pairSays(r.args, false, r.w.dir).some((l) => l.startsWith(`At most ${runsOf(12, MAKES).check} runs of the first and ${runsOf(12, MAKES).build} of the second without you`)))
  keptClean(r)
})

test('a build that --build does not pass is told to the builder by the command, its code and the end of what it printed, and no check runs on it', async () => {
  const r = await pair({ w: makes(), build: MAKES, plays: { checks: made(), implementer: builds(`${GOOD}// broken\n`), fixer: () => ({ fail: 'enough' }) } })
  assert.equal(r.result.problem, 'the call "fixer-r1" failed')
  const told = /## What does not hold\n\n(.*)/.exec(r.calls.at(-1)?.prompt ?? '')?.[1] ?? ''
  assert.match(told, /^- --build \(node make\.mjs\) ended with 3\. The end of what it printed: made nothing in \S*: broken$/)
  assert.ok(!told.includes('slugs'), told)
  assert.deepEqual([ran(r, CHECKED), ran(r, MAKES)], [1, 1])
  keptClean(r)
  // Out of rounds, it says which it was.
  const out = await pair({ after: r, plays: { fixer: (q, n) => builds(`${GOOD}// broken ${q.label}\n`)(q, n) } })
  assert.match(String(out.result.problem), /the build is on the branch and does not pass \(--build\): --build \(node make\.mjs\) ended with 3/)
  const answered = await pair({ after: out, answers: [{ at: 'build', text: 'Make it whole.' }], plays: { fixer: builds() } })
  assert.match(String(answered.result.account), /after `implementer` \([0-9a-f]{12}\) these did not pass: --build\n/)
})

test('a --build that cannot be started is not known, and no round is paid for it', async () => {
  const r = await pair({ build: `node ${'x'.repeat(8001)}` })
  assert.deepEqual([r.result.stopPoint, labels(r).at(-1), r.of('step_end', 'judge the build')[0]?.known], ['build', 'implementer', false])
  assert.match(String(r.result.problem), /whether the build holds is not known: --build: it could not be started/)
})

// A project whose --build rewrites what git tracks: tabs in the source, here and in the second folder, and the README
// where `also` says so.
const TIDIES = 'node tidy.mjs'
function tidies(also: string): World {
  const w = world()
  put(w.dir, 'tidy.mjs', `import fs from 'node:fs'\nconst code = fs.readFileSync('src/slug.mjs', 'utf8')\nif (code.includes('\\t')) fs.writeFileSync('src/slug.mjs', code.replaceAll('\\t', '  '))\nif (${also}) fs.writeFileSync('README.md', 'tidied')\n`)
  sh(w.dir, 'add', '.')
  sh(w.dir, 'commit', '-q', '-m', 'a tidy build')
  return { ...w, head: sh(w.dir, 'rev-parse', 'HEAD') }
}

test('a --build that rewrites what the builder committed is the builder\'s to put right, no check runs on that, and with a fault in it makes no difference', async () => {
  const r = await pair({ w: tidies("code.includes(\"join('_')\")"), build: TIDIES, plays: { implementer: builds(GOOD.replaceAll('  ', '\t')), fixer: builds() } })
  const told = /## What does not hold\n\n(.*)/.exec(r.calls.find((c) => c.label === 'fixer-r1')?.prompt ?? '')?.[1]
  assert.equal(told, '- --build (node tidy.mjs) changes files that git tracks: src/slug.mjs. What you commit has to be what it leaves, since that is what is checked: run it and keep what it makes of them')
  assert.deepEqual((r.of('step_end', 'judge the build')[0]?.output as { told: unknown }).told, [])
  assert.equal(r.result.status, 'complete', JSON.stringify(r.result))
  assert.match(String(r.result.account), /these did not pass: --build\n/)
  keptClean(r)
})

test('a --build that rewrites a tracked file in the second folder alone leaves it not known whether the build holds, and names the file', async () => {
  const r = await pair({ w: tidies("process.cwd().includes('-build-')"), build: TIDIES })
  assert.equal(r.result.stopPoint, 'faults', JSON.stringify(r.result))
  assert.match(String(r.result.problem), /could not be shown to pass before a fault was put in: --build changes files that git tracks: README\.md$/)
  keptClean(r)
})

// The build leans on a package.
const LEANS = `import dash from 'dash'\n${GOOD.replace("join('-')", 'join(dash)')}`
const UNDERSCORE = faults({ find: 'join(dash)', replace: "join('_')" }, {})
const packages = (dir: string): void => {
  put(dir, 'node_modules/dash/package.json', '{"name":"dash","main":"i.js"}')
  put(dir, 'node_modules/dash/i.js', "module.exports = '-'")
}
function ignores(): World {
  const w = world()
  put(w.dir, '.gitignore', 'sandbox/\nnode_modules/\n')
  sh(w.dir, 'commit', '-q', '-a', '-m', 'ignore packages')
  return { ...w, head: sh(w.dir, 'rev-parse', 'HEAD') }
}

test('a build that asks for another package stops once for each commit to have it installed, and what fails after that is told to the builder', async () => {
  const adds: Play = (q, n) => {
    packages(q.cwd)
    put(q.cwd, 'package.json', '{"dependencies":{"dash":"1"}}')
    return builds(`${LEANS}// ${q.label}\n`)(q, n)
  }
  const first = await pair({ w: ignores(), plays: { implementer: adds } })
  assert.deepEqual([first.result.stopPoint, first.result.answer, labels(first).at(-1)], ['build', undefined, 'implementer'])
  assert.ok(String(first.result.problem).includes(`package.json was changed by the build, and ${first.w.dir} may not have what it names. Install it there and go on`), String(first.result.problem))
  // Gone on from as it was: the same commit is judged again, and the builder is told.
  const second = await pair({ after: first, plays: { fixer: adds } })
  assert.deepEqual([second.result.stopPoint, labels(second)], ['build', ['fixer-r1']])
  assert.match(second.calls[0]?.prompt ?? '', /## What does not hold\n\n- D1\.1 /)
  assert.match(String(second.result.problem), /package\.json was changed by the build/)
  packages(second.w.dir)
  const third = await pair({ after: second, plays: UNDERSCORE })
  assert.deepEqual([third.result.status, labels(third)], ['complete', ['faults']], JSON.stringify(third.result))
})

test('packages that only one of the two folders has: the look says it, and the stop says that the two folders differ', async () => {
  const w = ignores()
  packages(w.dir)
  const r = await pair({ w, plays: { implementer: builds(LEANS), ...UNDERSCORE } })
  const look = (goesOn = false): string => pairSays(r.args, goesOn, w.dir).filter((l) => l.includes('node_modules')).join('\n')
  assert.match(look(), /^node_modules is in \S+slugs and will not be in the second folder.*worktree\.symlinkDirectories.*$/)
  assert.match(look(true), /^node_modules is in \S+slugs and not in the second folder/)
  assert.equal(r.result.stopPoint, 'faults')
  assert.ok(String(r.result.problem).endsWith(`. The same passed in ${w.dir}, so the two folders differ: node_modules is there and not in ${r.args.folder}. Put it there and go on`), String(r.result.problem))
  packages(r.args.folder)
  assert.equal(look(true), '')
  const next = await pair({ after: r })
  assert.deepEqual([next.result.status, labels(next)], ['complete', []], JSON.stringify(next.result))
  // Named to be linked, it is there by itself.
  put(w.dir, '.claude/settings.json', '{"worktree":{"symlinkDirectories":["./node_modules/"]}}')
  assert.equal(look(), '')
  assert.ok(fs.existsSync(path.join(w.dir, TEST)))
})
