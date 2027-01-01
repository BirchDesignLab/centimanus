// Views for the build page's tests, and the ways a run of the engine's ends. The views are made by the atlas's own viewOf from made-up facts, so they say what
// the server would pass on. No file, no process. Every name here is made up.

import assert from 'node:assert/strict'
import { statementOf } from '../../atlas/src/work/assignments.ts'
import { viewOf } from '../../atlas/src/work/view.ts'
import type { Standing } from '../../conductor/src/checks.ts'
import type { PullRequest } from '../../conductor/src/facts.ts'
import { known, notKnown } from '../../conductor/src/known.ts'
import type { Known } from '../../conductor/src/known.ts'
import { parseProgram } from '../../conductor/src/program.ts'
import type { Run } from '../../conductor/src/runs.ts'
import { reduce } from '../src/reduce.ts'
import type { HookEvent, RunLeft, SessionState, WorkView } from '../src/types.ts'

export const NOW = Date.UTC(2026, 11, 30, 12, 0)
export const MIN = 60_000

export const merged = (number: number, branch: string): PullRequest => ({ number, state: 'MERGED', headRefName: branch, baseRefName: 'main', mergedAt: '2026-12-29T10:00:00Z', isCrossRepository: false, url: `https://example.test/pull/${number}`, headRefOid: 'a'.repeat(40) })
export const open = (number: number, branch: string): PullRequest => ({ ...merged(number, branch), state: 'OPEN', mergedAt: null })
export const run = (runId: string, over: Partial<Run> = {}): Run => ({ runId, ended: known(false), how: known(null), what: known(null), asks: known([]), ownerAlive: known(true), next: known(null), stopPoint: known(null), ...over })
export const asking = (runId: string, ...asks: string[]): Run => run(runId, { ended: known(true), how: known('returned'), what: known('stopped'), asks: known(asks), next: known('answer'), stopPoint: known('implementer'), ownerAlive: known(false) })

// A wave step, which needs no more than an id and what it needs.
export const step = (id: string, needs: string[] = [], more: Record<string, unknown> = {}): Record<string, unknown> => ({ id, kind: 'session', branch: `b-${id}`, ...(needs.length ? { needs: needs.map((n) => (n.includes(':') ? n : `merged:${n}`)) } : {}), ...more })

export type With = {
  steps: Record<string, unknown>[]
  atOnce?: number
  // A string: GitHub did not answer, with these words.
  prs?: PullRequest[] | string
  // By the number of an open one.
  standings?: Record<number, Standing>
  runs?: Record<string, Run[] | string>
  // Step id to who says they hold it.
  held?: Record<string, string>
  done?: string[]
  rulings?: string[]
  // By branch, the commit it is at. None: not known.
  tips?: Record<string, string>
  problem?: string
  version?: number
  plan?: string
  // Origin's default branch, where it is known, and the program's base where that is not main.
  into?: string
  base?: string
}

export function viewWith(w: With): WorkView {
  const parsed = parseProgram(JSON.stringify({ version: 1, name: 'site', repo: 'C:/work/example', base: w.base ?? 'main', atOnce: w.atOnce ?? 3, steps: w.steps, ...(w.plan === undefined ? {} : { plan: w.plan }) }))
  if (!parsed.ok) return assert.fail(JSON.stringify(parsed.problems))
  const byBranch = new Map<string, PullRequest[]>()
  if (Array.isArray(w.prs)) for (const p of w.prs) byBranch.set(p.headRefName, [...(byBranch.get(p.headRefName) ?? []), p])
  let id = 0
  const statements = Object.entries(w.held ?? {}).flatMap(([s, who]) => [
    statementOf({ id: ++id, at: NOW - 40 * MIN, project: 'example', name: `site/${s}`, how: 'add', body: `offer r-${s}; to: ${who}`, meta: { who: 'lead' } }),
    statementOf({ id: ++id, at: NOW - 30 * MIN, project: 'example', name: `site/${s}`, how: 'add', body: `accept r-${s}`, meta: { who } }),
  ])
  const runs = new Map<string, Known<Run[]>>(Object.entries(w.runs ?? {}).map(([s, r]) => [s, typeof r === 'string' ? notKnown(r) : known(r)]))
  return viewOf({
    project: 'example',
    program: parsed.program,
    version: w.version ?? 1,
    problem: w.problem ?? null,
    facts: {
      prs: typeof w.prs === 'string' ? notKnown(w.prs) : known({ byBranch, truncated: false, complete: new Set() }),
      rulings: known(w.rulings ?? []),
      done: known(w.done ?? []),
      runs,
      ...(w.standings ? { standings: new Map(Object.entries(w.standings).map(([n, s]) => [Number(n), s])) } : {}),
    },
    statements: known(statements),
    read: { records: NOW - 3000, runs: NOW - 2000, pulls: NOW - 1000 },
    at: NOW,
    runsIn: () => known([]),
    sameFolder: (f) => f.replaceAll('\\', '/').toLowerCase(),
    coverOf: () => known('whole'),
    into: w.into === undefined ? notKnown('no git here') : known(w.into),
    tipOf: (branch) => (w.tips?.[branch] === undefined ? notKnown(`the commit of branch ${branch} is not known`) : known(w.tips[branch])),
  })
}

