// One reading of what GitHub Actions has about one commit. It attaches nothing by inference: a run is
// evidence about the revision only if GitHub files it under that very commit, and a job is a result of
// a run only if it names that run, that attempt and that commit itself.

import type { Runner } from '../../../conductor/src/facts.ts'
import { known, notKnown } from '../../../conductor/src/known.ts'
import type { Known } from '../../../conductor/src/known.ts'
import { asker, listed } from './ask.ts'
import type { Ask } from './ask.ts'
import { jobRow, pullOf, ranIn, runRow } from './github.ts'
import type { JobRow, RunRow } from './github.ts'
import { runIdOf } from './shape.ts'
import type { Asked, Evidence, JobFacts, PullFacts, RunFacts } from './shape.ts'
import { word } from './words.ts'

// The runner takes 1 MB from one call. A run in a list is about 13 KB, since it carries its repository
// twice, and a job 2 KB or more by its steps. A matrix makes at most 256 jobs.
export const RUNS = { perPage: 30, pages: 3 }
export const JOBS = { perPage: 50, pages: 6 }
export const PULLS = 100

const whole = (short: string[]): { complete: boolean; why: string | null } => ({ complete: short.length === 0, why: short.length === 0 ? null : short.join('; ') })
const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

const checkout = (event: string): string =>
  event === 'pull_request'
    ? 'a pull request run works by default on a merge made for it, and GitHub does not say here which commit that was'
    : 'GitHub says which commit the run is filed under, not which one its jobs checked out'

function jobFacts(asked: Asked, run: RunRow, job: JobRow): JobFacts {
  return {
    ref: { kind: 'result', project: asked.project, change: asked.change, revision: asked.revision, run: runIdOf(run.id, run.attempt), result: job.id },
    job: job.id, name: job.name, status: job.status, conclusion: job.conclusion, url: job.url,
    startedAt: job.startedAt, completedAt: job.completedAt, ran: ranIn(job, run.startedAt),
  }
}

// Why a job is not one of this run at this attempt, or null.
function stranger(run: RunRow, job: JobRow): string | null {
  if (job.run !== run.id || job.attempt !== run.attempt) return `job ${job.id} is of run ${job.run} attempt ${job.attempt}, not of run ${run.id} attempt ${run.attempt}`
  return job.sha === run.sha ? null : `job ${job.id} is filed under ${job.sha}, not under ${run.sha}`
}

function readJobs(ask: Ask, asked: Asked, run: RunRow): RunFacts['jobs'] {
  const base = `repos/${asked.repo}/actions`
  if (asked.job !== null) {
    const got = ask(`${base}/jobs/${asked.job}`)
    if (!got.known) return got
    const job = jobRow(got.value)
    if (typeof job === 'string') return notKnown(job)
    if (job.id !== asked.job) return notKnown(`GitHub answered with job ${job.id}, not with ${asked.job}`)
    const why = stranger(run, job)
    return why !== null ? notKnown(why) : known({ complete: false, why: `only job ${job.id} was asked for`, total: null, jobs: [jobFacts(asked, run, job)] })
  }
  // The attempt is always named: "the latest" may be another one by the time it is asked for.
  const got = listed(ask, `${base}/runs/${run.id}/attempts/${run.attempt}/jobs`, { key: 'jobs', ...JOBS, read: jobRow })
  if (!got.known) return got
  const { rows, total, short } = got.value
  const strangers = rows.flatMap((j) => stranger(run, j) ?? [])
  // GitHub counts the jobs it has made, not those to come, so its count says nothing while the run goes on.
  const going = run.status === 'completed' ? [] : [`the run is ${word(run.status)}, not completed: GitHub makes a job that needs others only when they have ended, so more may come`]
  return known({ ...whole([...short, ...strangers, ...going]), total, jobs: rows.filter((j) => stranger(run, j) === null).map((j) => jobFacts(asked, run, j)) })
}

function runFacts(ask: Ask, asked: Asked, run: RunRow, newest: number): RunFacts {
  return {
    ref: { kind: 'run', project: asked.project, change: asked.change, revision: asked.revision, run: runIdOf(run.id, run.attempt) },
    run: run.id, attempt: run.attempt, newestAttempt: known(newest), workflow: run.workflow, event: run.event, branch: run.branch,
    status: run.status, conclusion: run.conclusion, url: `${run.url}/attempts/${run.attempt}`, createdAt: run.createdAt, startedAt: run.startedAt,
    filedUnder: run.sha, checkedOut: notKnown(checkout(run.event)), jobs: readJobs(ask, asked, run),
  }
}

function runAt(ask: Ask, asked: Asked, path: string, id: string, attempt: number | null): RunRow | string {
  const got = ask(path)
  if (!got.known) return got.why
  const run = runRow(got.value)
  if (typeof run === 'string') return run
  // GitHub follows a repository that was renamed, and answers under the name it has now.
  if (!sameRepo(run.repo, asked.repo)) return `GitHub answered for ${run.repo}, not for ${asked.repo}: ask by that name if it is the one meant`
  if (run.id !== id || (attempt !== null && run.attempt !== attempt)) return `GitHub answered with run ${run.id} attempt ${run.attempt}, which is not what was asked for`
  return run
}

