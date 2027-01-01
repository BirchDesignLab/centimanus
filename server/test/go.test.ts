// Look, then go: what is refused, that nothing is started then, and what the engine is given. The engine is
// a stand-in process that writes down its arguments (stand-in-engine.mjs); the atlas and the key are made up.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { conductorChild, engineChild } from '../src/child.ts'
import type { Engine, Ran } from '../src/child.ts'
import { actInput, createGo, GO_KEPT_MS, lookInput, ON_MS, runWaits, startInput, TICKET_MS } from '../src/go.ts'
import type { GoLookAnswer, GoRun, GoStartAnswer, GoWhat, SessionState, WorkProgramAnswer } from '../src/types.ts'
import { known } from '../../conductor/src/known.ts'
import { decisionIn } from '../../engine/src/continue.ts'
import { liveness } from '../../engine/src/checkout.ts'
import type { ClearReport, Lock } from '../../engine/src/checkout.ts'
import { LOOK_GOOD_MS } from '../../engine/src/show.ts'
import { open } from '../../records/src/db.ts'
import { put } from '../../records/src/records.ts'
import { pair } from '../../wire/src/page.ts'
import { createWire } from '../src/wire.ts'
import { asking, NOW, run, step, viewWith } from './build-fixtures.ts'
import type { With } from './build-fixtures.ts'

const KEY = 'k'.repeat(32)
const DIGEST = `${'a'.repeat(64)}.${'b'.repeat(44)}`
const RUN = 'en_abcdefgh00000001'
const LOOK = { digest: DIGEST, title: 'Say hello', name: 'Say hello', repo: 'C:\\work\\example-b-a', branch: 'b-a', head: 'c'.repeat(40), cap: 3, follows: null, then: null, wait: false, seats: ['every label: codex'], problems: [], notes: [], notChecked: ['a ping'], room: [] }
const FOLDER = { folder: 'C:\\work\\example-b-a', made: true, branch: 'b-a', head: 'c'.repeat(40), from: 'origin/main' }
const PLAN = { folder: { stdout: FOLDER }, show: { stdout: LOOK }, start: { id: RUN }, stop: { stdout: 'taken\n' }, clear: { stdout: `${liveness({ owner: null } as ClearReport)}\nwhat it left\n` } }

const STEPS: With = { steps: [step('a', [], { on: 'codex', cap: 3, brief: 'C:/briefs/a.md' })] }
const WHAT = { step: { project: 'example', program: 'site', id: 'a' } }

function bench(t: TestContext, o: { plan?: object; build?: With; engine?: Engine; waitMs?: number; waits?: (what: GoRun) => string | null; over?: () => boolean; known?: () => boolean; left?: () => { left: string } | { why: string } } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-go-'))
  t.after(() => fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }))
  const plan = (p: object): void => fs.writeFileSync(path.join(data, 'plan.json'), JSON.stringify(p))
  plan(o.plan ?? PLAN)
  let at = NOW
  let build: With | WorkProgramAnswer = o.build ?? STEPS
  const seen = { keys: [] as string[], reads: 0, forgot: 0, looked: [] as string[], conducted: [] as string[][] }
  // Another one over the same data folder is what a server started anew has: nothing of the memory.
  const make = () => createGo({
    data,
    db: path.join(data, 'records.db'),
    engine: o.engine ?? engineChild(data, path.join(import.meta.dirname, 'stand-in-engine.mjs')),
    conduct: async (args): Promise<Ran> => (seen.conducted.push(args), { started: true, code: 0, stdout: 'done site/a: version 4\n', stderr: '', timedOut: false }),
    key: async (key) => (seen.keys.push(key), key === KEY ? { ok: true } : { ok: false, error: 'that is not the key', key: true }),
    work: {
      anew: async () => (seen.reads++, 'known' in build ? build : { known: true, at, view: viewWith(build), failed: null }),
      forget: () => void seen.forgot++,
    },
    runs: { waits: o.waits ?? (({ run }) => (run === RUN ? null : `no engine run ${run} is known here`)), known: o.known ?? ((run) => run === RUN), over: o.over ?? (() => false), left: async () => o.left?.() ?? { left: '' }, look: (run) => void seen.looked.push(run) },
    now: () => at,
    waitMs: o.waitMs ?? 20_000,
  })
  const go = make()
  const calls = (): string[][] => {
    const file = path.join(data, 'calls.jsonl')
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { args: string[] }).args) : []
  }
  const starts = (): string[][] => calls().filter((c) => c.includes('--expect'))
  const look = (what: GoWhat = WHAT, key = KEY): Promise<GoLookAnswer> => go.look({ key, what })
  const ticket = async (what: GoWhat = WHAT): Promise<string> => {
    const l = await look(what)
    assert.ok(l.ok && l.ticket, JSON.stringify(l))
    return l.ticket
  }
  return { data, go, make, plan, seen, calls, starts, look, ticket, start: (ticket: string, key = KEY): Promise<GoStartAnswer> => go.start({ key, ticket }), later: (ms: number) => void (at += ms), build: (b: With | WorkProgramAnswer) => void (build = b) }
}
type Bench = ReturnType<typeof bench>

// Until every start's engine has ended and the server has seen it: its `.on` is gone then.
async function settled(data: string): Promise<void> {
  const dir = path.join(data, 'go')
  for (const end = Date.now() + 20_000; fs.existsSync(dir) && fs.readdirSync(dir).some((n) => n.endsWith('.on')); ) {
    assert.ok(Date.now() < end, 'an engine did not end')
    await new Promise((r) => setTimeout(r, 25))
  }
}

const no = (a: { ok: boolean }, why: RegExp): void => {
  assert.equal(a.ok, false, JSON.stringify(a))
  assert.match((a as { ok: boolean; error: string }).error, why)
}

// ---------- the way through ----------

test('a look makes the folder and asks the engine, and the ticket starts that very launch, once', async (t) => {
  const b = bench(t)
  const l = await b.look()
  assert.ok(l.ok && l.ticket)
  const { digest: _d, name: _n, ...said } = LOOK
  assert.deepEqual(l.look, { ...said, folder: { made: true, from: 'origin/main' }, dest: { base: 'main', into: null, pull: null } }, 'the digest stays here')
  const own = ['brief', 'C:/briefs/a.md', '--on', 'codex', '--repo', 'C:/work/example-b-a', '--cap', '3']
  assert.deepEqual(b.calls(), [['folder', '--repo', 'C:/work/example', '--branch', 'b-a', '--base', 'main', '--at', 'C:/work/example-b-a'], [...own, '--show']])
  assert.equal(b.seen.reads, 1)

  const s = await b.start(l.ticket)
  assert.deepEqual(s, { ok: true, run: RUN })
  assert.deepEqual(b.starts().length, 1)
  const given = b.starts()[0] as string[]
  assert.deepEqual(given.slice(0, -1), [...own, '--expect', DIGEST, '--run-id-file'])
  assert.equal(path.dirname(given.at(-1) as string), path.join(b.data, 'go'))
  assert.ok(!JSON.stringify([b.calls(), fs.readdirSync(path.join(b.data, 'go'))]).includes(l.ticket), 'the ticket is in no argument and no name of a file')
  assert.deepEqual([b.seen.reads, b.seen.looked], [2, [RUN]], 'the atlas was asked once more, and the run is looked for at once')
  assert.ok(b.seen.forgot > 0)

  assert.deepEqual(await b.start(l.ticket), { ok: true, run: RUN })
  assert.equal(b.starts().length, 1, 'used twice, it starts nothing')
})