/** What GitHub says of an open pull request: these checks failed, each with its own job of run 5. */
export const failing = (names: string[], more: Partial<Standing> = {}): Standing => ({ head: null, conflicts: 'no', checks: { is: 'failed', running: false, failed: names.map((name, i) => ({ name, url: `https://github.com/o/r/actions/runs/5/job/${i + 1}` })) }, ...more })
// Step a has a pull request open.
export const stood = (standing: Standing, more: Partial<With> = {}): WorkView => viewWith({ steps: [step('a', [], { on: 'codex' }), step('b', ['a'])], prs: [{ ...open(7, 'b-a'), url: 'https://github.com/o/r/pull/7' }], standings: { 7: standing }, ...more })

// One of each state a step can be drawn in.
export const MIXED: With = {
  steps: [
    step('tokens', [], { what: 'design tokens' }),
    step('cart', [], { what: 'cart and totals' }),
    step('a11y', ['tokens'], { what: 'keyboard and contrast' }),
    step('search', ['tokens'], { what: 'search the catalogue', on: 'codex', cap: 6 }),
    step('checkout', ['tokens', 'cart'], { what: 'the checkout flow' }),
    step('rates', ['cart'], { what: 'rate limits' }),
    step('receipts', ['cart'], { what: 'receipts by email' }),
    step('load', ['checkout', 'rates']),
    step('refunds', ['receipts'], { what: 'refunds in the admin' }),
    step('emails', ['receipts', 'done:wording'], { what: 'order emails' }),
    { id: 'wording', kind: 'you', needs: ['merged:tokens'], what: 'approve the wording' },
    step('gifts', ['tokens', 'ruled:gift-refunds']),
  ],
  prs: [merged(41, 'b-tokens'), merged(43, 'b-cart'), open(46, 'b-receipts')],
  runs: { checkout: [run('en_checkout1')], rates: [asking('en_rates1', 'Where should the counters live?')] },
  held: { a11y: 'lane two' },
}

// ---------- how a run ends ----------

/** An engine run as its journal's lines leave it with the server. No `end`: it named none. */
export function ranTo(runId: string, script: string, end: Record<string, unknown> | null): SessionState {
  let s: SessionState | undefined
  let at = NOW - 10 * MIN
  const lines: [string, object][] = [['run_start', { runId, script: `C:\\kit\\${script}`, cwd: 'C:\\w\\a', cap: 12 }], ['preflight_ok', { repo: 'C:\\w\\a' }], ...(end ? [['run_end', end] as [string, object]] : [])]
  for (const [type, data] of lines) s = reduce(s, { hook_event_name: `Engine.${type}`, session_id: runId, ...data } as HookEvent, (at += 1000))
  return s ?? assert.fail()
}

