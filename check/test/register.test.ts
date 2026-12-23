// What the command is run from, what it is asked, and what may be approved. Nearly all of these only
// read or refuse, so they are asked in this process, of the copy's own code.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe } from 'node:test'
import { picture } from '../../compare/test/helpers.ts'
import { approvalOf, digestOf } from '../src/journal.ts'
import type { Approval } from '../src/journal.ts'
import { approve, asked, cli, copy, copyOf, drive, ends, git, held, journalOf, linesOf, start, storeOf, test, tmp, world, write } from './helpers.ts'
import type { World } from './helpers.ts'

const REGISTER = ['register', 'judge', '--recipe', 'check/recipe.json']
async function no(w: World, code: string, args: string[], over: Parameters<typeof asked>[2] = {}): Promise<string> {
  const { code: exit, json } = await asked(w, args, over)
  assert.deepEqual([exit, json.refused, Object.keys(json)], [2, code, ['v', 'exit', 'refused', 'why']], `${args.join(' ')}: ${JSON.stringify(json)}`)
  return json.why as string
}

describe('what it is run from and asked', { concurrency: 2 }, () => {
  test('a preview writes nothing and makes no store; it is approved by its digest, and only as long as that is right', async () => {
    const w = world({ files: { '.gitignore': '*.log\n' }, recipe: { capture: { exclude: ['*.tmp'] }, check: ['node', '--disable-warning=ExperimentalWarning', './check/judge.mjs', 'x'], timeoutMs: undefined } })
    const [folder, data] = [picture(w.root), picture(w.data)]
    const { json } = await cli(w, ...REGISTER, '--leave', 'b\\c/', '--leave', 'a')
    const root = fs.realpathSync.native(w.root)
    const would = json.would as Record<string, unknown>
    assert.deepEqual(Object.keys(json), ['v', 'exit', 'approve', 'would'])
    assert.match(json.approve as string, /^[0-9a-f]{64}$/)
    assert.deepEqual(Object.keys(would), ['root', 'name', 'recipe', 'judge', 'policy', 'limits', 'argv', 'env'])
    assert.deepEqual([would.root, would.name, (would.recipe as { path: string }).path, (would.judge as { path: string }[]).map((f) => f.path)], [root, 'judge', 'check/recipe.json', ['check/judge.mjs']])
    assert.deepEqual([would.policy, would.limits, would.argv, would.env], [{ exclude: ['*.tmp'], leave: ['a', 'b/c'] }, { captureMs: 30_000, totalMs: 900_000, checkMs: 60_000 }, [process.execPath, '--disable-warning=ExperimentalWarning', './check/judge.mjs', 'x'], ['CHECK_GATE']])
    assert.deepEqual([picture(w.root), picture(w.data), fs.readdirSync(w.data)], [folder, data, []])

    const all = [...REGISTER, '--leave', 'b\\c/', '--leave', 'a', '--approve']
    await no(w, 'approval-changed', [...all, '0'.repeat(64)])
    await no(w, 'approval-changed', [...REGISTER, '--approve', json.approve as string])
    assert.deepEqual(fs.readdirSync(w.data), [])
    const done = await asked(w, [...all, json.approve as string])
    assert.deepEqual(done.json, { v: 1, exit: 0, registered: would, revision: 1 })
    // The same again changes nothing, in other letters too; another judge is another revision.
    assert.deepEqual((await asked(w, ['register', 'JUDGE', ...all.slice(2), json.approve as string])).json.revision, 1)
    assert.equal(linesOf(w).length, 1)
    fs.appendFileSync(path.join(w.root, 'check/judge.mjs'), '\n')
    await no(w, 'approval-changed', [...all, json.approve as string])
    const next = await asked(w, all.slice(0, -1))
    assert.equal((await asked(w, [...all, next.json.approve as string])).json.revision, 2)
    const seen = (await asked(w, ['status'])).json as { registrations: { name: string; revision: number }[]; unfinished: unknown[]; blocked: unknown[]; last: unknown[] }
    assert.deepEqual([seen.registrations.map((r) => [r.name, r.revision]), seen.unfinished, seen.blocked, seen.last], [[['judge', 2]], [], [], []])
    // Approved to run on another Node than this one.
    const other = { ...approvalOf(next.json.would as Approval), argv: ['/another/node', 'check/judge.mjs'] }
    fs.appendFileSync(journalOf(w), `${JSON.stringify({ v: 1, kind: 'registered', ...other, revision: 3, digest: digestOf(other), at: new Date().toISOString() })}\n`)
    assert.match(await no(w, 'approval-changed', ['run', 'judge']), /approved to run on \/another\/node/)
  })

  test('only one form of recipe can be registered: one Node judge that is pinned, with nothing made before it', async () => {
    const w = world({ files: { 'other.mjs': '', 'check/deep/a.txt': 'a' } })
    const outside = path.join(tmp('check-outside'), 'recipe.json')
    const base = { check: ['node', 'check/judge.mjs'], pinned: ['check/judge.mjs'] }
    for (const [over, says] of [
      [{ install: ['npm', 'ci'], manifests: ['package.json'], packages: ['node_modules'] }, /it has "install", and that is left out/],
      [{ build: ['node', 'b.mjs'] }, /it has "build"/],
      [{ artifacts: ['dist'] }, /it has "artifacts"/],
      [{ pinned: [] }, /pins no file/],
      [{ pinned: undefined }, /pins no file/],
      [{ pinned: ['check/none.mjs'] }, /check\/none\.mjs, which is not there/],
      [{ check: ['npm', 'test'] }, /starts "npm"/],
      [{ check: [process.execPath, 'check/judge.mjs'] }, /one Node judge/],
      [{ check: ['node', 'other.mjs'] }, /"other\.mjs" is not a pinned file/],
      [{ check: ['node', '--import', './other.mjs', 'check/judge.mjs'] }, /gives Node "--import"/],
      [{ check: ['node', '--disable-warning=X', '-e', '1'] }, /gives Node "-e"/],
      [{ check: ['node', '--', 'check/judge.mjs'] }, /gives Node "--"/],
      [{ check: ['node'] }, /names no script/],
      [{ timeoutMs: 60_001 }, /60000 at the most/],
      [{ timeoutMs: 0.5 }, /a whole number/],
      [{ env: ['Node_Options'] }, /changes what Node runs/],
      [{ nonsense: 1 }, /has no "nonsense"/],
    ] as const) {
      write(w.root, 'check/recipe.json', JSON.stringify({ ...base, ...over }))
      assert.match(await no(w, 'recipe-unsupported', REGISTER), says)
    }
    write(path.dirname(outside), 'recipe.json', JSON.stringify(base))
    assert.match(await no(w, 'recipe-unsupported', ['register', 'judge', '--recipe', outside]), /not inside/)
    await no(w, 'recipe-unsupported', ['register', 'judge', '--recipe', 'none.json'])
    assert.deepEqual(fs.readdirSync(w.data), [])
    // A folder that is pinned is every file in it.
    write(w.root, 'check/recipe.json', JSON.stringify({ ...base, pinned: ['check'] }))
    const { would } = (await asked(w, REGISTER)).json as { would: { judge: { path: string }[] } }
    assert.deepEqual(would.judge.map((f) => f.path), ['check/deep/a.txt', 'check/judge.mjs', 'check/recipe.json'])
  })

  test('what it is asked: the folder, the names, the words', async () => {
    const w = world()
    assert.match(await no(w, 'usage', []), /name a command/)
    for (const args of [['toString'], ['run'], ['run', 'a', 'b'], ['run', '.a'], ['run', 'a'.repeat(65)], ['run', 'a', '--id', 'a/b'], ['run', 'a', '--id'], ['run', 'a', '--force'], ['register', 'a'], ['resolve', 'a'], ['resolve', '--gone'], ['status', '--id', 'a'], [...REGISTER, '--leave', '../a'], [...REGISTER, '--leave', 'C:/a'].slice(0, process.platform === 'win32' ? 6 : 1)]) await no(w, 'usage', args)
    await no(w, 'not-a-worktree', ['status', '--root', 'check'])
    await no(w, 'not-a-worktree', ['status'], { cwd: w.data })
    await no(w, 'data-inside', ['status'], { env: { CENTIMANUS_DATA: path.join(w.root, 'data') } })
    await no(w, 'data-inside', ['status'], { env: { CENTIMANUS_DATA: path.join(w.root, '.git') } })
    await no(w, 'not-registered', ['run', 'judge'])
    await no(w, 'unknown-id', ['status', 'one'])
    await no(w, 'unknown-id', ['resolve', 'one', '--gone'])
    // From a folder below it is the same worktree.
    assert.deepEqual((await asked(w, ['status'], { cwd: path.join(w.root, 'check') })).json, { v: 1, exit: 0, registrations: [], unfinished: [], blocked: [], last: [] })
    assert.deepEqual(fs.readdirSync(w.data), [], 'no store was made')
  })

  test('what it is run from: a clean checkout of its own, apart from the folder, and no NODE_OPTIONS', async () => {
    const w = world()
    assert.match(await no(w, 'node-options', ['status'], { env: { NODE_OPTIONS: '--no-warnings' } }), /NODE_OPTIONS/)
    const other = copyOf()
    const from = async (code: string | null, ...args: string[]): Promise<Record<string, unknown>> => {
      const r = await start(w, args, { program: path.join(other, 'check', 'src', 'main.ts') }).done
      assert.deepEqual([r.code, r.json.refused], code === null ? [0, undefined] : [2, code], JSON.stringify(r.json))
      return r.json
    }
    // Before the words are read at all.
    write(other, 'new.txt', 'x')
    assert.match((await from('launcher-unclean', 'nonsense')).why as string, /new\.txt/)
    fs.rmSync(path.join(other, 'new.txt'))
    const file = path.join(other, 'check', 'src', 'kept.ts')
    const was = fs.readFileSync(file)
    fs.appendFileSync(file, '\n// more\n')
    await from('launcher-unclean', 'status')
    // A file git is told to take as unchanged.
    git(other, 'update-index', '--assume-unchanged', 'check/src/kept.ts')
    await from('launcher-unclean', 'status')
    git(other, 'update-index', '--no-assume-unchanged', 'check/src/kept.ts')
    fs.writeFileSync(file, was)
    await from(null, 'status')

    // It is looked at again before each look at the folder, which is a program started from it.
    await approve(w)
    const first = drive(w, { hold: 'admitted' }, ['run', 'judge', '--id', 'first'], { copy: other })
    await first.held
    fs.appendFileSync(file, '\n// more\n')
    first.tell('go')
    const r = held(await first.done, 2)
    assert.deepEqual([r.status, r.refused], ['refused', 'launcher-unclean'])
    fs.writeFileSync(file, was)
    const second = drive(w, { hold: 'stage-end' }, ['run', 'judge', '--id', 'second'], { copy: other })
    await second.held
    git(other, 'commit', '-q', '--allow-empty', '-m', 'moved on')
    second.tell('go')
    const moved = held(await second.done, 5)
    assert.deepEqual([moved.outcome, moved.freshness], ['pass', 'unknown'])
    assert.match(moved.why ?? '', /moved on/)

    assert.match((await from('launcher-unclean', 'status', '--root', other)).why as string, /not apart/)
    fs.renameSync(path.join(other, '.git'), path.join(other, 'git'))
    await from('launcher-unknown', 'status')

    // Whether its commit is merged, as the receipt has it.
    const merged = async (id: string): Promise<unknown> => (await ends(w, 0, 'run', 'judge', '--id', id)).launcher
    const commit = git(copy(), 'rev-parse', 'HEAD').trim()
    git(copy(), 'update-ref', 'refs/remotes/origin/main', commit)
    assert.deepEqual(await merged('in'), { commit, merged: true })
    git(copy(), 'update-ref', 'refs/remotes/origin/main', git(copy(), 'commit-tree', `${commit}^{tree}`, '-m', 'other').trim())
    assert.deepEqual(await merged('out'), { commit, merged: false })
    git(copy(), 'update-ref', '-d', 'refs/remotes/origin/main')
    assert.match((await cli(w, 'status', 'out')).err, /NOT MERGED/)
  })

  test("the project's own scripts are never run, by a check or by a status", async () => {
    const w = world({ files: { 'package.json': JSON.stringify({ scripts: { precheck: 'node -e "require(\'fs\').writeFileSync(\'ran\', \'\')"', check: 'node ran.mjs' } }) } })
    await approve(w)
    await ends(w, 0, 'run', 'judge', '--id', 'one')
    await ends(w, 0, 'status', 'one')
    assert.equal(fs.existsSync(path.join(w.root, 'ran')), false)
    assert.equal(git(w.root, 'status', '--porcelain'), '')
    assert.deepEqual(fs.readdirSync(path.join(storeOf(w), 'cells')), [])
    // And there is no script of ours that would start it.
    const { scripts } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    assert.deepEqual(Object.values(scripts).filter((s) => s.includes('check/src')), [])
  })
})
