// The command line: pin, now, run and show, as the developer types them.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { main } from '../src/main.ts'
import { recipe, tmp, world, write } from './helpers.ts'

function cli(cwd: string, data: string) {
  return async (...argv: string[]) => {
    let out = ''
    let err = ''
    const code = await main(argv, { cwd, env: { ...process.env, CENTIMANUS_DATA: data }, out: (t) => void (out += t), err: (t) => void (err += t) })
    return { code, out, err }
  }
}

const CHECK = `import fs from 'node:fs'
const both = fs.readFileSync('a.txt', 'utf8') === 'A\\n' && fs.readFileSync('b.txt', 'utf8') === 'B\\n'
process.stdout.write(JSON.stringify({ verdict: both ? 'fail' : 'pass', summary: both ? 'needs both' : 'fine' }))
process.exitCode = both ? 1 : 0
`

test('pin, now, run and show print what each did, and run prints the four rows', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  const c = cli(w.root, tmp('compare-cli-data'))
  const file = recipe(CHECK)

  const pinned = await c('pin', '--root', w.root)
  assert.equal(pinned.code, 0, pinned.err)
  assert.match(pinned.out, /pinned the start: tree [0-9a-f]{12}/)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')

  const listed = await c('now', '--root', '.')
  assert.equal(listed.code, 0, listed.err)
  assert.match(listed.out, /^ *#1 +[0-9a-f]{6} +a\.txt:1 +-1 \+1 +A$/m)
  assert.match(listed.out, /^ *#2 +[0-9a-f]{6} +b\.txt:1 +-1 \+1 +B$/m)

  const ran = await c('run', '--root', w.root, '--a', '1', '--b', '2', '--recipe', file)
  assert.equal(ran.code, 0, ran.err)
  assert.match(ran.out, /^neither +[0-9a-f]{12} +pass +fine$/m)
  assert.match(ran.out, /^A +[0-9a-f]{12} +pass +fine$/m)
  assert.match(ran.out, /^B +[0-9a-f]{12} +pass +fine$/m)
  assert.match(ran.out, /^both +[0-9a-f]{12} +fail +needs both$/m)
  assert.match(ran.out, /^A: #1 a\.txt:1$/m)
  assert.match(ran.out, /held in every cell: 0 units/)

  const names = [...listed.out.matchAll(/^ *#\d+ +([0-9a-f]{6}) /gm)].map((m) => m[1] as string)
  assert.equal(names.length, 2)
  const byName = await c('run', '--root', w.root, '--a', names[0] as string, '--b', '2', '--recipe', file)
  assert.equal(byName.code, 0, byName.err)
  assert.match(byName.out, /^A: #1 a\.txt:1$/m)
  assert.doesNotMatch(byName.out, /not written for/)
  const wrong = await c('run', '--root', w.root, '--a', '000000', '--b', '2', '--recipe', file)
  assert.equal(wrong.code, 2)
  assert.match(wrong.err, /no unit named 000000/)

  const shown = await c('show', '--root', w.root)
  assert.equal(shown.code, 0, shown.err)
  assert.match(shown.out, /^both +[0-9a-f]{12} +fail +needs both$/m)
  assert.match(shown.out, /the worktree is as it was at that finish/)
  write(w.root, 'a.txt', 'again\n')
  assert.match((await c('show', '--root', w.root)).out, /the worktree has moved on since that finish/)
})

test('what is refused says why on standard error and exits 2', async () => {
  const w = world()
  const c = cli(w.root, tmp('compare-cli-data'))
  const cases: [string[], RegExp][] = [
    [[], /compare: /],
    [['pin'], /--root/],
    [['pin', '--root', w.root, '--nope'], /--nope/],
    [['run', '--root', w.root, '--a', 'x', '--b', '2', '--recipe', 'r.json'], /--a/],
    [['now', '--root', w.root], /pin first/],
    [['now', '--root', path.join(w.root, 'none')], /not the top of a git worktree/],
  ]
  for (const [argv, why] of cases) {
    const r = await c(...argv)
    assert.equal(r.code, 2, argv.join(' '))
    assert.match(r.err, why)
  }
  assert.equal((await c('--help')).code, 0)
})

test('no control character of a file or a check reaches the screen', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  const c = cli(w.root, tmp('compare-cli-data'))
  await c('pin', '--root', w.root)
  write(w.root, 'a.txt', '\x1b]0;title\x07\x1b[2Jplain\u009b1m\n')
  write(w.root, 'b.txt', 'B\n')
  const listed = await c('now', '--root', w.root)
  assert.match(listed.out, /a\.txt:1 .*\]0;title\[2Jplain1m$/m)
  const ran = await c('run', '--root', w.root, '--a', '1', '--b', '2', '--recipe', recipe(`process.stdout.write(JSON.stringify({ verdict: 'pass', summary: 'one\\n\\u001b[31mtwo' }))`))
  assert.match(ran.out, /^neither .* one \[31mtwo$/m)
  for (const { out } of [listed, ran]) assert.doesNotMatch(out, /(?!\n)\p{Cc}/u)
})

test('the table warns when one side alone may run somewhere it was not written for, and names the file', async () => {
  const w = world({ 'f.mjs': 'prep()\npay(1)\ndone()\n' })
  const c = cli(w.root, tmp('compare-cli-data'))
  await c('pin', '--root', w.root)
  write(w.root, 'f.mjs', 'function f() {\nprep()\npay(2)\ndone()\n}\n')
  await c('now', '--root', w.root)
  const ran = await c('run', '--root', w.root, '--a', '1,3', '--b', '2', '--recipe', recipe('process.stdout.write(\'{"verdict":"pass"}\')\n'))
  assert.equal(ran.code, 0, ran.err)
  assert.match(ran.out, /^B alone may run somewhere it was not written for: f\.mjs has a unit of B between two of A$/m)
  assert.match((await c('show', '--root', w.root)).out, /^B alone may run somewhere/m)
})

test('whether a cell is the finish is told by its tree, not by what is off', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'x.txt': 'x\n' })
  const c = cli(w.root, tmp('compare-cli-data'))
  await c('pin', '--root', w.root)
  write(w.root, 'x.txt', 'y\n')
  await c('now', '--root', w.root)
  write(w.root, 'x.txt', 'x\n')
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  await c('now', '--root', w.root)
  // 1 and 4 change x.txt and change it back.
  const run = async (...more: string[]): Promise<string> => (await c('run', '--root', w.root, '--a', '2', '--b', '3', '--recipe', recipe(CHECK), ...more)).out
  assert.match(await run('--off', '1,4'), /^off in every cell: 2 units, and still the cell both is the finish: #1 x\.txt:1, #4 x\.txt:1$/m)
  assert.match(await run('--off', '4'), /^off in every cell: 1 unit, so no cell is the finish: #4 x\.txt:1$/m)
})

test('with one side on the other, the table names the side that is on in both and counts only the others as held', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  const c = cli(w.root, tmp('compare-cli-data'))
  await c('pin', '--root', w.root)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  await c('now', '--root', w.root)
  write(w.root, 'a.txt', 'AA\n')
  await c('now', '--root', w.root)
  const { out } = await c('run', '--root', w.root, '--a', '3', '--b', '1', '--on-top', '--twice', '--recipe', recipe(CHECK))
  assert.match(out, /^B is on in both versions: A is made on B, so it is never on alone\nother edits held in both: 1 unit$/m)
  assert.doesNotMatch(out, /held in every cell/)
  assert.match(out, /^asked to run each cell twice: 2 of 2 were$/m)
})

test('--twice says how many cells were run twice when a manifest keeps some from running', async () => {
  const w = world({ 'a.txt': 'a\n', 'package.json': '{}\n' })
  const c = cli(w.root, tmp('compare-cli-data'))
  await c('pin', '--root', w.root)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'package.json', '{ "x": 1 }\n')
  await c('now', '--root', w.root)
  const { out } = await c('run', '--root', w.root, '--a', '1', '--b', '2', '--twice', '--recipe', recipe('process.stdout.write(\'{"verdict":"pass"}\')\n'))
  assert.match(out, /^B +[0-9a-f]{12} +not available +package\.json changed/m)
  assert.match(out, /^asked to run each cell twice: 2 of 4 were, 2 not run at all$/m)
})

test('show prints what judged the run, shortened', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'check.mjs': 'process.stdout.write(\'{"verdict":"pass"}\')\n', 'r.json': '{"check":["node","check.mjs"],"pinned":["check.mjs","none.mjs"]}' })
  const c = cli(w.root, tmp('compare-cli-data'))
  await c('pin', '--root', w.root)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  await c('now', '--root', w.root)
  assert.equal((await c('run', '--root', w.root, '--a', '1', '--b', '2', '--recipe', 'r.json')).code, 0)
  const sha = (name: string): string => crypto.createHash('sha256').update(fs.readFileSync(path.join(w.root, name))).digest('hex').slice(0, 12)
  const { out } = await c('show', '--root', w.root)
  assert.ok(out.includes(`judged by the recipe r.json (sha256 ${sha('r.json')})\n`), out)
  assert.ok(out.includes(`pinned: check.mjs (sha256 ${sha('check.mjs')}), none.mjs (in no cell), r.json (sha256 ${sha('r.json')})\n`), out)
})
