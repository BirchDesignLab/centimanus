// A plan goes in from the page: the key, the file, the look and Keep. Where it says "the real conductor", that
// runs as the server runs it, on a records file and a repository of the test's own. No gh, no engine, no network.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { open } from '../../records/src/db.ts'
import { get, put } from '../../records/src/records.ts'
import type { Row } from '../../records/src/records.ts'
import { conductorChild } from '../src/child.ts'
import type { Ran } from '../src/child.ts'
import { createGo } from '../src/go.ts'
import { createPlanIn, fileProblem, MAX_PLAN_BYTES, planInput } from '../src/plan-in.ts'
import type { PlanKeepAnswer, PlanLook, PlanWhat } from '../src/types.ts'

const KEY = 'k'.repeat(32)
const HEADS = '| Step | Kind | Tasks | Needs | Cap | Branch | What | On | Brief |\n|---|---|---|---|---|---|---|---|---|'
const ROWS = ['| a | | 1 | | 12 | lane-a | | | |', '| b | session | | a | 3 | lane-b | | codex | b.md |', '| go | you | | b | | | look at it | | |']
const TASKS = '## Task 1: one\n\nWords of the task.\n'
const planText = (rows = ROWS): string => `# A made-up plan\n\n## Steps\n\n${HEADS}\n${rows.join('\n')}\n\n${TASKS}`
const ran = (over: Partial<Ran>): Ran => ({ started: true, code: 0, stdout: '', stderr: '', timedOut: false, ...over })

function world(t: TestContext, conduct?: (args: string[]) => Promise<Ran>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-plan-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const repo = path.join(root, 'harbor')
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'b.md'), 'Do the thing.\n')
  const file = path.join(repo, 'plan.md')
  fs.writeFileSync(file, planText())
  const db = path.join(root, 'records.db')
  const calls: string[][] = []
  const seen = { forgot: 0 }
  const real = conductorChild(root, 30_000)
  const run = conduct ?? real
  const planIn = createPlanIn({
    db,
    conduct: (args) => (calls.push(args), run(args)),
    key: async (key) => (key === KEY ? { ok: true } : { ok: false, error: 'that is not the key', key: true }),
    work: { forget: () => void seen.forgot++ },
  })
  const what: PlanWhat = { file, program: 'build', repo }
  const inDb = <T>(f: (d: ReturnType<typeof open>) => T): T => {
    const d = open(db)
    try {
      return f(d)
    } finally {
      d.close()
    }
  }
  const head = (kind: string): Row | undefined =>
    fs.existsSync(db)
      ? inDb((d) => {
          const got = get(d, { project: 'harbor', kind, name: 'build' })
          return got?.form === 'versioned' ? got.heads[0] : undefined
        })
      : undefined
  const look = async (more: Partial<PlanWhat> = {}): Promise<PlanLook> => {
    const got = await planIn.look({ key: KEY, ...what, ...more })
    assert.ok(got.ok && got.look, JSON.stringify(got))
    return got.look
  }
  return { root, repo, file, db, calls, seen, planIn, what, inDb, head, look }
}

