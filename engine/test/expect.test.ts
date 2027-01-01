// `--expect`: a start is held to the launch that was looked at, field by field, and nothing is paid for
// another one. `--run-id-file`: which run it became. The same stand-ins as show.test.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import { keepClaudeLimits, roomDir } from '../src/budget.ts'
import { release, take } from '../src/checkout.ts'
import type { Holding } from '../src/checkout.ts'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import type { Line } from '../src/journal.ts'
import type { RunOptions } from '../src/launch.ts'
import { modelsOf } from '../src/runtime.ts'
import type { SeatMap } from '../src/runtime.ts'
import { CLAUDE_TIERS, CODEX_TIERS } from '../src/seats/tiers.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import { briefCommand, continueCommand, runCommand, seams, waveCommand } from '../src/main.ts'
import { runsDir } from '../src/paths.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import { differs, launchDigest, optionsOf } from '../src/show.ts'
import type { Facts } from '../src/show.ts'
import { installedKit } from '../src/wave.ts'
import { FIXTURES, KIT_INSTALLED, fixture, limits, repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'
import { flags, lookAt, paid, world } from './show-world.ts'
import type { World } from './show-world.ts'

beforeEach(() => {
  for (const k of Object.keys(seams)) delete seams[k as keyof typeof seams]
})

type Command = (argv: string[]) => Promise<number>
const said = (w: World): string => [...w.out, ...w.err].join('\n')
const runIds = (r: Repo): string[] => (fs.existsSync(runsDir(r.data)) ? fs.readdirSync(runsDir(r.data)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort() : [])
const journalOf = (r: Repo, id: string): Line[] => readJournal(fs.readFileSync(path.join((JSON.parse(fs.readFileSync(path.join(runsDir(r.data), `${id}.json`), 'utf8')) as { runDir: string }).runDir, JOURNAL_FILE), 'utf8'))

// A start that is refused for what differs: `words`, and nothing paid for, the ping included.
async function refused(w: World, command: Command, argv: string[], words: string, value = '\0'): Promise<void> {
  const before = paid(w).length
  w.out.length = w.err.length = 0
  assert.equal(await command(argv), 1, said(w))
  const line = w.err.join('\n').split('\n').find((l) => l.includes('this is not the launch that was looked at')) ?? ''
  assert.ok(line.includes(`: ${words} differ${words.includes(', a file') ? '' : 's'}. Nothing was started.`), `${words}: ${said(w)}`)
  assert.ok(!line.includes(value), 'a field is named, its value is not')
  assert.equal(paid(w).length, before, 'no seat and no ping')
}

// ---------- the start that was seen ----------
test('the launch that was looked at starts, on either vendor, and without --expect nothing is asked', async () => {
  for (const on of ['claude', 'codex']) {
    const w = world()
    const argv = [w.brief, '--repo', w.r.dir, '--cap', '2', '--on', on]
    const { digest } = await lookAt(w, briefCommand, argv)
    assert.equal(await briefCommand([...argv, '--expect', digest]), 0, said(w))
    assert.equal(paid(w).filter((c) => c[1] === (on === 'claude' ? '-p' : 'exec')).length, on === 'claude' ? 2 : 1, 'the ping and the call; the call')
    assert.equal(await briefCommand(argv), 0, said(w))
  }
})

test('the digest is what decides: the sixty-four characters alone hold a start as well, and then only that something differs can be said', async () => {
  const w = world()
  const { digest } = await lookAt(w, briefCommand, flags(w))
  const bare = digest.slice(0, 64)
  // What is behind it is gone, also that a ping may come first: it starts what needs none.
  assert.equal(await briefCommand(flags(w, '--expect', bare)), 1)
  assert.match(said(w), /the digest given does not name one/)
  keepClaudeLimits(w.r.data, limits(Date.now(), 10, 10))
  assert.equal(await briefCommand(flags(w, '--expect', bare)), 0, said(w))
  assert.equal(await briefCommand([...flags(w, '--expect', bare), '--model', 'opus']), 1)
  assert.match(said(w), /not the launch that was looked at: what differs cannot be told/)
})

// ---------- each field, changed between the look and the start ----------
test('a brief: its text, model, cap, checkout, branch, HEAD and --then, each changed after the look, refuses the start and is named', async () => {
  const at = async (): Promise<{ w: World; argv: string[]; go: string[] }> => {
    const w = world()
    const argv = [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', 'claude']
    return { w, argv, go: [...argv, '--expect', (await lookAt(w, briefCommand, argv)).digest] }
  }
  const text = await at()
  fs.writeFileSync(text.w.brief, '# Fix the parser\n\nIt drops the first token.\n')
  await refused(text.w, briefCommand, text.go, "the args (a brief's text and name, a wave's tasks, the answers)", 'first token')

  const one = await at()
  await refused(one.w, briefCommand, [...one.go, '--model', 'opus'], 'the seat map (vendor, model, effort)', 'opus')
  await refused(one.w, briefCommand, [...one.go, '--cap', '4'], 'the cap', '4')
  await refused(one.w, briefCommand, [...one.go, '--then', 'push'], '--then', 'push')
  const twin = path.join(tmp('engine-twin-'), 'twin')
  sh(one.w.r.dir, 'clone', '-q', one.w.r.dir, twin)
  await refused(one.w, briefCommand, [...one.go, '--repo', twin], 'the repo', twin)

  sh(one.w.r.dir, 'switch', '-q', '-c', 'other')
  await refused(one.w, briefCommand, one.go, 'the branch', 'other')

  const head = await at()
  sh(head.w.r.dir, 'commit', '-q', '--allow-empty', '-m', 'somebody else')
  await refused(head.w, briefCommand, head.go, 'HEAD', sh(head.w.r.dir, 'rev-parse', 'HEAD').slice(0, 7))
  // It is a refusal as any other: a row that needs the developer, and no attempt reserved.
  const lines = journalOf(head.w.r, runIds(head.w.r)[0] as string)
  assert.deepEqual(lines.map((l) => l.type), ['run_start', 'preflight_failed', 'run_end'])
})

test('a run gone on from: its script, a file its args name, the run it follows and the answer, each changed after the look, refuses the start', async () => {
  const w = world({ answer: 'STOP: which one?' })
  const script = path.join(tmp('engine-script-'), 'labels.js')
  fs.copyFileSync(fixture('labels.js'), script)
  const notes = path.join(tmp('engine-notes-'), 'notes.md')
  fs.writeFileSync(notes, 'one\n')
  const args = path.join(path.dirname(script), 'args.json')
  fs.writeFileSync(args, JSON.stringify({ repoDir: w.r.dir, labels: ['a', 'b'], briefPath: notes }))
  // A capped run is gone on from as it is.
  assert.equal(await runCommand([script, '--args', args, '--cap', '1']), 1, said(w))
  const [first] = runIds(w.r) as [string]
  const argv = [first, '--cap', '5']
  const look = await lookAt(w, continueCommand, argv)
  assert.deepEqual(look.follows, { run: first, answered: 1 })
  assert.equal(look.title, 'labels.js')
  assert.match(look.notes.join('\n'), new RegExp(`^continues run ${first}, which ended capped`))
  const go = [...argv, '--expect', look.digest]
  fs.writeFileSync(notes, 'two\n')
  await refused(w, continueCommand, go, 'a file the args name', notes)
  fs.writeFileSync(notes, 'one\n')
  const was = fs.readFileSync(script, 'utf8')
  fs.writeFileSync(script, `${was}\n// edited\n`)
  await refused(w, continueCommand, go, 'the script', 'edited')
  fs.writeFileSync(script, was)
  // The same launch in all else, of a run that came to the same.
  w.out.length = 0
  assert.equal(await runCommand([script, '--args', args, '--cap', '1']), 1, said(w))
  const second = /^run (en_\w+)$/m.exec(w.out.join('\n'))?.[1] as string
  await refused(w, continueCommand, [second, ...go.slice(1)], 'the run it goes on from', second)
  assert.equal(await continueCommand(go), 0, said(w))

  const b = world({ answer: 'STOP: which one?' })
  assert.equal(await briefCommand(flags(b)), 3, said(b))
  const [asked] = runIds(b.r) as [string]
  const answer = [asked, '--answer', '--show']
  const seen = await lookAt(b, continueCommand, answer)
  assert.deepEqual([seen.title, seen.follows, seen.cap], ['Fix the parser', { run: asked, answered: 1 }, 2])
  await refused(b, continueCommand, [asked, '--answer', 'the second', '--expect', seen.digest], "the args (a brief's text and name, a wave's tasks, the answers)", 'the second')
  assert.equal(await continueCommand([...answer, '--expect', seen.digest]), 3, said(b))
})

// ---------- every option ----------
test('decisions: the reasons are part of the launch that was looked at; another one, or none, is refused before the ping, and no reason is told', async () => {
  const w = world()
  // In the kit's name and the form its task stops in (scripts/probes/kit-decide.mjs).
  const script = path.join(tmp('engine-script-'), 'sdd-task.js')
  fs.writeFileSync(script, `export const meta = {
  name: 'sdd-task',
  description: 'd',
  phases: [],
}
await agent('work', { label: 'a' })
return args.answers ? { status: 'complete' } : { status: 'stopped', stopped: 'ruler-review', escalated: [{ item: 'spec:S1' }], questions: [], parked: [] }
`)
  fs.writeFileSync(path.join(path.dirname(script), 'sdd-kit.json'), JSON.stringify({ scriptPaths: { 'sdd-task': script } }))
  const args = path.join(path.dirname(script), 'args.json')
  fs.writeFileSync(args, JSON.stringify({ repoDir: w.r.dir, task: 1 }))
  assert.equal(await runCommand([script, '--args', args, '--cap', '3']), 3, said(w))
  const [first] = runIds(w.r) as [string]
  const decide = (reason: string): string[] => [first, '--decide', `spec:S1=stands:${reason}`]
  const { digest } = await lookAt(w, continueCommand, decide('zebra "one";\ntwo'))
  await refused(w, continueCommand, [...decide('zebra other'), '--expect', digest], FIELD_NAMES.args as string, 'zebra')
  lands('--decide', digest, (await lookAt(w, continueCommand, [first, '--decide', 'spec:S1=fix:zebra "one";\ntwo'])).digest)
  const before = paid(w).length
  for (const bad of [['--decide', 'spec:S2=fix:zebra'], [...decide('zebra').slice(1), ...decide('zebra').slice(1)]]) {
    w.out.length = w.err.length = 0
    assert.equal(await continueCommand([first, ...bad, '--expect', digest]).catch((e: Error) => (w.err.push(e.message), 2)) === 0, false)
    assert.doesNotMatch(said(w), /zebra/)
  }
  assert.equal(paid(w).length, before)
  w.out.length = w.err.length = 0
  assert.equal(await continueCommand([...decide('zebra "one";\ntwo'), '--expect', digest]), 0, said(w))
  assert.doesNotMatch(said(w), /zebra/)
})

// The kit's own task script. It logs each decision by its item and its word, puts the reason in the prompts
// that come after it, and returns every ruling with its reason.
test("a start with --run-id-file prints where the result is and not its text: a decision's reason is in the run's own folder and in neither output", async () => {
  const w = world()
  const script = path.join(tmp('engine-kit-'), 'sdd-task.js')
  fs.copyFileSync(fixture('sdd-task.js'), script)
  fs.writeFileSync(path.join(path.dirname(script), 'sdd-kit.json'), JSON.stringify({ scriptPaths: { 'sdd-task': script } }))
  const head = 'b'.repeat(40)
  const finding = (id: string): object => ({ id, kind: 'spec', severity: 'important', file: 'a.ts', line: '1', summary: `no test of ${id}`, fix: 'write one', planMandated: true, contestsRuling: '' })
  const says: Record<string, unknown> = {
    implementer: { status: 'DONE', commits: [{ sha: head, subject: 's' }], head, testSummary: 't', concerns: [], questions: [] },
    'verify-head': { revParse: head, catFile: `EXISTS ${head}` },
    review: { verdict: 'fail', findings: [finding('S1'), finding('S2')], cannotVerify: [] },
    gate: { ok: true, problems: [], head },
    ruler: { rulings: ['spec:S1', 'spec:S2'].map((item) => ({ item, decision: 'escalate', reason: 'the plan does not say', costIfWrong: 'c' })), head, treeClean: true, dirtyFiles: [] },
    fixer: { status: 'BLOCKED', commits: [], head, testSummary: 't', concerns: [], questions: ['which one?'] },
  }
  const prompts: string[] = []
  const seat = (name: string) => fakeSeat(name, (req) => (prompts.push(req.prompt), { output: says[Object.keys(says).find((k) => req.label.startsWith(k)) ?? ''] ?? null }))
  seams.seats = { claude: seat('claude'), codex: seat('codex') }
  const args = path.join(path.dirname(script), 'args.json')
  fs.writeFileSync(args, JSON.stringify(w.r.args))
  assert.equal(await runCommand([script, '--args', args, '--cap', '12']), 3, said(w))
  const [first] = runIds(w.r) as [string]
  const decided = [first, '--decide', 'spec:S1=stands:zebra asks for it', '--decide', 'spec:S2=fix:as the zebra has it']
  const at = async (...more: string[]): Promise<string> => {
    w.out.length = w.err.length = 0
    assert.equal(await continueCommand([...decided, ...more]), 3, said(w))
    return said(w)
  }
  assert.match(await at(), /the script returned: .*zebra/, 'in a terminal as before')
  const file = path.join(tmp('engine-id-'), 'id')
  prompts.length = 0
  const page = await at('--run-id-file', file)
  assert.doesNotMatch(page, /zebra/)
  assert.match(page, /spec:S1 settled by controller decision: stands/)
  assert.ok(prompts.some((p) => p.includes('zebra asks for it')), 'it goes to the agents that come after')
  const id = fs.readFileSync(file, 'utf8').trim()
  const { runDir } = JSON.parse(fs.readFileSync(path.join(runsDir(w.r.data), `${id}.json`), 'utf8')) as { runDir: string }
  assert.ok(page.includes(`full result: ${path.join(runDir, 'result.json')}`))
  const holds = fs.readdirSync(runDir).filter((f) => fs.statSync(path.join(runDir, f)).isFile() && fs.readFileSync(path.join(runDir, f), 'utf8').includes('zebra'))
  assert.deepEqual(holds.sort(), ['args.json', 'result.json'], 'its journal has the item and the word of the decision')
})

// Each option of the three commands, and a launch in which it is changed. `field`: where it lands in the
// digest. An option with no line here fails the test after this one.
const DIR = tmp('engine-dir-')
const CHANGED: Record<string, { how: string[]; field: string }> = {
  '--timeout-min': { how: ['31'], field: 'options' }, '--at-once': { how: ['2'], field: 'options' }, '--hold-max-min': { how: ['10'], field: 'options' }, '--permission-mode': { how: ['plan'], field: 'options' },
  '--default-context': { how: [], field: 'options' }, '--wait': { how: [], field: 'options' }, '--add-dir': { how: [DIR], field: 'options' }, '--run-dir': { how: ['sandbox/engine/mine'], field: 'options' },
  '--cap': { how: ['4'], field: 'cap' }, '--on': { how: ['codex'], field: 'seats' }, '--model': { how: ['opus'], field: 'seats' }, '--tier': { how: ['small'], field: 'seats' }, '--effort': { how: ['low'], field: 'seats' }, '--fallback': { how: [], field: 'seats' },
  '--name': { how: ['another'], field: 'args' }, '--read-only': { how: [], field: 'args' }, '--web': { how: [], field: 'args' }, '--then': { how: ['pr'], field: 'then' }, '--repo': { how: ['<twin>'], field: 'repo' },
  '--retries': { how: ['3'], field: 'options' }, '--plan': { how: ['<plan>'], field: 'args' }, '--task': { how: ['2'], field: 'args' }, '--budget': { how: ['lean'], field: 'args' }, '--carries': { how: ['mind lib/'], field: 'args' }, '--commit': { how: ['controller'], field: 'options' },
  '--builds': { how: ['codex'], field: 'seats' }, '--kit': { how: ['<kit>'], field: 'options' }, '--answer': { how: ['yes'], field: 'args' }, '--decide': { how: ['spec:S1=fix:why'], field: 'args' },
  '--review': { how: ['claude'], field: 'review' }, '--review-cap': { how: ['3'], field: 'review' },
}
// Not here: those of the look itself; and the files and the folder whose content is a field of its own.
const NOT = ['--show', '--seats-only', '--expect', '--run-id-file', '--args', '--seats', '--cwd']

test('no option of a launch is without a place in the digest: one that is new in a parser fails here until it has a changed launch above', () => {
  const src = path.join(import.meta.dirname, '..', 'src')
  const named = new Set<string>()
  for (const f of ['launch.ts', 'brief.ts', 'wave.ts', 'review.ts', 'show.ts']) for (const m of fs.readFileSync(path.join(src, f), 'utf8').matchAll(/\ba === '(--[a-z-]+)'/g)) named.add(m[1] as string)
  const main = fs.readFileSync(path.join(src, 'main.ts'), 'utf8')
  const at = main.indexOf('async function continueCommand')
  for (const m of main.slice(at, main.indexOf('\n}\n', at)).matchAll(/\ba === '(--[a-z-]+)'/g)) named.add(m[1] as string)
  // brief's --fallback is read out of run's own options.
  assert.ok(named.size >= 25, [...named].join(' '))
  assert.deepEqual([...named].filter((o) => !(o in CHANGED) && !NOT.includes(o)), [], 'without a place')
  // The parsed options themselves: all of them are in, whatever is added, but for the five that have a field.
  const all: Required<RunOptions> = { script: 's', args: 'a', seats: 'm', cwd: 'c', cap: 1, runDir: 'r', addDirs: ['d'], timeoutMin: 1, atOnce: 1, lean: true, permissionMode: 'p', fallback: true, builds: 'codex', holdMaxMin: 1, wait: true }
  const kept = optionsOf({ ...all, isNew: 1 } as RunOptions)
  assert.deepEqual(Object.keys(all).filter((k) => !(k in kept)).sort(), ['args', 'cap', 'cwd', 'script', 'seats'])
  assert.equal(kept.isNew, 1)
})

const FIELD_NAMES: Record<string, string> = { options: "the launch's options", cap: 'the cap', seats: 'the seat map (vendor, model, effort)', args: "the args (a brief's text and name, a wave's tasks, the answers)", then: '--then', repo: 'the repo', review: 'the review' }
// The digest of a launch changed by one option, against the one before it.
const lands = (option: string, was: string, now: string): void => {
  assert.notEqual(now.slice(0, 64), was.slice(0, 64), option)
  const field = (CHANGED[option] as { field: string }).field
  const order = ['script', 'args', 'files', 'seats', 'cap', 'repo', 'branch', 'head', 'follows', 'then', 'options', 'review'].indexOf(field)
  assert.notEqual(was.slice(65 + order * 4, 69 + order * 4), now.slice(65 + order * 4, 69 + order * 4), `${option}: ${FIELD_NAMES[field]}`)
}

test('each option of a brief, changed, changes the digest in its own field', async () => {
  const w = world()
  const base = [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', 'codex', '--model', 'm', '--effort', 'high']
  const { digest } = await lookAt(w, briefCommand, base)
  const twin = path.join(tmp('engine-twin-'), 'twin')
  sh(w.r.dir, 'clone', '-q', w.r.dir, twin)
  for (const option of ['--timeout-min', '--at-once', '--hold-max-min', '--permission-mode', '--default-context', '--wait', '--add-dir', '--run-dir', '--cap', '--on', '--model', '--effort', '--fallback', '--name', '--read-only', '--web', '--then', '--repo']) {
    const how = (CHANGED[option] as { how: string[] }).how.map((v) => (v === '<twin>' ? twin : v))
    lands(option, digest, (await lookAt(w, briefCommand, [...base, option, ...(option === '--on' ? ['claude'] : how)])).digest)
  }
  // In place of --model.
  const free = base.filter((a) => a !== '--model' && a !== 'm')
  lands('--tier', (await lookAt(w, briefCommand, free)).digest, (await lookAt(w, briefCommand, [...free, '--tier', 'small'])).digest)
})

// ---------- a wave ----------
const PLAN = '# The plan\n\n### Task 1: Add the widget\n\nDo it.\n\n### Task 2: Wire the widget\n\nThen this.\n'
// A checkout with the fixture kit installed as install.mjs leaves it, and a wave script that makes one call.
function withKit(): { w: World; plan: string; argv: string[] } {
  const r = repo()
  const kit = installedKit(r.dir)
  fs.cpSync(KIT_INSTALLED, kit, { recursive: true })
  const manifest = path.join(kit, 'sdd-kit.json')
  fs.writeFileSync(path.join(kit, 'sdd-wave.js'), "export const meta = { name: 'sdd-wave' }\nawait agent('go', { label: 'implementer', model: 'sonnet' })\nreturn { status: 'complete', tasks: [] }\n")
  fs.writeFileSync(manifest, JSON.stringify({ ...(JSON.parse(fs.readFileSync(manifest, 'utf8')) as object), scriptPaths: { 'sdd-wave': path.join(kit, 'sdd-wave.js'), 'sdd-task': path.join(kit, 'sdd-task.js') } }))
  fs.writeFileSync(path.join(r.dir, '.gitignore'), 'sandbox/\n.claude/\n')
  sh(r.dir, 'commit', '-q', '-am', 'the kit is ignored')
  const plan = path.join(r.dir, 'sandbox', 'plan.md')
  fs.writeFileSync(plan, PLAN)
  return { w: world({}, r), plan, argv: ['--plan', plan, '--task', '1', '--repo', r.dir, '--cap', '9', '--kit', path.join(FIXTURES, 'kit')] }
}

test('a wave: the look gives the name back that has the time in it, and with it the start is the same launch', async () => {
  const { w, argv } = withKit()
  const look = await lookAt(w, waveCommand, argv)
  assert.match(look.name ?? '', /^w[0-9a-z]+$/)
  assert.equal(look.title, `wave ${look.name}: task 1`)
  assert.deepEqual(look.problems, [])
  assert.equal(paid(w).length, 0)
  assert.deepEqual(runIds(w.r), [])
  // The args are built, as the launch does it; the folder they name for the agents is the start's to make.
  const work = path.join(w.r.dir, 'sandbox', 'sdd', `plan-${look.name}`)
  assert.ok(fs.existsSync(work) && !fs.existsSync(path.join(work, 'scratch')))
  await refused(w, waveCommand, [...argv, '--name', 'another', '--expect', look.digest], "the args (a brief's text and name, a wave's tasks, the answers), a file the args name, the launch's options")
  w.out.length = w.err.length = 0
  await waveCommand([...argv, '--name', look.name as string, '--expect', look.digest])
  assert.ok(paid(w).some((c) => c[0] === '/bin/claude'), said(w))
  assert.doesNotMatch(said(w), /not the launch that was looked at/)
})

test('a wave: each of its options changes the digest, and so does a word of the plan that only its task brief holds', async () => {
  const { w, plan, argv } = withKit()
  const named = [...argv, '--name', 'w1']
  const { digest } = await lookAt(w, waveCommand, named)
  const other = path.join(path.dirname(plan), 'other.md')
  fs.writeFileSync(other, PLAN)
  const kit = path.join(tmp('engine-kit-'), 'kit')
  fs.cpSync(path.join(FIXTURES, 'kit'), kit, { recursive: true })
  for (const option of ['--retries', '--task', '--budget', '--carries', '--commit', '--builds', '--plan', '--kit']) {
    // The kit's builder refuses to write other args over a wave's: what the look before it built is removed.
    fs.rmSync(path.join(w.r.dir, 'sandbox', 'sdd'), { recursive: true })
    const how = (CHANGED[option] as { how: string[] }).how.map((v) => (v === '<plan>' ? other : v === '<kit>' ? kit : v))
    lands(option, digest, (await lookAt(w, waveCommand, [...named, option, ...how])).digest)
  }
  fs.rmSync(path.join(w.r.dir, 'sandbox', 'sdd'), { recursive: true })
  assert.equal((await lookAt(w, waveCommand, named)).digest, digest, 'and as it was, it is the same again')
  // Those of the review count where there is one.
  const opens = [...named, '--then', 'pr']
  const before = (await lookAt(w, waveCommand, opens)).digest
  for (const option of ['--review', '--review-cap']) lands(option, before, (await lookAt(w, waveCommand, [...opens, option, ...(CHANGED[option] as { how: string[] }).how])).digest)
  fs.writeFileSync(plan, PLAN.replace('Do it.', 'Do something else.'))
  await refused(w, waveCommand, [...named, '--expect', digest], 'a file the args name', 'something else')
})

// ---------- what happens meanwhile ----------
test('a commit made while the start is being checked refuses it: before the ping, and again once the run has the checkout', async () => {
  let once = true
  const commit = (r: Repo) => (): void => {
    if (once) sh(r.dir, 'commit', '-q', '--allow-empty', '-m', 'meanwhile')
    once = false
  }
  const r = repo()
  let moves = false
  const w = world({ onCheck: () => { if (moves) commit(r)() } }, r)
  const { digest } = await lookAt(w, briefCommand, flags(w))
  moves = true
  await refused(w, briefCommand, flags(w, '--expect', digest), 'HEAD')

  once = true
  const p = repo()
  const late = world({ onPing: () => commit(p)() }, p)
  const seen = await lookAt(late, briefCommand, flags(late))
  assert.equal(await briefCommand(flags(late, '--expect', seen.digest)), 1)
  assert.match(said(late), /not the launch that was looked at: HEAD differs/)
  assert.equal(paid(late).length, 1, 'the ping, and no call')
  // The checkout is given back.
  assert.equal(await briefCommand(flags(late)), 0, said(late))
})

test('differs names more than one field, and a digest covers each', () => {
  const f: Facts = { script: ['a'], args: { a: 1, b: 2 }, files: [], seats: { map: {}, dispatched: null, models: null }, cap: 1, repo: 'r', branch: 'b', head: 'h', follows: null, then: null, options: { wait: false }, review: null }
  const d = launchDigest(f)
  assert.equal(differs(d, { ...f, args: { b: 2, a: 1 } }), null, 'the order of keys is no difference')
  assert.match(differs(d, { ...f, cap: 2, head: 'i' }) ?? '', /: the cap, HEAD differ\. Nothing/)
  for (const k of Object.keys(f) as Array<keyof Facts>) assert.notEqual(launchDigest({ ...f, [k]: 'another' }).slice(0, 64), d.slice(0, 64), k)
})

// A map that names a tier keeps no model, so what fills it is in the digest too (#124).
test('a tier filled with another model since the look refuses the start, for a kit script and a seat map file', async () => {
  const other = async (tier: 'small' | 'build', work: () => Promise<void>): Promise<void> => {
    const was = CODEX_TIERS[tier].model
    CODEX_TIERS[tier].model = 'gpt-another'
    try {
      await work()
    } finally {
      CODEX_TIERS[tier].model = was
    }
  }
  const { w, argv } = withKit()
  const all = [...argv, '--name', 'w1', '--builds', 'codex-only']
  const { digest } = await lookAt(w, waveCommand, all)
  await other('small', () => refused(w, waveCommand, [...all, '--expect', digest], 'the seat map (vendor, model, effort)', 'gpt-another'))
  // The default builds send Codex nothing that small fills but by a role: the wave's own map says so.
  const f = (map: SeatMap, dispatched: Facts['seats']['dispatched'] = null): string => JSON.stringify(modelsOf(map, dispatched))
  const roles = [{ who: 'x', roles: [{ role: 'gate', labels: ['gate-0'], model: 'sonnet', effort: 'low' }] }]
  const by: SeatMap = { default: { seat: 'codex', tier: 'role' } }
  assert.deepEqual((modelsOf(by, roles) as { calls: unknown }).calls, [['gate-0', { model: 'gpt-6-luna', effort: 'low' }]])
  const named = f({ default: { seat: 'claude' }, codex: { fallback: { seat: 'codex', tier: 'build' } } })
  const plain = f({ default: { seat: 'codex', model: 'gpt-6.3-astra' } }, roles)
  await other('build', async () => {
    assert.notEqual(f({ default: { seat: 'claude' }, codex: { fallback: { seat: 'codex', tier: 'build' } } }), named, "a fallback's tier")
    assert.equal(f({ default: { seat: 'codex', model: 'gpt-6.3-astra' } }, roles), plain, 'a map that names its models goes by them alone')
  })
})

// What a launch pays for beside its rules: the ping for Claude's figures, and a script that asks a Claude
// seat for a tier and names no model.
test('another model for the ping, or for a tier that a script may ask Claude for, refuses the start before the ping', async () => {
  const w = world()
  const { digest, notChecked } = await lookAt(w, briefCommand, flags(w))
  assert.match(notChecked.join(), /one small paid Haiku call/)
  const { models } = VENDORS.claude
  const was = models.ping
  models.ping = 'sonnet'
  try {
    await refused(w, briefCommand, flags(w, '--expect', digest), 'the seat map (vendor, model, effort)', 'sonnet')
    assert.match((await lookAt(w, briefCommand, flags(w))).notChecked.join(), /one small paid Sonnet call/, 'and a new look names it')
  } finally {
    models.ping = was
  }
  // A script whose calls nobody knows, gone on from: it asks for a tier, and the look could not say so.
  const script = path.join(tmp('engine-tierask-'), 'ask.js')
  fs.writeFileSync(script, "export const meta = { name: 'ask' }\nawait agent('one', { label: 'a', tier: 'top' })\nawait agent('two', { label: 'b', tier: 'top' })\n")
  const asks = world()
  await runCommand([script, '--cwd', asks.r.dir, '--cap', '1'])
  const on = [runIds(asks.r)[0] as string, '--cap', '1']
  const seen = await lookAt(asks, continueCommand, on)
  const f = (map: SeatMap): string => JSON.stringify(modelsOf(map, null))
  const [open, named] = [{ default: { seat: 'claude' } }, { default: { seat: 'claude', model: 'opus' } }]
  const before = [f(open), f(named)]
  const model = CLAUDE_TIERS.top.model
  CLAUDE_TIERS.top.model = 'another'
  try {
    await refused(asks, continueCommand, [...on, '--expect', seen.digest], 'the seat map (vendor, model, effort)', 'another')
    assert.notEqual(f(open), before[0], 'a rule with no model')
    assert.equal(f(named), before[1], 'a rule that names its model goes by it alone')
  } finally {
    CLAUDE_TIERS.top.model = model
  }
})

// The fallback may bring a Claude seat, and with it the ping, into a start that the look had none for.
test('a look at a launch on Codex says that its fallback may first pay for a ping, and no other does', async () => {
  let used = 10
  const w = world({ codex: () => limits(Date.now(), used, 10) })
  const argv = [w.brief, '--repo', w.r.dir, '--cap', '3', '--on', 'codex', '--read-only']
  assert.deepEqual((await lookAt(w, briefCommand, argv)).notChecked, [], 'with no fallback there is none')
  const { digest, notChecked } = await lookAt(w, briefCommand, [...argv, '--fallback'])
  assert.match(notChecked.join('\n'), /^Nothing is known of Claude's windows: a start whose seats go to the fallback may make one small paid Haiku call first, for newer ones, not counted in the cap/)
  used = 99
  await briefCommand([...argv, '--fallback', '--expect', digest])
  assert.equal(paid(w)[0]?.[0], '/bin/claude', 'and that is what the start then does')
})

// A look has no end of its own in a terminal, and figures grow old.
test('a start makes the ping only when its look said that it may: one made long after is refused, and pays for nothing', async () => {
  const MIN = 60_000
  const aged = async (min: number, w = world()): Promise<World> => {
    keepClaudeLimits(w.r.data, limits(Date.now(), 10, 10, min * MIN))
    return w
  }
  const w = await aged(5)
  const fresh = await lookAt(w, briefCommand, flags(w))
  assert.deepEqual([fresh.notChecked, fresh.digest.endsWith('.ping')], [[], false])
  fs.rmSync(path.join(roomDir(w.r.data), 'claude-limits.json'))
  await aged(61, w)
  const before = paid(w).length
  w.err.length = 0
  assert.equal(await briefCommand(flags(w, '--expect', fresh.digest)), 1, said(w))
  assert.match(w.err.join('\n'), /Claude's figures are 61 min old, so this start would first make one small paid Haiku call, and the digest given does not name one\. Nothing was started\. Look again with --show/)
  assert.equal(paid(w).length, before)
  // Looked at again it says so, and is started; one that said it and needs none makes none.
  const again = await lookAt(w, briefCommand, flags(w))
  assert.ok(again.digest.endsWith('.ping'))
  assert.equal(await briefCommand(flags(w, '--expect', again.digest)), 0, said(w))
  assert.equal(paid(w).length, before + 2, 'the ping and the call')
  const near = await aged(55)
  const may = await lookAt(near, briefCommand, flags(near))
  assert.equal(await briefCommand(flags(near, '--expect', may.digest)), 0, said(near))
  assert.equal(paid(near).length, 1, 'the call alone')
})

// A wave goes on by itself from a run whose call failed, and that may be long after its look.
test("a wave's own retry makes no ping when the wave was held to a look, and goes on by the figures there are", async () => {
  const pings = async (held: boolean): Promise<number> => {
    const { w, argv } = withKit()
    const age = (min: number): void => {
      fs.rmSync(path.join(roomDir(w.r.data), 'claude-limits.json'), { force: true })
      keepClaudeLimits(w.r.data, limits(Date.now(), 10, 10, min * 60_000))
    }
    fs.writeFileSync(path.join(installedKit(w.r.dir) as string, 'sdd-wave.js'), "export const meta = {\n  name: 'sdd-wave',\n}\nif (!(await agent('go', { label: 'gate-0', model: 'sonnet', effort: 'low' }))) throw new Error('no')\nreturn { status: 'complete', tasks: [] }\n")
    const { proc } = seams
    let [made, calls] = [0, 0]
    seams.proc = async (bin, args, p) => {
      if (/^Reply with the single word/.test(p.input)) made++
      else if (args.includes('-p') && ++calls === 1) {
        age(61)
        return { started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: 'broke' }
      }
      return (proc as NonNullable<typeof proc>)(bin, args, p)
    }
    age(5)
    const all = [...argv, '--name', 'w1', '--builds', 'claude-only', '--retries', '1']
    const { notChecked, digest } = await lookAt(w, waveCommand, all)
    assert.deepEqual(notChecked, [])
    await waveCommand([...all, ...(held ? ['--expect', digest] : [])])
    assert.equal(calls, 2, said(w))
    return made
  }
  assert.equal(await pings(true), 0)
  assert.equal(await pings(false), 1, 'one that nobody looked at first makes it, and says so')
})

// Before the tiers a kit run kept its models by name. What goes on from it goes by that kept map.
test("a wave's own retry sends the model and the key that its run kept, not what the default names now", async () => {
  const { w, argv } = withKit()
  const script = path.join(installedKit(w.r.dir) as string, 'sdd-wave.js')
  const OLD: SeatMap = { default: { seat: 'codex', model: 'gpt-6.3-astra' }, rules: { 'verify-head*': { seat: 'codex', model: 'gpt-6.3-astra', effort: 'low' } } }
  fs.writeFileSync(script, "export const meta = {\n  name: 'sdd-wave',\n}\nif (!(await agent('go', { label: 'verify-head-t1', model: 'haiku' }))) throw new Error('no')\nif (!(await agent('go', { label: 'gate-0', model: 'sonnet', effort: 'low' }))) throw new Error('no')\nreturn { status: 'complete', tasks: [] }\n")
  const { proc } = seams
  let gates = 0
  seams.proc = async (bin, args, p) => {
    if (bin === '/bin/codex' && args.includes('exec') && ++gates === 2) {
      const [id] = runIds(w.r)
      const at = (JSON.parse(fs.readFileSync(path.join(runsDir(w.r.data), `${id}.json`), 'utf8')) as { runDir: string }).runDir
      fs.writeFileSync(path.join(at, 'seats.json'), JSON.stringify(OLD))
      return { started: true, timedOut: false, ms: 1, code: 1, stdout: '', stderr: 'broke' }
    }
    return (proc as NonNullable<typeof proc>)(bin, args, p)
  }
  await waveCommand([...argv, '--builds', 'codex-only', '--retries', '1'])
  const sent = runIds(w.r).map((id) => journalOf(w.r, id).filter((l) => l.type === 'agent_reserved').map((l) => [l.label, l.model, l.effort, l.key]))
  assert.equal(sent.length, 2, said(w))
  const [head, gate] = sent[0] as unknown[][]
  assert.deepEqual([head?.slice(0, 3), gate?.slice(0, 3)], [['verify-head-t1', 'gpt-6-luna', 'low'], ['gate-0', 'gpt-6-luna', 'low']])
  assert.deepEqual(sent[1], [['gate-0', 'gpt-6.3-astra', 'low', gate?.[3]]], 'the head check is answered free, and the gate goes by the kept map')
})

// ---------- --run-id-file ----------
test('the id of the run is written to a new file once the run is registered, and a launch that is refused writes none', async () => {
  const w = world()
  const file = path.join(tmp('engine-idfile-'), 'id')
  assert.equal(await briefCommand(flags(w, '--run-id-file', file)), 0, said(w))
  assert.deepEqual(runIds(w.r), [fs.readFileSync(file, 'utf8').trim()])
  assert.match(fs.readFileSync(file, 'utf8'), /^en_\w+\n$/)
  // Never over one that is there, and nothing is started for it.
  const before = paid(w).length
  await assert.rejects(briefCommand(flags(w, '--run-id-file', file)), /--run-id-file: .* is there already/)
  await assert.rejects(briefCommand(flags(w, '--run-id-file', path.join(path.dirname(file), 'none', 'id'))), /--run-id-file: there is no folder/)
  assert.deepEqual([paid(w).length, runIds(w.r).length], [before, 1])
  // Refused by a check, and refused by whoever holds the checkout.
  const second = path.join(path.dirname(file), 'second')
  fs.writeFileSync(path.join(w.r.dir, 'stray.txt'), 'x\n')
  assert.equal(await briefCommand(flags(w, '--run-id-file', second)), 1)
  fs.rmSync(path.join(w.r.dir, 'stray.txt'))
  const now = new Date().toISOString()
  const held = await take(w.r.data, { runId: 'en_other', repo: w.r.dir, runDir: path.join(w.r.dir, 'sandbox', 'x'), pid: process.pid, startedAt: now, touchedAt: now })
  try {
    assert.equal(await briefCommand(flags(w, '--run-id-file', second)), 1)
  } finally {
    await release(held as Holding)
  }
  assert.ok(!fs.existsSync(second))
})

test('the file is there before the first call, and a run whose id cannot be written makes no call', async () => {
  const r = repo()
  const dir = tmp('engine-idfile-')
  const file = path.join(dir, 'id')
  const w = world({}, r)
  const proc = seams.proc as NonNullable<typeof seams.proc>
  let there: boolean | null = null
  seams.proc = async (bin, args, p) => {
    if (args[0] === '-p' && !/^Reply with the single word/.test(p.input)) there = fs.existsSync(file)
    return proc(bin, args, p)
  }
  assert.equal(await briefCommand(flags(w, '--run-id-file', file)), 0, said(w))
  assert.equal(there, true)
  // Taken by somebody else after the launch was checked: nobody would know of the run.
  const taken = path.join(dir, 'taken')
  const late = world({ onCheck: () => fs.writeFileSync(taken, 'mine') }, repo())
  assert.equal(await briefCommand(flags(late, '--run-id-file', taken)), 1)
  assert.match(said(late), /the run's id could not be written to .*, so the run is ended before its first call/)
  assert.equal(fs.readFileSync(taken, 'utf8'), 'mine')
  assert.equal(paid(late).length, 1, 'the ping alone')
})

test('a continued run writes its own id', async () => {
  const w = world({ answer: 'STOP: which one?' })
  assert.equal(await briefCommand(flags(w)), 3)
  const [first] = runIds(w.r) as [string]
  const file = path.join(tmp('engine-idfile-'), 'id')
  await continueCommand([first, '--answer', 'this', '--run-id-file', file])
  const id = fs.readFileSync(file, 'utf8').trim()
  assert.ok(id !== first && runIds(w.r).includes(id))
})