const finding = { id: 'spec:S1', text: 'no test for it', severity: 'critical' }
const left = (over: object = {}): RunLeft => ({ known: true, decide: [], others: [], more: 0, problem: null, asIs: null, ...over })
const UNREAD: RunLeft = { known: false, why: 'its result is not there' }
export type Way = 'as it is' | 'answer' | 'decisions' | 'see' | null
type Ending = { name: string; script: string; end: Record<string, unknown> | null; left?: RunLeft; way: Way; says: RegExp }
const stopped = (stopPoint: string | undefined, next = 'answer', more: object = {}): Record<string, unknown> => ({ how: 'returned', next, outcome: { what: 'stopped', stopPoint, questions: 0, escalated: 0, parked: 0, ...more } })

/** The ends that the engine writes (engine/src/runtime.ts and reader.ts), each with what may be done about it from the page. */
export const ENDINGS: Ending[] = [
  { name: 'capped', script: 'sdd-wave.js', end: { how: 'capped' }, way: 'as it is', says: /whole cap/ },
  ...['interrupted', 'threw', 'broke', 'unkept'].map((how): Ending => ({ name: how, script: 'sdd-task.js', end: { how, error: 'x' }, way: 'as it is', says: /ended before it was finished/ })),
  { name: 'refused', script: 'sdd-task.js', end: { how: 'precondition', problems: ['x'] }, way: null, says: /never began/ },
  { name: 'a question', script: 'brief.js', end: stopped('brief'), way: 'answer', says: /waits for your answer/ },
  { name: 'a stop with no point', script: 'sdd-task.js', end: stopped(undefined), way: null, says: /does not say where/ },
  { name: 'a wave with a task parked', script: 'sdd-wave.js', end: { how: 'returned', next: 'new-wave', outcome: { what: 'parked', task: 2, parked: 1 } }, left: left({ others: [finding] }), way: 'as it is', says: /left a task parked/ },
  { name: 'a wave whose child failed', script: 'sdd-wave.js', end: stopped(undefined, 'new-wave', { task: 2 }), left: left({ problem: 'the child threw' }), way: 'as it is', says: /failed before it gave a result/ },
  { name: 'a wave, its result not to be read', script: 'sdd-wave.js', end: stopped(undefined, 'new-wave', { task: 2 }), left: UNREAD, way: null, says: /failed before it gave a result/ },
  { name: "a wave's own head check", script: 'sdd-wave.js', end: stopped('precondition:verifyHead', 'new-wave', { task: 2 }), left: left({ problem: 'another head' }), way: 'as it is', says: /own check of the head/ },
  { name: 'a ruler that escalated', script: 'sdd-wave.js', end: stopped('ruler-review', 'answer', { task: 2 }), left: left({ decide: [finding] }), way: 'decisions', says: /for you to decide on/ },
  { name: 'a ruler, its result not to be read', script: 'sdd-task.js', end: stopped('ruler-concerns'), left: UNREAD, way: null, says: /for you to decide on/ },
  { name: 'a fixer round', script: 'sdd-task.js', end: stopped('fixer-r1'), left: left({ others: [finding] }), way: null, says: /does not tell what is open/ },
  { name: 'a task parked', script: 'sdd-task.js', end: { how: 'returned', next: 'rule', outcome: { what: 'parked', parked: 1 } }, left: left({ others: [finding] }), way: null, says: /left its task parked/ },
  { name: 'a review with minors, its args good', script: 'branch-review.js', end: stopped('minorsOnly', 'fresh-review'), left: left({ others: [finding], asIs: true }), way: 'as it is', says: /fresh review/ },
  { name: 'a review that needs new args', script: 'branch-review.js', end: stopped(undefined, 'fresh-review'), left: left({ asIs: false }), way: null, says: /fresh review/ },
  { name: 'a review with findings', script: 'branch-review.js', end: stopped(undefined, 'adjudicate', { residual: 1 }), left: left({ others: [finding], asIs: false }), way: null, says: /left findings to rule on/ },
  { name: "a review's question", script: 'branch-review.js', end: stopped('fixer'), way: null, says: /takes its answer in a file/ },
  { name: 'a script with no reader, or a run of before', script: 'own.js', end: { how: 'returned' }, way: null, says: /not known here/ },
  { name: 'no end', script: 'sdd-task.js', end: null, way: 'see', says: /named no end/ },
  { name: 'a review with no end', script: 'branch-review.js', end: null, way: 'see', says: /named no end.*A review is made again in a terminal/ },
]
