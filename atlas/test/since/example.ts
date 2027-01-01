// A made-up afternoon, and the parts to make another. Somebody looks at a failed job of `writers` and
// goes to see the rest of the project. In between, a session accepts `receipt`, the failed jobs are run
// again and pass, and the branch advances, with a run of its own. The work is made by the view itself,
// from made-up facts, and the evidence is the example both halves share.

import assert from 'node:assert/strict'
import type { PullRequest } from '../../../conductor/src/facts.ts'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { parseProgram } from '../../../conductor/src/program.ts'
import type { Run } from '../../../conductor/src/runs.ts'
import { keyOf } from '../../src/ids.ts'
import type { ResultRef } from '../../src/ids.ts'
import type { Evidence, JobFacts, RunFacts } from '../../src/evidence/shape.ts'
import { runIdOf } from '../../src/evidence/shape.ts'
import { go, look, overview, start } from '../../src/nav/index.ts'
import type { Nav } from '../../src/nav/index.ts'
import { compare } from '../../src/since/compare.ts'
import type { Since } from '../../src/since/compare.ts'
import type { Observation } from '../../src/since/observation.ts'
import { statementOf } from '../../src/work/assignments.ts'
import { listingOf, viewOf } from '../../src/work/view.ts'
import type { View } from '../../src/work/view.ts'
import { AT, HEAD, asked, evidence, first, second } from '../evidence/example.ts'

export { AT, HEAD, asked, evidence, first, second }
export const NEXT = '2'.repeat(40)
export const LATER = AT + 3 * 60 * 60 * 1000
const project = asked.project

export const pr = (number: number, headRefName: string, headRefOid: string, over: Partial<PullRequest> = {}): PullRequest => ({ number, state: 'OPEN', headRefName, baseRefName: 'main', mergedAt: null, isCrossRepository: false, url: `https://example.test/example/lab/pull/${number}`, headRefOid, ...over })
export const merged = { state: 'MERGED', mergedAt: '2026-12-09T10:00:00Z' } as const
export const hold = pr(1, 'hold', '3'.repeat(40), merged)
export const engineRun = (runId: string, over: Partial<Run> = {}): Run => ({ runId, ended: known(false), how: known(null), what: known(null), asks: known([]), ownerAlive: known(true), next: known(null), stopPoint: known(null), ...over })

const STEPS = [
  { id: 'hold', kind: 'session', branch: 'hold' },
  { id: 'writers', kind: 'session', branch: 'writers' },
  { id: 'receipt', kind: 'session', branch: 'receipt', needs: ['merged:hold'] },
  { id: 'docs', kind: 'session', branch: 'docs' },
  { id: 'release', kind: 'you', needs: ['merged:hold'] },
  { id: 'format', kind: 'session', branch: 'format', needs: ['ruled:one-format'] },
]

// `said`: what was said, in order. A record's id is its place in the list, so a later list that begins
// with the earlier one is the same file, later.
export type Said = [step: string, who: string, body: string]
export type Facts = { at?: number; prs?: PullRequest[] | null; cut?: boolean; said?: Said[] | null; runs?: Record<string, Known<Run[]>>; rulings?: string[]; name?: string; project?: string; steps?: unknown[]; atOnce?: number }

export function work(o: Facts = {}): View {
  const { at = AT, name = 'first', project: mine = project, prs = [hold, pr(2, 'writers', HEAD)], said = [], runs = {}, rulings = [] } = o
  const parsed = parseProgram(JSON.stringify({ version: 1, name, repo: 'C:/work/lab', base: 'main', atOnce: o.atOnce ?? 4, steps: o.steps ?? STEPS }))
  assert.ok(parsed.ok, JSON.stringify(parsed))
  const byBranch = new Map<string, PullRequest[]>()
  for (const p of prs ?? []) byBranch.set(p.headRefName, [...(byBranch.get(p.headRefName) ?? []), p])
  const statements = (said ?? []).map(([step, who, body], i) => statementOf({ id: i + 1, at: AT - 60_000 + i, project: mine, name: `${name}/${step}`, how: 'add', body, meta: { who } }))
  // A key with a slash is a folder a statement names; any other is a step.
  const inFolder = (folder: string): Known<Run[]> => Object.entries(runs).find(([k]) => k.includes('/') && folder.replace(/\\/g, '/').endsWith(k))?.[1] ?? known([])
  return viewOf({
    project: mine, program: parsed.program, version: 1, problem: null, at,
    facts: { prs: prs === null ? notKnown('gh is not signed in') : known({ byBranch, truncated: o.cut === true, complete: new Set() }), rulings: known(rulings), done: known([]), runs: new Map(Object.entries(runs).filter(([k]) => !k.includes('/'))) },
    statements: said === null ? notKnown('the records cannot be opened') : known(statements),
    read: { records: at, pulls: at, runs: at }, runsIn: inFolder, sameFolder: (f) => f, tipOf: () => notKnown('no git here'), coverOf: () => notKnown('no git here'), into: notKnown('no git here'),
  })
}