test('every value reaches the engine as it is: no shell, and nothing taken for an option of ours', async (t) => {
  const nasty = 'C:/a b/$(x) `y` "it\'s" %PATH%;&|.md'
  const b = bench(t, { build: { steps: [step('a', [], { on: 'claude', cap: 1, brief: nasty, name: '--then', model: '--show' })] } })
  await b.ticket()
  assert.deepEqual(b.calls()[1], ['brief', nasty, '--on', 'claude', '--repo', 'C:/work/example-b-a', '--cap', '1', '--model', '--show', '--name', '--then', '--show'])

  const answer = 'Use "no";\n$(rm -rf /) `x` %PATH% --cap 99 \\'
  await b.ticket({ run: RUN, answer, cap: 2 })
  assert.deepEqual(b.calls()[2], ['continue', RUN, '--answer', answer, '--cap', '2', '--show'], 'and an answer makes no folder')
  await b.ticket({ run: RUN, answer: '--cap' })
  assert.deepEqual(b.calls()[3], ['continue', RUN, '--answer', '--cap', '--show'])
})

test('a wave is started under the name the look gave it', async (t) => {
  const b = bench(t, { plan: { ...PLAN, show: { stdout: { ...LOOK, name: 'w-1200' } } }, build: { steps: [{ id: 'a', kind: 'wave', tasks: '1,2', branch: 'b-a', cap: 9 }] } })
  // The fixture's program has no plan, so the step leaves that out: it is not to be started from here.
  no(await b.look(), /--plan/)
  assert.deepEqual(b.calls(), [])
  const view = viewWith({ steps: [{ id: 'a', kind: 'wave', tasks: '1,2', branch: 'b-a', cap: 9 }] })
  const d = view.steps[0]?.dispatch
  assert.ok(d?.answer === 'clear')
  d.launch = { ...d.launch, args: ['wave', '--plan', 'p.md', '--task', '1,2', '--repo', 'r', '--cap', '9'], missing: [] }
  b.build({ known: true, at: NOW, view, failed: null })
  await b.start(await b.ticket())
  assert.deepEqual(b.starts()[0]?.slice(0, 13), ['wave', '--plan', 'p.md', '--task', '1,2', '--repo', 'r', '--cap', '9', '--name', 'w-1200', '--expect', DIGEST])
})

test('what the step leaves out is taken from the page, and only that', async (t) => {
  const bare = { steps: [step('a', [], { brief: 'a.md' })] }
  const b = bench(t, { build: bare })
  no(await b.look(), /vendor/)
  no(await b.look({ ...WHAT, on: 'codex' }), /cap/)
  no(await b.look({ ...WHAT, cap: 2 }), /vendor/)
  assert.deepEqual(b.calls(), [])
  await b.ticket({ ...WHAT, on: 'codex', cap: 2, push: true })
  assert.deepEqual(b.calls()[1], ['brief', 'a.md', '--repo', 'C:/work/example-b-a', '--on', 'codex', '--cap', '2', '--then', 'pr', '--show'])

  const had = b.calls().length
  b.build(STEPS)
  no(await b.look({ ...WHAT, on: 'claude' }), /names its own/)
  no(await b.look({ ...WHAT, cap: 99 }), /names its own/)
  b.build({ steps: [step('a', [], { on: 'codex', cap: 3, brief: 'a.md', then: 'push' })] })
  no(await b.look({ ...WHAT, push: true }), /names its own/)
  b.build({ steps: [step('a', [], { on: 'codex', cap: 3 })] })
  no(await b.look(), /brief file/)
  assert.equal(b.calls().length, had, 'nothing was run for any of them')
})

// ---------- who may ----------

test('a wrong key: nothing is run, the atlas is not asked, and nothing is said of the program', async (t) => {
  const b = bench(t)
  const ticket = await b.ticket()
  const [calls, reads] = [b.calls().length, b.seen.reads]
  const wrong = 'w'.repeat(32)
  const said = [await b.look(WHAT, wrong), await b.start(ticket, wrong), await b.go.stop({ key: wrong, run: RUN }), await b.go.clear({ key: wrong, run: RUN, release: false }), await b.go.done({ key: wrong, project: 'example', program: 'site', step: 'a' }), await b.go.rule({ key: wrong, project: 'example', program: 'site', ruling: 'x', text: 'y' })]
  for (const a of said) assert.deepEqual({ ...a, began: undefined }, { ok: false, error: 'that is not the key', key: true, began: undefined })
  assert.deepEqual([b.calls().length, b.seen.reads, b.seen.conducted], [calls, reads, []])
  assert.ok((await b.start(ticket)).ok, 'and the ticket is still good for who has the key')
})

test('the key is in no argument, no file and no answer', async (t) => {
  const b = bench(t)
  const said = [await b.look(), await b.go.stop({ key: KEY, run: RUN })]
  await b.start(await b.ticket())
  await settled(b.data)
  const files = fs.readdirSync(b.data, { recursive: true, encoding: 'utf8' }).filter((f) => fs.statSync(path.join(b.data, f)).isFile())
  assert.ok(files.length > 4)
  for (const f of files) assert.ok(!fs.readFileSync(path.join(b.data, f), 'utf8').includes(KEY), f)
  assert.ok(!JSON.stringify(said).includes(KEY))
})

test('through the real wire: with no browser paired every act says how to pair and does nothing else, and with a key of its own it goes through', async (t) => {
  const b = bench(t)
  const wire = createWire({ data: b.data, db: path.join(b.data, 'records.db') })
  let reads = 0
  const conducted: string[][] = []
  const go = createGo({
    data: b.data, db: 'none', engine: engineChild(b.data, path.join(import.meta.dirname, 'stand-in-engine.mjs')), key: wire.key,
    conduct: async (args) => (conducted.push(args), { started: true, code: 0, stdout: 'ok', stderr: '', timedOut: false }),
    work: { anew: async () => (reads++, { known: true, at: NOW, view: viewWith(STEPS), failed: null }), forget: () => {} },
    runs: { waits: () => null, known: () => true, over: () => false, left: async () => ({ left: '' }), look: () => {} },
  })
  const at = { project: 'example', program: 'site' }
  const all = async (key: string): Promise<{ ok: boolean }[]> => [await go.look({ key, what: WHAT }), await go.start({ key, ticket: 'x' }), await go.stop({ key, run: RUN }), await go.clear({ key, run: RUN, release: false }), await go.done({ key, ...at, step: 'a' }), await go.rule({ key, ...at, ruling: 'r', text: 't' })]
  for (const a of await all(KEY)) no(a, /no browser is paired with this machine: run npm run wire -- pair/)
  assert.equal(fs.existsSync(path.join(b.data, 'go')), false)

  const key = pair(b.data, NOW)
  for (const a of await all(KEY)) no(a, /not the key/)
  assert.deepEqual([reads, b.calls(), conducted], [0, [], []])
  const l = await go.look({ key, what: WHAT })
  assert.ok(l.ok && l.ticket, JSON.stringify(l))
  assert.deepEqual(await go.start({ key, ticket: l.ticket }), { ok: true, run: RUN })
})

