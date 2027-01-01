// What every role of the kit is really sent, with every --builds, against a table written by hand (#124).
// The roles come from the kit as the engine reads them; the seats are the real ones over a stand-in for
// their programs, so what is compared is what each program is started with. Nothing is paid for.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { engineBooks } from '../../server/src/engine-run.ts'
import { JOURNAL_FILE } from '../src/journal.ts'
import { kitDispatch } from '../src/kit.ts'
import type { Ask, Dispatched } from '../src/kit.ts'
import { describeSeats, seatsFor } from '../src/launch.ts'
import { run } from '../src/runtime.ts'
import type { SeatMap } from '../src/runtime.ts'
import { claudeSeat } from '../src/seats/claude.ts'
import { codexSeat } from '../src/seats/codex.ts'
import type { Builds } from '../src/seats/defaults.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { FakeReply } from '../src/seats/fake.ts'
import type { runProcess } from '../src/seats/proc.ts'
import { guard, limits, repo, tmp } from './helpers.ts'

type Call = { label: string } & Ask

// A script that asks what it is told to, one call after the other.
const ASKS = path.join(tmp('engine-asks-'), 'asks.js')
fs.writeFileSync(ASKS, "export const meta = {\n  name: 'asks',\n}\nconst out = []\nfor (const [i, a] of args.asks.entries()) out.push(await agent(`<${i}>`, a))\nreturn out\n")

// Each vendor's refusal for usage, as its program says it.
const REFUSES = {
  claude: [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } }, { type: 'result', is_error: true, result: 'refused' }],
  codex: [{ type: 'turn.failed', error: { message: "You've hit your usage limit." } }],
}

