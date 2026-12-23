// Running the cells: what each outcome is, where a cell runs, and a save that lands meanwhile.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { inner, now, pin, run, show } from '../src/compare.ts'
import type { Outcome, RunAsk, RunRecord } from '../src/compare.ts'
import { main } from '../src/main.ts'
import { PASS, picture, read, recipe, says, storeDir, tmp, world, write } from './helpers.ts'

function two(): { root: string; data: string } {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  now(w)
  return w
}

const outcomes = async (w: { root: string; data: string }, file: string, over: Partial<RunAsk> = {}): Promise<Outcome[]> =>
  (await run({ ...w, a: [1], b: [2], recipe: file, ...over })).cells.map((c) => c.outcome)

// Fails only with both changes, as the experiment does.
const NEEDS_BOTH = `import fs from 'node:fs'
const both = fs.readFileSync('a.txt', 'utf8') === 'A\\n' && fs.readFileSync('b.txt', 'utf8') === 'B\\n'
process.stdout.write('a line before the verdict\\n' + JSON.stringify({ verdict: both ? 'fail' : 'pass', summary: both ? 'both are there' : 'not both' }))
process.exitCode = both ? 1 : 0
`

test('rule 8: pass and fail are told apart, with what the trace says in the table', async () => {
  const w = two()
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(NEEDS_BOTH) })
  assert.deepEqual(
    r.cells.map((c) => [c.name, c.outcome, c.summary]),
    [
      ['neither', 'pass', 'not both'],
      ['A', 'pass', 'not both'],
      ['B', 'pass', 'not both'],
      ['both', 'fail', 'both are there'],
    ],
  )
})

const four = (o: Outcome): Outcome[] => [o, o, o, o]

test('rule 8: a build that fails is "does not build", and one that does not end is "timed out"', async () => {
  const w = two()
  assert.deepEqual(await outcomes(w, recipe(PASS, { build: ['node', '-e', 'process.exit(1)'] })), four('does not build'))
  assert.deepEqual(await outcomes(w, recipe(PASS, { build: ['node', '-e', 'process.exit(0)'] })), four('pass'))
  assert.deepEqual(await outcomes(w, recipe(PASS, { build: ['node', '-e', 'setInterval(() => {}, 1000)'], timeoutMs: 700 })), four('timed out'))
})

test('rule 8: a check that does not end is "timed out", one that breaks is "crashed", neither a failed check', async () => {
  const w = two()
  assert.deepEqual(await outcomes(w, recipe('setInterval(() => {}, 1000)\n', { timeoutMs: 700 })), four('timed out'))
  assert.deepEqual(await outcomes(w, recipe('process.exit(3)\n')), four('crashed'))
  assert.deepEqual(await outcomes(w, recipe(PASS, { check: ['no-such-program-anywhere'] })), four('crashed'))
})

// Node exits 1 on an error nobody caught, so an exit code alone is no verdict.
test('rule 8: a verdict is said: exit and last line must agree, else it is "crashed" and says what was missing', async () => {
  const w = two()
  const line = (verdict: string, exit: number): string => `process.stdout.write('{"verdict":"${verdict}"}\\n')\nprocess.exitCode = ${exit}\n`
  const cases: [string, Outcome, RegExp | null][] = [
    [line('pass', 0), 'pass', null],
    [line('fail', 1), 'fail', null],
    ['process.exitCode = 0\n', 'crashed', /exit 0 and no verdict line/],
    ["throw new Error('broken')\n", 'crashed', /exit 1 and no verdict line/],
    [line('pass', 1), 'crashed', /exit 1 with the verdict "pass"/],
    [line('fail', 0), 'crashed', /exit 0 with the verdict "fail"/],
    [line('fail', 3), 'crashed', /exit 3 with the verdict "fail"/],
    [line('maybe', 0), 'crashed', /exit 0 and no verdict line/],
    [`${line('pass', 0)}process.stdout.write('afterwards\\n')\n`, 'crashed', /exit 0 and no verdict line/],
  ]
  for (const [script, outcome, note] of cases) {
    const cell = (await run({ ...w, a: [1], b: [2], recipe: recipe(script) })).cells[0]
    assert.equal(cell?.outcome, outcome, script)
    if (note) assert.match(cell?.note ?? '', note, script)
  }
  // A check that crashed is not quoted: the row says why it crashed.
  const [cell] = (await run({ ...w, a: [1], b: [2], recipe: recipe(`process.stdout.write('{"verdict":"pass","summary":"all good"}')\nprocess.exitCode = 1\n`) })).cells
  assert.deepEqual([cell?.outcome, cell?.summary], ['crashed', null])
})