// ---------- a look that is refused ----------

test('a step that is not clear, not there or not known is refused with why, and nothing is run', async (t) => {
  const b = bench(t)
  b.build({ ...STEPS, held: { a: 'lane two' } })
  no(await b.look(), /lane two says they hold it/)
  b.build({ ...STEPS, prs: 'no network' })
  no(await b.look(), /no network/)
  no(await b.look({ step: { ...WHAT.step, id: 'zz' } }), /no step zz/)
  b.build({ known: false, at: 1, reason: 'no program site' })
  no(await b.look(), /no program site/)
  b.build({ known: true, at: 1, view: viewWith(STEPS), failed: { at: 2, reason: 'gh is away' } })
  no(await b.look(), /gh is away/)
  assert.deepEqual(b.calls(), [])
})

test('a folder that cannot be made ends the look with the engine\'s words, and so does a look that cannot be made out', async (t) => {
  const b = bench(t, { plan: { ...PLAN, folder: { code: 2, stderr: 'branch b-a is checked out in C:/elsewhere\n' } } })
  no(await b.look(), /^branch b-a is checked out in C:\/elsewhere$/)
  assert.equal(b.calls().length, 1)
  b.plan({ ...PLAN, show: { code: 2, stderr: 'the kit is not installed: name it with CENTIMANUS_KIT\n' } })
  no(await b.look(), /name it with CENTIMANUS_KIT/)
  for (const stdout of ['nonsense', 'null', { ...LOOK, digest: '' }, { ...LOOK, cap: '3' }, { ...LOOK, problems: 'none' }, { ...LOOK, seats: [7] }, { ...LOOK, room: undefined }, { ...LOOK, room: [{ vendor: 'codex', ok: 'yes', why: null, until: null }] }, { ...LOOK, room: [{ vendor: 'codex', ok: false, why: null }] }]) {
    b.plan({ ...PLAN, show: { stdout } })
    no(await b.look(), /could not be read/)
  }
  b.plan({ ...PLAN, folder: { stdout: 'nonsense' } })
  no(await b.look(), /could not be read/)
})

test('what was brought into the folder is said before the engine\'s own notes: every file by name, links apart with their number, and every note', async (t) => {
  const looked = async (brought: unknown): Promise<string[]> => {
    b.plan({ ...PLAN, folder: { stdout: { ...FOLDER, brought } }, show: { stdout: { ...LOOK, notes: ['own'] } } })
    const l = await b.look()
    assert.ok(l.ok && l.ticket)
    return l.look.notes
  }
  const b = bench(t)
  const none = { copied: [], linked: [], left: [], leftLinks: [], notes: [] }
  assert.deepEqual(await looked(undefined), ['own'], 'an engine from before')
  assert.deepEqual(await looked(none), ['own'])
  assert.deepEqual(await looked({ ...none, copied: ['.env'] }), ['copied into the folder: 1 file: .env', 'own'])
  const links = ['node_modules', 'a/node_modules', 'b/node_modules', 'c/node_modules', 'd/node_modules', 'e/node_modules']
  assert.deepEqual(await looked({ copied: ['.cache/ (60 files)', '.env', 'b', 'c', 'd', 'e', 'config/prod.key'], linked: ['node_modules', '.cache'], left: ['.env', 'prod.pem'], leftLinks: links, notes: ['one\u202e\nline', 'two'] }), [
    'copied into the folder: 66 files: .cache/ (60 files), .env, b, c, d, e, config/prod.key',
    'linked into the folder: node_modules, .cache',
    'named to go along and in the folder already: 2 files: .env, prod.pem',
    `named to be linked and in the folder already: 6: ${links.join(', ')}`,
    'one line',
    'two',
    'own',
  ])
  // Long names, many of them: none is cut off, at either end.
  const many = Array.from({ length: 200 }, (_, i) => `secrets/a-rather-long-name-${i}.key`)
  assert.equal((await looked({ ...none, copied: many }))[0], `copied into the folder: 200 files: ${many.join(', ')}`)
  assert.match((await looked({ ...none, leftLinks: Array(50).fill('x') }))[0] as string, /^named to be linked and in the folder already: 50 or more: x, /)
  for (const bad of [null, [], { copied: ['a'] }, { ...none, copied: [7] }]) assert.deepEqual(await looked(bad), ['what was brought into the folder could not be read', 'own'])
})

test('a look with a problem says it and gives no ticket', async (t) => {
  const b = bench(t, { plan: { ...PLAN, show: { stdout: { ...LOOK, problems: ['the tree is not clean'] } } } })
  const l = await b.look()
  assert.ok(l.ok)
  assert.deepEqual([l.ticket, l.look.problems], [null, ['the tree is not clean']])
})

test('an answer goes only to a run that is known here and waits for one', async (t) => {
  const b = bench(t, { waits: ({ run }) => (run === RUN ? 'it is still going' : 'no such run') })
  no(await b.look({ run: RUN, answer: 'yes' }), /still going/)
  no(await b.look({ run: 'en_other00000', answer: 'yes' }), /no such run/)
  assert.deepEqual([b.calls(), b.seen.reads], [[], 0])
})

const DECISIONS = [{ item: 'spec:S1', decision: 'fix' as const, reason: 'Do "it";\n$(x) = y' }, { item: 'IC1', decision: 'stands' as const, reason: 'as it is' }]
const asWas = (run: string): GoRun => ({ run })
const withText = (run: string): GoRun => ({ run, answer: 'x' })
const withDecisions = (run: string): GoRun => ({ run, decisions: DECISIONS })