test('the real conductor: a look keeps nothing, and Keep keeps what was looked at, as the page', async (t) => {
  const w = world(t)
  const { digest, repo, ...look } = await w.look()
  assert.equal(fs.realpathSync.native(repo), fs.realpathSync.native(w.repo))
  assert.deepEqual(look, {
    name: 'build', project: 'harbor', base: 'main', atOnce: 1, plan: 'plan.md', writes: { program: true, plan: true },
    steps: [
      { id: 'a', kind: 'wave', is: 'new', needs: [], branch: 'lane-a', on: null, cap: 12, then: null, what: null },
      { id: 'b', kind: 'session', is: 'new', needs: ['merged:a'], branch: 'lane-b', on: 'codex', cap: 3, then: null, what: null },
      { id: 'go', kind: 'you', is: 'new', needs: ['merged:b'], branch: null, on: null, cap: null, then: null, what: 'look at it' },
    ],
    changes: ['new: a (wave), b (session), go (you)'], notes: [],
  })
  assert.deepEqual([fs.existsSync(w.db), w.seen.forgot], [false, 0])

  assert.deepEqual(await w.planIn.keep({ key: KEY, ...w.what, digest }), { ok: true, project: 'harbor', name: 'build' })
  assert.equal(w.seen.forgot, 1, 'the next read of the builds is a new one')
  assert.equal(w.head('plan')?.body, planText())
  assert.equal((JSON.parse(w.head('program')?.body ?? '{}') as { steps: unknown[] }).steps.length, 3)

  // The same who as a done said on the page.
  const said: string[][] = []
  const never = (): never => assert.fail()
  const go = createGo({ data: w.root, db: w.db, engine: { ask: never, start: never }, conduct: async (args) => (said.push(args), ran({})), key: async () => ({ ok: true }), work: { anew: never, forget: () => {} }, runs: { waits: never, known: never, over: never, left: never, look: never } })
  await go.done({ key: KEY, project: 'harbor', program: 'build', step: 'go' })
  assert.equal(w.head('program')?.meta.who, said[0]?.[said[0].indexOf('--who') + 1])

  // One that is kept as it is has nothing to keep.
  assert.deepEqual((await w.look()).writes, { program: false, plan: false })
})

test('the real conductor: another version or other words since the look are refused by name, and nothing is written', async (t) => {
  const w = world(t)
  const first = await w.look()
  fs.writeFileSync(w.file, planText().replace('Words of', 'Other words of'))
  const not = async (digest: string, want: RegExp): Promise<void> => {
    const got = await w.planIn.keep({ key: KEY, ...w.what, digest })
    assert.ok(!got.ok)
    assert.deepEqual([got.kept, got.key], ['no', false])
    assert.match(got.error, want)
  }
  await not(first.digest, /nothing was written: the words of the plan changed/)
  assert.equal(w.head('program'), undefined)

  const second = await w.look()
  assert.ok((await w.planIn.keep({ key: KEY, ...w.what, digest: second.digest })).ok)
  fs.writeFileSync(w.file, planText(['| a | | 1 | | 20 | lane-a | | | |']))
  const third = await w.look()
  assert.deepEqual(third.steps.map((s) => s.is), ['changed', 'kept', 'kept'])
  // A terminal writes the program meanwhile.
  const was = w.head('program') as Row
  w.inDb((d) => put(d, { project: 'harbor', kind: 'program', name: 'build', body: `${was.body}\n`, over: [was.id], now: 1 }))
  const now = w.head('program')?.id
  await not(third.digest, /the program that is there changed/)
  assert.equal(w.head('program')?.id, now)
})

