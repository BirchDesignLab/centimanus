// What a run is bound to: the bytes that were approved, the newest approval, a capture that left out only
// what may be, and a clean place to work in.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { pathToFileURL } from 'node:url'
import { inside } from '../../compare/src/where.ts'
import { approve, asked, copy, drive, ends, git, held, kill, kindsOf, lineOf, linesOf, refused, storeOf, test, tmp, world, write } from './helpers.ts'

describe('what a run is bound to', { concurrency: 3 }, () => {
  test('the judge or the recipe other than it was approved: refused, and nothing of it runs', async () => {
    const w = world({ files: { 'check/pinned/more.txt': 'x' }, recipe: { pinned: ['check/judge.mjs', 'check/pinned'] } })
    await approve(w)
    const recipe = fs.readFileSync(path.join(w.root, 'check/recipe.json'), 'utf8')
    const judge = fs.readFileSync(path.join(w.root, 'check/judge.mjs'), 'utf8')
    for (const [file, body, was] of [
      ['check/judge.mjs', `${judge}\n`, judge],
      ['check/recipe.json', `${recipe}\n`, recipe],
      ['check/pinned/new.txt', 'a new file where all is pinned', null],
      // Not in the version at all: git leaves it out.
      ['.gitignore', 'check/\n', null],
    ] as const) {
      write(w.root, file, body)
      if (file === '.gitignore') git(w.root, 'rm', '-q', '-r', '--cached', 'check')
      const r = await ends(w, 2, 'run', 'judge')
      assert.deepEqual([r.status, r.refused], ['refused', 'approval-changed'], file)
      assert.match(r.why ?? '', file === '.gitignore' ? /approved, and not in the version/ : new RegExp(`^${file}`))
      if (was === null) fs.rmSync(path.join(w.root, file))
      else write(w.root, file, was)
    }
    // The same folder under a name in other letters is the same store, and was not approved by that name.
    if (process.platform === 'win32') {
      const other = path.join(path.dirname(w.root), path.basename(w.root).toUpperCase())
      fs.renameSync(w.root, other)
      w.root = other
      assert.match(await refused(w, 'approval-changed', 'run', 'judge'), /approve it again/)
    }
    assert.ok(!linesOf(w).some((l) => l.kind === 'stage-start'))
  })

  test('the judge in the cell other than it was approved just before its start: it is not started, and there is no verdict', async () => {
    const w = world()
    await approve(w)
    const one = drive(w, { hold: 'stage-start' }, ['run', 'judge', '--id', 'one'])
    await one.held
    const cells = path.join(storeOf(w), 'cells')
    fs.appendFileSync(path.join(cells, fs.readdirSync(cells)[0] as string, 'check/judge.mjs'), '\n')
    one.tell('go')
    const r = held(await one.done, 3)
    assert.deepEqual([r.status, r.outcome, r.evidence], ['complete', 'indeterminate', 'complete'])
    assert.match(r.why ?? '', /^check\/judge\.mjs was not as approved in the cell, so the check did not run/)
    assert.ok(!kindsOf(w, 'one').includes('stage-child'))
  })

  test('approved anew while it waits: refused before it starts. The same approved again: it goes on', async () => {
    const w = world()
    await approve(w)
    const one = drive(w, { hold: 'ready' }, ['run', 'judge', '--id', 'one'])
    await one.held
    await approve(w)
    assert.equal(linesOf(w).filter((l) => l.kind === 'registered').length, 1)
    one.tell('go')
    held(await one.done, 0)
    const two = drive(w, { hold: 'ready' }, ['run', 'judge', '--id', 'two'])
    await two.held
    await approve(w, 'judge', '--leave', 'some/link')
    two.tell('go')
    const r = held(await two.done, 2)
    assert.deepEqual([r.status, r.refused], ['refused', 'approval-changed'])
    assert.match(r.why ?? '', /revision 2/)
    assert.deepEqual(fs.readdirSync(path.join(storeOf(w), 'cells')), [])
    const old = await ends(w, 5, 'status', 'one')
    assert.deepEqual([old.freshness, old.changed], ['changed', null])
  })

  test('a thing that is left out has to be allowed by its path, and to be left out in both looks', async () => {
    const w = world()
    for (const at of ['inner', 'inner2']) {
      write(w.root, `${at}/x.txt`, 'x')
      git(path.join(w.root, at), 'init', '-q')
    }
    await approve(w)
    await approve(w, 'one', '--leave', 'inner')
    await approve(w, 'both', '--leave', 'inner', '--leave', 'inner2/')
    for (const [name, says, silent] of [['judge', /inner \(a repository of its own\), inner2 \(/, /nothing/], ['one', /inner2 \(a repository/, /inner \(/]] as const) {
      const r = await ends(w, 3, 'run', name)
      assert.deepEqual([r.status, r.refused], ['refused', 'capture-incomplete'])
      assert.match(r.why ?? '', says)
      assert.doesNotMatch(r.why ?? '', silent)
    }
    await ends(w, 0, 'run', 'both', '--id', 'kept')
    assert.deepEqual((linesOf(w).find((l) => l.kind === 'request') as { left: { path: string }[] }).left.map((l) => l.path), ['inner', 'inner2'])
    // A link that comes and goes between every two looks: the tree is the same each time.
    const [flips, target] = [path.join(tmp('check-look'), 'look.mjs'), tmp('check-target')]
    write(target, 'x.txt', 'x')
    fs.writeFileSync(flips, `import fs from 'node:fs'
const { entry } = await import(${JSON.stringify(pathToFileURL(path.join(copy(), 'check', 'src', 'look.ts')).href)})
const link = ${JSON.stringify(path.join(w.root, 'link'))}
await entry(() => (fs.lstatSync(link, { throwIfNoEntry: false }) ? fs.unlinkSync(link) : fs.symlinkSync(${JSON.stringify(target)}, link, 'junction')))
`)
    await approve(w, 'linked', '--leave', 'inner', '--leave', 'inner2', '--leave', 'link')
    const r = held(await drive(w, { look: flips }, ['run', 'linked']).done, 3)
    assert.equal(r.refused, 'capture-incomplete')
    assert.match(r.why ?? '', /files still changing/)
  })

  test('no clean place to make the version in: refused, and what is above is named', async () => {
    const w = world()
    await approve(w)
    // Clean as the version is made, and not just before the start. That another place is clean is no help.
    const late = drive(w, { hold: 'ready' }, ['run', 'judge', '--id', 'late'])
    await late.held
    write(w.data, 'package.json', '{}')
    late.tell('go')
    assert.deepEqual([held(await late.done, 2).refused, kindsOf(w, 'late')], ['unclean-work', ['admit', 'request', 'refused']])
    fs.mkdirSync(path.join(w.temp, 'node_modules'))
    const r = await ends(w, 2, 'run', 'judge')
    assert.deepEqual([r.status, r.refused], ['refused', 'unclean-work'])
    for (const what of [path.join(w.data, 'package.json'), path.join(w.temp, 'node_modules')]) assert.ok(r.why?.includes(fs.realpathSync.native(what)), r.why ?? '')
    fs.rmdirSync(path.join(w.temp, 'node_modules'))
    // In the temporary folder, and what is left there goes once it is known that nothing is at work in it.
    const dead = drive(w, { hold: 'stage-start' }, ['run', 'judge', '--id', 'dead'])
    await dead.held
    const { cell } = lineOf(w, 'dead', 'stage-start') as { cell: string }
    assert.ok(inside(fs.realpathSync.native(w.temp), cell))
    await kill(dead)
    held(await asked(w, ['resolve', 'dead', '--gone']), 0)
    await ends(w, 0, 'run', 'judge')
    assert.deepEqual(fs.readdirSync(path.dirname(cell)), [])
    assert.equal(fs.readdirSync(w.data).includes('centimanus-check-1'), false)
  })

  // Two edits that pass alone and fail together: the shape of the question compare was built for.
  test('two edits that pass alone and fail together: each version has its own answer', async () => {
    const judge = `import { limit } from '../limit.mjs'
  import { size } from '../size.mjs'
  const ok = size <= limit
  process.stdout.write(JSON.stringify({ verdict: ok ? 'pass' : 'fail', summary: size + ' of ' + limit }) + '\\n')
  process.exitCode = ok ? 0 : 1
  `
    const [limit, size] = [(n: number) => `export const limit = ${n}\n`, (n: number) => `export const size = ${n}\n`]
    const w = world({ files: { 'check/judge.mjs': judge, 'limit.mjs': limit(10), 'size.mjs': size(5) } })
    await approve(w)
    const told: string[] = []
    for (const [a, b, exit] of [[10, 5, 0], [6, 5, 0], [10, 9, 0], [6, 9, 1]] as const) {
      write(w.root, 'limit.mjs', limit(a))
      write(w.root, 'size.mjs', size(b))
      told.push((await ends(w, exit, 'run', 'judge')).summary ?? '')
    }
    assert.deepEqual(told, ['5 of 10', '5 of 6', '9 of 10', '9 of 6'])
  })
})