test('rule 8: under --twice two different outcomes are "differs between runs", and the same one stays itself', async () => {
  const w = two()
  const seen = path.join(tmp('compare-seen'), 'seen')
  const flips = `import fs from 'node:fs'
const file = process.env.SEEN
const n = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0
fs.writeFileSync(file, String(n + 1))
const odd = n % 2
process.stdout.write(JSON.stringify({ verdict: odd ? 'fail' : 'pass' }))
process.exitCode = odd
`
  const env = { ...process.env, SEEN: seen }
  const differs: Outcome = 'differs between runs'
  assert.deepEqual(await outcomes(w, recipe(flips, { env: ['SEEN'] }), { env, twice: true }), [differs, differs, differs, differs])
  assert.deepEqual(await outcomes(w, recipe(says('fail')), { twice: true }), ['fail', 'fail', 'fail', 'fail'])
})

test('a check that ended in time is not "timed out" because something it started still holds its output', async () => {
  const w = two()
  const leaves = `import { spawn } from 'node:child_process'
import os from 'node:os'
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { cwd: os.tmpdir(), detached: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref()
${PASS}`
  assert.deepEqual(await outcomes(w, recipe(leaves, { timeoutMs: 1200 })), four('pass'))
})

test('a check is given only the environment the recipe names', async () => {
  const w = two()
  const script = `if (process.env.GIVEN === 'yes' && process.env.HELD === undefined) process.stdout.write('{"verdict":"pass"}')\nelse process.exitCode = 9\n`
  const env = { ...process.env, GIVEN: 'yes', HELD: 'secret' }
  assert.deepEqual(await outcomes(w, recipe(script, { env: ['GIVEN'] }), { env }), ['pass', 'pass', 'pass', 'pass'])
})

test('rule 9: a cell runs in a fresh folder outside the checkout, and what a check writes there stays out of the worktree', async () => {
  const w = two()
  const script = `import fs from 'node:fs'
const here = fs.readdirSync('.').sort()
fs.writeFileSync('a.txt', 'written by the check\\n')
fs.writeFileSync('left.txt', 'x')
${says('pass', '{ cwd: process.cwd(), here }')}`
  const before = picture(w.root)
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(script), twice: true })
  assert.deepEqual(picture(w.root), before)
  const folders = new Set<string>()
  for (const cell of r.cells) {
    assert.equal(cell.outcome, 'pass')
    const trace = JSON.parse(fs.readFileSync(cell.trace ?? '', 'utf8')) as { cwd: string; here: string[] }
    assert.deepEqual(trace.here, ['a.txt', 'b.txt'], 'fresh: nothing an earlier run left')
    assert.ok(trace.cwd.startsWith(path.join(w.data, 'compare') + path.sep), trace.cwd)
    assert.ok(!trace.cwd.startsWith(w.root + path.sep), trace.cwd)
    folders.add(trace.cwd)
    assert.equal(fs.existsSync(trace.cwd), false, 'removed after the run')
  }
  assert.equal(folders.size, 4)
})

test('every attempt has a fresh folder of its own, so the first leaves nothing for the second', async () => {
  const w = two()
  const log = path.join(tmp('compare-seen'), 'cwds')
  const script = `import fs from 'node:fs'
fs.appendFileSync(process.env.LOG, process.cwd() + '\\n')
const before = fs.existsSync('sentinel')
fs.writeFileSync('sentinel', 'x')
const verdict = before ? 'fail' : 'pass'
process.stdout.write(JSON.stringify({ verdict }))
process.exitCode = before ? 1 : 0
`
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(script, { env: ['LOG'] }), env: { ...process.env, LOG: log }, twice: true })
  assert.deepEqual(
    r.cells.map((c) => c.outcome),
    ['pass', 'pass', 'pass', 'pass'],
  )
  const [key] = fs.readdirSync(path.join(w.data, 'compare'))
  const cells = path.join(w.data, 'compare', key as string, 'cells', r.id)
  assert.deepEqual(
    fs.readFileSync(log, 'utf8').trim().split('\n'),
    ['neither-1', 'neither-2', 'A-1', 'A-2', 'B-1', 'B-2', 'both-1', 'both-2'].map((n) => path.join(cells, n)),
  )
  assert.equal(fs.existsSync(cells), false)
})