test('which runs are gone on from, and in which way: the one the run ended for, and no other', () => {
  const run = (id: string, engine: object | null, over: object = {}): SessionState => ({ id, cwd: 'C:/w/a', firstEventAt: 1, ended: true, engine: engine && { script: 'sdd-task.js', how: 'returned', next: 'answer', stopPoint: 'implementer', what: 'stopped', sessions: [], ...engine }, ...over }) as unknown as SessionState
  const waits = (what: GoRun, ...states: SessionState[]): string | null => runWaits(states, what)
  const ways = { bare: asWas('a'), text: withText('a'), decisions: withDecisions('a') }
  const table: [object, keyof typeof ways | null][] = [
    [{}, 'text'],
    [{ stopPoint: 'precondition:verifyHead' }, 'text'],
    [{ stopPoint: 'ruler-concerns' }, 'decisions'],
    [{ stopPoint: 'ruler-review' }, 'decisions'],
    [{ stopPoint: 'fixer-r1' }, null],
    [{ stopPoint: 'fixer-r2' }, null],
    [{ stopPoint: null }, null],
    [{ script: 'branch-review.js', stopPoint: 'fixer' }, null],
    [{ next: 'new-wave' }, 'bare'],
    [{ script: 'branch-review.js', next: 'fresh-review' }, 'bare'],
    [{ how: 'threw', next: null }, 'bare'],
    [{ how: 'interrupted', next: null }, 'bare'],
    [{ how: 'precondition', next: null }, null],
    ...['nothing', 'rule', 'adjudicate', null].map((next): [object, null] => [{ next }, null]),
  ]
  for (const [engine, way] of table)
    for (const [name, what] of Object.entries(ways)) assert.equal(waits(what, run('a', engine)) === null, name === way, `${JSON.stringify(engine)} ${name}`)

  assert.match(waits(asWas('a'), run('a', { how: 'capped', next: null })) ?? '', /used its whole cap: say how many/)
  assert.equal(waits({ run: 'a', cap: 3 }, run('a', { how: 'capped', next: null })), null)
  assert.match(waits({ run: 'a', answer: 'x', cap: 3 }, run('a', { how: 'capped', next: null })) ?? '', /no other way/)

  assert.match(waits(withText('b'), run('a', {})) ?? '', /no engine run b/)
  assert.match(waits(withText('a'), run('a', null)) ?? '', /no engine run a/)
  assert.match(waits(withText('a'), run('a', { how: null, next: null }, { ended: false })) ?? '', /not ended/)
  // A launch that was refused never ran: it goes on from nobody, and a real one before it still does.
  const later = run('b', {}, { firstEventAt: 2, cwd: 'C:\\w\\a' })
  const refused = run('r', { how: 'precondition', next: null }, { firstEventAt: 3 })
  for (const [engine, what] of [[{}, ways.text], [{ next: 'new-wave' }, ways.bare], [{ stopPoint: 'ruler-review' }, ways.decisions]] as [object, GoRun][]) {
    assert.match(waits(what, run('a', engine), later) ?? '', /later run/)
    assert.equal(waits(what, run('a', engine), refused), null)
    assert.match(waits(what, run('a', engine), later, refused) ?? '', /later run/)
  }
})

test('a run is gone on from as it is, or with each decision: no shell, and the engine reads what was typed', async (t) => {
  const b = bench(t)
  await b.ticket({ run: RUN })
  await b.ticket({ run: RUN, cap: 4 })
  const ticket = await b.ticket({ run: RUN, decisions: DECISIONS, cap: 2 })
  const said = DECISIONS.flatMap((d) => ['--decide', `${d.item}=${d.decision}:${d.reason}`])
  assert.deepEqual(b.calls(), [['continue', RUN, '--show'], ['continue', RUN, '--cap', '4', '--show'], ['continue', RUN, ...said, '--cap', '2', '--show']])
  assert.deepEqual(said.filter((x) => x !== '--decide').map(decisionIn), DECISIONS)
  assert.ok((await b.start(ticket)).ok)
  assert.deepEqual(b.starts()[0]?.slice(0, 8), ['continue', RUN, ...said, '--cap', '2'])
})

test('each step says the start it would have, and nothing is started from that: only from a clear `dispatch`', async (t) => {
  const b = bench(t)
  const ticket = await b.ticket()
  const had = b.calls().length
  const two = [step('a', [], { on: 'codex', cap: 3, brief: 'C:/briefs/a.md' }), step('b', ['merged:a'], { on: 'codex', cap: 3, brief: 'C:/briefs/b.md' })]
  const cases: [string, With][] = [
    ['a', { ...STEPS, held: { a: 'lane two' } }],
    ['a', { ...STEPS, runs: { a: [run(RUN)] } }],
    ['b', { steps: two }],
  ]
  for (const [id, now] of cases) {
    const s = viewWith(now).steps.find((x) => x.step === id)
    assert.deepEqual([s?.dispatch.answer, s?.launch?.missing], ['withheld', []], 'withheld, with a launch that leaves out nothing')
    b.build(now)
    no(await b.look({ step: { ...WHAT.step, id } }), /not clear to start/)
    assert.equal(b.calls().length, had)
  }
  b.build({ ...STEPS, held: { a: 'lane two' } })
  no(await b.start(ticket), /not clear to start/)
  assert.equal(b.calls().length, had)
})

// ---------- the way in for a start without a click (ahead.ts) ----------

test('what is asked beside the look and the go can only refuse them, on the very answer they go by, and before anything is run', async (t) => {
  const b = bench(t)
  const { way } = b.go
  const asked: WorkProgramAnswer[] = []
  no(await way.lookAt(WHAT, { ask: (a) => (asked.push(a), 'not now') }), /^not now$/)
  assert.deepEqual([asked.length, b.seen.reads, b.calls()], [1, 1, []])
  const l = await way.lookAt(WHAT, { ask: () => null })
  assert.ok(l.ok && l.ticket)
  let told = 0
  no(await way.startOf(l.ticket, { ask: () => 'not now', out: () => void told++ }), /^not now$/)
  assert.deepEqual([b.starts().length, told], [0, 0])
  no(await way.startOf(l.ticket), /no longer/)
  // A yes of it takes nothing away from what is asked anyway.
  b.build({ ...STEPS, held: { a: 'lane two' } })
  no(await way.lookAt(WHAT, { ask: () => null }), /lane two says they hold it/)
  b.build(STEPS)
  const again = await way.lookAt(WHAT)
  assert.ok(again.ok && again.ticket)
  const out: number[] = []
  assert.deepEqual(await way.startOf(again.ticket, { out: (s) => void out.push(s.pid) }), { ok: true, run: RUN })
  assert.equal(out.length, 1)
})

test('it waits for a look and a go of a person\'s, and they are told to wait for it', async (t) => {
  const b = bench(t)
  const { way } = b.go
  const said: string[] = []
  const person = b.look()
  await new Promise((r) => setTimeout(r, 0))
  let done = (): void => {}
  const first = way.turn(async () => {
    said.push('the first')
    await new Promise<void>((r) => (done = r))
  })
  const second = way.turn(async () => void said.push('the second'))
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(said, [], 'the look of a person is on its way')
  const l = await person
  assert.ok(l.ok && l.ticket)
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(said, ['the first'])
  no(await b.look(), /another one is on its way/)
  no(await b.start(l.ticket), /another one is on its way/)
  assert.ok((await b.go.stop({ key: KEY, run: RUN })).ok, 'a stop waits for nothing')
  done()
  await Promise.all([first, second])
  assert.deepEqual(said, ['the first', 'the second'])
  assert.ok((await b.start(l.ticket)).ok, 'and their ticket is still good')
})

// ---------- every way through, held to the same ----------

