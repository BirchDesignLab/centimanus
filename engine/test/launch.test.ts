import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import { kitDispatch } from '../src/kit.ts'
import { MAX_TIMER_MS, USAGE, describeSeats, launchArgs, parseRun, readsOutside, seatsFor, worktreeGitDir } from '../src/launch.ts'
import { realOf } from '../src/paths.ts'
import { preflight } from '../src/preflight.ts'
import { readLimits } from '../src/seats/room.ts'
import { ruleFor, run } from '../src/runtime.ts'
import type { SeatRule } from '../src/runtime.ts'
import { claudeArgs } from '../src/seats/claude.ts'
import { codexArgs } from '../src/seats/codex.ts'
import { CODEX_MODEL, KIT_FALLBACK, KIT_SEATS, kitSeats } from '../src/seats/defaults.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import { CLAUDE_BUILD, CLAUDE_FALLBACK, CODEX_BUILD, CODEX_HEAD_SEAT, CODEX_REVIEW_SEAT, CODEX_SEAT, CODEX_TIERS } from '../src/seats/tiers.ts'
import { VENDORS } from '../src/seats/vendors.ts'
import type { SeatRequest } from '../src/seats/types.ts'
import { fixture, guard, limits, repo } from './helpers.ts'

// ---------- --timeout-min ----------
test('--timeout-min is a positive finite number of minutes, or the launch is refused before anything runs', () => {
  const base = ['script.js', '--cap', '3']
  for (const bad of ['30m', '0', '-5', 'Infinity', 'NaN', ' ']) {
    assert.throws(() => parseRun([...base, '--timeout-min', bad]), /--timeout-min must be a number of minutes above 0/, bad)
  }
  assert.equal(parseRun([...base, '--timeout-min', '45']).timeoutMin, 45)
  assert.equal(parseRun([...base, '--timeout-min', '0.5']).timeoutMin, 0.5)
  assert.equal(parseRun(base).timeoutMin, 30, 'thirty when it is not given')
})

test('--timeout-min longer than one timer can wait is refused: past it the timer would fire at once', () => {
  const base = ['script.js', '--cap', '3']
  assert.equal(MAX_TIMER_MS, 2 ** 31 - 1)
  for (const bad of ['36000', '35792', '1e9']) assert.throws(() => parseRun([...base, '--timeout-min', bad]), /--timeout-min must be at most 35791 minutes/, bad)
  assert.equal(parseRun([...base, '--timeout-min', '35791']).timeoutMin, 35791)
})

// ---------- a relative repoDir ----------
test('a relative repoDir is made absolute once: the same path is the worked folder and the repoDir the workflow is given', () => {
  const from = path.resolve('/launcher')
  const got = launchArgs({ repoDir: 'child', task: 1 }, undefined, from)
  assert.deepEqual(got, { args: { repoDir: path.join(from, 'child'), task: 1 }, cwd: path.join(from, 'child') })
  // --cwd names the worked folder; the repoDir is still made absolute, and preflight compares the two.
  assert.deepEqual(launchArgs({ repoDir: 'child' }, 'other', from), { args: { repoDir: path.join(from, 'child') }, cwd: path.join(from, 'other') })
  // Absolute, or not named: as it is.
  const abs = path.join(from, 'abs')
  assert.deepEqual(launchArgs({ repoDir: abs }, undefined, from), { args: { repoDir: abs }, cwd: abs })
  assert.deepEqual(launchArgs({}, undefined, from), { args: {}, cwd: from })
})