test('the real conductor: problems come with their lines and no digest, a plan with no table with a draft, and a file that is no plan shows nothing of itself', async (t) => {
  const w = world(t)
  const { repo: _, ...bare } = w.what
  fs.writeFileSync(w.file, planText(['| a | | 9 | | x | lane-a | | | |']))
  const got = await w.planIn.look({ key: KEY, ...bare })
  assert.ok(got.ok)
  assert.deepEqual([got.look, got.draft], [null, null])
  assert.match(got.problems.join('\n'), /a new program needs --repo.*\nline 7: the plan has no heading for task 9.*\nline 7: cap must be/)

  fs.writeFileSync(w.file, `# A plan\n\n${TASKS}`)
  const none = await w.planIn.look({ key: KEY, ...w.what })
  assert.ok(none.ok)
  assert.match(none.problems.join(), /no Steps section/)
  assert.match(none.draft?.text ?? '', /^## Steps\n\n\| Step \|.*\| build-1 \|\n$/s)
  assert.equal(fs.readFileSync(w.file, 'utf8'), `# A plan\n\n${TASKS}`, 'the plan is not written to')

  fs.writeFileSync(w.file, '# Diary\n\nMy secret is 1234.\n\n| secret | 1234 |\n')
  assert.doesNotMatch(JSON.stringify(await w.planIn.look({ key: KEY, ...w.what })), /secret|1234|Diary/)
  fs.writeFileSync(w.file, Buffer.from([0x73, 0x65, 0xff, 0x63]))
  const odd = await w.planIn.look({ key: KEY, ...w.what })
  assert.match(odd.ok ? odd.problems.join() : '', /is not UTF-8$/)
})

test('a wrong key is all that is said: no file is looked at and no conductor is started', async (t) => {
  const w = world(t)
  for (const file of [w.file, path.join(w.root, 'none.md')]) {
    assert.deepEqual(await w.planIn.look({ key: 'x', ...w.what, file }), { ok: false, error: 'that is not the key', key: true })
    assert.deepEqual(await w.planIn.keep({ key: 'x', ...w.what, file, digest: 'd' }), { ok: false, error: 'that is not the key', key: true, kept: 'no' })
  }
  assert.deepEqual([w.calls, w.seen.forgot], [[], 0], 'and what is held of the builds stays')
})

test('a file that is not a full path to a real .md file of at most 1 MB is refused before the conductor is started', async (t) => {
  const w = world(t)
  const make = (name: string, size = 5): string => {
    fs.writeFileSync(path.join(w.root, name), 'x'.repeat(size))
    return path.join(w.root, name)
  }
  fs.mkdirSync(path.join(w.root, 'folder.md'))
  const bad: [string, RegExp][] = [
    ['plan.md', /full path/], ['./plan.md', /full path/], ['--show', /full path/],
    [make('notes.txt'), /ends in \.md/], [w.root, /ends in \.md/],
    [path.join(w.root, 'none.md'), /not there/], [path.join(w.root, 'folder.md'), /no file/],
    [make('big.md', MAX_PLAN_BYTES + 1), /more than 1 MB/],
  ]
  if (process.platform === 'win32') {
    bad.push(['\\\\host\\share\\plan.md', /full path/], ['//host/share/plan.md', /full path/], ['\\\\?\\C:\\plan.md', /full path/], ['C:plan.md', /full path/], ['\\plan.md', /full path/], [`${make('other.txt')}:plan.md`, /full path/])
  }
  try {
    fs.symlinkSync(make('real.md'), path.join(w.root, 'link.md'), 'file')
    bad.push([path.join(w.root, 'link.md'), /a link/])
  } catch {
    t.diagnostic('a link to a file cannot be made here, so that one was not run')
  }
  // A junction in the file's place needs no right of its own.
  fs.symlinkSync(w.repo, path.join(w.root, 'junction.md'), 'junction')
  bad.push([path.join(w.root, 'junction.md'), /a link/])
  for (const [file, want] of bad) {
    for (const got of [await w.planIn.look({ key: KEY, ...w.what, file }), await w.planIn.keep({ key: KEY, ...w.what, file, digest: 'd' })]) {
      assert.ok(!got.ok, file)
      assert.match(got.error, want, file)
      assert.ok(!got.error.includes(file), 'and nothing of it is said')
    }
  }
  const from = await w.planIn.look({ key: KEY, ...w.what, repo: '.' })
  assert.match(from.ok ? '' : from.error, /repository is given by its full path/)
  assert.deepEqual(w.calls, [])
  assert.equal(fileProblem(make('most.md', MAX_PLAN_BYTES)), null)
  assert.equal(fileProblem(make('CAPS.MD')), null)
})

test('what a page may post: these fields and no other, each a word', () => {
  const body = { key: KEY, file: 'f', program: 'p' }
  assert.deepEqual(planInput.look({ ...body, repo: 'r', base: 'b', atOnce: '2' }), { input: { ...body, repo: 'r', base: 'b', atOnce: '2' } })
  assert.ok('input' in planInput.keep({ ...body, digest: 'd' }))
  for (const b of [null, [], {}, { ...body, file: '' }, { ...body, file: 7 }, { ...body, file: 'a\nb' }, { ...body, file: 'x'.repeat(1001) }, { ...body, program: '-p' }, { ...body, atOnce: 2 }, { ...body, who: 'me' }, { ...body, digest: 'd' }]) assert.ok('error' in planInput.look(b), JSON.stringify(b))
  assert.ok('error' in planInput.keep(body))
})

test('a value is never taken for an option, and only what was given is passed on', async (t) => {
  const w = world(t, async () => ran({ code: 2, stdout: JSON.stringify({ ok: false, problems: ['p'], draft: null }) }))
  await w.planIn.look({ key: KEY, ...w.what, base: '--draft', atOnce: '-1' })
  await w.planIn.keep({ key: KEY, file: w.file, program: 'build', digest: '--show' })
  const own = ['plan', 'build', w.file, `--db=${w.db}`, '--who=you, on the inbox page']
  assert.deepEqual(w.calls, [[...own, `--repo=${w.repo}`, '--base=--draft', '--at-once=-1', '--json', '--show'], [...own, '--json', '--expect=--show']])
  const real = world(t)
  const got = await real.planIn.look({ key: KEY, ...real.what, base: '--draft' })
  assert.match(got.ok ? got.problems.join() : '', /--base "--draft" is not a branch name/)
})

test('a conductor that dies, takes too long or says something else leaves it not known whether the plan was kept, with how to see', async (t) => {
  let said = ran({})
  const w = world(t, async () => said)
  const good = { ok: true, name: 'build', project: 'harbor', wrote: { program: 2, plan: null }, split: [] }
  // Each lacks something of a write's answer: the first is no more than a name, the second is a look's.
  const { wrote: _, ...unwritten } = good
  const short = [{ ok: true, name: 'build', project: 'harbor' }, { ...unwritten, writes: { program: true, plan: true }, digest: 'd' }, { ...good, wrote: {} }, { ...good, wrote: { program: 'yes', plan: null } }, { ...good, split: undefined }, { ...good, name: 'another' }].map((o) => ran({ stdout: JSON.stringify(o) }))
  said = ran({ stdout: JSON.stringify(good) })
  assert.deepEqual(await w.planIn.keep({ key: KEY, ...w.what, digest: 'd' }), { ok: true, project: 'harbor', name: 'build' })
  w.seen.forgot = 0
  const odd = [...short, ran({ code: null, timedOut: true }), ran({ code: 1, stderr: 'at secret.ts:1' }), ran({ stdout: 'written' }), ran({ stdout: '{"ok":true}' }), ran({ code: 1, stdout: '{"ok":true,"name":"build","project":"harbor"}' }), ran({ code: 2, stdout: '{"ok":false,"problems":[]}' })]
  for (said of odd) {
    const before = w.calls.length
    const got: PlanKeepAnswer = await w.planIn.keep({ key: KEY, ...w.what, digest: 'd' })
    assert.equal(w.calls.length, before + 1, 'asked once')
    assert.ok(!got.ok)
    assert.equal(got.kept, 'not known')
    assert.match(got.error, /To see whether it was kept, look at the plan again.*npm run conduct -- status build/)
    assert.doesNotMatch(got.error, /secret/)
    const look = await w.planIn.look({ key: KEY, ...w.what })
    assert.match(look.ok ? '' : look.error, /^the conductor (took too long|ended with)/)
  }
  assert.equal(w.seen.forgot, odd.length, 'and the builds are read again')
  said = ran({ started: false, code: null })
  const never = await w.planIn.keep({ key: KEY, ...w.what, digest: 'd' })
  assert.equal(!never.ok && never.kept, 'no')
})

test('one look and one Keep at a time, and one that throws lets the next one in', async (t) => {
  let end = (_: Ran): void => {}
  const w = world(t, () => new Promise((resolve) => void (end = resolve)))
  const first = w.planIn.look({ key: KEY, ...w.what })
  await new Promise((r) => setTimeout(r, 20))
  const second = await w.planIn.look({ key: KEY, ...w.what })
  assert.match(second.ok ? '' : second.error, /another one is on its way/)
  end(ran({ code: 1 }))
  await first
  const x = world(t, () => Promise.reject(new Error('x')))
  for (let i = 0; i < 2; i++) await assert.rejects(x.planIn.look({ key: KEY, ...x.what }), /^Error: x$/)
})
