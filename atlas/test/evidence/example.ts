// One made-up reading both halves are written against. A pull request's run: in the first attempt
// `slow` failed, and the gate with it. Then the failed jobs were run again and passed, and `quick`,
// which was not, is listed in the second attempt under a new id.

import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Evidence, JobFacts, RunFacts } from '../../src/evidence/shape.ts'
import { runIdOf } from '../../src/evidence/shape.ts'

export const AT = Date.parse('2026-12-10T12:00:00Z')
export const HEAD = '1'.repeat(40)
export const MERGE = '9'.repeat(40)
export const asked = { repo: 'example/lab', project: 'lab', change: 'first/writers', revision: HEAD, run: null, attempt: null, job: null }

const on = { project: asked.project, change: asked.change, revision: HEAD }
const url = `https://example.test/${asked.repo}/actions/runs/700`

const job = (attempt: number, id: string, name: string, conclusion: string, startedAt: string, completedAt: string, ran: JobFacts['ran'] = 'in this attempt'): JobFacts => ({
  ref: { kind: 'result', ...on, run: runIdOf('700', attempt), result: id },
  job: id, name, status: 'completed', conclusion, url: `${url}/job/${id}`, startedAt, completedAt, ran,
})

const run = (attempt: number, conclusion: string, startedAt: string, jobs: JobFacts[]): RunFacts => ({
  ref: { kind: 'run', ...on, run: runIdOf('700', attempt) },
  run: '700', attempt, newestAttempt: known(2),
  workflow: { id: '5', path: '.github/workflows/ci.yml', name: 'CI' },
  event: 'pull_request', branch: 'writers', status: 'completed', conclusion,
  url: `${url}/attempts/${attempt}`, createdAt: '2026-12-10T10:00:00Z', startedAt, filedUnder: HEAD,
  checkedOut: notKnown('a pull request run works on a merge made for it, and the source does not say which commit that was'),
  jobs: known({ complete: true, why: null, total: jobs.length, jobs }),
})

export const first = run(1, 'failure', '2026-12-10T10:00:00Z', [
  job(1, '7001', 'slow', 'failure', '2026-12-10T10:00:10Z', '2026-12-10T10:08:00Z'),
  job(1, '7002', 'quick', 'success', '2026-12-10T10:00:10Z', '2026-12-10T10:01:00Z'),
  job(1, '7003', 'gate', 'failure', '2026-12-10T10:08:05Z', '2026-12-10T10:08:10Z'),
])

export const second = run(2, 'success', '2026-12-10T11:00:00Z', [
  job(2, '7011', 'slow', 'success', '2026-12-10T11:00:10Z', '2026-12-10T11:07:00Z'),
  job(2, '7012', 'quick', 'success', '2026-12-10T10:00:10Z', '2026-12-10T10:01:00Z', 'in an earlier attempt'),
  job(2, '7013', 'gate', 'success', '2026-12-10T11:07:05Z', '2026-12-10T11:07:10Z'),
])

export const evidence = (runs: RunFacts[], over: Partial<Evidence> = {}): Evidence => ({
  v: 1, source: 'github actions', at: AT, recorded: false, asked,
  runs: known({ complete: true, why: null, runs }), elsewhere: [],
  pulls: known([{ number: 2, url: `https://example.test/${asked.repo}/pull/2`, state: 'open', head: HEAD, mergedAs: null }]),
  ...over,
})