test('rule 10: a save that lands while cells run survives, the table names its own finish, and show says it moved', async () => {
  const w = two()
  const n = now(w)
  const r = await run({
    ...w,
    a: [1],
    b: [2],
    recipe: recipe(NEEDS_BOTH),
    during: (cell) => {
      if (cell === 'neither') write(w.root, 'a.txt', 'a third save\n')
    },
  })
  assert.equal(read(w.root, 'a.txt'), 'a third save\n')
  assert.equal(r.finish.tree, n.finish.tree)
  assert.deepEqual(
    r.cells.map((c) => c.outcome),
    ['pass', 'pass', 'pass', 'fail'],
  )
  const after = show(w)
  assert.equal(after.record.finish.tree, n.finish.tree)
  assert.equal(after.moved, true)

  write(w.root, 'a.txt', 'A\n')
  assert.equal(show(w).moved, false)
})

test('run wants a pin and then a now, and a recipe that captures as the pin did', async () => {
  const w = world()
  const file = recipe(PASS)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: file }), /pin first/)
  pin(w)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: file }), /run `now` first/)
  write(w.root, 'a.txt', 'two\n')
  now(w)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: recipe(PASS, { capture: { exclude: ['x/'] } }) }), /pin again/)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: path.join(w.root, 'none.json') }), /cannot read the recipe/)
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: recipe(PASS, { chek: [] }) }), /chek/)
})

// Windows looks for a bare program name in the current folder first, unless this variable is set.
test('ending a check that timed out never takes a taskkill from the current folder', { skip: process.platform !== 'win32' }, async () => {
  const w = two()
  const here = tmp('compare-planted')
  fs.copyFileSync(path.join(process.env.SystemRoot ?? '', 'System32', 'whoami.exe'), path.join(here, 'taskkill.exe'))
  const seen = tmp('compare-seen')
  const pids = path.join(seen, 'pids')
  write(seen, 'stays.mjs', "import fs from 'node:fs'\nfs.appendFileSync(process.env.PIDS, process.pid + '\\n')\nsetTimeout(() => {}, 30000)\n")
  // cmd starts node and waits. Ending cmd alone leaves node running.
  const check = [path.join(process.env.SystemRoot ?? '', 'System32', 'cmd.exe'), '/c', '%RUN% %SCRIPT%']
  const before = process.cwd()
  const variable = process.env.NoDefaultCurrentDirectoryInExePath
  delete process.env.NoDefaultCurrentDirectoryInExePath
  process.chdir(here)
  try {
    const env = { ...process.env, PIDS: pids, RUN: `"${process.execPath}"`, SCRIPT: `"${path.join(seen, 'stays.mjs')}"` }
    assert.deepEqual(await outcomes(w, recipe('', { check, env: ['PIDS', 'RUN', 'SCRIPT'], timeoutMs: 1500 }), { env }), four('timed out'))
  } finally {
    process.chdir(before)
    if (variable !== undefined) process.env.NoDefaultCurrentDirectoryInExePath = variable
  }
  const alive = fs
    .readFileSync(pids, 'utf8')
    .trim()
    .split('\n')
    .map(Number)
    .filter((pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    })
  for (const pid of alive) process.kill(pid)
  assert.match(fs.readFileSync(pids, 'utf8'), /\d/, 'the check started one')
  assert.deepEqual(alive, [], 'nothing the check started is left')
})