const dead: With = { ...STEPS, runs: { a: [run(RUN, { ownerAlive: known(false) })] } }
const AFTER = { ...WHAT, after: RUN }
const WAYS: [string, GoWhat, With][] = [
  ['as it is', { run: RUN }, STEPS],
  ['as it is, with a cap', { run: RUN, cap: 2 }, STEPS],
  ['decisions', { run: RUN, decisions: DECISIONS }, STEPS],
  ['a step again', AFTER, dead],
]
for (const [name, what, build] of WAYS)
  test(`${name}: a wrong key, a used ticket, a changed run and a second click start nothing`, async (t) => {
    let waits: string | null = null
    let left = 'one'
    const b = bench(t, { build, waits: () => waits, left: () => ({ left }) })
    no(await b.look(what, 'w'.repeat(32)), /not the key/)
    assert.deepEqual([b.calls(), b.seen.reads], [[], 0])

    const ticket = await b.ticket(what)
    no(await b.start(ticket, 'w'.repeat(32)), /not the key/)
    assert.equal(b.starts().length, 0)
    // Two clicks at one moment, and one after.
    const both = await Promise.all([b.start(ticket), b.start(ticket)])
    assert.equal(both.filter((a) => a.ok).length >= 1, true)
    assert.deepEqual(await b.start(ticket), { ok: true, run: RUN })
    assert.equal(b.starts().length, 1)
    await settled(b.data)

    const old = await b.ticket(what)
    b.later(TICKET_MS)
    no(await b.start(old), /no longer/)
    if ('run' in what) {
      const read = await b.ticket(what)
      left = 'two'
      no(await b.start(read), /what the run left was changed/)
    }
    const other = await b.ticket(what)
    waits = 'a later run has gone on'
    b.build({ ...STEPS, runs: { a: [run('en_newer0000001', { ownerAlive: known(false) }), run(RUN, { ownerAlive: known(false) })] } })
    no(await b.start(other), 'run' in what ? /later run/ : /en_newer0000001/)
    assert.equal(b.starts().length, 1)
  })

test('what a run left that cannot be read, or does not go with what is asked, ends the look before the engine is asked', async (t) => {
  const b = bench(t, { left: () => ({ why: 'it cannot be read' }) })
  no(await b.look({ run: RUN, decisions: DECISIONS }), /cannot be read/)
  assert.deepEqual(b.calls(), [])
})

test('a reason goes to the engine and nowhere else: no answer, no error, no name of a file', async (t) => {
  const b = bench(t)
  const mark = 'zebra "quoted";\nline = two'
  const what: GoWhat = { run: RUN, decisions: [{ item: 'S1', decision: 'fix', reason: mark }] }
  const said: unknown[] = [await b.look(what)]
  const ticket = await b.ticket(what)
  b.plan({ ...PLAN, start: { code: 7 } })
  said.push(await b.start(ticket))
  await settled(b.data)
  said.push(fs.readdirSync(b.data, { recursive: true }))
  assert.equal(JSON.stringify(said).includes('zebra'), false)
  assert.equal(b.starts()[0]?.[3], `S1=fix:${mark}`)
})

// ---------- a step whose run died ----------

test('a step whose newest run died is started again with its own launch, and the look names that run', async (t) => {
  const b = bench(t, { build: dead })
  no(await b.look(), /not clear to start/)
  const l = await b.look(AFTER)
  assert.ok(l.ok && l.ticket)
  assert.deepEqual(l.look.notes, [`run ${RUN} died: this starts its step again from the beginning. A command it started may still work in the folder, and what it writes there would be committed as the new run's: look for it first`, ...LOOK.notes])
  assert.deepEqual(b.calls()[1], ['brief', 'C:/briefs/a.md', '--on', 'codex', '--repo', 'C:/work/example-b-a', '--cap', '3', '--show'])
  assert.deepEqual(await b.start(l.ticket), { ok: true, run: RUN })
})

test('not for another run, one that lives or ended, a step that is clear, or one somebody took', async (t) => {
  const b = bench(t, { build: dead })
  no(await b.look({ ...WHAT, after: 'en_other00000001' }), /not one to start again after run en_other00000001/)
  const ticket = await b.ticket(AFTER)
  const had = b.calls().length
  for (const now of [STEPS, { ...STEPS, runs: { a: [run(RUN)] } }, { ...STEPS, runs: { a: [asking(RUN, 'which?')] } }, { ...dead, held: { a: 'lane two' } }]) {
    b.build(now)
    no(await b.look(AFTER), /not one to start again/)
  }
  no(await b.start(ticket), /not one to start again/)
  assert.deepEqual([b.calls().length, b.starts().length], [had, 0])
})

test('what a dead run left is shown whole, and its folder is given back only after that, once for each showing', async (t) => {
  const long = `${liveness({ owner: null } as ClearReport)}\n${'a line of it\n'.repeat(400)}the end`
  const b = bench(t, { plan: { ...PLAN, clear: { stdout: long } } })
  const clear = (release: boolean) => b.go.clear({ key: KEY, run: RUN, release })
  no(await clear(true), /see what it left first/)
  assert.deepEqual(b.calls(), [])
  assert.deepEqual(await clear(false), { ok: true, line: long })
  assert.ok((await clear(true)).ok)
  no(await clear(true), /see what it left first/)
  assert.deepEqual(b.calls(), [['clear', RUN], ['clear', RUN, '--release']])
  await clear(false)
  b.later(TICKET_MS)
  no(await clear(true), /see what it left first/)
  no(await b.go.clear({ key: KEY, run: 'en_other00000001', release: false }), /no engine run/)
  // The owner lives: the engine refuses, and its words are the answer. That is no showing.
  b.plan({ ...PLAN, clear: { code: 1, stderr: 'its owner is running\n' } })
  no(await clear(false), /^its owner is running$/)
  no(await clear(true), /see what it left first/)
  assert.equal(b.calls().length, 4)
  // Nor is it one when a process holds the folder, in each of the ways the engine says that (checkout.ts).
  const lock: Lock = { runId: RUN, repo: 'r', runDir: 'd', pid: 7, startedAt: 's', touchedAt: 't' }
  for (const owner of [lock, { ...lock, runId: 'en_other00000001' }, 'silent', 'damaged'] as const) {
    const says = liveness({ runId: RUN, owner } as ClearReport)
    b.plan({ ...PLAN, clear: { stdout: `run ${RUN} holds r\n${says}\n- a call: started as process 7\n` } })
    const seen = await clear(false)
    no(seen, /may be at work/)
    assert.ok(!seen.ok && seen.error.includes(says) && seen.error.includes('process 7'), 'what the engine said is shown whole')
    no(await clear(true), /see what it left first/)
  }
  assert.equal(b.calls().filter((c) => c.includes('--release')).length, 1)
  const ended = bench(t, { over: () => true })
  no(await ended.go.clear({ key: KEY, run: RUN, release: false }), /did not die/)
  assert.deepEqual(ended.calls(), [])
})

test('what a dead run left that is longer than what is shown is no showing: it is given back in a terminal only', async (t) => {
  const says = liveness({ owner: null } as ClearReport)
  const b = bench(t, { plan: { ...PLAN, clear: { stdout: `${says}\n${'x'.repeat(63_999 - says.length)}` } } })
  const clear = (release: boolean) => b.go.clear({ key: KEY, run: RUN, release })
  assert.ok((await clear(false)).ok, 'as long as can be shown')
  b.plan({ ...PLAN, clear: { stdout: `${says}\n${'x'.repeat(64_000 - says.length)}` } })
  no(await clear(false), new RegExp(`npm run engine -- clear ${RUN}\\. .*--release`))
  no(await clear(true), /see what it left first/)
  assert.equal(b.calls().filter((c) => c.includes('--release')).length, 0)
})