// ---------- the kit's default seat map ----------
const claude = (model?: string, effort?: string) => ({ seat: 'claude', ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
// A Codex seat as the kit's default names it: the tier of the role, and no effort (the kit's, per role).
const codex: SeatRule = { seat: 'codex', tier: 'role' }
// The review labels stay pinned on Codex: top, high.
const codexReview: SeatRule = { seat: 'codex', tier: 'top', effort: 'high' }
const codexBuild: SeatRule = { seat: 'codex', tier: 'build' }
const LUNA = CODEX_TIERS.probe.model

test("the kit's default: build and fix seats are Claude Sonnet at the kit's effort, review seats Codex high, and every other seat keeps the kit's own choice", () => {
  const want: Record<string, unknown> = {
    // sdd-task: build and fix
    // (the model only: the effort is the kit's for the role, not pinned)
    implementer: claude('sonnet'), 'implementer-retry': claude('sonnet'), 'implementer-continue': claude('sonnet'),
    'fixer-pre': claude('sonnet'), 'fixer-r1': claude('sonnet'), 'fixer-r2': claude('sonnet'),
    // sdd-task: review
    review: codexReview, 're-review-r1': codex, 're-review-r2': codex, 're-review-r7': codex,
    // branch-review: review, and its one fix pass
    reviewer: codexReview, 'reviewer-retry': codexReview, 'reviewer-gate': codexReview, 'reviewer-critical-retry': codexReview, 're-reviewer': codex,
    fixer: claude('sonnet'), 'fixer-retry': claude('sonnet'),
    // The kit's own: the head checks (Haiku), the gate, the ruler, the checker, the progress checks,
    // and a fix round from the third on, where the kit may escalate the fixer under the same label.
    'verify-head-impl': claude(), 'verify-head-r1': claude(), 'verify-head-review': claude(), 'verify-head-t3': claude(),
    'gate-0': claude(), 'gate-0-retry': claude(), 'gate-r1': claude(), 'ruler-concerns': claude(), 'ruler-review': claude(), 'ruler-r2': claude(), ruler: claude(),
    checker: claude(), 'checker-retry': claude(), 'progress-pre': claude(), 'progress-r1': claude(), progress: claude(), 'fixer-r3': claude(), 'fixer-r4': claude(),
  }
  for (const [label, rule] of Object.entries(want)) assert.deepEqual(ruleFor(KIT_SEATS, label), rule, label)
})

test('--builds codex puts the build and fix seats on Codex too, in the kit default only; the others stay as they were', () => {
  const map = kitSeats('sdd-task', { builds: 'codex' }) as NonNullable<ReturnType<typeof kitSeats>>
  for (const label of ['implementer', 'implementer-retry', 'implementer-continue', 'fixer-pre', 'fixer-r1', 'fixer-r2', 'fixer', 'fixer-retry']) assert.deepEqual(ruleFor(map, label), codexBuild, label)
  for (const label of ['review', 'reviewer', 'reviewer-retry']) assert.deepEqual(ruleFor(map, label), codexReview, label)
  for (const label of ['re-review-r1', 're-reviewer']) assert.deepEqual(ruleFor(map, label), codex, label)
  // The head checks are not Codex's under --builds codex: they stay the kit's Haiku.
  assert.deepEqual(ruleFor(map, 'verify-head-impl'), claude())
  for (const label of ['gate-0', 'ruler-review', 'checker', 'verify-head-impl', 'fixer-r3']) assert.deepEqual(ruleFor(map, label), claude(), label)
  assert.deepEqual(kitSeats('sdd-task', { builds: 'claude' }), KIT_SEATS)
  assert.deepEqual(kitSeats('sdd-task', { builds: 'codex', fallback: true })?.codex?.fallback, KIT_FALLBACK)
  assert.equal(kitSeats('labels', { builds: 'codex' }), null)
  assert.deepEqual(seatsFor('sdd-wave', null, false, 'codex').from, 'kit default')
  assert.throws(() => seatsFor('sdd-task', { default: { seat: 'claude' } }, false, 'codex'), /--builds is for the kit's default/)
  assert.throws(() => seatsFor('labels', null, false, 'codex'), /--builds is for the kit's default/)
  assert.equal(parseRun(['s.js', '--cap', '3', '--builds', 'codex']).builds, 'codex')
  assert.equal(parseRun(['s.js', '--cap', '3']).builds, 'claude')
  assert.throws(() => parseRun(['s.js', '--cap', '3', '--builds', 'gemini']), /--builds must be claude, claude-only, codex or codex-only/)
})

test('--builds codex-only puts every seat on Codex, including the committer and head checks', () => {
  const map = kitSeats('sdd-wave', { builds: 'codex-only' }) as NonNullable<ReturnType<typeof kitSeats>>
  for (const label of ['implementer', 'fixer-pre', 'fixer-r1', 'fixer-r3', 'fixer-r4', 'fixer', 'fixer-retry']) assert.deepEqual(ruleFor(map, label), codexBuild, label)
  for (const label of ['gate-0', 'ruler-review', 'checker', 'progress-pre', 're-review-r1', 'any-other-label']) assert.deepEqual(ruleFor(map, label), codex, label)
  for (const label of ['review', 'reviewer', 'reviewer-gate']) assert.deepEqual(ruleFor(map, label), codexReview, label)
  for (const label of ['verify-head-t1', 'verify-head-impl', 'verify-head-r2']) assert.deepEqual(ruleFor(map, label), codex, label)
  for (const label of ['committer', 'committer-pre', 'committer-r1', 'committer-r2']) assert.deepEqual(ruleFor(map, label), codex, label)
  for (const rule of [map.default, ...Object.values(map.rules ?? {})]) assert.equal(rule?.seat, 'codex')
  assert.deepEqual(ruleFor(KIT_SEATS, 'committer'), claude())
  assert.equal(parseRun(['s.js', '--cap', '3', '--builds', 'codex-only']).builds, 'codex-only')
  assert.throws(() => seatsFor('labels', null, false, 'codex-only'), /--builds is for the kit's default/)
})

test('--builds codex-only checks Codex room without reading or refreshing a Claude window', async () => {
  const r = repo()
  const { map } = seatsFor('sdd-task', null, false, 'codex-only')
  const checked = await preflight({
    script: fixture('sdd-task.js'), args: r.args, seatMap: map, cap: 5, cwd: r.dir, runDir: r.runDir, seatNames: ['claude', 'codex'],
  }, guard(r.data, { codexLimits: () => limits(Date.now(), 10, 20), ping: async () => assert.fail('unexpected Claude ping') }))
  assert.deepEqual(checked.reasons, [])
  assert.equal(checked.codex?.ok, true)
  assert.equal(checked.claude, null)
})

test("the models the default names are the ones in tiers.ts, and nowhere else in the engine's source", () => {
  assert.deepEqual(codex, CODEX_SEAT)
  assert.deepEqual(codexBuild, CODEX_BUILD)
  assert.deepEqual(VENDORS.codex.models.build, CODEX_BUILD, 'the pinned seat is the one the row gives out')
  assert.deepEqual(codexReview, CODEX_REVIEW_SEAT)
  assert.deepEqual(codex, CODEX_HEAD_SEAT)
  assert.deepEqual(ruleFor(KIT_SEATS, 'implementer'), CLAUDE_BUILD)
  assert.deepEqual(KIT_FALLBACK, CLAUDE_FALLBACK)
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')
  const spelled: string[] = []
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.ts') && e.name !== 'tiers.ts' && fs.readFileSync(p, 'utf8').split(/\r?\n/).some((l) => !l.trimStart().startsWith('//') && Object.values(CODEX_TIERS).some((t) => l.includes(t.model)))) spelled.push(e.name)
    }
  }
  walk(src)
  assert.deepEqual(spelled, [])
})

test("the kit's default is for the kit's workflows only, and names the Opus high fallback only when asked", () => {
  for (const name of ['sdd-task', 'sdd-wave', 'branch-review']) assert.deepEqual(kitSeats(name), KIT_SEATS, name)
  assert.equal(kitSeats('labels'), null)
  assert.equal(kitSeats(null), null)
  assert.equal(KIT_SEATS.codex?.fallback, undefined, 'no fallback unless the paid-run ask named it')
  assert.deepEqual(KIT_FALLBACK, { seat: 'claude', model: 'opus', effort: 'high' })
  assert.deepEqual(kitSeats('sdd-task', { fallback: true })?.codex?.fallback, KIT_FALLBACK)
})

test('the seat map for a launch: a file as given, else the kit default for a kit script, else none', () => {
  const file = { default: { seat: 'claude' } }
  assert.deepEqual(seatsFor('sdd-task', file, false), { map: file, from: 'file' })
  assert.deepEqual(seatsFor('labels', file, false), { map: file, from: 'file' })
  assert.deepEqual(seatsFor('sdd-task', null, false), { map: KIT_SEATS, from: 'kit default' })
  assert.deepEqual(seatsFor('branch-review', null, true).map.codex?.fallback, KIT_FALLBACK)
  // A script the default does not describe gets none, so a Claude-only script is not refused for lack of Codex room.
  assert.deepEqual(seatsFor('labels', null, false), { map: {}, from: 'none' })
  assert.deepEqual(seatsFor(null, null, false), { map: {}, from: 'none' })
  assert.throws(() => seatsFor('sdd-task', file, true), /--fallback is for the kit's default/)
  assert.throws(() => seatsFor('labels', null, true), /--fallback is for the kit's default/)
})

test('both maps a run may settle on are shown with each seat, its model and effort, its permissions and the cap, before anything is paid', () => {
  // The kit's task script (its fixture, stamped lean): every role it will dispatch, with its cost.
  const script = path.join(import.meta.dirname, 'fixtures', 'sdd-task.js')
  const dispatched = kitDispatch('sdd-task', script, { task: 1 })
  const text = describeSeats(KIT_SEATS, { cap: 12, lean: true, from: 'kit default', dispatched }).join('\n')
  assert.match(text, /cap: 12 paid attempts/)
  assert.match(text, /the kit's default seat map/)
  assert.match(text, /with Codex.*90 percent/)
  assert.match(text, /implementer \(implementer, implementer-retry, implementer-continue\): claude sonnet\/medium, permission mode auto/)
  assert.ok(text.includes(`reviewer (review): codex ${CODEX_MODEL}/high, sandbox workspace-write`), text)
  // The kit's own seats are shown with what they cost, not left to "what the script asks for".
  assert.match(text, /gate \(gate-0, gate-0-retry, gate-r1, gate-r1-retry\): claude sonnet\/low, permission mode auto/)
  assert.match(text, /ruler \(.*\): claude opus\/low/)
  assert.match(text, /verifyHead \(.*\): claude haiku, no effort/)
  assert.doesNotMatch(text, /every other label/)
  assert.match(text, /no fallback is named: a run where Codex has no room, or figures too old, stops at precondition/)
  const fb = describeSeats(kitSeats('sdd-task', { fallback: true }) ?? {}, { cap: 12, lean: true, permissionMode: 'acceptEdits', from: 'kit default', dispatched }).join('\n')
  assert.match(fb, /with the fallback, when Codex has no room or its figures are too old at the start, or later has none until past the longest wait or refuses a call for usage: same-vendor checks/)
  assert.match(fb, /reviewer \(review\): claude opus\/high, permission mode acceptEdits/)
  assert.match(fb.split('with the fallback')[1] ?? '', /gate \(.*\): claude sonnet\/low/)
  assert.doesNotMatch(fb, /stops at precondition/)
  // A map naming Codex as its own fallback is said to stop.
  const own = describeSeats({ rules: { review: codex }, codex: { fallback: codex } }, { cap: 1, lean: true, from: 'file' }).join('\n')
  assert.match(own, /names Codex as Codex's own fallback: such a run stops at precondition/)
  // A script the kit does not describe: its file's rules, and every other label as the script asks.
  const file = describeSeats({ rules: { a: claude('opus') } }, { cap: 3, lean: true, from: 'file' }).join('\n')
  assert.match(file, /every other label: claude, the model and effort the script asks for/)
  // A map with no Codex seat has one map only.
  const none = describeSeats({}, { cap: 3, lean: true, from: 'none' }).join('\n')
  assert.match(none, /every label: claude, the model and effort the script asks for/)
  assert.doesNotMatch(none, /fallback/)
})

// The labels the default names are the ones the kit's task script uses: its fixture run with the
// default over seats that start nothing, a review that says no once.
test("the kit's task script under the default: Codex reviews, Claude Sonnet builds and fixes at the kit's effort, the kit's other seats as it chose", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-kit-'))
  let head = 'a'.repeat(40)
  let n = 0
  const ids = (prompt: string) => [...prompt.matchAll(/^- \[([^\]]+)\]/gm)].map((m) => m[1])
  const finding = { id: 'Q1', severity: 'important', file: 'src/a.ts', line: '3', summary: 'problem Q1', fix: 'fix it', planMandated: false, contestsRuling: '', kind: 'quality' }
  const reply = (req: SeatRequest) => {
    const label = req.label
    if (/^verify-head/.test(label)) return { output: { revParse: `${head}\n`, catFile: `EXISTS ${head}\n` } }
    if (/^(implementer|fixer)/.test(label)) {
      head = String(++n).repeat(40)
      return { output: { status: 'DONE', commits: [{ sha: head, subject: `commit ${n}` }], head, testSummary: '3/3 passing', concerns: [], questions: [], declined: [] } }
    }
    if (label === 'review') return { output: { verdict: 'fail', findings: [finding], cannotVerify: [] } }
    const guarded = !!(req.schema as { properties?: Record<string, unknown> })?.properties?.guardHits
    if (/^gate/.test(label)) return { output: { ok: true, head, problems: [], ...(guarded ? { guardHits: [] } : {}) } }
    if (/^re-review/.test(label)) return { output: { verdicts: ids(req.prompt).map((id) => ({ id, verdict: 'ADDRESSED', evidence: 'a.ts:1' })), newFindings: [], outOfScope: [] } }
    throw new Error(`no answer made up for ${label}`)
  }
  const seats = { claude: fakeSeat('claude', reply), codex: fakeSeat('codex', reply) }
  const args = { task: 7, title: 'Add the widget', repoDir: 'C:\\repo', branch: 'main', base: head, briefPath: 'C:/w/task-7-brief.md', reportPath: 'C:/w/task-7-report.md', workDir: 'C:/w', scratchRoot: 'C:/w/scratch', runLabel: 'p-t7' }
  const end = await run({ runId: 'en_kit', script: path.join(import.meta.dirname, 'fixtures', 'sdd-task.js'), args, argsFile: null, seats, seatMap: KIT_SEATS, cap: 50, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: () => {} })
  assert.equal(end.how, 'returned')
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const seen = Object.fromEntries(lines.filter((l) => l.type === 'agent_reserved').map((l) => [String(l.label), [l.seat, l.model, l.effort]]))
  assert.deepEqual(seen, {
    implementer: ['claude', 'sonnet', 'medium'],
    'verify-head-impl': ['claude', 'haiku', undefined],
    review: ['codex', CODEX_MODEL, 'high'],
    'gate-0': ['claude', 'sonnet', 'low'],
    'fixer-r1': ['claude', 'sonnet', 'medium'],
    'verify-head-r1': ['claude', 'haiku', undefined],
    're-review-r1': ['codex', CODEX_MODEL, 'medium'],
    'gate-r1': ['claude', 'sonnet', 'low'],
  })
})

test('--builds codex-only on the kit task script: no Codex call is pinned but the review; the rest take the model of the tier and the effort the kit asks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-kit-'))
  let head = 'a'.repeat(40)
  let n = 0
  const ids = (prompt: string) => [...prompt.matchAll(/^- \[([^\]]+)\]/gm)].map((m) => m[1])
  const finding = { id: 'Q1', severity: 'important', file: 'src/a.ts', line: '3', summary: 'problem Q1', fix: 'fix it', planMandated: false, contestsRuling: '', kind: 'quality' }
  const reply = (req: SeatRequest) => {
    const label = req.label
    if (/^verify-head/.test(label)) return { output: { revParse: `${head}\n`, catFile: `EXISTS ${head}\n` } }
    if (/^(implementer|fixer)/.test(label)) {
      head = String(++n).repeat(40)
      return { output: { status: 'DONE', commits: [{ sha: head, subject: `commit ${n}` }], head, testSummary: '3/3 passing', concerns: [], questions: [], declined: [] } }
    }
    if (label === 'review') return { output: { verdict: 'fail', findings: [finding], cannotVerify: [] } }
    const guarded = !!(req.schema as { properties?: Record<string, unknown> })?.properties?.guardHits
    if (/^gate/.test(label)) return { output: { ok: true, head, problems: [], ...(guarded ? { guardHits: [] } : {}) } }
    if (/^re-review/.test(label)) return { output: { verdicts: ids(req.prompt).map((id) => ({ id, verdict: 'ADDRESSED', evidence: 'a.ts:1' })), newFindings: [], outOfScope: [] } }
    throw new Error(`no answer made up for ${label}`)
  }
  const seats = { claude: fakeSeat('claude', reply), codex: fakeSeat('codex', reply) }
  const args = { task: 7, title: 'Add the widget', repoDir: 'C:\\repo', branch: 'main', base: head, briefPath: 'C:/w/task-7-brief.md', reportPath: 'C:/w/task-7-report.md', workDir: 'C:/w', scratchRoot: 'C:/w/scratch', runLabel: 'p-t7' }
  const end = await run({ runId: 'en_kit_co', script: path.join(import.meta.dirname, 'fixtures', 'sdd-task.js'), args, argsFile: null, seats, seatMap: kitSeats('sdd-task', { builds: 'codex-only' }) as NonNullable<ReturnType<typeof kitSeats>>, cap: 50, runDir: dir, cwd: dir, extraDirs: [], timeoutMs: 5000, say: () => {} })
  assert.equal(end.how, 'returned')
  const lines = readJournal(fs.readFileSync(path.join(dir, JOURNAL_FILE), 'utf8'))
  const seen = Object.fromEntries(lines.filter((l) => l.type === 'agent_reserved').map((l) => [String(l.label), [l.seat, l.model, l.effort]]))
  assert.deepEqual(seen, {
    // The implementer and fixer: Codex, at what the kit asks (lean: medium), not a pinned high.
    implementer: ['codex', CODEX_MODEL, 'medium'],
    'verify-head-impl': ['codex', LUNA, 'low'],
    review: ['codex', CODEX_MODEL, 'high'],
    'gate-0': ['codex', LUNA, 'low'],
    'fixer-r1': ['codex', CODEX_MODEL, 'medium'],
    'verify-head-r1': ['codex', LUNA, 'low'],
    're-review-r1': ['codex', CODEX_MODEL, 'medium'],
    'gate-r1': ['codex', LUNA, 'low'],
  })
})

test("a Codex rule that names no effort is shown as the kit's: its effort per role, and the effort the kit hands the call when known", () => {
  const map = kitSeats('sdd-task', { builds: 'codex-only' }) as NonNullable<ReturnType<typeof kitSeats>>
  // Without the kit's roles known (a map by label): said as what it is, not as "(no effort)".
  const by = describeSeats(map, { cap: 1, lean: true, from: 'kit default' }).join('\n')
  assert.ok(by.includes(`every other label: codex, the model of the tier the call asks for (probe and small ${LUNA}, build and top ${CODEX_MODEL}), the kit's effort per role, else the tier's own (probe and small low, top high), sandbox workspace-write`), by)
  assert.ok(by.includes(`review: codex ${CODEX_MODEL}/high, sandbox workspace-write`), by)
  assert.ok(by.includes(`verify-head*: codex, the model of the tier the call asks for (probe and small ${LUNA},`), by)
  assert.doesNotMatch(by, /no effort\)/)
  // A seat map file is not the kit's: the script's own.
  assert.match(describeSeats({ default: { seat: 'codex', model: 'gpt-x' } }, { cap: 1, lean: true, from: 'file' }).join('\n'), /every label: codex gpt-x, the effort the script asks for, sandbox/)
  // With the kit's roles known: the effort the kit hands each, marked as the kit's.
  const dispatched = kitDispatch('sdd-task', path.join(import.meta.dirname, 'fixtures', 'sdd-task.js'), { task: 1 })
  const text = describeSeats(map, { cap: 1, lean: true, from: 'kit default', dispatched }).join('\n')
  assert.ok(text.includes(`implementer (implementer, implementer-retry, implementer-continue): codex ${CODEX_MODEL}/medium (the kit's effort for the role), sandbox`), text)
  assert.ok(text.includes(`reviewer (review): codex ${CODEX_MODEL}/high, sandbox`), text)
  assert.match(text, /verifyHead \(.*\): codex gpt-6-luna\/low, sandbox/)
  assert.match(text, /gate \(.*\): codex gpt-6-luna\/low \(the kit's effort for the role\), sandbox/)
  assert.match(text, /ruler \(.*\): codex gpt-6\.3-astra\/low \(the kit's effort for the role\), sandbox/)
})

// ---------- --web ----------
test('a seat that may read the web is a reader: web tools, Read, Glob and Grep, no Bash, Edit or Write; one that may also write is refused; the seats lines say so', () => {
  const req = (writable: boolean, web?: boolean): SeatRequest => ({ label: 'l', prompt: 'p', cwd: '.', writable, ...(web === undefined ? {} : { web }), extraDirs: [], outDir: '.', timeoutMs: 1 })
  const tools = (a: string[]): string | undefined => a[a.indexOf('--tools') + 1]
  assert.equal(tools(claudeArgs(req(true), {}, 's')), 'Bash,Read,Edit,Write,Glob,Grep')
  assert.equal(tools(claudeArgs(req(false), {}, 's')), 'Read,Glob,Grep')
  assert.equal(tools(claudeArgs(req(true, false), {}, 's')), 'Bash,Read,Edit,Write,Glob,Grep')
  assert.throws(() => claudeArgs(req(true, true), {}, 's'), /may not also write \(#113\)/)
  assert.equal(tools(claudeArgs(req(false, true), {}, 's')), 'Read,Glob,Grep,WebFetch,WebSearch')
  const map = { default: { seat: 'claude' as const, model: 'sonnet', effort: 'medium' } }
  const web = describeSeats(map, { cap: 2, lean: true, from: 'brief', web: true }).join('\n')
  assert.match(web, /^ {2}reader \(reads the web, first\): claude sonnet\/medium, permission mode auto, tools Read,Glob,Grep,WebFetch,WebSearch, lean context$/m)
  assert.match(web, /^ {2}every other label: claude sonnet\/medium, permission mode auto, tools Bash,Read,Edit,Write,Glob,Grep, lean context$/m)
  assert.match(describeSeats(map, { cap: 1, lean: true, from: 'brief', web: true, readOnly: true }).join('\n'), /every other label: claude .*tools Read,Glob,Grep, /)
  assert.doesNotMatch(describeSeats(map, { cap: 1, lean: true, from: 'brief' }).join('\n'), /WebFetch/)
  const codex = { default: { seat: 'codex' as const, model: 'gpt-x', effort: 'high' } }
  const cweb = describeSeats(codex, { cap: 2, lean: true, from: 'brief', web: true }).join('\n')
  assert.match(cweb, /^ {2}reader \(reads the web, first\): codex gpt-x\/high, sandbox read-only, live web search, lean context$/m)
  assert.match(cweb, /^ {2}every other label: codex gpt-x\/high, sandbox workspace-write, no web search, lean context$/m)
  assert.match(describeSeats(codex, { cap: 1, lean: true, from: 'brief' }).join('\n'), /every label: codex gpt-x\/high, sandbox workspace-write, no web search, lean context$/m)
})

test('--default-context turns lean off for both vendors, and each seat line says which context it loads (#99)', () => {
  assert.equal(parseRun(['s.js', '--cap', '1']).lean, true)
  assert.equal(parseRun(['s.js', '--cap', '1', '--default-context']).lean, false)
  const map = { default: { seat: 'claude' as const, model: 'sonnet', effort: 'medium' }, rules: { review: { seat: 'codex' as const, model: 'gpt-x', effort: 'high' } } }
  const lean = describeSeats(map, { cap: 1, lean: true, from: 'file' }).join('\n')
  assert.match(lean, /^ {2}review: codex gpt-x\/high, sandbox workspace-write, no web search, lean context$/m)
  assert.match(lean, /^ {2}every other label: claude sonnet\/medium, .*, lean context$/m)
  const plain = describeSeats(map, { cap: 1, lean: false, from: 'file' }).join('\n')
  assert.match(plain, /^ {2}review: codex gpt-x\/high, sandbox workspace-write, no web search, default context$/m)
  assert.match(plain, /^ {2}every other label: claude sonnet\/medium, .*, default context$/m)
  assert.doesNotMatch(plain, /lean context/)
  const reads = (on: Parameters<typeof describeSeats>[0]): string => describeSeats(on, { cap: 1, lean: false, from: 'brief', readOnly: true }).join('\n')
  assert.match(reads({ default: { seat: 'claude', model: 'sonnet', effort: 'high' } }), /^ {2}every label: claude .*, tools Read,Glob,Grep, default context, but no MCP servers$/m)
  assert.match(reads({ default: { seat: 'codex', model: 'gpt-x', effort: 'high' } }), /, default context$/m)
  // The kit's roles, when known, say it too.
  const dispatched = kitDispatch('sdd-task', path.join(import.meta.dirname, 'fixtures', 'sdd-task.js'), { task: 1 })
  const kit = describeSeats(kitSeats('sdd-task', { builds: 'codex-only' }) ?? {}, { cap: 1, lean: false, from: 'kit default', dispatched }).join('\n')
  assert.match(kit, /reviewer \(review\): codex .*, default context$/m)
})

// ---------- the effort shown is the effort sent ----------
test("the effort shown is the effort the adapters send: Haiku none, Codex max as xhigh", () => {
  const req = (model: string | undefined, effort: string | undefined): SeatRequest => ({ label: 'l', prompt: 'p', cwd: '.', model, effort, writable: false, extraDirs: [], outDir: '.', timeoutMs: 1 })
  const sent = (a: string[], flag: string): string | undefined => a[a.indexOf(flag) + 1]
  const dispatched = [{ who: 'x', roles: [{ role: 'r', labels: ['l'], model: 'haiku' }, { role: 's', labels: ['m'], model: 'opus', effort: 'max' }] }]
  const show = (rule: SeatRule): string => describeSeats({ rules: { l: rule, m: rule } }, { cap: 1, lean: true, from: 'file', dispatched }).join('\n')
  // Haiku named by the rule, or by the kit, with an effort named by the rule: none is sent, none is shown.
  assert.equal(claudeArgs(req('haiku', 'high'), {}, 's').includes('--effort'), false)
  assert.match(show({ seat: 'claude', model: 'haiku', effort: 'high' }), /r \(l\): claude haiku, no effort/)
  assert.match(show({ seat: 'claude', effort: 'high' }), /r \(l\): claude haiku, no effort/)
  assert.match(show({ seat: 'claude', model: 'haiku', effort: 'high' }), /s \(m\): claude haiku, no effort/)
  // Another model keeps its effort, in both.
  assert.equal(sent(claudeArgs(req('opus', 'max'), {}, 's'), '--effort'), 'max')
  assert.match(show({ seat: 'claude', model: 'opus', effort: 'max' }), /s \(m\): claude opus\/max/)
  // Codex max is sent as xhigh, and shown so; any other is as named.
  assert.equal(sent(codexArgs(req('m', 'max'), 'last', null), '-c'), 'model_reasoning_effort="xhigh"')
  assert.match(show({ seat: 'codex', model: 'gpt-x', effort: 'max' }), /s \(m\): codex gpt-x\/xhigh/)
  assert.equal(sent(codexArgs(req('m', 'high'), 'last', null), '-c'), 'model_reasoning_effort="high"')
  assert.match(show({ seat: 'codex', model: 'gpt-x', effort: 'high' }), /s \(m\): codex gpt-x\/high/)
  // A rule with no model for a script's own: Haiku named alone says none will be asked for.
  assert.match(describeSeats({ rules: { a: { seat: 'claude', model: 'haiku', effort: 'high' } } }, { cap: 1, lean: true, from: 'file' }).join('\n'), /a: claude haiku, no effort/)
})

// ---------- a linked worktree, and files outside the repo ----------
function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

test("a linked worktree is given the main checkout's .git, which its commits are written in; a plain checkout is given none", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-wt-'))
  const main = path.join(base, 'main')
  const wt = path.join(base, 'wt')
  fs.mkdirSync(main)
  sh(main, 'init', '-q')
  sh(main, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
  sh(main, 'worktree', 'add', '-q', '-b', 'side', wt)
  assert.equal(worktreeGitDir(main), null)
  assert.equal(worktreeGitDir(path.join(base, 'nowhere')), null)
  const got = worktreeGitDir(wt)
  assert.equal(got && realOf(got), realOf(path.join(main, '.git')))
  // From a folder inside the worktree it is the same.
  fs.mkdirSync(path.join(wt, 'sub'))
  assert.equal(worktreeGitDir(path.join(wt, 'sub')), got)
})

test('files the run reads outside the repo, under no folder the seats are given, are named; the rest are not', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-rd-'))
  const repo = path.join(base, 'repo')
  fs.mkdirSync(repo)
  sh(repo, 'init', '-q')
  const priv = path.join(base, 'private')
  fs.mkdirSync(priv)
  const inRepo = path.join(repo, 'brief.md')
  const plan = path.join(priv, 'plan.md')
  assert.deepEqual(readsOutside(repo, [inRepo, 'rel.md'], []), [])
  assert.deepEqual(readsOutside(repo, [inRepo, plan], []).map((d) => realOf(d)), [realOf(priv)])
  assert.deepEqual(readsOutside(repo, [plan], [priv]), [])
})

test('--builds claude-only puts every seat on Claude, each on the kit own model and effort, with no Codex seat to find room for', () => {
  assert.deepEqual(kitSeats('sdd-wave', { builds: 'claude-only' }), { default: { seat: 'claude' } })
  assert.equal(parseRun(['s.js', '--cap', '3', '--builds', 'claude-only']).builds, 'claude-only')
  assert.deepEqual(seatsFor('sdd-wave', null, false, 'claude-only'), { map: { default: { seat: 'claude' } }, from: 'kit default' })
  assert.throws(() => seatsFor('labels', null, false, 'claude-only'), /--builds is for the kit's default/)
})

test('the seats shown before a run name the limits in force and where each came from; a seat map beats the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-lim-'))
  const file = path.join(dir, 'limits.json')
  fs.writeFileSync(file, JSON.stringify({ claude: { weeklyMax: 95 }, codex: { fiveHourMax: 70, weeklyMax: 80 } }))
  const read = readLimits(file)
  const show = (map: Parameters<typeof describeSeats>[0], from: 'file' | 'none' = 'file') => describeSeats(map, { cap: 2, lean: true, from, limits: read }).join('\n')
  const both = show({ default: { seat: 'claude' }, rules: { review: codex }, codex: { weeklyMax: 60 } })
  assert.match(both, /^limits in force: Claude five-hour 90 \(default\), weekly 95 \(limits\.json\); Codex five-hour 70 \(limits\.json\), weekly 60 \(seat map\); change one: npm run engine -- room --set <claude\|codex>\.<five-hour\|weekly>=<n>$/m)
  assert.match(both, /with Codex, when it has room \(five-hour window at or below 70 percent, weekly at or below 60 percent/)
  const claudeOnly = show({}, 'none')
  assert.match(claudeOnly, /^limits in force: Claude five-hour 90 \(default\), weekly 95 \(limits\.json\); change one: /m)
  assert.doesNotMatch(claudeOnly, /Codex five-hour/)
  // With no file read, the defaults are what is shown.
  assert.match(describeSeats({}, { cap: 1, lean: true, from: 'none' }).join('\n'), /limits in force: Claude five-hour 90 \(default\), weekly 90 \(default\)/)
})

test('--wait is taken by run, and by wave and brief through it', () => {
  const base = ['s.js', '--cap', '3']
  assert.equal(parseRun(base).wait, false)
  assert.equal(parseRun([...base, '--wait']).wait, true)
})

// #111: wait is named in the engine's usage, beside clear.
test('the usage names wait, with its one option', () => {
  assert.match(USAGE, /^ {7}npm run engine -- wait <run id> \[--timeout-min <n>\]$/m)
})

test('the usage names review, and what continue takes for what comes after it', () => {
  assert.match(USAGE, /^ {7}npm run engine -- continue <run id> .*\[--then push\|pr\] \[--review claude\|codex\|none\] \[--review-cap <n>\] \[--plan <plan\.md>\]/m)
  assert.match(USAGE, /^ {7}npm run engine -- review --repo <dir> --plan <plan\.md> --cap <n> \[--on claude\|codex\] \[--then push\|pr\]/m)
})

test('a changed call is shown with its own seat, and Codex counts as used when only that call is on it', () => {
  const calls = { 'k1k1k1k1k1k1': { ...codex, prompt: 'the edited prompt' } }
  const only = describeSeats({ calls }, { cap: 2, lean: true, from: 'file' }).join('\n')
  assert.match(only, /limits in force: Claude .*; Codex /)
  assert.match(only, /the changed call k1k1k1k1: codex, the model of the tier .*sandbox workspace-write.*, with a prompt of its own; it never goes to a fallback$/m)
  assert.doesNotMatch(only, /the edited prompt/)
  assert.match(only, /every other label: claude, the model and effort the script asks for/)
  // With a fallback named, a launch with no Codex room is still refused: it is said, and the other seats' map is shown.
  const fb = describeSeats({ rules: { review: codex }, calls, codex: { fallback: claude('opus') } }, { cap: 2, lean: true, from: 'file' }).join('\n')
  assert.match(fb, /the changed call is on Codex: a run where Codex has no room, or figures too old, stops at precondition/)
  assert.match(fb, /if Codex has no room later in the run, the other calls go to the fallback/)
  assert.doesNotMatch(fb, /with the fallback, when Codex has no room/)
  // On Claude, the other calls' seats fall back as they did.
  const cl = describeSeats({ rules: { review: codex }, calls: { k1: claude('opus') }, codex: { fallback: claude('opus') } }, { cap: 2, lean: true, from: 'file' }).join('\n')
  assert.match(cl, /with the fallback, when Codex has no room/)
  assert.match(cl, /the changed call k1: claude opus/)
})