type Runs = Pick<Evidence, 'runs' | 'elsewhere'>
const elsewhere = (run: RunRow): Evidence['elsewhere'][number] => ({ run: run.id, attempt: run.attempt, filedUnder: run.sha, url: `${run.url}/attempts/${run.attempt}` })

function oneRun(ask: Ask, asked: Asked, id: string): Runs {
  const none = (why: string): Runs => ({ runs: notKnown(why), elsewhere: [] })
  const path = `repos/${asked.repo}/actions/runs/${id}`
  const now = runAt(ask, asked, path, id, null)
  if (typeof now === 'string') return none(now)
  const n = asked.attempt ?? now.attempt
  if (n > now.attempt) return none(`attempt ${n} was asked for, and the newest GitHub has of run ${id} is ${now.attempt}`)
  const then = n === now.attempt ? now : runAt(ask, asked, `${path}/attempts/${n}`, id, n)
  if (typeof then === 'string') return none(`attempt ${n} of run ${id}: ${then}`)
  // Read by its attempt, a run gives the attempt's creation time as its own.
  const run = { ...then, createdAt: now.createdAt }
  const why = `only run ${id} was asked for`
  if (run.sha !== asked.revision) return { runs: known({ complete: false, why, runs: [] }), elsewhere: [elsewhere(run)] }
  return { runs: known({ complete: false, why, runs: [runFacts(ask, asked, run, now.attempt)] }), elsewhere: [] }
}

function runsUnder(ask: Ask, asked: Asked, readPulls: () => Known<PullFacts[]>): Runs {
  const got = listed(ask, `repos/${asked.repo}/actions/runs?head_sha=${asked.revision}`, { key: 'workflow_runs', ...RUNS, read: runRow })
  // The jobs of many runs can use up the calls, so the pull requests are read before them.
  const pulls = readPulls()
  if (!got.known) return { runs: got, elsewhere: [] }
  const { rows, short } = got.value
  const ours = rows.filter((r) => sameRepo(r.repo, asked.repo))
  const others = ours.filter((r) => r.sha !== asked.revision)
  const odd = [
    ...rows.filter((r) => !ours.includes(r)).map((r) => `GitHub answered for ${r.repo}, not for ${asked.repo}: ask by that name if it is the one meant`),
    ...others.map((r) => `GitHub listed run ${r.id}, which is filed under another commit`),
    // For a commit that does not exist GitHub lists no runs either, and only the other call refuses.
    ...(rows.length === 0 && !pulls.known ? [`no run came, and it is not confirmed that the commit is there: its pull requests are not known: ${pulls.why}`] : []),
  ]
  return {
    runs: known({ ...whole([...short, ...new Set(odd)]), runs: ours.filter((r) => r.sha === asked.revision).map((r) => runFacts(ask, asked, r, r.attempt)) }),
    elsewhere: others.map(elsewhere),
  }
}

// One call, since a run stops naming its pull requests when they are closed, and only a pull request
// says which commit its merge made.
function pullsOf(ask: Ask, asked: Asked): Known<PullFacts[]> {
  const got = ask(`repos/${asked.repo}/commits/${asked.revision}/pulls?per_page=${PULLS}`)
  if (!got.known) return got
  if (!Array.isArray(got.value)) return notKnown('the answer is not a list of pull requests')
  if (got.value.length >= PULLS) return notKnown(`there are ${PULLS} or more, and only one page of ${PULLS} is read`)
  const pulls: PullFacts[] = []
  for (const v of got.value) {
    const pull = pullOf(v)
    if (typeof pull === 'string') return notKnown(pull)
    const { repo, ...facts } = pull
    if (!sameRepo(repo, asked.repo)) return notKnown(`GitHub named a pull request of ${repo}, not of ${asked.repo}`)
    if (pulls.some((p) => p.number === facts.number)) return notKnown(`pull request ${facts.number} came twice`)
    pulls.push(facts)
  }
  return known(pulls)
}

/** Reads it. `at` is when the source answers: now, or when the recording that stands in for it was begun. */
export function readEvidence(asked: Asked, gh: Runner, o: { cwd: string; at: number; recorded: boolean }): Evidence {
  const ask = asker(gh, o.cwd)
  let pulls: Known<PullFacts[]> = notKnown('it was not asked for')
  const readPulls = (): Known<PullFacts[]> => (pulls = pullsOf(ask, asked))
  let runs: Runs
  if (asked.run === null) runs = runsUnder(ask, asked, readPulls)
  else {
    readPulls()
    runs = oneRun(ask, asked, asked.run)
  }
  return { v: 1, source: 'github actions', at: o.at, recorded: o.recorded, asked, ...runs, pulls }
}