// Each call as its program was last started: "codex gpt-6-luna/low", "claude haiku" with no effort. `refuses`: a
// vendor that refuses every call for usage.
async function started(seatMap: SeatMap, asks: Call[], refuses?: 'claude' | 'codex'): Promise<string[]> {
  const got: string[] = []
  const proc: typeof runProcess = async (bin, args, p) => {
    const after = (flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
    const effort = bin === 'claude' ? after('--effort') : /model_reasoning_effort="(\w+)"/.exec(args.join(' '))?.[1]
    got[Number(/<(\d+)>/.exec(p.input)?.[1])] = `${bin} ${after(bin === 'claude' ? '--model' : '-m') ?? '(none)'}${effort ? `/${effort}` : ''}`
    if (bin === refuses) return { code: 1, stdout: REFUSES[refuses].map((e) => `${JSON.stringify(e)}\n`).join(''), stderr: '', timedOut: false, started: true, ms: 1 }
    if (bin === 'codex') fs.writeFileSync(after('-o') as string, 'ok')
    return { code: 0, stdout: bin === 'codex' ? '' : `${JSON.stringify({ type: 'result', result: 'ok' })}\n`, stderr: '', timedOut: false, started: true, ms: 1 }
  }
  const dir = tmp('engine-run-')
  const was = process.env.CODEX_HOME
  process.env.CODEX_HOME = tmp('engine-codexhome-')
  try {
    const seats = { claude: claudeSeat({ bin: 'claude', proc }), codex: codexSeat({ bin: 'codex', proc }) }
    const end = await run({ runId: 'en_asks', script: ASKS, args: { asks }, argsFile: null, seats, seatMap, cap: 500, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: () => {} })
    assert.deepEqual(end, { how: 'returned', result: asks.map(() => 'ok') })
  } finally {
    if (was === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = was
  }
  return got
}

// ---------- the table ----------
// By hand, never made from the code it holds. A role and its labels, then what each gets with --builds
// claude-only, claude, codex and codex-only. Before the tiers, every luna here was astra.
const BUILDS: Builds[] = ['claude-only', 'claude', 'codex', 'codex-only']
type Row = [role: string, labels: string, ...sent: [string, string, string, string]]
const ASTRA_HIGH = 'codex gpt-6.3-astra/high'
const ASTRA_MEDIUM = 'codex gpt-6.3-astra/medium'
const ASTRA_LOW = 'codex gpt-6.3-astra/low'
const LUNA_LOW = 'codex gpt-6-luna/low'
const three = <T>(v: T): [T, T, T] => [v, v, v]

const GATE: Row = ['gate', 'gate-0 gate-0-retry gate-r1 gate-r1-retry gate-r2 gate-r2-retry gate-r3 gate-r3-retry', ...three('claude sonnet/low'), LUNA_LOW]
const HEAD: Row = ['verifyHead', 'verify-head-impl verify-head-impl-retry verify-head-pre verify-head-pre-retry verify-head-r1 verify-head-r1-retry verify-head-r2 verify-head-r2-retry verify-head-r3 verify-head-r3-retry', ...three('claude haiku'), LUNA_LOW]
const COMMITTER: Row = ['committer', 'committer committer-pre committer-r1 committer-r2 committer-r3', ...three('claude sonnet/low'), LUNA_LOW]
const CHECKER: Row = ['checker', 'checker checker-retry', ...three('claude sonnet/low'), LUNA_LOW]
const PROGRESS: Row = ['progressChecker', 'progress-pre progress-r1 progress-r2 progress-r3', ...three('claude sonnet/low'), LUNA_LOW]
const REVIEW: Row = ['reviewer', 'review', 'claude opus/medium', ASTRA_HIGH, ASTRA_HIGH, ASTRA_HIGH]
const RULERS = 'ruler-concerns ruler-concerns-retry ruler-review ruler-review-retry ruler-r1 ruler-r1-retry ruler-r2 ruler-r2-retry ruler-r3 ruler-r3-retry'
const IMPLEMENTERS = 'implementer implementer-retry implementer-continue'
const AGAIN = 're-review-r1 re-review-r2 re-review-r3'

const LEAN: Row[] = [
  ['implementer', IMPLEMENTERS, 'claude sonnet/medium', 'claude sonnet/medium', ASTRA_MEDIUM, ASTRA_MEDIUM],
  REVIEW,
  ['ruler', RULERS, ...three('claude opus/low'), ASTRA_LOW],
  ['fixer', 'fixer-pre fixer-r1 fixer-r2', 'claude sonnet/medium', 'claude sonnet/medium', ASTRA_MEDIUM, ASTRA_MEDIUM],
  // The third round is the fixer's or the escalated fixer's, under one label.
  ['fixer', 'fixer-r3', ...three('claude sonnet/medium'), ASTRA_MEDIUM],
  ['escalatedFixer', 'fixer-r3', ...three('claude sonnet/high'), ASTRA_HIGH],
  ['reReviewer', AGAIN, 'claude sonnet/medium', ASTRA_MEDIUM, ASTRA_MEDIUM, ASTRA_MEDIUM],
  GATE, HEAD, COMMITTER,
]
const STANDARD: Row[] = [...LEAN, CHECKER, PROGRESS]
const STRICT: Row[] = [
  ['implementer', IMPLEMENTERS, 'claude opus/medium', 'claude sonnet/medium', ASTRA_MEDIUM, ASTRA_MEDIUM],
  REVIEW,
  ['ruler', RULERS, ...three('claude opus/medium'), ASTRA_MEDIUM],
  ['fixer', 'fixer-pre fixer-r1 fixer-r2', 'claude opus/medium', 'claude sonnet/medium', ASTRA_MEDIUM, ASTRA_MEDIUM],
  ['fixer', 'fixer-r3', ...three('claude opus/medium'), ASTRA_MEDIUM],
  ['escalatedFixer', 'fixer-r3', ...three('claude opus/high'), ASTRA_HIGH],
  ['reReviewer', AGAIN, 'claude opus/medium', ASTRA_MEDIUM, ASTRA_MEDIUM, ASTRA_MEDIUM],
  GATE, HEAD, COMMITTER, CHECKER, PROGRESS,
]
const BRANCH: Row[] = [
  ['reviewer', 'reviewer reviewer-retry', 'claude opus/medium', ASTRA_HIGH, ASTRA_HIGH, ASTRA_HIGH],
  ['ruler', 'ruler', ...three('claude opus/low'), ASTRA_LOW],
  ['fixer', 'fixer fixer-retry', 'claude opus/medium', 'claude sonnet/medium', ASTRA_MEDIUM, ASTRA_MEDIUM],
  ['progressChecker', 'progress', ...three('claude sonnet/low'), LUNA_LOW],
  ['reReviewer', 're-reviewer', 'claude opus/medium', ASTRA_MEDIUM, ASTRA_MEDIUM, ASTRA_MEDIUM],
  ['verifyHead', 'verify-head-review verify-head-review-retry verify-head-fix verify-head-fix-retry', ...three('claude haiku'), LUNA_LOW],
]
const BETWEEN: Row[] = [['verifyHead', 'verify-head-t1', ...three('claude haiku'), LUNA_LOW]]

const KIT = path.join(tmp('engine-kit-'), 'sdd-kit').replace(/\\/g, '/')
fs.mkdirSync(KIT)
const NAMES = ['sdd-task', 'sdd-wave', 'branch-review']
for (const name of NAMES) fs.writeFileSync(`${KIT}/${name}.js`, `const STAMPED_PROFILE = {} // sdd-kit:profile\nconst KIT = ${JSON.stringify({ version: '1.7.1', profile: 'test', dir: KIT })} // sdd-kit:kit\n`)
fs.writeFileSync(`${KIT}/sdd-kit.json`, JSON.stringify({ version: '1.7.1', scriptPaths: Object.fromEntries(NAMES.map((n) => [n, `${KIT}/${n}.js`])) }))

const LAUNCHES: Array<[what: string, script: string, args: Record<string, unknown>, table: Row[][]]> = [
  ['a task on the standard budget', 'sdd-task', { task: 1, budget: 'standard', commit: 'controller', maxRounds: 3 }, [STANDARD]],
  ['a wave of a lean and a strict task', 'sdd-wave', { commit: 'controller', maxRounds: 3, tasks: [{ task: 1, budget: 'lean' }, { task: 2, budget: 'strict' }] }, [BETWEEN, LEAN, STRICT]],
  ['a branch review', 'branch-review', { budget: 'standard' }, [BRANCH]],
]

for (const [what, script, args, table] of LAUNCHES) test(`every role is sent, and shown before, what the table says, with every --builds: ${what}`, async () => {
  const parts = kitDispatch(script, `${KIT}/${script}.js`, args) as Dispatched
  assert.deepEqual(parts.map((p) => p.unknown), table.map(() => undefined))
  for (const [i, builds] of BUILDS.entries()) {
    const { map, from } = seatsFor(script, null, false, builds)
    const calls = parts.flatMap((p, part) => p.roles.flatMap(({ role, labels, ...ask }) => labels.map((label) => ({ part, role, label, ask }))))
    const sent = await started(map, calls.map(({ label, ask }) => ({ label, ...ask })))
    const want = table.flatMap((rows, part) => rows.flatMap(([role, labels, ...by]) => labels.split(' ').map((label) => `${part} ${role} ${label}: ${by[i]}`)))
    assert.deepEqual(calls.map((c, n) => `${c.part} ${c.role} ${c.label}: ${sent[n]}`).sort(), want.sort(), builds)
    // The preview says the same model and effort for it, part by part.
    for (const [part, p] of parts.entries()) {
      const lines = describeSeats(map, { cap: 9, lean: true, from, dispatched: [p] })
      for (const [n, c] of calls.entries()) {
        if (c.part !== part) continue
        const line = lines.find((l) => l.startsWith(`  ${c.role} (`) && l.slice(0, l.indexOf(')')).split(/[(, ]+/).includes(c.label)) ?? ''
        const text = line.slice(line.indexOf('): ') + 3)
        assert.ok(text.startsWith(`${sent[n]} (the kit's`) || text.startsWith(`${sent[n]}, `), `${builds}, ${c.role} ${c.label}: sent ${sent[n]}, shown ${line}`)
      }
    }
  }
})

// With --fallback, by the table too. Where Claude refuses, all it had is sent what --builds codex-only sends, and
// Codex's own stays; where Codex refuses, what it had is sent to Claude Opus high, and Claude's own stays.
for (const [what, script, args, table] of LAUNCHES) test(`every role is sent what the table says once a vendor has refused, either way round, with every --builds: ${what}`, async () => {
  const parts = kitDispatch(script, `${KIT}/${script}.js`, args) as Dispatched
  const calls = parts.flatMap((p, part) => p.roles.flatMap(({ role, labels, ...ask }) => labels.map((label) => ({ part, role, label, ask }))))
  for (const refuses of ['claude', 'codex'] as const) for (const [i, builds] of BUILDS.entries()) {
    const { map } = seatsFor(script, null, true, builds)
    if (!map[refuses]?.fallback) continue
    const sent = await started(map, calls.map(({ label, ask }) => ({ label, ...ask })), refuses)
    const over = (by: string[]): string | undefined => (!by[i]?.startsWith(refuses) ? by[i] : refuses === 'claude' ? by[3] : 'claude opus/high')
    const want = table.flatMap((rows, part) => rows.flatMap(([role, labels, ...by]) => labels.split(' ').map((label) => `${part} ${role} ${label}: ${over(by)}`)))
    assert.deepEqual(calls.map((c, n) => `${c.part} ${c.role} ${c.label}: ${sent[n]}`).sort(), want.sort(), `${builds}, ${refuses} refuses`)
  }
})

// A profile or the args may ask a builder at a small model (a hand-written table again). The builders are
// pinned on Codex, as Claude's are to Sonnet, at the kit's effort. A re-review and a ruler are pinned nowhere.
const BUILDERS = 'implementer implementer-retry implementer-continue fixer-pre fixer-r1 fixer-r2 fixer fixer-retry'
const SMALL_ASKS: Array<[ask: Ask, rows: Array<[labels: string, ...sent: [string, string, string, string]]>]> = [
  [{ model: 'sonnet', effort: 'low' }, [
    [BUILDERS, 'claude sonnet/low', 'claude sonnet/low', ASTRA_LOW, ASTRA_LOW],
    ['fixer-r3 fixer-r4', ...three('claude sonnet/low'), ASTRA_LOW],
    ['re-review-r1 re-reviewer', 'claude sonnet/low', LUNA_LOW, LUNA_LOW, LUNA_LOW],
    ['ruler-r1 ruler gate-0 committer', ...three('claude sonnet/low'), LUNA_LOW],
  ]],
  [{ model: 'haiku' }, [
    [BUILDERS, 'claude haiku', 'claude sonnet', 'codex gpt-6.3-astra', 'codex gpt-6.3-astra'],
    ['fixer-r3 fixer-r4', ...three('claude haiku'), 'codex gpt-6.3-astra'],
    ['re-review-r1 re-reviewer', 'claude haiku', LUNA_LOW, LUNA_LOW, LUNA_LOW],
    ['ruler-r1 ruler verify-head-t1', ...three('claude haiku'), LUNA_LOW],
  ]],
]
test('a builder asked at a small model stays on the build model of its vendor, every fixer round too, with every --builds', async () => {
  for (const [ask, rows] of SMALL_ASKS) for (const [i, builds] of BUILDS.entries()) {
    const { map, from } = seatsFor('sdd-task', null, false, builds)
    const labels = rows.flatMap(([l]) => l.split(' '))
    const sent = await started(map, labels.map((label) => ({ label, ...ask })))
    assert.deepEqual(labels.map((l, n) => `${l}: ${sent[n]}`), rows.flatMap(([l, ...by]) => l.split(' ').map((label) => `${label}: ${by[i]}`)), `${builds}, asked ${ask.model}`)
    const shown = describeSeats(map, { cap: 9, lean: true, from, dispatched: [{ who: 'k', roles: labels.map((label) => ({ role: 'role', labels: [label], ...ask })) }] })
    for (const [n, label] of labels.entries()) assert.ok(shown.some((l) => l.startsWith(`  role (${label}): ${sent[n]}`)), `${builds}, ${label}: sent ${sent[n]}`)
  }
})

test('an effort: the rule, then the call, then the tier, as each program is given it', async () => {
  const map: SeatMap = {
    default: { seat: 'codex', tier: 'role' },
    rules: { pinned: { seat: 'codex', tier: 'top', effort: 'high' }, max: { seat: 'codex', tier: 'small', effort: 'max' }, small: { seat: 'claude', tier: 'small' }, top: { seat: 'claude', tier: 'top' }, old: { seat: 'codex', model: 'gpt-x' } },
  }
  assert.deepEqual(await started(map, [
    { label: 'pinned', model: 'opus', effort: 'low' }, { label: 'max', model: 'opus', effort: 'low' }, { label: 'a', model: 'sonnet', effort: 'max' },
    { label: 'a', model: 'opus', effort: 'low' }, { label: 'a', model: 'opus' }, { label: 'a', model: 'haiku' }, { label: 'a' }, { label: 'a', model: 'another', effort: 'low' }, { label: 'a', tier: 'small', effort: 'medium' },
    { label: 'small', model: 'opus', effort: 'high' }, { label: 'top', model: 'haiku', effort: 'low' }, { label: 'old', model: 'haiku' },
  ]), [
    'codex gpt-6.3-astra/high', 'codex gpt-6-luna/xhigh', 'codex gpt-6.3-astra/xhigh',
    'codex gpt-6.3-astra/low', 'codex gpt-6.3-astra/high', 'codex gpt-6-luna/low', 'codex gpt-6.3-astra', 'codex gpt-6.3-astra/low', 'codex gpt-6-luna/medium',
    'claude haiku', 'claude opus/low', 'codex gpt-x',
  ])
})

// A kit of the versions written in kit.ts hands agent() a model and an effort alone: a `tier` on a role in
// its args never leaves the script, so it is not shown as if it did.
test("a tier on a role of a kit that does not speak them changes nothing of what is shown", () => {
  const roles = (args: Record<string, unknown>) => kitDispatch('sdd-task', `${KIT}/sdd-task.js`, { task: 1, ...args })
  assert.deepEqual(roles({ roles: { gate: { tier: 'top' } } }), roles({}))
  // Nor does the kit's own risk tier, which is another thing under the same word.
  assert.deepEqual(roles({ tier: 'top' }), roles({}))
})

// Codex's own setting decides then: the build tier has no effort, and the kit named none.
test('a role with no effort, on a tier that has none, is not shown as if the tier had one', () => {
  const dispatched: Dispatched = [{ who: 'k', roles: [{ role: 'a', labels: ['a'], model: 'sonnet' }, { role: 'b', labels: ['b'] }, { role: 'c', labels: ['c'], model: 'opus' }] }]
  const lines = describeSeats({ default: { seat: 'codex', tier: 'role' } }, { cap: 9, lean: true, from: 'kit default', dispatched })
  const of = (role: string): string => lines.find((l) => l.startsWith(`  ${role} (`)) ?? ''
  for (const role of ['a', 'b']) assert.ok(of(role).startsWith(`  ${role} (${role}): codex gpt-6.3-astra, the kit's effort per role, sandbox`), of(role))
  assert.ok(of('c').startsWith('  c (c): codex gpt-6.3-astra/high, sandbox'), of('c'))
})

test('a fallback that goes by the role or the script is said as the seat of this call, not of all', async () => {
  const wall: FakeReply = { fail: "codex failed: You've hit your usage limit.", failure: 'exit' }
  const asks: Call[] = [{ label: 'gate-0', model: 'sonnet', effort: 'low' }, { label: 'implementer', model: 'opus', effort: 'medium' }]
  for (const [fallback, said, next] of [
    [{ seat: 'claude', tier: 'role' }, 'this call on claude haiku/low', 'opus'],
    [{ seat: 'claude' }, 'this call on claude sonnet/low', 'opus'],
    [{ seat: 'claude', tier: 'top' }, 'claude opus/low', 'opus'],
    [{ seat: 'claude', model: 'sonnet' }, 'claude sonnet/low', 'sonnet'],
  ] as const) {
    const dir = tmp('engine-run-')
    const out: string[] = []
    const seats = { claude: fakeSeat('claude', () => ({ output: 'ok' })), codex: fakeSeat('codex', () => wall) }
    await run({ runId: 'en_falls', script: ASKS, args: { asks }, argsFile: null, seats, seatMap: { default: { seat: 'codex', tier: 'role' }, codex: { fallback } }, cap: 9, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: (l) => out.push(l) })
    assert.ok(out.some((l) => l.includes(`its seats go to the fallback (${said}) for the rest of the run`)), out.join('\n'))
    assert.equal(seats.claude.calls[1]?.model, next)
  }
})

test('both Codex models and the fallback in one run: reserved, printed and booked as each call was made', async () => {
  const r = repo()
  const wall: FakeReply = { fail: "codex failed: You've hit your usage limit.", failure: 'exit' }
  const seats = { claude: fakeSeat('claude', () => ({ output: 'ok' })), codex: fakeSeat('codex', (q) => (q.label === 'gate-1' ? wall : { output: 'ok' })) }
  const said: string[] = []
  const { map } = seatsFor('sdd-task', null, true, 'codex-only')
  const dir = path.join(r.dir, 'sandbox', 'engine', 'en_books')
  const asks: Call[] = [{ label: 'gate-0', model: 'sonnet', effort: 'low' }, { label: 'implementer', model: 'sonnet', effort: 'medium' }, { label: 'gate-1', model: 'sonnet', effort: 'low' }, { label: 'verify-head-impl', model: 'haiku' }]
  const end = await run({ runId: 'en_books', script: ASKS, args: { ...r.args, asks }, argsFile: null, seats, seatMap: map, cap: 9, runDir: dir, cwd: r.dir, extraDirs: [], timeoutMs: 5000, say: (l) => said.push(l), guard: guard(r.data, { codexLimits: () => limits(Date.now(), 10, 20) }) })
  assert.equal(end.how, 'returned', JSON.stringify(end))
  const made = ['gate-0: codex gpt-6-luna/low', 'implementer: codex gpt-6.3-astra/medium', 'gate-1: codex gpt-6-luna/low', 'gate-1: claude opus/high', 'verify-head-impl: claude opus/high']
  const books = engineBooks(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  assert.deepEqual(books.lines.map((l) => `${l.label}: ${l.vendor} ${l.model}/${l.effort}`), made)
  assert.deepEqual([...seats.codex.calls, ...seats.claude.calls].map((c) => `${c.label}: ${seats.codex.calls.includes(c) ? 'codex' : 'claude'} ${c.model}/${c.effort}`), made)
  assert.deepEqual(said.filter((l) => /> \S+ {2}\[codex/.test(l)).map((l) => l.trim()), ['> gate-0  [codex gpt-6-luna/low]', '> implementer  [codex gpt-6.3-astra/medium]', '> gate-1  [codex gpt-6-luna/low]'])
  // A vendor's window is one, whichever of its models a call ran on.
  assert.ok(said.some((l) => /Codex used: 3 calls/.test(l)), said.join('\n'))
})