test('decisions are held to their form and to one length together, and a body that says two ways is refused', () => {
  const d = (over: object = {}): object => ({ item: 'S1', decision: 'fix', reason: 'r', ...over })
  const input = (what: object) => lookInput({ key: KEY, what })
  const of = (...decisions: unknown[]) => input({ run: RUN, decisions })
  assert.ok('input' in of(d(), d({ item: 'S2' })))
  assert.ok('input' in of(d({ reason: 'x'.repeat(7998) })))
  assert.ok('input' in of(...Array.from({ length: 50 }, (_, i) => d({ item: `S${i}` }))))
  for (const bad of [[], [d(), d()], [d({ decision: 'maybe' })], [d({ reason: ' ' })], [d({ reason: 'a\0b' })], [d({ item: 'a=b' })], [d({ item: '' })], [d({ more: 1 })], [7], [d({ reason: 'x'.repeat(7999) })], Array.from({ length: 51 }, (_, i) => d({ item: `S${i}` }))]) {
    const got = of(...bad)
    assert.ok('error' in got, JSON.stringify(bad).slice(0, 80))
    assert.ok(!got.error.includes('xxx'))
  }
  assert.ok('error' in input({ run: RUN, decisions: [d()], answer: 'x' }))
  assert.ok('error' in input({ ...AFTER, after: '../x' }))
  assert.ok('error' in input({ ...AFTER, run: RUN }))
  assert.ok('input' in input(AFTER))
  assert.ok('error' in actInput.clear({ key: KEY, run: RUN }))
  assert.ok('error' in actInput.clear({ key: KEY, run: 'C:/x', release: true }))
})

// ---------- a start that is refused ----------

test('a ticket is good for ten minutes, and for this server only', async (t) => {
  assert.equal(TICKET_MS, LOOK_GOOD_MS, "the engine's look says what the start may pay for within that time")
  const b = bench(t)
  const ticket = await b.ticket()
  b.later(TICKET_MS)
  no(await b.start(ticket), /no longer/)
  no(await b.start('t'.repeat(32)), /no longer/)
  assert.equal(b.starts().length, 0)
  const again = await b.ticket()
  b.later(TICKET_MS - 1)
  assert.ok((await b.start(again)).ok)
})

test('a step somebody took since the look is not started, and the ticket is gone', async (t) => {
  const b = bench(t)
  const ticket = await b.ticket()
  b.build({ ...STEPS, held: { a: 'lane two' } })
  const s = await b.start(ticket)
  no(s, /lane two says they hold it/)
  assert.ok(!s.ok && s.began === 'no')
  b.build(STEPS)
  no(await b.start(ticket), /no longer/)
  assert.equal(b.starts().length, 0)
})

test('nor one whose step says another command now', async (t) => {
  const b = bench(t)
  const ticket = await b.ticket()
  b.build({ steps: [step('a', [], { on: 'codex', cap: 30, brief: 'C:/briefs/a.md' })] })
  no(await b.start(ticket), /changed/)
  assert.equal(b.starts().length, 0)
})

test('nor an answer to a run that somebody went on from', async (t) => {
  let waits: string | null = null
  const b = bench(t, { waits: () => waits })
  const ticket = await b.ticket({ run: RUN, answer: 'yes' })
  waits = 'a later run has gone on'
  no(await b.start(ticket), /later run/)
  assert.equal(b.starts().length, 0)
})

test('a launch that is not the one looked at is refused by the engine, and its words are the answer', async (t) => {
  const b = bench(t)
  const ticket = await b.ticket()
  b.plan({ ...PLAN, start: { code: 1, stderr: 'stopped at precondition:\n- this is not the launch that was looked at: a file differs. Nothing was started.\u001b[31m\n' } })
  const s = await b.start(ticket)
  assert.ok(!s.ok)
  assert.deepEqual([s.began, s.key], ['ended', false])
  assert.match(s.error, /^stopped at precondition:\n- this is not the launch that was looked at: a file differs. Nothing was started\.\[31m$/, 'as plain text')
  assert.equal(b.starts().length, 1)
})

test('an engine that ends without a word is said to have, and nothing is said of what it paid for', async (t) => {
  const b = bench(t)
  const ticket = await b.ticket()
  b.plan({ ...PLAN, start: { code: 7 } })
  const s = await b.start(ticket)
  no(s, /ended with code 7/)
  assert.doesNotMatch((s as { error: string }).error, /paid|nothing was/i)
})

test('a run that is not known in time is not known: the page is sent to the inbox, and nothing starts it again', async (t) => {
  const b = bench(t, { plan: { ...PLAN, start: { id: RUN, idAfter: 2500 } }, waitMs: 400 })
  const [one, two] = [await b.ticket(), await b.ticket()]
  const s = await b.start(one)
  assert.deepEqual(s, { ok: false, began: 'not known', error: 'not known yet: look at the inbox', key: false })
  // Until that engine has ended, the same step is neither looked at nor started again.
  no(await b.start(two), /no longer|on its way/)
  no(await b.look(), /on its way/)
  await settled(b.data)
  assert.ok((await b.look()).ok)
  assert.equal(b.starts().length, 1)
})

test('when the inbox itself fails after the engine was started, that is not called "not started"', async (t) => {
  let started = 0
  const b = bench(t, { engine: { ask: async (args) => ({ started: true, code: 0, stdout: JSON.stringify(args[0] === 'folder' ? FOLDER : LOOK), stderr: '', timedOut: false }), start: async () => (started++, { ok: true, pid: 0, get exited(): Promise<number> { throw new Error(`boom ${KEY}`) } }) } as Engine })
  const s = await b.start(await b.ticket())
  assert.deepEqual([s.ok, !s.ok && s.began, started], [false, 'not known', 1])
  assert.ok(!JSON.stringify(s).includes(KEY))
})

test('an id that is not a run\'s is not passed on', async (t) => {
  const b = bench(t, { plan: { ...PLAN, start: { id: '<b>en_x</b>', code: 0 } } })
  const s = await b.start(await b.ticket())
  assert.ok(!s.ok && s.began === 'ended')
})

test('with no engine to start, that is said', async (t) => {
  // The guard: no stand-in is given, and this is a test.
  const b = bench(t, { engine: engineChild(os.tmpdir()) })
  no(await b.look(), /a test never starts the real engine/)
})

// ---------- a ticket that was used ----------

const ONCE: GoStartAnswer = { ok: false, began: 'not known', error: 'this was started once already: look at the inbox', key: false }

test('a ticket that was used gives its run again, on this server or one started anew, and starts nothing', async (t) => {
  const b = bench(t)
  const ticket = await b.ticket()
  assert.deepEqual(await b.start(ticket), { ok: true, run: RUN })
  await settled(b.data)
  b.later(TICKET_MS)
  assert.deepEqual(await b.start(ticket), { ok: true, run: RUN })
  assert.deepEqual(await b.make().start({ key: KEY, ticket }), { ok: true, run: RUN })
  no(await b.start(ticket, 'w'.repeat(32)), /not the key/)
  assert.equal(b.starts().length, 1)
})

test('one whose engine named no run is not said to have started nothing: the inbox is the place to look', async (t) => {
  const b = bench(t, { plan: { ...PLAN, start: { code: 7 } } })
  const ticket = await b.ticket()
  no(await b.start(ticket), /ended with code 7/)
  await settled(b.data)
  assert.deepEqual(await b.start(ticket), ONCE)
  assert.deepEqual(await b.make().start({ key: KEY, ticket }), ONCE)
  assert.equal(b.starts().length, 1)
})

test('one posted again while its start is still waited for is not told that nothing was started', async (t) => {
  const b = bench(t, { plan: { ...PLAN, start: { id: RUN, idAfter: 1500 } } })
  const ticket = await b.ticket()
  const first = b.start(ticket)
  for (const end = Date.now() + 10_000; !b.starts().length; ) {
    assert.ok(Date.now() < end, 'the engine did not start')
    await new Promise((r) => setTimeout(r, 25))
  }
  assert.deepEqual(await b.start(ticket), ONCE)
  assert.deepEqual(await first, { ok: true, run: RUN })
  await settled(b.data)
  assert.equal(b.starts().length, 1)
})

// ---------- one at a time ----------

test('one look and one go at a time: another one is told to wait, and its ticket is kept', async (t) => {
  const b = bench(t, { plan: { ...PLAN, folder: { stdout: FOLDER, ms: 400 } } })
  const [first, second] = await Promise.all([b.look(), b.look()])
  assert.deepEqual([first.ok, second.ok].sort(), [false, true])
  no(first.ok ? second : first, /wait/)
  assert.equal(b.calls().length, 2)

  b.plan({ ...PLAN, start: { id: RUN, idAfter: 400 } })
  const one = await b.ticket()
  const other = await b.ticket({ run: RUN, answer: 'yes' })
  const [x, y] = await Promise.all([b.start(one), b.start(other)])
  assert.ok(x.ok)
  no(y, /wait/)
  assert.equal(b.starts().length, 1)
  assert.ok((await b.start(other)).ok, 'and then it is taken')
})

// ---------- a server started anew, while an engine still checks ----------

const STEP_A = JSON.stringify(['step', 'example', 'site', 'a'])

test('a start that is out is written down, with what it is for and its process id, until its engine ends', async (t) => {
  const b = bench(t, { plan: { ...PLAN, start: { id: RUN, ms: 1500 } } })
  assert.ok((await b.start(await b.ticket())).ok)
  const dir = path.join(b.data, 'go')
  const on = fs.readdirSync(dir).filter((n) => /^[0-9a-f]{32}\.on$/.test(n))
  assert.equal(on.length, 1)
  const engine = fs.readFileSync(path.join(b.data, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; pid: number }).find((c) => c.args.includes('--expect'))
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, on[0] as string), 'utf8')), { target: STEP_A, pid: engine?.pid, at: NOW })
  await settled(b.data)
  assert.ok(fs.existsSync(path.join(dir, (on[0] as string).replace(/on$/, 'id'))))
})

