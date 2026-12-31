// What the kit's branch-review returns, as its script writes it: `done()` and the last return of
// branch-review.js, read 12-23-26 in tare 1.6.1 to 1.7.26 and kit 0.2.0 and 0.2.1. Every ending has
// every field here; `concerns` alone came later, with 1.7.7. `stopped`, `stopPoint`, `problem`,
// `escalated`, `questions`, `fixCommits` and `strayArtifact` are there only when they say something.
// The names and shas are made up.

import path from 'node:path'
import type { Prior } from '../src/continue.ts'
import { repo, sh, tmp } from './helpers.ts'
import type { Repo } from './helpers.ts'

export const ART = 'docs/reviews/lantern-signal.md'
export const R1 = '1'.repeat(40)

export const finding = (id: string, severity: string): Record<string, unknown> => ({ id, severity, file: 'src/signal.ts', line: '4', summary: 's', fix: 'f', planMandated: false, contests: '' })

// An ordinary `fixes` with one important finding left and no artifact configured, with `over` put over
// it. A field set to undefined is taken out, as it is in the result the engine keeps.
export function reviewOf(over: Record<string, unknown> = {}): Record<string, unknown> {
  const left = over.verdict === 'approve' ? [] : [finding('F1', 'important')]
  const whole = {
    artifactPath: null, answers: [], concerns: [], declined: [], rulings: [], supersededRulings: [],
    verdict: 'fixes', reviewedSha: R1, artifactWritten: false, findings: left, residual: left, ...over,
  }
  return Object.fromEntries(Object.entries(whole).filter(([, v]) => v !== undefined))
}

// Runs of a branch review that returned, as continue.ts reads them: one complete, one whose approval
// lacks its artifact, one that left findings and reports a stray file.
export const UNWRITTEN = `the review reports that its artifact was not written: ${ART}`
const none = { questions: 0, escalated: 0, parked: 0 }
export const approved: Prior = {
  runId: 'en_p', runDir: path.join('runs', 'en_p'), script: 'branch-review.js', scriptHash: null, cwd: 'repo', cap: 20, paid: 4, how: 'returned', next: 'nothing',
  outcome: { what: 'complete', ...none, head: R1, residual: 0, residualBlocking: 0 },
  args: { base: 'b'.repeat(40), head: R1, branch: 'lantern-signal' }, seatMap: null, launch: null, result: null, results: new Map(), failed: 0, root: 'branch-review',
}
export const unwritten: Prior = { ...approved, next: 'fresh-review', outcome: { what: 'stopped', problem: UNWRITTEN, ...none, head: R1, residual: 0, residualBlocking: 0 } }
export const left: Prior = { ...approved, next: 'adjudicate', outcome: { what: 'stopped', ...none, head: R1, residual: 3, residualBlocking: 2, strayArtifact: ART } }

// A checkout on `lane` with one commit past origin's main, and origin a folder beside it. `linked`: a
// linked worktree of the repo made first.
export function lane(linked = false): Repo & { base: string; origin: string } {
  const r = repo()
  const origin = path.join(tmp('engine-origin-'), 'origin.git')
  sh(r.dir, 'init', '-q', '--bare', '-b', 'main', origin)
  sh(r.dir, 'remote', 'add', 'origin', origin)
  sh(r.dir, 'push', '-q', 'origin', 'main')
  sh(r.dir, 'remote', 'set-head', 'origin', 'main')
  const dir = linked ? path.join(tmp('engine-linked-'), 'lane') : r.dir
  if (linked) sh(r.dir, 'worktree', 'add', '-q', '-b', 'lane', dir)
  else sh(dir, 'checkout', '-q', '-b', 'lane')
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'one')
  return { ...r, dir, base: r.head, origin, head: sh(dir, 'rev-parse', 'HEAD') }
}
