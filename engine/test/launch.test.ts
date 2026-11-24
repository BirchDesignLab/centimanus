import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { JOURNAL_FILE, readJournal } from '../src/journal.ts'
import { kitDispatch } from '../src/kit.ts'
import { MAX_TIMER_MS, describeSeats, launchArgs, parseRun, seatsFor } from '../src/launch.ts'
import { ruleFor, run } from '../src/runtime.ts'
import type { SeatRule } from '../src/runtime.ts'
import { claudeArgs } from '../src/seats/claude.ts'
import { codexArgs } from '../src/seats/codex.ts'
import { CODEX_MODEL, KIT_FALLBACK, KIT_SEATS, kitSeats } from '../src/seats/defaults.ts'
import { fakeSeat } from '../src/seats/fake.ts'
import type { SeatRequest } from '../src/seats/types.ts'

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
const codex = { seat: 'codex', model: CODEX_MODEL, effort: 'high' }

test("the kit's default: build and fix seats are Claude Sonnet high, review seats Codex high, and every other seat keeps the kit's own choice", () => {
  assert.equal(CODEX_MODEL, 'gpt-6.2-astra')
  const want: Record<string, unknown> = {
    // sdd-task: build and fix
    implementer: claude('sonnet', 'high'), 'implementer-retry': claude('sonnet', 'high'), 'implementer-continue': claude('sonnet', 'high'),
    'fixer-pre': claude('sonnet', 'high'), 'fixer-r1': claude('sonnet', 'high'), 'fixer-r2': claude('sonnet', 'high'),
    // sdd-task: review
    review: codex, 're-review-r1': codex, 're-review-r2': codex, 're-review-r7': codex,
    // branch-review: review, and its one fix pass
    reviewer: codex, 'reviewer-retry': codex, 'reviewer-gate': codex, 'reviewer-critical-retry': codex, 're-reviewer': codex,
    fixer: claude('sonnet', 'high'), 'fixer-retry': claude('sonnet', 'high'),
    // The kit's own: the head checks (Haiku), the gate, the ruler, the checker, the progress checks,
    // and a fix round from the third on, where the kit may escalate the fixer under the same label.
    'verify-head-impl': claude(), 'verify-head-r1': claude(), 'verify-head-review': claude(), 'verify-head-t3': claude(),
    'gate-0': claude(), 'gate-0-retry': claude(), 'gate-r1': claude(), 'ruler-concerns': claude(), 'ruler-review': claude(), 'ruler-r2': claude(), ruler: claude(),
    checker: claude(), 'checker-retry': claude(), 'progress-pre': claude(), 'progress-r1': claude(), progress: claude(), 'fixer-r3': claude(), 'fixer-r4': claude(),
  }
  for (const [label, rule] of Object.entries(want)) assert.deepEqual(ruleFor(KIT_SEATS, label), rule, label)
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
  assert.match(text, /implementer \(implementer, implementer-retry, implementer-continue\): claude sonnet\/high, permission mode auto/)
  assert.match(text, /reviewer \(review\): codex gpt-6\.2-astra\/high, sandbox workspace-write/)
  // The kit's own seats are shown with what they cost, not left to "what the script asks for".
  assert.match(text, /gate \(gate-0, gate-0-retry, gate-r1, gate-r1-retry\): claude sonnet\/low, permission mode auto/)
  assert.match(text, /ruler \(.*\): claude opus\/low/)
  assert.match(text, /verifyHead \(.*\): claude haiku, no effort/)
  assert.doesNotMatch(text, /every other label/)
  assert.match(text, /no fallback is named: a run where Codex has no room, or figures too old, stops at precondition/)
  const fb = describeSeats(kitSeats('sdd-task', { fallback: true }) ?? {}, { cap: 12, lean: true, permissionMode: 'acceptEdits', from: 'kit default', dispatched }).join('\n')
  assert.match(fb, /with the fallback, when Codex has no room or its figures are too old: same-vendor checks/)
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
test("the kit's task script under the default: Codex reviews, Claude Sonnet high builds and fixes, the kit's other seats as it chose", async () => {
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
    implementer: ['claude', 'sonnet', 'high'],
    'verify-head-impl': ['claude', 'haiku', undefined],
    review: ['codex', CODEX_MODEL, 'high'],
    'gate-0': ['claude', 'sonnet', 'low'],
    'fixer-r1': ['claude', 'sonnet', 'high'],
    'verify-head-r1': ['claude', 'haiku', undefined],
    're-review-r1': ['codex', CODEX_MODEL, 'high'],
    'gate-r1': ['claude', 'sonnet', 'low'],
  })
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