type Job = [name: string, conclusion: string | null, ran?: JobFacts['ran']]
/** A run of the workflow of the example, with the jobs given. */
export function runAt(revision: string, run: string, attempt: number, began: string, jobs: Job[], over: Partial<RunFacts> = {}): RunFacts {
  const ref = { kind: 'run', project, change: asked.change, revision, run: runIdOf(run, attempt) } as const
  const url = `https://example.test/example/lab/actions/runs/${run}`
  const jobOf = ([name, conclusion, ran = 'in this attempt']: Job, i: number): JobFacts => {
    const job = `${run}${attempt}${i + 1}`
    const never = ran === 'not started'
    return { ref: { ...ref, kind: 'result', result: job }, job, name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, url: `${url}/job/${job}`, startedAt: never ? null : began, completedAt: conclusion === null || never ? null : began, ran }
  }
  return {
    ...first, ref, run, attempt, newestAttempt: known(attempt), url: `${url}/attempts/${attempt}`, createdAt: began, startedAt: began, filedUnder: revision,
    status: 'completed', conclusion: jobs.every(([, c]) => c === 'success' || c === 'skipped') ? 'success' : 'failure',
    jobs: known({ complete: true, why: null, total: jobs.length, jobs: jobs.map(jobOf) }),
    ...over,
  }
}

const pull = { number: 2, url: 'https://example.test/example/lab/pull/2', state: 'open', head: NEXT, mergedAs: null }
/** What is read of `writers` at a commit, at a time. */
export const readingOf = (revision: string, runs: RunFacts[], at = LATER, over: Partial<Evidence> = {}): Evidence => evidence(runs, { at, asked: { ...asked, revision }, pulls: known([pull]), ...over })

export const HELD: Said[] = [['writers', 'lead', 'offer w-1; to: lane two'], ['writers', 'lane two', `accept w-1; revision: ${HEAD}`]]
export const TAKEN: Said[] = [['receipt', 'lead', 'offer r-1; to: another session'], ['receipt', 'another session', 'accept r-1; worktree: ../lab-receipt']]
const going = runAt(NEXT, '701', 1, '2026-12-10T14:00:00Z', [['slow', null], ['quick', 'success']], { status: 'in_progress', conclusion: null })
export const onNext: RunFacts = { ...going, jobs: going.jobs.known ? known({ ...going.jobs.value, complete: false, why: 'the run goes on, and GitHub makes a job that needs others only when those end' }) : going.jobs }
/** The first attempt, while there was no other. */
export const alone: RunFacts = { ...first, newestAttempt: known(1) }

export const before: Observation = { at: AT, work: known(work({ said: HELD })), evidence: [evidence([alone])] }
export const after: Observation = {
  at: LATER,
  work: known(work({ at: LATER, said: [...HELD, ...TAKEN], prs: [hold, pr(2, 'writers', NEXT)] })),
  evidence: [readingOf(HEAD, [second]), readingOf(NEXT, [onNext])],
}

export const jobIn = (run: RunFacts, name: string): JobFacts => (run.jobs.known ? run.jobs.value.jobs.find((j) => j.name === name) : undefined) ?? assert.fail(`no job ${name}`)
/** The failed job: `slow` in the first attempt. */
export const slow: ResultRef = jobIn(first, 'slow').ref

/** Somebody who came to that job through an area, looked closely, and went out to the project and on to `receipt`. */
export function away(ref: ResultRef = slow): Nav {
  let nav = start({ kind: 'project', project })
  nav = go(nav, { kind: 'area', project, area: 'storage' })
  nav = go(nav, { kind: 'change', project, change: asked.change, revision: HEAD })
  nav = look(go(nav, ref), { viewport: { x: 12, y: -3, zoom: 5 }, time: 1484, selection: ref })
  return go(overview(nav), { kind: 'change', project, change: 'first/receipt' })
}

export function sinceOf(b: Observation, a: Observation, nav: Nav | null = null): Since {
  const got = compare(b, a, nav, listingOf)
  assert.ok(got.ok, got.ok ? '' : got.why)
  return got.value
}
export const changeKey = (step: string): string => keyOf({ kind: 'change', project, change: `first/${step}` })
