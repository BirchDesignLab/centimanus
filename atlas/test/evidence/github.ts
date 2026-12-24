// A made-up GitHub: what `gh api` prints for a path, in the fields the reader uses and a few it does
// not. The shapes were compared with real answers on 2026-12-24: a run read by its id, by its attempt
// and in a list, the jobs of an attempt, one job, and the pull requests of a commit. In them a job that
// was not run again came under a new id, created after the new attempt began, with its old times,
// runner and steps. No skipped or queued job was in them: those two are as GitHub's documents say.

import type { Runner } from '../../../conductor/src/facts.ts'
import { evidence as command } from '../../src/evidence/command.ts'
import type { Evidence, JobFacts, RunFacts } from '../../src/evidence/shape.ts'
import { AT, HEAD, MERGE, asked } from './example.ts'

export type Row = Record<string, unknown>
export type Fail = { fail: string }
export type Answers = Record<string, unknown>

const web = `https://example.test/${asked.repo}`
export const API = `repos/${asked.repo}`
export const RUNS = `${API}/actions/runs?head_sha=${HEAD}&per_page=30&page=1`
export const PULLS = `${API}/commits/${HEAD}/pulls?per_page=100`
export const jobsPath = (run: number, attempt: number, page = 1): string => `${API}/actions/runs/${run}/attempts/${attempt}/jobs?per_page=50&page=${page}`

export const runRow = (over: Row = {}): Row => ({
  id: 700, run_attempt: 2, head_sha: HEAD, workflow_id: 5, path: '.github/workflows/ci.yml', name: 'CI', event: 'pull_request', head_branch: 'writers',
  status: 'completed', conclusion: 'success', html_url: `${web}/actions/runs/${String(over.id ?? 700)}`, created_at: '2026-12-10T10:00:00Z', run_started_at: '2026-12-10T11:00:00Z',
  pull_requests: [], repository: { full_name: asked.repo }, ...over,
})

export const jobRow = (id: number, over: Row = {}): Row => {
  const run = over.run_id ?? 700
  const started = (over.started_at ?? '2026-12-10T11:00:10Z') as string
  return {
    id, run_id: run, run_attempt: 2, head_sha: HEAD, name: 'slow', status: 'completed', conclusion: 'success', html_url: `${web}/actions/runs/${String(run)}/job/${id}`,
    created_at: '2026-12-10T11:00:05Z', started_at: started, completed_at: '2026-12-10T11:07:00Z', runner_id: 40, steps: [{ name: 'Set up job', status: 'completed', conclusion: 'success', number: 1, started_at: started, completed_at: started }], ...over,
  }
}

export const pullRow = (over: Row = {}): Row => ({
  number: 2, state: 'open', html_url: `${web}/pull/2`, merged_at: null, merge_commit_sha: '8'.repeat(40), head: { sha: HEAD }, base: { repo: { full_name: asked.repo } }, ...over,
})

export const jobs = (...rows: Row[]): Row => ({ total_count: rows.length, jobs: rows })
export const runs = (...rows: Row[]): Row => ({ total_count: rows.length, workflow_runs: rows })

const early = { started_at: '2026-12-10T10:00:10Z', completed_at: '2026-12-10T10:01:00Z' }

/** The example's run, as GitHub answers for it. */
export const example: Answers = {
  [RUNS]: runs(runRow()),
  [`${API}/actions/runs/700`]: runRow(),
  // Read by its attempt, a run gives the time of the attempt as its creation.
  [`${API}/actions/runs/700/attempts/1`]: runRow({ run_attempt: 1, conclusion: 'failure', run_started_at: '2026-12-10T10:00:00Z', created_at: '2026-12-10T10:00:01Z' }),
  [jobsPath(700, 2)]: jobs(
    jobRow(7011),
    jobRow(7012, { name: 'quick', ...early }),
    jobRow(7013, { name: 'gate', created_at: '2026-12-10T11:07:01Z', started_at: '2026-12-10T11:07:05Z', completed_at: '2026-12-10T11:07:10Z' }),
  ),
  [jobsPath(700, 1)]: jobs(
    jobRow(7001, { run_attempt: 1, conclusion: 'failure', created_at: '2026-12-10T10:00:05Z', started_at: '2026-12-10T10:00:10Z', completed_at: '2026-12-10T10:08:00Z' }),
    jobRow(7002, { run_attempt: 1, name: 'quick', created_at: '2026-12-10T10:00:05Z', ...early }),
    jobRow(7003, { run_attempt: 1, name: 'gate', conclusion: 'failure', created_at: '2026-12-10T10:08:01Z', started_at: '2026-12-10T10:08:05Z', completed_at: '2026-12-10T10:08:10Z' }),
  ),
  [PULLS]: [pullRow()],
}

export const merged = pullRow({ state: 'closed', merged_at: '2026-12-10T11:30:00Z', merge_commit_sha: MERGE })

export const fail = (why: string): Fail => ({ fail: why })
const isFail = (v: unknown): v is Fail => v !== null && typeof v === 'object' && 'fail' in v

/** Runs the command on these answers. A path with no answer is GitHub's 404. */
export function ask(answers: Answers, args: string[] = [], over: { gh?: Runner; now?: number } = {}) {
  const calls: string[][] = []
  const gh: Runner = (a, cwd) => {
    calls.push(a)
    if (over.gh !== undefined) return over.gh(a, cwd)
    const got = answers[a.at(-1) as string] ?? fail('gh exited 1: gh: Not Found (HTTP 404)')
    return isFail(got) ? { ok: false, why: got.fail } : { ok: true, out: typeof got === 'string' ? got : JSON.stringify(got) }
  }
  let out = ''
  let err = ''
  const io = { cwd: import.meta.dirname, now: () => over.now ?? AT, out: (t: string) => void (out += t), err: (t: string) => void (err += t), env: { gh } }
  const code = command(io, args)
  return { code, out, err, calls }
}

export const CHANGE = [asked.repo, '--project', asked.project, '--change', asked.change, '--revision', HEAD]

/** The reading, as JSON. */
export function read(answers: Answers, ...args: string[]): Evidence {
  const got = ask(answers, [...CHANGE, ...args, '--json'])
  if (got.code !== 0) throw new Error(got.err)
  return JSON.parse(got.out) as Evidence
}

const value = <T>(k: { known: true; value: T } | { known: false; why: string }): T => {
  if (!k.known) throw new Error(k.why)
  return k.value
}
export const runsOf = (e: Evidence) => value(e.runs)
export const runOf = (e: Evidence): RunFacts => runsOf(e).runs[0] ?? (() => { throw new Error('no run') })()
export const jobsOf = (r: RunFacts) => value(r.jobs)
export const jobOf = (e: Evidence, id: string): JobFacts => jobsOf(runOf(e)).jobs.find((j) => j.job === id) ?? (() => { throw new Error(`no job ${id}`) })()