test('under --twice two attempts are the same only with the same verdict and summary, and both outputs are kept', async () => {
  const w = two()
  const seen = path.join(tmp('compare-seen'), 'seen')
  const counts = `import fs from 'node:fs'
fs.appendFileSync(process.env.SEEN, 'x')
const n = fs.readFileSync(process.env.SEEN, 'utf8').length
process.stdout.write('attempt ' + n + '\\n' + JSON.stringify({ verdict: 'fail', summary: n > 2 ? 'settled' : 'reason ' + n }))
process.exitCode = 1
`
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(counts, { env: ['SEEN'] }), env: { ...process.env, SEEN: seen }, twice: true })
  assert.deepEqual(
    r.cells.map((c) => [c.outcome, c.summary, c.note]),
    [
      ['differs between runs', null, 'fail (reason 1), then fail (reason 2)'],
      ['fail', 'settled', null],
      ['fail', 'settled', null],
      ['fail', 'settled', null],
    ],
  )
  assert.match(fs.readFileSync(path.join(r.dir, 'neither.stdout'), 'utf8'), /^attempt 1\n/)
  assert.match(fs.readFileSync(path.join(r.dir, 'neither-2.stdout'), 'utf8'), /^attempt 2\n/)
  assert.equal(fs.existsSync(path.join(r.dir, 'neither-2.stderr')), true)
})

test('output over the limit is said to have been cut, beside a verdict that stood and one that was lost', async () => {
  const w = two()
  const fill = "process.stdout.write('x'.repeat(5 * 1024 * 1024) + '\\n')\n"
  const stood = (await run({ ...w, a: [1], b: [2], recipe: recipe(`${fill}${says('pass', "{ summary: 'fine' }")}`) })).cells[0]
  assert.deepEqual([stood?.outcome, stood?.summary], ['pass', 'fine'])
  assert.match(stood?.note ?? '', /standard output was over 4 MB and only its end was kept/)
  const lost = (await run({ ...w, a: [1], b: [2], recipe: recipe(says('fail', "{ more: 'x'.repeat(5 * 1024 * 1024) }")) })).cells[0]
  assert.equal(lost?.outcome, 'crashed')
  assert.match(lost?.note ?? '', /no verdict line.*over 4 MB and only its end was kept/)
})

// Only Windows keeps a folder that is some program's working folder.
test('a cell folder that could not be removed is named in its row', { skip: process.platform !== 'win32' }, async () => {
  const w = two()
  const seen = path.join(tmp('compare-seen'), 'pid')
  const stays = `import { spawn } from 'node:child_process'
import fs from 'node:fs'
if (fs.readFileSync('a.txt', 'utf8') === 'a\\n' && fs.readFileSync('b.txt', 'utf8') === 'b\\n') {
  const left = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 40000)'], { detached: true, stdio: 'ignore' })
  left.unref()
  fs.writeFileSync(process.env.SEEN, String(left.pid))
}
${PASS}`
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(stays, { env: ['SEEN'] }), env: { ...process.env, SEEN: seen } })
  process.kill(Number(fs.readFileSync(seen, 'utf8')))
  const folder = path.join(storeDir(w.data), 'cells', r.id, 'neither-1')
  assert.equal(fs.existsSync(folder), true)
  assert.deepEqual(
    r.cells.map((c) => [c.outcome, c.note]),
    [
      ['pass', `its folder could not be removed: ${folder}`],
      ['pass', null],
      ['pass', null],
      ['pass', null],
    ],
  )
})

test('a cell that cannot be checked out stops the run: the cells before it are kept, and show has them', async () => {
  const w = two()
  const cells = path.join(storeDir(w.data), 'cells')
  const blocked = run({
    ...w,
    a: [1],
    b: [2],
    recipe: recipe(NEEDS_BOTH),
    during: (cell) => {
      if (cell === 'neither') for (const id of fs.readdirSync(cells)) fs.mkdirSync(path.join(cells, id, 'A-1'))
    },
  })
  await assert.rejects(blocked, /the run stopped at A: .*EEXIST.*kept in/s)
  const { record } = show(w)
  assert.match(record.stopped ?? '', /^at A: .*EEXIST/)
  assert.deepEqual(
    record.cells.map((c) => [c.name, c.outcome, c.summary]),
    [['neither', 'pass', 'not both']],
  )
  assert.deepEqual(fs.readdirSync(cells), [], 'no folder is left')
})

