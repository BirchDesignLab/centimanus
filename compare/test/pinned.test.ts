// What is pinned is in a cell what the cell's tree holds, just before the check and right after it: a
// build cannot put another judge in the pinned one's place and have its verdict stand.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import type { RunRecord } from '../src/compare.ts'
import { PASS, says } from './helpers.ts'
import { BUILT, CHECK, compared, outcomes, project } from './packages.ts'

const SAME = { beforeCheck: 'same', afterCheck: 'same', first: null }
const before = (first: string): unknown => ({ beforeCheck: 'changed', afterCheck: null, first })
const after = (first: string): unknown => ({ beforeCheck: 'same', afterCheck: 'changed', first })

const seen = (r: RunRecord): unknown[] => r.cells.map((c) => c.attempts[0]?.pinnedSeen)

// Writes a judge that passes anything, in the one cell that has both edits: the one that should fail.
const SWAPS = `import fs from 'node:fs'
await import('./build.mjs')
const bundle = fs.readFileSync('dist/bundle.mjs', 'utf8')
if (bundle.includes('left = 6') && bundle.includes('right = 6')) fs.writeFileSync('judge.mjs', ${JSON.stringify(PASS)})
`

test('a build that writes another judge in the place of the pinned one: the check does not run, and the cell is "indeterminate"', async () => {
  const p = project({ 'judge.mjs': CHECK, 'tools/swaps.mjs': SWAPS })
  const r = await compared(p, { ...BUILT, build: ['node', 'tools/swaps.mjs'], check: ['node', 'judge.mjs'], pinned: ['judge.mjs'] })
  assert.deepEqual(outcomes(r), ['pass', 'pass', 'pass', 'indeterminate'])
  assert.deepEqual(seen(r), [SAME, SAME, SAME, before('judge.mjs')])
  const both = r.cells[3]
  assert.equal(both?.note, 'the build changed what is pinned: judge.mjs, so the check did not run')
  assert.deepEqual([both?.summary, both?.trace, both?.attempts[0]?.check, both?.attempts[0]?.build?.exit], [null, null, null, 0])
  const kept = JSON.parse(fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8')) as RunRecord
  assert.deepEqual(seen(kept), seen(r))
})

const PINNED = { 'checks/judge.mjs': PASS, 'checks/lib/words.txt': 'words\n', 'here/judge.mjs': PASS }

// What a build does to what is pinned, and the path that is then named.
const spoils: [string, string[], string, string][] = [
  ['adds a file to a pinned folder', ['checks'], "fs.writeFileSync('checks/lib/more.mjs', '')", 'checks/lib/more.mjs'],
  ['changes a file of one', ['checks'], "fs.appendFileSync('checks/lib/words.txt', 'more')", 'checks/lib/words.txt'],
  ['deletes a pinned file', ['checks/lib/words.txt'], "fs.rmSync('checks/lib/words.txt')", 'checks/lib/words.txt'],
  ['puts a folder where a pinned file was', ['checks/lib/words.txt'], "fs.rmSync('checks/lib/words.txt'); fs.mkdirSync('checks/lib/words.txt')", 'checks/lib/words.txt'],
  ['puts a link at a pinned path', ['checks/lib/words.txt'], "fs.rmSync('checks/lib/words.txt'); link('src', 'checks/lib/words.txt')", 'checks/lib/words.txt'],
  // The same bytes are behind it: a look that went through the link would see no difference.
  ['puts a link to the same bytes in the place of a folder under a pinned one', ['checks'], "fs.renameSync('checks/lib', 'moved'); link('moved', 'checks/lib')", 'checks/lib'],
  ['puts a link to the same bytes on the way to a pinned file', ['checks/judge.mjs'], "fs.renameSync('checks', 'moved'); link('moved', 'checks')", 'checks'],
  ['adds a link under a pinned folder', ['checks'], "link('src', 'checks/out')", 'checks/out'],
  ['makes a file at a pinned path the tree has nothing at', ['checks/judge.mjs', 'gone.mjs'], "fs.writeFileSync('gone.mjs', '')", 'gone.mjs'],
  ['makes an empty folder at such a path', ['gone'], "fs.mkdirSync('gone')", 'gone'],
  ['changes two, and the first by its bytes is named', ['here', 'checks'], "fs.writeFileSync('here/a', ''); fs.writeFileSync('checks/z', '')", 'checks/z'],
]

for (const [what, pinned, code, first] of spoils) {
  test(`a build that ${what} leaves every cell "indeterminate", and no check runs`, async () => {
    const p = project(PINNED)
    const script = `const fs = require('node:fs'); const link = (to, at) => fs.symlinkSync(require('node:path').resolve(to), at, 'junction'); ${code}`
    const r = await compared(p, { build: ['node', '-e', script], check: ['node', 'here/judge.mjs'], pinned })
    assert.deepEqual(outcomes(r), Array(4).fill('indeterminate'), r.cells[0]?.note ?? '')
    assert.deepEqual(seen(r), Array(4).fill(before(first)))
    assert.deepEqual(r.cells.map((c) => c.attempts[0]?.check), Array(4).fill(null))
  })
}

test('a check that rewrites its own pinned file is "indeterminate" whatever it said, and what it said is kept', async () => {
  for (const verdict of ['pass', 'fail'] as const) {
    const p = project({ 'judge.mjs': `import fs from 'node:fs'\nfs.appendFileSync('judge.mjs', '//')\n${says(verdict)}` })
    const r = await compared(p, { check: ['node', 'judge.mjs'], pinned: ['judge.mjs'] })
    assert.deepEqual(outcomes(r), Array(4).fill('indeterminate'))
    assert.deepEqual(seen(r), Array(4).fill(after('judge.mjs')))
    assert.deepEqual(r.cells.map((c) => [c.note, c.summary, c.attempts[0]?.check?.verdict]), Array(4).fill([`the check changed what is pinned: judge.mjs; otherwise ${verdict}`, null, verdict]))
  }
})

test('with no install and no build the recipe file is still held: a check that rewrites it is "indeterminate"', async () => {
  const p = project({
    'recipe.json': '{ "check": ["node", "judge.mjs"] }\n',
    'judge.mjs': `import fs from 'node:fs'\nfs.appendFileSync('recipe.json', ' ')\n${PASS}`,
  })
  const r = await compared(p, {}, { recipe: 'recipe.json' })
  assert.deepEqual(outcomes(r), Array(4).fill('indeterminate'))
  assert.deepEqual(seen(r), Array(4).fill(after('recipe.json')))
})

test('a pinned path spelled in another letter case, or that the tree and the cell both have nothing at, is the same', async () => {
  const p = project(PINNED)
  const r = await compared(p, { check: ['node', 'here/judge.mjs'], pinned: ['Checks/LIB', 'none.mjs', 'none/at/all'] })
  assert.deepEqual(outcomes(r), Array(4).fill('pass'), r.cells[0]?.note ?? '')
  assert.deepEqual(seen(r), Array(4).fill(SAME))
})