test('a server started anew knows of a start whose engine still checks, for a step and for an answer: no look and no go', async (t) => {
  for (const what of [WHAT, { run: RUN, answer: 'yes' }] as GoWhat[]) {
    const b = bench(t, { plan: { ...PLAN, start: { id: RUN, idAfter: 3000 } }, waitMs: 100 })
    // Looked at before anything was out, so this one holds a ticket for it.
    const early = b.make()
    const looked = await early.look({ key: KEY, what })
    assert.ok(looked.ok && looked.ticket)
    const first = await b.start(await b.ticket(what))
    assert.ok(!first.ok && first.began === 'not known', JSON.stringify(first))
    const asked = b.seen.reads
    no(await b.make().look({ key: KEY, what }), /on its way/)
    const go = await early.start({ key: KEY, ticket: looked.ticket })
    no(go, /on its way/)
    assert.ok(!go.ok && go.began === 'no')
    assert.equal(b.seen.reads, asked, 'and the atlas is not asked')
    await settled(b.data)
    assert.ok((await b.make().look({ key: KEY, what })).ok)
    assert.equal(b.starts().length, 1)
  }
})

test('what is written down holds only while its process lives, it is under an hour old and it has no run id', async (t) => {
  const b = bench(t)
  const dir = path.join(b.data, 'go')
  fs.mkdirSync(dir)
  const hash = '2'.repeat(32)
  const on = (said: object | string): void => fs.writeFileSync(path.join(dir, `${hash}.on`), typeof said === 'string' ? said : JSON.stringify(said))
  const held = async (): Promise<boolean> => {
    const l = await b.look()
    if (l.ok) return false
    assert.match(l.error, /on its way/)
    return true
  }
  const live = { target: STEP_A, pid: process.pid, at: NOW }
  on(live)
  assert.equal(await held(), true)
  on({ ...live, at: NOW - ON_MS + 1 })
  assert.equal(await held(), true)
  on({ ...live, at: NOW - ON_MS })
  assert.equal(await held(), false, 'an hour old')
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid
  on({ ...live, pid: dead })
  assert.equal(await held(), false, 'its process has ended')
  for (const said of [{ ...live, target: JSON.stringify(['step', 'example', 'site', 'b']) }, { ...live, pid: 0 }, { ...live, pid: -1 }, { ...live, at: 'now' }, 'not json']) {
    on(said)
    assert.equal(await held(), false, JSON.stringify(said))
  }
  on(live)
  fs.writeFileSync(path.join(dir, `${hash}.id`), `${RUN}\n`)
  assert.equal(await held(), false, 'with an id the run is registered, and the checks of it say the rest')
})

// ---------- what is kept ----------

test('each start leaves its two outputs under a name of its own, for 14 days', async (t) => {
  const b = bench(t)
  await b.start(await b.ticket())
  await settled(b.data)
  const dir = path.join(b.data, 'go')
  const names = fs.readdirSync(dir).sort()
  assert.equal(names.length, 3)
  assert.ok(names.every((n) => /^[0-9a-f]{32}\.(err|id|out)$/.test(n)), names.join())
  const old = path.join(dir, `${'0'.repeat(32)}.out`)
  const oldOn = path.join(dir, `${'0'.repeat(32)}.on`)
  const other = path.join(dir, 'mine.txt')
  const stillNew = path.join(dir, `${'1'.repeat(32)}.err`)
  for (const f of [old, oldOn, other, stillNew]) fs.writeFileSync(f, 'x')
  for (const f of [old, oldOn, other]) fs.utimesSync(f, new Date(NOW - GO_KEPT_MS - 1000), new Date(NOW - GO_KEPT_MS - 1000))
  fs.utimesSync(stillNew, new Date(NOW - GO_KEPT_MS + 60_000), new Date(NOW - GO_KEPT_MS + 60_000))
  b.build(STEPS)
  await b.start(await b.ticket({ run: RUN, answer: 'yes' }))
  assert.deepEqual([fs.existsSync(old), fs.existsSync(oldOn), fs.existsSync(other), fs.existsSync(stillNew)], [false, false, true, true], 'only its own, and only when old')
})

// ---------- stop, done and ruled ----------

test('a stop is the engine\'s own, for a run that is known here, and its words are the answer', async (t) => {
  const b = bench(t)
  assert.deepEqual(await b.go.stop({ key: KEY, run: RUN }), { ok: true, line: 'taken' })
  assert.deepEqual(b.calls(), [['stop', RUN]])
  no(await b.go.stop({ key: KEY, run: 'en_other00000' }), /no engine run/)
  assert.equal(b.calls().length, 1)
  for (const [code, word] of [[1, 'run is over'], [2, 'no such run'], [5, 'has not taken the request yet']] as const) {
    b.plan({ ...PLAN, stop: { code, stdout: `${word}\n` } })
    no(await b.go.stop({ key: KEY, run: RUN }), new RegExp(word))
  }
  assert.ok(b.seen.forgot > 0)
})