test('a recipe that would bring ignored files in is refused', () => {
  const w = world()
  assert.throws(() => pin({ ...w, recipe: recipe(PASS, { capture: { exclude: ['logs/', '!.env'] } }) }), /"!\.env".*only leaves files out/)
})

test('a unit that touches a pinned file, or the recipe, is refused in A or B and held when in neither', async () => {
  const body = (pinned: string[]): string => JSON.stringify({ check: ['node', 'checks/check.mjs'], pinned })
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'checks/check.mjs': PASS, 'checks/data/x.txt': 'x\n', 'checks/recipe.json': body([]), 'moved.txt': 'to move\n' })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  write(w.root, 'checks/check.mjs', says('pass', "{ summary: 'the new check' }"))
  write(w.root, 'checks/data/x.txt', 'X\n')
  write(w.root, 'checks/recipe.json', body(['checks/check.mjs', './checks\\data', 'moved.txt']))
  fs.renameSync(path.join(w.root, 'moved.txt'), path.join(w.root, 'moved-to.txt'))
  const found = now(w).units
  const id = (name: string): number => found.find((u) => u.path === name)?.id ?? 0
  const recipeFile = 'checks/recipe.json'
  for (const [name, says] of [['checks/check.mjs', 'checks/check.mjs'], ['checks/data/x.txt', 'checks/data/x.txt'], ['checks/recipe.json', 'checks/recipe.json'], ['moved-to.txt', 'moved.txt']] as const) {
    const why = (side: string): RegExp => new RegExp(`unit #${id(name)} in ${side} touches ${says.replaceAll('.', '\\.')}, which is pinned`)
    await assert.rejects(run({ ...w, a: [id('a.txt'), id(name)], b: [id('b.txt')], recipe: recipeFile }), why('A'))
    await assert.rejects(run({ ...w, a: [id('a.txt')], b: [id(name)], recipe: recipeFile }), why('B'))
  }
  const r = await run({ ...w, a: [id('a.txt')], b: [id('b.txt')], recipe: recipeFile })
  assert.equal(r.held, 4)
  assert.deepEqual(
    r.cells.map((c) => c.summary),
    ['the new check', 'the new check', 'the new check', 'the new check'],
  )
})

test('a pinned path is one inside the tree', () => {
  const w = world()
  for (const pinned of ['../x.mjs', path.join(w.root, 'a.txt'), '.']) {
    assert.throws(() => pin({ ...w, recipe: recipe(PASS, { pinned: [pinned] }) }), /"pinned".*from the top of the tree/, pinned)
  }
})

test('a unit is chosen by its number or its name; both outlast another now, and neither outlasts the pin', async () => {
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' })
  pin(w)
  write(w.root, 'b.txt', 'B\n')
  write(w.root, 'c.txt', 'C\n')
  const [b, c] = now(w).units
  assert.deepEqual([b?.id, b?.path, c?.id, c?.path], [1, 'b.txt', 2, 'c.txt'])
  const file = recipe(PASS)
  const mixed = await run({ ...w, a: [b?.name ?? ''], b: [2], recipe: file })
  assert.deepEqual([mixed.a, mixed.b, mixed.held], [[1], [2], 0])
  await assert.rejects(run({ ...w, a: [1], b: [b?.name ?? ''], recipe: file }), /unit #1 is in both A and B/)

  // A later capture adds units after these: it was made on them, and changes none.
  write(w.root, 'a.txt', 'A\n')
  const again = now(w).units
  assert.deepEqual(again.map((u) => [u.id, u.name, u.path]), [[1, b?.name, 'b.txt'], [2, c?.name, 'c.txt'], [3, again[2]?.name, 'a.txt']])
  const named = await run({ ...w, a: [b?.name ?? ''], b: [again[2]?.name ?? ''], recipe: file })
  assert.deepEqual([named.a, named.b, named.held], [[1], [3], 1])

  pin(w)
  write(w.root, 'b.txt', 'B again\n')
  now(w)
  await assert.rejects(run({ ...w, a: [b?.name ?? ''], b: [1], recipe: file }), new RegExp(`no unit named ${b?.name}`))
  await assert.rejects(run({ ...w, a: [1], b: [2], recipe: file }), /there is no unit #2: `now` lists 1/)
})

test('a side whose unit lies between two of the other side in one file is warned of, and still run', async () => {
  const w = world({ 'f.mjs': 'prep()\npay(1)\ndone()\n', 'g.mjs': '1\n\n2\n\n3\n\n4\n' })
  pin(w)
  // A wraps the lines in a function. B changes the one in the middle: alone, it runs as the file loads.
  write(w.root, 'f.mjs', 'function f() {\nprep()\npay(2)\ndone()\n}\n')
  write(w.root, 'g.mjs', '1a\n\n2a\n\n3a\n\n4a\n')
  const found = now(w).units
  assert.deepEqual(
    found.map((u) => [u.id, u.path, u.line]),
    [[1, 'f.mjs', 1], [2, 'f.mjs', 3], [3, 'f.mjs', 5], [4, 'g.mjs', 1], [5, 'g.mjs', 3], [6, 'g.mjs', 5], [7, 'g.mjs', 7]],
  )
  const wrapped = await run({ ...w, a: [1, 3], b: [2], recipe: recipe(PASS) })
  assert.deepEqual(inner(wrapped), [{ side: 'B', path: 'f.mjs' }])
  assert.deepEqual(
    wrapped.cells.map((c) => c.outcome),
    four('pass'),
  )
  const sides = (a: number[], b: number[]) => inner({ ...wrapped, a, b })
  assert.deepEqual(sides([2], [1, 3]), [{ side: 'A', path: 'f.mjs' }])
  assert.deepEqual(sides([4, 6], [5, 7]), [{ side: 'A', path: 'g.mjs' }, { side: 'B', path: 'g.mjs' }])
  // Side by side, or between units of two files, is not between.
  assert.deepEqual(sides([1], [2, 3]), [])
  assert.deepEqual(sides([3, 5], [4]), [])
})

test('what judged a run is on record: the recipe as read, and each pinned file as the cells have it', async () => {
  const sha = (body: string): string => crypto.createHash('sha256').update(body).digest('hex')
  const body = JSON.stringify({ check: ['node', 'checks/check.mjs'], pinned: ['checks', 'gone.mjs'] })
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'checks/check.mjs': PASS, 'checks/lib/x.mjs': 'x\n', 'tests/r.json': body })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  const newer = `${PASS}// changed before the finish\n`
  write(w.root, 'checks/check.mjs', newer)
  const id = (name: string): number => found.find((u) => u.path === name)?.id ?? 0
  const found = now(w).units
  // After the finish: the cells have the older recipe, and this one is what is read.
  const read = `${body}\n`
  write(w.root, 'tests/r.json', read)
  write(w.root, 'checks/check.mjs', 'never in a cell\n')
  const r = await run({ ...w, a: [id('a.txt')], b: [id('b.txt')], recipe: 'tests/r.json' })
  assert.deepEqual(r.judge, {
    recipe: { path: 'tests/r.json', sha256: sha(read) },
    pinned: [
      { path: 'checks/check.mjs', sha256: sha(newer) },
      { path: 'checks/lib/x.mjs', sha256: sha('x\n') },
      { path: 'gone.mjs', sha256: null },
      { path: 'tests/r.json', sha256: sha(body) },
    ],
  })
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.dir, 'run.json'), 'utf8')).judge, r.judge)
})

test('a side between two of the other is warned of whichever came first, by where the lines are and not by their numbers', async () => {
  const w = world({ 'f.mjs': 'prep()\npay(1)\ndone()\n' })
  pin(w)
  // The middle first. A wraps it afterwards, its two units numbered after B's.
  write(w.root, 'f.mjs', 'prep()\npay(2)\ndone()\n')
  now(w)
  write(w.root, 'f.mjs', 'function f() {\nprep()\npay(2)\ndone()\n}\n')
  now(w)
  const r = await run({ ...w, a: [2, 3], b: [1], recipe: recipe(PASS) })
  assert.deepEqual(inner(r), [{ side: 'B', path: 'f.mjs' }])
  assert.deepEqual(inner({ ...r, a: [1], b: [2] }), [])
})