test('a live run is stopped whatever else is on its way: a look at a dead one, or a stop of another run', async (t) => {
  const b = bench(t, { plan: { ...PLAN, clear: { ...PLAN.clear, ms: 1500 }, stop: { stdout: 'taken\n', ms: 700 } }, known: () => true })
  const had = Date.now()
  const slow = b.go.clear({ key: KEY, run: RUN, release: false })
  while (!b.calls().length) await new Promise((r) => setTimeout(r, 20))
  const stops = await Promise.all([RUN, 'en_other00000001'].map((run) => b.go.stop({ key: KEY, run })))
  assert.deepEqual(stops, [{ ok: true, line: 'taken' }, { ok: true, line: 'taken' }], `${Date.now() - had} ms`)
  no(await b.go.clear({ key: KEY, run: RUN, release: false }), /another one is on its way/)
  assert.ok((await slow).ok)
})

test('done and rule are the conductor\'s, with who said it, and the program is read again after', async (t) => {
  const b = bench(t)
  assert.deepEqual(await b.go.done({ key: KEY, project: 'example', program: 'site', step: 'try it' }), { ok: true, line: 'done site/a: version 4' })
  const forgot = b.seen.forgot
  assert.ok(forgot > 0)
  await b.go.rule({ key: KEY, project: 'example', program: 'site', ruling: 'the look', text: '--over 7 "$(x)"' })
  const db = path.join(b.data, 'records.db')
  assert.deepEqual(b.seen.conducted, [
    ['done', 'site', 'try it', '--project', 'example', '--db', db, '--who', 'you, on the inbox page'],
    ['rule', 'site', 'the look', '--project', 'example', '--db', db, '--who', 'you, on the inbox page', '--text', '--over 7 "$(x)"'],
  ])
  assert.ok(b.seen.forgot > forgot)
  assert.deepEqual(b.calls(), [], 'and no engine')
})

test('the real conductor: a done and a ruling land in the records they are given, and a refusal is its words', async (t) => {
  const b: Bench = bench(t)
  const db = path.join(b.data, 'records.db')
  const file = open(db)
  const program = { version: 1, name: 'site', repo: 'C:/work/example', base: 'main', steps: [{ id: 'try', kind: 'you' }, { id: 'a', kind: 'session', branch: 'b', needs: ['ruled:the-look'] }] }
  put(file, { project: 'example', root: null, kind: 'program', name: 'site', body: JSON.stringify(program), meta: {}, now: 1 })
  const go = createGo({ data: b.data, db, engine: engineChild(b.data), conduct: conductorChild(b.data), key: async () => ({ ok: true }), work: { anew: async () => ({ known: false, at: 1, reason: '' }), forget: () => {} }, runs: { waits: () => '', known: () => false, over: () => false, left: async () => ({ left: '' }), look: () => {} } })
  const at = { key: KEY, project: 'example', program: 'site' }
  const [done, ruled, refused] = [await go.done({ ...at, step: 'try' }), await go.rule({ ...at, ruling: 'the-look', text: 'warm,\nand "quiet"' }), await go.done({ ...at, step: 'a' })]
  assert.ok(done.ok && ruled.ok, JSON.stringify([done, ruled]))
  no(refused, /it is done when its pull request is merged/)
  const rows = file.prepare("select kind, name, body, meta from records where kind != 'program' order by id").all() as { kind: string; name: string; body: string; meta: string }[]
  file.close()
  assert.deepEqual(rows.map((r) => [r.kind, r.name, r.body, (JSON.parse(r.meta) as { who: string }).who]), [
    ['done', 'site/try', '', 'you, on the inbox page'],
    ['ruling', 'the-look', 'warm,\nand "quiet"', 'you, on the inbox page'],
  ])
})

// ---------- the bodies ----------

test('a body is one of the forms, each field of its kind, and nothing else', () => {
  const step = WHAT.step
  for (const what of [{ step }, { step, on: 'codex', cap: 1, push: false }, { run: RUN, answer: 'x'.repeat(8000) }, { run: RUN, answer: 'y', cap: 4 }, { run: RUN }]) assert.deepEqual(lookInput({ key: KEY, what }), { input: { key: KEY, what } })
  const bad = [null, {}, [], 'x', { step, run: RUN, answer: 'x' }, { step: null }, { step: { ...step, id: '' } }, { step: { ...step, id: '--all' } }, { step: { ...step, project: 'a\u0000b' } }, { step: { ...step, more: 1 } }, { step: { project: 'p', program: 'q' } }]
  const more = [{ step, on: 'gemini' }, { step, on: ['codex'] }, { step, cap: 0 }, { step, cap: 1.5 }, { step, cap: '3' }, { step, cap: -1 }, { step, cap: 1e300 }, { step, push: 'yes' }, { step, then: 'pr' }, { step, args: ['--go'] }]
  const runs = [{ run: RUN, answer: '' }, { run: RUN, answer: ' \n' }, { run: RUN, answer: 'x'.repeat(8001) }, { run: RUN, answer: 'a\u0000' }, { run: '../x', answer: 'x' }, { run: '--answer', answer: 'x' }, { run: RUN, answer: 'x', push: false }, { run: RUN, answer: 'x', cap: 0 }]
  for (const what of [...bad, ...more, ...runs]) assert.ok('error' in lookInput({ key: KEY, what }), JSON.stringify(what)?.slice(0, 80))
  for (const body of [null, [], {}, { what: { step } }, { key: '', what: { step } }, { key: 7, what: { step } }, { key: 'k'.repeat(300), what: { step } }, { key: KEY, what: { step }, args: [] }]) assert.ok('error' in lookInput(body), JSON.stringify(body))

  assert.deepEqual(startInput({ key: KEY, ticket: 'abc' }), { input: { key: KEY, ticket: 'abc' } })
  for (const body of [{ key: KEY }, { key: KEY, ticket: 7 }, { key: KEY, ticket: '' }, { key: KEY, ticket: 'x'.repeat(300) }, { key: KEY, ticket: 'abc', cap: 9 }]) assert.ok('error' in startInput(body), JSON.stringify(body))

  const at = { key: KEY, project: 'p', program: 'q' }
  assert.ok('input' in actInput.stop({ key: KEY, run: RUN }) && 'input' in actInput.done({ ...at, step: 's' }) && 'input' in actInput.rule({ ...at, ruling: 'r', text: 't' }))
  for (const body of [{ key: KEY }, { key: KEY, run: 'x' }, { key: KEY, run: RUN, more: 1 }]) assert.ok('error' in actInput.stop(body))
  for (const body of [at, { ...at, step: '-x' }, { ...at, step: 's', text: 'note' }]) assert.ok('error' in actInput.done(body))
  for (const body of [{ ...at, ruling: 'r' }, { ...at, ruling: 'r', text: ' ' }, { ...at, ruling: '', text: 't' }, { ...at, ruling: 'r', text: 'a\u0000' }, { ...at, ruling: 'r', text: 'x'.repeat(8001) }]) assert.ok('error' in actInput.rule(body))
})