test('a manifest that is as it was at the start again makes no cell "not available"', async () => {
  const w = world({ 'package.json': '{}\n', 'a.txt': 'a\n', 'b.txt': 'b\n' })
  pin(w)
  write(w.root, 'package.json', '{ "x": 1 }\n')
  now(w)
  write(w.root, 'package.json', '{}\n')
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  const found = now(w).units
  const id = (name: string): number => found.find((u) => u.path === name)?.id ?? 0
  assert.deepEqual(await outcomes(w, recipe(PASS), { a: [id('a.txt')], b: [id('b.txt')] }), four('pass'))
  // With only the change held, and not the change back, each cell has other packages.
  assert.deepEqual(await outcomes(w, recipe(PASS), { a: [id('a.txt')], b: [id('b.txt')], hold: [1] }), four('not available'))
})

test('a run kept by the first step, which knew no chain, is still shown', async () => {
  const w = two()
  const r = await run({ ...w, a: [1], b: [2], recipe: recipe(NEEDS_BOTH) })
  const { captures, s, off, top, requires, inferred, units, ...older } = r
  write(r.dir, 'run.json', JSON.stringify({ ...older, units: units.map(({ range, capture, requires, match, depends, inferred, place, ...u }) => u) }))
  const { record } = show(w)
  assert.deepEqual(record.cells, r.cells)
  assert.deepEqual([record.s, record.off, record.top, inner(record)], [[], [], null, []])
})

test('a node_modules above the cells is warned of by run and show and kept in run.json, since a cell can take a module from it', async () => {
  // A check that asks for a package the project never declared.
  const w = world({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'check.mjs': `import 'ghost'\n${PASS}` })
  pin(w)
  write(w.root, 'a.txt', 'A\n')
  write(w.root, 'b.txt', 'B\n')
  now(w)
  const over = tmp('compare-above')
  write(over, 'node_modules/ghost/package.json', '{ "name": "ghost", "type": "module", "exports": "./index.js" }\n')
  write(over, 'node_modules/ghost/index.js', 'export default 1\n')
  const data = path.join(over, 'inner', 'data')
  fs.mkdirSync(data, { recursive: true })
  // The same captures, in a data folder below it.
  fs.cpSync(path.join(w.data, 'compare'), path.join(data, 'compare'), { recursive: true })

  const file = recipe('', { check: ['node', 'check.mjs'] })
  const ran = async (folder: string): Promise<{ said: string[]; record: RunRecord }> => {
    const said: string[] = []
    for (const command of [['run', '--a', '1', '--b', '2', '--recipe', file], ['show']]) {
      let out = ''
      assert.equal(await main([...command, '--root', w.root], { cwd: w.root, env: { ...process.env, CENTIMANUS_DATA: folder }, out: (t) => void (out += t), err: (t) => void (out += t) }), 0, out)
      said.push(out)
    }
    return { said, record: show({ root: w.root, data: folder }).record }
  }
  const clean = await ran(w.data)
  const below = await ran(data)

  const modules = path.join(over, 'node_modules')
  // Whatever this machine has above its temporary folder is above both.
  assert.deepEqual(below.record.above, [modules, ...clean.record.above])
  assert.deepEqual(below.record.cells.map((c) => c.outcome), Array(4).fill('pass'))
  const line = `warning: ${modules} is above the cells, so a module no cell holds can be found there and nothing records it. Set CENTIMANUS_DATA to a folder with no node_modules above it to avoid this\n`
  for (const out of below.said) assert.ok(out.startsWith(line) && out.indexOf('cell     tree') > line.length, out)
  for (const out of clean.said) assert.equal(out.split('\n').filter((l) => l.startsWith('warning: ')).length, clean.record.above.length, out)
  if (!clean.record.above.length) assert.deepEqual(clean.record.cells.map((c) => c.outcome), Array(4).fill('crashed'), 'with none above, the package is not found')
  const kept = JSON.parse(fs.readFileSync(path.join(below.record.dir, 'run.json'), 'utf8')) as RunRecord
  assert.deepEqual(kept.above, below.record.above)
  assert.ok(!fs.readFileSync(path.join(storeDir(data), 'executions.jsonl'), 'utf8').includes('above'))
})
